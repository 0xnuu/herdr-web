"""Bounded subprocess bridge for Herdr terminal control and observe streams."""

from __future__ import annotations

import asyncio
import base64
import binascii
import errno
import fcntl
import json
import os
import pty
import struct
import subprocess
import termios
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable
from uuid import uuid4

from core.config import validate_herdr_session_name

HERDR_INTERACTIVE_ENV = frozenset({
    "HERDR_ENV",
    "HERDR_PANE_ID",
    "HERDR_SOCKET_PATH",
    "HERDR_TAB_ID",
    "HERDR_WORKSPACE_ID",
    "HERDR_SESSION",
})


class TerminalBridgeError(RuntimeError):
    """A safe, user-facing terminal bridge failure."""

    def __init__(self, message: str, *, code: str = "bridge_error") -> None:
        super().__init__(message)
        self.code = code


async def _ignore_session_close(_session: Any) -> None:
    """Close callback used until a spawned client is registered by its manager."""


@dataclass(frozen=True, slots=True)
class TerminalBridgeLimits:
    max_clients: int = 16
    max_frame_bytes: int = 2 * 1024 * 1024
    max_input_bytes: int = 64 * 1024
    max_cols: int = 1000
    max_rows: int = 500
    max_scroll_lines: int = 1000
    close_timeout_seconds: float = 2.0


def _validate_session_name(session_name: str) -> str:
    try:
        return validate_herdr_session_name(session_name)
    except ValueError as exc:
        raise TerminalBridgeError(
            "invalid Herdr session name", code="invalid_session_name"
        ) from exc


def _resize_pty(fd: int, cols: int, rows: int) -> None:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


async def _wait_for_fd(fd: int, *, writable: bool = False) -> None:
    loop = asyncio.get_running_loop()
    ready = loop.create_future()

    def wake() -> None:
        if not ready.done():
            ready.set_result(None)

    register = loop.add_writer if writable else loop.add_reader
    unregister = loop.remove_writer if writable else loop.remove_reader
    register(fd, wake)
    try:
        await ready
    finally:
        unregister(fd)


async def _read_pty(fd: int, limit: int) -> bytes:
    while True:
        await _wait_for_fd(fd)
        try:
            return os.read(fd, limit)
        except BlockingIOError:
            continue
        except OSError as exc:
            if exc.errno in {errno.EIO, errno.EBADF}:
                return b""
            raise


async def _write_pty(fd: int, data: bytes) -> None:
    view = memoryview(data)
    while view:
        try:
            written = os.write(fd, view)
            view = view[written:]
        except BlockingIOError:
            await _wait_for_fd(fd, writable=True)
        except OSError as exc:
            if exc.errno in {errno.EIO, errno.EBADF}:
                raise TerminalBridgeError(
                    "Network Error: Herdr Session disconnected", code="bridge_process_failed"
                ) from exc
            raise


async def _spawn_session_pty(
    *args: str,
    cols: int,
    rows: int,
    env: dict[str, str],
) -> tuple[asyncio.subprocess.Process, int]:
    master_fd, slave_fd = pty.openpty()
    try:
        _resize_pty(slave_fd, cols, rows)
        process = await asyncio.create_subprocess_exec(
            *args,
            stdin=slave_fd,
            stdout=slave_fd,
            stderr=slave_fd,
            env=env,
            start_new_session=True,
        )
    except BaseException:
        os.close(master_fd)
        raise
    finally:
        os.close(slave_fd)
    os.set_blocking(master_fd, False)
    return process, master_fd


@dataclass(slots=True)
class HerdrTerminalSession:
    process: asyncio.subprocess.Process
    pane_id: str
    native_pane_id: str
    mode: str
    client_id: str
    limits: TerminalBridgeLimits
    _on_close: Callable[["HerdrTerminalSession"], Awaitable[None]]
    takeover: bool = False
    _closed: bool = False
    _close_task: asyncio.Task | None = None
    _stderr_tail: bytearray = field(default_factory=bytearray)
    _stderr_task: asyncio.Task | None = None

    def start_stderr_drain(self) -> None:
        if self.process.stderr is not None and self._stderr_task is None:
            self._stderr_task = asyncio.create_task(self._drain_stderr())

    async def _drain_stderr(self) -> None:
        assert self.process.stderr is not None
        while True:
            chunk = await self.process.stderr.read(4096)
            if not chunk:
                return
            self._stderr_tail.extend(chunk)
            if len(self._stderr_tail) > 16 * 1024:
                del self._stderr_tail[:-16 * 1024]

    def _process_error(self) -> str:
        # stderr can contain local paths, commands, or other host-only details.
        # Keep it drained for bounded diagnostics, but never expose it to clients.
        return "Network Error: Herdr terminal bridge unavailable"

    async def next_frame(self) -> dict[str, Any] | None:
        if self._closed:
            return None
        if self.process.stdout is None:
            raise TerminalBridgeError(self._process_error(), code="bridge_stdout_missing")
        try:
            raw = await self.process.stdout.readline()
        except (ValueError, asyncio.LimitOverrunError) as exc:
            raise TerminalBridgeError("Herdr terminal frame exceeds limit", code="frame_too_large") from exc
        if not raw:
            if self.process.returncode not in (None, 0):
                raise TerminalBridgeError(self._process_error(), code="bridge_process_failed")
            return None
        if len(raw) > self.limits.max_frame_bytes * 2:
            raise TerminalBridgeError("Herdr terminal frame exceeds limit", code="frame_too_large")
        try:
            payload = json.loads(raw)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise TerminalBridgeError("Herdr terminal emitted invalid JSON", code="invalid_frame") from exc
        if not isinstance(payload, dict):
            raise TerminalBridgeError("Herdr terminal emitted invalid frame", code="invalid_frame")
        event_type = payload.get("type")
        if event_type == "terminal.closed":
            return {"type": "terminal.closed", "reason": "Herdr terminal stream closed"}
        if event_type != "terminal.frame":
            raise TerminalBridgeError("Herdr terminal emitted unsupported frame", code="invalid_frame")
        encoded = payload.get("bytes")
        if not isinstance(encoded, str):
            raise TerminalBridgeError("Herdr terminal frame bytes are missing", code="invalid_frame")
        try:
            decoded = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise TerminalBridgeError("Herdr terminal frame is not valid base64", code="invalid_frame") from exc
        if len(decoded) > self.limits.max_frame_bytes:
            raise TerminalBridgeError("Herdr terminal frame exceeds limit", code="frame_too_large")
        width = int(payload.get("width") or 0)
        height = int(payload.get("height") or 0)
        if not (1 <= width <= self.limits.max_cols and 1 <= height <= self.limits.max_rows):
            raise TerminalBridgeError("Herdr terminal frame dimensions are invalid", code="invalid_frame")
        return {
            "type": "terminal.frame",
            "seq": max(0, int(payload.get("seq") or 0)),
            "encoding": "ansi",
            "width": width,
            "height": height,
            "full": bool(payload.get("full")),
            "bytes": encoded,
        }

    async def send(self, payload: dict[str, Any]) -> bool:
        if self._closed:
            raise TerminalBridgeError("terminal bridge is closed", code="bridge_closed")
        event_type = str(payload.get("type") or "")
        if self.mode != "control" and event_type != "terminal.release":
            raise TerminalBridgeError("terminal is observe-only", code="observe_only")
        command: dict[str, Any]
        if event_type == "terminal.input":
            text = payload.get("text")
            encoded = payload.get("bytes")
            if (text is None) == (encoded is None):
                raise TerminalBridgeError("terminal.input requires exactly one of text or bytes", code="invalid_input")
            if text is not None:
                if not isinstance(text, str) or len(text.encode("utf-8")) > self.limits.max_input_bytes:
                    raise TerminalBridgeError("terminal input exceeds limit", code="input_too_large")
                command = {"type": event_type, "text": text}
            else:
                if not isinstance(encoded, str):
                    raise TerminalBridgeError("terminal input bytes are invalid", code="invalid_input")
                try:
                    decoded = base64.b64decode(encoded, validate=True)
                except (binascii.Error, ValueError) as exc:
                    raise TerminalBridgeError("terminal input bytes are invalid", code="invalid_input") from exc
                if len(decoded) > self.limits.max_input_bytes:
                    raise TerminalBridgeError("terminal input exceeds limit", code="input_too_large")
                command = {"type": event_type, "bytes": encoded}
        elif event_type == "terminal.resize":
            cols = int(payload.get("cols") or 0)
            rows = int(payload.get("rows") or 0)
            if not (1 <= cols <= self.limits.max_cols and 1 <= rows <= self.limits.max_rows):
                raise TerminalBridgeError("terminal dimensions are invalid", code="invalid_resize")
            command = {"type": event_type, "cols": cols, "rows": rows}
            for key in ("cell_width_px", "cell_height_px"):
                value = int(payload.get(key) or 0)
                if 0 <= value <= 1000:
                    command[key] = value
        elif event_type == "terminal.scroll":
            direction = str(payload.get("direction") or "").lower()
            lines = int(payload.get("lines") or 0)
            if direction not in {"up", "down"} or not (1 <= lines <= self.limits.max_scroll_lines):
                raise TerminalBridgeError("terminal scroll is invalid", code="invalid_scroll")
            command = {"type": event_type, "direction": direction, "lines": lines}
            source = str(payload.get("source") or "wheel").lower()
            if source not in {"wheel", "page_key"}:
                raise TerminalBridgeError("terminal scroll source is invalid", code="invalid_scroll")
            command["source"] = source
        elif event_type == "terminal.release":
            command = {"type": event_type}
        else:
            raise TerminalBridgeError("unsupported terminal command", code="invalid_command")
        if self.process.stdin is None:
            raise TerminalBridgeError(self._process_error(), code="bridge_stdin_missing")
        try:
            self.process.stdin.write(json.dumps(command, separators=(",", ":")).encode("utf-8") + b"\n")
            await self.process.stdin.drain()
        except (BrokenPipeError, ConnectionError) as exc:
            raise TerminalBridgeError(self._process_error(), code="bridge_process_failed") from exc
        return event_type == "terminal.release"

    async def _close_impl(self) -> None:
        try:
            try:
                if (
                    self.mode == "control"
                    and self.process.returncode is None
                    and self.process.stdin is not None
                ):
                    self.process.stdin.write(b'{"type":"terminal.release"}\n')
                    await self.process.stdin.drain()
            except (BrokenPipeError, ConnectionError):
                pass
            if self.process.stdin is not None:
                self.process.stdin.close()
            try:
                await asyncio.wait_for(self.process.wait(), timeout=self.limits.close_timeout_seconds)
            except asyncio.TimeoutError:
                self.process.terminate()
                try:
                    await asyncio.wait_for(
                        self.process.wait(), timeout=self.limits.close_timeout_seconds
                    )
                except asyncio.TimeoutError:
                    self.process.kill()
                    await self.process.wait()
            if self._stderr_task is not None:
                try:
                    await self._stderr_task
                except asyncio.CancelledError:
                    pass
        finally:
            await self._on_close(self)

    async def close(self) -> None:
        if self._close_task is None:
            self._closed = True
            self._close_task = asyncio.create_task(self._close_impl())
        await asyncio.shield(self._close_task)


@dataclass(slots=True)
class HerdrAppSession:
    """One browser-owned PTY client attached to a complete named Herdr TUI."""

    process: asyncio.subprocess.Process
    session_name: str
    master_fd: int
    cols: int
    rows: int
    client_id: str
    limits: TerminalBridgeLimits
    _on_close: Callable[["HerdrAppSession"], Awaitable[None]]
    mode: str = "control"
    _closed: bool = False
    _close_task: asyncio.Task | None = None
    _seq: int = 0

    async def next_frame(self) -> dict[str, Any] | None:
        if self._closed:
            return None
        try:
            raw = await _read_pty(self.master_fd, self.limits.max_frame_bytes)
        except OSError as exc:
            raise TerminalBridgeError(
                "Network Error: Herdr Session unavailable", code="bridge_process_failed"
            ) from exc
        if not raw:
            return {"type": "terminal.closed", "reason": "Herdr Session detached"}
        self._seq += 1
        return {
            "type": "terminal.frame",
            "seq": self._seq,
            "encoding": "ansi",
            "width": self.cols,
            "height": self.rows,
            "full": False,
            "bytes": base64.b64encode(raw).decode("ascii"),
        }

    async def send(self, payload: dict[str, Any]) -> bool:
        if self._closed:
            raise TerminalBridgeError("terminal bridge is closed", code="bridge_closed")
        event_type = str(payload.get("type") or "")
        if event_type == "terminal.input":
            text = payload.get("text")
            encoded = payload.get("bytes")
            if (text is None) == (encoded is None):
                raise TerminalBridgeError(
                    "terminal.input requires exactly one of text or bytes", code="invalid_input"
                )
            if text is not None:
                if not isinstance(text, str):
                    raise TerminalBridgeError("terminal input is invalid", code="invalid_input")
                raw = text.encode("utf-8")
            else:
                if not isinstance(encoded, str):
                    raise TerminalBridgeError("terminal input bytes are invalid", code="invalid_input")
                try:
                    raw = base64.b64decode(encoded, validate=True)
                except (binascii.Error, ValueError) as exc:
                    raise TerminalBridgeError(
                        "terminal input bytes are invalid", code="invalid_input"
                    ) from exc
            if len(raw) > self.limits.max_input_bytes:
                raise TerminalBridgeError("terminal input exceeds limit", code="input_too_large")
            await _write_pty(self.master_fd, raw)
            return False
        if event_type == "terminal.resize":
            cols = int(payload.get("cols") or 0)
            rows = int(payload.get("rows") or 0)
            if not (1 <= cols <= self.limits.max_cols and 1 <= rows <= self.limits.max_rows):
                raise TerminalBridgeError("terminal dimensions are invalid", code="invalid_resize")
            self.cols = cols
            self.rows = rows
            try:
                _resize_pty(self.master_fd, cols, rows)
            except OSError as exc:
                raise TerminalBridgeError(
                    "Network Error: Herdr Session disconnected", code="bridge_process_failed"
                ) from exc
            return False
        if event_type == "terminal.scroll":
            direction = str(payload.get("direction") or "").lower()
            lines = int(payload.get("lines") or 0)
            if direction not in {"up", "down"} or not (1 <= lines <= self.limits.max_scroll_lines):
                raise TerminalBridgeError("terminal scroll is invalid", code="invalid_scroll")
            page_key = b"\x1b[5~" if direction == "up" else b"\x1b[6~"
            await _write_pty(self.master_fd, page_key * max(1, min(10, (lines + 4) // 5)))
            return False
        if event_type == "terminal.release":
            return True
        raise TerminalBridgeError("unsupported terminal command", code="invalid_command")

    async def _close_impl(self) -> None:
        master_fd = self.master_fd
        self.master_fd = -1
        try:
            os.close(master_fd)
        except OSError:
            pass
        try:
            if self.process.returncode is None:
                try:
                    self.process.terminate()
                except ProcessLookupError:
                    pass
            try:
                await asyncio.wait_for(
                    self.process.wait(), timeout=self.limits.close_timeout_seconds
                )
            except asyncio.TimeoutError:
                try:
                    self.process.kill()
                except ProcessLookupError:
                    pass
                await self.process.wait()
        finally:
            await self._on_close(self)

    async def close(self) -> None:
        if self._close_task is None:
            self._closed = True
            self._close_task = asyncio.create_task(self._close_impl())
        await asyncio.shield(self._close_task)


class HerdrTerminalBridgeManager:
    """Own bridge CLI subprocesses without owning or restarting the Herdr server."""

    def __init__(
        self,
        binary_path: Path,
        *,
        session_name: str,
        socket_path: Path,
        limits: TerminalBridgeLimits | None = None,
        spawn: Callable[..., Awaitable[asyncio.subprocess.Process]] | None = None,
        pty_spawn: Callable[..., Awaitable[tuple[asyncio.subprocess.Process, int]]] | None = None,
    ) -> None:
        self.binary_path = Path(binary_path).expanduser()
        self.session_name = str(session_name)
        self.socket_path = Path(socket_path).expanduser()
        self.limits = limits or TerminalBridgeLimits()
        self._spawn = spawn or asyncio.create_subprocess_exec
        self._pty_spawn = pty_spawn or _spawn_session_pty
        self._lock = asyncio.Lock()
        self._sessions: dict[str, HerdrTerminalSession] = {}
        self._app_sessions: dict[str, HerdrAppSession] = {}
        self._controllers: dict[str, str] = {}
        self._opening_clients: set[str] = set()

    def parse_pane_id(self, pane_id: str) -> tuple[str, str]:
        """Return (named_session, native_pane_id) from herdr:<session>:<native>."""
        value = str(pane_id or "").strip()
        parts = value.split(":", 2)
        if len(parts) < 3 or parts[0].lower() != "herdr" or not parts[1] or not parts[2]:
            raise TerminalBridgeError(
                "runtime-prefixed Herdr pane id required: herdr:<named-session>:<native-pane-id>",
                code="invalid_pane_id",
            )
        session = parts[1].strip()
        native = parts[2].strip()
        if not session or not native or len(session) > 128 or len(native) > 256:
            raise TerminalBridgeError("invalid Herdr pane id", code="invalid_pane_id")
        if any(ord(char) < 33 or ord(char) > 126 for char in native):
            raise TerminalBridgeError("invalid Herdr pane id", code="invalid_pane_id")
        return session, native

    def native_pane_id(self, pane_id: str) -> str:
        _session, native = self.parse_pane_id(pane_id)
        return native

    async def open(
        self,
        pane_id: str,
        *,
        cols: int,
        rows: int,
        takeover: bool = False,
    ) -> HerdrTerminalSession:
        session_name, native = self.parse_pane_id(pane_id)
        if not (1 <= cols <= self.limits.max_cols and 1 <= rows <= self.limits.max_rows):
            raise TerminalBridgeError("terminal dimensions are invalid", code="invalid_resize")
        if not self.binary_path.is_file():
            raise TerminalBridgeError("Network Error: Herdr terminal bridge unavailable", code="runtime_unavailable")
        # Multi-session: route to that session's socket. Manager-configured primary
        # keeps the injected socket_path (unit tests + pinned primary).
        from core.config import socket_path_for_session

        if session_name == self.session_name:
            target_socket = self.socket_path
        else:
            target_socket = socket_path_for_session(session_name)
        if not target_socket.exists():
            raise TerminalBridgeError(
                f"Network Error: Herdr session '{session_name}' unavailable",
                code="runtime_unavailable",
            )
        client_id = uuid4().hex
        previous_controller_id: str | None = None
        async with self._lock:
            if (
                len(self._sessions) + len(self._app_sessions) + len(self._opening_clients)
                >= self.limits.max_clients
            ):
                raise TerminalBridgeError("terminal bridge client limit reached", code="client_limit")
            self._opening_clients.add(client_id)
            controller_id = self._controllers.get(pane_id)
            if takeover and controller_id and controller_id not in self._sessions:
                self._opening_clients.discard(client_id)
                raise TerminalBridgeError(
                    "terminal control change is already in progress", code="controller_busy"
                )
            mode = "control" if takeover or pane_id not in self._controllers else "observe"
            if mode == "control":
                previous_controller_id = controller_id
                self._controllers[pane_id] = client_id
        args = [
            str(self.binary_path),
            "--session",
            session_name,
            "terminal",
            "session",
            mode,
            native,
        ]
        if takeover:
            args.append("--takeover")
        args.extend(["--cols", str(cols), "--rows", str(rows)])
        session: HerdrTerminalSession | None = None
        try:
            process = await self._spawn(
                *args,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                limit=self.limits.max_frame_bytes * 2,
            )
            session = HerdrTerminalSession(
                process=process,
                pane_id=pane_id,
                native_pane_id=native,
                mode=mode,
                client_id=client_id,
                limits=self.limits,
                _on_close=_ignore_session_close,
                takeover=takeover,
            )
            session.start_stderr_drain()
            async with self._lock:
                session._on_close = self._release
                self._sessions[client_id] = session
                self._opening_clients.discard(client_id)
                if takeover and previous_controller_id:
                    previous = self._sessions.get(previous_controller_id)
                    if previous is not None:
                        previous.mode = "observe"
            return session
        except BaseException as exc:
            cleanup = asyncio.create_task(self._abort_pane_open(
                client_id=client_id,
                pane_id=pane_id,
                previous_controller_id=previous_controller_id,
                session=session,
            ))
            try:
                await asyncio.shield(cleanup)
            except asyncio.CancelledError:
                pass
            if isinstance(exc, (OSError, subprocess.SubprocessError)):
                raise TerminalBridgeError(
                    "Network Error: Herdr terminal bridge unavailable", code="runtime_unavailable"
                ) from exc
            raise

    async def open_session(
        self,
        session_name: str,
        *,
        cols: int,
        rows: int,
    ) -> HerdrAppSession:
        """Attach a browser PTY to the complete named Session TUI."""
        clean_name = _validate_session_name(session_name)
        if not (1 <= cols <= self.limits.max_cols and 1 <= rows <= self.limits.max_rows):
            raise TerminalBridgeError("terminal dimensions are invalid", code="invalid_resize")
        if not self.binary_path.is_file():
            raise TerminalBridgeError(
                "Network Error: Herdr Session unavailable", code="runtime_unavailable"
            )
        from core.config import socket_path_for_session

        target_socket = (
            self.socket_path if clean_name == self.session_name else socket_path_for_session(clean_name)
        )
        if not target_socket.exists():
            raise TerminalBridgeError(
                f"Network Error: Herdr session '{clean_name}' unavailable",
                code="runtime_unavailable",
            )
        client_id = uuid4().hex
        async with self._lock:
            if (
                len(self._sessions) + len(self._app_sessions) + len(self._opening_clients)
                >= self.limits.max_clients
            ):
                raise TerminalBridgeError("terminal bridge client limit reached", code="client_limit")
            self._opening_clients.add(client_id)

        child_env = dict(os.environ)
        for key in HERDR_INTERACTIVE_ENV:
            child_env.pop(key, None)
        child_env["TERM"] = "xterm-256color"
        child_env.setdefault("COLORTERM", "truecolor")
        args = (str(self.binary_path), "session", "attach", clean_name)
        session: HerdrAppSession | None = None
        try:
            process, master_fd = await self._pty_spawn(
                *args,
                cols=cols,
                rows=rows,
                env=child_env,
            )
            session = HerdrAppSession(
                process=process,
                session_name=clean_name,
                master_fd=master_fd,
                cols=cols,
                rows=rows,
                client_id=client_id,
                limits=self.limits,
                _on_close=_ignore_session_close,
            )
            async with self._lock:
                session._on_close = self._release_app
                self._app_sessions[client_id] = session
                self._opening_clients.discard(client_id)
            return session
        except BaseException as exc:
            cleanup = asyncio.create_task(self._abort_app_open(
                client_id=client_id,
                session=session,
            ))
            try:
                await asyncio.shield(cleanup)
            except asyncio.CancelledError:
                pass
            if isinstance(exc, (OSError, subprocess.SubprocessError)):
                raise TerminalBridgeError(
                    "Network Error: Herdr Session unavailable", code="runtime_unavailable"
                ) from exc
            raise

    async def _abort_pane_open(
        self,
        *,
        client_id: str,
        pane_id: str,
        previous_controller_id: str | None,
        session: HerdrTerminalSession | None,
    ) -> None:
        try:
            if session is not None:
                await session.close()
        finally:
            async with self._lock:
                self._opening_clients.discard(client_id)
                if self._controllers.get(pane_id) == client_id:
                    if previous_controller_id and previous_controller_id in self._sessions:
                        self._controllers[pane_id] = previous_controller_id
                    else:
                        self._controllers.pop(pane_id, None)

    async def _abort_app_open(
        self,
        *,
        client_id: str,
        session: HerdrAppSession | None,
    ) -> None:
        try:
            if session is not None:
                await session.close()
        finally:
            async with self._lock:
                self._opening_clients.discard(client_id)

    async def _release(self, session: HerdrTerminalSession) -> None:
        async with self._lock:
            self._sessions.pop(session.client_id, None)
            if self._controllers.get(session.pane_id) == session.client_id:
                self._controllers.pop(session.pane_id, None)

    async def _release_app(self, session: HerdrAppSession) -> None:
        async with self._lock:
            self._app_sessions.pop(session.client_id, None)

    async def close_all(self) -> None:
        async with self._lock:
            sessions = tuple(self._sessions.values()) + tuple(self._app_sessions.values())
        await asyncio.gather(*(session.close() for session in sessions), return_exceptions=True)

    async def has_controller(self, pane_id: str) -> bool:
        async with self._lock:
            return str(pane_id or "") in self._controllers

    async def status(self) -> dict[str, Any]:
        async with self._lock:
            return {
                "session": self.session_name,
                "clients": len(self._sessions) + len(self._app_sessions),
                "pane_clients": len(self._sessions),
                "session_clients": len(self._app_sessions),
                "opening_clients": len(self._opening_clients),
                "controllers": len(self._controllers),
                "max_clients": self.limits.max_clients,
            }


__all__ = [
    "HerdrTerminalBridgeManager",
    "HerdrAppSession",
    "HerdrTerminalSession",
    "TerminalBridgeError",
    "TerminalBridgeLimits",
]
