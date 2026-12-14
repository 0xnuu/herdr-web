#!/usr/bin/env python3
"""OpenCode root-session isolation and mutable SQLite completion regressions."""
import json
import sqlite3
import sys
import tempfile
import unittest
from dataclasses import replace, asdict
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "file-server"))
from agent_backends.opencode import BACKEND, database
from runtime.models import RuntimePane
from services.queue_completion import _completion_cursor, _scan_completion, _prompt_hash, _detect_active_turn


class OpenCodeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "opencode.db"
        self.conn = sqlite3.connect(self.path)
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,title TEXT,parent_id TEXT,time_created INTEGER,time_updated INTEGER,revert TEXT);
            CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);
            CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);
        """)
        for sid in ["ses_root", "ses_other"]:
            self.conn.execute("INSERT INTO session VALUES (?,?,'title',NULL,1,1,NULL)", (sid,self.temp.name))
        self.conn.commit()
        self.pane = RuntimePane(id="herdr:test:p1",runtime="herdr",runtime_session="test",native_pane_id="p1",workspace_id="w1",tab_id="t1",cwd=self.temp.name,command="opencode",backend="opencode",agent_session_kind="id",agent_session_value="ses_root")
        self.patch = patch("agent_backends.opencode.database_path", return_value=self.path)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def message(self, mid, role, text, sid="ses_root", **data):
        self.conn.execute("INSERT INTO message VALUES (?,?,1,1,?)", (mid,sid,json.dumps({"role":role,**data})))
        self.conn.execute("INSERT INTO part VALUES (?,?,?,1,1,?)", ("part_"+mid,mid,sid,json.dumps({"type":"text","text":text})))
        self.conn.commit()

    def complete(self, mid):
        self.conn.execute("UPDATE message SET data=?,time_updated=2 WHERE id=?", (json.dumps({"role":"assistant","parentID":"u1","time":{"completed":2},"finish":"stop"}),mid))
        self.conn.commit()

    def test_error_without_text_is_visible_and_blocked(self):
        from services.queue_completion_opencode import activity
        self.message("u1", "user", "test")
        self.message("a1", "assistant", "", parentID="u1", error={"name":"APIError", "data":{"message":"fixture capacity error"}}, time={"completed":2})
        session = BACKEND.resolve_session(self.pane)
        result = BACKEND.read_transcript(session)
        errors = [m for m in result['messages'] if m.get('severity') == 'error']
        self.assertEqual(len(errors), 1)
        self.assertIn('fixture capacity error', errors[0]['text'])
        self.assertEqual(result['state']['status'], 'blocked')
        self.assertFalse(result['state']['busy'])
        self.assertEqual(activity(session)['status'], 'blocked')
        self.message("u2", "user", "retry")
        self.assertEqual(activity(session)['status'], 'working')

    def test_identity_required_and_cwd_validated(self):
        self.assertIsNotNone(BACKEND.resolve_session(self.pane))
        self.assertIsNone(BACKEND.resolve_session(replace(self.pane,agent_session_value="")))
        self.assertIsNone(BACKEND.resolve_session(replace(self.pane,cwd="/elsewhere")))
        with database(self.path) as conn:
            with self.assertRaises(sqlite3.OperationalError):
                conn.execute("DELETE FROM session")

    def test_custom_data_directory_uses_exact_foreground_process_database(self):
        from types import SimpleNamespace
        self.patch.stop()
        pane = replace(self.pane, agent_process_id="12345")
        with patch("agent_backends.opencode.database_path", return_value=self.path.parent / "missing.db"), patch(
            "subprocess.run", return_value=SimpleNamespace(returncode=0, stdout="p12345\nn" + str(self.path) + "\n")
        ):
            session = BACKEND.resolve_session(pane)
            self.assertIsNotNone(session)
            self.assertEqual(session.chat_history, str(self.path.resolve()))
            self.assertIsNone(BACKEND.resolve_session(replace(pane, agent_session_value="ses_missing")))

    def test_ambiguous_process_databases_never_guess(self):
        from types import SimpleNamespace
        with patch("subprocess.run", return_value=SimpleNamespace(returncode=0, stdout="n/tmp/one/opencode.db\nn/tmp/two/opencode.db\n")):
            self.assertIsNone(BACKEND.resolve_session(replace(self.pane, agent_process_id="23456")))

    def test_completion_observes_updated_row_and_excludes_sibling_and_tool_step(self):
        pane = asdict(self.pane)
        cursor = _completion_cursor(pane)
        cursor["prompt_hash"] = _prompt_hash("task one")
        self.message("other", "user", "task one", sid="ses_other")
        self.message("other_a", "assistant", "done", sid="ses_other", parentID="other", time={"completed":2},finish="stop")
        self.assertEqual(_scan_completion(cursor,pane)[0], "")
        self.message("u1", "user", "task one")
        self.message("a1", "assistant", "tool running", parentID="u1", time={"completed":1},finish="tool-calls")
        result, _, advanced = _scan_completion(cursor,pane)
        self.assertEqual(result, "")
        self.assertEqual(advanced["anchor"], "u1")
        self.assertTrue(_detect_active_turn(pane)[0])
        self.complete("a1")
        self.assertEqual(_scan_completion(advanced,pane)[0], "completed")
        self.assertFalse(_detect_active_turn(pane)[0])

    def test_session_rotation_requires_review_except_explicit_reset(self):
        cursor = _completion_cursor(asdict(self.pane))
        other = asdict(replace(self.pane,agent_session_value="ses_other"))
        self.assertEqual(_scan_completion(cursor,other)[:2], ("needs_review","session_changed"))
        self.assertEqual(_scan_completion(cursor,other,allow_session_reset=True)[0], "completed")

    def test_first_prompt_can_bind_a_newly_created_native_session(self):
        previous = _completion_cursor(asdict(replace(self.pane, agent_session_kind="", agent_session_value="")))
        self.assertFalse(previous["session_id"])
        previous["prompt_hash"] = _prompt_hash("first task")
        self.message("u1", "user", "first task")
        self.message("a1", "assistant", "done", parentID="u1", time={"completed":2}, finish="stop")
        outcome, _, advanced = _scan_completion(previous, asdict(self.pane))
        self.assertEqual(outcome, "completed")
        self.assertEqual(advanced["session_id"], "ses_root")

    def test_consumed_first_turn_cannot_release_second_manual_submission(self):
        pane = asdict(self.pane)
        baseline = _completion_cursor(pane)
        baseline["accept_any_prompt"] = True
        self.message("u1", "user", "same prompt")
        self.message("a1", "assistant", "done", parentID="u1", time={"completed":2}, finish="stop")
        first = _scan_completion(baseline, pane)
        self.assertEqual(first[0], "completed")
        for field in ("excluded_turn_ids", "consumed_turn_ids", "preserve_prompt_exclusions"):
            second = {**baseline, field: [first[2]["anchor"]]}
            self.assertEqual(_scan_completion(second, pane)[0], "", field)
        second = {**baseline, "excluded_turn_ids": ["u1"]}
        self.message("u2", "user", "same prompt")
        self.assertEqual(_scan_completion(second, pane)[0], "")
        self.message("a2", "assistant", "done", parentID="u2", time={"completed":3}, finish="stop")
        result = _scan_completion(second, pane)
        self.assertEqual(result[0], "completed")
        self.assertEqual(result[2]["anchor"], "u2")

    def test_native_revert_hides_undone_context(self):
        self.message("u0", "user", "keep")
        self.message("u1", "user", "undo")
        self.conn.execute("UPDATE session SET revert=? WHERE id='ses_root'", (json.dumps({"messageID":"u1"}),))
        self.conn.commit()
        session = BACKEND.resolve_session(self.pane)
        self.assertEqual([m["text"] for m in BACKEND.read_transcript(session)["messages"]], ["keep"])

    def test_transcript_is_scoped_and_paginates_messages(self):
        for i in range(4):
            self.message("u"+str(i),"user","text "+str(i))
        self.message("private","user","wrong session",sid="ses_other")
        session = BACKEND.resolve_session(self.pane)
        latest = BACKEND.read_transcript(session,limit=2)
        older = BACKEND.read_transcript(session,limit=2,before=latest["next_before"])
        self.assertEqual([m["text"] for m in latest["messages"]], ["text 2","text 3"])
        self.assertEqual([m["text"] for m in older["messages"]], ["text 0","text 1"])
        self.assertFalse(older["has_more_before"])


if __name__ == "__main__":
    unittest.main()
