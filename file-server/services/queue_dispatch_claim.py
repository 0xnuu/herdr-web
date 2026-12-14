"""Two-phase queue transport claim after a fresh pane revalidation."""

from __future__ import annotations

import asyncio
import json
from typing import Any

from services.queue_completion import _decode_cursor
from services.queue_dispatch_gate import (
    arm_dispatch_gate,
    revalidate_dispatch,
)
from services.queue_manual_fence import exists as manual_fence_exists


def confirm_item_dispatch(
    queue_id: str,
    item_id: str,
    *,
    context: tuple[Any, Any, Any, Any, Any],
) -> bool:
    """Commit a successful transport response without ever reopening replay."""
    store, lock, init_db, event, now_fn = context
    now = now_fn()
    with lock:
        with store.connection() as conn:
            init_db(conn)
            updated = conn.execute(
                """
                UPDATE queue_items
                SET status='running', updated_at=?
                WHERE id=? AND queue_id=? AND status='sending'
                """,
                (now, item_id, queue_id),
            )
            if updated.rowcount == 1:
                event(conn, queue_id, item_id, "item_sent", {})
                return True

            message = (
                "transport accepted but the sending claim changed before "
                "its response was committed"
            )
            conn.execute(
                """
                UPDATE queue_items
                SET status='needs_review',
                    completed_at=COALESCE(completed_at, ?),
                    last_error=?,
                    updated_at=?
                WHERE id=? AND queue_id=?
                """,
                (now, message, now, item_id, queue_id),
            )
            conn.execute(
                "UPDATE queues SET status='paused', updated_at=? WHERE id=?",
                (now, queue_id),
            )
            event(conn, queue_id, item_id, "item_needs_review", {
                "reason": "post_send_state_conflict",
            })
            return False


def _persist_pending_dispatch_claim(
    pane_id: str,
    queue_id: str,
    previous_cursor_text: str,
    *,
    mode: str,
    context: tuple[Any, Any, Any, Any, Any],
    item_id: str | None,
    item_position: int,
    fresh_pane: dict | None,
    state: str,
    gate_cursor: str,
    evidence: str,
    replacement_cursor: str,
    replacement_session_file: str,
    replacement_session_id: str,
) -> bool:
    """Persist one claim synchronously; callers run this transaction in a worker."""
    store, lock, init_db, event, now_fn = context
    now = now_fn()
    with lock:
        with store.connection() as conn:
            init_db(conn)
            queue = conn.execute(
                "SELECT * FROM queues WHERE id=?",
                (queue_id,),
            ).fetchone()
            if queue is None:
                return False
            if item_id is not None:
                item = conn.execute(
                    "SELECT status FROM queue_items WHERE id=? AND queue_id=?",
                    (item_id, queue_id),
                ).fetchone()
                first_waiting = conn.execute(
                    """
                    SELECT id FROM queue_items
                    WHERE queue_id=? AND status='waiting'
                    ORDER BY position ASC LIMIT 1
                    """,
                    (queue_id,),
                ).fetchone()
                has_running = conn.execute(
                    """
                    SELECT 1 FROM queue_items
                    WHERE queue_id=? AND status IN ('sending', 'running')
                    LIMIT 1
                    """,
                    (queue_id,),
                ).fetchone()
                if (
                    item is None
                    or str(item["status"] or "") != "waiting"
                    or first_waiting is None
                    or str(first_waiting["id"] or "") != item_id
                    or has_running is not None
                    or str(queue["status"] or "") != "running"
                    or bool(queue["dispatch_waiting"])
                ):
                    return False
            else:
                if (
                    str(queue["status"] or "") != "summarizing"
                    or bool(queue["final_summary_sent"])
                    or bool(queue["summary_dispatch_confirmed"])
                    or bool(queue["dispatch_waiting"])
                ):
                    return False
                unresolved = conn.execute(
                    """
                    SELECT id, status FROM queue_items
                    WHERE queue_id=?
                      AND status NOT IN ('completed', 'skipped')
                    ORDER BY position ASC
                    LIMIT 1
                    """,
                    (queue_id,),
                ).fetchone()
                if unresolved is not None:
                    unresolved_status = str(unresolved["status"] or "")
                    reopened = unresolved_status in {
                        "waiting", "sending", "running",
                    }
                    next_status = "running" if reopened else "paused"
                    reason = "items_reopened" if reopened else "blocking_item"
                    conn.execute(
                        """
                        UPDATE queues
                        SET status=?, updated_at=?
                        WHERE id=? AND status='summarizing'
                          AND final_summary_sent=0
                        """,
                        (next_status, now, queue_id),
                    )
                    event(
                        conn,
                        queue_id,
                        str(unresolved["id"] or "") or None,
                        "summary_dispatch_deferred",
                        {
                            "reason": reason,
                            "item_status": unresolved_status,
                            "phase": "pre_send_claim",
                        },
                    )
                    return False

            if state == "ready" and manual_fence_exists(conn, pane_id):
                state = "waiting"
                evidence = "manual_submission_pending"
                gate_cursor = previous_cursor_text

            if state == "ready":
                if item_id is not None:
                    updated = conn.execute(
                        """
                        UPDATE queue_items
                        SET status='sending', sent_at=?, observed_busy=0,
                            wrapped_text_hash=?, completion_cursor=?,
                            sent_session_file=?, sent_session_id=?, updated_at=?
                        WHERE id=? AND queue_id=? AND status='waiting'
                        """,
                        (
                            now,
                            str(_decode_cursor(replacement_cursor).get("prompt_hash") or ""),
                            replacement_cursor,
                            replacement_session_file,
                            replacement_session_id,
                            now,
                            item_id,
                            queue_id,
                        ),
                    )
                else:
                    updated = conn.execute(
                        """
                        UPDATE queues
                        SET final_summary_sent=1, summary_sent_at=?,
                            summary_cursor=?, summary_session_file=?,
                            summary_session_id=?, summary_dispatch_confirmed=0,
                            updated_at=?
                        WHERE id=? AND status='summarizing'
                          AND final_summary_sent=0
                        """,
                        (
                            now,
                            replacement_cursor,
                            replacement_session_file,
                            replacement_session_id,
                            now,
                            queue_id,
                        ),
                    )
                if updated.rowcount != 1:
                    return False
                if item_id is not None:
                    event(conn, queue_id, item_id, "item_dispatching", {
                        "position": item_position,
                        "mode": mode,
                    })
                else:
                    event(conn, queue_id, None, "summary_dispatching", {
                        "mode": mode,
                    })
                return True

            event_name = (
                "item_dispatch_deferred"
                if item_id is not None
                else "summary_dispatch_deferred"
            )
            event(conn, queue_id, item_id, event_name, {
                "reason": evidence,
                "phase": "pre_send_revalidation",
            })
            if state == "blocked":
                conn.execute(
                    """
                    UPDATE queues
                    SET status='infrastructure_blocked', dispatch_cursor='',
                        dispatch_waiting=0, dispatch_reason=?, updated_at=?
                    WHERE id=?
                    """,
                    (evidence, now, queue_id),
                )
                event(conn, queue_id, item_id, "scheduler_error", {
                    "reason": "pre_send_revalidation_failed",
                    "completion_evidence": evidence,
                })
            else:
                assert fresh_pane is not None
                fresh_status = str(fresh_pane.get("status") or "unknown").lower()
                arm_dispatch_gate(
                    conn,
                    queue_id,
                    fresh_pane,
                    fresh_status,
                    now,
                    evidence,
                    event=event,
                    cursor=gate_cursor,
                )
            return False


async def claim_pending_dispatch(
    terminal,
    pane_id: str,
    queue_id: str,
    previous_cursor_text: str,
    *,
    mode: str,
    context: tuple[Any, Any, Any, Any, Any],
    item_id: str | None = None,
    item_position: int = 0,
) -> bool:
    """Revalidate first, then persist the transport claim immediately before send."""
    fresh_pane: dict | None = None
    try:
        fresh_pane = await terminal.pane(pane_id)
        state, gate_cursor, evidence = revalidate_dispatch(
            previous_cursor_text,
            fresh_pane,
        )
    except Exception:  # noqa: BLE001 - transport remains unclaimed on uncertainty
        state = "blocked"
        gate_cursor = previous_cursor_text
        evidence = "pane_unavailable"

    replacement_cursor = ""
    replacement_session_file = ""
    replacement_session_id = ""
    if state == "ready" and fresh_pane is not None:
        previous = _decode_cursor(previous_cursor_text)
        replacement = _decode_cursor(gate_cursor)
        for field in ("active_turn_id", "boundary_active", "boundary_failure_hint"):
            replacement.pop(field, None)
        replacement["prompt_hash"] = str(previous.get("prompt_hash") or "")
        if previous.get("offset") not in (None, ""):
            replacement["offset"] = int(previous.get("offset") or 0)
        origin = previous.get("origin_offset")
        if origin in (None, ""):
            origin = previous.get("offset") or replacement.get("offset") or 0
        replacement["origin_offset"] = int(origin or 0)
        replacement_cursor = json.dumps(
            replacement,
            ensure_ascii=False,
            separators=(",", ":"),
        )
        replacement_session_file = str(replacement.get("path") or "")
        replacement_session_id = str(replacement.get("session_id") or "")

    return await asyncio.to_thread(
        _persist_pending_dispatch_claim,
        pane_id,
        queue_id,
        previous_cursor_text,
        mode=mode,
        context=context,
        item_id=item_id,
        item_position=item_position,
        fresh_pane=fresh_pane,
        state=state,
        gate_cursor=gate_cursor,
        evidence=evidence,
        replacement_cursor=replacement_cursor,
        replacement_session_file=replacement_session_file,
        replacement_session_id=replacement_session_id,
    )


__all__ = ["claim_pending_dispatch", "confirm_item_dispatch"]
