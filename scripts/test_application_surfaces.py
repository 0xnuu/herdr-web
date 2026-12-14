#!/usr/bin/env python3
"""Security, route ownership, and retired-surface gates for the Herdr-only app."""

from __future__ import annotations

import json
import os
import plistlib
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from application import create_app
from core.config import Settings, get_settings
from services.auth import PortalAuth
from storage.target_store import TargetStore


FORBIDDEN_ROUTE_PREFIXES = (
    "/term/claude",
    "/term/codex",
    "/term/grok",
    "/term/tmux",
    "/ttyd",
)


class ApplicationSurfaceTests(unittest.TestCase):
    def test_composed_app_has_required_modular_routes_and_no_inactive_runtime(self):
        previous = os.environ.get("HERDR_TERMINAL_BRIDGE_ENABLED")
        os.environ["HERDR_TERMINAL_BRIDGE_ENABLED"] = "1"
        get_settings.cache_clear()
        try:
            app = create_app()
        finally:
            if previous is None:
                os.environ.pop("HERDR_TERMINAL_BRIDGE_ENABLED", None)
            else:
                os.environ["HERDR_TERMINAL_BRIDGE_ENABLED"] = previous
            get_settings.cache_clear()
        paths = set(app.openapi()["paths"])
        required = {
            "/portal-auth/check",
            "/portal-auth/handoff",
            "/portal-auth/accept",
            "/ls",
            "/read",
            "/log",
            "/proxy",
            "/usage/{tool}",
            "/command/state",
            "/term/queue",
            "/term/assistant/status",
            "/term/runtime/snapshot",
            "/term/runtime/events",
            "/term/runtime/panes/{pane_id}/transcript",
        }
        self.assertTrue(required.issubset(paths), sorted(required - paths))
        self.assertFalse(any(path.startswith(FORBIDDEN_ROUTE_PREFIXES) for path in paths))
        bridge_source = (ROOT / "file-server/routers/terminal_bridge.py").read_text(encoding="utf-8")
        self.assertIn('@router.websocket("/{pane_id:path}")', bridge_source)
        self.assertEqual(app.state.runtime_mode, "herdr_only")
        self.assertEqual([runtime.runtime_id for runtime in app.state.runtime_registry.enabled()], ["herdr"])

    def test_environment_auth_bypass_is_inert(self):
        previous = os.environ.get("PORTAL_TRUSTED_AUTH_BYPASS")
        os.environ["PORTAL_TRUSTED_AUTH_BYPASS"] = "1"
        try:
            auth = PortalAuth()
            request = SimpleNamespace(headers={"host": "127.0.0.1"}, client=SimpleNamespace(host="127.0.0.1"))
            self.assertFalse(auth.trusted_bypass(request))
        finally:
            if previous is None:
                os.environ.pop("PORTAL_TRUSTED_AUTH_BYPASS", None)
            else:
                os.environ["PORTAL_TRUSTED_AUTH_BYPASS"] = previous

    def test_settings_reject_non_herdr_default_and_has_no_inactive_runtime_flags(self):
        with self.assertRaises(ValueError):
            Settings.from_environment({"TERMINAL_RUNTIME_ENABLED": "herdr", "TERMINAL_RUNTIME_DEFAULT": "other"})
        settings = Settings.from_environment({
            "TERMINAL_RUNTIME_ENABLED": "herdr",
            "TERMINAL_RUNTIME_DEFAULT": "herdr",
            "HERDR_SESSION": "remote-code",
        })
        self.assertEqual(settings.terminal_runtime_enabled, ("herdr",))
        self.assertEqual(settings.herdr_allowed_protocols, (22,))
        self.assertEqual(
            settings.herdr_schema_path.name,
            "v0.9.3-protocol-22.schema.json",
        )
        self.assertFalse(any("tmux" in field or "ttyd" in field for field in settings.__dataclass_fields__))
        with self.assertRaises(ValueError):
            Settings.from_environment({"TERMINAL_RUNTIME_ENABLED": "herdr,other", "TERMINAL_RUNTIME_DEFAULT": "herdr"})

    def test_production_health_ignores_interactive_herdr_socket_override(self):
        health = (ROOT / "scripts/herdr-production-health.sh").read_text(encoding="utf-8")
        self.assertIn("HERDR_PRODUCTION_SOCKET_PATH", health)
        self.assertNotIn(
            'HERDR_SOCKET_PATH="${HERDR_SOCKET_PATH:-',
            health,
        )
        self.assertIn('HERDR_SESSION" != "default"', health)

    def test_target_store_ignores_unprefixed_historical_values(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "target.json"
            path.write_text("%7\n", encoding="utf-8")
            store = TargetStore(path)
            self.assertIsNone(store.read())
            store.write({"pane_id": "herdr:remote-code:p1", "backend": "codex"})
            self.assertEqual(store.read()["runtime"], "herdr")


class ApplicationHttpTests(unittest.IsolatedAsyncioTestCase):
    async def test_public_health_but_private_runtime_requires_login(self):
        get_settings.cache_clear()
        app = create_app()
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            ping = await client.get("/ping")
            self.assertEqual(ping.status_code, 200)
            self.assertEqual(ping.json()["runtime"], "herdr")
            self.assertTrue(ping.json()["file_root"])
            runtime = await client.get("/term/runtime/snapshot")
            self.assertEqual(runtime.status_code, 401)


if __name__ == "__main__":
    get_settings.cache_clear()
    unittest.main(verbosity=2)
