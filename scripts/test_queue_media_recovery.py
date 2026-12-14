#!/usr/bin/env python3
"""Remount identity proofs and durable queue image ownership."""
import asyncio
import io
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'file-server'))
from services import queue_manual_fence as fence, herdr_queue
from services.terminal_image_paste import ImageInspection
from routers import prompt_artifacts as media
from storage.queue_store import QueueStore
from starlette.datastructures import UploadFile, Headers
from fastapi import HTTPException

class RemountTests(unittest.TestCase):
    def test_only_device_change_with_old_birthtime_same_inode_and_exact_session_recovers(self):
        old = dict(backend='codex', path='/same/session.jsonl', session_id='s', device=1, inode=3, offset=100)
        current = dict(old, device=2)
        stat = SimpleNamespace(st_dev=2, st_ino=3, st_size=200, st_birthtime=1)
        with patch.object(fence.sys, 'platform', 'darwin'), patch.object(fence, '_completion_cursor_for_scan', return_value=current), patch.object(fence.Path, 'stat', return_value=stat):
            fixed = fence.remounted_cursor(old, {}, '2026-10-01T00:00:00Z')
            self.assertEqual(fixed, dict(old, device=2))
            self.assertEqual(old['device'], 1)
            for name, bad in [('st_ino', 4), ('st_size', 90), ('st_birthtime', 9999999999), ('st_birthtime', 0)]:
                before = getattr(stat, name);setattr(stat, name, bad)
                self.assertIsNone(fence.remounted_cursor(old, {}, '2026-10-01T00:00:00Z'))
                setattr(stat, name, before)
            for key in ['backend','path','session_id']:
                before=current[key];current[key]='different'
                self.assertIsNone(fence.remounted_cursor(old, {}, '2026-10-01T00:00:00Z'))
                current[key]=before

class ImageTests(unittest.IsolatedAsyncioTestCase):
    async def test_images_stay_private_and_queue_references_prevent_deletion(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);store=QueueStore(root/'queue.db')
            with patch.object(media, 'ARTIFACT_ROOT', root/'artifacts'), patch.object(herdr_queue, '_store', store):
                with store.connection() as c: herdr_queue._init_db(c)
                # Native image inspection is tested separately; mock only this OS boundary.
                with patch('services.terminal_image_paste.SubprocessPasteboardHelper.inspect', return_value=ImageInspection(format='png', extension='png', mime='image/png', width=1, height=1)):
                    file=UploadFile(io.BytesIO(b'png fixture'),filename='test.png',headers=Headers({'content-type':'image/png'}))
                    result=await media.upload_image(file)
                path=Path(result['path'])
                self.assertTrue(path.is_file());self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertIn('/artifacts/images/',str(path))
                with store.connection() as c:
                    c.execute("INSERT INTO queues(id,pane_id,backend,status,created_at,updated_at) VALUES('q','p','codex','paused','now','now')")
                    c.execute("INSERT INTO queue_items(id,queue_id,position,raw_text,status,created_at,updated_at) VALUES('i','q',1,?,'waiting','now','now')",(str(path),))
                with self.assertRaises(HTTPException) as caught: media.discard_image(result['name'])
                self.assertEqual(caught.exception.status_code,409)
                self.assertTrue(path.exists())
                with store.connection() as c: c.execute("DELETE FROM queue_items WHERE id='i'")
                media.discard_image(result['name']);self.assertFalse(path.exists())
                with self.assertRaises(HTTPException): media.discard_image('../private.png')

if __name__ == '__main__': unittest.main(verbosity=2)
