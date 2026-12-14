#!/usr/bin/env python3
"""Comprehensive tests for the cross-device Active Task Board and multi-CLI summarizer."""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from fastapi import FastAPI
from fastapi.testclient import TestClient

from agent_backends.agy import AgyBackend
from agent_backends.base import SessionRef
from agent_backends.claude import ClaudeBackend
from agent_backends.codex import CodexBackend
from agent_backends.registry import AgentBackendRegistry
from events.bus import EventBus
from routers.runtime import build_runtime_router
from services.agent_board import (
    AgentBoardService,
    AgentBoardStore,
    clean_task_prompt,
    is_trivial_reply,
    pick_task_summary_from_messages,
)
from storage.target_store import TargetStore


class _BrokenBackend:
    backend_id = "broken"

    def resolve_session(self, pane):
        raise RuntimeError("corrupted backend state")

    def read_transcript(self, session, limit=40):
        raise RuntimeError("should not reach")


class _StubBackend:
    def __init__(self, backend_id: str, session_id: str, messages: list[dict], state: dict, chat_path: Path | None = None):
        self.backend_id = backend_id
        self._session_id = session_id
        self._messages = messages
        self._state = state
        self._chat_path = chat_path

    def resolve_session(self, pane):
        if pane.agent_session_value != self._session_id:
            return None
        return SessionRef(
            backend=self.backend_id,
            session_id=self._session_id,
            session_dir=str(self._chat_path.parent) if self._chat_path else "",
            cwd=pane.cwd,
            chat_history=str(self._chat_path) if self._chat_path else "",
        )

    def read_transcript(self, session, limit=40):
        return {"messages": self._messages, "state": self._state}


class _FakeTerminal:
    def __init__(self, panes: list[dict]):
        self._panes = panes

    async def snapshot(self):
        return {
            "default_runtime": "herdr",
            "named_session": "remote-code",
            "primary_session": "remote-code",
            "runtimes": [{"runtime": "herdr", "panes": self._panes}],
        }


class AgentBoardTests(unittest.TestCase):
    def test_clean_prompt_and_skip_trivial_confirmations(self):
        raw = (
            "<USER_REQUEST>\n"
            "请看最新截图（下列路径顺序依次对应截图 1、截图 2……）：\n"
            "/Users/dev/workspace/Screenshot/mini-20261205-1.png\n"
            "把左下角 Agents 区域改成活跃任务看板，支持手机端查看\n"
            "</USER_REQUEST>\n"
            "<ADDITIONAL_METADATA>\nThe current local time is 14:30\n</ADDITIONAL_METADATA>"
        )
        cleaned = clean_task_prompt(raw)
        self.assertEqual(cleaned, "把左下角 Agents 区域改成活跃任务看板，支持手机端查看")
        self.assertFalse(is_trivial_reply(cleaned))

        for short in ("好的", "可以", "行", "继续", "开始搞吧", "ok", "1", "2.", "yes", "收到"):
            with self.subTest(short=short):
                self.assertTrue(is_trivial_reply(short))

        summary, latest_uid = pick_task_summary_from_messages([
            {"id": "u1", "role": "user", "kind": "text", "text": "排查搬瓦工节点分流并修复模板"},
            {"id": "a1", "role": "assistant", "kind": "text", "text": "方案如下，确认吗？"},
            {"id": "u2", "role": "user", "kind": "text", "text": "好的"},
            {"id": "a2", "role": "assistant", "kind": "text", "text": "开始执行。"},
            {"id": "u3", "role": "user", "kind": "text", "text": "1"},
        ])
        self.assertEqual(summary, "排查搬瓦工节点分流并修复模板")
        self.assertEqual(latest_uid, "u3")

        # Falls back to short message only if every prompt is trivial
        only_short, uid_short = pick_task_summary_from_messages([
            {"id": "u9", "role": "user", "kind": "text", "text": "继续"},
        ])
        self.assertEqual(only_short, "继续")
        self.assertEqual(uid_short, "u9")

    def test_cross_device_away_for_eight_hours_keeps_unread_then_auto_hides_after_seen(self):
        with tempfile.TemporaryDirectory() as tmp:
            store_path = Path(tmp) / "agent-board.json"
            chat_file = Path(tmp) / "chat.jsonl"
            chat_file.write_text("{}", encoding="utf-8")

            t0 = 1_700_000_000.0
            os.utime(chat_file, (t0, t0))

            stub = _StubBackend(
                "grok",
                "sess-1",
                messages=[
                    {"id": "u-old", "role": "user", "kind": "text", "text": "旧任务"},
                    {"id": "a-old", "role": "assistant", "kind": "text", "text": "已做完"},
                ],
                state={"status": "idle", "tail": "done", "busy": False},
                chat_path=chat_file,
            )
            reg = AgentBackendRegistry()
            reg.register(stub)
            store = AgentBoardStore(store_path)
            svc = AgentBoardService(reg, store, recent_window_seconds=3600)

            pane_idle = {
                "id": "herdr:remote-code:w1:p1",
                "backend": "grok",
                "cwd": tmp,
                "status": "idle",
                "agent_session_kind": "id",
                "agent_session_value": "sess-1",
            }
            # 1. Cold start: existing idle pane must NOT spam unread
            b0 = svc.build_board([pane_idle], now=t0)
            p0 = b0["panes"]["herdr:remote-code:w1:p1"]
            self.assertEqual(p0["bucket"], "idle_hidden")
            self.assertFalse(p0["unread"])
            self.assertFalse(p0["visible"])

            # 2. User sends task on desktop and leaves house
            store.record_user_send("herdr:remote-code:w1:p1", now=t0 + 60)
            b1 = svc.build_board([{**pane_idle, "status": "working"}], now=t0 + 65)
            self.assertEqual(b1["panes"]["herdr:remote-code:w1:p1"]["bucket"], "working")

            # 3. Task finishes 5 min later; user opens phone 8 HOURS later!
            stub._messages.append({"id": "u-new", "role": "user", "kind": "text", "text": "优化手机端看板排版"})
            stub._messages.append({"id": "a-new", "role": "assistant", "kind": "text", "text": "全部改完了"})
            chat_file.write_text('{"v":2}', encoding="utf-8")
            os.utime(chat_file, (t0 + 360, t0 + 360))

            t_phone = t0 + 8 * 3600
            # Simulate process restart / fresh store reload from disk
            reloaded_store = AgentBoardStore(store_path)
            reloaded_svc = AgentBoardService(reg, reloaded_store, recent_window_seconds=3600)
            b_phone = reloaded_svc.build_board([pane_idle], now=t_phone)
            p_phone = b_phone["panes"]["herdr:remote-code:w1:p1"]
            self.assertEqual(p_phone["bucket"], "unread_done")
            self.assertTrue(p_phone["unread"])
            self.assertTrue(p_phone["visible"])
            self.assertEqual(p_phone["task_summary"], "优化手机端看板排版")

            # 4. User opens the pane on phone -> marks seen -> stays visible as 'recent' for 1h
            reloaded_store.apply_action("herdr:remote-code:w1:p1", "seen", turn_id="u-new", now=t_phone + 10)
            b_seen = reloaded_svc.build_board([pane_idle], now=t_phone + 1800)  # 30 min later
            p_seen = b_seen["panes"]["herdr:remote-code:w1:p1"]
            self.assertEqual(p_seen["bucket"], "recent")
            self.assertFalse(p_seen["unread"])
            self.assertTrue(p_seen["visible"])

            # 5. 65 min after viewing -> automatically tucks into idle_hidden
            b_expired = reloaded_svc.build_board([pane_idle], now=t_phone + 3900)
            p_expired = b_expired["panes"]["herdr:remote-code:w1:p1"]
            self.assertEqual(p_expired["bucket"], "idle_hidden")
            self.assertFalse(p_expired["visible"])

            # 6. Pin keeps it visible even 24h later; dismiss hides it immediately
            reloaded_store.apply_action("herdr:remote-code:w1:p1", "pin", now=t_phone + 4000)
            b_pin = reloaded_svc.build_board([pane_idle], now=t_phone + 90_000)
            self.assertEqual(b_pin["panes"]["herdr:remote-code:w1:p1"]["bucket"], "pinned")
            self.assertTrue(b_pin["panes"]["herdr:remote-code:w1:p1"]["visible"])

            reloaded_store.apply_action("herdr:remote-code:w1:p1", "dismiss", now=t_phone + 90_100)
            b_dismiss = reloaded_svc.build_board([pane_idle], now=t_phone + 90_105)
            self.assertEqual(b_dismiss["panes"]["herdr:remote-code:w1:p1"]["bucket"], "idle_hidden")
            self.assertFalse(b_dismiss["panes"]["herdr:remote-code:w1:p1"]["visible"])

    def test_terminal_initiated_completion_without_web_poll_still_becomes_unread(self):
        """Even if a user triggered work in raw terminal and never polled while busy,
        a newer finished turn in transcript must surface as unread_done."""
        with tempfile.TemporaryDirectory() as tmp:
            store_path = Path(tmp) / "board.json"
            chat_file = Path(tmp) / "hist.jsonl"
            chat_file.write_text("1", encoding="utf-8")
            t0 = 1_700_050_000.0
            os.utime(chat_file, (t0 - 100, t0 - 100))

            stub = _StubBackend(
                "kimi",
                "k-1",
                messages=[
                    {"id": "k-u1", "role": "user", "kind": "text", "text": "旧对话"},
                    {"id": "k-a1", "role": "assistant", "kind": "text", "text": "完成"},
                ],
                state={"status": "idle", "tail": "done", "busy": False},
                chat_path=chat_file,
            )
            reg = AgentBackendRegistry()
            reg.register(stub)
            svc = AgentBoardService(reg, AgentBoardStore(store_path))
            pane = {
                "id": "herdr:remote-code:w2:p1",
                "backend": "kimi",
                "cwd": tmp,
                "status": "idle",
                "agent_session_kind": "id",
                "agent_session_value": "k-1",
            }
            # Initial baseline
            self.assertEqual(svc.build_board([pane], now=t0)["panes"][pane["id"]]["bucket"], "idle_hidden")

            # User ran a new turn directly in terminal and it already completed
            stub._messages.extend([
                {"id": "k-u2", "role": "user", "kind": "text", "text": "审计数据库索引性能"},
                {"id": "k-a2", "role": "assistant", "kind": "text", "text": "报告已生成"},
            ])
            chat_file.write_text("12", encoding="utf-8")
            os.utime(chat_file, (t0 + 500, t0 + 500))

            after = svc.build_board([pane], now=t0 + 5 * 3600)["panes"][pane["id"]]
            self.assertEqual(after["bucket"], "unread_done")
            self.assertTrue(after["unread"])
            self.assertEqual(after["task_summary"], "审计数据库索引性能")

    def test_multi_cli_agy_codex_claude_terminal_and_broken_isolation(self):
        """All real CLI backends + terminal + a broken backend coexist without errors."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # 1. Real agy transcript (busy with update_steps + trivial confirmation)
            agy_logs = root / "agy" / "brain" / "agy-s1" / ".system_generated" / "logs"
            agy_logs.mkdir(parents=True)
            (agy_logs / "transcript_full.jsonl").write_text(
                "\n".join([
                    json.dumps({"step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "<USER_REQUEST>\n实现多 CLI 活跃任务看板\n</USER_REQUEST>"}),
                    json.dumps({"step_index": 1, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "确认吗？"}),
                    json.dumps({"step_index": 2, "type": "USER_INPUT", "status": "DONE", "content": "<USER_REQUEST>\n开始搞吧\n</USER_REQUEST>"}),
                    json.dumps({
                        "step_index": 3,
                        "type": "PLANNER_RESPONSE",
                        "status": "DONE",
                        "tool_calls": [
                            {
                                "name": "update_steps",
                                "args": {
                                    "steps": [
                                        {"status": "done", "title": "设计架构"},
                                        {"status": "in_progress", "title": "运行多 CLI 测试"},
                                        {"status": "pending", "title": "上线发布"},
                                    ]
                                },
                            },
                            {"name": "run_command", "args": {"CommandLine": "pytest"}},
                        ],
                    }),
                ]) + "\n",
                encoding="utf-8",
            )
            # 2. Real agy session with no user prompts yet -> falls back to conversation_summaries.db
            agy_empty_logs = root / "agy" / "brain" / "agy-s2" / ".system_generated" / "logs"
            agy_empty_logs.mkdir(parents=True)
            (agy_empty_logs / "transcript_full.jsonl").write_text("", encoding="utf-8")
            db_path = root / "agy" / "conversation_summaries.db"
            conn = sqlite3.connect(db_path)
            conn.execute(
                "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, last_modified_time INTEGER)"
            )
            conn.execute(
                "INSERT INTO conversation_summaries VALUES (?, ?, ?)",
                ("agy-s2", "Bwg 流量恢复节点切换总控", 1_700_000_000),
            )
            conn.commit()
            conn.close()

            # 3. Real Claude transcript
            claude_cwd = root / "proj-claude"
            claude_cwd.mkdir()
            encoded = os.path.abspath(str(claude_cwd)).replace("/", "-")
            claude_hist = root / "claude_projects" / encoded / "cl-s1.jsonl"
            claude_hist.parent.mkdir(parents=True)
            claude_hist.write_text(
                "\n".join([
                    json.dumps({"type": "user", "uuid": "c1", "message": {"role": "user", "content": "重构钱包地址导出模块"}}),
                    json.dumps({"type": "assistant", "uuid": "c2", "message": {"role": "assistant", "content": [{"type": "text", "text": "已完成重构"}]}}),
                ]) + "\n",
                encoding="utf-8",
            )

            # 4. Real Codex rollout
            codex_root = root / "codex_sessions"
            codex_file = codex_root / "2026" / "12" / "05" / "rollout-2026-12-05T10-00-00-019f0000-0000-7000-8000-000000000001.jsonl"
            codex_file.parent.mkdir(parents=True)
            codex_file.write_text(
                "\n".join([
                    json.dumps({"type": "session_meta", "payload": {"id": "019f0000-0000-7000-8000-000000000001", "cwd": str(root)}}),
                    json.dumps({"type": "event_msg", "payload": {"type": "user_message", "message": "检查东京采集机磁盘告警"}}),
                    json.dumps({"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "t1"}}),
                ]) + "\n",
                encoding="utf-8",
            )

            reg = AgentBackendRegistry()
            reg.register(AgyBackend())
            reg.register(ClaudeBackend(projects_root=root / "claude_projects"))
            reg.register(CodexBackend(sessions_root=codex_root))
            reg.register(_BrokenBackend())

            svc = AgentBoardService(reg, AgentBoardStore(root / "board.json"))
            panes = [
                {
                    "id": "herdr:remote-code:w1:p1",
                    "backend": "agy",
                    "cwd": str(root),
                    "status": "working",
                    "agent_session_kind": "id",
                    "agent_session_value": "agy-s1",
                },
                {
                    "id": "herdr:remote-code:w1:p2",
                    "backend": "agy",
                    "cwd": str(root),
                    "status": "blocked",
                    "agent_session_kind": "id",
                    "agent_session_value": "agy-s2",
                },
                {
                    "id": "herdr:remote-code:w2:p1",
                    "backend": "claude",
                    "cwd": str(claude_cwd),
                    "status": "idle",
                    "agent_session_kind": "id",
                    "agent_session_value": "cl-s1",
                },
                {
                    "id": "herdr:remote-code:w3:p1",
                    "backend": "codex",
                    "cwd": str(root),
                    "status": "idle",
                    "agent_session_kind": "id",
                    "agent_session_value": "019f0000-0000-7000-8000-000000000001",
                },
                {
                    "id": "herdr:remote-code:w4:p1",
                    "backend": "terminal",
                    "cwd": str(root),
                    "status": "idle",
                    "title": "zsh",
                },
                {
                    "id": "herdr:remote-code:w5:p1",
                    "backend": "broken",
                    "cwd": str(root),
                    "status": "idle",
                    "title": "deploy-script",
                },
            ]
            with mock.patch("agent_backends.agy.agy_home", return_value=root / "agy"):
                board = svc.build_board(
                    panes,
                    active_queue_pane_ids={"herdr:remote-code:w3:p1"},
                    now=time.time(),
                )

            p_agy1 = board["panes"]["herdr:remote-code:w1:p1"]
            self.assertEqual(p_agy1["bucket"], "working")
            self.assertEqual(p_agy1["task_summary"], "实现多 CLI 活跃任务看板")
            self.assertEqual(p_agy1["step_progress"], "1/3 步")
            self.assertEqual(p_agy1["active_step"], "运行多 CLI 测试")

            p_agy2 = board["panes"]["herdr:remote-code:w1:p2"]
            self.assertEqual(p_agy2["bucket"], "needs_attention")
            self.assertEqual(p_agy2["task_summary"], "Bwg 流量恢复节点切换总控")

            p_claude = board["panes"]["herdr:remote-code:w2:p1"]
            self.assertEqual(p_claude["task_summary"], "重构钱包地址导出模块")

            # Codex pane has an active simple queue -> stays in 'working'
            p_codex = board["panes"]["herdr:remote-code:w3:p1"]
            self.assertEqual(p_codex["bucket"], "working")
            self.assertTrue(p_codex["has_active_queue"])
            self.assertEqual(p_codex["task_summary"], "检查东京采集机磁盘告警")

            # Generic terminal 'zsh' title is cleared instead of showing 'zsh'
            p_term = board["panes"]["herdr:remote-code:w4:p1"]
            self.assertEqual(p_term["task_summary"], "")

            # Broken backend fails gracefully and preserves window title fallback
            p_broken = board["panes"]["herdr:remote-code:w5:p1"]
            self.assertEqual(p_broken["task_summary"], "deploy-script")

    def test_runtime_board_http_routes_and_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            app = FastAPI()
            fake_term = _FakeTerminal([
                {
                    "id": "herdr:remote-code:w1:p1",
                    "backend": "terminal",
                    "cwd": str(root),
                    "status": "idle",
                    "title": "日志监控",
                }
            ])
            app.include_router(
                build_runtime_router(
                    fake_term,
                    EventBus(queue_size=16),
                    TargetStore(root / "target.json"),
                )
            )
            client = TestClient(app)

            res = client.get("/term/runtime/board")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.headers.get("cache-control"), "no-store")
            body = res.json()
            self.assertTrue(body["ok"])
            self.assertEqual(body["panes"]["herdr:remote-code:w1:p1"]["task_summary"], "日志监控")

            pin_res = client.post(
                "/term/runtime/board/action",
                json={"pane_id": "herdr:remote-code:w1:p1", "action": "pin"},
            )
            self.assertEqual(pin_res.status_code, 200)
            self.assertTrue(pin_res.json()["entry"]["pinned"])

            res2 = client.get("/term/runtime/board")
            self.assertEqual(res2.json()["panes"]["herdr:remote-code:w1:p1"]["bucket"], "pinned")

            bad = client.post(
                "/term/runtime/board/action",
                json={"pane_id": "herdr:remote-code:w1:p1", "action": "drop_table"},
            )
            self.assertEqual(bad.status_code, 422)


if __name__ == "__main__":
    unittest.main(verbosity=2)
