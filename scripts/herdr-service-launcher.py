#!/usr/bin/env python3
"""Launchd entry: preserve a server imported by native live handoff.

Only starts when native status explicitly reports no running server. A live
server, including an older version, is never stopped or replaced here.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def server_running(binary: str, session: str) -> bool:
    result = subprocess.run(
        [binary, "--session", session, "status", "server", "--json"],
        capture_output=True, text=True, timeout=10, check=False,
    )
    if result.returncode != 0:
        raise RuntimeError("Herdr status failed; refusing duplicate startup")
    payload = json.loads(result.stdout)
    if not isinstance(payload.get("running"), bool):
        raise RuntimeError("Herdr status missing running flag")
    return payload["running"]


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: herdr-service-launcher.py ABSOLUTE_BINARY SESSION")
    binary, session = sys.argv[1:]
    if not Path(binary).is_absolute() or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", session):
        raise SystemExit("invalid service target")
    while server_running(binary, session):
        time.sleep(15)
    # Launchd supervises the server directly until its next native handoff.
    os.execv(binary, [binary, "--session", session, "server"])


if __name__ == "__main__":
    main()
