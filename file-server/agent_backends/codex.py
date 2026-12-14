"""Codex-specific identity and command projection; never calls a Runtime directly."""

from __future__ import annotations

import hashlib
import json
import mmap
import re
import subprocess
from .codex_history import CodexHistory
from .quota_identity import codex_quota_account

from collections import OrderedDict
from collections.abc import Callable, Sequence
from pathlib import Path
from threading import Lock
from time import monotonic

from runtime.models import RuntimePane, RuntimeStatus

from .base import SessionRef, normalized_status, page_transcript_messages, strip_user_noise, trunc_text
from .codex_screen_binding import CodexScreenSessionBinder
from .process_rollouts import resolve_process_started_at, rollout_birth_candidates


_PROJECTION_CACHE_FILES = 4
_PROJECTION_CACHE_BYTES = 32 * 1024 * 1024
_SESSION_PATH_CACHE_FILES = 256
_PROCESS_PATH_CACHE_FILES = 32
_PROCESS_PATH_CACHE_TTL_SECONDS = 30.0
_PROCESS_PATH_NEGATIVE_CACHE_TTL_SECONDS = 1.0
_REWIND_CACHE_FILES = 8
_REWIND_POINT_LIMIT = 125
_REWIND_MAX_NATIVE_FROM_END = 124
_THREAD_SETTINGS_CACHE_FILES = 16
_THREAD_SETTINGS_APPEND_OVERLAP = 64 * 1024
_THREAD_SETTINGS_APPEND_RESCAN_BYTES = 4 * 1024 * 1024
_THREAD_SETTINGS_MARKERS = (
    b'"type":"thread_settings_applied"',
    b'"type": "thread_settings_applied"',
)
def _content_parts_to_text(content: object) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                t = item.strip()
            elif isinstance(item, dict):
                t = str(item.get("text") or item.get("content") or "").strip()
            else:
                t = str(item).strip()
            if t:
                parts.append(t)
        return "\n".join(parts).strip()
    if isinstance(content, dict):
        return str(content.get("text") or content.get("content") or "").strip()
    return str(content).strip()


def _tool_subject(name: str, raw_input: object) -> str:
    """Build a short activity subject for Codex tool calls."""
    tool = (name or "tool").strip() or "tool"
    text = ""
    if isinstance(raw_input, str):
        text = raw_input.strip()
        # JS-ish exec: cmd: "..."
        m = re.search(r'cmd\s*:\s*["\']([^"\']+)', text)
        if m:
            text = m.group(1)
        else:
            # first non-empty line
            for line in text.splitlines():
                line = line.strip()
                if line and not line.startswith("const ") and not line.startswith("{"):
                    text = line
                    break
    elif isinstance(raw_input, dict):
        for key in ("cmd", "command", "path", "file_path", "target_file", "query", "pattern", "url"):
            if raw_input.get(key):
                text = str(raw_input[key]).strip()
                break
        if not text:
            text = json.dumps(raw_input, ensure_ascii=False)[:120]
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > 96:
        text = text[:95] + "…"
    if tool in {"exec", "shell", "Bash", "run_terminal_command"} and text:
        return f"Run {text}"
    if tool in {"read_file", "Read", "read"} and text:
        return f"Read {text}"
    if tool in {"search_replace", "Edit", "apply_patch", "edit"} and text:
        return f"Edit {text}"
    if tool in {"web_search", "web_search_call", "web__run"} and text:
        return f"Search {text}"
    if text:
        return f"{tool} {text}".strip()
    return tool


# User-visible Codex system messages (terminal red banner equivalents).
from agent_backends.codex_outcomes import terminal_error, latest_terminal_error

_CODEX_ABORT_TEXT = (
    "对话已停止，请继续输入指示。"
)
_CODEX_EVENT_SYSTEM = {
    "turn_aborted": {
        "severity": "info",
        "code": "interrupted",
        "family": "interrupted",
        "text": _CODEX_ABORT_TEXT,
    },
    "context_compacted": {
        "severity": "warning",
        "code": "compacted",
        "family": "compacted",
        "text": "上下文已压缩（compacted）",
    },
    "thread_rolled_back": {
        "severity": "warning",
        "code": "rewound",
        "family": "rewound",
        "text": "会话已回退（thread rolled back）",
    },
    "error": {
        "severity": "error",
        "code": "error",
        "family": "error",
        "text": "Codex 报错",
    },
    "stream_error": {
        "severity": "error",
        "code": "error",
        "family": "error",
        "text": "Codex 流式输出出错",
    },
}
_CODEX_MODEL_CAPACITY_RE = re.compile(
    r"\bselected model is at capacity\b(?:[.!]\s*please try a different model[.!]?)?",
    re.IGNORECASE,
)


def _infer_codex_state(event_types: list[str], last_tool_open: bool) -> str:
    """Infer idle|working|tools|streaming from recent event_msg types."""
    # Terminal interrupt / abort always wins over an open tool row that never closed.
    for et in reversed(event_types):
        if et in {"turn_aborted", "task_complete", "error", "stream_error"}:
            return "idle"
        if et in {"task_started", "user_message"}:
            break
        if et in {
            "exec_command_begin",
            "patch_apply_begin",
            "web_search_begin",
            "mcp_tool_call_begin",
            "agent_message",
            "agent_reasoning",
        }:
            break
    if last_tool_open:
        return "tools"
    for et in reversed(event_types):
        if et in {"turn_aborted", "task_complete", "error", "stream_error"}:
            return "idle"
        if et in {"task_started", "user_message"}:
            return "thinking"
        if et in {
            "exec_command_begin",
            "patch_apply_begin",
            "web_search_begin",
            "mcp_tool_call_begin",
            "exec_command_end",
            "patch_apply_end",
            "web_search_end",
            "mcp_tool_call_end",
        }:
            return "tools"
        if et == "agent_message":
            return "streaming"
        if et == "agent_reasoning":
            return "thinking"
    return "unknown"


def _codex_system_event_from_payload(
    *,
    payload_type: str,
    payload: dict,
    rid: str,
    ts,
) -> dict | None:
    """Map Codex event_msg / developer abort rows into system_event messages."""
    from agent_backends.system_events import build_system_event

    failure = terminal_error(payload)
    meta = ({"severity": "error", "code": failure["code"], "family": failure["code"], "text": failure["text"]}
            if failure else _CODEX_EVENT_SYSTEM.get(payload_type))
    if not meta:
        return None
    reason = str((failure or {}).get("raw_text") or payload.get("reason") or payload.get("message") or "").strip()
    text = meta["text"]
    if payload_type == "turn_aborted" and reason and reason != "interrupted":
        text = f"对话已停止（{reason}），请继续输入指示。"
    elif not failure and payload_type in {"error", "stream_error"} and reason:
        text = reason
    elif payload_type == "context_compacted":
        detail = str(payload.get("message") or payload.get("summary") or "").strip()
        if detail:
            text = f"上下文已压缩：{detail}"
    turn_id = str(payload.get("turn_id") or rid or "")
    return build_system_event(
        backend="codex",
        severity=meta["severity"],
        code=meta["code"],
        text=text,
        raw_text=reason or text,
        ts=ts,
        source="rollout",
        turn_key=turn_id,
        identity=f"{payload_type}:{turn_id or rid}",
        raw_type=payload_type,
        event_family=meta["family"],
        event_discriminator=reason or payload_type,
        stable_slot=f"codex:{payload_type}:{turn_id or rid}",
    )


def _codex_system_event_from_tool_output(
    *,
    text: str,
    rid: str,
    ts,
) -> dict | None:
    """Promote whitelisted provider failures buried in nested Codex output."""
    from agent_backends.system_events import build_system_event

    match = _CODEX_MODEL_CAPACITY_RE.search(str(text or ""))
    if not match:
        return None
    raw_text = match.group(0).strip()
    return build_system_event(
        backend="codex",
        severity="error",
        code="model_capacity",
        text="当前模型繁忙，请切换其他模型后重试。",
        raw_text=raw_text,
        ts=ts,
        source="rollout",
        turn_key=rid,
        identity=f"model_capacity:{rid}",
        raw_type="function_call_output",
        event_family="model_capacity",
        event_discriminator="selected model is at capacity",
        stable_slot=f"codex:model_capacity:{rid}",
    )


class CodexBackend(CodexHistory):
    backend_id = "codex"

    def __init__(
        self,
        sessions_root: Path | None = None,
        archived_sessions_root: Path | None = None,
        process_rollout_resolver: Callable[[int], Sequence[Path]] | None = None,
        process_start_resolver: Callable[[int], float | None] | None = None,
    ) -> None:
        self.sessions_root = (sessions_root or Path("~/.codex/sessions")).expanduser().resolve()
        self.archived_sessions_root = (
            archived_sessions_root
            or self.sessions_root.parent / "archived_sessions"
        ).expanduser().resolve()
        self._projection_cache: OrderedDict[str, dict] = OrderedDict()
        self._rewind_snapshot_cache: OrderedDict[str, dict] = OrderedDict()
        self._rewind_snapshot_cache_lock = Lock()
        self._session_path_cache: OrderedDict[str, Path] = OrderedDict()
        self._session_path_cache_lock = Lock()
        self._process_rollout_resolver = process_rollout_resolver
        self._process_start_resolver = process_start_resolver
        self._process_path_cache: OrderedDict[
            tuple[int, int], tuple[float, Path | None]
        ] = OrderedDict()
        self._process_path_cache_lock = Lock()
        self._thread_settings_cache: OrderedDict[str, dict] = OrderedDict()
        self._thread_settings_cache_lock = Lock()
        self._screen_session_binder = CodexScreenSessionBinder(
            sessions_root=self.sessions_root,
            archived_sessions_root=self.archived_sessions_root,
            process_start_resolver=self._process_start_resolver,
            session_metadata=self._session_metadata,
            tail_lines=lambda path, limit: self._tail_snapshot(path, limit)["lines"],
        )

    def detect(self, pane: RuntimePane, process_evidence: Sequence[str] = ()) -> float:
        evidence = " ".join((pane.command, pane.backend, *process_evidence)).lower()
        return 1.0 if "codex" in evidence else 0.0

    def resolve_session(self, pane: RuntimePane) -> SessionRef | None:
        # New Codex rewinds keep the thread id and rotate the open rollout.
        # An id-only cache (or old screen binding) otherwise pins the parent
        # forever. Only exact process evidence may select that same-id revision.
        revision = self._resolve_process_path(pane) if pane.agent_process_id else None
        revision_meta = self._session_metadata(revision) if revision else {}
        same_thread_revision = (revision_meta.get("id") == pane.agent_session_value
                                and isinstance(revision_meta.get("history_base"), dict))
        path = revision if same_thread_revision else self._screen_session_binder.bound_path(pane) or self._resolve_path(pane)
        if path is None:
            return None
        session_id, cwd = self._metadata(path)
        return SessionRef(
            backend=self.backend_id,
            session_id=session_id or path.stem,
            session_dir=str(path.parent),
            cwd=cwd or pane.cwd,
            chat_history=str(path),
        )

    def resolve_session_from_screen(
        self,
        pane: RuntimePane,
        screen_text: str,
    ) -> SessionRef | None:
        """Bind a switched Codex TUI thread to the rollout visible in its pane.

        Herdr's reported session ID can remain the command-line ``resume`` ID
        after Codex switches to another thread. The terminal screen is the only
        pane-scoped evidence that distinguishes same-cwd concurrent rollouts.
        Accept one strong visible-text match. If the screen is only live TUI
        chrome (tool output / spinner) and does not uniquely identify another
        rollout, keep the current Herdr bind instead of failing closed to an
        empty pending transcript.
        """
        current = self.resolve_session(pane)
        if current and pane.agent_process_id:
            meta = self._session_metadata(Path(current.chat_history))
            if (meta.get("id") == pane.agent_session_value and isinstance(meta.get("history_base"), dict)
                    and self._resolve_process_path(pane) == Path(current.chat_history)):
                return current
        return self._screen_session_binder.resolve(
            pane,
            screen_text,
            current,
        )

    @staticmethod
    def _session_metadata(path: Path) -> dict:
        try:
            with path.open("r", encoding="utf-8", errors="replace") as handle:
                for _ in range(24):
                    line = handle.readline()
                    if not line:
                        break
                    record = json.loads(line)
                    payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
                    if record.get("type") == "session_meta" or payload.get("type") == "session_meta":
                        meta = payload.get("payload") if isinstance(payload.get("payload"), dict) else payload
                        return {
                            "id": str(meta.get("id") or ""),
                            "cwd": str(meta.get("cwd") or ""),
                            "forked_from_id": str(meta.get("forked_from_id") or ""),
                            "thread_source": str(meta.get("thread_source") or ""),
                            "history_mode": meta.get("history_mode"),
                            "history_base": meta.get("history_base"),
                        }
        except (OSError, json.JSONDecodeError):
            pass
        return {"id": "", "cwd": "", "forked_from_id": "", "thread_source": ""}

    @staticmethod
    def _metadata(path: Path) -> tuple[str, str]:
        meta = CodexBackend._session_metadata(path)
        return meta["id"], meta["cwd"]

    def _is_allowed_session_path(self, path: Path) -> bool:
        try:
            resolved = path.resolve()
            return resolved.is_relative_to(self.sessions_root) or resolved.is_relative_to(
                self.archived_sessions_root
            )
        except OSError:
            return False

    def _remember_session_path(self, session_id: str, path: Path) -> Path:
        with self._session_path_cache_lock:
            self._session_path_cache[session_id] = path
            self._session_path_cache.move_to_end(session_id)
            while len(self._session_path_cache) > _SESSION_PATH_CACHE_FILES:
                self._session_path_cache.popitem(last=False)
        return path

    def _archived_candidates(self, session_id: str) -> list[Path]:
        """Return cheap filename candidates without reading archived rollouts.

        Codex archive filenames end in the exact session UUID. Comparing names
        avoids decoding every archived JSONL (some are hundreds of megabytes);
        callers still verify ``session_meta.id`` before accepting a candidate.
        """
        try:
            suffix = f"-{session_id}.jsonl"
            return sorted(
                (
                    item
                    for item in self.archived_sessions_root.iterdir()
                    if item.is_file()
                    and item.name.startswith("rollout-")
                    and item.name.endswith(suffix)
                ),
                key=lambda item: item.stat().st_mtime_ns,
                reverse=True,
            )
        except OSError:
            return []

    def _active_candidates(self, session_id: str) -> list[Path]:
        """Return exact filename candidates without decoding every live rollout."""
        if not re.fullmatch(r"[A-Za-z0-9_-]+", session_id):
            return []
        try:
            return sorted(
                self.sessions_root.glob(f"*/*/*/rollout-*-{session_id}.jsonl"),
                key=lambda item: item.stat().st_mtime_ns,
                reverse=True,
            )
        except OSError:
            return []

    def _open_process_rollouts(self, pid: int) -> list[Path]:
        if self._process_rollout_resolver is not None:
            try:
                values = self._process_rollout_resolver(pid)
            except (OSError, ValueError):
                return []
            return [Path(value).expanduser() for value in values]
        try:
            result = subprocess.run(
                ["/usr/sbin/lsof", "-Fn", "-p", str(pid)],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=2,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            return []
        candidates: list[Path] = []
        seen: set[Path] = set()
        for line in result.stdout.splitlines():
            if not line.startswith("n"):
                continue
            value = line[1:].strip()
            if not value or value.endswith(" (deleted)"):
                continue
            path = Path(value).expanduser()
            if not path.name.startswith("rollout-") or path.suffix != ".jsonl":
                continue
            try:
                resolved = path.resolve()
            except OSError:
                continue
            if resolved in seen or not resolved.is_file() or not self._is_allowed_session_path(resolved):
                continue
            seen.add(resolved)
            candidates.append(resolved)
        return candidates

    def _resolve_process_path(self, pane: RuntimePane) -> Path | None:
        raw_pid = pane.agent_process_id
        if not raw_pid and pane.agent_session_kind == "process":
            raw_pid = pane.agent_session_value
        try:
            pid = int(raw_pid or 0)
        except (TypeError, ValueError):
            return None
        if pid <= 0:
            return None
        process_started_at = resolve_process_started_at(
            pid, self._process_start_resolver
        )
        process_identity = (
            pid,
            int(process_started_at * 1_000_000) if process_started_at is not None else 0,
        )
        now = monotonic()
        with self._process_path_cache_lock:
            cached = self._process_path_cache.get(process_identity)
            if cached is not None and cached[0] > now:
                cached_path = cached[1]
                if cached_path is None or (
                    cached_path.is_file() and self._is_allowed_session_path(cached_path)
                ):
                    self._process_path_cache.move_to_end(process_identity)
                    return cached_path
                self._process_path_cache.pop(process_identity, None)

        pane_cwd = Path(pane.cwd).expanduser().resolve()
        matches: list[Path] = []
        for candidate in self._open_process_rollouts(pid):
            try:
                resolved = candidate.resolve()
            except OSError:
                continue
            if not resolved.is_file() or not self._is_allowed_session_path(resolved):
                continue
            meta = self._session_metadata(resolved)
            thread_source = str(meta.get("thread_source") or "")
            if thread_source not in {"", "user"}:
                continue
            try:
                candidate_cwd = Path(meta.get("cwd") or "").expanduser().resolve()
            except OSError:
                continue
            if candidate_cwd != pane_cwd:
                continue
            matches.append(resolved)
        if not matches:
            for candidate in rollout_birth_candidates(
                self.sessions_root, process_started_at
            ):
                if not candidate.is_file() or not self._is_allowed_session_path(candidate):
                    continue
                meta = self._session_metadata(candidate)
                if not meta.get("id") or str(meta.get("thread_source") or "") != "user":
                    continue
                try:
                    candidate_cwd = Path(meta.get("cwd") or "").expanduser().resolve()
                except OSError:
                    continue
                if candidate_cwd != pane_cwd:
                    continue
                matches.append(candidate)
        selected = matches[0] if len(matches) == 1 else None
        if selected is not None and process_started_at is not None:
            cache_ttl = _PROCESS_PATH_CACHE_TTL_SECONDS
        elif selected is None:
            cache_ttl = _PROCESS_PATH_NEGATIVE_CACHE_TTL_SECONDS
        else:
            cache_ttl = 0.0
        with self._process_path_cache_lock:
            self._process_path_cache[process_identity] = (
                monotonic() + cache_ttl,
                selected,
            )
            self._process_path_cache.move_to_end(process_identity)
            while len(self._process_path_cache) > _PROCESS_PATH_CACHE_FILES:
                self._process_path_cache.popitem(last=False)
        return selected

    def _resolve_path(self, pane: RuntimePane) -> Path | None:
        if pane.agent_session_kind == "path" and pane.agent_session_value:
            candidate = Path(pane.agent_session_value).expanduser().resolve()
            if candidate.is_file() and self._is_allowed_session_path(candidate):
                return candidate
        session_id = pane.agent_session_value if pane.agent_session_kind == "id" else ""
        if not session_id:
            return self._resolve_process_path(pane)
        with self._session_path_cache_lock:
            cached = self._session_path_cache.get(session_id)
            if cached is not None:
                try:
                    if cached.is_file() and self._is_allowed_session_path(cached):
                        self._session_path_cache.move_to_end(session_id)
                        return cached
                except OSError:
                    pass
                self._session_path_cache.pop(session_id, None)
        for candidate in self._active_candidates(session_id):
            found_id, _ = self._metadata(candidate)
            if found_id == session_id and self._is_allowed_session_path(candidate):
                return self._remember_session_path(session_id, candidate)
        for candidate in self._archived_candidates(session_id):
            found_id, _ = self._metadata(candidate)
            if found_id == session_id and self._is_allowed_session_path(candidate):
                return self._remember_session_path(session_id, candidate)
        if pane.agent_process_id:
            return self._resolve_process_path(pane)

        # Compatibility path for legacy rollouts whose filename did not carry
        # the durable session id. Only use it when process-scoped evidence is
        # unavailable; scanning hundreds of large headers on every request is
        # both slow and less precise than the foreground-process boundary.
        candidates = sorted(
            self.sessions_root.glob("*/*/*/rollout-*.jsonl"),
            key=lambda item: item.stat().st_mtime_ns,
            reverse=True,
        )[:500]
        for candidate in candidates:
            found_id, _ = self._metadata(candidate)
            if found_id == session_id:
                return self._remember_session_path(session_id, candidate)
        return self._resolve_process_path(pane)

    @staticmethod
    def _file_signature(path: Path) -> tuple[int, int, int, int]:
        stat = path.stat()
        return (int(stat.st_dev), int(stat.st_ino), int(stat.st_size), int(stat.st_mtime_ns))

    @staticmethod
    def _state_from_tail(lines: list[str]) -> dict:
        tail_events: list[str] = []
        outcome_records = []
        for line in lines[-80:]:
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            outcome_records.append(rec)
            payload = rec.get("payload") if isinstance(rec.get("payload"), dict) else {}
            record_type = str(rec.get("type") or "")
            if record_type == "event_msg":
                event_type = str(payload.get("type") or "")
                if event_type:
                    tail_events.append(event_type)
                continue
            if record_type != "response_item":
                continue
            payload_type = str(payload.get("type") or "").lower()
            role = str(payload.get("role") or "").lower()
            if payload_type in {"reasoning"}:
                tail_events.append("agent_reasoning")
            elif payload_type in {"agent_message"} or (
                payload_type == "message" and role == "assistant"
            ):
                tail_events.append("agent_message")
            elif payload_type in {
                "function_call",
                "custom_tool_call",
                "mcp_tool_call",
            }:
                tail_events.append("mcp_tool_call_begin")
            elif payload_type in {
                "function_call_output",
                "custom_tool_call_output",
                "mcp_tool_call_output",
            }:
                # Tool output returns control to the model. Until a later
                # task_complete/abort/error row arrives, the turn is active.
                tail_events.append("mcp_tool_call_end")

        last_tool_open = False
        for line in reversed(lines[-40:]):
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            if rec.get("type") != "response_item":
                continue
            payload = rec.get("payload") if isinstance(rec.get("payload"), dict) else {}
            payload_type = str(payload.get("type") or "")
            if payload_type in {"function_call_output", "custom_tool_call_output"}:
                last_tool_open = False
                break
            if payload_type in {"function_call", "custom_tool_call"}:
                status = str(payload.get("status") or "").lower()
                last_tool_open = status in {"in_progress", "pending", "running", ""}
                break
            if payload_type == "message" and str(payload.get("role") or "") == "assistant":
                break

        failure = latest_terminal_error(outcome_records)
        if failure:
            return {"status": "blocked", "ui_status": "blocked", "busy": False, "error": failure}
        status = _infer_codex_state(tail_events, last_tool_open)
        if status in {"thinking", "streaming", "tools"}:
            ui_status = "working"
        elif status == "idle":
            ui_status = "idle"
        else:
            ui_status = status if status in {"working", "blocked", "done", "unknown"} else "unknown"
        return {
            "status": status,
            "ui_status": ui_status,
            "busy": status in {"thinking", "streaming", "tools", "working"},
        }

    @staticmethod
    def _token_count_from_tail(lines: list[str]) -> tuple[int | None, str, str]:
        context_used = None
        token_model = ""
        turn_model = ""
        reasoning_effort = ""
        # HUD projections read at most 800 tail records. Scan that bounded
        # window so a tool-heavy turn cannot hide its earlier turn_context.
        for line in reversed(lines[-800:]):
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(rec, dict):
                continue
            payload = rec.get("payload") if isinstance(rec.get("payload"), dict) else {}
            record_type = str(rec.get("type") or "")
            if record_type == "turn_context":
                if not turn_model:
                    turn_model = str(payload.get("model") or "").strip()
                if not reasoning_effort:
                    reasoning_effort = str(
                        payload.get("effort")
                        or payload.get("reasoning_effort")
                        or payload.get("model_reasoning_effort")
                        or ""
                    ).strip()
            elif (
                record_type == "event_msg"
                and context_used is None
                and str(payload.get("type") or "") == "token_count"
            ):
                info = payload.get("info") if isinstance(payload.get("info"), dict) else payload
                last_usage = info.get("last_token_usage") if isinstance(info.get("last_token_usage"), dict) else {}
                used = (
                    info.get("total_tokens")
                    or info.get("input_tokens")
                    or last_usage.get("input_tokens")
                    or last_usage.get("total_tokens")
                )
                try:
                    if used is not None:
                        context_used = int(used)
                except (TypeError, ValueError):
                    pass
                token_model = str(payload.get("model") or info.get("model") or "").strip()
            if context_used is not None and (turn_model or token_model) and reasoning_effort:
                break
        return context_used, turn_model or token_model, reasoning_effort

    @staticmethod
    def _thread_settings_from_lines(lines: list[str]) -> dict:
        """Return the newest live thread settings in a JSONL slice."""
        for line in reversed(lines):
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(rec, dict) or rec.get("type") != "event_msg":
                continue
            payload = rec.get("payload") if isinstance(rec.get("payload"), dict) else {}
            if str(payload.get("type") or "") != "thread_settings_applied":
                continue
            settings = (
                payload.get("thread_settings")
                if isinstance(payload.get("thread_settings"), dict)
                else {}
            )
            return {
                "found": True,
                "model": str(settings.get("model") or "").strip(),
                "reasoning_effort": str(
                    settings.get("reasoning_effort")
                    or settings.get("effort")
                    or ""
                ).strip(),
                "service_tier": str(settings.get("service_tier") or "").strip().lower(),
            }
        return {
            "found": False,
            "model": "",
            "reasoning_effort": "",
            "service_tier": "",
        }

    def _scan_latest_thread_settings(self, path: Path) -> dict:
        """Find the newest settings record with a C-level reverse mmap search."""
        if path.stat().st_size <= 0:
            return self._thread_settings_from_lines([])
        with path.open("rb") as handle:
            view = mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ)
            try:
                positions = [view.rfind(marker) for marker in _THREAD_SETTINGS_MARKERS]
                while max(positions, default=-1) >= 0:
                    marker_index = max(range(len(positions)), key=positions.__getitem__)
                    position = positions[marker_index]
                    line_start = view.rfind(b"\n", 0, position) + 1
                    line_end = view.find(b"\n", position)
                    if line_end < 0:
                        line_end = len(view)
                    settings = self._thread_settings_from_lines([
                        view[line_start:line_end].decode("utf-8", errors="replace")
                    ])
                    if settings["found"]:
                        return settings
                    positions[marker_index] = view.rfind(
                        _THREAD_SETTINGS_MARKERS[marker_index],
                        0,
                        position,
                    )
            finally:
                view.close()
        return self._thread_settings_from_lines([])

    def _latest_thread_settings(self, path: Path, seed_lines: list[str]) -> dict:
        """Project live model/tier without repeatedly parsing the full rollout."""
        signature = self._file_signature(path)
        key = str(path)
        seeded = self._thread_settings_from_lines(seed_lines)
        with self._thread_settings_cache_lock:
            cached = self._thread_settings_cache.get(key)
            if cached and cached.get("signature") == signature:
                self._thread_settings_cache.move_to_end(key)
                return dict(cached["settings"])

        if seeded["found"]:
            settings = seeded
        elif (
            cached
            and tuple(cached.get("signature") or ())[:2] == signature[:2]
            and int((cached.get("signature") or (0, 0, 0))[2]) <= signature[2]
        ):
            previous_size = int(cached["signature"][2])
            if signature[2] - previous_size > _THREAD_SETTINGS_APPEND_RESCAN_BYTES:
                settings = self._scan_latest_thread_settings(path)
            else:
                start = max(0, previous_size - _THREAD_SETTINGS_APPEND_OVERLAP)
                with path.open("rb") as handle:
                    handle.seek(start)
                    appended = handle.read(signature[2] - start)
                newer = self._thread_settings_from_lines(
                    appended.decode("utf-8", errors="replace").splitlines()
                )
                settings = newer if newer["found"] else dict(cached["settings"])
        else:
            settings = self._scan_latest_thread_settings(path)

        with self._thread_settings_cache_lock:
            self._thread_settings_cache[key] = {
                "signature": signature,
                "settings": dict(settings),
            }
            self._thread_settings_cache.move_to_end(key)
            while len(self._thread_settings_cache) > _THREAD_SETTINGS_CACHE_FILES:
                self._thread_settings_cache.popitem(last=False)
        return settings

    def _projection_cache_bytes(self) -> int:
        total = 0
        for entry in self._projection_cache.values():
            projections = entry.get("projections") if isinstance(entry, dict) else None
            if not isinstance(projections, dict):
                continue
            total += sum(int(item.get("tail_bytes_read") or 0) for item in projections.values())
        return total

    def _tail_snapshot(self, path: Path, max_lines: int) -> dict:
        wanted = max(1, int(max_lines or 1))
        cache_key = str(path)
        signature = self._file_signature(path)
        entry = self._projection_cache.get(cache_key)
        if entry is not None and entry.get("signature") != signature:
            self._projection_cache.pop(cache_key, None)
            entry = None
        if entry is not None:
            projections = entry.get("projections") or {}
            candidates = sorted(
                (int(line_limit), snapshot)
                for line_limit, snapshot in projections.items()
                if int(line_limit) >= wanted
            )
            if candidates:
                source_limit, source = candidates[0]
                self._projection_cache.move_to_end(cache_key)
                if source_limit == wanted:
                    return source
                source_lines = source.get("lines") or []
                return {
                    **source,
                    "line_limit": wanted,
                    "lines": source_lines[-wanted:],
                    "scanned_full": bool(source.get("scanned_full")) and len(source_lines) <= wanted,
                }

        lines, scanned_full, bytes_read, file_size = self._read_tail_lines(path, wanted)
        snapshot = {
            "line_limit": wanted,
            "lines": lines,
            "scanned_full": scanned_full,
            "tail_bytes_read": bytes_read,
            "file_size": file_size,
            "state": self._state_from_tail(lines),
        }
        context_used, context_model, context_effort = self._token_count_from_tail(lines)
        thread_settings = self._latest_thread_settings(path, lines)
        snapshot["context_used"] = context_used
        snapshot["context_model"] = context_model or thread_settings["model"]
        snapshot["context_effort"] = (
            context_effort or thread_settings["reasoning_effort"]
        )
        snapshot["service_tier"] = thread_settings["service_tier"]

        try:
            stable = self._file_signature(path) == signature and file_size == signature[2]
        except OSError:
            stable = False
        if stable and bytes_read <= _PROJECTION_CACHE_BYTES:
            self._projection_cache[cache_key] = {
                "signature": signature,
                "projections": OrderedDict(((wanted, snapshot),)),
            }
            self._projection_cache.move_to_end(cache_key)
            while (
                len(self._projection_cache) > _PROJECTION_CACHE_FILES
                or self._projection_cache_bytes() > _PROJECTION_CACHE_BYTES
            ):
                self._projection_cache.popitem(last=False)
        return snapshot

    @staticmethod
    def _configured_model_context() -> tuple[str, str, int | None]:
        model = ""
        reasoning_effort = ""
        context_total = None
        try:
            cfg = Path.home() / ".codex" / "config.toml"
            if cfg.is_file():
                for line in cfg.read_text(encoding="utf-8", errors="replace").splitlines():
                    setting = line.strip()
                    if setting.startswith("model_context_window"):
                        value = setting.split("=", 1)[-1].strip().strip('"').strip("'")
                        try:
                            context_total = int(value)
                        except ValueError:
                            pass
                    if setting.startswith("model ") or setting.startswith("model="):
                        value = setting.split("=", 1)[-1].strip().strip('"').strip("'")
                        if value and not model:
                            model = value
                    if setting.startswith("model_reasoning_effort ") or setting.startswith("model_reasoning_effort="):
                        value = setting.split("=", 1)[-1].strip().strip('"').strip("'")
                        if value and not reasoning_effort:
                            reasoning_effort = value
        except Exception:  # noqa: BLE001
            pass
        return model, reasoning_effort, context_total

    def _hud_from_snapshot(self, session: SessionRef, snapshot: dict) -> dict:
        configured_model, configured_effort, context_total = self._configured_model_context()
        context_used = snapshot.get("context_used")
        context_model = str(snapshot.get("context_model") or "")
        model = context_model or configured_model
        reasoning_effort = str(snapshot.get("context_effort") or configured_effort or "").strip()
        service_tier = str(snapshot.get("service_tier") or "").strip().lower()
        model_alias = " ".join(part for part in (model, reasoning_effort) if part)
        if context_total is None:
            context_total = 200_000
        if context_used is not None and context_used > 180_000 and context_total < 500_000:
            context_total = 1_000_000
        pct = None
        if context_used is not None and context_total:
            pct = round(min(100.0, max(0.0, 100.0 * context_used / context_total)), 1)
        return {
            "backend": self.backend_id,
            "session_id": session.session_id,
            "state": snapshot.get("state") or {"status": "unknown", "busy": False},
            "model": model or "codex",
            "model_alias": model_alias or model or "codex",
            "reasoning_effort": reasoning_effort,
            "service_tier": service_tier,
            "fast_mode": service_tier == "priority",
            "quota_account": codex_quota_account(),
            "quota_account_source": "local_codex_login",
            "context_used": context_used,
            "context_total": context_total if context_used is not None else None,
            "context_pct": pct,
            "available": context_used is not None or bool(model),
        }

    def read_rewind_snapshot(
        self,
        session: SessionRef,
        limit: int = _REWIND_POINT_LIMIT,
    ) -> dict:
        """Return the canonical prompts exposed by Codex's native Esc Esc UI.

        Normal transcript rendering intentionally reads a bounded JSONL tail.
        Rewind cannot use that projection: a long reasoning/tool tail may sit
        between the latest prompt and EOF, and same-turn steer messages are not
        actionable native rewind targets. This explicit operation streams the
        rollout once, keeps only the first real user prompt in each Codex turn,
        and caches the compact result by the immutable file signature.
        """
        path = Path(session.chat_history or session.session_dir)
        if not path.is_file():
            return {
                "points": [],
                "user_turn_cursor": "",
                "cursor": "",
                "has_more_before": False,
                "session_meta": {"id": "", "cwd": "", "forked_from_id": ""},
                "source": "unavailable",
            }
        take = max(1, min(int(limit or _REWIND_POINT_LIMIT), _REWIND_POINT_LIMIT))
        cache_key = str(path)
        segments, history_error = self._history_view(path)
        if history_error:
            return {"points": [], "source": "incomplete", "history_incomplete": True,
                    "history_warning": history_error, "session_meta": self._session_metadata(path),
                    "user_turn_cursor": "", "cursor": "", "has_more_before": False}
        signature = self._history_signature(segments)
        with self._rewind_snapshot_cache_lock:
            cached = self._rewind_snapshot_cache.get(cache_key)
            if cached is not None and cached.get("signature") == signature:
                self._rewind_snapshot_cache.move_to_end(cache_key)
                cached_payload = dict(cached.get("payload") or {})
                all_points = [
                    dict(point) for point in (cached.get("points") or [])
                ]
            else:
                cached_payload = {}
                all_points = []
        if cached_payload:
            points = all_points[-take:]
            return {
                **cached_payload,
                "points": points,
                "has_more_before": len(all_points) > len(points),
            }

        points: list[dict] = []
        active_turn_id = ""
        seen_turns: set[str] = set()
        all_user_count = 0
        latest_user_receipt = ""
        session_meta = {"id": "", "cwd": "", "forked_from_id": ""}
        # Keep the potentially large JSONL scan outside the cache mutex. The
        # lock protects only OrderedDict lookup/LRU mutation and publication.
        for raw_index, line in enumerate(self._history_lines(segments)):
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(record, dict):
                continue
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            record_type = str(record.get("type") or "")
            payload_type = str(payload.get("type") or "")
            if record_type == "session_meta" or payload_type == "session_meta":
                meta = payload.get("payload") if isinstance(payload.get("payload"), dict) else payload
                session_meta = {
                    "id": str(meta.get("id") or meta.get("session_id") or ""),
                    "cwd": str(meta.get("cwd") or ""),
                    "forked_from_id": str(meta.get("forked_from_id") or ""),
                    "history_base": meta.get("history_base"),
                }
                continue
            if record_type == "turn_context":
                active_turn_id = str(payload.get("turn_id") or "")
                continue
            if record_type == "event_msg" and payload_type == "task_started":
                active_turn_id = str(payload.get("turn_id") or active_turn_id)
                continue
            if record_type != "response_item" or payload_type != "message":
                continue
            if str(payload.get("role") or "").lower() != "user":
                continue
            text = strip_user_noise(_content_parts_to_text(payload.get("content")))
            if not text:
                continue
            metadata = (
                payload.get("internal_chat_message_metadata_passthrough")
                if isinstance(payload.get("internal_chat_message_metadata_passthrough"), dict)
                else {}
            )
            turn_id = str(metadata.get("turn_id") or active_turn_id or "")
            # Tail transcript projection stores JSONL records without the
            # physical newline. Normalize here so the same response_item
            # has one receipt in both the bounded transcript and the
            # authoritative rewind scan.
            receipt = hashlib.sha256(
                line.rstrip("\r\n").encode("utf-8")
            ).hexdigest()
            if not turn_id:
                turn_id = f"legacy:{receipt}"
            native_index = all_user_count
            all_user_count += 1
            latest_user_receipt = receipt
            if turn_id in seen_turns:
                continue
            seen_turns.add(turn_id)
            points.append({
                "id": receipt,
                "receipt": receipt,
                "turn_id": turn_id,
                "role": "user",
                "kind": "text",
                "text": text,
                "ts": record.get("timestamp") or payload.get("timestamp"),
                "turn_initial": True,
                "raw_index": raw_index,
                # Codex's native nth_user_message navigation counts every
                # visible UserHistoryCell, including same-turn steer rows.
                # The web list exposes only actionable turn-initial cells,
                # so its visual position cannot be used as the key distance.
                "native_index": native_index,
            })

        for point in points:
            point["native_from_end"] = (
                all_user_count - 1 - int(point["native_index"])
            )
        stable_signature = self._history_signature(segments)
        payload = {
            # Any new user cell, including a same-turn steer, invalidates a
            # previously opened rewind menu even when the actionable choices
            # remain unchanged.
            "user_turn_cursor": latest_user_receipt,
            "cursor": hashlib.sha256(repr(stable_signature).encode()).hexdigest(),
            "session_meta": session_meta,
            "source": "jsonl-rewind",
            "native_user_count": all_user_count,
        }
        if stable_signature == signature:
            with self._rewind_snapshot_cache_lock:
                self._rewind_snapshot_cache[cache_key] = {
                    "signature": signature,
                    "points": [dict(point) for point in points],
                    "payload": dict(payload),
                }
                self._rewind_snapshot_cache.move_to_end(cache_key)
                while len(self._rewind_snapshot_cache) > _REWIND_CACHE_FILES:
                    self._rewind_snapshot_cache.popitem(last=False)
        reachable = [
            point
            for point in points
            if 0 <= int(point.get("native_from_end") or 0) <= _REWIND_MAX_NATIVE_FROM_END
        ]
        selected = [dict(point) for point in reachable[-take:]]
        return {
            **payload,
            "points": selected,
            "has_more_before": (
                len(points) > len(reachable)
                or len(reachable) > len(selected)
            ),
        }

    def read_transcript(
        self,
        session: SessionRef,
        cursor: str | None = None,
        limit: int = 80,
        before: int = 0,
    ) -> dict:
        path = Path(session.chat_history or session.session_dir)
        if not path.is_file():
            return {
                "messages": [],
                "cursor": cursor,
                "has_more_before": False,
                "before": before,
                "source": "unavailable",
                "state": {"status": "unknown"},
            }
        take = max(1, min(int(limit or 80), 300))
        skip = max(0, int(before or 0))
        need = take + skip
        # Wide window: tools/reasoning dominate Codex rollouts.
        window = max(need * 20, need, 800)
        snapshot = self._tail_snapshot(path, window)
        segments, history_error = self._history_view(path)
        lines = snapshot["lines"]
        scanned_full = bool(snapshot["scanned_full"])
        if len(segments) > 1:
            lines, scanned_full = self._history_tail(segments, window)

        records: list[dict] = []
        seen_text: set[str] = set()
        event_types: list[str] = []
        open_tool_calls = 0
        last_user_projection: tuple[str, str, int] | None = None
        latest_user_receipt = ""
        active_turn_id = ""
        seen_user_turns: set[str] = set()
        turn_ids_started_in_window: set[str] = set()

        def push(role: str, kind: str, text: str, *, mid: str, ts=None, tool: str = "", dedupe_key: str = "") -> None:
            body = (text or "").strip()
            if not body and kind not in {"tool_use"}:
                return
            key = dedupe_key or f"{role}|{kind}|{body[:160]}"
            if key in seen_text:
                return
            seen_text.add(key)
            row = {
                "id": mid,
                "role": role,
                "kind": kind,
                "text": body,
                "ts": ts,
            }
            if tool:
                row["tool"] = tool
            records.append(row)

        def push_user(
            text: str,
            *,
            source: str,
            raw_index: int,
            mid: str,
            receipt: str,
            turn_id: str,
            ts=None,
        ) -> None:
            """Project one logical user turn from Codex's paired raw records.

            Codex normally writes a response_item/user immediately followed by
            an event_msg/user_message for the same turn. Their timestamps can
            differ by a few milliseconds, so source adjacency plus the full
            cleaned text is the stable identity. A later repeated prompt must
            remain visible and therefore is never globally text-deduplicated.
            """
            nonlocal last_user_projection, latest_user_receipt
            body = (text or "").strip()
            if not body:
                return
            previous = last_user_projection
            if (
                source == "event"
                and previous is not None
                and previous[0] == "response"
                and previous[1] == body
                and previous[2] + 1 == raw_index
            ):
                last_user_projection = (source, body, raw_index)
                return
            turn_initial = (
                turn_id not in seen_user_turns
                and (
                    scanned_full
                    or (
                        bool(turn_id)
                        and turn_id in turn_ids_started_in_window
                    )
                )
            )
            records.append({
                "id": mid,
                "role": "user",
                "kind": "text",
                "text": body,
                "ts": ts,
                "receipt": receipt,
                "turn_id": turn_id,
                "turn_initial": turn_initial,
            })
            if turn_id:
                seen_user_turns.add(turn_id)
            latest_user_receipt = receipt
            last_user_projection = (source, body, raw_index)

        for index, line in enumerate(lines):
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(record, dict):
                continue
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            record_type = str(record.get("type") or "")
            payload_type = str(payload.get("type") or "")
            ts = record.get("timestamp") or payload.get("timestamp")
            rid = str(record.get("id") or payload.get("id") or payload.get("call_id") or f"codex-{index}")

            if record_type == "turn_context":
                active_turn_id = str(payload.get("turn_id") or "")
                if active_turn_id:
                    turn_ids_started_in_window.add(active_turn_id)
                continue

            # --- event_msg: status + user + system events ---
            if record_type == "event_msg":
                if payload_type:
                    event_types.append(payload_type)
                if payload_type == "task_started":
                    active_turn_id = str(payload.get("turn_id") or active_turn_id)
                    if active_turn_id:
                        turn_ids_started_in_window.add(active_turn_id)
                if payload_type == "user_message":
                    text = str(payload.get("message") or payload.get("text") or "").strip()
                    text = strip_user_noise(text)
                    if text:
                        push_user(
                            text,
                            source="event",
                            raw_index=index,
                            mid=f"eu-{rid}",
                            receipt=hashlib.sha256(line.encode("utf-8")).hexdigest(),
                            turn_id=active_turn_id,
                            ts=ts,
                        )
                elif payload_type in _CODEX_EVENT_SYSTEM or terminal_error(payload):
                    evt = _codex_system_event_from_payload(
                        payload_type=payload_type,
                        payload=payload,
                        rid=rid,
                        ts=ts,
                    )
                    if evt:
                        # Flatten into transcript rows (same schema frontend already renders).
                        key = f"system|{evt.get('code')}|{evt.get('fingerprint') or evt.get('uuid')}"
                        if key not in seen_text:
                            seen_text.add(key)
                            records.append({
                                "id": evt.get("uuid") or f"sys-{rid}",
                                "role": "system",
                                "kind": "system_event",
                                "text": evt.get("text") or "",
                                "ts": evt.get("ts") or ts,
                                "severity": evt.get("severity") or "info",
                                "code": evt.get("code") or payload_type,
                                "backend": "codex",
                                "source": "rollout",
                                "event_family": evt.get("event_family") or "",
                                "raw_text": evt.get("raw_text") or "",
                                "fingerprint": evt.get("fingerprint") or "",
                                "turn_key": evt.get("turn_key") or "",
                            })
                # intentionally ignore agent_message / agent_reasoning event_msg (dup of response_item)
                continue

            if record_type != "response_item":
                continue

            # --- response_item projections ---
            if payload_type == "message":
                role = str(payload.get("role") or "").lower()
                text = _content_parts_to_text(payload.get("content"))
                # developer <turn_aborted> always pairs with event_msg turn_aborted — skip here
                # to avoid double red banners; the event_msg projection is authoritative.
                if role == "developer" and "<turn_aborted>" in text.lower():
                    continue
                if role not in {"user", "assistant"}:
                    continue  # skip other developer/system noise
                if role == "user":
                    text = strip_user_noise(text)
                if not text:
                    continue
                if role == "user":
                    metadata = (
                        payload.get("internal_chat_message_metadata_passthrough")
                        if isinstance(payload.get("internal_chat_message_metadata_passthrough"), dict)
                        else {}
                    )
                    push_user(
                        text,
                        source="response",
                        raw_index=index,
                        mid=f"m-{rid}",
                        receipt=hashlib.sha256(line.encode("utf-8")).hexdigest(),
                        turn_id=str(metadata.get("turn_id") or active_turn_id),
                        ts=ts,
                    )
                else:
                    push(role, "text", text, mid=f"m-{rid}", ts=ts)
                continue

            if payload_type == "reasoning":
                summary = payload.get("summary")
                text = _content_parts_to_text(summary)
                if not text:
                    # encrypted reasoning with empty summary — skip
                    continue
                push("assistant", "thinking", text, mid=f"r-{rid}", ts=ts)
                continue

            if payload_type in {"function_call", "custom_tool_call", "web_search_call"}:
                name = str(payload.get("name") or payload.get("tool") or payload_type)
                raw_in = payload.get("input") or payload.get("arguments") or payload.get("cmd")
                subject = _tool_subject(name, raw_in)
                status = str(payload.get("status") or "").lower()
                if status in {"in_progress", "pending", "running", ""}:
                    # empty/unknown during stream counts as open if no matching output yet
                    if status in {"in_progress", "pending", "running"}:
                        open_tool_calls += 1
                push(
                    "assistant",
                    "tool_use",
                    subject,
                    mid=str(payload.get("call_id") or rid),
                    ts=ts,
                    tool=name,
                )
                continue

            if payload_type in {"function_call_output", "custom_tool_call_output", "web_search_call_output"}:
                out = payload.get("output") or payload.get("content") or payload.get("result")
                full_text = _content_parts_to_text(out)
                evt = _codex_system_event_from_tool_output(
                    text=full_text,
                    rid=str(payload.get("call_id") or rid),
                    ts=ts,
                )
                text = full_text
                if len(text) > 4000:
                    text, _ = trunc_text(text, 4000)
                    text = text + "\n…(truncated)"
                if open_tool_calls > 0:
                    open_tool_calls -= 1
                if text:
                    push(
                        "tool",
                        "tool_result",
                        text,
                        mid=str(payload.get("call_id") or f"out-{rid}"),
                        ts=ts,
                    )
                if evt:
                    key = f"system|{evt.get('code')}|{evt.get('fingerprint') or evt.get('uuid')}"
                    if key not in seen_text:
                        seen_text.add(key)
                        records.append({
                            "id": evt.get("uuid") or f"sys-{rid}",
                            "role": "system",
                            "kind": "system_event",
                            "text": evt.get("text") or "",
                            "ts": evt.get("ts") or ts,
                            "severity": evt.get("severity") or "error",
                            "code": evt.get("code") or "model_capacity",
                            "backend": "codex",
                            "source": "rollout",
                            "event_family": evt.get("event_family") or "",
                            "raw_text": evt.get("raw_text") or "",
                            "fingerprint": evt.get("fingerprint") or "",
                            "turn_key": evt.get("turn_key") or "",
                        })
                continue

        state = snapshot["state"]

        page, has_more, next_before = page_transcript_messages(records, limit=take, before=skip)
        if not scanned_full and not has_more:
            has_more = True

        return {
            "messages": page,
            "history_revision": hashlib.sha256(repr([(str(p), end) for p, end in segments]).encode()).hexdigest(),
            "cursor": hashlib.sha256(repr(self._history_signature(segments)).encode()).hexdigest() if len(segments) > 1 else str(snapshot["file_size"]),
            "history_incomplete": bool(history_error),
            "history_warning": history_error,
            "user_turn_cursor": latest_user_receipt,
            "has_more_before": has_more,
            "before": skip,
            "next_before": next_before,
            "source": "jsonl",
            "state": state,
            "hud": self._hud_from_snapshot(session, snapshot),
            "session_meta": self._session_metadata(path),
        }

    def read_hud(self, session: SessionRef) -> dict:
        """Model + context from rollout token_count events and config.toml."""
        path = Path(session.chat_history or "")
        if not path.is_file():
            return self._hud_from_snapshot(
                session,
                {"state": {"status": "unknown", "busy": False}},
            )
        try:
            # The same 800-line projection serves the common transcript page
            # and HUD. A signature change invalidates it atomically.
            snapshot = self._tail_snapshot(path, 800)
        except Exception:  # noqa: BLE001
            snapshot = {"state": {"status": "unknown", "busy": False}}
        return self._hud_from_snapshot(session, snapshot)

    def build_new_command(self, cwd: str) -> str:
        return "codex"

    def build_resume_command(self, session_id: str) -> str:
        return f"codex resume {session_id}"

    def normalize_status(self, runtime_status: RuntimeStatus, transcript_evidence: dict | None = None) -> RuntimeStatus:
        evidence = transcript_evidence or {}
        # Live Herdr is the status authority. Transcript state only fills the
        # gap while the runtime has no usable status yet.
        runtime = normalized_status(runtime_status)
        if runtime not in {"unknown", "unavailable"}:
            return runtime
        ui = str(evidence.get("ui_status") or evidence.get("status") or "").lower()
        if ui in {"idle", "working", "blocked", "done", "unknown", "unavailable"}:
            return ui  # type: ignore[return-value]
        if evidence.get("busy"):
            return "working"
        return normalized_status(runtime_status, transcript_evidence)

    def list_commands(self) -> list[dict]:
        from agent_backends.slash_commands import list_codex_commands

        return list_codex_commands()


BACKEND = CodexBackend()
