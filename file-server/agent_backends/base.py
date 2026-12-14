"""Shared types and helpers for Mini Remote agent backends."""

from __future__ import annotations

import re
from dataclasses import dataclass
from collections.abc import Sequence
from typing import Any, Protocol, runtime_checkable

from runtime.models import RuntimePane, RuntimeStatus

BACKEND_IDS = frozenset({"claude", "codex", "cursor", "grok", "kimi", "opencode", "agy", "gemini"})

USER_QUERY_RE = re.compile(r"<user_query>\s*(.*?)\s*</user_query>", re.DOTALL)
USER_INFO_RE = re.compile(r"<user_info>.*?</user_info>\s*", re.DOTALL)
GIT_STATUS_RE = re.compile(r"<git_status>.*?</git_status>\s*", re.DOTALL)
RULES_BLOCK_RE = re.compile(r"<rules>.*?</rules>\s*", re.DOTALL)
AGENTS_INSTRUCTIONS_RE = re.compile(
    r"(?:^|\n)# AGENTS\.md instructions(?: for [^\n]*)?\n+"
    r"<INSTRUCTIONS>.*?</INSTRUCTIONS>\s*",
    re.DOTALL,
)
ENVIRONMENT_CONTEXT_RE = re.compile(
    r"<environment_context>.*?</environment_context>\s*",
    re.DOTALL,
)
SKILL_INJECTION_RE = re.compile(
    r"\A\s*<skill>\s*"
    r"<name>[^<\r\n]+</name>\s*"
    r"<path>[^<\r\n]+/SKILL\.md</path>\s*"
    r".*?</skill>\s*\Z",
    re.DOTALL,
)
IMAGE_ENVELOPE_TAG_RE = re.compile(r"</?image(?:\s[^>]*)?>\s*", re.IGNORECASE)
SYNTHETIC_REASON_RE = re.compile(r'\{"type":"text","text":"<system_reminder>.*?</system_reminder>"\}', re.DOTALL)

NOISE_TAG_RE = re.compile(
    r"<(system-reminder|command-name|command-message|command-args|"
    r"local-command-stdout|local-command-stderr|user-prompt-submit-hook|ip_reminder)>"
    r".*?</\1>",
    flags=re.DOTALL,
)


@dataclass(frozen=True)
class SessionRef:
    backend: str
    session_id: str
    session_dir: str
    cwd: str
    chat_history: str = ""
    updates: str = ""
    summary: str = ""


@runtime_checkable
class AgentBackend(Protocol):
    backend_id: str

    def detect(self, pane: RuntimePane, process_evidence: Sequence[str] = ()) -> float: ...
    def resolve_session(self, pane: RuntimePane) -> SessionRef | None: ...
    def read_transcript(self, session: SessionRef, cursor: str | None, limit: int) -> dict: ...
    def read_hud(self, session: SessionRef) -> dict: ...
    def build_new_command(self, cwd: str) -> str: ...
    def build_resume_command(self, session_id: str) -> str: ...
    def normalize_status(self, runtime_status: RuntimeStatus, transcript_evidence: dict | None = None) -> RuntimeStatus: ...
    def list_commands(self) -> list[dict]: ...


def normalized_status(runtime_status: RuntimeStatus, transcript_evidence: dict | None = None) -> RuntimeStatus:
    evidence = transcript_evidence or {}
    candidate = str(evidence.get("status") or runtime_status or "unknown")
    allowed = {"idle", "working", "blocked", "done", "unknown", "unavailable"}
    return candidate if candidate in allowed else "unknown"  # type: ignore[return-value]


def trunc_text(value: Any, limit: int) -> tuple[str, bool]:
    text = value if isinstance(value, str) else str(value or "")
    if len(text) <= limit:
        return text, False
    return text[:limit], True


def strip_user_noise(text: str) -> str:
    if not text:
        return ""
    # Codex persists an activated Skill as a second role=user response_item in
    # the same turn. It is execution context, not another user-authored chat
    # message. Match only the complete, structured envelope so a user can still
    # discuss <skill> markup inside an ordinary prompt.
    if SKILL_INJECTION_RE.fullmatch(text):
        return ""
    cleaned = text
    cleaned = USER_INFO_RE.sub("", cleaned)
    cleaned = GIT_STATUS_RE.sub("", cleaned)
    cleaned = RULES_BLOCK_RE.sub("", cleaned)
    cleaned = AGENTS_INSTRUCTIONS_RE.sub("", cleaned)
    cleaned = ENVIRONMENT_CONTEXT_RE.sub("", cleaned)
    # Codex stores attached images as input_text opening/closing tags around an
    # input_image part. The image itself is projected separately, so exposing
    # this transport envelope leaks a local path into the visible transcript.
    cleaned = IMAGE_ENVELOPE_TAG_RE.sub("", cleaned)
    cleaned = SYNTHETIC_REASON_RE.sub("", cleaned)
    cleaned = NOISE_TAG_RE.sub("", cleaned)
    match = USER_QUERY_RE.search(cleaned)
    if match:
        cleaned = match.group(1).strip()
    return cleaned.strip()


def page_transcript_messages(
    messages: list[dict],
    *,
    limit: int = 80,
    before: int = 0,
) -> tuple[list[dict], bool, int]:
    """Slice projected messages for upward infinite scroll.

    ``before`` skips that many **newest** messages.  Returns
    ``(page, has_more_before, next_before)`` where ``next_before`` is the
    skip value the client should use for the next older page.
    """
    take = max(1, min(int(limit or 80), 300))
    skip = max(0, int(before or 0))
    total = len(messages)
    if total <= 0 or skip >= total:
        return [], False, skip
    end = total - skip
    start = max(0, end - take)
    page = messages[start:end]
    has_more = start > 0
    next_before = skip + len(page)
    return page, has_more, next_before


def extract_user_text(content: Any) -> str:
    if isinstance(content, str):
        return strip_user_noise(content)
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "text":
                parts.append(strip_user_noise(str(item.get("text") or "")))
        return "\n".join(p for p in parts if p).strip()
    return ""
