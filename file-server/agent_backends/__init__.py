"""Agent backend registry for the Herdr-only Runtime API."""

from .base import AgentBackend, BACKEND_IDS, SessionRef
from .registry import AgentBackendRegistry, build_default_registry

SUPPORTED_LAUNCHERS = frozenset({
    "claude", "claude-s", "safe-claude", "codex", "codex-s", "cursor-agent", "grok", "kimi", "opencode",
    "agy", "agy-s", "antigravity",
})


def get_backend(backend_id: str):
    try:
        return build_default_registry().get(backend_id)
    except KeyError:
        return None


__all__ = [
    "AgentBackend",
    "AgentBackendRegistry",
    "BACKEND_IDS",
    "SessionRef",
    "build_default_registry",
    "get_backend",
]
