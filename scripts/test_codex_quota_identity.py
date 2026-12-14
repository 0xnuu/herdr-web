"""Quota identity is a local display fingerprint, never a token or auth check."""
import base64
import hashlib
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'file-server'))
from agent_backends.codex import codex_quota_account


class QuotaIdentityTests(unittest.TestCase):
    def test_local_account_matches_without_exposing_token_or_email(self):
        part = base64.urlsafe_b64encode(json.dumps({'email': 'Test@Example.com'}).encode()).decode().rstrip('=')
        with patch.object(Path, 'read_text', return_value=json.dumps({'auth_mode': 'chatgpt', 'tokens': {'id_token': 'x.' + part + '.x'}})):
            self.assertEqual(codex_quota_account(), hashlib.sha256(b'test@example.com').hexdigest())

    def test_missing_invalid_and_api_key_never_match_subscription(self):
        for value in ['{}', 'broken', '{"tokens":null}', '{"OPENAI_API_KEY":"test-placeholder"}', '{"tokens":{"id_token":"a.b.c"}}']:
            with patch.object(Path, 'read_text', return_value=value):
                self.assertEqual(codex_quota_account(), '')
        with patch.object(Path, 'read_text', side_effect=OSError):
            self.assertEqual(codex_quota_account(), '')


if __name__ == '__main__':
    unittest.main()
