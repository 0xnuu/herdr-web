"""Antigravity (agy / Gemini) wire-protocol helpers for durable queue completion."""

from __future__ import annotations

import hashlib
from agent_backends.agy import extract_user_prompt


def _prompt_hash(text: str) -> str:
    normalized = str(text or "").strip().replace("\r\n", "\n")
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def user_prompt_texts(record: dict) -> list[str]:
    """Extract user prompt text candidates from an agy USER_INPUT record."""
    record_type = str(record.get("type") or "").upper()
    if record_type != "USER_INPUT":
        return []
    raw = str(record.get("content") or "").strip()
    if not raw:
        return []
    clean = extract_user_prompt(raw)
    texts = [clean] if clean else []
    if raw and raw not in texts:
        texts.append(raw)
    return texts


def completion_from_records(
    records: list[dict],
    anchor: str,
    *,
    prompt_hash: str,
    candidate: str,
    prompt_parts: str,
    failure_hint: str,
    accept_any_prompt: bool,
    excluded_turn_ids: set[str],
    state: dict,
) -> tuple[str, str, str, str, str, str]:
    """Resolve agy turn progress and completion status from transcript records."""
    for record in records:
        record_type = str(record.get("type") or "").upper()
        step_idx = record.get("step_index")

        if record_type == "USER_INPUT" and not anchor:
            texts = user_prompt_texts(record)
            matched = any(
                accept_any_prompt or not prompt_hash or _prompt_hash(text) == prompt_hash
                for text in texts
            )
            if not matched or not texts:
                continue
            identity = f"agy:{step_idx}:{_prompt_hash(texts[0])}"
            if identity in excluded_turn_ids:
                state["excluded_active_turn"] = identity
                continue
            state["matched_prompt_count"] = int(state.get("matched_prompt_count") or 0) + 1
            candidate = anchor = identity
            prompt_parts = prompt_hash or "accepted"
            continue

        if record_type == "ERROR_MESSAGE" and anchor:
            err_text = str(record.get("error") or record.get("content") or "agy_error").strip()
            return "failed", f"error_message:{step_idx}:{err_text[:120]}", anchor, candidate, prompt_parts, err_text[:240]

        if record_type == "PLANNER_RESPONSE" and anchor:
            status = str(record.get("status") or "").upper()
            tool_calls = record.get("tool_calls") or []
            content = str(record.get("content") or "").strip()

            if status == "ERROR":
                err_text = str(record.get("error") or content or "planner_error").strip()
                return "failed", f"planner_error:{step_idx}", anchor, candidate, prompt_parts, err_text[:240]

            # When model has completed output with no more pending tool calls
            if status == "DONE" and not tool_calls:
                return "completed", f"planner_done:{step_idx}", anchor, candidate, prompt_parts, failure_hint

    return "", "", anchor, candidate, prompt_parts, failure_hint


__all__ = ["completion_from_records", "user_prompt_texts"]
