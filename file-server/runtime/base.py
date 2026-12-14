"""Async protocol implemented by every terminal runtime."""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence
from typing import Protocol, runtime_checkable

from .models import RuntimeEvent, RuntimeHealth, RuntimePane, RuntimeSnapshot


@runtime_checkable
class TerminalRuntime(Protocol):
    runtime_id: str
    session_name: str
    capabilities: frozenset[str]

    async def health(self) -> RuntimeHealth: ...
    async def snapshot(self) -> RuntimeSnapshot: ...
    async def get_pane(self, runtime_pane_id: str) -> RuntimePane: ...
    async def read_pane(
        self,
        runtime_pane_id: str,
        source: str,
        lines: int,
        *,
        ansi: bool = False,
    ) -> dict: ...
    async def send_text(self, runtime_pane_id: str, text: str, submit: bool) -> dict: ...
    async def send_keys(self, runtime_pane_id: str, keys: Sequence[str]) -> dict: ...
    async def interrupt(self, runtime_pane_id: str) -> dict: ...
    async def scroll(self, runtime_pane_id: str, direction: str, amount: int) -> dict: ...
    async def create_workspace(self, cwd: str, label: str) -> dict: ...
    async def focus_workspace(self, workspace_id: str) -> dict: ...
    async def focus_tab(self, tab_id: str) -> dict: ...
    async def move_workspace_block(
        self,
        workspace_ids: Sequence[str],
        before_workspace_id: str | None,
    ) -> dict: ...
    async def list_worktrees(self, workspace_id: str) -> dict: ...
    async def create_worktree(
        self,
        workspace_id: str,
        branch: str,
        base: str,
        path: str,
        label: str,
    ) -> dict: ...
    async def open_worktree(
        self,
        workspace_id: str,
        path: str,
        label: str,
    ) -> dict: ...
    async def create_pane(
        self,
        workspace_id: str | None,
        command: str,
        cwd: str,
        *,
        label: str = "",
    ) -> RuntimePane: ...
    async def rename_pane(self, runtime_pane_id: str, label: str) -> dict: ...
    async def rename_workspace(self, workspace_id: str, label: str) -> dict: ...
    async def close_pane(self, runtime_pane_id: str) -> dict: ...
    async def close_workspace(self, workspace_id: str) -> dict: ...
    async def subscribe(self, event_types: Sequence[str] | None = None) -> AsyncIterator[RuntimeEvent]: ...


__all__ = ["TerminalRuntime"]
