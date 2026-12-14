"""Screen-bind acceleration must invalidate on rollout or terminal changes."""
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "file-server"))
from agent_backends.codex_screen_binding import CodexScreenSessionBinder


class EvidenceCacheTests(unittest.TestCase):
    def test_unchanged_evidence_is_reused_but_changes_are_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / "rollout.jsonl"
            body = "a distinctive assistant sentence with enough content for matching. " * 5
            def write(text):
                path.write_text(json.dumps({"type": "response_item", "payload": {
                    "type": "message", "role": "assistant", "content": text}}) + "\n")
            write(body)
            calls = []
            def tail(p, count):
                calls.append(p)
                return p.read_text().splitlines()[-count:]
            binder = CodexScreenSessionBinder(sessions_root=root, archived_sessions_root=root,
                process_start_resolver=None, session_metadata=lambda p: {}, tail_lines=tail)
            first = binder._match_evidence(path, body)
            self.assertGreater(first[2], 0)
            reads = len(calls)
            self.assertEqual(binder._match_evidence(path, body), first)
            self.assertEqual(len(calls), reads, "unchanged evidence must not reparse JSONL")
            self.assertEqual(binder._match_evidence(path, "unrelated terminal output"), (0, 0, 0))
            write("a completely different response")
            self.assertEqual(binder._match_evidence(path, body), (0, 0, 0))
            self.assertGreater(len(calls), reads)
            path.unlink()
            self.assertEqual(binder._match_evidence(path, body), (0, 0, 0))


if __name__ == "__main__":
    unittest.main()
