"""Persistent fences for out-of-band pane submissions."""

from __future__ import annotations

import json
import sqlite3
import time
import sys
from pathlib import Path
from datetime import datetime

from services.queue_completion import (
    _decode_cursor,
    _completion_cursor_for_scan,
    _detect_active_turn,
    _prompt_hash,
    _scan_completion,
)
from services.queue_state import pane_idle


_FATAL_EVIDENCE = {
    "missing_cursor",
    "session_file_replaced",
    "source_truncated",
}
# Pane reused after Agent switch (codex→grok) or session/file rotation leaves
# orphan fences. Retire them; the queue's own live dispatch gate still blocks
# active turns. Treating backend_changed as fatal permanently stuck simple
# queues with "基础设施阻塞" after a backend swap on the same pane.
_SUPERSEDED_FENCE_EVIDENCE = {
    "backend_changed",
    "session_changed",
    "session_file_changed",
}
_UNAVAILABLE_EVIDENCE = {
    "session_unavailable",
    "source_unavailable",
}
# Keep one scheduler pass large enough to clear the 25-fence production
# incident, while bounding synchronous history scans under the global DB lock.
MAX_FENCE_RETIREMENTS_PER_TICK = 32
MAX_FENCE_SCANS_PER_TICK = 1
_NON_TURN_LOCAL_COMMANDS = frozenset({"/model", "/models", "/sessions", "/permissions", "/theme", "/themes", "/help"})
_NON_TURN_LOCAL_COMMAND_HASHES = frozenset(
    _prompt_hash(command) for command in _NON_TURN_LOCAL_COMMANDS
)


def _is_non_turn_local_command(pane: dict, prompt_text: str | None) -> bool:
    backend = str(pane.get("backend") or "").strip().lower()
    command = str(prompt_text or "").strip().lower()
    return backend in {"codex", "cursor", "grok", "claude", "kimi", "opencode", "agy", "gemini"} and command in _NON_TURN_LOCAL_COMMANDS


def _is_legacy_non_turn_local_fence(cursor: dict) -> bool:
    return str(cursor.get("prompt_hash") or "") in _NON_TURN_LOCAL_COMMAND_HASHES


def init_table(conn: sqlite3.Connection) -> None:
    columns = {
        str(row[1])
        for row in conn.execute("PRAGMA table_info(pane_submission_fences)").fetchall()
    }
    if columns and "id" not in columns:
        # v1 stored one fence per pane. Preserve those durable boundaries while
        # upgrading to the FIFO schema needed for rapid consecutive submits.
        conn.execute(
            "ALTER TABLE pane_submission_fences RENAME TO pane_submission_fences_v1"
        )
        conn.execute(
            """
            CREATE TABLE pane_submission_fences (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              pane_id TEXT NOT NULL,
              cursor TEXT NOT NULL,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
            SELECT pane_id, cursor, created_at, updated_at
            FROM pane_submission_fences_v1
            """
        )
        conn.execute("DROP TABLE pane_submission_fences_v1")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS pane_submission_fences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          pane_id TEXT NOT NULL,
          cursor TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_submission_fences_pane ON pane_submission_fences(pane_id, id)"
    )


def exists(conn: sqlite3.Connection, pane_id: str) -> bool:
    return conn.execute(
        "SELECT 1 FROM pane_submission_fences WHERE pane_id=?",
        (pane_id,),
    ).fetchone() is not None


def has_retirable_local_control(conn: sqlite3.Connection, pane_id: str) -> bool:
    rows = conn.execute(
        "SELECT cursor FROM pane_submission_fences WHERE pane_id=? ORDER BY id",
        (pane_id,),
    ).fetchall()
    return any(
        _is_legacy_non_turn_local_fence(
            _decode_cursor(str(row["cursor"] or ""))
        )
        for row in rows
    )


def arm(
    conn: sqlite3.Connection,
    pane_id: str,
    pane: dict,
    now: str,
    prompt_text: str | None = None,
) -> None:
    """Persist one exact pre-transport boundary for every manual submit."""
    # Picker commands are handled entirely by the CLI and never append an
    # Agent user turn. Arming a task fence for them can therefore never be
    # confirmed and would permanently block the next simple-queue item.
    if _is_non_turn_local_command(pane, prompt_text):
        return
    active, cursor, _ = _detect_active_turn(pane)
    prompt_hash = _prompt_hash(prompt_text) if prompt_text is not None else ""
    cursor.update({
        # The terminal UI may normalize attachments, slash commands, or other
        # local-control wrappers before the Agent persists its user_message.
        # This fence is armed under the pane write mutex immediately before the
        # transport, so the first durable prompt after the boundary is the
        # authoritative submission even when its visible text hash differs.
        "accept_any_prompt": True,
        "activity_seen": False,
        "evidence_missing_since": 0,
        "excluded_turn_ids": (
            [str(cursor.get("active_turn_id"))]
            if active is True and cursor.get("active_turn_id")
            else []
        ),
        "excluded_turn_id": (
            str(cursor.get("active_turn_id") or "") if active is True else ""
        ),
        "preserve_prompt_exclusions": (
            [str(cursor.get("active_turn_id"))]
            if active is True and cursor.get("active_turn_id")
            else []
        ),
        "preexisting_active": active is True,
        "prompt_hash": prompt_hash,
        "skip_preexisting_terminal": (
            active is True
            and (
                str(cursor.get("backend") or "") != "codex"
                or not cursor.get("active_turn_id")
            )
        ),
        "submission_seen": False,
        "terminal_seen": False,
    })
    conn.execute(
        """
        INSERT INTO pane_submission_fences(pane_id, cursor, created_at, updated_at)
        VALUES (?, ?, ?, ?)
        """,
        (
            pane_id,
            json.dumps(cursor, ensure_ascii=False, separators=(",", ":")),
            now,
            now,
        ),
    )


def _elapsed(timestamp: str) -> float:
    if not timestamp:
        return 0.0
    try:
        started = datetime.fromisoformat(timestamp.replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return 0.0
    return max(0.0, time.time() - started)


def _source_boundary_key(cursor: dict) -> tuple[str, str, str, int, int, int] | None:
    try:
        version = int(cursor.get("version") or 0)
        offset = int(cursor.get("offset") or 0)
        device = int(cursor.get("device") or 0)
        inode = int(cursor.get("inode") or 0)
    except (TypeError, ValueError, OverflowError):
        return None
    backend = str(cursor.get("backend") or "")
    session_id = str(cursor.get("session_id") or "")
    path = str(cursor.get("path") or "")
    if (
        version != 1
        or backend not in {"codex", "cursor", "grok", "claude", "kimi", "opencode", "agy", "gemini"}
        or not session_id
        or not path
        or offset < 0
        or device <= 0
        or inode <= 0
    ):
        return None
    return (
        backend,
        session_id,
        path,
        offset,
        device,
        inode,
    )


def _propagate_consumed_turn(
    conn: sqlite3.Connection,
    pane_id: str,
    fence_id: int,
    completed: dict,
    now: str,
) -> None:
    """Prevent later FIFO fences from consuming this same durable turn."""
    anchor = str(completed.get("anchor") or "")
    if not anchor:
        return
    rows = conn.execute(
        "SELECT * FROM pane_submission_fences WHERE pane_id=? AND id>? ORDER BY id",
        (pane_id, fence_id),
    ).fetchall()
    for row in rows:
        cursor = _decode_cursor(str(row["cursor"] or ""))
        excluded = {
            str(value)
            for value in cursor.get("excluded_turn_ids", [])
            if str(value or "")
        }
        excluded.add(anchor)
        consumed = {
            str(value)
            for value in cursor.get("consumed_turn_ids", [])
            if str(value or "")
        }
        consumed.add(anchor)
        preserve = {
            str(value)
            for value in cursor.get("preserve_prompt_exclusions", [])
            if str(value or "")
        }
        known_preexisting = str(cursor.get("excluded_turn_id") or "")
        if cursor.get("preexisting_active") and (
            not known_preexisting or known_preexisting == anchor
        ):
            preserve.add(anchor)
            if str(cursor.get("backend") or "") == "codex":
                cursor["skip_preexisting_terminal"] = False
        cursor.update({
            "consumed_turn_ids": sorted(consumed),
            "excluded_turn_ids": sorted(excluded),
            "preserve_prompt_exclusions": sorted(preserve),
        })
        conn.execute(
            "UPDATE pane_submission_fences SET cursor=?, updated_at=? WHERE id=?",
            (
                json.dumps(cursor, ensure_ascii=False, separators=(",", ":")),
                now,
                row["id"],
            ),
        )


def remounted_cursor(cursor: dict, pane: dict, created_at: str) -> dict | None:
    """Recover macOS device-number changes, never a replaced/truncated file.

    Legacy fences lack a stable volume ID. The same inode and birth time older
    than the persisted fence, plus exact live session/path, bound this recovery.
    All prompt/turn evidence is still scanned from the original offset.
    """
    if sys.platform != "darwin" or not cursor.get("session_id") or not cursor.get("path"):
        return None
    try:
        current = _completion_cursor_for_scan(cursor, pane)
        if any(str(current.get(k) or "") != str(cursor.get(k) or "")
               for k in ("backend", "session_id", "path")):
            return None
        stat = Path(cursor["path"]).stat()
        created = datetime.fromisoformat(created_at.replace("Z", "+00:00")).timestamp()
        birth = float(getattr(stat, "st_birthtime", 0))
        if not (0 < birth <= created
                and int(cursor.get("inode") or 0) == stat.st_ino
                and int(current.get("inode") or 0) == stat.st_ino
                and int(cursor.get("device") or 0) > 0
                and int(cursor["device"]) != stat.st_dev
                and int(current.get("device") or 0) == stat.st_dev
                and stat.st_size >= int(cursor.get("offset") or 0)):
            return None
        return {**cursor, "device": int(stat.st_dev)}
    except (OSError, ValueError, TypeError, OverflowError):
        return None


def has_remounted_fence(conn: sqlite3.Connection, pane_id: str, pane: dict) -> bool:
    row = conn.execute(
        "SELECT cursor, created_at FROM pane_submission_fences WHERE pane_id=? ORDER BY id LIMIT 1",
        (pane_id,),
    ).fetchone()
    return bool(row and remounted_cursor(_decode_cursor(row["cursor"]), pane, row["created_at"]))


def advance(
    conn: sqlite3.Connection,
    pane_id: str,
    pane: dict,
    status: str,
    now: str,
    *,
    evidence_timeout_seconds: float,
) -> tuple[str, str]:
    """Return ``ready``, ``waiting`` or ``blocked`` for a manual submit."""
    retired_superseded = False
    retired_local_control = False
    retired_stale = False
    retired_completed = False
    retired_completion_evidence = ""
    retired_count = 0
    scan_count = 0
    fast_retirable_boundaries: set[
        tuple[str, str, str, int, int, int]
    ] = set()
    while True:
        row = conn.execute(
            "SELECT * FROM pane_submission_fences WHERE pane_id=? ORDER BY id ASC LIMIT 1",
            (pane_id,),
        ).fetchone()
        if row is None:
            if retired_local_control:
                return "ready", "local_control_retired"
            if retired_completed:
                return "ready", retired_completion_evidence or "manual_turn_completed"
            return (
                "ready",
                "stale_manual_submissions_retired"
                if retired_superseded or retired_stale
                else "",
            )
        previous = _decode_cursor(str(row["cursor"] or ""))
        previous = remounted_cursor(previous, pane, str(row["created_at"] or "")) or previous
        # Migrate fences written before picker commands were classified. The
        # queue's own fresh dispatch gate still runs after this cleanup, so a
        # later active Agent turn remains protected.
        if _is_legacy_non_turn_local_fence(previous):
            conn.execute("DELETE FROM pane_submission_fences WHERE id=?", (row["id"],))
            retired_local_control = True
            retired_count += 1
            if (
                retired_count >= MAX_FENCE_RETIREMENTS_PER_TICK
                and exists(conn, pane_id)
            ):
                return "waiting", "stale_manual_submissions_retiring"
            continue
        aged_idle = (
            pane_idle(status)
            and _elapsed(str(row["created_at"] or "")) >= evidence_timeout_seconds
        )
        boundary_key = _source_boundary_key(previous)
        if (
            aged_idle
            and boundary_key is not None
            and boundary_key in fast_retirable_boundaries
        ):
            conn.execute("DELETE FROM pane_submission_fences WHERE id=?", (row["id"],))
            retired_stale = True
            retired_count += 1
            if (
                retired_count >= MAX_FENCE_RETIREMENTS_PER_TICK
                and exists(conn, pane_id)
            ):
                return "waiting", "stale_manual_submissions_retiring"
            continue
        if scan_count >= MAX_FENCE_SCANS_PER_TICK:
            return "waiting", "manual_fence_scan_budget"
        scan_count += 1
        outcome, evidence, advanced = _scan_completion(previous, pane)
        prompt_hash = str(previous.get("prompt_hash") or "")
        prompt_parts = str(advanced.get("prompt_parts") or "")
        activity_seen = bool(previous.get("activity_seen")) or bool(
            advanced.get("anchor")
            or (prompt_hash and prompt_parts == prompt_hash)
            or (previous.get("accept_any_prompt") and prompt_parts == "accepted")
        )
        submission_seen = bool(previous.get("submission_seen")) or bool(
            advanced.get("anchor")
        )
        terminal_seen = bool(previous.get("terminal_seen"))
        if outcome:
            terminal_seen = True

        missing_since = float(previous.get("evidence_missing_since") or 0)
        if evidence in _UNAVAILABLE_EVIDENCE:
            missing_since = missing_since or time.time()
        else:
            missing_since = 0
        advanced.update({
            "activity_seen": activity_seen,
            "evidence_missing_since": missing_since,
            "submission_seen": submission_seen,
            "terminal_seen": terminal_seen,
        })
        conn.execute(
            "UPDATE pane_submission_fences SET cursor=?, updated_at=? WHERE id=?",
            (
                json.dumps(advanced, ensure_ascii=False, separators=(",", ":")),
                now,
                row["id"],
            ),
        )

        # These fences belong to a durable session/file that the pane has
        # already left. Retire the stale backlog in one tick; the queue's own
        # fresh dispatch gate still prevents sending into an active session.
        if evidence in _SUPERSEDED_FENCE_EVIDENCE:
            # Identity checks return before transcript reads, so they do not
            # consume the bounded JSONL scan budget.
            scan_count -= 1
            conn.execute("DELETE FROM pane_submission_fences WHERE id=?", (row["id"],))
            retired_superseded = True
            retired_count += 1
            if (
                retired_count >= MAX_FENCE_RETIREMENTS_PER_TICK
                and exists(conn, pane_id)
            ):
                return "waiting", "stale_manual_submissions_retiring"
            continue
        if evidence in _FATAL_EVIDENCE:
            return "blocked", evidence
        if missing_since and time.time() - missing_since >= evidence_timeout_seconds:
            return "blocked", evidence or "source_unavailable"
        if evidence in _UNAVAILABLE_EVIDENCE:
            # A temporary resolver/filesystem outage is not proof that an aged
            # submission completed. Keep its exact boundary until evidence
            # recovers or the continuous outage reaches the explicit block
            # threshold.
            return "waiting", evidence
        if (
            submission_seen
            and terminal_seen
            and pane_idle(status)
        ):
            _propagate_consumed_turn(conn, pane_id, int(row["id"]), advanced, now)
            conn.execute("DELETE FROM pane_submission_fences WHERE id=?", (row["id"],))
            retired_completed = True
            retired_completion_evidence = evidence or retired_completion_evidence
            retired_count += 1
            if aged_idle and boundary_key is not None:
                fast_retirable_boundaries.add(boundary_key)
            if (
                retired_count >= MAX_FENCE_RETIREMENTS_PER_TICK
                and exists(conn, pane_id)
            ):
                return "waiting", "stale_manual_submissions_retiring"
            # The terminal is already durable and belongs to this exact fence.
            # Continue through the FIFO in the same scheduler tick so a burst
            # of completed manual submissions cannot starve a new queue.
            continue
        # Local Herdr transport is synchronous. Once its evidence timeout has
        # elapsed, an idle runtime cannot still be waiting for an acknowledged
        # submission to arrive. This applies even when a prompt was observed
        # but its terminal record is beyond the bounded scan window or absent.
        # dispatch_ready() samples the current durable gate *after* this cleanup,
        # so active/rotated sessions remain protected without chasing old files
        # to EOF. Recent fences and every non-idle runtime remain fail-closed.
        if _elapsed(str(row["created_at"] or "")) >= evidence_timeout_seconds:
            if not pane_idle(status):
                if not activity_seen:
                    return "waiting", "manual_submission_unconfirmed"
                return "waiting", evidence or "manual_submission_pending"
            conn.execute("DELETE FROM pane_submission_fences WHERE id=?", (row["id"],))
            retired_stale = True
            retired_count += 1
            if boundary_key is not None:
                fast_retirable_boundaries.add(boundary_key)
            if (
                retired_count >= MAX_FENCE_RETIREMENTS_PER_TICK
                and exists(conn, pane_id)
            ):
                return "waiting", "stale_manual_submissions_retiring"
            continue
        return "waiting", evidence or "manual_submission_pending"


__all__ = [
    "advance",
    "arm",
    "exists",
    "has_retirable_local_control",
    "init_table",
]
