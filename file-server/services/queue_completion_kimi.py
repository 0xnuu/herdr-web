"""Kimi wire-protocol helpers for durable queue completion."""

from __future__ import annotations

import hashlib

from agent_backends.kimi import kimi_event


def _prompt_hash(text: str) -> str:
    normalized = str(text or "").strip().replace("\r\n", "\n")
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def user_prompt_texts(record: dict) -> list[str]:
    """Extract only user-origin Kimi ``turn.prompt`` / ``turn.steer`` text."""
    record_type = str(record.get("type") or record.get("_name") or "").lower()
    if record_type not in {"turn.prompt", "turn.steer"}:
        return []
    origin = record.get("origin")
    origin_kind = str(
        origin.get("kind") if isinstance(origin, dict) else origin or "user"
    ).lower()
    if origin_kind not in {"user", "human"}:
        return []
    content = record.get("input")
    if isinstance(content, str):
        return [content] if content.strip() else []
    if not isinstance(content, list):
        return []
    blocks = [
        str(part.get("text") or "")
        for part in content
        if isinstance(part, dict)
        and str(part.get("type") or "text").lower() in {"text", "input_text"}
    ]
    blocks = [text for text in blocks if text.strip()]
    if not blocks:
        return []
    joined = "\n".join(blocks)
    return [joined, *blocks] if len(blocks) > 1 else [joined]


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
    """Resolve Kimi v1 step and v2 prompt/turn terminal records."""
    for record in records:
        event = kimi_event(record)
        event_type = str(event.get("type") or record.get("_name") or "").lower()
        if event_type in {"turn.prompt", "turn.steer"} and not anchor:
            texts = user_prompt_texts(record)
            matched = any(
                accept_any_prompt or not prompt_hash or _prompt_hash(text) == prompt_hash
                for text in texts
            )
            if not matched or not texts:
                continue
            prompt_id = str(event.get("promptId") or "")
            identity = (
                f"prompt:{prompt_id}" if prompt_id else f"kimi:{_prompt_hash(texts[0])}"
            )
            if identity in excluded_turn_ids:
                state["excluded_active_turn"] = identity
                continue
            state["matched_prompt_count"] = int(state.get("matched_prompt_count") or 0) + 1
            candidate = identity
            # v2 closes by prompt id. v1 gets its turn id from step.begin.
            if prompt_id:
                anchor = identity
            else:
                prompt_parts = prompt_hash or "accepted"
            continue
        if event_type == "step.begin" and not anchor and prompt_parts:
            turn_id = str(event.get("turnId") or "")
            if turn_id:
                anchor = candidate = turn_id
            continue
        if event_type == "prompt.completed":
            prompt_id = str(event.get("promptId") or "")
            if not anchor or anchor != f"prompt:{prompt_id}":
                continue
            reason = str(event.get("reason") or "completed").lower()
            if reason == "completed":
                return "completed", "prompt.completed", anchor, candidate, prompt_parts, failure_hint
            if reason == "blocked":
                return "needs_review", "prompt.completed:blocked", anchor, candidate, prompt_parts, failure_hint
            return "failed", f"prompt.completed:{reason or 'failed'}", anchor, candidate, prompt_parts, failure_hint
        if event_type == "prompt.aborted":
            prompt_id = str(event.get("promptId") or "")
            if anchor == f"prompt:{prompt_id}":
                return "needs_review", "prompt.aborted", anchor, candidate, prompt_parts, failure_hint
            continue
        if event_type == "turn.ended":
            turn_id = str(event.get("turnId") or "")
            if not anchor or anchor.startswith("prompt:") or turn_id != anchor:
                continue
            reason = str(event.get("reason") or "").lower()
            if reason == "completed":
                return "completed", "turn.ended:completed", anchor, candidate, prompt_parts, failure_hint
            if reason in {"cancelled", "blocked"}:
                return "needs_review", f"turn.ended:{reason}", anchor, candidate, prompt_parts, failure_hint
            return "failed", f"turn.ended:{reason or 'failed'}", anchor, candidate, prompt_parts, failure_hint
        if event_type == "step.end" and anchor and not anchor.startswith("prompt:"):
            if str(event.get("turnId") or "") != anchor:
                continue
            reason = str(event.get("finishReason") or "").lower()
            if reason in {"end_turn", "completed", "stop"}:
                return "completed", f"step.end:{reason}", anchor, candidate, prompt_parts, failure_hint
            if reason in {"filtered", "max_tokens", "cancelled"}:
                return "needs_review", f"step.end:{reason}", anchor, candidate, prompt_parts, failure_hint
        if event_type in {"turn.cancel", "turn.interrupted"} and anchor:
            return "needs_review", event_type, anchor, candidate, prompt_parts, failure_hint
    return "", "", anchor, candidate, prompt_parts, failure_hint


__all__ = ["completion_from_records", "user_prompt_texts"]
