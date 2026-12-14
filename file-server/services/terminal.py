"""Application service for runtime-neutral terminal operations."""

from __future__ import annotations

from collections.abc import Sequence

from runtime.errors import TerminalRuntimeError
from runtime.herdr_session_pool import HerdrSessionPool
from runtime.models import RuntimeHealth, RuntimeSnapshot
from runtime.registry import RuntimeRegistry


class TerminalService:
    def __init__(
        self,
        registry: RuntimeRegistry,
        session_pool: HerdrSessionPool | None = None,
    ) -> None:
        self.registry = registry
        self.session_pool = session_pool

    async def _runtime_for_resource(self, resource_id: str):
        value = str(resource_id or "").strip()
        if self.session_pool is not None and value.startswith("herdr:"):
            return await self.session_pool.resolve(value)
        return self.registry.resolve(value)

    async def _runtime_for_session(self, runtime_id: str | None, runtime_session: str | None = None):
        selected = str(runtime_id or self.registry.default_runtime).strip().lower()
        if self.session_pool is not None and selected in {"", "herdr"}:
            session = str(runtime_session or "").strip() or self.session_pool.primary_session
            return await self.session_pool.get(session)
        return self.registry.get(selected)

    async def snapshot(self) -> dict:
        """Primary-runtime snapshot (compat). UI multi-session uses /herdr-sessions."""
        snapshots = []
        for runtime in self.registry.enabled():
            try:
                snapshot = await runtime.snapshot()
            except TerminalRuntimeError as exc:
                health = RuntimeHealth(
                    runtime=runtime.runtime_id,
                    available=False,
                    connected=False,
                    mode="unavailable",
                    message=str(exc) or "Network Error",
                    details={"session": runtime.session_name, "named_session": runtime.session_name},
                )
                snapshot = RuntimeSnapshot(
                    runtime=runtime.runtime_id,
                    runtime_session=runtime.session_name,
                    revision=0,
                    panes=(),
                    health=health,
                )
            snapshots.append(snapshot.as_dict())
        primary = next((item for item in snapshots if item.get("runtime") == "herdr"), None)
        return {
            "default_runtime": self.registry.default_runtime,
            "named_session": (primary or {}).get("runtime_session") or "",
            "primary_session": (
                self.session_pool.primary_session if self.session_pool else (primary or {}).get("runtime_session") or ""
            ),
            "runtimes": snapshots,
        }

    async def health(self) -> dict:
        runtimes = [(await runtime.health()).as_dict() for runtime in self.registry.enabled()]
        primary = next((item for item in runtimes if item.get("runtime") == "herdr"), None)
        details = (primary or {}).get("details") or {}
        return {
            "default_runtime": self.registry.default_runtime,
            "named_session": details.get("named_session") or details.get("session") or "",
            "primary_session": (
                self.session_pool.primary_session
                if self.session_pool
                else details.get("named_session") or details.get("session") or ""
            ),
            "runtimes": runtimes,
        }

    async def pane(self, resource_id: str) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return (await runtime.get_pane(resource_id)).as_dict()

    async def read(
        self,
        resource_id: str,
        source: str,
        lines: int,
        *,
        ansi: bool = False,
    ) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return await runtime.read_pane(resource_id, source, lines, ansi=ansi)

    async def send(self, resource_id: str, text: str, submit: bool) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return await runtime.send_text(resource_id, text, submit)

    async def send_idle(self, resource_id: str, text: str) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return await runtime.send_text(resource_id, text, True, idle_only=True)

    async def keys(self, resource_id: str, keys: Sequence[str]) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return await runtime.send_keys(resource_id, keys)

    async def interrupt(self, resource_id: str) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return await runtime.interrupt(resource_id)

    async def scroll(self, resource_id: str, direction: str, amount: int) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return await runtime.scroll(resource_id, direction, amount)

    async def create_workspace(
        self,
        runtime_id: str | None,
        cwd: str,
        label: str,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.create_workspace(cwd, label)

    async def focus_workspace(
        self,
        runtime_id: str | None,
        workspace_id: str,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.focus_workspace(workspace_id)

    async def focus_tab(
        self,
        runtime_id: str | None,
        tab_id: str,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.focus_tab(tab_id)

    async def move_workspace_block(
        self,
        runtime_id: str | None,
        workspace_ids: Sequence[str],
        before_workspace_id: str | None,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.move_workspace_block(workspace_ids, before_workspace_id)

    async def list_worktrees(
        self,
        runtime_id: str | None,
        workspace_id: str,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.list_worktrees(workspace_id)

    async def create_worktree(
        self,
        runtime_id: str | None,
        workspace_id: str,
        branch: str,
        base: str,
        path: str,
        label: str,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.create_worktree(workspace_id, branch, base, path, label)

    async def open_worktree(
        self,
        runtime_id: str | None,
        workspace_id: str,
        path: str,
        label: str,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.open_worktree(workspace_id, path, label)

    async def create_pane(
        self,
        runtime_id: str,
        workspace_id: str | None,
        command: str,
        cwd: str,
        *,
        label: str = "",
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        pane = await runtime.create_pane(workspace_id, command, cwd, label=label)
        return pane.as_dict()

    async def rename_pane(self, resource_id: str, label: str) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return await runtime.rename_pane(resource_id, label)

    async def rename_workspace(
        self,
        runtime_id: str,
        workspace_id: str,
        label: str,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.rename_workspace(workspace_id, label)

    async def close_pane(self, resource_id: str) -> dict:
        runtime = await self._runtime_for_resource(resource_id)
        return await runtime.close_pane(resource_id)

    async def close_workspace(
        self,
        runtime_id: str,
        workspace_id: str,
        *,
        runtime_session: str | None = None,
    ) -> dict:
        runtime = await self._runtime_for_session(runtime_id, runtime_session)
        return await runtime.close_workspace(workspace_id)


__all__ = ["TerminalService"]
