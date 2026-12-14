"""Bounded JSONL readers shared by transcript and completion projections."""
import json
from pathlib import Path
from collections import OrderedDict
from threading import Lock

_TAIL_CACHE = OrderedDict()
_TAIL_LOCK = Lock()
_TAIL_CACHE_BUDGET = 32 * 1024 * 1024


def bounded_lines(path: Path, max_bytes: int = 16 * 1024 * 1024):
    """Cache a bounded tail by file identity, size and nanosecond modification.

    Returns (lines, truncated). Callers expose the truncated history boundary;
    they must not repeatedly advertise an unreachable older page.
    """
    stat = path.stat()
    key = (str(path), stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, max_bytes)
    with _TAIL_LOCK:
        cached = _TAIL_CACHE.get(key)
        if cached is not None:
            _TAIL_CACHE.move_to_end(key)
            return cached[0], cached[1]
    start = max(0, stat.st_size - max_bytes)
    with path.open("rb") as handle:
        handle.seek(start)
        raw = handle.read(max_bytes)
    if start:
        newline = raw.find(b"\n")
        raw = raw[newline + 1:] if newline >= 0 else b""
    lines = raw.decode("utf-8", errors="replace").splitlines()
    # Python strings/list overhead can exceed raw bytes substantially.
    weight = len(raw) * 4 + len(lines) * 64
    with _TAIL_LOCK:
        for old_key in list(_TAIL_CACHE):
            if old_key[0] == str(path):
                del _TAIL_CACHE[old_key]
        if weight <= _TAIL_CACHE_BUDGET:
            _TAIL_CACHE[key] = (lines, start > 0, weight)
        while len(_TAIL_CACHE) > 16 or sum(item[2] for item in _TAIL_CACHE.values()) > _TAIL_CACHE_BUDGET:
            _TAIL_CACHE.popitem(last=False)
    return lines, start > 0

_ACTIVITY_RECORD_END_OFFSET = "__remote_code_activity_end_offset"

def _align_jsonl_offset(path: Path, offset: int, size: int, max_bytes: int = 4 * 1024 * 1024) -> int:
    """Rewind a mid-record offset to the start of that JSONL line.

    Cursor CLI can replace the trailing ``turn_ended`` row in place when a new
    turn starts. A cursor captured at the old EOF then lands inside the next
    user record; scanning from that byte skips the prompt forever.
    """
    start = max(0, min(int(offset or 0), int(size)))
    if start <= 0:
        return 0
    back_scan = min(start, max_bytes)
    try:
        with path.open("rb") as handle:
            handle.seek(start - back_scan)
            prefix = handle.read(back_scan)
    except OSError:
        return start
    last_newline = prefix.rfind(b"\n")
    if last_newline < 0:
        return start - back_scan
    return start - back_scan + last_newline + 1


def _origin_offset(previous: dict) -> int:
    raw = previous.get("origin_offset")
    if raw in (None, ""):
        return max(0, int(previous.get("offset") or 0))
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return max(0, int(previous.get("offset") or 0))


def _read_jsonl_since(path: Path, offset: int, max_bytes: int = 4 * 1024 * 1024) -> tuple[list[dict], int, str]:
    """Read one bounded append chunk and preserve incomplete-line boundaries."""
    try:
        size = int(path.stat().st_size)
    except OSError:
        return [], max(0, int(offset or 0)), "source_unavailable"
    requested = max(0, int(offset or 0))
    if requested > size:
        return [], requested, "source_truncated"
    start = _align_jsonl_offset(path, requested, size, max_bytes)
    amount = min(max_bytes, size - start)
    if amount <= 0:
        return [], start, ""
    try:
        with path.open("rb") as handle:
            handle.seek(start)
            raw = handle.read(amount)
    except OSError:
        return [], start, "source_unavailable"
    last_newline = raw.rfind(b"\n")
    if last_newline < 0:
        # A single tool record can exceed the scan budget. Skip this fragment
        # rather than rereading it forever; JSON fragments never become events.
        if start + len(raw) < size or len(raw) >= max_bytes:
            return [], start + len(raw), "oversize_record_fragment"
        return [], start, ""
    complete = raw[: last_newline + 1]
    new_offset = start + last_newline + 1
    records: list[dict] = []
    for line in complete.decode("utf-8", errors="replace").splitlines():
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(record, dict):
            records.append(record)
    return records, new_offset, ""


def _read_jsonl_tail(
    path: Path,
    max_bytes: int = 16 * 1024 * 1024,
    *,
    include_offsets: bool = False,
) -> tuple[list[dict], bool, str]:
    """Read a bounded record-aligned tail for active-turn admission checks."""
    try:
        size = int(path.stat().st_size)
        start = max(0, size - max(1, int(max_bytes)))
        with path.open("rb") as handle:
            handle.seek(start)
            # The file may grow after stat(); keep the I/O cap absolute even
            # under concurrent Agent writes.
            raw = handle.read(max(1, int(max_bytes)))
    except OSError:
        return [], False, "source_unavailable"
    truncated = start > 0
    raw_start = start
    if truncated:
        first_newline = raw.find(b"\n")
        if first_newline < 0:
            return [], True, "oversize_record_fragment"
        raw_start += first_newline + 1
        raw = raw[first_newline + 1 :]
    records: list[dict] = []
    offset = raw_start
    for raw_line in raw.splitlines(keepends=True):
        end_offset = offset + len(raw_line)
        line = raw_line.rstrip(b"\r\n").decode("utf-8", errors="replace")
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            offset = end_offset
            continue
        if isinstance(record, dict):
            if include_offsets:
                record[_ACTIVITY_RECORD_END_OFFSET] = end_offset
            records.append(record)
        offset = end_offset
    return records, truncated, ""

