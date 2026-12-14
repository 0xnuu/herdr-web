"""Shared Codex terminal-failure semantics; completion only ends execution."""
from __future__ import annotations
from agent_backends.system_events import sanitize_system_event_text


def terminal_error(payload: dict) -> dict | None:
    kind = str(payload.get("type") or "")
    value = payload.get("error")
    if kind not in {"task_complete", "error", "stream_error"}:
        return None
    if kind == "task_complete" and (value is None or value is False or value == "" or value == {}):
        return None
    detail = value if isinstance(value, dict) else {}
    message = str(detail.get("message") or (value if isinstance(value, str) else "")
                  or payload.get("message") or payload.get("reason") or "CLI 请求失败，请检查原始终端。")
    info = str(detail.get("codex_error_info") or detail.get("code") or "").lower()
    message = sanitize_system_event_text(message, limit=2000)
    text = message.lower()
    code, label = "request_failed", "请求失败，请检查错误后重试。"
    if "server_overloaded" in info or "at capacity" in text or "overloaded" in text:
        code, label = "model_capacity", "当前模型繁忙，请切换其他模型后重试。"
    elif "rate_limit" in info or "rate limit" in text or "too many requests" in text:
        code, label = "rate_limit", "请求被限流，请稍后重试。"
    elif "usage_limit" in info or "quota" in text or "usage limit" in text:
        code, label = "quota_exceeded", "可用额度不足，请检查账户额度或切换模型。"
    elif "unauthorized" in text or "authentication" in text or "api key" in text:
        code, label = "authentication", "认证失败，请检查 CLI 登录或凭据配置。"
    elif "context" in text and any(x in text for x in ("exceed", "length", "window", "limit")):
        code, label = "context_limit", "上下文超出限制，请压缩上下文或新建会话。"
    elif any(x in text for x in ("connection", "timed out", "timeout", "network", "stream disconnected")):
        code, label = "connection_error", "连接或流式响应失败，请检查网络后重试。"
    return {"code": code, "text": label, "raw_text": message,
            "turn_id": str(payload.get("turn_id") or ""), "severity": "error"}


def latest_terminal_error(records: list[dict]) -> dict | None:
    for record in reversed(records):
        payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
        kind = str(payload.get("type") or "")
        if record.get("type") == "event_msg":
            error = terminal_error(payload)
            if error:
                return error
            if kind in {"task_started", "user_message", "task_complete", "turn_aborted",
                        "agent_message", "agent_reasoning", "exec_command_begin", "mcp_tool_call_begin"}:
                return None
        elif record.get("type") == "response_item" and kind in {
            "message", "reasoning", "function_call", "custom_tool_call", "mcp_tool_call",
            "function_call_output", "custom_tool_call_output", "mcp_tool_call_output",
        }:
            return None
    return None
