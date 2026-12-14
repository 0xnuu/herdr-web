#!/usr/bin/env python3
"""Named-session Herdr EventPump lifecycle regressions."""

from __future__ import annotations

import asyncio
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from events.bus import EventBus  # noqa: E402
from runtime.herdr_event_supervisor import HerdrEventSupervisor  # noqa: E402
from runtime.herdr_session_pool import HerdrSessionPool  # noqa: E402


class FakePump:
    def __init__(self, runtime, _event_bus, *, reconnect_max_ms=30_000):
        self.runtime = runtime
        self.reconnect_max_ms = reconnect_max_ms
        self.start_count = 0
        self.stop_count = 0

    def start(self):
        self.start_count += 1

    async def stop(self):
        self.stop_count += 1


class FakePool:
    primary_session = "remote-code"

    def __init__(self):
        self.discovered = {"remote-code", "default", "qa"}
        self.get_calls: list[str] = []
        self.discard_calls: list[str] = []

    def discover_socket_sessions(self):
        return frozenset(self.discovered)

    async def get(self, session_name):
        self.get_calls.append(session_name)
        return SimpleNamespace(session_name=session_name)

    async def discard(self, session_name):
        self.discard_calls.append(session_name)


class HerdrEventSupervisorTests(unittest.IsolatedAsyncioTestCase):
    async def test_existing_named_sessions_get_exactly_one_pump(self):
        pool = FakePool()
        bus = EventBus(queue_size=32)
        primary = FakePump(SimpleNamespace(session_name="remote-code"), bus)
        created: list[FakePump] = []

        def factory(*args, **kwargs):
            pump = FakePump(*args, **kwargs)
            created.append(pump)
            return pump

        supervisor = HerdrEventSupervisor(
            pool,
            bus,
            primary_pump=primary,
            reconcile_interval=60,
            pump_factory=factory,
        )
        supervisor.start()
        for _ in range(20):
            if supervisor.session_names == frozenset({"remote-code", "default", "qa"}):
                break
            await asyncio.sleep(0.01)

        self.assertEqual(primary.start_count, 1)
        self.assertCountEqual(pool.get_calls, ["default", "qa"])
        self.assertEqual(len(created), 2)
        self.assertTrue(all(pump.start_count == 1 for pump in created))

        await supervisor.reconcile_once()
        self.assertCountEqual(pool.get_calls, ["default", "qa"])
        self.assertEqual(len(created), 2)

        pool.discovered.remove("qa")
        await supervisor.reconcile_once()
        self.assertNotIn("qa", supervisor.session_names)
        self.assertEqual(pool.discard_calls, ["qa"])
        qa_pump = next(pump for pump in created if pump.runtime.session_name == "qa")
        self.assertEqual(qa_pump.stop_count, 1)

        await supervisor.stop()
        self.assertEqual(primary.stop_count, 1)
        default_pump = next(pump for pump in created if pump.runtime.session_name == "default")
        self.assertEqual(default_pump.stop_count, 1)
        self.assertIsNone(supervisor._task)
        self.assertEqual(supervisor.session_names, frozenset())
        await supervisor.stop()
        self.assertEqual(primary.stop_count, 1)
        self.assertEqual(default_pump.stop_count, 1)

    def test_pool_discovery_reads_only_session_dirs_and_socket_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sessions = root / "sessions"
            sessions.mkdir()
            sockets = []

            def bind_socket(path):
                server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                server.bind(str(path))
                sockets.append(server)

            bind_socket(root / "herdr.sock")
            for name in ("remote-code", "qa"):
                directory = sessions / name
                directory.mkdir()
                bind_socket(directory / "herdr.sock")
            stopped = sessions / "stopped"
            stopped.mkdir()

            pool = HerdrSessionPool(
                primary_session="remote-code",
                schema_path=root / "schema.json",
                allowed_protocols=(17,),
                timeout_ms=100,
                max_inflight=1,
                event_bus=EventBus(queue_size=16),
                allowed_root=root,
                sessions_root=sessions,
            )
            pool.socket_for = lambda name: (
                root / "herdr.sock" if name == "default" else sessions / name / "herdr.sock"
            )

            self.assertEqual(
                pool.discover_socket_sessions(),
                frozenset({"default", "remote-code", "qa"}),
            )
            for server in sockets:
                server.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
