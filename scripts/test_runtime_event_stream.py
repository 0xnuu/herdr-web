#!/usr/bin/env python3
"""Runtime SSE ordering and overflow recovery regressions."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from events.bus import EventBus  # noqa: E402
from routers.runtime import build_runtime_router  # noqa: E402
from runtime.models import RuntimeEvent  # noqa: E402
from storage.target_store import TargetStore  # noqa: E402


class ConnectedRequest:
    async def is_disconnected(self):
        return False


def decode_sse(frame: str) -> tuple[str, dict]:
    event_type = ""
    payload = {}
    for line in frame.splitlines():
        if line.startswith("event: "):
            event_type = line.removeprefix("event: ")
        elif line.startswith("data: "):
            payload = json.loads(line.removeprefix("data: "))
    return event_type, payload


class RuntimeEventStreamTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.bus = EventBus(queue_size=16)
        router = build_runtime_router(
            object(),
            self.bus,
            TargetStore(Path(self.tmp.name) / "target.json"),
        )
        route = next(route for route in router.routes if route.path == "/term/runtime/events")
        response = await route.endpoint(ConnectedRequest())
        self.iterator = response.body_iterator.__aiter__()

    async def asyncTearDown(self):
        await self.iterator.aclose()
        self.tmp.cleanup()

    async def test_subscribes_before_bootstrap_and_preserves_following_event(self):
        first = await anext(self.iterator)
        event_type, payload = decode_sse(first)
        self.assertEqual(event_type, "runtime.snapshot_invalidated")
        self.assertEqual(payload["payload"]["reason"], "subscriber_connected")
        self.assertEqual(self.bus.subscriber_count, 1)

        event = RuntimeEvent(
            event_type="agent.status_changed",
            runtime="herdr",
            runtime_session="default",
            resource_id="herdr:default:p1",
            revision=1,
            payload={"status": "working"},
        )
        await self.bus.publish(event)
        second = await anext(self.iterator)
        event_type, payload = decode_sse(second)
        self.assertEqual(event_type, "agent.status_changed")
        self.assertEqual(payload["event_id"], event.event_id)

    async def test_overflow_emits_snapshot_invalidation_before_retained_events(self):
        await anext(self.iterator)
        for revision in range(20):
            await self.bus.publish(RuntimeEvent(
                event_type="agent.status_changed",
                runtime="herdr",
                runtime_session="default",
                resource_id=f"herdr:default:p{revision}",
                revision=revision,
                payload={"status": "working"},
            ))
        self.assertGreater(self.bus.overflow_count, 0)

        recovery = await anext(self.iterator)
        event_type, payload = decode_sse(recovery)
        self.assertEqual(event_type, "runtime.snapshot_invalidated")
        self.assertEqual(payload["payload"]["reason"], "event_bus_overflow")
        self.assertTrue(payload["payload"]["snapshot_required"])
        self.assertGreater(payload["payload"]["dropped_event_count"], 0)

        retained = await anext(self.iterator)
        event_type, _payload = decode_sse(retained)
        self.assertEqual(event_type, "agent.status_changed")


if __name__ == "__main__":
    unittest.main(verbosity=2)
