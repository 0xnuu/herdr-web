"""Prompt construction for the Herdr preinput queue (simple + formal)."""

from __future__ import annotations

import sqlite3


def wrap_formal(item_text: str, position: int, total: int, work_log: str) -> str:
    return (
        f"[MINI_QUEUE_ITEM_START id={position}/{total}]\n"
        f"请完成下面任务，完成后在回复末尾写一行：MINI_QUEUE_ITEM_DONE {position}/{total}\n"
        f"工作日志（可选）：{work_log}\n\n"
        f"{item_text}\n"
        f"[MINI_QUEUE_ITEM_END id={position}/{total}]"
    )


def wrap_simple(item_text: str, position: int, total: int) -> str:
    """Give simple-queue prose an execution boundary without breaking CLI commands."""
    raw = str(item_text or "").strip()
    if raw.startswith("/") and "\n" not in raw:
        return raw
    return (
        f"【简单队列执行任务 {position}/{total}】\n"
        "请现在直接执行并完成下面任务。需要修改时直接修改、验证并汇报，"
        "不要只定位问题、只给方案或等待再次确认。"
        "如果任务原文明确要求只分析、解释、评估、审查或只读，则严格遵从原文。\n\n"
        f"{raw}"
    )


def summary_prompt(work_log: str, summary_log: str) -> str:
    return (
        "请根据本队列已完成任务写一份简短总结，并尽量写入：\n"
        f"- 工作日志：{work_log}\n"
        f"- 总结日志：{summary_log}\n"
        "总结完成后在末尾写：MINI_QUEUE_SUMMARY_DONE"
    )


def simple_summary_prompt(items: list[sqlite3.Row] | list[dict], *, backend: str = "") -> str:
    """Post-batch recap for simple mode (no file logs / no MINI_QUEUE markers).

    Used after 2+ simple-queue tasks finish so the user does not have to scroll
    transcript history. Free-text only so Codex / Claude / Grok all accept it
    without formal wrappers or sandbox file writes.
    """
    lines: list[str] = []
    for it in items:
        if hasattr(it, "keys"):
            pos = int(it["position"] or 0)
            status = str(it["status"] or "unknown")
            raw = str(it["raw_text"] or "").strip().replace("\r\n", "\n")
        else:
            pos = int(it.get("position") or 0)
            status = str(it.get("status") or "unknown")
            raw = str(it.get("raw_text") or "").strip().replace("\r\n", "\n")
        if not raw and status == "waiting":
            continue
        # Compact preview for the prompt; AI still has full chat context.
        preview = raw if len(raw) <= 240 else (raw[:240].rstrip() + "…")
        preview = " ".join(preview.split())
        status_zh = {
            "completed": "已完成",
            "failed": "失败",
            "needs_review": "待复核",
            "skipped": "已跳过",
            "running": "运行中",
            "sending": "发送中",
            "waiting": "等待中",
        }.get(status, status)
        lines.append(f"{pos}. [{status_zh}] {preview or '（无正文）'}")
    listing = "\n".join(lines) if lines else "（无任务列表）"
    backend_hint = {
        "codex": "你是 Codex。",
        "claude": "你是 Claude。",
        "cursor": "你是 Cursor Agent。",
        "grok": "你是 Grok。",
    }.get(str(backend or "").lower(), "")
    return (
        f"{backend_hint}"
        "【简单队列汇总 · 自动回顾，不是新任务派发】刚才通过预输入简单队列连续发送了多个任务，现已全部跑完。\n"
        "请根据本会话上文，按编号分别总结每个任务的完成情况：\n"
        "1) 是否做完 / 失败 / 部分完成；\n"
        "2) 关键结果（改了什么、结论是什么）；\n"
        "3) 遗留问题或建议（没有就写无）。\n"
        "要求：只做回顾，不要重做任务；每条 2–5 句；用中文；不要写文件、不要执行命令。\n\n"
        f"任务列表：\n{listing}"
    )


def wants_simple_summary(items: list[sqlite3.Row], mode: str) -> bool:
    """Simple multi-item batches get an auto recap; single-item does not."""
    if mode != "simple":
        return False
    return len(items) >= 2


__all__ = [
    "simple_summary_prompt",
    "summary_prompt",
    "wants_simple_summary",
    "wrap_formal",
    "wrap_simple",
]
