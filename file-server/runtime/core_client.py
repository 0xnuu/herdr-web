"""Generation-one Herdr Core transport. Never replay an uncertain RPC write."""

from __future__ import annotations

import asyncio
import json
import struct
from contextlib import suppress
from pathlib import Path

from .errors import RuntimeUnavailableError, TerminalRuntimeError

HEADER = struct.Struct("<IBI")
MAX_FRAME = 16 * 1024 * 1024


class CoreClient:
    def __init__(self, binary: Path, timeout: float = 15):
        self.binary = str(binary.expanduser())
        self.timeout = timeout
        self.process = None
        self.reader_task = None
        self.pending = {}
        self.streams = {}
        self.closed_channels = set()
        self.sequence = 0
        self.hello = {}
        self.connect_lock = asyncio.Lock()
        self.write_lock = asyncio.Lock()

    async def connect(self):
        async with self.connect_lock:
            if self.reader_task and not self.reader_task.done():
                return
            await self._dispose()
            try:
                self.process = await asyncio.create_subprocess_exec(
                    self.binary, "connect", stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
                    limit=MAX_FRAME + 1, cwd=str(Path(self.binary).parent),
                )
                self.process.stdin.write(json.dumps({
                    "jsonrpc": "2.0", "id": 0, "method": "hello",
                    "params": {"generation": 1, "framed": True},
                }).encode() + b"\n")
                await self.process.stdin.drain()
                response = json.loads(await asyncio.wait_for(
                    self.process.stdout.readline(), self.timeout,
                ))
                self.hello = self.unwrap(response)
                if not self.hello.get("framed") or self.hello.get("generation") != 1:
                    raise RuntimeUnavailableError("Unsupported Herdr Core generation")
                self.reader_task = asyncio.create_task(self._read(), name="herdr-core-rpc")
            except BaseException:
                await self._dispose()
                raise

    @staticmethod
    def unwrap(response):
        if "error" in response:
            error = response["error"]
            kind = (error.get("data") or {}).get("kind", "core_error")
            raise TerminalRuntimeError(str(error.get("message") or kind), code=kind)
        return response.get("result", {})

    async def _read(self):
        try:
            while True:
                channel, kind, length = HEADER.unpack(await self.process.stdout.readexactly(9))
                if length > MAX_FRAME:
                    raise RuntimeUnavailableError("Core frame exceeds limit")
                data = await self.process.stdout.readexactly(length)
                if channel == 0:
                    if kind != 0:
                        continue
                    response = json.loads(data)
                    waiter = self.pending.get(response.get("id"))
                    if waiter and not waiter.done():
                        waiter.set_result(response)
                else:
                    if channel in self.closed_channels:
                        continue
                    # Core may send the first paint before the attach response.
                    queue = self.streams.setdefault(channel, asyncio.Queue(maxsize=512))
                    queue.put_nowait((kind, data))
        except asyncio.CancelledError:
            raise
        except Exception:
            pass
        finally:
            error = RuntimeUnavailableError("Network Error: Herdr Core disconnected; delivery is unconfirmed")
            for future in self.pending.values():
                if not future.done():
                    future.set_exception(error)
            for queue in self.streams.values():
                # Release a blocked stream reader even after an overflow.
                if queue.full():
                    queue.get_nowait()
                queue.put_nowait((2, b'{"reason":"disconnected"}'))

    async def frame(self, channel, kind, data=b""):
        async with self.write_lock:
            if not self.process or self.process.returncode is not None:
                raise RuntimeUnavailableError("Network Error: Herdr Core disconnected")
            try:
                self.process.stdin.write(HEADER.pack(channel, kind, len(data)) + data)
                await self.process.stdin.drain()
            except (BrokenPipeError, ConnectionResetError) as exc:
                raise RuntimeUnavailableError("Network Error: Core delivery is unconfirmed") from exc

    async def call(self, method, params=None, *, timeout=None):
        try:
            await self.connect()
        except (OSError, ValueError, asyncio.TimeoutError) as exc:
            raise RuntimeUnavailableError("Network Error: cannot connect to Herdr Core") from exc
        self.sequence += 1
        request_id = self.sequence
        future = asyncio.get_running_loop().create_future()
        self.pending[request_id] = future
        try:
            await self.frame(0, 0, json.dumps({
                "jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {},
            }, ensure_ascii=False).encode())
            return self.unwrap(await asyncio.wait_for(future, timeout or self.timeout))
        except asyncio.TimeoutError as exc:
            raise RuntimeUnavailableError("Network Error: Core request timed out; delivery is unconfirmed") from exc
        finally:
            self.pending.pop(request_id, None)

    async def receive(self, channel):
        queue = self.streams.setdefault(channel, asyncio.Queue(maxsize=512))
        kind, data = await queue.get()
        if kind == 0:
            await self.frame(channel, 1, struct.pack("<I", len(data)))
        if kind == 2:
            self.closed_channels.add(channel)
            self.streams.pop(channel, None)
        return kind, data

    async def detach(self, channel):
        self.closed_channels.add(channel)
        with suppress(RuntimeUnavailableError, OSError):
            await self.frame(channel, 2)
        self.streams.pop(channel, None)

    async def _dispose(self):
        if self.reader_task and not self.reader_task.done():
            self.reader_task.cancel()
            with suppress(asyncio.CancelledError):
                await self.reader_task
        self.reader_task = None
        if self.process:
            if self.process.returncode is None:
                with suppress(ProcessLookupError):
                    self.process.terminate()
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self.process.wait(), 3)
            if self.process.returncode is None:
                with suppress(ProcessLookupError):
                    self.process.kill()
                await self.process.wait()
        self.process = None
        self.streams.clear()
        self.closed_channels.clear()

    async def close(self):
        async with self.connect_lock:
            await self._dispose()
