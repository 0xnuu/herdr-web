"""Durable simple FIFO queue for Herdr agent panes.

Stores state in the classic preinput-queue SQLite file so Mini UI keeps the
same public JSON shape. Scheduler uses TerminalService send/status instead of
raw tmux send-keys.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from core.errors import CapabilityUnavailableError

from services.queue_completion import (
    _completion_cursor,
    _completion_from_records,
    _decode_cursor,
    _prompt_hash,
    _scan_completion,
)
from services.queue_dispatch_claim import (
    claim_pending_dispatch as _claim_pending_dispatch,
    confirm_item_dispatch as _confirm_item_dispatch,
)
from services.queue_dispatch_gate import (
    dispatch_ready as _dispatch_ready,
    initial_dispatch_gate,
)
from services.queue_manual_fence import (
    arm as _arm_manual_fence,
    exists as _manual_fence_exists,
    has_retirable_local_control as _has_retirable_local_control,
    has_remounted_fence as _has_remounted_fence,
    init_table as _init_manual_fence_table,
)
from services.queue_item_operations import QueueItemOperations
from services.pane_submission import pane_submission_lock
from services.queue_state import (
    blocking_items,
    completion_cursor_progressed as _completion_cursor_progressed,
    completion_source_unavailable as _completion_source_unavailable,
    current_queue as _current_queue,
    oldest_queue_per_pane,
    pane_idle as _pane_idle,
    pane_working as _pane_working,
    queue_is_finalizing,
    retryable_block_reason as _retryable_block_reason,
    track_anchor_stall_gap as _track_anchor_stall_gap,
    track_evidence_gap as _track_evidence_gap,
)
from storage.queue_store import QueueStore

QUEUE_DB = Path(os.environ.get("REMOTE_CODE_QUEUE_DB", "~/Library/Application Support/remote-code/preinput-queue.sqlite3")).expanduser()
FALLBACK_LOG_ROOT = Path("~/study/logs/mini-queue").expanduser()
LONG_RUNNING_SECONDS = 30 * 60
STALE_RUNNING_SECONDS = 2 * 60 * 60
TICK_SECONDS = 2.0
DISPATCH_RECOVERY_SECONDS = 15
EVIDENCE_UNAVAILABLE_SECONDS = 30
PROMPT_ACCEPTANCE_SECONDS = 60
ANCHOR_STALL_SECONDS = 180
_LOCK = threading.RLock()
_store = QueueStore(QUEUE_DB)
logger = logging.getLogger(__name__)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _qid(prefix: str) -> str:
    return f"{prefix}_{int(time.time())}_{secrets.token_hex(4)}"


def _epoch(ts: str) -> float:
    if not ts:
        return 0.0
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


def _init_db(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS queues (
          id TEXT PRIMARY KEY,
          pane_id TEXT NOT NULL,
          backend TEXT NOT NULL DEFAULT 'codex',
          mode TEXT NOT NULL DEFAULT 'simple',
          session_id TEXT,
          session_file TEXT,
          cwd TEXT,
          session_name TEXT,
          window_id TEXT,
          window_index TEXT,
          window_name TEXT,
          status TEXT NOT NULL DEFAULT 'idle',
          work_log_path TEXT NOT NULL DEFAULT '',
          summary_log_path TEXT,
          summary_sent_at TEXT,
          summary_completed_at TEXT,
          summary_session_file TEXT,
          summary_session_id TEXT,
          summary_last_error TEXT,
          summary_retry_count INTEGER NOT NULL DEFAULT 0,
          summary_cursor TEXT NOT NULL DEFAULT '',
          summary_dispatch_confirmed INTEGER NOT NULL DEFAULT 0,
          dispatch_cursor TEXT NOT NULL DEFAULT '',
          dispatch_waiting INTEGER NOT NULL DEFAULT 0,
          dispatch_reason TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT,
          final_summary_sent INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS queue_items (
          id TEXT PRIMARY KEY,
          queue_id TEXT NOT NULL,
          position INTEGER NOT NULL,
          raw_text TEXT NOT NULL,
          wrapped_text_hash TEXT,
          status TEXT NOT NULL DEFAULT 'waiting',
          sent_at TEXT,
          completed_at TEXT,
          last_error TEXT,
          needs_review INTEGER NOT NULL DEFAULT 0,
          observed_busy INTEGER NOT NULL DEFAULT 0,
          completion_cursor TEXT NOT NULL DEFAULT '',
          sent_session_file TEXT,
          sent_session_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(queue_id) REFERENCES queues(id)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS queue_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          queue_id TEXT NOT NULL,
          item_id TEXT,
          type TEXT NOT NULL,
          payload_json TEXT,
          created_at TEXT NOT NULL
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_queues_pane_status ON queues(pane_id, status)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_items_queue_position ON queue_items(queue_id, position)")
    existing = {row["name"] for row in conn.execute("PRAGMA table_info(queues)").fetchall()}
    for name, ddl in {
        "mode": "TEXT NOT NULL DEFAULT 'simple'",
        "summary_log_path": "TEXT",
        "summary_sent_at": "TEXT",
        "summary_completed_at": "TEXT",
        "summary_session_file": "TEXT",
        "summary_session_id": "TEXT",
        "summary_last_error": "TEXT",
        "summary_retry_count": "INTEGER NOT NULL DEFAULT 0",
        "summary_cursor": "TEXT NOT NULL DEFAULT ''",
        "summary_dispatch_confirmed": "INTEGER NOT NULL DEFAULT 0",
        "dispatch_cursor": "TEXT NOT NULL DEFAULT ''",
        "dispatch_waiting": "INTEGER NOT NULL DEFAULT 0",
        "dispatch_reason": "TEXT NOT NULL DEFAULT ''",
    }.items():
        if name not in existing:
            conn.execute(f"ALTER TABLE queues ADD COLUMN {name} {ddl}")
    existing_items = {row["name"] for row in conn.execute("PRAGMA table_info(queue_items)").fetchall()}
    for name, ddl in {
        "wrapped_text_hash": "TEXT",
        "observed_busy": "INTEGER NOT NULL DEFAULT 0",
        "completion_cursor": "TEXT NOT NULL DEFAULT ''",
        "sent_session_file": "TEXT",
        "sent_session_id": "TEXT",
    }.items():
        if name not in existing_items:
            conn.execute(f"ALTER TABLE queue_items ADD COLUMN {name} {ddl}")
    _init_manual_fence_table(conn)


def _event(conn: sqlite3.Connection, queue_id: str, item_id: str | None, event_type: str, payload: Any = None) -> None:
    conn.execute(
        """
        INSERT INTO queue_events(queue_id, item_id, type, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (queue_id, item_id, event_type, json.dumps(payload or {}, ensure_ascii=False), _now()),
    )


def _items(conn: sqlite3.Connection, queue_id: str) -> list[sqlite3.Row]:
    return list(
        conn.execute(
            "SELECT * FROM queue_items WHERE queue_id=? ORDER BY position ASC, created_at ASC",
            (queue_id,),
        ).fetchall()
    )


def _row(conn: sqlite3.Connection, queue_id: str) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM queues WHERE id=?", (queue_id,)).fetchone()


def _mode(row: sqlite3.Row) -> str:
    return "simple" if str(row["mode"] or "simple") == "simple" else "formal"


def _has_open(items: list[sqlite3.Row]) -> bool:
    return any(str(it["status"] or "") in {"waiting", "sending", "running"} for it in items)


def _terminal_block_can_roll_over(row: sqlite3.Row, items: list[sqlite3.Row]) -> bool:
    # Preserve live work; roll over only exhausted failed/review history.
    return bool(
        str(row["status"] or "") in {"paused", "infrastructure_blocked"}
        and not _has_open(items)
        and blocking_items(items)
    )


def _can_append(row: sqlite3.Row, items: list[sqlite3.Row], mode: str | None = None) -> bool:
    status = str(row["status"] or "")
    if status not in {"idle", "running", "paused", "infrastructure_blocked"}:
        return False
    if mode and _mode(row) != mode:
        return False
    return _has_open(items) or status in {"idle", "running", "paused"}


def _public_item(row: sqlite3.Row) -> dict:
    sent_at = row["sent_at"]
    completed_at = row["completed_at"]
    runtime_seconds = 0
    if row["status"] in ("sending", "running") and sent_at:
        runtime_seconds = max(0, int(time.time() - _epoch(sent_at)))
    elif sent_at and completed_at:
        runtime_seconds = max(0, int(_epoch(completed_at) - _epoch(sent_at)))
    return {
        "id": row["id"],
        "queue_id": row["queue_id"],
        "position": row["position"],
        "raw_text": row["raw_text"],
        "status": row["status"],
        "sent_at": sent_at,
        "completed_at": completed_at,
        "last_error": row["last_error"] or "",
        "needs_review": bool(row["needs_review"]),
        "observed_busy": bool(row["observed_busy"]),
        "runtime_seconds": runtime_seconds,
        "long_running": row["status"] in ("sending", "running") and runtime_seconds >= LONG_RUNNING_SECONDS,
        "stale_running": row["status"] in ("sending", "running") and runtime_seconds >= STALE_RUNNING_SECONDS,
    }


def _public(row: sqlite3.Row, items: list[sqlite3.Row] | None = None) -> dict:
    mode = _mode(row)
    item_rows = items if items is not None else []
    waiting = sum(1 for it in item_rows if it["status"] == "waiting")
    running = sum(1 for it in item_rows if it["status"] in ("sending", "running"))
    needs_review = sum(1 for it in item_rows if it["status"] == "needs_review")
    failed = sum(1 for it in item_rows if it["status"] == "failed")
    completed = sum(1 for it in item_rows if it["status"] == "completed")
    terminal = {"completed", "needs_review", "failed", "skipped"}
    done = sum(1 for it in item_rows if it["status"] in terminal)
    running_item = next((it for it in item_rows if it["status"] in ("sending", "running")), None)
    waiting_item = next((it for it in item_rows if it["status"] == "waiting"), None)
    terminal_items = [it for it in item_rows if it["status"] in terminal]
    last_terminal = max(terminal_items, key=lambda it: int(it["position"] or 0), default=None)
    summary_log_path = str(row["summary_log_path"] or "")
    work_log_path = str(row["work_log_path"] or "")
    phase = "idle"
    if row["status"] == "infrastructure_blocked":
        phase = "infrastructure_blocked"
    elif row["status"] == "summary_failed":
        phase = "summary_failed"
    elif row["status"] == "finished":
        phase = "finished"
    elif bool(row["dispatch_waiting"]):
        phase = "waiting_current_turn"
    elif row["status"] == "summarizing":
        phase = "summarizing"
    elif running_item is not None:
        phase = "task_running"
    elif waiting_item is not None and last_terminal is not None:
        phase = "task_completed"
    elif waiting_item is not None:
        phase = "waiting"
    return {
        "id": row["id"],
        "pane_id": row["pane_id"],
        "backend": row["backend"],
        "mode": mode,
        "session_id": row["session_id"] or "",
        "session_file": row["session_file"] or "",
        "cwd": row["cwd"] or "",
        "session_name": row["session_name"] or "",
        "window_index": row["window_index"] or "",
        "window_name": row["window_name"] or "",
        "status": row["status"],
        "work_log_path": work_log_path,
        "summary_log_path": summary_log_path,
        "summary_log_exists": bool(summary_log_path and Path(summary_log_path).exists()),
        "summary_sent_at": row["summary_sent_at"],
        "summary_completed_at": row["summary_completed_at"],
        "summary_last_error": row["summary_last_error"] or "",
        "summary_retry_count": int(row["summary_retry_count"] or 0),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "finished_at": row["finished_at"],
        "final_summary_sent": bool(row["final_summary_sent"]),
        "waiting_for_current_turn": bool(row["dispatch_waiting"]),
        "dispatch_reason": row["dispatch_reason"] or "",
        "can_append": _can_append(row, item_rows),
        "closed_batch": str(row["status"] or "") in {"idle", "running", "paused"}
        and bool(item_rows)
        and not _has_open(item_rows),
        "progress": {
            "phase": phase,
            "running_position": int(running_item["position"]) if running_item is not None else 0,
            "waiting_position": int(waiting_item["position"]) if waiting_item is not None else 0,
            "last_done_position": int(last_terminal["position"]) if last_terminal is not None else 0,
            "total": len(item_rows),
            "work_log_generated": bool(work_log_path and Path(work_log_path).exists()),
            "summary_log_generated": bool(summary_log_path and Path(summary_log_path).exists()),
        },
        "counts": {
            "total": len(item_rows),
            "waiting": waiting,
            "running": running,
            "completed": completed,
            "done": done,
            "needs_review": needs_review,
            "failed": failed,
        },
        "items": [_public_item(it) for it in item_rows],
    }


def _normalize_items(raw_items: Any) -> list[str]:
    if not isinstance(raw_items, list):
        raise HTTPException(status_code=400, detail="items must be a list of strings")
    if len(raw_items) > 100:
        raise HTTPException(status_code=413, detail="at most 100 tasks per request")
    out: list[str] = []
    for item in raw_items:
        if not isinstance(item, str):
            raise HTTPException(status_code=400, detail="items must be strings")
        text = str(item or "").strip()
        if not text:
            continue
        if len(text.encode("utf-8")) > 64 * 1024:
            raise HTTPException(status_code=413, detail="queue item too large")
        out.append(text)
    if not out:
        raise HTTPException(status_code=400, detail="at least one non-empty item required")
    return out


def _normalize_mode(raw: Any, backend: str) -> str:
    if str(raw or "simple").strip().lower() != "simple":
        raise HTTPException(status_code=410, detail="formal queue retired; use simple mode")
    return "simple"


def _log_paths(queue_id: str, cwd: str, mode: str) -> tuple[str, str]:
    # Legacy columns remain readable; new simple queues create no task files.
    return "", ""


async def _validate_pane(terminal, pane_id: str) -> dict:
    pane_id = str(pane_id or "").strip()
    if not pane_id.startswith("herdr:"):
        raise HTTPException(status_code=400, detail="pane_id must be herdr:<session>:<native>")
    try:
        pane = await terminal.pane(pane_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail=f"pane not found: {pane_id}") from exc
    backend = str(pane.get("backend") or "unknown").lower()
    if backend not in {"claude", "codex", "cursor", "grok", "kimi", "agy", "gemini", "opencode"}:
        raise HTTPException(status_code=409, detail="preinput queue only supports recognized agent panes")
    pane["pane_id"] = pane_id
    pane["backend"] = backend
    return pane


def get_queue(pane_id: str) -> dict:
    pane_id = str(pane_id or "").strip()
    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            row = _current_queue(conn, pane_id, include_finished=True)
            if row is None:
                return {"ok": True, "queue": None}
            return {"ok": True, "queue": _public(row, _items(conn, row["id"]))}


def get_queue_by_id(queue_id: str) -> dict:
    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            row = _row(conn, queue_id)
            if row is None:
                return {"ok": True, "queue": None}
            return {"ok": True, "queue": _public(row, _items(conn, row["id"]))}


def _create_or_append_for_pane(pane: dict, body: dict) -> dict:
    items = _normalize_items(body.get("items") or [])
    mode = _normalize_mode(body.get("mode"), pane["backend"])
    start = bool(body.get("start", True))
    now = _now()
    pane_status = str(pane.get("status") or "unknown").lower()
    initial_dispatch_waiting, initial_dispatch_cursor, dispatch_detection = initial_dispatch_gate(pane)
    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            if _manual_fence_exists(conn, str(pane["pane_id"] or "")):
                initial_dispatch_waiting = True
                dispatch_detection = "manual_submission_pending"
            queue = _current_queue(conn, pane["pane_id"])
            queue_items = _items(conn, queue["id"]) if queue is not None else []
            if queue is not None and str(queue["status"] or "") in {"summarizing", "summary_failed"}:
                raise HTTPException(
                    status_code=409,
                    detail="current queue summary is still active or needs review; reset it before starting another queue",
                )
            if queue is not None and _terminal_block_can_roll_over(queue, queue_items):
                superseded_id = str(queue["id"] or "")
                blocker_count = len(blocking_items(queue_items))
                conn.execute(
                    """
                    UPDATE queues
                    SET status='finished', finished_at=COALESCE(finished_at, ?),
                        updated_at=?, final_summary_sent=1,
                        dispatch_cursor='', dispatch_waiting=0, dispatch_reason=''
                    WHERE id=?
                    """,
                    (now, now, superseded_id),
                )
                _event(conn, superseded_id, None, "queue_superseded", {
                    "reason": "new_queue_after_terminal_block",
                    "blocking_items": blocker_count,
                    "replacement_mode": mode,
                })
                queue = None
                queue_items = []
            if (
                queue is not None
                and _has_open(queue_items)
                and _mode(queue) != mode
            ):
                raise HTTPException(
                    status_code=409,
                    detail=f"current queue is {_mode(queue)}; clear it before starting {mode}",
                )
            if queue is not None and queue_is_finalizing(queue, queue_items):
                raise HTTPException(
                    status_code=409,
                    detail="current queue is still finalizing or blocked; finish or reset it before starting another queue",
                )
            preserve_block = bool(queue is not None
                and str(queue["status"] or "") == "infrastructure_blocked"
                and not _retryable_block_reason(str(queue["dispatch_reason"] or "")))
            should_create = (
                queue is None
                or not _has_open(queue_items)
            )
            if should_create:
                queue_id = _qid("mq")
                work_log, summary_log = _log_paths(queue_id, str(pane.get("cwd") or ""), mode)
                conn.execute(
                    """
                    INSERT INTO queues(
                      id, pane_id, backend, mode, session_id, session_file, cwd, session_name,
                      window_id, window_index, window_name, status, work_log_path, summary_log_path,
                      dispatch_cursor, dispatch_waiting, dispatch_reason,
                      created_at, updated_at, final_summary_sent
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        queue_id,
                        pane["pane_id"],
                        pane["backend"],
                        mode,
                        "",
                        "",
                        pane.get("cwd") or "",
                        pane.get("runtime_session") or "",
                        pane.get("workspace_id") or "",
                        "",
                        pane.get("label") or "",
                        "running" if start else "idle",
                        work_log,
                        summary_log,
                        initial_dispatch_cursor if initial_dispatch_waiting else "",
                        int(initial_dispatch_waiting),
                        dispatch_detection if initial_dispatch_waiting else "",
                        now,
                        now,
                        # 0 for both modes: simple multi-item batches also get an
                        # auto recap; single-item simple finishes without summary
                        # and sets this flag then.
                        0,
                    ),
                )
                _event(conn, queue_id, None, "queue_created", {
                    "pane_id": pane["pane_id"],
                    "items": len(items),
                    "mode": mode,
                    "waiting_for_current_turn": initial_dispatch_waiting,
                    "pane_status": pane_status,
                    "detection": dispatch_detection,
                })
                if initial_dispatch_waiting:
                    _event(conn, queue_id, None, "dispatch_gate_armed", {
                        "reason": dispatch_detection,
                        "pane_status": pane_status,
                        "detection": dispatch_detection,
                    })
            else:
                queue_id = queue["id"]
                has_running = any(
                    str(item["status"] or "") in {"sending", "running"}
                    for item in queue_items
                )
                blockers = blocking_items(queue_items)
                if start and queue["status"] == "paused" and blockers:
                    raise HTTPException(
                        status_code=409,
                        detail="resolve failed or needs-review items before appending and resuming the queue",
                    )
                if start and not preserve_block and queue["status"] in ("idle", "paused", "infrastructure_blocked"):
                    conn.execute(
                        """
                        UPDATE queues
                        SET status='running', dispatch_reason='', updated_at=?
                        WHERE id=?
                        """,
                        (now, queue_id),
                    )
                if (
                    not preserve_block
                    and not has_running
                    and not bool(queue["dispatch_waiting"])
                    and initial_dispatch_waiting
                ):
                    conn.execute(
                        """
                        UPDATE queues
                        SET dispatch_cursor=?, dispatch_waiting=1,
                            dispatch_reason=?, updated_at=?
                        WHERE id=?
                        """,
                        (initial_dispatch_cursor, dispatch_detection, now, queue_id),
                    )
                    _event(conn, queue_id, None, "dispatch_gate_armed", {
                        "reason": dispatch_detection,
                        "pane_status": pane_status,
                        "detection": dispatch_detection,
                    })
                _event(conn, queue_id, None, "queue_appended", {"items": len(items), "mode": mode})

            existing = _items(conn, queue_id)
            pos = max([int(it["position"]) for it in existing] or [0])
            for text in items:
                pos += 1
                item_id = _qid("mi")
                conn.execute(
                    """
                    INSERT INTO queue_items(id, queue_id, position, raw_text, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, 'waiting', ?, ?)
                    """,
                    (item_id, queue_id, pos, text, now, now),
                )
                _event(conn, queue_id, item_id, "item_added", {
                    "position": pos,
                    "bytes": len(text.encode("utf-8")),
                })
            queue = _row(conn, queue_id)
            return {"ok": True, "queue": _public(queue, _items(conn, queue_id))}


async def create_or_append(terminal, body: dict) -> dict:
    pane = await _validate_pane(terminal, str(body.get("pane_id") or "").strip())
    return await asyncio.to_thread(_create_or_append_for_pane, pane, body)


def arm_manual_submission_fence(pane_id: str, pane: dict, prompt_text: str | None = None) -> None:
    """Persist an out-of-band submit boundary before writing to Herdr."""
    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            _arm_manual_fence(conn, pane_id, pane, _now(), prompt_text)


def _reset_queue_for_pane(pane: dict) -> dict:
    now = _now()
    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            queue = _current_queue(conn, pane["pane_id"], include_finished=True)
            if queue is None:
                return {"ok": True, "queue": None, "cleared": False}
            items = _items(conn, queue["id"])
            if queue["status"] == "summarizing":
                raise HTTPException(status_code=409, detail="queue is summarizing")
            if any(str(it["status"] or "") in {"sending", "running"} for it in items):
                raise HTTPException(status_code=409, detail="queue has a running item")
            removed_waiting = conn.execute(
                "DELETE FROM queue_items WHERE queue_id=? AND status='waiting'",
                (queue["id"],),
            ).rowcount
            conn.execute(
                """
                UPDATE queues
                SET status='finished', finished_at=COALESCE(finished_at, ?), updated_at=?, final_summary_sent=1
                WHERE id=?
                """,
                (now, now, queue["id"]),
            )
            _event(conn, queue["id"], None, "queue_reset", {
                "pane_id": pane["pane_id"],
                "removed_waiting": removed_waiting,
            })
            return {"ok": True, "queue": None, "cleared": True}


async def reset_queue(terminal, body: dict) -> dict:
    pane = await _validate_pane(terminal, str(body.get("pane_id") or "").strip())
    return await asyncio.to_thread(_reset_queue_for_pane, pane)


def pause_queue(queue_id: str) -> dict:
    now = _now()
    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            queue = _row(conn, queue_id)
            if queue is None:
                raise HTTPException(status_code=404, detail="queue not found")
            if queue["status"] not in {"running", "idle"}:
                raise HTTPException(status_code=409, detail=f"cannot pause queue in status {queue['status']}")
            conn.execute("UPDATE queues SET status='paused', updated_at=? WHERE id=?", (now, queue_id))
            _event(conn, queue_id, None, "queue_paused", {})
            queue = _row(conn, queue_id)
            return {"ok": True, "queue": _public(queue, _items(conn, queue_id))}


def resume_queue(queue_id: str) -> dict:
    now = _now()
    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            queue = _row(conn, queue_id)
            if queue is None:
                raise HTTPException(status_code=404, detail="queue not found")
            if queue["status"] != "paused":
                raise HTTPException(status_code=409, detail=f"cannot resume queue in status {queue['status']}")
            blockers = blocking_items(_items(conn, queue_id))
            if blockers:
                raise HTTPException(
                    status_code=409,
                    detail="resolve failed or needs-review items before resuming the queue",
                )
            conn.execute("UPDATE queues SET status='running', updated_at=? WHERE id=?", (now, queue_id))
            _event(conn, queue_id, None, "queue_resumed", {})
            queue = _row(conn, queue_id)
            return {"ok": True, "queue": _public(queue, _items(conn, queue_id))}


def _item_operations() -> QueueItemOperations:
    return QueueItemOperations(
        _store, _LOCK, _init_db, _now, _row, _items, _public, _event,
    )


def update_item(queue_id: str, item_id: str, body: dict) -> dict:
    return _item_operations().update(queue_id, item_id, body)


def delete_waiting_item(queue_id: str, item_id: str) -> dict:
    return _item_operations().delete_waiting(queue_id, item_id)


def reorder_items(queue_id: str, body: dict) -> dict:
    return _item_operations().reorder(queue_id, body)


def get_events(queue_id: str, limit: int = 40) -> dict:
    return _item_operations().events(queue_id, limit)


def _elapsed_since(timestamp: str) -> float:
    started = _epoch(str(timestamp or ""))
    return max(0.0, time.time() - started) if started else 0.0


def _quick_control_item(backend: str, text: str) -> bool:
    raw = str(text or "").strip()
    # Only context-reset controls are allowed to complete by session rotation.
    # Commands such as /test, /review, /ship and /compact can run real work and
    # must wait for the backend's durable turn-completion event.
    kind = str(backend or "").lower()
    allowed = {"/clear"} if kind == "claude" else {"/new-chat"} if kind == "cursor" else {"/new", "/clear"}
    return raw in allowed


async def _send_text(terminal, pane_id: str, text: str) -> None:
    await terminal.send_idle(pane_id, text)


async def _process_queue(terminal, queue: sqlite3.Row, controller_active=None) -> None:
    pane_id = str(queue["pane_id"] or "")
    async with pane_submission_lock(pane_id):
        if controller_active is not None and await controller_active(pane_id):
            return
        await _process_queue_locked(terminal, queue)


async def _process_queue_locked(terminal, queue: sqlite3.Row) -> None:
    pane_id = str(queue["pane_id"] or "")
    queue_id = str(queue["id"] or "")
    mode = _mode(queue)
    try:
        pane = await terminal.pane(pane_id)
    except Exception as exc:
        now = _now()
        with _LOCK:
            with _store.connection() as conn:
                _init_db(conn)
                conn.execute(
                    """
                    UPDATE queues
                    SET status='infrastructure_blocked',
                        dispatch_reason='pane_unavailable', updated_at=?
                    WHERE id=?
                    """,
                    (now, queue_id),
                )
                _event(conn, queue_id, None, "scheduler_error", {
                    "error": str(exc) or "pane unavailable",
                })
        return

    if pane.get("status") in {"idle", "done", "blocked"} and callable(getattr(terminal, "read", None)):
        from services.terminal_notices import enrich_terminal_notice
        checked = await enrich_terminal_notice(terminal, pane, {"state": {}})
        pane = {**pane, "_terminal_notice": checked.get("state", {}).get("terminal_notice")}
    pending_send = await asyncio.to_thread(_prepare_dispatch, queue, pane)

    if pending_send is not None:
        item_id, text, cursor_text, item_position = pending_send
        if not await _claim_pending_dispatch(
            terminal,
            pane_id,
            queue_id,
            cursor_text,
            mode=mode,
            context=(_store, _LOCK, _init_db, _event, _now),
            item_id=item_id,
            item_position=item_position,
        ):
            return
        try:
            await _send_text(terminal, pane_id, text)
            _confirm_item_dispatch(
                queue_id,
                item_id,
                context=(_store, _LOCK, _init_db, _event, _now),
            )
        except Exception as exc:
            fail_now = _now()
            with _LOCK:
                with _store.connection() as conn:
                    if isinstance(exc, CapabilityUnavailableError) and exc.code in {"queue_agent_not_idle", "agent_blocked", "herdr_prompt_composer_conflict", "herdr_agent_not_ready"}:
                        conn.execute(
                            "UPDATE queue_items SET status='waiting', sent_at=NULL, completion_cursor='', "
                            "sent_session_file='', sent_session_id='', updated_at=? WHERE id=? AND status='sending'",
                            (fail_now, item_id),
                        )
                        if exc.code in {"herdr_prompt_composer_conflict", "herdr_agent_not_ready"}:
                            conn.execute("UPDATE queues SET status='paused', updated_at=? WHERE id=?", (fail_now, queue_id))
                            conn.execute("UPDATE queue_items SET last_error=? WHERE id=?", (str(exc)[:360], item_id))
                        _event(conn, queue_id, item_id, "item_dispatch_deferred", {"reason": exc.code})
                        return
                    conn.execute(
                        """
                        UPDATE queue_items
                        SET status='needs_review', completed_at=?, last_error=?, updated_at=?
                        WHERE id=?
                        """,
                        (
                            fail_now,
                            f"send status uncertain: {str(exc)[:360]}",
                            fail_now,
                            item_id,
                        ),
                    )
                    conn.execute(
                        "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                        (fail_now, queue_id),
                    )
                    _event(conn, queue_id, item_id, "item_needs_review", {
                        "reason": "send_status_uncertain",
                        "error": str(exc)[:200],
                    })
        return


def _prepare_dispatch(queue: sqlite3.Row, pane: dict):
    pane_id = str(queue["pane_id"] or "")
    queue_id = str(queue["id"] or "")
    mode = _mode(queue)
    status = str(pane.get("status") or "unknown").lower()
    now = _now()
    pending_send: tuple[str, str, str, int] | None = None

    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            queue = _row(conn, queue_id)
            if queue is None:
                return
            qstatus = str(queue["status"] or "")
            if _mode(queue) != "simple":
                conn.execute("UPDATE queues SET status='paused', dispatch_reason='formal_retired', updated_at=? WHERE id=?", (now, queue_id))
                return
            items = _items(conn, queue_id)
            running = next((it for it in items if it["status"] in ("sending", "running")), None)
            waiting = next((it for it in items if it["status"] == "waiting"), None)

            if qstatus == "infrastructure_blocked":
                block_reason = str(queue["dispatch_reason"] or "")
                recoverable_manual_fence = (
                    block_reason == "manual_submission_unconfirmed"
                    and _manual_fence_exists(conn, pane_id)
                )
                # A known picker command never created a turn. Older versions
                # may have classified its fence as source_truncated after undo.
                # Retire that exact legacy fence, then run every fresh dispatch
                # proof again; never recover an in-flight queued item this way.
                recoverable_picker = running is None and _has_retirable_local_control(conn, pane_id)
                recoverable_remount = (running is None and block_reason == "session_file_replaced"
                                       and _has_remounted_fence(conn, pane_id, pane))
                if not (recoverable_picker or recoverable_manual_fence or recoverable_remount or _retryable_block_reason(block_reason)):
                    return
                recovered_status = (
                    "summarizing"
                    if running is None
                    and waiting is None
                    and bool(queue["final_summary_sent"])
                    and not queue["summary_completed_at"]
                    else "running"
                )
                conn.execute(
                    """
                    UPDATE queues
                    SET status=?, dispatch_reason='', updated_at=?
                    WHERE id=?
                    """,
                    (recovered_status, now, queue_id),
                )
                _event(conn, queue_id, None, "scheduler_recovery_attempt", {
                    "status": recovered_status,
                })
                qstatus = recovered_status

            if qstatus == "summarizing":
                conn.execute("UPDATE queues SET status='paused', dispatch_reason='summary_retired', updated_at=? WHERE id=?", (now, queue_id))
                return
            elif qstatus == "running":
                if running is not None:
                    observed_busy = bool(running["observed_busy"])
                    if _pane_working(status):
                        if not observed_busy:
                            conn.execute(
                                "UPDATE queue_items SET observed_busy=1, updated_at=? WHERE id=?",
                                (now, running["id"]),
                            )
                            _event(conn, queue_id, running["id"], "item_started", {
                                "mode": mode,
                                "pane_status": status,
                            })
                    cursor_text = str(running["completion_cursor"] or "")
                    outcome, evidence, advanced = _scan_completion(
                        cursor_text,
                        pane,
                        allow_session_reset=_quick_control_item(
                            str(queue["backend"] or pane.get("backend") or ""),
                            str(running["raw_text"] or ""),
                        ),
                    )
                    notice = pane.get("_terminal_notice") or {}
                    if outcome == "completed" and (notice.get("requires_attention") or notice.get("code") == "terminal_unconfirmed"):
                        outcome, evidence = "needs_review", "terminal_requires_review: " + str(notice.get("text") or "")
                    evidence_gap = _track_evidence_gap(advanced, evidence)
                    durable_progress = _completion_cursor_progressed(
                        _decode_cursor(cursor_text), advanced,
                    )
                    anchor_stalled = not outcome and bool(str(advanced.get("anchor") or "")) and _pane_idle(status) and not durable_progress
                    anchor_stall = _track_anchor_stall_gap(advanced, stalled=anchor_stalled)
                    encoded = json.dumps(advanced, ensure_ascii=False, separators=(",", ":"))
                    running_age = _elapsed_since(str(running["sent_at"] or ""))
                    if not outcome and str(running["status"] or "") == "sending":
                        if _pane_working(status):
                            # Keep the pre-send completion cursor. Scanning
                            # while the CLI is still writing the user row can
                            # land mid-record and skip the prompt forever.
                            conn.execute(
                                """
                                UPDATE queue_items
                                SET status='running', observed_busy=1, updated_at=?
                                WHERE id=?
                                """,
                                (now, running["id"]),
                            )
                            _event(conn, queue_id, running["id"], "item_dispatch_recovered", {
                                "pane_status": status,
                            })
                        elif running_age >= DISPATCH_RECOVERY_SECONDS:
                            message = "task delivery was not confirmed after service restart"
                            conn.execute(
                                """
                                UPDATE queue_items
                                SET status='needs_review', completed_at=?, last_error=?,
                                    completion_cursor=?, updated_at=?
                                WHERE id=?
                                """,
                                (now, message, encoded, now, running["id"]),
                            )
                            conn.execute(
                                "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                                (now, queue_id),
                            )
                            _event(conn, queue_id, running["id"], "item_needs_review", {
                                "reason": "dispatch_unconfirmed",
                            })
                        return
                    if (
                        not outcome
                        and str(running["status"] or "") == "running"
                        and not str(advanced.get("anchor") or "")
                        and _pane_idle(status)
                        and running_age >= PROMPT_ACCEPTANCE_SECONDS
                    ):
                        message = "task prompt was not accepted by the agent"
                        conn.execute(
                            """
                            UPDATE queue_items
                            SET status='needs_review', completed_at=?, last_error=?,
                                completion_cursor=?, updated_at=?
                            WHERE id=?
                            """,
                            (now, message, encoded, now, running["id"]),
                        )
                        conn.execute(
                            "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                            (now, queue_id),
                        )
                        _event(conn, queue_id, running["id"], "item_needs_review", {
                            "reason": "prompt_not_accepted",
                        })
                        return
                    if (
                        not outcome
                        and _completion_source_unavailable(evidence)
                        and evidence_gap >= EVIDENCE_UNAVAILABLE_SECONDS
                    ):
                        message = f"task completion evidence unavailable ({evidence})"
                        conn.execute(
                            """
                            UPDATE queue_items
                            SET status='needs_review', completed_at=?, last_error=?,
                                completion_cursor=?, updated_at=?
                            WHERE id=?
                            """,
                            (now, message, encoded, now, running["id"]),
                        )
                        conn.execute(
                            "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                            (now, queue_id),
                        )
                        _event(conn, queue_id, running["id"], "item_needs_review", {
                            "reason": evidence,
                        })
                        return
                    if (
                        not outcome
                        and str(advanced.get("anchor") or "")
                        and _pane_idle(status)
                        and anchor_stall >= ANCHOR_STALL_SECONDS
                    ):
                        message = "backend terminal completion event missing after prompt was accepted"
                        conn.execute(
                            """
                            UPDATE queue_items
                            SET status='needs_review', completed_at=?, last_error=?,
                                completion_cursor=?, updated_at=?
                            WHERE id=?
                            """,
                            (now, message, encoded, now, running["id"]),
                        )
                        conn.execute(
                            "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                            (now, queue_id),
                        )
                        _event(conn, queue_id, running["id"], "item_needs_review", {
                            "reason": "terminal_event_missing_after_anchor",
                        })
                        return
                    if outcome == "untracked":
                        if _pane_working(status):
                            # One-time safe migration for a task already running
                            # when this schema was deployed. Future completion is
                            # still observed from this cursor onward.
                            conn.execute(
                                """
                                UPDATE queue_items
                                SET completion_cursor=?, observed_busy=1, updated_at=?
                                WHERE id=?
                                """,
                                (encoded, now, running["id"]),
                            )
                            _event(conn, queue_id, running["id"], "item_cursor_migrated", {
                                "pane_status": status,
                            })
                        elif _pane_idle(status):
                            message = "completion cursor unavailable after scheduler upgrade; manual review required"
                            conn.execute(
                                """
                                UPDATE queue_items
                                SET status='needs_review', completed_at=?, last_error=?,
                                    completion_cursor=?, updated_at=?
                                WHERE id=?
                                """,
                                (now, message, encoded, now, running["id"]),
                            )
                            _event(conn, queue_id, running["id"], "item_needs_review", {
                                "reason": "missing_completion_cursor",
                            })
                            conn.execute(
                                "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                                (now, queue_id),
                            )
                            return
                        else:
                            return
                    else:
                        if encoded != cursor_text:
                            conn.execute(
                                "UPDATE queue_items SET completion_cursor=?, updated_at=? WHERE id=?",
                                (encoded, now, running["id"]),
                            )
                        if not outcome:
                            return
                        conn.execute(
                            """
                            UPDATE queue_items
                            SET status=?, completed_at=?, updated_at=?,
                                last_error=CASE WHEN ?='completed' THEN '' ELSE ? END
                            WHERE id=?
                            """,
                            (
                                outcome,
                                now,
                                now,
                                outcome,
                                f"turn ended with {evidence}",
                                running["id"],
                            ),
                        )
                        _event(conn, queue_id, running["id"], f"item_{outcome}", {
                            "mode": mode,
                            "pane_status": status,
                            "completion_evidence": evidence,
                        })
                        if outcome != "completed":
                            conn.execute(
                                "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                                (now, queue_id),
                            )
                            _event(conn, queue_id, running["id"], "queue_paused", {
                                "reason": f"item_{outcome}",
                            })
                            return
                        items = _items(conn, queue_id)
                        waiting = next((it for it in items if it["status"] == "waiting"), None)
                        running = None

                if running is None and waiting is None:
                    blocker = next(
                        (
                            it for it in items
                            if str(it["status"] or "") in {"failed", "needs_review"}
                        ),
                        None,
                    )
                    if blocker is not None:
                        conn.execute(
                            "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                            (now, queue_id),
                        )
                        _event(conn, queue_id, blocker["id"], "queue_paused", {
                            "reason": f"item_{blocker['status']}",
                        })
                        return
                    conn.execute(
                        "UPDATE queues SET status='finished', finished_at=COALESCE(finished_at, ?), updated_at=?, final_summary_sent=1 WHERE id=?",
                        (now, now, queue_id),
                    )
                    _event(conn, queue_id, None, "queue_finished", {"mode": mode})
                elif (
                    running is None
                    and waiting is not None
                    and _dispatch_ready(
                        conn,
                        queue,
                        pane,
                        status,
                        now,
                        "queue_item",
                        event=_event,
                        evidence_timeout_seconds=EVIDENCE_UNAVAILABLE_SECONDS,
                    )
                ):
                    total = len(items)
                    text = str(waiting["raw_text"] or "")
                    completion_cursor = _completion_cursor(pane)
                    wrapped_hash = _prompt_hash(text)
                    completion_cursor["prompt_hash"] = wrapped_hash
                    completion_cursor["origin_offset"] = int(completion_cursor.get("offset") or 0)
                    encoded = json.dumps(completion_cursor, ensure_ascii=False, separators=(",", ":"))
                    pending_send = (
                        str(waiting["id"]),
                        text,
                        encoded,
                        int(waiting["position"] or 0),
                    )

    return pending_send


def _active_scheduler_rows() -> list[sqlite3.Row]:
    with _LOCK:
        with _store.connection() as conn:
            _init_db(conn)
            rows = list(
                conn.execute(
                    """
                    SELECT * FROM queues
                    WHERE status IN ('running', 'summarizing')
                       OR (
                         status='infrastructure_blocked'
                         AND dispatch_reason IN (
                           '', 'pane_unavailable',
                           'session_unavailable', 'source_unavailable',
                           'backend_changed',
                           'manual_submission_unconfirmed', 'source_truncated', 'session_file_replaced'
                         )
                       )
                    ORDER BY created_at ASC
                    """
                ).fetchall()
            )
            rows = [row for row in rows if str(row["dispatch_reason"] or "") != "source_truncated"
                    or _has_retirable_local_control(conn, str(row["pane_id"]))]
    return oldest_queue_per_pane(rows)


async def scheduler_tick(terminal, controller_active=None) -> None:
    rows = await asyncio.to_thread(_active_scheduler_rows)
    semaphore = asyncio.Semaphore(8)

    async def process(row):
        async with semaphore:
            try:
                await _process_queue(terminal, row, controller_active)
            except Exception:
                logger.exception("queue scheduler failed while processing queue")

    await asyncio.gather(*(process(row) for row in rows))


class QueueScheduler:
    def __init__(self, terminal, controller_active=None) -> None:
        self.terminal = terminal
        self.controller_active = controller_active
        self._task: asyncio.Task | None = None
        self._stopped = asyncio.Event()

    async def start(self) -> None:
        if self._task is not None or os.environ.get("PREINPUT_QUEUE_DISABLE") == "1":
            return
        self._stopped.clear()
        self._task = asyncio.create_task(self._loop(), name="herdr-queue-scheduler")

    async def stop(self) -> None:
        self._stopped.set()
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    async def _loop(self) -> None:
        while not self._stopped.is_set():
            try:
                await scheduler_tick(self.terminal, self.controller_active)
            except Exception:
                logger.exception("queue scheduler tick failed")
            try:
                await asyncio.wait_for(self._stopped.wait(), timeout=TICK_SECONDS)
            except asyncio.TimeoutError:
                continue


def active_queue_pane_ids() -> set[str]:
    """Return pane_ids that currently have a running simple queue."""
    try:
        with _LOCK:
            with _store.connect() as conn:
                _init_db(conn)
                rows = conn.execute(
                    "SELECT DISTINCT pane_id FROM queues WHERE status = 'running' AND mode = 'simple'"
                ).fetchall()
                return {str(r["pane_id"] or "") for r in rows if r["pane_id"]}
    except Exception:
        return set()


__all__ = [
    "QueueScheduler",
    "active_queue_pane_ids",
    "create_or_append",
    "delete_waiting_item",
    "get_events",
    "get_queue",
    "get_queue_by_id",
    "pause_queue",
    "reset_queue",
    "resume_queue",
    "update_item",
]
