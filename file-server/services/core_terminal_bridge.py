"""Core streams behind the existing authenticated WebSocket contract."""

from __future__ import annotations

import asyncio
import base64
import binascii
import struct
from contextlib import suppress

from runtime.core_client import CoreClient
from runtime.core_runtime import CoreRuntime
from runtime.errors import TerminalRuntimeError
from core.errors import ApplicationError
from services.herdr_terminal_bridge import TerminalBridgeError


class CoreTerminalSession:
    def __init__(self, client, attached, pane_id, cols, rows, observe, limits, on_close):
        self.client, self.channel = client, attached["channel"]
        self.pane_id, self.mode = pane_id, "observe" if observe else "control"
        terminal = attached["terminal"]
        self.cols = terminal.get("cols", cols) if observe else cols
        self.rows = terminal.get("rows", rows) if observe else rows
        self.limits, self.on_close = limits, on_close
        self.sequence = 0
        self.closed = False

    async def next_frame(self):
        while not self.closed:
            try:
                kind, raw = await self.client.receive(self.channel)
            except TerminalRuntimeError as exc:
                raise TerminalBridgeError(str(exc), code=exc.code) from exc
            if kind == 2:
                return {"type": "terminal.closed", "reason": "Core terminal detached"}
            if kind == 3 and len(raw) == 4:
                self.cols, self.rows = struct.unpack("<HH", raw)
                return {"type": "terminal.dimensions", "width": self.cols, "height": self.rows}
            if kind != 0:
                continue
            self.sequence += 1
            return {"type": "terminal.frame", "seq": self.sequence, "encoding": "ansi",
                    "width": self.cols, "height": self.rows, "full": self.sequence == 1,
                    "bytes": base64.b64encode(raw).decode("ascii")}
        return None

    async def send(self, payload):
        try:
            return await self._send(payload)
        except TerminalRuntimeError as exc:
            raise TerminalBridgeError(str(exc), code=exc.code) from exc

    async def _send(self, payload):
        kind = payload.get("type")
        if kind == "terminal.release":
            return True
        if self.mode == "observe":
            if kind == "terminal.resize":
                return False
            raise TerminalBridgeError("terminal is observe-only", code="observe_only")
        if kind == "terminal.input":
            text, encoded = payload.get("text"), payload.get("bytes")
            if (text is None) == (encoded is None):
                raise TerminalBridgeError("exactly one input representation required", code="invalid_input")
            try:
                if text is not None:
                    if not isinstance(text, str):
                        raise ValueError()
                    raw = text.encode("utf-8")
                else:
                    if not isinstance(encoded, str):
                        raise ValueError()
                    raw = base64.b64decode(encoded, validate=True)
            except (ValueError, binascii.Error) as exc:
                raise TerminalBridgeError("invalid input", code="invalid_input") from exc
            if len(raw) > self.limits.max_input_bytes:
                raise TerminalBridgeError("input exceeds limit", code="input_too_large")
            await self.client.frame(self.channel, 0, raw)
        elif kind == "terminal.resize":
            cols, rows = payload.get("cols"), payload.get("rows")
            if type(cols) is not int or type(rows) is not int or not (1 <= cols <= self.limits.max_cols and 1 <= rows <= self.limits.max_rows):
                raise TerminalBridgeError("invalid size", code="invalid_resize")
            self.cols, self.rows = cols, rows
            await self.client.frame(self.channel, 3, struct.pack("<HH", cols, rows))
        elif kind == "terminal.scroll":
            # The browser keeps Core scrollback locally; never inject PageUp into a CLI.
            return False
        else:
            raise TerminalBridgeError("unsupported command", code="invalid_command")
        return False

    async def close(self):
        if self.closed:
            return
        self.closed = True
        await self.client.close()
        self.on_close(self)


class CoreBridgeManager:
    """Keep legacy behavior, add per-pane Core streams and Web control ownership."""
    def __init__(self, legacy, binary):
        self.legacy, self.binary = legacy, binary
        self.limits = legacy.limits
        self.sessions = set()
        self.lock = asyncio.Lock()

    async def open(self, pane_id, *, cols, rows, takeover=False):
        if not str(pane_id).startswith("core:"):
            async with self.lock:
                await self._check_capacity()
                return await self.legacy.open(pane_id, cols=cols, rows=rows, takeover=takeover)
        try:
            native = CoreRuntime.native_id(pane_id)
        except ApplicationError as exc:
            raise TerminalBridgeError(str(exc), code=exc.code) from exc
        if not (1 <= cols <= self.limits.max_cols and 1 <= rows <= self.limits.max_rows):
            raise TerminalBridgeError("invalid size", code="invalid_resize")
        async with self.lock:
            await self._check_capacity()
            controllers = [s for s in self.sessions if s.pane_id == pane_id and s.mode == "control"]
            if takeover:
                for session in controllers:
                    await session.close()
            observe = bool(controllers) and not takeover
            client = CoreClient(self.binary)
            try:
                attached = await client.call("terminal.attach", {
                    "terminal": native, "cols": cols, "rows": rows, "history": 2000,
                    "observe": observe, "resize_notifications": True,
                })
                session = CoreTerminalSession(client, attached, pane_id, cols, rows, observe, self.limits, self.sessions.discard)
                self.sessions.add(session)
                return session
            except TerminalRuntimeError as exc:
                await client.close()
                raise TerminalBridgeError(str(exc), code=exc.code) from exc
            except BaseException:
                await client.close()
                raise

    async def open_session(self, *args, **kwargs):
        async with self.lock:
            await self._check_capacity()
            return await self.legacy.open_session(*args, **kwargs)

    async def _check_capacity(self):
        status = await self.legacy.status()
        if len(self.sessions) + status.get("clients", 0) + status.get("opening_clients", 0) >= self.limits.max_clients:
            raise TerminalBridgeError("client limit reached", code="client_limit")

    async def has_controller(self, pane_id):
        return any(s.pane_id == pane_id and s.mode == "control" and not s.closed for s in self.sessions) or await self.legacy.has_controller(pane_id)

    async def status(self):
        status = await self.legacy.status()
        status["core_clients"] = len(self.sessions)
        status["clients"] = status.get("clients", 0) + len(self.sessions)
        return status

    async def close_all(self):
        for session in tuple(self.sessions):
            await session.close()
        await self.legacy.close_all()
