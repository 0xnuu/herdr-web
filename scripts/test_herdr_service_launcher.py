#!/usr/bin/env python3
"""Handoff supervisor must never start over a live or uncertain server."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("launcher", Path(__file__).with_name("herdr-service-launcher.py"))
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class LauncherTests(unittest.TestCase):
    def test_waits_for_live_imported_server_before_exec(self):
        with patch.object(launcher.sys, "argv", ["launcher", "/opt/herdr", "remote-code"]), \
                patch.object(launcher, "server_running", side_effect=[True, True, False]) as status, \
                patch.object(launcher.time, "sleep") as sleep, \
                patch.object(launcher.os, "execv") as execute:
            launcher.main()
        self.assertEqual(status.call_count, 3)
        self.assertEqual(sleep.call_count, 2)
        execute.assert_called_once_with("/opt/herdr", ["/opt/herdr", "--session", "remote-code", "server"])

    def test_uncertain_status_never_starts(self):
        for result in [SimpleNamespace(returncode=1, stdout=""), SimpleNamespace(returncode=0, stdout='{}')]:
            with self.subTest(result=result), patch.object(launcher.subprocess, "run", return_value=result):
                with self.assertRaises(RuntimeError):
                    launcher.server_running("/opt/herdr", "remote-code")

    def test_only_native_boolean_false_allows_start(self):
        with patch.object(launcher.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout='{"running":false}')):
            self.assertFalse(launcher.server_running("/opt/herdr", "remote-code"))


if __name__ == "__main__":
    unittest.main()
