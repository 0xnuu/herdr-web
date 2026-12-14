#!/usr/bin/env python3
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from services.grok_usage import (  # noqa: E402
    GrokUsageError,
    collect_grok_usage,
    format_grok_usage_output,
    load_grok_session,
    persist_grok_tokens,
    session_needs_refresh,
)


SAMPLE_BILLING = {
    "config": {
        "currentPeriod": {
            "type": "USAGE_PERIOD_TYPE_WEEKLY",
            "start": "2026-08-13T07:11:07.488788+00:00",
            "end": "2026-08-20T07:11:07.488788+00:00",
        },
        "creditUsagePercent": 12.0,
        "productUsage": [
            {"product": "GrokBuild", "usagePercent": 18.0},
            {"product": "GrokChat"},
        ],
        "billingPeriodEnd": "2026-08-20T07:11:07.488788+00:00",
    }
}


def write_auth(directory: Path, **overrides) -> Path:
    entry = {
        "key": "access-token",
        "refresh_token": "refresh-token",
        "expires_at": "2026-08-14T09:29:44.020911Z",
        "oidc_issuer": "https://auth.x.ai",
        "oidc_client_id": "client-id",
        "auth_mode": "oidc",
        "email": "user@example.com",
    }
    entry.update(overrides)
    path = directory / "auth.json"
    path.write_text(
        json.dumps({"https://auth.x.ai::client-id": entry}, indent=2) + "\n",
        encoding="utf-8",
    )
    path.chmod(0o600)
    return path


class GrokUsageTests(unittest.TestCase):
    def test_formats_only_the_unified_weekly_window(self):
        output = format_grok_usage_output(SAMPLE_BILLING, tz_name="Asia/Shanghai")
        self.assertIn("Grok Usage", output)
        self.assertIn("Current week", output)
        self.assertIn("12% used", output)
        self.assertIn("Resets Aug 20, 03:11PM (Asia/Shanghai)", output)
        self.assertNotIn("Grok Build", output)
        self.assertNotIn("18% used", output)
        self.assertNotIn("GrokChat", output)
        self.assertNotIn("access-token", output)
        self.assertNotIn("refresh-token", output)

    def test_collects_usage_without_network_when_session_is_fresh(self):
        with tempfile.TemporaryDirectory() as raw:
            auth_path = write_auth(Path(raw))
            fetched = []

            def billing_get(token: str):
                fetched.append(token)
                return SAMPLE_BILLING

            def refresher(_session):
                raise AssertionError("fresh session must not refresh")

            result = collect_grok_usage(
                auth_path=auth_path,
                now=datetime(2026, 8, 14, 3, 0, tzinfo=timezone.utc),
                billing_get=billing_get,
                refresher=refresher,
            )
            self.assertTrue(result["ok"])
            self.assertEqual(fetched, ["access-token"])
            self.assertIn("12% used", result["output"])
            self.assertEqual(result["error"], "")

    def test_refreshes_expired_session_before_billing(self):
        with tempfile.TemporaryDirectory() as raw:
            auth_path = write_auth(Path(raw), expires_at="2026-08-14T03:00:00.000000Z")
            refreshed = []

            def refresher(session):
                refreshed.append(session["token"])
                updated = dict(session)
                updated["token"] = "new-access-token"
                return updated

            result = collect_grok_usage(
                auth_path=auth_path,
                now=datetime(2026, 8, 14, 3, 10, tzinfo=timezone.utc),
                billing_get=lambda token: SAMPLE_BILLING if token == "new-access-token" else {},
                refresher=refresher,
            )
            self.assertTrue(result["ok"])
            self.assertEqual(refreshed, ["access-token"])
            self.assertIn("Current week", result["output"])

    def test_retries_billing_after_unauthorized(self):
        with tempfile.TemporaryDirectory() as raw:
            auth_path = write_auth(Path(raw))
            calls = []

            def billing_get(token: str):
                calls.append(token)
                if token == "access-token":
                    raise GrokUsageError("unauthorized")
                return SAMPLE_BILLING

            def refresher(session):
                updated = dict(session)
                updated["token"] = "new-access-token"
                return updated

            result = collect_grok_usage(
                auth_path=auth_path,
                now=datetime(2026, 8, 14, 3, 0, tzinfo=timezone.utc),
                billing_get=billing_get,
                refresher=refresher,
            )
            self.assertTrue(result["ok"])
            self.assertEqual(calls, ["access-token", "new-access-token"])

    def test_missing_login_does_not_leak_paths_as_success(self):
        result = collect_grok_usage(auth_path=Path("/tmp/missing-grok-auth.json"))
        self.assertFalse(result["ok"])
        self.assertEqual(result["output"], "")
        self.assertIn("grok login", result["error"])

    def test_persist_updates_only_token_fields(self):
        with tempfile.TemporaryDirectory() as raw:
            auth_path = write_auth(Path(raw), email="keep@example.com")
            session = load_grok_session(auth_path)
            persist_grok_tokens(
                session,
                access_token="rotated-access",
                refresh_token="rotated-refresh",
                expires_at=datetime(2026, 8, 14, 12, 0, tzinfo=timezone.utc),
                auth_path=auth_path,
            )
            saved = json.loads(auth_path.read_text(encoding="utf-8"))
            entry = saved["https://auth.x.ai::client-id"]
            self.assertEqual(entry["key"], "rotated-access")
            self.assertEqual(entry["refresh_token"], "rotated-refresh")
            self.assertEqual(entry["email"], "keep@example.com")
            self.assertEqual(entry["expires_at"], "2026-08-14T12:00:00.000000Z")
            self.assertEqual(auth_path.stat().st_mode & 0o777, 0o600)

    def test_session_needs_refresh_uses_skew(self):
        session = {"expires_at": "2026-08-14T03:04:00Z"}
        now = datetime(2026, 8, 14, 3, 0, tzinfo=timezone.utc)
        self.assertTrue(session_needs_refresh(session, now=now, skew_seconds=300))
        self.assertFalse(session_needs_refresh(session, now=now, skew_seconds=60))


if __name__ == "__main__":
    unittest.main(verbosity=2)
