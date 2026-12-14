"""AI session naming for Codex and Grok panes (Mini Remote)."""

from __future__ import annotations

import json
import logging
import os
import re
import stat
import subprocess
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from agent_backends.base import extract_user_text

CODEX_HOME = Path(os.path.expanduser("~/.codex")).resolve()
CODEX_SESSIONS_DIR = CODEX_HOME / "sessions"
CODEX_NAMES_FILE = CODEX_HOME / "session-names.json"
CLAUDE_NAMES_FILE = Path(os.path.expanduser("~/.claude/session-names.json"))
CODEX_S_BIN = Path(os.environ.get("CODEX_S_BIN", os.path.expanduser("~/.local/bin/codex-s"))).resolve()

AI_GATEWAY_URL = os.environ.get("AI_GATEWAY_URL", "").rstrip("/")
AI_GATEWAY_KEY = (
    os.environ.get("FILE_SERVER_AI_GATEWAY_KEY")
    or os.environ.get("AI_GATEWAY_TOKEN")
    or os.environ.get("OPENAI_API_KEY")
    or ""
)
AI_TIER = os.environ.get("FILE_SERVER_AI_TIER", "fast")
AI_ROUTING_STATE_PATH = Path(
    os.environ.get(
        "FILE_SERVER_AI_ROUTING_STATE",
        os.path.expanduser(
            "~/Library/Application Support/remote-code/ai-routing-state.json"
        ),
    )
)
AI_TIMEOUT = int(os.environ.get("FILE_SERVER_AI_TIMEOUT", "45"))
AI_SERVICE_ID = "mini-file-server"
AI_TIERS = ("fast", "smart", "long")
AI_MODEL_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}\Z")
AI_ROUTING_MAX_BYTES = 262_144
LOGGER = logging.getLogger("agent_naming")

LABEL_MAX_CHARS = int(os.environ.get("AGENT_NAMING_MAX_CHARS", "24"))
LABEL_MAX_WIDTH = int(os.environ.get("AGENT_NAMING_MAX_WIDTH", "34"))

GENERIC_TITLE_RE = re.compile(
    r"^(?:\(untitled\)|untitled|new agent|agent\s*\d+|codex|grok|agy|gemini|zsh|bash|remote|mini)(?:\s+session)?$",
    re.I,
)
NOISE_TITLE_RE = re.compile(r"(执行总结|任务回顾|codex总结|用户要求|请看最新截图|thinking)", re.I)
SESSION_ID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.I,
)


def _display_width(text: str) -> int:
    width = 0
    for ch in text:
        width += 2 if ord(ch) > 0x7F else 1
    return width


def compact_label(text: str) -> str:
    line = re.sub(r"\s+", " ", str(text or "").strip())
    if not line:
        return ""
    if len(line) > LABEL_MAX_CHARS:
        line = line[:LABEL_MAX_CHARS].rstrip(" ，。；、-—")
    while line and _display_width(line) > LABEL_MAX_WIDTH:
        line = line[:-1].rstrip(" ，。；、-—")
    return line


def title_needs_improvement(title: str) -> bool:
    text = str(title or "").strip()
    if not text:
        return True
    if len(text) > 42 or _display_width(text) > 36:
        return True
    if GENERIC_TITLE_RE.match(text):
        return True
    if NOISE_TITLE_RE.search(text):
        return True
    if SESSION_ID_RE.match(text):
        return True
    if text.startswith("/") or text.startswith("http"):
        return True
    return False


def load_codex_session_names() -> dict[str, str]:
    if not CODEX_NAMES_FILE.is_file():
        return {}
    try:
        data = json.loads(CODEX_NAMES_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}
    out: dict[str, str] = {}
    for key, value in data.items():
        if isinstance(value, str) and value.strip():
            out[str(key)] = value.strip()[:80]
    return out


def save_codex_session_name(session_id: str, title: str) -> None:
    sid = str(session_id or "").strip()
    name = compact_label(title)
    if not sid or not name:
        return
    names = load_codex_session_names()
    names[sid] = name
    CODEX_NAMES_FILE.parent.mkdir(parents=True, exist_ok=True)
    CODEX_NAMES_FILE.write_text(json.dumps(names, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def save_grok_session_title(summary_path: Path, title: str) -> None:
    name = compact_label(title)
    if not name or not summary_path.is_file():
        return
    try:
        data = json.loads(summary_path.read_text(encoding="utf-8"))
    except Exception:
        data = {}
    if not isinstance(data, dict):
        data = {}
    data["generated_title"] = name
    summary_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def load_claude_session_names() -> dict[str, str]:
    if not CLAUDE_NAMES_FILE.is_file():
        return {}
    try:
        data = json.loads(CLAUDE_NAMES_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}
    return {str(k): v.strip()[:80] for k, v in data.items() if isinstance(v, str) and v.strip()}


def save_claude_session_name(session_id: str, title: str) -> None:
    sid = str(session_id or "").strip()
    name = compact_label(title)
    if not sid or not name:
        return
    names = load_claude_session_names()
    names[sid] = name
    CLAUDE_NAMES_FILE.parent.mkdir(parents=True, exist_ok=True)
    CLAUDE_NAMES_FILE.write_text(json.dumps(names, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _normalize_text(text: str, limit: int = 280) -> str:
    cleaned = re.sub(r"`([^`]+)`", r"\1", text or "")
    cleaned = re.sub(r"https?://\S+", "", cleaned)
    cleaned = re.sub(r"[\r\n\t]+", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:limit].strip()


def _is_context_noise(text: str) -> bool:
    t = (text or "").strip()
    if not t:
        return True
    if t.startswith("<") and ">" in t[:48]:
        return True
    if t.startswith("#") and len(t) < 120:
        return True
    return False


def _take_recent_unique(items: list[str], limit: int) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in reversed(items):
        key = item.strip()
        if not key or key in seen:
            continue
        seen.add(key)
        out.append(key)
        if len(out) >= limit:
            break
    out.reverse()
    return out


def extract_codex_evidence(path: Path, max_chars: int = 2800) -> str:
    cwd = ""
    user_msgs: list[str] = []
    assistant_msgs: list[str] = []
    task_reviews: list[str] = []
    execution_summaries: list[str] = []
    try:
        with path.open("r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                payload = row.get("payload") if isinstance(row.get("payload"), dict) else {}
                if row.get("type") in ("session_meta", "turn_context"):
                    cwd = str(payload.get("cwd") or cwd)
                    continue
                if row.get("type") == "event_msg":
                    event_type = payload.get("type")
                    message = str(payload.get("message") or payload.get("last_agent_message") or "")
                    if message:
                        if "任务回顾" in message:
                            task_reviews.append(_normalize_text(message, 360))
                        if "执行总结" in message:
                            execution_summaries.append(_normalize_text(message, 360))
                        if event_type == "task_complete":
                            assistant_msgs.append(_normalize_text(message, 320))
                    continue
                if row.get("type") != "response_item":
                    continue
                role = payload.get("role")
                if role not in ("user", "assistant"):
                    continue
                parts: list[str] = []
                for chunk in payload.get("content") or []:
                    if not isinstance(chunk, dict):
                        continue
                    if chunk.get("type") not in ("input_text", "output_text", "text"):
                        continue
                    text = str(chunk.get("text") or "").strip()
                    if text and not _is_context_noise(text):
                        parts.append(text)
                if not parts:
                    continue
                merged = _normalize_text("\n".join(parts), 360)
                if not merged:
                    continue
                if role == "user":
                    user_msgs.append(merged)
                else:
                    assistant_msgs.append(merged)
    except OSError:
        return ""

    sections: list[str] = []
    reviews = _take_recent_unique(task_reviews, 2)
    summaries = _take_recent_unique(execution_summaries, 2)
    users = _take_recent_unique(user_msgs, 3)
    assistants = _take_recent_unique(assistant_msgs, 2)
    if reviews:
        sections.append("最近任务回顾：\n" + "\n".join(f"- {x}" for x in reviews))
    if summaries:
        sections.append("最近执行总结：\n" + "\n".join(f"- {x}" for x in summaries))
    if users:
        sections.append("最近用户需求：\n" + "\n".join(f"- {x}" for x in users))
    if cwd:
        sections.append(f"工作目录：{cwd}")
    if assistants:
        sections.append("最近助手结论：\n" + "\n".join(f"- {x}" for x in assistants))
    content = "\n\n".join(sections).strip()
    return content[:max_chars]


def extract_grok_evidence(chat_path: Path, cwd: str = "", max_chars: int = 2800) -> str:
    user_msgs: list[str] = []
    assistant_msgs: list[str] = []
    tool_summaries: list[str] = []
    try:
        with chat_path.open("r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                kind = str(row.get("type") or "").lower()
                if kind == "user":
                    text = extract_user_text(row.get("content"))
                    text = _normalize_text(text, 360)
                    if text:
                        user_msgs.append(text)
                elif kind == "assistant":
                    text = _normalize_text(str(row.get("content") or ""), 320)
                    if text:
                        assistant_msgs.append(text)
                    for call in row.get("tool_calls") or []:
                        if not isinstance(call, dict):
                            continue
                        name = str(call.get("name") or "tool")
                        args = _normalize_text(str(call.get("arguments") or ""), 120)
                        if args:
                            tool_summaries.append(f"{name}: {args}")
    except OSError:
        return ""

    sections: list[str] = []
    users = _take_recent_unique(user_msgs, 3)
    assistants = _take_recent_unique(assistant_msgs, 2)
    tools = _take_recent_unique(tool_summaries, 3)
    if users:
        sections.append("最近用户需求：\n" + "\n".join(f"- {x}" for x in users))
    if tools:
        sections.append("最近工具调用：\n" + "\n".join(f"- {x}" for x in tools))
    if cwd:
        sections.append(f"工作目录：{cwd}")
    if assistants:
        sections.append("最近助手回复：\n" + "\n".join(f"- {x}" for x in assistants))
    content = "\n\n".join(sections).strip()
    return content[:max_chars]


def _build_label_prompt(evidence: str, backend: str) -> str:
    brand = {
        "grok": "Grok",
        "claude": "Claude",
        "cursor": "Cursor Agent",
        "agy": "Antigravity (Agy)",
        "gemini": "Antigravity (Agy)",
    }.get(backend, "Codex")
    return (
        f"你是 {brand} 会话命名器。请根据证据给这个会话起一个短中文名。\n"
        f"硬性限制：只输出会话名本身；不得解释；不得换行；不得超过 {LABEL_MAX_CHARS} 个字符；"
        f"显示宽度不得超过 {LABEL_MAX_WIDTH}（中文算2，英文算1）。\n"
        "命名目标：概括这个会话正在处理的任务主题，而不是复述用户原话。\n"
        "格式偏好：模块/功能 + 动作，名词短语，精炼清楚，便于在 Agent 列表里区分。\n"
        "保留关键专有名词，如 Remote、Grok、Mini、队列、Rewind、截图、nginx。\n"
        "如果只是查原因，用“定位/分析”；确实修改完成才用“修复/优化/接入”。\n"
        "不要写：执行总结、任务回顾、用户要求、请看截图、Agent会话、未命名。\n"
        "好例子：Grok ESC回退接入、Remote AI命名优化、Mini队列简单模式、nginx配置修复。\n\n"
        f"证据：\n{evidence}\n\n"
        "会话名："
    )


def _clean_ai_label(raw: str) -> str | None:
    text = re.sub(r"<think>.*?</think>", "", raw or "", flags=re.S).strip()
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines:
        return None
    line = lines[0].strip("\"'「」『』#*- ")
    line = re.sub(r"^[\d]+[.、)]\s*", "", line)
    line = re.sub(r"^(?:标签|会话名|标题)[:：]\s*", "", line)
    line = re.sub(r"\s+", " ", line).strip()
    stop = re.search(r"[。！？!?；;\n]", line)
    if stop and stop.start() >= 3:
        line = line[: stop.start()].strip()
    compact = compact_label(line)
    return compact if compact and len(compact) >= 3 else None


def _fallback_title(evidence: str) -> str | None:
    for heading in ("最近执行总结", "最近任务回顾", "最近用户需求", "最近助手回复", "最近助手结论"):
        match = re.search(rf"{heading}：\n-\s*(.*?)(?:\n- |\n\n|\Z)", evidence, re.S)
        if match:
            text = _normalize_text(match.group(1), 80)
            compact = compact_label(text)
            if compact:
                return compact
    return None


def _read_private_model() -> str:
    if AI_TIER not in AI_TIERS:
        raise RuntimeError("AI tier is invalid")
    path = AI_ROUTING_STATE_PATH
    parent = path.parent
    parent_info = parent.stat()
    if (
        not parent.is_dir()
        or parent_info.st_uid != os.getuid()
        or stat.S_IMODE(parent_info.st_mode) & 0o077
    ):
        raise RuntimeError("AI routing directory is unsafe")

    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags)
    try:
        file_info = os.fstat(fd)
        if (
            not stat.S_ISREG(file_info.st_mode)
            or file_info.st_nlink != 1
            or file_info.st_uid != os.getuid()
            or stat.S_IMODE(file_info.st_mode) & 0o077
            or file_info.st_size > AI_ROUTING_MAX_BYTES
        ):
            raise RuntimeError("AI routing file is unsafe")
        raw = os.read(fd, AI_ROUTING_MAX_BYTES + 1)
    finally:
        os.close(fd)
    if len(raw) > AI_ROUTING_MAX_BYTES:
        raise RuntimeError("AI routing file is too large")

    snapshot = json.loads(raw)
    if (
        not isinstance(snapshot, dict)
        or snapshot.get("schema") != 1
        or snapshot.get("device") != "mac-mini"
        or type(snapshot.get("revision")) is not int
        or not isinstance(snapshot.get("routes"), dict)
    ):
        raise RuntimeError("AI routing state is invalid")
    tiers = snapshot["routes"].get(AI_SERVICE_ID)
    if not isinstance(tiers, dict) or set(tiers) != set(AI_TIERS):
        raise RuntimeError("AI service route is missing or invalid")
    model = tiers.get(AI_TIER)
    if model is None:
        raise RuntimeError("AI tier is disabled")
    if not isinstance(model, str) or not AI_MODEL_RE.fullmatch(model):
        raise RuntimeError("AI model is invalid")
    return model


def _gateway_title(prompt: str) -> str:
    if not AI_GATEWAY_URL:
        raise RuntimeError("AI_GATEWAY_URL is not configured")
    model = os.environ.get("FILE_SERVER_AI_MODEL", "").strip() or _read_private_model()
    payload = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "stream": False,
            "temperature": 0,
            "max_tokens": 64,
        }
    ).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "X-AI-Client": AI_SERVICE_ID,
        "X-AI-Tier": AI_TIER,
        "X-App-Name": "agent-naming",
    }
    if AI_GATEWAY_KEY:
        headers["Authorization"] = f"Bearer {AI_GATEWAY_KEY}"
    req = urllib.request.Request(
        f"{AI_GATEWAY_URL}/chat/completions",
        data=payload,
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=AI_TIMEOUT) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    choices = body.get("choices") or []
    raw = ((choices[0].get("message") or {}).get("content") or "") if choices else ""
    if not raw:
        raw = str(body.get("output_text") or "")
    label = _clean_ai_label(raw)
    if not label:
        raise RuntimeError("empty AI gateway response")
    return label


def generate_title(evidence: str, backend: str) -> str | None:
    evidence = str(evidence or "").strip()
    if not evidence:
        return _fallback_title(evidence)
    prompt = _build_label_prompt(evidence, backend)
    try:
        return _gateway_title(prompt)
    except Exception as exc:
        reason = str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__
        LOGGER.warning("session naming AI unavailable: %s", reason)
    return _fallback_title(evidence)


def run_codex_s_organize(session_ids: list[str], force: bool = True) -> str:
    if not session_ids:
        return ""
    if not CODEX_S_BIN.is_file():
        raise FileNotFoundError(f"codex-s not found: {CODEX_S_BIN}")
    cmd = [str(CODEX_S_BIN), "-a", "-o"]
    if force:
        cmd.append("--force")
    cmd.extend(["--ids", *session_ids])
    env = os.environ.copy()
    env.setdefault("CODEX_S_LABEL_MAX_CHARS", str(LABEL_MAX_CHARS))
    env.setdefault("CODEX_S_LABEL_MAX_WIDTH", str(LABEL_MAX_WIDTH))
    env.setdefault("CODEX_S_GATEWAY_FALLBACK", "0")
    proc = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=min(600, max(90, len(session_ids) * 75)))
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or f"codex-s exited {proc.returncode}").strip())
    return (proc.stdout or "").strip()


def name_codex_session(session_id: str, jsonl_path: Path, force: bool, current_title: str = "") -> str | None:
    if not force and not title_needs_improvement(current_title):
        return current_title or None
    evidence = extract_codex_evidence(jsonl_path)
    title = generate_title(evidence, "codex")
    if not title:
        return None
    save_codex_session_name(session_id, title)
    return compact_label(title)


def name_grok_session(summary_path: Path, chat_path: Path, cwd: str, force: bool, current_title: str = "") -> str | None:
    if not force and not title_needs_improvement(current_title):
        return current_title or None
    evidence = extract_grok_evidence(chat_path, cwd=cwd)
    title = generate_title(evidence, "grok")
    if not title:
        return None
    save_grok_session_title(summary_path, title)
    return compact_label(title)


def extract_claude_evidence(jsonl_path: Path, cwd: str = "", max_chars: int = 2800) -> str:
    """从 Claude Code session jsonl 抽取命名证据（user 消息为主料，assistant 文本为辅）。"""
    user_msgs: list[str] = []
    assistant_msgs: list[str] = []
    try:
        with jsonl_path.open("r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                kind = str(row.get("type") or "")
                if kind not in ("user", "assistant"):
                    continue
                msg = row.get("message") if isinstance(row.get("message"), dict) else {}
                content = msg.get("content")
                if kind == "user":
                    text = extract_user_text(content)
                    text = _normalize_text(text, 360)
                    if text and not _is_context_noise(text):
                        user_msgs.append(text)
                    continue
                parts: list[str] = []
                if isinstance(content, list):
                    for chunk in content:
                        if isinstance(chunk, dict) and chunk.get("type") == "text":
                            t = str(chunk.get("text") or "").strip()
                            if t:
                                parts.append(t)
                elif isinstance(content, str):
                    parts.append(content)
                merged = _normalize_text("\n".join(parts), 320)
                if merged:
                    assistant_msgs.append(merged)
    except OSError:
        return ""

    sections: list[str] = []
    users = _take_recent_unique(user_msgs, 4)
    assistants = _take_recent_unique(assistant_msgs, 2)
    if users:
        sections.append("最近用户需求：\n" + "\n".join(f"- {x}" for x in users))
    if cwd:
        sections.append(f"工作目录：{cwd}")
    if assistants:
        sections.append("最近助手回复：\n" + "\n".join(f"- {x}" for x in assistants))
    return "\n\n".join(sections).strip()[:max_chars]


def name_claude_session(session_id: str, jsonl_path: Path, cwd: str, force: bool, current_title: str = "") -> str | None:
    if not force and not title_needs_improvement(current_title):
        return current_title or None
    evidence = extract_claude_evidence(jsonl_path, cwd=cwd)
    title = generate_title(evidence, "claude")
    if not title:
        return None
    save_claude_session_name(session_id, title)
    return compact_label(title)
