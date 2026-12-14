"""Runtime-neutral terminal domain models."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Literal
from uuid import uuid4


RuntimeStatus = Literal["idle", "working", "blocked", "done", "unknown", "unavailable"]


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass(frozen=True, slots=True)
class RuntimePane:
    id: str
    runtime: str
    runtime_session: str
    native_pane_id: str
    workspace_id: str
    tab_id: str
    cwd: str
    command: str
    backend: str
    status: RuntimeStatus = "unknown"
    status_source: str = "runtime"
    revision: int = 0
    updated_at: str = field(default_factory=utc_now)
    capabilities: tuple[str, ...] = ()
    label: str = ""
    workspace_label: str = ""
    agent_session_kind: str = ""
    agent_session_value: str = ""
    agent_session_source: str = ""
    agent_process_id: str = ""
    agent_process_source: str = ""
    # Herdr terminal titles are display-only, ephemeral hints. They must never
    # become lifecycle or task-state authority.
    terminal_title: str = ""
    terminal_title_stripped: str = ""
    # Herdr 0.9 lifecycle facts. completion_seq identifies an idle transition
    # that finished work (0 when none); restore_error reports a pane whose
    # session restore failed; launch_pending marks an Agent still starting.
    completion_seq: int = 0
    restore_error: str = ""
    launch_pending: bool = False

    def as_dict(self) -> dict[str, Any]:
        payload = asdict(self)
        payload["capabilities"] = list(self.capabilities)
        return payload


@dataclass(frozen=True, slots=True)
class RuntimeWorkspace:
    id: str
    runtime: str
    runtime_session: str
    label: str
    cwd: str = ""
    status: RuntimeStatus = "unknown"
    pane_count: int = 0
    tab_count: int = 0
    # Herdr's authoritative one-based workspace position. It is independent
    # from tab/pane numbers and keeps parent/worktree blocks in native order.
    workspace_order: int = 0
    # Best-effort native worktree metadata. Empty means unavailable/detached,
    # not that the workspace is on a branch named "".
    branch: str = ""
    repo_key: str = ""
    repo_name: str = ""
    repo_root: str = ""
    is_linked_worktree: bool = False

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True, slots=True)
class RuntimeHealth:
    runtime: str
    available: bool
    connected: bool
    mode: str
    message: str = ""
    checked_at: str = field(default_factory=utc_now)
    details: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True, slots=True)
class RuntimeSnapshot:
    runtime: str
    runtime_session: str
    revision: int
    panes: tuple[RuntimePane, ...]
    health: RuntimeHealth
    workspaces: tuple[RuntimeWorkspace, ...] = ()
    captured_at: str = field(default_factory=utc_now)

    def as_dict(self) -> dict[str, Any]:
        return {
            "runtime": self.runtime,
            "runtime_session": self.runtime_session,
            "revision": self.revision,
            "panes": [pane.as_dict() for pane in self.panes],
            "workspaces": [workspace.as_dict() for workspace in self.workspaces],
            "health": self.health.as_dict(),
            "captured_at": self.captured_at,
        }


@dataclass(frozen=True, slots=True)
class RuntimeEvent:
    event_type: str
    runtime: str
    runtime_session: str
    resource_id: str
    revision: int
    payload: dict[str, Any] = field(default_factory=dict)
    event_id: str = field(default_factory=lambda: uuid4().hex)
    occurred_at: str = field(default_factory=utc_now)

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


__all__ = [
    "RuntimeEvent",
    "RuntimeHealth",
    "RuntimePane",
    "RuntimeSnapshot",
    "RuntimeStatus",
    "RuntimeWorkspace",
    "utc_now",
]
