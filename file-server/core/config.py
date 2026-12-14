"""Centralized environment-backed configuration for the modular runtime API."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path


def _csv(value: str) -> tuple[str, ...]:
    return tuple(item.strip().lower() for item in value.split(",") if item.strip())


def _bounded_int(value: str, default: int, minimum: int, maximum: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = default
    return max(minimum, min(maximum, parsed))


# WEB primary named session (default create target + legacy primary runtime).
# The Agent page lists ALL local Herdr named sessions (default, remote-code, …);
# project isolation is Workspace inside a session, not another named session.
DEFAULT_HERDR_SESSION = "remote-code"
DEFAULT_HERDR_SOCKET = Path("~/.config/herdr/herdr.sock")
HERDR_SESSION_NAME_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$"
HERDR_SESSION_NAME_RE = re.compile(HERDR_SESSION_NAME_PATTERN)


def validate_herdr_session_name(session_name: str, *, allow_default: bool = True) -> str:
    """Return one safe Herdr session path component."""
    name = str(session_name or "").strip()
    if not name:
        raise ValueError("Herdr session name must not be empty")
    if name == "default":
        if allow_default:
            return name
        raise ValueError("default is a system-reserved Herdr session")
    if not HERDR_SESSION_NAME_RE.fullmatch(name):
        raise ValueError(
            "Herdr session name must be 1-63 chars: letters, digits, . _ -"
        )
    return name


def socket_path_for_session(session_name: str) -> Path:
    """Canonical socket path for a Herdr named session."""
    name = validate_herdr_session_name(session_name)
    if name == "default":
        return DEFAULT_HERDR_SOCKET.expanduser()
    return Path(f"~/.config/herdr/sessions/{name}/herdr.sock").expanduser()


def resolve_herdr_socket_path(
    *,
    session_name: str,
    env: dict[str, str],
) -> Path:
    """Pick the Herdr control socket for the web runtime.

    Interactive `herdr` shells inject HERDR_SOCKET_PATH / HERDR_PANE_ID pointing at
    whichever named session the operator is attached to (often ``default``).
    That must never hijack the web API: production is fixed to HERDR_SESSION.
    """
    expected = socket_path_for_session(session_name)
    raw = str(env.get("HERDR_SOCKET_PATH") or "").strip()
    interactive = any(
        str(env.get(key) or "").strip()
        for key in ("HERDR_PANE_ID", "HERDR_TAB_ID", "HERDR_WORKSPACE_ID", "HERDR_ENV")
    )
    if not raw or interactive:
        return expected

    candidate = Path(raw).expanduser()
    # Hard guard: non-default web sessions must never attach to the system default sock.
    if session_name != "default":
        try:
            if candidate.resolve() == DEFAULT_HERDR_SOCKET.expanduser().resolve():
                return expected
        except OSError:
            return expected
        # Prefer the session-derived path when the override is under another session dir.
        try:
            sessions_root = Path("~/.config/herdr/sessions").expanduser().resolve()
            resolved = candidate.resolve()
            if sessions_root in resolved.parents or resolved.parent == sessions_root:
                # e.g. .../sessions/other/herdr.sock while HERDR_SESSION=remote-code
                if expected.resolve() != resolved:
                    return expected
        except OSError:
            return expected
    return candidate


@dataclass(frozen=True, slots=True)
class Settings:
    file_root: Path
    terminal_runtime_default: str
    terminal_runtime_enabled: tuple[str, ...]
    herdr_session: str
    herdr_binary_path: Path
    herdr_socket_path: Path
    herdr_schema_path: Path
    herdr_allowed_protocols: tuple[int, ...]
    herdr_request_timeout_ms: int
    herdr_max_inflight: int
    herdr_event_reconnect_max_ms: int
    herdr_workspace_zdotdir: Path | None
    herdr_terminal_bridge_enabled: bool
    herdr_terminal_bridge_max_clients: int
    herdr_terminal_bridge_max_frame_bytes: int
    herdr_terminal_bridge_max_input_bytes: int
    herdr_terminal_bridge_allowed_origins: tuple[str, ...]
    runtime_fallback_revalidate_ms: int
    runtime_event_queue_size: int

    @classmethod
    def from_environment(cls, environment: dict[str, str] | None = None) -> "Settings":
        env = os.environ if environment is None else environment
        enabled = _csv(env.get("TERMINAL_RUNTIME_ENABLED", "herdr")) or ("herdr",)
        if enabled != ("herdr",):
            raise ValueError("TERMINAL_RUNTIME_ENABLED must be exactly 'herdr' in Web mode")
        default = env.get("TERMINAL_RUNTIME_DEFAULT", "herdr").strip().lower() or "herdr"
        if default not in enabled:
            raise ValueError("TERMINAL_RUNTIME_DEFAULT must be listed in TERMINAL_RUNTIME_ENABLED")
        protocol_values = _csv(env.get("HERDR_ALLOWED_PROTOCOLS", "22"))
        try:
            protocols = tuple(int(value) for value in protocol_values)
        except ValueError as exc:
            raise ValueError("HERDR_ALLOWED_PROTOCOLS must contain integers") from exc
        truthy = {"1", "true", "yes", "on"}
        herdr_session = validate_herdr_session_name(
            str(env.get("HERDR_SESSION", DEFAULT_HERDR_SESSION)).strip()
            or DEFAULT_HERDR_SESSION,
            allow_default=False,
        )
        herdr_socket_path = resolve_herdr_socket_path(session_name=herdr_session, env=dict(env))
        default_schema = (
            Path(__file__).resolve().parents[2]
            / "docs/vendor/herdr/v0.9.3-protocol-22.schema.json"
        )
        workspace_zdotdir = env.get("HERDR_WORKSPACE_ZDOTDIR", "").strip()
        return cls(
            file_root=Path(env.get("FILE_ROOT", "~")).expanduser().resolve(),
            terminal_runtime_default=default,
            terminal_runtime_enabled=enabled,
            herdr_session=herdr_session,
            herdr_binary_path=Path(
                env.get(
                    "HERDR_BINARY_PATH",
                    str(Path("~/.local/bin/herdr").expanduser()),
                )
            ).expanduser(),
            herdr_socket_path=herdr_socket_path,
            herdr_schema_path=Path(env.get("HERDR_SCHEMA_PATH", str(default_schema))).expanduser(),
            herdr_allowed_protocols=protocols or (22,),
            herdr_request_timeout_ms=_bounded_int(
                env.get("HERDR_REQUEST_TIMEOUT_MS", "3000"), 3000, 100, 30_000
            ),
            herdr_max_inflight=_bounded_int(env.get("HERDR_MAX_INFLIGHT", "64"), 64, 1, 1024),
            herdr_event_reconnect_max_ms=_bounded_int(
                env.get("HERDR_EVENT_RECONNECT_MAX_MS", "30000"), 30_000, 1000, 120_000
            ),
            herdr_workspace_zdotdir=(
                Path(workspace_zdotdir).expanduser() if workspace_zdotdir else None
            ),
            herdr_terminal_bridge_enabled=(
                env.get("HERDR_TERMINAL_BRIDGE_ENABLED", "0").lower() in truthy
            ),
            herdr_terminal_bridge_max_clients=_bounded_int(
                env.get("HERDR_TERMINAL_BRIDGE_MAX_CLIENTS", "16"), 16, 1, 128
            ),
            herdr_terminal_bridge_max_frame_bytes=_bounded_int(
                env.get("HERDR_TERMINAL_BRIDGE_MAX_FRAME_BYTES", str(2 * 1024 * 1024)),
                2 * 1024 * 1024,
                64 * 1024,
                16 * 1024 * 1024,
            ),
            herdr_terminal_bridge_max_input_bytes=_bounded_int(
                env.get("HERDR_TERMINAL_BRIDGE_MAX_INPUT_BYTES", str(64 * 1024)),
                64 * 1024,
                1024,
                1024 * 1024,
            ),
            herdr_terminal_bridge_allowed_origins=_csv(
                env.get("HERDR_TERMINAL_BRIDGE_ALLOWED_ORIGINS", "")
            ),
            runtime_fallback_revalidate_ms=_bounded_int(
                env.get("RUNTIME_FALLBACK_REVALIDATE_MS", "30000"), 30_000, 1000, 300_000
            ),
            runtime_event_queue_size=_bounded_int(
                env.get("RUNTIME_EVENT_QUEUE_SIZE", "256"), 256, 16, 4096
            ),
        )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings.from_environment()


def clear_settings_cache() -> None:
    get_settings.cache_clear()


__all__ = [
    "DEFAULT_HERDR_SESSION",
    "HERDR_SESSION_NAME_PATTERN",
    "HERDR_SESSION_NAME_RE",
    "Settings",
    "clear_settings_cache",
    "get_settings",
    "resolve_herdr_socket_path",
    "socket_path_for_session",
    "validate_herdr_session_name",
]
