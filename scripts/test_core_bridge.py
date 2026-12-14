#!/usr/bin/env python3
"""Core transport: early paint, credit, uncertain disconnect and Web ownership."""
import asyncio
import json
import struct
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "file-server"))
from runtime.core_client import CoreClient, HEADER
from runtime.errors import RuntimeUnavailableError
from services.core_terminal_bridge import CoreBridgeManager
from services.herdr_terminal_bridge import TerminalBridgeError, TerminalBridgeLimits


class Process:
    def __init__(self):
        self.stdin = self
        self.stdout = asyncio.StreamReader()
        self.returncode = None
        self.writes = []
        self.stdout.feed_data(b'{"result":{"generation":1,"framed":true,"version":"0.1.17"}}\n')

    def write(self, data):
        self.writes.append(data)

    async def drain(self):
        pass

    def terminate(self):
        self.returncode = 0
        self.stdout.feed_eof()

    async def wait(self):
        return self.returncode

    def feed(self, channel, kind, data):
        self.stdout.feed_data(HEADER.pack(channel, kind, len(data)) + data)


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_early_paint_credit_and_late_close_do_not_leak_channels(self):
        process = Process()
        with patch("asyncio.create_subprocess_exec", return_value=process):
            client = CoreClient(Path("/tmp/hc"))
            await client.connect()
            request = asyncio.create_task(client.call("terminal.attach", {"terminal": "t1"}))
            await asyncio.sleep(0)
            process.feed(7, 0, b"paint")
            process.feed(0, 0, json.dumps({"id": 1, "result": {"channel": 7}}).encode())
            self.assertEqual(await request, {"channel": 7})
            self.assertEqual(await client.receive(7), (0, b"paint"))
            self.assertEqual(process.writes[-1], HEADER.pack(7, 1, 4) + struct.pack("<I", 5))
            await client.detach(7)
            process.feed(7, 2, b"closed")
            await asyncio.sleep(0)
            self.assertNotIn(7, client.streams)
            await client.close()

    async def test_disconnect_is_uncertain_and_never_replays_a_write(self):
        process = Process()
        with patch("asyncio.create_subprocess_exec", return_value=process) as spawn:
            client = CoreClient(Path("/tmp/hc"))
            await client.connect()
            request = asyncio.create_task(client.call("terminal.send", {"terminal": "t1", "text": "once"}))
            await asyncio.sleep(0)
            process.stdout.feed_eof()
            with self.assertRaisesRegex(RuntimeUnavailableError, "unconfirmed"):
                await request
            self.assertEqual(spawn.call_count, 1)
            self.assertEqual(len(process.writes), 2)  # hello, one write
            await client.close()


class StreamClient:
    instances = []

    def __init__(self, binary):
        self.frames = []
        self.queue = asyncio.Queue()
        self.closed = False
        self.instances.append(self)

    async def call(self, method, params):
        return {"channel": 1, "terminal": {"cols": 90, "rows": 30}, "resize_notifications": True}

    async def frame(self, *frame):
        if self.closed:
            raise RuntimeUnavailableError("disconnected; delivery unconfirmed")
        self.frames.append(frame)

    async def receive(self, channel):
        return await self.queue.get()

    async def close(self):
        self.closed = True
        self.queue.put_nowait((2, b""))


class Legacy:
    limits = TerminalBridgeLimits(max_clients=4, max_input_bytes=12)

    async def has_controller(self, pane_id):
        return pane_id == "herdr:legacy:p1"

    async def status(self):
        return {"clients": 0, "controllers": 0}

    async def close_all(self):
        pass


class BridgeTests(unittest.IsolatedAsyncioTestCase):
    async def test_legacy_and_core_share_the_global_limit(self):
        from unittest.mock import AsyncMock
        legacy = Legacy()
        legacy.status = AsyncMock(return_value={"clients": 3, "opening_clients": 0})
        with patch("services.core_terminal_bridge.CoreClient", StreamClient):
            manager = CoreBridgeManager(legacy, Path("/tmp/hc"))
            await manager.open("core:core:t1", cols=80, rows=24)
            self.assertEqual((await manager.status())["clients"], 4)
            with self.assertRaisesRegex(TerminalBridgeError, "client limit"):
                await manager.open("core:core:t2", cols=80, rows=24)
            with self.assertRaisesRegex(TerminalBridgeError, "client limit"):
                await manager.open("herdr:legacy:p2", cols=80, rows=24)
            await manager.close_all()

    async def test_socket_close_after_transport_disconnect_is_harmless(self):
        from unittest.mock import AsyncMock
        from starlette.websockets import WebSocketState, WebSocketDisconnect
        from routers.terminal_bridge import _safe_close
        socket = SimpleNamespace(application_state=WebSocketState.CONNECTED, close=AsyncMock(side_effect=WebSocketDisconnect(1006)))
        await _safe_close(socket, 1000)

    async def test_observer_resize_and_explicit_takeover_preserve_queue_contract(self):
        with patch("services.core_terminal_bridge.CoreClient", StreamClient):
            manager = CoreBridgeManager(Legacy(), Path("/tmp/hc"))
            first = await manager.open("core:core:t1", cols=80, rows=24)
            observer = await manager.open("core:core:t1", cols=40, rows=12)
            self.assertEqual(observer.mode, "observe")
            self.assertTrue(await manager.has_controller("core:core:t1"))
            self.assertTrue(await manager.has_controller("herdr:legacy:p1"))
            with self.assertRaisesRegex(TerminalBridgeError, "observe-only"):
                await observer.send({"type": "terminal.input", "text": "no"})
            await observer.send({"type": "terminal.resize", "cols": 40, "rows": 12})
            self.assertEqual(observer.client.frames, [])
            observer.client.queue.put_nowait((3, struct.pack("<HH", 100, 32)))
            self.assertEqual(await observer.next_frame(), {"type": "terminal.dimensions", "width": 100, "height": 32})
            takeover = await manager.open("core:core:t1", cols=80, rows=24, takeover=True)
            self.assertTrue(first.closed)
            with self.assertRaises(TerminalBridgeError):
                await first.send({"type": "terminal.input", "text": "stale"})
            with self.assertRaises(TerminalBridgeError):
                await takeover.send({"type": "terminal.input", "text": "x" * 13})
            with self.assertRaises(TerminalBridgeError):
                await takeover.send({"type": "terminal.input", "bytes": "not base64"})
            await takeover.send({"type": "terminal.input", "text": "中文"})
            self.assertEqual(takeover.client.frames[-1], (1, 0, "中文".encode()))
            await manager.close_all()
            self.assertFalse(await manager.has_controller("core:core:t1"))


if __name__ == "__main__":
    unittest.main()
