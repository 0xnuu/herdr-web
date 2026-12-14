"""Cursor CLI (cursor-agent) identity and projection; never calls a Runtime directly.

Storage facts (verified against cursor-agent 2026.08.11):

- ``~/.cursor/chats/<md5(cwd)>/<conversation-uuid>/`` holds ``meta.json``
  (cwd/title/timestamps), ``prompt_history.json`` (live user prompts) and
  ``store.db`` (content-addressed blobs, flushed on exit — not live).
- ``~/.cursor/cli-config.json`` is the live CLI selection: ``model.displayName``
  (e.g. ``Fable 5 1M High``) and ``selectedModel``. HUD prefers this over the
  empty ``store.db`` ``lastUsedModel`` while a session is still open.
- ``~/.cursor/projects/<sanitized-cwd>/agent-transcripts/<uuid>/<uuid>.jsonl``
  is the live conversation transcript: ``{"role": "user"|"assistant",
  "message": {"content": [...]}}`` rows interleaved with
  ``{"type": "turn_ended", "status": "success"|"error"}`` markers. Rows carry
  no timestamps; append order is the timeline.
- Herdr 0.9.3 detects the pane (``agent: "cursor"``) but exposes no
  ``agent_session``; binding uses the CLI process's open ``store.db`` handle,
  then a bounded ``meta.json`` scan of the exact cwd hash directory.
"""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
import time
from collections import OrderedDict
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock

from runtime.models import RuntimePane, RuntimeStatus

from .base import SessionRef, normalized_status, page_transcript_messages, strip_user_noise, trunc_text

_UUID_RE = re.compile(r"\A[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\Z")
_CURSOR_FOOTER_FAMILY = re.compile(
    r"(?i)\b(Fable\s*5|Opus\s*5|Sonnet\s*5|GPT-?5(?:\.\d)?|"
    r"Composer(?:\s+\d)?|Gemini|Codex\s*5|Cursor\s*Grok|Grok\s*4)"
)
_CURSOR_FOOTER_USAGE_AUTO = re.compile(r"(?i)^Auto\s*·\s*\d")
_CURSOR_FOOTER_PATH = re.compile(r"(?i)^(~|/|[A-Za-z]:\\)")
_CURSOR_FOOTER_MAX = re.compile(r"(?i)\s*·\s*MAX\s*$")
_STORE_DB_RE = re.compile(r"/chats/([0-9a-f]{32})/([0-9a-fA-F-]{36})/store\.db$")
_TRANSCRIPT_TAIL_BYTES = 8_000_000
_META_SCAN_LIMIT = 64
_META_MAX_AGE_SECONDS = 14 * 24 * 3600
_PID_SESSION_CACHE_TTL_S = 1.0


def _cursor_home() -> Path:
    return Path("~/.cursor").expanduser()


def _cwd_hash_candidates(cwd: str) -> list[str]:
    """Cursor keys ``chats/`` by md5 of the path string it launched with."""
    raw = str(cwd or "").strip()
    if not raw:
        return []
    values: list[str] = []
    expanded = str(Path(raw).expanduser())
    resolved = ""
    try:
        resolved = str(Path(raw).expanduser().resolve())
    except (OSError, RuntimeError):
        resolved = ""
    for value in (raw, expanded, resolved):
        if not value:
            continue
        digest = hashlib.md5(value.encode("utf-8")).hexdigest()
        if digest not in values:
            values.append(digest)
    return values


def _sanitized_project_names(cwd: str) -> list[str]:
    """Match Cursor's ``projects/<sanitized>`` directory naming."""
    names: list[str] = []
    raw = str(cwd or "").strip()
    candidates = [raw]
    try:
        candidates.append(str(Path(raw).expanduser().resolve()))
    except (OSError, RuntimeError):
        pass
    for value in candidates:
        if not value:
            continue
        # Verified against real ~/.cursor/projects entries: every
        # non-alphanumeric character becomes "-", case is preserved, and
        # leading dashes are trimmed (e.g. /Users/…/remote_code →
        # Users-…-remote-code, /private/tmp/x → private-tmp-x).
        sanitized = re.sub(r"[^A-Za-z0-9]", "-", value.strip()).strip("-")
        if sanitized and sanitized not in names:
            names.append(sanitized)
    return names


def _transcript_path_for(cwd: str, session_id: str) -> Path | None:
    """Nested layout first, flat fallback; exact ids only, no globbing."""
    clean = str(session_id or "").strip()
    if not _UUID_RE.match(clean):
        return None
    projects_root = _cursor_home() / "projects"
    for name in _sanitized_project_names(cwd):
        base = projects_root / name / "agent-transcripts"
        nested = base / clean / f"{clean}.jsonl"
        if nested.is_file():
            return nested
        flat = base / f"{clean}.jsonl"
        if flat.is_file():
            return flat
    return None


def _content_parts(value: object) -> list[dict]:
    if isinstance(value, list):
        return [item for item in value if isinstance(item, dict)]
    if isinstance(value, dict):
        return [value]
    return []


def _text_from_parts(parts: list[dict]) -> str:
    chunks: list[str] = []
    for part in parts:
        if str(part.get("type") or "") in {"text", ""}:
            text = str(part.get("text") or "").strip()
            if text:
                chunks.append(text)
    return "\n\n".join(chunks).strip()


def _tool_name(part: dict) -> str:
    return str(part.get("name") or part.get("tool") or "tool").strip() or "tool"


def _tool_label(part: dict) -> str:
    """Grok/Codex-shaped subject: ``Read path`` / ``run_terminal_command echo``.

    The Web activity rail classifies from ``message.tool`` plus this text.
    Dumping ``Read {"path":"..."}`` hid the path and forced a generic Run step.
    """
    name = _tool_name(part)
    raw_input = part.get("input")
    if not isinstance(raw_input, dict):
        return name
    for key in ("command", "cmd", "path", "file_path", "target_file", "pattern", "query", "url"):
        value = raw_input.get(key)
        if value is None:
            continue
        detail = str(value).strip().replace("\n", " ")
        if not detail:
            continue
        bounded, truncated = trunc_text(detail, 96)
        return f"{name} {bounded}".strip() + ("…" if truncated and not bounded.endswith("…") else "")
    return name


class CursorBackend:
    backend_id = "cursor"

    def __init__(self) -> None:
        self._pid_session_cache: OrderedDict[str, dict] = OrderedDict()
        self._pid_session_cache_lock = Lock()

    def detect(self, pane: RuntimePane, process_evidence: Sequence[str] = ()) -> float:
        evidence = " ".join((pane.command, pane.backend, *process_evidence)).lower()
        return 1.0 if "cursor" in evidence else 0.0

    # ── session binding ────────────────────────────────────────────────

    def _pid_store_session(self, pid: str) -> tuple[str, str] | None:
        """Exact live binding: the CLI keeps its session store.db open.

        ``/new-chat`` keeps the same PID and opens a new store.db. The cache
        is therefore a short TTL, not a process-lifetime pin.
        """
        clean_pid = str(pid or "").strip()
        if not clean_pid.isdigit():
            return None
        now = time.monotonic()
        with self._pid_session_cache_lock:
            cached = self._pid_session_cache.get(clean_pid)
            if cached is not None and now < float(cached.get("expires") or 0):
                return cached.get("value")
        value: tuple[str, str] | None = None
        try:
            result = subprocess.run(
                ["lsof", "-p", clean_pid, "-Fn"],
                capture_output=True,
                text=True,
                timeout=5,
            )
            for line in result.stdout.splitlines():
                if not line.startswith("n"):
                    continue
                match = _STORE_DB_RE.search(line[1:])
                if match:
                    value = (match.group(1), match.group(2))
                    break
        except (OSError, subprocess.SubprocessError):
            value = None
        with self._pid_session_cache_lock:
            self._pid_session_cache[clean_pid] = {
                "value": value,
                "expires": time.monotonic() + _PID_SESSION_CACHE_TTL_S,
            }
            self._pid_session_cache.move_to_end(clean_pid)
            while len(self._pid_session_cache) > 64:
                self._pid_session_cache.popitem(last=False)
        return value

    def invalidate_process_binding(self, pid: str) -> None:
        with self._pid_session_cache_lock:
            self._pid_session_cache.pop(str(pid or "").strip(), None)

    def _newest_meta_session(self, cwd: str) -> Path | None:
        """Bounded fallback: newest recently-updated session for this exact cwd."""
        chats_root = _cursor_home() / "chats"
        best: tuple[float, Path] | None = None
        now = datetime.now(timezone.utc).timestamp()
        for digest in _cwd_hash_candidates(cwd):
            base = chats_root / digest
            if not base.is_dir():
                continue
            try:
                children = sorted(base.iterdir(), key=lambda p: p.name)[:_META_SCAN_LIMIT]
            except OSError:
                continue
            for child in children:
                meta_path = child / "meta.json"
                if not child.is_dir() or not _UUID_RE.match(child.name) or not meta_path.is_file():
                    continue
                try:
                    meta = json.loads(meta_path.read_text(encoding="utf-8", errors="replace") or "{}")
                except (OSError, json.JSONDecodeError):
                    continue
                if not isinstance(meta, dict):
                    continue
                updated = float(meta.get("updatedAtMs") or meta.get("createdAtMs") or 0) / 1000.0
                if updated <= 0 or now - updated > _META_MAX_AGE_SECONDS:
                    continue
                if best is None or updated > best[0]:
                    best = (updated, child)
        return best[1] if best else None

    def resolve_session(self, pane: RuntimePane) -> SessionRef | None:
        chats_root = _cursor_home() / "chats"
        session_dir: Path | None = None

        # 1) Explicit Herdr-reported session identity (future-proof).
        if pane.agent_session_kind == "path" and pane.agent_session_value:
            candidate = Path(pane.agent_session_value).expanduser()
            try:
                resolved = candidate.resolve()
                if resolved.is_relative_to(chats_root.resolve()):
                    session_dir = resolved if resolved.is_dir() else resolved.parent
            except (OSError, RuntimeError):
                session_dir = None
        if session_dir is None and pane.agent_session_kind == "id" and pane.agent_session_value:
            clean = str(pane.agent_session_value).strip()
            if _UUID_RE.match(clean):
                for digest in _cwd_hash_candidates(pane.cwd):
                    candidate = chats_root / digest / clean
                    if candidate.is_dir():
                        session_dir = candidate
                        break

        # 2) Exact process binding through the open store.db handle.
        if session_dir is None:
            process_id = pane.agent_process_id
            if not process_id and pane.agent_session_kind == "process":
                process_id = pane.agent_session_value
            bound = self._pid_store_session(process_id) if process_id else None
            if bound is not None:
                candidate = chats_root / bound[0] / bound[1]
                if candidate.is_dir():
                    session_dir = candidate

        # Missing identity remains pending; cwd is not a session identity.
        if session_dir is None:
            return None

        session_id = session_dir.name
        transcript = _transcript_path_for(pane.cwd, session_id)
        return SessionRef(
            backend=self.backend_id,
            session_id=session_id,
            session_dir=str(session_dir),
            cwd=pane.cwd,
            chat_history=str(transcript) if transcript is not None else "",
            summary=str(session_dir / "store.db"),
        )

    # ── projections ────────────────────────────────────────────────────

    def _store_meta(self, session_dir: str) -> dict:
        """Read the tiny meta row of store.db without touching blob pages."""
        path = Path(session_dir or "") / "store.db"
        if not path.is_file():
            return {}
        import sqlite3

        try:
            con = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=0.5)
            try:
                rows = list(con.execute("SELECT value FROM meta LIMIT 4"))
            finally:
                con.close()
        except sqlite3.Error:
            return {}
        for (value,) in rows:
            text = str(value or "")
            if not text.startswith("{"):
                try:
                    text = bytes.fromhex(text).decode("utf-8", errors="replace")
                except ValueError:
                    continue
            try:
                decoded = json.loads(text)
            except json.JSONDecodeError:
                continue
            if isinstance(decoded, dict):
                return decoded
        return {}

    def _session_meta(self, session_dir: str) -> dict:
        path = Path(session_dir or "") / "meta.json"
        try:
            data = json.loads(path.read_text(encoding="utf-8", errors="replace") or "{}")
        except (OSError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    def read_transcript(
        self,
        session: SessionRef,
        cursor: str | None = None,
        limit: int = 80,
        before: int = 0,
    ) -> dict:
        path = Path(session.chat_history) if session.chat_history else None
        take = max(1, min(int(limit or 80), 300))
        skip = max(0, int(before or 0))
        if path is None or not path.is_file():
            return {
                "messages": [],
                "cursor": cursor,
                "user_turn_cursor": "",
                "has_more_before": False,
                "before": skip,
                "next_before": skip,
                "source": "unavailable",
                "session_id": session.session_id,
                "state": {"status": "unknown", "ui_status": "unknown", "busy": False, "tail": ""},
            }

        try:
            size = path.stat().st_size
            with path.open("rb") as handle:
                if size > _TRANSCRIPT_TAIL_BYTES:
                    handle.seek(size - _TRANSCRIPT_TAIL_BYTES)
                    handle.readline()
                raw = handle.read()
        except OSError:
            raw = b""
            size = 0
        lines = raw.decode("utf-8", errors="replace").splitlines()

        messages: list[dict] = []
        tail_state = ""
        latest_user_index = -1
        for index, line in enumerate(lines):
            line = line.strip()
            if not line or line[0] != "{":
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(record, dict):
                continue
            record_type = str(record.get("type") or "").strip().lower()
            if record_type == "turn_ended":
                status = str(record.get("status") or "").strip().lower()
                error_text = str(record.get("error") or "").strip()
                tail_state = "error" if status == "error" else "done"
                if status == "error" and error_text:
                    messages.append({
                        "id": f"cursor-sys-{index}",
                        "role": "system",
                        "kind": "system_event",
                        "text": error_text,
                        "severity": "warning",
                        "code": "turn_ended_error",
                        "backend": self.backend_id,
                        "source": "cursor_transcript",
                    })
                continue
            role = str(record.get("role") or "").strip().lower()
            message = record.get("message") if isinstance(record.get("message"), dict) else {}
            parts = _content_parts(message.get("content"))
            if role == "user":
                text = strip_user_noise(_text_from_parts(parts))
                if text:
                    messages.append({
                        "id": f"cursor-u-{index}",
                        "role": "user",
                        "kind": "text",
                        "text": text,
                        "backend": self.backend_id,
                        "source": "cursor_transcript",
                    })
                    latest_user_index = index
                tail_state = "started"
                continue
            if role == "assistant":
                for part_index, part in enumerate(parts):
                    part_type = str(part.get("type") or "").strip().lower()
                    if part_type in {"tool_use", "tool_call"}:
                        messages.append({
                            "id": f"cursor-t-{index}-{part_index}",
                            "role": "assistant",
                            "kind": "tool_use",
                            "tool": _tool_name(part),
                            "text": _tool_label(part),
                            "backend": self.backend_id,
                            "source": "cursor_transcript",
                        })
                    elif part_type in {"thinking", "reasoning"}:
                        text = str(part.get("text") or "").strip()
                        if text:
                            messages.append({
                                "id": f"cursor-th-{index}-{part_index}",
                                "role": "assistant",
                                "kind": "thinking",
                                "text": text,
                                "backend": self.backend_id,
                                "source": "cursor_transcript",
                            })
                text = _text_from_parts(parts)
                if text:
                    messages.append({
                        "id": f"cursor-a-{index}",
                        "role": "assistant",
                        "kind": "text",
                        "text": text,
                        "backend": self.backend_id,
                        "source": "cursor_transcript",
                    })
                tail_state = "message"
                continue

        page, has_more, next_before = page_transcript_messages(messages, limit=take, before=skip)

        if tail_state in {"started", "message"}:
            busy_status, busy = "working", True
        elif tail_state in {"done", "error"}:
            busy_status, busy = "idle", False
        else:
            busy_status, busy = "unknown", False

        return {
            "messages": page,
            "cursor": str(size),
            "user_turn_cursor": f"cursor-u-{latest_user_index}" if latest_user_index >= 0 else "",
            "has_more_before": has_more,
            "before": skip,
            "next_before": next_before,
            "source": "cursor_transcript",
            "session_id": session.session_id,
            "captured_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "state": {
                "status": busy_status,
                "ui_status": busy_status,
                "busy": busy,
                "tail": tail_state,
            },
        }

    def read_hud(self, session: SessionRef) -> dict:
        store_meta = self._store_meta(session.session_dir)
        session_meta = self._session_meta(session.session_dir)
        stored_id = str(store_meta.get("lastUsedModel") or "").strip()
        stored_alias = _pretty_model_name(stored_id)
        cli_id, cli_alias = _cli_selected_model()
        if stored_id and stored_alias.lower() not in {"", "auto"}:
            if cli_alias and _same_cursor_model_family(stored_id, cli_id):
                model_id, model_alias, source = cli_id or stored_id, cli_alias, "cli_config"
            else:
                model_id, model_alias, source = stored_id, stored_alias, "store_meta"
        elif cli_id or cli_alias:
            model_id, model_alias, source = (
                cli_id,
                cli_alias or _pretty_model_name(cli_id),
                "cli_config",
            )
        else:
            model_id, model_alias, source = stored_id, stored_alias, (
                "store_meta" if store_meta else "meta_json"
            )
        title = str(store_meta.get("name") or session_meta.get("title") or "").strip()
        return {
            "backend": self.backend_id,
            "session_id": session.session_id,
            "model": model_id or "auto",
            "model_alias": model_alias or "Auto",
            "title": title,
            "context_used": None,
            "context_total": None,
            "context_pct": None,
            "context_window": None,
            "source": source,
            "available": bool((model_id and model_id.lower() not in {"auto", "default"}) or title),
        }

    def refine_hud_from_screen(self, payload: dict, text: str) -> dict:
        """Replace an Auto placeholder with the live TUI footer model."""
        current = dict(payload or {})
        alias = str(current.get("model_alias") or "").strip()
        model = str(current.get("model") or "").strip()
        if alias.lower() not in {"", "auto"} and model.lower() not in {"", "auto", "default"}:
            return current
        parsed = parse_cursor_footer_model(text)
        if not parsed:
            return current
        current["model_alias"] = parsed
        if model.lower() in {"", "auto", "default"}:
            current["model"] = parsed
        current["source"] = "screen"
        current["available"] = True
        return current

    def build_new_command(self, cwd: str) -> str:
        # The Web create flow lands directly in the workspace transcript, so the
        # first-run workspace trust prompt must not silently eat the first turn.
        # Herdr spawn env forces AGENT_CLI_CREDENTIAL_STORE=file so a daemon
        # pane that inherited SSH_* does not hit cursor-agent's Darwin
        # keychain preflight.
        return "cursor-agent --trust"

    def build_resume_command(self, session_id: str) -> str:
        clean = str(session_id or "").strip()
        if not _UUID_RE.match(clean):
            raise ValueError("invalid cursor session id")
        return f"cursor-agent --trust --resume {clean}"

    def normalize_status(self, runtime_status: RuntimeStatus, transcript_evidence: dict | None = None) -> RuntimeStatus:
        return normalized_status(runtime_status, transcript_evidence)

    def list_commands(self) -> list[dict]:
        from agent_backends.slash_commands import list_cursor_commands

        return list_cursor_commands()


def _cli_config() -> dict:
    path = _cursor_home() / "cli-config.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace") or "{}")
    except (OSError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _cli_selected_model(config: dict | None = None) -> tuple[str, str]:
    data = config if isinstance(config, dict) else _cli_config()
    model = data.get("model") if isinstance(data.get("model"), dict) else {}
    selected = data.get("selectedModel") if isinstance(data.get("selectedModel"), dict) else {}
    model_id = str(model.get("modelId") or selected.get("modelId") or "").strip()
    alias = str(model.get("displayName") or model.get("displayNameShort") or "").strip()
    if not alias:
        alias = _pretty_model_name(model_id)
    if alias.lower() in {"", "auto", "default"}:
        return model_id, ""
    return model_id, alias


_CURSOR_MODEL_FAMILIES = (
    "claude-fable-5",
    "claude-opus-5",
    "claude-sonnet-5",
    "gpt-5.6-sol",
    "gpt-5.6-luna",
    "gpt-5.3-codex",
    "cursor-grok",
    "composer",
    "gemini",
)


def _cursor_model_family(model_id: str) -> str:
    low = str(model_id or "").strip().lower()
    for prefix in _CURSOR_MODEL_FAMILIES:
        if low.startswith(prefix):
            return prefix
    return low


def _same_cursor_model_family(left: str, right: str) -> bool:
    if not left or not right:
        return False
    return _cursor_model_family(left) == _cursor_model_family(right)


def parse_cursor_footer_model(text: str) -> str:
    """Read the live composer footer, ignoring Auto usage chrome and cwd."""
    lines = [line.strip() for line in str(text or "").splitlines() if line.strip()]
    for line in reversed(lines[-24:]):
        if _CURSOR_FOOTER_USAGE_AUTO.match(line) or _CURSOR_FOOTER_PATH.match(line):
            continue
        if "plan, search" in line.lower() or line.startswith("→"):
            continue
        if not (_CURSOR_FOOTER_FAMILY.search(line) or _CURSOR_FOOTER_MAX.search(line)):
            continue
        label = _CURSOR_FOOTER_MAX.sub("", line).strip()
        if label and label.lower() not in {"auto", "default"}:
            return label
    return ""


def _pretty_model_name(model_id: str) -> str:
    low = str(model_id or "").strip().lower()
    if not low or low in {"default", "auto"}:
        return "Auto"
    families = (
        ("claude-fable-5", "Fable 5"),
        ("claude-opus-5", "Opus 5"),
        ("claude-sonnet-5", "Sonnet 5"),
        ("gpt-5.6-sol", "GPT-5.6 Sol"),
        ("gpt-5.6-luna", "GPT-5.6 Luna"),
        ("gpt-5.3-codex", "Codex 5.3"),
        ("cursor-grok", "Cursor Grok"),
        ("composer", "Composer"),
        ("gemini", "Gemini"),
    )
    for prefix, label in families:
        if low.startswith(prefix):
            suffix = low[len(prefix):].strip("-")
            extras = [token for token in suffix.split("-") if token and token not in {"thinking"}]
            pretty_extras = " ".join(token.upper() if token in {"xhigh"} else token.title() for token in extras)
            return (label + (" " + pretty_extras if pretty_extras else "")).strip()
    return model_id.replace("-", " ").title()


BACKEND = CursorBackend()

__all__ = ["BACKEND", "CursorBackend", "parse_cursor_footer_model"]
