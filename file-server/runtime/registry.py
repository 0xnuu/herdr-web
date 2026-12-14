"""Runtime registry and explicit prefixed-ID routing."""

from __future__ import annotations

from collections.abc import Iterable

from core.errors import InvalidRuntimeTargetError, ResourceNotFoundError

from .base import TerminalRuntime


class RuntimeRegistry:
    def __init__(self, *, default_runtime: str) -> None:
        self.default_runtime = str(default_runtime)
        self._runtimes: dict[str, TerminalRuntime] = {}

    def register(self, runtime: TerminalRuntime) -> None:
        runtime_id = str(runtime.runtime_id).strip().lower()
        if not runtime_id:
            raise ValueError("runtime_id is required")
        self._runtimes[runtime_id] = runtime

    def unregister(self, runtime_id: str) -> None:
        self._runtimes.pop(str(runtime_id).strip().lower(), None)

    def enabled(self) -> tuple[TerminalRuntime, ...]:
        return tuple(self._runtimes.values())

    def get(self, runtime_id: str | None = None) -> TerminalRuntime:
        selected = str(runtime_id or self.default_runtime).strip().lower()
        try:
            return self._runtimes[selected]
        except KeyError as exc:
            raise ResourceNotFoundError(f"runtime '{selected}' is not enabled") from exc

    def resolve(self, resource_id: str) -> TerminalRuntime:
        value = str(resource_id or "").strip()
        if ":" not in value:
            raise InvalidRuntimeTargetError("runtime-prefixed resource id required")
        runtime_id = value.split(":", 1)[0].lower()
        return self.get(runtime_id)

    def install(self, runtimes: Iterable[TerminalRuntime]) -> None:
        for runtime in runtimes:
            self.register(runtime)


__all__ = ["RuntimeRegistry"]
