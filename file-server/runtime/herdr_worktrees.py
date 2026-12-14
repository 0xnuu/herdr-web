"""Best-effort branch enrichment from Herdr's native worktree registry."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from time import monotonic
from typing import Any, Protocol

from .errors import RuntimeUnavailableError


class HerdrRequester(Protocol):
    async def request(
        self,
        method: str,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]: ...


def _clean_path(value: Any) -> str:
    raw = str(value or "").strip()
    if not raw or "\x00" in raw:
        return ""
    try:
        return os.path.normpath(str(Path(raw).expanduser()))
    except (OSError, RuntimeError, ValueError):
        return ""


def _workspace_path(workspace: dict[str, Any]) -> str:
    worktree = workspace.get("worktree")
    if isinstance(worktree, dict):
        checkout = _clean_path(worktree.get("checkout_path"))
        if checkout:
            return checkout
    for key in ("cwd", "directory", "path"):
        path = _clean_path(workspace.get(key))
        if path:
            return path
    return ""


class HerdrWorktreeBranchCache:
    """Short-lived native branch lookup, invalidated by topology changes.

    Worktree metadata is presentation enrichment only. Refresh failures clear
    the branch result instead of serving an older value or failing a healthy
    terminal snapshot.
    """

    def __init__(self, ttl_seconds: float = 20.0) -> None:
        self.ttl_seconds = max(1.0, float(ttl_seconds))
        self._expires_at = 0.0
        self._fingerprint: tuple[tuple[str, str], ...] = ()
        self._by_workspace: dict[str, str] = {}
        self._by_path: dict[str, str] = {}

    def invalidate(self) -> None:
        self._expires_at = 0.0
        self._fingerprint = ()
        self._by_workspace.clear()
        self._by_path.clear()

    @staticmethod
    def _fingerprint_for(workspaces: list[dict[str, Any]]) -> tuple[tuple[str, str], ...]:
        return tuple(
            (
                str(workspace.get("workspace_id") or "").strip(),
                _workspace_path(workspace),
            )
            for workspace in workspaces
        )

    @staticmethod
    def _branch_for(
        workspace: dict[str, Any],
        by_workspace: dict[str, str],
        by_path: dict[str, str],
    ) -> str:
        workspace_id = str(workspace.get("workspace_id") or "").strip()
        if workspace_id and workspace_id in by_workspace:
            return by_workspace[workspace_id]
        cwd = _workspace_path(workspace)
        if not cwd:
            return ""
        exact = by_path.get(cwd)
        if exact:
            return exact
        matches = (
            (path, branch)
            for path, branch in by_path.items()
            if path != os.sep and cwd.startswith(path.rstrip(os.sep) + os.sep)
        )
        return next((branch for _path, branch in sorted(matches, key=lambda item: -len(item[0]))), "")

    @staticmethod
    def _ingest(
        result: dict[str, Any],
        by_workspace: dict[str, str],
        by_path: dict[str, str],
    ) -> bool:
        if result.get("type") != "worktree_list" or not isinstance(result.get("worktrees"), list):
            return False
        for item in result["worktrees"]:
            if not isinstance(item, dict):
                continue
            branch = str(item.get("branch") or "").strip()
            path = _clean_path(item.get("path"))
            workspace_id = str(item.get("open_workspace_id") or "").strip()
            if not branch:
                continue
            if path:
                by_path[path] = branch
            if workspace_id:
                by_workspace[workspace_id] = branch
        return True

    async def _refresh(
        self,
        client: HerdrRequester,
        workspaces: list[dict[str, Any]],
    ) -> None:
        by_workspace: dict[str, str] = {}
        by_path: dict[str, str] = {}
        attempted: set[tuple[str, str]] = set()
        requests: list[dict[str, str]] = []

        for workspace in workspaces:
            workspace_id = str(workspace.get("workspace_id") or "").strip()
            cwd = _workspace_path(workspace)
            params = {"workspace_id": workspace_id} if workspace_id else ({"cwd": cwd} if cwd else {})
            attempt_key = (str(params.get("workspace_id") or ""), str(params.get("cwd") or ""))
            if not params or attempt_key in attempted:
                continue
            attempted.add(attempt_key)
            requests.append(params)

        async def request_one(params: dict[str, str]) -> dict[str, Any] | None:
            try:
                return await client.request("worktree.list", params)
            except RuntimeUnavailableError:
                # Non-Git workspaces are expected. A transient failure also
                # yields no branch rather than a cached/stale branch.
                return None

        # Native worktree metadata is independent per workspace. Querying it in
        # series made snapshot latency grow linearly with workspace count.
        results = await asyncio.gather(*(request_one(params) for params in requests))
        for result in results:
            if result is not None:
                self._ingest(result, by_workspace, by_path)

        self._by_workspace = by_workspace
        self._by_path = by_path
        self._expires_at = monotonic() + self.ttl_seconds

    def _apply(self, snapshot: dict[str, Any]) -> dict[str, Any]:
        enriched = dict(snapshot)
        rows: list[dict[str, Any]] = []
        for raw in snapshot.get("workspaces", []):
            if not isinstance(raw, dict):
                continue
            workspace = dict(raw)
            branch = self._branch_for(workspace, self._by_workspace, self._by_path)
            if branch:
                workspace["branch"] = branch
            else:
                workspace.pop("branch", None)
            rows.append(workspace)
        enriched["workspaces"] = rows
        return enriched

    async def enrich(
        self,
        client: HerdrRequester,
        snapshot: dict[str, Any],
    ) -> dict[str, Any]:
        workspaces = [
            workspace
            for workspace in snapshot.get("workspaces", [])
            if isinstance(workspace, dict)
        ]
        fingerprint = self._fingerprint_for(workspaces)
        now = monotonic()
        if fingerprint != self._fingerprint or now >= self._expires_at:
            # Never keep prior branch data across a failed or partial refresh.
            self._by_workspace = {}
            self._by_path = {}
            self._fingerprint = fingerprint
            await self._refresh(client, workspaces)
        return self._apply(snapshot)


__all__ = ["HerdrWorktreeBranchCache"]
