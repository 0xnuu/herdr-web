"""Typed Agent Backend registry independent from terminal Runtime choice."""

from __future__ import annotations

from .base import AgentBackend


class AgentBackendRegistry:
    def __init__(self) -> None:
        self._backends: dict[str, AgentBackend] = {}

    def register(self, backend: AgentBackend) -> None:
        self._backends[backend.backend_id] = backend

    def get(self, backend_id: str) -> AgentBackend:
        try:
            return self._backends[str(backend_id).strip().lower()]
        except KeyError as exc:
            raise KeyError(f"unknown agent backend: {backend_id}") from exc

    def all(self) -> tuple[AgentBackend, ...]:
        return tuple(self._backends.values())


def build_default_registry() -> AgentBackendRegistry:
    from .agy import BACKEND as agy
    from .claude import BACKEND as claude
    from .codex import BACKEND as codex
    from .cursor import BACKEND as cursor
    from .grok_contract import BACKEND as grok
    from .kimi import BACKEND as kimi

    from .opencode import BACKEND as opencode

    registry = AgentBackendRegistry()
    for backend in (agy, claude, codex, cursor, grok, kimi, opencode):
        registry.register(backend)
    registry._backends["gemini"] = agy
    return registry


__all__ = ["AgentBackendRegistry", "build_default_registry"]
