#!/usr/bin/env python3
"""Create a read-only tmux drain inventory. This module never closes a pane."""

from __future__ import annotations

import argparse
import json
import subprocess
import time
from pathlib import Path


FORMAT = "|".join((
    "#{session_name}", "#{window_index}", "#{window_name}", "#{pane_id}",
    "#{pane_current_path}", "#{pane_current_command}", "#{pane_pid}",
    "#{pane_dead}", "#{window_activity}",
))
SHELLS = {"bash", "dash", "fish", "sh", "zsh"}
AGENTS = {"claude", "codex", "grok", "opencode", "pi"}


def classify(command: str, dead: bool, recent_activity: int | None, now: int) -> str:
    if dead:
        return "requires_manual_recovery"
    normalized = Path(command).name.lower().removesuffix(".exe")
    if normalized in AGENTS or normalized not in SHELLS:
        return "active"
    if recent_activity is not None and now - recent_activity >= 14 * 24 * 3600:
        return "eligible_for_manual_close"
    return "unknown"


def backend(command: str) -> str:
    normalized = Path(command).name.lower().removesuffix(".exe")
    return normalized if normalized in AGENTS else "shell" if normalized in SHELLS else "other"


def collect() -> dict:
    completed = subprocess.run(
        ["tmux", "list-panes", "-a", "-F", FORMAT],
        capture_output=True,
        text=True,
        check=False,
        timeout=5,
    )
    if completed.returncode != 0:
        raise RuntimeError("Network Error: tmux inventory unavailable")
    now = int(time.time())
    panes = []
    for raw in completed.stdout.splitlines():
        parts = raw.split("|", 8)
        if len(parts) != 9:
            continue
        session, window_index, window_name, pane_id, cwd, command, pane_pid, pane_dead, window_activity = parts
        activity = int(window_activity) if window_activity.isdigit() else None
        panes.append({
            "runtime": "tmux",
            "session": session,
            "window_index": window_index,
            "window_name": window_name,
            "pane_id": pane_id,
            "cwd": cwd,
            "backend": backend(command),
            "command": command,
            "pane_pid": int(pane_pid) if pane_pid.isdigit() else None,
            "recent_activity_epoch": activity,
            "task_ownership": window_name or "unknown",
            "classification": classify(command, pane_dead == "1", activity, now),
            "close_authorized": False,
        })
    counts: dict[str, int] = {}
    for pane in panes:
        key = pane["classification"]
        counts[key] = counts.get(key, 0) + 1
    return {
        "schema_version": 1,
        "generated_at_epoch": now,
        "read_only": True,
        "close_authorized": False,
        "panes": panes,
        "counts": counts,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    payload = json.dumps(collect(), ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(payload, encoding="utf-8")
        print(f"legacy inventory written: {args.output}")
    else:
        print(payload, end="")


if __name__ == "__main__":
    main()
