#!/usr/bin/env python3
from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path

import httpx
from fastapi import FastAPI

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from services.terminal_image_paste import (  # noqa: E402
    ImageInspection,
    ImagePasteError,
    TerminalImagePasteService,
    build_terminal_image_paste_router,
)


PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"valid-image-payload"


class MemoryUpload:
    def __init__(self, content: bytes, content_type: str = "image/png", filename: str = "clip.png"):
        self.content = content
        self.content_type = content_type
        self.filename = filename
        self.offset = 0

    async def read(self, size: int = -1) -> bytes:
        if self.offset >= len(self.content):
            return b""
        if size < 0:
            size = len(self.content) - self.offset
        chunk = self.content[self.offset:self.offset + size]
        self.offset += len(chunk)
        return chunk


class FakePasteboardHelper:
    def __init__(self):
        self.current_change_count = 40
        self.clear_calls: list[int] = []
        self.fail_inspect_once = False

    async def inspect(self, path: Path) -> ImageInspection:
        data = path.read_bytes()
        if self.fail_inspect_once:
            self.fail_inspect_once = False
            raise ImagePasteError(415, "invalid image content")
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ImagePasteError(415, "invalid image content")
        return ImageInspection(format="png", extension="png", mime="image/png", width=2, height=2)

    async def prepare(self, _path: Path) -> dict:
        self.current_change_count += 1
        return {
            "change_count": self.current_change_count,
            "restore_text_b64": "cHJldmlvdXMgdGV4dA==",
        }

    async def clear(self, expected_change_count: int, _restore_text_b64: str) -> dict:
        self.clear_calls.append(expected_change_count)
        if self.current_change_count != expected_change_count:
            return {"cleared": False, "change_count": self.current_change_count}
        self.current_change_count += 1
        return {"cleared": True, "change_count": self.current_change_count}


class TerminalImagePasteServiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.helper = FakePasteboardHelper()
        self.service = TerminalImagePasteService(
            upload_dir=Path(self.temp.name),
            helper=self.helper,
            max_bytes=64,
            clear_delay_seconds=60,
        )

    async def asyncTearDown(self):
        await self.service.close()
        self.temp.cleanup()

    async def test_non_image_content_type_is_rejected(self):
        with self.assertRaises(ImagePasteError) as caught:
            await self.service.process_upload(MemoryUpload(b"plain", "text/plain", "note.txt"), "path")
        self.assertEqual(caught.exception.status_code, 415)

    async def test_oversized_file_is_rejected(self):
        with self.assertRaises(ImagePasteError) as caught:
            await self.service.process_upload(MemoryUpload(PNG_BYTES + (b"x" * 100)), "path")
        self.assertEqual(caught.exception.status_code, 413)

    async def test_forged_image_mime_is_rejected_by_content_inspection(self):
        with self.assertRaises(ImagePasteError) as caught:
            await self.service.process_upload(MemoryUpload(b"not an image", "image/png"), "path")
        self.assertEqual(caught.exception.status_code, 415)

    async def test_path_mode_uses_unpredictable_server_name_without_touching_clipboard(self):
        first = await self.service.process_upload(MemoryUpload(PNG_BYTES, filename="../../chosen.png"), "path")
        second = await self.service.process_upload(MemoryUpload(PNG_BYTES, filename="chosen.png"), "path")
        self.assertFalse(first["clipboard_prepared"])
        self.assertRegex(Path(first["abs_path"]).name, r"^terminal-paste-[A-Za-z0-9_-]+\.png$")
        self.assertNotEqual(first["abs_path"], second["abs_path"])
        self.assertEqual(self.helper.clear_calls, [])

    async def test_change_count_match_allows_clear(self):
        result = await self.service.process_upload(MemoryUpload(PNG_BYTES), "native")
        cleared = await self.service.clear(result["paste_id"])
        self.assertTrue(cleared["cleared"])
        self.assertEqual(self.helper.clear_calls, [result["change_count"]])

    async def test_new_clipboard_content_is_not_cleared_by_old_request(self):
        result = await self.service.process_upload(MemoryUpload(PNG_BYTES), "native")
        self.helper.current_change_count += 1  # user copied something newer
        cleared = await self.service.clear(result["paste_id"])
        self.assertFalse(cleared["cleared"])
        self.assertEqual(self.helper.current_change_count, result["change_count"] + 1)

    async def test_single_flight_lock_releases_after_success_and_exception(self):
        await self.service.process_upload(MemoryUpload(PNG_BYTES), "path")
        self.assertFalse(self.service.locked())

        self.helper.fail_inspect_once = True
        with self.assertRaises(ImagePasteError):
            await self.service.process_upload(MemoryUpload(PNG_BYTES), "path")
        self.assertFalse(self.service.locked())

        result = await asyncio.wait_for(
            self.service.process_upload(MemoryUpload(PNG_BYTES), "path"),
            timeout=1,
        )
        self.assertTrue(result["ok"])
        self.assertFalse(self.service.locked())

    async def test_router_accepts_only_file_and_mode_multipart_fields(self):
        app = FastAPI()
        app.include_router(build_terminal_image_paste_router(self.service))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            invalid = await client.post(
                "/term/image-paste",
                data={"mode": "path", "extra": "blocked"},
                files={"file": ("clip.png", PNG_BYTES, "image/png")},
            )
            self.assertEqual(invalid.status_code, 400)

            valid = await client.post(
                "/term/image-paste",
                data={"mode": "path"},
                files={"file": ("clip.png", PNG_BYTES, "image/png")},
            )
            self.assertEqual(valid.status_code, 200)
            self.assertEqual(
                set(valid.json()),
                {"ok", "abs_path", "paste_id", "clipboard_prepared"},
            )

    async def test_independent_fallback_clears_native_clipboard(self):
        fallback_helper = FakePasteboardHelper()
        fallback_service = TerminalImagePasteService(
            upload_dir=Path(self.temp.name) / "fallback",
            helper=fallback_helper,
            max_bytes=64,
            clear_delay_seconds=0.05,
        )
        try:
            result = await fallback_service.process_upload(MemoryUpload(PNG_BYTES), "native")
            await asyncio.sleep(0.12)
            self.assertEqual(fallback_helper.clear_calls, [result["change_count"]])
            stale = await fallback_service.clear(result["paste_id"])
            self.assertTrue(stale["stale"])
        finally:
            await fallback_service.close()


if __name__ == "__main__":
    unittest.main()
