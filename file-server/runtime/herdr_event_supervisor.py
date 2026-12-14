"""Lifecycle supervisor for one Herdr event pump per named session."""

from __future__ import annotations

import asyncio
from contextlib import suppress
from typing import Callable

from events.bus import EventBus
from runtime.models import RuntimeEvent

from .herdr_events import HerdrEventPump
from .herdr_runtime import HerdrRuntime
from .herdr_session_pool import HerdrSessionPool


PumpFactory = Callable[..., HerdrEventPump]


class HerdrEventSupervisor:
    """Keep lightweight event streams aligned with local Herdr sockets.

    Reconciliation only scans session directories and socket paths.  Live
    snapshots remain part of each event-stream handshake and are never polled
    by this supervisor.
    """

    def __init__(
        self,
        session_pool: HerdrSessionPool,
        event_bus: EventBus,
        *,
        primary_pump: HerdrEventPump | None = None,
        reconnect_max_ms: int = 30_000,
        reconcile_interval: float = 5.0,
        pump_factory: PumpFactory = HerdrEventPump,
    ) -> None:
        self.session_pool = session_pool
        self.event_bus = event_bus
        self.primary_session = session_pool.primary_session
        self.reconnect_max_ms = max(1_000, int(reconnect_max_ms))
        self.reconcile_interval = max(1.0, float(reconcile_interval))
        self.pump_factory = pump_factory
        self._pumps: dict[str, HerdrEventPump] = {}
        if primary_pump is not None:
            self._pumps[self.primary_session] = primary_pump
        self._lock = asyncio.Lock()
        self._stop_event = asyncio.Event()
        self._task: asyncio.Task | None = None

    @property
    def session_names(self) -> frozenset[str]:
        return frozenset(self._pumps)

    def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._stop_event.clear()
        primary = self._pumps.get(self.primary_session)
        if primary is not None:
            primary.start()
        self._task = asyncio.create_task(self.run(), name="herdr-events:supervisor")

    async def stop(self) -> None:
        self._stop_event.set()
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
        async with self._lock:
            pumps = tuple(self._pumps.values())
            self._pumps.clear()
        if pumps:
            await asyncio.gather(*(pump.stop() for pump in pumps), return_exceptions=True)

    async def _publish_session_removed(self, session_name: str) -> None:
        resource_id = f"herdr:{session_name}:registry"
        await self.event_bus.publish(RuntimeEvent(
            event_type="runtime.disconnected",
            runtime="herdr",
            runtime_session=session_name,
            resource_id=resource_id,
            revision=0,
            payload={"reason": "session_socket_removed"},
        ))
        await self.event_bus.publish(RuntimeEvent(
            event_type="runtime.snapshot_invalidated",
            runtime="herdr",
            runtime_session=session_name,
            resource_id=resource_id,
            revision=0,
            payload={"reason": "session_socket_removed", "snapshot_required": True},
        ))

    async def reconcile_once(self) -> None:
        discovered = set(self.session_pool.discover_socket_sessions())
        # Preserve the production primary stream even while its socket is being
        # restarted. Its own bounded reconnect loop handles that transition.
        discovered.add(self.primary_session)

        async with self._lock:
            removed = sorted(set(self._pumps).difference(discovered))
            added = sorted(discovered.difference(self._pumps))

            for session_name in removed:
                pump = self._pumps.pop(session_name)
                await pump.stop()
                await self.session_pool.discard(session_name)
                await self._publish_session_removed(session_name)

            for session_name in added:
                runtime: HerdrRuntime = await self.session_pool.get(session_name)
                pump = self.pump_factory(
                    runtime,
                    self.event_bus,
                    reconnect_max_ms=self.reconnect_max_ms,
                )
                self._pumps[session_name] = pump
                pump.start()

    async def run(self) -> None:
        while not self._stop_event.is_set():
            try:
                await self.reconcile_once()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - next lightweight pass recovers
                pass
            try:
                await asyncio.wait_for(
                    self._stop_event.wait(),
                    timeout=self.reconcile_interval,
                )
            except asyncio.TimeoutError:
                pass


__all__ = ["HerdrEventSupervisor"]
