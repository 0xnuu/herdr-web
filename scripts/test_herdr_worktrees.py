#!/usr/bin/env python3
"""Latency and freshness contracts for native Herdr worktree enrichment."""

from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from runtime.errors import RuntimeUnavailableError
from runtime.herdr_worktrees import HerdrWorktreeBranchCache


class ConcurrentRequester:
    def __init__(self) -> None:
        self.active = 0
        self.max_active = 0

    async def request(self, _method: str, params: dict) -> dict:
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        try:
            await asyncio.sleep(0.02)
            workspace_id = str(params.get("workspace_id") or "")
            return {
                "type": "worktree_list",
                "worktrees": [{
                    "branch": f"branch-{workspace_id}",
                    "path": f"/tmp/{workspace_id}",
                    "open_workspace_id": workspace_id,
                }],
            }
        finally:
            self.active -= 1


class FailingRequester:
    async def request(self, _method: str, _params: dict) -> dict:
        raise RuntimeUnavailableError("Network Error")


class HerdrWorktreeBranchCacheTests(unittest.IsolatedAsyncioTestCase):
    async def test_workspace_misses_are_queried_concurrently(self) -> None:
        cache = HerdrWorktreeBranchCache()
        requester = ConcurrentRequester()
        snapshot = {
            "workspaces": [
                {"workspace_id": f"w{index}", "cwd": f"/tmp/w{index}"}
                for index in range(4)
            ],
        }

        enriched = await cache.enrich(requester, snapshot)

        self.assertGreater(requester.max_active, 1)
        self.assertEqual(
            [item["branch"] for item in enriched["workspaces"]],
            [f"branch-w{index}" for index in range(4)],
        )

    async def test_refresh_failure_never_serves_a_stale_branch(self) -> None:
        cache = HerdrWorktreeBranchCache()
        snapshot = {"workspaces": [{"workspace_id": "w1", "cwd": "/tmp/w1"}]}
        first = await cache.enrich(ConcurrentRequester(), snapshot)
        self.assertEqual(first["workspaces"][0]["branch"], "branch-w1")

        cache.invalidate()
        refreshed = await cache.enrich(FailingRequester(), snapshot)

        self.assertNotIn("branch", refreshed["workspaces"][0])


if __name__ == "__main__":
    unittest.main()
