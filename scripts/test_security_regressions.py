#!/usr/bin/env python3
"""Behavioral regressions for preview, file deletion and cookie write boundaries."""
import asyncio
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "file-server"))
from routers.auth import install_auth_middleware
from routers.files import build_files_router
from routers.proxy import build_proxy_router
from routers.terminal_bridge import build_terminal_bridge_router
from services.auth import PortalAuth


class SecurityRegressions(unittest.IsolatedAsyncioTestCase):
    async def test_preview_endpoint_is_retired_even_for_existing_html(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            document = root / "preview.html"
            document.write_text("<script>window.previewExecuted=true</script>")
            app = FastAPI()
            app.include_router(build_proxy_router())
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
                for url in [document.as_uri(), "http://127.0.0.1:3002/ping"]:
                    response = await client.get("/proxy", params={"url": url})
                    self.assertEqual(response.status_code, 410)
                    self.assertNotIn("<script>", response.text)

    async def test_delete_link_preserves_target_and_deletes_selected_entry(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            original = root / "original.txt"
            original.write_text("keep")
            alias = root / "alias.txt"
            alias.symlink_to(original)
            empty = root / "empty"
            empty.mkdir()
            folder_alias = root / "folder-alias"
            folder_alias.symlink_to(empty, target_is_directory=True)
            with patch("routers.files.get_settings", return_value=SimpleNamespace(file_root=root)):
                app = FastAPI()
                app.include_router(build_files_router())
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
                for name in ["alias.txt", "folder-alias"]:
                    response = await client.delete("/rm", params={"path": name})
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertFalse((root / name).is_symlink())
                self.assertEqual(original.read_text(), "keep")
                self.assertTrue(empty.is_dir())
                response = await client.delete("/rm", params={"path": "../"})
                self.assertEqual(response.status_code, 403)

    async def test_cookie_write_rejects_sibling_origin_and_preserves_lan_port(self):
        auth = SimpleNamespace(cookie_name="session", valid_token=lambda _: True,
                               trusted_bypass=lambda _: False,
                               normalize_origin=PortalAuth.normalize_origin,
                               request_origin=lambda request: str(request.base_url).rstrip("/"))
        app = FastAPI()
        install_auth_middleware(app, auth)

        @app.post("/write")
        async def write():
            return {"ok": True}

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://mini.local:3000") as client:
            for origin, expected in [("http://mini.local:3000", 200), ("http://mini.local", 403),
                                     ("https://untrusted.example.com", 403), ("null", 403)]:
                response = await client.post("/write", headers={"Origin": origin})
                self.assertEqual(response.status_code, expected, origin)

    async def test_prompt_artifact_is_private_exclusive_and_not_a_screenshot(self):
        from routers import prompt_artifacts
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "private-prompts"
            app = FastAPI()
            app.include_router(prompt_artifacts.router)
            with patch.object(prompt_artifacts, "ARTIFACT_ROOT", root):
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
                    name = "mini-prompt-20260905000000-abcdef123.txt"
                    first = await client.post("/prompt-artifacts", files={"file": (name, "完整任务", "text/plain")})
                    self.assertEqual(first.status_code, 200)
                    self.assertEqual(first.json()["rel_path"], "prompt-artifacts/" + name)
                    self.assertEqual((root / name).read_text(), "完整任务")
                    self.assertEqual((root / name).stat().st_mode & 0o777, 0o600)
                    collision = await client.post("/prompt-artifacts", files={"file": (name, "overwrite", "text/plain")})
                    self.assertEqual(collision.status_code, 409)
                    self.assertEqual((root / name).read_text(), "完整任务")
                    traversal = await client.post("/prompt-artifacts", files={"file": ("../" + name, "bad", "text/plain")})
                    self.assertEqual(traversal.status_code, 400)
                    self.assertFalse(list(root.glob(".upload-*")))

    async def test_choice_text_requires_current_screen_and_never_submits(self):
        from services.pane_submission import choice_screen_token, send_choice_keys_serialized
        from unittest.mock import AsyncMock
        terminal = SimpleNamespace(read=AsyncMock(return_value={"text":"Choose your answer", "revision":3}), send=AsyncMock(return_value={"ok":True}), keys=AsyncMock())
        token = choice_screen_token("p1", "Choose your answer")
        await send_choice_keys_serialized(terminal, "p1", [], choice_text="自定义回答", expected_revision=3, expected_screen_token=token)
        terminal.send.assert_awaited_once_with("p1", "自定义回答", False)
        terminal.keys.assert_not_awaited()
        terminal.send.reset_mock()
        for text, revision in [("answer", 2), ("answer\nnext command", 3), ("answer\x1b", 3)]:
            with self.assertRaises(Exception):
                await send_choice_keys_serialized(terminal, "p1", [], choice_text=text, expected_revision=revision, expected_screen_token=token)
        terminal.send.assert_not_awaited()

    def test_revoked_session_cannot_continue_writing_an_open_terminal(self):
        valid = {"value": True}
        accepted = []

        class Session:
            mode = "observe"

            def __init__(self):
                self.frames = asyncio.Queue()

            async def next_frame(self):
                return await self.frames.get()

            async def send(self, payload):
                accepted.append(payload)
                await self.frames.put({"type": "accepted"})
                return False

            async def close(self):
                pass

        class Manager:
            async def open(self, *args, **kwargs):
                return Session()

        app = FastAPI()
        app.include_router(build_terminal_bridge_router(
            Manager(), cookie_name="session", validate_token=lambda _: valid["value"],
            trusted_bypass=lambda _: False,
        ))
        with TestClient(app) as client:
            with client.websocket_connect("/term/runtime/terminal/herdr:test:w1:p1",
                                          headers={"Origin": "http://testserver"}) as ws:
                self.assertEqual(ws.receive_json()["type"], "terminal.ready")
                ws.send_json({"type": "terminal.input", "text": "before"})
                self.assertEqual(ws.receive_json()["type"], "accepted")
                valid["value"] = False
                ws.send_json({"type": "terminal.input", "text": "after"})
                with self.assertRaises(WebSocketDisconnect) as closed:
                    ws.receive_json()
                self.assertEqual(closed.exception.code, 4401)
        self.assertEqual([p["text"] for p in accepted], ["before"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
