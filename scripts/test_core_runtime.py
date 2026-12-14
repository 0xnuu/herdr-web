#!/usr/bin/env python3
"""Shared layout edits preserve Desktop fields and never replay process creation."""
import asyncio
import copy
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "file-server"))
from events.bus import EventBus
from runtime.core_runtime import CoreRuntime, terminal_nodes, remove_terminal_node
from runtime.errors import TerminalRuntimeError
from core.errors import CapabilityUnavailableError, ResourceNotFoundError


class FakeCore:
    def __init__(self):
        self.document = {"spaces": [{"id": "s1", "name": "project", "folder": "/tmp", "tabs": []}], "future": {"preserve": True}}
        self.version = 3
        self.calls = []
        self.conflict = True
        self.row = {"address": "t1", "cwd": "/tmp", "argv": ["zsh"], "state": "live", "title": "codex old title", "pid": 12}
        self.hello = {"version": "0.1.17"}

    async def connect(self):
        pass

    async def call(self, method, params=None, **kwargs):
        self.calls.append((method, copy.deepcopy(params)))
        if method == "doc.get":
            return {"version": self.version, "value": copy.deepcopy(self.document)}
        if method == "doc.set":
            if self.conflict:
                self.conflict = False
                self.document["spaces"].append({"id": "desktop", "name": "Added elsewhere", "tabs": []})
                self.version += 1
                raise TerminalRuntimeError("conflict", code="conflict")
            assert params["version"] == self.version
            self.document = copy.deepcopy(params["value"])
            self.version += 1
            return {"version": self.version}
        if method in {"terminal.run", "terminal.get"}:
            return copy.deepcopy(self.row)
        if method == "terminal.list":
            return {"terminals": [self.row, {**self.row, "address": "other/t1"}]}
        raise AssertionError(method)


class CoreTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.core = FakeCore()
        self.runtime = CoreRuntime(self.core, self.tmp.name, EventBus())

    async def asyncTearDown(self):
        self.tmp.cleanup()

    async def test_creation_rebases_layout_without_duplicate_spawn(self):
        pane = await self.runtime.create_pane("s1", "zsh", self.tmp.name, label="QA")
        self.assertEqual(pane.id, "core:core:t1")
        self.assertEqual(sum(m == "terminal.run" for m, _ in self.core.calls), 1)
        self.assertEqual([s["id"] for s in self.core.document["spaces"]], ["s1", "desktop"])
        self.assertEqual(self.core.document["future"], {"preserve": True})
        self.assertEqual(pane.label, "QA")
        self.assertEqual(pane.backend, "terminal")
        self.assertEqual(pane.status, "unknown")

    async def test_local_boundary_and_program_status_are_authoritative(self):
        self.core.row["foreground"] = {"pid": 123, "argv": ["codex"], "cwd": self.tmp.name}
        self.core.row["status"] = {"app": "codex", "state": "working"}
        snap = await self.runtime.snapshot()
        self.assertEqual(len(snap.panes), 1)
        self.assertEqual(snap.panes[0].backend, "codex")
        self.assertEqual(snap.panes[0].status, "working")
        self.assertEqual(snap.panes[0].agent_process_id, "123")
        with self.assertRaises(ResourceNotFoundError):
            self.runtime.native_id("core:core:other/t1")
        with self.assertRaises(ValueError):
            await self.runtime.create_workspace("/", "escape")

    async def test_queue_and_layout_drift_fail_closed(self):
        with self.assertRaises(CapabilityUnavailableError):
            await self.runtime.send_text("core:core:t1", "task", True, idle_only=True)
        self.assertEqual(self.core.calls, [])
        self.core.document = ["unsupported"]
        with self.assertRaises(TerminalRuntimeError):
            await self.runtime.document()

    async def test_core_plain_text_does_not_claim_styled_composer_or_notices(self):
        import httpx
        from fastapi import FastAPI
        from routers.runtime import build_runtime_router
        from storage.target_store import TargetStore
        from services.terminal_notices import prefetch_terminal_notice, enrich_terminal_notice
        pane = {"id": "core:core:t1", "runtime": "core", "backend": "codex", "status": "idle"}
        terminal = AsyncMock()
        terminal.pane.return_value = pane
        terminal.read.return_value = {"text": "› Ask Codex to do anything"}
        app = FastAPI()
        app.include_router(build_runtime_router(terminal, EventBus(), TargetStore(Path(self.tmp.name) / "target.json")))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get("/term/runtime/panes/core:core:t1?source=visible&include_style=true")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("composer", response.json()["content"])
        self.assertNotIn("styled_text", response.json()["content"])
        self.assertEqual(terminal.read.await_count, 1)
        terminal.read.reset_mock()
        payload = {"messages": [], "state": {"status": "idle"}}
        async with prefetch_terminal_notice(terminal, pane) as capture:
            result = await enrich_terminal_notice(terminal, pane, payload, capture=capture)
        self.assertEqual(result, payload)
        terminal.read.assert_not_awaited()

    def test_removing_one_terminal_preserves_split_siblings_and_future_fields(self):
        node = {"id": "root", "type": "row", "future": 42,
                "children": [{"id": "one", "content": {"terminal": "t1"}}, {"id": "two", "content": {"terminal": "t2"}}],
                "floating": [{"id": "float", "content": {"terminal": "t3"}}]}
        result = remove_terminal_node(node, "t1")
        self.assertEqual(list(terminal_nodes(result)), ["t2", "t3"])
        self.assertEqual(result["future"], 42)
        self.assertEqual(result["children"][0]["id"], "two")

    def test_nested_and_floating_terminals(self):
        node = {"type": "row", "children": [{"content": {"terminal": "t1"}}], "floating": [{"content": {"terminal": "t2"}}]}
        self.assertEqual(list(terminal_nodes(node)), ["t1", "t2"])


if __name__ == "__main__":
    unittest.main()
