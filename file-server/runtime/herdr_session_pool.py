"""Multi named-session Herdr runtime pool.

Primary session (HERDR_SESSION / remote-code) remains registered for legacy
create defaults and event pump. All pane IDs are:

    herdr:<named-session>:<native-pane-id>

Operations must resolve the named session from the id (or an explicit
``runtime_session``) and open the matching Unix socket — never silently fall
back to another session.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

from core.config import socket_path_for_session, validate_herdr_session_name
from core.errors import InvalidRuntimeTargetError, ResourceNotFoundError
from events.bus import EventBus
from runtime.herdr_client import HerdrClient
from runtime.herdr_runtime import HerdrRuntime


def parse_herdr_resource_id(resource_id: str) -> tuple[str, str]:
    """Return (named_session, native_pane_id) from herdr:<session>:<native>."""
    value = str(resource_id or "").strip()
    parts = value.split(":", 2)
    if len(parts) < 3 or parts[0].lower() != "herdr" or not parts[1] or not parts[2]:
        raise InvalidRuntimeTargetError(
            "runtime-prefixed Herdr id required: herdr:<named-session>:<native-pane-id>"
        )
    session = parts[1].strip()
    native = parts[2].strip()
    if not session or not native or "\x00" in session or "\x00" in native:
        raise InvalidRuntimeTargetError("invalid Herdr resource id")
    if len(session) > 128 or len(native) > 512:
        raise InvalidRuntimeTargetError("Herdr resource id too long")
    try:
        session = validate_herdr_session_name(session)
    except ValueError as exc:
        raise InvalidRuntimeTargetError("invalid Herdr named session") from exc
    return session, native


class HerdrSessionPool:
    """Lazy HerdrRuntime clients keyed by named session."""

    def __init__(
        self,
        *,
        primary_session: str,
        schema_path: Path,
        allowed_protocols: tuple[int, ...],
        timeout_ms: int,
        max_inflight: int,
        event_bus: EventBus,
        allowed_root: Path,
        workspace_env: dict[str, str] | None = None,
        primary_runtime: HerdrRuntime | None = None,
        sessions_root: Path | None = None,
    ) -> None:
        self.primary_session = validate_herdr_session_name(
            str(primary_session or "remote-code").strip() or "remote-code"
        )
        self.schema_path = Path(schema_path).expanduser()
        self.allowed_protocols = allowed_protocols
        self.timeout_ms = timeout_ms
        self.max_inflight = max_inflight
        self.event_bus = event_bus
        self.allowed_root = Path(allowed_root).expanduser().resolve()
        self.workspace_env = dict(workspace_env or {})
        self.sessions_root = (
            Path(sessions_root).expanduser()
            if sessions_root is not None
            else Path("~/.config/herdr/sessions").expanduser()
        )
        self._lock = asyncio.Lock()
        self._runtimes: dict[str, HerdrRuntime] = {}
        self._owned_clients: set[str] = set()
        if primary_runtime is not None:
            self._runtimes[self.primary_session] = primary_runtime

    def socket_for(self, session_name: str) -> Path:
        return socket_path_for_session(session_name)

    def discover_socket_sessions(self) -> frozenset[str]:
        """Return named sessions with a local control socket.

        This is intentionally a filesystem-only discovery path.  It does not
        ping Herdr or request a snapshot, so the event supervisor can reconcile
        session creation/removal without recreating the expensive inventory
        polling path.
        """
        names: set[str] = set()
        for name in (self.primary_session, "default"):
            try:
                socket = self.socket_for(name)
                if socket.is_socket():
                    names.add(name)
            except OSError:
                continue

        try:
            children = tuple(self.sessions_root.iterdir()) if self.sessions_root.is_dir() else ()
        except OSError:
            children = ()
        for child in children:
            if not child.is_dir() or child.name.startswith("."):
                continue
            try:
                name = validate_herdr_session_name(child.name)
            except ValueError:
                continue
            try:
                socket = child / "herdr.sock"
                if socket.is_socket():
                    names.add(name)
            except OSError:
                continue
        return frozenset(names)

    async def get(self, session_name: str | None = None) -> HerdrRuntime:
        name = validate_herdr_session_name(
            str(session_name or self.primary_session).strip() or self.primary_session
        )
        async with self._lock:
            existing = self._runtimes.get(name)
            if existing is not None:
                return existing
            socket = self.socket_for(name)
            client = HerdrClient(
                socket,
                schema_path=self.schema_path,
                allowed_protocols=self.allowed_protocols,
                timeout_ms=self.timeout_ms,
                max_inflight=self.max_inflight,
            )
            runtime = HerdrRuntime(
                client,
                session_name=name,
                event_bus=self.event_bus,
                allowed_root=self.allowed_root,
                # PATH/ZDOTDIR apply to every named session. Restricting to the
                # primary session left "default" (interactive herdr) without a
                # stable agent PATH and bare `codex` died on stale fnm shims.
                workspace_env=self.workspace_env or None,
            )
            self._runtimes[name] = runtime
            self._owned_clients.add(name)
            return runtime

    async def resolve(self, resource_id: str) -> HerdrRuntime:
        session, _native = parse_herdr_resource_id(resource_id)
        return await self.get(session)

    async def discard(self, session_name: str) -> None:
        """Drop one lazily-owned runtime after its named session stops."""
        name = str(session_name or "").strip()
        if not name or name == self.primary_session:
            return
        async with self._lock:
            if name not in self._owned_clients:
                return
            self._owned_clients.discard(name)
            runtime = self._runtimes.pop(name, None)
        if runtime is not None:
            try:
                await runtime.client.close()
            except Exception:  # noqa: BLE001
                pass

    async def close(self) -> None:
        async with self._lock:
            owned = list(self._owned_clients)
            self._owned_clients.clear()
            for name in owned:
                runtime = self._runtimes.pop(name, None)
                if runtime is None:
                    continue
                try:
                    await runtime.client.close()
                except Exception:  # noqa: BLE001
                    pass


__all__ = ["HerdrSessionPool", "parse_herdr_resource_id"]
