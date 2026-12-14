"""Runtime-neutral Grok contract facade over ~/.grok session history."""

from __future__ import annotations

from services.transcript_io import bounded_lines

from collections import OrderedDict
from collections.abc import Sequence
from datetime import datetime, timezone
import json
from pathlib import Path
import re
from threading import Lock
from urllib.parse import quote, unquote

from runtime.models import RuntimePane, RuntimeStatus

from .base import SessionRef, normalized_status, strip_user_noise


_GROK_SESSION_ID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


def _grok_session_id(value: str) -> str:
    session_id = str(value or "").strip()
    if (
        not _GROK_SESSION_ID_RE.fullmatch(session_id)
        or session_id in {".", ".."}
        or Path(session_id).name != session_id
    ):
        raise ValueError("invalid Grok session id")
    return session_id


_GROK_SESSION_DIR_SCAN_LIMIT = 256


def _encode_cwd(cwd: str) -> str:
    """Match Grok CLI session directory naming: percent-encode the launch cwd.

    Grok keys folders by the path string it was started with and does not
    resolve symlinks. A launch path of ``float-coins -> hover`` is stored as
    ``float-coins``, not the resolved ``hover`` directory.
    """
    path = str(Path(str(cwd or "").strip()).expanduser())
    return quote(path, safe="")


def _cwd_encoding_candidates(cwd: str) -> list[str]:
    raw = str(cwd or "").strip()
    if not raw:
        return []
    seen: list[str] = []
    expanded = str(Path(raw).expanduser())
    resolved = ""
    try:
        resolved = str(Path(raw).expanduser().resolve())
    except (OSError, RuntimeError):
        resolved = ""
    for value in (raw, expanded, resolved):
        if not value:
            continue
        encoded = quote(value, safe="")
        if encoded not in seen:
            seen.append(encoded)
    return seen


def _safe_session_dir(sessions_root: Path, directory: Path) -> Path | None:
    try:
        root = sessions_root.resolve()
        resolved = directory.resolve()
    except (OSError, RuntimeError):
        return None
    if resolved.is_dir() and resolved.is_relative_to(root):
        return resolved
    return None


def _session_dir_name(session_id: str) -> str | None:
    name = str(session_id or "").strip()
    if not name or name in {".", ".."} or Path(name).name != name:
        return None
    return name


def _locate_session_dir(sessions_root: Path, cwd: str, session_id: str) -> Path | None:
    clean_id = _session_dir_name(session_id)
    if clean_id is None:
        return None
    for encoded in _cwd_encoding_candidates(cwd):
        found = _safe_session_dir(sessions_root, sessions_root / encoded / clean_id)
        if found is not None:
            return found
    try:
        target = Path(cwd).expanduser().resolve()
    except (OSError, RuntimeError, ValueError):
        return None
    try:
        children = list(sessions_root.iterdir())
    except OSError:
        return None
    for child in children[:_GROK_SESSION_DIR_SCAN_LIMIT]:
        if not child.is_dir():
            continue
        try:
            alias = Path(unquote(child.name)).expanduser().resolve()
        except (OSError, RuntimeError, ValueError):
            continue
        if alias != target:
            continue
        found = _safe_session_dir(sessions_root, child / clean_id)
        if found is not None:
            return found
    return None


def _session_dir_from_id(cwd: str, session_id: str) -> Path | None:
    """Resolve only the exact Herdr-reported Grok session under the pane cwd."""
    try:
        sessions_root = (Path("~/.grok").expanduser().resolve() / "sessions").resolve()
        return _locate_session_dir(sessions_root, cwd, _grok_session_id(session_id))
    except (OSError, RuntimeError, ValueError):
        return None


def grok_resume_command(session_id: str) -> str:
    return f"grok --resume {_grok_session_id(session_id)}"


def _content_to_text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        parts: list[str] = []
        for item in value:
            if isinstance(item, str):
                text = item.strip()
            elif isinstance(item, dict):
                # reasoning summary_text blocks
                if item.get("type") in {"summary_text", "text"}:
                    text = str(item.get("text") or "").strip()
                else:
                    text = str(item.get("text") or item.get("content") or "").strip()
            else:
                text = str(item).strip()
            if text:
                parts.append(text)
        return "\n".join(parts).strip()
    if isinstance(value, dict):
        return str(value.get("text") or value.get("content") or "").strip()
    return str(value).strip()


def _tool_call_subject(call: dict) -> str:
    """Build a short activity subject from a Grok tool_call record."""
    name = str(call.get("name") or "").strip()
    args = call.get("arguments")
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except json.JSONDecodeError:
            args = {"_raw": args}
    if not isinstance(args, dict):
        args = {}

    # Prefer human-readable fields used by Grok Build tools.
    for key in (
        "path",
        "target_file",
        "file_path",
        "command",
        "query",
        "url",
        "pattern",
        "description",
        "prompt",
    ):
        val = args.get(key)
        if val is None:
            continue
        s = str(val).strip().replace("\n", " ")
        if not s:
            continue
        if len(s) > 96:
            s = s[:95] + "…"
        return f"{name} {s}".strip() if name else s

    if name:
        return name
    return "tool"


def _active_session_dir(cwd: str, pid: int) -> Path | None:
    """Resolve a Grok session only when the live pane process owns it.

    Multiple Grok panes commonly share a cwd. Picking the newest directory for
    that cwd leaks one pane's transcript into every sibling pane, so PID and cwd
    must both match Grok's live-session registry.
    """
    grok_root = Path("~/.grok").expanduser().resolve()
    sessions_root = grok_root / "sessions"
    active_file = grok_root / "active_sessions.json"
    if not cwd or pid <= 0 or not sessions_root.is_dir() or not active_file.is_file():
        return None

    try:
        if active_file.stat().st_size > 2 * 1024 * 1024:
            return None
        payload = json.loads(active_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    rows = payload if isinstance(payload, list) else []
    try:
        target_cwd = Path(cwd).expanduser().resolve()
    except (OSError, RuntimeError):
        return None
    for row in rows:
        if not isinstance(row, dict):
            continue
        row_cwd_raw = str(row.get("cwd") or "").strip()
        try:
            row_pid = int(row.get("pid") or 0)
            row_cwd = Path(row_cwd_raw).expanduser().resolve()
        except (TypeError, ValueError, OSError, RuntimeError):
            continue
        if row_pid != pid or row_cwd != target_cwd:
            continue
        session_id = str(row.get("session_id") or "").strip()
        if not session_id or Path(session_id).name != session_id or session_id in {".", ".."}:
            return None
        found = _locate_session_dir(sessions_root, row_cwd_raw or cwd, session_id)
        if found is None and row_cwd_raw and row_cwd_raw != cwd:
            found = _locate_session_dir(sessions_root, cwd, session_id)
        return found
    return None


def _tail_bytes(path: Path, max_bytes: int) -> bytes:
    """Read the last ``max_bytes`` of a file without loading the whole thing."""
    try:
        with path.open("rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            if size <= max_bytes:
                fh.seek(0)
                return fh.read()
            fh.seek(size - max_bytes)
            raw = fh.read()
            # Drop partial first line after a mid-file seek.
            nl = raw.find(b"\n")
            if nl >= 0:
                raw = raw[nl + 1 :]
            return raw
    except OSError:
        return b""


def _quick_session_update(line: str) -> str:
    """Extract sessionUpdate without full JSON parse when possible.

    Accepts both compact (``"sessionUpdate":"tool_call"``) and spaced
    (``"sessionUpdate": "tool_call"``) JSON encodings.
    """
    key = '"sessionUpdate"'
    i = line.find(key)
    if i < 0:
        return ""
    j = i + len(key)
    # Skip whitespace, colon, whitespace.
    n = len(line)
    while j < n and line[j] in " \t":
        j += 1
    if j >= n or line[j] != ":":
        return ""
    j += 1
    while j < n and line[j] in " \t":
        j += 1
    if j >= n or line[j] != '"':
        return ""
    j += 1
    end = line.find('"', j)
    if end < 0:
        return ""
    return line[j:end]


def _timestamp_seconds(value: object) -> float | None:
    """Normalize Grok epoch seconds/milliseconds or ISO timestamps."""
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        text = str(value).strip()
        if not text:
            return None
        try:
            parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp()
    if number > 100_000_000_000:
        number /= 1000.0
    return number


def _latest_user_turn_cursor(raw_lines: Sequence[str]) -> str:
    """Return an append-stable receipt for the newest Grok User record.

    Grok history rows commonly omit ids and timestamps, so the absolute JSONL
    line number is the only durable per-turn identity available. Scan from the
    end of the already-loaded history and keep this independent from the
    bounded projection window: a long tool run can push the User row thousands
    of records outside the newest transcript page.
    """
    for index in range(len(raw_lines) - 1, -1, -1):
        line = raw_lines[index]
        if '"user"' not in line and '"human"' not in line:
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(record, dict):
            continue
        kind = str(record.get("type") or record.get("role") or "").lower()
        if kind not in {"user", "human"}:
            continue
        text = _content_to_text(
            record.get("content") if "content" in record else record.get("text")
        )
        if not strip_user_noise(text):
            continue
        record_id = str(record.get("id") or "").strip()
        return f"id:{record_id}" if record_id else f"line:{index + 1}"
    return ""


def _stop_owns_history_tail(stop: dict, history_path: Path) -> bool:
    """Reject a stop event when chat history was appended after that stop."""
    stop_seconds = _timestamp_seconds(stop.get("ts"))
    if stop_seconds is None:
        return True
    try:
        history_seconds = history_path.stat().st_mtime_ns / 1_000_000_000
    except OSError:
        return True
    return history_seconds <= stop_seconds + 0.05


_GROK_STOP_SYSTEM = {
    "cancelled": {
        "severity": "info",
        "code": "interrupted",
        "family": "interrupted",
        "text": "对话已停止，输出已结束。",
    },
    "error": {
        "severity": "error",
        "code": "error",
        "family": "error",
        "text": "Grok 报错，本轮已结束。",
    },
    "rate_limit": {
        "severity": "warning",
        "code": "rate_limit",
        "family": "rate_limit",
        "text": "已触达用量限制（rate limit）。",
    },
}


def _extract_finals_from_updates(updates_path: Path, max_finals: int = 40, *, history_state: dict | None = None) -> tuple[list[dict], str, list[dict]]:
    """Pull final assistant prose + system stop events from updates.jsonl.

    Grok streams the user-visible final reply as ``agent_message_chunk`` events
    *after* the last tool call of a turn, then emits ``turn_completed``.  Those
    final blobs are often **not** written as standalone assistant rows in
    ``chat_history.jsonl`` (only intermediate narrations + tool_calls are).

    Algorithm: reset the part buffer on any tool_call / tool_call_update; on
    turn_completed flush joined parts as a final; also surface the live buffer
    for an in-progress trailing reply.

    Returns ``(finals, tail_state, system_events)`` where ``tail_state`` is one of:
    ``started`` (new prompt accepted), ``tool`` (mid tool-loop),
    ``message`` (streaming agent text after tools),
    ``done`` (last event was turn_completed end_turn), ``cancelled`` / ``error`` /
    ``rate_limit`` (abnormal stop), or ``""``.

    ``updates.jsonl`` routinely grows to hundreds of MB (tool_call_update embeds
    full tool output).  We only tail-read a recent window and skip full JSON
    parse for tool rows.
    """
    if not updates_path.is_file():
        return [], "", []
    # ~16MB covers multi-turn finals even when recent tool dumps are huge.
    raw = _tail_bytes(updates_path, 16_000_000)
    if not raw:
        return [], "", []
    try:
        text = raw.decode("utf-8", errors="replace")
    except Exception:
        return [], "", []

    finals: list[dict] = []
    system_events: list[dict] = []
    parts: list[str] = []
    last_ts: object = None
    tail_state = ""
    last_prompt_id = ""

    for line in text.splitlines():
        if not line or line[0] not in "{":
            continue
        # Fast path: ignore bulky tool rows without json.loads.
        su = _quick_session_update(line)
        if su in {"tool_call", "tool_call_update"}:
            parts = []
            tail_state = "tool"
            continue
        if su not in {"agent_message_chunk", "turn_completed", "hook_execution", "rewind_marker"}:
            continue
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(record, dict):
            continue
        update = ((record.get("params") or {}).get("update")) or {}
        if not isinstance(update, dict):
            continue
        su = str(update.get("sessionUpdate") or su)
        ts = record.get("timestamp") or record.get("ts")
        prompt_id = str(update.get("prompt_id") or last_prompt_id or "")

        if su == "rewind_marker":
            # chat_history is rewritten by native rewind; old update finals
            # must never be grafted back into the remaining conversation.
            finals.clear()
            system_events.clear()
            parts.clear()
            last_prompt_id = ""
            tail_state = "done"
            if history_state is not None:
                meta = (record.get("params") or {}).get("_meta") or {}
                history_state["revision"] = "grok:rewind:" + str(meta.get("eventId") or update.get("created_at") or ts)
            continue

        if su == "hook_execution":
            event_name = str(update.get("event_name") or "").strip().lower()
            if event_name == "user_prompt_submit":
                parts = []
                if prompt_id:
                    last_prompt_id = prompt_id
                tail_state = "started"
            continue

        if su == "agent_message_chunk":
            content = update.get("content") or {}
            chunk = ""
            if isinstance(content, dict):
                chunk = str(content.get("text") or "").strip()
            elif isinstance(content, str):
                chunk = content.strip()
            if chunk:
                parts.append(chunk)
                last_ts = ts
                tail_state = "message"
            continue

        if su == "turn_completed":
            joined = "".join(parts).strip()
            parts = []
            stop_reason = str(update.get("stop_reason") or "end_turn").strip().lower()
            if prompt_id:
                last_prompt_id = prompt_id
            if joined and stop_reason in {"", "end_turn", "stop"}:
                finals.append({"text": joined, "ts": last_ts or ts, "live": False})
            meta = _GROK_STOP_SYSTEM.get(stop_reason)
            if meta:
                system_events.append({
                    "ts": ts,
                    "prompt_id": prompt_id or last_prompt_id,
                    "stop_reason": stop_reason,
                    **meta,
                })
                tail_state = stop_reason
            else:
                tail_state = "done"
            continue

    # Live trailing reply (tools done, still streaming / awaiting turn_completed).
    live = "".join(parts).strip()
    if live:
        finals.append({"text": live, "ts": last_ts, "live": True})
        tail_state = "message"

    if len(finals) > max_finals:
        finals = finals[-max_finals:]
    if len(system_events) > max_finals:
        system_events = system_events[-max_finals:]
    return finals, tail_state, system_events


def _assistant_text_covered(final_text: str, messages: list[dict]) -> bool:
    """True if this final reply is already present as assistant prose.

    Important for live streaming: a *shorter* prefix already in the transcript
    does **not** count as covered — the UI must keep receiving longer tails of
    the same reply. Only treat as covered when body fully contains the final
    (or is essentially the same length).
    """
    final = (final_text or "").strip()
    if not final:
        return True
    head = final[:80]
    tail = final[-80:] if len(final) > 80 else final
    for msg in messages:
        if str(msg.get("role") or "") != "assistant":
            continue
        if str(msg.get("kind") or "") not in {"text", ""}:
            continue
        body = str(msg.get("text") or "").strip()
        if not body:
            continue
        # Exact or body already has the full final.
        if body == final or final in body:
            return True
        # Streaming growth: body is a strict prefix of final → NOT covered yet.
        if final.startswith(body) and len(final) > len(body):
            return False
        # Body is longer and starts with final → already supersedes.
        if body.startswith(final):
            return True
        # Near-complete match by length (avoid re-adding after tiny whitespace diffs).
        if head and head in body and len(body) >= max(len(final) - 8, int(len(final) * 0.95)):
            return True
        if len(final) > 120 and tail and tail in body and len(body) >= max(len(final) - 8, int(len(final) * 0.95)):
            return True
    return False


def _segment_needs_final_prose(segment: list[dict]) -> bool:
    """True when a user→… segment ends on tools / short intermediate text."""
    for msg in reversed(segment):
        role = str(msg.get("role") or "").lower()
        kind = str(msg.get("kind") or "").lower()
        text = str(msg.get("text") or "").strip()
        if kind in {"thinking", "reasoning"}:
            continue
        if role == "user":
            return True
        if kind in {"tool_use", "tool_result"} or role == "tool":
            return True
        if role == "assistant" and kind in {"text", ""}:
            # Short intermediate narrations are not the final reply.
            return len(text) < 120
        # Unknown → keep scanning
    return True


def _make_final_msg(item: dict, seq: int) -> dict:
    return {
        "id": f"grok-final-{seq}",
        "role": "assistant",
        "kind": "text",
        "text": str(item.get("text") or "").strip(),
        "ts": item.get("ts"),
        "source": "grok_updates",
    }


def _merge_update_finals(
    messages: list[dict],
    finals: list[dict],
    tail_state: str = "",
) -> list[dict]:
    """Insert the latest missing final assistant reply from updates.jsonl.

    Grok often omits the turn-closing prose from ``chat_history.jsonl``.

    - ``done`` / ``message``: close the open tail (last user turn) with the
      newest unrecovered final / live stream.
    - ``tool``: the active turn is mid tool-loop — do **not** graft a completed
      final onto it; still backfill the **previous** turn if that one is missing
      its closing prose (so history stays complete while a new turn runs).
    """
    if not finals:
        return messages

    out = list(messages)
    item = finals[-1]
    text = str(item.get("text") or "").strip()
    if not text:
        return out

    # Live stream extension: replace the last grok_updates assistant row when
    # the new final is a longer continuation (same turn, growing chunks).
    for i in range(len(out) - 1, -1, -1):
        msg = out[i]
        if str(msg.get("role") or "") != "assistant":
            if str(msg.get("role") or "").lower() == "user":
                break
            continue
        if str(msg.get("kind") or "") not in {"text", ""}:
            continue
        existing = str(msg.get("text") or "").strip()
        if not existing:
            continue
        is_updates = str(msg.get("source") or "") == "grok_updates"
        if text == existing:
            return out
        if text.startswith(existing) and len(text) > len(existing):
            # Prefer updating the streamed updates row; also upgrade a short
            # intermediate chat_history narration if it is a pure prefix.
            if is_updates or len(existing) < 120:
                upgraded = _make_final_msg(item, i)
                upgraded["id"] = str(msg.get("id") or upgraded["id"])
                out[i] = upgraded
                return out
        break

    missing = [
        f
        for f in finals
        if str(f.get("text") or "").strip()
        and not _assistant_text_covered(str(f.get("text") or ""), out)
    ]
    if not missing:
        return out

    user_idxs = [i for i, m in enumerate(out) if str(m.get("role") or "").lower() == "user"]
    item = missing[-1]
    text = str(item.get("text") or "").strip()
    if not text:
        return out

    if tail_state in {"started", "tool"}:
        # Backfill previous turn only.
        if len(user_idxs) >= 2:
            prev_start, prev_end = user_idxs[-2], user_idxs[-1]
            if _segment_needs_final_prose(out[prev_start:prev_end]):
                out.insert(prev_end, _make_final_msg(item, len(out)))
        return out

    # Past tool-loop (streaming final or turn_completed): close open tail.
    start = user_idxs[-1] if user_idxs else 0
    if not _segment_needs_final_prose(out[start:]):
        return out
    out.append(_make_final_msg(item, len(out)))
    return out


class GrokBackend:
    backend_id = "grok"

    def __init__(self) -> None:
        self._session_path_cache: OrderedDict[tuple[str, int], dict] = OrderedDict()
        self._session_path_cache_lock = Lock()

    def detect(self, pane: RuntimePane, process_evidence: Sequence[str] = ()) -> float:
        evidence = " ".join((pane.command, pane.backend, *process_evidence)).lower()
        return 1.0 if "grok" in evidence else 0.0

    def _process_session_dir(self, cwd: str, raw_pid: object) -> Path | None:
        """Resolve the session currently owned by one exact Grok process."""
        try:
            pid = int(raw_pid or 0)
            if pid <= 0:
                return None
            key = (str(Path(cwd).expanduser().resolve()), pid)
            active_file = Path("~/.grok/active_sessions.json").expanduser().resolve()
            try:
                stat = active_file.stat()
                signature = (int(stat.st_ino), int(stat.st_size), int(stat.st_mtime_ns))
            except OSError:
                signature = ()
            with self._session_path_cache_lock:
                cached = self._session_path_cache.get(key)
            cached_path = Path(str((cached or {}).get("path") or ""))
            if cached and tuple(cached.get("signature") or ()) == signature and cached_path.is_dir():
                with self._session_path_cache_lock:
                    if key in self._session_path_cache:
                        self._session_path_cache.move_to_end(key)
                return cached_path
            directory = _active_session_dir(cwd, pid)
            if directory is not None:
                with self._session_path_cache_lock:
                    self._session_path_cache[key] = {
                        "signature": signature,
                        "path": str(directory),
                    }
                    self._session_path_cache.move_to_end(key)
                    while len(self._session_path_cache) > 128:
                        self._session_path_cache.popitem(last=False)
            return directory
        except (OSError, TypeError, ValueError):
            return None

    def resolve_session(self, pane: RuntimePane) -> SessionRef | None:
        # Prefer Herdr-reported agent_session path when present.
        if pane.agent_session_kind == "path" and pane.agent_session_value:
            path = Path(pane.agent_session_value).expanduser().resolve()
            root = Path("~/.grok").expanduser().resolve()
            if path.exists() and path.is_relative_to(root):
                directory = path if path.is_dir() else path.parent
                history = path if path.is_file() else directory / "chat_history.jsonl"
                return SessionRef(
                    backend=self.backend_id,
                    session_id=directory.name,
                    session_dir=str(directory),
                    cwd=pane.cwd,
                    chat_history=str(history),
                    updates=str(directory / "updates.jsonl"),
                )

        # A long-lived Grok process can switch its active native session while
        # Herdr still reports the launch/resume id. The process registry is the
        # exact live binding, so prefer its PID+cwd row when available.
        directory = None
        process_id = pane.agent_process_id
        if not process_id and pane.agent_session_kind == "process":
            process_id = pane.agent_session_value
        if process_id:
            directory = self._process_session_dir(pane.cwd, process_id)

        # Keep the exact Herdr id as a safe fallback while the Grok registry is
        # absent or between atomic updates. Never scan by cwd/newest timestamp.
        if directory is None and pane.agent_session_kind == "id" and pane.agent_session_value:
            directory = _session_dir_from_id(pane.cwd, pane.agent_session_value)
        if directory is None:
            return None
        history = directory / "chat_history.jsonl"
        return SessionRef(
            backend=self.backend_id,
            session_id=directory.name,
            session_dir=str(directory),
            cwd=pane.cwd,
            chat_history=str(history),
            updates=str(directory / "updates.jsonl"),
        )

    def read_transcript(
        self,
        session: SessionRef,
        cursor: str | None = None,
        limit: int = 80,
        before: int = 0,
    ) -> dict:
        from agent_backends.base import page_transcript_messages

        path = Path(session.chat_history)
        if not path.is_file():
            return {
                "messages": [],
                "cursor": cursor,
                "user_turn_cursor": "",
                "has_more_before": False,
                "before": before,
                "source": "unavailable",
            }
        raw_lines, history_truncated = bounded_lines(path)
        latest_user_receipt = _latest_user_turn_cursor(raw_lines)
        take = max(1, min(int(limit or 80), 300))
        skip = max(0, int(before or 0))
        need = take + skip
        # Read a wider tail: many lines are reasoning/tool_result noise.
        window = max(need * 10, need, 400)
        scan = raw_lines[-window:] if len(raw_lines) > window else raw_lines
        scanned_full = len(scan) >= len(raw_lines)
        messages: list[dict] = []
        msg_i = 0

        def push(role: str, kind: str, text: str, *, ts=None, mid: str | None = None, **extra):
            nonlocal msg_i
            body = (text or "").strip()
            if not body and kind not in {"tool_use"}:
                return
            msg_i += 1
            row = {
                "id": mid or f"grok-{msg_i}",
                "role": role,
                "kind": kind,
                "text": body,
                "ts": ts,
            }
            row.update(extra)
            messages.append(row)

        for index, line in enumerate(scan):
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(record, dict):
                continue
            kind_raw = str(record.get("type") or record.get("role") or "").lower()
            text = _content_to_text(record.get("content") if "content" in record else record.get("text"))
            ts = record.get("timestamp") or record.get("ts")

            # System prompt / empty reasoning never belong in the chat UI.
            if kind_raw == "system":
                continue
            if kind_raw in {"reasoning", "thinking"} and not text:
                summary = _content_to_text(record.get("summary"))
                if not summary:
                    continue
                push("assistant", "thinking", summary, ts=ts, mid=str(record.get("id") or f"grok-r-{index}"))
                continue

            if kind_raw in {"user", "human"}:
                text = strip_user_noise(text)
                if text:
                    push("user", "text", text, ts=ts, mid=str(record.get("id") or f"grok-u-{index}"))
                continue

            if kind_raw in {"assistant", "ai", "model"}:
                # Project tool_calls as tool_use rows for the activity timeline.
                tool_calls = record.get("tool_calls") or []
                if isinstance(tool_calls, list):
                    for ti, call in enumerate(tool_calls):
                        if not isinstance(call, dict):
                            continue
                        subject = _tool_call_subject(call)
                        call_id = str(call.get("id") or f"grok-tc-{index}-{ti}")
                        push(
                            "assistant",
                            "tool_use",
                            subject,
                            ts=ts,
                            mid=call_id,
                            tool=str(call.get("name") or "tool"),
                        )
                if text:
                    push(
                        "assistant",
                        "text",
                        text,
                        ts=ts,
                        mid=str(record.get("id") or f"grok-a-{index}"),
                    )
                continue

            if kind_raw in {"tool_result", "tool", "function_call_output"}:
                if not text:
                    continue
                if len(text) > 4000:
                    text = text[:4000] + "\n…(truncated)"
                push(
                    "tool",
                    "tool_result",
                    text,
                    ts=ts,
                    mid=str(record.get("tool_call_id") or record.get("id") or f"grok-tr-{index}"),
                )
                continue

            if kind_raw in {"reasoning", "thinking"}:
                text = text or _content_to_text(record.get("summary"))
                if text:
                    push("assistant", "thinking", text, ts=ts, mid=str(record.get("id") or f"grok-th-{index}"))
                continue

            # Unknown records with plain text still surface as assistant.
            if text:
                push("assistant", "text", text, ts=ts, mid=str(record.get("id") or f"grok-x-{index}"))

        # Critical: merge final replies that only live in updates.jsonl.
        # Only attach on the live tail page (before=0) so older pages stay pure history.
        updates_path = Path(session.updates) if session.updates else path.parent / "updates.jsonl"
        finals: list[dict] = []
        system_stops: list[dict] = []
        tail_state = ""
        history_state = {"revision": "grok:none"}
        finals, tail_state, system_stops = _extract_finals_from_updates(updates_path, history_state=history_state)
        if skip == 0:
            # Stop rows are a live-tail notice. Historical cancellations must
            # not be appended after newer successful turns as if they happened
            # now; only surface the stop that still owns the current tail.
            current_stops: list[dict] = []
            if tail_state in {"cancelled", "error", "rate_limit"}:
                current_stops = [
                    stop for stop in reversed(system_stops)
                    if str(stop.get("stop_reason") or "") == tail_state
                ][:1]
            if current_stops and not _stop_owns_history_tail(current_stops[0], path):
                # A new prompt reached chat_history before its first update
                # event. Do not graft the previous stop/final onto that turn.
                current_stops = []
                finals = []
                tail_state = ""
            messages = _merge_update_finals(messages, finals, tail_state)
            for stop in current_stops:
                messages.append({
                    "id": f"grok-sys-{stop.get('prompt_id') or stop.get('code') or 'stop'}",
                    "role": "system",
                    "kind": "system_event",
                    "text": str(stop.get("text") or "会话状态已更新"),
                    "ts": stop.get("ts"),
                    "severity": stop.get("severity") or "info",
                    "code": stop.get("code") or "system_event",
                    "backend": "grok",
                    "source": "grok_updates",
                    "event_family": stop.get("family") or stop.get("code") or "",
                    "raw_text": str(stop.get("stop_reason") or ""),
                })

        page, has_more, next_before = page_transcript_messages(messages, limit=take, before=skip)
        if not scanned_full and not has_more:
            has_more = len(raw_lines) > window

        cursor_bits = [str(path.stat().st_size)]
        try:
            if updates_path.is_file():
                cursor_bits.append(str(updates_path.stat().st_size))
        except OSError:
            pass

        failure = next((m for m in reversed(messages) if m.get("kind") == "system_event" and m.get("code") in {"error", "rate_limit"}), None) if tail_state in {"error", "rate_limit"} else None
        # A failed settled request is distinct from a successful idle turn.
        if tail_state in {"started", "tool", "message"}:
            busy_status = "working"
            busy = True
        elif tail_state in {"done", "cancelled", "error", "rate_limit", "end_turn"}:
            busy_status = "blocked" if failure else "idle"
            busy = False
        else:
            busy_status = "unknown"
            busy = False

        return {
            "messages": page,
            "cursor": "-".join(cursor_bits),
            "user_turn_cursor": latest_user_receipt,
            "has_more_before": has_more,
            "before": skip,
            "next_before": next_before,
            "source": "grok_history+updates" if finals else "grok_history",
            "session_id": session.session_id,
            "captured_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "history_truncated": history_truncated,
            "history_revision": history_state["revision"],
            "finals_recovered": sum(1 for m in page if m.get("source") == "grok_updates"),
            "state": {
                "status": busy_status,
                "error": failure,
                "ui_status": busy_status,
                "busy": busy,
                "tail": tail_state,
            },
        }

    def read_hud(self, session: SessionRef) -> dict:
        """Live context from session signals.json (same source as terminal status bar).

        Terminal shows e.g. ``279K / 500K`` from:
        ``signals.json`` → ``contextTokensUsed`` / ``contextWindowTokens``.
        """
        model_id = ""
        model_alias = ""
        context_used = None
        context_total = 500_000
        pct = None
        source = "default"

        session_dir = Path(session.session_dir or "")
        if not session_dir.is_dir():
            # chat_history → parent session folder
            hist = Path(session.chat_history or "")
            if hist.is_file():
                session_dir = hist.parent

        # 1) Prefer signals.json (authoritative live HUD, matches terminal)
        signals_path = session_dir / "signals.json" if session_dir.is_dir() else None
        if signals_path and signals_path.is_file():
            try:
                sig = json.loads(signals_path.read_text(encoding="utf-8", errors="replace") or "{}")
                if isinstance(sig, dict):
                    if sig.get("contextTokensUsed") is not None:
                        context_used = int(sig["contextTokensUsed"])
                        source = "signals"
                    if sig.get("contextWindowTokens") is not None:
                        context_total = int(sig["contextWindowTokens"])
                    if sig.get("contextWindowUsage") is not None and context_used is None:
                        # percent only
                        try:
                            pct = float(sig["contextWindowUsage"])
                        except (TypeError, ValueError):
                            pass
                    mid = str(sig.get("primaryModelId") or "").strip()
                    if mid:
                        model_id = mid
                    models_used = sig.get("modelsUsed")
                    if isinstance(models_used, list) and models_used and not mid:
                        model_id = str(models_used[-1])
            except Exception:  # noqa: BLE001
                pass

        # 2) summary.json for model id
        summary_path = session_dir / "summary.json" if session_dir.is_dir() else None
        if summary_path and summary_path.is_file():
            try:
                sm = json.loads(summary_path.read_text(encoding="utf-8", errors="replace") or "{}")
                if isinstance(sm, dict):
                    mid = str(
                        sm.get("current_model_id")
                        or (sm.get("info") or {}).get("model")
                        or ""
                    ).strip()
                    if mid:
                        model_id = mid
            except Exception:  # noqa: BLE001
                pass

        # 3) models_cache → pretty name + default window
        try:
            cache = Path.home() / ".grok" / "models_cache.json"
            if cache.is_file():
                data = json.loads(cache.read_text(encoding="utf-8", errors="replace") or "{}")
                models = data.get("models") if isinstance(data, dict) else None
                entry = models.get(model_id) if isinstance(models, dict) else None
                if isinstance(entry, dict):
                    info = entry.get("info") if isinstance(entry.get("info"), dict) else entry
                    name = str(info.get("name") or info.get("system_prompt_label") or "").strip()
                    if name:
                        model_alias = name
                    if context_total in (None, 500_000) and info.get("context_window") is not None:
                        try:
                            context_total = int(info["context_window"])
                        except (TypeError, ValueError):
                            pass
        except Exception:  # noqa: BLE001
            pass

        # 4) Fallback: updates.jsonl tail _meta.totalTokens (expensive file; only if signals missing)
        if context_used is None and session.updates:
            try:
                up = Path(session.updates)
                if up.is_file():
                    raw = _tail_bytes(up, 512_000)
                    for line in reversed(raw.decode("utf-8", errors="replace").splitlines()):
                        if "totalTokens" not in line:
                            continue
                        try:
                            rec = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        meta = (rec.get("params") or {}).get("_meta") if isinstance(rec, dict) else None
                        if isinstance(meta, dict) and meta.get("totalTokens") is not None:
                            context_used = int(meta["totalTokens"])
                            source = "updates_meta"
                            break
            except Exception:  # noqa: BLE001
                pass

        if model_alias in {"grok", "Grok", model_id} or not model_alias:
            low = str(model_id).lower()
            if "4.5" in low or low in {"grok-4-5", "grok-4.5"}:
                model_alias = "Grok 4.5"
            elif low.startswith("grok"):
                model_alias = model_id.replace("-", " ").title()
            else:
                model_alias = model_id or "Grok"

        if context_used is not None and context_total:
            pct = round(min(100.0, max(0.0, 100.0 * context_used / max(context_total, 1))), 1)

        return {
            "backend": self.backend_id,
            "session_id": session.session_id,
            "model": model_id,
            "model_alias": model_alias,
            "context_used": context_used,
            "context_total": context_total,
            "context_pct": pct,
            "context_window": context_total,
            "source": source,
            "available": context_used is not None or bool(model_alias),
        }

    def build_new_command(self, cwd: str) -> str:
        return "grok"

    def build_resume_command(self, session_id: str) -> str:
        return grok_resume_command(session_id)

    def normalize_status(self, runtime_status: RuntimeStatus, transcript_evidence: dict | None = None) -> RuntimeStatus:
        return normalized_status(runtime_status, transcript_evidence)

    def list_commands(self) -> list[dict]:
        from agent_backends.slash_commands import list_grok_commands

        return list_grok_commands()


BACKEND = GrokBackend()
