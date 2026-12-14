"""Deterministic async Runtime used by contract and API tests."""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence

from events.bus import EventBus
from runtime.errors import RuntimeUnavailableError
from runtime.models import RuntimeEvent, RuntimeHealth, RuntimePane, RuntimeSnapshot


class FakeRuntime:
    runtime_id = "fake"
    session_name = "contract"
    capabilities = frozenset({"read", "send_text", "send_keys", "interrupt", "scroll", "create_workspace", "focus_workspace", "focus_tab", "move_workspace_block", "list_worktrees", "create_worktree", "open_worktree", "create_pane", "rename_pane", "rename_workspace", "close_pane", "close_workspace"})

    def __init__(self, panes: list[RuntimePane] | None = None, *, available: bool = True) -> None:
        self.panes = {pane.id: pane for pane in (panes or [])}
        self.available = available
        self.revision = 1
        self.text = "fixture"
        self.ansi_text = "\x1b[0mfixture"
        self.bus = EventBus(queue_size=32)
        self.operations: list[tuple] = []

    def _require_available(self) -> None:
        if not self.available:
            raise RuntimeUnavailableError("fake runtime unavailable")

    async def health(self) -> RuntimeHealth:
        return RuntimeHealth("fake", self.available, self.available, "contract", "" if self.available else "Network Error")

    async def snapshot(self) -> RuntimeSnapshot:
        self._require_available()
        return RuntimeSnapshot("fake", self.session_name, self.revision, tuple(self.panes.values()), await self.health())

    async def get_pane(self, runtime_pane_id: str) -> RuntimePane:
        self._require_available()
        return self.panes[runtime_pane_id]

    async def read_pane(
        self,
        runtime_pane_id: str,
        source: str,
        lines: int,
        *,
        ansi: bool = False,
    ) -> dict:
        await self.get_pane(runtime_pane_id)
        return {
            "id": runtime_pane_id,
            "source": source,
            "lines": lines,
            "text": self.ansi_text if ansi else self.text,
            "format": "ansi" if ansi else "text",
            "revision": self.revision,
        }

    async def send_text(self, runtime_pane_id: str, text: str, submit: bool) -> dict:
        await self.get_pane(runtime_pane_id)
        self.operations.append(("send_text", runtime_pane_id, text, submit))
        return {"accepted": True}

    async def send_keys(self, runtime_pane_id: str, keys: Sequence[str]) -> dict:
        await self.get_pane(runtime_pane_id)
        self.operations.append(("send_keys", runtime_pane_id, tuple(keys)))
        return {"accepted": True}

    async def interrupt(self, runtime_pane_id: str) -> dict:
        return await self.send_keys(runtime_pane_id, ("C-c",))

    async def scroll(self, runtime_pane_id: str, direction: str, amount: int) -> dict:
        await self.get_pane(runtime_pane_id)
        self.operations.append(("scroll", runtime_pane_id, direction, amount))
        return {"accepted": True}

    async def create_workspace(self, cwd: str, label: str) -> dict:
        self._require_available()
        self.operations.append(("create_workspace", cwd, label))
        return {"id": label}

    async def focus_workspace(self, workspace_id: str) -> dict:
        self._require_available()
        self.operations.append(("focus_workspace", workspace_id))
        return {"type": "workspace_info", "workspace": {"workspace_id": workspace_id}}

    async def focus_tab(self, tab_id: str) -> dict:
        self._require_available()
        self.operations.append(("focus_tab", tab_id))
        return {"type": "tab_info", "tab": {"tab_id": tab_id}}

    async def move_workspace_block(
        self,
        workspace_ids: Sequence[str],
        before_workspace_id: str | None,
    ) -> dict:
        self._require_available()
        self.operations.append(("move_workspace_block", tuple(workspace_ids), before_workspace_id))
        return {
            "type": "workspace_reordered",
            "workspace_ids": list(workspace_ids),
            "workspaces": [
                {"workspace_id": workspace_id, "number": index + 1}
                for index, workspace_id in enumerate(workspace_ids)
            ],
        }

    async def list_worktrees(self, workspace_id: str) -> dict:
        self._require_available()
        self.operations.append(("list_worktrees", workspace_id))
        return {
            "type": "worktree_list",
            "source": {
                "repo_name": "fixture",
                "repo_root": "/tmp/fixture",
                "source_checkout_path": "/tmp/fixture",
                "source_workspace_id": workspace_id,
            },
            "worktrees": [],
        }

    async def create_worktree(
        self,
        workspace_id: str,
        branch: str,
        base: str,
        path: str,
        label: str,
    ) -> dict:
        self._require_available()
        self.operations.append(("create_worktree", workspace_id, branch, base, path, label))
        return {
            "type": "worktree_created",
            "workspace": {"workspace_id": "w-worktree", "label": label},
            "worktree": {"path": path, "branch": branch, "label": label},
        }

    async def open_worktree(self, workspace_id: str, path: str, label: str) -> dict:
        self._require_available()
        self.operations.append(("open_worktree", workspace_id, path, label))
        return {
            "type": "worktree_opened",
            "already_open": False,
            "workspace": {"workspace_id": "w-open", "label": label},
            "worktree": {"path": path, "label": label},
        }

    async def create_pane(
        self,
        workspace_id: str | None,
        command: str,
        cwd: str,
        *,
        label: str = "",
    ) -> RuntimePane:
        self._require_available()
        self.operations.append(("create_pane", workspace_id, command, cwd, label))
        self.revision += 1
        resolved_workspace_id = workspace_id or label or f"workspace-{self.revision}"
        pane = RuntimePane(
            id=f"fake:{self.session_name}:p{self.revision}", runtime="fake",
            runtime_session=self.session_name, native_pane_id=f"p{self.revision}",
            workspace_id=resolved_workspace_id, tab_id=f"t{self.revision}", cwd=cwd, command=command,
            backend="codex", revision=self.revision, capabilities=tuple(sorted(self.capabilities)),
            label=label,
        )
        self.panes[pane.id] = pane
        return pane

    async def close_pane(self, runtime_pane_id: str) -> dict:
        self._require_available()
        self.panes.pop(runtime_pane_id)
        return {"closed": True}

    async def rename_pane(self, runtime_pane_id: str, label: str) -> dict:
        await self.get_pane(runtime_pane_id)
        self.operations.append(("rename_pane", runtime_pane_id, label))
        return {"id": runtime_pane_id, "label": label, "renamed": True}

    async def rename_workspace(self, workspace_id: str, label: str) -> dict:
        self._require_available()
        self.operations.append(("rename_workspace", workspace_id, label))
        return {"id": workspace_id, "label": label, "renamed": True}

    async def close_workspace(self, workspace_id: str) -> dict:
        self._require_available()
        self.panes = {key: pane for key, pane in self.panes.items() if pane.workspace_id != workspace_id}
        return {"closed": True}

    async def subscribe(self, event_types: Sequence[str] | None = None) -> AsyncIterator[RuntimeEvent]:
        async with self.bus.subscribe(event_types) as stream:
            async for event in stream:
                yield event


def fixture_pane(status: str = "idle", *, native: str = "p1") -> RuntimePane:
    return RuntimePane(
        id=f"fake:contract:{native}", runtime="fake", runtime_session="contract",
        native_pane_id=native, workspace_id="w1", tab_id="t1", cwd="/tmp",
        command="codex", backend="codex", status=status, status_source="fixture",
        revision=1, capabilities=("read", "send_text", "send_keys", "interrupt", "scroll"),
    )
