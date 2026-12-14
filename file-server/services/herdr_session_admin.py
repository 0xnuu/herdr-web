"""Admin operations for Herdr named sessions (create / stop / delete / rename).

Uses the herdr CLI (same semantics as herdr-s). Never touches agent processes
directly — stop/delete operate on the whole named session server.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
from pathlib import Path

from core.config import get_settings, socket_path_for_session, validate_herdr_session_name

HERDR_BIN = Path(
    os.environ.get("HERDR_BIN")
    or shutil.which("herdr")
    or str(Path("~/.local/bin/herdr").expanduser())
)

_SERVER_PATH_PREFIX = (
    "{home}/bin",
    "{home}/.local/bin",
    "{home}/.opencode/bin",
    "{home}/.local/share/fnm/aliases/default/bin",
    "{home}/.bun/bin",
    "{home}/.cargo/bin",
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
)


class HerdrSessionAdminError(Exception):
    def __init__(self, message: str, *, code: str = "herdr_session_admin_error") -> None:
        super().__init__(message)
        self.code = code


def _server_environment() -> dict[str, str]:
    """Give detached named-session servers the same stable CLI PATH as production."""
    env = dict(os.environ)
    home = str(Path.home())
    parts: list[str] = []
    seen: set[str] = set()
    for template in _SERVER_PATH_PREFIX:
        item = template.format(home=home)
        if item and item not in seen:
            seen.add(item)
            parts.append(item)
    for item in str(env.get("PATH") or "").split(":"):
        if not item or item in seen:
            continue
        lowered = item.lower()
        if any(token in lowered for token in (
            "/fnm_multishells/",
            "/.nvm/",
            "/.volta/tmp/",
            "/.asdf/installs/",
        )):
            continue
        seen.add(item)
        parts.append(item)
    env["PATH"] = ":".join(parts)
    env.setdefault("HOME", home)
    env.setdefault("USER", Path.home().name)
    return env


def _validate_name(name: str, *, allow_default: bool = False) -> str:
    clean = str(name or "").strip()
    if not clean:
        raise HerdrSessionAdminError("session name is required", code="invalid_name")
    if clean == "default" and not allow_default:
        raise HerdrSessionAdminError(
            "default is a system-reserved named session",
            code="reserved_session",
        )
    try:
        return validate_herdr_session_name(clean, allow_default=allow_default)
    except ValueError as exc:
        raise HerdrSessionAdminError(
            "session name must be 1-63 chars: letters, digits, . _ -",
            code="invalid_name",
        ) from exc


async def _run_herdr(*args: str, timeout: float = 12.0) -> dict | str:
    proc = await asyncio.create_subprocess_exec(
        str(HERDR_BIN),
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        raise HerdrSessionAdminError("Network Error: herdr command timed out", code="timeout") from exc
    stdout = (stdout_b or b"").decode("utf-8", errors="replace").strip()
    stderr = (stderr_b or b"").decode("utf-8", errors="replace").strip()
    if proc.returncode != 0:
        # herdr often returns JSON error on stderr/stdout
        for blob in (stdout, stderr):
            if blob.startswith("{"):
                try:
                    payload = json.loads(blob)
                    err = payload.get("error") if isinstance(payload, dict) else None
                    if isinstance(err, dict) and err.get("message"):
                        raise HerdrSessionAdminError(str(err["message"]), code=str(err.get("code") or "herdr_error"))
                except json.JSONDecodeError:
                    pass
        raise HerdrSessionAdminError(stderr or stdout or "herdr command failed", code="herdr_error")
    if stdout.startswith("{"):
        try:
            return json.loads(stdout)
        except json.JSONDecodeError:
            return stdout
    return stdout


async def create_session(name: str) -> dict:
    """Create/start a named session server (detached)."""
    clean = _validate_name(name, allow_default=False)
    settings = get_settings()
    if clean == settings.herdr_session:
        # primary may already exist
        sock = socket_path_for_session(clean)
        if sock.exists():
            return {"name": clean, "created": False, "running": True, "message": "session already exists"}
    sock = socket_path_for_session(clean)
    if sock.exists():
        # already running
        return {"name": clean, "created": False, "running": True, "message": "session already running"}

    log_path = Path(f"~/.config/herdr/sessions/{clean}/herdr-server.log").expanduser()
    log_path.parent.mkdir(parents=True, exist_ok=True)
    # Detach server process so it persists independently of the web worker.
    with open(log_path, "a", encoding="utf-8") as log_fh:
        proc = await asyncio.create_subprocess_exec(
            str(HERDR_BIN),
            "--session",
            clean,
            "server",
            env=_server_environment(),
            stdout=log_fh,
            stderr=log_fh,
            start_new_session=True,
        )
    # Wait briefly for socket
    for _ in range(30):
        if sock.exists():
            break
        await asyncio.sleep(0.1)
    if not sock.exists():
        raise HerdrSessionAdminError(
            f"session '{clean}' failed to start (no socket)",
            code="start_failed",
        )
    return {
        "name": clean,
        "created": True,
        "running": True,
        "pid": proc.pid,
        "socket_path": str(sock),
    }


async def stop_session(name: str) -> dict:
    clean = _validate_name(name, allow_default=True)
    settings = get_settings()
    # Allow stop of primary with explicit UI confirm — never silent.
    result = await _run_herdr("session", "stop", clean, "--json")
    if isinstance(result, dict):
        return {"name": clean, "stopped": True, "primary": clean == settings.herdr_session, **result}
    return {"name": clean, "stopped": True, "primary": clean == settings.herdr_session}


async def delete_session(name: str) -> dict:
    clean = _validate_name(name, allow_default=False)
    settings = get_settings()
    if clean == "default":
        raise HerdrSessionAdminError("default session cannot be permanently deleted", code="reserved_session")
    if clean == settings.herdr_session:
        raise HerdrSessionAdminError(
            f"primary WEB session '{clean}' cannot be deleted while it is the production HERDR_SESSION",
            code="primary_session",
        )
    # stop first if running (delete fails otherwise for running sessions)
    sock = socket_path_for_session(clean)
    if sock.exists():
        try:
            await _run_herdr("session", "stop", clean, "--json")
        except HerdrSessionAdminError:
            pass
    result = await _run_herdr("session", "delete", clean, "--json")
    if isinstance(result, dict):
        return {"name": clean, "deleted": True, **result}
    return {"name": clean, "deleted": True}


async def rename_session(old_name: str, new_name: str) -> dict:
    """Rename a stopped non-default named session by renaming its session dir."""
    old = _validate_name(old_name, allow_default=False)
    new = _validate_name(new_name, allow_default=False)
    settings = get_settings()
    if old == settings.herdr_session or new == settings.herdr_session:
        raise HerdrSessionAdminError(
            "cannot rename the primary WEB session (HERDR_SESSION)",
            code="primary_session",
        )
    if old == new:
        return {"name": new, "renamed": False, "message": "unchanged"}
    old_dir = Path(f"~/.config/herdr/sessions/{old}").expanduser()
    new_dir = Path(f"~/.config/herdr/sessions/{new}").expanduser()
    if not old_dir.is_dir():
        raise HerdrSessionAdminError(f"session not found: {old}", code="not_found")
    if new_dir.exists():
        raise HerdrSessionAdminError(f"session already exists: {new}", code="already_exists")
    sock = socket_path_for_session(old)
    if sock.exists():
        raise HerdrSessionAdminError(
            "stop the session before renaming",
            code="session_running",
        )
    old_dir.rename(new_dir)
    return {"name": new, "from": old, "renamed": True, "session_dir": str(new_dir)}


__all__ = [
    "HerdrSessionAdminError",
    "create_session",
    "delete_session",
    "rename_session",
    "stop_session",
]
