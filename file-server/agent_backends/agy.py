"""Antigravity (agy / Gemini) CLI identity, session binding, transcript, and HUD projection."""

from __future__ import annotations

import fcntl
import json
import os
import re
from collections.abc import Sequence
from pathlib import Path
from typing import Any
from urllib.parse import quote

from runtime.models import RuntimePane, RuntimeStatus

from .base import SessionRef, normalized_status, page_transcript_messages, strip_user_noise, trunc_text
from .system_events import build_system_event

_SAFE_SESSION_ID = re.compile(r"\A[A-Za-z0-9._-]+\Z")
_TAIL_BYTES = 16 * 1024 * 1024
USER_REQUEST_RE = re.compile(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", re.DOTALL)
MODEL_CHANGE_RE = re.compile(
    r"changed setting `?Model Selection`? from [^\n]+? to ([^\n]+?)(?:\.\s+[A-Z]|\.$|\n)",
    re.IGNORECASE,
)


def agy_home() -> Path:
    return Path(os.environ.get("ANTIGRAVITY_APP_DATA_DIR") or "~/.gemini/antigravity-cli").expanduser().resolve()


def ensure_trusted_workspace(cwd: str) -> bool:
    """Ensure ``cwd`` is listed in agy's ``trustedWorkspaces`` before launch."""
    normalized = _norm_cwd(cwd)
    if not normalized or not Path(normalized).is_dir():
        return False
    home = agy_home()
    settings_path = home / "settings.json"
    lock_path = home / "settings.json.auto-trust.lock"
    try:
        home.mkdir(parents=True, exist_ok=True)
        with lock_path.open("a+", encoding="utf-8") as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                data = _read_json(settings_path)
                trusted = data.get("trustedWorkspaces")
                if not isinstance(trusted, list):
                    trusted = []
                existing = {_norm_cwd(str(item)) for item in trusted if isinstance(item, str) and item.strip()}
                if normalized in existing:
                    return False
                trusted.append(normalized)
                data["trustedWorkspaces"] = trusted
                tmp = settings_path.with_suffix(".json.remote-code.tmp")
                tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
                try:
                    mode = settings_path.stat().st_mode & 0o777
                except OSError:
                    mode = 0o600
                tmp.chmod(mode)
                tmp.replace(settings_path)
                return True
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
    except OSError:
        return False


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
        raise ValueError("invalid agy session id")
    return session_id


def _read_json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8", errors="replace") or "{}")
    except (OSError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


_SAFE_IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif"})
_SAFE_MEDIA_NAME = re.compile(r"\A[A-Za-z0-9._-]+\Z")
_UPLOADED_MEDIA_LINE_RE = re.compile(r"^\s*-\s+(/[^\r\n]+?\.(?:png|jpe?g|webp|gif))\s*$", re.I | re.M)
_SCREENSHOT_PATH_RE = re.compile(r"(?:/Users/[^/\s]+/|~/|/)?(?:[^/\s]+/)?Screenshot/([A-Za-z0-9._-]+\.(?:png|jpe?g|webp|gif))", re.I)


def extract_user_images(content: str, session_id: str = "") -> list[dict]:
    """Extract safe preview URLs for images attached to an agy user turn."""
    if not content:
        return []
    out: list[dict] = []
    seen: set[str] = set()
    safe_sid = ""
    if session_id:
        try:
            safe_sid = _safe_session_id(session_id)
        except ValueError:
            safe_sid = ""
    home_brain = (agy_home() / "brain").resolve()

    def add(url: str, name: str) -> None:
        if url and url not in seen and len(out) < 12:
            seen.add(url)
            out.append({"url": url, "name": name})

    for match in _UPLOADED_MEDIA_LINE_RE.finditer(content):
        raw_path = match.group(1).strip()
        try:
            resolved = Path(raw_path).resolve()
        except OSError:
            continue
        name = resolved.name
        if not _SAFE_MEDIA_NAME.fullmatch(name) or resolved.suffix.lower() not in _SAFE_IMAGE_EXTS:
            continue
        if safe_sid:
            expected_dir = (home_brain / safe_sid / ".user_uploaded").resolve()
            if resolved.is_relative_to(expected_dir):
                add(f"/files-api/term/runtime/agy-media/{safe_sid}/{name}", name)
                continue
        ss_match = _SCREENSHOT_PATH_RE.search(raw_path)
        if ss_match:
            ss_name = ss_match.group(1)
            add(f"/files-api/download?path={quote('Screenshot/' + ss_name, safe='')}", ss_name)

    for match in _SCREENSHOT_PATH_RE.finditer(content):
        ss_name = match.group(1)
        if _SAFE_MEDIA_NAME.fullmatch(ss_name):
            add(f"/files-api/download?path={quote('Screenshot/' + ss_name, safe='')}", ss_name)

    return out


def extract_user_prompt(content: str) -> str:
    if not content:
        return ""
    match = USER_REQUEST_RE.search(content)
    text = match.group(1).strip() if match else content.strip()
    cleaned = strip_user_noise(text)
    if cleaned:
        return cleaned
    img_match = re.search(r"The user has uploaded\s+(\d+)\s+image\(s\)", content, re.I)
    if img_match:
        return f"[已上传 {img_match.group(1)} 张图片]"
    return ""


def _format_agy_model_slug(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    if " " in text:
        return text
    slug = text.lower()
    effort_map = {"low": "Low", "medium": "Medium", "high": "High", "xhigh": "XHigh"}
    effort = ""
    for suffix, label in effort_map.items():
        if slug.endswith("-" + suffix):
            slug = slug[: -(len(suffix) + 1)]
            effort = label
            break
    parts = [p.capitalize() if not p.isdigit() else p for p in slug.split("-") if p]
    name = " ".join(parts) if parts else text
    return f"{name} ({effort})" if effort else name


def _strip_tool_timestamps(text: str) -> str:
    lines = str(text or "").splitlines()
    idx = 0
    while idx < len(lines) and re.match(r"^(?:Created At|Completed At):\s+\S+", lines[idx]):
        idx += 1
    return "\n".join(lines[idx:]).strip()


_AGY_TOOL_ACTIONS = {
    "run_command": "正在执行命令…",
    "read_file": "正在读取文件…",
    "edit_file": "正在修改文件…",
    "write_file": "正在写入文件…",
    "search_web": "正在检索资料…",
    "invoke_subagent": "正在调度子代理…",
    "run_workflow": "正在运行工作流…",
    "manage_task": "正在查看后台任务…",
    "ask_question": "等待回答问题…",
}


def _extract_update_steps(args: Any) -> list[dict]:
    if not isinstance(args, dict):
        return []
    raw_steps = args.get("steps")
    if not isinstance(raw_steps, list):
        return []
    out: list[dict] = []
    for item in raw_steps[:12]:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        status = str(item.get("status") or "pending").strip().lower()
        if status not in {"pending", "in_progress", "done", "skipped", "failed"}:
            status = "pending"
        out.append({"title": title[:160], "status": status})
    return out


def _action_label_for_tool(name: str) -> str:
    clean = str(name or "").strip()
    if not clean or clean == "update_steps":
        return ""
    return _AGY_TOOL_ACTIONS.get(clean, f"正在运行 {clean}…")


_PATH_ARG_KEYS = frozenset({"Path", "file_path", "path", "AbsolutePath", "TargetFile", "SearchDirectory"})


def _tool_label(name: str, args: Any) -> str:
    tool_name = str(name or "tool").strip()
    if isinstance(args, dict):
        for key in ("CommandLine", "command", "query", "Path", "file_path", "path", "AbsolutePath", "TargetFile", "SearchDirectory", "Url", "Prompt"):
            val = args.get(key)
            if val is not None and str(val).strip():
                snippet = str(val).strip().replace("\n", " ")
                cap = 240 if key in _PATH_ARG_KEYS else 100
                if len(snippet) > cap:
                    snippet = snippet[:cap] + "…"
                return f"{tool_name}({snippet})"
    return f"{tool_name}()"


class AgyBackend:
    backend_id = "agy"

    def detect(self, pane: RuntimePane, process_evidence: Sequence[str] = ()) -> float:
        evidence = " ".join((pane.command, pane.backend, *process_evidence)).lower()
        if any(keyword in evidence for keyword in ("agy", "antigravity", "gemini")):
            return 1.0
        return 0.0

    def resolve_session(self, pane: RuntimePane) -> SessionRef | None:
        home = agy_home()
        session_id = ""
        # 1. Prefer durable session ID from Herdr hook
        if pane.agent_session_kind == "id" and pane.agent_session_value:
            try:
                session_id = _safe_session_id(pane.agent_session_value)
            except ValueError:
                session_id = ""

        # Never infer ownership from cwd/history recency.
        if not session_id:
            return None

        brain_dir = home / "brain" / session_id
        # Prefer transcript_full.jsonl: compact transcript.jsonl slices out the
        # middle of long >3 KiB replies with ``<truncated N bytes>`` markers.
        transcript_file = brain_dir / ".system_generated" / "logs" / "transcript_full.jsonl"
        if not transcript_file.is_file():
            transcript_file = brain_dir / ".system_generated" / "logs" / "transcript.jsonl"
            if not transcript_file.is_file():
                return None

        return SessionRef(
            backend=self.backend_id,
            session_id=session_id,
            session_dir=str(brain_dir),
            cwd=pane.cwd,
            chat_history=str(transcript_file),
            summary="",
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
                "messages": [],
                "cursor": cursor,
                "has_more_before": False,
                "before": before,
                "source": "unavailable",
                "state": {"status": "unknown"},
            }

        messages: list[dict] = []
        latest_user_id = ""
        tail = "unknown"
        latest_model = ""
        latest_context_used: int | None = None
        latest_error: dict | None = None
        latest_steps: list[dict] = []
        active_action = ""
        skip_update_steps_ok = 0

        def push(role: str, kind: str, text: str, *, mid: str, ts: Any = None, tool: str = "", images: list[dict] | None = None) -> None:
            body = str(text or "").strip()
            if not body and kind != "tool_use" and not images:
                return
            item = {
                "id": mid,
                "role": role,
                "kind": kind,
                "text": body,
                "ts": ts,
                "backend": self.backend_id,
                "source": "agy_transcript",
            }
            if tool:
                item["tool"] = tool
            if images:
                item["images"] = images
            messages.append(item)

        for index, record in enumerate(records):
            step_index = record.get("step_index", index)
            record_type = str(record.get("type") or "").upper()
            ts = record.get("created_at")

            if record_type == "USER_INPUT":
                raw_content = str(record.get("content") or "")
                prompt_text = extract_user_prompt(raw_content)
                user_images = extract_user_images(raw_content, session.session_id)
                model_match = MODEL_CHANGE_RE.search(raw_content)
                if model_match:
                    latest_model = model_match.group(1).strip()
                if prompt_text or user_images:
                    latest_user_id = f"agy-u-{step_index}"
                    push("user", "text", prompt_text, mid=latest_user_id, ts=ts, images=user_images)
                tail = "started"
                latest_error = None
                latest_steps = []
                active_action = "正在思考…"
                skip_update_steps_ok = 0
                continue

            if record_type == "PLANNER_RESPONSE":
                rec_model = str(record.get("model") or "").strip()
                if rec_model:
                    formatted_model = _format_agy_model_slug(rec_model)
                    if formatted_model:
                        latest_model = formatted_model
                try:
                    in_tok = int(record.get("input_tokens") or 0)
                    cache_tok = int(record.get("cache_read_tokens") or 0)
                    if in_tok + cache_tok > 0:
                        latest_context_used = in_tok + cache_tok
                except (TypeError, ValueError):
                    pass
                thinking = str(record.get("thinking") or "").strip()
                content = str(record.get("content") or "").strip()
                tool_calls = record.get("tool_calls") or []

                if thinking:
                    push("assistant", "thinking", thinking, mid=f"agy-th-{step_index}", ts=ts)
                    active_action = "正在思考…"

                for call_idx, call in enumerate(tool_calls):
                    if isinstance(call, dict):
                        name = str(call.get("name") or "tool")
                        if name == "update_steps":
                            parsed_steps = _extract_update_steps(call.get("args"))
                            if parsed_steps:
                                latest_steps = parsed_steps
                            skip_update_steps_ok += 1
                            continue
                        action_hint = _action_label_for_tool(name)
                        if action_hint:
                            active_action = action_hint
                        label = _tool_label(name, call.get("args"))
                        push("assistant", "tool_use", label, mid=f"agy-t-{step_index}-{call_idx}", ts=ts, tool=name)

                if content:
                    push("assistant", "text", content, mid=f"agy-a-{step_index}", ts=ts)

                status = str(record.get("status") or "").upper()
                if status == "DONE" and not tool_calls:
                    tail = "done"
                    latest_error = None
                    active_action = ""
                elif status == "ERROR":
                    tail = "error"
                    err_text = str(record.get("error") or content or "Agy planner error").strip()
                    latest_error = build_system_event(
                        backend=self.backend_id,
                        severity="warning",
                        code="agy_planner_error",
                        text=f"Agy 执行出错：{err_text}",
                        raw_text=err_text,
                        source="agy_transcript",
                        identity=f"agy-err-{step_index}",
                        ts=ts,
                    )
                    messages.append(latest_error)
                else:
                    tail = "started"
                continue

            if record_type == "ERROR_MESSAGE":
                err_text = str(record.get("error") or record.get("content") or "Agy request error").strip()
                latest_error = build_system_event(
                    backend=self.backend_id,
                    severity="warning",
                    code="agy_error_message",
                    text=f"Agy 错误：{err_text}",
                    raw_text=err_text,
                    source="agy_transcript",
                    identity=f"agy-err-{step_index}",
                    ts=ts,
                )
                messages.append(latest_error)
                tail = "error"
                continue

            if record_type == "GENERIC":
                result_text = _strip_tool_timestamps(str(record.get("content") or ""))
                if skip_update_steps_ok > 0 and result_text.strip() == "OK":
                    skip_update_steps_ok -= 1
                    continue
                if len(result_text) > 4000:
                    result_text = trunc_text(result_text, 4000)[0] + "\n…(truncated)"
                if result_text:
                    push("tool", "tool_result", result_text, mid=f"agy-r-{step_index}", ts=ts)
                continue

        page, has_more, next_before = page_transcript_messages(messages, limit=limit, before=before)
        if truncated and not has_more:
            has_more = True

        busy = tail == "started"
        status = "working" if busy else ("blocked" if tail == "error" else ("idle" if tail == "done" else "unknown"))

        return {
            "messages": page,
            "cursor": str(len(records)),
            "has_more_before": has_more,
            "before": next_before,
            "source": "agy_transcript",
            "state": {
                "status": status,
                "latest_user_id": latest_user_id,
                "tail": tail,
                "has_transcript": bool(records),
                "model": latest_model,
                "context_used": latest_context_used,
                "steps": latest_steps if busy else [],
                "active_action": active_action if busy else "",
                "error": latest_error if tail == "error" else None,
            },
        }

    def read_hud(self, session: SessionRef | None) -> dict:
        home = agy_home()
        settings = _read_json(home / "settings.json")
        model = str(settings.get("model") or "Gemini")
        context_used: int | None = None

        if session is not None:
            transcript_data = self.read_transcript(session, limit=5)
            state = transcript_data.get("state", {})
            detected_model = state.get("model")
            if detected_model:
                model = detected_model
            if isinstance(state.get("context_used"), int) and state["context_used"] > 0:
                context_used = state["context_used"]

        result = {
            "model": model,
            "session_id": session.session_id if session is not None else None,
            "backend": self.backend_id,
        }
        if context_used is not None:
            result["context_used"] = context_used
        return result

    def build_new_command(self, cwd: str) -> str:
        return "agy"

    def build_resume_command(self, session_id: str) -> str:
        safe_id = _safe_session_id(session_id)
        return f"agy --resume {safe_id}"

    def normalize_status(
        self,
        runtime_status: RuntimeStatus,
        transcript_evidence: dict | None = None,
    ) -> RuntimeStatus:
        return normalized_status(runtime_status, transcript_evidence)

    def list_commands(self) -> list[dict]:
        from agent_backends.slash_commands import scan_skill_dir

        builtin = [
            ("/model", "查看或切换模型与推理强度（如 Gemini 4 Neon）"),
            ("/rewind", "回退对话到之前的某条消息"),
            ("/resume", "恢复历史对话"),
            ("/clear", "开启新对话并清空上下文"),
            ("/compact", "压缩当前对话上下文"),
            ("/usage", "查看账号额度剩余"),
            ("/permissions", "查看或编辑工具权限规则"),
            ("/config", "打开 CLI 设置"),
            ("/status", "查看当前会话状态"),
            ("/rename", "重命名当前对话"),
            ("/plan", "切换或进入规划模式"),
            ("/btw", "旁路提问而不打断主线"),
            ("/help", "查看命令帮助"),
        ]
        out = [
            {"name": name, "description": desc, "source": "builtin"}
            for name, desc in builtin
        ]
        seen = {item["name"] for item in out}
        scan_skill_dir(
            Path(os.path.expanduser("~/.gemini/config/skills")),
            name_prefix="",
            source_label="skill",
            out=out,
            seen=seen,
            sigil="/",
        )
        return out


BACKEND = AgyBackend()
