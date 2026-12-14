"""Kimi Code CLI identity, session binding, transcript, and HUD projection."""

from __future__ import annotations

import hashlib
import json
import os
import re
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from runtime.models import RuntimePane, RuntimeStatus

from .base import SessionRef, normalized_status, page_transcript_messages, strip_user_noise, trunc_text

_SAFE_SESSION_ID = re.compile(r"\A[A-Za-z0-9._-]+\Z")
_TAIL_BYTES = 16 * 1024 * 1024


def kimi_home() -> Path:
    return Path(os.environ.get("KIMI_CODE_HOME") or "~/.kimi-code").expanduser().resolve()


def _norm_cwd(value: str) -> str:
    try:
        return str(Path(value).expanduser().resolve())
    except (OSError, RuntimeError):
        return str(value or "").strip()


def _safe_session_id(value: str) -> str:
    session_id = str(value or "").strip()
    if (
        not session_id
        or len(session_id) > 512
        or session_id in {".", ".."}
        or not _SAFE_SESSION_ID.fullmatch(session_id)
    ):
        raise ValueError("invalid kimi session id")
    return session_id


def _read_json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8", errors="replace") or "{}")
    except (OSError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def read_kimi_session_index() -> dict[str, dict]:
    """Read Kimi's deletion-aware index and reject escaped session paths."""
    home = kimi_home()
    sessions_root = (home / "sessions").resolve()
    try:
        lines = (home / "session_index.jsonl").read_text(
            encoding="utf-8", errors="replace"
        ).splitlines()
    except OSError:
        return {}
    entries: dict[str, dict] = {}
    for line in lines:
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(record, dict):
            continue
        try:
            session_id = _safe_session_id(str(record.get("sessionId") or ""))
        except ValueError:
            continue
        if record.get("deleted") is True:
            entries.pop(session_id, None)
            continue
        raw_dir = str(record.get("sessionDir") or "").strip()
        if not raw_dir or not Path(raw_dir).is_absolute():
            continue
        try:
            session_dir = Path(raw_dir).resolve()
            if not session_dir.is_relative_to(sessions_root) or session_dir.name != session_id:
                continue
        except (OSError, RuntimeError):
            continue
        state = _read_json(session_dir / "state.json")
        entries[session_id] = {
            "session_id": session_id,
            "session_dir": session_dir,
            # state.json is self-describing and authoritative after relocation.
            "work_dir": str(state.get("workDir") or record.get("workDir") or ""),
            "state": state,
        }
    return entries


def _parts(value: Any) -> list[dict]:
    if isinstance(value, list):
        return [part for part in value if isinstance(part, dict)]
    if isinstance(value, dict):
        return [value]
    if isinstance(value, str):
        return [{"type": "text", "text": value}]
    return []


def _parts_text(value: Any, *, thinking: bool = False) -> str:
    accepted = {"think", "thinking", "reasoning"} if thinking else {
        "text", "input_text", "output_text", "",
    }
    chunks: list[str] = []
    for part in _parts(value):
        if str(part.get("type") or "").lower() not in accepted:
            continue
        text = str(part.get("text") or part.get("content") or "").strip()
        if text:
            chunks.append(text)
    return "\n\n".join(chunks).strip()


def _tool_label(name: str, args: Any) -> str:
    clean_name = str(name or "tool").strip() or "tool"
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except json.JSONDecodeError:
            args = {}
    if isinstance(args, dict):
        for key in ("command", "cmd", "path", "file_path", "target_file", "pattern", "query", "url"):
            detail = str(args.get(key) or "").strip().replace("\n", " ")
            if detail:
                bounded, cut = trunc_text(detail, 96)
                return f"{clean_name} {bounded}" + ("…" if cut else "")
    return clean_name


def _tool_result_text(result: Any) -> str:
    if isinstance(result, dict):
        output = result.get("output")
        if output is None:
            output = result.get("content") or result.get("result")
    else:
        output = result
    if isinstance(output, str):
        return output.strip()
    text = _parts_text(output)
    if text:
        return text
    if output is None:
        return ""
    try:
        return json.dumps(output, ensure_ascii=False)
    except (TypeError, ValueError):
        return str(output)


def kimi_event(record: dict) -> dict:
    event = record.get("event")
    if str(record.get("type") or "") == "context.append_loop_event" and isinstance(event, dict):
        return event
    return record


def kimi_record_type(record: dict) -> str:
    return str(kimi_event(record).get("type") or record.get("_name") or "").lower()



def kimi_failure_projection(records: list[dict]) -> tuple[dict[int, dict], dict | None]:
    from agent_backends.system_events import failure_system_event
    notices, current, slot = {}, None, ""
    for index, record in enumerate(records):
        event = kimi_event(record)
        kind = str(event.get("type") or record.get("type") or "").lower()
        message = record.get("message") if isinstance(record.get("message"), dict) else {}
        if kind in {"turn.prompt", "turn.steer", "prompt.accepted", "step.begin", "step.retrying", "context.undo"} or (kind == "context.append_message" and message.get("role") == "user"):
            current = None
            slot = str(event.get("promptId") or record.get("promptId") or record.get("timestamp") or index)
        reason = str(event.get("reason") or event.get("finishReason") or "").lower()
        failed = kind == "error" or (kind in {"turn.ended", "prompt.completed"} and reason == "failed") or (kind == "step.end" and reason in {"filtered", "max_tokens"})
        if failed:
            explicit = event.get("error") or event.get("message")
            if not explicit and current is not None:
                continue
            detail = explicit or (reason if reason else "CLI 请求失败")
            candidate = failure_system_event("kimi", detail, slot or str(index), record.get("timestamp") or record.get("time"))
            if current is not None and current["raw_text"] == candidate["raw_text"]:
                continue
            if explicit and current is not None and current.get("raw_text") in {"failed", "CLI 请求失败"}:
                for old_index in list(notices):
                    if notices[old_index] is current:
                        del notices[old_index]
            identity = (slot or str(index)) + ":" + hashlib.sha256(candidate["raw_text"].encode()).hexdigest()[:16]
            current = failure_system_event("kimi", detail, identity, record.get("timestamp") or record.get("time"))
            notices[index] = current
        elif kind in {"turn.cancel", "prompt.aborted", "turn.interrupted"} or (kind in {"turn.ended", "prompt.completed"} and reason in {"completed", "cancelled"}):
            current = None
    return notices, current


class KimiBackend:
    backend_id = "kimi"

    def detect(self, pane: RuntimePane, process_evidence: Sequence[str] = ()) -> float:
        evidence = " ".join((pane.command, pane.backend, *process_evidence)).lower()
        return 1.0 if "kimi" in evidence else 0.0

    def resolve_session(self, pane: RuntimePane) -> SessionRef | None:
        # Herdr's Kimi hook supplies this durable ID. Never use cwd recency as
        # an identity substitute because several Kimi panes can share one cwd.
        if pane.agent_session_kind != "id" or not pane.agent_session_value:
            return None
        try:
            session_id = _safe_session_id(pane.agent_session_value)
        except ValueError:
            return None
        entry = read_kimi_session_index().get(session_id)
        if not entry:
            return None
        work_dir = str(entry.get("work_dir") or "")
        if not work_dir or _norm_cwd(work_dir) != _norm_cwd(pane.cwd):
            return None
        session_dir = Path(entry["session_dir"])
        wire = session_dir / "agents" / "main" / "wire.jsonl"
        if not wire.is_file():
            return None
        return SessionRef(
            backend=self.backend_id,
            session_id=session_id,
            session_dir=str(session_dir),
            cwd=work_dir,
            chat_history=str(wire),
            summary=str(session_dir / "state.json"),
        )

    @staticmethod
    def _read_tail(path: Path) -> tuple[list[dict], int, bool]:
        try:
            size = path.stat().st_size
            start = max(0, size - _TAIL_BYTES)
            with path.open("rb") as handle:
                handle.seek(start)
                raw = handle.read(_TAIL_BYTES)
        except OSError:
            return [], 0, False
        truncated = start > 0
        if truncated:
            newline = raw.find(b"\n")
            raw = raw[newline + 1 :] if newline >= 0 else b""
        records: list[dict] = []
        for line in raw.decode("utf-8", errors="replace").splitlines():
            try:
                value = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(value, dict):
                records.append(value)
        return records, size, truncated

    def read_transcript(
        self,
        session: SessionRef,
        cursor: str | None = None,
        limit: int = 80,
        before: int = 0,
    ) -> dict:
        path = Path(session.chat_history)
        records, size, truncated = self._read_tail(path)
        if not path.is_file():
            return {
                "messages": [], "cursor": cursor, "has_more_before": False,
                "before": before, "source": "unavailable", "state": {"status": "unknown"},
            }
        messages: list[dict] = []
        open_steps: dict[str, dict] = {}
        latest_user_id = ""
        tail = "unknown"
        history_revision = "kimi:none"
        failure_notices, failure = kimi_failure_projection(records)

        def push(role: str, kind: str, text: str, *, mid: str, ts: Any = None, tool: str = "") -> None:
            body = str(text or "").strip()
            if not body and kind != "tool_use":
                return
            item = {
                "id": mid, "role": role, "kind": kind, "text": body, "ts": ts,
                "backend": self.backend_id, "source": "kimi_wire",
            }
            if tool:
                item["tool"] = tool
            messages.append(item)

        for index, record in enumerate(records):
            if index in failure_notices:
                messages.append(failure_notices[index])
            record_type = str(record.get("type") or record.get("_name") or "").lower()
            ts = record.get("time") or record.get("timestamp") or record.get("ts")
            if record_type == "context.undo":
                # Native wire is append-only: undo removes user turns from
                # context, not bytes from this log. Honor it before paging.
                try:
                    count = max(0, int(record.get("count") or 0))
                except (TypeError, ValueError):
                    count = 0
                starts = [i for i, message in enumerate(messages) if message.get("role") == "user"]
                if count and starts:
                    del messages[starts[max(0, len(starts) - count)]:]
                latest_user_id = next((str(m["id"]) for m in reversed(messages) if m.get("role") == "user"), "")
                open_steps.clear()
                tail = "done"
                # Tail-relative indexes change when ordinary appends move the
                # bounded read window; native event content stays stable.
                event_id = hashlib.sha256(json.dumps(
                    record, sort_keys=True, ensure_ascii=False,
                    separators=(",", ":"),
                ).encode()).hexdigest()[:32]
                history_revision = f"kimi:undo:{event_id}"
                continue
            if record_type in {"turn.prompt", "turn.steer"}:
                origin = record.get("origin")
                origin_kind = str(origin.get("kind") if isinstance(origin, dict) else origin or "user").lower()
                if origin_kind == "user":
                    text = strip_user_noise(_parts_text(record.get("input")))
                    if text:
                        latest_user_id = str(record.get("promptId") or f"kimi-u-{index}")
                        push("user", "text", text, mid=latest_user_id, ts=ts)
                tail = "started"
                continue
            if record_type == "context.append_message":
                message = record.get("message") if isinstance(record.get("message"), dict) else {}
                role = str(message.get("role") or "").lower()
                origin = message.get("origin") if isinstance(message.get("origin"), dict) else {}
                if role == "user" and str(origin.get("kind") or "user").lower() in {"user", "human"}:
                    text = strip_user_noise(_parts_text(message.get("content")))
                    if text:
                        latest_user_id = str(message.get("id") or f"kimi-u-{index}")
                        if not messages or messages[-1].get("role") != "user" or messages[-1].get("text") != text:
                            push("user", "text", text, mid=latest_user_id, ts=ts)
                    tail = "started"
                elif role == "assistant":
                    thinking = _parts_text(message.get("content"), thinking=True)
                    text = _parts_text(message.get("content"))
                    if thinking:
                        push("assistant", "thinking", thinking, mid=f"kimi-th-{index}", ts=ts)
                    if text:
                        push("assistant", "text", text, mid=str(message.get("id") or f"kimi-a-{index}"), ts=ts)
                    for call_index, call in enumerate(message.get("toolCalls") or []):
                        if isinstance(call, dict):
                            name = str(call.get("name") or "tool")
                            push("assistant", "tool_use", _tool_label(name, call.get("arguments")), mid=str(call.get("id") or f"kimi-t-{index}-{call_index}"), ts=ts, tool=name)
                elif role == "tool":
                    push("tool", "tool_result", _parts_text(message.get("content")), mid=str(message.get("toolCallId") or f"kimi-r-{index}"), ts=ts)
                continue

            event = kimi_event(record)
            event_type = str(event.get("type") or record_type).lower()
            if event_type == "step.begin":
                step_id = str(event.get("uuid") or f"step-{index}")
                open_steps[step_id] = {"texts": [], "thinking": []}
                tail = "started"
            elif event_type == "content.part":
                step = open_steps.get(str(event.get("stepUuid") or ""))
                part = event.get("part") if isinstance(event.get("part"), dict) else {}
                if step is not None:
                    text = str(part.get("text") or "").strip()
                    if text and str(part.get("type") or "").lower() in {"think", "thinking", "reasoning"}:
                        step["thinking"].append(text)
                    elif text:
                        step["texts"].append(text)
            elif event_type == "tool.call":
                name = str(event.get("name") or "tool")
                push("assistant", "tool_use", _tool_label(name, event.get("args")), mid=str(event.get("toolCallId") or f"kimi-t-{index}"), ts=ts, tool=name)
                tail = "started"
            elif event_type == "tool.result":
                text = _tool_result_text(event.get("result"))
                if len(text) > 4000:
                    text = trunc_text(text, 4000)[0] + "\n…(truncated)"
                push("tool", "tool_result", text, mid=str(event.get("toolCallId") or f"kimi-r-{index}"), ts=ts)
            elif event_type == "step.end":
                step_id = str(event.get("uuid") or "")
                step = open_steps.pop(step_id, None)
                if step:
                    if step["thinking"]:
                        push("assistant", "thinking", "\n\n".join(step["thinking"]), mid=f"kimi-th-{step_id}", ts=ts)
                    if step["texts"]:
                        push("assistant", "text", "\n\n".join(step["texts"]), mid=f"kimi-a-{step_id}", ts=ts)
                reason = str(event.get("finishReason") or "").lower()
                tail = "done" if reason in {"end_turn", "completed", "stop"} else "started"
            elif event_type in {"turn.ended", "prompt.completed", "error"}:
                open_steps.clear()
                tail = "done" if str(event.get("reason") or "completed").lower() == "completed" else "error"
            elif event_type in {"turn.cancel", "prompt.aborted", "turn.interrupted"}:
                tail = "error"

        page, has_more, next_before = page_transcript_messages(messages, limit=limit, before=before)
        busy = not failure and (tail == "started" or bool(open_steps))
        status = "blocked" if failure else "working" if busy else ("idle" if tail in {"done", "error"} else "unknown")
        return {
            "messages": page, "cursor": str(size), "user_turn_cursor": latest_user_id,
            "has_more_before": has_more, "before": max(0, int(before or 0)),
            "next_before": next_before, "source": "kimi_wire", "session_id": session.session_id,
            "history_revision": history_revision, "history_truncated": truncated,
            "captured_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "state": {"status": status, "ui_status": status, "busy": busy, "tail": tail, "error": failure},
            "hud": self.read_hud(session),
        }

    def read_hud(self, session: SessionRef) -> dict:
        records, _size, _truncated = self._read_tail(Path(session.chat_history))
        state = _read_json(Path(session.summary))
        model = model_alias = thinking = ""
        context_used: int | None = None
        for record in records:
            record_type = str(record.get("type") or record.get("_name") or "").lower()
            if record_type in {"config.update", "profile.bind"}:
                model_alias = str(record.get("modelAlias") or model_alias).strip()
                thinking = str(record.get("thinkingEffort") or record.get("thinkingLevel") or thinking).strip()
            elif record_type == "usage.record":
                model = str(record.get("model") or model).strip()
            elif record_type == "context.update_token_count":
                try:
                    context_used = int(record.get("tokenCount"))
                except (TypeError, ValueError):
                    pass
            event = kimi_event(record)
            if str(event.get("type") or "").lower() == "step.end" and isinstance(event.get("usage"), dict):
                try:
                    total = sum(int(event["usage"].get(key) or 0) for key in ("inputOther", "output", "inputCacheRead", "inputCacheCreation"))
                except (TypeError, ValueError):
                    total = 0
                if total > 0:
                    context_used = total
        alias = model_alias or model or "Kimi"
        if thinking and thinking.lower() != "off":
            alias = f"{alias} · {thinking}"
        title = str(state.get("title") or state.get("lastPrompt") or "").strip()
        return {
            "backend": self.backend_id, "session_id": session.session_id,
            "model": model or model_alias or "default", "model_alias": alias,
            "title": title, "context_used": context_used, "context_total": None,
            "context_pct": None, "context_window": None, "source": "kimi_wire",
            "available": bool(model or model_alias or title or context_used is not None),
        }

    def build_new_command(self, cwd: str) -> str:
        return "kimi"

    def build_resume_command(self, session_id: str) -> str:
        return f"kimi --session {_safe_session_id(session_id)}"

    def normalize_status(self, runtime_status: RuntimeStatus, transcript_evidence: dict | None = None) -> RuntimeStatus:
        return normalized_status(runtime_status, transcript_evidence)

    def list_commands(self) -> list[dict]:
        from agent_backends.slash_commands import list_kimi_commands

        return list_kimi_commands()


BACKEND = KimiBackend()

__all__ = ["BACKEND", "KimiBackend", "kimi_event", "kimi_home", "kimi_record_type", "read_kimi_session_index"]
