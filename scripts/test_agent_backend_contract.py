#!/usr/bin/env python3
"""Supported Agent backend contract tests."""

from __future__ import annotations

import sys
import json
import os
import tempfile
import unittest
import asyncio
from datetime import datetime
from dataclasses import replace
from unittest import mock
from pathlib import Path
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from agent_backends.base import AgentBackend
from agent_backends.base import SessionRef
from agent_backends.base import strip_user_noise
from agent_backends.claude import ClaudeBackend
from agent_backends.codex import CodexBackend
from agent_backends.registry import build_default_registry
from routers.agents import (
    authoritative_transcript_state,
    pending_agent_transcript_payload,
    read_activity_payload,
    _refine_cursor_hud,
)
from runtime.models import RuntimePane
from services.herdr_inventory import inventory_pane_row
from services.history_catalog import list_grok_sessions
from services.queue_completion import ACTIVITY_SCAN_BYTES, read_session_activity


def pane(command: str, backend: str) -> RuntimePane:
    return RuntimePane(
        id=f"herdr:remote-code:p{len(command)}", runtime="herdr", runtime_session="remote-code",
        native_pane_id=f"p{len(command)}", workspace_id="s", tab_id="w", cwd="/tmp",
        command=command, backend=backend, capabilities=("read",),
    )


class AgentBackendContractTests(unittest.TestCase):
    def test_grok_rewind_invalidates_history_and_discards_old_stream_finals(self):
        from agent_backends.grok_contract import _extract_finals_from_updates
        def row(kind, **fields):
            return {"timestamp": 123, "params": {"update": {"sessionUpdate": kind, **fields}, "_meta": {"eventId": "rewind-1"}}}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "updates.jsonl"
            records = [row("agent_message_chunk", content={"text": "reverted reply"}), row("turn_completed", stop_reason="stop"), row("rewind_marker", target_prompt_index=0, created_at="now")]
            path.write_text("\n".join(json.dumps(r) for r in records) + "\n")
            state = {}
            finals, tail, _events = _extract_finals_from_updates(path, history_state=state)
            self.assertEqual(finals, [])
            self.assertEqual(tail, "done")
            self.assertEqual(state["revision"], "grok:rewind:rewind-1")

    def test_all_backends_share_contract_without_runtime_dependency(self):
        registry = build_default_registry()
        self.assertEqual(
            {backend.backend_id for backend in registry.all()},
            {"claude", "codex", "cursor", "grok", "kimi", "agy", "opencode"},
        )
        for backend in registry.all():
            self.assertIsInstance(backend, AgentBackend)
            self.assertGreater(backend.detect(pane(backend.backend_id, backend.backend_id)), 0.9)
            self.assertIn(backend.normalize_status("working", {}), {"working"})
            self.assertTrue(backend.build_new_command("/tmp"))
            self.assertIsInstance(backend.list_commands(), list)

    def test_grok_native_restore_uses_validated_herdr_session_id(self):
        backend = build_default_registry().get("grok")
        session_id = "019f4571-80e7-7150-ac07-72b16d7810f1"
        self.assertEqual(
            backend.build_resume_command(session_id),
            f"grok --resume {session_id}",
        )
        for invalid in ("", "../session", "session id", "--help", "session-123", "a/../../b"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                backend.build_resume_command(invalid)

    def test_grok_history_catalog_uses_exact_validated_resume_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cwd = home / "project"
            cwd.mkdir()
            session_id = "019f4571-80e7-7150-ac07-72b16d7810f1"
            session_dir = home / ".grok" / "sessions" / "encoded" / session_id
            session_dir.mkdir(parents=True)
            (session_dir / "chat_history.jsonl").write_text(
                json.dumps({"cwd": str(cwd), "role": "user", "text": "hello"}) + "\n",
                encoding="utf-8",
            )
            with mock.patch.dict(os.environ, {"HOME": str(home)}):
                sessions = list_grok_sessions(str(cwd))
            self.assertEqual(len(sessions), 1)
            self.assertEqual(sessions[0]["resume_command"], f"grok --resume {session_id}")

    def test_codex_requires_exact_session_identity_before_reading_history(self):
        """A fresh pane must not inherit an older rollout that shares its cwd."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            rollout = root / "2026" / "07" / "10" / "rollout-old.jsonl"
            rollout.parent.mkdir(parents=True)
            cwd = Path(tmp) / "net"
            cwd.mkdir()
            old_id = "old-session-id"
            rollout.write_text(
                json.dumps({
                    "type": "session_meta",
                    "payload": {
                        "id": old_id,
                        "cwd": str(cwd),
                        "forked_from_id": "parent-session-id",
                    },
                }) + "\n",
                encoding="utf-8",
            )
            backend = CodexBackend(sessions_root=root)

            def codex_pane(kind: str = "", value: str = "") -> RuntimePane:
                return RuntimePane(
                    id="herdr:default:w2:p2",
                    runtime="herdr",
                    runtime_session="default",
                    native_pane_id="w2:p2",
                    workspace_id="w2",
                    tab_id="w2:t2",
                    cwd=str(cwd),
                    command="codex",
                    backend="codex",
                    agent_session_kind=kind,
                    agent_session_value=value,
                )

            self.assertIsNone(backend.resolve_session(codex_pane()))
            self.assertIsNone(backend.resolve_session(codex_pane("id", "not-the-old-session")))
            resolved = backend.resolve_session(codex_pane("id", old_id))
            self.assertIsNotNone(resolved)
            self.assertEqual(resolved.session_id, old_id)
            transcript = backend.read_transcript(resolved)
            self.assertEqual(
                transcript["session_meta"]["forked_from_id"],
                "parent-session-id",
            )

    def test_codex_foreground_process_selects_only_open_top_level_user_rollout(self):
        """Nested Codex output must not replace the pane's durable parent session."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            cwd = Path(tmp) / "demo-app"
            cwd.mkdir()
            top_level = root / "2026" / "07" / "27" / "rollout-parent.jsonl"
            subagent = root / "2026" / "07" / "28" / "rollout-subagent.jsonl"
            top_level.parent.mkdir(parents=True)
            subagent.parent.mkdir(parents=True)
            top_level.write_text(
                json.dumps({
                    "type": "session_meta",
                    "payload": {
                        "id": "parent-session",
                        "cwd": str(cwd),
                        "thread_source": "user",
                    },
                }) + "\n",
                encoding="utf-8",
            )
            subagent.write_text(
                json.dumps({
                    "type": "session_meta",
                    "payload": {
                        "id": "nested-session",
                        "cwd": str(cwd),
                        "thread_source": "subagent",
                    },
                }) + "\n",
                encoding="utf-8",
            )
            backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda pid: (
                    [subagent, top_level] if pid == 4242 else []
                ),
            )
            live = RuntimePane(
                id="herdr:default:w4:p4",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w4:p4",
                workspace_id="w4",
                tab_id="w4:t4",
                cwd=str(cwd),
                command="codex",
                backend="codex",
                agent_session_kind="id",
                agent_session_value="nested-ephemeral-session",
                agent_session_source="herdr:codex",
                agent_process_id="4242",
                agent_process_source="herdr_pane_process_info",
            )

            resolved = backend.resolve_session(live)

            self.assertIsNotNone(resolved)
            self.assertEqual(resolved.session_id, "parent-session")
            self.assertEqual(Path(resolved.chat_history), top_level.resolve())
            missing_screen_identity = replace(
                live,
                agent_session_kind="",
                agent_session_value="",
                agent_session_source="",
            )
            recovered = backend.resolve_session(missing_screen_identity)
            self.assertIsNotNone(recovered)
            self.assertEqual(recovered.session_id, "parent-session")

    def test_codex_foreground_process_fails_closed_when_top_level_rollout_is_ambiguous(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            cwd = Path(tmp) / "demo-app"
            cwd.mkdir()
            candidates = []
            for suffix in ("one", "two"):
                rollout = root / "2026" / "07" / "27" / f"rollout-{suffix}.jsonl"
                rollout.parent.mkdir(parents=True, exist_ok=True)
                rollout.write_text(
                    json.dumps({
                        "type": "session_meta",
                        "payload": {
                            "id": f"session-{suffix}",
                            "cwd": str(cwd),
                            "thread_source": "user",
                        },
                    }) + "\n",
                    encoding="utf-8",
                )
                candidates.append(rollout)
            backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda _pid: candidates,
            )
            live = RuntimePane(
                id="herdr:default:w4:p4",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w4:p4",
                workspace_id="w4",
                tab_id="w4:t4",
                cwd=str(cwd),
                command="codex",
                backend="codex",
                agent_session_kind="id",
                agent_session_value="nested-ephemeral-session",
                agent_session_source="herdr:codex",
                agent_process_id="4242",
                agent_process_source="herdr_pane_process_info",
            )

            self.assertIsNone(backend.resolve_session(live))

    def test_codex_foreground_process_recovers_closed_rollout_from_process_birth(self):
        """A live pane stays bound after Codex closes its rollout file descriptor."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            cwd = Path(tmp) / "demo-app"
            cwd.mkdir()
            rollout = (
                root
                / "2026"
                / "08"
                / "01"
                / "rollout-2026-08-01T21-27-56-session-current.jsonl"
            )
            rollout.parent.mkdir(parents=True)
            rollout.write_text(
                json.dumps({
                    "type": "session_meta",
                    "payload": {
                        "id": "session-current",
                        "cwd": str(cwd),
                        "thread_source": "user",
                    },
                }) + "\n",
                encoding="utf-8",
            )
            backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda _pid: [],
                process_start_resolver=lambda _pid: datetime(
                    2026, 8, 1, 21, 27, 55
                ).timestamp(),
            )
            live = RuntimePane(
                id="herdr:default:w4:p8",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w4:p8",
                workspace_id="w4",
                tab_id="w4:t8",
                cwd=str(cwd),
                command="codex",
                backend="codex",
                agent_process_id="4242",
                agent_process_source="herdr_pane_process_info",
            )

            resolved = backend.resolve_session(live)

            self.assertIsNotNone(resolved)
            self.assertEqual(resolved.session_id, "session-current")
            self.assertEqual(Path(resolved.chat_history), rollout.resolve())

    def test_codex_process_cache_is_scoped_to_pid_birth(self):
        """A reused PID must never inherit the previous process's rollout."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            cwd = Path(tmp) / "demo-app"
            cwd.mkdir()
            starts = [
                datetime(2026, 8, 1, 21, 27, 55).timestamp(),
                datetime(2026, 8, 1, 22, 30, 0).timestamp(),
            ]
            for stamp, session_id in (
                ("2026-08-01T21-27-56", "session-one"),
                ("2026-08-01T22-30-01", "session-two"),
            ):
                rollout = root / "2026" / "08" / "01" / f"rollout-{stamp}-{session_id}.jsonl"
                rollout.parent.mkdir(parents=True, exist_ok=True)
                rollout.write_text(
                    json.dumps({
                        "type": "session_meta",
                        "payload": {
                            "id": session_id,
                            "cwd": str(cwd),
                            "thread_source": "user",
                        },
                    }) + "\n",
                    encoding="utf-8",
                )
            current_start = [starts[0]]
            backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda _pid: [],
                process_start_resolver=lambda _pid: current_start[0],
            )
            live = RuntimePane(
                id="herdr:default:w4:p8",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w4:p8",
                workspace_id="w4",
                tab_id="w4:t8",
                cwd=str(cwd),
                command="codex",
                backend="codex",
                agent_process_id="4242",
                agent_process_source="herdr_pane_process_info",
            )

            first = backend.resolve_session(live)
            current_start[0] = starts[1]
            second = backend.resolve_session(live)

            self.assertIsNotNone(first)
            self.assertIsNotNone(second)
            self.assertEqual(first.session_id, "session-one")
            self.assertEqual(second.session_id, "session-two")

    def test_codex_process_birth_fails_closed_on_same_cwd_ambiguity(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            cwd = Path(tmp) / "demo-app"
            cwd.mkdir()
            for second, session_id in ((56, "session-one"), (57, "session-two")):
                rollout = (
                    root
                    / "2026"
                    / "08"
                    / "01"
                    / f"rollout-2026-08-01T21-27-{second}-{session_id}.jsonl"
                )
                rollout.parent.mkdir(parents=True, exist_ok=True)
                rollout.write_text(
                    json.dumps({
                        "type": "session_meta",
                        "payload": {
                            "id": session_id,
                            "cwd": str(cwd),
                            "thread_source": "user",
                        },
                    }) + "\n",
                    encoding="utf-8",
                )
            backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda _pid: [],
                process_start_resolver=lambda _pid: datetime(
                    2026, 8, 1, 21, 27, 55
                ).timestamp(),
            )
            live = RuntimePane(
                id="herdr:default:w4:p8",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w4:p8",
                workspace_id="w4",
                tab_id="w4:t8",
                cwd=str(cwd),
                command="codex",
                backend="codex",
                agent_process_id="4242",
                agent_process_source="herdr_pane_process_info",
            )

            self.assertIsNone(backend.resolve_session(live))

    def test_codex_visible_screen_rebinds_stale_reported_session(self):
        """A pane that switched threads must not keep rendering its launch transcript."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            cwd = Path(tmp) / "demo-app"
            cwd.mkdir()

            def write_rollout(stamp: str, session_id: str, assistant_text: str) -> Path:
                rollout = (
                    root
                    / "2026"
                    / "08"
                    / "04"
                    / f"rollout-{stamp}-{session_id}.jsonl"
                )
                rollout.parent.mkdir(parents=True, exist_ok=True)
                rollout.write_text(
                    "\n".join((
                        json.dumps({
                            "type": "session_meta",
                            "payload": {
                                "id": session_id,
                                "cwd": str(cwd),
                                "thread_source": "user",
                            },
                        }),
                        json.dumps({
                            "type": "response_item",
                            "payload": {
                                "type": "message",
                                "role": "assistant",
                                "content": [{
                                    "type": "output_text",
                                    "text": assistant_text,
                                }],
                            },
                        }),
                    )) + "\n",
                    encoding="utf-8",
                )
                return rollout

            stale = write_rollout(
                "2026-08-04T12-47-28",
                "stale-launch-session",
                "Yield network diagnosis from the previous conversation only.",
            )
            current_text = (
                "PHASE_DONE:5 ALPHA_LOOP_COMPLETE. Phase 5 production backup, "
                "full verification, and every DemoApp worktree cleanup completed."
            )
            current = write_rollout(
                "2026-08-04T14-21-17",
                "current-visible-session",
                current_text,
            )
            write_rollout(
                "2026-08-04T18-56-30",
                "other-pane-session",
                "A separate Codex pane is implementing four unrelated upgrade tasks.",
            )
            backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda _pid: [],
                process_start_resolver=lambda _pid: datetime(
                    2026, 8, 4, 12, 47, 28
                ).timestamp(),
            )
            live = RuntimePane(
                id="herdr:default:w4:p3",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w4:p3",
                workspace_id="w4",
                tab_id="w4:t3",
                cwd=str(cwd),
                command="codex --yolo resume stale-launch-session",
                backend="codex",
                agent_session_kind="id",
                agent_session_value="stale-launch-session",
                agent_session_source="herdr:codex",
                agent_process_id="4242",
                agent_process_source="herdr_pane_process_info",
            )

            launch_session = backend.resolve_session(live)
            rebound = backend.resolve_session_from_screen(
                live,
                "\n".join((
                    "terminal scrollback",
                    current_text,
                    "Worked for 2h 27m 56s",
                    "Summarize recent commits",
                )),
            )

            self.assertIsNotNone(launch_session)
            self.assertEqual(Path(launch_session.chat_history), stale.resolve())
            self.assertIsNotNone(rebound)
            self.assertEqual(rebound.session_id, "current-visible-session")
            self.assertEqual(Path(rebound.chat_history), current.resolve())
            self.assertEqual(
                backend.resolve_session(live).session_id,
                "current-visible-session",
            )

            write_rollout(
                "2026-08-04T15-00-00",
                "duplicate-visible-session",
                current_text,
            )
            ambiguous_backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda _pid: [],
                process_start_resolver=lambda _pid: datetime(
                    2026, 8, 4, 12, 47, 28
                ).timestamp(),
            )
            self.assertIsNone(
                ambiguous_backend.resolve_session_from_screen(live, current_text)
            )

            # Herdr catches up after a native fork. Its new exact ID must
            # invalidate a screen binding cached for the same PID and start.
            # Parent/child messages can be identical after resubmitting rewind.
            write_rollout(
                "2026-08-04T19-00-00", "native-fork-session", current_text,
            )
            forked = replace(live, agent_session_value="native-fork-session")
            self.assertEqual(
                backend.resolve_session(forked).session_id, "native-fork-session",
            )
            self.assertEqual(
                backend.resolve_session_from_screen(forked, current_text).session_id,
                "native-fork-session",
            )
            self.assertEqual(
                backend.resolve_session(live).session_id, "stale-launch-session",
            )

    def test_codex_visible_screen_rebinds_unique_short_turn_after_clear(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            cwd = Path(tmp) / "repo"
            cwd.mkdir()

            def write_rollout(stamp: str, session_id: str, prompt: str, reply: str) -> Path:
                rollout = root / "2026" / "08" / "05" / f"rollout-{stamp}-{session_id}.jsonl"
                rollout.parent.mkdir(parents=True, exist_ok=True)
                rows = [
                    {"type": "session_meta", "payload": {
                        "id": session_id, "cwd": str(cwd), "thread_source": "user",
                    }},
                    {"type": "response_item", "payload": {
                        "type": "message", "role": "user",
                        "content": [{"type": "input_text", "text": prompt}],
                    }},
                    {"type": "response_item", "payload": {
                        "type": "message", "role": "assistant",
                        "content": [{"type": "output_text", "text": reply}],
                    }},
                ]
                rollout.write_text(
                    "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n",
                    encoding="utf-8",
                )
                return rollout

            old = write_rollout(
                "2026-08-05T06-00-00", "old-session",
                "仅回复 QA_CODEX_OK", "QA_CODEX_OK",
            )
            new = write_rollout(
                "2026-08-05T06-01-00", "new-session",
                "仅回复 QA_AFTER_CLEAR", "QA_AFTER_CLEAR",
            )
            backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda _pid: [],
                process_start_resolver=lambda _pid: datetime(2026, 8, 5, 5, 59).timestamp(),
            )
            pane = RuntimePane(
                id="herdr:qa:w1:p1", runtime="herdr", runtime_session="qa",
                native_pane_id="w1:p1", workspace_id="w1", tab_id="w1:t1",
                cwd=str(cwd), command="codex resume old-session", backend="codex",
                agent_session_kind="id", agent_session_value="old-session",
                agent_session_source="herdr:codex", agent_process_id="4242",
            )

            current = backend.resolve_session(pane)
            rebound = backend.resolve_session_from_screen(
                pane,
                "› 仅回复 QA_AFTER_CLEAR\nQA_AFTER_CLEAR\n",
            )

            self.assertIsNotNone(current)
            self.assertEqual(Path(current.chat_history), old.resolve())
            self.assertIsNotNone(rebound)
            self.assertEqual(rebound.session_id, "new-session")
            self.assertEqual(Path(rebound.chat_history), new.resolve())

    def test_codex_working_tool_screen_keeps_reported_session(self):
        """A live working TUI must not fail closed to session_pending / empty Mini."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "sessions"
            cwd = Path(tmp) / "study"
            cwd.mkdir()
            session_id = "live-working-session"
            rollout = root / "2026" / "08" / "16" / f"rollout-2026-08-16T10-19-12-{session_id}.jsonl"
            rollout.parent.mkdir(parents=True, exist_ok=True)
            rollout.write_text(
                "\n".join((
                    json.dumps({
                        "type": "session_meta",
                        "payload": {
                            "id": session_id,
                            "cwd": str(cwd),
                            "thread_source": "user",
                        },
                    }),
                    json.dumps({
                        "type": "response_item",
                        "payload": {
                            "type": "message",
                            "role": "user",
                            "content": [{"type": "input_text", "text": "监督 grok 把最终任务书写完"}],
                        },
                    }),
                    json.dumps({
                        "type": "response_item",
                        "payload": {
                            "type": "message",
                            "role": "assistant",
                            "content": [{"type": "output_text", "text": "我会继续审核任务书并等待子 Agent。"}],
                        },
                    }),
                )) + "\n",
                encoding="utf-8",
            )
            backend = CodexBackend(
                sessions_root=root,
                process_rollout_resolver=lambda _pid: [],
                process_start_resolver=lambda _pid: datetime(2026, 8, 16, 10, 19).timestamp(),
            )
            pane = RuntimePane(
                id="herdr:default:wT:p7",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="wT:p7",
                workspace_id="wT",
                tab_id="wT:t7",
                cwd=str(cwd),
                command=f"codex resume {session_id}",
                backend="codex",
                agent_session_kind="id",
                agent_session_value=session_id,
                agent_session_source="herdr:codex",
                agent_process_id="24821",
                status="working",
            )
            current = backend.resolve_session(pane)
            working_screen = "\n".join((
                "gpt-5.6-sol xhigh",
                "~/study · master · 190K/1M",
                "• Running wait herdr agent wait web_cursor_wt_p4 --timeout 60000",
                "  └ waiting for agent status … spinner 42s",
                "• Exploring",
                "  Read /tmp/herdr-control/SKILL.md",
                "thinking about the next tool call",
                "Worked for 18m",
            ))
            rebound = backend.resolve_session_from_screen(pane, working_screen)

            self.assertIsNotNone(current)
            self.assertEqual(current.session_id, session_id)
            self.assertIsNotNone(
                rebound,
                "working TUI chrome must keep the Herdr session, not session_pending",
            )
            self.assertEqual(rebound.session_id, session_id)
            self.assertEqual(Path(rebound.chat_history), rollout.resolve())

    def test_codex_promotes_nested_model_capacity_failure_to_system_event(self):
        """A failed nested Codex command must render as an Agent error card."""
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout.jsonl"
            rows = [
                {
                    "timestamp": "2026-07-28T01:20:00.000Z",
                    "type": "session_meta",
                    "payload": {"id": "capacity-session", "cwd": tmp},
                },
                {
                    "timestamp": "2026-07-28T01:20:01.000Z",
                    "type": "response_item",
                    "payload": {
                        "type": "function_call_output",
                        "call_id": "call-capacity",
                        "output": (
                            "Chunk ID: 123\n"
                            + ("nested review output\n" * 320)
                            +
                            "Process exited with code 1\n"
                            "Final output:\n"
                            "ERROR: Selected model is at capacity. Please try a different model.\n"
                            "ERROR: Selected model is at capacity. Please try a different model.\n"
                        ),
                    },
                },
            ]
            rollout.write_text(
                "\n".join(json.dumps(row) for row in rows) + "\n",
                encoding="utf-8",
            )
            backend = CodexBackend(sessions_root=Path(tmp))
            session = SessionRef(
                backend="codex",
                session_id="capacity-session",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(rollout),
            )

            messages = backend.read_transcript(session, limit=80)["messages"]
            capacity_events = [
                message
                for message in messages
                if message.get("kind") == "system_event"
                and message.get("code") == "model_capacity"
            ]

            self.assertEqual(len(capacity_events), 1)
            self.assertEqual(capacity_events[0]["severity"], "error")
            self.assertIn("当前模型繁忙", capacity_events[0]["text"])

    def test_codex_resolves_exact_session_identity_from_archived_sessions(self):
        """An archived live-pane session must keep its structured Agent transcript."""
        with tempfile.TemporaryDirectory() as tmp:
            codex_root = Path(tmp) / ".codex"
            sessions_root = codex_root / "sessions"
            sessions_root.mkdir(parents=True)
            archive_root = codex_root / "archived_sessions"
            archive_root.mkdir()
            session_id = "019f9c2c-1111-7222-8333-444455556666"
            rollout = archive_root / f"rollout-2026-07-26T01-00-00-{session_id}.jsonl"
            rollout.write_text(
                json.dumps({
                    "type": "session_meta",
                    "payload": {"id": session_id, "cwd": "/tmp/archived-project"},
                }) + "\n",
                encoding="utf-8",
            )
            child = (
                sessions_root / "2026" / "07" / "26"
                / "rollout-2026-07-26T02-00-00-child-session-id.jsonl"
            )
            child.parent.mkdir(parents=True)
            child.write_text(
                json.dumps({
                    "type": "session_meta",
                    "payload": {
                        "id": "child-session-id",
                        "session_id": session_id,
                        "forked_from_id": session_id,
                        "cwd": "/tmp/archived-project",
                    },
                }) + "\n",
                encoding="utf-8",
            )
            backend = CodexBackend(sessions_root=sessions_root)
            archived_pane = RuntimePane(
                id="herdr:default:w1:pW",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w1:pW",
                workspace_id="w1",
                tab_id="w1:t6",
                cwd="/tmp/archived-project",
                command="codex",
                backend="codex",
                agent_session_kind="id",
                agent_session_value=session_id,
            )

            self.assertIsNone(
                backend.resolve_session(replace(archived_pane, agent_session_value="wrong-session-id"))
            )
            resolved = backend.resolve_session(archived_pane)
            self.assertIsNotNone(resolved)
            self.assertEqual(resolved.session_id, session_id)
            self.assertEqual(Path(resolved.chat_history), rollout.resolve())
            self.assertNotEqual(Path(resolved.chat_history), child.resolve())

    def test_codex_hud_keeps_live_model_and_reasoning_effort(self):
        """The footer must show the session's full model tier, not only its base model."""
        backend = CodexBackend()
        lines = [
            json.dumps({
                "type": "turn_context",
                "payload": {"model": "gpt-5.6-sol", "effort": "ultra"},
            }),
            *(json.dumps({"type": "response_item", "payload": {"type": "tool_result"}})
              for _ in range(250)),
            json.dumps({
                "type": "event_msg",
                "payload": {
                    "type": "token_count",
                    "info": {"total_tokens": 42_000, "model": "gpt-5.6-sol"},
                },
            }),
        ]

        context_used, model, effort = backend._token_count_from_tail(lines)
        self.assertEqual((context_used, model, effort), (42_000, "gpt-5.6-sol", "ultra"))
        session = SessionRef(backend="codex", session_id="live", session_dir="/tmp", cwd="/tmp")
        with mock.patch.object(
            CodexBackend,
            "_configured_model_context",
            return_value=("configured-fallback", "xhigh", 372_000),
        ):
            hud = backend._hud_from_snapshot(session, {
                "state": {"status": "working", "busy": True},
                "context_used": context_used,
                "context_model": model,
                "context_effort": effort,
            })
        self.assertEqual(hud["model"], "gpt-5.6-sol")
        self.assertEqual(hud["reasoning_effort"], "ultra")
        self.assertEqual(hud["model_alias"], "gpt-5.6-sol ultra")

    def test_codex_hud_exposes_latest_fast_mode_beyond_projection_tail(self):
        """The live session tier, not config or an 800-row cutoff, drives Fast."""
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout.jsonl"
            rows = [
                json.dumps({
                    "type": "event_msg",
                    "payload": {
                        "type": "thread_settings_applied",
                        "thread_settings": {
                            "model": "gpt-5.6-sol",
                            "reasoning_effort": "ultra",
                            "service_tier": "priority",
                        },
                    },
                }),
                *(json.dumps({
                    "type": "response_item",
                    "payload": {"type": "function_call_output", "output": "ok"},
                }) for _ in range(900)),
                json.dumps({
                    "type": "event_msg",
                    "payload": {
                        "type": "token_count",
                        "info": {"total_tokens": 12_000, "model": "gpt-5.6-sol"},
                    },
                }),
            ]
            rollout.write_text("\n".join(rows) + "\n", encoding="utf-8")
            backend = CodexBackend(sessions_root=Path(tmp))
            snapshot = backend._tail_snapshot(rollout, 800)
            session = SessionRef(
                backend="codex",
                session_id="fast-live",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(rollout),
            )
            with mock.patch.object(
                CodexBackend,
                "_configured_model_context",
                return_value=("configured-fallback", "xhigh", 372_000),
            ):
                hud = backend._hud_from_snapshot(session, snapshot)

            self.assertEqual(snapshot["service_tier"], "priority")
            self.assertEqual(hud["service_tier"], "priority")
            self.assertIs(hud["fast_mode"], True)

            rows.append(json.dumps({
                "type": "event_msg",
                "payload": {
                    "type": "thread_settings_applied",
                    "thread_settings": {
                        "model": "gpt-5.6-sol",
                        "reasoning_effort": "ultra",
                        "service_tier": "default",
                    },
                },
            }))
            rollout.write_text("\n".join(rows) + "\n", encoding="utf-8")
            normal = backend._tail_snapshot(rollout, 800)
            with mock.patch.object(
                CodexBackend,
                "_configured_model_context",
                return_value=("configured-fallback", "xhigh", 372_000),
            ):
                normal_hud = backend._hud_from_snapshot(session, normal)
            self.assertEqual(normal["service_tier"], "default")
            self.assertIs(normal_hud["fast_mode"], False)

    def test_claude_requires_exact_session_identity_before_reading_history(self):
        """A fresh pane must not inherit an older conversation from the same cwd."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "projects"
            cwd = Path(tmp) / "project"
            cwd.mkdir()
            old_id = "old-claude-session"
            encoded = os.path.abspath(str(cwd)).replace("/", "-")
            history = root / encoded / f"{old_id}.jsonl"
            history.parent.mkdir(parents=True)
            history.write_text("", encoding="utf-8")
            backend = ClaudeBackend(projects_root=root)

            def claude_pane(kind: str = "", value: str = "") -> RuntimePane:
                return RuntimePane(
                    id="herdr:default:w2:p3",
                    runtime="herdr",
                    runtime_session="default",
                    native_pane_id="w2:p3",
                    workspace_id="w2",
                    tab_id="w2:t3",
                    cwd=str(cwd),
                    command="claude",
                    backend="claude",
                    agent_session_kind=kind,
                    agent_session_value=value,
                )

            self.assertIsNone(backend.resolve_session(claude_pane()))
            self.assertIsNone(backend.resolve_session(claude_pane("id", "not-the-old-session")))
            for malformed_id in ("*", "?", "[old]*"):
                with self.subTest(malformed_id=malformed_id):
                    self.assertIsNone(backend.resolve_session(claude_pane("id", malformed_id)))
            resolved = backend.resolve_session(claude_pane("id", old_id))
            self.assertIsNotNone(resolved)
            self.assertEqual(resolved.session_id, old_id)

    def test_claude_projects_tool_calls_as_structured_activity(self):
        """Claude tool output must not masquerade as a new user message."""
        history = ROOT / "scripts" / "fixtures" / "transcript-v2" / "backend" / "claude.jsonl"
        backend = ClaudeBackend(projects_root=history.parent)
        session = SessionRef(
            backend="claude",
            session_id=history.stem,
            session_dir=str(history.parent),
            cwd="/Users/dev/workspace/repos/demo",
            chat_history=str(history),
        )

        messages = backend.read_transcript(session, limit=20)["messages"]

        self.assertEqual(
            [(message["role"], message["kind"]) for message in messages],
            [
                ("user", "text"),
                ("assistant", "text"),
                ("assistant", "tool_use"),
                ("tool", "tool_result"),
                ("assistant", "text"),
            ],
        )
        tool_use = messages[2]
        tool_result = messages[3]
        self.assertEqual(tool_use["tool"], "Read")
        self.assertEqual(tool_use["tool_call_id"], "toolu_1")
        self.assertEqual(
            json.loads(tool_use["text"]),
            {"file_path": "/Users/dev/workspace/repos/demo/LoginForm.tsx"},
        )
        self.assertEqual(tool_result["tool_call_id"], "toolu_1")
        self.assertEqual(
            tool_result["text"],
            "export function LoginForm() { return null } api_key=should-redact-in-identity",
        )
        self.assertNotIn("[{'type': 'text'", tool_result["text"])

    def test_claude_projects_cli_failures_as_system_events(self):
        """API errors and warning notices shown in the CLI must reach the Web transcript."""
        gateway_body = json.dumps({
            "type": "https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-502/",
            "title": "Error 502: Bad gateway",
            "status": 502,
            "detail": "x" * 200,
        })
        rows = [
            {"type": "user", "uuid": "u1", "timestamp": "2026-09-29T05:00:00.000Z",
             "message": {"role": "user", "content": "hi"}},
            {"type": "assistant", "uuid": "a1", "timestamp": "2026-09-29T05:00:01.000Z",
             "isApiErrorMessage": True, "error": "rate_limit",
             "message": {"role": "assistant", "model": "<synthetic>", "content": [
                 {"type": "text", "text": "API Error: Request rejected (429) · Upstream rate limit exceeded"}]}},
            {"type": "system", "subtype": "api_error", "level": "error", "uuid": "r1",
             "timestamp": "2026-09-29T05:00:02.000Z", "retryAttempt": 2, "maxRetries": 10,
             "error": {"message": "Overloaded"}},
            {"type": "system", "subtype": "informational", "level": "warning", "uuid": "w1",
             "timestamp": "2026-09-29T05:00:03.000Z",
             "content": "Streaming response ended before any complete data was received."},
            {"type": "system", "subtype": "informational", "level": "notice", "uuid": "n1",
             "timestamp": "2026-09-29T05:00:04.000Z", "content": "agents-md: AGENTS.md loaded"},
            {"type": "system", "subtype": "turn_duration", "uuid": "t1",
             "timestamp": "2026-09-29T05:00:05.000Z"},
            {"type": "system", "subtype": "local_command", "level": "info", "uuid": "l1",
             "timestamp": "2026-09-29T05:00:06.000Z",
             "content": f"<local-command-stdout>API error: 502 {gateway_body}</local-command-stdout>"},
            {"type": "system", "subtype": "local_command", "level": "info", "uuid": "l2",
             "timestamp": "2026-09-29T05:00:07.000Z",
             "content": "<local-command-stdout>Kept model as `Opus`</local-command-stdout>"},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            history = Path(tmp) / "project" / "claude-errors.jsonl"
            history.parent.mkdir()
            history.write_text("\n".join(json.dumps(row) for row in rows), encoding="utf-8")
            backend = ClaudeBackend(projects_root=Path(tmp))
            session = SessionRef(
                backend="claude",
                session_id=history.stem,
                session_dir=str(history.parent),
                cwd=tmp,
                chat_history=str(history),
            )
            messages = backend.read_transcript(session, limit=20)["messages"]

        events = [message for message in messages if message.get("kind") == "system_event"]
        self.assertEqual(len(messages), 5)
        self.assertEqual(
            [(event["severity"], event["code"]) for event in events],
            [
                ("error", "api_error.rate_limit"),
                ("warning", "api_retry"),
                ("warning", "claude_informational"),
                ("error", "local_command_error"),
            ],
        )
        self.assertTrue(all(event["role"] == "system" for event in events))
        self.assertIn("429", events[0]["text"])
        self.assertIn("2/10", events[1]["text"])
        self.assertIn("Overloaded", events[1]["text"])
        self.assertEqual(events[3]["text"], "API error: 502 Error 502: Bad gateway")
        self.assertIn("cloudflare", events[3]["raw_text"])
        self.assertEqual(len({event["id"] for event in events}), 4)

    def test_grok_same_cwd_panes_bind_history_by_foreground_pid(self):
        """A second Grok pane must never inherit its sibling's latest history."""
        grok = build_default_registry().get("grok")
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cwd = home / "sample-service"
            cwd.mkdir()
            session_id = "session-for-pane-one"
            session_dir = (
                home / ".grok" / "sessions"
                / quote(str(cwd.resolve()), safe="")
                / session_id
            )
            session_dir.mkdir(parents=True)
            (session_dir / "chat_history.jsonl").write_text("", encoding="utf-8")
            (home / ".grok" / "active_sessions.json").write_text(
                json.dumps([{
                    "session_id": session_id,
                    "pid": 111,
                    "cwd": str(cwd),
                }]),
                encoding="utf-8",
            )

            def grok_pane(pane_id: str, pid: int) -> RuntimePane:
                return RuntimePane(
                    id=f"herdr:default:{pane_id}",
                    runtime="herdr",
                    runtime_session="default",
                    native_pane_id=pane_id,
                    workspace_id="w5",
                    tab_id=f"w5:t{pane_id[-1]}",
                    cwd=str(cwd),
                    command="grok",
                    backend="grok",
                    agent_session_kind="process",
                    agent_session_value=str(pid),
                    agent_session_source="herdr_pane_process_info",
                )

            with mock.patch.dict(os.environ, {"HOME": str(home)}):
                pane_one = grok.resolve_session(grok_pane("w5:p1", 111))
                pane_two = grok.resolve_session(grok_pane("w5:p2", 222))

            self.assertIsNotNone(pane_one)
            self.assertEqual(pane_one.session_id, session_id)
            self.assertIsNone(pane_two)

    def test_grok_process_registry_rebinds_stale_herdr_session_id(self):
        """A long-lived Grok process must follow its current native session."""
        grok = build_default_registry().get("grok")
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cwd = home / "sample-service"
            cwd.mkdir()
            old_id = "019fcb61-0e07-7522-abe0-4104f4d2c273"
            live_id = "019fd001-821e-7773-85d3-55b888c0f488"
            session_root = (
                home / ".grok" / "sessions"
                / quote(str(cwd.resolve()), safe="")
            )
            for session_id in (old_id, live_id):
                directory = session_root / session_id
                directory.mkdir(parents=True)
                (directory / "chat_history.jsonl").write_text("", encoding="utf-8")
            (home / ".grok" / "active_sessions.json").write_text(
                json.dumps([{
                    "session_id": live_id,
                    "pid": 4242,
                    "cwd": str(cwd),
                }]),
                encoding="utf-8",
            )
            pane = RuntimePane(
                id="herdr:default:w5:p1",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w5:p1",
                workspace_id="w5",
                tab_id="w5:t1",
                cwd=str(cwd),
                command="grok",
                backend="grok",
                agent_session_kind="id",
                agent_session_value=old_id,
                agent_session_source="herdr:grok",
                agent_process_id="4242",
                agent_process_source="herdr_pane_process_info",
            )

            with mock.patch.dict(os.environ, {"HOME": str(home)}):
                resolved = grok.resolve_session(pane)

            self.assertIsNotNone(resolved)
            self.assertEqual(resolved.session_id, live_id)

    def test_grok_herdr_session_id_resolves_only_inside_exact_cwd(self):
        grok = build_default_registry().get("grok")
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            cwd = home / "project-one"
            sibling_cwd = home / "project-two"
            cwd.mkdir()
            sibling_cwd.mkdir()
            session_id = "019f4571-80e7-7150-ac07-72b16d7810f1"
            session_dir = (
                home / ".grok" / "sessions"
                / quote(str(cwd.resolve()), safe="")
                / session_id
            )
            session_dir.mkdir(parents=True)
            (session_dir / "chat_history.jsonl").write_text("", encoding="utf-8")

            def grok_pane(pane_cwd: Path, value: str) -> RuntimePane:
                return RuntimePane(
                    id="herdr:default:w5:p1",
                    runtime="herdr",
                    runtime_session="default",
                    native_pane_id="w5:p1",
                    workspace_id="w5",
                    tab_id="w5:t1",
                    cwd=str(pane_cwd),
                    command="grok",
                    backend="grok",
                    agent_session_kind="id",
                    agent_session_value=value,
                    agent_session_source="herdr:grok",
                )

            with mock.patch.dict(os.environ, {"HOME": str(home)}):
                exact = grok.resolve_session(grok_pane(cwd, session_id))
                wrong_cwd = grok.resolve_session(grok_pane(sibling_cwd, session_id))
                traversal = grok.resolve_session(grok_pane(cwd, "../" + session_id))

            self.assertIsNotNone(exact)
            self.assertEqual(exact.session_id, session_id)
            self.assertIsNone(wrong_cwd)
            self.assertIsNone(traversal)

    def test_grok_symlink_launch_cwd_still_binds_resolved_herdr_pane(self):
        """Grok stores history under the launch path; Herdr may report the realpath."""
        grok = build_default_registry().get("grok")
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            real_cwd = home / "hover"
            alias_cwd = home / "float-coins"
            real_cwd.mkdir()
            alias_cwd.symlink_to(real_cwd)
            session_id = "019ff435-7fc5-77d2-80d1-96a203480385"
            session_dir = (
                home / ".grok" / "sessions"
                / quote(str(alias_cwd), safe="")
                / session_id
            )
            session_dir.mkdir(parents=True)
            (session_dir / "chat_history.jsonl").write_text(
                json.dumps({"type": "user", "content": "hello from hover alias"}) + "\n",
                encoding="utf-8",
            )
            (home / ".grok" / "active_sessions.json").write_text(
                json.dumps([{
                    "session_id": session_id,
                    "pid": 54911,
                    "cwd": str(alias_cwd),
                }]),
                encoding="utf-8",
            )
            process_pane = RuntimePane(
                id="herdr:default:w1:p1",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w1:p1",
                workspace_id="w1",
                tab_id="w1:t1",
                cwd=str(real_cwd),
                command="grok --resume " + session_id,
                backend="grok",
                agent_process_id="54911",
                agent_process_source="herdr_pane_process_info",
                agent_session_kind="process",
                agent_session_value="54911",
            )
            id_pane = replace(
                process_pane,
                agent_process_id="",
                agent_session_kind="id",
                agent_session_value=session_id,
                agent_session_source="herdr:grok",
            )
            with mock.patch.dict(os.environ, {"HOME": str(home)}):
                from_process = grok.resolve_session(process_pane)
                from_id = grok.resolve_session(id_pane)
            from agent_backends.grok_contract import _encode_cwd
            self.assertIn("float-coins", _encode_cwd(str(alias_cwd)))
            self.assertNotEqual(_encode_cwd(str(alias_cwd)), _encode_cwd(str(real_cwd)))
            self.assertIsNotNone(from_process)
            self.assertEqual(from_process.session_id, session_id)
            self.assertEqual(Path(from_process.session_dir).resolve(), session_dir.resolve())
            self.assertIsNotNone(from_id)
            self.assertEqual(from_id.session_id, session_id)

    def test_codex_live_runtime_status_precedes_transcript_evidence(self):
        codex = build_default_registry().get("codex")
        self.assertEqual(codex.normalize_status("working", {"ui_status": "idle"}), "working")
        self.assertEqual(codex.normalize_status("idle", {"ui_status": "working"}), "idle")
        self.assertEqual(codex.normalize_status("unknown", {"ui_status": "working"}), "working")

    def test_transcript_carries_the_current_pane_runtime_status(self):
        codex = build_default_registry().get("codex")
        finished = RuntimePane(
            id="herdr:default:w2:p2",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p2",
            workspace_id="w2",
            tab_id="w2:t2",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="idle",
            status_source="herdr",
        )
        state = authoritative_transcript_state(
            finished,
            codex,
            {"status": "working", "ui_status": "working", "busy": True},
        )
        self.assertEqual(state["runtime_status"], "idle")
        self.assertEqual(state["runtime_revision"], finished.revision)
        self.assertEqual(state["runtime_updated_at"], finished.updated_at)
        self.assertEqual(state["status_source"], "herdr")
        self.assertEqual(state["status"], "idle")
        self.assertEqual(state["ui_status"], "idle")
        self.assertFalse(state["busy"])
        inventory = inventory_pane_row(finished, "default")
        self.assertEqual(inventory["revision"], finished.revision)
        self.assertEqual(inventory["updated_at"], finished.updated_at)
        self.assertEqual(inventory["status_source"], "herdr")

    def test_activity_payload_uses_bounded_tail_state_when_herdr_is_unknown(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p9",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p9",
            workspace_id="w2",
            tab_id="w2:t9",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="unknown",
            status_source="herdr",
        )
        session = SessionRef(
            backend="codex",
            session_id="session-9",
            session_dir="/tmp",
            cwd="/tmp/net",
            chat_history="/tmp/rollout.jsonl",
        )
        with mock.patch(
            "routers.agents.read_session_activity",
            return_value={
                "status": "working",
                "busy": True,
                "cursor": "tail-1",
                "evidence": "active_turn",
                "bounded_bytes": 512,
            },
        ) as read_activity:
            payload = read_activity_payload(live, Backend(), session)
        read_activity.assert_called_once_with("codex", session)
        self.assertEqual(payload["state"]["status"], "working")
        self.assertTrue(payload["state"]["busy"])
        self.assertEqual(payload["cursor"], "tail-1")
        self.assertEqual(payload["state"]["bounded_bytes"], 512)

        with mock.patch(
            "routers.agents.read_session_activity",
            return_value={
                "status": "working",
                "busy": True,
                "cursor": "tail-2",
                "evidence": "active_turn",
                "bounded_bytes": 256,
            },
        ) as reread_activity:
            stale_done = read_activity_payload(replace(live, status="done"), Backend(), session)
        reread_activity.assert_called_once_with("codex", session)
        self.assertEqual(stale_done["state"]["status"], "working")

    def test_activity_payload_does_not_turn_pending_agent_session_into_terminal_idle(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p9",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p9",
            workspace_id="w2",
            tab_id="w2:t9",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )
        working = read_activity_payload(live, Backend(), None)
        self.assertEqual(working["backend"], "codex")
        self.assertEqual(working["state"]["status"], "working")
        self.assertEqual(working["state"]["mode"], "agent")
        pending = read_activity_payload(replace(live, status="idle"), Backend(), None)
        self.assertEqual(pending["state"]["status"], "unknown")
        self.assertEqual(pending["state"]["evidence"], "session_pending")

    def test_pending_agent_transcript_never_falls_back_to_raw_terminal(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w4:p4",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w4:p4",
            workspace_id="w4",
            tab_id="w4:t4",
            cwd="/tmp/demo-app",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )

        payload = pending_agent_transcript_payload(live, Backend())

        self.assertEqual(payload["backend"], "codex")
        self.assertEqual(payload["source"], "session_pending")
        self.assertEqual(payload["messages"], [])
        self.assertEqual(payload["state"]["mode"], "agent")
        self.assertTrue(payload["state"]["busy"])

    def test_activity_payload_preserves_working_when_backend_is_temporarily_unresolved(self):
        live = RuntimePane(
            id="herdr:default:w2:p-backend-gap",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p-backend-gap",
            workspace_id="w2",
            tab_id="w2:t-backend-gap",
            cwd="/tmp/net",
            command="codex",
            backend="unknown",
            status="working",
            status_source="herdr",
        )
        payload = read_activity_payload(live, None, None)
        self.assertEqual(payload["state"]["status"], "working")
        self.assertTrue(payload["state"]["busy"])
        self.assertEqual(
            payload["state"]["evidence"],
            "runtime_active_backend_unresolved",
        )

    def test_activity_payload_completion_is_provisional_while_runtime_is_working(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p-completion",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p-completion",
            workspace_id="w2",
            tab_id="w2:t-completion",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )
        session = SessionRef(
            backend="codex",
            session_id="session-completion",
            session_dir="/tmp",
            cwd="/tmp/net",
            chat_history="/tmp/rollout-completion.jsonl",
        )
        running = {
            "status": "working",
            "cursor": "tail-running",
            "event": "agent_reasoning",
            "event_at": 1_000.0,
            "event_cursor": "event-running",
            "evidence": "active_turn",
            "bounded_bytes": 256,
        }
        completed = {
            "status": "idle",
            "cursor": "tail-completed",
            "event": "task_complete",
            "event_at": 1_002.0,
            "event_cursor": "event-completed",
            "evidence": "idle_turn",
            "bounded_bytes": 320,
        }
        with mock.patch(
            "routers.agents.read_session_activity",
            side_effect=[running, completed],
        ) as read_activity:
            self.assertEqual(read_activity_payload(live, Backend(), session)["state"]["status"], "working")
            provisional = read_activity_payload(live, Backend(), session)
        self.assertEqual(read_activity.call_count, 2)
        self.assertEqual(provisional["state"]["status"], "working")
        self.assertTrue(provisional["state"]["busy"])
        self.assertEqual(provisional["state"]["durable_event"], "task_complete")
        self.assertTrue(provisional["state"]["evidence"].startswith("runtime_fence:"))

    def test_activity_payload_never_times_out_live_runtime_working(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p-stable-completion",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p-stable-completion",
            workspace_id="w2",
            tab_id="w2:t-stable-completion",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )
        session = SessionRef(
            backend="codex",
            session_id="session-stable-completion",
            session_dir="/tmp",
            cwd="/tmp/net",
            chat_history="/tmp/rollout-stable-completion.jsonl",
        )
        running = {
            "status": "working",
            "cursor": "tail-running",
            "event": "agent_reasoning",
            "event_at": 1_000.0,
            "event_cursor": "event-running",
            "evidence": "active_turn",
            "bounded_bytes": 256,
        }
        completed = {
            "status": "idle",
            "cursor": "tail-completed",
            "event": "task_complete",
            "event_at": 1_002.0,
            "event_cursor": "event-completed",
            "evidence": "idle_turn",
            "bounded_bytes": 320,
        }
        with (
            mock.patch(
                "routers.agents.read_session_activity",
                side_effect=[running, completed, completed],
            ),
            mock.patch("time.monotonic", side_effect=[100.0, 101.0, 120.0]),
        ):
            active = read_activity_payload(live, Backend(), session)
            provisional = read_activity_payload(live, Backend(), session)
            far_later = read_activity_payload(live, Backend(), session)

        self.assertEqual(active["state"]["status"], "working")
        self.assertEqual(provisional["state"]["status"], "working")
        self.assertEqual(far_later["state"]["status"], "working")
        self.assertTrue(far_later["state"]["busy"])
        self.assertTrue(far_later["state"]["evidence"].startswith("runtime_fence:"))

    def test_activity_payload_preserves_new_runtime_work_over_older_completion(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p-new-work",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p-new-work",
            workspace_id="w2",
            tab_id="w2:t-new-work",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )
        session = SessionRef(
            backend="codex",
            session_id="session-new-work",
            session_dir="/tmp",
            cwd="/tmp/net",
            chat_history="/tmp/rollout-new-work.jsonl",
        )
        old_completion = {
            "status": "idle",
            "cursor": "old-completion",
            "event": "task_complete",
            "event_at": 1_900.0,
            "event_cursor": "old-completion-event",
            "evidence": "idle_turn",
            "bounded_bytes": 320,
        }
        with mock.patch(
            "routers.agents.read_session_activity",
            return_value=old_completion,
        ) as read_activity:
            payload = read_activity_payload(live, Backend(), session)
        read_activity.assert_called_once_with("codex", session)
        self.assertEqual(payload["state"]["status"], "working")
        self.assertTrue(payload["state"]["busy"])
        self.assertEqual(payload["state"]["durable_status"], "idle")
        self.assertEqual(payload["state"]["status_source"], "runtime_freshness")
        self.assertTrue(payload["state"]["evidence"].startswith("runtime_fence:"))

    def test_activity_payload_never_lets_unchanged_old_completion_override_live_working(self):
        class Backend:
            backend_id = "codex"

        completed = {
            "status": "idle",
            "cursor": "unchanged-completion",
            "event": "task_complete",
            "event_at": 3_900.0,
            "event_cursor": "unchanged-completion-event",
            "evidence": "idle_turn",
            "bounded_bytes": 320,
        }
        for runtime_status in ("working", "blocked"):
            with self.subTest(runtime_status=runtime_status):
                suffix = runtime_status.replace("working", "work")
                live = RuntimePane(
                    id=f"herdr:default:w2:p-stale-{suffix}",
                    runtime="herdr",
                    runtime_session="default",
                    native_pane_id=f"w2:p-stale-{suffix}",
                    workspace_id="w2",
                    tab_id=f"w2:t-stale-{suffix}",
                    cwd="/tmp/net",
                    command="codex",
                    backend="codex",
                    status=runtime_status,
                    status_source="herdr",
                )
                session = SessionRef(
                    backend="codex",
                    session_id=f"session-stale-{suffix}",
                    session_dir="/tmp",
                    cwd="/tmp/net",
                    chat_history=f"/tmp/rollout-stale-{suffix}.jsonl",
                )
                with mock.patch(
                    "routers.agents.read_session_activity",
                    return_value=completed,
                ) as read_activity:
                    guarded = read_activity_payload(live, Backend(), session)
                    repeated = [
                        read_activity_payload(live, Backend(), session)
                        for _ in range(11)
                    ]
                self.assertEqual(read_activity.call_count, 12)
                self.assertEqual(guarded["state"]["status"], runtime_status)
                self.assertTrue(all(
                    payload["state"]["status"] == runtime_status
                    for payload in repeated
                ))
                self.assertTrue(all(payload["state"]["busy"] for payload in repeated))
                self.assertTrue(all(
                    payload["state"]["evidence"].startswith("runtime_fence:")
                    for payload in repeated
                ))

    def test_activity_payload_keeps_runtime_working_when_durable_evidence_is_unknown(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p-unknown",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p-unknown",
            workspace_id="w2",
            tab_id="w2:t-unknown",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )
        session = SessionRef(
            backend="codex",
            session_id="session-unknown",
            session_dir="/tmp",
            cwd="/tmp/net",
            chat_history="/tmp/rollout-unknown.jsonl",
        )
        unknown = {
            "status": "unknown",
            "cursor": "",
            "event": "",
            "event_at": None,
            "event_cursor": "",
            "evidence": "source_unavailable",
            "bounded_bytes": 0,
        }
        with mock.patch("routers.agents.read_session_activity", return_value=unknown):
            first = read_activity_payload(live, Backend(), session)
            later = read_activity_payload(live, Backend(), session)
        self.assertEqual(first["state"]["status"], "working")
        self.assertEqual(later["state"]["status"], "working")
        self.assertEqual(later["state"]["durable_status"], "unknown")
        self.assertTrue(later["state"]["evidence"].startswith("runtime_active:"))

    def test_activity_payload_accepts_first_completion_after_unknown_tail_advances(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p-first-completion",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p-first-completion",
            workspace_id="w2",
            tab_id="w2:t-first-completion",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )
        session = SessionRef(
            backend="codex",
            session_id="session-first-completion",
            session_dir="/tmp",
            cwd="/tmp/net",
            chat_history="/tmp/rollout-first-completion.jsonl",
        )
        unknown = {
            "status": "unknown",
            "cursor": "source-before-first-event",
            "event": "",
            "event_at": None,
            "event_cursor": "",
            "evidence": "tail_inconclusive",
            "bounded_bytes": 512,
        }
        completed = {
            "status": "idle",
            "cursor": "source-after-first-event",
            "event": "task_complete",
            "event_at": 4_001.0,
            "event_cursor": "first-completion-event",
            "evidence": "idle_turn",
            "bounded_bytes": 640,
        }
        with mock.patch(
            "routers.agents.read_session_activity",
            side_effect=[unknown],
        ):
            working = read_activity_payload(live, Backend(), session)
        with mock.patch(
            "routers.agents.read_session_activity",
            side_effect=[completed, completed, completed],
        ):
            provisional = read_activity_payload(live, Backend(), session)
            still_working = read_activity_payload(live, Backend(), session)
            finished = read_activity_payload(
                replace(live, status="done"),
                Backend(),
                session,
            )
        self.assertEqual(working["state"]["status"], "working")
        self.assertEqual(provisional["state"]["status"], "working")
        self.assertEqual(still_working["state"]["status"], "working")
        self.assertEqual(finished["state"]["status"], "idle")
        self.assertEqual(finished["state"]["durable_event_cursor"], "first-completion-event")
        self.assertEqual(finished["state"]["evidence"], "idle_turn")

    def test_activity_payload_tracks_two_turns_with_a_missing_second_start_marker(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p-two-turns",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p-two-turns",
            workspace_id="w2",
            tab_id="w2:t-two-turns",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )
        session = SessionRef(
            backend="codex",
            session_id="session-two-turns",
            session_dir="/tmp",
            cwd="/tmp/net",
            chat_history="/tmp/rollout-two-turns.jsonl",
        )
        activity = [
            {
                "status": "working", "cursor": "source-a", "event": "agent_reasoning",
                "event_at": 5_000.0, "event_cursor": "event-a", "evidence": "active_turn",
            },
            {
                "status": "idle", "cursor": "source-b", "event": "task_complete",
                "event_at": 5_001.0, "event_cursor": "event-b", "evidence": "idle_turn",
            },
            {
                # A new append exists, but its start row is not recognized yet.
                "status": "idle", "cursor": "source-c", "event": "task_complete",
                "event_at": 5_001.0, "event_cursor": "event-b", "evidence": "idle_turn",
            },
            {
                "status": "working", "cursor": "source-d", "event": "agent_reasoning",
                "event_at": 5_002.0, "event_cursor": "event-d", "evidence": "active_turn",
            },
            {
                "status": "idle", "cursor": "source-e", "event": "task_complete",
                "event_at": 5_003.0, "event_cursor": "event-e", "evidence": "idle_turn",
            },
            {
                "status": "idle", "cursor": "source-e", "event": "task_complete",
                "event_at": 5_003.0, "event_cursor": "event-e", "evidence": "idle_turn",
            },
        ]
        with mock.patch("routers.agents.read_session_activity", side_effect=activity):
            states = [
                read_activity_payload(live, Backend(), session)["state"]["status"]
                for _item in activity
            ]
        self.assertEqual(
            states,
            ["working", "working", "working", "working", "working", "working"],
        )

    def test_activity_payload_resets_generation_after_observed_runtime_idle(self):
        class Backend:
            backend_id = "codex"

        live = RuntimePane(
            id="herdr:default:w2:p-observed-idle",
            runtime="herdr",
            runtime_session="default",
            native_pane_id="w2:p-observed-idle",
            workspace_id="w2",
            tab_id="w2:t-observed-idle",
            cwd="/tmp/net",
            command="codex",
            backend="codex",
            status="working",
            status_source="herdr",
        )
        session = SessionRef(
            backend="codex",
            session_id="session-observed-idle",
            session_dir="/tmp",
            cwd="/tmp/net",
            chat_history="/tmp/rollout-observed-idle.jsonl",
        )
        active = {
            "status": "working", "cursor": "idle-source-a", "event": "agent_reasoning",
            "event_at": 6_000.0, "event_cursor": "idle-event-a", "evidence": "active_turn",
        }
        completed = {
            "status": "idle", "cursor": "idle-source-b", "event": "task_complete",
            "event_at": 6_001.0, "event_cursor": "idle-event-b", "evidence": "idle_turn",
        }
        with mock.patch(
            "routers.agents.read_session_activity",
            side_effect=[active, completed, completed, completed],
        ):
            first = read_activity_payload(live, Backend(), session)
            provisional = read_activity_payload(live, Backend(), session)
            observed_idle = read_activity_payload(replace(live, status="done"), Backend(), session)
            next_turn = read_activity_payload(live, Backend(), session)
        self.assertEqual(first["state"]["status"], "working")
        self.assertEqual(provisional["state"]["status"], "working")
        self.assertEqual(observed_idle["state"]["status"], "idle")
        self.assertEqual(next_turn["state"]["status"], "working")
        self.assertEqual(next_turn["state"]["status_source"], "runtime_freshness")

    def test_activity_payload_keeps_oversized_markerless_turn_working_until_new_completion(self):
        class Backend:
            backend_id = "codex"

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-oversized-turn.jsonl"
            path.write_text(json.dumps({
                "timestamp": "2026-07-22T08:00:00Z",
                "type": "event_msg",
                "payload": {"type": "task_complete"},
            }) + "\n", encoding="utf-8")
            live = RuntimePane(
                id="herdr:default:w2:p-oversized-turn",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w2:p-oversized-turn",
                workspace_id="w2",
                tab_id="w2:t-oversized-turn",
                cwd=tmp,
                command="codex",
                backend="codex",
                status="working",
                status_source="herdr",
            )
            session = SessionRef(
                backend="codex",
                session_id="session-oversized-turn",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(path),
            )
            guarded = read_activity_payload(live, Backend(), session)
            repeated_old_completion = read_activity_payload(live, Backend(), session)
            self.assertEqual(guarded["state"]["status"], "working")
            self.assertEqual(repeated_old_completion["state"]["status"], "working")

            oversized = json.dumps({
                "type": "response_item",
                "payload": "x" * (ACTIVITY_SCAN_BYTES + 4096),
            })
            with path.open("a", encoding="utf-8") as handle:
                handle.write(oversized)
            in_progress = read_activity_payload(live, Backend(), session)
            still_in_progress = read_activity_payload(live, Backend(), session)
            self.assertEqual(in_progress["state"]["durable_status"], "unknown")
            self.assertEqual(in_progress["state"]["status"], "working")
            self.assertEqual(still_in_progress["state"]["status"], "working")

            with path.open("a", encoding="utf-8") as handle:
                handle.write("\n" + json.dumps({
                    "timestamp": "2026-07-22T08:01:00Z",
                    "type": "event_msg",
                    "payload": {"type": "task_complete"},
                }) + "\n")
            provisional = read_activity_payload(live, Backend(), session)
            still_working = read_activity_payload(live, Backend(), session)
            completed = read_activity_payload(
                replace(live, status="done"),
                Backend(),
                session,
            )
            self.assertEqual(provisional["state"]["status"], "working")
            self.assertEqual(still_working["state"]["status"], "working")
            self.assertEqual(completed["state"]["status"], "idle")
            self.assertEqual(completed["state"]["durable_event"], "task_complete")
            self.assertFalse(completed["state"]["busy"])

    def test_lightweight_activity_tail_is_bounded_cached_and_tracks_completion(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout.jsonl"
            oversized = json.dumps({"type": "noise", "payload": "x" * (ACTIVITY_SCAN_BYTES + 4096)})
            # The actual task_started row may sit before a large tool record;
            # recent progress markers must still keep an external run orange.
            started = json.dumps({
                "timestamp": "2026-07-22T08:00:00Z",
                "type": "event_msg",
                "payload": {"type": "agent_reasoning"},
            })
            path.write_text(oversized + "\n" + started + "\n", encoding="utf-8")
            session = SessionRef(
                backend="codex",
                session_id="bounded",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(path),
            )
            working = read_session_activity("codex", session)
            self.assertEqual(working["status"], "working")
            self.assertTrue(working["busy"])
            self.assertLessEqual(working["bounded_bytes"], ACTIVITY_SCAN_BYTES)
            self.assertEqual(working["event"], "agent_reasoning")
            self.assertIsNotNone(working["event_at"])
            self.assertTrue(working["event_cursor"])
            self.assertEqual(read_session_activity("codex", session), working)

            with path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps({
                    "timestamp": "2026-07-22T08:00:02Z",
                    "type": "event_msg",
                    "payload": {"type": "task_complete"},
                }) + "\n")
            completed = read_session_activity("codex", session)
            self.assertEqual(completed["status"], "idle")
            self.assertFalse(completed["busy"])
            self.assertEqual(completed["event"], "task_complete")
            self.assertGreater(completed["event_at"], working["event_at"])
            self.assertNotEqual(completed["event_cursor"], working["event_cursor"])
            self.assertNotEqual(completed["cursor"], working["cursor"])

    def test_lightweight_activity_keeps_yielded_tools_working_after_old_completion(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-yielded-tool.jsonl"
            records = [
                {
                    "timestamp": "2026-07-26T10:00:00Z",
                    "type": "event_msg",
                    "payload": {"type": "task_complete", "turn_id": "old-turn"},
                },
                {
                    "timestamp": "2026-07-26T10:00:01Z",
                    "type": "response_item",
                    "payload": {
                        "type": "custom_tool_call",
                        "name": "exec",
                        "call_id": "call-exec",
                    },
                },
                {
                    "timestamp": "2026-07-26T10:00:02Z",
                    "type": "response_item",
                    "payload": {
                        "type": "custom_tool_call_output",
                        "call_id": "call-exec",
                        "output": "Script running with cell ID 799",
                    },
                },
                {
                    "timestamp": "2026-07-26T10:00:03Z",
                    "type": "response_item",
                    "payload": {
                        "type": "custom_tool_call",
                        "name": "wait",
                        "call_id": "call-wait",
                    },
                },
                {
                    "timestamp": "2026-07-26T10:00:04Z",
                    "type": "response_item",
                    "payload": {
                        "type": "custom_tool_call_output",
                        "call_id": "call-wait",
                        "output": "Process running with session ID 47955",
                    },
                },
            ]
            path.write_text(
                "".join(json.dumps(record) + "\n" for record in records),
                encoding="utf-8",
            )
            session = SessionRef(
                backend="codex",
                session_id="yielded-tool",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(path),
            )

            working = read_session_activity("codex", session)
            self.assertEqual(working["status"], "working")
            self.assertTrue(working["busy"])
            self.assertEqual(working["event"], "tool_output")
            backend_working = CodexBackend._state_from_tail([
                json.dumps(record) for record in records
            ])
            self.assertEqual(backend_working["ui_status"], "working")
            self.assertTrue(backend_working["busy"])

            with path.open("a", encoding="utf-8") as handle:
                completion = {
                    "timestamp": "2026-07-26T10:00:05Z",
                    "type": "event_msg",
                    "payload": {"type": "task_complete", "turn_id": "continued-turn"},
                }
                handle.write(json.dumps(completion) + "\n")
            completed = read_session_activity("codex", session)
            self.assertEqual(completed["status"], "idle")
            self.assertFalse(completed["busy"])
            self.assertEqual(completed["event"], "task_complete")
            backend_completed = CodexBackend._state_from_tail([
                *(json.dumps(record) for record in records),
                json.dumps(completion),
            ])
            self.assertEqual(backend_completed["ui_status"], "idle")
            self.assertFalse(backend_completed["busy"])

    def test_lightweight_activity_boundaries_cover_claude_and_grok(self):
        fixtures = {
            "claude": (
                {"type": "user", "origin": {"kind": "human"}},
                {"type": "system", "subtype": "turn_duration"},
            ),
            "grok": (
                {
                    "params": {"update": {
                        "sessionUpdate": "hook_execution",
                        "event_name": "user_prompt_submit",
                    }},
                },
                {"params": {"update": {"sessionUpdate": "turn_completed"}}},
            ),
        }
        for backend_id, (start, finish) in fixtures.items():
            with self.subTest(backend=backend_id), tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / ("updates.jsonl" if backend_id == "grok" else "history.jsonl")
                path.write_text(json.dumps(start) + "\n", encoding="utf-8")
                session = SessionRef(
                    backend=backend_id,
                    session_id=backend_id,
                    session_dir=tmp,
                    cwd=tmp,
                    chat_history=str(path),
                    updates=str(path) if backend_id == "grok" else "",
                )
                self.assertEqual(read_session_activity(backend_id, session)["status"], "working")
                with path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps(finish) + "\n")
                self.assertEqual(read_session_activity(backend_id, session)["status"], "idle")

    def test_user_noise_strips_internal_context_and_image_transport(self):
        raw = """# AGENTS.md instructions for /tmp/project
<INSTRUCTIONS>
internal repository rules
</INSTRUCTIONS>
<environment_context>
  <current_date>2026-07-22</current_date>
</environment_context>
<image name=[Image #1] path="/tmp/private-screenshot.png">
</image>
请看最新截图：
[Image #1]
这里为啥有个点？"""
        self.assertEqual(
            strip_user_noise(raw),
            "请看最新截图：\n[Image #1]\n这里为啥有个点？",
        )

    def test_user_noise_strips_global_agents_instructions_without_a_path(self):
        raw = """# AGENTS.md instructions

<INSTRUCTIONS>
global repository rules
</INSTRUCTIONS>
真正的用户问题"""
        self.assertEqual(strip_user_noise(raw), "真正的用户问题")

    def test_codex_projects_one_clean_user_message_per_raw_record_pair(self):
        codex = build_default_registry().get("codex")
        question = "请看最新截图：\n[Image #1]\n这里为啥有个点？"
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout.jsonl"
            rows = [
                {
                    "timestamp": "2026-07-22T08:00:00.000Z",
                    "type": "response_item",
                    "payload": {
                        "type": "message",
                        "role": "user",
                        "content": [{
                            "type": "input_text",
                            "text": "<environment_context>private runtime data</environment_context>",
                        }],
                    },
                },
                {
                    "timestamp": "2026-07-22T08:00:01.000Z",
                    "type": "response_item",
                    "payload": {
                        "type": "message",
                        "role": "user",
                        "content": [
                            {
                                "type": "input_text",
                                "text": '<image name=[Image #1] path="/tmp/private.png">',
                            },
                            {"type": "input_image", "image_url": "data:image/png;base64,AA=="},
                            {"type": "input_text", "text": "</image>"},
                            {"type": "input_text", "text": question},
                        ],
                    },
                },
                {
                    "timestamp": "2026-07-22T08:00:01.003Z",
                    "type": "event_msg",
                    "payload": {"type": "user_message", "message": question},
                },
                {
                    "timestamp": "2026-07-22T08:01:00.000Z",
                    "type": "response_item",
                    "payload": {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": question}],
                    },
                },
                {
                    "timestamp": "2026-07-22T08:01:00.002Z",
                    "type": "event_msg",
                    "payload": {"type": "user_message", "message": question},
                },
            ]
            rollout.write_text(
                "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n",
                encoding="utf-8",
            )
            session = SessionRef(
                backend="codex",
                session_id="fixture",
                session_dir=str(rollout),
                cwd="/tmp",
            )
            projected = codex.read_transcript(session, limit=80)
            user_messages = [
                row["text"] for row in projected["messages"] if row.get("role") == "user"
            ]
            self.assertEqual(user_messages, [question, question])
            visible = "\n".join(user_messages)
            self.assertNotIn("environment_context", visible)
            self.assertNotIn("<image", visible)
            self.assertNotIn("/tmp/private", visible)
            first_user_receipt = projected["user_turn_cursor"]
            self.assertTrue(first_user_receipt)

            assistant_row = {
                "timestamp": "2026-07-22T08:02:00.000Z",
                "type": "response_item",
                "payload": {
                    "type": "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "处理中"}],
                },
            }
            with rollout.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(assistant_row, ensure_ascii=False) + "\n")
            after_assistant = codex.read_transcript(session, limit=80)
            self.assertEqual(after_assistant["user_turn_cursor"], first_user_receipt)

            repeated_user_row = {
                "timestamp": "2026-07-22T08:03:00.000Z",
                "type": "response_item",
                "payload": {
                    "type": "message",
                    "role": "user",
                    "content": [{"type": "input_text", "text": question}],
                },
            }
            with rollout.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(repeated_user_row, ensure_ascii=False) + "\n")
            after_repeat = codex.read_transcript(session, limit=80)
            self.assertNotEqual(after_repeat["user_turn_cursor"], first_user_receipt)

    def test_codex_rewind_snapshot_matches_native_turn_initial_prompts(self):
        """Codex Esc Esc lists one editable prompt per turn, not steer messages."""
        codex = build_default_registry().get("codex")
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout-rewind-turns.jsonl"

            def user_response(text: str, turn_id: str) -> dict:
                return {
                    "timestamp": "2026-07-27T10:50:09.450Z",
                    "type": "response_item",
                    "payload": {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": text}],
                        "internal_chat_message_metadata_passthrough": {
                            "turn_id": turn_id,
                        },
                    },
                }

            rows = [
                {
                    "type": "session_meta",
                    "payload": {
                        "id": "session-rewind",
                        "cwd": tmp,
                        "forked_from_id": "parent-session",
                    },
                },
                {"type": "turn_context", "payload": {"turn_id": "turn-one"}},
                user_response("问题 ONE", "turn-one"),
                {
                    "type": "event_msg",
                    "payload": {"type": "user_message", "message": "问题 ONE"},
                },
                user_response("同回合追加 TWO", "turn-one"),
                {
                    "type": "event_msg",
                    "payload": {"type": "user_message", "message": "同回合追加 TWO"},
                },
                {"type": "turn_context", "payload": {"turn_id": "turn-three"}},
                user_response("问题 THREE", "turn-three"),
                {
                    "type": "event_msg",
                    "payload": {"type": "user_message", "message": "问题 THREE"},
                },
            ]
            rollout.write_text(
                "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n",
                encoding="utf-8",
            )
            session = SessionRef(
                backend="codex",
                session_id="session-rewind",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(rollout),
            )

            snapshot = codex.read_rewind_snapshot(session)
            transcript = codex.read_transcript(session, limit=80)
            user_rows = [
                row
                for row in transcript["messages"]
                if row.get("role") == "user"
            ]

            self.assertEqual(
                [point["text"] for point in snapshot["points"]],
                ["问题 ONE", "问题 THREE"],
            )
            self.assertEqual(
                [point["turn_id"] for point in snapshot["points"]],
                ["turn-one", "turn-three"],
            )
            self.assertTrue(all(point["receipt"] for point in snapshot["points"]))
            self.assertEqual(
                snapshot["user_turn_cursor"],
                user_rows[-1]["receipt"],
            )
            self.assertEqual(
                [point["native_index"] for point in snapshot["points"]],
                [0, 2],
            )
            self.assertEqual(
                [point["native_from_end"] for point in snapshot["points"]],
                [2, 0],
            )
            self.assertEqual(
                [row["text"] for row in user_rows],
                ["问题 ONE", "同回合追加 TWO", "问题 THREE"],
            )
            self.assertEqual(
                [row["turn_initial"] for row in user_rows],
                [True, False, True],
            )
            self.assertEqual(
                [point["receipt"] for point in snapshot["points"]],
                [user_rows[0]["receipt"], user_rows[2]["receipt"]],
            )
            self.assertEqual(snapshot["session_meta"]["id"], "session-rewind")

    def test_codex_rewind_snapshot_is_not_bounded_by_transcript_tail_window(self):
        """A long tool tail must not erase the latest native rewind receipt."""
        codex = build_default_registry().get("codex")
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout-rewind-dense-tail.jsonl"
            rows = [
                {
                    "type": "session_meta",
                    "payload": {"id": "session-dense", "cwd": tmp},
                },
                {"type": "turn_context", "payload": {"turn_id": "turn-dense"}},
                {
                    "type": "response_item",
                    "payload": {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": "密集尾部前的问题"}],
                    },
                },
            ]
            rows.extend(
                {
                    "type": "response_item",
                    "payload": {
                        "type": "reasoning",
                        "summary": [{"text": f"reasoning-{index}"}],
                    },
                }
                for index in range(6_100)
            )
            rollout.write_text(
                "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n",
                encoding="utf-8",
            )
            session = SessionRef(
                backend="codex",
                session_id="session-dense",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(rollout),
            )

            bounded = codex.read_transcript(session, limit=300)
            self.assertEqual(bounded["user_turn_cursor"], "")

            snapshot = codex.read_rewind_snapshot(session)
            self.assertEqual(
                [point["text"] for point in snapshot["points"]],
                ["密集尾部前的问题"],
            )
            self.assertTrue(snapshot["user_turn_cursor"])

    def test_codex_rewind_snapshot_steer_advances_epoch_and_native_distance(self):
        """A steer stays hidden as a choice but counts in native navigation."""
        codex = build_default_registry().get("codex")
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout-rewind-steer-epoch.jsonl"

            def user_response(text: str) -> dict:
                return {
                    "type": "response_item",
                    "payload": {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": text}],
                        "internal_chat_message_metadata_passthrough": {
                            "turn_id": "turn-one",
                        },
                    },
                }

            rollout.write_text(
                "\n".join(
                    json.dumps(row, ensure_ascii=False)
                    for row in (
                        {"type": "turn_context", "payload": {"turn_id": "turn-one"}},
                        user_response("问题 ONE"),
                    )
                )
                + "\n",
                encoding="utf-8",
            )
            session = SessionRef(
                backend="codex",
                session_id="session-steer",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(rollout),
            )

            before = codex.read_rewind_snapshot(session)
            with rollout.open("a", encoding="utf-8") as handle:
                handle.write(
                    json.dumps(
                        user_response("同回合追加 TWO"),
                        ensure_ascii=False,
                    )
                    + "\n"
                )
            after = codex.read_rewind_snapshot(session)

            self.assertEqual(
                [point["text"] for point in before["points"]],
                ["问题 ONE"],
            )
            self.assertEqual(
                [point["text"] for point in after["points"]],
                ["问题 ONE"],
            )
            self.assertNotEqual(
                before["user_turn_cursor"],
                after["user_turn_cursor"],
            )
            self.assertEqual(after["native_user_count"], 2)
            self.assertEqual(after["points"][0]["native_index"], 0)
            self.assertEqual(after["points"][0]["native_from_end"], 1)

    def test_codex_bounded_transcript_does_not_promote_mid_turn_steer(self):
        """A tail that starts mid-turn must not expose its steer as an initial prompt."""
        codex = build_default_registry().get("codex")
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout-mid-turn-steer.jsonl"

            def user_response(text: str) -> dict:
                return {
                    "type": "response_item",
                    "payload": {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": text}],
                        "internal_chat_message_metadata_passthrough": {
                            "turn_id": "turn-long",
                        },
                    },
                }

            rows = [
                {"type": "turn_context", "payload": {"turn_id": "turn-long"}},
                user_response("问题 FIRST"),
            ]
            rows.extend(
                {
                    "type": "response_item",
                    "payload": {
                        "type": "reasoning",
                        "summary": [{"text": f"reasoning-{index}"}],
                    },
                }
                for index in range(1_700)
            )
            rows.append(user_response("同回合追加 STEER"))
            rollout.write_text(
                "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n",
                encoding="utf-8",
            )
            session = SessionRef(
                backend="codex",
                session_id="session-mid-turn",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(rollout),
            )

            bounded = codex.read_transcript(session, limit=80)
            bounded_users = [
                row for row in bounded["messages"] if row.get("role") == "user"
            ]
            canonical = codex.read_rewind_snapshot(session)

            self.assertEqual(
                [(row["text"], row["turn_initial"]) for row in bounded_users],
                [("同回合追加 STEER", False)],
            )
            self.assertEqual(
                [point["text"] for point in canonical["points"]],
                ["问题 FIRST"],
            )

    def test_codex_rewind_snapshot_hides_points_beyond_atomic_key_limit(self):
        """Every exposed rewind point must fit the 128-key atomic transaction."""
        codex = build_default_registry().get("codex")
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout-rewind-depth.jsonl"
            rows = []
            for index in range(125):
                turn_id = f"turn-{index}"
                rows.extend([
                    {"type": "turn_context", "payload": {"turn_id": turn_id}},
                    {
                        "type": "response_item",
                        "payload": {
                            "type": "message",
                            "role": "user",
                            "content": [{
                                "type": "input_text",
                                "text": f"问题 {index}",
                            }],
                            "internal_chat_message_metadata_passthrough": {
                                "turn_id": turn_id,
                            },
                        },
                    },
                ])
            rows.append({
                "type": "response_item",
                "payload": {
                    "type": "message",
                    "role": "user",
                    "content": [{"type": "input_text", "text": "末轮追加"}],
                    "internal_chat_message_metadata_passthrough": {
                        "turn_id": "turn-124",
                    },
                },
            })
            rollout.write_text(
                "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n",
                encoding="utf-8",
            )
            session = SessionRef(
                backend="codex",
                session_id="session-depth",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(rollout),
            )

            snapshot = codex.read_rewind_snapshot(session)

            self.assertEqual(len(snapshot["points"]), 124)
            self.assertTrue(snapshot["has_more_before"])
            self.assertEqual(snapshot["points"][0]["text"], "问题 1")
            self.assertTrue(all(
                point["native_from_end"] <= 124
                for point in snapshot["points"]
            ))

    def test_codex_large_rollout_uses_bounded_tail_cache_for_transcript_and_hud(self):
        codex = build_default_registry().get("codex")
        with tempfile.TemporaryDirectory() as tmp:
            rollout = Path(tmp) / "rollout-large.jsonl"
            with rollout.open("wb") as handle:
                # Logical 40 MiB prefix: the live-tail reader must not touch it.
                handle.seek(40 * 1024 * 1024)
                handle.write(b"\n")
                padding = (json.dumps({"type": "turn_context", "payload": {}}) + "\n").encode()
                for _ in range(900):
                    handle.write(padding)
                for index in range(6):
                    row = {
                        "timestamp": f"2026-07-22T08:00:0{index}.000Z",
                        "type": "response_item",
                        "payload": {
                            "type": "message",
                            "role": "assistant",
                            "content": [{"type": "output_text", "text": f"answer-{index}"}],
                        },
                    }
                    handle.write((json.dumps(row) + "\n").encode())
                for row in (
                    {
                        "timestamp": "2026-07-22T08:01:00.000Z",
                        "type": "event_msg",
                        "payload": {"type": "task_started"},
                    },
                    {
                        "timestamp": "2026-07-22T08:01:01.000Z",
                        "type": "event_msg",
                        "payload": {"type": "agent_reasoning"},
                    },
                    {
                        "timestamp": "2026-07-22T08:01:02.000Z",
                        "type": "event_msg",
                        "payload": {
                            "type": "token_count",
                            "model": "gpt-test",
                            "info": {"total_tokens": 12_345},
                        },
                    },
                ):
                    handle.write((json.dumps(row) + "\n").encode())

            session = SessionRef(
                backend="codex",
                session_id="large-fixture",
                session_dir=str(rollout.parent),
                cwd="/tmp",
                chat_history=str(rollout),
            )
            original_read_text = Path.read_text

            def reject_rollout_read_text(path, *args, **kwargs):
                if path == rollout:
                    raise AssertionError("large rollout must not use Path.read_text()")
                return original_read_text(path, *args, **kwargs)

            tail_reader = getattr(codex, "_read_tail_lines", None)
            self.assertIsNotNone(tail_reader, "Codex needs a bounded binary tail reader")
            with (
                mock.patch.object(Path, "read_text", reject_rollout_read_text),
                mock.patch.object(codex, "_read_tail_lines", wraps=tail_reader) as read_tail,
            ):
                newest = codex.read_transcript(session, limit=2, before=0)
                older = codex.read_transcript(session, limit=2, before=2)
                with mock.patch.object(
                    codex,
                    "read_transcript",
                    side_effect=AssertionError("HUD must reuse tail projection, not call transcript"),
                ):
                    hud = codex.read_hud(session)

            self.assertEqual([row["text"] for row in newest["messages"]], ["answer-4", "answer-5"])
            self.assertEqual([row["text"] for row in older["messages"]], ["answer-2", "answer-3"])
            self.assertTrue(newest["has_more_before"])
            self.assertTrue(older["has_more_before"])
            self.assertEqual(newest["state"]["status"], "thinking")
            self.assertTrue(newest["state"]["busy"])
            self.assertEqual(newest["hud"]["context_used"], 12_345)
            self.assertEqual(hud["state"]["status"], "thinking")
            self.assertEqual(hud["context_used"], 12_345)
            # Same 800-line projection serves newest, before=2, and HUD.
            self.assertEqual(read_tail.call_count, 1)
            cache_entry = codex._projection_cache[str(rollout)]
            tail_bytes = max(
                projection["tail_bytes_read"]
                for projection in cache_entry["projections"].values()
            )
            self.assertGreater(rollout.stat().st_size, 40 * 1024 * 1024)
            self.assertLess(tail_bytes, 1024 * 1024)

    def test_codex_continuation_after_task_complete_keeps_runtime_working(self):
        """A continuation row after a terminal marker is newer work, not completion."""
        class Backend:
            backend_id = "codex"

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-continuation.jsonl"
            records = [
                {
                    "timestamp": "2026-07-27T01:08:00Z",
                    "type": "event_msg",
                    "payload": {"type": "task_started", "turn_id": "turn-a"},
                },
                {
                    "timestamp": "2026-07-27T01:08:01Z",
                    "type": "event_msg",
                    "payload": {"type": "agent_reasoning", "turn_id": "turn-a"},
                },
                {
                    "timestamp": "2026-07-27T01:08:02Z",
                    "type": "event_msg",
                    "payload": {"type": "task_complete", "turn_id": "turn-a"},
                },
                {
                    "timestamp": "2026-07-27T01:08:03Z",
                    "type": "response_item",
                    "payload": {"type": "reasoning", "summary": []},
                },
            ]
            path.write_text(
                "".join(json.dumps(record) + "\n" for record in records),
                encoding="utf-8",
            )
            session = SessionRef(
                backend="codex",
                session_id="continuation-after-terminal",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(path),
            )
            live = RuntimePane(
                id="herdr:default:w4:p-continuation",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w4:p-continuation",
                workspace_id="w4",
                tab_id="w4:t-continuation",
                cwd=tmp,
                command="codex",
                backend="codex",
                status="working",
                status_source="herdr",
            )

            durable = read_session_activity("codex", session)
            first = read_activity_payload(live, Backend(), session)
            repeated = read_activity_payload(live, Backend(), session)

        self.assertEqual(durable["status"], "working")
        self.assertEqual(durable["event"], "reasoning")
        self.assertTrue(durable["busy"])
        self.assertEqual(first["state"]["status"], "working")
        self.assertEqual(repeated["state"]["status"], "working")
        self.assertTrue(repeated["state"]["busy"])

    def test_runtime_working_never_flickers_idle_between_completion_and_continuation(self):
        """A still-working runtime must not publish a blue gap before continuation."""
        class Backend:
            backend_id = "codex"

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-continuation-gap.jsonl"
            session = SessionRef(
                backend="codex",
                session_id="continuation-gap",
                session_dir=tmp,
                cwd=tmp,
                chat_history=str(path),
            )
            live = RuntimePane(
                id="herdr:default:w4:p-continuation-gap",
                runtime="herdr",
                runtime_session="default",
                native_pane_id="w4:p-continuation-gap",
                workspace_id="w4",
                tab_id="w4:t-continuation-gap",
                cwd=tmp,
                command="codex",
                backend="codex",
                status="working",
                status_source="herdr",
            )

            def append(record: dict) -> None:
                with path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps(record) + "\n")

            append({
                "timestamp": "2026-07-27T01:09:00Z",
                "type": "event_msg",
                "payload": {"type": "task_started", "turn_id": "turn-gap"},
            })
            append({
                "timestamp": "2026-07-27T01:09:01Z",
                "type": "event_msg",
                "payload": {"type": "agent_reasoning", "turn_id": "turn-gap"},
            })
            active = read_activity_payload(live, Backend(), session)

            append({
                "timestamp": "2026-07-27T01:09:02Z",
                "type": "event_msg",
                "payload": {"type": "task_complete", "turn_id": "turn-gap"},
            })
            completion_gap = read_activity_payload(live, Backend(), session)

            append({
                "timestamp": "2026-07-27T01:09:03Z",
                "type": "response_item",
                "payload": {"type": "reasoning", "summary": []},
            })
            continuation = read_activity_payload(live, Backend(), session)

        self.assertEqual(
            [
                active["state"]["status"],
                completion_gap["state"]["status"],
                continuation["state"]["status"],
            ],
            ["working", "working", "working"],
        )
        self.assertEqual(completion_gap["state"]["runtime_status"], "working")
        self.assertEqual(completion_gap["state"]["durable_event"], "task_complete")
        self.assertTrue(completion_gap["state"]["busy"])

    def test_grok_stop_notice_only_owns_the_current_history_tail(self):
        grok = build_default_registry().get("grok")
        stop_ts = 1_800_000_000
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            history = root / "chat_history.jsonl"
            updates = root / "updates.jsonl"
            session = SessionRef(
                backend="grok",
                session_id="fixture",
                session_dir=str(root),
                cwd="/tmp",
                chat_history=str(history),
                updates=str(updates),
            )
            submit = {
                "timestamp": stop_ts - 2,
                "params": {"update": {
                    "sessionUpdate": "hook_execution",
                    "event_name": "user_prompt_submit",
                    "prompt_id": "prompt-1",
                }},
            }
            stopped = {
                "timestamp": stop_ts,
                "params": {"update": {
                    "sessionUpdate": "turn_completed",
                    "prompt_id": "prompt-1",
                    "stop_reason": "cancelled",
                }},
            }
            updates.write_text(
                "\n".join(json.dumps(row) for row in (submit, stopped)) + "\n",
                encoding="utf-8",
            )
            history.write_text(
                json.dumps({"type": "user", "prompt_index": 1, "content": "first"}) + "\n",
                encoding="utf-8",
            )
            os.utime(history, (stop_ts - 1, stop_ts - 1))
            current = grok.read_transcript(session, limit=80)
            current_events = [
                row for row in current["messages"] if row.get("kind") == "system_event"
            ]
            self.assertEqual(current["state"]["status"], "idle")
            self.assertEqual([row.get("severity") for row in current_events], ["info"])

            history.write_text(
                "\n".join([
                    json.dumps({"type": "user", "prompt_index": 1, "content": "first"}),
                    json.dumps({"type": "user", "prompt_index": 2, "content": "second"}),
                ]) + "\n",
                encoding="utf-8",
            )
            os.utime(history, (stop_ts + 1, stop_ts + 1))
            stale = grok.read_transcript(session, limit=80)
            stale_events = [
                row for row in stale["messages"] if row.get("kind") == "system_event"
            ]
            self.assertEqual(stale["state"]["status"], "unknown")
            self.assertEqual(stale_events, [])

    def test_grok_user_turn_cursor_survives_bounded_tail_and_repeated_prompts(self):
        """Long Grok output must still durably acknowledge its latest User turn."""
        grok = build_default_registry().get("grok")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            history = root / "chat_history.jsonl"
            session = SessionRef(
                backend="grok",
                session_id="fixture",
                session_dir=str(root),
                cwd="/tmp",
                chat_history=str(history),
                updates=str(root / "updates.jsonl"),
            )

            def assistant_rows(start: int, count: int) -> list[dict]:
                return [
                    {"type": "assistant", "content": f"progress-{start + index}"}
                    for index in range(count)
                ]

            rows = [
                {"type": "user", "content": "same daily task"},
                *assistant_rows(0, 410),
            ]
            history.write_text(
                "\n".join(json.dumps(row) for row in rows) + "\n",
                encoding="utf-8",
            )
            first = grok.read_transcript(session, limit=1)
            self.assertTrue(first["user_turn_cursor"])
            self.assertFalse(any(row.get("role") == "user" for row in first["messages"]))

            rows.extend([
                {"type": "user", "content": "same daily task"},
                *assistant_rows(410, 410),
            ])
            history.write_text(
                "\n".join(json.dumps(row) for row in rows) + "\n",
                encoding="utf-8",
            )
            repeated = grok.read_transcript(session, limit=1)
            self.assertNotEqual(repeated["user_turn_cursor"], first["user_turn_cursor"])
            self.assertFalse(any(row.get("role") == "user" for row in repeated["messages"]))

            with history.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps({"type": "assistant", "content": "final"}) + "\n")
            after_assistant = grok.read_transcript(session, limit=1)
            self.assertEqual(
                after_assistant["user_turn_cursor"],
                repeated["user_turn_cursor"],
            )


class CursorBackendContractTests(unittest.TestCase):
    CWD = "/Users/example/study/repos/demo_repo"
    SID = "11111111-2222-4333-8444-555555555555"

    def _seed_home(
        self,
        home: Path,
        *,
        transcript_lines: list[dict] | None = None,
        last_used_model: str = "claude-fable-5-thinking-high",
    ) -> Path:
        import hashlib as _hashlib

        digest = _hashlib.md5(self.CWD.encode("utf-8")).hexdigest()
        session_dir = home / "chats" / digest / self.SID
        session_dir.mkdir(parents=True, exist_ok=True)
        now_ms = int(datetime.now().timestamp() * 1000)
        (session_dir / "meta.json").write_text(json.dumps({
            "schemaVersion": 1,
            "createdAtMs": now_ms - 60_000,
            "updatedAtMs": now_ms,
            "hasConversation": True,
            "title": "Demo Conversation",
            "cwd": self.CWD,
        }), encoding="utf-8")
        import sqlite3

        con = sqlite3.connect(session_dir / "store.db")
        con.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
        con.execute("CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY, data BLOB)")
        store_meta = {
            "agentId": self.SID,
            "name": "Demo Conversation",
        }
        if last_used_model:
            store_meta["lastUsedModel"] = last_used_model
        store_meta = json.dumps(store_meta)
        con.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('0', ?)",
            (store_meta.encode("utf-8").hex(),),
        )
        con.commit()
        con.close()
        sanitized = "Users-example-study-repos-demo-repo"
        transcript_dir = home / "projects" / sanitized / "agent-transcripts" / self.SID
        transcript_dir.mkdir(parents=True, exist_ok=True)
        transcript = transcript_dir / f"{self.SID}.jsonl"
        lines = transcript_lines if transcript_lines is not None else []
        transcript.write_text(
            "".join(json.dumps(line, ensure_ascii=False) + "\n" for line in lines),
            encoding="utf-8",
        )
        return transcript

    def _pane(self) -> RuntimePane:
        return RuntimePane(
            id="herdr:remote-code:w1:p8",
            runtime="herdr",
            runtime_session="remote-code",
            native_pane_id="w1:p8",
            workspace_id="w1",
            tab_id="w1:t8",
            cwd=self.CWD,
            command="cursor-agent",
            backend="cursor",
            agent_session_kind="id",
            agent_session_value=self.SID,
            status="idle",
            status_source="herdr",
        )

    def test_cursor_resume_command_validates_conversation_uuid(self):
        backend = build_default_registry().get("cursor")
        self.assertEqual(
            backend.build_resume_command(self.SID),
            f"cursor-agent --trust --resume {self.SID}",
        )
        for invalid in ("", "../x", "not-a-uuid", "--continue", "1111 2222"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                backend.build_resume_command(invalid)

    def test_cursor_runtime_command_detection_maps_cursor_agent(self):
        from runtime.herdr_runtime import HerdrRuntime

        self.assertEqual(HerdrRuntime._detect_backend("cursor-agent"), "cursor")
        self.assertEqual(HerdrRuntime._detect_backend("/usr/local/bin/cursor-agent"), "cursor")

    def test_cursor_session_binding_requires_exact_identity_and_cwd(self):
        import agent_backends.cursor as cursor_module

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self._seed_home(home)
            backend = cursor_module.CursorBackend()
            with mock.patch.object(cursor_module, "_cursor_home", return_value=home):
                session = backend.resolve_session(self._pane())
                self.assertIsNotNone(session)
                self.assertEqual(session.session_id, self.SID)
                self.assertTrue(session.chat_history.endswith(f"{self.SID}.jsonl"))
                self.assertIsNone(backend.resolve_session(replace(self._pane(), agent_session_kind="", agent_session_value="")))
                # A different cwd never binds this session (hash directory differs).
                other = replace(self._pane(), cwd="/Users/example/other")
                self.assertIsNone(backend.resolve_session(other))

    def test_cursor_transcript_projects_roles_tools_and_turn_state(self):
        import agent_backends.cursor as cursor_module

        user_line = {
            "role": "user",
            "message": {"content": [{
                "type": "text",
                "text": "<user_info>\nOS: demo\n</user_info>\n<user_query>\n跑一下探针\n</user_query>",
            }]},
        }
        assistant_line = {
            "role": "assistant",
            "message": {"content": [
                {"type": "tool_use", "name": "run_terminal_command", "input": {"command": "echo hi"}},
                {"type": "text", "text": "PROBE_OK"},
            ]},
        }
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            transcript = self._seed_home(home, transcript_lines=[user_line, assistant_line])
            backend = cursor_module.CursorBackend()
            with mock.patch.object(cursor_module, "_cursor_home", return_value=home):
                session = backend.resolve_session(self._pane())
                open_turn = backend.read_transcript(session, None, 80)
                self.assertEqual(open_turn["state"]["status"], "working")
                kinds = [(m["role"], m["kind"]) for m in open_turn["messages"]]
                self.assertIn(("user", "text"), kinds)
                self.assertIn(("assistant", "tool_use"), kinds)
                self.assertIn(("assistant", "text"), kinds)
                user_msg = next(m for m in open_turn["messages"] if m["role"] == "user")
                self.assertEqual(user_msg["text"], "跑一下探针")
                tool_msg = next(m for m in open_turn["messages"] if m["kind"] == "tool_use")
                self.assertEqual(tool_msg["tool"], "run_terminal_command")
                self.assertIn("echo hi", tool_msg["text"])

                with transcript.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps({"type": "turn_ended", "status": "success"}) + "\n")
                settled = backend.read_transcript(session, None, 80)
                self.assertEqual(settled["state"]["status"], "idle")
                self.assertFalse(settled["state"]["busy"])

                with transcript.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps({
                        "type": "turn_ended", "status": "error",
                        "error": "AI Model Not Found",
                    }) + "\n")
                errored = backend.read_transcript(session, None, 80)
                self.assertEqual(errored["state"]["status"], "idle")
                self.assertTrue(any(
                    m["kind"] == "system_event" and "AI Model Not Found" in m["text"]
                    for m in errored["messages"]
                ))

    def test_cursor_hud_reads_store_meta_model(self):
        import agent_backends.cursor as cursor_module

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self._seed_home(home)
            backend = cursor_module.CursorBackend()
            with mock.patch.object(cursor_module, "_cursor_home", return_value=home):
                session = backend.resolve_session(self._pane())
                hud = backend.read_hud(session)
        self.assertEqual(hud["backend"], "cursor")
        self.assertEqual(hud["model"], "claude-fable-5-thinking-high")
        self.assertEqual(hud["model_alias"], "Fable 5 High")
        self.assertEqual(hud["title"], "Demo Conversation")
        self.assertTrue(hud["available"])

    def test_cursor_hud_uses_cli_config_when_store_has_no_model(self):
        import agent_backends.cursor as cursor_module

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self._seed_home(home, last_used_model="")
            (home / "cli-config.json").write_text(json.dumps({
                "hasChangedDefaultModel": True,
                "maxMode": True,
                "model": {
                    "modelId": "claude-fable-5",
                    "displayName": "Fable 5 1M High",
                    "displayNameShort": "Fable 5 1M High",
                    "maxMode": True,
                },
                "selectedModel": {"modelId": "claude-fable-5"},
            }), encoding="utf-8")
            backend = cursor_module.CursorBackend()
            with mock.patch.object(cursor_module, "_cursor_home", return_value=home):
                session = backend.resolve_session(self._pane())
                hud = backend.read_hud(session)
        self.assertEqual(hud["model"], "claude-fable-5")
        self.assertEqual(hud["model_alias"], "Fable 5 1M High")
        self.assertEqual(hud["source"], "cli_config")
        self.assertTrue(hud["available"])

    def test_cursor_hud_prefers_store_model_over_cli_config(self):
        import agent_backends.cursor as cursor_module

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self._seed_home(home)
            (home / "cli-config.json").write_text(json.dumps({
                "model": {
                    "modelId": "claude-opus-5",
                    "displayName": "Opus 5",
                },
            }), encoding="utf-8")
            backend = cursor_module.CursorBackend()
            with mock.patch.object(cursor_module, "_cursor_home", return_value=home):
                session = backend.resolve_session(self._pane())
                hud = backend.read_hud(session)
        self.assertEqual(hud["model"], "claude-fable-5-thinking-high")
        self.assertEqual(hud["model_alias"], "Fable 5 High")
        self.assertEqual(hud["source"], "store_meta")

    def test_cursor_hud_uses_cli_display_name_when_store_is_same_family(self):
        import agent_backends.cursor as cursor_module

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self._seed_home(home)
            (home / "cli-config.json").write_text(json.dumps({
                "model": {
                    "modelId": "claude-fable-5",
                    "displayName": "Fable 5 1M High",
                },
                "selectedModel": {"modelId": "claude-fable-5"},
            }), encoding="utf-8")
            backend = cursor_module.CursorBackend()
            with mock.patch.object(cursor_module, "_cursor_home", return_value=home):
                session = backend.resolve_session(self._pane())
                hud = backend.read_hud(session)
        self.assertEqual(hud["model"], "claude-fable-5")
        self.assertEqual(hud["model_alias"], "Fable 5 1M High")
        self.assertEqual(hud["source"], "cli_config")

    def test_cursor_footer_parser_reads_fable_not_auto_usage(self):
        from agent_backends.cursor import CursorBackend, parse_cursor_footer_model

        footer = [
            "  Cursor Agent",
            "  → Plan, search, build anything",
            "  Auto · 9.4%",
            "  Fable 5 1M High · MAX",
            "  ~/workspace/repos/demo-app · main",
        ]
        self.assertEqual(parse_cursor_footer_model("\n".join(footer)), "Fable 5 1M High")
        self.assertEqual(parse_cursor_footer_model("Auto · 9.4%\n~/study/repos/demo"), "")
        refined = CursorBackend().refine_hud_from_screen(
            {"model": "auto", "model_alias": "Auto", "available": False},
            "\n".join(footer),
        )
        self.assertEqual(refined["model_alias"], "Fable 5 1M High")
        self.assertEqual(refined["source"], "screen")
        self.assertTrue(refined["available"])
        kept = CursorBackend().refine_hud_from_screen(
            {"model": "claude-fable-5", "model_alias": "Fable 5 1M High", "source": "cli_config"},
            "Opus 5 · MAX",
        )
        self.assertEqual(kept["model_alias"], "Fable 5 1M High")
        self.assertEqual(kept["source"], "cli_config")

    def test_cursor_hud_route_refines_auto_placeholder_from_screen(self):
        from agent_backends.cursor import CursorBackend

        class _Terminal:
            async def read(self, pane_id, source, lines, *, ansi=False):
                self.called = True
                return {
                    "text": "Auto · 9.4%\nFable 5 1M High · MAX\n~/workspace/repos/demo-app",
                }

        terminal = _Terminal()
        terminal.called = False
        refined = asyncio.run(_refine_cursor_hud(
            terminal,
            self._pane(),
            CursorBackend(),
            {"model": "auto", "model_alias": "Auto", "available": False},
        ))
        self.assertTrue(terminal.called)
        self.assertEqual(refined["model_alias"], "Fable 5 1M High")
        self.assertEqual(refined["source"], "screen")

    def test_cursor_hud_route_skips_screen_when_alias_is_real(self):
        from agent_backends.cursor import CursorBackend

        class _Terminal:
            async def read(self, pane_id, source, lines, *, ansi=False):
                raise AssertionError("HUD must not read the pane when the model is known")

        refined = asyncio.run(_refine_cursor_hud(
            _Terminal(),
            self._pane(),
            CursorBackend(),
            {
                "model": "claude-fable-5",
                "model_alias": "Fable 5 1M High",
                "source": "cli_config",
            },
        ))
        self.assertEqual(refined["model_alias"], "Fable 5 1M High")
        self.assertEqual(refined["source"], "cli_config")

    def test_cursor_activity_projection_follows_turn_ended_boundaries(self):
        import agent_backends.cursor as cursor_module

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            transcript = self._seed_home(home, transcript_lines=[{
                "role": "user",
                "message": {"content": [{"type": "text", "text": "<user_query>ping</user_query>"}]},
            }])
            backend = cursor_module.CursorBackend()
            with mock.patch.object(cursor_module, "_cursor_home", return_value=home):
                session = backend.resolve_session(self._pane())
            active = read_session_activity("cursor", session)
            self.assertEqual(active["status"], "working")
            self.assertEqual(active["event"], "user_message")
            with transcript.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps({"role": "assistant", "message": {"content": [{"type": "text", "text": "pong"}]}}) + "\n")
                handle.write(json.dumps({"type": "turn_ended", "status": "success"}) + "\n")
            settled = read_session_activity("cursor", session)
            self.assertEqual(settled["status"], "idle")
            self.assertEqual(settled["event"], "turn_ended")

    def test_cursor_queue_completion_anchors_prompt_and_turn_ended(self):
        from services.queue_completion import (
            _completion_from_records,
            _prompt_hash,
            _turn_boundary_from_records,
            _turn_started_after_terminal,
        )

        prompt = "跑第一个任务"
        records = [
            {"role": "user", "message": {"content": [{
                "type": "text",
                "text": f"<timestamp>now</timestamp>\n<user_query>\n{prompt}\n</user_query>",
            }]}},
            {"role": "assistant", "message": {"content": [{"type": "text", "text": "完成"}]}},
            {"type": "turn_ended", "status": "success"},
        ]
        outcome, evidence, anchor, _candidate, _parts, _hint = _completion_from_records(
            "cursor",
            records,
            prompt_hash=_prompt_hash(prompt),
            completion_state={},
        )
        self.assertEqual(outcome, "completed")
        self.assertEqual(evidence, "turn_ended:success")
        self.assertTrue(anchor.startswith("cursor:"))

        failed_records = records[:-1] + [{
            "type": "turn_ended", "status": "error", "error": "User aborted request",
        }]
        outcome, evidence, *_rest = _completion_from_records(
            "cursor",
            failed_records,
            prompt_hash=_prompt_hash(prompt),
            completion_state={},
        )
        self.assertEqual(outcome, "needs_review")
        self.assertEqual(evidence, "turn_ended:aborted")

        outcome, evidence, active, _hint = _turn_boundary_from_records("cursor", records)
        self.assertEqual((outcome, active), ("completed", False))
        self.assertTrue(
            _turn_started_after_terminal("cursor", records + [records[0]], anchor)
        )
        self.assertFalse(_turn_started_after_terminal("cursor", records, anchor))

    def test_cursor_queue_completion_recovers_mid_record_and_eof_offsets(self):
        from services.queue_completion import _prompt_hash, _scan_completion

        prompt = "Reply with exactly QUEUE_TURN_B and nothing else."
        user_line = json.dumps({
            "role": "user",
            "message": {"content": [{"type": "text", "text": (
                "<timestamp>now</timestamp>\n<user_query>\n"
                f"{prompt}\n</user_query>"
            )}]},
        }, ensure_ascii=False)
        assistant_line = json.dumps({
            "role": "assistant",
            "message": {"content": [{"type": "text", "text": "QUEUE_TURN_B"}]},
        }, ensure_ascii=False)
        ended_line = json.dumps({"type": "turn_ended", "status": "success"})
        payload = (user_line + "\n" + assistant_line + "\n" + ended_line + "\n").encode()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "session.jsonl"
            path.write_bytes(payload)
            pane = {
                "backend": "cursor",
                "cwd": "/tmp/cursor-queue",
                "status": "idle",
                "agent_session_kind": "process",
                "agent_session_value": "1",
            }
            prompt_hash = _prompt_hash(prompt)
            mid = max(1, len(user_line) // 3)
            mid_cursor = {
                "version": 1,
                "backend": "cursor",
                "session_id": "sess",
                "source": "history",
                "path": str(path),
                "offset": mid,
                "origin_offset": 0,
                "device": path.stat().st_dev,
                "inode": path.stat().st_ino,
                "anchor": "",
                "prompt_hash": prompt_hash,
            }
            eof_cursor = {
                **mid_cursor,
                "offset": len(payload),
                "origin_offset": 0,
            }
            legacy_eof = {
                **mid_cursor,
                "offset": len(payload),
            }
            legacy_eof.pop("origin_offset", None)
            mid_outcome, mid_evidence, _mid = _scan_completion(mid_cursor, pane)
            eof_outcome, eof_evidence, _eof = _scan_completion(eof_cursor, pane)
            legacy_outcome, legacy_evidence, _legacy = _scan_completion(legacy_eof, pane)
        self.assertEqual((mid_outcome, mid_evidence), ("completed", "turn_ended:success"))
        self.assertEqual((eof_outcome, eof_evidence), ("completed", "turn_ended:success"))
        self.assertEqual((legacy_outcome, legacy_evidence), ("completed", "turn_ended:success"))

    def test_cursor_process_binding_follows_new_store_after_cache_ttl(self):
        import agent_backends.cursor as cursor_module

        backend = cursor_module.CursorBackend()
        old = ("a" * 32, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")
        new = ("b" * 32, "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff")
        clock = {"now": 100.0}

        def lsof(digest: str, session_id: str):
            return mock.Mock(
                stdout=f"n/Users/example/.cursor/chats/{digest}/{session_id}/store.db\n",
            )

        with mock.patch.object(cursor_module.time, "monotonic", side_effect=lambda: clock["now"]):
            with mock.patch.object(cursor_module.subprocess, "run", return_value=lsof(*old)):
                self.assertEqual(backend._pid_store_session("55874"), old)
            with mock.patch.object(cursor_module.subprocess, "run", return_value=lsof(*new)) as rerun:
                self.assertEqual(backend._pid_store_session("55874"), old)
                rerun.assert_not_called()
                clock["now"] = 102.0
                self.assertEqual(backend._pid_store_session("55874"), new)
                rerun.assert_called_once()

    def test_cursor_tool_label_exposes_read_path_like_grok(self):
        import agent_backends.cursor as cursor_module

        self.assertEqual(
            cursor_module._tool_label({
                "name": "Read",
                "input": {"path": "/Users/example/study/repos/demo_repo/apps/page.js"},
            }),
            "Read /Users/example/study/repos/demo_repo/apps/page.js",
        )
        self.assertEqual(cursor_module._tool_name({"name": "Read"}), "Read")

    def test_cursor_history_catalog_lists_conversations_for_exact_cwd(self):
        import agent_backends.cursor as cursor_module
        from services.history_catalog import list_cursor_sessions

        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self._seed_home(home)
            with mock.patch.object(cursor_module, "_cursor_home", return_value=home):
                items = list_cursor_sessions(self.CWD, limit=10)
                empty = list_cursor_sessions("/Users/example/other", limit=10)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["session_id"], self.SID)
        self.assertEqual(items[0]["title"], "Demo Conversation")
        self.assertIn("--resume", items[0]["resume_command"])
        self.assertEqual(empty, [])


class KimiBackendContractTests(unittest.TestCase):
    SID = "kimi-session-123"

    def _seed_home(self, root: Path, cwd: Path, records: list[dict]) -> tuple[Path, Path]:
        home = root / ".kimi-code"
        session_dir = home / "sessions" / "bucket" / self.SID
        wire = session_dir / "agents" / "main" / "wire.jsonl"
        wire.parent.mkdir(parents=True)
        state = {
            "workDir": str(cwd),
            "title": "Kimi adapter test",
            "lastPrompt": "检查 Kimi",
            "createdAt": 1,
            "updatedAt": 2,
        }
        (session_dir / "state.json").write_text(json.dumps(state), encoding="utf-8")
        (home / "session_index.jsonl").write_text(json.dumps({
            "sessionId": self.SID,
            "sessionDir": str(session_dir),
            "workDir": str(cwd),
        }) + "\n", encoding="utf-8")
        wire.write_text(
            "".join(json.dumps(record, ensure_ascii=False) + "\n" for record in records),
            encoding="utf-8",
        )
        return session_dir, wire

    def _pane(self, cwd: Path, *, session_id: str | None = None) -> RuntimePane:
        return RuntimePane(
            id="herdr:remote-code:w1:p9",
            runtime="herdr",
            runtime_session="remote-code",
            native_pane_id="w1:p9",
            workspace_id="w1",
            tab_id="w1:t9",
            cwd=str(cwd),
            command="kimi",
            backend="kimi",
            status="idle",
            status_source="herdr",
            agent_session_kind="id" if session_id is not None else "",
            agent_session_value=session_id or "",
            agent_session_source="herdr:kimi" if session_id is not None else "",
        )

    @staticmethod
    def _records() -> list[dict]:
        return [
            {"type": "config.update", "modelAlias": "kimi-k2", "thinkingEffort": "on"},
            {
                "type": "turn.prompt",
                "origin": {"kind": "user"},
                "input": [{"type": "text", "text": "检查适配"}],
                "time": "2026-08-31T01:00:00Z",
            },
            {
                "type": "context.append_message",
                "message": {
                    "role": "user",
                    "content": [{"type": "text", "text": "检查适配"}],
                    "toolCalls": [],
                },
            },
            {
                "type": "context.append_loop_event",
                "event": {"type": "step.begin", "uuid": "step-1", "turnId": "7", "step": 0},
            },
            {
                "type": "context.append_loop_event",
                "event": {
                    "type": "content.part", "stepUuid": "step-1", "turnId": "7", "step": 0,
                    "part": {"type": "think", "text": "先检查协议"},
                },
            },
            {
                "type": "context.append_loop_event",
                "event": {
                    "type": "tool.call", "stepUuid": "step-1", "turnId": "7", "step": 0,
                    "toolCallId": "tool-1", "name": "Read", "args": {"path": "/tmp/demo.py"},
                },
            },
            {
                "type": "context.append_loop_event",
                "event": {
                    "type": "tool.result", "toolCallId": "tool-1",
                    "result": {"output": "print('ok')", "isError": False},
                },
            },
            {
                "type": "context.append_loop_event",
                "event": {
                    "type": "content.part", "stepUuid": "step-1", "turnId": "7", "step": 0,
                    "part": {"type": "text", "text": "适配完成"},
                },
            },
            {
                "type": "context.append_loop_event",
                "event": {
                    "type": "step.end", "uuid": "step-1", "turnId": "7", "step": 0,
                    "finishReason": "end_turn",
                    "usage": {"inputOther": 10, "output": 5, "inputCacheRead": 20, "inputCacheCreation": 0},
                },
            },
            {"type": "usage.record", "model": "kimi-k2-0905"},
        ]

    def test_kimi_native_undo_projects_remaining_turns_and_invalidates_same_session(self):
        from agent_backends.kimi import KimiBackend
        from agent_backends.base import SessionRef
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "wire.jsonl"
            records = []
            for number in range(3):
                records.extend([
                    {"type": "turn.prompt", "promptId": str(number), "input": f"task {number}"},
                    {"type": "context.append_message", "message": {"id": f"a{number}", "role": "assistant", "content": [{"type": "text", "text": "done"}]}},
                    {"type": "prompt.completed", "promptId": str(number)},
                ])
            session = SessionRef(backend="kimi", session_id="same-session", session_dir=tmp, cwd=tmp, chat_history=str(path), summary=str(Path(tmp) / "state.json"))
            path.write_text("\n".join(json.dumps(r) for r in records) + "\n")
            backend = KimiBackend()
            before = backend.read_transcript(session)
            with path.open("a") as stream:
                stream.write(json.dumps({"type": "context.undo", "count": 2, "time": 123}) + "\n")
            after = backend.read_transcript(session)
            self.assertEqual([m["text"] for m in after["messages"] if m["role"] == "user"], ["task 0"])
            self.assertNotEqual(before["history_revision"], after["history_revision"])
            undo = {"type": "context.undo", "count": 2, "time": 123}
            with mock.patch.object(backend, "_read_tail", return_value=([
                {"type": "usage.record"}, *records, undo,
            ], 1000, False)):
                full = backend.read_transcript(session)
            with mock.patch.object(backend, "_read_tail", return_value=(
                [*records, undo, {"type": "usage.record"}], 1100, True,
            )):
                shifted = backend.read_transcript(session)
            self.assertEqual(full["history_revision"], shifted["history_revision"])
            with path.open("a") as stream:
                stream.write(json.dumps({"type": "context.undo", "count": 1, "time": 124}) + "\n")
            self.assertEqual(backend.read_transcript(session)["messages"], [])

    def test_kimi_requires_exact_herdr_session_identity_and_cwd(self):
        from agent_backends.kimi import KimiBackend

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cwd = root / "project"
            cwd.mkdir()
            self._seed_home(root, cwd, self._records())
            with mock.patch.dict(os.environ, {"KIMI_CODE_HOME": str(root / ".kimi-code")}):
                backend = KimiBackend()
                self.assertIsNone(backend.resolve_session(self._pane(cwd)))
                self.assertIsNone(backend.resolve_session(self._pane(cwd, session_id="other")))
                self.assertIsNone(backend.resolve_session(self._pane(root, session_id=self.SID)))
                session = backend.resolve_session(self._pane(cwd, session_id=self.SID))
        self.assertIsNotNone(session)
        self.assertEqual(session.session_id, self.SID)
        self.assertTrue(session.chat_history.endswith("agents/main/wire.jsonl"))

    def test_kimi_transcript_hud_history_and_resume(self):
        from agent_backends.kimi import KimiBackend
        from services.history_catalog import list_kimi_sessions

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cwd = root / "project"
            cwd.mkdir()
            self._seed_home(root, cwd, self._records())
            with mock.patch.dict(os.environ, {"KIMI_CODE_HOME": str(root / ".kimi-code")}):
                backend = KimiBackend()
                session = backend.resolve_session(self._pane(cwd, session_id=self.SID))
                projected = backend.read_transcript(session)
                hud = backend.read_hud(session)
                history = list_kimi_sessions(str(cwd))
                other = list_kimi_sessions(str(root / "other"))

        self.assertEqual(projected["state"]["status"], "idle")
        self.assertEqual(
            [(item["role"], item["kind"]) for item in projected["messages"]],
            [
                ("user", "text"),
                ("assistant", "tool_use"),
                ("tool", "tool_result"),
                ("assistant", "thinking"),
                ("assistant", "text"),
            ],
        )
        self.assertIn("/tmp/demo.py", projected["messages"][1]["text"])
        self.assertEqual(hud["model"], "kimi-k2-0905")
        self.assertEqual(hud["context_used"], 35)
        self.assertIn("kimi-k2", hud["model_alias"])
        self.assertEqual(history[0]["resume_command"], f"kimi --session {self.SID}")
        self.assertEqual(other, [])
        self.assertEqual(backend.build_new_command(str(cwd)), "kimi")
        with self.assertRaises(ValueError):
            backend.build_resume_command("../escaped")

    def test_kimi_queue_completion_supports_v1_and_v2_terminal_records(self):
        from services.queue_completion import (
            _completion_from_records,
            _prompt_hash,
            _turn_boundary_from_records,
            _turn_started_after_terminal,
        )

        prompt = "执行 Kimi 任务"
        v1 = [
            {"type": "turn.prompt", "origin": {"kind": "user"}, "input": [{"type": "text", "text": prompt}]},
            {"type": "context.append_loop_event", "event": {"type": "step.begin", "uuid": "s1", "turnId": "9", "step": 0}},
            {"type": "context.append_loop_event", "event": {"type": "step.end", "uuid": "s1", "turnId": "9", "step": 0, "finishReason": "end_turn"}},
        ]
        outcome, evidence, anchor, *_rest = _completion_from_records(
            "kimi", v1, prompt_hash=_prompt_hash(prompt), completion_state={},
        )
        self.assertEqual((outcome, evidence, anchor), ("completed", "step.end:end_turn", "9"))
        self.assertEqual(_turn_boundary_from_records("kimi", v1)[:3], ("completed", "step.end:end_turn", False))
        self.assertFalse(_turn_started_after_terminal("kimi", v1, anchor))
        self.assertTrue(_turn_started_after_terminal("kimi", v1 + [v1[0]], anchor))

        v2 = [
            {"type": "turn.prompt", "origin": "user", "promptId": "p-1", "input": [{"type": "text", "text": prompt}]},
            {"type": "prompt.completed", "promptId": "p-1", "reason": "completed", "finishedAt": "2026-08-31T01:02:00Z"},
        ]
        outcome, evidence, anchor, *_rest = _completion_from_records(
            "kimi", v2, prompt_hash=_prompt_hash(prompt), completion_state={},
        )
        self.assertEqual((outcome, evidence, anchor), ("completed", "prompt.completed", "prompt:p-1"))

    def test_kimi_runtime_detection_and_activity_boundaries(self):
        from runtime.herdr_runtime import HerdrRuntime

        self.assertEqual(HerdrRuntime._detect_backend("kimi"), "kimi")
        self.assertEqual(HerdrRuntime._detect_backend("/Users/demo/.kimi-code/bin/kimi"), "kimi")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "wire.jsonl"
            path.write_text(json.dumps({
                "type": "turn.prompt", "origin": "user", "promptId": "p-2",
                "input": [{"type": "text", "text": "ping"}],
            }) + "\n", encoding="utf-8")
            session = SessionRef(
                backend="kimi", session_id="p-2", session_dir=tmp,
                cwd=tmp, chat_history=str(path),
            )
            self.assertEqual(read_session_activity("kimi", session)["status"], "working")
            with path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps({
                    "type": "prompt.completed", "promptId": "p-2", "reason": "completed",
                    "finishedAt": "2026-08-31T01:02:00Z",
                }) + "\n")
            settled = read_session_activity("kimi", session)
        self.assertEqual(settled["status"], "idle")
        self.assertEqual(settled["event"], "prompt.completed")


class AgyBackendContractTests(unittest.TestCase):
    def test_agy_transcript_hud_history_and_resume(self):
        from agent_backends.agy import BACKEND as agy_backend
        from services.history_catalog import list_history_sessions

        with tempfile.TemporaryDirectory() as tmp:
            logs_dir = Path(tmp) / "brain" / "sess-123" / ".system_generated" / "logs"
            logs_dir.mkdir(parents=True, exist_ok=True)
            t_file = logs_dir / "transcript.jsonl"
            lines = [
                {"step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE", "created_at": "2026-09-03T10:00:00Z", "content": "<USER_REQUEST>\n你好 Gemini\n</USER_REQUEST>"},
                {"step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": "2026-09-03T10:00:02Z", "thinking": "Let me greet back", "content": "你好！我是 Gemini。", "tool_calls": []},
            ]
            t_file.write_text("\n".join(json.dumps(row) for row in lines) + "\n", encoding="utf-8")
            (Path(tmp) / "settings.json").write_text(json.dumps({"model": "Gemini 3.8 Flash"}), encoding="utf-8")
            (Path(tmp) / "history.jsonl").write_text(json.dumps({
                "conversationId": "sess-123",
                "workspace": "/tmp/work",
                "display": "你好 Gemini",
                "timestamp": 1788430000000,
            }) + "\n", encoding="utf-8")

            with mock.patch("agent_backends.agy.agy_home", return_value=Path(tmp)):
                pane_obj = RuntimePane(
                    id="p1", runtime="herdr", runtime_session="s", native_pane_id="p1",
                    workspace_id="w", tab_id="t", cwd="/tmp/work",
                    command="agy", backend="agy", capabilities=("read",),
                    agent_session_kind="id", agent_session_value="sess-123",
                )
                session = agy_backend.resolve_session(pane_obj)
                self.assertIsNotNone(session)
                self.assertEqual(session.session_id, "sess-123")

                data = agy_backend.read_transcript(session, limit=10)
                self.assertEqual(len(data["messages"]), 3)  # user text, thinking, assistant text
                self.assertEqual(data["messages"][0]["text"], "你好 Gemini")
                self.assertEqual(data["messages"][1]["kind"], "thinking")
                self.assertEqual(data["messages"][2]["text"], "你好！我是 Gemini。")

                hud = agy_backend.read_hud(session)
                self.assertEqual(hud["model"], "Gemini 3.8 Flash")

                resume = agy_backend.build_resume_command("sess-123")
                self.assertIn("sess-123", resume)

                with mock.patch("agent_backends.agy.agy_home", return_value=Path(tmp)):
                    history = list_history_sessions("agy", "/tmp/work")
                    self.assertEqual(len(history), 1)
                    self.assertEqual(history[0]["session_id"], "sess-123")

    def test_agy_queue_completion_and_turn_boundaries(self):
        from services.queue_completion import (
            _completion_from_records,
            _prompt_hash,
            _turn_boundary_from_records,
            _turn_started_after_terminal,
        )

        prompt = "测试 Agy 队列完成"
        records = [
            {"step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE", "created_at": "2026-09-03T10:00:00Z", "content": f"<USER_REQUEST>\n{prompt}\n</USER_REQUEST>"},
            {"step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": "2026-09-03T10:00:05Z", "thinking": "", "content": "任务已完成", "tool_calls": []},
        ]
        outcome, evidence, anchor, *_rest = _completion_from_records(
            "agy", records, prompt_hash=_prompt_hash(prompt), completion_state={},
        )
        self.assertEqual((outcome, evidence), ("completed", "planner_done:1"))
        self.assertTrue(anchor.startswith("agy:0:"))
        self.assertEqual(_turn_boundary_from_records("agy", records)[:3], ("completed", "planner_done", False))
        self.assertFalse(_turn_started_after_terminal("agy", records, anchor))

    def test_agy_multiword_model_switch_error_message_empty_done_and_summaries_db(self):
        import sqlite3
        from agent_backends.agy import BACKEND as agy_backend, ensure_trusted_workspace
        from services.history_catalog import list_history_sessions
        from services.native_composer import native_composer_state
        from services.queue_completion import (
            _completion_from_records,
            _prompt_hash,
            _turn_boundary_from_records,
            read_session_activity,
        )
        from services.terminal_notices import screen_notice
        from runtime.herdr_runtime import HerdrRuntime

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            work_dir = root / "repo-a"
            work_dir.mkdir()
            logs_dir = root / "brain" / "sess-neon" / ".system_generated" / "logs"
            logs_dir.mkdir(parents=True, exist_ok=True)
            t_file = logs_dir / "transcript.jsonl"
            records = [
                {
                    "step_index": 0,
                    "source": "USER_EXPLICIT",
                    "type": "USER_INPUT",
                    "status": "DONE",
                    "created_at": "2026-12-04T10:00:00Z",
                    "content": "<USER_REQUEST>\n检查一下\n</USER_REQUEST>\nThe user changed setting `Model Selection` from Gemini 4 Carbon (Medium) to Gemini 4 Neon (High). No need to comment.",
                },
                {
                    "step_index": 1,
                    "source": "MODEL",
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "created_at": "2026-12-04T10:00:01Z",
                },
                {
                    "step_index": 2,
                    "source": "USER_EXPLICIT",
                    "type": "USER_INPUT",
                    "status": "DONE",
                    "created_at": "2026-12-04T10:01:00Z",
                    "content": "<USER_REQUEST>\n再试一次\n</USER_REQUEST>",
                },
                {
                    "step_index": 3,
                    "source": "SYSTEM",
                    "type": "ERROR_MESSAGE",
                    "status": "DONE",
                    "error": "API error: EOF",
                    "created_at": "2026-12-04T10:01:02Z",
                },
            ]
            t_file.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
            (root / "settings.json").write_text(json.dumps({"model": "Gemini 4 Neon (High)"}), encoding="utf-8")

            # Build conversation_summaries.db with parent + subagent child
            db = sqlite3.connect(root / "conversation_summaries.db")
            db.execute(
                "CREATE TABLE conversation_summaries ("
                "conversation_id text PRIMARY KEY, title text, preview text, "
                "workspace_uris text, last_modified_time text, parent_conversation_id text)"
            )
            db.execute(
                "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)",
                (
                    "sess-neon",
                    "Neon 迁移检查",
                    "检查一下",
                    json.dumps([f"file://{work_dir}"]),
                    "2026-12-04 14:10:00+00:00",
                    "",
                ),
            )
            db.execute(
                "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)",
                (
                    "sess-child",
                    "子代理",
                    "sub",
                    json.dumps([f"file://{work_dir}"]),
                    "2026-12-04 14:11:00+00:00",
                    "sess-neon",
                ),
            )
            db.commit()
            db.close()

            with mock.patch("agent_backends.agy.agy_home", return_value=root):
                pane_obj = RuntimePane(
                    id="p1", runtime="herdr", runtime_session="s", native_pane_id="p1",
                    workspace_id="w", tab_id="t", cwd=str(work_dir),
                    command="agy", backend="agy", capabilities=("read",),
                    agent_session_kind="id", agent_session_value="sess-neon",
                )
                session = agy_backend.resolve_session(pane_obj)
                self.assertIsNotNone(session)
                data = agy_backend.read_transcript(session, limit=20)
                self.assertEqual(data["state"]["model"], "Gemini 4 Neon (High)")
                self.assertEqual(data["state"]["status"], "blocked")
                self.assertTrue(any(m.get("kind") == "system_event" and "EOF" in m.get("text", "") for m in data["messages"]))

                activity = read_session_activity("agy", session)
                self.assertEqual(activity["status"], "blocked")
                self.assertIsNotNone(activity["error"])

                # Empty PLANNER_RESPONSE(DONE) still closes the turn cleanly
                empty_done = records[:2]
                out, ev, *_ = _completion_from_records("agy", empty_done, prompt_hash=_prompt_hash("检查一下"), completion_state={})
                self.assertEqual((out, ev), ("completed", "planner_done:1"))
                self.assertEqual(_turn_boundary_from_records("agy", empty_done)[:3], ("completed", "planner_done", False))

                # ERROR_MESSAGE marks queue item failed
                err_out, err_ev, *_ = _completion_from_records("agy", records[2:], prompt_hash=_prompt_hash("再试一次"), completion_state={})
                self.assertEqual(err_out, "failed")
                self.assertTrue(err_ev.startswith("error_message:3"))

                # DB history excludes child subagents and returns canonical title/mtime
                hist = list_history_sessions("agy", str(work_dir))
                self.assertEqual(len(hist), 1)
                self.assertEqual(hist[0]["session_id"], "sess-neon")
                self.assertEqual(hist[0]["title"], "Neon 迁移检查")
                self.assertGreater(hist[0]["mtime"], 0)

                # Auto-trust adds new workspace once without duplicating
                self.assertTrue(ensure_trusted_workspace(str(work_dir)))
                self.assertFalse(ensure_trusted_workspace(str(work_dir)))
                saved_settings = json.loads((root / "settings.json").read_text(encoding="utf-8"))
                self.assertIn(str(work_dir.resolve()), saved_settings["trustedWorkspaces"])

        # Native composer & overlay proofs for agy
        agy_empty = "────────────────────\n> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\n────────────────────\n? for shortcuts   auto · Gemini 4 Neon · high"
        agy_draft = "────────────────────\n> 检查线上状态\n────────────────────\n? for shortcuts   auto · Gemini 4 Neon · high"
        agy_model_overlay = "────────────────────\n>\n────────────────────\nSwitch Model\n> Gemini 4 Neon (current)\nKeyboard: ↑/↓ Navigate ←/→ Effort enter Select esc Go Back"
        agy_compact_overlay = "  Search:\n  ────────\n> Gemini 4 Neon (current)\nKeyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back"
        agy_trust = "Do you trust the contents of this project?\n> Yes, I trust this folder\n  No, exit"
        self.assertEqual(native_composer_state("agy", agy_empty), {"state": "empty", "text": ""})
        self.assertEqual(native_composer_state("agy", agy_draft), {"state": "draft", "text": "检查线上状态"})
        self.assertEqual(native_composer_state("agy", agy_model_overlay)["state"], "unknown")
        self.assertEqual(native_composer_state("agy", agy_compact_overlay)["state"], "unknown")
        self.assertEqual(native_composer_state("agy", agy_trust)["state"], "unknown")
        self.assertIsNotNone(screen_notice("agy", "Error: quota exceeded\n" + agy_empty, "idle", "p1"))
        self.assertEqual(HerdrRuntime._detect_backend("agy"), "agy")
        self.assertEqual(HerdrRuntime._detect_backend("agy-s"), "agy")

        # Prefer transcript_full.jsonl over truncated compact transcript.jsonl,
        # parse PLANNER_RESPONSE.model + Path tool arg + strip Created/Completed At,
        # and support YAML folded scalar descriptions in slash_commands + local usage reset.
        from agent_backends.slash_commands import read_command_file_meta
        from routers.usage import _format_agy_reset_time
        with tempfile.TemporaryDirectory() as tmp2:
            root2 = Path(tmp2)
            logs2 = root2 / "brain" / "sess-full" / ".system_generated" / "logs"
            logs2.mkdir(parents=True)
            (logs2 / "transcript.jsonl").write_text(
                json.dumps({"step_index": 0, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "head\n<truncated 5000 bytes>\ntail"}) + "\n",
                encoding="utf-8",
            )
            (logs2 / "transcript_full.jsonl").write_text(
                "\n".join([
                    json.dumps({"step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "<USER_REQUEST>\n\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe user has uploaded 2 image(s):\n- /tmp/a.jpg\n</ADDITIONAL_METADATA>"}),
                    json.dumps({"step_index": 1, "type": "PLANNER_RESPONSE", "status": "DONE", "model": "gemini-4-neon-high", "input_tokens": 20000, "cache_read_tokens": 100000, "tool_calls": [{"name": "read_file", "args": {"Path": "/tmp/demo.py"}}], "content": "第1点\n第2点完整内容\n第3点"}),
                    json.dumps({"step_index": 2, "type": "GENERIC", "status": "DONE", "content": "Created At: 2026-12-04T22:00:00+08:00\nCompleted At: 2026-12-04T22:00:01+08:00\nOK"}),
                ]) + "\n",
                encoding="utf-8",
            )
            skill_md = root2 / "SKILL.md"
            skill_md.write_text("---\nname: folded-demo\ndescription: >-\n  First folded line\n  second folded line\n---\nBody\n", encoding="utf-8")
            self.assertEqual(read_command_file_meta(skill_md)["description"], "First folded line second folded line")
            self.assertRegex(_format_agy_reset_time("2026-12-04T16:51:13Z"), r"^\d{2}/\d{2} \d{2}:\d{2}$")
            with mock.patch("agent_backends.agy.agy_home", return_value=root2):
                pane2 = RuntimePane(
                    id="p2", runtime="herdr", runtime_session="s", native_pane_id="p2",
                    workspace_id="w", tab_id="t", cwd=str(root2),
                    command="agy", backend="agy", capabilities=("read",),
                    agent_session_kind="id", agent_session_value="sess-full",
                )
                s2 = agy_backend.resolve_session(pane2)
                self.assertIsNotNone(s2)
                self.assertTrue(s2.chat_history.endswith("transcript_full.jsonl"))
                t2 = agy_backend.read_transcript(s2, limit=20)
                self.assertEqual(t2["state"]["model"], "Gemini 4 Neon (High)")
                self.assertEqual(t2["state"]["context_used"], 120000)
                hud2 = agy_backend.read_hud(s2)
                self.assertEqual(hud2["context_used"], 120000)
                texts = [m["text"] for m in t2["messages"]]
                self.assertTrue(any("[已上传 2 张图片]" in x for x in texts))
                self.assertTrue(any("第2点完整内容" in x for x in texts))
                self.assertTrue(any("read_file(/tmp/demo.py)" in x for x in texts))
                self.assertTrue(any(m["kind"] == "tool_result" and m["text"] == "OK" for m in t2["messages"]))
                cmds = [c["name"] for c in agy_backend.list_commands()]
                self.assertIn("/rewind", cmds)
                # Uploaded image extraction (safe .user_uploaded + Screenshot, blocks traversal)
                from agent_backends.agy import extract_user_images
                up_dir = root2 / "brain" / "sess-full" / ".user_uploaded"
                up_dir.mkdir(parents=True, exist_ok=True)
                img_file = up_dir / "shot_1.jpg"
                img_file.write_bytes(b"\xff\xd8\xff\xd9")
                sample_meta = (
                    "<USER_REQUEST>\n看下 /Users/dev/workspace/Screenshot/web_2.png\n</USER_REQUEST>\n"
                    "<ADDITIONAL_METADATA>\nThe user has uploaded 2 image(s):\n"
                    f"- {img_file}\n"
                    f"- {root2}/../etc/passwd.png\n"
                    "</ADDITIONAL_METADATA>"
                )
                imgs = extract_user_images(sample_meta, "sess-full")
                urls = [i["url"] for i in imgs]
                self.assertIn("/files-api/term/runtime/agy-media/sess-full/shot_1.jpg", urls)
                self.assertIn("/files-api/download?path=Screenshot%2Fweb_2.png", urls)
                self.assertEqual(len(urls), 2)

                # Live update_steps checklist & active_action while busy, cleared when done
                logs3 = root2 / "brain" / "sess-steps" / ".system_generated" / "logs"
                logs3.mkdir(parents=True)
                steps_path = logs3 / "transcript_full.jsonl"
                busy_rows = [
                    {"step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "<USER_REQUEST>\n修一下进度显示\n</USER_REQUEST>"},
                    {
                        "step_index": 1,
                        "type": "PLANNER_RESPONSE",
                        "status": "DONE",
                        "tool_calls": [
                            {
                                "name": "update_steps",
                                "args": {
                                    "steps": [
                                        {"status": "done", "title": "定位状态条"},
                                        {"status": "in_progress", "title": "提取实时步骤"},
                                        {"status": "pending", "title": "上线验证"},
                                    ]
                                },
                            },
                            {"name": "run_command", "args": {"CommandLine": "pytest"}},
                        ],
                    },
                    {"step_index": 2, "type": "GENERIC", "status": "DONE", "content": "Created At: 2026-12-05T14:00:00+08:00\nCompleted At: 2026-12-05T14:00:01+08:00\nOK"},
                ]
                steps_path.write_text("\n".join(json.dumps(r) for r in busy_rows) + "\n", encoding="utf-8")
                pane3 = RuntimePane(
                    id="p3", runtime="herdr", runtime_session="s", native_pane_id="p3",
                    workspace_id="w", tab_id="t", cwd=str(root2),
                    command="agy", backend="agy", capabilities=("read",),
                    agent_session_kind="id", agent_session_value="sess-steps",
                )
                s3 = agy_backend.resolve_session(pane3)
                self.assertIsNotNone(s3)
                t_busy = agy_backend.read_transcript(s3, limit=20)
                self.assertEqual(t_busy["state"]["status"], "working")
                self.assertEqual(t_busy["state"]["active_action"], "正在执行命令…")
                self.assertEqual(len(t_busy["state"]["steps"]), 3)
                self.assertEqual(t_busy["state"]["steps"][1], {"status": "in_progress", "title": "提取实时步骤"})
                # update_steps and its bare "OK" GENERIC response are not emitted as noisy chat rows
                self.assertFalse(any(m.get("tool") == "update_steps" for m in t_busy["messages"]))
                self.assertFalse(any(m.get("kind") == "tool_result" and m.get("text") == "OK" for m in t_busy["messages"]))

                done_rows = busy_rows + [
                    {"step_index": 3, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "已完成。"},
                ]
                steps_path.write_text("\n".join(json.dumps(r) for r in done_rows) + "\n", encoding="utf-8")
                t_done = agy_backend.read_transcript(s3, limit=20)
                self.assertEqual(t_done["state"]["status"], "idle")
                self.assertEqual(t_done["state"]["steps"], [])
                self.assertEqual(t_done["state"]["active_action"], "")

                # Long worktree file paths must not be truncated mid-filename
                from agent_backends.agy import _tool_label
                long_path = "/Users/dev/workspace/worktrees/remote-code-agy-20261204/file-server/services/terminal.py"
                self.assertEqual(_tool_label("read_file", {"Path": long_path}), f"read_file({long_path})")


if __name__ == "__main__":
    unittest.main(verbosity=2)
