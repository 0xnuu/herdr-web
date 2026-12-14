#!/usr/bin/env python3
"""Herdr v0.9.3/protocol 22 adapter and fault contract tests."""

from __future__ import annotations

import asyncio
import json
import os
import shlex
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, AsyncMock


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from core.errors import CapabilityUnavailableError, ResourceNotFoundError
from events.bus import EventBus
from runtime.errors import RuntimeUnavailableError
from runtime.herdr_client import HerdrClient
from runtime.herdr_events import HerdrEventPump
from runtime.herdr_mapper import HerdrMapper
from runtime.herdr_runtime import HerdrRuntime
from runtime.herdr_schema import HerdrSchema
from runtime.models import RuntimeEvent


SCHEMA_PATH = ROOT / "docs/vendor/herdr/v0.9.3-protocol-22.schema.json"


class HerdrPaneIdentityTests(unittest.TestCase):
    def test_terminal_tab_label_is_the_display_authority_even_when_numeric(self):
        mapper = HerdrMapper("default", frozenset())
        pane = mapper.pane({
            "pane_id": "w1:p6",
            "workspace_id": "w1",
            "tab_id": "w1:t6",
            "tab_label": "4",
            "label": "codex",
            "foreground_cwd": str(ROOT),
            "agent": "codex",
            "agent_status": "idle",
        })

        self.assertEqual(pane.label, "4")
        self.assertEqual(pane.backend, "codex")
        self.assertEqual(pane.command, "codex")

    def test_herdr_09_lifecycle_fields_are_mapped_without_changing_status(self):
        mapper = HerdrMapper("default", frozenset())
        pane = mapper.pane({
            "pane_id": "w1:p7",
            "workspace_id": "w1",
            "tab_id": "w1:t7",
            "foreground_cwd": str(ROOT),
            "agent": "codex",
            "agent_status": "idle",
            "completion_seq": 9,
            "launch_pending": True,
            "restore_error": "session\nrestore failed",
        })
        self.assertEqual(pane.status, "idle")
        self.assertEqual(pane.completion_seq, 9)
        self.assertTrue(pane.launch_pending)
        self.assertEqual(pane.restore_error, "session restore failed")
        payload = pane.as_dict()
        self.assertEqual(payload["completion_seq"], 9)
        self.assertEqual(payload["restore_error"], "session restore failed")

        shell = mapper.pane({
            "pane_id": "w1:p8",
            "workspace_id": "w1",
            "tab_id": "w1:t8",
            "foreground_cwd": str(ROOT),
            "completion_seq": None,
            "launch_pending": True,
            "restore_error": None,
        })
        self.assertEqual(shell.backend, "terminal")
        self.assertEqual(shell.completion_seq, 0)
        self.assertFalse(shell.launch_pending)
        self.assertEqual(shell.restore_error, "")

    def test_stale_agent_tab_label_does_not_restore_live_backend(self):
        mapper = HerdrMapper("default", frozenset())
        exited = mapper.pane({
            "pane_id": "w1:p4",
            "workspace_id": "w1",
            "tab_id": "w1:t4",
            "tab_label": "codex",
            "label": "codex_fix",
            "foreground_cwd": str(ROOT),
            "agent_status": "unknown",
        })
        live = mapper.pane({
            "pane_id": "w1:p6",
            "workspace_id": "w1",
            "tab_id": "w1:t6",
            "tab_label": "codex",
            "label": "codex_check",
            "foreground_cwd": str(ROOT),
            "agent": "codex",
            "agent_status": "idle",
        })

        self.assertEqual(exited.backend, "terminal")
        self.assertEqual(exited.command, "terminal")
        self.assertEqual(exited.label, "codex")
        self.assertEqual(live.backend, "codex")
        self.assertEqual(live.command, "codex")


def snapshot_fixture() -> dict:
    pane = {
        "pane_id": "w1:p1", "terminal_id": "term_fixture", "workspace_id": "w1",
        "tab_id": "w1:t1", "focused": True, "agent_status": "working", "revision": 7,
        "cwd": str(ROOT), "foreground_cwd": str(ROOT), "agent": "codex",
        "terminal_title": "Review\nHerdr upgrade - codex",
        "terminal_title_stripped": "Review Herdr upgrade - codex",
    }
    return {
        "version": "0.9.3", "protocol": 22,
        "workspaces": [{"workspace_id": "w1", "number": 1, "label": "canary", "focused": True,
                        "pane_count": 1, "tab_count": 1, "active_tab_id": "w1:t1", "agent_status": "working",
                        "worktree": {"repo_key": str(ROOT / ".git"), "repo_name": "remote_code",
                                     "repo_root": str(ROOT), "checkout_path": str(ROOT),
                                     "is_linked_worktree": False}}],
        "tabs": [{"tab_id": "w1:t1", "workspace_id": "w1", "number": 1, "label": "1",
                  "focused": True, "pane_count": 1, "agent_status": "working"}],
        "panes": [pane], "layouts": [], "agents": [dict(pane, name="codex-canary")],
    }


class MemoryStreamWriter:
    """Small StreamWriter-compatible adapter that keeps protocol tests sandbox-safe."""

    def __init__(self, transport, reader: asyncio.StreamReader) -> None:
        self.transport = transport
        self.reader = reader
        self.closed = False

    def write(self, data: bytes) -> None:
        for line in data.splitlines():
            if line:
                self.transport.handle(self.reader, json.loads(line))

    async def drain(self) -> None:
        await asyncio.sleep(0)

    def is_closing(self) -> bool:
        return self.closed

    def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        self.reader.feed_eof()

    async def wait_closed(self) -> None:
        await asyncio.sleep(0)


class FakeHerdrTransport:
    """In-memory NDJSON peer; real UDS connectivity is covered by herdr-smoke.sh."""

    def __init__(
        self,
        *,
        protocol: int = 22,
        event_disconnects: int = 0,
        pane_created_once: bool = False,
        replay_pane_created: bool = False,
        events_lost: int = 0,
        hang_methods: frozenset[str] = frozenset(),
        fail_once: frozenset[str] = frozenset(),
    ) -> None:
        self.protocol = protocol
        self.event_disconnects = event_disconnects
        self.pane_created_once = pane_created_once
        self.replay_pane_created = replay_pane_created
        self.events_lost = events_lost
        self.replayed_pane: dict | None = None
        self.event_subscribe_count = 0
        self.hang_methods = hang_methods
        self.fail_once = set(fail_once)
        self.calls: list[tuple[str, dict]] = []
        self.connection_count = 0
        fixture = snapshot_fixture()
        self.workspaces = {
            str(item["workspace_id"]): dict(item)
            for item in fixture["workspaces"]
        }
        self.tabs = {
            str(item["tab_id"]): dict(item)
            for item in fixture["tabs"]
        }
        self.panes = {
            str(item["pane_id"]): dict(item)
            for item in fixture["panes"]
        }
        self.agent_overrides: dict[str, dict] = {}
        self.prompt_status_after_submit: str | None = None
        self.prompt_error_after_submit: str | None = None
        self.prompt_receipts: list[str] = []
        self.next_workspace_number = 2
        self.next_tab_number = {"w1": 2}
        self.next_pane_number = {"w1": 2}
        self.pending_text: dict[str, str] = {}
        self.read_text_by_pane: dict[str, str] = {}
        self.tab_get_observations: list[dict] = []
        self.worktrees = [{
            "path": str(ROOT),
            "branch": "main",
            "is_bare": False,
            "is_detached": False,
            "is_prunable": False,
            "is_linked_worktree": False,
            "label": "remote_code",
            "open_workspace_id": "w1",
        }]
        self.revision = 8

    async def connect(self, _path: str):
        self.connection_count += 1
        reader = asyncio.StreamReader()
        return reader, MemoryStreamWriter(self, reader)

    def snapshot(self) -> dict:
        agents = [
            dict(pane, name=f"{pane['agent']}-fixture")
            for pane in self.panes.values()
            if pane.get("agent")
        ]
        return {
            "version": "0.9.3",
            "protocol": self.protocol,
            "workspaces": [dict(item) for item in self.workspaces.values()],
            "tabs": [dict(item) for item in self.tabs.values()],
            "panes": [dict(item) for item in self.panes.values()],
            "layouts": [],
            "agents": agents,
        }

    def _refresh_workspace(self, workspace_id: str) -> None:
        workspace = self.workspaces.get(workspace_id)
        if not workspace:
            return
        tabs = [item for item in self.tabs.values() if item["workspace_id"] == workspace_id]
        panes = [item for item in self.panes.values() if item["workspace_id"] == workspace_id]
        workspace["tab_count"] = len(tabs)
        workspace["pane_count"] = len(panes)
        if tabs and workspace.get("active_tab_id") not in self.tabs:
            workspace["active_tab_id"] = tabs[0]["tab_id"]

    def _new_surface(self, workspace_id: str, cwd: str, label: str) -> tuple[dict, dict]:
        tab_number = self.next_tab_number.setdefault(workspace_id, 1)
        pane_number = self.next_pane_number.setdefault(workspace_id, 1)
        self.next_tab_number[workspace_id] = tab_number + 1
        self.next_pane_number[workspace_id] = pane_number + 1
        tab_id = f"{workspace_id}:t{tab_number}"
        pane_id = f"{workspace_id}:p{pane_number}"
        tab = {
            "tab_id": tab_id,
            "workspace_id": workspace_id,
            "number": tab_number,
            "label": label or str(tab_number),
            "focused": False,
            "pane_count": 1,
            "agent_status": "unknown",
        }
        self.revision += 1
        pane = {
            "pane_id": pane_id,
            "terminal_id": f"term_{workspace_id}_{pane_number}",
            "workspace_id": workspace_id,
            "tab_id": tab_id,
            "focused": False,
            "agent_status": "unknown",
            "revision": self.revision,
            "cwd": cwd,
            "foreground_cwd": cwd,
        }
        self.tabs[tab_id] = tab
        self.panes[pane_id] = pane
        self._refresh_workspace(workspace_id)
        return tab, pane

    def _close_tab(self, tab_id: str) -> None:
        tab = self.tabs.pop(tab_id, None)
        if not tab:
            return
        for pane_id in [key for key, pane in self.panes.items() if pane["tab_id"] == tab_id]:
            self.panes.pop(pane_id, None)
            self.pending_text.pop(pane_id, None)
        self._refresh_workspace(str(tab["workspace_id"]))

    def _close_workspace(self, workspace_id: str) -> None:
        for tab_id in [key for key, tab in self.tabs.items() if tab["workspace_id"] == workspace_id]:
            self._close_tab(tab_id)
        self.workspaces.pop(workspace_id, None)

    def _detect_agent(self, pane_id: str) -> None:
        pane = self.panes.get(pane_id)
        text = self.pending_text.get(pane_id, "")
        if not pane or not text.startswith("exec "):
            return
        try:
            argv = shlex.split(text.removeprefix("exec "))
        except ValueError:
            return
        if argv and Path(argv[0]).name == "env":
            argv = argv[1:]
            while argv and "=" in argv[0] and not argv[0].startswith(("/", ".")):
                argv = argv[1:]
        head = Path(argv[0]).name.lower().removesuffix(".exe") if argv else ""
        backend = next((name for name in ("claude", "codex", "grok", "cursor", "kimi") if head.startswith(name)), "")
        if not backend:
            return
        self.revision += 1
        pane.update({"agent": backend, "display_agent": backend, "agent_status": "idle", "revision": self.revision})
        tab = self.tabs.get(str(pane["tab_id"]))
        if tab:
            tab["agent_status"] = "idle"

    def handle(self, reader: asyncio.StreamReader, request: dict) -> None:
        request_id = request["id"]
        method = request["method"]
        params = request.get("params") or {}
        self.calls.append((method, params))
        if method in self.hang_methods:
            return
        if method in self.fail_once:
            self.fail_once.remove(method)
            reader.feed_data(json.dumps({
                "id": request_id,
                "error": {"code": "injected_failure", "message": "fixture failure"},
            }).encode() + b"\n")
            return
        if method == "ping":
            result = {"type": "pong", "version": "0.9.3", "protocol": self.protocol, "capabilities": {}}
        elif method == "session.snapshot":
            result = {"type": "session_snapshot", "snapshot": self.snapshot()}
        elif method == "workspace.move_block":
            block = [str(value) for value in params.get("workspace_ids", [])]
            current = list(self.workspaces)
            remaining = [workspace_id for workspace_id in current if workspace_id not in block]
            before = str(params.get("before_workspace_id") or "")
            index = remaining.index(before) if before in remaining else len(remaining)
            ordered = remaining[:index] + block + remaining[index:]
            self.workspaces = {
                workspace_id: self.workspaces[workspace_id]
                for workspace_id in ordered
            }
            for number, workspace in enumerate(self.workspaces.values(), 1):
                workspace["number"] = number
            result = {
                "type": "workspace_list",
                "workspaces": [dict(item) for item in self.workspaces.values()],
            }
        elif method == "worktree.list":
            result = {
                "type": "worktree_list",
                "source": {
                    "repo_key": str(ROOT / ".git"),
                    "repo_name": "remote_code",
                    "repo_root": str(ROOT),
                    "source_checkout_path": str(ROOT),
                    "source_workspace_id": "w1",
                },
                "worktrees": [dict(item) for item in self.worktrees],
            }
        elif method in {"worktree.create", "worktree.open"}:
            requested_path = str(params.get("path") or "")
            item = next(
                (entry for entry in self.worktrees if entry["path"] == requested_path),
                None,
            )
            already_open = bool(item and item.get("open_workspace_id"))
            if item is None:
                item = {
                    "path": requested_path,
                    "branch": str(params.get("branch") or "fixture/open"),
                    "is_bare": False,
                    "is_detached": False,
                    "is_prunable": False,
                    "is_linked_worktree": True,
                    "label": str(params.get("label") or Path(requested_path).name),
                }
                self.worktrees.append(item)
            workspace_id = str(item.get("open_workspace_id") or "")
            if not workspace_id:
                workspace_id = f"w{self.next_workspace_number}"
                self.next_workspace_number += 1
                workspace = {
                    "workspace_id": workspace_id,
                    "number": self.next_workspace_number - 1,
                    "label": str(params.get("label") or item["label"]),
                    "focused": False,
                    "pane_count": 0,
                    "tab_count": 0,
                    "active_tab_id": "",
                    "agent_status": "unknown",
                    "worktree": {
                        "repo_key": str(ROOT / ".git"),
                        "repo_name": "remote_code",
                        "repo_root": str(ROOT),
                        "checkout_path": requested_path,
                        "is_linked_worktree": True,
                    },
                }
                self.workspaces[workspace_id] = workspace
                tab, pane = self._new_surface(
                    workspace_id,
                    requested_path,
                    str(params.get("label") or item["label"]),
                )
                workspace["active_tab_id"] = tab["tab_id"]
                item["open_workspace_id"] = workspace_id
            else:
                workspace = self.workspaces[workspace_id]
                tab = next(value for value in self.tabs.values() if value["workspace_id"] == workspace_id)
                pane = next(value for value in self.panes.values() if value["workspace_id"] == workspace_id)
            result = {
                "type": "worktree_created" if method == "worktree.create" else "worktree_opened",
                "workspace": dict(workspace),
                "tab": dict(tab),
                "root_pane": dict(pane),
                "worktree": dict(item),
            }
            if method == "worktree.open":
                result["already_open"] = already_open
        elif method in {"pane.read", "agent.read"}:
            target = str(params.get("target") or params.get("pane_id") or "w1:p1")
            if method == "agent.read" and params.get("source") == "visible":
                # A dim (SGR 2) prompt line is the empty-composer proof required
                # by the Codex draft guard; the plain-text variant keeps the
                # startup/ready-screen projection working.
                default_text = (
                    "OpenAI Codex\n› \x1b[2mWrite tests for @filename\x1b[22m"
                    if params.get("format") == "ansi"
                    else "OpenAI Codex\n› Write tests for @filename"
                )
            else:
                default_text = "fixture output"
            result = {"type": "pane_read", "read": {
                "pane_id": target, "workspace_id": "w1", "tab_id": "w1:t1",
                "source": params["source"], "format": "text",
                "text": self.read_text_by_pane.get(target, default_text),
                "revision": 8, "truncated": False,
            }}
        elif method == "pane.process_info":
            pane = self.panes[str(params["pane_id"])]
            backend = str(pane.get("agent") or "grok")
            result = {"type": "pane_process_info", "process_info": {
                "pane_id": pane["pane_id"],
                "foreground_process_group_id": 4242,
                "foreground_processes": [{
                    "pid": 4242,
                    "name": f"{backend}-fixture",
                    "argv0": backend,
                    "argv": [backend],
                    "cmdline": backend,
                    "cwd": pane.get("foreground_cwd") or pane.get("cwd"),
                }],
                "shell_pid": 4000,
            }}
        elif method == "workspace.create":
            workspace_id = f"w{self.next_workspace_number}"
            self.next_workspace_number += 1
            workspace = {
                "workspace_id": workspace_id,
                "number": self.next_workspace_number - 1,
                "label": params.get("label") or workspace_id,
                "focused": False,
                "pane_count": 0,
                "tab_count": 0,
                "active_tab_id": "",
                "agent_status": "unknown",
            }
            self.workspaces[workspace_id] = workspace
            tab, pane = self._new_surface(workspace_id, params.get("cwd") or "", params.get("label") or "")
            workspace["active_tab_id"] = tab["tab_id"]
            result = {"type": "workspace_created", "workspace": workspace, "tab": tab, "root_pane": pane}
        elif method == "tab.create":
            tab, pane = self._new_surface(
                str(params.get("workspace_id") or ""),
                str(params.get("cwd") or ""),
                str(params.get("label") or ""),
            )
            result = {"type": "tab_created", "tab": tab, "root_pane": pane}
        elif method == "tab.get":
            tab = self.tabs[str(params["tab_id"])]
            self.tab_get_observations.append(dict(tab))
            result = {"type": "tab_info", "tab": dict(tab)}
        elif method == "workspace.focus":
            workspace_id = str(params["workspace_id"])
            for item in self.workspaces.values():
                item["focused"] = item["workspace_id"] == workspace_id
            result = {
                "type": "workspace_info",
                "workspace": dict(self.workspaces[workspace_id]),
            }
        elif method == "tab.focus":
            tab_id = str(params["tab_id"])
            tab = self.tabs[tab_id]
            workspace_id = str(tab["workspace_id"])
            for item in self.workspaces.values():
                item["focused"] = item["workspace_id"] == workspace_id
            for item in self.tabs.values():
                item["focused"] = item["tab_id"] == tab_id
            self.workspaces[workspace_id]["active_tab_id"] = tab_id
            result = {"type": "tab_info", "tab": dict(tab)}
        elif method == "tab.rename":
            self.tabs[str(params["tab_id"])]["label"] = str(params["label"])
            result = {"type": "ok"}
        elif method == "pane.send_text":
            self.pending_text[str(params["pane_id"])] = str(params["text"])
            result = {"type": "ok"}
        elif method == "pane.send_input":
            self.pending_text[str(params["pane_id"])] = str(params.get("text") or "")
            if "enter" in params.get("keys", []):
                self._detect_agent(str(params["pane_id"]))
            result = {"type": "ok"}
        elif method == "pane.send_keys":
            if "enter" in params.get("keys", []):
                self._detect_agent(str(params["pane_id"]))
            result = {"type": "ok"}
        elif method == "agent.send_keys":
            target = str(params["target"])
            if params.get("keys") == ["ctrl+e", "ctrl+u"]:
                backend = self.panes[target].get("agent")
                if backend in {"kimi", "grok", "opencode"}:
                    self.read_text_by_pane[target] = (ROOT / "scripts/fixtures/native-composer" / (backend + "-empty.ansi")).read_text()
                elif backend == "codex":
                    self.read_text_by_pane[target] = "› \x1b[2mAsk anything\x1b[0m"
            result = {"type": "ok"}
        elif method == "pane.get":
            result = {"type": "pane_info", "pane": dict(self.panes[str(params["pane_id"])])}
        elif method == "agent.get":
            target = str(params["target"])
            agent = dict(self.panes[target])
            agent.update(self.agent_overrides.get(target, {}))
            result = {"type": "agent_info", "agent": agent}
        elif method == "agent.start":
            target = str(params["pane_id"])
            pane = self.panes[target]
            backend = str(params["kind"])
            self.revision += 1
            pane.update({
                "agent": backend,
                "display_agent": backend,
                "agent_status": "idle",
                "revision": self.revision,
                "name": str(params["name"]),
            })
            tab = self.tabs.get(str(pane["tab_id"]))
            if tab:
                tab["agent_status"] = "idle"
            result = {
                "type": "agent_started",
                "agent": dict(pane),
                "argv": [backend, *list(params.get("args") or [])],
            }
        elif method == "agent.prompt":
            target = str(params["target"])
            pane = self.panes[target]
            self.prompt_receipts.append(params["text"])
            self.revision += 1
            status = self.prompt_status_after_submit or "working"
            pane.update({"agent_status": status, "revision": self.revision})
            tab = self.tabs.get(str(pane["tab_id"]))
            if tab:
                tab["agent_status"] = status
            # The prompt has already reached the CLI. An optional lifecycle
            # wait may still fail when Codex output is misreported as done.
            wait = params.get("wait") or {}
            error = self.prompt_error_after_submit
            if wait and status not in wait.get("until", []):
                error = "timeout"
            if error:
                reader.feed_data(json.dumps({
                    "id": request_id, "error": {"code": error},
                }).encode() + b"\n")
                return
            result = {"type": "agent_prompted", "agent": dict(pane)}
        elif method == "tab.close":
            self._close_tab(str(params["tab_id"]))
            result = {"type": "ok"}
        elif method == "workspace.close":
            self._close_workspace(str(params["workspace_id"]))
            result = {"type": "ok"}
        elif method == "pane.close":
            pane = self.panes.pop(str(params["pane_id"]), None)
            if pane:
                tab = self.tabs.get(str(pane["tab_id"]))
                if tab:
                    tab["pane_count"] = max(0, int(tab.get("pane_count") or 0) - 1)
                self._refresh_workspace(str(pane["workspace_id"]))
            result = {"type": "ok"}
        elif method == "events.subscribe":
            result = {"type": "subscription_started"}
        else:
            result = {"type": method.replace(".", "_"), "ok": True}
        reader.feed_data(json.dumps({"id": request_id, "result": result}).encode() + b"\n")
        if method == "events.subscribe":
            self.event_subscribe_count += 1
            if self.pane_created_once and self.event_subscribe_count == 1:
                _tab, pane = self._new_surface("w1", str(ROOT), "new-agent")
                self.replayed_pane = dict(pane)
                pane.update({
                    "agent": "codex",
                    "display_agent": "codex",
                    "agent_status": "idle",
                })
                reader.feed_data(json.dumps({
                    "event": "pane.created",
                    "data": {"pane_id": pane["pane_id"], "workspace_id": "w1"},
                }).encode() + b"\n")
                return
            if self.replay_pane_created and self.replayed_pane:
                pane = self.replayed_pane
                reader.feed_data(json.dumps({
                    "event": "pane.created",
                    "data": {"pane_id": pane["pane_id"], "workspace_id": "w1"},
                }).encode() + b"\n")
                return
            reader.feed_data(json.dumps({
                "event": "pane.agent_status_changed",
                "data": {"pane_id": "w1:p1", "workspace_id": "w1", "agent_status": "done"},
            }).encode() + b"\n")
            if self.events_lost:
                self.events_lost -= 1
                reader.feed_data(json.dumps({
                    "id": request_id,
                    "error": {"code": "events_lost", "message": "subscriber lagged"},
                }).encode() + b"\n")
                reader.feed_eof()
                return
            if self.event_disconnects:
                self.event_disconnects -= 1
                reader.feed_eof()


class HerdrContractTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.draft_tmp = tempfile.TemporaryDirectory()
        self.draft_env = patch.dict(os.environ, {'REMOTE_CODE_NATIVE_DRAFT_DB': str(Path(self.draft_tmp.name) / 'drafts.sqlite3')})
        self.draft_env.start()
        self.schema = HerdrSchema.load(SCHEMA_PATH)
        self.server = FakeHerdrTransport()
        self.bus = EventBus(queue_size=32)
        self.client = HerdrClient(
            Path("/fixture/herdr.sock"),
            schema_path=SCHEMA_PATH,
            timeout_ms=500,
            connector=self.server.connect,
        )
        self.runtime = HerdrRuntime(
            self.client,
            session_name="remote-code-canary",
            event_bus=self.bus,
            allowed_root=ROOT,
            repos_root=ROOT.parent,
            worktrees_root=ROOT.parent,
            workspace_env={"ZDOTDIR": "/fixture/herdr-zdotdir"},
        )

    async def asyncTearDown(self):
        await self.client.close()
        self.draft_env.stop()
        self.draft_tmp.cleanup()

    async def test_read_observation_reuses_only_protocol_and_dispatch_hint(self):
        from runtime.read_observation import read_observation
        socket = Path(self.draft_tmp.name) / 'socket'
        socket.touch()
        self.client.socket_path = socket
        ident = 'herdr:remote-code-canary:w1:p1'
        with read_observation():
            await self.runtime.get_pane(ident)
            await self.runtime.read_pane(ident, 'visible', 80)
            methods = [m for m, _ in self.server.calls]
            self.assertEqual(methods.count('ping'), 1)
            self.assertEqual(methods.count('pane.get'), 1)
            # Live lifecycle rechecks cannot return the old PaneInfo.
            self.server.panes['w1:p1']['agent_status'] = 'blocked'
            pane = await self.runtime.get_pane(ident)
            self.assertEqual(pane.status, 'blocked')
            self.assertEqual([m for m, _ in self.server.calls].count('pane.get'), 2)
            # Writes always revalidate the live protocol, even in a read scope.
            await self.runtime.send_keys(ident, ['Escape'])
            self.assertEqual([m for m, _ in self.server.calls].count('ping'), 2)
        await self.runtime.get_pane(ident)
        self.assertEqual([m for m, _ in self.server.calls].count('ping'), 3)

    async def test_read_observation_batches_fresh_pane_and_agent_without_serial_wait(self):
        from runtime.read_observation import read_observation
        socket = Path(self.draft_tmp.name) / 'socket'
        socket.touch()
        self.client.socket_path = socket
        original = self.client.request
        entered = set()
        both = asyncio.Event()

        async def synchronized(method, *args, **kwargs):
            if method in {'pane.get', 'agent.get'}:
                entered.add(method)
                if len(entered) == 2:
                    both.set()
                await asyncio.wait_for(both.wait(), 0.5)
            return await original(method, *args, **kwargs)

        with patch.object(self.client, 'request', side_effect=synchronized):
            with read_observation():
                pane = await self.runtime.get_pane('herdr:remote-code-canary:w1:p1')
        self.assertEqual(pane.backend, 'codex')
        self.assertEqual(entered, {'pane.get', 'agent.get'})

    async def test_read_observation_does_not_restore_agent_on_fresh_shell_pane(self):
        from runtime.read_observation import read_observation
        socket = Path(self.draft_tmp.name) / 'socket'
        socket.touch()
        self.client.socket_path = socket
        self.runtime._pane_read_backend_hints['w1:p1'] = 'codex'
        self.server.panes['w1:p1'].update(agent='', display_agent='', agent_status='unknown')
        with read_observation():
            pane = await self.runtime.get_pane('herdr:remote-code-canary:w1:p1')
        self.assertEqual(pane.backend, 'terminal')

    async def test_read_observation_socket_replacement_invalidates_proof(self):
        from runtime.read_observation import read_observation
        socket = Path(self.draft_tmp.name) / 'socket'
        socket.touch()
        self.client.socket_path = socket
        with read_observation():
            await self.runtime.get_pane('herdr:remote-code-canary:w1:p1')
            replacement = socket.with_suffix('.new')
            replacement.touch()
            replacement.replace(socket)
            self.server.protocol = 999
            with self.assertRaises(RuntimeUnavailableError):
                await self.runtime.read_pane('herdr:remote-code-canary:w1:p1')
        self.assertEqual([m for m, _ in self.server.calls].count('agent.read'), 0)

    def assert_params_match_pinned_schema(self, method: str, params: dict) -> None:
        variants = self.schema.document["schemas"]["request"]["oneOf"]
        request = next(
            item for item in variants
            if item.get("properties", {}).get("method", {}).get("const") == method
        )
        params_schema = request.get("properties", {}).get("params", {})
        reference = params_schema.get("$ref")
        if reference:
            params_schema = self.schema.document
            for segment in reference.removeprefix("#/").split("/"):
                params_schema = params_schema[segment]
        missing = set(params_schema.get("required", ())).difference(params)
        self.assertEqual(missing, set(), f"{method} missing pinned schema fields")

    async def test_pinned_schema_and_scroll_capability_are_honest(self):
        self.assertEqual(self.schema.protocol, 22)
        self.assertIn("events.subscribe", self.schema.methods)
        self.assertIn("pane.send_input", self.schema.methods)
        self.assertIn("pane.process_info", self.schema.methods)
        for method in (
            "agent.start",
            "agent.prompt",
            "agent.wait",
            "worktree.list",
            "worktree.create",
            "worktree.open",
            "worktree.remove",
        ):
            self.assertIn(method, self.schema.methods)
        self.assertNotIn("scroll", self.runtime.capabilities)
        with self.assertRaises(CapabilityUnavailableError):
            await self.runtime.scroll("herdr:remote-code-canary:w1:p1", "up", 1)

    async def test_snapshot_mapping_and_prefixed_identity(self):
        snapshot = await self.runtime.snapshot()
        self.assertEqual(snapshot.runtime, "herdr")
        self.assertEqual(snapshot.panes[0].id, "herdr:remote-code-canary:w1:p1")
        self.assertEqual(snapshot.panes[0].backend, "codex")
        self.assertEqual(snapshot.panes[0].status, "working")
        self.assertEqual(snapshot.panes[0].workspace_label, "canary")
        self.assertEqual(snapshot.workspaces[0].id, "w1")
        self.assertEqual(snapshot.workspaces[0].label, "canary")
        self.assertEqual(snapshot.workspaces[0].workspace_order, 1)
        self.assertEqual(snapshot.workspaces[0].branch, "main")
        self.assertEqual(snapshot.workspaces[0].repo_key, str(ROOT / ".git"))
        self.assertEqual(snapshot.workspaces[0].repo_name, "remote_code")
        self.assertEqual(snapshot.workspaces[0].repo_root, str(ROOT))
        self.assertFalse(snapshot.workspaces[0].is_linked_worktree)
        self.assertEqual(snapshot.panes[0].terminal_title_stripped, "Review Herdr upgrade - codex")
        self.assertNotIn("scroll", snapshot.panes[0].capabilities)

        await self.runtime.snapshot()
        methods = [method for method, _params in self.server.calls]
        self.assertEqual(methods.count("worktree.list"), 1)

    async def test_snapshot_active_pane_overrides_stale_workspace_completion(self):
        self.server.workspaces["w1"]["agent_status"] = "done"
        self.server.panes["w1:p1"]["agent_status"] = "working"

        snapshot = await self.runtime.snapshot()

        self.assertEqual(snapshot.panes[0].status, "working")
        self.assertEqual(
            snapshot.workspaces[0].status,
            "working",
            "an active child pane must override Herdr's stale workspace aggregate",
        )

    async def test_wrapper_launch_maps_to_native_agent_start(self):
        created = await self.runtime.create_pane(
            "w1",
            "/usr/local/bin/codex-s --sandbox workspace-write",
            str(ROOT),
            label="wrapper",
        )

        self.assertEqual(created.backend, "codex")
        start = next(
            params for method, params in self.server.calls
            if method == "agent.start"
        )
        self.assertEqual(start["kind"], "codex")
        self.assertEqual(start["pane_id"], created.native_pane_id)
        self.assertEqual(start["args"], ["--sandbox", "workspace-write"])
        self.assertRegex(start["name"], r"^web_codex_[a-z0-9_]+$")
        create_call = next(
            params for method, params in self.server.calls
            if method == "tab.create" and params.get("label") == "wrapper"
        )
        self.assertNotIn("HERDR_AGENT", create_call.get("env") or {})

    async def test_cursor_spawn_uses_file_store_and_clears_ssh_false_positives(self):
        created = await self.runtime.create_pane(
            "w1",
            "cursor-agent --trust",
            str(ROOT),
            label="cursor-keychain",
        )
        self.assertEqual(created.backend, "cursor")
        cursor_env = next(
            params.get("env") or {}
            for method, params in self.server.calls
            if method == "tab.create" and params.get("label") == "cursor-keychain"
        )
        self.assertEqual(cursor_env.get("AGENT_CLI_CREDENTIAL_STORE"), "file")
        self.assertEqual(cursor_env.get("SSH_CONNECTION"), "")
        self.assertEqual(cursor_env.get("SSH_TTY"), "")
        self.assertEqual(cursor_env.get("CURSOR_AGENT_ASSUME_SSH"), "")
        await self.runtime.create_pane("w1", "codex", str(ROOT), label="codex-control")
        codex_env = next(
            params.get("env") or {}
            for method, params in self.server.calls
            if method == "tab.create" and params.get("label") == "codex-control"
        )
        self.assertNotIn("AGENT_CLI_CREDENTIAL_STORE", codex_env)
        self.assertNotIn("SSH_CONNECTION", codex_env)

    async def test_legacy_resume_commands_map_to_native_agent_arguments(self):
        codex = await self.runtime.create_pane(
            "w1", "codex-s resume codex-session", str(ROOT), label="codex-resume",
        )
        claude = await self.runtime.create_pane(
            "w1", "claude-s -r claude-session", str(ROOT), label="claude-resume",
        )

        starts = {
            params["pane_id"]: params
            for method, params in self.server.calls
            if method == "agent.start"
        }
        self.assertEqual(starts[codex.native_pane_id]["args"], ["resume", "codex-session"])
        self.assertEqual(starts[claude.native_pane_id]["args"], ["--resume", "claude-session"])

    async def test_native_agent_arguments_are_bounded(self):
        calls_before = list(self.server.calls)
        command = " ".join(["/usr/local/bin/codex-s", *(["x"] * 65)])

        with self.assertRaisesRegex(ValueError, "invalid agent command"):
            await self.runtime.create_pane("w1", command, str(ROOT), label="too-many")

        mutations = [
            method for method, _params in self.server.calls[len(calls_before):]
            if method in {"workspace.create", "tab.create"}
        ]
        self.assertEqual(mutations, [])

    async def test_native_agent_start_does_not_depend_on_web_wrapper_lookup(self):
        with patch("runtime.herdr_runtime.shutil.which", return_value=None):
            created = await self.runtime.create_pane("w1", "claude", str(ROOT), label="native")

        self.assertEqual(created.backend, "claude")
        start = next(params for method, params in self.server.calls if method == "agent.start")
        self.assertEqual(start["kind"], "claude")

    async def test_kimi_launch_uses_native_agent_kind_and_stable_binary_path(self):
        created = await self.runtime.create_pane("w1", "kimi", str(ROOT), label="kimi-native")

        self.assertEqual(created.backend, "kimi")
        start = next(
            params for method, params in reversed(self.server.calls)
            if method == "agent.start"
        )
        self.assertEqual(start["kind"], "kimi")
        create_env = next(
            params.get("env") or {}
            for method, params in self.server.calls
            if method == "tab.create" and params.get("label") == "kimi-native"
        )
        self.assertIn(str(Path.home() / ".kimi-code" / "bin"), create_env.get("PATH", "").split(":"))

    async def test_worktree_refresh_failure_hides_branch_instead_of_serving_stale_data(self):
        first = await self.runtime.snapshot()
        self.assertEqual(first.workspaces[0].branch, "main")

        self.runtime._worktree_branches.invalidate()
        self.server.fail_once.add("worktree.list")
        refreshed = await self.runtime.snapshot()

        self.assertEqual(refreshed.workspaces[0].branch, "")
        methods = [method for method, _params in self.server.calls]
        self.assertEqual(methods.count("worktree.list"), 2)

    async def test_native_worktree_lifecycle_uses_explicit_safe_parameters(self):
        listed = await self.runtime.list_worktrees("w1")
        self.assertEqual(listed["source"]["source_workspace_id"], "w1")
        self.assertTrue(listed["worktrees"][0]["can_open"])

        calls_before = list(self.server.calls)
        already_open = await self.runtime.open_worktree("w1", str(ROOT), "remote_code")
        self.assertTrue(already_open["already_open"])
        self.assertEqual(already_open["workspace"]["workspace_id"], "w1")
        self.assertNotIn(
            "worktree.open",
            [method for method, _params in self.server.calls[len(calls_before):]],
        )

        create_path = ROOT.parent / "fixture-native-worktree-create"
        created = await self.runtime.create_worktree(
            "w1",
            "fix/native-worktree",
            "main",
            str(create_path),
            "native-worktree",
        )
        self.assertEqual(created["type"], "worktree_created")
        create_call = next(
            params for method, params in self.server.calls
            if method == "worktree.create"
        )
        self.assertEqual(create_call, {
            "workspace_id": "w1",
            "branch": "fix/native-worktree",
            "base": "main",
            "path": str(create_path),
            "label": "native-worktree",
            "focus": False,
        })
        self.assert_params_match_pinned_schema("worktree.create", create_call)

        with tempfile.TemporaryDirectory(dir=ROOT.parent) as checkout:
            self.server.worktrees.append({
                "path": checkout,
                "branch": "fix/open-existing",
                "is_bare": False,
                "is_detached": False,
                "is_prunable": False,
                "is_linked_worktree": True,
                "label": "open-existing",
            })
            opened = await self.runtime.open_worktree("w1", checkout, "open-existing")
        self.assertEqual(opened["type"], "worktree_opened")
        open_call = next(
            params for method, params in self.server.calls
            if method == "worktree.open"
        )
        self.assertEqual(open_call, {
            "workspace_id": "w1",
            "path": checkout,
            "label": "open-existing",
            "focus": False,
        })
        self.assert_params_match_pinned_schema("worktree.open", open_call)

    async def test_linked_workspace_accepts_native_canonical_source_only_with_membership(self):
        with tempfile.TemporaryDirectory(dir=ROOT.parent) as checkout:
            self.server.worktrees.append({"path": checkout, "branch": "qa/linked", "is_linked_worktree": True,
                                          "is_bare": False, "is_detached": False, "is_prunable": False,
                                          "open_workspace_id": "w-linked"})
            result = await self.runtime.list_worktrees("w-linked")
            self.assertEqual(result["source"]["source_workspace_id"], "w-linked")
            self.assertEqual(result["source"]["source_checkout_path"], checkout)
            await self.runtime.create_worktree("w-linked", "qa/from-linked", "qa/linked", str(ROOT.parent / "fixture-from-linked"), "from-linked")
            call = next(params for method, params in self.server.calls if method == "worktree.create")
            self.assertEqual(call["workspace_id"], "w1", "Herdr rejects linked workspaces as create source")
            self.assertEqual(call["base"], "qa/linked", "branch base still belongs to the selected checkout")
            with self.assertRaises(CapabilityUnavailableError):
                await self.runtime.list_worktrees("w-unrelated")

    async def test_workspace_move_block_returns_authoritative_native_order(self):
        created = await self.runtime.create_workspace(str(ROOT), "second")

        reordered = await self.runtime.move_workspace_block([created["id"]], "w1")

        self.assertEqual(reordered["type"], "workspace_reordered")
        self.assertEqual(reordered["workspace_ids"], [created["id"], "w1"])
        method, params = next(
            (method, params)
            for method, params in self.server.calls
            if method == "workspace.move_block"
        )
        self.assertEqual(method, "workspace.move_block")
        self.assertEqual(params, {
            "workspace_ids": [created["id"]],
            "before_workspace_id": "w1",
        })
        self.assert_params_match_pinned_schema(method, params)

        with self.assertRaises(ValueError):
            await self.runtime.move_workspace_block(["w1", "w1"], None)
        with self.assertRaises(ValueError):
            await self.runtime.move_workspace_block(["w1"], "w1")

    async def test_mobile_terminal_focus_uses_native_workspace_and_tab_methods(self):
        workspace = await self.runtime.focus_workspace("w1")
        tab = await self.runtime.focus_tab("w1:t1")

        self.assertEqual(workspace["type"], "workspace_info")
        self.assertEqual(workspace["workspace"]["workspace_id"], "w1")
        self.assertEqual(tab["type"], "tab_info")
        self.assertEqual(tab["tab"]["tab_id"], "w1:t1")
        self.assertIn(("workspace.focus", {"workspace_id": "w1"}), self.server.calls)
        self.assertIn(("tab.focus", {"tab_id": "w1:t1"}), self.server.calls)
        self.assert_params_match_pinned_schema("workspace.focus", {"workspace_id": "w1"})
        self.assert_params_match_pinned_schema("tab.focus", {"tab_id": "w1:t1"})

    async def test_worktree_open_rejects_unregistered_checkout_before_mutation(self):
        with tempfile.TemporaryDirectory(dir=ROOT.parent) as checkout:
            calls_before = list(self.server.calls)
            with self.assertRaises(ResourceNotFoundError):
                await self.runtime.open_worktree("w1", checkout, "unknown")
        mutations = [
            method for method, _params in self.server.calls[len(calls_before):]
            if method in {"worktree.create", "worktree.open"}
        ]
        self.assertEqual(mutations, [])

    async def test_get_pane_prefers_live_agent_status_over_stale_pane_status(self):
        self.server.panes["w1:p1"]["agent_status"] = "done"
        self.server.agent_overrides["w1:p1"] = {
            "agent_status": "working",
            "state_change_seq": 9,
        }

        pane = await self.runtime.get_pane("herdr:remote-code-canary:w1:p1")

        self.assertEqual(pane.status, "working")
        self.assertEqual(pane.status_source, "herdr_agent_get")
        self.assertIn(("agent.get", {"target": "w1:p1"}), self.server.calls)

    async def test_grok_get_pane_exposes_exact_foreground_process_identity(self):
        self.server.panes["w1:p1"].update({
            "agent": "grok",
            "display_agent": "grok",
            "agent_status": "idle",
        })
        pane_id = "herdr:remote-code-canary:w1:p1"

        first, second = await asyncio.gather(
            self.runtime.get_pane(pane_id),
            self.runtime.get_pane(pane_id),
        )

        self.assertEqual(first.backend, "grok")
        self.assertEqual(first.agent_session_kind, "process")
        self.assertEqual(first.agent_session_value, "4242")
        self.assertEqual(first.agent_session_source, "herdr_pane_process_info")
        self.assertEqual(second.agent_session_value, "4242")
        process_calls = [method for method, _params in self.server.calls if method == "pane.process_info"]
        self.assertEqual(process_calls, ["pane.process_info"])

    async def test_grok_get_pane_carries_process_beside_native_session_id(self):
        """A resumed Grok process may switch sessions without changing its PID."""
        self.server.panes["w1:p1"].update({
            "agent": "grok",
            "display_agent": "grok",
            "agent_status": "working",
            "agent_session": {
                "kind": "id",
                "value": "019fcb61-0e07-7522-abe0-4104f4d2c273",
                "source": "herdr:grok",
            },
        })

        pane = await self.runtime.get_pane("herdr:remote-code-canary:w1:p1")

        self.assertEqual(pane.backend, "grok")
        self.assertEqual(pane.agent_session_kind, "id")
        self.assertEqual(
            pane.agent_session_value,
            "019fcb61-0e07-7522-abe0-4104f4d2c273",
        )
        self.assertEqual(pane.agent_process_id, "4242")
        self.assertEqual(pane.agent_process_source, "herdr_pane_process_info")

    async def test_codex_get_pane_carries_foreground_process_beside_screen_session_id(self):
        self.server.panes["w1:p1"].update({
            "agent": "codex",
            "display_agent": "codex",
            "agent_status": "idle",
            "agent_session": {
                "kind": "id",
                "value": "nested-ephemeral-session",
                "source": "herdr:codex",
            },
        })

        pane = await self.runtime.get_pane("herdr:remote-code-canary:w1:p1")

        self.assertEqual(pane.backend, "codex")
        self.assertEqual(pane.agent_session_kind, "id")
        self.assertEqual(pane.agent_session_value, "nested-ephemeral-session")
        self.assertEqual(pane.agent_process_id, "4242")
        self.assertEqual(pane.agent_process_source, "herdr_pane_process_info")

    async def test_read_send_key_interrupt_create_and_close_methods(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        read = await self.runtime.read_pane(pane_id, "recent-unwrapped", 80)
        self.assertEqual(read["source"], "recent_unwrapped")
        self.assertEqual(read["text"], "fixture output")
        self.assertEqual(read["transport"], "agent.read")
        self.server.panes["w1:p1"]["agent_status"] = "idle"
        sent = await self.runtime.send_text(pane_id, "hello", True)
        await self.runtime.interrupt(pane_id)
        workspace = await self.runtime.create_workspace(str(ROOT), "canary")
        created = await self.runtime.create_pane("w1", "codex", str(ROOT), label="contract")
        await self.runtime.close_pane(created.id)
        await self.runtime.close_workspace(workspace["id"])
        methods = [method for method, _ in self.server.calls]
        self.assertEqual(methods.count("agent.prompt"), 1)
        self.assertEqual(methods.count("pane.send_input"), 0)
        self.assertEqual(methods.count("pane.send_keys"), 1)
        atomic_send = next(params for method, params in self.server.calls if method == "agent.prompt")
        self.assertEqual(atomic_send, {
            "target": "w1:p1",
            "text": "hello",
        })
        self.assertEqual(sent["transport"], "agent.prompt")
        self.assertEqual(sent["agent_status"], "working")
        self.assertEqual(sent["pre_submit_status"], "idle")
        self.assertEqual(sent["submission_mode"], "turn")
        self.assertGreater(sent["server_sent_at"], 1_700_000_000_000)
        self.assertGreater(sent["revision"], 0)
        self.assertIn("tab.create", methods)
        self.assertIn("agent.read", methods)
        self.assertEqual(methods.count("agent.start"), 1)
        self.assertNotIn("pane.split", methods)
        for method, params in self.server.calls:
            if method in {"workspace.create", "tab.create"}:
                env = params.get("env") or {}
                self.assertEqual(env.get("ZDOTDIR"), "/fixture/herdr-zdotdir")
                self.assertTrue(str(env.get("PATH") or ""), f"{method} must inject stable PATH")
                self.assertIn(str(Path.home() / "bin"), str(env.get("PATH") or ""))
        for method, params in self.server.calls:
            self.assert_params_match_pinned_schema(method, params)

    async def test_working_agent_prompt_is_classified_as_steer(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"]["agent_status"] = "working"

        sent = await self.runtime.send_text(pane_id, "steer current turn", True)

        self.assertEqual(sent["transport"], "agent.prompt")
        self.assertEqual(sent["pre_submit_status"], "working")
        self.assertEqual(sent["agent_status"], "working")
        self.assertEqual(sent["submission_mode"], "steer")
        prompts = [params for method, params in self.server.calls if method == "agent.prompt"]
        self.assertNotIn("wait", prompts[-1], "steering must not wait for a second working transition")

    async def test_codex_delivery_ack_survives_missing_lifecycle_edge(self):
        for status in ("done", "idle", "working"):
            with self.subTest(status=status):
                self.server.calls.clear()
                self.server.prompt_receipts.clear()
                self.server.panes["w1:p1"]["agent_status"] = status
                self.server.prompt_status_after_submit = status
                sent = await self.runtime.send_text(
                    "herdr:remote-code-canary:w1:p1", "follow-up while output continues", True,
                )
                self.assertTrue(sent["accepted"])
                self.assertEqual(sent["transport"], "agent.prompt")
                self.assertEqual(sent["agent_status"], status, "do not invent a working state")
                self.assertEqual(self.server.prompt_receipts, ["follow-up while output continues"])
                writes = [(m, p) for m, p in self.server.calls if m == "agent.prompt"]
                self.assertEqual(writes, [("agent.prompt", {
                    "target": "w1:p1", "text": "follow-up while output continues",
                })])
                self.assertFalse(any(m == "agent.send_keys" and p.get("keys") == ["enter"]
                                     for m, p in self.server.calls))

    async def test_codex_missing_ack_is_not_silently_accepted_or_replayed(self):
        self.server.panes["w1:p1"]["agent_status"] = "done"
        self.server.prompt_error_after_submit = "timeout"
        with self.assertRaises(RuntimeUnavailableError) as raised:
            await self.runtime.send_text("herdr:remote-code-canary:w1:p1", "uncertain task", True)
        self.assertEqual(raised.exception.code, "herdr_timeout")
        self.assertEqual(self.server.prompt_receipts, ["uncertain task"])
        self.assertEqual(sum(m == "agent.prompt" for m, _ in self.server.calls), 1)
        self.assertFalse(any(m == "agent.send_keys" and p.get("keys") == ["enter"]
                             for m, p in self.server.calls))

    async def test_codex_completion_token_still_verifies_native_composer_after_ack(self):
        self.server.panes["w1:p1"]["agent_status"] = "done"
        self.server.prompt_status_after_submit = "done"
        verify = AsyncMock(return_value=(dict(self.server.panes["w1:p1"]), False))
        with patch.object(self.runtime, "_confirm_codex_prompt_committed", verify):
            await self.runtime.send_text("herdr:remote-code-canary:w1:p1", "use $review", True)
        verify.assert_awaited_once_with("w1:p1", "use $review ", settle_transient_status=True)
        self.assertEqual(self.server.prompt_receipts, ["use $review "])

    async def test_other_backend_keeps_lifecycle_start_wait(self):
        self.server.panes["w1:p1"].update({"agent": "claude", "agent_status": "idle"})
        await self.runtime.send_text("herdr:remote-code-canary:w1:p1", "hello", True)
        params = next(p for m, p in self.server.calls if m == "agent.prompt")
        self.assertEqual(params["wait"]["until"], ["working", "blocked"])

    async def test_shell_read_stays_on_pane_surface(self):
        self.server.panes["w1:p1"].update({
            "agent": None,
            "display_agent": None,
            "agent_status": "unknown",
        })

        read = await self.runtime.read_pane(
            "herdr:remote-code-canary:w1:p1",
            "recent-unwrapped",
            80,
        )

        self.assertEqual(read["transport"], "pane.read")
        self.assertIn(
            ("pane.read", {
                "pane_id": "w1:p1",
                "source": "recent_unwrapped",
                "format": "text",
                "lines": 80,
                "strip_ansi": True,
            }),
            self.server.calls,
        )

    async def test_blocked_primary_agent_rejects_new_prompt(self):
        for backend in ("codex", "grok", "kimi", "opencode"):
            self.server.calls.clear()
            self.server.panes["w1:p1"].update({"agent": backend, "display_agent": backend, "agent_status": "blocked"})
            with self.assertRaises(CapabilityUnavailableError) as raised:
                await self.runtime.send_text("herdr:remote-code-canary:w1:p1", "must not become a choice", True)
            self.assertEqual(raised.exception.code, "agent_blocked")
            self.assertFalse(any(method == "agent.prompt" for method, _ in self.server.calls))

    async def test_cli_choice_keys_are_forwarded_as_exact_herdr_keys(self):
        pane_id = "herdr:remote-code-canary:w1:p1"

        await self.runtime.send_keys(
            pane_id,
            ("Up", "Down", "Left", "Right", "PageUp", "PageDown",
             "Home", "End", "Tab", "Escape", "Enter", "q",
             "C-w", "C-s", "C-q", "s"),
        )

        method, params = self.server.calls[-1]
        self.assertEqual(method, "pane.send_keys")
        self.assertEqual(params, {
            "pane_id": "w1:p1",
            "keys": [
                "up", "down", "left", "right", "pageup", "pagedown",
                "home", "end", "tab", "esc", "enter", "q",
                "ctrl+w", "ctrl+s", "ctrl+q", "s",
            ],
        })

    async def test_submit_send_failure_cannot_leave_a_half_submitted_prompt(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"]["agent_status"] = "idle"
        self.server.fail_once.add("agent.prompt")

        with self.assertRaises(RuntimeUnavailableError) as raised:
            await self.runtime.send_text(pane_id, "atomic task", True)

        self.assertEqual(raised.exception.code, "herdr_injected_failure")
        send_calls = [
            (method, params)
            for method, params in self.server.calls
            if method == "agent.prompt" or method.startswith("pane.send_")
        ]
        self.assertEqual(send_calls, [("agent.prompt", {
            "target": "w1:p1",
            "text": "atomic task",
        })])
        self.assertNotIn("w1:p1", self.server.pending_text)

    async def test_agent_local_control_acks_without_waiting_for_status_transition(self):
        pane_id = "herdr:remote-code-canary:w1:p1"

        sent = await self.runtime.send_text(pane_id, "/clear", True)

        params = next(
            params for method, params in self.server.calls
            if method == "agent.prompt"
        )
        self.assertNotIn("wait", params)
        self.assertEqual(sent["transport"], "agent.prompt")
        self.assertEqual(sent["submission_mode"], "control")

    async def test_agent_prompt_is_rejected_while_codex_cask_is_still_updating(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.read_text_by_pane["w1:p1"] = (
            "Updating Codex via `brew upgrade --cask codex`...\n"
            "==> Auto-updating Homebrew..."
        )

        with self.assertRaises(CapabilityUnavailableError) as raised:
            await self.runtime.send_text(pane_id, "must not disappear", True)

        self.assertEqual(raised.exception.code, "herdr_agent_not_ready")
        prompt_calls = [call for call in self.server.calls if call[0] == "agent.prompt"]
        self.assertEqual(prompt_calls, [])

    async def test_agent_prompt_is_rejected_before_real_cli_tui_exists(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        # Pre-TUI: process may already be labeled as codex while status is still
        # unknown and the screen is a bare shell. Live idle/working/blocked/done
        # must not take this branch (see draft / scrolled-chrome tests below).
        self.server.panes["w1:p1"].update({"agent_status": "unknown"})
        self.server.read_text_by_pane["w1:p1"] = "shell % codex"

        with self.assertRaises(CapabilityUnavailableError) as raised:
            await self.runtime.send_text(pane_id, "must remain in composer", True)

        self.assertEqual(raised.exception.code, "herdr_agent_not_ready")
        self.assertFalse(any(method == "agent.prompt" for method, _ in self.server.calls))

    async def test_codex_prompt_is_allowed_after_banner_scrolls_out_of_view(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"]["agent_status"] = "idle"
        self.server.read_text_by_pane["w1:p1"] = (
            "• previous response\n\n"
            "› \x1b[2mRun /review on my current changes\x1b[22m\n\n"
            "  gpt-5.6-sol xhigh · ~/study/worktrees/remote-code-fix"
        )

        sent = await self.runtime.send_text(pane_id, "next turn", True)

        self.assertEqual(sent["transport"], "agent.prompt")
        self.assertIn(
            ("agent.prompt", {
                "target": "w1:p1",
                "text": "next turn",
            }),
            self.server.calls,
        )

    async def test_codex_unknown_lifecycle_uses_composer_proof(self):
        # Herdr 0.9.3 leaves a settled Codex turn `unknown` by design.
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"]["agent_status"] = "unknown"
        self.server.read_text_by_pane["w1:p1"] = (
            "• previous response\n\n"
            "› \x1b[2mAsk Codex to do anything\x1b[22m\n\n"
            "  DeepSeek V4.1 Flash · DeepSeek high · ~/study/repos/remote_code"
        )

        sent = await self.runtime.send_text(pane_id, "/model", True)

        self.assertEqual(sent["transport"], "agent.prompt")
        self.assertEqual(sent["submission_mode"], "control")
        self.assertEqual(
            [p["text"] for m, p in self.server.calls if m == "agent.prompt"],
            ["/model "],
        )

    async def test_codex_unknown_lifecycle_without_composer_proof_fails_closed(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"]["agent_status"] = "unknown"
        self.server.read_text_by_pane["w1:p1"] = (
            "› \x1b[2mAsk Codex to do anything\x1b[22m\n\n"
            "  Select model\n  gpt-6.1-sol\n"
            "  DeepSeek V4.1 Flash · DeepSeek high · ~/study/repos/remote_code"
        )

        with self.assertRaises(CapabilityUnavailableError) as raised:
            await self.runtime.send_text(pane_id, "next task", True)

        self.assertEqual(raised.exception.code, "herdr_prompt_composer_conflict")
        self.assertFalse(any(m == "agent.prompt" for m, _ in self.server.calls))

    async def test_codex_commit_confirmation_accepts_unknown_with_empty_composer(self):
        self.server.panes["w1:p1"]["agent_status"] = "unknown"
        self.server.read_text_by_pane["w1:p1"] = (
            "› \x1b[2mAsk Codex to do anything\x1b[22m\n\n"
            "  gpt-6.1-sol xhigh · ~/study/repos/remote_code"
        )

        agent, committed = await self.runtime._confirm_codex_prompt_committed(
            "w1:p1", "use $review ", settle_transient_status=False,
        )

        self.assertFalse(committed)
        self.assertEqual(agent["agent_status"], "unknown")
        self.assertFalse(any(m == "agent.send_keys" for m, _ in self.server.calls))

    async def test_grok_prompt_is_allowed_after_banner_scrolls_out_of_view(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"].update({
            "agent": "grok",
            "display_agent": "grok",
            "agent_status": "idle",
        })
        self.server.read_text_by_pane["w1:p1"] = (
            "QA_GROK_FINAL_OK\n\n"
            "  ╭────────────────────────────────────╮\n"
            "  │ ❯                                  │\n"
            "  ╰──────── Grok 4.5 (high) · always-approve ─╯"
        )

        sent = await self.runtime.send_text(pane_id, "/new", True)

        self.assertEqual(sent["transport"], "agent.prompt")
        self.assertEqual(sent["submission_mode"], "control")

    async def test_live_agent_with_native_composer_draft_rejects_append(self):
        """An idle TUI with a draft must reject before any bytes are written."""
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"].update({
            "agent": "grok",
            "display_agent": "grok",
            "agent_status": "idle",
        })
        self.server.read_text_by_pane["w1:p1"] = (
            "previous assistant turn\n\n"
            "  ╭────────────────────────────────────╮\n"
            "  │ ❯ 终端里已经打了一半的草稿       │\n"
            "  │   第二行继续输入                │\n"
            "  │   第三行还在                   │\n"
            "  ╰──────── Grok 4.5 (high) · always-approve ─╯"
        )

        with self.assertRaises(CapabilityUnavailableError) as raised:
            await self.runtime.send_text(pane_id, "/clear", True)
        self.assertEqual(raised.exception.code, "herdr_prompt_composer_conflict")
        self.assertFalse(any(method == "agent.prompt" for method, _ in self.server.calls))

    async def test_primary_composer_drafts_and_unknown_screens_block_manual_and_queue(self):
        for backend in ("kimi", "grok", "opencode"):
            for idle_only in (False, True):
                for state in ("unknown", "unknown-lifecycle"):
                    with self.subTest(backend=backend, queue=idle_only, state=state):
                        self.server.panes["w1:p1"].update(agent=backend, display_agent=backend, agent_status="unknown" if state == "unknown-lifecycle" else "idle")
                        self.server.read_text_by_pane["w1:p1"] = (
                            (ROOT / "scripts/fixtures/native-composer" / (backend + "-draft.ansi")).read_text()
                            if state != "unknown" else "unrecognized native screen"
                        )
                        self.server.calls.clear()
                        with self.assertRaises(CapabilityUnavailableError) as raised:
                            await self.runtime.send_text("herdr:remote-code-canary:w1:p1", "new task", True, idle_only=idle_only)
                        self.assertIn(raised.exception.code, {"herdr_prompt_composer_conflict", "queue_agent_not_idle", "herdr_agent_not_ready"})
                        self.assertFalse(any(method == "agent.prompt" for method, _ in self.server.calls))

    async def test_grok_suggestion_persisting_after_clear_allows_manual_and_queued_send(self):
        text = (ROOT / 'scripts/fixtures/native-composer/grok-suggestion.ansi').read_text()
        for idle_only in (False, True):
            with self.subTest(queue=idle_only):
                self.server.panes['w1:p1'].update(agent='grok', display_agent='grok', agent_status='idle')
                self.server.read_text_by_pane['w1:p1'] = text
                self.server.calls.clear()
                # Grok can keep offering the same suggestion after Ctrl-U.
                with patch.object(self.runtime, '_agent_visible_ansi', AsyncMock(return_value=text)):
                    result = await self.runtime.send_text('herdr:remote-code-canary:w1:p1', 'actual web task', True, idle_only=idle_only)
                self.assertTrue(result['accepted'])
                self.assertIsNone(result['preserved_native_draft'], 'ghost words must never be archived as user input')
                self.assertEqual([v['text'] for m,v in self.server.calls if m == 'agent.prompt'], ['actual web task'])

    async def test_codex_animated_particles_allow_manual_and_queue_send(self):
        text = (ROOT / 'scripts/fixtures/native-composer/codex-particles-empty.ansi').read_text()
        for idle_only in (False, True):
            with self.subTest(queue=idle_only):
                self.server.panes['w1:p1'].update(agent='codex', display_agent='codex', agent_status='idle')
                self.server.read_text_by_pane['w1:p1'] = text
                self.server.calls.clear()
                frames = [text, text.replace('⠁', '⠄'), text.replace('⠁', '⢀')]
                with patch.object(self.runtime, '_agent_visible_ansi', AsyncMock(side_effect=frames)):
                    result = await self.runtime.send_text('herdr:remote-code-canary:w1:p1', 'actual web task', True, idle_only=idle_only)
                self.assertTrue(result['accepted'])
                self.assertIsNone(result['preserved_native_draft'])
                self.assertEqual([v['text'] for m,v in self.server.calls if m == 'agent.prompt'], ['actual web task'])

    async def test_native_drafts_are_preserved_then_cleared_before_manual_and_queue_send(self):
        from services.native_drafts import recent_native_drafts
        from services.native_composer import native_composer_state
        for backend in ('codex', 'grok', 'kimi', 'opencode'):
            for idle_only in (False, True):
                with self.subTest(backend=backend, queue=idle_only):
                    fixture = 'codex-painted-draft.ansi' if backend == 'codex' else backend + '-draft.ansi'
                    text = (ROOT / 'scripts/fixtures/native-composer' / fixture).read_text()
                    self.server.panes['w1:p1'].update(agent=backend, display_agent=backend, agent_status='idle')
                    self.server.read_text_by_pane['w1:p1'] = text
                    self.server.calls.clear()
                    result = await self.runtime.send_text('herdr:remote-code-canary:w1:p1', 'WEB ONLY', True, idle_only=idle_only)
                    self.assertTrue(result['accepted'])
                    draft = result['preserved_native_draft']
                    self.assertEqual(draft['text'], native_composer_state(backend, text)['text'])
                    self.assertEqual(recent_native_drafts('herdr:remote-code-canary:w1:p1')[0]['id'], draft['id'])
                    methods = [m for m, _ in self.server.calls]
                    self.assertLess(methods.index('agent.send_keys'), methods.index('agent.prompt'))
                    self.assertEqual([v['text'] for m,v in self.server.calls if m == 'agent.prompt'], ['WEB ONLY'])

    async def test_draft_changes_or_failed_clear_never_submit(self):
        text = (ROOT / 'scripts/fixtures/native-composer/grok-draft.ansi').read_text()
        for changed in (True, False):
            with self.subTest(changed=changed):
                self.server.panes['w1:p1'].update(agent='grok', display_agent='grok', agent_status='idle')
                self.server.read_text_by_pane['w1:p1'] = text
                self.server.calls.clear()
                probe = AsyncMock(side_effect=[text, text.replace('QA retained draft', 'changed')]) if changed else AsyncMock(return_value=text)
                with patch.object(self.runtime, '_agent_visible_ansi', probe):
                    with self.assertRaises(CapabilityUnavailableError):
                        await self.runtime.send_text('herdr:remote-code-canary:w1:p1', 'WEB ONLY', True)
                self.assertFalse(any(m == 'agent.prompt' for m,_ in self.server.calls))
                clears = [p for m,p in self.server.calls if m == 'agent.send_keys']
                self.assertEqual(len(clears), 0 if changed else 1)

    async def test_failed_draft_backup_prevents_any_clear_or_prompt(self):
        self.server.panes['w1:p1'].update(agent='grok', display_agent='grok', agent_status='idle')
        self.server.read_text_by_pane['w1:p1'] = (ROOT / 'scripts/fixtures/native-composer/grok-draft.ansi').read_text()
        self.server.calls.clear()
        with patch('runtime.herdr_runtime.preserve_native_draft', side_effect=OSError('disk full')):
            with self.assertRaises(CapabilityUnavailableError):
                await self.runtime.send_text('herdr:remote-code-canary:w1:p1', 'WEB ONLY', True)
        self.assertFalse(any(m in {'agent.prompt','agent.send_keys'} for m,_ in self.server.calls))

    async def test_live_idle_agent_allows_send_when_ready_chrome_scrolled_away(self):
        """Herdr idle/working/blocked/done means TUI exists even without footer."""
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"].update({
            "agent": "claude",
            "display_agent": "claude",
            "agent_status": "idle",
        })
        # Long transcript only — product banner and composer chrome scrolled out.
        self.server.read_text_by_pane["w1:p1"] = (
            "assistant: finished analysis of the wallet cluster\n"
            "user: follow up please\n"
            "assistant: done\n"
        )

        sent = await self.runtime.send_text(pane_id, "next question", True)

        self.assertEqual(sent["transport"], "agent.prompt")
        self.assertEqual(sent["submission_mode"], "turn")

    async def test_startup_screen_still_blocks_even_if_status_looks_idle(self):
        pane_id = "herdr:remote-code-canary:w1:p1"
        self.server.panes["w1:p1"].update({
            "agent": "codex",
            "display_agent": "codex",
            "agent_status": "idle",
        })
        self.server.read_text_by_pane["w1:p1"] = (
            "Updating Codex via `brew upgrade --cask codex`...\n"
            "==> Auto-updating Homebrew..."
        )

        with self.assertRaises(CapabilityUnavailableError) as raised:
            await self.runtime.send_text(pane_id, "must not disappear", True)

        self.assertEqual(raised.exception.code, "herdr_agent_not_ready")
        self.assertFalse(any(method == "agent.prompt" for method, _ in self.server.calls))

    async def test_shell_submit_keeps_atomic_pane_input_transport(self):
        workspace = await self.runtime.create_workspace(str(ROOT), "shell-submit")

        sent = await self.runtime.send_text(workspace["root_pane_id"], "pwd", True)

        method, params = next(
            (method, params)
            for method, params in reversed(self.server.calls)
            if method in {"agent.prompt", "pane.send_input"}
        )
        self.assertEqual(method, "pane.send_input")
        self.assertEqual(params, {
            "pane_id": "w2:p1",
            "text": "pwd",
            "keys": ["enter"],
        })
        self.assertEqual(sent["transport"], "pane.send_input")

    async def test_existing_workspace_agent_gets_dedicated_tab(self):
        before = self.server.snapshot()
        created = await self.runtime.create_pane("w1", "codex", str(ROOT), label="same")

        methods = [method for method, _ in self.server.calls]
        self.assertEqual(methods.count("agent.start"), 1)
        self.assertNotIn("pane.split", methods)
        self.assertIn("tab.create", methods)
        self.assertEqual(created.tab_id, "w1:t2")
        self.assertEqual(created.native_pane_id, "w1:p2")
        self.assertEqual(self.server.tabs[created.tab_id]["pane_count"], 1)
        self.assertEqual(self.server.tabs["w1:t1"], before["tabs"][0])
        self.assertEqual(self.server.panes["w1:p1"], before["panes"][0])
        observations = [
            item for item in self.server.tab_get_observations
            if item["tab_id"] == created.tab_id
        ]
        self.assertEqual([item["pane_count"] for item in observations], [1, 1])
        launches = [params for method, params in self.server.calls if method == "agent.start"]
        self.assertEqual(len(launches), 1)
        self.assertEqual(launches[0]["pane_id"], created.native_pane_id)

    async def test_get_pane_keeps_the_numeric_terminal_tab_label(self):
        await self.runtime.snapshot()

        pane = await self.runtime.get_pane("herdr:remote-code-canary:w1:p1")

        self.assertEqual(pane.label, "1")
        self.assertEqual(pane.backend, "codex")

    async def test_rename_pane_renames_the_terminal_tab(self):
        result = await self.runtime.rename_pane("herdr:remote-code-canary:w1:p1", "review")
        pane = (await self.runtime.snapshot()).panes[0]

        self.assertEqual(result["label"], "review")
        self.assertEqual(self.server.tabs["w1:t1"]["label"], "review")
        self.assertEqual(pane.label, "review")
        methods = [method for method, _ in self.server.calls]
        self.assertIn("tab.rename", methods)
        self.assertNotIn("pane.rename", methods)

    async def test_first_agent_reuses_new_workspace_root(self):
        created = await self.runtime.create_pane(None, "codex", str(ROOT), label="fresh")

        methods = [method for method, _ in self.server.calls]
        self.assertEqual(methods.count("workspace.create"), 1)
        self.assertNotIn("tab.create", methods)
        self.assertEqual(methods.count("tab.rename"), 1)
        self.assertEqual(methods.count("agent.start"), 1)
        self.assertEqual(created.workspace_id, "w2")
        self.assertEqual(created.tab_id, "w2:t1")
        self.assertEqual(created.native_pane_id, "w2:p1")
        self.assertEqual(self.server.workspaces["w2"]["tab_count"], 1)
        self.assertEqual(self.server.workspaces["w2"]["pane_count"], 1)
        observations = [
            item for item in self.server.tab_get_observations
            if item["tab_id"] == created.tab_id
        ]
        self.assertEqual([item["pane_count"] for item in observations], [1, 1])

    async def test_existing_workspace_launch_failure_closes_only_new_tab(self):
        before = self.server.snapshot()
        self.server.fail_once.add("agent.start")

        with self.assertRaises(RuntimeUnavailableError) as raised:
            await self.runtime.create_pane("w1", "codex", str(ROOT), label="failure")

        self.assertEqual(raised.exception.code, "herdr_injected_failure")
        self.assertEqual(self.server.snapshot(), before)
        closes = [(method, params) for method, params in self.server.calls if method.endswith(".close")]
        self.assertEqual(closes, [("tab.close", {"tab_id": "w1:t2"})])

    async def test_fresh_workspace_launch_failure_closes_created_workspace(self):
        before = self.server.snapshot()
        self.server.fail_once.add("agent.start")

        with self.assertRaises(RuntimeUnavailableError) as raised:
            await self.runtime.create_pane(None, "codex", str(ROOT), label="failure")

        self.assertEqual(raised.exception.code, "herdr_injected_failure")
        self.assertEqual(self.server.snapshot(), before)
        closes = [(method, params) for method, params in self.server.calls if method.endswith(".close")]
        self.assertEqual(closes, [("workspace.close", {"workspace_id": "w2"})])

    async def test_concurrent_same_label_agents_get_distinct_single_pane_tabs(self):
        first, second = await asyncio.gather(
            self.runtime.create_pane("w1", "codex", str(ROOT), label="same"),
            self.runtime.create_pane("w1", "codex", str(ROOT), label="same"),
        )

        self.assertEqual({first.tab_id, second.tab_id}, {"w1:t2", "w1:t3"})
        self.assertEqual({first.native_pane_id, second.native_pane_id}, {"w1:p2", "w1:p3"})
        self.assertTrue(all(self.server.tabs[item.tab_id]["pane_count"] == 1 for item in (first, second)))
        methods = [method for method, _ in self.server.calls]
        self.assertEqual(methods.count("agent.start"), 2)
        self.assertNotIn("pane.split", methods)
        launch_targets = {
            params["pane_id"] for method, params in self.server.calls
            if method == "agent.start"
        }
        self.assertEqual(launch_targets, {"w1:p2", "w1:p3"})

    async def test_uncertain_create_outcome_is_not_replayed_or_guessed(self):
        self.server.hang_methods = frozenset({"tab.create"})

        with self.assertRaises(RuntimeUnavailableError) as raised:
            await self.runtime.create_pane("w1", "codex", str(ROOT), label="uncertain")

        self.assertEqual(raised.exception.code, "herdr_create_outcome_unknown")
        methods = [method for method, _ in self.server.calls]
        self.assertEqual(methods.count("tab.create"), 1)
        self.assertNotIn("tab.close", methods)
        self.assertNotIn("workspace.close", methods)

    async def test_uncertain_native_agent_start_is_not_rolled_back_or_replayed(self):
        self.server.hang_methods = frozenset({"agent.start"})

        with patch("runtime.herdr_runtime._AGENT_START_REQUEST_TIMEOUT_MS", 100):
            with self.assertRaises(RuntimeUnavailableError) as raised:
                await self.runtime.create_pane("w1", "codex", str(ROOT), label="uncertain-start")

        self.assertEqual(raised.exception.code, "herdr_agent_start_outcome_unknown")
        methods = [method for method, _ in self.server.calls]
        self.assertEqual(methods.count("agent.start"), 1)
        self.assertNotIn("tab.close", methods)

    async def test_rollback_failure_is_reported_without_retry(self):
        self.server.fail_once.update({"agent.start", "tab.close"})

        with self.assertRaises(RuntimeUnavailableError) as raised:
            await self.runtime.create_pane("w1", "codex", str(ROOT), label="rollback")

        self.assertEqual(raised.exception.code, "herdr_create_rollback_unconfirmed")
        methods = [method for method, _ in self.server.calls]
        self.assertEqual(methods.count("agent.start"), 1)
        self.assertEqual(methods.count("tab.close"), 1)

    async def test_event_handshake_subscribes_before_authoritative_snapshot(self):
        pump = HerdrEventPump(self.runtime, self.bus, reconnect_max_ms=1000)
        async with self.bus.subscribe() as stream:
            pump.start()
            events = [await asyncio.wait_for(anext(stream), 1) for _ in range(3)]
            await pump.stop()
        event_methods = [method for method, _ in self.server.calls][-5:]
        # Herdr 0.9 subscriptions are live-only: the authoritative snapshot is
        # taken after the subscription starts so no change falls in the gap.
        self.assertEqual(event_methods, [
            "ping", "session.snapshot", "events.subscribe", "session.snapshot", "agent.get",
        ])
        self.assertEqual([event.event_type for event in events], [
            "runtime.connected", "runtime.snapshot_invalidated", "agent.status_changed",
        ])
        self.assertEqual(events[-1].resource_id, "herdr:remote-code-canary:w1:p1")

    async def test_delayed_working_event_is_replaced_by_current_done_agent_state(self):
        self.server.agent_overrides["w1:p1"] = {
            "agent_status": "done",
            "state_change_seq": 12,
        }
        stale = RuntimeEvent(
            event_type="agent.status_changed",
            runtime="herdr",
            runtime_session="remote-code-canary",
            resource_id="herdr:remote-code-canary:w1:p1",
            revision=10,
            payload={"agent_status": "working"},
        )

        current = await self.runtime._authoritative_agent_status_event(stale)

        self.assertEqual(current.payload["agent_status"], "done")
        self.assertEqual(current.payload["state_change_seq"], 12)
        self.assertEqual(current.payload["completion_seq"], 0)
        self.assertEqual(current.payload["status_source"], "herdr_agent_get")


class HerdrProtocolMismatchTests(unittest.IsolatedAsyncioTestCase):
    async def test_unknown_protocol_is_explicitly_unavailable(self):
        server = FakeHerdrTransport(protocol=99)
        client = HerdrClient(
            Path("/fixture/herdr.sock"),
            schema_path=SCHEMA_PATH,
            timeout_ms=500,
            connector=server.connect,
        )
        try:
            with self.assertRaises(RuntimeUnavailableError) as raised:
                await client.ping()
            self.assertEqual(raised.exception.code, "herdr_protocol_mismatch")
        finally:
            await client.close()

    async def test_request_timeout_is_explicit_network_error(self):
        server = FakeHerdrTransport(hang_methods=frozenset({"pane.read"}))
        client = HerdrClient(
            Path("/fixture/herdr.sock"),
            schema_path=SCHEMA_PATH,
            timeout_ms=100,
            connector=server.connect,
        )
        try:
            await client.ping()
            with self.assertRaises(RuntimeUnavailableError) as raised:
                await client.request("pane.read", {"pane_id": "w1:p1"})
            self.assertEqual(raised.exception.code, "herdr_request_timeout")
            self.assertIn("Network Error", str(raised.exception))
        finally:
            await client.close()


class HerdrReconnectTests(unittest.IsolatedAsyncioTestCase):
    async def test_pane_created_during_handshake_resubscribes_before_snapshot(self):
        server = FakeHerdrTransport(pane_created_once=True)
        bus = EventBus(queue_size=32)
        client = HerdrClient(
            Path("/fixture/herdr.sock"),
            schema_path=SCHEMA_PATH,
            timeout_ms=500,
            connector=server.connect,
        )
        runtime = HerdrRuntime(client, session_name="remote-code-canary", event_bus=bus, allowed_root=ROOT)
        pump = HerdrEventPump(runtime, bus, reconnect_max_ms=1000)
        observed = []
        try:
            async with bus.subscribe() as stream:
                pump.start()
                while "agent.status_changed" not in observed:
                    observed.append((await asyncio.wait_for(anext(stream), 1.5)).event_type)
            # The pane appeared between subscribe and the authoritative
            # snapshot, so the handshake is repeated with its pane scope and
            # only one connected snapshot reaches subscribers.
            self.assertEqual(observed.count("runtime.connected"), 1)
            self.assertNotIn("runtime.disconnected", observed)
            self.assertEqual(server.event_subscribe_count, 2)
            subscriptions = [
                params.get("subscriptions") or []
                for method, params in server.calls
                if method == "events.subscribe"
            ]
            self.assertEqual(len(subscriptions), 2)
            self.assertNotIn(
                {"type": "pane.agent_status_changed", "pane_id": "w1:p2"},
                subscriptions[0],
            )
            self.assertIn(
                {"type": "pane.agent_status_changed", "pane_id": "w1:p2"},
                subscriptions[1],
            )
            self.assertIn({"type": "pane.updated"}, subscriptions[1])
            self.assertIn({"type": "workspace.reordered"}, subscriptions[1])
            self.assertNotIn(
                {"type": "pane.output_changed", "pane_id": "w1:p2"},
                subscriptions[1],
            )
        finally:
            await pump.stop()
            await client.close()

    async def test_events_lost_resubscribes_immediately_without_disconnect(self):
        server = FakeHerdrTransport(events_lost=1)
        bus = EventBus(queue_size=32)
        client = HerdrClient(
            Path("/fixture/herdr.sock"),
            schema_path=SCHEMA_PATH,
            timeout_ms=500,
            connector=server.connect,
        )
        runtime = HerdrRuntime(client, session_name="remote-code-canary", event_bus=bus, allowed_root=ROOT)
        pump = HerdrEventPump(runtime, bus, reconnect_max_ms=30_000)
        observed = []
        try:
            loop = asyncio.get_running_loop()
            started = loop.time()
            async with bus.subscribe() as stream:
                pump.start()
                while observed.count("runtime.connected") < 2:
                    observed.append((await asyncio.wait_for(anext(stream), 1.5)).event_type)
            # No 1s backoff and no user-visible disconnect for a lagging reader.
            self.assertLess(loop.time() - started, 0.9)
            self.assertNotIn("runtime.disconnected", observed)
            self.assertEqual(server.event_subscribe_count, 2)
        finally:
            await pump.stop()
            await client.close()

    async def test_repeated_events_lost_falls_back_to_visible_disconnect(self):
        server = FakeHerdrTransport(events_lost=10)
        bus = EventBus(queue_size=64)
        client = HerdrClient(
            Path("/fixture/herdr.sock"),
            schema_path=SCHEMA_PATH,
            timeout_ms=500,
            connector=server.connect,
        )
        runtime = HerdrRuntime(client, session_name="remote-code-canary", event_bus=bus, allowed_root=ROOT)
        pump = HerdrEventPump(runtime, bus, reconnect_max_ms=1000)
        observed = []
        try:
            async with bus.subscribe() as stream:
                pump.start()
                while "runtime.disconnected" not in observed:
                    observed.append((await asyncio.wait_for(anext(stream), 1.5)).event_type)
            self.assertEqual(observed.count("runtime.connected"), 4, observed)
        finally:
            await pump.stop()
            await client.close()

    async def test_event_disconnect_restarts_with_ping_snapshot_subscribe(self):
        server = FakeHerdrTransport(event_disconnects=1)
        bus = EventBus(queue_size=32)
        client = HerdrClient(
            Path("/fixture/herdr.sock"),
            schema_path=SCHEMA_PATH,
            timeout_ms=500,
            connector=server.connect,
        )
        runtime = HerdrRuntime(client, session_name="remote-code-canary", event_bus=bus, allowed_root=ROOT)
        pump = HerdrEventPump(runtime, bus, reconnect_max_ms=1000)
        observed = []
        try:
            async with bus.subscribe() as stream:
                pump.start()
                while observed.count("runtime.connected") < 2:
                    observed.append((await asyncio.wait_for(anext(stream), 2.5)).event_type)
            handshakes = [method for method, _ in server.calls if method in {
                "ping", "session.snapshot", "events.subscribe",
            }]
            self.assertEqual(handshakes[:8], [
                "ping", "session.snapshot", "events.subscribe", "session.snapshot",
                "ping", "session.snapshot", "events.subscribe", "session.snapshot",
            ])
            self.assertIn("runtime.disconnected", observed)
        finally:
            await pump.stop()
            await client.close()

    async def test_replayed_pane_created_event_does_not_spin_resubscriptions(self):
        server = FakeHerdrTransport(pane_created_once=True, replay_pane_created=True)
        bus = EventBus(queue_size=32)
        client = HerdrClient(
            Path("/fixture/herdr.sock"),
            schema_path=SCHEMA_PATH,
            timeout_ms=500,
            connector=server.connect,
        )
        runtime = HerdrRuntime(client, session_name="remote-code-canary", event_bus=bus, allowed_root=ROOT)
        pump = HerdrEventPump(runtime, bus, reconnect_max_ms=1000)
        try:
            pump.start()
            for _ in range(50):
                if server.event_subscribe_count >= 3:
                    break
                await asyncio.sleep(0.01)
            await asyncio.sleep(0.15)
            # Handshake retry (pane appeared in the gap) plus one resubscribe
            # for the first replayed pane.created; later replays must not spin.
            self.assertEqual(server.event_subscribe_count, 3)
        finally:
            await pump.stop()
            await client.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
