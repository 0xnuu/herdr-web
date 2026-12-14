"""Reconnectable Herdr event pump into the process EventBus."""

from __future__ import annotations

import asyncio
from contextlib import suppress

from events.bus import EventBus

from .errors import RuntimeUnavailableError
from .herdr_runtime import HerdrRuntime
from .models import RuntimeEvent


EVENTS_LOST_IMMEDIATE_RETRIES = 3
EVENTS_LOST_WINDOW_SECONDS = 30.0


class HerdrEventPump:
    def __init__(
        self,
        runtime: HerdrRuntime,
        event_bus: EventBus,
        *,
        reconnect_max_ms: int = 30_000,
    ) -> None:
        self.runtime = runtime
        self.mapper = runtime.mapper
        self.event_bus = event_bus
        self.reconnect_max = max(1.0, int(reconnect_max_ms) / 1000)
        self.task: asyncio.Task | None = None
        self.stop_event = asyncio.Event()
        self.snapshot: dict | None = None
        self._dynamic_subscription_resources: set[str] = set()

    def start(self) -> None:
        if self.task and not self.task.done():
            return
        self.stop_event.clear()
        self.task = asyncio.create_task(self.run(), name=f"herdr-events:{self.mapper.session_name}")

    async def stop(self) -> None:
        self.stop_event.set()
        if self.task:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task
        self.task = None

    async def _publish_state(self, event_type: str, message: str = "") -> None:
        await self.event_bus.publish(RuntimeEvent(
            event_type=event_type,
            runtime="herdr",
            runtime_session=self.mapper.session_name,
            resource_id=f"herdr:{self.mapper.session_name}:registry",
            revision=self.mapper._revision + 1,
            payload={"message": message} if message else {},
        ))

    async def run(self) -> None:
        delay = 1.0
        events_lost_at: list[float] = []
        while not self.stop_event.is_set():
            resubscribe = False
            try:
                async for event in self.runtime.subscribe():
                    if event.event_type == "runtime.connected":
                        self.snapshot = {"snapshot_required": True}
                    await self.event_bus.publish(event)
                    delay = 1.0
                    # Herdr status subscriptions are pane-scoped and fixed at
                    # handshake time. Reconnect immediately after a new pane or
                    # Agent is detected so subsequent status changes are not
                    # stranded behind the 15/30-second fallback poll.
                    if event.event_type in {"pane.closed", "agent.released"}:
                        self._dynamic_subscription_resources.discard(event.resource_id)
                    if (
                        event.event_type == "pane.updated"
                        and not str((event.payload or {}).get("agent") or "").strip()
                    ):
                        self._dynamic_subscription_resources.discard(event.resource_id)
                    if (
                        event.event_type in {"pane.created", "agent.detected"}
                        and event.resource_id not in self._dynamic_subscription_resources
                    ):
                        self._dynamic_subscription_resources.add(event.resource_id)
                        resubscribe = True
                        break
            except asyncio.CancelledError:
                raise
            except RuntimeUnavailableError as exc:
                self.snapshot = None
                # Herdr 0.9.2+ ends a lagging subscription with events_lost.
                # The connection itself is healthy, so take a fresh
                # subscribe-then-snapshot handshake at once instead of showing
                # a disconnect. Repeated losses within the window fall back
                # to normal backoff.
                if exc.code == "herdr_events_lost":
                    now = asyncio.get_running_loop().time()
                    events_lost_at = [at for at in events_lost_at if now - at < EVENTS_LOST_WINDOW_SECONDS]
                    if len(events_lost_at) < EVENTS_LOST_IMMEDIATE_RETRIES:
                        events_lost_at.append(now)
                        continue
                await self._publish_state("runtime.disconnected", f"Network Error: {exc.code}")
            except Exception:
                self.snapshot = None
                await self._publish_state("runtime.disconnected", "Network Error: Herdr event stream failed")
            if self.stop_event.is_set():
                break
            if resubscribe:
                continue
            try:
                await asyncio.wait_for(self.stop_event.wait(), timeout=delay)
            except asyncio.TimeoutError:
                pass
            delay = min(self.reconnect_max, delay * 2)


__all__ = ["HerdrEventPump"]
