"""Discover all local Herdr named sessions (default + named + stopped)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

from core.config import get_settings, socket_path_for_session
from runtime.herdr_client import HerdrClient
from runtime.herdr_mapper import HerdrMapper
from runtime.herdr_worktrees import HerdrWorktreeBranchCache
from runtime.models import RuntimeHealth, RuntimePane

SYSTEM_WORKSPACE_LABELS = frozenset({"system"})
_WORKTREE_BRANCH_CACHES: dict[str, HerdrWorktreeBranchCache] = {}


def _worktree_branch_cache(socket_path: Path) -> HerdrWorktreeBranchCache:
    key = str(socket_path.expanduser())
    cache = _WORKTREE_BRANCH_CACHES.get(key)
    if cache is None:
        cache = HerdrWorktreeBranchCache()
        _WORKTREE_BRANCH_CACHES[key] = cache
    return cache


def inventory_pane_row(pane: RuntimePane, session_name: str) -> dict:
    """Serialize a live pane without dropping status freshness metadata."""
    return {
        "id": pane.id,
        "label": pane.label,
        "backend": pane.backend,
        "command": pane.command,
        "cwd": pane.cwd,
        "status": pane.status,
        "status_source": pane.status_source,
        "revision": pane.revision,
        "updated_at": pane.updated_at,
        "workspace_id": pane.workspace_id,
        "workspace_label": pane.workspace_label,
        "tab_id": pane.tab_id,
        "runtime_session": session_name,
        "native_pane_id": pane.native_pane_id,
        "terminal_title": pane.terminal_title,
        "terminal_title_stripped": pane.terminal_title_stripped,
    }


def _discover_session_dirs() -> list[dict]:
    """Filesystem discovery aligned with `herdr session list` layout."""
    home = Path("~/.config/herdr").expanduser()
    rows: list[dict] = [{
        "name": "default",
        "is_default": True,
        "session_dir": str(home),
        "config_dir": str(home),
        "socket_path": str(socket_path_for_session("default")),
        "session_json": str(home / "session.json"),
    }]
    sessions = home / "sessions"
    if sessions.is_dir():
        for child in sorted(sessions.iterdir(), key=lambda p: p.name.casefold()):
            if not child.is_dir() or child.name.startswith("."):
                continue
            rows.append({
                "name": child.name,
                "is_default": False,
                "session_dir": str(child),
                "config_dir": str(child),
                "socket_path": str(socket_path_for_session(child.name)),
                "session_json": str(child / "session.json"),
            })
    return rows


def _workspace_count_from_disk(session_json: Path) -> int:
    if not session_json.is_file():
        return 0
    try:
        payload = json.loads(session_json.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return 0
    workspaces = payload.get("workspaces") if isinstance(payload, dict) else None
    if not isinstance(workspaces, list):
        return 0
    return len(workspaces)


async def _probe_session(
    session_name: str,
    socket_path: Path,
    schema_path: Path,
    protocols: tuple[int, ...],
    *,
    include_snapshot: bool,
) -> dict:
    """Probe one named session. Failures stay local — never poison other sessions."""
    # Socket existence alone is not "running"; require a successful ping/snapshot.
    if not socket_path.exists():
        return {
            "running": False,
            "available": False,
            "connected": False,
            "error": None,
            "workspaces": [],
            "project_workspaces": [],
            "panes": [],
            "focused_pane_id": "",
            "focused_native_pane_id": "",
            "agents": 0,
            "workspace_count": 0,
            "project_workspace_count": 0,
        }

    client = HerdrClient(
        socket_path,
        schema_path=schema_path,
        allowed_protocols=protocols,
        timeout_ms=1500,
        max_inflight=4,
    )
    branch_cache = _worktree_branch_cache(socket_path)
    try:
        pong = await client.ping()
        if not include_snapshot:
            return {
                "running": True,
                "available": True,
                "connected": True,
                "error": None,
                "version": pong.get("version"),
                "protocol": pong.get("protocol"),
                "workspaces": [],
                "project_workspaces": [],
                "panes": [],
                "focused_pane_id": "",
                "focused_native_pane_id": "",
                "agents": 0,
                "workspace_count": 0,
                "project_workspace_count": 0,
            }

        raw = await client.snapshot()
        raw = await branch_cache.enrich(client, raw)
        mapper = HerdrMapper(session_name, frozenset())
        health = RuntimeHealth(
            runtime="herdr",
            available=True,
            connected=True,
            mode="socket",
            details={
                "session": session_name,
                "named_session": session_name,
                "socket_path": str(socket_path),
                "version": pong.get("version"),
                "protocol": pong.get("protocol"),
            },
        )
        snap = mapper.snapshot(raw, health)
        workspaces = []
        project_workspaces = []
        for ws in snap.workspaces:
            row = {
                "id": ws.id,
                "label": ws.label,
                "cwd": ws.cwd,
                "status": ws.status,
                "pane_count": ws.pane_count,
                "tab_count": ws.tab_count,
                "workspace_order": ws.workspace_order,
                "branch": ws.branch,
                "repo_key": ws.repo_key,
                "repo_name": ws.repo_name,
                "repo_root": ws.repo_root,
                "is_linked_worktree": ws.is_linked_worktree,
                "runtime_session": session_name,
                "is_system": str(ws.label or "").strip().lower() in SYSTEM_WORKSPACE_LABELS,
            }
            workspaces.append(row)
            if not row["is_system"]:
                project_workspaces.append(row)

        panes = []
        agents = 0
        for pane in snap.panes:
            is_agent = bool(
                pane.backend
                and pane.backend not in {"unknown", "shell", "zsh", "bash", "sh", "fish"}
            )
            if is_agent:
                agents += 1
            panes.append(inventory_pane_row(pane, session_name))

        focused_native_pane_id = str(raw.get("focused_pane_id") or "").strip()
        focused_pane_id = (
            mapper.pane_id(focused_native_pane_id)
            if focused_native_pane_id
            else ""
        )
        pane_ids = {str(pane.get("id") or "") for pane in panes}
        if focused_pane_id not in pane_ids:
            focused_pane_id = ""
            focused_native_pane_id = ""

        return {
            "running": True,
            "available": True,
            "connected": True,
            "error": None,
            "version": pong.get("version"),
            "protocol": pong.get("protocol"),
            "workspaces": workspaces,
            "project_workspaces": project_workspaces,
            "panes": panes,
            "focused_pane_id": focused_pane_id,
            "focused_native_pane_id": focused_native_pane_id,
            "agents": agents,
            "workspace_count": len(workspaces),
            "project_workspace_count": len(project_workspaces),
        }
    except Exception as exc:  # noqa: BLE001 - per-session isolation
        branch_cache.invalidate()
        # Socket present but unresponsive → treat as not running / error card.
        return {
            "running": False,
            "available": False,
            "connected": False,
            "error": str(exc)[:240] or "Network Error",
            "workspaces": [],
            "project_workspaces": [],
            "panes": [],
            "focused_pane_id": "",
            "focused_native_pane_id": "",
            "agents": 0,
            "workspace_count": 0,
            "project_workspace_count": 0,
        }
    finally:
        await client.close()


async def list_herdr_sessions(*, include_snapshot: bool = True) -> list[dict]:
    settings = get_settings()
    primary = settings.herdr_session
    rows = _discover_session_dirs()
    probe_limit = asyncio.Semaphore(8)

    async def build_item(row: dict) -> dict:
        name = row["name"]
        socket = Path(row["socket_path"])
        disk_ws = _workspace_count_from_disk(Path(row["session_json"]))
        async with probe_limit:
            probe = await _probe_session(
                name,
                socket,
                settings.herdr_schema_path,
                settings.herdr_allowed_protocols,
                include_snapshot=include_snapshot,
            )
        return {
            "name": name,
            "is_default": bool(row.get("is_default")),
            "primary": name == primary,
            "web": name == primary,
            "role": "web" if name == primary else ("default" if row.get("is_default") else "named"),
            "session_dir": row["session_dir"],
            "config_dir": row["config_dir"],
            "socket_path": row["socket_path"],
            "running": bool(probe.get("running")),
            "available": bool(probe.get("available")),
            "connected": bool(probe.get("connected")),
            "error": probe.get("error"),
            "version": probe.get("version"),
            "protocol": probe.get("protocol"),
            "workspaces": probe.get("workspaces") or [],
            "project_workspaces": probe.get("project_workspaces") or [],
            "panes": probe.get("panes") or [],
            "focused_pane_id": str(probe.get("focused_pane_id") or ""),
            "focused_native_pane_id": str(probe.get("focused_native_pane_id") or ""),
            "agents": int(probe.get("agents") or 0),
            # Prefer live counts; fall back to on-disk saved layout for stopped sessions.
            "workspace_count": int(probe.get("workspace_count") or 0) or disk_ws,
            "project_workspace_count": int(probe.get("project_workspace_count") or 0),
        }

    out = list(await asyncio.gather(*(build_item(row) for row in rows)))

    # WEB/primary first, then running, then name (default after primary if both running)
    out.sort(
        key=lambda row: (
            not row.get("primary"),
            not row.get("running"),
            0 if row.get("is_default") else 1,
            str(row.get("name") or ""),
        )
    )
    return out


__all__ = ["inventory_pane_row", "list_herdr_sessions"]
