"""Durable backend turn-completion cursors for the Herdr queue."""

from __future__ import annotations

import hashlib
import json
import time
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock

from agent_backends.codex_outcomes import terminal_error, latest_terminal_error
from agent_backends.base import strip_user_noise
from agent_backends.kimi import kimi_event, kimi_failure_projection
from agent_backends.registry import build_default_registry
from runtime.models import RuntimePane
from services import queue_completion_opencode as opencode_completion, transcript_io
from services.transcript_io import _origin_offset
from services.queue_completion_kimi import (
    completion_from_records as kimi_completion_from_records,
    user_prompt_texts as _kimi_user_prompt_texts,
)
from services.queue_completion_agy import (
    completion_from_records as agy_completion_from_records,
    user_prompt_texts as _agy_user_prompt_texts,
)


COMPLETION_SCAN_BYTES = 4 * 1024 * 1024
ACTIVE_TURN_SCAN_BYTES = 16 * 1024 * 1024
ACTIVITY_SCAN_BYTES = 512 * 1024
ACTIVITY_CACHE_ENTRIES = 64
SESSION_PATH_RERESOLVE_SECONDS = 30.0
_ACTIVITY_RECORD_END_OFFSET = "__remote_code_activity_end_offset"
_backends = build_default_registry()
_activity_cache: OrderedDict[tuple[str, str], dict] = OrderedDict()
_activity_cache_lock = Lock()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _runtime_pane(value: dict) -> RuntimePane:
    """Convert TerminalService's public pane dict without importing a router."""
    payload = {
        "id": str(value.get("id") or value.get("pane_id") or ""),
        "runtime": str(value.get("runtime") or "herdr"),
        "runtime_session": str(value.get("runtime_session") or ""),
        "native_pane_id": str(value.get("native_pane_id") or ""),
        "workspace_id": str(value.get("workspace_id") or ""),
        "tab_id": str(value.get("tab_id") or ""),
        "cwd": str(value.get("cwd") or ""),
        "command": str(value.get("command") or ""),
        "backend": str(value.get("backend") or "unknown").lower(),
        "status": value.get("status") or "unknown",
        "status_source": str(value.get("status_source") or "runtime"),
        "revision": int(value.get("revision") or 0),
        "updated_at": str(value.get("updated_at") or _now()),
        "capabilities": tuple(value.get("capabilities") or ()),
        "label": str(value.get("label") or ""),
        "workspace_label": str(value.get("workspace_label") or ""),
        "agent_session_kind": str(value.get("agent_session_kind") or ""),
        "agent_session_value": str(value.get("agent_session_value") or ""),
        "agent_session_source": str(value.get("agent_session_source") or ""),
        "agent_process_id": str(value.get("agent_process_id") or ""),
        "agent_process_source": str(value.get("agent_process_source") or ""),
    }
    return RuntimePane(**payload)


def _completion_cursor(pane_value: dict) -> dict:
    """Capture the exact append-only file offset used as turn evidence.

    Cursors are persisted before dispatch.  Scheduler restarts therefore keep
    the same completion boundary and never fall back to a timing heuristic.
    """
    backend_id = str(pane_value.get("backend") or "").strip().lower()
    cursor = {
        "version": 1,
        "backend": backend_id,
        "session_id": "",
        "source": "",
        "path": "",
        "offset": 0,
        "device": 0,
        "inode": 0,
        "anchor": "",
    }
    try:
        backend = _backends.get(backend_id)
        session = backend.resolve_session(_runtime_pane(pane_value))
    except Exception:  # noqa: BLE001 - completion stays pending on unavailable evidence
        session = None
    if session is None:
        return cursor
    if backend_id == "opencode":
        try:
            return opencode_completion.capture(session)
        except Exception:
            return cursor
    path = Path(session.updates if backend_id == "grok" else session.chat_history)
    try:
        stat = path.stat() if path.is_file() else None
        offset = int(stat.st_size) if stat is not None else 0
    except OSError:
        stat = None
        offset = 0
    cursor.update({
        "session_id": str(session.session_id or ""),
        "source": "updates" if backend_id == "grok" else "history",
        "path": str(path),
        "offset": offset,
        "device": int(stat.st_dev) if stat is not None else 0,
        "inode": int(stat.st_ino) if stat is not None else 0,
    })
    return cursor


def _turn_boundary_cursor(pane_value: dict) -> dict:
    """Capture a durable fence for a turn that was already active.

    Unlike a queue-owned completion cursor, this fence cannot bind to the
    prompt that started the turn because that prompt predates the queue.  The
    scheduler therefore drains explicit terminal records from this offset and
    keeps the fence armed if a newer turn starts in the same append window.
    """
    cursor = _completion_cursor(pane_value)
    cursor.update({
        "boundary_active": True,
        "boundary_failure_hint": "",
    })
    return cursor


def _completion_cursor_for_scan(previous: dict, pane_value: dict) -> dict:
    """Reuse a resolved session path while Herdr reports the same identity.

    Codex ID resolution scans the session catalog. Doing that every two seconds
    was both unnecessary and capable of recreating the file-server CPU spike
    that this project already fixed elsewhere. Process-only identities are
    re-resolved: an in-process /new can rotate a session without changing PID.
    """
    if previous.get("backend") == "opencode":
        return _completion_cursor(pane_value)
    backend = str(previous.get("backend") or "").lower()
    session_id = str(previous.get("session_id") or "")
    path_text = str(previous.get("path") or "")
    pane_backend = str(pane_value.get("backend") or "").lower()
    kind = str(pane_value.get("agent_session_kind") or "")
    value = str(pane_value.get("agent_session_value") or "")
    same_identity = (
        backend in {"codex", "claude", "cursor", "grok", "kimi", "agy", "gemini"}
        and backend == pane_backend
        and bool(session_id and path_text)
        and (
            (kind == "id" and value == session_id)
            or (kind == "path" and str(Path(value).expanduser()) == path_text)
        )
    )
    if not same_identity:
        return _completion_cursor(pane_value)
    current = dict(previous)
    try:
        stat = Path(path_text).stat()
    except OSError:
        now_epoch = time.time()
        try:
            last_attempt = float(previous.get("path_resolve_attempted_at") or 0)
        except (TypeError, ValueError):
            last_attempt = 0.0
        if now_epoch - last_attempt >= SESSION_PATH_RERESOLVE_SECONDS:
            resolve_pane = pane_value
            if kind == "path" and session_id:
                resolve_pane = {
                    **pane_value,
                    "agent_session_kind": "id",
                    "agent_session_value": session_id,
                }
            resolved = _completion_cursor(resolve_pane)
            resolved_path = str(resolved.get("path") or "")
            resolved_session = str(resolved.get("session_id") or "")
            if (
                str(resolved.get("backend") or "").lower() == backend
                and (
                    (resolved_path and Path(resolved_path).is_file())
                    or (resolved_session and resolved_session != session_id)
                )
            ):
                resolved["path_resolve_attempted_at"] = now_epoch
                return resolved
            current["path_resolve_attempted_at"] = now_epoch
        current.update({"offset": int(previous.get("offset") or 0), "device": 0, "inode": 0})
        return current
    current.update({
        "offset": int(stat.st_size),
        "device": int(stat.st_dev),
        "inode": int(stat.st_ino),
    })
    return current


def _decode_cursor(value: str | dict | None) -> dict:
    if isinstance(value, dict):
        return dict(value)
    try:
        parsed = json.loads(str(value or ""))
    except (TypeError, ValueError, json.JSONDecodeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _prompt_hash(text: str) -> str:
    normalized = str(text or "").strip().replace("\r\n", "\n")
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _read_jsonl_since(path: Path, offset: int) -> tuple[list[dict], int, str]:
    return transcript_io._read_jsonl_since(path, offset, COMPLETION_SCAN_BYTES)


def _read_jsonl_tail(path: Path, max_bytes: int = ACTIVE_TURN_SCAN_BYTES, *, include_offsets=False):
    return transcript_io._read_jsonl_tail(path, max_bytes, include_offsets=include_offsets)


def _active_turn_from_records(backend: str, records: list[dict]) -> bool | None:
    """Project whether the latest durable backend turn is still active."""
    active, _marker, _marker_at, _marker_offset = _activity_projection_from_records(
        backend,
        records,
    )
    return active


def _timestamp_seconds(value: object) -> float | None:
    """Normalize backend JSONL timestamps to UTC epoch seconds when possible."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        number = float(value)
    else:
        text = str(value).strip()
        if not text:
            return None
        try:
            number = float(text)
        except ValueError:
            try:
                parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
            except ValueError:
                return None
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return parsed.timestamp()
    magnitude = abs(number)
    if magnitude >= 100_000_000_000_000_000:
        return number / 1_000_000_000
    if magnitude >= 100_000_000_000_000:
        return number / 1_000_000
    if magnitude >= 100_000_000_000:
        return number / 1_000
    return number


def _activity_projection_from_records(
    backend: str,
    records: list[dict],
) -> tuple[bool | None, str, float | None, int]:
    """Project activity plus the latest decisive marker and its wall time."""
    backend_id = str(backend or "").lower()
    active: bool | None = None
    marker = ""
    marker_at: float | None = None
    marker_offset = 0
    for record in records:
        next_active: bool | None = None
        next_marker = ""
        timestamp_value = record.get("timestamp") or record.get("ts")
        if backend_id == "codex" and str(record.get("type") or "") == "event_msg":
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            event_type = str(payload.get("type") or "").lower()
            if event_type in {
                "task_started", "user_message", "agent_reasoning", "agent_message",
                "exec_command_begin", "patch_apply_begin", "web_search_begin",
                "mcp_tool_call_begin",
            }:
                next_active = True
                next_marker = event_type
            elif event_type in {"task_complete", "turn_aborted", "error", "stream_error"}:
                next_active = False
                next_marker = event_type
            timestamp_value = timestamp_value or payload.get("timestamp") or payload.get("ts")
        elif backend_id == "codex" and str(record.get("type") or "") == "response_item":
            # Automatic continuations and yielded exec/wait cells can append
            # response_item rows after the previous task_complete without a
            # fresh task_started event_msg. Those rows are current work, not
            # historical noise. Keep the turn active until a later explicit
            # terminal event closes it.
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            payload_type = str(payload.get("type") or "").lower()
            role = str(payload.get("role") or "").lower()
            if payload_type in {
                "function_call",
                "custom_tool_call",
                "mcp_tool_call",
            }:
                next_active = True
                next_marker = "tool_call"
            elif payload_type in {
                "function_call_output",
                "custom_tool_call_output",
                "mcp_tool_call_output",
            }:
                # A yielded tool output is handed back to the model; it is not
                # a completion boundary by itself.
                next_active = True
                next_marker = "tool_output"
            elif payload_type in {"reasoning", "agent_message"}:
                next_active = True
                next_marker = payload_type
            elif payload_type == "message" and role in {"assistant", "user"}:
                next_active = True
                next_marker = "user_message" if role == "user" else "agent_message"
            timestamp_value = timestamp_value or payload.get("timestamp") or payload.get("ts")
        elif backend_id == "grok":
            params = record.get("params") if isinstance(record.get("params"), dict) else {}
            update = params.get("update") if isinstance(params.get("update"), dict) else {}
            update_type = str(update.get("sessionUpdate") or "")
            if update_type in {"tool_call", "tool_call_update", "agent_message_chunk"}:
                next_active = True
                next_marker = update_type
            elif (
                update_type == "hook_execution"
                and str(update.get("event_name") or "").lower() == "user_prompt_submit"
            ):
                next_active = True
                next_marker = "user_prompt_submit"
            elif update_type == "turn_completed":
                next_active = False
                next_marker = "turn_completed"
            timestamp_value = timestamp_value or update.get("timestamp") or update.get("ts")
        elif backend_id == "claude":
            record_type = str(record.get("type") or "").lower()
            origin = record.get("origin") if isinstance(record.get("origin"), dict) else {}
            if record_type == "user" and str(origin.get("kind") or "human").lower() == "human":
                next_active = True
                next_marker = "user"
            elif record_type == "system" and str(record.get("subtype") or "").lower() == "turn_duration":
                next_active = False
                next_marker = "turn_duration"
        elif backend_id == "cursor":
            # cursor-agent live transcript: role rows open/continue a turn,
            # the explicit turn_ended marker closes it. Rows carry no
            # timestamps, so append order is the only timeline.
            record_type = str(record.get("type") or "").lower()
            role = str(record.get("role") or "").lower()
            if role in {"user", "assistant"}:
                next_active = True
                next_marker = f"{role}_message"
            elif record_type == "turn_ended":
                next_active = False
                next_marker = "turn_ended"
        elif backend_id == "kimi":
            event = kimi_event(record)
            event_type = str(event.get("type") or record.get("_name") or "").lower()
            if event_type in {
                "turn.prompt", "turn.steer", "prompt.accepted", "step.begin",
                "content.part", "tool.call", "tool.result", "step.retrying",
            }:
                next_active = True
                next_marker = event_type
            elif event_type == "step.end":
                reason = str(event.get("finishReason") or "").lower()
                next_active = reason not in {"end_turn", "completed", "stop", "filtered", "max_tokens"}
                next_marker = f"step.end:{reason or 'unknown'}"
            elif event_type in {"turn.ended", "prompt.completed", "prompt.aborted", "turn.cancel", "turn.interrupted"}:
                next_active = False
                next_marker = event_type
            timestamp_value = timestamp_value or event.get("time") or event.get("timestamp") or event.get("ts")
        elif backend_id in {"agy", "gemini"}:
            record_type = str(record.get("type") or "").upper()
            status = str(record.get("status") or "").upper()
            step_idx = record.get("step_index")
            if record_type == "USER_INPUT":
                next_active = True
                next_marker = f"user_input:{step_idx}"
            elif record_type == "ERROR_MESSAGE":
                next_active = False
                next_marker = f"error_message:{step_idx}"
            elif record_type == "PLANNER_RESPONSE":
                tool_calls = record.get("tool_calls") or []
                if status == "DONE" and not tool_calls:
                    next_active = False
                    next_marker = f"planner_done:{step_idx}"
                elif status == "ERROR":
                    next_active = False
                    next_marker = f"planner_error:{step_idx}"
                else:
                    next_active = True
                    next_marker = f"planner_step:{step_idx}"
            elif record_type == "GENERIC":
                next_active = True
                next_marker = f"tool_result:{step_idx}"
            timestamp_value = record.get("created_at")
        if next_active is None:
            continue
        active = next_active
        marker = next_marker
        marker_offset = int(record.get(_ACTIVITY_RECORD_END_OFFSET) or 0)
        parsed_at = _timestamp_seconds(timestamp_value)
        if parsed_at is not None:
            marker_at = parsed_at
    return active, marker, marker_at, marker_offset


def _activity_turn_from_records(backend: str, records: list[dict]) -> bool | None:
    """Activity-light projection with recent progress markers as busy evidence."""
    active, _marker, _marker_at, _marker_offset = _activity_projection_from_records(backend, records)
    return active


def read_session_activity(backend: str, session) -> dict:
    """Return a bounded, cached projection of the latest durable turn state.

    This is intentionally much smaller than transcript projection. It reads at
    most ``ACTIVITY_SCAN_BYTES`` from the append-only JSONL tail, never builds
    messages/HUD data, and reuses the result while the file signature is
    unchanged. Callers serving async requests must run it in a worker thread.
    """
    if backend == "opencode":
        return opencode_completion.activity(session)
    backend_id = str(backend or "").strip().lower()
    path_text = str(
        getattr(session, "updates", "")
        if backend_id == "grok"
        else getattr(session, "chat_history", "")
    ).strip()
    base = {
        "status": "unknown",
        "ui_status": "unknown",
        "busy": False,
        "evidence": "session_unavailable",
        "event": "",
        "event_at": None,
        "event_cursor": "",
        "cursor": "",
        "bounded_bytes": 0,
        "source_mtime_ns": 0,
    }
    if backend_id not in {"codex", "claude", "cursor", "grok", "kimi", "agy", "gemini"} or not path_text:
        return base

    path = Path(path_text)
    try:
        stat = path.stat()
    except OSError:
        return {**base, "evidence": "source_unavailable"}
    signature = (
        int(stat.st_dev),
        int(stat.st_ino),
        int(stat.st_size),
        int(stat.st_mtime_ns),
    )
    key = (backend_id, str(path))
    with _activity_cache_lock:
        cached = _activity_cache.get(key)
        if cached and tuple(cached.get("signature") or ()) == signature:
            _activity_cache.move_to_end(key)
            return dict(cached["payload"])

    records, truncated, read_error = _read_jsonl_tail(
        path,
        ACTIVITY_SCAN_BYTES,
        include_offsets=True,
    )
    if read_error:
        active, event, event_at, event_offset = None, "", None, 0
    else:
        active, event, event_at, event_offset = _activity_projection_from_records(backend_id, records)
    # Some backend versions omit per-record timestamps. Since these files are
    # append-only, mtime is a safe local fallback only when the decisive row is
    # still the file tail. Later unrelated rows must not make an old completion
    # appear newer than a newly observed runtime turn.
    if active is not None and event_at is None and event_offset >= int(stat.st_size):
        event_at = int(stat.st_mtime_ns) / 1_000_000_000
    event_cursor = (
        f"{int(stat.st_dev)}:{int(stat.st_ino)}:{event_offset}"
        if event_offset > 0
        else ""
    )
    if active is True:
        status = "working"
        evidence = "active_turn"
    elif active is False:
        status = "idle"
        evidence = "idle_turn"
    else:
        status = "unknown"
        evidence = read_error or ("tail_inconclusive" if truncated else "no_turn_evidence")
    failure = latest_terminal_error(records) if backend_id == "codex" and active is False else None
    if backend_id == "kimi":
        _, failure = kimi_failure_projection(records)
    elif backend_id == "grok" and active is False:
        outcome, detail, _, _ = _turn_boundary_from_records(backend_id, records)
        if outcome == "failed":
            from agent_backends.system_events import failure_system_event
            failure = failure_system_event("grok", detail, event_cursor)
    elif backend_id in {"agy", "gemini"} and active is False and (
        event.startswith("error_message:") or event.startswith("planner_error:")
    ):
        err_detail = ""
        for record in reversed(records):
            rtype = str(record.get("type") or "").upper()
            if rtype == "ERROR_MESSAGE" or (rtype == "PLANNER_RESPONSE" and str(record.get("status") or "").upper() == "ERROR"):
                err_detail = str(record.get("error") or record.get("content") or event).strip()
                break
        from agent_backends.system_events import failure_system_event
        failure = failure_system_event("agy", err_detail or event, event_cursor)
    if failure:
        status, evidence = "blocked", "terminal_error:" + failure["code"]
    payload = {
        "error": failure,
        "status": status,
        "ui_status": status,
        "busy": active is True and not failure,
        "evidence": evidence,
        "event": event,
        "event_at": event_at,
        "event_cursor": event_cursor,
        "cursor": ":".join(str(value) for value in signature),
        "bounded_bytes": min(int(stat.st_size), ACTIVITY_SCAN_BYTES),
        "source_mtime_ns": int(stat.st_mtime_ns),
    }
    with _activity_cache_lock:
        _activity_cache[key] = {"signature": signature, "payload": dict(payload)}
        _activity_cache.move_to_end(key)
        while len(_activity_cache) > ACTIVITY_CACHE_ENTRIES:
            _activity_cache.popitem(last=False)
    return payload


def _active_turn_identity_from_records(backend: str, records: list[dict]) -> str:
    """Return the latest still-active backend turn/prompt identity when known."""
    backend = str(backend or "").lower()
    identity = ""
    for record in records:
        if backend == "codex" and str(record.get("type") or "") == "event_msg":
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            event_type = str(payload.get("type") or "").lower()
            if event_type == "task_started":
                identity = str(payload.get("turn_id") or identity)
            elif event_type in {"task_complete", "turn_aborted", "error", "stream_error"}:
                identity = ""
        elif backend == "grok":
            params = record.get("params") if isinstance(record.get("params"), dict) else {}
            update = params.get("update") if isinstance(params.get("update"), dict) else {}
            update_type = str(update.get("sessionUpdate") or "")
            if update_type == "hook_execution" and str(update.get("event_name") or "").lower() == "user_prompt_submit":
                identity = str(update.get("prompt_id") or identity)
            elif update_type == "turn_completed":
                identity = ""
        elif backend == "claude":
            record_type = str(record.get("type") or "").lower()
            origin = record.get("origin") if isinstance(record.get("origin"), dict) else {}
            if record_type == "user" and str(origin.get("kind") or "human").lower() == "human":
                identity = str(record.get("promptId") or record.get("uuid") or identity)
            elif record_type == "system" and str(record.get("subtype") or "").lower() == "turn_duration":
                identity = ""
        elif backend == "cursor":
            record_type = str(record.get("type") or "").lower()
            if str(record.get("role") or "").lower() == "user":
                texts = _cursor_user_prompt_texts(record)
                if texts:
                    identity = f"cursor:{_prompt_hash(texts[0])}"
            elif record_type == "turn_ended":
                identity = ""
        elif backend == "kimi":
            event = kimi_event(record)
            event_type = str(event.get("type") or record.get("_name") or "").lower()
            if event_type in {"turn.prompt", "turn.steer"}:
                prompt_id = str(event.get("promptId") or "")
                texts = _kimi_user_prompt_texts(record)
                identity = f"prompt:{prompt_id}" if prompt_id else (
                    f"kimi:{_prompt_hash(texts[0])}" if texts else identity
                )
            elif event_type == "step.begin":
                identity = str(event.get("turnId") or identity)
            elif event_type == "step.end" and str(event.get("finishReason") or "").lower() in {
                "end_turn", "completed", "stop", "filtered", "max_tokens",
            }:
                identity = ""
            elif event_type in {"turn.ended", "prompt.completed", "prompt.aborted", "turn.cancel", "turn.interrupted"}:
                identity = ""
        elif backend in {"agy", "gemini"}:
            record_type = str(record.get("type") or "").upper()
            if record_type == "USER_INPUT":
                texts = _agy_user_prompt_texts(record)
                if texts:
                    identity = f"agy:{record.get('step_index')}:{_prompt_hash(texts[0])}"
            elif record_type == "ERROR_MESSAGE":
                identity = ""
            elif record_type == "PLANNER_RESPONSE":
                status = str(record.get("status") or "").upper()
                if (status == "DONE" and not record.get("tool_calls")) or status == "ERROR":
                    identity = ""
    return identity


def _cursor_user_prompt_texts(record: dict) -> list[str]:
    """Prompt-text candidates from a cursor transcript user row.

    cursor-agent wraps the submitted prompt in transport envelopes
    (``<user_query>``, timestamps, attached context). Both the raw joined text
    and the noise-stripped user query are candidates so dispatch hashes match.
    """
    message = record.get("message") if isinstance(record.get("message"), dict) else {}
    content = message.get("content")
    if isinstance(content, str):
        blocks = [content]
    elif isinstance(content, list):
        blocks = [
            str(item.get("text") or "")
            for item in content
            if isinstance(item, dict) and str(item.get("type") or "text").lower() == "text"
        ]
    else:
        blocks = []
    blocks = [text for text in blocks if text.strip()]
    if not blocks:
        return []
    joined = "\n".join(blocks)
    candidates = [joined]
    stripped = strip_user_noise(joined)
    if stripped and stripped not in candidates:
        candidates.append(stripped)
    return candidates


def _detect_active_turn(pane_value: dict) -> tuple[bool | None, dict, str]:
    """Return durable active state plus a cursor captured at the current tail."""
    cursor = _turn_boundary_cursor(pane_value)
    if cursor.get("backend") == "opencode":
        active = cursor.get("active")
        return active, cursor, "no_turn_evidence" if active is None else "active_turn" if active else "idle_turn"
    path_text = str(cursor.get("path") or "")
    if not path_text:
        return None, cursor, "session_unavailable"
    records, truncated, evidence = _read_jsonl_tail(Path(path_text))
    if evidence:
        return None, cursor, evidence
    active = _active_turn_from_records(str(cursor.get("backend") or ""), records)
    cursor["active_turn_id"] = _active_turn_identity_from_records(
        str(cursor.get("backend") or ""),
        records,
    )
    if active is None:
        return None, cursor, "tail_inconclusive" if truncated else "no_turn_evidence"
    return active, cursor, "active_turn" if active else "idle_turn"


def _claude_user_prompt_texts(content: object) -> list[str]:
    """Prompt-text candidates from a Claude user record.

    Claude Code writes `message.content` either as a plain string or as a
    block list (text blocks plus attachments/tool results). Only text blocks
    are prompt candidates; tool_result-bearing user records never anchor.
    """
    if isinstance(content, str):
        return [content] if content.strip() else []
    if not isinstance(content, list):
        return []
    blocks = [
        str(item.get("text") or "")
        for item in content
        if isinstance(item, dict) and str(item.get("type") or "").lower() == "text"
    ]
    blocks = [text for text in blocks if text.strip()]
    if not blocks:
        return []
    joined = "\n".join(blocks)
    return [joined, *blocks] if len(blocks) > 1 else [joined]


def _codex_user_prompt_texts(record: dict) -> list[str]:
    """Prompt candidates from both Codex user-record wire shapes."""
    record_type = str(record.get("type") or "")
    payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
    if record_type == "event_msg" and str(payload.get("type") or "").lower() == "user_message":
        text = str(payload.get("message") or payload.get("text") or "")
        return [text] if text.strip() else []
    if (
        record_type != "response_item"
        or str(payload.get("type") or "").lower() != "message"
        or str(payload.get("role") or "").lower() != "user"
    ):
        return []
    content = payload.get("content")
    if isinstance(content, str):
        return [content] if content.strip() else []
    if not isinstance(content, list):
        return []
    blocks = [
        str(part.get("text") or "")
        for part in content
        if isinstance(part, dict)
        and str(part.get("type") or "").lower() in {"input_text", "text"}
    ]
    blocks = [text for text in blocks if text.strip()]
    if not blocks:
        return []
    joined = "\n".join(blocks)
    return [joined, *blocks] if len(blocks) > 1 else [joined]


def _completion_from_records(
    backend: str,
    records: list[dict],
    anchor: str = "",
    *,
    prompt_hash: str = "",
    candidate: str = "",
    prompt_parts: str = "",
    failure_hint: str = "",
    accept_any_prompt: bool = False,
    excluded_turn_id: str = "",
    completion_state: dict | None = None,
) -> tuple[str, str, str, str, str, str]:
    """Return terminal outcome, evidence and accepted-turn anchor."""
    backend = str(backend or "").lower()
    state = completion_state if completion_state is not None else {}
    excluded_turn_ids = {
        str(value)
        for value in state.get("excluded_turn_ids", [])
        if str(value or "")
    }
    if excluded_turn_id:
        excluded_turn_ids.add(excluded_turn_id)
    preserve_prompt_exclusions = {
        str(value)
        for value in state.get("preserve_prompt_exclusions", [])
        if str(value or "")
    }
    consumed_turn_ids = {
        str(value)
        for value in state.get("consumed_turn_ids", [])
        if str(value or "")
    }
    state["excluded_turn_ids"] = sorted(excluded_turn_ids)
    state["preserve_prompt_exclusions"] = sorted(preserve_prompt_exclusions)
    state["consumed_turn_ids"] = sorted(consumed_turn_ids)
    state["matched_prompt_count"] = max(0, int(state.get("matched_prompt_count") or 0))
    if backend in {"agy", "gemini"}:
        return agy_completion_from_records(
            records,
            anchor,
            prompt_hash=prompt_hash,
            candidate=candidate,
            prompt_parts=prompt_parts,
            failure_hint=failure_hint,
            accept_any_prompt=accept_any_prompt,
            excluded_turn_ids=excluded_turn_ids,
            state=state,
        )
    if backend == "kimi":
        return kimi_completion_from_records(
            records,
            anchor,
            prompt_hash=prompt_hash,
            candidate=candidate,
            prompt_parts=prompt_parts,
            failure_hint=failure_hint,
            accept_any_prompt=accept_any_prompt,
            excluded_turn_ids=excluded_turn_ids,
            state=state,
        )
    for record in records:
        if backend == "codex":
            prompt_texts = _codex_user_prompt_texts(record)
            if prompt_texts and not anchor:
                matched = (
                    accept_any_prompt
                    or not prompt_hash
                    or any(_prompt_hash(text) == prompt_hash for text in prompt_texts)
                )
                if matched:
                    state["matched_prompt_count"] = int(
                        state.get("matched_prompt_count") or 0
                    ) + 1
                if matched and candidate:
                    anchor = candidate
                elif matched and (prompt_hash or accept_any_prompt):
                    # Some Codex releases persist the user prompt only as a
                    # response_item message. Carry it to the next task_started
                    # exactly like event_msg/user_message.
                    prompt_parts = prompt_hash or "accepted"
                continue
            if str(record.get("type") or "") != "event_msg":
                continue
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            event_type = str(payload.get("type") or "").lower()
            turn_id = str(payload.get("turn_id") or "")
            if event_type == "task_started" and turn_id:
                if turn_id in excluded_turn_ids:
                    state["excluded_active_turn"] = turn_id
                    continue
                if anchor and turn_id != anchor:
                    return (
                        "needs_review",
                        "concurrent_or_restarted_turn",
                        anchor,
                        candidate,
                        prompt_parts,
                        "concurrent_or_restarted_turn",
                    )
                if not anchor:
                    # Before the target prompt is matched, older completed
                    # turns in a bounded backlog are unrelated candidates.
                    # Keep the newest unanchored turn instead of treating a
                    # later historical turn as a restart of our submission.
                    if candidate and turn_id != candidate:
                        prompt_parts = ""
                        failure_hint = ""
                    candidate = turn_id
                    if (
                        (not prompt_hash and not accept_any_prompt)
                        or int(state.get("matched_prompt_count") or 0) > 0
                        or prompt_parts == prompt_hash
                        or (accept_any_prompt and prompt_parts == "accepted")
                    ):
                        anchor = turn_id
                continue
            terminal_event = event_type in {
                "task_complete", "turn_aborted", "error", "stream_error",
            }
            if terminal_event and turn_id in excluded_turn_ids:
                state["excluded_active_turn"] = ""
                matched_prompt_count = int(state.get("matched_prompt_count") or 0)
                matching_preexisting_steer = (
                    not anchor
                    and turn_id in preserve_prompt_exclusions
                    and turn_id not in consumed_turn_ids
                    and matched_prompt_count > 0
                )
                if matching_preexisting_steer:
                    # Codex keeps a steer submitted during an active response
                    # inside that same turn.  A matching user_message followed
                    # by the pre-existing turn's terminal therefore completes
                    # this fence; waiting for another task_started would bind
                    # an unrelated future turn and leave the queue stuck.
                    anchor = turn_id
                    candidate = candidate or turn_id
                elif turn_id in consumed_turn_ids:
                    # A prior FIFO fence already owns this terminal. Discard
                    # all prompt matches seen inside that consumed turn;
                    # retaining duplicates would bind an unrelated future
                    # task_started to this fence.
                    state["matched_prompt_count"] = 0
                    candidate = ""
                    prompt_parts = ""
                    failure_hint = ""
                    continue
                elif (
                    turn_id not in preserve_prompt_exclusions
                    and matched_prompt_count > 0
                ):
                    state["matched_prompt_count"] = int(
                        state.get("matched_prompt_count") or 0
                    ) - 1
                    if int(state.get("matched_prompt_count") or 0) == 0:
                        prompt_parts = ""
                    continue
                else:
                    continue
            if terminal_event and bool(state.get("skip_preexisting_terminal")):
                state["skip_preexisting_terminal"] = False
                continue
            if (
                terminal_event
                and not anchor
                and turn_id
                and (
                    int(state.get("matched_prompt_count") or 0) > 0
                    or (prompt_hash and prompt_parts == prompt_hash)
                    or (accept_any_prompt and prompt_parts == "accepted")
                )
            ):
                # Some Codex rollouts persist user_message -> task_complete
                # without a task_started record.  The matching prompt is still
                # durable evidence that this terminal belongs to our dispatch.
                anchor = turn_id
                candidate = candidate or turn_id
            if terminal_event and not anchor and turn_id and turn_id == candidate:
                # This candidate ended without the requested prompt.  Clearing
                # it lets the next bounded scan bind a later matching turn.
                candidate = ""
                prompt_parts = ""
                failure_hint = ""
                continue
            if not anchor or turn_id != anchor:
                continue
            if event_type == "task_complete":
                failure = terminal_error(payload)
                if failure:
                    return "failed", failure["code"] + ": " + failure["raw_text"], anchor, candidate, prompt_parts, failure_hint
                return "completed", event_type, anchor, candidate, prompt_parts, failure_hint
            if event_type == "turn_aborted":
                return "needs_review", event_type, anchor, candidate, prompt_parts, failure_hint
            if event_type in {"error", "stream_error"}:
                return "failed", event_type, anchor, candidate, prompt_parts, failure_hint
        elif backend == "grok":
            update = ((record.get("params") or {}).get("update")) if isinstance(record.get("params"), dict) else {}
            if not isinstance(update, dict):
                continue
            update_type = str(update.get("sessionUpdate") or "")
            prompt_id = str(update.get("prompt_id") or "")
            if (
                update_type == "hook_execution"
                and str(update.get("event_name") or "").lower() == "user_prompt_submit"
                and prompt_id
            ):
                if prompt_id in excluded_turn_ids:
                    state["excluded_active_turn"] = prompt_id
                    candidate = ""
                    prompt_parts = ""
                    continue
                if anchor and prompt_id != anchor:
                    failure_hint = "concurrent_prompt"
                elif not anchor:
                    candidate = prompt_id
                    prompt_parts = ""
                    if not prompt_hash or accept_any_prompt:
                        anchor = prompt_id
                continue
            if update_type == "user_message_chunk" and candidate and not anchor:
                if state.get("excluded_active_turn"):
                    continue
                content = update.get("content")
                if isinstance(content, dict):
                    chunk = str(content.get("text") or "")
                else:
                    chunk = str(content or "")
                prompt_parts += chunk
                if prompt_hash and _prompt_hash(prompt_parts) == prompt_hash:
                    anchor = candidate
                continue
            if update_type != "turn_completed":
                continue
            if prompt_id in excluded_turn_ids or state.get("excluded_active_turn"):
                state["excluded_active_turn"] = ""
                candidate = ""
                prompt_parts = ""
                continue
            if bool(state.get("skip_preexisting_terminal")):
                state["skip_preexisting_terminal"] = False
                continue
            if not anchor:
                continue
            if failure_hint == "concurrent_prompt":
                return "needs_review", failure_hint, anchor, candidate, prompt_parts, failure_hint
            # Older Grok versions omitted prompt_id on turn_completed. It still
            # belongs to the current accepted anchor when no later submit hook
            # appeared in between.
            if prompt_id and prompt_id != anchor:
                continue
            reason = str(update.get("stop_reason") or "end_turn").strip().lower()
            if reason in {"", "end_turn", "stop"}:
                return "completed", f"turn_completed:{reason or 'end_turn'}", anchor, candidate, prompt_parts, failure_hint
            if reason == "cancelled":
                return "needs_review", f"turn_completed:{reason}", anchor, candidate, prompt_parts, failure_hint
            return "failed", f"turn_completed:{reason or 'unknown'}", anchor, candidate, prompt_parts, failure_hint
        elif backend == "claude":
            record_type = str(record.get("type") or "").lower()
            message = record.get("message") if isinstance(record.get("message"), dict) else {}
            origin = record.get("origin") if isinstance(record.get("origin"), dict) else {}
            if (
                record_type == "user"
                and not anchor
                and str(origin.get("kind") or "human").lower() == "human"
            ):
                matched = any(
                    accept_any_prompt or not prompt_hash or _prompt_hash(text) == prompt_hash
                    for text in _claude_user_prompt_texts(message.get("content"))
                )
                if matched:
                    prompt_id = str(record.get("promptId") or record.get("uuid") or "accepted")
                    if prompt_id in excluded_turn_ids:
                        state["excluded_active_turn"] = prompt_id
                    else:
                        anchor = prompt_id
                continue
            if anchor and record_type == "assistant":
                reason = str(message.get("stop_reason") or record.get("stop_reason") or "").strip().lower()
                if reason in {"refusal", "max_tokens", "error"}:
                    failure_hint = f"assistant_stop:{reason}"
            if anchor and record_type == "system":
                subtype = str(record.get("subtype") or "").strip().lower()
                if any(token in subtype for token in ("error", "refusal", "failed")):
                    failure_hint = f"system:{subtype}"
            if (
                record_type == "system"
                and str(record.get("subtype") or "").lower() == "turn_duration"
            ):
                if state.get("excluded_active_turn"):
                    state["excluded_active_turn"] = ""
                    continue
                if bool(state.get("skip_preexisting_terminal")):
                    state["skip_preexisting_terminal"] = False
                    continue
                if not anchor:
                    continue
                if failure_hint:
                    return "needs_review", failure_hint, anchor, candidate, prompt_parts, failure_hint
                return "completed", "system:turn_duration", anchor, candidate, prompt_parts, failure_hint
        elif backend == "cursor":
            record_type = str(record.get("type") or "").lower()
            role = str(record.get("role") or "").lower()
            if role == "user" and not anchor:
                texts = _cursor_user_prompt_texts(record)
                matched = any(
                    accept_any_prompt or not prompt_hash or _prompt_hash(text) == prompt_hash
                    for text in texts
                )
                if matched and texts:
                    prompt_id = f"cursor:{_prompt_hash(texts[0])}"
                    if prompt_id in excluded_turn_ids:
                        state["excluded_active_turn"] = prompt_id
                    else:
                        anchor = prompt_id
                continue
            if record_type == "turn_ended":
                if state.get("excluded_active_turn"):
                    state["excluded_active_turn"] = ""
                    continue
                if bool(state.get("skip_preexisting_terminal")):
                    state["skip_preexisting_terminal"] = False
                    continue
                if not anchor:
                    continue
                status = str(record.get("status") or "").strip().lower()
                error_text = str(record.get("error") or "")
                if status == "success":
                    return "completed", "turn_ended:success", anchor, candidate, prompt_parts, failure_hint
                if "abort" in error_text.lower():
                    return "needs_review", "turn_ended:aborted", anchor, candidate, prompt_parts, failure_hint
                return "failed", f"turn_ended:{status or 'error'}", anchor, candidate, prompt_parts, failure_hint
    return "", "", anchor, candidate, prompt_parts, failure_hint


def _turn_boundary_from_records(
    backend: str,
    records: list[dict],
    *,
    active: bool = True,
    failure_hint: str = "",
) -> tuple[str, str, bool, str]:
    """Drain a pre-existing turn without trusting transient pane status.

    The last relevant record wins.  If one turn completes and another starts
    in the same read window, ``active`` remains true and dispatch stays fenced.
    """
    backend = str(backend or "").lower()
    outcome = ""
    evidence = ""
    for record in records:
        if backend == "codex":
            if str(record.get("type") or "") != "event_msg":
                continue
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            event_type = str(payload.get("type") or "").lower()
            if event_type == "task_started":
                active = True
                outcome = ""
                evidence = ""
                failure_hint = ""
            elif event_type == "task_complete":
                active = False
                failure = terminal_error(payload)
                outcome = "failed" if failure else "completed"
                evidence = failure["code"] + ": " + failure["raw_text"] if failure else event_type
            elif event_type == "turn_aborted":
                active = False
                outcome = "needs_review"
                evidence = event_type
            elif event_type in {"error", "stream_error"}:
                active = False
                outcome = "failed"
                evidence = event_type
        elif backend == "grok":
            params = record.get("params") if isinstance(record.get("params"), dict) else {}
            update = params.get("update") if isinstance(params.get("update"), dict) else {}
            update_type = str(update.get("sessionUpdate") or "")
            if (
                update_type == "hook_execution"
                and str(update.get("event_name") or "").lower() == "user_prompt_submit"
            ):
                active = True
                outcome = ""
                evidence = ""
                failure_hint = ""
            elif update_type == "turn_completed":
                active = False
                reason = str(update.get("stop_reason") or "end_turn").strip().lower()
                evidence = f"turn_completed:{reason or 'end_turn'}"
                if reason in {"", "end_turn", "stop"}:
                    outcome = "completed"
                elif reason == "cancelled":
                    outcome = "needs_review"
                else:
                    outcome = "failed"
        elif backend == "claude":
            record_type = str(record.get("type") or "").lower()
            message = record.get("message") if isinstance(record.get("message"), dict) else {}
            origin = record.get("origin") if isinstance(record.get("origin"), dict) else {}
            if record_type == "user" and str(origin.get("kind") or "human").lower() == "human":
                active = True
                outcome = ""
                evidence = ""
                failure_hint = ""
            elif active and record_type == "assistant":
                reason = str(message.get("stop_reason") or record.get("stop_reason") or "").strip().lower()
                if reason in {"refusal", "max_tokens", "error"}:
                    failure_hint = f"assistant_stop:{reason}"
            elif active and record_type == "system":
                subtype = str(record.get("subtype") or "").strip().lower()
                if any(token in subtype for token in ("error", "refusal", "failed")):
                    failure_hint = f"system:{subtype}"
                if subtype == "turn_duration":
                    active = False
                    outcome = "needs_review" if failure_hint else "completed"
                    evidence = failure_hint or "system:turn_duration"
        elif backend == "cursor":
            record_type = str(record.get("type") or "").lower()
            role = str(record.get("role") or "").lower()
            if role == "user":
                active = True
                outcome = ""
                evidence = ""
                failure_hint = ""
            elif record_type == "turn_ended":
                active = False
                status = str(record.get("status") or "").strip().lower()
                error_text = str(record.get("error") or "")
                if status == "success":
                    outcome = "completed"
                    evidence = "turn_ended:success"
                elif "abort" in error_text.lower():
                    outcome = "needs_review"
                    evidence = "turn_ended:aborted"
                else:
                    outcome = "failed"
                    evidence = f"turn_ended:{status or 'error'}"
        elif backend == "kimi":
            event = kimi_event(record)
            event_type = str(event.get("type") or record.get("_name") or "").lower()
            if event_type in {"turn.prompt", "turn.steer", "prompt.accepted", "step.begin"}:
                active = True
                outcome = ""
                evidence = ""
                failure_hint = ""
            elif event_type == "step.end":
                reason = str(event.get("finishReason") or "").lower()
                if reason in {"end_turn", "completed", "stop"}:
                    active = False
                    outcome = "completed"
                    evidence = f"step.end:{reason}"
                elif reason in {"filtered", "max_tokens", "cancelled"}:
                    active = False
                    outcome = "needs_review"
                    evidence = f"step.end:{reason}"
            elif event_type in {"turn.ended", "prompt.completed"}:
                active = False
                reason = str(event.get("reason") or "completed").lower()
                evidence = f"{event_type}:{reason}"
                if reason == "completed":
                    outcome = "completed"
                elif reason in {"cancelled", "blocked"}:
                    outcome = "needs_review"
                else:
                    outcome = "failed"
            elif event_type in {"prompt.aborted", "turn.cancel", "turn.interrupted"}:
                active = False
                outcome = "needs_review"
                evidence = event_type
        elif backend in {"agy", "gemini"}:
            record_type = str(record.get("type") or "").upper()
            if record_type == "USER_INPUT":
                active = True
                outcome = ""
                evidence = ""
                failure_hint = ""
            elif record_type == "ERROR_MESSAGE":
                active = False
                outcome = "failed"
                evidence = "error_message"
                failure_hint = str(record.get("error") or record.get("content") or "")[:240]
            elif record_type == "PLANNER_RESPONSE":
                status = str(record.get("status") or "").upper()
                tool_calls = record.get("tool_calls") or []
                if status == "DONE" and not tool_calls:
                    active = False
                    outcome = "completed"
                    evidence = "planner_done"
                elif status == "ERROR":
                    active = False
                    outcome = "failed"
                    evidence = "planner_error"
                    failure_hint = str(record.get("error") or record.get("content") or "")[:240]
    if active:
        return "", "", True, failure_hint
    return outcome, evidence, False, failure_hint


def _turn_started_after_terminal(backend: str, records: list[dict], anchor: str) -> bool:
    """Detect a newer manual turn in the same append window as completion."""
    backend = str(backend or "").lower()
    terminal_seen = False
    for record in records:
        if backend == "codex":
            if str(record.get("type") or "") != "event_msg":
                continue
            payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
            event_type = str(payload.get("type") or "").lower()
            turn_id = str(payload.get("turn_id") or "")
            if not terminal_seen:
                terminal_seen = event_type == "task_complete" and bool(anchor) and turn_id == anchor
            elif event_type in {"task_started", "user_message"}:
                return True
        elif backend == "grok":
            params = record.get("params") if isinstance(record.get("params"), dict) else {}
            update = params.get("update") if isinstance(params.get("update"), dict) else {}
            update_type = str(update.get("sessionUpdate") or "")
            prompt_id = str(update.get("prompt_id") or "")
            if not terminal_seen:
                terminal_seen = (
                    update_type == "turn_completed"
                    and bool(anchor)
                    and (not prompt_id or prompt_id == anchor)
                )
            elif (
                update_type == "hook_execution"
                and str(update.get("event_name") or "").lower() == "user_prompt_submit"
            ):
                return True
        elif backend == "claude":
            record_type = str(record.get("type") or "").lower()
            if not terminal_seen:
                terminal_seen = (
                    record_type == "system"
                    and str(record.get("subtype") or "").lower() == "turn_duration"
                )
            elif record_type == "user":
                origin = record.get("origin") if isinstance(record.get("origin"), dict) else {}
                if str(origin.get("kind") or "human").lower() == "human":
                    return True
        elif backend == "cursor":
            record_type = str(record.get("type") or "").lower()
            if not terminal_seen:
                terminal_seen = record_type == "turn_ended"
            elif str(record.get("role") or "").lower() == "user":
                return True
        elif backend == "kimi":
            event = kimi_event(record)
            event_type = str(event.get("type") or record.get("_name") or "").lower()
            if not terminal_seen:
                if event_type == "prompt.completed":
                    terminal_seen = anchor == f"prompt:{str(event.get('promptId') or '')}"
                elif event_type == "turn.ended":
                    terminal_seen = bool(anchor) and str(event.get("turnId") or "") == anchor
                elif event_type == "step.end":
                    terminal_seen = (
                        bool(anchor)
                        and str(event.get("turnId") or "") == anchor
                        and str(event.get("finishReason") or "").lower() in {"end_turn", "completed", "stop"}
                    )
            elif event_type in {"turn.prompt", "turn.steer", "prompt.accepted", "step.begin"}:
                return True
        elif backend in {"agy", "gemini"}:
            record_type = str(record.get("type") or "").upper()
            if not terminal_seen:
                if record_type == "ERROR_MESSAGE":
                    terminal_seen = True
                elif record_type == "PLANNER_RESPONSE":
                    status = str(record.get("status") or "").upper()
                    tool_calls = record.get("tool_calls") or []
                    terminal_seen = (status == "DONE" and not tool_calls) or status == "ERROR"
            elif record_type == "USER_INPUT":
                return True
    return False


def _scan_completion(
    cursor_value: str | dict | None,
    pane_value: dict,
    *,
    allow_session_reset: bool = False,
) -> tuple[str, str, dict]:
    """Advance a persisted cursor and report an explicit turn terminator."""
    previous = _decode_cursor(cursor_value)
    if not previous or int(previous.get("version") or 0) != 1:
        return "untracked", "missing_cursor", _completion_cursor(pane_value)
    current = _completion_cursor_for_scan(previous, pane_value)
    if previous.get("backend") == "opencode":
        return opencode_completion.scan(previous, current, allow_session_reset=allow_session_reset)
    backend = str(previous.get("backend") or pane_value.get("backend") or "").lower()
    if backend != str(current.get("backend") or "").lower():
        return "needs_review", "backend_changed", previous

    previous_session = str(previous.get("session_id") or "")
    current_session = str(current.get("session_id") or "")
    previous_path = str(previous.get("path") or "")
    current_path = str(current.get("path") or "")
    if previous_session and current_session and previous_session != current_session:
        if allow_session_reset and previous_path:
            return "completed", "session_reset", current
        return "needs_review", "session_changed", previous

    if previous_path and current_path and previous_path != current_path:
        if allow_session_reset and previous_session:
            return "completed", "session_file_reset", current
        return "needs_review", "session_file_changed", previous
    path_text = current_path or previous_path
    if not path_text:
        return "", "session_unavailable", previous
    previous_device = int(previous.get("device") or 0)
    previous_inode = int(previous.get("inode") or 0)
    current_device = int(current.get("device") or 0)
    current_inode = int(current.get("inode") or 0)
    if (
        previous_path
        and current_path
        and previous_device
        and previous_inode
        and current_device
        and current_inode
        and (previous_device, previous_inode) != (current_device, current_inode)
    ):
        return "needs_review", "session_file_replaced", previous
    origin_offset = _origin_offset(previous)
    stored_offset = int(previous.get("offset") or 0)
    if previous_path and previous_path != path_text:
        origin_offset = 0
        stored_offset = 0
    # An unanchored fence must re-read from the dispatch origin. Cursor can
    # rewrite the tail so a later EOF offset hides the accepted user row.
    offset = stored_offset if str(previous.get("anchor") or "") else origin_offset
    if not str(previous.get("anchor") or ""):
        try:
            size = int(Path(path_text).stat().st_size)
        except OSError:
            size = -1
        if size >= 0 and offset >= size and size <= COMPLETION_SCAN_BYTES:
            offset = 0 if origin_offset >= size else origin_offset
    records, new_offset, read_evidence = _read_jsonl_since(Path(path_text), offset)
    if read_evidence == "source_truncated":
        return "needs_review", read_evidence, previous
    completion_state = {
        "consumed_turn_ids": list(previous.get("consumed_turn_ids") or []),
        "excluded_active_turn": str(previous.get("excluded_active_turn") or ""),
        "excluded_turn_ids": list(previous.get("excluded_turn_ids") or []),
        "matched_prompt_count": int(previous.get("matched_prompt_count") or 0),
        "preserve_prompt_exclusions": list(
            previous.get("preserve_prompt_exclusions") or []
        ),
        "skip_preexisting_terminal": bool(previous.get("skip_preexisting_terminal")),
    }
    outcome, evidence, anchor, candidate, prompt_parts, failure_hint = _completion_from_records(
        backend,
        records,
        str(previous.get("anchor") or ""),
        prompt_hash=str(previous.get("prompt_hash") or ""),
        candidate=str(previous.get("candidate") or ""),
        prompt_parts=str(previous.get("prompt_parts") or ""),
        failure_hint=str(previous.get("failure_hint") or ""),
        accept_any_prompt=bool(previous.get("accept_any_prompt")),
        excluded_turn_id=str(previous.get("excluded_turn_id") or ""),
        completion_state=completion_state,
    )
    advanced = dict(current)
    advanced.update({
        "backend": backend,
        "session_id": current_session or previous_session,
        "path": path_text,
        "offset": new_offset,
        "origin_offset": origin_offset,
        "device": current_device or previous_device,
        "inode": current_inode or previous_inode,
        "anchor": anchor,
        "candidate": candidate,
        "prompt_parts": prompt_parts,
        "failure_hint": failure_hint,
        "prompt_hash": str(previous.get("prompt_hash") or ""),
        "accept_any_prompt": bool(previous.get("accept_any_prompt")),
        "excluded_turn_id": str(previous.get("excluded_turn_id") or ""),
        **completion_state,
        "evidence_missing_since": previous.get("evidence_missing_since") or 0,
        "anchor_idle_since": previous.get("anchor_idle_since") or 0,
        "tail_active_after_completion": bool(
            outcome and _turn_started_after_terminal(backend, records, anchor)
        ),
    })
    return outcome, evidence or read_evidence, advanced


def _scan_turn_boundary(
    cursor_value: str | dict | None,
    pane_value: dict,
) -> tuple[str, str, dict]:
    """Advance a durable fence until the pre-existing turn truly terminates."""
    previous = _decode_cursor(cursor_value)
    if not previous or int(previous.get("version") or 0) != 1:
        return "untracked", "missing_cursor", _turn_boundary_cursor(pane_value)
    current = _completion_cursor_for_scan(previous, pane_value)
    if previous.get("backend") == "opencode":
        return opencode_completion.scan(previous, current, boundary=True)
    backend = str(previous.get("backend") or pane_value.get("backend") or "").lower()
    if backend != str(current.get("backend") or "").lower():
        return "needs_review", "backend_changed", previous

    previous_session = str(previous.get("session_id") or "")
    current_session = str(current.get("session_id") or "")
    previous_path = str(previous.get("path") or "")
    current_path = str(current.get("path") or "")
    if previous_session and current_session and previous_session != current_session:
        return "needs_review", "session_changed", previous
    if previous_path and current_path and previous_path != current_path:
        return "needs_review", "session_file_changed", previous
    path_text = current_path or previous_path
    if not path_text:
        return "", "session_unavailable", previous

    previous_device = int(previous.get("device") or 0)
    previous_inode = int(previous.get("inode") or 0)
    current_device = int(current.get("device") or 0)
    current_inode = int(current.get("inode") or 0)
    if (
        previous_path
        and current_path
        and previous_device
        and previous_inode
        and current_device
        and current_inode
        and (previous_device, previous_inode) != (current_device, current_inode)
    ):
        return "needs_review", "session_file_replaced", previous

    offset = int(previous.get("offset") or 0) if not previous_path or previous_path == path_text else 0
    records, new_offset, read_evidence = _read_jsonl_since(Path(path_text), offset)
    if read_evidence == "source_truncated":
        return "needs_review", read_evidence, previous
    outcome, evidence, active, failure_hint = _turn_boundary_from_records(
        backend,
        records,
        active=bool(previous.get("boundary_active", True)),
        failure_hint=str(previous.get("boundary_failure_hint") or ""),
    )
    advanced = dict(current)
    advanced.update({
        "backend": backend,
        "session_id": current_session or previous_session,
        "path": path_text,
        "offset": new_offset,
        "device": current_device or previous_device,
        "inode": current_inode or previous_inode,
        "boundary_active": active,
        "boundary_failure_hint": failure_hint,
        "evidence_missing_since": previous.get("evidence_missing_since") or 0,
    })
    return outcome, evidence or read_evidence, advanced



__all__ = [
    "_completion_cursor",
    "_completion_from_records",
    "_detect_active_turn",
    "_decode_cursor",
    "_prompt_hash",
    "_scan_completion",
    "_scan_turn_boundary",
    "_turn_boundary_cursor",
    "_turn_boundary_from_records",
    "_active_turn_from_records",
]
