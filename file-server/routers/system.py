"""Health, tunnel registry and allowlisted launchd service routes."""

from __future__ import annotations

import json
import os
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException


TZ = timezone(timedelta(hours=8))
TUNNEL_FILE = Path("~/.tunnel-urls.json").expanduser()
def _load_service_whitelist() -> dict[str, dict]:
    raw = os.environ.get("REMOTE_CODE_SERVICES_JSON", "").strip()
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


SERVICE_WHITELIST: dict[str, dict] = _load_service_whitelist()
PLIST_DIR = Path("~/Library/LaunchAgents").expanduser()
SERVICE_LOG = Path("~/Library/Logs/remote-code/service-control.log").expanduser()


def service_status(label: str) -> dict:
    result = subprocess.run(
        ["launchctl", "print", f"gui/{os.getuid()}/{label}"],
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )
    if result.returncode:
        return {"running": False, "pid": None}
    pid = None
    running = False
    for line in result.stdout.splitlines():
        stripped = line.strip()
        if stripped.startswith("pid ="):
            pid = int(stripped.split("=", 1)[1].strip())
        if stripped.startswith("state =") and "running" in stripped:
            running = True
    return {"running": running, "pid": pid}


def log_service(action: str, label: str, result: str) -> None:
    SERVICE_LOG.parent.mkdir(parents=True, exist_ok=True)
    with SERVICE_LOG.open("a", encoding="utf-8") as handle:
        handle.write(f"[{datetime.now(TZ):%Y-%m-%d %H:%M:%S}] {action} {label}: {result}\n")


def build_system_router() -> APIRouter:
    router = APIRouter(tags=["system"])

    @router.get("/ping")
    def ping():
        from core.config import get_settings

        settings = get_settings()
        return {
            "t": int(datetime.now(tz=TZ).timestamp() * 1000),
            "runtime": "herdr",
            "named_session": settings.herdr_session,
            "file_root": str(settings.file_root),
        }

    @router.get("/api/tunnel")
    def tunnels():
        try:
            payload = json.loads(TUNNEL_FILE.read_text(encoding="utf-8"))
            return payload if isinstance(payload, dict) else {"tunnels": []}
        except (FileNotFoundError, OSError, json.JSONDecodeError):
            return {"tunnels": []}

    @router.post("/api/tunnel")
    def set_tunnel(payload: dict):
        TUNNEL_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return {"ok": True}

    @router.get("/service/list")
    def list_services():
        return {
            label: {**info, **service_status(label), "label": label}
            for label, info in SERVICE_WHITELIST.items()
        }

    @router.post("/service/stop")
    def stop_service(body: dict):
        label = str(body.get("label") or "")
        if label not in SERVICE_WHITELIST:
            raise HTTPException(status_code=403, detail="service is not allowlisted")
        if not service_status(label)["running"]:
            return {"ok": True, "message": "already stopped", "label": label}
        result = subprocess.run(
            ["launchctl", "bootout", f"gui/{os.getuid()}/{label}"],
            capture_output=True, text=True, timeout=10, check=False,
        )
        log_service("STOP", label, "ok" if result.returncode == 0 else result.stderr.strip())
        return {"ok": result.returncode == 0, "label": label, "message": result.stderr.strip() or "stopped"}

    @router.post("/service/start")
    def start_service(body: dict):
        label = str(body.get("label") or "")
        if label not in SERVICE_WHITELIST:
            raise HTTPException(status_code=403, detail="service is not allowlisted")
        if service_status(label)["running"]:
            return {"ok": True, "message": "already running", "label": label}
        plist = PLIST_DIR / f"{label}.plist"
        if not plist.exists():
            raise HTTPException(status_code=404, detail="service plist not found")
        result = subprocess.run(
            ["launchctl", "bootstrap", f"gui/{os.getuid()}", str(plist)],
            capture_output=True, text=True, timeout=10, check=False,
        )
        log_service("START", label, "ok" if result.returncode == 0 else result.stderr.strip())
        return {"ok": result.returncode == 0, "label": label, "message": result.stderr.strip() or "started"}

    return router


__all__ = ["build_system_router", "service_status"]
