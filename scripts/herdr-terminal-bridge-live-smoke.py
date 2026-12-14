#!/usr/bin/env python3
"""Exercise the production terminal bridge against a disposable Herdr workspace."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "file-server"))

from services.herdr_terminal_bridge import HerdrTerminalBridgeManager  # noqa: E402


HERDR_BIN = Path(
    os.environ.get(
        "HERDR_BINARY_PATH", str(Path("~/.local/bin/herdr").expanduser())
    )
)
HERDR_SESSION = os.environ.get("HERDR_SESSION", "remote-code")
HERDR_WORKSPACE_ZDOTDIR = Path(
    os.environ.get(
        "HERDR_WORKSPACE_ZDOTDIR",
        "~/.config/herdr/remote-code-zdotdir",
    )
).expanduser()
HERDR_SOCKET = Path(
    os.environ.get(
        "HERDR_SOCKET_PATH",
        f"~/.config/herdr/sessions/{HERDR_SESSION}/herdr.sock",
    )
).expanduser()


def herdr(*args: str) -> str:
    completed = subprocess.run(
        [str(HERDR_BIN), "--session", HERDR_SESSION, *args],
        check=True,
        capture_output=True,
        text=True,
        timeout=10,
    )
    return completed.stdout


async def wait_for_frame(session, *, timeout: float = 5.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            frame = await asyncio.wait_for(session.next_frame(), timeout=0.5)
        except TimeoutError:
            continue
        if frame is None:
            break
        if frame.get("type") == "terminal.frame":
            base64.b64decode(frame["bytes"], validate=True)
            return frame
    raise RuntimeError("terminal bridge frame was not observed")


def _visible_terminal_bytes(rendered: bytes) -> bytes:
    return re.sub(
        rb"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))",
        b"",
        rendered,
    ).replace(b"\x00", b"")


async def wait_for_marker(session, marker: bytes, *, timeout: float = 10.0) -> None:
    rendered = bytearray()
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            frame = await asyncio.wait_for(session.next_frame(), timeout=0.5)
        except TimeoutError:
            continue
        if frame is None:
            break
        if frame.get("type") != "terminal.frame":
            continue
        rendered.extend(base64.b64decode(frame["bytes"], validate=True))
        if len(rendered) > 4 * 1024 * 1024:
            del rendered[:-4 * 1024 * 1024]
        if marker in _visible_terminal_bytes(bytes(rendered)):
            return
    raise RuntimeError("terminal bridge marker was not observed")


async def main() -> None:
    if HERDR_SESSION != "remote-code":
        raise RuntimeError("live bridge smoke requires production named session remote-code")
    workspace_id = ""
    manager = HerdrTerminalBridgeManager(
        HERDR_BIN,
        session_name=HERDR_SESSION,
        socket_path=HERDR_SOCKET,
    )
    try:
        marker = f"HERDR_TERMINAL_BRIDGE_{os.getpid()}"
        created = json.loads(
            herdr(
                "workspace",
                "create",
                "--cwd",
                str(ROOT),
                "--label",
                f"remote-code-terminal-bridge-smoke-{os.getpid()}",
                "--env",
                f"ZDOTDIR={HERDR_WORKSPACE_ZDOTDIR}",
                "--no-focus",
            )
        )["result"]
        workspace_id = str(created["workspace"]["workspace_id"])
        native_pane_id = str(created["root_pane"]["pane_id"])
        pane_id = f"herdr:{HERDR_SESSION}:{native_pane_id}"

        controller = await manager.open(pane_id, cols=100, rows=30)
        await wait_for_frame(controller, timeout=10)
        observer = await manager.open(pane_id, cols=90, rows=28)
        if controller.mode != "control" or observer.mode != "observe":
            raise RuntimeError("terminal writer/observer policy failed")
        await wait_for_frame(observer, timeout=10)

        await controller.send({"type": "terminal.resize", "cols": 110, "rows": 32})
        await controller.send({
            "type": "terminal.input",
            "text": f"printf '{marker}\\n'\r",
        })
        await wait_for_marker(controller, marker.encode())

        takeover = await manager.open(pane_id, cols=100, rows=30, takeover=True)
        if takeover.mode != "control" or controller.mode != "observe":
            raise RuntimeError("terminal takeover policy failed")
        await wait_for_frame(takeover)
        await takeover.send({"type": "terminal.scroll", "direction": "up", "lines": 1})
        await takeover.close()
        await observer.close()
        await controller.close()
        print(
            "Herdr terminal bridge live PASS "
            f"session={HERDR_SESSION} writer=1 observer=1 takeover=explicit resize=ok scroll=ok input=ok"
        )
    finally:
        await manager.close_all()
        if workspace_id:
            try:
                herdr("workspace", "close", workspace_id)
            except (subprocess.SubprocessError, OSError):
                print("warning: disposable bridge workspace cleanup failed", file=sys.stderr)


if __name__ == "__main__":
    asyncio.run(main())
