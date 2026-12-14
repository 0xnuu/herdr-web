"""Read OpenCode's native SQLite store, bound to Herdr's exact TUI session.

Never select the newest session in a directory: a project can have several
root sessions and background subagents. All queries are read-only and bounded.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
from contextlib import contextmanager
from pathlib import Path

from .base import SessionRef, normalized_status
from .system_events import failure_system_event


def database_path() -> Path:
    root = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return root / "opencode/opencode.db"


def process_database_path(pid: str) -> Path | None:
    """Use the selected CLI's open store, including custom XDG directories.

    Never inspect process environments (which can contain credentials), nor
    select a database belonging to another OpenCode process.
    """
    if not str(pid).isdigit() or int(pid) <= 0:
        return None
    try:
        result = subprocess.run(["/usr/sbin/lsof", "-Fn", "-p", str(pid)],
                                capture_output=True, text=True, timeout=2)
        paths = {Path(line[1:]).resolve() for line in result.stdout.splitlines()
                 if line.startswith("n/") and Path(line[1:]).name == "opencode.db"}
        return next(iter(paths)) if result.returncode == 0 and len(paths) == 1 else None
    except (OSError, subprocess.SubprocessError):
        return None


def object_json(value) -> dict:
    try:
        parsed = json.loads(value or "{}")
        return parsed if isinstance(parsed, dict) else {}
    except (TypeError, ValueError):
        return {}


@contextmanager
def database(path: str | Path):
    conn = sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True, timeout=1)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA query_only=ON")
        conn.execute("BEGIN")
        yield conn
    finally:
        conn.close()


def messages(session: SessionRef, *, limit=300, before=0) -> list[dict]:
    with database(session.chat_history) as conn:
        state = conn.execute("SELECT revert FROM session WHERE id=?", (session.session_id,)).fetchone()
        revert_id = object_json(state["revert"] if state else None).get("messageID")
        cutoff = conn.execute("SELECT rowid FROM message WHERE session_id=? AND id=?", (session.session_id, revert_id)).fetchone() if revert_id else None
        rows = conn.execute(
            "SELECT rowid AS seq, id, time_updated, data FROM message "
            "WHERE session_id=? AND rowid<? ORDER BY rowid DESC LIMIT ? OFFSET ?",
            (session.session_id, cutoff[0] if cutoff else 9223372036854775807,
             max(1, min(int(limit), 1000)), max(0, int(before))),
        ).fetchall()
        result = []
        for row in reversed(rows):
            parts = conn.execute(
                "SELECT id, substr(data,1,262144) AS data FROM part "
                "WHERE session_id=? AND message_id=? ORDER BY id LIMIT 256",
                (session.session_id, row["id"]),
            ).fetchall()
            result.append({**object_json(row["data"]), "id": row["id"],
                           "seq": row["seq"], "updated": row["time_updated"],
                           "parts": [{**object_json(p["data"]), "id": p["id"]} for p in parts]})
        return result


def user_text(message: dict) -> str:
    return "\n".join(str(p.get("text") or "") for p in message.get("parts", [])
                     if p.get("type") == "text" and not p.get("synthetic") and not p.get("ignored"))


def terminal_result(message: dict) -> str:
    if message.get("role") != "assistant":
        return ""
    if message.get("error"):
        return "failed"
    finish = message.get("finish")
    timing = message.get("time") or {}
    # tool-calls is one model step, not the end of the user's turn.
    if timing.get("completed") and finish in {"stop", "length", "content-filter"}:
        return "completed" if finish == "stop" else "failed"
    return ""


def latest_failure(rows: list[dict]) -> dict | None:
    _, uid = turn_state(rows)
    for row in reversed(rows):
        if row.get("parentID") == uid and terminal_result(row):
            if terminal_result(row) == "failed":
                return failure_system_event("opencode", row.get("error") or "响应未成功结束：" + str(row.get("finish")), row["id"], (row.get("time") or {}).get("completed"))
            return None
    return None


def turn_state(rows: list[dict]) -> tuple[bool | None, str]:
    user = next((m for m in reversed(rows) if m.get("role") == "user"), None)
    if not user:
        return None, ""
    done = any(terminal_result(m) for m in rows if m.get("parentID") == user["id"])
    return not done, user["id"]


class OpenCodeBackend:
    backend_id = "opencode"

    def detect(self, pane, process_evidence=()) -> float:
        return 1.0 if pane.backend == self.backend_id else 0.0

    def resolve_session(self, pane) -> SessionRef | None:
        if pane.agent_session_kind != "id":
            return None
        sid = str(pane.agent_session_value or "")
        if not re.fullmatch(r"ses_[A-Za-z0-9_-]+", sid):
            return None
        path = process_database_path(pane.agent_process_id) if pane.agent_process_id else database_path()
        if path is None:
            return None
        try:
            with database(path) as conn:
                row = conn.execute("SELECT directory FROM session WHERE id=?", (sid,)).fetchone()
            if not row or not pane.cwd or Path(row["directory"]).resolve() != Path(pane.cwd).resolve():
                return None
        except (OSError, sqlite3.Error):
            return None
        return SessionRef(self.backend_id, sid, str(path.parent), pane.cwd, chat_history=str(path))

    def read_transcript(self, session, cursor=None, limit=80, before=0) -> dict:
        take = max(1, min(int(limit or 80), 300))
        try:
            rows = messages(session, limit=take + 1, before=before)
        except (OSError, sqlite3.Error):
            return {"messages": [], "cursor": cursor, "source": "unavailable", "state": {"status": "unknown"}}
        more = len(rows) > take
        rows = rows[-take:]
        projected = []
        for row in rows:
            role = row.get("role", "assistant")
            if terminal_result(row) == "failed":
                projected.append(failure_system_event("opencode", row.get("error") or "响应未成功结束：" + str(row.get("finish")), row["id"], (row.get("time") or {}).get("completed")))
            for part in row["parts"]:
                kind = part.get("type")
                text = str(part.get("text") or "")
                if kind == "text" and not part.get("ignored"):
                    output_kind = "text"
                elif kind == "reasoning":
                    output_kind = "thinking"
                elif kind == "tool":
                    state = part.get("state") or {}
                    output_kind = "tool_result" if state.get("status") in {"completed", "error"} else "tool_use"
                    text = str(state.get("output") or state.get("error") or state.get("title") or part.get("tool") or "tool")
                else:
                    continue
                if text:
                    projected.append({"id": part["id"], "role": role, "kind": output_kind,
                                      "text": text[:65536], "tool": part.get("tool", ""),
                                      "ts": (row.get("time") or {}).get("created"),
                                      "backend": self.backend_id, "source": "opencode_sqlite"})
        current_rows = rows if not before and any(r.get("role") == "user" for r in rows) else messages(session, limit=100)
        active, uid = turn_state(current_rows)
        failure = latest_failure(current_rows)
        with database(session.chat_history) as conn:
            history = conn.execute("SELECT revert FROM session WHERE id=?", (session.session_id,)).fetchone()
        revision = "opencode:" + json.dumps(object_json(history["revert"] if history else None), sort_keys=True, separators=(",", ":"))
        status = "blocked" if failure else "unknown" if active is None else "working" if active else "idle"
        return {"messages": projected, "cursor": str(max((r["updated"] for r in rows), default=0)),
                "session_id": session.session_id, "source": "opencode_sqlite", "user_turn_cursor": uid,
                "history_revision": revision,
                "before": before, "has_more_before": more, "next_before": before + len(rows),
                "state": {"status": status, "ui_status": status, "busy": active is True, "error": failure},
                "hud": self.read_hud(session)}

    def read_hud(self, session) -> dict:
        rows = messages(session, limit=20)
        latest = next((m for m in reversed(rows) if m.get("role") == "assistant"), {})
        model = latest.get("modelID") or "OpenCode"
        tokens = latest.get("tokens") or {}
        return {"backend": self.backend_id, "session_id": session.session_id, "model": model,
                "model_alias": model, "context_used": tokens.get("input"), "context_total": None,
                "source": "opencode_sqlite", "available": bool(latest)}

    def build_new_command(self, cwd):
        return "opencode"

    def build_resume_command(self, session_id):
        if not re.fullmatch(r"ses_[A-Za-z0-9_-]+", str(session_id)):
            raise ValueError("invalid OpenCode session id")
        return f"opencode --session {session_id}"

    def normalize_status(self, runtime_status, transcript_evidence=None):
        return normalized_status(runtime_status, transcript_evidence)

    def list_commands(self):
        return [{"name": "/" + name, "description": description, "source": "builtin"} for name, description in (
            ("new", "新建会话"), ("undo", "回退消息及相关文件修改"), ("redo", "恢复回退"),
            ("sessions", "选择历史会话"), ("models", "选择模型"), ("compact", "压缩上下文"))]


BACKEND = OpenCodeBackend()


def list_sessions(cwd: str, limit=40) -> list[dict]:
    try:
        with database(database_path()) as conn:
            rows = conn.execute(
                "SELECT id,title,directory,time_created,time_updated FROM session "
                "WHERE directory=? AND parent_id IS NULL ORDER BY time_updated DESC LIMIT ?",
                (str(Path(cwd).resolve()), max(1, min(int(limit), 200))),
            ).fetchall()
        return [{"session_id": row["id"], "title": row["title"], "cwd": row["directory"],
                 "backend": "opencode", "created_at": row["time_created"] / 1000,
                 "updated_at": row["time_updated"] / 1000, "mtime": row["time_updated"] / 1000,
                 "resume_command": BACKEND.build_resume_command(row["id"])} for row in rows]
    except (OSError, sqlite3.Error):
        return []
