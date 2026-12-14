"""Pane-scoped Codex rollout reconciliation for in-process thread switches."""

from __future__ import annotations

import json
import hashlib
import re
from collections import OrderedDict
from collections.abc import Callable
from pathlib import Path
from threading import Lock
from time import time

from runtime.models import RuntimePane

from .base import SessionRef
from .process_rollouts import resolve_process_started_at


_BINDING_CACHE_FILES = 32
_CANDIDATE_FILES = 96
_CANDIDATE_TAIL_LINES = 1200
_MATCH_WINDOW = 64
_MATCH_STEP = 32
_MATCH_MIN_WINDOWS = 2
_SHORT_MATCH_MIN = 10


def _normalized_visible_text(text: str) -> str:
    """Normalize terminal wrapping and Markdown paint without changing words."""
    return re.sub(r"[\W_]+", "", str(text or "")).lower()


def _content_text(content: object) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                value = item
            elif isinstance(item, dict):
                value = str(item.get("text") or item.get("content") or "")
            else:
                value = ""
            if value.strip():
                parts.append(value.strip())
        return "\n".join(parts)
    if isinstance(content, dict):
        return str(content.get("text") or content.get("content") or "").strip()
    return ""


class CodexScreenSessionBinder:
    """Resolve one live Codex process to the rollout visible in its pane."""

    def __init__(
        self,
        *,
        sessions_root: Path,
        archived_sessions_root: Path,
        process_start_resolver: Callable[[int], float | None] | None,
        session_metadata: Callable[[Path], dict[str, str]],
        tail_lines: Callable[[Path, int], list[str]],
    ) -> None:
        self.sessions_root = sessions_root
        self.archived_sessions_root = archived_sessions_root
        self.process_start_resolver = process_start_resolver
        self.session_metadata = session_metadata
        self.tail_lines = tail_lines
        self._bindings: OrderedDict[tuple[str, int, int, str, str], Path] = OrderedDict()
        self._lock = Lock()
        self._evidence_cache: OrderedDict[tuple, tuple[int, int, int]] = OrderedDict()

    def _is_allowed(self, path: Path) -> bool:
        try:
            resolved = path.resolve()
            return resolved.is_relative_to(self.sessions_root) or resolved.is_relative_to(
                self.archived_sessions_root
            )
        except OSError:
            return False

    def _identity(self, pane: RuntimePane) -> tuple[str, int, int, str, str] | None:
        raw_pid = pane.agent_process_id
        if not raw_pid and pane.agent_session_kind == "process":
            raw_pid = pane.agent_session_value
        try:
            pid = int(raw_pid or 0)
        except (TypeError, ValueError):
            return None
        if pid <= 0:
            return None
        started_at = resolve_process_started_at(pid, self.process_start_resolver)
        if started_at is None:
            return None
        # A native fork keeps the process alive. Once Herdr reports its new
        # session identity, an older screen-derived binding must not override
        # it: parent and fork can contain exactly the same visible messages.
        return (
            pane.id, pid, int(started_at * 1_000_000),
            str(pane.agent_session_kind or ""),
            str(pane.agent_session_value or ""),
        )

    def bound_path(self, pane: RuntimePane) -> Path | None:
        identity = self._identity(pane)
        if identity is None:
            return None
        with self._lock:
            for key in list(self._bindings):
                if key[:3] == identity[:3] and key != identity:
                    del self._bindings[key]
            path = self._bindings.get(identity)
            if path is None:
                return None
            try:
                if path.is_file() and self._is_allowed(path):
                    self._bindings.move_to_end(identity)
                    return path
            except OSError:
                pass
            self._bindings.pop(identity, None)
        return None

    def _remember(self, pane: RuntimePane, path: Path) -> None:
        identity = self._identity(pane)
        if identity is None:
            return
        with self._lock:
            self._bindings[identity] = path
            self._bindings.move_to_end(identity)
            while len(self._bindings) > _BINDING_CACHE_FILES:
                self._bindings.popitem(last=False)

    def _forget(self, pane: RuntimePane) -> None:
        identity = self._identity(pane)
        if identity is None:
            return
        with self._lock:
            self._bindings.pop(identity, None)

    def _candidate_paths(
        self,
        pane: RuntimePane,
        current_path: Path | None,
    ) -> list[Path]:
        identity = self._identity(pane)
        if identity is None:
            return [current_path] if current_path is not None else []
        process_started_at = identity[2] / 1_000_000
        try:
            recent = sorted(
                self.sessions_root.glob("*/*/*/rollout-*.jsonl"),
                key=lambda item: item.stat().st_mtime_ns,
                reverse=True,
            )[:_CANDIDATE_FILES]
        except OSError:
            recent = []
        ordered = ([current_path] if current_path is not None else []) + recent
        pane_cwd = Path(pane.cwd).expanduser().resolve()
        candidates: list[Path] = []
        seen: set[Path] = set()
        for candidate in ordered:
            if candidate is None:
                continue
            try:
                resolved = candidate.resolve()
                stat = resolved.stat()
            except OSError:
                continue
            if resolved in seen or not self._is_allowed(resolved):
                continue
            seen.add(resolved)
            if resolved != current_path and stat.st_mtime < process_started_at - 5.0:
                continue
            meta = self.session_metadata(resolved)
            if str(meta.get("thread_source") or "") not in {"", "user"}:
                continue
            try:
                candidate_cwd = Path(meta.get("cwd") or "").expanduser().resolve()
            except OSError:
                continue
            if candidate_cwd == pane_cwd:
                candidates.append(resolved)
        return candidates

    def _match_windows(self, path: Path, screen: str) -> int:
        normalized_screen = _normalized_visible_text(screen)
        if len(normalized_screen) < _MATCH_WINDOW:
            return 0
        try:
            lines = self.tail_lines(path, _CANDIDATE_TAIL_LINES)
        except OSError:
            return 0
        windows: set[str] = set()
        for line in lines:
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if record.get("type") != "response_item":
                continue
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            payload_type = str(payload.get("type") or "").lower()
            role = str(payload.get("role") or "").lower()
            if not (
                payload_type == "agent_message"
                or (payload_type == "message" and role == "assistant")
            ):
                continue
            body = _normalized_visible_text(
                _content_text(payload.get("content") or payload.get("text"))
            )
            if len(body) < _MATCH_WINDOW:
                continue
            sample = body[-4096:]
            for start in range(
                0,
                max(1, len(sample) - _MATCH_WINDOW + 1),
                _MATCH_STEP,
            ):
                window = sample[start:start + _MATCH_WINDOW]
                if len(window) == _MATCH_WINDOW and window in normalized_screen:
                    windows.add(window)
        return len(windows)

    def _match_short_turns(self, path: Path, screen: str) -> tuple[int, int]:
        """Match short visible user/assistant turns that cannot fill a 64-char window.

        A single short assistant acknowledgement is too generic to bind a
        session. A visible user turn is stronger pane-scoped evidence, and ties
        across candidate rollouts are rejected by ``resolve`` below.
        """
        normalized_screen = _normalized_visible_text(screen)
        if len(normalized_screen) < _SHORT_MATCH_MIN:
            return (0, 0)
        try:
            lines = self.tail_lines(path, _CANDIDATE_TAIL_LINES)
        except OSError:
            return (0, 0)
        matches = {"user": set(), "assistant": set()}
        for line in lines:
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if record.get("type") != "response_item":
                continue
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            if str(payload.get("type") or "").lower() not in {"message", "agent_message"}:
                continue
            role = str(payload.get("role") or "").lower()
            if role not in matches:
                role = "assistant" if str(payload.get("type") or "").lower() == "agent_message" else ""
            if role not in matches:
                continue
            body = _normalized_visible_text(
                _content_text(payload.get("content") or payload.get("text"))
            )
            if _SHORT_MATCH_MIN <= len(body) < _MATCH_WINDOW and body in normalized_screen:
                matches[role].add(body)
        return (len(matches["user"]), len(matches["assistant"]))

    def _match_evidence(self, path: Path, screen: str) -> tuple[int, int, int]:
        try:
            stat = path.stat()
        except OSError:
            return (0, 0, 0)
        signature = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
        key = (str(path), signature, hashlib.sha256(screen.encode()).digest())
        with self._lock:
            cached = self._evidence_cache.get(key)
            if cached is not None:
                self._evidence_cache.move_to_end(key)
                return cached
        user_matches, assistant_matches = self._match_short_turns(path, screen)
        result = (user_matches, assistant_matches, self._match_windows(path, screen))
        try:
            stat = path.stat()
        except OSError:
            return result
        if signature == (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns):
            with self._lock:
                self._evidence_cache[key] = result
                while len(self._evidence_cache) > 64:
                    self._evidence_cache.popitem(last=False)
        return result

    def resolve(
        self,
        pane: RuntimePane,
        screen_text: str,
        current: SessionRef | None,
    ) -> SessionRef | None:
        """Accept one strong visible match; otherwise never guess an explicit ID."""
        current_path = (
            Path(current.chat_history).resolve()
            if current is not None and current.chat_history
            else None
        )
        if len(_normalized_visible_text(screen_text)) < _SHORT_MATCH_MIN:
            return current
        if current_path is not None and pane.agent_session_kind != "id":
            try:
                if time() - current_path.stat().st_mtime < 10.0:
                    return current
            except OSError:
                pass
        if current_path is not None:
            current_score = self._match_evidence(current_path, screen_text)
            if current_score[0] > 0 or current_score[2] >= _MATCH_MIN_WINDOWS:
                self._remember(pane, current_path)
                return current

        scored: list[tuple[tuple[int, int, int], Path]] = []
        for path in self._candidate_paths(pane, current_path):
            if current_path is not None and path == current_path:
                continue
            score = self._match_evidence(path, screen_text)
            if score != (0, 0, 0):
                scored.append((score, path))
        scored.sort(key=lambda item: (item[0], item[1].stat().st_mtime_ns), reverse=True)
        if not scored or not (scored[0][0][0] > 0 or scored[0][0][2] >= _MATCH_MIN_WINDOWS):
            # A working Codex TUI is usually tool/spinner chrome. That text is
            # too new (or too wrapped) to match the rollout, but it is not
            # evidence that Herdr's kind=id bind is stale. Returning None here
            # made /transcript emit session_pending and Mini show "没有内容"
            # while the pane was still working.
            return current
        if len(scored) > 1 and scored[1][0] == scored[0][0]:
            self._forget(pane)
            return current if pane.agent_session_kind != "id" else None

        selected = scored[0][1]
        self._remember(pane, selected)
        meta = self.session_metadata(selected)
        return SessionRef(
            backend="codex",
            session_id=str(meta.get("id") or selected.stem),
            session_dir=str(selected.parent),
            cwd=str(meta.get("cwd") or pane.cwd),
            chat_history=str(selected),
        )
