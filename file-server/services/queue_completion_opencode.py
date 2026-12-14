"""Durable OpenCode message identities; SQLite file size is not a cursor."""
from __future__ import annotations

import hashlib
import sqlite3
from pathlib import Path

from agent_backends.base import SessionRef
from agent_backends.opencode import messages, terminal_result, turn_state, user_text, latest_failure


def session_ref(cursor):
    return SessionRef("opencode", cursor["session_id"], str(Path(cursor["path"]).parent),
                      "", chat_history=cursor["path"])


def capture(session):
    rows = messages(session, limit=100)
    active, uid = turn_state(rows)
    return {"version": 1, "backend": "opencode", "session_id": session.session_id,
            "source": "opencode_sqlite", "path": session.chat_history,
            "offset": max((r["seq"] for r in rows), default=0), "anchor": "",
            "device": 0, "inode": 0, "active_turn_id": uid, "active": active}


def activity(session):
    rows = messages(session, limit=100)
    active, uid = turn_state(rows)
    failure = latest_failure(rows)
    status = "blocked" if failure else "unknown" if active is None else "working" if active else "idle"
    return {"status": status, "ui_status": status, "busy": active is True, "error": failure,
            "evidence": "opencode_message" if uid else "no_turn_evidence", "event_cursor": uid,
            "cursor": str(max((r["updated"] for r in rows), default=0)), "event": "turn"}


def scan(previous, current, *, boundary=False, allow_session_reset=False):
    if current.get("backend") != "opencode":
        return "needs_review", "backend_changed", previous
    if not current.get("session_id"):
        return "", "session_unavailable", previous
    if previous.get("session_id") and current["session_id"] != previous.get("session_id"):
        if allow_session_reset and previous.get("session_id"):
            return "completed", "session_reset", current
        return "needs_review", "session_changed", previous
    if previous.get("path") and current.get("path") != previous.get("path"):
        return "needs_review", "session_file_changed", previous
    try:
        rows = messages(session_ref(current), limit=1000)
    except (OSError, sqlite3.Error):
        return "", "source_unavailable", previous
    origin = int(previous.get("origin_offset", previous.get("offset")) or 0)
    if current["offset"] < origin:
        return "needs_review", "source_truncated", previous
    advanced = {**current, **previous, "session_id": current["session_id"],
                "path": current["path"], "source": "opencode_sqlite",
                "offset": current["offset"], "origin_offset": origin}
    active, latest = turn_state(rows)
    if boundary:
        anchor = latest or str(previous.get("active_turn_id") or "")
        advanced.update(active_turn_id=anchor, boundary_active=active is not False)
        if active is False and anchor:
            return ("failed" if latest_failure(rows) else "completed"), "opencode_turn_end", advanced
        return "", "active_turn" if active else "no_turn_evidence", advanced
    excluded = {str(value) for field in ("excluded_turn_ids", "consumed_turn_ids", "preserve_prompt_exclusions")
                for value in (previous.get(field) or []) if value}
    if previous.get("excluded_turn_id"):
        excluded.add(str(previous["excluded_turn_id"]))
    anchor = str(previous.get("anchor") or "")
    if anchor in excluded:
        anchor = ""
    advanced["anchor"] = anchor
    if not anchor:
        expected = previous.get("prompt_hash")
        candidates = [r for r in rows if r["seq"] > origin and r.get("role") == "user" and r["id"] not in excluded]
        for row in candidates:
            digest = hashlib.sha256(user_text(row).strip().replace("\r\n", "\n").encode()).hexdigest()
            if digest == expected or previous.get("accept_any_prompt"):
                anchor = row["id"]
                break
        if not anchor:
            if len(rows) == 1000 and rows[0]["seq"] > origin:
                return "needs_review", "completion_window_exceeded", advanced
            return "", "prompt_not_observed", advanced
    advanced["anchor"] = anchor
    if not any(r["id"] == anchor for r in rows):
        return "needs_review", "anchor_unavailable", advanced
    # Re-read mutable assistant rows each tick; tool completion updates existing
    # rows. Advancing an append-only offset would silently miss these updates.
    answers = [r for r in rows if r.get("parentID") == anchor]
    result = next((terminal_result(r) for r in reversed(answers) if terminal_result(r)), "")
    advanced["tail_active_after_completion"] = latest != anchor and active is not False
    return result, "opencode_turn_end" if result else "active_turn", advanced
