#!/usr/bin/env python3
"""Native paginated forks inherit only the declared parent JSONL prefix."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'file-server'))
from agent_backends.codex import CodexBackend
from agent_backends.base import SessionRef


class InheritedHistoryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.folder = self.root / '2026/09/05'
        self.folder.mkdir(parents=True)
        self.backend = CodexBackend(sessions_root=self.root)
        self.parent = self.folder / 'rollout-test-parent.jsonl'
        self.child = self.folder / 'rollout-test-child.jsonl'
        rows = [{'type': 'session_meta', 'payload': {'id': 'parent', 'cwd': '/tmp', 'history_mode': 'paginated', 'history_base': None, 'forked_from_id': None}}]
        rows += [self.user('A'), self.user('B')]
        prefix = self.encode(rows)
        self.parent.write_bytes(prefix + self.encode([self.user('OLD C')]))
        self.meta = {'id': 'child', 'cwd': '/tmp', 'forked_from_id': 'parent',
                     'history_mode': 'paginated', 'history_base': {'thread_id': 'parent',
                     'end_ordinal_exclusive': len(rows), 'end_byte_offset': len(prefix)}}
        self.write_child()
        self.session = SessionRef('codex', 'child', str(self.folder), '/tmp', chat_history=str(self.child))

    def tearDown(self):
        self.tmp.cleanup()

    @staticmethod
    def user(text):
        return {'type': 'response_item', 'payload': {'type': 'message', 'role': 'user',
                'content': [{'type': 'input_text', 'text': text}],
                'internal_chat_message_metadata_passthrough': {'turn_id': text}}}

    @staticmethod
    def encode(rows):
        return ''.join(json.dumps(r) + '\n' for r in rows).encode()

    def write_child(self):
        self.child.write_bytes(self.encode([{'type': 'session_meta', 'payload': self.meta}, self.user('NEW C')]))

    def texts(self, result):
        return [m['text'] for m in result['messages'] if m['role'] == 'user']

    def test_large_records_use_bounded_adaptive_reads(self):
        # Long tool results used to cause hundreds of backward 64 KiB reads.
        rows = [(str(i) + ' 中文' * 3000).encode() for i in range(900)]
        raw = b'\n'.join(rows) + b'\n'
        path = self.root / 'large.jsonl'
        path.write_bytes(raw)
        original_open = Path.open
        reads = []

        class Reader:
            def __init__(self, handle):
                self.handle = handle
            def __enter__(self):
                return self
            def __exit__(self, *args):
                self.handle.close()
            def __getattr__(self, name):
                return getattr(self.handle, name)
            def read(self, size):
                reads.append(size)
                return self.handle.read(size)

        with patch.object(Path, 'open', lambda p, *a, **kw: Reader(original_open(p, *a, **kw))):
            lines, full, read_bytes, size = self.backend._read_tail_lines(path, 800)
        self.assertEqual(lines, [r.decode() for r in rows[-800:]])
        self.assertFalse(full)
        self.assertEqual(size, len(raw))
        self.assertLess(len(reads), 20)
        self.assertLessEqual(max(reads), 4 * 1024 * 1024)
        self.assertLessEqual(read_bytes, size)
        # An inherited prefix cannot leak newer parent records.
        end = sum(len(r) + 1 for r in rows[:850])
        lines, _, _, size = self.backend._read_tail_lines(path, 800, end)
        self.assertEqual(lines, [r.decode() for r in rows[50:850]])
        self.assertEqual(size, end)

    def test_transcript_and_rewind_share_exact_prefix(self):
        result = self.backend.read_transcript(self.session)
        self.assertEqual(self.texts(result), ['A', 'B', 'NEW C'])
        self.assertEqual(result['session_meta']['id'], 'child')
        points = self.backend.read_rewind_snapshot(self.session)['points']
        self.assertEqual([p['text'] for p in points], ['A', 'B', 'NEW C'])

    def test_later_parent_tasks_never_leak_and_pagination_crosses_boundary(self):
        with self.parent.open('ab') as f:
            f.write(self.encode([self.user('LATER D')]))
        self.assertEqual(self.texts(self.backend.read_transcript(self.session)), ['A', 'B', 'NEW C'])
        self.assertEqual(self.texts(self.backend.read_transcript(self.session, limit=1, before=1)), ['B'])

    def test_missing_parent_is_explicit_and_rewind_fails_closed(self):
        self.parent.unlink()
        result = self.backend.read_transcript(self.session)
        self.assertTrue(result.get('history_incomplete', False))
        self.assertEqual(self.texts(result), ['NEW C'])
        self.assertEqual(self.backend.read_rewind_snapshot(self.session)['points'], [])

    def test_invalid_boundaries_never_fall_back_to_all_parent_history(self):
        for field, value in [('end_byte_offset', 5), ('end_ordinal_exclusive', 1), ('end_byte_offset', True), ('end_byte_offset', 999999)]:
            with self.subTest(field=field, value=value):
                old = self.meta['history_base'][field]
                self.meta['history_base'][field] = value
                self.write_child()
                self.assertTrue(self.backend.read_transcript(self.session).get('history_incomplete', False))
                self.meta['history_base'][field] = old

    def test_paginated_root_without_parent_is_complete(self):
        session = SessionRef('codex', 'parent', str(self.folder), '/tmp', chat_history=str(self.parent))
        result = self.backend.read_transcript(session)
        self.assertFalse(result['history_incomplete'])
        self.assertEqual(self.texts(result), ['A', 'B', 'OLD C'])
        self.assertEqual(len(self.backend.read_rewind_snapshot(session)['points']), 3)

    def test_nested_boundary_excludes_parent_local_turns(self):
        prefix = self.child.read_bytes().splitlines(keepends=True)[0]
        meta = {'id': 'grandchild', 'history_mode': 'paginated', 'forked_from_id': 'child',
                'history_base': {'thread_id': 'child', 'end_ordinal_exclusive': 1, 'end_byte_offset': len(prefix)}}
        path = self.folder / 'rollout-test-grandchild.jsonl'
        path.write_bytes(self.encode([{'type': 'session_meta', 'payload': meta}, self.user('D')]))
        session = SessionRef('codex', 'grandchild', str(self.folder), '/tmp', chat_history=str(path))
        self.assertEqual(self.texts(self.backend.read_transcript(session)), ['A', 'B', 'D'])
        self.assertEqual([p['text'] for p in self.backend.read_rewind_snapshot(session)['points']], ['A', 'B', 'D'])

    def test_legacy_fork_with_inline_history_does_not_duplicate_parent(self):
        del self.meta['history_mode']
        del self.meta['history_base']
        self.write_child()
        self.assertEqual(self.texts(self.backend.read_transcript(self.session)), ['NEW C'])

    def test_same_thread_rewind_uses_open_revision_and_inherits_verified_prefix(self):
        from runtime.models import RuntimePane
        revision = self.folder / 'rollout-test-parent_revision.jsonl'
        self.meta.update(id='parent', forked_from_id=None)
        revision.write_bytes(self.encode([{'type': 'session_meta', 'payload': self.meta}]))
        backend = CodexBackend(sessions_root=self.root, process_rollout_resolver=lambda pid: [revision], process_start_resolver=lambda pid: 1)
        pane = RuntimePane(id='p1', runtime='herdr', runtime_session='test', native_pane_id='p1', workspace_id='w1', tab_id='t1', cwd='/tmp', command='codex', backend='codex', agent_session_kind='id', agent_session_value='parent', agent_process_id='123')
        session = backend.resolve_session(pane)
        self.assertEqual(session.chat_history, str(revision.resolve()))
        result = backend.read_transcript(session)
        self.assertFalse(result['history_incomplete'])
        self.assertEqual(self.texts(result), ['A', 'B'])
        self.assertEqual(result['session_meta']['history_base']['thread_id'], 'parent')
        original = SessionRef('codex', 'parent', str(self.folder), '/tmp', chat_history=str(self.parent))
        self.assertNotEqual(result['history_revision'], backend.read_transcript(original)['history_revision'])
        points = backend.read_rewind_snapshot(session)
        self.assertEqual([p['text'] for p in points['points']], ['A', 'B'])
        self.assertEqual(points['session_meta']['history_base']['thread_id'], 'parent')


if __name__ == '__main__':
    unittest.main()
