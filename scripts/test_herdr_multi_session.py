#!/usr/bin/env python3
"""Multi named-session inventory + resource routing regressions."""

from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from core.errors import InvalidRuntimeTargetError  # noqa: E402
from runtime.herdr_session_pool import parse_herdr_resource_id  # noqa: E402
from services import herdr_inventory  # noqa: E402
from services.herdr_inventory import list_herdr_sessions  # noqa: E402


class HerdrMultiSessionTests(unittest.IsolatedAsyncioTestCase):
    def test_parse_resource_id(self) -> None:
        session, native = parse_herdr_resource_id("herdr:default:w1:p1")
        self.assertEqual(session, "default")
        self.assertEqual(native, "w1:p1")
        session, native = parse_herdr_resource_id("herdr:remote-code:w3:p2")
        self.assertEqual(session, "remote-code")
        self.assertEqual(native, "w3:p2")
        with self.assertRaises(InvalidRuntimeTargetError):
            parse_herdr_resource_id("w1:p1")
        with self.assertRaises(InvalidRuntimeTargetError):
            parse_herdr_resource_id("herdr:only-session")
        with self.assertRaises(InvalidRuntimeTargetError):
            parse_herdr_resource_id("herdr:../../../../../tmp/herdr-review-target:p1")

    async def test_inventory_lists_default_and_remote_code(self) -> None:
        rows = [
            {
                "name": "default",
                "is_default": True,
                "session_dir": "/tmp/herdr-default",
                "config_dir": "/tmp/herdr-default",
                "socket_path": "/tmp/herdr-default.sock",
                "session_json": "/tmp/herdr-default.json",
            },
            {
                "name": "remote-code",
                "is_default": False,
                "session_dir": "/tmp/herdr-remote-code",
                "config_dir": "/tmp/herdr-remote-code",
                "socket_path": "/tmp/herdr-remote-code.sock",
                "session_json": "/tmp/herdr-remote-code.json",
            },
        ]

        async def probe(name, *_args, **_kwargs):
            return {
                "running": True,
                "available": True,
                "connected": True,
                "focused_pane_id": f"herdr:{name}:w1:p1",
                "workspaces": [],
                "project_workspaces": [],
                "panes": [
                    {
                        "id": f"herdr:{name}:w1:p1",
                        "native_pane_id": "w1:p1",
                        "runtime_session": name,
                    }
                ],
                "agents": 1,
                "workspace_count": 1,
                "project_workspace_count": 1,
            }

        settings = SimpleNamespace(
            herdr_session="remote-code",
            herdr_schema_path=Path("/tmp/schema.json"),
            herdr_allowed_protocols=(22,),
        )
        with (
            patch.object(herdr_inventory, "_discover_session_dirs", return_value=rows),
            patch.object(herdr_inventory, "_probe_session", side_effect=probe),
            patch.object(herdr_inventory, "get_settings", return_value=settings),
        ):
            sessions = await list_herdr_sessions(include_snapshot=True)
        names = [row["name"] for row in sessions]
        self.assertIn("default", names)
        self.assertIn("remote-code", names)
        by_name = {row["name"]: row for row in sessions}
        self.assertTrue(by_name["remote-code"].get("primary") or by_name["remote-code"].get("web"))
        self.assertTrue(by_name["default"].get("is_default"))
        resource_ids: list[str] = []
        for row in sessions:
            pane_ids = {
                str(pane.get("id") or "")
                for pane in row.get("panes") or []
                if pane.get("id")
            }
            if row.get("running") and pane_ids:
                self.assertIn(row.get("focused_pane_id"), pane_ids)
            for pane in row.get("panes") or []:
                native = str(pane.get("native_pane_id") or "")
                pane_id = str(pane.get("id") or "")
                self.assertTrue(native)
                self.assertEqual(pane_id, f"herdr:{row['name']}:{native}")
                self.assertEqual(pane.get("runtime_session"), row["name"])
                resource_ids.append(pane_id)
        self.assertEqual(len(resource_ids), len(set(resource_ids)))

    async def test_inventory_probes_named_sessions_concurrently(self) -> None:
        rows = [
            {
                "name": name,
                "is_default": name == "default",
                "session_dir": f"/tmp/{name}",
                "config_dir": f"/tmp/{name}",
                "socket_path": f"/tmp/{name}.sock",
                "session_json": f"/tmp/{name}.json",
            }
            for name in ("default", "remote-code", "qa")
        ]
        all_started = asyncio.Event()
        started: list[str] = []

        async def probe(name, *_args, **_kwargs):
            started.append(name)
            if len(started) == len(rows):
                all_started.set()
            await asyncio.wait_for(all_started.wait(), timeout=0.2)
            return {
                "running": True,
                "available": True,
                "connected": True,
                "workspaces": [],
                "project_workspaces": [],
                "panes": [],
                "agents": 0,
                "workspace_count": 0,
                "project_workspace_count": 0,
            }

        settings = SimpleNamespace(
            herdr_session="remote-code",
            herdr_schema_path=Path("/tmp/schema.json"),
            herdr_allowed_protocols=(17,),
        )
        with (
            patch.object(herdr_inventory, "_discover_session_dirs", return_value=rows),
            patch.object(herdr_inventory, "_probe_session", side_effect=probe),
            patch.object(herdr_inventory, "get_settings", return_value=settings),
        ):
            result = await list_herdr_sessions(include_snapshot=True)

        self.assertCountEqual(started, ["default", "remote-code", "qa"])
        self.assertEqual(result[0]["name"], "remote-code")


if __name__ == "__main__":
    unittest.main()
