#!/usr/bin/env python3
"""Contract tests for Runtime-aware rename and close shortcuts."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from runtime.herdr_runtime import HerdrRuntime  # noqa: E402
from runtime.models import RuntimeHealth, RuntimePane, RuntimeSnapshot  # noqa: E402
from runtime.registry import RuntimeRegistry  # noqa: E402
from services.terminal import TerminalService  # noqa: E402


class FakeHerdrClient:
    generation = 1

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.schema = type("Schema", (), {"sha256": "test"})()

    async def ping(self):
        return {"version": "0.9.3", "protocol": 22}

    async def request(self, method: str, params: dict):
        self.calls.append((method, params))
        if method == "pane.get":
            return {"type": "pane_info", "pane": {
                "pane_id": params["pane_id"],
                "workspace_id": "w1",
                "tab_id": "w1:t3",
            }}
        if method == "tab.rename":
            return {"type": "tab_renamed", "tab_id": params["tab_id"], "label": params["label"]}
        if method == "workspace.rename":
            return {"type": "workspace_renamed", "workspace_id": params["workspace_id"], "label": params["label"]}
        raise AssertionError(method)


def make_runtime(client: FakeHerdrClient) -> HerdrRuntime:
    return HerdrRuntime(client, session_name="remote-code", allowed_root=Path.home())


async def test_native_rename_protocol() -> None:
    client = FakeHerdrClient()
    runtime = make_runtime(client)
    pane_id = "herdr:remote-code:w1:p1"
    pane_result = await runtime.rename_pane(pane_id, "快捷操作重构")
    workspace_result = await runtime.rename_workspace("w1", "Remote Code")
    assert pane_result == {"id": pane_id, "label": "快捷操作重构", "renamed": True}
    assert workspace_result == {"id": "w1", "label": "Remote Code", "renamed": True}
    assert client.calls == [
        ("pane.get", {"pane_id": "w1:p1"}),
        ("tab.rename", {"tab_id": "w1:t3", "label": "快捷操作重构"}),
        ("workspace.rename", {"workspace_id": "w1", "label": "Remote Code"}),
    ]


async def main() -> None:
    await test_native_rename_protocol()
    print("runtime shortcut contracts: PASS")


if __name__ == "__main__":
    asyncio.run(main())
