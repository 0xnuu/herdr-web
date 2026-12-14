"""Async request and event clients for Herdr's Unix NDJSON socket."""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import suppress
from pathlib import Path
from typing import Any

from .errors import HerdrProtocolError, RuntimeUnavailableError
from .herdr_schema import HerdrSchemaInfo, load_herdr_schema


Connector = Callable[[str], Awaitable[tuple[asyncio.StreamReader, asyncio.StreamWriter]]]
EVENT_HANDSHAKE_ATTEMPTS = 3
MAX_MESSAGE_BYTES = 4 * 1024 * 1024


class HerdrApiError(RuntimeUnavailableError):
    code = "herdr_api_error"


class HerdrClient:
    def __init__(
        self,
        socket_path: Path,
        *,
        schema_path: Path | None = None,
        schema: HerdrSchemaInfo | None = None,
        allowed_protocols: tuple[int, ...] = (22,),
        timeout_ms: int = 3000,
        max_inflight: int = 64,
        event_reconnect_max_ms: int = 30_000,
        connector: Connector | None = None,
    ) -> None:
        self.socket_path = socket_path.expanduser()
        self.schema_path = schema_path.expanduser() if schema_path else None
        self.allowed_protocols = tuple(int(value) for value in allowed_protocols)
        self.timeout = max(0.1, int(timeout_ms) / 1000)
        self.max_inflight = max(1, min(1024, int(max_inflight)))
        self.connector = connector or asyncio.open_unix_connection
        self._slots = asyncio.Semaphore(self.max_inflight)
        self._pending: dict[str, asyncio.Future] = {}
        self._schema: HerdrSchemaInfo | None = schema
        self.generation = 0
        self.version = ""
        self.protocol: int | None = None

    @property
    def schema(self) -> HerdrSchemaInfo:
        if self._schema is None:
            if self.schema_path is None:
                raise RuntimeUnavailableError(
                    "Herdr Runtime unavailable: pinned API schema missing",
                    code="herdr_schema_unavailable",
                )
            self._schema = load_herdr_schema(self.schema_path, allowed_protocols=self.allowed_protocols)
        return self._schema

    async def _open(self) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        try:
            return await asyncio.wait_for(self.connector(str(self.socket_path)), timeout=self.timeout)
        except Exception as exc:
            raise RuntimeUnavailableError(
                "Network Error: Herdr Runtime unavailable",
                code="herdr_socket_unavailable",
            ) from exc

    def _fail_pending(self, cause: Exception) -> None:
        for future in tuple(self._pending.values()):
            if not future.done():
                future.set_exception(RuntimeUnavailableError(
                    "Network Error: Herdr Runtime disconnected",
                    code="herdr_socket_disconnected",
                ))
        self._pending.clear()

    async def close(self) -> None:
        self._fail_pending(ConnectionError("Herdr client closed"))

    async def request(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        *,
        timeout_ms: int | None = None,
    ) -> dict[str, Any]:
        if method not in self.schema.methods:
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: method absent from pinned schema",
                code="herdr_method_not_in_schema",
            )
        response_timeout = (
            self.timeout
            if timeout_ms is None
            else max(0.1, min(30.0, int(timeout_ms) / 1000))
        )
        async with self._slots:
            reader, writer = await self._open()
            if self.generation == 0:
                self.generation = 1
            request_id = f"remote-code:{uuid.uuid4().hex}"
            loop = asyncio.get_running_loop()
            future = loop.create_future()
            self._pending[request_id] = future
            envelope = {"id": request_id, "method": method, "params": params or {}}
            try:
                writer.write(json.dumps(envelope, separators=(",", ":")).encode() + b"\n")
                await asyncio.wait_for(writer.drain(), timeout=self.timeout)
                line = await asyncio.wait_for(
                    reader.readline(),
                    timeout=response_timeout,
                )
                if not line:
                    raise ConnectionError("Herdr request socket closed")
                if len(line) > MAX_MESSAGE_BYTES:
                    raise ValueError("Herdr response exceeds size limit")
                response = json.loads(line)
                if str(response.get("id", "")) != request_id:
                    raise ValueError("Herdr response id mismatch")
                self._pending.pop(request_id, None)
                future.set_result(response)
                response = await asyncio.wait_for(
                    asyncio.shield(future),
                    timeout=response_timeout,
                )
            except asyncio.TimeoutError as exc:
                self._pending.pop(request_id, None)
                raise RuntimeUnavailableError(
                    "Network Error: Herdr request timed out",
                    code="herdr_request_timeout",
                ) from exc
            except RuntimeUnavailableError:
                raise
            except Exception as exc:
                self._pending.pop(request_id, None)
                raise RuntimeUnavailableError(
                    "Network Error: Herdr request failed",
                    code="herdr_request_failed",
                ) from exc
            finally:
                writer.close()
                with suppress(Exception):
                    await writer.wait_closed()
            if "error" in response:
                error = response.get("error") or {}
                raise HerdrApiError(
                    f"Herdr request rejected: {error.get('code', 'unknown')}",
                    code=f"herdr_{error.get('code', 'api_error')}",
                )
            result = response.get("result")
            if not isinstance(result, dict):
                raise RuntimeUnavailableError(
                    "Herdr Runtime unavailable: invalid response",
                    code="herdr_invalid_response",
                )
            return result

    def validate_pong(self, result: dict[str, Any]) -> dict[str, Any]:
        protocol = result.get("protocol")
        version = str(result.get("version") or "")
        if result.get("type") != "pong" or not version or not isinstance(protocol, int):
            raise HerdrProtocolError("Herdr Runtime unavailable: invalid ping response")
        self.schema.validate_pong(result, self.allowed_protocols)
        self.version = version
        self.protocol = protocol
        return result

    async def ping(self) -> dict[str, Any]:
        return self.validate_pong(await self.request("ping", {}))

    async def snapshot(self) -> dict[str, Any]:
        result = await self.request("session.snapshot", {})
        snapshot = result.get("snapshot")
        if result.get("type") != "session_snapshot" or not isinstance(snapshot, dict):
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: invalid snapshot",
                code="herdr_invalid_snapshot",
            )
        if snapshot.get("protocol") not in self.allowed_protocols:
            raise RuntimeUnavailableError(
                "Herdr Runtime unavailable: snapshot protocol mismatch",
                code="herdr_protocol_mismatch",
            )
        return snapshot

    async def _exchange(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        method: str,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        request_id = f"remote-code-events:{uuid.uuid4().hex}"
        writer.write(json.dumps({"id": request_id, "method": method, "params": params}, separators=(",", ":")).encode() + b"\n")
        await writer.drain()
        line = await asyncio.wait_for(reader.readline(), timeout=self.timeout)
        if not line or len(line) > MAX_MESSAGE_BYTES:
            raise RuntimeUnavailableError("Network Error: Herdr event handshake failed", code="herdr_event_handshake")
        response = json.loads(line)
        if str(response.get("id")) != request_id or "error" in response:
            raise RuntimeUnavailableError("Network Error: Herdr event handshake rejected", code="herdr_event_handshake")
        result = response.get("result")
        if not isinstance(result, dict):
            raise RuntimeUnavailableError("Network Error: Herdr event handshake invalid", code="herdr_event_handshake")
        return result

    @staticmethod
    def _event_subscriptions(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
        subscriptions: list[dict[str, Any]] = [
            {"type": event_type}
            for event_type in (
                "workspace.created", "workspace.updated", "workspace.metadata_updated",
                "workspace.renamed", "workspace.moved", "workspace.reordered",
                "workspace.closed", "workspace.focused", "tab.created", "tab.closed", "tab.focused",
                "tab.renamed", "tab.moved", "pane.created", "pane.closed", "pane.focused",
                "pane.updated", "pane.moved", "pane.exited", "pane.agent_detected", "layout.updated",
                "worktree.created", "worktree.opened", "worktree.removed",
            )
        ]
        for pane in snapshot.get("panes", []):
            pane_id = pane.get("pane_id")
            if pane_id:
                subscriptions.extend((
                    {"type": "pane.agent_status_changed", "pane_id": pane_id},
                    {"type": "pane.scroll_changed", "pane_id": pane_id},
                ))
        return subscriptions

    @staticmethod
    def _pane_ids(snapshot: dict[str, Any]) -> set[str]:
        return {str(pane.get("pane_id")) for pane in snapshot.get("panes", []) if pane.get("pane_id")}

    async def event_stream(self) -> AsyncIterator[dict[str, Any]]:
        self.schema
        pong = await self.ping()
        # Herdr 0.9 subscriptions deliver live events only. Subscribe first and
        # take the authoritative snapshot afterwards so no change can fall in the
        # gap. Pane-scoped subscriptions still need a pane list, so a pane that
        # appears between the two snapshots triggers a bounded re-handshake.
        planning = await self.snapshot()
        for attempt in range(EVENT_HANDSHAKE_ATTEMPTS):
            reader, writer = await self._open()
            try:
                ack = await self._exchange(
                    reader, writer, "events.subscribe", {"subscriptions": self._event_subscriptions(planning)},
                )
                if ack.get("type") != "subscription_started":
                    raise RuntimeUnavailableError("Network Error: Herdr event subscription rejected", code="herdr_event_subscribe")
                snapshot = await self.snapshot()
                if snapshot.get("protocol") != pong.get("protocol"):
                    raise RuntimeUnavailableError("Herdr Runtime unavailable: protocol mismatch", code="herdr_protocol_mismatch")
                if not self._pane_ids(snapshot) <= self._pane_ids(planning) and attempt + 1 < EVENT_HANDSHAKE_ATTEMPTS:
                    planning = snapshot
                    writer.close()
                    with suppress(Exception):
                        await writer.wait_closed()
                    continue
            except BaseException as exc:
                writer.close()
                with suppress(Exception):
                    await writer.wait_closed()
                if isinstance(exc, (RuntimeUnavailableError, asyncio.CancelledError)) or not isinstance(exc, Exception):
                    raise
                raise RuntimeUnavailableError(
                    "Network Error: Herdr event handshake failed",
                    code="herdr_event_handshake",
                ) from exc
            break
        try:
            yield {"event": "runtime.snapshot", "data": snapshot}
            while True:
                line = await reader.readline()
                if not line:
                    raise RuntimeUnavailableError("Network Error: Herdr event stream disconnected", code="herdr_event_disconnected")
                if len(line) > MAX_MESSAGE_BYTES:
                    raise RuntimeUnavailableError("Network Error: Herdr event exceeds size limit", code="herdr_event_oversized")
                payload = json.loads(line)
                if not isinstance(payload, dict):
                    continue
                if isinstance(payload.get("event"), str):
                    yield payload
                    continue
                error = payload.get("error")
                if isinstance(error, dict) and error.get("code") == "events_lost":
                    # Herdr 0.9.2+ drops a lagging subscriber after this error;
                    # the caller must resubscribe and take a fresh snapshot.
                    raise RuntimeUnavailableError("Network Error: Herdr events lost", code="herdr_events_lost")
        except RuntimeUnavailableError:
            raise
        except Exception as exc:
            raise RuntimeUnavailableError(
                "Network Error: Herdr event stream failed",
                code="herdr_event_failed",
            ) from exc
        finally:
            writer.close()
            with suppress(Exception):
                await writer.wait_closed()


__all__ = ["HerdrApiError", "HerdrClient", "MAX_MESSAGE_BYTES"]
