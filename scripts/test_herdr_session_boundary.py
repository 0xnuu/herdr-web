#!/usr/bin/env python3
"""Regression: web runtime must not bind to Herdr default via inherited shell env."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from core.config import (  # noqa: E402
    Settings,
    socket_path_for_session,
    validate_herdr_session_name,
)
from services.herdr_session_admin import _server_environment  # noqa: E402


class HerdrSessionBoundaryTests(unittest.TestCase):
    def test_default_session_name_is_remote_code(self) -> None:
        settings = Settings.from_environment(
            {
                "TERMINAL_RUNTIME_ENABLED": "herdr",
                "TERMINAL_RUNTIME_DEFAULT": "herdr",
            }
        )
        self.assertEqual(settings.herdr_session, "remote-code")
        self.assertEqual(
            settings.herdr_socket_path.expanduser(),
            socket_path_for_session("remote-code"),
        )

    def test_interactive_default_shell_env_cannot_hijack_socket(self) -> None:
        default_sock = Path("~/.config/herdr/herdr.sock").expanduser()
        settings = Settings.from_environment(
            {
                "TERMINAL_RUNTIME_ENABLED": "herdr",
                "TERMINAL_RUNTIME_DEFAULT": "herdr",
                "HERDR_SESSION": "remote-code",
                "HERDR_SOCKET_PATH": str(default_sock),
                "HERDR_PANE_ID": "w1:p3",
                "HERDR_TAB_ID": "w1:t3",
                "HERDR_WORKSPACE_ID": "w1",
                "HERDR_ENV": "1",
            }
        )
        self.assertEqual(settings.herdr_session, "remote-code")
        self.assertEqual(
            settings.herdr_socket_path.expanduser().resolve(),
            socket_path_for_session("remote-code").resolve(),
        )

    def test_default_named_session_forbidden_for_web(self) -> None:
        with self.assertRaises(ValueError):
            Settings.from_environment(
                {
                    "TERMINAL_RUNTIME_ENABLED": "herdr",
                    "HERDR_SESSION": "default",
                }
            )

    def test_noninteractive_default_socket_override_ignored(self) -> None:
        settings = Settings.from_environment(
            {
                "TERMINAL_RUNTIME_ENABLED": "herdr",
                "HERDR_SESSION": "remote-code",
                "HERDR_SOCKET_PATH": str(Path("~/.config/herdr/herdr.sock").expanduser()),
            }
        )
        self.assertEqual(
            settings.herdr_socket_path.expanduser().resolve(),
            socket_path_for_session("remote-code").resolve(),
        )

    def test_session_names_are_single_safe_path_components(self) -> None:
        self.assertEqual(validate_herdr_session_name("qa-1.prod"), "qa-1.prod")
        for invalid in (
            "..",
            "../../../../../tmp/herdr-review-target",
            "nested/session",
            ".hidden",
            "name with spaces",
            "a" * 64,
        ):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    socket_path_for_session(invalid)

    def test_environment_rejects_traversal_session(self) -> None:
        with self.assertRaises(ValueError):
            Settings.from_environment(
                {
                    "TERMINAL_RUNTIME_ENABLED": "herdr",
                    "HERDR_SESSION": "../../tmp/herdr-review-target",
                }
            )

    def test_detached_named_session_inherits_stable_agent_path(self) -> None:
        env = _server_environment()
        path = str(env.get("PATH") or "")
        self.assertTrue(path.startswith(str(Path.home() / "bin") + ":"))
        self.assertIn(str(Path.home() / ".local/bin"), path.split(":"))
        self.assertNotIn("fnm_multishells", path)


if __name__ == "__main__":
    unittest.main()
