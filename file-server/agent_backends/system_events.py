"""Shared, fail-closed projection helpers for user-visible Agent CLI events."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from typing import Iterable


SYSTEM_EVENT_TEXT_LIMIT = 720
SYSTEM_EVENT_RAW_LIMIT = 4096

_ANSI_OSC_RE = re.compile(r"(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)")
_ANSI_STRING_RE = re.compile(r"(?:\x1b(?:P|X|\^|_)|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x1b\\|\x9c|$)")
_ANSI_CSI_RE = re.compile(r"(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|$)")
_C0_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_C1_RE = re.compile(r"[\x80-\x9f]")
_INVISIBLE_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
_PRIVATE_KEY_RE = re.compile(
    r"-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----",
    re.IGNORECASE,
)
_AUTH_HEADER_RE = re.compile(
    r"(?i)\b(authorization|proxy-authorization)\s*[:=]\s*[^\r\n]*"
)
_COOKIE_HEADER_RE = re.compile(r"(?i)\b(cookie|set-cookie)\s*[:=]\s*[^\r\n]*")
_SENSITIVE_ASSIGN_RE = re.compile(
    r"(?i)(?<![a-z0-9])(?P<key>[\"']?(?:[a-z0-9]+[_-])*(?:secret[_-]?access[_-]?key|private[_-]?key|"
    r"api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?token|auth[_-]?token|api[_-]?token|token|"
    r"credentials?|passphrase|password|secret|cookie|set[_-]?cookie|authorization)[\"']?)"
    r"\s*[:=]\s*(?:\"[^\"]*\"|'[^']*'|[^\s,;]+)"
)
_BEARER_RE = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")
_COMMON_TOKEN_RE = re.compile(r"\b(?:sk|xox[baprs]|gh[opusr]|glpat)-[A-Za-z0-9_-]{8,}\b", re.IGNORECASE)
_URL_USERINFO_RE = re.compile(r"(?i)(https?://)[^/@\s]+:[^/@\s]+@")
_URL_SECRET_QUERY_RE = re.compile(
    r"(?i)([?&](?:token|access_token|api_key|key|secret|password)=)[^&#\s]+"
)
_POSIX_USER_PATH_RE = re.compile(
    r"(?i)/(?:Users|home)/[^/\s,;:'\"<>]+(?:/[^,;:'\"<>\r\n]*)?"
)
_WINDOWS_USER_PATH_RE = re.compile(
    r"(?i)\b[A-Z]:\\Users\\[^\\\s,;:'\"<>]+(?:\\[^,;:'\"<>\r\n]*)?"
)

_SOURCE_PRIORITY = {
    "pane_capture": 0,
    "grok_updates": 2,
    "grok_chat": 3,
    "claude_jsonl": 3,
    "rollout": 3,
}


def normalize_event_timestamp(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return ""
    if isinstance(value, (int, float)) or (isinstance(value, str) and value.strip().isdigit()):
        try:
            number = float(value)
            if number > 10_000_000_000:
                number /= 1000.0
            return datetime.fromtimestamp(number, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        except (OverflowError, OSError, ValueError):
            return ""
    raw = str(value or "").strip()
    if not raw:
        return ""
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    except ValueError:
        return raw[:80]


def sanitize_system_event_text(value, *, limit: int = SYSTEM_EVENT_RAW_LIMIT) -> str:
    """Remove terminal controls and secret-shaped values from one whitelisted event."""
    if value is None:
        return ""
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        except (TypeError, ValueError):
            text = str(value)
    text = _ANSI_OSC_RE.sub("", text)
    text = _ANSI_STRING_RE.sub("", text)
    text = _ANSI_CSI_RE.sub("", text)
    text = _C0_RE.sub("", text)
    text = _C1_RE.sub("", text)
    text = _INVISIBLE_RE.sub("", text)
    text = _PRIVATE_KEY_RE.sub("[private key redacted]", text)
    text = _AUTH_HEADER_RE.sub(lambda match: f"{match.group(1)}: [redacted]", text)
    text = _COOKIE_HEADER_RE.sub(lambda match: f"{match.group(1)}: [redacted]", text)
    text = _SENSITIVE_ASSIGN_RE.sub(lambda match: f"{match.group('key')}=[redacted]", text)
    text = _BEARER_RE.sub(lambda match: f"{match.group(1)} [redacted]", text)
    text = _JWT_RE.sub("[jwt redacted]", text)
    text = _COMMON_TOKEN_RE.sub("[token redacted]", text)
    text = _URL_USERINFO_RE.sub(r"\1[credentials-redacted]@", text)
    text = _URL_SECRET_QUERY_RE.sub(lambda match: f"{match.group(1)}[redacted]", text)
    text = _POSIX_USER_PATH_RE.sub("<user-path>", text)
    text = _WINDOWS_USER_PATH_RE.sub("<user-path>", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    try:
        capped = max(64, min(int(limit), SYSTEM_EVENT_RAW_LIMIT))
    except (TypeError, ValueError):
        capped = SYSTEM_EVENT_RAW_LIMIT
    if len(text) > capped:
        text = text[: max(0, capped - 1)].rstrip() + "…"
    return text


def _fingerprint_text(value: str) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().lower()


def retain_system_event_identity(previous: dict | None, current: dict) -> dict:
    """Keep a stable uuid/event_id when a projector replaces one retained slot."""
    out = dict(current)
    if not isinstance(previous, dict):
        return out
    old_uuid = str(previous.get("uuid") or previous.get("event_id") or "").strip()
    new_uuid = str(out.get("uuid") or out.get("event_id") or "").strip()
    if not old_uuid:
        return out
    if new_uuid and new_uuid != old_uuid:
        supersedes = list(out.get("supersedes") or [])
        if new_uuid not in supersedes:
            # Record the content-derived id that was discarded for this slot.
            supersedes.append(new_uuid)
        out["supersedes"] = supersedes
    out["uuid"] = previous.get("uuid") or old_uuid
    if "event_id" in out or "event_id" in previous:
        out["event_id"] = str(previous.get("event_id") or old_uuid)
    try:
        prev_rev = int(previous.get("revision") or 1)
    except (TypeError, ValueError):
        prev_rev = 1
    try:
        cur_rev = int(out.get("revision") or 1)
    except (TypeError, ValueError):
        cur_rev = 1
    out["revision"] = max(prev_rev + 1, cur_rev)
    return out


def build_system_event(
    *,
    backend: str,
    severity: str,
    code: str,
    text: str,
    raw_text: str = "",
    ts="",
    source: str,
    turn_key: str = "",
    identity: str = "",
    raw_type: str = "",
    event_family: str = "",
    event_discriminator: str = "",
    stable_slot: str = "",
) -> dict:
    backend = str(backend or "unknown").strip().lower()
    severity = str(severity or "info").strip().lower()
    if severity not in {"info", "warning", "error"}:
        severity = "info"
    code = re.sub(r"[^a-z0-9_.-]+", "_", str(code or "system_event").strip().lower())[:80]
    clean_text = sanitize_system_event_text(text, limit=SYSTEM_EVENT_TEXT_LIMIT)
    clean_raw = sanitize_system_event_text(raw_text or text, limit=SYSTEM_EVENT_RAW_LIMIT)
    normalized_ts = normalize_event_timestamp(ts)
    anchor = str(identity or turn_key or normalized_ts or "unanchored")[:240]
    material = "\x1f".join((backend, code, anchor, _fingerprint_text(clean_raw or clean_text)))
    fingerprint = hashlib.sha256(material.encode("utf-8", errors="ignore")).hexdigest()[:32]
    slot = str(stable_slot or "").strip()
    if slot:
        slot_fp = hashlib.sha256(
            "\x1f".join((backend, code, slot)).encode("utf-8", errors="ignore")
        ).hexdigest()[:32]
        event_uuid = "system-event-slot:" + slot_fp
    else:
        event_uuid = "system-event:" + fingerprint
    event = {
        "uuid": event_uuid,
        "role": "system",
        "kind": "system_event",
        "backend": backend,
        "severity": severity,
        "code": code,
        "text": clean_text or "CLI 状态已更新",
        "raw_text": clean_raw,
        "ts": normalized_ts,
        "source": str(source or "unknown")[:40],
        "fingerprint": fingerprint,
    }
    if raw_type:
        event["raw_type"] = str(raw_type)[:80]
    if turn_key:
        event["turn_key"] = str(turn_key)[:160]
    family = re.sub(r"[^a-z0-9_.-]+", "_", str(event_family or "").strip().lower())[:80]
    if family:
        event["event_family"] = family
        discriminator = _fingerprint_text(
            sanitize_system_event_text(event_discriminator, limit=SYSTEM_EVENT_TEXT_LIMIT)
        )
        if discriminator:
            event["event_discriminator"] = discriminator[:320]
    return event


def _event_time_key(message: dict) -> tuple[int, str]:
    ts = normalize_event_timestamp(message.get("ts"))
    return (0, ts) if ts else (1, "")


def _event_timestamp_seconds(message: dict) -> float | None:
    raw = normalize_event_timestamp(message.get("ts"))
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    except (OverflowError, ValueError):
        return None


def _event_equivalence_key(message: dict) -> str:
    """Match a structured Codex event with its pane-only rendering of the same turn."""
    if message.get("kind") != "system_event":
        return ""
    backend = str(message.get("backend") or "").strip().lower()
    family = str(message.get("event_family") or "").strip().lower()
    discriminator = str(message.get("event_discriminator") or "").strip().lower()
    turn_key = str(message.get("turn_key") or "").strip()
    if str(message.get("source") or "") == "pane_capture":
        turn_key = re.sub(r"^%[0-9A-Za-z_-]{1,30}:", "", turn_key, count=1)
    if not backend or not family or not turn_key:
        return ""
    return "\x1f".join((backend, turn_key, family, discriminator))


def merge_transcript_messages(messages: Iterable[dict], system_events: Iterable[dict]) -> list[dict]:
    """Merge by timestamp and fingerprint, preferring structured sources."""
    combined = [dict(item) for item in messages if isinstance(item, dict)]
    combined.extend(dict(item) for item in system_events if isinstance(item, dict))
    deduped: list[dict] = []
    index_by_fingerprint: dict[str, int] = {}
    index_by_equivalence: dict[str, int] = {}
    last_codex_compaction_index: int | None = None
    for item in combined:
        fingerprint = str(item.get("fingerprint") or "") if item.get("kind") == "system_event" else ""
        equivalence = _event_equivalence_key(item)
        if (
            item.get("kind") == "system_event"
            and item.get("backend") == "codex"
            and item.get("source") == "rollout"
            and item.get("code") == "context_compacted"
        ):
            current_seconds = _event_timestamp_seconds(item)
            if last_codex_compaction_index is not None and current_seconds is not None:
                previous = deduped[last_codex_compaction_index]
                previous_seconds = _event_timestamp_seconds(previous)
                if previous_seconds is not None and abs(current_seconds - previous_seconds) <= 2.0:
                    previous_rank = 2 if previous.get("raw_type") == "context_compacted" else 1
                    current_rank = 2 if item.get("raw_type") == "context_compacted" else 1
                    if current_rank > previous_rank:
                        deduped[last_codex_compaction_index] = retain_system_event_identity(previous, item)
                    if fingerprint:
                        index_by_fingerprint[fingerprint] = last_codex_compaction_index
                    continue
            last_codex_compaction_index = len(deduped)
        if not fingerprint:
            deduped.append(item)
            continue
        previous_index = index_by_fingerprint.get(fingerprint)
        if previous_index is None and equivalence:
            candidate_index = index_by_equivalence.get(equivalence)
            if candidate_index is not None:
                previous_source = str(deduped[candidate_index].get("source") or "")
                current_source = str(item.get("source") or "")
                if previous_source != current_source and "pane_capture" in {previous_source, current_source}:
                    previous_index = candidate_index
        if previous_index is None:
            index_by_fingerprint[fingerprint] = len(deduped)
            if equivalence:
                index_by_equivalence.setdefault(equivalence, len(deduped))
            deduped.append(item)
            continue
        previous = deduped[previous_index]
        old_priority = _SOURCE_PRIORITY.get(str(previous.get("source") or ""), 1)
        new_priority = _SOURCE_PRIORITY.get(str(item.get("source") or ""), 1)
        if new_priority > old_priority or (
            new_priority == old_priority
            and normalize_event_timestamp(item.get("ts")) >= normalize_event_timestamp(previous.get("ts"))
        ):
            deduped[previous_index] = retain_system_event_identity(previous, item)
        index_by_fingerprint[fingerprint] = previous_index
        if equivalence:
            index_by_equivalence[equivalence] = previous_index

    if deduped and all(normalize_event_timestamp(item.get("ts")) for item in deduped):
        return [item for _, item in sorted(enumerate(deduped), key=lambda pair: (_event_time_key(pair[1]), pair[0]))]
    return deduped


def failure_system_event(backend: str, error, identity: str, ts=None) -> dict:
    """Expose a known native failure without leaking credentials or ANSI controls."""
    detail = error if isinstance(error, dict) else {}
    data = detail.get("data") if isinstance(detail.get("data"), dict) else {}
    text = sanitize_system_event_text(data.get("message") or detail.get("message")
        or (error if isinstance(error, str) else "") or detail.get("name") or "CLI 请求失败，请检查原始终端。")
    return build_system_event(backend=backend, severity="error", code="request_failed",
        text=text, raw_text=text, source=backend + "_native", identity=identity,
        turn_key=identity, stable_slot=identity, ts=ts)
