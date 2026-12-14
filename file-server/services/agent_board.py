"""Cross-device Active Task Board state and multi-CLI zero-AI task summary extraction.

Keeps per-pane unread/seen, pinned, and dismissed state on disk so desktop and
mobile views stay synchronized across hours away, while deriving concise task
summaries purely from local CLI transcripts (read-only, zero LLM calls).
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import tempfile
import threading
import time
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from runtime.models import RuntimePane

DEFAULT_BOARD_PATH = Path("~/Library/Application Support/remote-code/agent-board.json")
RECENT_SEEN_WINDOW_SECONDS = 60 * 60  # Keep seen idle panes visible for 1 hour
PRUNE_STALE_SECONDS = 30 * 24 * 60 * 60  # Prune dead pane state after 30 days
SUMMARY_CACHE_MAX = 256
AGY_TITLE_CACHE_TTL = 15.0

_BUSY_STATES = frozenset({"working", "thinking", "tools", "streaming"})
_GENERIC_TITLES = frozenset({
    "",
    "zsh",
    "bash",
    "sh",
    "fish",
    "tmux",
    "agy",
    "agy-s",
    "codex",
    "claude",
    "grok",
    "kimi",
    "cursor",
    "opencode",
    "terminal",
    "shell",
})

_USER_REQUEST_RE = re.compile(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", re.DOTALL)
_METADATA_BLOCK_RE = re.compile(r"<ADDITIONAL_METADATA>[\s\S]*?</ADDITIONAL_METADATA>", re.IGNORECASE)
_SCREENSHOT_LEAD_RE = re.compile(
    r"请看最新截图[（(][^)）]*[)）][:：]?\s*",
    re.IGNORECASE,
)
_ABS_PATH_RE = re.compile(r"(?:/Users/|/tmp/|/var/|/opt/|~/)[A-Za-z0-9._/@%+\-]+")
_URL_RE = re.compile(r"https?://\S+")
_MARKDOWN_NOISE_RE = re.compile(r"[`*_#>]+")
_WHITESPACE_RE = re.compile(r"\s+")

_TRIVIAL_REPLY_RE = re.compile(
    r"^(?:"
    r"好(?:的|吧|呀|啊|嘞|了)?|"
    r"可以(?:的|啊|吧)?|"
    r"行(?:的|啊|吧)?|"
    r"嗯(?:嗯)?|"
    r"对(?:的)?|"
    r"是的|"
    r"没问题|"
    r"同意|"
    r"收到|"
    r"谢谢(?:你)?|"
    r"继续(?:吧)?|"
    r"开始(?:吧|搞吧|做吧|执行)?|"
    r"就按这个来|"
    r"按默认(?:来|做|吧)?|"
    r"ok(?:ay)?|yes|yep|y|no|n|sure|go|continue|done|thanks|thx|"
    r"[0-9一二三四五六七八九十]+(?:[.\s、，,。]?[好行是可以]|选[0-9一二三])*"
    r")[\s!！。.,，~～?？]*$",
    re.IGNORECASE,
)


def clean_task_prompt(raw: str) -> str:
    """Extract a clean, human-readable single-line task phrase from a raw prompt."""
    text = str(raw or "")
    if not text.strip():
        return ""
    match = _USER_REQUEST_RE.search(text)
    if match:
        text = match.group(1)
    text = _METADATA_BLOCK_RE.sub(" ", text)
    text = _SCREENSHOT_LEAD_RE.sub(" ", text)
    text = _ABS_PATH_RE.sub(" ", text)
    text = _URL_RE.sub(" ", text)
    text = _MARKDOWN_NOISE_RE.sub(" ", text)
    text = _WHITESPACE_RE.sub(" ", text).strip()
    text = text.strip("：:，,。.;；-—·•/\\")
    return text


def is_trivial_reply(cleaned: str) -> bool:
    """Return True for short confirmations like '好的', '可以', '1', 'ok'."""
    text = str(cleaned or "").strip()
    if not text:
        return True
    if len(text) <= 12 and _TRIVIAL_REPLY_RE.fullmatch(text):
        return True
    # Bare punctuation or digits like "1." / "2"
    if len(text) <= 4 and all(ch.isdigit() or ch in ".、,，!！?？ " for ch in text):
        return True
    return False


def truncate_summary(text: str, max_chars: int = 38) -> str:
    cleaned = _WHITESPACE_RE.sub(" ", str(text or "")).strip()
    if len(cleaned) <= max_chars:
        return cleaned
    return cleaned[: max(1, max_chars - 1)].rstrip() + "…"


def pick_task_summary_from_messages(messages: list[dict[str, Any]]) -> tuple[str, str]:
    """Pick the most recent meaningful user task prompt and latest user turn id.

    Returns ``(summary, latest_user_id)``. Skips short confirmation replies such
    as '好的' or '1' in favor of the last substantive instruction.
    """
    user_entries: list[tuple[str, str]] = []
    latest_user_id = ""
    for msg in messages or []:
        if not isinstance(msg, dict):
            continue
        if str(msg.get("role") or "").lower() != "user":
            continue
        kind = str(msg.get("kind") or "text").lower()
        if kind not in {"text", "prompt", ""}:
            continue
        mid = str(msg.get("id") or msg.get("uuid") or "").strip()
        cleaned = clean_task_prompt(str(msg.get("text") or ""))
        if mid:
            latest_user_id = mid
        elif cleaned:
            latest_user_id = f"u:{len(user_entries) + 1}:{cleaned[:32]}"
        if cleaned:
            user_entries.append((cleaned, mid))

    for cleaned, _mid in reversed(user_entries):
        if not is_trivial_reply(cleaned):
            return truncate_summary(cleaned), latest_user_id

    if user_entries:
        return truncate_summary(user_entries[-1][0]), latest_user_id
    return "", latest_user_id


def _clean_terminal_title(title: str) -> str:
    text = _WHITESPACE_RE.sub(" ", str(title or "")).strip()
    if not text:
        return ""
    # Strip common CLI spinner/status prefixes from terminal window titles
    text = re.sub(r"^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏●○◉✓✕⏳▶▷\s·•\-]+", "", text).strip()
    if text.lower() in _GENERIC_TITLES:
        return ""
    if text.startswith("/") or text.startswith("~/"):
        return ""
    return truncate_summary(text, 38)


def _parse_iso_ts(value: Any) -> float:
    if isinstance(value, (int, float)):
        v = float(value)
        return v / 1000.0 if v > 1e12 else v
    raw = str(value or "").strip()
    if not raw:
        return 0.0
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _runtime_pane_from_dict(pane: dict[str, Any]) -> RuntimePane:
    return RuntimePane(
        id=str(pane.get("id") or ""),
        runtime=str(pane.get("runtime") or "herdr"),
        runtime_session=str(pane.get("runtime_session") or ""),
        native_pane_id=str(pane.get("native_pane_id") or ""),
        workspace_id=str(pane.get("workspace_id") or ""),
        tab_id=str(pane.get("tab_id") or ""),
        cwd=str(pane.get("cwd") or ""),
        command=str(pane.get("command") or ""),
        backend=str(pane.get("backend") or "unknown"),
        label=str(pane.get("label") or ""),
        terminal_title=str(pane.get("terminal_title") or pane.get("title") or ""),
        terminal_title_stripped=str(pane.get("terminal_title_stripped") or ""),
        status=str(pane.get("status") or "unknown"),
        agent_session_kind=str(pane.get("agent_session_kind") or ""),
        agent_session_value=str(pane.get("agent_session_value") or ""),
        agent_session_source=str(pane.get("agent_session_source") or ""),
        agent_process_id=str(pane.get("agent_process_id") or ""),
        agent_process_source=str(pane.get("agent_process_source") or ""),
    )


def _summarize_steps(steps: Any) -> tuple[str, str]:
    """Return ``(step_progress, active_step_title)`` from agy update_steps."""
    if not isinstance(steps, list):
        return "", ""
    valid = [s for s in steps if isinstance(s, dict) and str(s.get("title") or "").strip()]
    if not valid:
        return "", ""
    done = sum(1 for s in valid if str(s.get("status") or "").lower() in {"done", "skipped"})
    active = next(
        (str(s.get("title") or "").strip() for s in valid if str(s.get("status") or "").lower() == "in_progress"),
        "",
    )
    return f"{done}/{len(valid)} 步", truncate_summary(active, 28) if active else ""


class _AgyTitleCache:
    """Lightweight read-only lookup for agy's conversation_summaries.db titles."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loaded_at = 0.0
        self._mtime_ns = 0
        self._titles: dict[str, str] = {}

    def get(self, session_id: str) -> str:
        sid = str(session_id or "").strip()
        if not sid:
            return ""
        now = time.monotonic()
        with self._lock:
            if now - self._loaded_at < AGY_TITLE_CACHE_TTL and sid in self._titles:
                return self._titles.get(sid, "")
            self._refresh_locked(now)
            return self._titles.get(sid, "")

    def _refresh_locked(self, now: float) -> None:
        self._loaded_at = now
        try:
            from agent_backends.agy import agy_home

            db_path = agy_home() / "conversation_summaries.db"
            if not db_path.is_file():
                self._titles = {}
                self._mtime_ns = 0
                return
            st = db_path.stat()
            if st.st_mtime_ns == self._mtime_ns and self._titles:
                return
            uri = f"file:{db_path}?mode=ro"
            conn = sqlite3.connect(uri, uri=True, timeout=0.5)
            try:
                rows = conn.execute(
                    "SELECT conversation_id, title FROM conversation_summaries "
                    "WHERE title IS NOT NULL AND title != '' "
                    "ORDER BY last_modified_time DESC LIMIT 300"
                ).fetchall()
            finally:
                conn.close()
            self._titles = {
                str(cid): truncate_summary(str(title), 38)
                for cid, title in rows
                if cid and title
            }
            self._mtime_ns = st.st_mtime_ns
        except Exception:
            # Never fail board enrichment because of an external SQLite lock or schema drift
            return


class AgentBoardStore:
    """Atomic disk-backed state for cross-device unread/pin/dismiss tracking."""

    def __init__(self, path: Path | None = None) -> None:
        env_path = os.environ.get("REMOTE_CODE_BOARD_STATE", "").strip()
        resolved = Path(env_path) if env_path else (path or DEFAULT_BOARD_PATH)
        self.path = resolved.expanduser()
        self._lock = threading.RLock()
        self._loaded = False
        self._initialized_at = 0.0
        self._entries: dict[str, dict[str, Any]] = {}

    def _ensure_loaded_locked(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        if not self.path.exists():
            self._initialized_at = time.time()
            self._entries = {}
            return
        try:
            data = json.loads(self.path.read_text(encoding="utf-8", errors="replace"))
        except (OSError, json.JSONDecodeError):
            self._initialized_at = time.time()
            self._entries = {}
            return
        if isinstance(data, dict):
            self._initialized_at = float(data.get("initialized_at") or time.time())
            raw_entries = data.get("panes")
            if isinstance(raw_entries, dict):
                self._entries = {
                    str(k): dict(v)
                    for k, v in raw_entries.items()
                    if isinstance(k, str) and isinstance(v, dict)
                }

    def _save_locked(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": 1,
            "initialized_at": self._initialized_at or time.time(),
            "panes": self._entries,
        }
        encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n"
        fd, tmp = tempfile.mkstemp(prefix=self.path.name + ".", dir=self.path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self.path)
        finally:
            try:
                os.unlink(tmp)
            except FileNotFoundError:
                pass

    def _default_entry(self, pane_id: str, *, now: float) -> dict[str, Any]:
        return {
            "pane_id": pane_id,
            "pinned": False,
            "dismissed_at": 0.0,
            "seen_at": 0.0,
            "seen_turn_id": "",
            "last_working_at": 0.0,
            "last_completed_at": 0.0,
            "last_completed_turn_id": "",
            "last_status": "unknown",
            "last_activity_at": 0.0,
            "first_seen_at": now,
        }

    def record_user_send(self, pane_id: str, *, now: float | None = None) -> dict[str, Any]:
        pid = str(pane_id or "").strip()
        if not pid:
            return {}
        ts = float(now if now is not None else time.time())
        with self._lock:
            self._ensure_loaded_locked()
            entry = self._entries.get(pid) or self._default_entry(pid, now=ts)
            entry["last_working_at"] = ts
            entry["last_activity_at"] = max(float(entry.get("last_activity_at") or 0.0), ts)
            entry["last_status"] = "working"
            entry["dismissed_at"] = 0.0
            self._entries[pid] = entry
            self._save_locked()
            return dict(entry)

    def apply_action(
        self,
        pane_id: str,
        action: str,
        *,
        turn_id: str = "",
        now: float | None = None,
    ) -> dict[str, Any]:
        pid = str(pane_id or "").strip()
        act = str(action or "").strip().lower()
        if not pid:
            raise ValueError("pane_id required")
        if act not in {"seen", "pin", "unpin", "dismiss", "restore"}:
            raise ValueError(f"unsupported board action: {act}")
        ts = float(now if now is not None else time.time())
        with self._lock:
            self._ensure_loaded_locked()
            entry = self._entries.get(pid) or self._default_entry(pid, now=ts)
            if act == "seen":
                entry["seen_at"] = max(float(entry.get("seen_at") or 0.0), ts)
                effective_turn = str(turn_id or "").strip() or str(entry.get("last_completed_turn_id") or "")
                if effective_turn:
                    entry["seen_turn_id"] = effective_turn
                entry["last_activity_at"] = max(float(entry.get("last_activity_at") or 0.0), ts)
            elif act == "pin":
                entry["pinned"] = True
                entry["dismissed_at"] = 0.0
            elif act == "unpin":
                entry["pinned"] = False
            elif act == "dismiss":
                entry["dismissed_at"] = ts
                entry["pinned"] = False
                # Dismissing also acknowledges any unread completion
                entry["seen_at"] = max(float(entry.get("seen_at") or 0.0), ts)
                if entry.get("last_completed_turn_id"):
                    entry["seen_turn_id"] = str(entry["last_completed_turn_id"])
            elif act == "restore":
                entry["dismissed_at"] = 0.0
                entry["last_activity_at"] = max(float(entry.get("last_activity_at") or 0.0), ts)
            self._entries[pid] = entry
            self._save_locked()
            return dict(entry)

    def observe_panes(
        self,
        observations: list[dict[str, Any]],
        *,
        now: float | None = None,
    ) -> dict[str, dict[str, Any]]:
        """Update persistent state from live pane observations and return copies."""
        ts = float(now if now is not None else time.time())
        dirty = False
        result: dict[str, dict[str, Any]] = {}
        with self._lock:
            self._ensure_loaded_locked()
            for obs in observations:
                pid = str(obs.get("pane_id") or "").strip()
                if not pid:
                    continue
                status = str(obs.get("status") or "unknown").lower()
                tail = str(obs.get("tail") or "").lower()
                turn_id = str(obs.get("latest_user_id") or "").strip()
                transcript_mtime = float(obs.get("transcript_mtime") or 0.0)
                has_active_queue = bool(obs.get("has_active_queue"))

                is_new = pid not in self._entries
                entry = self._entries.get(pid) or self._default_entry(pid, now=ts)
                prev_status = str(entry.get("last_status") or "unknown").lower()

                if is_new:
                    # On cold discovery of an already-idle historical pane, seed
                    # seen state so old idle sessions do not flood unread badges.
                    if status not in _BUSY_STATES and status != "blocked" and not has_active_queue:
                        entry["seen_at"] = ts
                        if turn_id:
                            entry["seen_turn_id"] = turn_id
                            entry["last_completed_turn_id"] = turn_id
                        entry["last_activity_at"] = transcript_mtime
                    else:
                        entry["last_working_at"] = ts
                        entry["last_activity_at"] = max(ts, transcript_mtime)
                    entry["last_status"] = status
                    self._entries[pid] = entry
                    dirty = True
                else:
                    if status in _BUSY_STATES or has_active_queue:
                        if prev_status not in _BUSY_STATES or float(entry.get("dismissed_at") or 0.0) > 0:
                            dirty = True
                        entry["last_working_at"] = max(float(entry.get("last_working_at") or 0.0), ts)
                        entry["last_activity_at"] = max(float(entry.get("last_activity_at") or 0.0), ts, transcript_mtime)
                        entry["dismissed_at"] = 0.0
                        entry["last_status"] = "working"
                    elif status == "blocked":
                        if prev_status != "blocked" or float(entry.get("dismissed_at") or 0.0) > 0:
                            dirty = True
                        entry["last_activity_at"] = max(float(entry.get("last_activity_at") or 0.0), ts, transcript_mtime)
                        entry["dismissed_at"] = 0.0
                        entry["last_status"] = "blocked"
                    else:
                        # Idle / done / unknown
                        was_working = prev_status in _BUSY_STATES
                        seen_turn = str(entry.get("seen_turn_id") or "")
                        seen_at = float(entry.get("seen_at") or 0.0)
                        new_turn_finished = (
                            bool(turn_id)
                            and turn_id != seen_turn
                            and tail == "done"
                            and transcript_mtime > max(seen_at, float(entry.get("first_seen_at") or 0.0) - 1.0)
                        )
                        if was_working or new_turn_finished:
                            completion_ts = max(ts, transcript_mtime)
                            entry["last_completed_at"] = completion_ts
                            if turn_id:
                                entry["last_completed_turn_id"] = turn_id
                            entry["last_activity_at"] = max(float(entry.get("last_activity_at") or 0.0), completion_ts)
                            entry["dismissed_at"] = 0.0
                            dirty = True
                        if prev_status != status:
                            entry["last_status"] = status
                            dirty = True
                    self._entries[pid] = entry
                result[pid] = dict(entry)

            # Opportunistically prune very old dead entries (>30 days)
            live_ids = {str(o.get("pane_id") or "") for o in observations}
            stale_keys = [
                k for k, v in self._entries.items()
                if k not in live_ids
                and not v.get("pinned")
                and ts - max(
                    float(v.get("last_activity_at") or 0.0),
                    float(v.get("seen_at") or 0.0),
                    float(v.get("first_seen_at") or 0.0),
                ) > PRUNE_STALE_SECONDS
            ]
            for k in stale_keys:
                del self._entries[k]
                dirty = True

            if dirty:
                self._save_locked()
        return result


class AgentBoardService:
    """Computes Active Task Board metadata safely across all CLI backends."""

    def __init__(
        self,
        backend_registry: Any,
        store: AgentBoardStore | None = None,
        *,
        recent_window_seconds: int = RECENT_SEEN_WINDOW_SECONDS,
    ) -> None:
        self.backend_registry = backend_registry
        self.store = store or AgentBoardStore()
        self.recent_window_seconds = int(recent_window_seconds)
        self._summary_lock = threading.Lock()
        self._summary_cache: OrderedDict[tuple[str, int, int], dict[str, Any]] = OrderedDict()
        self._agy_titles = _AgyTitleCache()

    def _extract_pane_evidence(self, pane_dict: dict[str, Any]) -> dict[str, Any]:
        backend_name = str(pane_dict.get("backend") or "unknown").lower()
        title_fallback = _clean_terminal_title(
            str(pane_dict.get("terminal_title_stripped") or pane_dict.get("terminal_title") or pane_dict.get("title") or "")
        )
        pane_mtime = _parse_iso_ts(pane_dict.get("last_session_mtime") or pane_dict.get("updated_at"))

        base: dict[str, Any] = {
            "task_summary": title_fallback,
            "step_progress": "",
            "active_step": "",
            "latest_user_id": "",
            "tail": "",
            "transcript_mtime": pane_mtime,
            "session_id": "",
        }
        if backend_name in {"terminal", "shell", "unknown", ""}:
            return base

        backend = self.backend_registry.get(backend_name) if self.backend_registry is not None else None
        if backend is None:
            return base

        try:
            runtime_pane = _runtime_pane_from_dict(pane_dict)
            session = backend.resolve_session(runtime_pane)
        except Exception:
            return base

        if session is None:
            return base

        base["session_id"] = str(getattr(session, "session_id", "") or "")
        chat_path_str = str(getattr(session, "chat_history", "") or "")
        chat_path = Path(chat_path_str) if chat_path_str else None
        cache_key: tuple[str, int, int] | None = None
        file_mtime = 0.0
        if chat_path is not None and chat_path.is_file():
            try:
                st = chat_path.stat()
                cache_key = (str(chat_path), st.st_mtime_ns, st.st_size)
                file_mtime = float(st.st_mtime)
            except OSError:
                cache_key = None
        else:
            # SQLite or directory-backed CLIs (e.g., opencode, cursor)
            sess_dir_str = str(getattr(session, "session_dir", "") or "")
            if sess_dir_str:
                sess_dir = Path(sess_dir_str)
                try:
                    if sess_dir.exists():
                        st = sess_dir.stat()
                        file_mtime = float(st.st_mtime)
                        cache_key = (f"{backend_name}:{base['session_id']}", int(time.monotonic() // 3), st.st_mtime_ns)
                except OSError:
                    cache_key = None

        cached: dict[str, Any] | None = None
        if cache_key is not None:
            with self._summary_lock:
                cached = self._summary_cache.get(cache_key)
                if cached is not None:
                    self._summary_cache.move_to_end(cache_key)

        if cached is None:
            try:
                transcript = backend.read_transcript(session, limit=200)
            except Exception:
                transcript = {}
            messages = transcript.get("messages") if isinstance(transcript, dict) else []
            state = transcript.get("state") if isinstance(transcript, dict) and isinstance(transcript.get("state"), dict) else {}
            msg_list = messages if isinstance(messages, list) else []
            summary, latest_uid = pick_task_summary_from_messages(msg_list)
            if not latest_uid:
                latest_uid = str(state.get("latest_user_id") or "").strip()
            step_progress, active_step = _summarize_steps(state.get("steps"))
            if not active_step:
                active_action = str(state.get("active_action") or "").strip()
                if active_action:
                    active_step = truncate_summary(active_action, 28)
            raw_tail = str(state.get("tail") or "").lower()
            raw_state_status = str(state.get("status") or state.get("ui_status") or "").lower()
            if raw_tail in {"done", "idle", "completed", "success", "task_complete", "turn_ended"}:
                tail = "done"
            elif state.get("busy") is False and raw_state_status in {"idle", "done"}:
                tail = "done"
            elif (
                state.get("busy") is not True
                and msg_list
                and str(msg_list[-1].get("role") or "").lower() == "assistant"
            ):
                tail = "done"
            else:
                tail = raw_tail
            cached = {
                "summary": summary,
                "latest_user_id": latest_uid,
                "step_progress": step_progress,
                "active_step": active_step,
                "tail": tail,
                "transcript_mtime": file_mtime,
            }
            if cache_key is not None:
                with self._summary_lock:
                    self._summary_cache[cache_key] = cached
                    self._summary_cache.move_to_end(cache_key)
                    while len(self._summary_cache) > SUMMARY_CACHE_MAX:
                        self._summary_cache.popitem(last=False)

        summary = str(cached.get("summary") or "")
        if not summary and backend_name == "agy" and base["session_id"]:
            summary = self._agy_titles.get(base["session_id"])
        if not summary:
            summary = title_fallback

        base["task_summary"] = summary
        base["latest_user_id"] = str(cached.get("latest_user_id") or "")
        base["step_progress"] = str(cached.get("step_progress") or "")
        base["active_step"] = str(cached.get("active_step") or "")
        base["tail"] = str(cached.get("tail") or "")
        base["transcript_mtime"] = max(pane_mtime, float(cached.get("transcript_mtime") or 0.0))
        return base

    def build_board(
        self,
        panes: list[dict[str, Any]],
        *,
        active_queue_pane_ids: set[str] | None = None,
        now: float | None = None,
    ) -> dict[str, Any]:
        ts = float(now if now is not None else time.time())
        active_queues = active_queue_pane_ids or set()
        evidences: list[tuple[dict[str, Any], dict[str, Any], bool]] = []
        observations: list[dict[str, Any]] = []

        for pane in panes or []:
            if not isinstance(pane, dict):
                continue
            pid = str(pane.get("id") or "").strip()
            if not pid:
                continue
            ev = self._extract_pane_evidence(pane)
            raw_status = str(pane.get("status") or "unknown").lower()
            has_queue = pid in active_queues
            evidences.append((pane, ev, has_queue))
            observations.append({
                "pane_id": pid,
                "status": raw_status,
                "tail": ev["tail"],
                "latest_user_id": ev["latest_user_id"],
                "transcript_mtime": ev["transcript_mtime"],
                "has_active_queue": has_queue,
            })

        stored = self.store.observe_panes(observations, now=ts)
        items: dict[str, dict[str, Any]] = {}
        counts = {
            "needs_attention": 0,
            "working": 0,
            "unread_done": 0,
            "pinned": 0,
            "recent": 0,
            "idle_hidden": 0,
        }

        for pane, ev, has_queue in evidences:
            pid = str(pane.get("id") or "")
            raw_status = str(pane.get("status") or "unknown").lower()
            restore_error = bool(str(pane.get("restore_error") or "").strip())
            entry = stored.get(pid) or {}
            pinned = bool(entry.get("pinned"))
            dismissed_at = float(entry.get("dismissed_at") or 0.0)
            seen_at = float(entry.get("seen_at") or 0.0)
            seen_turn_id = str(entry.get("seen_turn_id") or "")
            last_completed_at = float(entry.get("last_completed_at") or 0.0)
            last_completed_turn_id = str(entry.get("last_completed_turn_id") or "")
            last_activity_at = max(
                float(entry.get("last_activity_at") or 0.0),
                float(ev.get("transcript_mtime") or 0.0),
            )

            is_attention = raw_status == "blocked" or restore_error
            is_working = raw_status in _BUSY_STATES or has_queue
            is_unread = (
                not is_attention
                and not is_working
                and last_completed_at > 0.0
                and (
                    last_completed_at > seen_at
                    or (bool(last_completed_turn_id) and last_completed_turn_id != seen_turn_id)
                )
            )
            dismissed = dismissed_at > 0.0 and not is_attention and not is_working and not is_unread
            recent_anchor = max(seen_at, last_completed_at, float(entry.get("last_working_at") or 0.0))
            is_recent = (
                not dismissed
                and recent_anchor > 0.0
                and (ts - recent_anchor) <= self.recent_window_seconds
                and (last_completed_at > 0.0 or float(entry.get("last_working_at") or 0.0) > 0.0)
            )

            if is_attention:
                bucket = "needs_attention"
                rank = 0
                visible = True
            elif is_working:
                bucket = "working"
                rank = 1
                visible = True
            elif is_unread:
                bucket = "unread_done"
                rank = 2
                visible = True
            elif pinned:
                bucket = "pinned"
                rank = 3
                visible = True
            elif is_recent:
                bucket = "recent"
                rank = 4
                visible = True
            else:
                bucket = "idle_hidden"
                rank = 5
                visible = False

            counts[bucket] += 1
            items[pid] = {
                "pane_id": pid,
                "task_summary": ev["task_summary"],
                "step_progress": ev["step_progress"] if is_working else "",
                "active_step": ev["active_step"] if is_working else "",
                "latest_user_id": ev["latest_user_id"],
                "bucket": bucket,
                "rank": rank,
                "visible": visible,
                "unread": is_unread,
                "pinned": pinned,
                "dismissed": dismissed,
                "has_active_queue": has_queue,
                "last_activity_at": int(last_activity_at) if last_activity_at > 0 else 0,
                "last_completed_at": int(last_completed_at) if last_completed_at > 0 else 0,
            }

        return {
            "ok": True,
            "generated_at": int(ts),
            "recent_window_seconds": self.recent_window_seconds,
            "counts": counts,
            "panes": items,
        }


__all__ = [
    "AgentBoardService",
    "AgentBoardStore",
    "RECENT_SEEN_WINDOW_SECONDS",
    "clean_task_prompt",
    "is_trivial_reply",
    "pick_task_summary_from_messages",
    "truncate_summary",
]
