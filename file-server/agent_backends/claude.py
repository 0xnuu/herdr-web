"""Claude-specific identity and command projection; never calls a Runtime directly."""

from __future__ import annotations

from services.transcript_io import bounded_lines

import json
import re
from collections import OrderedDict
from collections.abc import Sequence
from pathlib import Path
from threading import Lock

from runtime.models import RuntimePane, RuntimeStatus

from .base import SessionRef, normalized_status, trunc_text


def _content_text(value: object) -> str:
    """Flatten Claude text/result blocks without exposing Python reprs."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        parts = [_content_text(item) for item in value]
        return "\n".join(part for part in parts if part).strip()
    if isinstance(value, dict):
        block_type = str(value.get("type") or "")
        if block_type and block_type not in {"text", "tool_result"}:
            return ""
        return _content_text(value.get("text") or value.get("content"))
    return str(value).strip()


def _bounded_tool_text(value: object, limit: int = 16_000) -> str:
    text = _content_text(value)
    bounded, truncated = trunc_text(text, limit)
    return bounded + ("\n…(truncated)" if truncated else "")


def _tool_input_text(value: object) -> str:
    """Expose only fields needed to label a tool step, never write payloads."""
    visible_keys = (
        "command",
        "cmd",
        "path",
        "file_path",
        "target_file",
        "pattern",
        "query",
        "glob",
        "url",
    )
    projected = (
        {key: value[key] for key in visible_keys if value.get(key) is not None}
        if isinstance(value, dict)
        else {}
    )
    text = json.dumps(projected, ensure_ascii=False, separators=(",", ":"), default=str)
    bounded, truncated = trunc_text(text, 4_000)
    return bounded + ("\n…(truncated)" if truncated else "")


_CLAUDE_API_ERROR_LABELS = {
    "rate_limit": "API 限流",
    "server_error": "API 服务端错误",
    "overloaded": "API 过载",
    "authentication_failed": "API 认证失败",
    "billing_error": "API 额度或计费错误",
    "invalid_request": "API 请求无效",
    "max_output_tokens": "输出超出长度上限",
}


_GATEWAY_TITLE_RE = re.compile(r'"title"\s*:\s*"([^"]{1,160})"')


def _readable_api_error(text: str) -> str:
    """Keep the status line and gateway title of an HTML/JSON error body."""
    match = _GATEWAY_TITLE_RE.search(text)
    if not match or len(text) <= 200:
        return text
    head = text.split("{", 1)[0].strip()
    return f"{head} {match.group(1)}".strip()


def _claude_system_event(record: dict) -> dict | None:
    """Project Claude CLI failures/warnings the terminal shows into system_event rows.

    Covers synthetic ``isApiErrorMessage`` assistant rows, ``system`` rows with
    ``level`` warning/error (e.g. streaming fallback, retry notices), and
    local slash-command output that reports an API error. Routine notices
    (recaps, AGENTS.md loads, turn timing) stay hidden.
    """
    from agent_backends.system_events import build_system_event

    record_type = str(record.get("type") or "").lower()
    subtype = str(record.get("subtype") or "").lower()
    rid = str(record.get("uuid") or "")
    ts = record.get("timestamp") or record.get("ts")
    severity = ""
    code = ""
    text = ""
    if record_type == "assistant" and record.get("isApiErrorMessage"):
        message = record.get("message") if isinstance(record.get("message"), dict) else {}
        text = _content_text(message.get("content")) or "API Error"
        error_kind = str(record.get("error") or "unknown").strip().lower()
        label = _CLAUDE_API_ERROR_LABELS.get(error_kind, "API 错误")
        severity, code = "error", f"api_error.{error_kind}"
        text = f"{label}：{text}"
    elif record_type == "system" and subtype == "api_error":
        # Retry-in-progress row; the terminal shows "Retrying in …".
        error = record.get("error")
        detail = _content_text(error.get("message") if isinstance(error, dict) else error)
        attempt, max_retries = record.get("retryAttempt"), record.get("maxRetries")
        progress = f"（第 {attempt}/{max_retries} 次重试）" if attempt and max_retries else ""
        severity, code = "warning", "api_retry"
        text = f"API 请求失败，正在重试{progress}" + (f"：{detail}" if detail else "")
    elif record_type == "system" and str(record.get("level") or "").lower() in {"warning", "error"}:
        severity = str(record.get("level")).lower()
        code = f"claude_{subtype or 'system'}"
        text = _content_text(record.get("content"))
    elif record_type == "system" and subtype == "local_command":
        content = _content_text(record.get("content"))
        if "<local-command-stdout>" in content and "error" in content.lower():
            text = content.replace("<local-command-stdout>", "").replace("</local-command-stdout>", "").strip()
            severity, code = "error", "local_command_error"
    if not severity or not text:
        return None
    event = build_system_event(
        backend="claude",
        severity=severity,
        code=code,
        text=_readable_api_error(text),
        raw_text=text,
        ts=ts,
        source="claude_jsonl",
        turn_key=rid,
        identity=f"{code}:{rid}",
        raw_type=subtype or record_type,
    )
    event["id"] = f"{rid}:system" if rid else event["uuid"]
    return event


class ClaudeBackend:
    backend_id = "claude"

    def __init__(self, projects_root: Path | None = None) -> None:
        self.projects_root = (projects_root or Path("~/.claude/projects")).expanduser().resolve()
        self._session_path_cache: OrderedDict[str, Path] = OrderedDict()
        self._session_path_cache_lock = Lock()

    def detect(self, pane: RuntimePane, process_evidence: Sequence[str] = ()) -> float:
        evidence = " ".join((pane.command, pane.backend, *process_evidence)).lower()
        return 1.0 if "claude" in evidence else 0.0

    def resolve_session(self, pane: RuntimePane) -> SessionRef | None:
        path = self._resolve_path(pane)
        if path is None:
            return None
        return SessionRef(
            backend=self.backend_id,
            session_id=path.stem,
            session_dir=str(path.parent),
            cwd=pane.cwd,
            chat_history=str(path),
        )

    def _resolve_path(self, pane: RuntimePane) -> Path | None:
        if pane.agent_session_kind == "path" and pane.agent_session_value:
            candidate = Path(pane.agent_session_value).expanduser().resolve()
            if candidate.is_file() and candidate.is_relative_to(self.projects_root):
                return candidate
        session_id = pane.agent_session_value if pane.agent_session_kind == "id" else ""
        if not session_id or any(char in session_id for char in "/\\\x00"):
            return None
        with self._session_path_cache_lock:
            cached = self._session_path_cache.get(session_id)
            if cached is not None:
                try:
                    if cached.is_file() and cached.resolve().is_relative_to(self.projects_root):
                        self._session_path_cache.move_to_end(session_id)
                        return cached
                except OSError:
                    pass
                self._session_path_cache.pop(session_id, None)
        matches: list[Path] = []
        try:
            projects = self.projects_root.iterdir()
        except OSError:
            return None
        for project in projects:
            if not project.is_dir():
                continue
            # Session IDs are runtime data, not glob patterns. Build an exact
            # child path so malformed IDs such as "*" cannot bind old history.
            candidate = project / f"{session_id}.jsonl"
            try:
                if candidate.is_file() and candidate.resolve().is_relative_to(self.projects_root):
                    matches.append(candidate)
            except OSError:
                continue
        matches.sort(key=lambda item: item.stat().st_mtime_ns, reverse=True)
        if not matches:
            return None
        selected = matches[0]
        with self._session_path_cache_lock:
            self._session_path_cache[session_id] = selected
            self._session_path_cache.move_to_end(session_id)
            while len(self._session_path_cache) > 256:
                self._session_path_cache.popitem(last=False)
        return selected

    def read_transcript(
        self,
        session: SessionRef,
        cursor: str | None = None,
        limit: int = 80,
        before: int = 0,
    ) -> dict:
        from agent_backends.base import page_transcript_messages, strip_user_noise

        path = Path(session.chat_history or session.session_dir)
        if not path.is_file():
            return {
                "messages": [],
                "cursor": cursor,
                "has_more_before": False,
                "before": before,
                "source": "unavailable",
            }
        take = max(1, min(int(limit or 80), 300))
        skip = max(0, int(before or 0))
        # Wider window so tool/noise-free projection still yields enough rows.
        need = take + skip
        all_lines, history_truncated = bounded_lines(path)
        window = max(need * 4, need, 200)
        lines = all_lines[-window:] if len(all_lines) > window else all_lines
        scanned_full = len(lines) >= len(all_lines)
        records: list[dict] = []

        def push(
            role: str,
            kind: str,
            text: str,
            *,
            mid: str,
            ts=None,
            tool: str = "",
            tool_call_id: str = "",
            is_error: bool = False,
        ) -> None:
            body = (text or "").strip()
            if not body and kind != "tool_use":
                return
            row = {
                "id": mid,
                "role": role,
                "kind": kind,
                "text": body,
                "ts": ts,
            }
            if tool:
                row["tool"] = tool
            if tool_call_id:
                row["tool_call_id"] = tool_call_id
            if is_error:
                row["is_error"] = True
            records.append(row)

        for line in lines:
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(record, dict):
                continue
            system_event = _claude_system_event(record)
            if system_event is not None:
                records.append(system_event)
                continue
            message = record.get("message") if isinstance(record.get("message"), dict) else record
            role = str(message.get("role") or record.get("type") or "").lower()
            if role not in {"user", "assistant"}:
                continue
            content = message.get("content")
            if isinstance(content, list):
                record_id = str(record.get("uuid") or record.get("id") or len(records))
                ts = record.get("timestamp") or record.get("ts")
                for index, item in enumerate(content):
                    if not isinstance(item, dict):
                        continue
                    block_type = str(item.get("type") or "").lower()
                    # Preserve the historical message identity for the common
                    # first text block so a deploy does not replace every
                    # visible Claude card and scroll anchor at once.
                    part_id = record_id if index == 0 else f"{record_id}:{index}"
                    if block_type == "text":
                        text = _content_text(item)
                        if role == "user":
                            text = strip_user_noise(text)
                        push(role, "text", text, mid=part_id, ts=ts)
                        continue
                    if block_type == "tool_use" and role == "assistant":
                        call_id = str(item.get("id") or f"{part_id}:tool")
                        tool = str(item.get("name") or item.get("tool") or "tool")
                        tool_input = _tool_input_text(item.get("input"))
                        push(
                            "assistant",
                            "tool_use",
                            tool_input,
                            mid=call_id,
                            ts=ts,
                            tool=tool,
                            tool_call_id=call_id,
                        )
                        continue
                    if block_type == "tool_result":
                        call_id = str(item.get("tool_use_id") or "")
                        result = _bounded_tool_text(item.get("content")) or "(no output)"
                        push(
                            "tool",
                            "tool_result",
                            result,
                            mid=f"{part_id}:result",
                            ts=ts,
                            tool_call_id=call_id,
                            is_error=bool(item.get("is_error")),
                        )
                continue

            text = _content_text(content or message.get("text"))
            if role == "user":
                text = strip_user_noise(text)
            push(
                role,
                "text",
                text,
                mid=str(record.get("uuid") or record.get("id") or len(records)),
                ts=record.get("timestamp") or record.get("ts"),
            )
        page, has_more, next_before = page_transcript_messages(records, limit=take, before=skip)
        if not scanned_full and not has_more and skip + len(page) >= len(records):
            # Window may still hide older file content.
            has_more = len(all_lines) > window
        return {
            "messages": page,
            "cursor": str(path.stat().st_size),
            "has_more_before": has_more,
            "before": skip,
            "next_before": next_before,
            "source": "jsonl",
            "history_truncated": history_truncated,
        }

    def read_hud(self, session: SessionRef) -> dict:
        """Best-effort model + context from transcript tail + Claude settings."""
        import os
        from pathlib import Path as _P

        path = _P(session.chat_history or session.session_dir or "")
        model = ""
        context_used = None
        context_total = 200_000
        # settings.json model suffix opus[1m] → 1M window
        try:
            settings = _P.home() / ".claude" / "settings.json"
            if settings.is_file():
                import json as _json

                cfg = _json.loads(settings.read_text(encoding="utf-8", errors="replace") or "{}")
                m = str(cfg.get("model") or "")
                if m:
                    model = m.split("/")[-1] or m
                if "1m" in m.lower() or "[1m]" in m.lower():
                    context_total = 1_000_000
        except Exception:  # noqa: BLE001
            pass
        if path.is_file():
            try:
                lines = bounded_lines(path, 512 * 1024)[0][-120:]
                import json as _json

                for line in reversed(lines):
                    try:
                        rec = _json.loads(line)
                    except Exception:  # noqa: BLE001
                        continue
                    if not isinstance(rec, dict):
                        continue
                    msg = rec.get("message") if isinstance(rec.get("message"), dict) else rec
                    if not isinstance(msg, dict):
                        continue
                    if not model:
                        m = str(msg.get("model") or rec.get("model") or "")
                        if m:
                            model = m.split("/")[-1] or m
                    usage = msg.get("usage") if isinstance(msg.get("usage"), dict) else None
                    if usage:
                        inp = usage.get("input_tokens") or usage.get("input")
                        cache_r = usage.get("cache_read_input_tokens") or 0
                        cache_c = usage.get("cache_creation_input_tokens") or 0
                        try:
                            used = int(inp or 0) + int(cache_r or 0) + int(cache_c or 0)
                            if used > 0:
                                context_used = used
                                break
                        except (TypeError, ValueError):
                            pass
            except Exception:  # noqa: BLE001
                pass
        pct = None
        if context_used is not None and context_total:
            pct = round(min(100.0, max(0.0, 100.0 * context_used / context_total)), 1)
        if context_used is not None and context_used > 180_000 and context_total < 500_000:
            context_total = 1_000_000
            pct = round(min(100.0, 100.0 * context_used / context_total), 1)
        return {
            "backend": self.backend_id,
            "session_id": session.session_id,
            "model": model or "claude",
            "model_alias": model or "claude",
            "context_used": context_used,
            "context_total": context_total if context_used is not None else None,
            "context_pct": pct,
            "available": context_used is not None or bool(model),
        }

    def build_new_command(self, cwd: str) -> str:
        return "claude"

    def build_resume_command(self, session_id: str) -> str:
        return f"claude --resume {session_id}"

    def normalize_status(self, runtime_status: RuntimeStatus, transcript_evidence: dict | None = None) -> RuntimeStatus:
        return normalized_status(runtime_status, transcript_evidence)

    def list_commands(self) -> list[dict]:
        from agent_backends.slash_commands import list_claude_commands

        return list_claude_commands()


BACKEND = ClaudeBackend()
