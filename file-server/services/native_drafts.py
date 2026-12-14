"""Private durable recovery copies made before replacing native CLI input."""
from __future__ import annotations

import os
import sqlite3
import time
import uuid
from pathlib import Path


def _connect():
    path = Path(os.environ.get("REMOTE_CODE_NATIVE_DRAFT_DB", "~/.local/share/remote-code/native-drafts.sqlite3")).expanduser()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        os.fchmod(fd, 0o600)
    finally:
        os.close(fd)
    db = sqlite3.connect(path, timeout=5)
    db.execute("CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, pane TEXT, backend TEXT, text TEXT, created REAL)")
    db.execute("CREATE INDEX IF NOT EXISTS drafts_pane_created ON drafts(pane, created DESC)")
    return db


def preserve_native_draft(pane_id: str, backend: str, text: str) -> dict:
    record = {"id": uuid.uuid4().hex, "backend": backend, "text": text, "created": time.time()}
    db = _connect()
    try:
        with db:
            db.execute("INSERT INTO drafts VALUES (?, ?, ?, ?, ?)",
                       (record["id"], pane_id, backend, text, record["created"]))
    finally:
        db.close()
    return record


def recent_native_drafts(pane_id: str) -> list[dict]:
    db = _connect()
    try:
        rows = db.execute("SELECT id, backend, text, created FROM drafts WHERE pane=? ORDER BY created DESC LIMIT 10", (pane_id,)).fetchall()
        return [dict(zip(("id", "backend", "text", "created"), row)) for row in rows]
    finally:
        db.close()
