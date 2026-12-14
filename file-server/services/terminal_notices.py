"""Bounded, current-screen notices supplement durable CLI history.

Screen notices are ephemeral, never successful completion evidence. Reading an
old scrollback or guessing from a cwd would turn historical errors into alarms.
"""
from __future__ import annotations

import asyncio
import re
from contextlib import asynccontextmanager, suppress
from agent_backends.system_events import build_system_event, sanitize_system_event_text
from services.native_composer import native_composer_state, native_login_pending, codex_update_pending

SGR = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
WARNING = re.compile(r"^\s*(?:[⚠✖✗×]\ufe0f?\s*|(?:API )?[Ee][Rr][Rr][Oo][Rr](?::|\s))(.+)$")
FAILURE = re.compile(r"capacity|overload|rate.?limit|quota|credit|authentication|unauthorized|permission denied|connection|timed? out|timeout|failed|failure|error|exceed|模型繁忙|额度|限流|失败|拒绝|超时", re.I)


def screen_notice(backend: str, ansi: str, status: str, identity: str) -> dict | None:
    if status == "working" or backend not in {"codex", "grok", "kimi", "opencode", "agy"}:
        return None
    text = SGR.sub("", str(ansi or ""))
    if backend == 'codex' and codex_update_pending(text):
        notice = build_system_event(backend=backend, severity="warning", code="terminal_update_required",
            text="Codex 正在等待选择是否更新，尚未进入输入界面。请在选择区操作，或按 Esc 跳过本次更新；网页草稿尚未发送。",
            source="pane_capture", identity=identity, stable_slot="current-terminal:"+identity)
        notice.update(ephemeral=True, requires_attention=True)
        return notice
    if native_login_pending(backend, text):
        notice = build_system_event(backend=backend, severity="warning", code="terminal_login_required",
            text="Grok 正在等待登录授权，请打开原始终端完成登录后再发送。", source="pane_capture",
            identity=identity, stable_slot="current-terminal:"+identity)
        notice.update(ephemeral=True, requires_attention=True)
        return notice
    lines = text.splitlines()[-80:]
    raw = ""
    attention = status == "blocked"
    # Only the immediately preceding output at a proven empty composer can
    # promote a warning. Tool results, quoted input, and older messages cannot.
    if native_composer_state(backend, ansi).get("state") == "empty":
        if backend == "codex":
            starts = [i for i, line in enumerate(lines) if re.match(r"^\s*[›»] ", line)]
        elif backend == "agy":
            starts = [i - 1 for i, line in enumerate(lines) if i > 0 and re.match(r"^\s*>", line) and re.match(r"^\s*[─━]{4}", lines[i - 1])]
        elif backend in {"grok", "kimi"}:
            starts = [i-1 for i, line in enumerate(lines) if re.match(r"^\s*│ [❯>] ", line)]
        else:
            starts = [i for i, line in enumerate(lines) if re.match(r"^\s*┃", line) and (i == 0 or not re.match(r"^\s*┃", lines[i-1]))]
        if starts:
            previous = [line for line in lines[:starts[-1]] if line.strip() and not re.match(r"^\s*[─━]{4}",line)]
            if previous and WARNING.match(previous[-1]):
                raw = sanitize_system_event_text(previous[-1])
                attention = attention or bool(FAILURE.search(raw))
    if not raw and status != "blocked":
        return None
    code = "terminal_blocked" if attention else "terminal_notice"
    message = ("终端需要处理，请查看原始终端。" if attention else "终端提示：")
    if raw:
        message += "\n" + raw
    notice = build_system_event(backend=backend, severity="warning", code=code,
        text=message, raw_text=raw, source="pane_capture", identity=identity,
        stable_slot="current-terminal:"+identity)
    notice.update(ephemeral=True, requires_attention=attention)
    return notice


async def _capture_notice(terminal, identity):
    content = await asyncio.wait_for(terminal.read(identity, "visible", 80, ansi=True), 2)
    fresh = await asyncio.wait_for(terminal.pane(identity), 2)
    return content, fresh


@asynccontextmanager
async def prefetch_terminal_notice(terminal, pane: dict, *, enabled=True):
    capture = None
    if enabled and pane.get("runtime") != "core" and pane.get("status") != "working" and pane.get("backend") in {"codex", "grok", "kimi", "opencode", "agy"}:
        identity = str(pane.get("id") or pane.get("pane_id") or "")
        capture = asyncio.create_task(_capture_notice(terminal, identity))
    try:
        yield capture
    finally:
        if capture is not None:
            if not capture.done():
                capture.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await capture


async def enrich_terminal_notice(terminal, pane: dict, payload: dict, *, capture=None) -> dict:
    # These notices require a styled, current-screen capture. Core exposes
    # plain text plus OSC status; its interactive surfaces use the raw viewer.
    if pane.get("runtime") == "core":
        return payload
    state = dict(payload.get("state") or {})
    if state.get("error") or (state.get("busy") and state.get("ui_status", state.get("status")) == "working" and pane.get("status") != "blocked") or pane.get("backend") not in {"codex", "grok", "kimi", "opencode", "agy"} or pane.get("status") == "working":
        return payload
    identity = str(pane.get("id") or pane.get("pane_id") or "")
    try:
        content, fresh = await capture if capture is not None else await _capture_notice(terminal, identity)
    except Exception:
        notice = build_system_event(backend=str(pane.get("backend")), severity="warning", code="terminal_unconfirmed",
            text="终端状态暂时无法确认，请打开原始终端检查。", source="pane_capture", identity=identity, stable_slot="current-terminal:"+identity)
        notice.update(ephemeral=True, requires_attention=False)
        return {**payload, "state": {**state, "terminal_notice": notice},
                **({"messages": [*payload["messages"], notice]} if "messages" in payload else {})}
    if (fresh.get("status") == "working" or any(
            str(fresh.get(key) or "") != str(pane.get(key) or "")
            for key in ("agent_session_value", "agent_process_id")) or (fresh.get("id") and fresh["id"] != identity)) :
        return payload
    notice = screen_notice(str(pane.get("backend")), str(content.get("text") or ""), str(fresh.get("status")), identity)
    if not notice:
        return payload
    state["terminal_notice"] = notice
    if notice["requires_attention"]:
        state.update(status="blocked", ui_status="blocked", runtime_status="blocked", busy=False,
                     status_source="herdr_visible_notice", error=notice)
    result = {**payload, "state": state}
    if "messages" in payload:
        result["messages"] = [*payload["messages"], notice]
    return result
