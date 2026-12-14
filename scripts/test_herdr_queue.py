#!/usr/bin/env python3
"""Regression tests for the Herdr simple-queue scheduler."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import sys
import tempfile
import time
import unittest
from unittest import mock
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from services import herdr_queue, queue_completion, queue_dispatch_gate, queue_manual_fence
from services.pane_submission import pane_submission_lock, send_text_serialized
from storage.queue_store import QueueStore


class FakeTerminal:
    def __init__(self) -> None:
        self.status = "idle"
        self.sent: list[str] = []
        self.completed_turns = 0
        self.session_generation = 1
        self.tail_active = False
        self.durable_active: bool | None = False
        self.durable_evidence = "idle_turn"
        self.project_send_active = True

    async def pane(self, pane_id: str) -> dict:
        return {
            "id": pane_id,
            "backend": "codex",
            "status": self.status,
            "cwd": "/tmp/simple-queue-test",
            "runtime_session": "default",
            "workspace_id": "w1",
            "label": "codex",
            "completion_seq": self.completed_turns,
            "session_generation": self.session_generation,
            "tail_active": self.tail_active,
            "durable_active": self.durable_active,
            "durable_evidence": self.durable_evidence,
        }

    async def send(self, pane_id: str, text: str, submit: bool) -> dict:
        self.sent.append(text)
        if submit and self.project_send_active:
            self.durable_active = True
            self.durable_evidence = "active_turn"
        return {"ok": True, "pane_id": pane_id, "submitted": submit}

    async def send_idle(self, pane_id: str, text: str) -> dict:
        return await self.send(pane_id, text, True)

    def finish_turn(self) -> None:
        self.completed_turns += 1
        self.durable_active = False
        self.durable_evidence = "idle_turn"

    def start_turn(self) -> None:
        self.completed_turns += 1
        self.durable_active = True
        self.durable_evidence = "active_turn"

    def reset_session(self) -> None:
        self.session_generation += 1


class HerdrSimpleQueueTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.original_store = herdr_queue._store
        self.original_log_root = herdr_queue.FALLBACK_LOG_ROOT
        self.original_completion_cursor = herdr_queue._completion_cursor
        self.original_scan_completion = herdr_queue._scan_completion
        self.original_turn_boundary_cursor = queue_dispatch_gate._turn_boundary_cursor
        self.original_detect_active_turn = queue_dispatch_gate._detect_active_turn
        self.original_manual_detect = queue_manual_fence._detect_active_turn
        self.original_manual_scan = queue_manual_fence._scan_completion
        herdr_queue._store = QueueStore(Path(self.temp.name) / "queue.sqlite3")
        herdr_queue.FALLBACK_LOG_ROOT = Path(self.temp.name) / "logs"
        self.rollout_path = Path(self.temp.name) / "fake-rollout.jsonl"
        self.rollout_path.write_text("", encoding="utf-8")
        herdr_queue._completion_cursor = lambda pane: {
            "version": 1,
            "backend": "codex",
            "session_id": f"session-{int(pane.get('session_generation') or 1)}",
            "source": "history",
            "path": str(self.rollout_path),
            "offset": int(pane.get("completion_seq") or 0),
            "device": 1,
            "inode": int(pane.get("session_generation") or 1),
            "anchor": "",
        }
        queue_dispatch_gate._turn_boundary_cursor = lambda pane: {
            **herdr_queue._completion_cursor(pane),
            "boundary_active": True,
            "boundary_failure_hint": "",
        }

        def fake_scan(cursor_value, pane, *, allow_session_reset=False):
            previous = herdr_queue._decode_cursor(cursor_value)
            current = herdr_queue._completion_cursor(pane)
            if not previous:
                return "untracked", "missing_cursor", current
            if previous.get("session_id") != current.get("session_id"):
                if allow_session_reset:
                    return "completed", "session_reset", current
                return "needs_review", "session_changed", previous
            if int(current.get("offset") or 0) > int(previous.get("offset") or 0):
                current["anchor"] = f"turn-{current['offset']}"
                current["tail_active_after_completion"] = bool(pane.get("tail_active"))
                return "completed", "task_complete", current
            return "", "", previous

        herdr_queue._scan_completion = fake_scan

        def fake_detect_active_turn(pane):
            cursor = queue_dispatch_gate._turn_boundary_cursor(pane)
            return (
                pane.get("durable_active"),
                cursor,
                str(pane.get("durable_evidence") or ""),
            )

        queue_dispatch_gate._detect_active_turn = fake_detect_active_turn
        queue_manual_fence._detect_active_turn = lambda pane: (
            pane.get("durable_active"),
            {
                **herdr_queue._completion_cursor(pane),
                "active_turn_id": "preexisting-turn" if pane.get("durable_active") is True else "",
            },
            str(pane.get("durable_evidence") or ""),
        )

        def fake_manual_scan(cursor_value, pane):
            previous = herdr_queue._decode_cursor(cursor_value)
            current = {**previous, **herdr_queue._completion_cursor(pane)}
            if not previous:
                return "untracked", "missing_cursor", current
            if previous.get("session_id") != current.get("session_id"):
                return "needs_review", "session_changed", previous
            if int(current.get("offset") or 0) <= int(previous.get("offset") or 0):
                return "", "", previous
            if pane.get("durable_active") is True:
                current["anchor"] = f"turn-{current['offset']}"
                return "", "task_started", current
            current["anchor"] = str(previous.get("anchor") or f"turn-{current['offset']}")
            return "completed", "task_complete", current

        queue_manual_fence._scan_completion = fake_manual_scan
        self.addCleanup(setattr, herdr_queue, "_store", self.original_store)
        self.addCleanup(setattr, herdr_queue, "FALLBACK_LOG_ROOT", self.original_log_root)
        self.addCleanup(setattr, herdr_queue, "_completion_cursor", self.original_completion_cursor)
        self.addCleanup(setattr, herdr_queue, "_scan_completion", self.original_scan_completion)
        self.addCleanup(
            setattr,
            queue_dispatch_gate,
            "_turn_boundary_cursor",
            self.original_turn_boundary_cursor,
        )
        self.addCleanup(
            setattr,
            queue_dispatch_gate,
            "_detect_active_turn",
            self.original_detect_active_turn,
        )
        self.addCleanup(
            setattr,
            queue_manual_fence,
            "_detect_active_turn",
            self.original_manual_detect,
        )
        self.addCleanup(
            setattr,
            queue_manual_fence,
            "_scan_completion",
            self.original_manual_scan,
        )
        self.terminal = FakeTerminal()
        self.pane_id = "herdr:default:w1:p1"

    async def process(self, queue_id: str) -> None:
        with herdr_queue._store.connection() as conn:
            herdr_queue._init_db(conn)
            row = herdr_queue._row(conn, queue_id)
        self.assertIsNotNone(row)
        await herdr_queue._process_queue(self.terminal, row)

    async def test_definitive_pre_send_busy_rejection_keeps_task_waiting(self) -> None:
        from core.errors import CapabilityUnavailableError
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id, "items": ["retry only when never sent"], "mode": "simple", "start": True,
        })
        async def reject(*args):
            raise CapabilityUnavailableError("not sent", code="queue_agent_not_idle")
        with mock.patch.object(self.terminal, "send_idle", side_effect=reject):
            await self.process(created["queue"]["id"])
        with herdr_queue._store.connection() as conn:
            item = herdr_queue._items(conn, created["queue"]["id"])[0]
            self.assertEqual(item["status"], "waiting")
        self.assertEqual(self.terminal.sent, [])
        await self.process(created["queue"]["id"])
        self.assertEqual(self.terminal.sent, ["retry only when never sent"])

    async def test_terminal_only_failure_prevents_queue_advancing(self) -> None:
        created=await herdr_queue.create_or_append(self.terminal, {"pane_id":self.pane_id,"items":["first","second"],"mode":"simple","start":True})
        qid=created["queue"]["id"]
        await self.process(qid)
        self.terminal.finish_turn()
        async def read(*args,**kwargs):
            return {"text":"⚠ Rate limit exceeded\n\x1b[2m› Ask Codex to do anything\x1b[0m\n gpt-6-astra · /tmp"}
        self.terminal.read=read
        await self.process(qid)
        result=herdr_queue.get_queue(self.pane_id)["queue"]
        self.assertEqual(result["status"],"paused")
        self.assertEqual(result["items"][0]["status"],"needs_review")
        self.assertEqual(self.terminal.sent,["first"])

    async def test_nested_codex_failure_pauses_queue_before_second_task(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id, "items": ["first", "second"], "mode": "simple", "start": True,
        })
        qid = created["queue"]["id"]
        await self.process(qid)
        self.assertEqual(self.terminal.sent, ["first"])
        self.terminal.finish_turn()
        def scan(cursor, pane, **kwargs):
            records=[{"type":"event_msg","payload":{"type":"task_complete","turn_id":"t1","error":{"message":"Selected model is at capacity.","codex_error_info":"server_overloaded"}}}]
            outcome, evidence, *_ = queue_completion._completion_from_records("codex", records, anchor="t1")
            return outcome, evidence, {**herdr_queue._decode_cursor(cursor), "anchor":"t1"}
        with mock.patch.object(herdr_queue, "_scan_completion", side_effect=scan):
            await self.process(qid)
        result = herdr_queue.get_queue(self.pane_id)["queue"]
        self.assertEqual(result["status"], "paused")
        self.assertEqual([i["status"] for i in result["items"]], ["failed", "waiting"])
        self.assertIn("model_capacity", result["items"][0]["last_error"])
        self.assertEqual(self.terminal.sent, ["first"])

    async def test_native_draft_conflict_pauses_without_uncertain_delivery(self) -> None:
        from core.errors import CapabilityUnavailableError
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id, "items": ["preserved task"], "mode": "simple", "start": True,
        })
        async def reject(*args):
            raise CapabilityUnavailableError("native draft; not sent", code="herdr_prompt_composer_conflict")
        with mock.patch.object(self.terminal, "send_idle", side_effect=reject):
            await self.process(created["queue"]["id"])
        with herdr_queue._store.connection() as conn:
            item = herdr_queue._items(conn, created["queue"]["id"])[0]
            queue = herdr_queue._row(conn, created["queue"]["id"])
            self.assertEqual(item["status"], "waiting")
            self.assertEqual(queue["status"], "paused")
            self.assertIn("not sent", item["last_error"])
            self.assertIsNone(item["sent_at"])
        self.assertEqual(self.terminal.sent, [])

    async def test_pid_only_fresh_cli_can_start_but_unreadable_exact_session_cannot(self) -> None:
        empty = {"backend": "grok", "path": "", "session_id": "", "device": 0, "inode": 0}
        pane = {"status": "idle", "agent_process_id": "123", "agent_session_kind": "process", "agent_session_value": "123"}
        with mock.patch.object(queue_dispatch_gate, "_detect_active_turn", return_value=(None, empty, "session_unavailable")):
            self.assertEqual(queue_dispatch_gate.initial_dispatch_gate(pane)[::2], (False, "fresh_session"))
            self.assertTrue(queue_dispatch_gate.initial_dispatch_gate({**pane, "status": "working"})[0])
            self.assertTrue(queue_dispatch_gate.initial_dispatch_gate({**pane, "agent_session_kind": "id", "agent_session_value": "existing-session"})[0])

    async def test_first_task_waits_for_preexisting_turn_completion_across_idle_flap(self) -> None:
        self.terminal.status = "working"
        self.terminal.durable_active = True
        self.terminal.durable_evidence = "active_turn"
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["must wait for the current turn"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]

        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, [])

        # Herdr can briefly project idle while Codex is still inside the same
        # turn (for example around compaction/tool boundaries).  A status flap
        # is not durable proof that the pre-existing task completed.
        self.terminal.status = "idle"
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, [])

        self.terminal.finish_turn()
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertEqual(self.terminal.sent[0], "must wait for the current turn")

    async def test_idle_projection_cannot_override_a_durable_active_turn(self) -> None:
        self.terminal.status = "idle"
        self.terminal.durable_active = True
        self.terminal.durable_evidence = "active_turn"
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["same shape as the production false-idle incident"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]

        self.assertTrue(created["queue"]["waiting_for_current_turn"])
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, [])
        self.terminal.finish_turn()
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_preexisting_turn_gate_survives_scheduler_store_reopen(self) -> None:
        self.terminal.status = "working"
        self.terminal.durable_active = True
        self.terminal.durable_evidence = "active_turn"
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["persisted gate"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        self.assertTrue(created["queue"]["waiting_for_current_turn"])

        herdr_queue._store = QueueStore(Path(self.temp.name) / "queue.sqlite3")
        self.terminal.status = "idle"
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, [])

        self.terminal.finish_turn()
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_append_never_moves_an_existing_dispatch_fence(self) -> None:
        self.terminal.status = "idle"
        self.terminal.durable_active = True
        self.terminal.durable_evidence = "active_turn"
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["first queued item"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            original_cursor = str(herdr_queue._row(conn, queue_id)["dispatch_cursor"])

        # The old turn ended between scheduler ticks.  Appending must preserve
        # the original fence instead of rebasing it to the later file offset.
        self.terminal.finish_turn()
        self.terminal.status = "working"
        await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["second queued item"],
            "mode": "simple",
            "start": True,
        })
        with herdr_queue._store.connection() as conn:
            self.assertEqual(
                str(herdr_queue._row(conn, queue_id)["dispatch_cursor"]),
                original_cursor,
            )

        self.terminal.status = "idle"
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_unknown_durable_evidence_blocks_and_exposes_the_real_status(self) -> None:
        self.terminal.status = "working"
        self.terminal.durable_active = None
        self.terminal.durable_evidence = "source_unavailable"
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["never guess"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            row = herdr_queue._row(conn, queue_id)
            cursor = herdr_queue._decode_cursor(str(row["dispatch_cursor"] or ""))
            cursor["evidence_missing_since"] = __import__("time").time() - 31
            conn.execute(
                "UPDATE queues SET dispatch_cursor=? WHERE id=?",
                (__import__("json").dumps(cursor), queue_id),
            )

        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "infrastructure_blocked")
        self.assertEqual(queue["progress"]["phase"], "infrastructure_blocked")
        self.assertFalse(queue["waiting_for_current_turn"])
        self.assertEqual(self.terminal.sent, [])

    async def test_scheduler_retries_a_blocked_waiting_queue_after_evidence_recovers(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["dispatch exactly once after recovery"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                "UPDATE queues SET status='infrastructure_blocked' WHERE id=?",
                (queue_id,),
            )

        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertIn("dispatch exactly once after recovery", self.terminal.sent[0])

        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_scheduler_leaves_a_confirmed_unsubmitted_block_stopped(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["must remain stopped"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queues
                SET status='infrastructure_blocked',
                    dispatch_reason='manual_submission_unconfirmed'
                WHERE id=?
                """,
                (queue_id,),
            )

        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(self.terminal.sent, [])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "infrastructure_blocked")

    async def test_scheduler_recovers_stale_unconfirmed_manual_fence_after_idle(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["dispatch after stale manual fence"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            cursor = {
                **herdr_queue._completion_cursor(await self.terminal.pane(self.pane_id)),
                "prompt_hash": queue_completion._prompt_hash("web transport text"),
                "accept_any_prompt": False,
                "activity_seen": False,
                "submission_seen": False,
                "terminal_seen": False,
            }
            conn.execute(
                """
                INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    self.pane_id,
                    json.dumps(cursor),
                    "2000-01-01T00:00:00Z",
                    "2000-01-01T00:00:00Z",
                ),
            )
            conn.execute(
                """
                UPDATE queues
                SET status='infrastructure_blocked',
                    dispatch_reason='manual_submission_unconfirmed'
                WHERE id=?
                """,
                (queue_id,),
            )

        await herdr_queue.scheduler_tick(self.terminal)

        self.assertEqual(len(self.terminal.sent), 1)
        self.assertIn("dispatch after stale manual fence", self.terminal.sent[0])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "running")
        with herdr_queue._store.connection() as conn:
            self.assertFalse(queue_manual_fence.exists(conn, self.pane_id))

    async def test_stale_observed_fence_cleanup_preserves_fresh_active_turn_gate(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["dispatch only after the fresh active turn"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            cursor = {
                **herdr_queue._completion_cursor(await self.terminal.pane(self.pane_id)),
                "prompt_hash": queue_completion._prompt_hash("old observed prompt"),
                "accept_any_prompt": True,
                "activity_seen": True,
                "submission_seen": True,
                "terminal_seen": False,
            }
            conn.execute(
                """
                INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    self.pane_id,
                    json.dumps(cursor),
                    "2000-01-01T00:00:00Z",
                    "2000-01-01T00:00:00Z",
                ),
            )

        promoted_during_scan = False

        def promote_durable_turn_during_scan(cursor_value, pane_value):
            nonlocal promoted_during_scan
            if not promoted_during_scan:
                promoted_during_scan = True
                self.terminal.durable_active = True
                self.terminal.durable_evidence = "active_turn"
                pane_value["durable_active"] = True
                pane_value["durable_evidence"] = "active_turn"
            return (
                "",
                "task_started",
                queue_completion._decode_cursor(cursor_value),
            )

        queue_manual_fence._scan_completion = promote_durable_turn_during_scan
        self.terminal.status = "idle"
        await herdr_queue.scheduler_tick(self.terminal)

        self.assertEqual(self.terminal.sent, [])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertTrue(queue["waiting_for_current_turn"])
        self.assertEqual(queue["dispatch_reason"], "active_turn")
        with herdr_queue._store.connection() as conn:
            self.assertFalse(queue_manual_fence.exists(conn, self.pane_id))

        self.terminal.durable_active = False
        self.terminal.durable_evidence = "idle_turn"
        await herdr_queue.scheduler_tick(self.terminal)

        self.assertEqual(len(self.terminal.sent), 1)
        self.assertIn("dispatch only after the fresh active turn", self.terminal.sent[0])

    async def test_stale_fence_cleanup_rechecks_session_identity_before_dispatch(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["never cross a session rotation"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        pane = await self.terminal.pane(self.pane_id)
        cursor = {
            **herdr_queue._completion_cursor(pane),
            "prompt_hash": queue_completion._prompt_hash("old observed prompt"),
            "accept_any_prompt": True,
            "activity_seen": True,
            "submission_seen": True,
            "terminal_seen": False,
        }
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    self.pane_id,
                    json.dumps(cursor),
                    "2000-01-01T00:00:00Z",
                    "2000-01-01T00:00:00Z",
                ),
            )
            conn.execute(
                """
                UPDATE queues
                SET dispatch_cursor=?, dispatch_waiting=1,
                    dispatch_reason='manual_submission_pending'
                WHERE id=?
                """,
                (json.dumps(queue_dispatch_gate._turn_boundary_cursor(pane)), queue_id),
            )

        rotated_during_scan = False

        def rotate_session_during_scan(cursor_value, _pane):
            nonlocal rotated_during_scan
            rotated_during_scan = True
            return (
                "",
                "task_started",
                queue_completion._decode_cursor(cursor_value),
            )

        queue_manual_fence._scan_completion = rotate_session_during_scan

        def live_session_detection(pane_value):
            current = queue_dispatch_gate._turn_boundary_cursor(pane_value)
            if rotated_during_scan:
                current["session_id"] = "session-2"
                current["inode"] = 2
            return False, current, "idle_turn"

        queue_dispatch_gate._detect_active_turn = live_session_detection
        await herdr_queue.scheduler_tick(self.terminal)

        self.assertEqual(self.terminal.sent, [])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "infrastructure_blocked")
        self.assertEqual(queue["dispatch_reason"], "session_changed")

    async def test_item_dispatch_rechecks_live_pane_immediately_before_send(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["must not cross a last-moment session rotation"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        original_pane = self.terminal.pane
        pane_calls = 0
        revalidation_started = asyncio.Event()
        release_revalidation = asyncio.Event()

        async def rotating_pane(pane_id: str) -> dict:
            nonlocal pane_calls
            pane_calls += 1
            pane = await original_pane(pane_id)
            if pane_calls >= 2:
                revalidation_started.set()
                await release_revalidation.wait()
                pane.update({
                    "status": "working",
                    "session_generation": 2,
                    "durable_active": True,
                    "durable_evidence": "active_turn",
                })
            return pane

        self.terminal.pane = rotating_pane
        process_task = asyncio.create_task(self.process(queue_id))
        await asyncio.wait_for(revalidation_started.wait(), timeout=1)
        try:
            during_revalidation = herdr_queue.get_queue_by_id(queue_id)["queue"]
            self.assertEqual(
                during_revalidation["items"][0]["status"],
                "waiting",
            )
        finally:
            release_revalidation.set()
        await process_task

        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertGreaterEqual(pane_calls, 2)
        self.assertEqual(self.terminal.sent, [])
        self.assertEqual(queue["items"][0]["status"], "waiting")
        self.assertEqual(queue["status"], "infrastructure_blocked")
        self.assertEqual(queue["dispatch_reason"], "session_changed")

    async def test_sending_item_rejects_status_mutation_during_transport(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["send exactly once while transport is pending"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        item_id = created["queue"]["items"][0]["id"]
        original_send = self.terminal.send
        transport_accepted = asyncio.Event()
        release_response = asyncio.Event()

        async def blocked_send(pane_id: str, text: str, submit: bool) -> dict:
            result = await original_send(pane_id, text, submit)
            transport_accepted.set()
            await release_response.wait()
            return result

        self.terminal.send = blocked_send
        process_task = asyncio.create_task(self.process(queue_id))
        await asyncio.wait_for(transport_accepted.wait(), timeout=1)
        try:
            during_send = herdr_queue.get_queue_by_id(queue_id)["queue"]
            self.assertEqual(during_send["items"][0]["status"], "sending")
            with self.assertRaises(Exception) as raised:
                herdr_queue.update_item(
                    queue_id,
                    item_id,
                    {"status": "waiting"},
                )
            self.assertEqual(getattr(raised.exception, "status_code", None), 409)
        finally:
            release_response.set()
        await process_task

        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["items"][0]["status"], "running")
        self.assertEqual(len(self.terminal.sent), 1)
        self.terminal.finish_turn()
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_completed_item_cannot_be_reopened_before_next_dispatch(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["task one exactly once", "task two exactly once"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        first_item_id = created["queue"]["items"][0]["id"]
        await self.process(queue_id)
        self.terminal.finish_turn()
        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(
            [item["status"] for item in queue["items"]],
            ["completed", "running"],
        )
        self.assertEqual(len(self.terminal.sent), 2)

        with self.assertRaises(Exception) as raised:
            herdr_queue.update_item(
                queue_id,
                first_item_id,
                {"status": "waiting"},
            )
        self.assertEqual(getattr(raised.exception, "status_code", None), 409)

        self.terminal.finish_turn()
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, ["task one exactly once", "task two exactly once"])
        self.assertEqual(herdr_queue.get_queue_by_id(queue_id)["queue"]["status"], "finished")

    async def test_post_send_state_conflict_pauses_without_replay(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["never replay after an accepted transport"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        item_id = created["queue"]["items"][0]["id"]
        original_send = self.terminal.send
        transport_accepted = asyncio.Event()
        release_response = asyncio.Event()

        async def blocked_send(pane_id: str, text: str, submit: bool) -> dict:
            result = await original_send(pane_id, text, submit)
            transport_accepted.set()
            await release_response.wait()
            return result

        self.terminal.send = blocked_send
        process_task = asyncio.create_task(self.process(queue_id))
        await asyncio.wait_for(transport_accepted.wait(), timeout=1)
        try:
            with herdr_queue._store.connection() as conn:
                self.assertEqual(
                    conn.execute(
                        "SELECT status FROM queue_items WHERE id=?",
                        (item_id,),
                    ).fetchone()["status"],
                    "sending",
                )
                # Model an old writer that bypasses the HTTP status guard.
                conn.execute(
                    "UPDATE queue_items SET status='waiting' WHERE id=?",
                    (item_id,),
                )
        finally:
            release_response.set()
        await process_task

        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertEqual(queue["items"][0]["status"], "needs_review")
        self.assertEqual(queue["status"], "paused")
        events = herdr_queue.get_events(queue_id, 30)["events"]
        self.assertFalse(any(event["type"] == "item_sent" for event in events))
        self.assertTrue(any(
            event["type"] == "item_needs_review"
            and event["payload"].get("reason") == "post_send_state_conflict"
            for event in events
        ))
        self.terminal.finish_turn()
        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_armed_queue_waits_when_current_session_identity_disappears(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["never treat a known session as brand new"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        pane = await self.terminal.pane(self.pane_id)
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queues
                SET dispatch_cursor=?, dispatch_waiting=1,
                    dispatch_reason='active_turn'
                WHERE id=?
                """,
                (json.dumps(queue_dispatch_gate._turn_boundary_cursor(pane)), queue_id),
            )

        queue_dispatch_gate._detect_active_turn = lambda _pane: (
            None,
            {
                "version": 1,
                "backend": "codex",
                "session_id": "",
                "source": "",
                "path": "",
                "offset": 0,
                "device": 0,
                "inode": 0,
                "anchor": "",
            },
            "session_unavailable",
        )

        await herdr_queue.scheduler_tick(self.terminal)

        self.assertEqual(self.terminal.sent, [])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertTrue(queue["waiting_for_current_turn"])
        self.assertEqual(queue["dispatch_reason"], "active_turn")
        with herdr_queue._store.connection() as conn:
            row = conn.execute("SELECT dispatch_cursor FROM queues WHERE id=?", (queue_id,)).fetchone()
            tracked = json.loads(row["dispatch_cursor"])
            tracked["evidence_missing_since"] = time.time() - 31
            conn.execute(
                "UPDATE queues SET dispatch_cursor=? WHERE id=?",
                (json.dumps(tracked), queue_id),
            )

        await herdr_queue.scheduler_tick(self.terminal)

        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "infrastructure_blocked")
        self.assertEqual(queue["dispatch_reason"], "session_unavailable")
        self.assertEqual(self.terminal.sent, [])

    async def test_scheduler_recovers_block_caused_by_legacy_model_picker_fence(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["dispatch after picker fence migration"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            cursor = {
                **herdr_queue._completion_cursor(await self.terminal.pane(self.pane_id)),
                "prompt_hash": queue_completion._prompt_hash("/models"),
                "activity_seen": False,
                "submission_seen": False,
                "terminal_seen": False,
            }
            conn.execute(
                """
                INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    self.pane_id,
                    json.dumps(cursor),
                    herdr_queue._now(),
                    herdr_queue._now(),
                ),
            )
            conn.execute(
                """
                UPDATE queues
                SET status='infrastructure_blocked',
                    dispatch_reason='source_truncated'
                WHERE id=?
                """,
                (queue_id,),
            )

        await herdr_queue.scheduler_tick(self.terminal)

        self.assertEqual(len(self.terminal.sent), 1)
        self.assertIn("dispatch after picker fence migration", self.terminal.sent[0])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "running")

    async def test_metadata_only_new_session_dispatches_after_stable_idle_confirmation(self) -> None:
        self.terminal.status = "idle"
        self.terminal.durable_active = None
        self.terminal.durable_evidence = "no_turn_evidence"
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["first task in a new session"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        self.assertTrue(created["queue"]["waiting_for_current_turn"])
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, [])
        with herdr_queue._store.connection() as conn:
            row = herdr_queue._row(conn, queue_id)
            cursor = herdr_queue._decode_cursor(str(row["dispatch_cursor"] or ""))
            cursor["evidence_missing_since"] = __import__("time").time() - 3
            conn.execute(
                "UPDATE queues SET dispatch_cursor=? WHERE id=?",
                (json.dumps(cursor), queue_id),
            )
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_durable_idle_with_unknown_status_waits_for_idle_confirmation(self) -> None:
        self.terminal.status = "unknown"
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["do not guess"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]

        self.terminal.status = "idle"
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_durable_idle_with_working_status_waits_for_idle_confirmation(self) -> None:
        self.terminal.status = "working"
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["wait for status"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, [])
        self.terminal.status = "idle"
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_durable_idle_and_idle_status_dispatch_immediately(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["ready now"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        self.assertFalse(created["queue"]["waiting_for_current_turn"])
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_manual_and_queue_writes_share_the_same_pane_mutex(self) -> None:
        lock = pane_submission_lock(self.pane_id)
        await lock.acquire()
        try:
            send_task = asyncio.create_task(
                send_text_serialized(self.terminal, self.pane_id, "manual", True)
            )
            await asyncio.sleep(0)
            self.assertFalse(send_task.done())
        finally:
            lock.release()
        await send_task
        self.assertEqual(self.terminal.sent, ["manual"])

    async def test_manual_submit_fence_closes_the_ack_to_evidence_window(self) -> None:
        self.terminal.project_send_active = False
        await send_text_serialized(
            self.terminal,
            self.pane_id,
            "manual task",
            True,
            before_submit=lambda pane: herdr_queue.arm_manual_submission_fence(
                self.pane_id,
                pane,
                "manual task",
            ),
        )
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["queued task must wait"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        self.assertTrue(created["queue"]["waiting_for_current_turn"])

        # Both the queue gate and pre-send fence survive an API restart.
        herdr_queue._store = QueueStore(Path(self.temp.name) / "queue.sqlite3")

        # Transport has acknowledged the manual prompt, but Herdr and the
        # rollout still project the previous idle state.
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, ["manual task"])

        self.terminal.status = "working"
        self.terminal.start_turn()
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, ["manual task"])
        self.terminal.status = "idle"
        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, ["manual task"])

        self.terminal.finish_turn()
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 2)
        self.assertEqual(self.terminal.sent[1], "queued task must wait")

    async def test_matching_codex_steer_completion_dispatches_queue_next_tick(self) -> None:
        self.terminal.status = "working"
        self.terminal.durable_active = True
        self.terminal.durable_evidence = "active_turn"

        queue_manual_fence._detect_active_turn = lambda _pane: (
            True,
            {
                "version": 1,
                "backend": "codex",
                "session_id": "session-1",
                "source": "history",
                "path": str(self.rollout_path),
                "offset": self.rollout_path.stat().st_size,
                "device": self.rollout_path.stat().st_dev,
                "inode": self.rollout_path.stat().st_ino,
                "anchor": "",
                "active_turn_id": "preexisting-turn",
            },
            "active_turn",
        )
        queue_manual_fence._scan_completion = queue_completion._scan_completion
        herdr_queue.arm_manual_submission_fence(
            self.pane_id,
            await self.terminal.pane(self.pane_id),
            "manual steer",
        )
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["queued after steer"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        self.assertTrue(created["queue"]["waiting_for_current_turn"])

        with self.rollout_path.open("a", encoding="utf-8") as handle:
            handle.writelines(
                json.dumps(record) + "\n"
                for record in [
                    {
                        "type": "event_msg",
                        "payload": {
                            "type": "user_message",
                            "message": "manual steer",
                        },
                    },
                    {
                        "type": "event_msg",
                        "payload": {
                            "type": "task_complete",
                            "turn_id": "preexisting-turn",
                        },
                    },
                ]
            )
        self.terminal.status = "idle"
        self.terminal.finish_turn()

        await self.process(queue_id)

        self.assertEqual(len(self.terminal.sent), 1)
        self.assertEqual(self.terminal.sent[0], "queued after steer")
        self.assertIn("queued after steer", self.terminal.sent[0])

    async def test_scheduler_recovers_stale_manual_fences_from_old_sessions(self) -> None:
        herdr_queue.arm_manual_submission_fence(
            self.pane_id,
            await self.terminal.pane(self.pane_id),
            "old session task one",
        )
        self.terminal.reset_session()
        herdr_queue.arm_manual_submission_fence(
            self.pane_id,
            await self.terminal.pane(self.pane_id),
            "old session task two",
        )
        self.terminal.reset_session()

        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["dispatch after stale fences retire"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]

        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertIn("dispatch after stale fences retire", self.terminal.sent[0])
        with herdr_queue._store.connection() as conn:
            self.assertFalse(queue_manual_fence.exists(conn, self.pane_id))

        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_stale_other_backend_fences_do_not_block_simple_queue(self) -> None:
        """Production incident: pane kept old codex fences after switching to grok.

        advance() treated backend_changed as fatal and permanently stuck the
        simple queue at infrastructure_blocked with a waiting item unsent.
        """
        original_completion = herdr_queue._completion_cursor
        original_turn = queue_dispatch_gate._turn_boundary_cursor
        original_manual_scan = queue_manual_fence._scan_completion

        def grok_cursor(pane):
            return {
                "version": 1,
                "backend": "grok",
                "session_id": f"grok-session-{int(pane.get('session_generation') or 1)}",
                "source": "updates",
                "path": str(self.rollout_path),
                "offset": int(pane.get("completion_seq") or 0),
                "device": 1,
                "inode": int(pane.get("session_generation") or 1),
                "anchor": "",
            }

        herdr_queue._completion_cursor = grok_cursor
        queue_dispatch_gate._turn_boundary_cursor = lambda pane: {
            **grok_cursor(pane),
            "boundary_active": True,
            "boundary_failure_hint": "",
        }
        queue_manual_fence._scan_completion = queue_completion._scan_completion
        self.addCleanup(
            setattr, herdr_queue, "_completion_cursor", original_completion
        )
        self.addCleanup(
            setattr, queue_dispatch_gate, "_turn_boundary_cursor", original_turn
        )
        self.addCleanup(
            setattr, queue_manual_fence, "_scan_completion", original_manual_scan
        )

        # Orphan fence from a previous codex Agent on the same pane.
        stale = {
            "version": 1,
            "backend": "codex",
            "session_id": "old-codex-session",
            "source": "history",
            "path": str(self.rollout_path),
            "offset": 0,
            "device": 1,
            "inode": 99,
            "anchor": "",
            "boundary_active": True,
            "prompt_hash": "stale-codex-fence",
            "accept_any_prompt": True,
        }
        with herdr_queue._store.connection() as conn:
            queue_manual_fence.init_table(conn)
            conn.execute(
                """
                INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    self.pane_id,
                    json.dumps(stale, ensure_ascii=False, separators=(",", ":")),
                    "2000-01-01T00:00:00Z",
                    "2000-01-01T00:00:00Z",
                ),
            )

        original_pane = self.terminal.pane

        async def grok_pane(pane_id: str) -> dict:
            pane = await original_pane(pane_id)
            pane["backend"] = "grok"
            pane["label"] = "grok"
            return pane

        self.terminal.pane = grok_pane
        self.terminal.status = "idle"

        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["must dispatch after foreign-backend fences retire"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]

        # First tick may only recover from a prior block / retire fences.
        await herdr_queue.scheduler_tick(self.terminal)
        await herdr_queue.scheduler_tick(self.terminal)

        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertNotEqual(queue["status"], "infrastructure_blocked")
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertIn("must dispatch after foreign-backend fences retire", self.terminal.sent[0])
        with herdr_queue._store.connection() as conn:
            self.assertFalse(queue_manual_fence.exists(conn, self.pane_id))

    async def test_scheduler_recovers_infrastructure_block_from_backend_changed(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["resume after backend_changed block"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queues
                SET status='infrastructure_blocked',
                    dispatch_cursor='', dispatch_waiting=0,
                    dispatch_reason='backend_changed'
                WHERE id=?
                """,
                (queue_id,),
            )

        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertIn("resume after backend_changed block", self.terminal.sent[0])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["items"][0]["status"], "running")

    async def test_queue_owned_session_change_with_unrelated_fence_stays_blocked(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["must not follow a different queue session"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queues
                SET status='infrastructure_blocked',
                    dispatch_cursor='', dispatch_waiting=0,
                    dispatch_reason='session_changed'
                WHERE id=?
                """,
                (queue_id,),
            )

        herdr_queue.arm_manual_submission_fence(
            self.pane_id,
            await self.terminal.pane(self.pane_id),
            "unrelated newer manual task",
        )
        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(self.terminal.sent, [])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "infrastructure_blocked")
        appended = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["still must not follow"],
            "mode": "simple",
            "start": True,
        })
        self.assertEqual(len(appended["queue"]["items"]), 2)
        self.assertTrue(appended["queue"]["can_append"])
        self.assertEqual(appended["queue"]["status"], "infrastructure_blocked")
        self.assertEqual(appended["queue"]["dispatch_reason"], "session_changed")
        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(self.terminal.sent, [])


    async def test_remount_block_recovers_only_after_identity_proof_and_still_respects_busy_turn(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id, "items": ["one", "two"], "mode": "simple", "start": False,
        })
        qid = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute("UPDATE queues SET status='infrastructure_blocked', dispatch_reason='session_file_replaced' WHERE id=?", (qid,))
        with mock.patch.object(herdr_queue, '_has_remounted_fence', return_value=False):
            await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(herdr_queue.get_queue_by_id(qid)["queue"]["status"], "infrastructure_blocked")
        self.terminal.start_turn();self.terminal.status = "working"
        with mock.patch.object(herdr_queue, '_has_remounted_fence', return_value=True):
            await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(self.terminal.sent, [])
        self.terminal.finish_turn();self.terminal.status = "idle"
        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(self.terminal.sent, ["one"])
        self.terminal.finish_turn();self.terminal.status = "idle"
        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(self.terminal.sent, ["one", "two"])

    async def test_stale_working_status_after_completion_does_not_deadlock_next_item(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["task one", "task two"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)

        self.terminal.finish_turn()
        self.terminal.status = "working"
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertTrue(herdr_queue.get_queue_by_id(queue_id)["queue"]["waiting_for_current_turn"])
        self.terminal.status = "idle"
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 2)

    async def test_waits_for_durable_turn_completion_and_finishes_without_extra_prompt(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["完成任务一", "完成任务二"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]

        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertEqual(self.terminal.sent[0], "完成任务一")
        # A task may finish entirely between 2-second pane-status polls. Idle
        # alone must never advance the queue; its persisted turn event does.
        await self.process(queue_id)
        stalled = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual([item["status"] for item in stalled["items"]], ["running", "waiting"])
        self.assertEqual(len(self.terminal.sent), 1)

        self.terminal.finish_turn()
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 2)
        self.assertEqual(self.terminal.sent[1], "完成任务二")
        self.assertNotIn("简单队列汇总", "\n".join(self.terminal.sent))
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 2, "second task must also prove its turn completed")
        self.terminal.finish_turn()
        await self.process(queue_id)

        self.assertEqual(self.terminal.sent, ["完成任务一", "完成任务二"])
        finished = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(finished["status"], "finished")
        self.assertEqual([item["status"] for item in finished["items"]], ["completed", "completed"])
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 2)

    async def test_reorder_waiting_tasks_and_reject_stale_order(self):
        from fastapi import HTTPException
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id, "items": ["one", "two", "three"], "start": True,
        })
        qid = created["queue"]["id"]
        ids = [item["id"] for item in created["queue"]["items"]]
        herdr_queue.reorder_items(qid, {"item_ids": [ids[2], ids[0], ids[1]], "expected_order": ids})
        with self.assertRaises(HTTPException) as raised:
            herdr_queue.reorder_items(qid, {"item_ids": ids, "expected_order": ids})
        self.assertEqual(raised.exception.status_code, 409)
        await self.process(qid)
        self.assertEqual(self.terminal.sent, ["three"])
        with self.assertRaises(HTTPException):
            herdr_queue.reorder_items(qid, {"item_ids": ids, "expected_order": [ids[2], ids[0], ids[1]]})
        herdr_queue.reorder_items(qid, {"item_ids": [ids[1],ids[0]], "expected_order": [ids[0],ids[1]]})
        self.terminal.finish_turn()
        await self.process(qid)
        self.assertEqual(self.terminal.sent, ["three", "two"])
        self.terminal.finish_turn()
        await self.process(qid)
        self.assertEqual(self.terminal.sent, ["three", "two", "one"])
        self.terminal.finish_turn()
        await self.process(qid)
        self.assertEqual(herdr_queue.get_queue_by_id(qid)["queue"]["status"], "finished")

    async def test_formal_rejected_for_all_primary_clis(self):
        from fastapi import HTTPException
        for backend in ("codex", "grok", "kimi", "opencode"):
            with self.assertRaises(HTTPException) as raised:
                herdr_queue._normalize_mode("formal", backend)
            self.assertEqual(raised.exception.status_code, 410)
            self.assertEqual(herdr_queue._normalize_mode("simple", backend), "simple")

    async def test_scheduler_does_not_starve_the_41st_pane(self):
        from unittest.mock import patch, AsyncMock
        for index in range(45):
            await herdr_queue.create_or_append(self.terminal, {
                "pane_id": "herdr:test:p" + str(index), "items": ["task"], "start": True,
            })
        with patch.object(herdr_queue, "_process_queue", new_callable=AsyncMock) as process:
            await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(process.await_count, 45)

    async def test_quick_slash_control_can_finish_without_a_busy_transition(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["/new"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]

        await self.process(queue_id)
        self.assertEqual(self.terminal.sent, ["/new"])
        self.terminal.reset_session()
        await self.process(queue_id)

        finished = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(finished["status"], "finished")
        self.assertEqual(finished["items"][0]["status"], "completed")
        self.assertEqual(len(self.terminal.sent), 1, "single simple control gets no summary prompt")

    async def test_work_slash_command_never_uses_quick_control_fallback(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["/test", "must not run after review"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)
        self.terminal.reset_session()
        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["items"][0]["status"], "needs_review")
        self.assertEqual(queue["items"][1]["status"], "waiting")
        self.assertEqual(queue["status"], "paused")
        self.assertEqual(len(self.terminal.sent), 1)
        self.assertEqual(herdr_queue._quick_control_item("codex", "/test"), False)
        self.assertEqual(herdr_queue._quick_control_item("claude", "/new"), False)

    async def test_append_cannot_revive_a_paused_queue_with_a_blocking_item(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["task one", "task two"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)
        with herdr_queue._store.connection() as conn:
            conn.execute(
                "UPDATE queue_items SET status='needs_review' WHERE queue_id=? AND position=1",
                (queue_id,),
            )
            conn.execute("UPDATE queues SET status='paused' WHERE id=?", (queue_id,))

        with self.assertRaisesRegex(Exception, "needs-review"):
            await herdr_queue.create_or_append(self.terminal, {
                "pane_id": self.pane_id,
                "items": ["must not revive the blocked queue"],
                "mode": "simple",
                "start": True,
            })
        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "paused")
        self.assertEqual([item["status"] for item in queue["items"]], ["needs_review", "waiting"])
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_delete_waiting_item_reorders_remaining_positions(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["first", "remove me", "third"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        item_id = created["queue"]["items"][1]["id"]
        delete_waiting_item = getattr(herdr_queue, "delete_waiting_item", None)
        self.assertIsNotNone(delete_waiting_item)

        result = delete_waiting_item(queue_id, item_id)
        self.assertEqual(
            [item["raw_text"] for item in result["queue"]["items"]],
            ["first", "third"],
        )
        self.assertEqual(
            [item["position"] for item in result["queue"]["items"]],
            [1, 2],
        )
        self.assertEqual(result["queue"]["counts"]["total"], 2)
        events = herdr_queue.get_events(queue_id, 20)["events"]
        self.assertTrue(any(event["type"] == "item_deleted" for event in events))

    async def test_delete_waiting_item_rejects_an_item_that_already_started(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["already started"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        item_id = created["queue"]["items"][0]["id"]
        await self.process(queue_id)
        delete_waiting_item = getattr(herdr_queue, "delete_waiting_item", None)
        self.assertIsNotNone(delete_waiting_item)

        with self.assertRaises(Exception) as raised:
            delete_waiting_item(queue_id, item_id)
        self.assertEqual(getattr(raised.exception, "status_code", None), 409)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["items"][0]["status"], "running")

    async def test_delete_only_waiting_item_closes_the_empty_queue(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["remove the batch"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        item_id = created["queue"]["items"][0]["id"]
        delete_waiting_item = getattr(herdr_queue, "delete_waiting_item", None)
        self.assertIsNotNone(delete_waiting_item)

        result = delete_waiting_item(queue_id, item_id)
        self.assertEqual(result["queue"]["status"], "finished")
        self.assertEqual(result["queue"]["items"], [])
        self.assertTrue(result["queue"]["final_summary_sent"])

    async def test_delete_waiting_item_from_finished_legacy_queue(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["remove this reset task"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        item_id = created["queue"]["items"][0]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queues
                SET status='finished', final_summary_sent=1,
                    finished_at='2026-07-25T14:44:36Z'
                WHERE id=?
                """,
                (queue_id,),
            )

        result = herdr_queue.delete_waiting_item(queue_id, item_id)

        self.assertEqual(result["queue"]["status"], "finished")
        self.assertEqual(result["queue"]["items"], [])
        self.assertEqual(result["queue"]["finished_at"], "2026-07-25T14:44:36Z")
        events = herdr_queue.get_events(queue_id, 20)["events"]
        self.assertTrue(any(event["type"] == "item_deleted" for event in events))

    async def test_reset_removes_every_waiting_item_before_finishing(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["discard one", "discard two"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]

        result = await herdr_queue.reset_queue(
            self.terminal,
            {"pane_id": self.pane_id},
        )

        self.assertTrue(result["cleared"])
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "finished")
        self.assertEqual(queue["items"], [])
        self.assertEqual(queue["counts"]["waiting"], 0)
        events = herdr_queue.get_events(queue_id, 20)["events"]
        reset_event = next(event for event in events if event["type"] == "queue_reset")
        self.assertEqual(reset_event["payload"]["removed_waiting"], 2)

    async def test_current_queue_prefers_an_older_active_batch_over_newer_history(self) -> None:
        older = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["older active task"],
            "mode": "simple",
            "start": False,
        })
        older_id = older["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute("UPDATE queues SET status='finished' WHERE id=?", (older_id,))
        newer = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["newer history"],
            "mode": "simple",
            "start": False,
        })
        newer_id = newer["queue"]["id"]
        await herdr_queue.reset_queue(self.terminal, {"pane_id": self.pane_id})
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queues
                SET status='infrastructure_blocked',
                    dispatch_reason='pane_unavailable'
                WHERE id=?
                """,
                (older_id,),
            )

        selected = herdr_queue.get_queue(self.pane_id)["queue"]

        self.assertEqual(selected["id"], older_id)
        self.assertNotEqual(selected["id"], newer_id)
        reset = await herdr_queue.reset_queue(
            self.terminal,
            {"pane_id": self.pane_id},
        )
        self.assertTrue(reset["cleared"])
        self.assertEqual(
            herdr_queue.get_queue_by_id(older_id)["queue"]["status"],
            "finished",
        )

    async def test_retryable_blocked_queue_is_reused_instead_of_forked(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["first waiting task"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queues
                SET status='infrastructure_blocked',
                    dispatch_reason='pane_unavailable'
                WHERE id=?
                """,
                (queue_id,),
            )

        appended = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["second waiting task"],
            "mode": "simple",
            "start": True,
        })

        self.assertEqual(appended["queue"]["id"], queue_id)
        self.assertEqual(
            [item["raw_text"] for item in appended["queue"]["items"]],
            ["first waiting task", "second waiting task"],
        )
        with herdr_queue._store.connection() as conn:
            active_count = conn.execute(
                """
                SELECT COUNT(*) FROM queues
                WHERE pane_id=? AND status != 'finished'
                """,
                (self.pane_id,),
            ).fetchone()[0]
        self.assertEqual(active_count, 1)

    async def test_retryable_blocked_queue_still_rejects_a_mode_change(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["simple task"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queues
                SET status='infrastructure_blocked',
                    dispatch_reason='pane_unavailable'
                WHERE id=?
                """,
                (queue_id,),
            )

        with self.assertRaisesRegex(Exception, "formal queue retired"):
            await herdr_queue.create_or_append(self.terminal, {
                "pane_id": self.pane_id,
                "items": ["formal task must not mix into it"],
                "mode": "formal",
                "start": True,
            })

        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual([item["raw_text"] for item in queue["items"]], ["simple task"])

    async def test_new_batch_cannot_replace_a_running_queue_that_is_finalizing(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["finished but not finalized"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                "UPDATE queue_items SET status='completed' WHERE queue_id=?",
                (queue_id,),
            )

        with self.assertRaisesRegex(Exception, "finalizing"):
            await herdr_queue.create_or_append(self.terminal, {
                "pane_id": self.pane_id,
                "items": ["must wait for the old queue"],
                "mode": "simple",
                "start": True,
            })
        with herdr_queue._store.connection() as conn:
            count = conn.execute(
                "SELECT COUNT(*) FROM queues WHERE pane_id=?",
                (self.pane_id,),
            ).fetchone()[0]
        self.assertEqual(count, 1)

    async def test_scheduler_submits_at_most_once_per_pane_per_tick(self) -> None:
        old = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["old one", "old two"],
            "mode": "simple",
            "start": False,
        })
        old_id = old["queue"]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute("UPDATE queue_items SET status='completed' WHERE queue_id=?", (old_id,))
            conn.execute("UPDATE queues SET status='finished' WHERE id=?", (old_id,))
        new = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["new task"],
            "mode": "simple",
            "start": True,
        })
        with herdr_queue._store.connection() as conn:
            conn.execute("UPDATE queues SET status='running' WHERE id=?", (old_id,))

        # Model a successful Runtime write whose status/history projection has
        # not landed yet.  The pane-level scheduler cap still prevents the new
        # queue from sending in the same tick.
        self.terminal.project_send_active = False
        await herdr_queue.scheduler_tick(self.terminal)
        self.assertEqual(len(self.terminal.sent), 0)
        self.assertEqual(herdr_queue.get_queue_by_id(old_id)["queue"]["status"], "finished")
        new_queue = herdr_queue.get_queue_by_id(new["queue"]["id"])["queue"]
        self.assertEqual(new_queue["items"][0]["status"], "waiting")

    async def test_raw_terminal_controller_blocks_queue_dispatch(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["wait for terminal controller"],
            "mode": "simple",
            "start": True,
        })

        async def controller_active(_pane_id: str) -> bool:
            return True

        await herdr_queue.scheduler_tick(self.terminal, controller_active)
        self.assertEqual(self.terminal.sent, [])
        self.assertEqual(
            herdr_queue.get_queue_by_id(created["queue"]["id"])["queue"]["items"][0]["status"],
            "waiting",
        )
        async def controller_inactive(_pane_id: str) -> bool:
            return False

        await herdr_queue.scheduler_tick(self.terminal, controller_inactive)
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_sending_recovery_keeps_dispatch_cursor_when_scan_skips_ahead(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["cursor mid-record skip"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)
        with herdr_queue._store.connection() as conn:
            item = herdr_queue._items(conn, queue_id)[0]
            original_cursor = str(item["completion_cursor"] or "")
            conn.execute(
                "UPDATE queue_items SET status='sending' WHERE id=?",
                (item["id"],),
            )

        def skip_ahead(cursor_value, pane, *, allow_session_reset=False):
            previous = herdr_queue._decode_cursor(cursor_value)
            advanced = dict(previous)
            advanced["offset"] = int(previous.get("offset") or 0) + 4096
            advanced["anchor"] = ""
            return "", "", advanced

        herdr_queue._scan_completion = skip_ahead
        self.terminal.status = "working"
        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "running")
        self.assertEqual(queue["items"][0]["status"], "running")
        with herdr_queue._store.connection() as conn:
            item = herdr_queue._items(conn, queue_id)[0]
            self.assertEqual(str(item["completion_cursor"] or ""), original_cursor)
        events = herdr_queue.get_events(queue_id)["events"]
        self.assertTrue(any(event["type"] == "item_dispatch_recovered" for event in events))

    async def test_unconfirmed_task_dispatch_pauses_instead_of_hanging_or_replaying(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["task one", "task two"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)
        with herdr_queue._store.connection() as conn:
            conn.execute(
                """
                UPDATE queue_items
                SET status='sending', sent_at='2000-01-01T00:00:00Z'
                WHERE queue_id=? AND position=1
                """,
                (queue_id,),
            )
        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "paused")
        self.assertEqual(queue["items"][0]["status"], "needs_review")
        self.assertEqual(queue["items"][1]["status"], "waiting")
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_accepted_transport_without_agent_prompt_anchor_times_out_closed(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["task one", "task two"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)
        with herdr_queue._store.connection() as conn:
            conn.execute(
                "UPDATE queue_items SET sent_at='2000-01-01T00:00:00Z' WHERE queue_id=? AND position=1",
                (queue_id,),
            )
        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "paused")
        self.assertEqual(queue["items"][0]["status"], "needs_review")
        self.assertEqual(queue["items"][1]["status"], "waiting")
        self.assertEqual(len(self.terminal.sent), 1)



    async def test_summary_item_update_is_rejected_after_finalization_starts(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["task one", "task two"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        item_id = created["queue"]["items"][0]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                "UPDATE queue_items SET status='completed' WHERE queue_id=?",
                (queue_id,),
            )
            conn.execute(
                "UPDATE queues SET status='summarizing' WHERE id=?",
                (queue_id,),
            )

        with self.assertRaises(Exception) as raised:
            herdr_queue.update_item(
                queue_id,
                item_id,
                {"status": "waiting"},
            )

        self.assertEqual(getattr(raised.exception, "status_code", None), 409)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "summarizing")
        self.assertEqual(queue["items"][0]["status"], "completed")

    async def test_finished_queue_item_cannot_be_reopened_and_stranded(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["already finished"],
            "mode": "simple",
            "start": False,
        })
        queue_id = created["queue"]["id"]
        item_id = created["queue"]["items"][0]["id"]
        with herdr_queue._store.connection() as conn:
            conn.execute(
                "UPDATE queue_items SET status='completed' WHERE id=?",
                (item_id,),
            )
            conn.execute(
                """
                UPDATE queues
                SET status='finished', final_summary_sent=1
                WHERE id=?
                """,
                (queue_id,),
            )

        with self.assertRaises(Exception) as raised:
            herdr_queue.update_item(
                queue_id,
                item_id,
                {"status": "waiting"},
            )

        self.assertEqual(getattr(raised.exception, "status_code", None), 409)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "finished")
        self.assertEqual(queue["items"][0]["status"], "completed")



    async def test_anchored_item_without_terminal_event_times_out_to_needs_review(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["anchored task"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)
        self.assertEqual(len(self.terminal.sent), 1)

        # The prompt was accepted (anchor exists) but the backend never wrote
        # its terminal completion record; the pane has long returned to idle.
        self.terminal.durable_active = False
        self.terminal.durable_evidence = "idle_turn"
        with herdr_queue._store.connection() as conn:
            item = herdr_queue._items(conn, queue_id)[0]
            cursor = herdr_queue._decode_cursor(str(item["completion_cursor"] or ""))
            cursor["anchor"] = "turn-anchored"
            cursor["anchor_idle_since"] = time.time() - herdr_queue.ANCHOR_STALL_SECONDS - 1
            conn.execute(
                "UPDATE queue_items SET completion_cursor=?, status='running', observed_busy=1 WHERE id=?",
                (json.dumps(cursor), item["id"]),
            )

        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "paused")
        self.assertEqual(queue["items"][0]["status"], "needs_review")
        events = herdr_queue.get_events(queue_id)["events"]
        self.assertTrue(any(
            event["type"] == "item_needs_review"
            and event["payload"].get("reason") == "terminal_event_missing_after_anchor"
            for event in events
        ))
        self.assertEqual(len(self.terminal.sent), 1)

    async def test_anchored_item_stall_timer_resets_while_pane_is_working(self) -> None:
        created = await herdr_queue.create_or_append(self.terminal, {
            "pane_id": self.pane_id,
            "items": ["still working task"],
            "mode": "simple",
            "start": True,
        })
        queue_id = created["queue"]["id"]
        await self.process(queue_id)

        self.terminal.status = "working"
        with herdr_queue._store.connection() as conn:
            item = herdr_queue._items(conn, queue_id)[0]
            cursor = herdr_queue._decode_cursor(str(item["completion_cursor"] or ""))
            cursor["anchor"] = "turn-busy"
            cursor["anchor_idle_since"] = time.time() - herdr_queue.ANCHOR_STALL_SECONDS - 1
            conn.execute(
                "UPDATE queue_items SET completion_cursor=?, status='running', observed_busy=1 WHERE id=?",
                (json.dumps(cursor), item["id"]),
            )

        await self.process(queue_id)
        queue = herdr_queue.get_queue_by_id(queue_id)["queue"]
        self.assertEqual(queue["status"], "running")
        self.assertEqual(queue["items"][0]["status"], "running")
        with herdr_queue._store.connection() as conn:
            item = herdr_queue._items(conn, queue_id)[0]
            cursor = herdr_queue._decode_cursor(str(item["completion_cursor"] or ""))
        self.assertEqual(cursor.get("anchor_idle_since"), 0)



class CompletionRecordTests(unittest.TestCase):
    def test_missing_cached_session_path_reresolution_is_throttled(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            previous = {
                "version": 1,
                "backend": "codex",
                "session_id": "session-a",
                "source": "history",
                "path": str(Path(temp) / "missing-live-rollout.jsonl"),
                "offset": 42,
                "device": 1,
                "inode": 1,
                "anchor": "",
            }
            pane = {
                "backend": "codex",
                "agent_session_kind": "id",
                "agent_session_value": "session-a",
            }
            calls = 0
            original_cursor = queue_completion._completion_cursor

            def unexpected_cursor(_pane: dict) -> dict:
                nonlocal calls
                calls += 1
                return dict(previous)

            queue_completion._completion_cursor = unexpected_cursor
            try:
                first_outcome, first_evidence, first_cursor = (
                    queue_completion._scan_completion(previous, pane)
                )
                second_outcome, second_evidence, second_cursor = (
                    queue_completion._scan_completion(first_cursor, pane)
                )
            finally:
                queue_completion._completion_cursor = original_cursor

            self.assertEqual(calls, 1)
            self.assertEqual(
                (first_outcome, first_evidence),
                ("", "source_unavailable"),
            )
            self.assertEqual(
                (second_outcome, second_evidence),
                ("", "source_unavailable"),
            )
            self.assertEqual(
                second_cursor["path_resolve_attempted_at"],
                first_cursor["path_resolve_attempted_at"],
            )

    def test_missing_cached_session_path_reresolves_archived_history(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            archived = Path(temp) / "archived-rollout.jsonl"
            archived.write_text("", encoding="utf-8")
            previous = {
                "version": 1,
                "backend": "codex",
                "session_id": "session-a",
                "source": "history",
                "path": str(Path(temp) / "missing-live-rollout.jsonl"),
                "offset": 42,
                "device": 1,
                "inode": 1,
                "anchor": "",
            }
            pane = {
                "backend": "codex",
                "agent_session_kind": "id",
                "agent_session_value": "session-a",
            }
            original_cursor = queue_completion._completion_cursor
            queue_completion._completion_cursor = lambda _pane: {
                **previous,
                "path": str(archived),
                "offset": archived.stat().st_size,
                "device": archived.stat().st_dev,
                "inode": archived.stat().st_ino,
            }
            try:
                outcome, evidence, _ = queue_completion._scan_completion(previous, pane)
            finally:
                queue_completion._completion_cursor = original_cursor

            self.assertEqual(
                (outcome, evidence),
                ("needs_review", "session_file_changed"),
            )

    def test_missing_path_identity_reresolves_archive_by_exact_session_id(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            missing = Path(temp) / "missing-live-rollout.jsonl"
            archived = Path(temp) / "archived-rollout.jsonl"
            archived.write_text("", encoding="utf-8")
            previous = {
                "version": 1,
                "backend": "codex",
                "session_id": "session-a",
                "source": "history",
                "path": str(missing),
                "offset": 42,
                "device": 1,
                "inode": 1,
                "anchor": "",
            }
            pane = {
                "backend": "codex",
                "agent_session_kind": "path",
                "agent_session_value": str(missing),
            }
            resolved_panes: list[dict] = []
            original_cursor = queue_completion._completion_cursor

            def resolve_archive(value: dict) -> dict:
                resolved_panes.append(value)
                return {
                    **previous,
                    "path": str(archived),
                    "offset": archived.stat().st_size,
                    "device": archived.stat().st_dev,
                    "inode": archived.stat().st_ino,
                }

            queue_completion._completion_cursor = resolve_archive
            try:
                outcome, evidence, _ = queue_completion._scan_completion(previous, pane)
            finally:
                queue_completion._completion_cursor = original_cursor

            self.assertEqual(
                (
                    resolved_panes[0]["agent_session_kind"],
                    resolved_panes[0]["agent_session_value"],
                ),
                ("id", "session-a"),
            )
            self.assertEqual(
                (outcome, evidence),
                ("needs_review", "session_file_changed"),
            )

    def test_consumed_turn_exclusions_cover_burst_prompts_and_all_backends(self) -> None:
        codex_state = {"excluded_turn_ids": ["turn-one"]}
        codex_records = [
            {"type": "event_msg", "payload": {
                "type": "user_message", "message": "first prompt",
            }},
            {"type": "event_msg", "payload": {
                "type": "task_started", "turn_id": "turn-one",
            }},
            {"type": "event_msg", "payload": {
                "type": "task_complete", "turn_id": "turn-one",
            }},
            {"type": "event_msg", "payload": {
                "type": "user_message", "message": "second prompt",
            }},
            {"type": "event_msg", "payload": {
                "type": "task_started", "turn_id": "turn-two",
            }},
            {"type": "event_msg", "payload": {
                "type": "task_complete", "turn_id": "turn-two",
            }},
        ]
        outcome, _, anchor, *_ = queue_completion._completion_from_records(
            "codex",
            codex_records,
            prompt_hash=queue_completion._prompt_hash("second prompt"),
            completion_state=codex_state,
        )
        self.assertEqual((outcome, anchor), ("completed", "turn-two"))

        grok_state = {"excluded_turn_ids": ["prompt-one"]}
        grok_records = [
            {"params": {"update": {
                "sessionUpdate": "hook_execution",
                "event_name": "user_prompt_submit",
                "prompt_id": "prompt-one",
            }}},
            {"params": {"update": {
                "sessionUpdate": "user_message_chunk", "content": "same prompt",
            }}},
            {"params": {"update": {
                "sessionUpdate": "turn_completed", "prompt_id": "prompt-one",
            }}},
            {"params": {"update": {
                "sessionUpdate": "hook_execution",
                "event_name": "user_prompt_submit",
                "prompt_id": "prompt-two",
            }}},
            {"params": {"update": {
                "sessionUpdate": "user_message_chunk", "content": "same prompt",
            }}},
            {"params": {"update": {
                "sessionUpdate": "turn_completed", "prompt_id": "prompt-two",
            }}},
        ]
        outcome, _, anchor, *_ = queue_completion._completion_from_records(
            "grok",
            grok_records,
            prompt_hash=queue_completion._prompt_hash("same prompt"),
            completion_state=grok_state,
        )
        self.assertEqual((outcome, anchor), ("completed", "prompt-two"))

        claude_state = {"excluded_turn_ids": ["prompt-one"]}
        claude_records = [
            {"type": "user", "uuid": "prompt-one", "origin": {"kind": "human"},
             "message": {"content": "same prompt"}},
            {"type": "system", "subtype": "turn_duration"},
            {"type": "user", "uuid": "prompt-two", "origin": {"kind": "human"},
             "message": {"content": "same prompt"}},
            {"type": "system", "subtype": "turn_duration"},
        ]
        outcome, _, anchor, *_ = queue_completion._completion_from_records(
            "claude",
            claude_records,
            prompt_hash=queue_completion._prompt_hash("same prompt"),
            completion_state=claude_state,
        )
        self.assertEqual((outcome, anchor), ("completed", "prompt-two"))

    def test_consumed_codex_turn_clears_all_duplicate_prompt_matches(self) -> None:
        prompt = "same prompt"
        state = {
            "consumed_turn_ids": ["consumed-turn"],
            "excluded_turn_ids": ["consumed-turn"],
            "preserve_prompt_exclusions": ["consumed-turn"],
        }
        outcome, _, anchor, candidate, parts, _ = (
            queue_completion._completion_from_records(
                "codex",
                [
                    {
                        "type": "event_msg",
                        "payload": {"type": "user_message", "message": prompt},
                    },
                    {
                        "type": "event_msg",
                        "payload": {"type": "user_message", "message": prompt},
                    },
                    {
                        "type": "event_msg",
                        "payload": {
                            "type": "task_complete",
                            "turn_id": "consumed-turn",
                        },
                    },
                    {
                        "type": "event_msg",
                        "payload": {
                            "type": "task_started",
                            "turn_id": "unrelated-turn",
                        },
                    },
                    {
                        "type": "event_msg",
                        "payload": {
                            "type": "task_complete",
                            "turn_id": "unrelated-turn",
                        },
                    },
                ],
                prompt_hash=queue_completion._prompt_hash(prompt),
                completion_state=state,
            )
        )
        self.assertEqual((outcome, anchor, candidate, parts), ("", "", "", ""))
        self.assertEqual(state["matched_prompt_count"], 0)

    def test_unknown_preexisting_terminal_is_skipped_for_grok_and_claude(self) -> None:
        grok_state = {"skip_preexisting_terminal": True}
        grok_records = [
            {"params": {"update": {
                "sessionUpdate": "hook_execution",
                "event_name": "user_prompt_submit",
                "prompt_id": "manual",
            }}},
            {"params": {"update": {
                "sessionUpdate": "user_message_chunk", "content": "manual prompt",
            }}},
            {"params": {"update": {
                "sessionUpdate": "turn_completed", "prompt_id": "old",
            }}},
            {"params": {"update": {
                "sessionUpdate": "turn_completed", "prompt_id": "manual",
            }}},
        ]
        outcome, _, anchor, *_ = queue_completion._completion_from_records(
            "grok",
            grok_records,
            prompt_hash=queue_completion._prompt_hash("manual prompt"),
            completion_state=grok_state,
        )
        self.assertEqual((outcome, anchor), ("completed", "manual"))

        claude_state = {"skip_preexisting_terminal": True}
        claude_records = [
            {"type": "user", "uuid": "manual", "origin": {"kind": "human"},
             "message": {"content": "manual prompt"}},
            {"type": "system", "subtype": "turn_duration"},
            {"type": "system", "subtype": "turn_duration"},
        ]
        outcome, _, anchor, *_ = queue_completion._completion_from_records(
            "claude",
            claude_records,
            prompt_hash=queue_completion._prompt_hash("manual prompt"),
            completion_state=claude_state,
        )
        self.assertEqual((outcome, anchor), ("completed", "manual"))

    def test_legacy_manual_fence_schema_migrates_without_losing_the_fence(self) -> None:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        try:
            conn.execute(
                """
                CREATE TABLE pane_submission_fences (
                  pane_id TEXT PRIMARY KEY,
                  cursor TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                "INSERT INTO pane_submission_fences VALUES (?, ?, ?, ?)",
                ("pane-a", "{}", "2026-07-24T00:00:00Z", "2026-07-24T00:00:00Z"),
            )
            queue_manual_fence.init_table(conn)
            columns = {
                str(row[1])
                for row in conn.execute("PRAGMA table_info(pane_submission_fences)").fetchall()
            }
            self.assertIn("id", columns)
            self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))
        finally:
            conn.close()

    def test_manual_fence_ignores_an_old_terminal_before_its_prompt(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            original = queue_manual_fence._detect_active_turn
            queue_manual_fence._detect_active_turn = lambda _pane: (
                True,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": str(path),
                    "offset": path.stat().st_size,
                    "device": path.stat().st_dev,
                    "inode": path.stat().st_ino,
                    "anchor": "",
                    "active_turn_id": "old-turn",
                },
                "active_turn",
            )
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            try:
                queue_manual_fence.init_table(conn)
                queue_manual_fence.arm(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    herdr_queue._now(),
                    "manual prompt",
                )
                with path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps({
                        "type": "event_msg",
                        "payload": {"type": "task_complete", "turn_id": "old-turn"},
                    }) + "\n")
                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "waiting")
                self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))

                records = [
                    {"type": "event_msg", "payload": {
                        "type": "user_message", "message": "manual prompt",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "task_started", "turn_id": "manual-turn",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "task_complete", "turn_id": "manual-turn",
                    }},
                ]
                with path.open("a", encoding="utf-8") as handle:
                    handle.writelines(json.dumps(record) + "\n" for record in records)
                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "ready")
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                conn.close()
                queue_manual_fence._detect_active_turn = original

    def test_manual_fence_accepts_matching_steer_in_preexisting_codex_turn(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            original = queue_manual_fence._detect_active_turn
            queue_manual_fence._detect_active_turn = lambda _pane: (
                True,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": str(path),
                    "offset": path.stat().st_size,
                    "device": path.stat().st_dev,
                    "inode": path.stat().st_ino,
                    "anchor": "",
                    "active_turn_id": "old-turn",
                },
                "active_turn",
            )
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            try:
                queue_manual_fence.init_table(conn)
                queue_manual_fence.arm(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    herdr_queue._now(),
                    "manual prompt",
                )
                with path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps({
                        "type": "event_msg",
                        "payload": {
                            "type": "user_message",
                            "message": "manual prompt",
                        },
                    }) + "\n")
                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "working",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "waiting")
                self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))

                with path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps({
                        "type": "event_msg",
                        "payload": {
                            "type": "task_complete",
                            "turn_id": "old-turn",
                        },
                    }) + "\n")
                state, reason = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual((state, reason), ("ready", "task_complete"))
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                conn.close()
                queue_manual_fence._detect_active_turn = original

    def test_manual_fence_releases_queue_after_matching_codex_turn_is_interrupted(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            original = queue_manual_fence._detect_active_turn
            queue_manual_fence._detect_active_turn = lambda _pane: (
                True,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": str(path),
                    "offset": path.stat().st_size,
                    "device": path.stat().st_dev,
                    "inode": path.stat().st_ino,
                    "anchor": "",
                    "active_turn_id": "old-turn",
                },
                "active_turn",
            )
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            try:
                queue_manual_fence.init_table(conn)
                queue_manual_fence.arm(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    herdr_queue._now(),
                    "manual prompt",
                )
                records = [
                    {"type": "event_msg", "payload": {
                        "type": "user_message",
                        "message": "manual prompt",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "turn_aborted",
                        "turn_id": "old-turn",
                        "reason": "interrupted",
                    }},
                ]
                with path.open("a", encoding="utf-8") as handle:
                    handle.writelines(json.dumps(record) + "\n" for record in records)
                state, reason = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual((state, reason), ("ready", "turn_aborted"))
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                conn.close()
                queue_manual_fence._detect_active_turn = original

    def test_manual_fence_accepts_next_codex_turn_after_cli_normalizes_prompt(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            original = queue_manual_fence._detect_active_turn
            queue_manual_fence._detect_active_turn = lambda _pane: (
                False,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": str(path),
                    "offset": 0,
                    "device": path.stat().st_dev,
                    "inode": path.stat().st_ino,
                    "anchor": "",
                    "active_turn_id": "",
                },
                "idle_turn",
            )
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            try:
                queue_manual_fence.init_table(conn)
                queue_manual_fence.arm(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    herdr_queue._now(),
                    "web transport text with attachment envelope",
                )
                records = [
                    {"type": "event_msg", "payload": {
                        "type": "task_started",
                        "turn_id": "normalized-turn",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "user_message",
                        "message": "CLI normalized visible prompt",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "task_complete",
                        "turn_id": "normalized-turn",
                    }},
                ]
                with path.open("a", encoding="utf-8") as handle:
                    handle.writelines(json.dumps(record) + "\n" for record in records)

                state, reason = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )

                self.assertEqual((state, reason), ("ready", "task_complete"))
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                conn.close()
                queue_manual_fence._detect_active_turn = original

    def test_manual_fence_accepts_normalized_prompt_for_grok_and_claude(self) -> None:
        grok_records = [
            {"params": {"update": {
                "sessionUpdate": "hook_execution",
                "event_name": "user_prompt_submit",
                "prompt_id": "normalized-grok",
            }}},
            {"params": {"update": {
                "sessionUpdate": "user_message_chunk",
                "content": "CLI normalized visible prompt",
            }}},
            {"params": {"update": {
                "sessionUpdate": "turn_completed",
                "prompt_id": "normalized-grok",
            }}},
        ]
        outcome, _, anchor, *_ = queue_completion._completion_from_records(
            "grok",
            grok_records,
            prompt_hash=queue_completion._prompt_hash("web transport text"),
            accept_any_prompt=True,
        )
        self.assertEqual((outcome, anchor), ("completed", "normalized-grok"))

        claude_records = [
            {
                "type": "user",
                "uuid": "normalized-claude",
                "origin": {"kind": "human"},
                "message": {"content": "CLI normalized visible prompt"},
            },
            {"type": "system", "subtype": "turn_duration"},
        ]
        outcome, _, anchor, *_ = queue_completion._completion_from_records(
            "claude",
            claude_records,
            prompt_hash=queue_completion._prompt_hash("web transport text"),
            accept_any_prompt=True,
        )
        self.assertEqual((outcome, anchor), ("completed", "normalized-claude"))

    def test_stale_unconfirmed_manual_fence_retires_only_after_idle(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            try:
                queue_manual_fence.init_table(conn)
                cursor = {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": str(path),
                    "offset": 0,
                    "device": path.stat().st_dev,
                    "inode": path.stat().st_ino,
                    "anchor": "",
                    "prompt_hash": queue_completion._prompt_hash("unmatched transport text"),
                    "accept_any_prompt": False,
                    "activity_seen": False,
                    "submission_seen": False,
                    "terminal_seen": False,
                }
                conn.execute(
                    """
                    INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (
                        "pane-a",
                        json.dumps(cursor),
                        "2000-01-01T00:00:00Z",
                        "2000-01-01T00:00:00Z",
                    ),
                )

                self.assertEqual(
                    queue_manual_fence.advance(
                        conn,
                        "pane-a",
                        {"backend": "codex"},
                        "working",
                        herdr_queue._now(),
                        evidence_timeout_seconds=30,
                    ),
                    ("waiting", "manual_submission_unconfirmed"),
                )
                self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))
                self.assertEqual(
                    queue_manual_fence.advance(
                        conn,
                        "pane-a",
                        {"backend": "codex"},
                        "idle",
                        herdr_queue._now(),
                        evidence_timeout_seconds=30,
                    ),
                    ("ready", "stale_manual_submissions_retired"),
                )
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                conn.close()

    def test_manual_fence_skips_unknown_preexisting_terminal(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            original = queue_manual_fence._detect_active_turn
            queue_manual_fence._detect_active_turn = lambda _pane: (
                True,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": str(path),
                    "offset": path.stat().st_size,
                    "device": path.stat().st_dev,
                    "inode": path.stat().st_ino,
                    "anchor": "",
                    "active_turn_id": "",
                },
                "active_turn",
            )
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            try:
                queue_manual_fence.init_table(conn)
                queue_manual_fence.arm(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    herdr_queue._now(),
                    "manual prompt",
                )
                records = [
                    {"type": "event_msg", "payload": {
                        "type": "user_message", "message": "manual prompt",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "task_complete", "turn_id": "old-turn",
                    }},
                ]
                with path.open("a", encoding="utf-8") as handle:
                    handle.writelines(json.dumps(record) + "\n" for record in records)
                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "waiting")
                self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))

                with path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps({
                        "type": "event_msg",
                        "payload": {"type": "task_complete", "turn_id": "manual-turn"},
                    }) + "\n")
                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "ready")
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                conn.close()
                queue_manual_fence._detect_active_turn = original

    def test_identical_fifo_fences_cannot_consume_the_same_turn(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            original = queue_manual_fence._detect_active_turn
            queue_manual_fence._detect_active_turn = lambda _pane: (
                False,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": str(path),
                    "offset": path.stat().st_size,
                    "device": path.stat().st_dev,
                    "inode": path.stat().st_ino,
                    "anchor": "",
                    "active_turn_id": "",
                },
                "idle_turn",
            )
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            try:
                queue_manual_fence.init_table(conn)
                for _ in range(2):
                    queue_manual_fence.arm(
                        conn,
                        "pane-a",
                        {"backend": "codex"},
                        herdr_queue._now(),
                        "same prompt",
                    )
                first_turn = [
                    {"type": "event_msg", "payload": {
                        "type": "user_message", "message": "same prompt",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "task_started", "turn_id": "turn-one",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "task_complete", "turn_id": "turn-one",
                    }},
                ]
                with path.open("a", encoding="utf-8") as handle:
                    handle.writelines(json.dumps(record) + "\n" for record in first_turn)
                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "waiting")
                self.assertEqual(
                    conn.execute("SELECT COUNT(*) FROM pane_submission_fences").fetchone()[0],
                    1,
                )
                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "waiting")
                self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))

                second_turn = [
                    {"type": "event_msg", "payload": {
                        "type": "user_message", "message": "same prompt",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "task_started", "turn_id": "turn-two",
                    }},
                    {"type": "event_msg", "payload": {
                        "type": "task_complete", "turn_id": "turn-two",
                    }},
                ]
                with path.open("a", encoding="utf-8") as handle:
                    handle.writelines(json.dumps(record) + "\n" for record in second_turn)
                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "ready")
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                conn.close()
                queue_manual_fence._detect_active_turn = original

    def test_completed_manual_fence_backlog_retires_before_unrelated_tail_eof(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            original = queue_manual_fence._detect_active_turn
            queue_manual_fence._detect_active_turn = lambda _pane: (
                False,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": str(path),
                    "offset": path.stat().st_size,
                    "device": path.stat().st_dev,
                    "inode": path.stat().st_ino,
                    "anchor": "",
                    "active_turn_id": "",
                },
                "idle_turn",
            )
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            try:
                queue_manual_fence.init_table(conn)
                for prompt in ("manual one", "manual two"):
                    queue_manual_fence.arm(
                        conn,
                        "pane-a",
                        {"backend": "codex"},
                        herdr_queue._now(),
                        prompt,
                    )
                records = []
                for turn_id, prompt in (
                    ("turn-one", "manual one"),
                    ("turn-two", "manual two"),
                ):
                    records.extend([
                        {"type": "event_msg", "payload": {
                            "type": "task_started", "turn_id": turn_id,
                        }},
                        {"type": "event_msg", "payload": {
                            "type": "user_message", "message": prompt,
                        }},
                        {"type": "event_msg", "payload": {
                            "type": "task_complete", "turn_id": turn_id,
                        }},
                    ])
                with path.open("a", encoding="utf-8") as handle:
                    handle.writelines(json.dumps(record) + "\n" for record in records)
                with path.open("ab") as handle:
                    handle.write(b"x" * (queue_completion.COMPLETION_SCAN_BYTES + 1024))

                first_state, first_reason = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )

                self.assertEqual(
                    (first_state, first_reason),
                    ("waiting", "manual_fence_scan_budget"),
                )
                self.assertEqual(
                    conn.execute(
                        "SELECT COUNT(*) FROM pane_submission_fences"
                    ).fetchone()[0],
                    1,
                )
                state, reason = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )

                self.assertEqual((state, reason), ("ready", "task_complete"))
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                conn.close()
                queue_manual_fence._detect_active_turn = original

    def test_aged_observed_fence_backlog_skips_the_76_mib_tail_scan(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            with path.open("wb") as handle:
                handle.truncate(76 * 1024 * 1024)
            cursor = {
                "version": 1,
                "backend": "codex",
                "session_id": "session-a",
                "source": "history",
                "path": str(path),
                "offset": 0,
                "device": path.stat().st_dev,
                "inode": path.stat().st_ino,
                "anchor": "observed-prompt",
                "prompt_hash": queue_completion._prompt_hash("manual prompt"),
                "accept_any_prompt": True,
                "activity_seen": True,
                "submission_seen": True,
                "terminal_seen": False,
            }
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            previous_scan = queue_manual_fence._scan_completion
            scan_calls = 0

            def bounded_scan(cursor_value, _pane):
                nonlocal scan_calls
                scan_calls += 1
                advanced = queue_completion._decode_cursor(cursor_value)
                advanced["offset"] = min(
                    int(advanced.get("offset") or 0)
                    + queue_completion.COMPLETION_SCAN_BYTES,
                    path.stat().st_size,
                )
                return "", "task_started", advanced

            try:
                queue_manual_fence.init_table(conn)
                for _ in range(25):
                    conn.execute(
                        """
                        INSERT INTO pane_submission_fences(
                          pane_id, cursor, created_at, updated_at
                        ) VALUES (?, ?, ?, ?)
                        """,
                        (
                            "pane-a",
                            json.dumps(cursor),
                            "2000-01-01T00:00:00Z",
                            "2000-01-01T00:00:00Z",
                        ),
                    )
                queue_manual_fence._scan_completion = bounded_scan

                state, reason = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )

                self.assertEqual(
                    (state, reason),
                    ("ready", "stale_manual_submissions_retired"),
                )
                self.assertEqual(
                    path.stat().st_size // queue_completion.COMPLETION_SCAN_BYTES,
                    19,
                )
                self.assertEqual(scan_calls, 1)
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                queue_manual_fence._scan_completion = previous_scan
                conn.close()

    def test_unobserved_25_fence_backlog_does_not_repeat_451_scheduler_ticks(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            with path.open("wb") as handle:
                handle.truncate(76 * 1024 * 1024)
            cursor = {
                "version": 1,
                "backend": "codex",
                "session_id": "session-a",
                "source": "history",
                "path": str(path),
                "offset": 0,
                "device": path.stat().st_dev,
                "inode": path.stat().st_ino,
                "anchor": "",
                "prompt_hash": queue_completion._prompt_hash("manual prompt"),
                "accept_any_prompt": True,
                "activity_seen": False,
                "submission_seen": False,
                "terminal_seen": False,
            }
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            previous_scan = queue_manual_fence._scan_completion
            previous_read = queue_completion._read_jsonl_since
            read_windows: list[tuple[int, int, str]] = []

            def observed_read(path_value: Path, offset: int):
                records, new_offset, evidence = previous_read(path_value, offset)
                read_windows.append((offset, new_offset, evidence))
                return records, new_offset, evidence

            try:
                queue_manual_fence.init_table(conn)
                for _ in range(25):
                    conn.execute(
                        """
                        INSERT INTO pane_submission_fences(
                          pane_id, cursor, created_at, updated_at
                        ) VALUES (?, ?, ?, ?)
                        """,
                        (
                            "pane-a",
                            json.dumps(cursor),
                            "2000-01-01T00:00:00Z",
                            "2000-01-01T00:00:00Z",
                        ),
                    )
                queue_manual_fence._scan_completion = queue_completion._scan_completion
                queue_completion._read_jsonl_since = observed_read

                ticks = 0
                state = "waiting"
                while state != "ready" and ticks < 500:
                    ticks += 1
                    state, _ = queue_manual_fence.advance(
                        conn,
                        "pane-a",
                        {"backend": "codex"},
                        "idle",
                        herdr_queue._now(),
                        evidence_timeout_seconds=30,
                    )

                self.assertEqual(
                    path.stat().st_size // queue_completion.COMPLETION_SCAN_BYTES,
                    19,
                )
                self.assertEqual(ticks, 1)
                self.assertEqual(
                    read_windows,
                    [(0, queue_completion.COMPLETION_SCAN_BYTES, "oversize_record_fragment")],
                )
                self.assertLessEqual(
                    read_windows[0][1] - read_windows[0][0],
                    queue_completion.COMPLETION_SCAN_BYTES,
                )
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                queue_manual_fence._scan_completion = previous_scan
                queue_completion._read_jsonl_since = previous_read
                conn.close()

    def test_fast_retirement_never_bypasses_a_corrupt_cursor(self) -> None:
        valid = {
            "version": 1,
            "backend": "codex",
            "session_id": "session-a",
            "source": "history",
            "path": "/tmp/session-a.jsonl",
            "offset": 0,
            "device": 1,
            "inode": 1,
            "anchor": "",
            "activity_seen": False,
            "submission_seen": False,
            "terminal_seen": False,
        }
        corrupt = {**valid, "version": 0}
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        previous_scan = queue_manual_fence._scan_completion
        scan_calls = 0

        def structural_scan(cursor_value, _pane):
            nonlocal scan_calls
            scan_calls += 1
            decoded = queue_completion._decode_cursor(cursor_value)
            if int(decoded.get("version") or 0) != 1:
                return "untracked", "missing_cursor", decoded
            return "", "", decoded

        try:
            queue_manual_fence.init_table(conn)
            for cursor in (valid, corrupt):
                conn.execute(
                    """
                    INSERT INTO pane_submission_fences(
                      pane_id, cursor, created_at, updated_at
                    ) VALUES (?, ?, ?, ?)
                    """,
                    (
                        "pane-a",
                        json.dumps(cursor),
                        "2000-01-01T00:00:00Z",
                        "2000-01-01T00:00:00Z",
                    ),
                )
            queue_manual_fence._scan_completion = structural_scan

            first = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "idle",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )
            self.assertEqual(first, ("waiting", "manual_fence_scan_budget"))
            self.assertEqual(scan_calls, 1)
            self.assertEqual(
                conn.execute(
                    "SELECT COUNT(*) FROM pane_submission_fences"
                ).fetchone()[0],
                1,
            )

            second = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "idle",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )
            self.assertEqual(second, ("blocked", "missing_cursor"))
            self.assertEqual(scan_calls, 2)
            self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))
        finally:
            queue_manual_fence._scan_completion = previous_scan
            conn.close()

    def test_source_boundary_key_rejects_malformed_cursor_fields(self) -> None:
        base = {
            "version": 1,
            "backend": "codex",
            "session_id": "session-a",
            "path": "/tmp/session-a.jsonl",
            "offset": 0,
            "device": 1,
            "inode": 1,
        }

        self.assertIsNone(
            queue_manual_fence._source_boundary_key({**base, "version": 0})
        )
        self.assertIsNone(
            queue_manual_fence._source_boundary_key({**base, "offset": "broken"})
        )

    def test_aged_observed_manual_fence_waits_while_runtime_is_working(self) -> None:
        cursor = {
            "version": 1,
            "backend": "codex",
            "session_id": "session-a",
            "source": "history",
            "path": "/tmp/session-a.jsonl",
            "offset": 0,
            "device": 1,
            "inode": 1,
            "anchor": "observed-prompt",
            "prompt_hash": queue_completion._prompt_hash("manual prompt"),
            "accept_any_prompt": True,
            "activity_seen": True,
            "submission_seen": True,
            "terminal_seen": False,
        }
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        previous_scan = queue_manual_fence._scan_completion
        try:
            queue_manual_fence.init_table(conn)
            conn.execute(
                """
                INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    "pane-a",
                    json.dumps(cursor),
                    "2000-01-01T00:00:00Z",
                    "2000-01-01T00:00:00Z",
                ),
            )
            queue_manual_fence._scan_completion = (
                lambda cursor_value, _pane: (
                    "",
                    "task_started",
                    queue_completion._decode_cursor(cursor_value),
                )
            )

            state, reason = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "working",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )

            self.assertEqual((state, reason), ("waiting", "task_started"))
            self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))
        finally:
            queue_manual_fence._scan_completion = previous_scan
            conn.close()

    def test_aged_manual_fence_preserves_unavailable_evidence_until_blocked(self) -> None:
        cursor = {
            "version": 1,
            "backend": "codex",
            "session_id": "session-a",
            "source": "history",
            "path": "/tmp/missing-session-a.jsonl",
            "offset": 0,
            "device": 1,
            "inode": 1,
            "anchor": "observed-prompt",
            "prompt_hash": queue_completion._prompt_hash("manual prompt"),
            "accept_any_prompt": True,
            "activity_seen": True,
            "submission_seen": True,
            "terminal_seen": False,
        }
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        previous_scan = queue_manual_fence._scan_completion
        try:
            queue_manual_fence.init_table(conn)
            conn.execute(
                """
                INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    "pane-a",
                    json.dumps(cursor),
                    "2000-01-01T00:00:00Z",
                    "2000-01-01T00:00:00Z",
                ),
            )
            queue_manual_fence._scan_completion = (
                lambda cursor_value, _pane: (
                    "",
                    "source_unavailable",
                    queue_completion._decode_cursor(cursor_value),
                )
            )

            first = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "idle",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )

            self.assertEqual(first, ("waiting", "source_unavailable"))
            self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))
            row = conn.execute(
                "SELECT id, cursor FROM pane_submission_fences WHERE pane_id='pane-a'"
            ).fetchone()
            tracked = json.loads(row["cursor"])
            tracked["evidence_missing_since"] = time.time() - 31
            conn.execute(
                "UPDATE pane_submission_fences SET cursor=? WHERE id=?",
                (json.dumps(tracked), row["id"]),
            )

            second = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "idle",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )

            self.assertEqual(second, ("blocked", "source_unavailable"))
            self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))
        finally:
            queue_manual_fence._scan_completion = previous_scan
            conn.close()

    def test_runtime_pane_preserves_process_scoped_session_identity(self) -> None:
        pane = queue_completion._runtime_pane({
            "id": "herdr:remote-code:w1:p1",
            "backend": "codex",
            "cwd": "/tmp/repo",
            "agent_process_id": "4242",
            "agent_process_source": "herdr_pane_process_info",
        })

        self.assertEqual(pane.agent_process_id, "4242")
        self.assertEqual(
            pane.agent_process_source,
            "herdr_pane_process_info",
        )

    def test_process_without_any_durable_session_is_admitted_as_fresh(self) -> None:
        previous_detect = queue_dispatch_gate._detect_active_turn
        try:
            queue_dispatch_gate._detect_active_turn = lambda _pane: (
                None,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "",
                    "source": "",
                    "path": "",
                    "offset": 0,
                    "device": 0,
                    "inode": 0,
                    "anchor": "",
                },
                "session_unavailable",
            )

            waiting, _cursor, evidence = queue_dispatch_gate.initial_dispatch_gate({
                "backend": "codex",
                "status": "idle",
                "agent_process_id": "4242",
            })

            self.assertFalse(waiting)
            self.assertEqual(evidence, "fresh_session")
        finally:
            queue_dispatch_gate._detect_active_turn = previous_detect

    def test_aged_observed_fence_retirement_is_bounded_per_tick(self) -> None:
        cursor = {
            "version": 1,
            "backend": "codex",
            "session_id": "session-a",
            "source": "history",
            "path": "/tmp/session-a.jsonl",
            "offset": 0,
            "device": 1,
            "inode": 1,
            "anchor": "observed-prompt",
            "prompt_hash": queue_completion._prompt_hash("manual prompt"),
            "accept_any_prompt": True,
            "activity_seen": True,
            "submission_seen": True,
            "terminal_seen": False,
        }
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        previous_scan = queue_manual_fence._scan_completion
        scan_calls = 0

        def bounded_scan(cursor_value, _pane):
            nonlocal scan_calls
            scan_calls += 1
            return (
                "",
                "task_started",
                queue_completion._decode_cursor(cursor_value),
            )

        try:
            queue_manual_fence.init_table(conn)
            fence_count = queue_manual_fence.MAX_FENCE_RETIREMENTS_PER_TICK + 1
            for _ in range(fence_count):
                conn.execute(
                    """
                    INSERT INTO pane_submission_fences(
                      pane_id, cursor, created_at, updated_at
                    ) VALUES (?, ?, ?, ?)
                    """,
                    (
                        "pane-a",
                        json.dumps(cursor),
                        "2000-01-01T00:00:00Z",
                        "2000-01-01T00:00:00Z",
                    ),
                )
            queue_manual_fence._scan_completion = bounded_scan

            first = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "idle",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )

            self.assertEqual(first, ("waiting", "stale_manual_submissions_retiring"))
            self.assertEqual(scan_calls, 1)
            self.assertEqual(
                conn.execute(
                    "SELECT COUNT(*) FROM pane_submission_fences WHERE pane_id='pane-a'"
                ).fetchone()[0],
                1,
            )

            second = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "idle",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )

            self.assertEqual(second, ("ready", "stale_manual_submissions_retired"))
            self.assertEqual(scan_calls, 2)
            self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
        finally:
            queue_manual_fence._scan_completion = previous_scan
            conn.close()

    def test_aged_fence_scan_budget_does_not_skip_a_different_boundary(self) -> None:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        previous_scan = queue_manual_fence._scan_completion
        scan_calls = 0

        def bounded_scan(cursor_value, _pane):
            nonlocal scan_calls
            scan_calls += 1
            return (
                "",
                "task_started",
                queue_completion._decode_cursor(cursor_value),
            )

        try:
            queue_manual_fence.init_table(conn)
            for session_id in ("session-a", "session-b"):
                cursor = {
                    "version": 1,
                    "backend": "codex",
                    "session_id": session_id,
                    "source": "history",
                    "path": f"/tmp/{session_id}.jsonl",
                    "offset": 0,
                    "device": 1,
                    "inode": 1,
                    "anchor": "observed-prompt",
                    "activity_seen": True,
                    "submission_seen": True,
                    "terminal_seen": False,
                }
                conn.execute(
                    """
                    INSERT INTO pane_submission_fences(
                      pane_id, cursor, created_at, updated_at
                    ) VALUES (?, ?, ?, ?)
                    """,
                    (
                        "pane-a",
                        json.dumps(cursor),
                        "2000-01-01T00:00:00Z",
                        "2000-01-01T00:00:00Z",
                    ),
                )
            queue_manual_fence._scan_completion = bounded_scan

            first = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "idle",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )

            self.assertEqual(first, ("waiting", "manual_fence_scan_budget"))
            self.assertEqual(scan_calls, 1)
            self.assertEqual(
                conn.execute(
                    "SELECT COUNT(*) FROM pane_submission_fences"
                ).fetchone()[0],
                1,
            )

            second = queue_manual_fence.advance(
                conn,
                "pane-a",
                {"backend": "codex"},
                "idle",
                herdr_queue._now(),
                evidence_timeout_seconds=30,
            )

            self.assertEqual(second, ("ready", "stale_manual_submissions_retired"))
            self.assertEqual(scan_calls, 2)
        finally:
            queue_manual_fence._scan_completion = previous_scan
            conn.close()

    def test_manual_fence_timeout_retires_only_after_runtime_returns_idle(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_bytes(b"x" * 100)
            cursor = {
                "version": 1,
                "backend": "codex",
                "session_id": "session-a",
                "source": "history",
                "path": str(path),
                "offset": 0,
                "device": path.stat().st_dev,
                "inode": path.stat().st_ino,
                "anchor": "",
                "prompt_hash": queue_completion._prompt_hash("manual prompt"),
                "activity_seen": False,
                "submission_seen": False,
                "terminal_seen": False,
            }
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            previous_scan = queue_manual_fence._scan_completion
            calls = 0

            def bounded_scan(cursor_value, _pane):
                nonlocal calls
                calls += 1
                advanced = queue_completion._decode_cursor(cursor_value)
                advanced["offset"] = 50
                return "", "", advanced

            try:
                queue_manual_fence.init_table(conn)
                conn.execute(
                    """
                    INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (
                        "pane-a",
                        json.dumps(cursor),
                        "2000-01-01T00:00:00Z",
                        "2000-01-01T00:00:00Z",
                    ),
                )
                queue_manual_fence._scan_completion = bounded_scan

                state, _ = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "working",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(state, "waiting")
                self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))

                state, reason = queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                )
                self.assertEqual(
                    (state, reason),
                    ("ready", "stale_manual_submissions_retired"),
                )
                self.assertEqual(calls, 2)
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                queue_manual_fence._scan_completion = previous_scan
                conn.close()

    def test_model_picker_command_does_not_leave_a_manual_task_fence(self) -> None:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        previous_detect = queue_manual_fence._detect_active_turn
        try:
            queue_manual_fence.init_table(conn)
            queue_manual_fence._detect_active_turn = lambda _pane: (
                False,
                {
                    "version": 1,
                    "backend": "codex",
                    "session_id": "session-a",
                    "source": "history",
                    "path": "/tmp/session-a.jsonl",
                    "offset": 10,
                    "device": 1,
                    "inode": 2,
                    "anchor": "",
                    "active_turn_id": "",
                },
                "idle_turn",
            )

            queue_manual_fence.arm(
                conn,
                "pane-a",
                {"backend": "codex"},
                herdr_queue._now(),
                "/models",
            )

            self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
        finally:
            queue_manual_fence._detect_active_turn = previous_detect
            conn.close()

    def test_legacy_model_picker_fence_is_retired_instead_of_blocking_queue(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            cursor = {
                "version": 1,
                "backend": "codex",
                "session_id": "session-a",
                "source": "history",
                "path": str(path),
                "offset": 0,
                "device": path.stat().st_dev,
                "inode": path.stat().st_ino,
                "anchor": "",
                "prompt_hash": queue_completion._prompt_hash("/model"),
                "activity_seen": False,
                "submission_seen": False,
                "terminal_seen": False,
            }
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            previous_scan = queue_manual_fence._scan_completion
            try:
                queue_manual_fence.init_table(conn)
                conn.execute(
                    """
                    INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (
                        "pane-a",
                        json.dumps(cursor),
                        "2000-01-01T00:00:00Z",
                        "2000-01-01T00:00:00Z",
                    ),
                )
                queue_manual_fence._scan_completion = (
                    lambda cursor_value, _pane: (
                        "",
                        "",
                        queue_completion._decode_cursor(cursor_value),
                    )
                )

                self.assertEqual(
                    queue_manual_fence.advance(
                        conn,
                        "pane-a",
                        {"backend": "codex"},
                        "idle",
                        herdr_queue._now(),
                        evidence_timeout_seconds=30,
                    ),
                    ("ready", "local_control_retired"),
                )
                self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))
            finally:
                queue_manual_fence._scan_completion = previous_scan
                conn.close()

    def test_manual_fence_retires_old_identity_but_preserves_corruption_block(self) -> None:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        previous_scan = queue_manual_fence._scan_completion
        try:
            queue_manual_fence.init_table(conn)
            stale_count = queue_manual_fence.MAX_FENCE_RETIREMENTS_PER_TICK + 1
            for index in range(stale_count):
                evidence = (
                    "session_changed"
                    if index % 2 == 0
                    else "session_file_changed"
                )
                cursor = {
                    "version": 1,
                    "backend": "codex",
                    "session_id": evidence,
                    "path": f"/tmp/{evidence}.jsonl",
                }
                conn.execute(
                    """
                    INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    ("pane-a", json.dumps(cursor), herdr_queue._now(), herdr_queue._now()),
                )

            def stale_scan(cursor_value, _pane):
                previous = queue_completion._decode_cursor(cursor_value)
                return "needs_review", str(previous["session_id"]), previous

            queue_manual_fence._scan_completion = stale_scan
            self.assertEqual(
                queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                ),
                ("waiting", "stale_manual_submissions_retiring"),
            )
            self.assertEqual(
                conn.execute(
                    "SELECT COUNT(*) FROM pane_submission_fences WHERE pane_id='pane-a'"
                ).fetchone()[0],
                1,
            )
            self.assertEqual(
                queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                ),
                ("ready", "stale_manual_submissions_retired"),
            )
            self.assertFalse(queue_manual_fence.exists(conn, "pane-a"))

            corrupt = {
                "version": 1,
                "backend": "codex",
                "session_id": "source_truncated",
                "path": "/tmp/source-truncated.jsonl",
            }
            conn.execute(
                """
                INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (
                    "pane-a",
                    json.dumps(corrupt),
                    "2000-01-01T00:00:00Z",
                    "2000-01-01T00:00:00Z",
                ),
            )
            self.assertEqual(
                queue_manual_fence.advance(
                    conn,
                    "pane-a",
                    {"backend": "codex"},
                    "idle",
                    herdr_queue._now(),
                    evidence_timeout_seconds=30,
                ),
                ("blocked", "source_truncated"),
            )
            self.assertTrue(queue_manual_fence.exists(conn, "pane-a"))
        finally:
            queue_manual_fence._scan_completion = previous_scan
            conn.close()

    def test_real_backend_record_shapes_project_active_then_terminal(self) -> None:
        codex_active = [
            {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "t1"}},
            {"type": "event_msg", "payload": {"type": "user_message", "message": "work"}},
        ]
        self.assertIs(queue_completion._active_turn_from_records("codex", codex_active), True)
        self.assertIs(
            queue_completion._active_turn_from_records(
                "codex",
                codex_active + [
                    {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "t1"}},
                ],
            ),
            False,
        )
        yielded_continuation = [
            {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "old"}},
            {"type": "response_item", "payload": {
                "type": "custom_tool_call", "name": "exec", "call_id": "exec-1",
            }},
            {"type": "response_item", "payload": {
                "type": "custom_tool_call_output",
                "call_id": "exec-1",
                "output": "Script running with cell ID 799",
            }},
            {"type": "response_item", "payload": {
                "type": "custom_tool_call", "name": "wait", "call_id": "wait-1",
            }},
            {"type": "response_item", "payload": {
                "type": "custom_tool_call_output",
                "call_id": "wait-1",
                "output": "Process running with session ID 47955",
            }},
        ]
        self.assertIs(
            queue_completion._active_turn_from_records("codex", yielded_continuation),
            True,
        )
        self.assertIs(
            queue_completion._active_turn_from_records(
                "codex",
                yielded_continuation + [{
                    "type": "event_msg",
                    "payload": {"type": "task_complete", "turn_id": "continued"},
                }],
            ),
            False,
        )

        grok_active = [{"params": {"update": {
            "sessionUpdate": "hook_execution",
            "event_name": "user_prompt_submit",
            "prompt_id": "p1",
        }}}]
        self.assertIs(queue_completion._active_turn_from_records("grok", grok_active), True)
        self.assertIs(
            queue_completion._active_turn_from_records(
                "grok",
                grok_active + [{"params": {"update": {"sessionUpdate": "turn_completed"}}}],
            ),
            False,
        )

        claude_active = [{
            "type": "user",
            "origin": {"kind": "human"},
            "message": {"content": "work"},
        }]
        self.assertIs(queue_completion._active_turn_from_records("claude", claude_active), True)
        self.assertIs(
            queue_completion._active_turn_from_records(
                "claude",
                claude_active + [{"type": "system", "subtype": "turn_duration"}],
            ),
            False,
        )

    def test_incident_jsonl_tail_stays_active_until_task_complete(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            records = [
                {"type": "session_meta", "payload": {"id": "incident-session"}},
                {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "old-task"}},
                {"type": "event_msg", "payload": {"type": "user_message", "message": "old task"}},
            ]
            path.write_text(
                "".join(json.dumps(record) + "\n" for record in records),
                encoding="utf-8",
            )
            original = queue_completion._turn_boundary_cursor
            queue_completion._turn_boundary_cursor = lambda _pane: {
                "version": 1,
                "backend": "codex",
                "session_id": "incident-session",
                "path": str(path),
                "offset": path.stat().st_size,
                "device": path.stat().st_dev,
                "inode": path.stat().st_ino,
            }
            try:
                active, _, evidence = queue_completion._detect_active_turn({"backend": "codex"})
                self.assertEqual((active, evidence), (True, "active_turn"))
                with path.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps({
                        "type": "event_msg",
                        "payload": {"type": "task_complete", "turn_id": "old-task"},
                    }) + "\n")
                active, _, evidence = queue_completion._detect_active_turn({"backend": "codex"})
                self.assertEqual((active, evidence), (False, "idle_turn"))
            finally:
                queue_completion._turn_boundary_cursor = original

    def test_codex_turn_boundary_stays_armed_when_a_new_turn_starts(self) -> None:
        outcome, evidence, active, hint = queue_completion._turn_boundary_from_records(
            "codex",
            [
                {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "old"}},
                {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "manual"}},
            ],
        )
        self.assertEqual((outcome, evidence, active), ("", "", True))
        outcome, evidence, active, _ = queue_completion._turn_boundary_from_records(
            "codex",
            [{"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "manual"}}],
            active=active,
            failure_hint=hint,
        )
        self.assertEqual((outcome, evidence, active), ("completed", "task_complete", False))

    def test_grok_and_claude_turn_boundaries_require_terminal_records(self) -> None:
        grok = queue_completion._turn_boundary_from_records(
            "grok",
            [{"params": {"update": {"sessionUpdate": "tool_call"}}}],
        )
        self.assertEqual(grok[:3], ("", "", True))
        grok = queue_completion._turn_boundary_from_records(
            "grok",
            [{"params": {"update": {"sessionUpdate": "turn_completed", "stop_reason": "end_turn"}}}],
        )
        self.assertEqual(grok[:3], ("completed", "turn_completed:end_turn", False))

        claude = queue_completion._turn_boundary_from_records(
            "claude",
            [{"type": "assistant", "message": {"stop_reason": "end_turn"}}],
        )
        self.assertEqual(claude[:3], ("", "", True))
        claude = queue_completion._turn_boundary_from_records(
            "claude",
            [{"type": "system", "subtype": "turn_duration"}],
        )
        self.assertEqual(claude[:3], ("completed", "system:turn_duration", False))

    def test_evidence_timeout_requires_a_continuous_outage(self) -> None:
        cursor = {}
        self.assertEqual(herdr_queue._track_evidence_gap(cursor, "source_unavailable"), 0)
        cursor["evidence_missing_since"] = __import__("time").time() - 31
        self.assertGreaterEqual(herdr_queue._track_evidence_gap(cursor, "source_unavailable"), 30)
        self.assertEqual(herdr_queue._track_evidence_gap(cursor, ""), 0)
        self.assertEqual(cursor["evidence_missing_since"], 0)

    def test_codex_binds_anchor_to_the_queued_prompt_hash(self) -> None:
        wanted = "queued prompt"
        records = [
            {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn-a"}},
            {"type": "event_msg", "payload": {"type": "user_message", "message": "manual prompt"}},
            {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn-a"}},
        ]
        outcome, _, anchor, candidate, _, _ = herdr_queue._completion_from_records(
            "codex",
            records,
            prompt_hash=herdr_queue._prompt_hash(wanted),
        )
        self.assertEqual((outcome, anchor, candidate), ("", "", ""))

        outcome, evidence, anchor, _, _, _ = herdr_queue._completion_from_records(
            "codex",
            [
                {"type": "event_msg", "payload": {"type": "user_message", "message": wanted}},
                {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn-a"}},
            ],
            prompt_hash=herdr_queue._prompt_hash(wanted),
            candidate=candidate,
        )
        self.assertEqual((outcome, evidence, anchor), ("completed", "task_complete", "turn-a"))

    def test_codex_ignores_completed_unmatched_turns_before_the_target_prompt(self) -> None:
        wanted = "queued prompt"
        outcome, evidence, anchor, _, _, _ = herdr_queue._completion_from_records(
            "codex",
            [
                {"type": "event_msg", "payload": {
                    "type": "task_started", "turn_id": "old-turn",
                }},
                {"type": "event_msg", "payload": {
                    "type": "user_message", "message": "older manual prompt",
                }},
                {"type": "event_msg", "payload": {
                    "type": "task_complete", "turn_id": "old-turn",
                }},
                {"type": "event_msg", "payload": {
                    "type": "task_started", "turn_id": "target-turn",
                }},
                {"type": "event_msg", "payload": {
                    "type": "user_message", "message": wanted,
                }},
                {"type": "event_msg", "payload": {
                    "type": "task_complete", "turn_id": "target-turn",
                }},
            ],
            prompt_hash=herdr_queue._prompt_hash(wanted),
        )
        self.assertEqual((outcome, evidence, anchor), (
            "completed",
            "task_complete",
            "target-turn",
        ))

    def test_codex_binds_prompt_when_user_message_precedes_task_started(self) -> None:
        wanted = "queued prompt"
        outcome, evidence, anchor, _, _, _ = herdr_queue._completion_from_records(
            "codex",
            [
                {"type": "event_msg", "payload": {"type": "user_message", "message": wanted}},
                {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn-a"}},
                {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn-a"}},
            ],
            prompt_hash=herdr_queue._prompt_hash(wanted),
        )
        self.assertEqual((outcome, evidence, anchor), ("completed", "task_complete", "turn-a"))

    def test_codex_binds_prompt_when_task_started_is_omitted(self) -> None:
        wanted = "queued prompt"
        outcome, evidence, anchor, _, _, _ = herdr_queue._completion_from_records(
            "codex",
            [
                {"type": "event_msg", "payload": {"type": "user_message", "message": wanted}},
                {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn-a"}},
            ],
            prompt_hash=herdr_queue._prompt_hash(wanted),
        )
        self.assertEqual((outcome, evidence, anchor), ("completed", "task_complete", "turn-a"))

    def test_codex_restarted_turn_fails_closed_instead_of_hanging(self) -> None:
        outcome, evidence, anchor, _, _, hint = herdr_queue._completion_from_records(
            "codex",
            [
                {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn-a"}},
                {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn-b"}},
                {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn-b"}},
            ],
        )
        self.assertEqual(outcome, "needs_review")
        self.assertEqual(evidence, "concurrent_or_restarted_turn")
        self.assertEqual(anchor, "turn-a")
        self.assertEqual(hint, "concurrent_or_restarted_turn")

    def test_codex_requires_matching_started_turn(self) -> None:
        records = [
            {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn-a"}},
            {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn-b"}},
        ]
        outcome, _, anchor, candidate, parts, hint = herdr_queue._completion_from_records("codex", records)
        self.assertEqual((outcome, anchor), ("", "turn-a"))
        outcome, evidence, anchor, _, _, _ = herdr_queue._completion_from_records(
            "codex",
            [{"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn-a"}}],
            anchor,
            candidate=candidate,
            prompt_parts=parts,
            failure_hint=hint,
        )
        self.assertEqual((outcome, evidence, anchor), ("completed", "task_complete", "turn-a"))

    def test_grok_requires_matching_prompt_id(self) -> None:
        records = [
            {"params": {"update": {
                "sessionUpdate": "hook_execution",
                "event_name": "user_prompt_submit",
                "prompt_id": "prompt-a",
            }}},
            {"params": {"update": {
                "sessionUpdate": "turn_completed",
                "prompt_id": "prompt-b",
                "stop_reason": "end_turn",
            }}},
        ]
        outcome, _, anchor, _, _, _ = herdr_queue._completion_from_records("grok", records)
        self.assertEqual((outcome, anchor), ("", "prompt-a"))

    def test_grok_accepts_legacy_turn_completed_without_prompt_id(self) -> None:
        outcome, evidence, anchor, *_ = herdr_queue._completion_from_records(
            "grok",
            [{"params": {"update": {"sessionUpdate": "turn_completed", "stop_reason": "end_turn"}}}],
            "prompt-a",
            candidate="prompt-a",
        )
        self.assertEqual((outcome, evidence, anchor), ("completed", "turn_completed:end_turn", "prompt-a"))

    def test_claude_ignores_early_end_turn_and_waits_for_turn_duration(self) -> None:
        records = [
            {
                "type": "user",
                "promptId": "prompt-a",
                "origin": {"kind": "human"},
                "message": {"role": "user", "content": "do work"},
            },
            {"type": "assistant", "message": {"role": "assistant", "stop_reason": "end_turn"}},
        ]
        outcome, _, anchor, candidate, parts, hint = herdr_queue._completion_from_records("claude", records)
        self.assertEqual((outcome, anchor), ("", "prompt-a"))
        outcome, evidence, anchor, _, _, _ = herdr_queue._completion_from_records(
            "claude",
            [{"type": "system", "subtype": "turn_duration"}],
            anchor,
            candidate=candidate,
            prompt_parts=parts,
            failure_hint=hint,
        )
        self.assertEqual((outcome, evidence), ("completed", "system:turn_duration"))

    def test_claude_refusal_finishes_as_needs_review(self) -> None:
        records = [
            {
                "type": "user",
                "promptId": "prompt-a",
                "origin": {"kind": "human"},
                "message": {"role": "user", "content": "do work"},
            },
            {"type": "assistant", "message": {"role": "assistant", "stop_reason": "refusal"}},
            {"type": "system", "subtype": "turn_duration"},
        ]
        outcome, evidence, *_ = herdr_queue._completion_from_records("claude", records)
        self.assertEqual((outcome, evidence), ("needs_review", "assistant_stop:refusal"))

    def test_claude_content_block_list_anchors_queued_prompt(self) -> None:
        prompt = "queued task text"
        records = [
            {
                "type": "user",
                "promptId": "prompt-list",
                "origin": {"kind": "human"},
                "message": {
                    "role": "user",
                    "content": [{"type": "text", "text": prompt}],
                },
            },
            {"type": "system", "subtype": "turn_duration"},
        ]
        outcome, evidence, anchor, *_ = herdr_queue._completion_from_records(
            "claude",
            records,
            prompt_hash=herdr_queue._prompt_hash(prompt),
        )
        self.assertEqual(
            (outcome, evidence, anchor),
            ("completed", "system:turn_duration", "prompt-list"),
        )

    def test_claude_multi_block_content_matches_on_joined_or_single_block(self) -> None:
        prompt = "primary task"
        records = [
            {
                "type": "user",
                "promptId": "prompt-multi",
                "origin": {"kind": "human"},
                "message": {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {"type": "text", "text": "attachment note"},
                    ],
                },
            },
            {"type": "system", "subtype": "turn_duration"},
        ]
        outcome, _, anchor, *_ = herdr_queue._completion_from_records(
            "claude",
            records,
            prompt_hash=herdr_queue._prompt_hash(prompt),
        )
        self.assertEqual((outcome, anchor), ("completed", "prompt-multi"))

    def test_claude_tool_result_user_record_never_anchors(self) -> None:
        records = [
            {
                "type": "user",
                "promptId": "prompt-tool",
                "origin": {"kind": "human"},
                "message": {
                    "role": "user",
                    "content": [{"type": "tool_result", "content": "queued task text"}],
                },
            },
            {"type": "system", "subtype": "turn_duration"},
        ]
        outcome, _, anchor, *_ = herdr_queue._completion_from_records(
            "claude",
            records,
            prompt_hash=herdr_queue._prompt_hash("queued task text"),
        )
        self.assertEqual((outcome, anchor), ("", ""))

    def test_steady_codex_scan_reuses_resolved_path(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "rollout.jsonl"
            path.write_text("", encoding="utf-8")
            stat = path.stat()
            cursor = {
                "version": 1,
                "backend": "codex",
                "session_id": "session-a",
                "source": "history",
                "path": str(path),
                "offset": 0,
                "device": stat.st_dev,
                "inode": stat.st_ino,
                "anchor": "",
                "prompt_hash": herdr_queue._prompt_hash("queued prompt"),
            }
            original = queue_completion._completion_cursor
            queue_completion._completion_cursor = lambda _pane: (_ for _ in ()).throw(
                AssertionError("steady-state scan must not re-resolve the session catalog")
            )
            try:
                outcome, _, _ = herdr_queue._scan_completion(cursor, {
                    "backend": "codex",
                    "agent_session_kind": "id",
                    "agent_session_value": "session-a",
                })
            finally:
                queue_completion._completion_cursor = original
            self.assertEqual(outcome, "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
