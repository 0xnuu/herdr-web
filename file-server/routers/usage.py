"""AI account usage helpers, isolated from Runtime control."""

from __future__ import annotations

import asyncio
import os
import re
import shutil
import subprocess
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from services.grok_usage import collect_grok_usage


EXPORT_RE = re.compile(r'^\s*export\s+([A-Z_][A-Z0-9_]*)\s*=\s*"?([^"\r\n]*?)"?\s*$')


def load_exports(keys: set[str]) -> dict[str, str]:
    path = Path("~/.zshrc").expanduser()
    if not path.exists():
        return {}
    values = {}
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        match = EXPORT_RE.match(line)
        if match and match.group(1) in keys:
            values[match.group(1)] = match.group(2)
    return values


def _format_agy_reset_time(raw: str) -> str:
    text = str(raw or "").strip()
    if not text or text.startswith("1970-01-01"):
        return ""
    try:
        from datetime import datetime
        dt = datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone()
        return dt.strftime("%m/%d %H:%M")
    except ValueError:
        return text


def collect_agy_usage() -> dict:
    """Query Antigravity CLI account quota and project it into standard usage text."""
    candidate = Path("~/.local/libexec/agy").expanduser()
    binary = str(candidate) if candidate.is_file() else (shutil.which("agy") or "")
    if not binary:
        return {"ok": False, "output": "", "error": "agy binary not found"}
    environment = os.environ.copy()
    home = str(Path.home())
    environment["PATH"] = f"{home}/bin:{home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:{environment.get('PATH', '')}"
    # launchd services do not inherit interactive shell proxy exports from ~/.zshrc.
    zshrc_proxy = load_exports({
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
        "http_proxy", "https_proxy", "all_proxy", "no_proxy",
    })
    for key, val in zshrc_proxy.items():
        if val and not environment.get(key):
            environment[key] = val
    try:
        proc = subprocess.run(
            [binary, "usage"],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
            env=environment,
        )
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "output": "", "error": f"Network Error: {exc}"}
    if proc.returncode != 0:
        return {
            "ok": False,
            "output": proc.stdout or "",
            "error": (proc.stderr or proc.stdout or f"agy usage exited {proc.returncode}").strip(),
        }
    lines: list[str] = ["Agy Usage"]
    for raw in (proc.stdout or "").splitlines():
        parts = [p.strip() for p in raw.split("\t")]
        if len(parts) < 3:
            continue
        group, label, pct_str = parts[0], parts[1], parts[2]
        reset = _format_agy_reset_time(parts[3] if len(parts) > 3 else "")
        match = re.search(r"(\d+(?:\.\d+)?)%", pct_str)
        if not match:
            continue
        remaining = max(0.0, min(100.0, float(match.group(1))))
        used = round(100.0 - remaining, 1)
        used_str = str(int(used)) if used.is_integer() else f"{used:.1f}"
        lines.append(group)
        lines.append(f"· {label}")
        lines.append(f"  {used_str}% used")
        if reset:
            lines.append(f"  Resets {reset}")
    return {"ok": True, "output": "\n".join(lines) + "\n", "error": ""}


def build_usage_router() -> APIRouter:
    router = APIRouter(tags=["usage"])

    @router.get("/usage/{tool}")
    async def usage(tool: str):
        if tool == "grok":
            result = await asyncio.to_thread(collect_grok_usage)
            return JSONResponse(
                result,
                headers={"Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0"},
            )
        if tool in {"agy", "antigravity", "gemini"}:
            result = await asyncio.to_thread(collect_agy_usage)
            return JSONResponse(
                result,
                headers={"Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0"},
            )
        if tool not in {"claude", "codex"}:
            raise HTTPException(status_code=400, detail="tool must be claude, codex, grok, or agy")
        script = Path(f"~/bin/{tool}-usage").expanduser()
        if not script.exists():
            raise HTTPException(status_code=404, detail=f"{tool}-usage not found")
        environment = os.environ.copy()
        environment["PATH"] = f"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:{environment.get('PATH', '')}"
        if tool == "claude":
            environment.update(load_exports({
                "CLAUDE_NETWORK_MODE",
                "CLAUDE_OFFICIAL_PROXY",
                "CLAUDE_OFFICIAL_EXPECTED_IP",
                "CLAUDE_OFFICIAL_CHECK_URL",
                "CLAUDE_OFFICIAL_TIMEOUT",
            }))
        process = await asyncio.to_thread(
            subprocess.run,
            [str(script)],
            capture_output=True,
            text=True,
            timeout=30,
            env=environment,
            check=False,
        )
        return JSONResponse(
            {"ok": process.returncode == 0, "output": process.stdout, "error": process.stderr},
            headers={"Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0"},
        )

    return router


__all__ = ["build_usage_router"]
