#!/usr/bin/env python3
"""Read-only Herdr adapter benchmark; no HTTP auth bypass or queue startup.

Measures the primary runtime snapshot and event-loop lag. This is an adapter
microbenchmark, not end-to-end browser/SSE or production-process CPU evidence.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import resource
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))


def summary(values):
    ordered = sorted(values)
    return {"count": len(ordered), "p50": ordered[math.ceil(len(ordered) * .5) - 1],
            "p95": ordered[math.ceil(len(ordered) * .95) - 1], "max": ordered[-1]}


async def measure(samples, concurrency):
    from application import create_app
    app = create_app()  # No lifespan: never starts the queue or event supervisor.
    terminal = app.state.terminal_service
    health = await terminal.health()
    if not health.get("runtimes") or not all(row.get("available") for row in health["runtimes"]):
        raise RuntimeError("Network Error: Herdr health unavailable")
    latencies, lag, sizes = [], [], []
    stop = asyncio.Event()
    async def heartbeat():
        while not stop.is_set():
            start = time.perf_counter()
            await asyncio.sleep(.02)
            lag.append(max(0, (time.perf_counter() - start - .02) * 1000))
    async def reader():
        for _ in range(samples):
            start = time.perf_counter()
            payload = await terminal.snapshot()
            if not all(row.get("health", {}).get("available") for row in payload["runtimes"]):
                raise RuntimeError("Network Error: snapshot unavailable")
            latencies.append((time.perf_counter() - start) * 1000)
            sizes.append(len(json.dumps(payload).encode()))
    task = asyncio.create_task(heartbeat())
    start_cpu = time.process_time()
    start = time.perf_counter()
    try:
        await asyncio.gather(*(reader() for _ in range(concurrency)))
    finally:
        stop.set()
        await task
        # Close owned clients without starting/stopping live Herdr resources.
        await app.state.herdr_session_pool.close()
        for runtime in app.state.runtime_registry.enabled():
            await runtime.client.close()
    return {"schema_version": 2, "generated_at": datetime.now(timezone.utc).isoformat(),
            "scope": "read-only primary Herdr adapter; bodies excluded", "concurrency": concurrency,
            "elapsed_seconds": time.perf_counter() - start,
            "benchmark_process_cpu_seconds": time.process_time() - start_cpu,
            "snapshot_ms": summary(latencies), "event_loop_lag_ms": summary(lag or [0]),
            "response_bytes": summary(sizes)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--endpoint-samples", type=int, default=20)
    parser.add_argument("--concurrency", type=int, default=1)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not 1 <= args.endpoint_samples <= 500 or not 1 <= args.concurrency <= 16:
        parser.error("samples must be 1..500 and concurrency 1..16")
    try:
        payload = asyncio.run(measure(args.endpoint_samples, args.concurrency))
    except Exception as exc:
        print(f"benchmark failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    encoded = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded)
    print(encoded, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
