"""Durable receipts for workspace/pane creation across reconnects and retries."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import sqlite3
from contextlib import contextmanager
from collections.abc import Awaitable, Callable
from pathlib import Path


class CreationConflict(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class CreationOperations:
    def __init__(self, path: Path):
        self.path = path.expanduser()
        self._lock = asyncio.Lock()
        self._tasks: dict[str, tuple[str, asyncio.Task]] = {}

    @contextmanager
    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            descriptor = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            pass
        else:
            os.close(descriptor)
        connection = sqlite3.connect(self.path, timeout=5)
        try:
            with connection:
                connection.execute(
                    "CREATE TABLE IF NOT EXISTS creations "
                    "(request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, "
                    "state TEXT NOT NULL, result TEXT)"
                )
                yield connection
        finally:
            connection.close()

    def _reserve(self, key: str, fingerprint: str):
        with self._connect() as connection:
            cursor = connection.execute(
                "INSERT OR IGNORE INTO creations VALUES (?, ?, 'pending', NULL)",
                (key, fingerprint),
            )
            if cursor.rowcount:
                return None
            return connection.execute(
                "SELECT fingerprint, state, result FROM creations WHERE request_id = ?", (key,)
            ).fetchone()

    def _finish(self, key: str, state: str, result=None):
        with self._connect() as connection:
            connection.execute(
                "UPDATE creations SET state = ?, result = ? WHERE request_id = ?",
                (state, json.dumps(result, ensure_ascii=False) if result is not None else None, key),
            )

    async def run(self, key: str | None, payload: dict, create: Callable[[], Awaitable[dict]]):
        if not key:
            return await create()
        fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
        async with self._lock:
            active = self._tasks.get(key)
            if active:
                prior_fingerprint, task = active
                if prior_fingerprint != fingerprint:
                    raise CreationConflict("creation_request_mismatch", "此创建请求已用于其他参数，请重新打开新建窗口。")
            else:
                prior = await asyncio.to_thread(self._reserve, key, fingerprint)
                if prior:
                    if prior[0] != fingerprint:
                        raise CreationConflict("creation_request_mismatch", "此创建请求已用于其他参数，请重新打开新建窗口。")
                    if prior[1] == "done":
                        return json.loads(prior[2])
                    # A service restart or uncertain runtime error can occur
                    # after the process was launched. Never replay that write.
                    raise CreationConflict(
                        "creation_unconfirmed",
                        "上次创建的结果尚未确认，请先检查工作区列表；为避免重复启动，本次未再次创建。",
                    )
                task = asyncio.create_task(self._create(key, create))
                self._tasks[key] = (fingerprint, task)
                task.add_done_callback(lambda completed: self._settled(key, completed))
        # Losing the HTTP client must not cancel a creation already accepted.
        return await asyncio.shield(task)

    async def _create(self, key: str, create: Callable[[], Awaitable[dict]]):
        try:
            result = await create()
            await asyncio.to_thread(self._finish, key, "done", result)
            return result
        except BaseException:
            await asyncio.to_thread(self._finish, key, "uncertain")
            raise

    def _settled(self, key: str, task: asyncio.Task):
        self._tasks.pop(key, None)
        if not task.cancelled():
            task.exception()  # retrieve failures even if the HTTP client left
