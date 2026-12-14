"""Watch selected transcript files and their immediate session directories."""

from __future__ import annotations

import asyncio
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from runtime.models import RuntimeEvent

try:
    from watchdog.events import FileSystemEvent, FileSystemEventHandler
    if sys.platform == "darwin":
        # FSEvents can silently stop delivering on the host while its stream
        # remains alive. kqueue observes vnode changes directly and does not
        # depend on that stream; keep native event-driven delivery on macOS.
        from watchdog.observers.kqueue import KqueueObserver as Observer
    else:
        from watchdog.observers import Observer
except ImportError:  # explicit degraded state; never start a hidden polling fallback
    FileSystemEvent = object  # type: ignore[assignment,misc]
    FileSystemEventHandler = object  # type: ignore[assignment,misc]
    Observer = None  # type: ignore[assignment]


@dataclass(frozen=True, slots=True)
class TranscriptTarget:
    path: Path
    runtime: str
    runtime_session: str
    resource_id: str


class _Handler(FileSystemEventHandler):
    def __init__(self, callback: Callable[[str], None]) -> None:
        self._callback = callback

    def on_any_event(self, event: FileSystemEvent) -> None:
        if getattr(event, "is_directory", False):
            return
        self._callback(str(getattr(event, "dest_path", "") or getattr(event, "src_path", "")))


class TranscriptWatcher:
    def __init__(self, event_bus, *, debounce_ms: int = 150) -> None:
        self.event_bus = event_bus
        self.debounce_seconds = max(0.1, min(0.25, debounce_ms / 1000))
        self._targets: dict[Path, TranscriptTarget] = {}
        self._observer = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._pending: dict[Path, float] = {}
        self._lock = threading.Lock()
        self._revision = 0
        self.degraded_reason = ""

    @property
    def available(self) -> bool:
        return Observer is not None

    def set_targets(self, targets: list[TranscriptTarget]) -> None:
        self._targets = {target.path.expanduser().resolve(): target for target in targets}

    async def start(self) -> None:
        if self._observer is not None:
            return
        self._loop = asyncio.get_running_loop()
        if Observer is None:
            self.degraded_reason = "watchdog_not_installed"
            await self.event_bus.publish(RuntimeEvent(
                event_type="runtime.disconnected",
                runtime="system",
                runtime_session="transcript-watcher",
                resource_id="watchdog",
                revision=0,
                payload={"degraded": True, "reason": self.degraded_reason},
            ))
            return
        observer = Observer()
        handler = _Handler(self._schedule_path)
        directories = {path.parent for path in self._targets}
        for directory in sorted(directories):
            if directory.is_dir():
                observer.schedule(handler, str(directory), recursive=False)
        observer.start()
        self._observer = observer

    async def stop(self) -> None:
        observer = self._observer
        self._observer = None
        if observer is not None:
            observer.stop()
            await asyncio.to_thread(observer.join, 3)

    def _schedule_path(self, raw_path: str) -> None:
        if not raw_path or self._loop is None:
            return
        path = Path(raw_path).expanduser().resolve()
        now = time.monotonic()
        with self._lock:
            self._pending[path] = now
        self._loop.call_soon_threadsafe(
            lambda: asyncio.create_task(self._debounced_emit(path, now))
        )

    async def _debounced_emit(self, path: Path, generation: float) -> None:
        await asyncio.sleep(self.debounce_seconds)
        with self._lock:
            if self._pending.get(path) != generation:
                return
            self._pending.pop(path, None)
        target = self._targets.get(path)
        if target is None:
            candidates = [item for item in self._targets.values() if item.path.parent == path.parent]
            target = candidates[0] if candidates else None
        if target is None:
            return
        self._revision += 1
        await self.event_bus.publish(RuntimeEvent(
            event_type="transcript.changed",
            runtime=target.runtime,
            runtime_session=target.runtime_session,
            resource_id=target.resource_id,
            revision=self._revision,
            payload={"path_changed": True},
        ))


__all__ = ["TranscriptTarget", "TranscriptWatcher"]
