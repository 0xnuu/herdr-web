#!/usr/bin/env python3
"""Regression gates for the real Phase 1 ownership boundaries.

These checks intentionally reject compatibility shells: a small entry point is
not sufficient when production routes and backend behavior still live in a
renamed monolith.
"""

from __future__ import annotations

import ast
import importlib
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "file-server"
sys.path.insert(0, str(SERVER))


REQUIRED_ROUTERS = {
    "auth",
    "files",
    "logs",
    "proxy",
    "runtime",
    "agents",
    "assistant",
    "queue",
    "command",
    "usage",
    "system",
}


def source(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def route_decorator_count(path: Path) -> int:
    tree = ast.parse(source(path), filename=str(path))
    count = 0
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for decorator in node.decorator_list:
            call = decorator if isinstance(decorator, ast.Call) else None
            func = call.func if call else decorator
            if isinstance(func, ast.Attribute) and func.attr in {
                "get", "post", "put", "patch", "delete", "websocket"
            }:
                count += 1
    return count


class ArchitectureBoundaryTests(unittest.TestCase):
    def test_entrypoint_is_composition_not_module_alias(self):
        entry = source(SERVER / "main.py")
        application = source(SERVER / "application.py")
        self.assertNotIn("legacy_app", entry + application)
        self.assertNotIn("sys.modules[__name__]", entry)

    def test_renamed_monolith_is_not_part_of_production(self):
        legacy = SERVER / "legacy_app.py"
        self.assertFalse(legacy.exists(), "legacy_app.py must be retired, not renamed")
        for folder in ("routers", "services", "agent_backends", "storage", "core"):
            for path in (SERVER / folder).glob("*.py"):
                self.assertNotIn("legacy_app", source(path), str(path.relative_to(ROOT)))

    def test_required_routers_own_real_routes(self):
        router_dir = SERVER / "routers"
        names = {path.stem for path in router_dir.glob("*.py") if path.name != "__init__.py"}
        self.assertTrue(REQUIRED_ROUTERS.issubset(names), REQUIRED_ROUTERS - names)
        empty = []
        for name in sorted(REQUIRED_ROUTERS):
            path = router_dir / f"{name}.py"
            if route_decorator_count(path) == 0:
                empty.append(name)
        self.assertEqual(empty, [], f"router shells without owned routes: {empty}")

    def test_production_modules_stay_bounded(self):
        oversized = []
        for folder in ("routers", "services", "agent_backends", "storage", "core"):
            for path in (SERVER / folder).glob("*.py"):
                lines = len(source(path).splitlines())
                if lines > 1500:
                    oversized.append(f"{path.relative_to(ROOT)}:{lines}")
        self.assertEqual(oversized, [], "oversized ownership modules: " + ", ".join(oversized))

    def test_claude_and_codex_resolve_real_sessions(self):
        for module_name, class_name in (("claude", "ClaudeBackend"), ("codex", "CodexBackend")):
            module = importlib.import_module(f"agent_backends.{module_name}")
            method = getattr(getattr(module, class_name), "resolve_session")
            method_tree = ast.parse(source(Path(module.__file__)))
            matching = [
                node
                for node in ast.walk(method_tree)
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == method.__name__
            ]
            self.assertEqual(len(matching), 1)
            body = matching[0].body
            is_literal_shell = (
                len(body) == 1
                and isinstance(body[0], ast.Return)
                and isinstance(body[0].value, ast.Constant)
                and body[0].value.value is None
            )
            self.assertFalse(is_literal_shell, f"{class_name}.resolve_session is still a shell")

    def test_web_app_exposes_no_legacy_runtime_routes(self):
        main = importlib.import_module("main")
        paths = {route.path for route in main.app.routes if hasattr(route, "path")}
        forbidden = sorted(
            path for path in paths
            if path.startswith(("/term/tmux", "/term/claude", "/term/codex", "/term/grok", "/ttyd"))
        )
        self.assertEqual(forbidden, [], f"legacy runtime routes still exposed: {forbidden}")

    def test_retired_web_runtime_cannot_be_reenabled_from_source(self):
        retired = (
            "scripts/deploy-phase4.sh",
            "scripts/rollback-phase4.sh",
            "scripts/set-legacy-retirement-mode.sh",
            "terminal-web/legacy-ttyd-enabled.conf",
            "terminal-web/legacy-ttyd-retired.conf",
            "terminal-web/terminal-login.html",
            "terminal-web/terminal.html",
            "terminal-web/ttyd-reload",
            "terminal-web/ttyd-session.sh",
            "terminal-web/ttyd-tmux.conf",
            "terminal-web/ttyd-zdotdir",
        )
        existing = [path for path in retired if (ROOT / path).exists()]
        self.assertEqual(existing, [], f"retired Web Runtime source remains: {existing}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
