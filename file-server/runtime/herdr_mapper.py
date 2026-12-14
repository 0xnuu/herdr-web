"""Map Herdr protocol objects into Runtime-neutral models and events."""

from __future__ import annotations

from typing import Any

from .models import RuntimeEvent, RuntimeHealth, RuntimePane, RuntimeSnapshot, RuntimeWorkspace


class HerdrMapper:
    _GENERIC_BACKEND = frozenset({"", "unknown", "none", "null"})
    _SHELL_BACKEND = frozenset({"shell", "zsh", "bash", "sh", "fish"})
    _KNOWN_AGENTS = ("claude", "codex", "cursor", "grok", "kimi", "agy", "opencode")
    # Generic labels are still useful when deciding whether AgentInfo.name is custom.
    # They must not be discarded when they are the actual Herdr tab label: Terminal
    # displays those numeric labels, and the Agent page must mirror Terminal exactly.
    _GENERIC_TAB_LABEL = frozenset({str(i) for i in range(0, 33)})

    def __init__(self, session_name: str, capabilities: frozenset[str]) -> None:
        self.session_name = session_name
        self.capabilities = capabilities
        self._revision = 0

    def pane_id(self, native_id: str) -> str:
        return f"herdr:{self.session_name}:{native_id}"

    @staticmethod
    def _is_empty(value: Any) -> bool:
        """True for missing scalar values. Never treats dict/list as set members."""
        if value is None:
            return True
        if isinstance(value, str):
            return value.strip() == ""
        if isinstance(value, (dict, list, tuple, set)):
            return len(value) == 0
        return False

    @classmethod
    def _nonempty(cls, value: Any) -> str:
        if value is None:
            return ""
        if isinstance(value, (dict, list, tuple, set)):
            return ""
        return str(value).strip()

    @classmethod
    def _display_text(cls, value: Any, *, limit: int = 240) -> str:
        """Normalize an untrusted terminal display hint without making it state."""
        raw = cls._nonempty(value)
        if not raw:
            return ""
        clean = "".join(
            " " if ord(char) < 32 or ord(char) == 127 else char
            for char in raw
        )
        clean = " ".join(clean.split())
        return clean[:limit]

    @classmethod
    def _pane_label(cls, value: dict[str, Any]) -> str:
        """Use the Herdr tab label as the display authority, then pane fallbacks."""
        tab_label = cls._nonempty(value.get("tab_label"))
        if tab_label:
            return tab_label
        for key in ("label", "title"):
            text = cls._nonempty(value.get(key))
            if text:
                return text
        # AgentInfo.name is often just the backend ("codex"); only keep custom names.
        name = cls._nonempty(value.get("name"))
        agent = cls._nonempty(value.get("display_agent") or value.get("agent")).lower()
        if name and name.lower() not in cls._GENERIC_BACKEND | cls._SHELL_BACKEND | {agent}:
            if name not in cls._GENERIC_TAB_LABEL:
                return name
        # Plain shell pane → display as terminal
        backend = cls._pane_backend(value)
        if backend in cls._SHELL_BACKEND | cls._GENERIC_BACKEND:
            return "terminal"
        if backend in cls._KNOWN_AGENTS:
            return backend
        return ""

    @classmethod
    def _match_known_agent(cls, text: str) -> str:
        """Map free-form agent/command/label text to a supported CLI id."""
        raw = (text or "").strip().lower()
        if not raw or raw in cls._GENERIC_BACKEND | cls._SHELL_BACKEND:
            return ""
        # First token / basename: "codex-s -r …", "/usr/bin/claude.exe", "codex-98608"
        token = raw.split()[0]
        if "/" in token or "\\" in token:
            token = token.replace("\\", "/").rsplit("/", 1)[-1]
        if token.endswith(".exe"):
            token = token[:-4]
        for known in cls._KNOWN_AGENTS:
            if token == known or token.startswith(known + "-") or token.startswith(known + "_"):
                return known
        # Bare substring only for exact agent words inside longer labels
        for known in cls._KNOWN_AGENTS:
            if known in raw.split() or known in raw.replace("_", "-").split("-"):
                return known
        if "antigravity" in raw or "gemini" in raw:
            return "agy"
        return ""

    @classmethod
    def _pane_backend(cls, value: dict[str, Any]) -> str:
        # Herdr agent detection fields are the only live-process authority.
        # Tab/pane labels survive after a CLI exits, so they remain display
        # names only and must never resurrect an Agent backend.
        for key in ("display_agent", "agent"):
            text = cls._nonempty(value.get(key)).lower()
            if not text or text in cls._GENERIC_BACKEND:
                continue
            known = cls._match_known_agent(text)
            if known:
                return known
            if text not in cls._SHELL_BACKEND:
                return text
        return "unknown"

    @classmethod
    def _merge_pane_dicts(cls, base: dict[str, Any], overlay: dict[str, Any]) -> dict[str, Any]:
        """Merge pane-like dicts, keeping non-empty labels and richer agent fields.

        Important: agent_session / scroll / state_labels are dicts — never use
        ``value in set`` on them (unhashable → HTTP 500).
        """
        out = dict(base)
        for key, raw in overlay.items():
            if cls._is_empty(raw):
                continue
            cur = out.get(key)
            if key in {"label", "title", "tab_label"}:
                if cls._is_empty(cur):
                    out[key] = raw
                continue
            if key in {"agent", "display_agent", "name"}:
                cur_s = cls._nonempty(cur).lower()
                raw_s = cls._nonempty(raw).lower()
                if cls._is_empty(cur) or cur_s in cls._GENERIC_BACKEND:
                    if raw_s not in cls._GENERIC_BACKEND:
                        out[key] = raw
                continue
            if key == "agent_status":
                cur_s = cls._nonempty(cur).lower()
                raw_s = cls._nonempty(raw).lower()
                if cls._is_empty(cur) or cur_s in cls._GENERIC_BACKEND:
                    out[key] = raw
                continue
            if key in {"agent_session", "scroll", "state_labels"}:
                if cls._is_empty(cur):
                    out[key] = raw
                continue
            if cls._is_empty(cur):
                out[key] = raw
        return out

    @classmethod
    def _collect_raw_panes(cls, value: dict[str, Any]) -> list[dict[str, Any]]:
        """Build the pane list from snapshot.panes + snapshot.agents + tab labels.

        Herdr hierarchy (do not collapse by workspace label):
          named session → workspace → tab → pane → agent

        Custom names may live on:
        - pane.label (e.g. "修复/优化Codex版本")
        - tab.label  (e.g. "claude" / "grok")
        ``agents`` is a detection subset and often omits labels.
        """
        tab_labels: dict[str, str] = {}
        tabs = value.get("tabs")
        if isinstance(tabs, list):
            for tab in tabs:
                if not isinstance(tab, dict) or not tab.get("tab_id"):
                    continue
                label = cls._nonempty(tab.get("label"))
                if label:
                    tab_labels[str(tab["tab_id"])] = label

        by_id: dict[str, dict[str, Any]] = {}
        # panes first — full roster including shell panes and labels
        panes = value.get("panes")
        if isinstance(panes, list):
            for item in panes:
                if not isinstance(item, dict) or not item.get("pane_id"):
                    continue
                row = dict(item)
                tid = str(row.get("tab_id") or "")
                if tid and tid in tab_labels and cls._is_empty(row.get("tab_label")):
                    row["tab_label"] = tab_labels[tid]
                by_id[str(item["pane_id"])] = row
        # agents overlay detection fields without wiping labels
        agents = value.get("agents")
        if isinstance(agents, list):
            for item in agents:
                if not isinstance(item, dict) or not item.get("pane_id"):
                    continue
                pane_key = str(item["pane_id"])
                row = dict(item)
                tid = str(row.get("tab_id") or "")
                if tid and tid in tab_labels and cls._is_empty(row.get("tab_label")):
                    row["tab_label"] = tab_labels[tid]
                if pane_key in by_id:
                    by_id[pane_key] = cls._merge_pane_dicts(by_id[pane_key], row)
                else:
                    by_id[pane_key] = row
        return list(by_id.values())

    def pane(self, value: dict[str, Any], workspace_label: str = "") -> RuntimePane:
        native_id = str(value.get("pane_id") or "")
        session = value.get("agent_session") if isinstance(value.get("agent_session"), dict) else {}
        status = str(value.get("agent_status") or "unknown").lower()
        if status not in {"idle", "working", "blocked", "done", "unknown", "unavailable"}:
            status = "unknown"
        backend = self._pane_backend(value)
        label = self._pane_label(value)
        command = self._nonempty(
            value.get("agent")
            or value.get("display_agent")
            or value.get("command")
        )
        if not command and backend not in self._GENERIC_BACKEND | self._SHELL_BACKEND:
            command = backend
        if not command and backend in self._SHELL_BACKEND | self._GENERIC_BACKEND:
            command = "terminal"
            backend = "terminal"
        return RuntimePane(
            id=self.pane_id(native_id),
            runtime="herdr",
            runtime_session=self.session_name,
            native_pane_id=native_id,
            workspace_id=str(value.get("workspace_id") or ""),
            tab_id=str(value.get("tab_id") or ""),
            cwd=str(value.get("foreground_cwd") or value.get("cwd") or ""),
            command=command,
            backend=backend,
            status=status,
            status_source=str(value.get("status_source") or "herdr_screen_manifest"),
            revision=int(value.get("revision") or 0),
            capabilities=tuple(sorted(self.capabilities)),
            label=label,
            workspace_label=str(value.get("workspace_label") or workspace_label or ""),
            agent_session_kind=str(session.get("kind") or ""),
            agent_session_value=str(session.get("value") or ""),
            agent_session_source=str(session.get("source") or ""),
            terminal_title=self._display_text(value.get("terminal_title")),
            terminal_title_stripped=self._display_text(
                value.get("terminal_title_stripped") or value.get("terminal_title")
            ),
            completion_seq=self._uint(value.get("completion_seq")),
            restore_error=self._display_text(value.get("restore_error")),
            launch_pending=backend != "terminal" and value.get("launch_pending") is True,
        )

    @staticmethod
    def _uint(value: Any) -> int:
        if isinstance(value, bool):
            return 0
        try:
            number = int(value)
        except (TypeError, ValueError):
            return 0
        return number if number > 0 else 0

    def snapshot(self, value: dict[str, Any], health: RuntimeHealth) -> RuntimeSnapshot:
        workspace_labels = {
            str(workspace.get("workspace_id") or ""): str(workspace.get("label") or "")
            for workspace in value.get("workspaces", [])
            if isinstance(workspace, dict) and workspace.get("workspace_id")
        }
        # Include both agent panes and plain shell panes. Terminal "system" shell
        # only appears under snapshot.panes, not snapshot.agents.
        raw_panes = self._collect_raw_panes(value)
        panes = tuple(
            self.pane(pane, workspace_labels.get(str(pane.get("workspace_id") or ""), ""))
            for pane in raw_panes
        )
        # Herdr workspace list often has only label — no worktree.checkout_path.
        # Infer cwd from pane foreground_cwd/cwd so Mini create-agent can open /ls.
        pane_cwd_votes: dict[str, dict[str, int]] = {}
        for pane in panes:
            wid = str(pane.workspace_id or "").strip()
            cwd = str(pane.cwd or "").strip().rstrip("/")
            if not wid or not cwd or cwd == "/":
                continue
            votes = pane_cwd_votes.setdefault(wid, {})
            votes[cwd] = votes.get(cwd, 0) + 1

        def _workspace_cwd(workspace: dict[str, Any]) -> str:
            worktree = workspace.get("worktree") if isinstance(workspace.get("worktree"), dict) else {}
            checkout = str((worktree or {}).get("checkout_path") or "").strip().rstrip("/")
            if checkout:
                return checkout
            wid = str(workspace.get("workspace_id") or "").strip()
            votes = pane_cwd_votes.get(wid) or {}
            if not votes:
                # Fallback: some Herdr builds put cwd on the workspace itself.
                for key in ("cwd", "directory", "path"):
                    raw = str(workspace.get(key) or "").strip().rstrip("/")
                    if raw.startswith("/"):
                        return raw
                return ""
            # Prefer the most common pane cwd; tie-break by longer (more specific) path.
            return max(votes.items(), key=lambda item: (item[1], len(item[0])))[0]

        def _workspace_worktree(workspace: dict[str, Any]) -> dict[str, Any]:
            value = workspace.get("worktree")
            return value if isinstance(value, dict) else {}

        pane_statuses_by_workspace: dict[str, set[str]] = {}
        for pane in panes:
            workspace_id = str(pane.workspace_id or "").strip()
            if workspace_id:
                pane_statuses_by_workspace.setdefault(workspace_id, set()).add(
                    str(pane.status or "unknown")
                )

        def _workspace_status(workspace: dict[str, Any]) -> str:
            """Prefer active child panes over Herdr's stale aggregate status.

            Herdr 0.8 can report a workspace as ``done`` while an Agent pane in
            that workspace is already ``working``. The pane is the lifecycle
            authority; the workspace value is only an aggregate fallback.
            """
            workspace_id = str(workspace.get("workspace_id") or "").strip()
            child_statuses = pane_statuses_by_workspace.get(workspace_id, set())
            if "working" in child_statuses:
                return "working"
            if "blocked" in child_statuses:
                return "blocked"
            aggregate = str(workspace.get("agent_status") or "unknown").lower()
            return aggregate if aggregate in {
                "idle", "working", "blocked", "done", "unknown", "unavailable"
            } else "unknown"

        workspaces = tuple(
            RuntimeWorkspace(
                id=str(workspace.get("workspace_id") or ""),
                runtime="herdr",
                runtime_session=self.session_name,
                label=str(workspace.get("label") or workspace.get("workspace_id") or "Workspace"),
                cwd=_workspace_cwd(workspace),
                status=_workspace_status(workspace),
                pane_count=int(workspace.get("pane_count") or 0),
                tab_count=int(workspace.get("tab_count") or 0),
                workspace_order=int(workspace.get("number") or 0),
                branch=self._nonempty(
                    workspace.get("branch") or workspace.get("git_branch")
                ),
                repo_key=self._nonempty(_workspace_worktree(workspace).get("repo_key")),
                repo_name=self._nonempty(_workspace_worktree(workspace).get("repo_name")),
                repo_root=self._nonempty(_workspace_worktree(workspace).get("repo_root")),
                is_linked_worktree=bool(
                    _workspace_worktree(workspace).get("is_linked_worktree")
                ),
            )
            for workspace in value.get("workspaces", [])
            if isinstance(workspace, dict) and workspace.get("workspace_id")
        )
        self._revision = max([self._revision + 1, *(pane.revision for pane in panes)])
        return RuntimeSnapshot(
            runtime="herdr",
            runtime_session=self.session_name,
            revision=self._revision,
            panes=panes,
            health=health,
            workspaces=workspaces,
        )

    def event(self, envelope: dict[str, Any]) -> RuntimeEvent | None:
        native_type = str(envelope.get("event") or "")
        data = envelope.get("data") if isinstance(envelope.get("data"), dict) else {}
        pane = data.get("pane") if isinstance(data.get("pane"), dict) else {}
        native_pane_id = str(data.get("pane_id") or pane.get("pane_id") or "")
        self._revision = max(self._revision + 1, int(data.get("revision") or pane.get("revision") or 0))
        normalized = native_type.replace("_", ".")
        event_type = {
            "runtime.snapshot": "runtime.snapshot_invalidated",
            "pane.created": "pane.created",
            "pane.closed": "pane.closed",
            "pane.exited": "pane.closed",
            "pane.moved": "pane.updated",
            "pane.focused": "pane.updated",
            "pane.updated": "pane.updated",
            "pane.output.changed": "transcript.changed",
            "pane.agent.detected": "agent.detected",
            "pane.agent.status.changed": "agent.status_changed",
            "pane.scroll.changed": "pane.updated",
            "layout.updated": "layout.updated",
            "workspace.reordered": "workspace.reordered",
        }.get(normalized)
        if event_type is None and normalized.startswith(("workspace.", "tab.", "worktree.")):
            event_type = "runtime.snapshot_invalidated"
        if event_type is None:
            return None
        resource_id = self.pane_id(native_pane_id) if native_pane_id else f"herdr:{self.session_name}:registry"
        return RuntimeEvent(
            event_type=event_type,
            runtime="herdr",
            runtime_session=self.session_name,
            resource_id=resource_id,
            revision=self._revision,
            payload={"herdr_event": native_type, **data},
        )


__all__ = ["HerdrMapper"]
