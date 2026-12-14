"""Append-only SQLite event log with an isolated table for modular services."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path


class EventStore:
    def __init__(self, path: Path) -> None:
        self.path = path.expanduser()

    def _connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(str(self.path), timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute(
            "CREATE TABLE IF NOT EXISTS runtime_events ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL, "
            "event_type TEXT NOT NULL, occurred_at TEXT NOT NULL, payload_json TEXT NOT NULL)"
        )
        return connection

    def append(self, event_id: str, event_type: str, occurred_at: str, payload: dict) -> None:
        with self._connect() as connection:
            connection.execute(
                "INSERT INTO runtime_events(event_id,event_type,occurred_at,payload_json) VALUES(?,?,?,?)",
                (event_id, event_type, occurred_at, json.dumps(payload, ensure_ascii=False, sort_keys=True)),
            )

    def after(self, row_id: int = 0, limit: int = 200) -> list[dict]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT id,event_id,event_type,occurred_at,payload_json FROM runtime_events "
                "WHERE id>? ORDER BY id LIMIT ?",
                (max(0, int(row_id)), max(1, min(1000, int(limit)))),
            ).fetchall()
        return [{**dict(row), "payload": json.loads(row["payload_json"])} for row in rows]


__all__ = ["EventStore"]
