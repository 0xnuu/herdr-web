"""Durable pre-dispatch gate for the Herdr queue scheduler."""

from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import Callable
from typing import Any

from services.queue_completion import _decode_cursor, _detect_active_turn, _turn_boundary_cursor
from services.queue_manual_fence import advance as advance_manual_fence
from services.queue_state import pane_idle


EventWriter = Callable[[sqlite3.Connection, str, str | None, str, Any], None]
NO_TURN_IDLE_CONFIRMATION_SECONDS = 2.0


def _cursor_has_session_identity(cursor: dict) -> bool:
    return bool(
        str(cursor.get("path") or "")
        or str(cursor.get("session_id") or "")
        or (
            int(cursor.get("device") or 0)
            and int(cursor.get("inode") or 0)
        )
    )


def _pane_has_session_identity(pane: dict) -> bool:
    # A process can exist before the CLI creates its first session. PID-only
    # discovery is a locator for later binding, not durable conversation ID.
    kind = str(pane.get("agent_session_kind") or "")
    return kind in {"id", "path"} and bool(str(pane.get("agent_session_value") or ""))


def _completion_source_unavailable(evidence: str) -> bool:
    return str(evidence or "") in {
        "no_turn_evidence",
        "oversize_record_fragment",
        "session_unavailable",
        "source_unavailable",
        "tail_inconclusive",
    }


def _track_evidence_gap(cursor: dict, evidence: str) -> float:
    if not _completion_source_unavailable(evidence):
        cursor["evidence_missing_since"] = 0
        return 0.0
    now_epoch = time.time()
    try:
        started = float(cursor.get("evidence_missing_since") or 0)
    except (TypeError, ValueError):
        started = 0.0
    if started <= 0:
        cursor["evidence_missing_since"] = now_epoch
        return 0.0
    return max(0.0, now_epoch - started)


def encode_turn_boundary_cursor(pane: dict) -> str:
    return json.dumps(
        _turn_boundary_cursor(pane),
        ensure_ascii=False,
        separators=(",", ":"),
    )


def initial_dispatch_gate(pane: dict) -> tuple[bool, str, str]:
    """Admit only when durable history and runtime status both say idle."""
    active, cursor, evidence = _detect_active_turn(pane)
    status = str(pane.get("status") or "unknown").lower()
    encoded = json.dumps(cursor, ensure_ascii=False, separators=(",", ":"))
    if active is True:
        return True, encoded, "active_turn"
    if active is False and pane_idle(status):
        return False, encoded, "idle_confirmed"
    if active is False:
        return True, encoded, "status_confirmation"

    # A brand-new CLI may not have created a durable session file yet.  It is
    # the sole no-evidence case that can be admitted, and only while the runtime
    # itself is idle.  Existing/resolved sessions fail closed.
    has_session_identity = (
        _cursor_has_session_identity(cursor)
        or _pane_has_session_identity(pane)
    )
    if not has_session_identity and pane_idle(status):
        return False, encoded, "fresh_session"
    return True, encoded, evidence or "evidence_unknown"


def _same_durable_boundary(previous: dict, current: dict) -> bool:
    if not (
        _cursor_has_session_identity(previous)
        and _cursor_has_session_identity(current)
    ):
        return False
    text_fields = ("backend", "session_id", "path")
    int_fields = ("offset", "device", "inode")
    return (
        all(
            str(previous.get(field) or "") == str(current.get(field) or "")
            for field in text_fields
        )
        and all(
            int(previous.get(field) or 0) == int(current.get(field) or 0)
            for field in int_fields
        )
    )


def revalidate_dispatch(
    previous_cursor_value: str | dict | None,
    pane: dict,
) -> tuple[str, str, str]:
    """Recheck the live pane snapshot immediately before transport submission.

    The scheduler can spend time retiring manual fences after its first pane
    read. A session rotation or automatic continuation during that interval
    must therefore invalidate the earlier admission instead of being crossed
    by the queued prompt.
    """
    waiting, fresh_cursor_text, detection = initial_dispatch_gate(pane)
    previous = _decode_cursor(previous_cursor_value)
    fresh = _decode_cursor(fresh_cursor_text)
    identity_evidence = _identity_change(previous, fresh)
    if identity_evidence:
        encoded = json.dumps(previous, ensure_ascii=False, separators=(",", ":"))
        return "blocked", encoded, identity_evidence
    if (
        _cursor_has_session_identity(previous)
        and not _cursor_has_session_identity(fresh)
    ):
        encoded = json.dumps(previous, ensure_ascii=False, separators=(",", ":"))
        return "waiting", encoded, "session_unavailable"
    if (
        waiting
        and detection == "no_turn_evidence"
        and pane_idle(str(pane.get("status") or "unknown"))
        and _same_durable_boundary(previous, fresh)
    ):
        # Reaching pre-send revalidation means dispatch_ready() already held
        # this exact no-turn boundary idle for its stabilization interval.
        # Do not restart that timer unless the durable boundary moved.
        return "ready", fresh_cursor_text, "stable_new_session_idle"
    if waiting:
        return "waiting", fresh_cursor_text, detection or "evidence_unknown"
    return "ready", fresh_cursor_text, detection or "idle_confirmed"


def arm_dispatch_gate(
    conn: sqlite3.Connection,
    queue_id: str,
    pane: dict,
    status: str,
    now: str,
    reason: str,
    *,
    event: EventWriter,
    cursor: str = "",
) -> None:
    conn.execute(
        """
        UPDATE queues
        SET dispatch_cursor=?, dispatch_waiting=1, dispatch_reason=?, updated_at=?
        WHERE id=?
        """,
        (cursor or encode_turn_boundary_cursor(pane), reason, now, queue_id),
    )
    event(conn, queue_id, None, "dispatch_gate_armed", {
        "reason": reason,
        "pane_status": status,
    })


def _identity_change(previous: dict, current: dict) -> str:
    pairs = (
        ("backend", "backend_changed"),
        ("session_id", "session_changed"),
        ("path", "session_file_changed"),
    )
    for field, evidence in pairs:
        old = str(previous.get(field) or "").lower()
        new = str(current.get(field) or "").lower()
        if old and new and old != new:
            return evidence
    old_device = int(previous.get("device") or 0)
    old_inode = int(previous.get("inode") or 0)
    new_device = int(current.get("device") or 0)
    new_inode = int(current.get("inode") or 0)
    if all((old_device, old_inode, new_device, new_inode)) and (
        old_device,
        old_inode,
    ) != (new_device, new_inode):
        return "session_file_replaced"
    return ""


def _block_queue(
    conn: sqlite3.Connection,
    queue_id: str,
    now: str,
    evidence: str,
    *,
    event: EventWriter,
) -> None:
    conn.execute(
        """
        UPDATE queues
        SET status='infrastructure_blocked', dispatch_cursor='',
            dispatch_waiting=0, dispatch_reason=?, updated_at=?
        WHERE id=?
        """,
        (evidence or "unknown", now, queue_id),
    )
    event(conn, queue_id, None, "scheduler_error", {
        "reason": "dispatch_completion_evidence_unavailable",
        "completion_evidence": evidence or "unknown",
    })


def dispatch_ready(
    conn: sqlite3.Connection,
    queue: sqlite3.Row,
    pane: dict,
    status: str,
    now: str,
    reason: str,
    *,
    event: EventWriter,
    evidence_timeout_seconds: float,
) -> bool:
    """Re-read the durable tail and authorize only a jointly idle pane."""
    queue_id = str(queue["id"] or "")
    stored_cursor = _decode_cursor(str(queue["dispatch_cursor"] or ""))

    manual_state, manual_evidence = advance_manual_fence(
        conn,
        str(queue["pane_id"] or ""),
        pane,
        status,
        now,
        evidence_timeout_seconds=evidence_timeout_seconds,
    )
    if manual_state == "blocked":
        _block_queue(conn, queue_id, now, manual_evidence, event=event)
        return False
    # Manual-fence advancement can perform bounded history I/O. Re-sample the
    # current durable gate afterwards so an automatic continuation or session
    # rotation that appeared during that scan cannot be hidden by a stale
    # pre-scan snapshot.
    waiting, fresh_cursor_text, detection = initial_dispatch_gate(pane)
    fresh_cursor = _decode_cursor(fresh_cursor_text)
    if (
        bool(queue["dispatch_waiting"])
        and _cursor_has_session_identity(stored_cursor)
        and not (
            _cursor_has_session_identity(fresh_cursor)
            or _pane_has_session_identity(pane)
        )
    ):
        # A queue that already owns a durable session boundary is not a
        # brand-new CLI merely because current resolution is temporarily
        # unavailable. Preserve the stored identity and fail closed through the
        # normal continuous-outage timer.
        waiting = True
        detection = "session_unavailable"
    if manual_state == "waiting":
        if not bool(queue["dispatch_waiting"]):
            arm_dispatch_gate(
                conn,
                queue_id,
                pane,
                status,
                now,
                "manual_submission_pending",
                event=event,
                cursor=fresh_cursor_text,
            )
        return False

    if bool(queue["dispatch_waiting"]):
        identity_evidence = _identity_change(stored_cursor, fresh_cursor)
        if identity_evidence:
            _block_queue(conn, queue_id, now, identity_evidence, event=event)
            return False

    if not waiting:
        if bool(queue["dispatch_waiting"]):
            conn.execute(
                """
                UPDATE queues
                SET dispatch_cursor='', dispatch_waiting=0,
                    dispatch_reason='', updated_at=?
                WHERE id=?
                """,
                (now, queue_id),
            )
            event(conn, queue_id, None, "dispatch_gate_released", {
                "reason": str(queue["dispatch_reason"] or reason),
                "pane_status": status,
                "completion_evidence": detection,
            })
        return True

    if not bool(queue["dispatch_waiting"]):
        arm_dispatch_gate(
            conn,
            queue_id,
            pane,
            status,
            now,
            detection or reason,
            event=event,
            cursor=fresh_cursor_text,
        )
        return False

    # Preserve the originally armed identity/cursor.  Only outage timing is
    # mutable, so appending queue items can never move the safety boundary.
    tracked_cursor = dict(stored_cursor or fresh_cursor)
    evidence_gap = _track_evidence_gap(tracked_cursor, detection)
    encoded = json.dumps(tracked_cursor, ensure_ascii=False, separators=(",", ":"))
    if encoded != str(queue["dispatch_cursor"] or ""):
        conn.execute(
            "UPDATE queues SET dispatch_cursor=?, updated_at=? WHERE id=?",
            (encoded, now, queue_id),
        )
    if (
        detection == "no_turn_evidence"
        and pane_idle(status)
        and evidence_gap >= NO_TURN_IDLE_CONFIRMATION_SECONDS
    ):
        conn.execute(
            """
            UPDATE queues
            SET dispatch_cursor='', dispatch_waiting=0,
                dispatch_reason='', updated_at=?
            WHERE id=?
            """,
            (now, queue_id),
        )
        event(conn, queue_id, None, "dispatch_gate_released", {
            "reason": str(queue["dispatch_reason"] or reason),
            "pane_status": status,
            "completion_evidence": "stable_new_session_idle",
        })
        return True
    if _completion_source_unavailable(detection) and evidence_gap >= evidence_timeout_seconds:
        _block_queue(conn, queue_id, now, detection, event=event)
    return False


__all__ = [
    "arm_dispatch_gate",
    "dispatch_ready",
    "encode_turn_boundary_cursor",
    "initial_dispatch_gate",
    "revalidate_dispatch",
]
