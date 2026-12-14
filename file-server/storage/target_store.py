"""Atomic persistence for a runtime-prefixed Agent target."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path


class TargetStore:
    def __init__(self, path: Path) -> None:
        self.path = path.expanduser()

    def read(self) -> dict | None:
        if not self.path.exists():
            return None
        try:
            payload = json.loads(self.path.read_text(encoding="utf-8", errors="replace"))
        except (json.JSONDecodeError, OSError):
            return None
        if not isinstance(payload, dict):
            return None
        pane_id = str(payload.get("pane_id") or payload.get("id") or "")
        if ":" not in pane_id:
            return None
        return {**payload, "pane_id": pane_id, "runtime": pane_id.split(":", 1)[0]}

    def write(self, payload: dict) -> None:
        pane_id = str(payload.get("pane_id") or payload.get("id") or "")
        if ":" not in pane_id:
            raise ValueError("runtime-prefixed pane_id required")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        encoded = json.dumps(
            {**payload, "pane_id": pane_id, "runtime": pane_id.split(":", 1)[0]},
            ensure_ascii=False,
            sort_keys=True,
        ) + "\n"
        descriptor, temporary = tempfile.mkstemp(prefix=self.path.name + ".", dir=self.path.parent)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, self.path)
        finally:
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass


__all__ = ["TargetStore"]
