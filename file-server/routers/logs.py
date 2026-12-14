"""Bounded analytics log routes."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request


TZ = timezone(timedelta(hours=8))
LOG_DIR = Path("~/Library/Logs/portal-analytics").expanduser()
MAX_BODY_BYTES = 16 * 1024
MAX_FILE_BYTES = 10 * 1024 * 1024
RETAIN_DAYS = 14


def build_logs_router() -> APIRouter:
    router = APIRouter(tags=["logs"])
    LOG_DIR.mkdir(parents=True, exist_ok=True)

    @router.post("/log")
    async def append_event(request: Request):
        content = bytearray()
        async for chunk in request.stream():
            content.extend(chunk)
            if len(content) > MAX_BODY_BYTES:
                raise HTTPException(status_code=413, detail="log payload too large")
        try:
            body = json.loads(content.decode("utf-8"))
        except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as exc:
            raise HTTPException(status_code=400, detail="invalid json") from exc
        if not isinstance(body, dict) or len(body) > 32:
            raise HTTPException(status_code=400, detail="log payload must be a bounded object")
        if any(not isinstance(key, str) or len(key) > 64 for key in body):
            raise HTTPException(status_code=400, detail="invalid log fields")
        body["_server_time"] = datetime.now(tz=TZ).strftime("%Y-%m-%d %H:%M:%S")
        body["_client_ip"] = request.headers.get("x-real-ip", request.client.host if request.client else "")
        body["_ua"] = request.headers.get("user-agent", "")[:120]
        target = LOG_DIR / f"{datetime.now(tz=TZ):%Y-%m-%d}.jsonl"
        line = json.dumps(body, ensure_ascii=False, separators=(",", ":")) + "\n"
        size = target.stat().st_size if target.exists() else 0
        if size + len(line.encode("utf-8")) > MAX_FILE_BYTES:
            raise HTTPException(status_code=507, detail="daily analytics log is full")
        with target.open("a", encoding="utf-8") as handle:
            handle.write(line)
        for expired in sorted(LOG_DIR.glob("????-??-??.jsonl"), reverse=True)[RETAIN_DAYS:]:
            expired.unlink(missing_ok=True)
        return {"ok": True}

    @router.get("/log/today")
    def today():
        target = LOG_DIR / f"{datetime.now(tz=TZ):%Y-%m-%d}.jsonl"
        if not target.exists():
            return {"events": []}
        events = []
        for line in target.read_text(encoding="utf-8", errors="replace").splitlines()[-1000:]:
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        return {"events": events}

    return router


__all__ = ["build_logs_router"]
