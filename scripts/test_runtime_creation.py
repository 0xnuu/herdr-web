#!/usr/bin/env python3
"""Creation retries must never launch duplicate agents, including after restart."""
import asyncio
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "file-server"))
from services.runtime_creation import CreationConflict, CreationOperations


class CreationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "operations.sqlite3"
        self.operations = CreationOperations(self.path)

    async def asyncTearDown(self):
        self.tmp.cleanup()

    async def test_concurrent_retries_and_restart_reuse_one_result(self):
        count = 0
        async def create():
            nonlocal count
            count += 1
            await asyncio.sleep(0.02)
            return {"id": "herdr:qa:p1"}
        results = await asyncio.gather(*(
            self.operations.run("same-request", {"runtime": "herdr", "cwd": "/tmp"}, create)
            for _ in range(5)
        ))
        self.assertEqual(count, 1)
        self.assertTrue(all(result == results[0] for result in results))
        restarted = CreationOperations(self.path)
        self.assertEqual(await restarted.run("same-request", {"runtime": "herdr", "cwd": "/tmp"}, create), results[0])
        self.assertEqual(count, 1)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)

    async def test_disconnect_does_not_cancel_creation(self):
        entered, complete = asyncio.Event(), asyncio.Event()
        async def create():
            entered.set()
            await complete.wait()
            return {"id": "one-pane"}
        request = asyncio.create_task(self.operations.run("request", {}, create))
        await entered.wait()
        request.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await request
        complete.set()
        self.assertEqual(await self.operations.run("request", {}, create), {"id": "one-pane"})

    async def test_uncertain_write_and_changed_parameters_are_not_replayed(self):
        calls = 0
        async def uncertain():
            nonlocal calls
            calls += 1
            raise TimeoutError("response lost after launching the process")
        with self.assertRaises(TimeoutError):
            await self.operations.run("request", {"kind": "pane"}, uncertain)
        for operations in [self.operations, CreationOperations(self.path)]:
            with self.assertRaises(CreationConflict) as caught:
                await operations.run("request", {"kind": "pane"}, uncertain)
            self.assertEqual(caught.exception.code, "creation_unconfirmed")
        with self.assertRaises(CreationConflict) as caught:
            await self.operations.run("request", {"kind": "workspace"}, uncertain)
        self.assertEqual(caught.exception.code, "creation_request_mismatch")
        self.assertEqual(calls, 1)


if __name__ == "__main__":
    unittest.main()
