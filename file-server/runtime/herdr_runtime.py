"""TerminalRuntime adapter for a pinned Herdr named session."""

from __future__ import annotations

import asyncio
import os
import re
import shlex
import shutil
import sqlite3
from collections.abc import AsyncIterator, Sequence
from dataclasses import replace
from pathlib import Path
from time import monotonic, time

from runtime.read_observation import observation_cache

from core.errors import CapabilityUnavailableError, ResourceNotFoundError
from core.security import path_within
from events.bus import EventBus
from services.native_composer import native_composer_state, native_login_pending, codex_update_pending
from services.native_drafts import preserve_native_draft
from services.pane_submission import (
    codex_composer_draft_matches_ansi,
    codex_empty_composer_ansi,
)

from .errors import RuntimeUnavailableError
from .herdr_client import HerdrApiError, HerdrClient
from .herdr_mapper import HerdrMapper
from .herdr_worktrees import HerdrWorktreeBranchCache
from .models import RuntimeEvent, RuntimeHealth, RuntimePane, RuntimeSnapshot, utc_now


KEY_MAP = {
    "Enter": "enter",
    "Escape": "esc",
    "Up": "up",
    "Down": "down",
    "Left": "left",
    "Right": "right",
    "PageUp": "pageup",
    "PageDown": "pagedown",
    "Home": "home",
    "End": "end",
    "C-c": "ctrl+c",
    "C-u": "ctrl+u",
    "C-e": "ctrl+e",
    "C-w": "ctrl+w",
    "C-s": "ctrl+s",
    "C-q": "ctrl+q",
    "q": "q",
    "Tab": "tab",
    "Space": "space",
    "S-Tab": "shift+tab",
    "C-x": "ctrl+x",
    "u": "u",
    "s": "s",
    **{str(n): str(n) for n in range(1, 10)},
}

# Prefer stable user bins over ephemeral fnm/nvm shims that herdr default
# servers often inherit from an interactive shell. Stale shims can make a CLI
# exit before Herdr detects it.
_AGENT_PATH_PREFIX = (
    "{home}/bin",
    "{home}/.local/bin",
    "{home}/.opencode/bin",
    "{home}/.kimi-code/bin",
    "{home}/.cargo/bin",
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
)
_RESOLVE_BINARIES = frozenset({
    "agy",
    "agy-s",
    "claude",
    "claude-s",
    "claude.exe",
    "codex",
    "codex-s",
    "codex.exe",
    "cursor-agent",
    "grok",
    "grok-s",
    "kimi",
    "safe-claude",
})
_AGENT_HINT_WRAPPERS = {
    "agy-s": "agy",
    "claude-s": "claude",
    "safe-claude": "claude",
    "codex-s": "codex",
    "grok-s": "grok",
}
# cursor-agent's Darwin preflight treats any SSH_* / ASSUME_SSH env as a
# headless session and exits with "login keychain is locked" when the
# default keychain store cannot prompt. Mini's `default` Herdr server
# inherited those vars from the shell that launched it; blanking them and
# forcing the file store makes Web-launched cursor-agent use ~/.cursor/auth.json.
_CURSOR_SSH_FALSE_POSITIVE_ENV = (
    "SSH_CONNECTION",
    "SSH_CLIENT",
    "SSH_TTY",
    "SSH2_CLIENT",
    "SSH2_TTY",
    "MOSH_CLIENT",
    "MOSH_SERVER",
    "MOSH_TTY",
    "VSCODE_SSH_HOST",
    "VSCODE_SSH_SERVER",
    "CURSOR_AGENT_CLI_ASSUME_SSH",
    "CURSOR_AGENT_ASSUME_SSH",
    "CURSOR_CLI_ASSUME_SSH",
    "CURSOR_ASSUME_SSH",
    "CURSOR_AGENT_CLI_FORCE_SSH",
    "CURSOR_AGENT_FORCE_SSH",
    "CURSOR_CLI_FORCE_SSH",
    "CURSOR_FORCE_SSH",
)
_NATIVE_LIFECYCLE_METHODS = (
    "agent.start",
    "agent.prompt",
    "agent.wait",
    "worktree.list",
    "worktree.create",
    "worktree.open",
    "worktree.remove",
)
_AGENT_PROMPT_START_TIMEOUT_MS = 5_000
_AGENT_PROMPT_REQUEST_TIMEOUT_MS = 6_000
_AGENT_START_TIMEOUT_MS = 15_000
_AGENT_START_REQUEST_TIMEOUT_MS = 18_000
_CODEX_TRAILING_COMPLETION_TOKEN = re.compile(
    r"(?:^|\s)[/$][A-Za-z0-9][A-Za-z0-9_.:-]*$"
)
_AGENT_STARTUP_SCREEN_PATTERNS = (
    re.compile(r"Updating\s+Codex\s+via\s+`?brew", re.IGNORECASE),
    re.compile(r"Auto-updating\s+Homebrew", re.IGNORECASE),
    re.compile(r"brew\s+upgrade\s+--cask\s+codex", re.IGNORECASE),
)
# Live lifecycle means Herdr already bound a real Agent process. Screen chrome
# (banner/footer) can scroll away or hide under multi-line composer drafts;
# those states are NOT "still starting".
_AGENT_LIVE_STATUSES = frozenset({"idle", "working", "blocked", "done"})
_AGENT_TUI_READY_PATTERNS = {
    # The product banner scrolls out of the visible buffer after only a few
    # turns. Keep a second signature for the persistent composer/footer so a
    # healthy waiting CLI is not mistaken for a startup shell. Allow several
    # intermediate lines so multi-line drafts still count as a ready TUI.
    "codex": re.compile(
        r"(?:OpenAI\s+Codex|"
        r"(?:^|\n)\s*›[^\n]*(?:\n[^\n]*){0,12}\n"
        r"\s*[^\n]*·[^\n]*(?:~/|/Users/))",
        re.IGNORECASE,
    ),
    "claude": re.compile(
        r"(?:Claude\s+Code|bypass\s+permissions\s+on\s+"
        r"\(shift\+tab\s+to\s+cycle\)|"
        r"(?:^|\n)\s*[❯›][^\n]*)",
        re.IGNORECASE,
    ),
    "grok": re.compile(
        r"(?:Grok\s+Build|Type\s+a\s+message|"
        r"(?:^|\n)\s*│\s*❯[^\n]*(?:\n[^\n]*){0,12}\n"
        r"\s*╰[^\n]*Grok[^\n]*·[^\n]*╯|"
        r"(?:^|\n)\s*╰[^\n]*Grok[^\n]*·[^\n]*╯)",
        re.IGNORECASE,
    ),
    "cursor": re.compile(
        r"(?:Cursor\s+Agent|Add\s+a\s+follow-up|Plan,\s+search,\s+build\s+anything|"
        r"(?:^|\n)\s*→[^\n]*(?:\n[^\n]*){0,12}\n"
        r"\s*[^\n]*·[^\n]*(?:~/|/Users/))",
        re.IGNORECASE,
    ),
    "kimi": re.compile(
        r"(?:Kimi\s+Code|What\s+can\s+I\s+help\s+with|"
        r"(?:^|\n)\s*(?:🌕|🌖|🌗|🌘|🌑|🌒|🌓|🌔)\s*(?:\n|$))",
        re.IGNORECASE,
    ),
    "agy": re.compile(
        r"(?:Antigravity\s+CLI|Auto\s+mode:|Accept\s+edits|\?\s+for\s+shortcuts)",
        re.IGNORECASE,
    ),
}


class HerdrRuntime:
    runtime_id = "herdr"
    capabilities = frozenset({
        "read", "send_text", "send_keys", "interrupt",
        "create_workspace", "focus_workspace", "focus_tab",
        "create_pane", "rename_pane", "rename_workspace",
        "close_pane", "close_workspace",
    })

    def __init__(
        self,
        client: HerdrClient,
        *,
        session_name: str,
        event_bus: EventBus | None = None,
        allowed_root: Path | None = None,
        repos_root: Path | None = None,
        worktrees_root: Path | None = None,
        workspace_env: dict[str, str] | None = None,
    ) -> None:
        self.client = client
        self.session_name = str(session_name)
        self.event_bus = event_bus or EventBus()
        self.allowed_root = (allowed_root or Path.home()).expanduser().resolve()
        self.repos_root = (
            repos_root or (self.allowed_root / "repos")
        ).expanduser().resolve()
        self.worktrees_root = (
            worktrees_root or (self.allowed_root / "worktrees")
        ).expanduser().resolve()
        self.workspace_env = {
            str(key): str(value)
            for key, value in (workspace_env or {}).items()
            if str(key) and str(value)
        }
        self.mapper = HerdrMapper(self.session_name, self.capabilities)
        self._last_ping_generation = -1
        # tab_id -> label, refreshed on snapshot / opportunistic get_pane
        self._tab_label_cache: dict[str, str] = {}
        self._pane_read_backend_hints: dict[str, str] = {}
        # pane/backend -> (expiry, foreground pid). A short cache coalesces the
        # transcript + HUD requests without keeping stale process identity.
        self._agent_process_cache: dict[tuple[str, str], tuple[float, str]] = {}
        self._agent_process_locks: dict[tuple[str, str], asyncio.Lock] = {}
        self._worktree_branches = HerdrWorktreeBranchCache()

    def _refresh_tab_label_cache(self, raw_snapshot: dict) -> None:
        tabs = raw_snapshot.get("tabs") if isinstance(raw_snapshot, dict) else None
        if not isinstance(tabs, list):
            return
        cache: dict[str, str] = {}
        for tab in tabs:
            if not isinstance(tab, dict):
                continue
            tid = str(tab.get("tab_id") or "").strip()
            label = str(tab.get("label") or "").strip()
            if tid and label:
                cache[tid] = label
        if cache:
            self._tab_label_cache.update(cache)

    def _native_id(self, runtime_pane_id: str) -> str:
        value = str(runtime_pane_id or "").strip()
        prefix = f"herdr:{self.session_name}:"
        if not value.startswith(prefix):
            raise ResourceNotFoundError("runtime-prefixed Herdr pane id required")
        native = value[len(prefix):]
        if not native or len(native) > 512 or "\x00" in native:
            raise ResourceNotFoundError("invalid Herdr pane id")
        return native

    def _allowed_path(self, cwd: str) -> Path:
        path = Path(cwd).expanduser().resolve()
        if not path.is_dir() or not path_within(path, self.allowed_root):
            raise ValueError("cwd is outside the allowed root")
        return path

    @staticmethod
    def _workspace_id(value: str) -> str:
        workspace_id = str(value or "").strip()
        if not workspace_id or len(workspace_id) > 128 or "\x00" in workspace_id:
            raise ValueError("invalid workspace id")
        return workspace_id

    @staticmethod
    def _git_branch(value: str) -> str:
        branch = str(value or "").strip()
        invalid_chars = frozenset(" ~^:?*[\\")
        if (
            not branch
            or len(branch) > 255
            or branch.startswith(("-", "/", "."))
            or branch.endswith(("/", ".", ".lock"))
            or ".." in branch
            or "@{" in branch
            or "//" in branch
            or any(ord(char) < 32 or ord(char) == 127 or char in invalid_chars for char in branch)
            or any(part in {"", ".", ".."} or part.startswith(".") for part in branch.split("/"))
        ):
            raise ValueError("invalid Git branch name")
        return branch

    @staticmethod
    def _git_base(value: str) -> str:
        base = str(value or "").strip()
        if (
            not base
            or len(base) > 255
            or base.startswith("-")
            or "\x00" in base
            or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in base)
        ):
            raise ValueError("invalid Git base reference")
        return base

    def _worktree_path(self, value: str, *, must_exist: bool) -> Path:
        raw = str(value or "").strip()
        path = Path(raw).expanduser()
        if not raw or not path.is_absolute() or "\x00" in raw:
            raise ValueError("worktree path must be absolute")
        resolved = path.resolve()
        if resolved == self.worktrees_root or not path_within(resolved, self.worktrees_root):
            raise CapabilityUnavailableError("worktree path must stay inside ~/study/worktrees")
        if must_exist and not resolved.is_dir():
            raise ResourceNotFoundError("worktree checkout not found")
        if not must_exist and resolved.exists():
            raise CapabilityUnavailableError("worktree path already exists")
        return resolved

    def _validate_worktree_list(self, result: dict, workspace_id: str) -> tuple[dict, list[dict]]:
        source = result.get("source")
        items = result.get("worktrees")
        if result.get("type") != "worktree_list" or not isinstance(source, dict) or not isinstance(items, list):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid worktree list",
                code="herdr_invalid_worktree_list",
            )
        try:
            repo_root = Path(str(source.get("repo_root") or "")).expanduser().resolve()
            source_checkout = Path(
                str(source.get("source_checkout_path") or "")
            ).expanduser().resolve()
        except (OSError, RuntimeError, ValueError) as exc:
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid worktree source",
                code="herdr_invalid_worktree_source",
            ) from exc
        source_workspace_id = str(source.get("source_workspace_id") or "").strip()
        if (
            repo_root.parent != self.repos_root
            or not repo_root.is_dir()
            or not (repo_root / ".git").exists()
            or (
                source_checkout != repo_root
                and not path_within(source_checkout, self.worktrees_root)
            )
        ):
            raise CapabilityUnavailableError(
                "selected Workspace is not an owned repository checkout"
            )

        safe_items: list[dict] = []
        for raw in items:
            if not isinstance(raw, dict):
                raise RuntimeUnavailableError(
                    "Herdr Runtime unavailable: invalid worktree entry",
                    code="herdr_invalid_worktree_list",
                )
            try:
                checkout = Path(str(raw.get("path") or "")).expanduser().resolve()
            except (OSError, RuntimeError, ValueError) as exc:
                raise RuntimeUnavailableError(
                    "Herdr Runtime unavailable: invalid worktree entry",
                    code="herdr_invalid_worktree_list",
                ) from exc
            linked = bool(raw.get("is_linked_worktree"))
            if (
                (linked and not path_within(checkout, self.worktrees_root))
                or (not linked and checkout != repo_root)
            ):
                raise CapabilityUnavailableError(
                    "Herdr reported a checkout outside the managed roots"
                )
            item = dict(raw)
            item["path"] = str(checkout)
            item["can_open"] = bool(
                item.get("open_workspace_id")
                or (
                    linked
                    and not item.get("is_bare")
                    and not item.get("is_detached")
                    and not item.get("is_prunable")
                    and checkout.is_dir()
                )
            )
            safe_items.append(item)
        if source_workspace_id and source_workspace_id != workspace_id:
            # Herdr returns the canonical repository workspace as source even
            # when asked from a linked checkout. Require exact membership in
            # this same authoritative registry, never relax root/path checks.
            requested = [item for item in safe_items if item.get("open_workspace_id") == workspace_id]
            if len(requested) != 1 or not requested[0].get("is_linked_worktree"):
                raise CapabilityUnavailableError("selected Workspace is not an owned repository checkout")
            source_checkout = Path(requested[0]["path"])
        safe_source = dict(source)
        safe_source["repo_root"] = str(repo_root)
        safe_source["source_checkout_path"] = str(source_checkout)
        safe_source["source_workspace_id"] = workspace_id
        safe_source["native_source_workspace_id"] = source_workspace_id or workspace_id
        return safe_source, safe_items

    async def _native_worktree_list(self, workspace_id: str) -> tuple[dict, list[dict]]:
        await self._ensure_compatible()
        clean_workspace_id = self._workspace_id(workspace_id)
        result = await self.client.request(
            "worktree.list",
            {"workspace_id": clean_workspace_id},
        )
        return self._validate_worktree_list(result, clean_workspace_id)

    @staticmethod
    def _stable_agent_path() -> str:
        home = str(Path.home())
        parts: list[str] = []
        seen: set[str] = set()
        for template in _AGENT_PATH_PREFIX:
            item = template.format(home=home)
            if item and item not in seen:
                seen.add(item)
                parts.append(item)
        # Keep existing PATH tails (system only) but drop ephemeral fnm/nvm/volta
        # multishell dirs that shadow real agent wrappers.
        for item in str(os.environ.get("PATH") or "").split(":"):
            if not item or item in seen:
                continue
            lowered = item.lower()
            if any(token in lowered for token in (
                "/fnm_multishells/",
                "/.nvm/",
                "/.volta/tmp/",
                "/.asdf/installs/",
            )):
                continue
            seen.add(item)
            parts.append(item)
        return ":".join(parts)

    def _spawn_env(self, backend: str = "") -> dict[str, str]:
        env = dict(self.workspace_env)
        # Always force a stable PATH for agent/workspace spawns. Herdr named
        # sessions started from an interactive shell (often "default") can inherit
        # broken fnm shims; launchd primary PATH is fine but still benefits from
        # putting ~/bin first.
        env["PATH"] = self._stable_agent_path()
        home = str(Path.home())
        env.setdefault("HOME", home)
        env.setdefault("USER", os.environ.get("USER") or Path.home().name)
        if str(backend or "").lower() == "cursor":
            env["AGENT_CLI_CREDENTIAL_STORE"] = "file"
            for key in _CURSOR_SSH_FALSE_POSITIVE_ENV:
                env[key] = ""
        return env

    @staticmethod
    def _agent_wrapper_hint(command_head: str) -> str:
        name = Path(str(command_head or "")).name.lower().removesuffix(".exe")
        return _AGENT_HINT_WRAPPERS.get(name, "")

    def _resolve_agent_argv(self, argv: list[str], *, path_env: str) -> list[str]:
        if not argv:
            return argv
        head = str(argv[0] or "").strip()
        if not head or "/" in head or head.startswith("~"):
            return argv
        name = Path(head).name.lower()
        if name not in _RESOLVE_BINARIES:
            return argv
        resolved = shutil.which(head, path=path_env)
        if not resolved:
            # Also try bare name against PATH after alias stripping.
            resolved = shutil.which(name, path=path_env)
        if not resolved:
            raise RuntimeUnavailableError(
                f"Agent launcher '{head}' is unavailable on the service PATH",
                code="agent_launcher_unavailable",
            )
        return [resolved, *argv[1:]]

    async def _ensure_compatible(self, *, read_only: bool = False) -> dict:
        cache = observation_cache(self) if read_only else None
        if cache is not None and "pong" in cache:
            return cache["pong"]
        pong = await self.client.ping()
        self._last_ping_generation = self.client.generation
        if cache is not None:
            cache["pong"] = pong
        return pong

    @staticmethod
    def _process_matches_backend(process: dict, backend: str) -> bool:
        tokens: list[str] = []
        for key in ("name", "argv0", "cmdline"):
            raw = str(process.get(key) or "").strip()
            if not raw:
                continue
            try:
                tokens.extend(shlex.split(raw))
            except ValueError:
                tokens.append(raw)
        argv = process.get("argv")
        if isinstance(argv, list):
            tokens.extend(str(item) for item in argv if str(item).strip())
        wanted = str(backend or "").lower()
        for token in tokens:
            name = Path(token).name.lower()
            if name == wanted or name.startswith(f"{wanted}-") or name.startswith(f"{wanted}."):
                return True
        return False

    async def _foreground_agent_pid(self, native: str, backend: str) -> str:
        cache_key = (native, backend)
        now = monotonic()
        cached = self._agent_process_cache.get(cache_key)
        if cached and cached[0] > now:
            return cached[1]
        lock = self._agent_process_locks.setdefault(cache_key, asyncio.Lock())
        async with lock:
            # A transcript request and its HUD request commonly arrive together.
            # Re-check after the lock so only the first one reaches Herdr.
            cached = self._agent_process_cache.get(cache_key)
            if cached and cached[0] > monotonic():
                return cached[1]
            pid = ""
            try:
                result = await self.client.request("pane.process_info", {"pane_id": native})
            except RuntimeUnavailableError:
                result = {}
            info = result.get("process_info")
            if result.get("type") == "pane_process_info" and isinstance(info, dict):
                processes = info.get("foreground_processes")
                candidates = [
                    item for item in (processes if isinstance(processes, list) else [])
                    if isinstance(item, dict) and self._process_matches_backend(item, backend)
                ]
                group_pid = str(info.get("foreground_process_group_id") or "")
                selected = next(
                    (item for item in candidates if str(item.get("pid") or "") == group_pid),
                    candidates[0] if candidates else None,
                )
                try:
                    pid = str(int(selected.get("pid") or 0)) if selected else ""
                except (TypeError, ValueError):
                    pid = ""
                if pid == "0":
                    pid = ""
            self._agent_process_cache[cache_key] = (monotonic() + 1.0, pid)
            return pid

    def _healthy(self, pong: dict) -> RuntimeHealth:
        return RuntimeHealth(
            runtime="herdr", available=True, connected=True, mode="socket",
            details={
                "version": pong.get("version"),
                "protocol": pong.get("protocol"),
                "session": self.session_name,
                "named_session": self.session_name,
                "socket_path": str(getattr(self.client, "socket_path", "") or ""),
                "schema_sha256": self.client.schema.sha256,
                "schema_version": self.client.schema.schema_version,
                "native_lifecycle_methods": {
                    method: method in self.client.schema.methods
                    for method in _NATIVE_LIFECYCLE_METHODS
                },
                "scroll_control": False,
            },
        )

    async def health(self) -> RuntimeHealth:
        try:
            pong = await self.client.ping()
            self._last_ping_generation = self.client.generation
            return self._healthy(pong)
        except RuntimeUnavailableError as exc:
            return RuntimeHealth(
                runtime="herdr", available=False, connected=False, mode="socket",
                message="Network Error: Herdr Runtime unavailable",
                details={
                    "code": exc.code,
                    "session": self.session_name,
                    "named_session": self.session_name,
                    "socket_path": str(getattr(self.client, "socket_path", "") or ""),
                    "scroll_control": False,
                },
            )

    async def snapshot(self) -> RuntimeSnapshot:
        pong = await self._ensure_compatible()
        raw = await self.client.snapshot()
        raw = await self._worktree_branches.enrich(self.client, raw)
        self._refresh_tab_label_cache(raw if isinstance(raw, dict) else {})
        return self.mapper.snapshot(raw, self._healthy(pong))

    async def get_pane(self, runtime_pane_id: str) -> RuntimePane:
        native = self._native_id(runtime_pane_id)
        cache = observation_cache(self)
        # Read-only HTTP observations can fetch pane and agent metadata in one
        # Herdr wake-up. No lifecycle result is reused: shell transitions still
        # use the fresh PaneInfo, and live AgentInfo must match that exact pane.
        agent_result = None
        if cache is not None:
            hint = cache.get(("pane", native), {})
            hinted_backend = (self.mapper.pane(hint).backend if hint else
                              self._pane_read_backend_hints.get(native, ""))
            reads = [
                self._ensure_compatible(read_only=True),
                self.client.request("pane.get", {"pane_id": native}),
                self.client.request("agent.get", {"target": native}),
            ]
            if hinted_backend in {"codex", "grok", "cursor", "opencode"}:
                reads.append(self._foreground_agent_pid(native, hinted_backend))
            results = await asyncio.gather(*reads, return_exceptions=True)
            for result in results[:2]:
                if isinstance(result, BaseException):
                    raise result
            result, agent_result = results[1:3]
        else:
            _, result = await asyncio.gather(
                self._ensure_compatible(read_only=True),
                self.client.request("pane.get", {"pane_id": native}),
            )
        pane = result.get("pane")
        if result.get("type") != "pane_info" or not isinstance(pane, dict):
            raise ResourceNotFoundError("Herdr pane not found")
        row = dict(pane)
        cache = observation_cache(self)
        if cache is not None:
            cache[("pane", native)] = dict(pane)
        # Herdr 0.9.3 exposes live lifecycle state through agent.get. pane.get
        # can retain the previous terminal-screen verdict (for example, done)
        # while agent.get already reports the running continuation. Overlay the
        # exact same pane's AgentInfo before mapping activity or transcript state.
        if str(row.get("agent") or row.get("display_agent") or "").strip():
            initial_backend = self.mapper.pane(row).backend
            if isinstance(agent_result, BaseException):
                raise agent_result
            if agent_result is not None:
                if initial_backend in {"codex", "grok", "cursor", "opencode"}:
                    await self._foreground_agent_pid(native, initial_backend)
            elif initial_backend in {"codex", "grok", "cursor"}:
                # Independent reads share one Herdr wake-up instead of waiting
                # for the AgentInfo round trip before asking for the process.
                agent_result, _ = await asyncio.gather(
                    self.client.request("agent.get", {"target": native}),
                    self._foreground_agent_pid(native, initial_backend),
                )
            else:
                agent_result = await self.client.request("agent.get", {"target": native})
            agent = agent_result.get("agent")
            if agent_result.get("type") != "agent_info" or not isinstance(agent, dict):
                raise RuntimeUnavailableError(
                    "Herdr Runtime unavailable: invalid agent response",
                    code="herdr_invalid_agent",
                )
            if str(agent.get("pane_id") or "") != native:
                raise RuntimeUnavailableError(
                    "Herdr Runtime unavailable: agent target mismatch",
                    code="herdr_agent_target_mismatch",
                )
            row.update({key: value for key, value in agent.items() if value is not None})
            row["status_source"] = "herdr_agent_get"
        # pane.get often omits the owning tab's display label. Always enrich it:
        # Terminal's tab label (including numeric labels) is the display authority,
        # while backend identity still comes exclusively from live agent fields.
        tid = str(row.get("tab_id") or "").strip()
        label = self._tab_label_cache.get(tid, "") if tid else ""
        if not label and tid:
            try:
                raw = await self.client.snapshot()
                if isinstance(raw, dict):
                    self._refresh_tab_label_cache(raw)
                    label = self._tab_label_cache.get(tid, "")
            except Exception:  # noqa: BLE001 — best-effort enrichment only
                label = ""
        if label:
            row["tab_label"] = label
        mapped = self.mapper.pane(row)
        # Scheduling hints only: never reuse status, identity or session data.
        self._pane_read_backend_hints.pop(native, None)
        self._pane_read_backend_hints[native] = mapped.backend
        while len(self._pane_read_backend_hints) > 256:
            self._pane_read_backend_hints.pop(next(iter(self._pane_read_backend_hints)))
        if mapped.backend in {"codex", "opencode"}:
            process_id = await self._foreground_agent_pid(native, mapped.backend)
            if process_id:
                mapped = replace(
                    mapped,
                    agent_process_id=process_id,
                    agent_process_source="herdr_pane_process_info",
                )
        if mapped.backend == "grok":
            process_id = await self._foreground_agent_pid(native, "grok")
            if process_id:
                mapped = replace(
                    mapped,
                    agent_process_id=process_id,
                    agent_process_source="herdr_pane_process_info",
                )
                if not mapped.agent_session_value:
                    mapped = replace(
                        mapped,
                        agent_session_kind="process",
                        agent_session_value=process_id,
                        agent_session_source="herdr_pane_process_info",
                    )
        if mapped.backend == "cursor":
            # Herdr does not expose an agent_session for cursor panes; the
            # backend binds the exact conversation through the CLI process's
            # open store.db handle.
            process_id = await self._foreground_agent_pid(native, "cursor")
            if process_id:
                mapped = replace(
                    mapped,
                    agent_process_id=process_id,
                    agent_process_source="herdr_pane_process_info",
                )
                if not mapped.agent_session_value:
                    mapped = replace(
                        mapped,
                        agent_session_kind="process",
                        agent_session_value=process_id,
                        agent_session_source="herdr_pane_process_info",
                    )
        return mapped

    async def read_pane(
        self,
        runtime_pane_id: str,
        source: str = "recent",
        lines: int = 120,
        *,
        ansi: bool = False,
    ) -> dict:
        await self._ensure_compatible(read_only=True)
        native = self._native_id(runtime_pane_id)
        normalized = str(source).replace("-", "_")
        if normalized not in {"visible", "recent", "recent_unwrapped", "detection"}:
            raise ValueError("unsupported Herdr read source")
        cache = observation_cache(self)
        pane = cache.get(("pane", native)) if cache is not None else None
        if pane is None:
            pane_result = await self.client.request("pane.get", {"pane_id": native})
            pane = pane_result.get("pane")
            if pane_result.get("type") != "pane_info" or not isinstance(pane, dict):
                raise ResourceNotFoundError("Herdr pane not found")
        has_agent = bool(
            str(pane.get("agent") or pane.get("display_agent") or "").strip()
        )
        read_method = "agent.read" if has_agent else "pane.read"
        target_field = "target" if has_agent else "pane_id"
        result = await self.client.request(read_method, {
            target_field: native,
            "source": normalized,
            "format": "ansi" if ansi else "text",
            "lines": max(1, min(1000, int(lines))),
            "strip_ansi": not ansi,
        })
        read = result.get("read")
        if result.get("type") != "pane_read" or not isinstance(read, dict):
            raise RuntimeUnavailableError("Herdr Runtime unavailable: invalid pane read", code="herdr_invalid_read")
        return {
            "id": runtime_pane_id,
            "source": normalized,
            "text": str(read.get("text") or ""),
            "format": "ansi" if ansi else "text",
            "revision": int(read.get("revision") or 0),
            "truncated": bool(read.get("truncated")),
            "transport": read_method,
            "updated_at": utc_now(),
        }

    async def _agent_info(self, native: str) -> dict:
        result = await self.client.request("agent.get", {"target": native})
        agent = result.get("agent")
        if (
            result.get("type") != "agent_info"
            or not isinstance(agent, dict)
            or str(agent.get("pane_id") or "") != native
        ):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid Agent state",
                code="herdr_invalid_agent_state",
            )
        return agent

    async def _agent_visible_ansi(self, native: str) -> str:
        result = await self.client.request("agent.read", {
            "target": native,
            "source": "visible",
            "format": "ansi",
            "lines": 120,
            "strip_ansi": False,
        })
        read = result.get("read")
        if result.get("type") != "pane_read" or not isinstance(read, dict):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid Agent read",
                code="herdr_invalid_read",
            )
        return str(read.get("text") or "")

    async def _confirm_codex_prompt_committed(
        self,
        native: str,
        expected_draft: str,
        *,
        settle_transient_status: bool,
    ) -> tuple[dict, bool]:
        """Confirm a Codex turn, committing only an exact retained draft.

        Codex completion popovers can briefly look ``working`` to Herdr even
        though Enter only accepted the completion and left the draft in the
        composer. Poll that transient edge, then send one Agent-level Enter
        only after ANSI proves the visible draft is exactly this request.
        """
        delays = (0.05, 0.10, 0.20) if settle_transient_status else (0.0, 0.05)
        latest: dict | None = None
        for delay in delays:
            if delay:
                await asyncio.sleep(delay)
            latest = await self._agent_info(native)
            status = str(latest.get("agent_status") or "").strip().lower()
            if status in {"working", "blocked"}:
                continue
            # Herdr 0.9.3 reports a settled Codex turn as `unknown`; the ANSI
            # draft/empty proof below decides, exactly as for idle/done.
            if status not in {"idle", "done", "unknown"}:
                raise CapabilityUnavailableError(
                    "Codex 提交状态无法确认，未再次发送按键",
                    code="herdr_prompt_commit_unconfirmed",
                )
            visible = await self._agent_visible_ansi(native)
            if codex_empty_composer_ansi(visible):
                return latest, False
            if not codex_composer_draft_matches_ansi(visible, expected_draft):
                raise CapabilityUnavailableError(
                    "Codex 输入框内容已变化，未再次发送按键",
                    code="herdr_prompt_commit_conflict",
                )

            await self.client.request("agent.send_keys", {
                "target": native,
                "keys": ["enter"],
            })
            await asyncio.sleep(0.05)
            committed = await self._agent_info(native)
            committed_status = str(
                committed.get("agent_status") or ""
            ).strip().lower()
            committed_visible = await self._agent_visible_ansi(native)
            if codex_composer_draft_matches_ansi(
                committed_visible,
                expected_draft,
            ):
                raise CapabilityUnavailableError(
                    "Codex 仍保留待发送内容，任务未提交",
                    code="herdr_prompt_commit_stalled",
                )
            if (
                committed_status not in {"working", "blocked"}
                and not codex_empty_composer_ansi(committed_visible)
            ):
                raise CapabilityUnavailableError(
                    "Codex 提交后输入框出现其他内容，发送状态无法确认",
                    code="herdr_prompt_commit_unconfirmed",
                )
            return committed, True

        if latest is None:
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: missing Agent state",
                code="herdr_invalid_agent_state",
            )
        return latest, False

    async def _confirm_agy_slash_committed(self, native: str, command: str) -> bool:
        """Confirm an agy slash command when bracketed paste opened its completion popup."""
        expected = str(command or "").strip()
        if not expected.startswith("/"):
            return False
        from services.native_composer import SGR
        for delay in (0.22, 0.35):
            await asyncio.sleep(delay)
            screen = await self._agent_visible_ansi(native)
            plain = SGR.sub("", screen)
            if re.search(r"(?:Switch Model|Keyboard:\s*↑/↓|Do you trust)", plain, re.I):
                return False
            if (
                re.search(r"↑/↓\s+Navigate\s*·\s*enter\s+Select", plain, re.I)
                and any(line.strip().startswith(f"> {expected}") for line in plain.splitlines())
            ):
                await self.client.request("agent.send_keys", {"target": native, "keys": ["enter"]})
                return True
            if native_composer_state("agy", screen)["state"] == "empty":
                return False
        return False

    async def _prepare_native_composer(self, pane_id, native, backend, expected_pane):
        """Preserve before clearing; never send Enter until empty is observed.

        Callers own the pane submission lock. Recheck live identity and composer
        immediately before the one clearing operation; never replay its keys.
        """
        status = expected_pane.get('agent_status')
        # Herdr 0.9.3 deliberately leaves Codex `unknown` after a response
        # instead of falling back to idle. For Codex only, the strict ANSI
        # composer proof below (empty or single-line draft, no overlay) is the
        # readiness evidence; any other unknown state still fails closed.
        if status not in {'idle', 'done', 'working'} and not (backend == 'codex' and status == 'unknown'):
            raise CapabilityUnavailableError('终端状态尚未确认，网页内容未发送', code='herdr_prompt_composer_conflict')
        screen = await self._agent_visible_ansi(native)
        if backend == "codex" and codex_update_pending(screen):
            raise CapabilityUnavailableError(
                "Codex 正在等待更新选择，网页内容未发送；请在选择区操作或按 Esc 跳过本次更新",
                code="herdr_prompt_composer_conflict")
        composer = native_composer_state(backend, screen)
        if composer['state'] not in {'empty', 'draft'}:
            raise CapabilityUnavailableError(
                '暂时无法确认终端输入状态，网页内容未发送；请刷新重试或打开原始终端核对',
                code='herdr_prompt_composer_conflict')
        saved = None
        if composer['state'] == 'draft':
            try:
                saved = await asyncio.to_thread(preserve_native_draft, pane_id, backend, composer['text'])
            except (OSError, sqlite3.Error) as exc:
                raise CapabilityUnavailableError('无法保存终端草稿，未清空或发送，请稍后重试', code='herdr_prompt_composer_conflict') from exc
        fresh = (await self.client.request('pane.get', {'pane_id': native})).get('pane', {})
        identity_fields = ('pane_id', 'agent', 'display_agent', 'agent_process_id', 'agent_session', 'terminal_id', 'tab_id', 'foreground_cwd', 'agent_status')
        if (any(fresh.get(key) != expected_pane.get(key) for key in identity_fields)
                or native_composer_state(backend, await self._agent_visible_ansi(native)) != composer):
            raise CapabilityUnavailableError('终端输入或会话已变化，未清空或发送，请重试', code='herdr_prompt_composer_conflict')
        # Empty-looking input can contain invisible spaces. C-e then C-u also
        # clears that case, without submitting or interrupting the Agent.
        await self.client.request('agent.send_keys', {'target': native, 'keys': ['ctrl+e', 'ctrl+u']})
        for delay in (0.08, 0.12, 0.2, 0.3):
            await asyncio.sleep(delay)
            if native_composer_state(backend, await self._agent_visible_ansi(native))['state'] == 'empty':
                after = (await self.client.request('pane.get', {'pane_id': native})).get('pane', {})
                if any(after.get(key) != expected_pane.get(key) for key in identity_fields):
                    raise CapabilityUnavailableError('清空期间终端会话或状态已变化，网页内容未发送', code='herdr_prompt_composer_conflict')
                return saved
        raise CapabilityUnavailableError('未能确认终端输入框已清空；原草稿已保留，网页内容未发送', code='herdr_prompt_composer_conflict')

    async def send_text(self, runtime_pane_id: str, text: str, submit: bool = True, *, idle_only: bool = False) -> dict:
        await self._ensure_compatible()
        native = self._native_id(runtime_pane_id)
        value = str(text)
        if not value or len(value.encode()) > 64 * 1024:
            raise ValueError("text must be between 1 byte and 64 KiB")
        # When submit follows with an Enter key, strip trailing newlines so shell
        # panes do not execute the same command twice (text\\n + enter).
        if submit:
            value = value.rstrip("\r\n")
            if not value:
                raise ValueError("text must be between 1 byte and 64 KiB")
        server_sent_at = int(time() * 1000)
        transport = "pane.send_text"
        agent_status = ""
        pre_submit_status = ""
        submission_mode = "draft"
        revision = 0
        preserved_native_draft = None
        if submit:
            pane_result = await self.client.request("pane.get", {"pane_id": native})
            pane = pane_result.get("pane")
            if pane_result.get("type") != "pane_info" or not isinstance(pane, dict):
                raise ResourceNotFoundError("Herdr pane not found")
            has_agent = bool(
                str(pane.get("agent") or pane.get("display_agent") or "").strip()
            )
            if has_agent:
                # Herdr can identify the foreground executable before the CLI
                # composer exists. Codex's cask updater is one concrete case:
                # agent.prompt is acknowledged, but the bytes land on the brew
                # progress screen and the user's first turn disappears. Treat
                # a recognized startup/preflight screen as a definitive,
                # retryable conflict so the Web client restores the draft.
                #
                # When Herdr already reports a live lifecycle (idle/working/
                # blocked/done), the CLI is past startup even if the visible
                # buffer no longer shows the product banner or the native
                # composer holds a multi-line draft. Only fail closed on
                # unknown status + missing ready chrome, or explicit updater
                # screens.
                visible = await self.client.request("agent.read", {
                    "target": native,
                    "source": "visible",
                    "format": "text",
                    "lines": 120,
                    "strip_ansi": True,
                })
                read = visible.get("read")
                visible_text = str(read.get("text") or "") if isinstance(read, dict) else ""
                backend = str(
                    pane.get("agent") or pane.get("display_agent") or ""
                ).strip().lower()
                pre_submit_status = str(pane.get("agent_status") or "").strip().lower()
                if native_login_pending(backend, visible_text):
                    raise CapabilityUnavailableError("Grok 正在等待登录授权，请在原始终端完成登录；网页内容未发送", code="herdr_agent_not_ready")
                if idle_only and pre_submit_status not in {"idle", "done"}:
                    raise CapabilityUnavailableError("Agent 已不再空闲，排队任务未发送", code="queue_agent_not_idle")
                if pre_submit_status == "blocked":
                    raise CapabilityUnavailableError(
                        "Agent 正在等待选择或审批，请先处理当前问题",
                        code="agent_blocked",
                    )
                ready_pattern = _AGENT_TUI_READY_PATTERNS.get(backend)
                startup_visible = any(
                    pattern.search(visible_text)
                    for pattern in _AGENT_STARTUP_SCREEN_PATTERNS
                )
                tui_ready = bool(
                    ready_pattern is None or ready_pattern.search(visible_text)
                )
                agent_live = pre_submit_status in _AGENT_LIVE_STATUSES
                if startup_visible or (not agent_live and not tui_ready):
                    raise CapabilityUnavailableError(
                        "CLI 仍在启动或更新，输入内容未发送；请等待启动完成后重试",
                        code="herdr_agent_not_ready",
                    )
                submission_mode = (
                    "steer"
                    if pre_submit_status == "working"
                    else "turn"
                )
                # pane.send_input only guarantees that bytes reached the PTY. In
                # bracketed-paste CLIs (notably Claude), its bundled Enter can be
                # consumed while the pasted draft remains in the composer. The
                # native Agent surface owns that protocol detail and only returns
                # agent_prompted after the prompt has been submitted atomically.
                local_control = value.lstrip().startswith("/")
                completion_sensitive = bool(
                    backend == "codex"
                    and _CODEX_TRAILING_COMPLETION_TOKEN.search(value.rstrip())
                )
                prompt_value = value
                if completion_sensitive and not value[-1:].isspace():
                    # A trailing `$skill` or `/command` paste leaves Codex's
                    # native completion menu active. Herdr's single delayed
                    # Enter then accepts the completion instead of submitting
                    # the turn. Keep the space as a first-line compatibility
                    # guard, then verify the native composer below instead of
                    # treating a transient lifecycle edge as a durable receipt.
                    prompt_value += " "
                if backend in {"codex", "grok", "kimi", "opencode", "agy"}:
                    preserved_native_draft = await self._prepare_native_composer(runtime_pane_id, native, backend, pane)
                prompt_params = {
                    "target": native,
                    "text": prompt_value,
                }
                # Codex may keep Herdr's lifecycle at done/idle while its
                # current turn streams and a follow-up is queued natively.
                # agent_prompted acknowledges the atomic submission; waiting
                # for a lifecycle edge can instead return timeout after that
                # submission. Execution/completion still requires transcript
                # evidence. An absent acknowledgement is never success and
                # must not trigger an automatic prompt replay.
                if backend != "codex" and not local_control and submission_mode != "steer":
                    # Herdr 0.9.3 owns bracketed paste + delayed Enter and waits
                    # up to five seconds for a real lifecycle transition. A
                    # steer targets an already-working turn, so waiting for a
                    # new working edge times out after delivery. Keep
                    # the HTTP/socket deadline beyond that native window so the
                    # caller receives agent_prompt_stalled instead of a generic
                    # transport timeout. Slash commands such as /clear and
                    # /model can change the TUI without changing Agent status,
                    # so their atomic transport acknowledgement is sufficient.
                    prompt_params["wait"] = {
                        "until": ["working", "blocked"],
                        "timeout_ms": _AGENT_PROMPT_START_TIMEOUT_MS,
                    }
                committed_with_key = False
                prompt_stalled = False
                try:
                    result = await self.client.request(
                        "agent.prompt",
                        prompt_params,
                        timeout_ms=_AGENT_PROMPT_REQUEST_TIMEOUT_MS,
                    )
                except HerdrApiError as exc:
                    if (
                        backend != "codex"
                        or local_control
                        or exc.code != "herdr_agent_prompt_stalled"
                    ):
                        raise
                    prompt_stalled = True
                    agent, committed_with_key = (
                        await self._confirm_codex_prompt_committed(
                            native,
                            prompt_value,
                            settle_transient_status=False,
                        )
                    )
                else:
                    agent = result.get("agent")
                    if (
                        result.get("type") != "agent_prompted"
                        or not isinstance(agent, dict)
                        or str(agent.get("pane_id") or "") != native
                    ):
                        raise RuntimeUnavailableError(
                            "Herdr Runtime unavailable: Agent prompt was not acknowledged",
                            code="herdr_agent_prompt_unacknowledged",
                        )
                    if completion_sensitive and not local_control:
                        agent, committed_with_key = (
                            await self._confirm_codex_prompt_committed(
                                native,
                                prompt_value,
                                settle_transient_status=True,
                            )
                        )
                    elif backend == "agy" and local_control:
                        committed_with_key = await self._confirm_agy_slash_committed(
                            native,
                            prompt_value,
                        )
                if committed_with_key:
                    transport = "agent.prompt+agent.send_keys"
                elif prompt_stalled:
                    transport = "agent.prompt+verified"
                else:
                    transport = "agent.prompt"
                agent_status = str(agent.get("agent_status") or "")
                revision = int(agent.get("revision") or 0)
                if local_control:
                    submission_mode = "control"
            else:
                # Shell panes have no Agent lifecycle. Keep text and Enter in one
                # protocol request so a transport error cannot half-submit twice.
                await self.client.request("pane.send_input", {
                    "pane_id": native,
                    "text": value,
                    "keys": ["enter"],
                })
                transport = "pane.send_input"
                submission_mode = "terminal"
        else:
            await self.client.request("pane.send_text", {"pane_id": native, "text": value})
        return {
            "id": runtime_pane_id,
            "preserved_native_draft": preserved_native_draft,
            "server_sent_at": server_sent_at,
            "accepted": True,
            "submit": bool(submit),
            "transport": transport,
            "agent_status": agent_status,
            "pre_submit_status": pre_submit_status,
            "submission_mode": submission_mode,
            "revision": revision,
        }

    async def send_keys(self, runtime_pane_id: str, keys: Sequence[str]) -> dict:
        await self._ensure_compatible()
        native = self._native_id(runtime_pane_id)
        try:
            normalized = [KEY_MAP[str(key)] for key in keys]
        except KeyError as exc:
            raise ValueError("key is not allowlisted for Herdr") from exc
        if not normalized:
            raise ValueError("at least one key is required")
        await self.client.request("pane.send_keys", {"pane_id": native, "keys": normalized})
        return {"id": runtime_pane_id, "accepted": True, "keys": normalized}

    async def interrupt(self, runtime_pane_id: str) -> dict:
        return await self.send_keys(runtime_pane_id, ("C-c",))

    async def scroll(self, runtime_pane_id: str, direction: str, amount: int) -> dict:
        raise CapabilityUnavailableError(
            "Pinned Herdr has scroll observation but no socket scroll-control method"
        )

    async def create_workspace(self, cwd: str, label: str) -> dict:
        await self._ensure_compatible()
        path = self._allowed_path(cwd)
        result = await self.client.request("workspace.create", {
            "cwd": str(path), "label": str(label)[:80], "focus": False,
            "env": self._spawn_env(),
        })
        workspace = result.get("workspace")
        if result.get("type") != "workspace_created" or not isinstance(workspace, dict):
            raise RuntimeUnavailableError("Herdr Runtime unavailable: workspace create failed", code="herdr_create_failed")
        return {
            "id": str(workspace.get("workspace_id")),
            "runtime": "herdr",
            "runtime_session": self.session_name,
            "cwd": str(path),
            "root_pane_id": self.mapper.pane_id(str((result.get("root_pane") or {}).get("pane_id") or "")),
        }

    async def focus_workspace(self, workspace_id: str) -> dict:
        """Focus one exact native Workspace without terminal mouse emulation."""
        await self._ensure_compatible()
        clean_workspace_id = self._workspace_id(workspace_id)
        result = await self.client.request(
            "workspace.focus",
            {"workspace_id": clean_workspace_id},
        )
        workspace = result.get("workspace")
        if result.get("type") != "workspace_info" or not isinstance(workspace, dict):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid workspace focus response",
                code="herdr_invalid_workspace_focus",
            )
        return result

    async def focus_tab(self, tab_id: str) -> dict:
        """Focus one exact native tab; Herdr also focuses its owning Workspace."""
        await self._ensure_compatible()
        clean_tab_id = str(tab_id or "").strip()
        if not clean_tab_id or len(clean_tab_id) > 128 or "\x00" in clean_tab_id:
            raise ValueError("invalid tab id")
        result = await self.client.request("tab.focus", {"tab_id": clean_tab_id})
        tab = result.get("tab")
        if result.get("type") != "tab_info" or not isinstance(tab, dict):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid tab focus response",
                code="herdr_invalid_tab_focus",
            )
        return result

    async def list_worktrees(self, workspace_id: str) -> dict:
        clean_workspace_id = self._workspace_id(workspace_id)
        source, worktrees = await self._native_worktree_list(clean_workspace_id)
        return {
            "type": "worktree_list",
            "runtime": "herdr",
            "runtime_session": self.session_name,
            "source": source,
            "worktrees": worktrees,
        }

    async def move_workspace_block(
        self,
        workspace_ids: Sequence[str],
        before_workspace_id: str | None,
    ) -> dict:
        """Move one native workspace/worktree block and return authoritative order."""
        await self._ensure_compatible()
        clean_ids = [self._workspace_id(value) for value in workspace_ids]
        if not clean_ids or len(clean_ids) > 256 or len(set(clean_ids)) != len(clean_ids):
            raise ValueError("workspace_ids must contain 1 to 256 unique ids")
        before = None
        if before_workspace_id is not None:
            before = self._workspace_id(before_workspace_id)
            if before in clean_ids:
                raise ValueError("before_workspace_id must be outside the moved block")
        params: dict[str, object] = {"workspace_ids": clean_ids}
        if before is not None:
            params["before_workspace_id"] = before
        result = await self.client.request("workspace.move_block", params)
        workspaces = result.get("workspaces")
        if result.get("type") != "workspace_list" or not isinstance(workspaces, list):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid workspace order response",
                code="herdr_invalid_workspace_order",
            )
        authoritative_ids = [
            str(item.get("workspace_id") or "")
            for item in workspaces
            if isinstance(item, dict) and item.get("workspace_id")
        ]
        if len(authoritative_ids) != len(workspaces) or len(set(authoritative_ids)) != len(authoritative_ids):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid workspace order response",
                code="herdr_invalid_workspace_order",
            )
        return {
            "type": "workspace_reordered",
            "workspace_ids": authoritative_ids,
            "workspaces": workspaces,
        }

    async def create_worktree(
        self,
        workspace_id: str,
        branch: str,
        base: str,
        path: str,
        label: str,
    ) -> dict:
        clean_workspace_id = self._workspace_id(workspace_id)
        clean_branch = self._git_branch(branch)
        clean_base = self._git_base(base)
        clean_path = self._worktree_path(path, must_exist=False)
        clean_label = self._label(label)
        source, _worktrees = await self._native_worktree_list(clean_workspace_id)
        try:
            result = await self.client.request("worktree.create", {
                "workspace_id": source["native_source_workspace_id"],
                "branch": clean_branch,
                "base": clean_base,
                "path": str(clean_path),
                "label": clean_label,
                "focus": False,
            })
        except RuntimeUnavailableError as exc:
            if self._mutation_outcome_unknown(exc):
                raise RuntimeUnavailableError(
                    "Network Error: Herdr worktree creation outcome is unknown",
                    code="herdr_worktree_create_outcome_unknown",
                ) from exc
            raise
        workspace = result.get("workspace")
        worktree = result.get("worktree")
        if (
            result.get("type") != "worktree_created"
            or not isinstance(workspace, dict)
            or not str(workspace.get("workspace_id") or "").strip()
            or not isinstance(worktree, dict)
            or Path(str(worktree.get("path") or "")).expanduser().resolve() != clean_path
        ):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid worktree create response",
                code="herdr_invalid_worktree_create",
            )
        self._worktree_branches.invalidate()
        return {
            **result,
            "runtime": "herdr",
            "runtime_session": self.session_name,
        }

    async def open_worktree(self, workspace_id: str, path: str, label: str) -> dict:
        clean_workspace_id = self._workspace_id(workspace_id)
        raw_path = str(path or "").strip()
        requested_path = Path(raw_path).expanduser()
        if not raw_path or not requested_path.is_absolute() or "\x00" in raw_path:
            raise ValueError("worktree path must be absolute")
        clean_path = requested_path.resolve()
        clean_label = self._label(label)
        _source, worktrees = await self._native_worktree_list(clean_workspace_id)
        worktree = next(
            (
                item for item in worktrees
                if Path(str(item.get("path") or "")).expanduser().resolve() == clean_path
            ),
            None,
        )
        if not worktree:
            raise ResourceNotFoundError("worktree is not registered for this repository")
        open_workspace_id = str(worktree.get("open_workspace_id") or "").strip()
        if open_workspace_id:
            return {
                "type": "worktree_opened",
                "runtime": "herdr",
                "runtime_session": self.session_name,
                "already_open": True,
                "workspace": {
                    "workspace_id": open_workspace_id,
                    "label": str(worktree.get("label") or clean_label),
                },
                "worktree": worktree,
            }
        clean_path = self._worktree_path(str(clean_path), must_exist=True)
        if not worktree.get("can_open") or not worktree.get("is_linked_worktree"):
            raise CapabilityUnavailableError("selected checkout cannot be opened as a worktree")
        try:
            result = await self.client.request("worktree.open", {
                "workspace_id": _source["native_source_workspace_id"],
                "path": str(clean_path),
                "label": clean_label,
                "focus": False,
            })
        except RuntimeUnavailableError as exc:
            if self._mutation_outcome_unknown(exc):
                raise RuntimeUnavailableError(
                    "Network Error: Herdr worktree open outcome is unknown",
                    code="herdr_worktree_open_outcome_unknown",
                ) from exc
            raise
        opened_workspace = result.get("workspace")
        opened_worktree = result.get("worktree")
        if (
            result.get("type") != "worktree_opened"
            or not isinstance(opened_workspace, dict)
            or not str(opened_workspace.get("workspace_id") or "").strip()
            or not isinstance(opened_worktree, dict)
            or Path(str(opened_worktree.get("path") or "")).expanduser().resolve() != clean_path
        ):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid worktree open response",
                code="herdr_invalid_worktree_open",
            )
        self._worktree_branches.invalidate()
        return {
            **result,
            "runtime": "herdr",
            "runtime_session": self.session_name,
        }

    @staticmethod
    def _detect_backend(command_head: str) -> str:
        name = Path(str(command_head or "")).name.lower().removesuffix(".exe")
        if name in {"claude", "claude-s", "safe-claude"} or name.startswith("claude"):
            return "claude"
        if name in {"codex", "codex-s"} or name.startswith("codex"):
            return "codex"
        if name in {"grok", "grok-s"} or name.startswith("grok"):
            return "grok"
        if name in {"cursor-agent", "cursor"} or name.startswith("cursor"):
            return "cursor"
        if name in {"kimi", "kimi-code"} or name.startswith("kimi"):
            return "kimi"
        if name == "opencode":
            return "opencode"
        if name in {"agy", "agy-s", "antigravity", "antigravity-cli", "gemini"} or name.startswith("agy"):
            return "agy"
        return name or "agent"

    @staticmethod
    def _native_agent_args(backend: str, argv: Sequence[str]) -> list[str]:
        """Translate legacy web launcher syntax to Herdr's native Agent args."""
        args = [str(value) for value in argv[1:]]
        launcher = Path(str(argv[0] or "")).name.lower().removesuffix(".exe")
        if backend == "codex" and launcher == "codex-s":
            if args[:1] in (["-r"], ["--resume"]):
                args[0] = "resume"
            return args
        if backend == "claude" and launcher in {"claude-s", "safe-claude"}:
            if args == ["-n"]:
                return []
            if args[:1] == ["-r"]:
                args[0] = "--resume"
            return args
        if backend == "agy" and launcher == "agy-s":
            if args[:1] == ["-r"]:
                args[0] = "--resume"
            return args
        return args

    @staticmethod
    def _native_agent_name(backend: str, pane_id: str) -> str:
        raw = re.sub(r"[^a-z0-9_-]+", "_", f"web_{backend}_{pane_id}".lower())
        raw = raw.strip("_-") or "web_agent"
        if not raw[0].isalpha():
            raw = f"a_{raw}"
        return raw[:32]

    async def _single_pane_tab(self, tab_id: str, workspace_id: str) -> dict:
        result = await self.client.request("tab.get", {"tab_id": tab_id})
        tab = result.get("tab")
        if result.get("type") != "tab_info" or not isinstance(tab, dict):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid tab response",
                code="herdr_invalid_tab",
            )
        if (
            str(tab.get("tab_id") or "") != tab_id
            or str(tab.get("workspace_id") or "") != workspace_id
            or int(tab.get("pane_count") or 0) != 1
        ):
            raise RuntimeUnavailableError(
                "Herdr rejected one-Agent-one-tab topology",
                code="herdr_invalid_agent_topology",
            )
        return tab

    async def _surface_pane(
        self,
        pane_id: str,
        tab_id: str,
        workspace_id: str,
        *,
        expected_cwd: Path | None = None,
    ) -> dict:
        result = await self.client.request("pane.get", {"pane_id": pane_id})
        pane = result.get("pane")
        if result.get("type") != "pane_info" or not isinstance(pane, dict):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid pane response",
                code="herdr_invalid_pane",
            )
        if (
            str(pane.get("pane_id") or "") != pane_id
            or str(pane.get("tab_id") or "") != tab_id
            or str(pane.get("workspace_id") or "") != workspace_id
        ):
            raise RuntimeUnavailableError(
                "Herdr moved the Agent root pane unexpectedly",
                code="herdr_invalid_agent_topology",
            )
        if expected_cwd is not None:
            reported_cwd = str(pane.get("foreground_cwd") or pane.get("cwd") or "").strip()
            if reported_cwd and Path(reported_cwd).expanduser().resolve() != expected_cwd:
                raise RuntimeUnavailableError(
                    "Herdr Agent root pane opened in the wrong directory",
                    code="herdr_invalid_agent_cwd",
                )
        return pane

    async def _rollback_agent_surface(
        self,
        *,
        workspace_id: str,
        tab_id: str,
        created_workspace: bool,
    ) -> Exception | None:
        try:
            if created_workspace:
                await self.client.request("workspace.close", {"workspace_id": workspace_id})
            else:
                await self.client.request("tab.close", {"tab_id": tab_id})
        except Exception as exc:  # noqa: BLE001 — preserve the creation error below
            if str(getattr(exc, "code", "") or "").endswith("_not_found"):
                return None
            return exc
        return None

    @staticmethod
    def _mutation_outcome_unknown(exc: Exception) -> bool:
        return str(getattr(exc, "code", "") or "") in {
            "herdr_request_timeout",
            "herdr_request_failed",
            "herdr_socket_disconnected",
        }

    async def create_pane(
        self,
        workspace_id: str | None,
        command: str,
        cwd: str,
        *,
        label: str = "",
    ) -> RuntimePane:
        """Create an Agent surface atomically without ever splitting a tab.

        An existing workspace gets a new tab and its root pane. With no
        workspace id, workspace.create's initial tab/root pane is reused. The
        CLI is then started inside that exact pane, so one Agent always maps to
        one Herdr tab containing one pane.
        """
        await self._ensure_compatible()
        path = self._allowed_path(cwd)
        argv = shlex.split(str(command))
        if not argv or any(len(value) > 4096 or "\x00" in value for value in argv):
            raise ValueError("invalid agent command")
        backend = self._detect_backend(argv[0])
        if backend not in {"codex", "claude", "cursor", "grok", "kimi", "opencode", "agy"}:
            raise ValueError("unsupported agent command")
        if backend == "agy":
            from agent_backends.agy import ensure_trusted_workspace
            await asyncio.to_thread(ensure_trusted_workspace, str(path))
        native_args = self._native_agent_args(backend, argv)
        if len(native_args) > 64:
            raise ValueError("invalid agent command")
        if len(" ".join(native_args).encode()) > 64 * 1024:
            raise ValueError("invalid agent command")
        spawn_env = self._spawn_env(backend)

        clean_workspace_id = str(workspace_id or "").strip()
        if (
            (workspace_id is not None and not clean_workspace_id)
            or len(clean_workspace_id) > 128
            or "\x00" in clean_workspace_id
        ):
            raise ValueError("invalid workspace id")
        clean_label = self._label(label) if str(label or "").strip() else backend[:80]
        created_workspace = not clean_workspace_id
        native_workspace_id = clean_workspace_id
        native_tab_id = ""
        native_pane_id = ""

        try:
            if created_workspace:
                result = await self.client.request("workspace.create", {
                    "cwd": str(path), "label": clean_label, "focus": False,
                    "env": spawn_env,
                })
                workspace = result.get("workspace")
                if isinstance(workspace, dict):
                    native_workspace_id = str(workspace.get("workspace_id") or "").strip()
            else:
                result = await self.client.request("tab.create", {
                    "workspace_id": native_workspace_id,
                    "cwd": str(path),
                    "label": clean_label,
                    "focus": False,
                    "env": spawn_env,
                })
        except RuntimeUnavailableError as exc:
            if self._mutation_outcome_unknown(exc):
                raise RuntimeUnavailableError(
                    "Network Error: Herdr Agent surface creation outcome is unknown",
                    code="herdr_create_outcome_unknown",
                ) from exc
            raise

        tab = result.get("tab")
        root_pane = result.get("root_pane")
        if isinstance(tab, dict):
            native_tab_id = str(tab.get("tab_id") or "").strip()
        if isinstance(root_pane, dict):
            native_pane_id = str(root_pane.get("pane_id") or "").strip()

        try:
            expected_type = "workspace_created" if created_workspace else "tab_created"
            if (
                result.get("type") != expected_type
                or not native_workspace_id
                or not native_tab_id
                or not native_pane_id
                or not isinstance(tab, dict)
                or not isinstance(root_pane, dict)
                or str(tab.get("workspace_id") or "") != native_workspace_id
                or str(root_pane.get("workspace_id") or "") != native_workspace_id
                or str(root_pane.get("tab_id") or "") != native_tab_id
            ):
                raise RuntimeUnavailableError(
                    "Herdr Runtime unavailable: invalid Agent surface",
                    code="herdr_create_failed",
                )

            if created_workspace:
                await self.client.request("tab.rename", {
                    "tab_id": native_tab_id,
                    "label": clean_label,
                })
            await self._single_pane_tab(native_tab_id, native_workspace_id)
            await self._surface_pane(
                native_pane_id,
                native_tab_id,
                native_workspace_id,
                expected_cwd=path,
            )
            agent_name = self._native_agent_name(backend, native_pane_id)
            try:
                started = await self.client.request(
                    "agent.start",
                    {
                        "name": agent_name,
                        "kind": backend,
                        "pane_id": native_pane_id,
                        "args": native_args,
                        "timeout_ms": _AGENT_START_TIMEOUT_MS,
                    },
                    timeout_ms=_AGENT_START_REQUEST_TIMEOUT_MS,
                )
            except RuntimeUnavailableError as exc:
                if self._mutation_outcome_unknown(exc):
                    raise RuntimeUnavailableError(
                        "Network Error: Herdr Agent start outcome is unknown",
                        code="herdr_agent_start_outcome_unknown",
                    ) from exc
                raise
            started_agent = started.get("agent")
            if (
                started.get("type") != "agent_started"
                or not isinstance(started_agent, dict)
                or str(started_agent.get("pane_id") or "") != native_pane_id
            ):
                raise RuntimeUnavailableError(
                    "Herdr Runtime unavailable: invalid Agent start response",
                    code="herdr_invalid_agent_start",
                )
            await self._single_pane_tab(native_tab_id, native_workspace_id)

            self._tab_label_cache[native_tab_id] = clean_label
            for attempt in range(8):
                pane = await self._surface_pane(native_pane_id, native_tab_id, native_workspace_id)
                row = dict(pane, tab_label=clean_label)
                mapped = self.mapper.pane(row)
                if mapped.backend == backend:
                    return mapped
                if attempt < 7:
                    await asyncio.sleep(0.08 * (attempt + 1))
            raise RuntimeUnavailableError(
                f"Herdr did not detect the {backend} CLI in its new Agent tab",
                code="herdr_agent_not_detected",
            )
        except (Exception, asyncio.CancelledError) as exc:
            rollback_error: Exception | None = None
            outcome_unknown = str(getattr(exc, "code", "") or "") in {
                "herdr_agent_start_outcome_unknown",
            }
            if not outcome_unknown and native_workspace_id and (created_workspace or native_tab_id):
                rollback = self._rollback_agent_surface(
                    workspace_id=native_workspace_id,
                    tab_id=native_tab_id,
                    created_workspace=created_workspace,
                )
                rollback_error = (
                    await asyncio.shield(rollback)
                    if isinstance(exc, asyncio.CancelledError)
                    else await rollback
                )
            if isinstance(exc, asyncio.CancelledError):
                raise
            if rollback_error is not None:
                raise RuntimeUnavailableError(
                    "Herdr Agent creation failed and automatic rollback is unconfirmed",
                    code="herdr_create_rollback_unconfirmed",
                ) from exc
            raise

    @staticmethod
    def _label(value: str) -> str:
        label = str(value or "").strip()
        if not label or len(label) > 80 or any(ord(char) < 32 or ord(char) == 127 for char in label):
            raise ValueError("label must be 1-80 printable characters")
        return label

    async def rename_pane(self, runtime_pane_id: str, label: str) -> dict:
        await self._ensure_compatible()
        native = self._native_id(runtime_pane_id)
        clean_label = self._label(label)
        result = await self.client.request("pane.get", {"pane_id": native})
        pane = result.get("pane")
        if result.get("type") != "pane_info" or not isinstance(pane, dict):
            raise ResourceNotFoundError("Herdr pane not found")
        tab_id = str(pane.get("tab_id") or "").strip()
        if not tab_id:
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: pane has no owning tab",
                code="herdr_invalid_pane",
            )
        await self.client.request("tab.rename", {"tab_id": tab_id, "label": clean_label})
        self._tab_label_cache[tab_id] = clean_label
        return {"id": runtime_pane_id, "label": clean_label, "renamed": True}

    async def rename_workspace(self, workspace_id: str, label: str) -> dict:
        await self._ensure_compatible()
        clean_workspace_id = str(workspace_id or "").strip()
        if not clean_workspace_id or len(clean_workspace_id) > 128 or "\x00" in clean_workspace_id:
            raise ValueError("invalid workspace id")
        clean_label = self._label(label)
        await self.client.request("workspace.rename", {
            "workspace_id": clean_workspace_id,
            "label": clean_label,
        })
        return {"id": clean_workspace_id, "label": clean_label, "renamed": True}

    async def close_pane(self, runtime_pane_id: str) -> dict:
        await self._ensure_compatible()
        native = self._native_id(runtime_pane_id)
        await self.client.request("pane.close", {"pane_id": native})
        return {"id": runtime_pane_id, "closed": True}

    async def close_workspace(self, workspace_id: str) -> dict:
        await self._ensure_compatible()
        await self.client.request("workspace.close", {"workspace_id": str(workspace_id)})
        return {"id": str(workspace_id), "closed": True}

    async def _authoritative_agent_status_event(self, event: RuntimeEvent) -> RuntimeEvent:
        """Replace an edge-triggered status with the pane's current AgentInfo.

        Herdr status events do not carry ``state_change_seq``. A working event
        can therefore arrive after the Agent has already completed, and a Web
        client cannot distinguish it from a new turn. Resolve the exact pane at
        publish time so subscribers receive the current lifecycle state and its
        monotonic sequence instead of an obsolete edge.
        """
        if event.event_type != "agent.status_changed":
            return event
        try:
            native = self._native_id(event.resource_id)
            result = await self.client.request("agent.get", {"target": native})
        except (RuntimeUnavailableError, ResourceNotFoundError, ValueError):
            return event
        agent = result.get("agent")
        if (
            result.get("type") != "agent_info"
            or not isinstance(agent, dict)
            or str(agent.get("pane_id") or "") != native
        ):
            return event
        status = str(agent.get("agent_status") or "").strip().lower()
        if not status:
            return event
        return replace(event, payload={
            **event.payload,
            "agent_status": status,
            "state_change_seq": int(agent.get("state_change_seq") or 0),
            "completion_seq": int(agent.get("completion_seq") or 0),
            "agent": agent,
            "status_source": "herdr_agent_get",
        })

    async def subscribe(self, event_types: Sequence[str] | None = None) -> AsyncIterator[RuntimeEvent]:
        selected = frozenset(str(value) for value in (event_types or ()))
        async for envelope in self.client.event_stream():
            native_event = str(envelope.get("event") or "")
            if native_event.startswith(("workspace.", "worktree.")):
                self._worktree_branches.invalidate()
            if envelope.get("event") == "runtime.snapshot":
                connected = RuntimeEvent(
                    event_type="runtime.connected",
                    runtime="herdr",
                    runtime_session=self.session_name,
                    resource_id=f"herdr:{self.session_name}:registry",
                    revision=self.mapper._revision + 1,
                    payload={"snapshot_required": True},
                )
                invalidated = self.mapper.event(envelope)
                for event in (connected, invalidated):
                    if event and (not selected or event.event_type in selected):
                        yield event
                continue
            event = self.mapper.event(envelope)
            if event and event.event_type == "agent.status_changed":
                event = await self._authoritative_agent_status_event(event)
            if event and (not selected or event.event_type in selected):
                yield event


__all__ = ["HerdrRuntime", "KEY_MAP"]
