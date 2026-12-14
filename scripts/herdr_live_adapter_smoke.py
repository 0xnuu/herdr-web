#!/usr/bin/env python3
"""Read-only live smoke for the pinned Herdr adapter and event handshake."""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from runtime.herdr_client import HerdrClient
from runtime.herdr_runtime import HerdrRuntime


async def main() -> None:
    session = os.environ.get("HERDR_SESSION", "remote-code-canary")
    socket_path = Path(
        os.environ.get("HERDR_SOCKET_PATH", f"~/.config/herdr/sessions/{session}/herdr.sock")
    ).expanduser()
    schema_path = ROOT / "docs/vendor/herdr/v0.9.3-protocol-22.schema.json"
    client = HerdrClient(socket_path, schema_path=schema_path, allowed_protocols=(22,), timeout_ms=15000)
    runtime = HerdrRuntime(client, session_name=session, allowed_root=Path.home())
    try:
        health = await runtime.health()
        if not health.available or health.details.get("protocol") != 22:
            raise RuntimeError("Herdr health contract failed")
        snapshot = await runtime.snapshot()
        stream = runtime.subscribe()
        connected = await asyncio.wait_for(anext(stream), 3)
        invalidated = await asyncio.wait_for(anext(stream), 3)
        await stream.aclose()
        if [connected.event_type, invalidated.event_type] != [
            "runtime.connected", "runtime.snapshot_invalidated",
        ]:
            raise RuntimeError("Herdr event bootstrap order failed")
        print(
            f"Herdr live adapter PASS session={session} panes={len(snapshot.panes)} "
            f"protocol={health.details['protocol']} events=connected,snapshot"
        )
    finally:
        await client.close()


if __name__ == "__main__":
    asyncio.run(main())
