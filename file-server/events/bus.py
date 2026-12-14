"""Bounded in-process fan-out bus; reconnects rebuild from Runtime snapshot."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator

from runtime.models import RuntimeEvent

from .models import RUNTIME_EVENT_TYPES


@dataclass(slots=True)
class _Subscriber:
    queue: asyncio.Queue[RuntimeEvent]
    event_types: frozenset[str]


class EventBus:
    def __init__(self, *, queue_size: int = 256) -> None:
        self.queue_size = max(16, int(queue_size))
        self._subscribers: set[int] = set()
        self._records: dict[int, _Subscriber] = {}
        self._next_id = 0
        self.publish_count = 0
        self.overflow_count = 0

    @property
    def subscriber_count(self) -> int:
        return len(self._subscribers)

    async def publish(self, event: RuntimeEvent) -> None:
        if event.event_type not in RUNTIME_EVENT_TYPES:
            raise ValueError(f"unsupported runtime event type: {event.event_type}")
        self.publish_count += 1
        for subscriber_id in tuple(self._subscribers):
            record = self._records.get(subscriber_id)
            if record is None or (record.event_types and event.event_type not in record.event_types):
                continue
            if record.queue.full():
                try:
                    record.queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
                self.overflow_count += 1
            record.queue.put_nowait(event)

    @asynccontextmanager
    async def subscribe(self, event_types=None) -> AsyncIterator[AsyncIterator[RuntimeEvent]]:
        selected = frozenset(str(value) for value in (event_types or ()))
        unknown = selected.difference(RUNTIME_EVENT_TYPES)
        if unknown:
            raise ValueError(f"unsupported runtime event types: {sorted(unknown)}")
        self._next_id += 1
        subscriber_id = self._next_id
        queue: asyncio.Queue[RuntimeEvent] = asyncio.Queue(maxsize=self.queue_size)
        self._records[subscriber_id] = _Subscriber(queue, selected)
        self._subscribers.add(subscriber_id)

        async def stream() -> AsyncIterator[RuntimeEvent]:
            while True:
                yield await queue.get()

        try:
            yield stream()
        finally:
            self._subscribers.discard(subscriber_id)
            self._records.pop(subscriber_id, None)


__all__ = ["EventBus"]
