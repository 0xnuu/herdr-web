"""Mutable queue-item operations kept separate from the scheduler."""

from __future__ import annotations

import json

from fastapi import HTTPException


class QueueItemOperations:
    def __init__(self, store, lock, init_db, now, row, items, public, event) -> None:
        self.store = store
        self.lock = lock
        self.init_db = init_db
        self.now = now
        self.row = row
        self.items = items
        self.public = public
        self.event = event

    def reorder(self, queue_id: str, body: dict) -> dict:
        order = body.get("item_ids")
        if not isinstance(order, list) or len(order) > 1000 or any(not isinstance(i, str) for i in order) or len(set(order)) != len(order):
            raise HTTPException(status_code=400, detail="item_ids must be unique waiting task IDs")
        with self.lock:
            with self.store.connection() as conn:
                self.init_db(conn)
                conn.execute("BEGIN IMMEDIATE")
                queue = self.row(conn, queue_id)
                if queue is None:
                    raise HTTPException(status_code=404, detail="queue not found")
                if queue["status"] not in {"idle", "running", "paused", "infrastructure_blocked"}:
                    raise HTTPException(status_code=409, detail="queue is no longer editable")
                waiting = [r for r in self.items(conn, queue_id) if r["status"] == "waiting"]
                current = [r["id"] for r in waiting]
                if set(order) != set(current) or body.get("expected_order") != current:
                    raise HTTPException(status_code=409, detail="waiting tasks changed; refresh before reordering")
                now = self.now()
                # Only permute waiting slots. Sending/running/completed tasks
                # retain their identities and positions throughout the transaction.
                slots = [r["position"] for r in waiting]
                for item_id, slot in zip(order, slots):
                    conn.execute("UPDATE queue_items SET position=?, updated_at=? WHERE id=? AND status='waiting'", (slot, now, item_id))
                conn.execute("UPDATE queues SET updated_at=? WHERE id=?", (now, queue_id))
                self.event(conn, queue_id, None, "items_reordered", {"item_ids": order})
                return {"ok": True, "queue": self.public(self.row(conn, queue_id), self.items(conn, queue_id))}

    def update(self, queue_id: str, item_id: str, body: dict) -> dict:
        status = str((body or {}).get("status") or "").strip()
        if status not in {"waiting", "completed", "failed", "skipped", "needs_review"}:
            raise HTTPException(status_code=400, detail="unsupported item status")
        now = self.now()
        with self.lock:
            with self.store.connection() as conn:
                self.init_db(conn)
                queue = self.row(conn, queue_id)
                if queue is None:
                    raise HTTPException(status_code=404, detail="queue not found")
                queue_status = str(queue["status"] or "")
                if queue_status not in {
                    "idle",
                    "running",
                    "paused",
                    "infrastructure_blocked",
                }:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            "cannot update an item from queue in status "
                            f"{queue_status}"
                        ),
                    )
                item = conn.execute(
                    "SELECT * FROM queue_items WHERE id=? AND queue_id=?",
                    (item_id, queue_id),
                ).fetchone()
                if item is None:
                    raise HTTPException(status_code=404, detail="item not found")
                current_status = str(item["status"] or "")
                if current_status in {"sending", "running"}:
                    raise HTTPException(
                        status_code=409,
                        detail="task has already started and cannot be updated",
                    )
                if status == current_status:
                    return {
                        "ok": True,
                        "queue": self.public(
                            queue,
                            self.items(conn, queue_id),
                        ),
                    }
                allowed_targets = (
                    {"completed", "failed", "skipped", "needs_review"}
                    if current_status
                    in {"waiting", "failed", "needs_review"}
                    else set()
                )
                if status not in allowed_targets:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            "item status transition is not allowed: "
                            f"{current_status} -> {status}"
                        ),
                    )
                updated = conn.execute(
                    """
                    UPDATE queue_items
                    SET status=?,
                        completed_at=CASE
                          WHEN ? IN ('completed','failed','skipped','needs_review')
                          THEN COALESCE(completed_at, ?)
                          ELSE completed_at
                        END,
                        updated_at=?
                    WHERE id=? AND queue_id=? AND status=?
                      AND EXISTS (
                        SELECT 1 FROM queues
                        WHERE id=? AND status=?
                      )
                    """,
                    (
                        status,
                        status,
                        now,
                        now,
                        item_id,
                        queue_id,
                        current_status,
                        queue_id,
                        queue_status,
                    ),
                )
                if updated.rowcount != 1:
                    raise HTTPException(
                        status_code=409,
                        detail="queue or task state changed before the update",
                    )
                self.event(conn, queue_id, item_id, "item_status", {"status": status})
                queue = self.row(conn, queue_id)
                return {
                    "ok": True,
                    "queue": self.public(queue, self.items(conn, queue_id)),
                }

    def delete_waiting(self, queue_id: str, item_id: str) -> dict:
        """Delete one task only while it is still waiting for dispatch."""
        now = self.now()
        with self.lock:
            with self.store.connection() as conn:
                self.init_db(conn)
                queue = self.row(conn, queue_id)
                if queue is None:
                    raise HTTPException(status_code=404, detail="queue not found")
                if str(queue["status"] or "") in {
                    "summarizing", "summary_failed",
                }:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            "cannot delete an item from queue in status "
                            f"{queue['status']}"
                        ),
                    )
                item = conn.execute(
                    "SELECT * FROM queue_items WHERE id=? AND queue_id=?",
                    (item_id, queue_id),
                ).fetchone()
                if item is None:
                    raise HTTPException(status_code=404, detail="item not found")
                if str(item["status"] or "") != "waiting":
                    raise HTTPException(
                        status_code=409,
                        detail="task has already started and cannot be deleted",
                    )
                deleted_position = int(item["position"] or 0)
                deleted = conn.execute(
                    """
                    DELETE FROM queue_items
                    WHERE id=? AND queue_id=? AND status='waiting'
                    """,
                    (item_id, queue_id),
                )
                if deleted.rowcount != 1:
                    raise HTTPException(
                        status_code=409,
                        detail="task has already started and cannot be deleted",
                    )
                remaining = self.items(conn, queue_id)
                for position, remaining_item in enumerate(remaining, start=1):
                    if int(remaining_item["position"] or 0) == position:
                        continue
                    conn.execute(
                        "UPDATE queue_items SET position=?, updated_at=? WHERE id=?",
                        (position, now, remaining_item["id"]),
                    )
                remaining = self.items(conn, queue_id)
                if remaining:
                    conn.execute(
                        "UPDATE queues SET updated_at=? WHERE id=?",
                        (now, queue_id),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE queues
                        SET status='finished',
                            finished_at=COALESCE(finished_at, ?),
                            updated_at=?,
                            final_summary_sent=1,
                            dispatch_cursor='',
                            dispatch_waiting=0,
                            dispatch_reason=''
                        WHERE id=?
                        """,
                        (now, now, queue_id),
                    )
                self.event(conn, queue_id, item_id, "item_deleted", {
                    "position": deleted_position,
                    "remaining": len(remaining),
                })
                queue = self.row(conn, queue_id)
                return {"ok": True, "queue": self.public(queue, remaining)}

    def events(self, queue_id: str, limit: int = 40) -> dict:
        limit = max(1, min(int(limit or 40), 200))
        with self.lock:
            with self.store.connection() as conn:
                self.init_db(conn)
                if self.row(conn, queue_id) is None:
                    raise HTTPException(status_code=404, detail="queue not found")
                rows = conn.execute(
                    """
                    SELECT * FROM queue_events
                    WHERE queue_id=?
                    ORDER BY id DESC
                    LIMIT ?
                    """,
                    (queue_id, limit),
                ).fetchall()
                events = []
                for row in reversed(list(rows)):
                    try:
                        payload = json.loads(row["payload_json"] or "{}")
                    except Exception:
                        payload = {}
                    events.append({
                        "id": row["id"],
                        "queue_id": row["queue_id"],
                        "item_id": row["item_id"],
                        "type": row["type"],
                        "payload": payload,
                        "created_at": row["created_at"],
                    })
                return {"ok": True, "events": events}
