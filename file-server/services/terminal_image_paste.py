"""Secure browser-image upload and short-lived macOS pasteboard preparation."""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from fastapi import APIRouter, HTTPException, Request
from starlette.datastructures import UploadFile


DEFAULT_UPLOAD_DIR = Path(
    os.environ.get("REMOTE_CODE_UPLOAD_DIR", "~/Pictures/remote-code-uploads")
).expanduser()
DEFAULT_HELPER_PATH = Path(
    "~/Library/Application Support/remote-code/bin/terminal-pasteboard"
).expanduser()
DEFAULT_MAX_BYTES = 15 * 1024 * 1024
DEFAULT_CLEAR_DELAY_SECONDS = 5.0
ALLOWED_CLIENT_MIMES = {
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/tiff",
    "image/heic",
    "image/heif",
}


class ImagePasteError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = int(status_code)
        self.detail = detail


@dataclass(frozen=True, slots=True)
class ImageInspection:
    format: str
    extension: str
    mime: str
    width: int
    height: int


class PasteboardHelper(Protocol):
    async def inspect(self, path: Path) -> ImageInspection: ...
    async def prepare(self, path: Path) -> dict[str, Any]: ...
    async def clear(self, expected_change_count: int, restore_text_b64: str) -> dict[str, Any]: ...


class SubprocessPasteboardHelper:
    def __init__(self, executable: Path, timeout_seconds: float = 3.0):
        self.executable = Path(executable)
        self.timeout_seconds = timeout_seconds

    def _run(self, *args: str, stdin_payload: dict | None = None) -> dict[str, Any]:
        if not self.executable.is_file() or not os.access(self.executable, os.X_OK):
            raise ImagePasteError(503, "image paste helper unavailable")
        try:
            proc = subprocess.run(
                [str(self.executable), *args],
                input=(json.dumps(stdin_payload, separators=(",", ":")) if stdin_payload else None),
                capture_output=True,
                text=True,
                timeout=self.timeout_seconds,
                check=False,
                env={"PATH": "/usr/bin:/bin:/usr/sbin:/sbin"},
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ImagePasteError(503, "image paste helper unavailable") from exc
        try:
            payload = json.loads(proc.stdout or "{}")
        except json.JSONDecodeError as exc:
            raise ImagePasteError(503, "invalid image paste helper response") from exc
        if proc.returncode != 0 or payload.get("ok") is not True:
            code = int(payload.get("status") or 415)
            if code not in {400, 413, 415, 500, 503}:
                code = 415
            detail = str(payload.get("error") or "invalid image content")
            raise ImagePasteError(code, detail[:160])
        return payload

    async def inspect(self, path: Path) -> ImageInspection:
        payload = await asyncio.to_thread(self._run, "inspect", str(path))
        try:
            inspection = ImageInspection(
                format=str(payload["format"]),
                extension=str(payload["extension"]),
                mime=str(payload["mime"]),
                width=int(payload["width"]),
                height=int(payload["height"]),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise ImagePasteError(503, "invalid image paste helper response") from exc
        if inspection.width < 1 or inspection.height < 1:
            raise ImagePasteError(415, "invalid image dimensions")
        return inspection

    async def prepare(self, path: Path) -> dict[str, Any]:
        return await asyncio.to_thread(self._run, "prepare", str(path))

    async def clear(self, expected_change_count: int, restore_text_b64: str) -> dict[str, Any]:
        return await asyncio.to_thread(
            self._run,
            "clear",
            str(int(expected_change_count)),
            stdin_payload={"restore_text_b64": restore_text_b64 or ""},
        )


@dataclass(slots=True)
class ClipboardLease:
    change_count: int
    restore_text_b64: str
    task: asyncio.Task | None = None


class TerminalImagePasteService:
    def __init__(
        self,
        *,
        upload_dir: Path = DEFAULT_UPLOAD_DIR,
        helper: PasteboardHelper | None = None,
        max_bytes: int = DEFAULT_MAX_BYTES,
        clear_delay_seconds: float = DEFAULT_CLEAR_DELAY_SECONDS,
    ):
        self.upload_dir = Path(upload_dir)
        self.helper = helper or SubprocessPasteboardHelper(
            Path(os.environ.get("TERM_IMAGE_PASTE_HELPER", str(DEFAULT_HELPER_PATH)))
        )
        self.max_bytes = max(1, int(max_bytes))
        self.clear_delay_seconds = max(0.05, float(clear_delay_seconds))
        self._lock = asyncio.Lock()
        self._leases: dict[str, ClipboardLease] = {}

    def locked(self) -> bool:
        return self._lock.locked()

    async def _write_upload(self, upload: UploadFile) -> Path:
        content_type = str(getattr(upload, "content_type", "") or "").lower()
        if content_type not in ALLOWED_CLIENT_MIMES:
            raise ImagePasteError(415, "unsupported image content type")
        self.upload_dir.mkdir(parents=True, exist_ok=True)
        temp_path = self.upload_dir / f".terminal-paste-{secrets.token_urlsafe(18)}.tmp"
        total = 0
        try:
            with temp_path.open("xb") as output:
                os.chmod(temp_path, 0o600)
                while True:
                    chunk = await upload.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > self.max_bytes:
                        raise ImagePasteError(413, "image too large")
                    output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
            if total == 0:
                raise ImagePasteError(415, "empty image")
            return temp_path
        except BaseException:
            try:
                temp_path.unlink()
            except FileNotFoundError:
                pass
            raise

    @staticmethod
    def _mime_matches(client_mime: str, actual_mime: str) -> bool:
        client = str(client_mime or "").lower()
        actual = str(actual_mime or "").lower()
        if client == actual:
            return True
        return {client, actual} <= {"image/heic", "image/heif"}

    async def process_upload(self, upload: UploadFile, mode: str) -> dict[str, Any]:
        if mode not in {"path", "native"}:
            raise ImagePasteError(400, "mode must be path or native")
        async with self._lock:
            temp_path = await self._write_upload(upload)
            final_path: Path | None = None
            prepared_cleanup: tuple[int, str] | None = None
            try:
                inspection = await self.helper.inspect(temp_path)
                if not self._mime_matches(getattr(upload, "content_type", ""), inspection.mime):
                    raise ImagePasteError(415, "image content does not match declared type")
                if inspection.width > 40_000 or inspection.height > 40_000:
                    raise ImagePasteError(415, "image dimensions too large")
                if inspection.width * inspection.height > 100_000_000:
                    raise ImagePasteError(415, "image pixel count too large")
                if inspection.extension not in {"png", "jpg", "gif", "webp", "tiff", "heic", "heif"}:
                    raise ImagePasteError(415, "unsupported image format")

                final_path = self.upload_dir / (
                    f"terminal-paste-{secrets.token_urlsafe(24)}.{inspection.extension}"
                )
                os.replace(temp_path, final_path)
                os.chmod(final_path, 0o644)
                paste_id = secrets.token_urlsafe(24)
                result: dict[str, Any] = {
                    "ok": True,
                    "abs_path": str(final_path),
                    "paste_id": paste_id,
                    "clipboard_prepared": False,
                }
                if mode == "native":
                    prepared = await self.helper.prepare(final_path)
                    change_count = int(prepared.get("change_count"))
                    restore_text_b64 = str(prepared.get("restore_text_b64") or "")
                    prepared_cleanup = (change_count, restore_text_b64)
                    lease = ClipboardLease(
                        change_count=change_count,
                        restore_text_b64=restore_text_b64,
                    )
                    self._leases[paste_id] = lease
                    lease.task = asyncio.create_task(self._fallback_clear(paste_id))
                    result["clipboard_prepared"] = True
                    result["change_count"] = change_count
                return result
            except BaseException:
                if prepared_cleanup is not None:
                    try:
                        await self.helper.clear(*prepared_cleanup)
                    except BaseException:
                        pass
                try:
                    temp_path.unlink()
                except FileNotFoundError:
                    pass
                if final_path is not None:
                    try:
                        final_path.unlink()
                    except FileNotFoundError:
                        pass
                raise

    async def _clear_locked(self, paste_id: str, *, fallback: bool) -> dict[str, Any]:
        lease = self._leases.get(paste_id)
        if lease is None:
            return {"ok": True, "paste_id": paste_id, "cleared": False, "stale": True}
        try:
            result = await self.helper.clear(lease.change_count, lease.restore_text_b64)
        except BaseException:
            if fallback:
                self._leases.pop(paste_id, None)
            raise
        self._leases.pop(paste_id, None)
        current = asyncio.current_task()
        if lease.task is not None and lease.task is not current and not lease.task.done():
            lease.task.cancel()
        return {
            "ok": True,
            "paste_id": paste_id,
            "cleared": bool(result.get("cleared")),
            "stale": False,
        }

    async def clear(self, paste_id: str) -> dict[str, Any]:
        async with self._lock:
            return await self._clear_locked(str(paste_id or ""), fallback=False)

    async def _fallback_clear(self, paste_id: str) -> None:
        try:
            await asyncio.sleep(self.clear_delay_seconds)
            async with self._lock:
                await self._clear_locked(paste_id, fallback=True)
        except asyncio.CancelledError:
            return
        except Exception:
            # A helper failure must not retain an in-memory lease forever.
            async with self._lock:
                self._leases.pop(paste_id, None)

    async def close(self) -> None:
        tasks = [lease.task for lease in self._leases.values() if lease.task is not None]
        self._leases.clear()
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


def build_terminal_image_paste_router(
    service: TerminalImagePasteService | None = None,
) -> APIRouter:
    router = APIRouter(tags=["terminal-image-paste"])
    paste_service = service or TerminalImagePasteService(
        upload_dir=Path(os.environ.get("TERM_IMAGE_PASTE_DIR", str(DEFAULT_UPLOAD_DIR))),
        max_bytes=int(os.environ.get("TERM_IMAGE_PASTE_MAX_BYTES", str(DEFAULT_MAX_BYTES))),
        clear_delay_seconds=min(
            DEFAULT_CLEAR_DELAY_SECONDS,
            max(0.1, float(os.environ.get("TERM_IMAGE_PASTE_CLEAR_SECONDS", "5"))),
        ),
    )

    @router.post("/term/image-paste")
    async def image_paste(request: Request):
        try:
            form = await request.form()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="multipart form required") from exc
        pairs = list(form.multi_items())
        keys = [str(key) for key, _value in pairs]
        uploads = [value for _key, value in pairs if isinstance(value, UploadFile)]
        if sorted(keys) != ["file", "mode"]:
            for candidate in uploads:
                await candidate.close()
            raise HTTPException(status_code=400, detail="multipart fields must be exactly file and mode")
        upload = form.get("file")
        mode = form.get("mode")
        if not isinstance(upload, UploadFile) or not isinstance(mode, str):
            for candidate in uploads:
                await candidate.close()
            raise HTTPException(status_code=400, detail="invalid multipart fields")
        try:
            result = await paste_service.process_upload(upload, mode)
        except ImagePasteError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
        finally:
            await upload.close()
        return {
            "ok": True,
            "abs_path": result["abs_path"],
            "paste_id": result["paste_id"],
            "clipboard_prepared": result["clipboard_prepared"],
        }

    @router.post("/term/image-paste/clear")
    async def image_paste_clear(request: Request):
        try:
            body = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="JSON body required") from exc
        if not isinstance(body, dict) or set(body) != {"paste_id"}:
            raise HTTPException(status_code=400, detail="paste_id is required")
        paste_id = str(body.get("paste_id") or "")
        if not paste_id or len(paste_id) > 128:
            raise HTTPException(status_code=400, detail="invalid paste_id")
        try:
            return await paste_service.clear(paste_id)
        except ImagePasteError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    router.paste_service = paste_service  # type: ignore[attr-defined]
    return router


__all__ = [
    "ImageInspection",
    "ImagePasteError",
    "SubprocessPasteboardHelper",
    "TerminalImagePasteService",
    "build_terminal_image_paste_router",
]
