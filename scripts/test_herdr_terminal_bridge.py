#!/usr/bin/env python3
"""Contract tests for the Phase 4 Herdr terminal bridge."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import plistlib
import runpy
import sys
import tempfile
import tty
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from core.config import Settings  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from routers.terminal_bridge import (  # noqa: E402
    _origin_allowed,
    _terminal_input_submits,
    build_terminal_bridge_router,
)
from runtime.registry import RuntimeRegistry  # noqa: E402
from services.herdr_terminal_bridge import (  # noqa: E402
    HerdrTerminalBridgeManager,
    TerminalBridgeError,
    TerminalBridgeLimits,
)
from services.terminal import TerminalService  # noqa: E402
from starlette.websockets import WebSocketDisconnect  # noqa: E402


class FakeWriter:
    def __init__(self) -> None:
        self.data = bytearray()
        self.closed = False

    def write(self, data: bytes) -> None:
        self.data.extend(data)

    async def drain(self) -> None:
        return None

    def close(self) -> None:
        self.closed = True


class FakeProcess:
    def __init__(self, lines: list[dict] | None = None, *, returncode: int | None = None) -> None:
        self.stdin = FakeWriter()
        self.stdout = asyncio.StreamReader()
        self.stderr = asyncio.StreamReader()
        for line in lines or []:
            self.stdout.feed_data(json.dumps(line).encode() + b"\n")
        self.stdout.feed_eof()
        self.stderr.feed_eof()
        self.returncode = returncode
        self.terminated = False
        self.killed = False

    async def wait(self) -> int:
        if self.returncode is None:
            self.returncode = 0
        return self.returncode

    def terminate(self) -> None:
        self.terminated = True
        self.returncode = 0

    def kill(self) -> None:
        self.killed = True
        self.returncode = -9


class BlockingProcess(FakeProcess):
    def __init__(self) -> None:
        super().__init__()
        self.wait_started = asyncio.Event()
        self.exited = asyncio.Event()

    async def wait(self) -> int:
        self.wait_started.set()
        await self.exited.wait()
        self.returncode = 0
        return self.returncode

    def terminate(self) -> None:
        self.terminated = True

    def kill(self) -> None:
        self.killed = True
        self.exited.set()


class HerdrBridgeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.binary = root / "herdr"
        self.socket = root / "herdr.sock"
        self.binary.write_text("fixture", encoding="utf-8")
        self.socket.write_text("fixture", encoding="utf-8")
        self.processes: list[FakeProcess] = []
        self.calls: list[tuple[tuple, dict]] = []

        async def spawn(*args, **kwargs):
            process = FakeProcess()
            self.calls.append((args, kwargs))
            self.processes.append(process)
            return process

        self.manager = HerdrTerminalBridgeManager(
            self.binary,
            session_name="remote-code",
            socket_path=self.socket,
            limits=TerminalBridgeLimits(max_clients=4, max_frame_bytes=1024, max_input_bytes=32),
            spawn=spawn,
        )

    async def asyncTearDown(self) -> None:
        await self.manager.close_all()
        self.temp.cleanup()

    async def test_one_writer_observer_fallback_and_explicit_takeover(self) -> None:
        controller = await self.manager.open("herdr:remote-code:w1:p1", cols=100, rows=30)
        observer = await self.manager.open("herdr:remote-code:w1:p1", cols=80, rows=24)
        takeover = await self.manager.open("herdr:remote-code:w1:p1", cols=90, rows=28, takeover=True)
        self.assertEqual((controller.mode, observer.mode, takeover.mode), ("observe", "observe", "control"))
        with self.assertRaisesRegex(TerminalBridgeError, "observe-only"):
            await controller.send({"type": "terminal.input", "text": "stale writer"})
        self.assertIn("control", self.calls[0][0])
        self.assertIn("observe", self.calls[1][0])
        self.assertNotIn("--takeover", self.calls[0][0])
        self.assertIn("--takeover", self.calls[2][0])
        await takeover.close()
        await observer.close()
        await controller.close()

    async def test_frames_and_commands_match_pinned_v080_protocol(self) -> None:
        session = await self.manager.open("herdr:remote-code:w1:p1", cols=100, rows=30)
        session.process.stdout = asyncio.StreamReader()
        session.process.stdout.feed_data(json.dumps({
            "type": "terminal.frame",
            "seq": 7,
            "encoding": "ansi",
            "width": 100,
            "height": 30,
            "full": True,
            "bytes": base64.b64encode(b"\x1b[31mhello").decode(),
        }).encode() + b"\n")
        session.process.stdout.feed_eof()
        frame = await session.next_frame()
        self.assertEqual(frame["seq"], 7)
        self.assertEqual(base64.b64decode(frame["bytes"]), b"\x1b[31mhello")

        await session.send({"type": "terminal.input", "text": "hello\n"})
        await session.send({"type": "terminal.resize", "cols": 120, "rows": 40})
        await session.send({"type": "terminal.scroll", "direction": "up", "lines": 3})
        commands = [json.loads(line) for line in bytes(session.process.stdin.data).splitlines()]
        self.assertEqual(commands[0], {"type": "terminal.input", "text": "hello\n"})
        self.assertEqual(commands[1]["cols"], 120)
        self.assertEqual(commands[2], {
            "type": "terminal.scroll", "direction": "up", "lines": 3, "source": "wheel",
        })

    async def test_controller_state_and_submit_bytes_are_queue_visible(self) -> None:
        pane_id = "herdr:remote-code:w1:p1"
        controller = await self.manager.open(pane_id, cols=80, rows=24)
        self.assertTrue(await self.manager.has_controller(pane_id))
        self.assertTrue(_terminal_input_submits({"type": "terminal.input", "text": "\r"}))
        self.assertTrue(_terminal_input_submits({
            "type": "terminal.input",
            "bytes": base64.b64encode(b"\n").decode(),
        }))
        self.assertFalse(_terminal_input_submits({"type": "terminal.input", "text": "draft"}))
        await controller.close()
        self.assertFalse(await self.manager.has_controller(pane_id))

    async def test_limits_prefixed_identity_and_observe_only_are_enforced(self) -> None:
        # Multi-session: foreign named sessions are allowed by id shape, but their
        # socket must exist. Canary has no fixture socket → explicit unavailable.
        with self.assertRaisesRegex(TerminalBridgeError, r"runtime-prefixed Herdr pane id"):
            await self.manager.open("tmux:remote-code:w1:p1", cols=80, rows=24)
        with self.assertRaisesRegex(TerminalBridgeError, r"unavailable"):
            await self.manager.open("herdr:remote-code-canary:w1:p1", cols=80, rows=24)
        controller = await self.manager.open("herdr:remote-code:w1:p1", cols=80, rows=24)
        observer = await self.manager.open("herdr:remote-code:w1:p1", cols=80, rows=24)
        with self.assertRaisesRegex(TerminalBridgeError, "observe-only"):
            await observer.send({"type": "terminal.input", "text": "no"})
        with self.assertRaisesRegex(TerminalBridgeError, "exceeds limit"):
            await controller.send({"type": "terminal.input", "text": "x" * 33})
        with self.assertRaisesRegex(TerminalBridgeError, "dimensions"):
            await controller.send({"type": "terminal.resize", "cols": 0, "rows": 24})
        await observer.close()
        await controller.close()

    async def test_disconnect_releases_controller_and_only_stops_bridge_cli(self) -> None:
        first = await self.manager.open("herdr:remote-code:w1:p1", cols=80, rows=24)
        process = first.process
        await first.close()
        second = await self.manager.open("herdr:remote-code:w1:p1", cols=80, rows=24)
        self.assertEqual(second.mode, "control")
        self.assertIn(b'"terminal.release"', bytes(process.stdin.data))
        self.assertFalse(process.killed)
        await second.close()

    async def test_full_session_tui_uses_exact_named_attach_command(self) -> None:
        calls: list[tuple[tuple, dict]] = []
        slave_fds: list[int] = []

        async def spawn_pty(*args, **kwargs):
            master_fd, slave_fd = os.openpty()
            tty.setraw(slave_fd)
            os.set_blocking(master_fd, False)
            os.set_blocking(slave_fd, False)
            calls.append((args, kwargs))
            slave_fds.append(slave_fd)
            return FakeProcess(), master_fd

        manager = HerdrTerminalBridgeManager(
            self.binary,
            session_name="remote-code",
            socket_path=self.socket,
            limits=TerminalBridgeLimits(max_clients=4, max_frame_bytes=1024, max_input_bytes=32),
            pty_spawn=spawn_pty,
        )
        try:
            with patch("core.config.socket_path_for_session", return_value=self.socket):
                remote = await manager.open_session("remote-code", cols=100, rows=30)
                default = await manager.open_session("default", cols=80, rows=24)
            self.assertEqual(calls[0][0], (str(self.binary), "session", "attach", "remote-code"))
            self.assertEqual(calls[1][0], (str(self.binary), "session", "attach", "default"))
            self.assertNotIn("terminal", calls[0][0])
            for _args, kwargs in calls:
                child_env = kwargs["env"]
                for inherited in (
                    "HERDR_ENV", "HERDR_PANE_ID", "HERDR_TAB_ID",
                    "HERDR_WORKSPACE_ID", "HERDR_SOCKET_PATH", "HERDR_SESSION",
                ):
                    self.assertNotIn(inherited, child_env)
            os.write(slave_fds[0], b"\x1b[?1049hHERDR-TUI")
            frame = await asyncio.wait_for(remote.next_frame(), timeout=1)
            self.assertEqual(base64.b64decode(frame["bytes"]), b"\x1b[?1049hHERDR-TUI")
            await remote.send({"type": "terminal.input", "text": "h"})
            self.assertEqual(os.read(slave_fds[0], 1), b"h")
            self.assertEqual((await manager.status())["session_clients"], 2)
            await remote.close()
            await default.close()
            self.assertEqual((await manager.status())["clients"], 0)
        finally:
            await manager.close_all()
            for fd in slave_fds:
                os.close(fd)

    async def test_concurrent_pane_open_reserves_the_global_client_slot(self) -> None:
        spawn_started = asyncio.Event()
        allow_spawn = asyncio.Event()
        spawn_count = 0

        async def delayed_spawn(*_args, **_kwargs):
            nonlocal spawn_count
            spawn_count += 1
            spawn_started.set()
            await allow_spawn.wait()
            return FakeProcess()

        manager = HerdrTerminalBridgeManager(
            self.binary,
            session_name="remote-code",
            socket_path=self.socket,
            limits=TerminalBridgeLimits(max_clients=1, max_frame_bytes=1024),
            spawn=delayed_spawn,
        )
        first_task = asyncio.create_task(
            manager.open("herdr:remote-code:w1:p1", cols=80, rows=24)
        )
        try:
            await asyncio.wait_for(spawn_started.wait(), timeout=1)
            with self.assertRaisesRegex(TerminalBridgeError, "client limit"):
                await manager.open("herdr:remote-code:w1:p2", cols=80, rows=24)
            self.assertEqual(spawn_count, 1)
            self.assertEqual((await manager.status())["opening_clients"], 1)
            allow_spawn.set()
            first = await asyncio.wait_for(first_task, timeout=1)
            self.assertEqual((await manager.status())["clients"], 1)
            await first.close()
            self.assertEqual((await manager.status())["opening_clients"], 0)
        finally:
            allow_spawn.set()
            if not first_task.done():
                first_task.cancel()
            await asyncio.gather(first_task, return_exceptions=True)
            await manager.close_all()

    async def test_cancel_after_pty_spawn_closes_unregistered_process_and_slot(self) -> None:
        allow_spawn = asyncio.Event()
        spawn_started = asyncio.Event()
        spawned = asyncio.Event()
        process = FakeProcess()
        master_fd = -1

        async def delayed_pty_spawn(*_args, **_kwargs):
            nonlocal master_fd
            spawn_started.set()
            await allow_spawn.wait()
            master_fd, slave_fd = os.openpty()
            os.close(slave_fd)
            spawned.set()
            return process, master_fd

        manager = HerdrTerminalBridgeManager(
            self.binary,
            session_name="remote-code",
            socket_path=self.socket,
            limits=TerminalBridgeLimits(max_clients=1, max_frame_bytes=1024),
            pty_spawn=delayed_pty_spawn,
        )
        task = asyncio.create_task(manager.open_session("remote-code", cols=80, rows=24))
        await asyncio.wait_for(spawn_started.wait(), timeout=1)
        await manager._lock.acquire()
        try:
            allow_spawn.set()
            await asyncio.wait_for(spawned.wait(), timeout=1)
            await asyncio.sleep(0)
            task.cancel()
        finally:
            manager._lock.release()
        with self.assertRaises(asyncio.CancelledError):
            await task
        status = await manager.status()
        self.assertEqual(status["clients"], 0)
        self.assertEqual(status["opening_clients"], 0)
        self.assertTrue(process.terminated)
        with self.assertRaises(OSError):
            os.fstat(master_fd)

    async def test_cancelled_close_finishes_cleanup_and_remains_awaitable(self) -> None:
        process = BlockingProcess()
        master_fd = -1

        async def blocking_pty_spawn(*_args, **_kwargs):
            nonlocal master_fd
            master_fd, slave_fd = os.openpty()
            os.close(slave_fd)
            return process, master_fd

        manager = HerdrTerminalBridgeManager(
            self.binary,
            session_name="remote-code",
            socket_path=self.socket,
            limits=TerminalBridgeLimits(
                max_clients=1,
                max_frame_bytes=1024,
                close_timeout_seconds=1,
            ),
            pty_spawn=blocking_pty_spawn,
        )
        session = await manager.open_session("remote-code", cols=80, rows=24)
        close_task = asyncio.create_task(session.close())
        await asyncio.wait_for(process.wait_started.wait(), timeout=1)
        close_task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await close_task
        self.assertEqual((await manager.status())["clients"], 1)
        process.exited.set()
        await asyncio.wait_for(session.close(), timeout=1)
        self.assertEqual((await manager.status())["clients"], 0)
        with self.assertRaises(OSError):
            os.fstat(master_fd)


class OriginAndPolicyTests(unittest.IsolatedAsyncioTestCase):
    def test_origin_must_match_host_or_allowlist(self) -> None:
        same = SimpleNamespace(
            headers={"origin": "https://remote.example.com", "host": "remote.example.com"},
            client=SimpleNamespace(host="203.0.113.10"),
        )
        cross = SimpleNamespace(
            headers={"origin": "https://evil.example", "host": "remote.example.com"},
            client=SimpleNamespace(host="203.0.113.10"),
        )
        local = SimpleNamespace(headers={"host": "127.0.0.1:3002"}, client=SimpleNamespace(host="127.0.0.1"))
        self.assertTrue(_origin_allowed(same, ()))
        self.assertFalse(_origin_allowed(cross, ()))
        self.assertTrue(_origin_allowed(cross, ("https://evil.example",)))
        self.assertTrue(_origin_allowed(local, ()))

    def test_herdr_only_environment_switches_are_bounded(self) -> None:
        settings = Settings.from_environment({
            "TERMINAL_RUNTIME_ENABLED": "herdr",
            "TERMINAL_RUNTIME_DEFAULT": "herdr",
            "HERDR_SESSION": "remote-code",
            "HERDR_WORKSPACE_ZDOTDIR": "/fixture/herdr-zdotdir",
            "HERDR_TERMINAL_BRIDGE_ENABLED": "1",
            "HERDR_TERMINAL_BRIDGE_MAX_CLIENTS": "9999",
        })
        self.assertEqual(settings.terminal_runtime_default, "herdr")
        self.assertEqual(settings.herdr_session, "remote-code")
        self.assertEqual(settings.herdr_workspace_zdotdir, Path("/fixture/herdr-zdotdir"))
        self.assertTrue(settings.herdr_terminal_bridge_enabled)
        self.assertEqual(settings.herdr_terminal_bridge_max_clients, 128)


class WebSocketAuthTests(unittest.TestCase):
    class Session:
        mode = "control"

        def __init__(self, *, session_name: str = "") -> None:
            self.closed = False
            self.session_name = session_name

        async def next_frame(self):
            return {"type": "terminal.closed", "reason": "fixture complete"}

        async def send(self, _payload):
            return True

        async def close(self):
            self.closed = True

    class Manager:
        def __init__(self) -> None:
            self.opened = []
            self.opened_sessions = []

        async def open(self, pane_id, **kwargs):
            self.opened.append((pane_id, kwargs))
            return WebSocketAuthTests.Session()

        async def open_session(self, session_name, **kwargs):
            self.opened_sessions.append((session_name, kwargs))
            return WebSocketAuthTests.Session(session_name=session_name)

        async def status(self):
            return {"clients": 0}

    def test_input_ack_follows_delivery_and_preserves_all_text_without_replay(self) -> None:
        delivered = []
        class LiveSession(self.Session):
            async def next_frame(self):
                await asyncio.Event().wait()
            async def send(self, payload):
                delivered.append(payload["text"])
                return False
        async def open_session(_name, **_kwargs):
            return LiveSession()
        self.manager.open_session = open_session
        with self.client.websocket_connect(
            "/term/runtime/terminal/session/fixture", headers={"cookie": "portal_auth=valid-fixture", "origin": "http://testserver"}
        ) as ws:
            self.assertTrue(ws.receive_json()["input_ack"])
            text = "aZ019 !@#$%^&*()_+-=[]{};:,.?/你好🙂\x7f"
            for number, char in enumerate(text, 1):
                ws.send_json({"type": "terminal.input", "text": char, "input_id": number})
                self.assertEqual(ws.receive_json(), {"type": "terminal.input_ack", "input_id": number})
                self.assertEqual(delivered[-1], char)
            self.assertEqual("".join(delivered), text)

    def setUp(self) -> None:
        self.manager = self.Manager()
        app = FastAPI()
        app.include_router(build_terminal_bridge_router(
            self.manager,
            cookie_name="portal_auth",
            validate_token=lambda token: token == "valid-fixture",
            trusted_bypass=lambda _request: False,
        ))
        self.client = TestClient(app)

    def test_websocket_requires_portal_cookie(self) -> None:
        with self.assertRaises(WebSocketDisconnect) as caught:
            with self.client.websocket_connect(
                "/term/runtime/terminal/herdr:remote-code:w1:p1",
                headers={"origin": "http://testserver"},
            ):
                pass
        self.assertEqual(caught.exception.code, 4401)
        self.assertEqual(self.manager.opened, [])

    def test_status_requires_portal_cookie(self) -> None:
        response = self.client.get("/term/runtime/terminal/status")
        self.assertEqual(response.status_code, 401)
        self.client.cookies.set("portal_auth", "valid-fixture")
        response = self.client.get("/term/runtime/terminal/status")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"clients": 0})

    def test_authenticated_same_origin_websocket_opens_bridge(self) -> None:
        self.client.cookies.set("portal_auth", "valid-fixture")
        with self.client.websocket_connect(
            "/term/runtime/terminal/herdr:remote-code:w1:p1?cols=90&rows=28",
            headers={"origin": "http://testserver"},
        ) as websocket:
            self.assertEqual(websocket.receive_json()["type"], "terminal.ready")
            self.assertEqual(websocket.receive_json()["type"], "terminal.closed")
        self.assertEqual(self.manager.opened[0][0], "herdr:remote-code:w1:p1")
        self.assertEqual(self.manager.opened[0][1]["cols"], 90)

    def test_authenticated_session_websocket_attaches_full_named_tui(self) -> None:
        self.client.cookies.set("portal_auth", "valid-fixture")
        with self.client.websocket_connect(
            "/term/runtime/terminal/session/default?cols=88&rows=27",
            headers={"origin": "http://testserver"},
        ) as websocket:
            ready = websocket.receive_json()
            self.assertEqual(ready["type"], "terminal.ready")
            self.assertEqual(ready["target"], "session")
            self.assertEqual(ready["session_name"], "default")
            self.assertEqual(websocket.receive_json()["type"], "terminal.closed")
        self.assertEqual(self.manager.opened_sessions, [("default", {"cols": 88, "rows": 27})])
        self.assertEqual(self.manager.opened, [])


class DeploymentSurfaceTests(unittest.TestCase):
    def test_bridge_schema_tracks_bounded_wire_contract(self) -> None:
        schema = json.loads(
            (ROOT / "docs/schemas/herdr-terminal-bridge-v1.schema.json").read_text(encoding="utf-8")
        )
        definitions = schema["$defs"]
        self.assertEqual(definitions["resize"]["properties"]["cols"]["maximum"], 1000)
        self.assertEqual(definitions["resize"]["properties"]["rows"]["maximum"], 500)
        self.assertEqual(definitions["scroll"]["properties"]["lines"]["maximum"], 1000)
        self.assertEqual(definitions["ready"]["properties"]["pane_id"]["pattern"], "^herdr:remote-code:.+$")
        self.assertEqual(definitions["frame"]["properties"]["encoding"]["const"], "ansi")
        client_refs = {item["$ref"] for item in definitions["clientMessage"]["oneOf"]}
        server_refs = {item["$ref"] for item in definitions["serverMessage"]["oneOf"]}
        self.assertEqual(client_refs, {
            "#/$defs/inputText", "#/$defs/inputBytes", "#/$defs/resize",
            "#/$defs/scroll", "#/$defs/release",
        })
        self.assertEqual(server_refs, {
            "#/$defs/ready", "#/$defs/frame", "#/$defs/closed", "#/$defs/error",
        })

    def test_live_smoke_matches_rendered_ansi_frames_not_empty_pane_read(self) -> None:
        source = (ROOT / "scripts/herdr-terminal-bridge-live-smoke.py").read_text(encoding="utf-8")
        self.assertIn('f"ZDOTDIR={HERDR_WORKSPACE_ZDOTDIR}"', source)
        controller = source.index("controller = await manager.open")
        first_frame = source.index("await wait_for_frame(controller", controller)
        marker = source.index("await wait_for_marker(controller", controller)
        self.assertLess(controller, first_frame)
        self.assertLess(first_frame, marker)
        self.assertNotIn('"pane", "read"', source)
        namespace = runpy.run_path(str(ROOT / "scripts/herdr-terminal-bridge-live-smoke.py"))
        visible = namespace["_visible_terminal_bytes"](
            b"\x1b[1;1HM\x1b[1;2HA\x1b[1;3HR\x1b[1;4HK\x1b[0m"
        )
        self.assertIn(b"MARK", visible)

    def test_nginx_authenticates_herdr_bridge_and_host_shell(self) -> None:
        config = (ROOT / "terminal-web/nginx.conf").read_text(encoding="utf-8")
        self.assertIn("location = /devices.json", config)
        self.assertIn("location = /terminal-v2", config)
        self.assertIn("location ^~ /files-api/term/runtime/terminal/", config)
        bridge = config.split("location ^~ /files-api/term/runtime/terminal/", 1)[1].split("location", 1)[0]
        for directive in (
            "auth_request /portal-auth/check;",
            "proxy_set_header Host $http_host;",
            "proxy_set_header Upgrade $http_upgrade;",
            'proxy_set_header Connection "upgrade";',
            "limit_conn terminal_bridge_conn 4;",
        ):
            self.assertIn(directive, bridge)
        self.assertNotIn("proxy_set_header Host $host;", bridge)
        self.assertIn("location = /terminal {", config)
        self.assertIn("location /ttyd/ {", config)
        host_shell = config.split("location /ttyd/ {", 1)[1].split("location", 1)[0]
        for directive in (
            "auth_request /portal-auth/check;",
            "error_page 401 = @portal_login_redirect;",
            "proxy_pass http://127.0.0.1:7681/;",
            "proxy_set_header Upgrade $http_upgrade;",
            'proxy_set_header Connection "upgrade";',
        ):
            self.assertIn(directive, host_shell)

    def test_herdr_zdotdir_keeps_stable_agent_path_order(self) -> None:
        shell_template = (ROOT / "scripts/herdr-zdotdir.zsh").read_text(encoding="utf-8")
        zprofile_case = shell_template.split(".zprofile)", 1)[1].split(";;", 1)[0]
        self.assertIn('export PATH="$HOME/bin:$HOME/.local/bin:', zprofile_case)


if __name__ == "__main__":
    unittest.main(verbosity=2)
