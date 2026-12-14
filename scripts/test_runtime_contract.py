#!/usr/bin/env python3
"""TerminalRuntime protocol and registry contract tests."""

from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))
sys.path.insert(0, str(ROOT / "scripts"))

from fixtures.runtime.fake_runtime import FakeRuntime, fixture_pane
from runtime.base import TerminalRuntime
from runtime.errors import RuntimeUnavailableError
from runtime.models import RuntimeEvent
from runtime.registry import RuntimeRegistry


class RuntimeContractTests(unittest.IsolatedAsyncioTestCase):
    async def test_zero_one_multiple_panes_and_prefixed_routing(self):
        runtime = FakeRuntime()
        registry = RuntimeRegistry(default_runtime="fake")
        registry.register(runtime)
        self.assertIsInstance(runtime, TerminalRuntime)
        self.assertEqual((await runtime.snapshot()).panes, ())
        runtime.panes = {pane.id: pane for pane in (fixture_pane(), fixture_pane(native="p2"))}
        self.assertEqual(len((await runtime.snapshot()).panes), 2)
        self.assertIs(registry.resolve("fake:contract:p1"), runtime)

    async def test_status_transitions_and_pane_id_reuse_are_snapshot_authoritative(self):
        runtime = FakeRuntime([fixture_pane("working")])
        statuses = ["working", "blocked", "working", "done"]
        observed = []
        for revision, status in enumerate(statuses, start=2):
            runtime.revision = revision
            pane = fixture_pane(status)
            runtime.panes[pane.id] = pane
            observed.append((await runtime.get_pane(pane.id)).status)
        self.assertEqual(observed, statuses)
        await runtime.close_pane("fake:contract:p1")
        replacement = fixture_pane("idle")
        runtime.panes[replacement.id] = replacement
        self.assertEqual((await runtime.get_pane(replacement.id)).status, "idle")

    async def test_disconnect_is_explicit_and_never_returns_stale_snapshot(self):
        runtime = FakeRuntime([fixture_pane()], available=False)
        with self.assertRaises(RuntimeUnavailableError):
            await runtime.snapshot()
        health = await runtime.health()
        self.assertFalse(health.available)
        self.assertEqual(health.message, "Network Error")

    async def test_control_operations_success_and_failure(self):
        pane = fixture_pane()
        runtime = FakeRuntime([pane])
        await runtime.send_text(pane.id, "hello", True)
        await runtime.send_keys(pane.id, ("Enter",))
        await runtime.interrupt(pane.id)
        await runtime.scroll(pane.id, "up", 3)
        self.assertEqual([item[0] for item in runtime.operations], ["send_text", "send_keys", "send_keys", "scroll"])
        runtime.available = False
        with self.assertRaises(RuntimeUnavailableError):
            await runtime.send_text(pane.id, "never", True)

    async def test_bounded_event_subscription(self):
        runtime = FakeRuntime([fixture_pane()])

        async def receive():
            async for event in runtime.subscribe(("agent.status_changed",)):
                return event

        task = asyncio.create_task(receive())
        await asyncio.sleep(0)
        expected = RuntimeEvent(
            event_type="agent.status_changed", runtime="fake", runtime_session="contract",
            resource_id="fake:contract:p1", revision=2, payload={"from": "working", "to": "done"},
        )
        await runtime.bus.publish(expected)
        self.assertEqual(await asyncio.wait_for(task, 1), expected)


if __name__ == "__main__":
    unittest.main(verbosity=2)
