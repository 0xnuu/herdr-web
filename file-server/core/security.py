"""Security primitives shared by new routers and services."""

from __future__ import annotations

from pathlib import Path


ALLOWED_TERMINAL_KEYS = frozenset({"Enter", "Escape", "Up", "Down", "C-c"})


def path_within(path: Path, root: Path) -> bool:
    resolved = path.expanduser().resolve()
    root_resolved = root.expanduser().resolve()
    return resolved == root_resolved or resolved.is_relative_to(root_resolved)


def require_allowed_key(key: str) -> str:
    normalized = str(key or "").strip()
    if normalized not in ALLOWED_TERMINAL_KEYS:
        raise ValueError("key is not allowlisted")
    return normalized


def require_runtime_id(value: str) -> str:
    runtime_id = str(value or "").strip()
    if not runtime_id or "\x00" in runtime_id or len(runtime_id) > 512:
        raise ValueError("invalid runtime resource id")
    return runtime_id
