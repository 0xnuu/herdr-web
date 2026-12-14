"""Fail-closed process identity helpers for local Agent rollout files."""

from __future__ import annotations

import re
import subprocess
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path


_ROLLOUT_START_BEFORE_SECONDS = 5.0
_ROLLOUT_START_AFTER_SECONDS = 60.0
_ROLLOUT_START_RE = re.compile(
    r"^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-.+\.jsonl$"
)


def resolve_process_started_at(
    pid: int,
    resolver: Callable[[int], float | None] | None = None,
) -> float | None:
    """Return a local process birth timestamp without exposing its arguments."""
    if resolver is not None:
        try:
            value = resolver(pid)
            return float(value) if value is not None else None
        except (OSError, TypeError, ValueError):
            return None
    try:
        result = subprocess.run(
            ["/bin/ps", "-p", str(pid), "-o", "lstart="],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
            env={"LC_ALL": "C", "PATH": "/usr/bin:/bin"},
        )
    except (OSError, subprocess.SubprocessError):
        return None
    value = result.stdout.strip()
    if result.returncode != 0 or not value:
        return None
    try:
        return datetime.strptime(value, "%a %b %d %H:%M:%S %Y").timestamp()
    except ValueError:
        return None


def _rollout_started_at(path: Path) -> float | None:
    match = _ROLLOUT_START_RE.fullmatch(path.name)
    if not match:
        return None
    try:
        return datetime.strptime(match.group(1), "%Y-%m-%dT%H-%M-%S").timestamp()
    except ValueError:
        return None


def rollout_birth_candidates(
    sessions_root: Path,
    process_started_at: float | None,
) -> list[Path]:
    """Return rollout files created only inside one process birth window."""
    if process_started_at is None:
        return []
    started = datetime.fromtimestamp(process_started_at)
    candidates: list[Path] = []
    seen: set[Path] = set()
    for offset in (-1, 0, 1):
        day = (started + timedelta(days=offset)).date()
        directory = (
            sessions_root
            / f"{day.year:04d}"
            / f"{day.month:02d}"
            / f"{day.day:02d}"
        )
        try:
            rollouts = directory.glob("rollout-*.jsonl")
            for path in rollouts:
                rollout_started_at = _rollout_started_at(path)
                if rollout_started_at is None:
                    continue
                delta = rollout_started_at - process_started_at
                if not (
                    -_ROLLOUT_START_BEFORE_SECONDS
                    <= delta
                    <= _ROLLOUT_START_AFTER_SECONDS
                ):
                    continue
                try:
                    resolved = path.resolve()
                except OSError:
                    continue
                if resolved not in seen:
                    seen.add(resolved)
                    candidates.append(resolved)
        except OSError:
            continue
    return candidates
