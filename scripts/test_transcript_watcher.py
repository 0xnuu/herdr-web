#!/usr/bin/env python3
"""Native filesystem transcript event contract."""

from __future__ import annotations

import asyncio
import sys
import tempfile
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from events.bus import EventBus
from events.transcript_watcher import TranscriptTarget, TranscriptWatcher


class TranscriptWatcherTests(unittest.IsolatedAsyncioTestCase):
    async def test_modify_rename_truncate_rotate_emit_with_bounded_latency(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "session.jsonl"
            path.write_text("{}\n", encoding="utf-8")
            bus = EventBus(queue_size=32)
            watcher = TranscriptWatcher(bus, debounce_ms=100)
            watcher.set_targets([TranscriptTarget(path, "herdr", "remote-code", "herdr:remote-code:p1")])
            self.assertTrue(watcher.available)
            await watcher.start()
            try:
                async with bus.subscribe(("transcript.changed",)) as events:
                    started = time.monotonic()
                    path.write_text('{"type":"message"}\n', encoding="utf-8")
                    event = await asyncio.wait_for(events.__anext__(), 1.5)
                    self.assertEqual(event.resource_id, "herdr:remote-code:p1")
                    self.assertLess(time.monotonic() - started, 0.5)

                replacement = path.with_suffix(".next")
                replacement.write_text("{}\n", encoding="utf-8")
                async with bus.subscribe(("transcript.changed",)) as events:
                    replacement.replace(path)
                    event = await asyncio.wait_for(events.__anext__(), 1.5)
                    self.assertEqual(event.event_type, "transcript.changed")

                async with bus.subscribe(("transcript.changed",)) as events:
                    path.write_text("", encoding="utf-8")
                    event = await asyncio.wait_for(events.__anext__(), 1.5)
                    self.assertEqual(event.runtime, "herdr")
            finally:
                await watcher.stop()


if __name__ == "__main__":
    unittest.main(verbosity=2)
