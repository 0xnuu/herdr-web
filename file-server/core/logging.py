"""Small structured logger that intentionally excludes prompt and pane content."""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping


SENSITIVE_FIELDS = frozenset({"text", "prompt", "content", "cookie", "token", "secret"})


def safe_log_record(event: str, fields: Mapping[str, object] | None = None) -> str:
    payload = {"event": str(event)}
    for key, value in (fields or {}).items():
        if key.lower() not in SENSITIVE_FIELDS:
            payload[str(key)] = value
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)


def log_event(logger: logging.Logger, event: str, **fields: object) -> None:
    logger.info("%s", safe_log_record(event, fields))
