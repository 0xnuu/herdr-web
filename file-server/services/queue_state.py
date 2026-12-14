"""Small shared state predicates for queue admission and scheduling."""

from __future__ import annotations

import time
from collections.abc import Iterable
from typing import Any


ACTIVE_QUEUE_STATUSES = (
    "idle",
    "running",
    "paused",
    "summarizing",
    "summary_failed",
    "infrastructure_blocked",
)
RETRYABLE_BLOCK_REASONS = frozenset({
    "",
    "pane_unavailable",
    "session_unavailable",
    "source_unavailable",
    # Stale manual fences from a previous Agent on the same pane can briefly
    # report backend_changed; after they retire the queue must resume.
    "backend_changed",
})


def pane_idle(status: str) -> bool:
    return str(status or "").lower() in {"idle", "done"}


def pane_working(status: str) -> bool:
    return str(status or "").lower() in {
        "working", "thinking", "streaming", "tools", "cancelling",
    }


def blocking_items(items: Iterable[Any]) -> list[Any]:
    return [
        item for item in items
        if str(item["status"] or "") in {"failed", "needs_review"}
    ]


def completion_source_unavailable(evidence: str) -> bool:
    return str(evidence or "") in {
        "backend_changed", "session_unavailable", "source_unavailable",
    }


def completion_cursor_progressed(previous: dict, advanced: dict) -> bool:
    """Return whether an append-only completion cursor moved forward."""
    return int(advanced.get("offset") or 0) > int(previous.get("offset") or 0)


def track_evidence_gap(cursor: dict, evidence: str) -> float:
    """Return continuous evidence outage duration and reset after recovery."""
    if not completion_source_unavailable(evidence):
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


def track_anchor_stall_gap(cursor: dict, *, stalled: bool) -> float:
    """Return continuous anchored-but-idle duration and reset outside it.

    A prompt that was accepted (anchor exists) while the runtime pane stays
    idle should produce a backend terminal event promptly. This tracks how
    long that combination persists so the scheduler can stop waiting on a
    session file that will never record the completion marker.
    """
    if not stalled:
        cursor["anchor_idle_since"] = 0
        return 0.0
    now_epoch = time.time()
    try:
        started = float(cursor.get("anchor_idle_since") or 0)
    except (TypeError, ValueError):
        started = 0.0
    if started <= 0:
        cursor["anchor_idle_since"] = now_epoch
        return 0.0
    return max(0.0, now_epoch - started)


def queue_is_finalizing(queue: Any, items: list[Any]) -> bool:
    status = str(queue["status"] or "")
    has_open = any(
        str(item["status"] or "") in {"waiting", "sending", "running"}
        for item in items
    )
    return status in {"running", "paused"} and not has_open


def current_queue(conn: Any, pane_id: str, include_finished: bool = False) -> Any:
    """Resolve the scheduler-visible batch before any newer finished history."""
    statuses = ACTIVE_QUEUE_STATUSES + (("finished",) if include_finished else ())
    placeholders = ",".join("?" for _ in statuses)
    return conn.execute(
        f"""
        SELECT * FROM queues
        WHERE pane_id=? AND status IN ({placeholders})
        ORDER BY
          CASE WHEN status='finished' THEN 1 ELSE 0 END ASC,
          CASE WHEN status='finished' THEN created_at END DESC,
          CASE WHEN status!='finished' THEN created_at END ASC
        LIMIT 1
        """,
        (pane_id, *statuses),
    ).fetchone()


def retryable_block_reason(reason: str) -> bool:
    return str(reason or "") in RETRYABLE_BLOCK_REASONS


def oldest_queue_per_pane(rows: Iterable[Any]) -> list[Any]:
    selected: list[Any] = []
    seen: set[str] = set()
    for row in rows:
        pane_id = str(row["pane_id"] or "")
        if pane_id not in seen:
            seen.add(pane_id)
            selected.append(row)
    return selected


__all__ = [
    "ACTIVE_QUEUE_STATUSES",
    "RETRYABLE_BLOCK_REASONS",
    "blocking_items",
    "completion_cursor_progressed",
    "completion_source_unavailable",
    "current_queue",
    "oldest_queue_per_pane",
    "pane_idle",
    "pane_working",
    "queue_is_finalizing",
    "retryable_block_reason",
    "track_anchor_stall_gap",
    "track_evidence_gap",
]
