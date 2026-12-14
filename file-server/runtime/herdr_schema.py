"""Validation boundary for the schema exported by the pinned Herdr binary."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .errors import HerdrProtocolError, RuntimeUnavailableError


REQUIRED_METHODS = frozenset({
    "ping", "session.snapshot", "workspace.create", "workspace.rename", "workspace.close",
    "workspace.move_block",
    "worktree.list", "worktree.create", "worktree.open",
    "tab.create", "tab.get", "tab.rename", "tab.close",
    "agent.start", "agent.get", "agent.read", "agent.prompt", "agent.wait",
    "pane.list", "pane.get", "pane.read",
    "pane.process_info",
    "pane.send_text", "pane.send_keys", "pane.send_input", "pane.rename", "pane.close",
    "events.subscribe",
})


@dataclass(frozen=True, slots=True)
class HerdrSchemaInfo:
    path: Path
    protocol: int
    schema_version: int
    sha256: str
    methods: frozenset[str]
    document: dict[str, Any]

    @classmethod
    def load(
        cls,
        path: Path,
        *,
        allowed_protocols: tuple[int, ...] = (22,),
    ) -> "HerdrSchemaInfo":
        return load_herdr_schema(path, allowed_protocols=allowed_protocols)

    def require_method(self, method: str) -> None:
        if method not in self.methods:
            raise HerdrProtocolError(f"Herdr method is not in the pinned schema: {method}")

    def validate_pong(self, result: dict[str, Any], allowed_protocols: tuple[int, ...]) -> None:
        if result.get("type") != "pong":
            raise HerdrProtocolError("Herdr ping response is invalid")
        try:
            protocol = int(result["protocol"])
        except (KeyError, TypeError, ValueError) as exc:
            raise HerdrProtocolError("Herdr ping omitted protocol") from exc
        if protocol != self.protocol or protocol not in allowed_protocols:
            raise HerdrProtocolError(
                f"Herdr protocol {protocol} is not allowed",
                code="herdr_protocol_mismatch",
            )


def load_herdr_schema(path: Path, *, allowed_protocols: tuple[int, ...]) -> HerdrSchemaInfo:
    schema_path = path.expanduser().resolve()
    try:
        raw = schema_path.read_bytes()
        document = json.loads(raw)
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeUnavailableError(
            "Herdr Runtime unavailable: pinned API schema missing or invalid",
            code="herdr_schema_unavailable",
        ) from exc
    protocol = document.get("protocol")
    if not isinstance(protocol, int) or protocol not in allowed_protocols:
        raise RuntimeUnavailableError(
            "Herdr Runtime unavailable: schema protocol is not allowed",
            code="herdr_schema_protocol_mismatch",
        )
    request_schema = document.get("schemas", {}).get("request", {})
    methods = frozenset(
        item.get("properties", {}).get("method", {}).get("const")
        for item in request_schema.get("oneOf", [])
        if item.get("properties", {}).get("method", {}).get("const")
    )
    missing = REQUIRED_METHODS.difference(methods)
    if missing:
        raise RuntimeUnavailableError(
            "Herdr Runtime unavailable: pinned API schema lacks required methods",
            code="herdr_schema_incomplete",
        )
    return HerdrSchemaInfo(
        path=schema_path,
        protocol=protocol,
        schema_version=int(document.get("schema_version", 0)),
        sha256=hashlib.sha256(raw).hexdigest(),
        methods=methods,
        document=document,
    )


HerdrSchema = HerdrSchemaInfo


__all__ = ["HerdrSchema", "HerdrSchemaInfo", "REQUIRED_METHODS", "load_herdr_schema"]
