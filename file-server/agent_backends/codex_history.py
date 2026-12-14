"""Bounded native Codex paginated-history inheritance.

The backend supplies session lookup, metadata, file signatures and tail reads.
The mixin only assembles verified JSONL segments; HUD remains child-local.
"""
from __future__ import annotations
from functools import lru_cache
from pathlib import Path
import re


_TAIL_READ_CHUNK = 64 * 1024
_TAIL_READ_MAX_CHUNK = 4 * 1024 * 1024


class CodexHistory:
    def _read_tail_lines(self, path: Path, max_lines: int, end_offset: int | None = None) -> tuple[list[str], bool, int, int]:
        """Read at most the requested JSONL tail instead of decoding the whole rollout.

        One extra newline is collected so the first returned line always starts at
        a record boundary. A single exceptionally large JSONL record can still
        require more than one chunk, but an unrelated large prefix is never read.
        """
        wanted = max(1, int(max_lines or 1))
        blocks: list[bytes] = []
        newline_count = 0
        with path.open("rb") as handle:
            handle.seek(0, 2)
            file_size = handle.tell()
            if end_offset is not None:
                if end_offset > file_size:
                    raise ValueError("inherited history was truncated")
                file_size = end_offset
            position = file_size
            chunk_size = _TAIL_READ_CHUNK
            while position > 0 and newline_count <= wanted:
                read_size = min(chunk_size, position)
                position -= read_size
                handle.seek(position)
                block = handle.read(read_size)
                if not block:
                    break
                blocks.append(block)
                newline_count += block.count(b"\n")
                # Large tool/image records must not cause hundreds of small
                # backwards disk reads. Keep the cheap first read for short
                # tails, then grow with a bounded per-read allocation.
                chunk_size = min(chunk_size * 2, _TAIL_READ_MAX_CHUNK)

        raw = b"".join(reversed(blocks))
        text = raw.decode("utf-8", errors="replace")
        del raw
        lines = text.splitlines()
        del text
        scanned_full = position == 0 and len(lines) <= wanted
        if len(lines) > wanted:
            lines = lines[-wanted:]
        return lines, scanned_full, file_size - position, file_size

    @classmethod
    @lru_cache(maxsize=32)
    def _valid_history_prefix(cls, path: Path, signature: tuple, offset: int, ordinal: int) -> bool:
        remaining, count, last = offset, 0, b""
        with path.open("rb") as handle:
            while remaining:
                block = handle.read(min(65536, remaining))
                if not block:
                    return False
                remaining -= len(block)
                count += block.count(b"\n")
                last = block[-1:]
        return count == ordinal and (offset == 0 or last == b"\n") and cls._file_signature(path) == signature

    def _history_segments(self, path: Path, end: int | None = None, seen: tuple = ()) -> list:
        resolved = path.resolve()
        if resolved in seen or len(seen) >= 16:
            raise ValueError("cyclic or excessively deep inherited history")
        meta = self._session_metadata(resolved)
        if meta.get("history_mode") != "paginated":
            return [(resolved, end)]
        base = meta.get("history_base")
        if base is None and not meta.get("forked_from_id"):
            return [(resolved, end)]
        if not isinstance(base, dict):
            raise ValueError("missing inherited history boundary")
        parent_id = base.get("thread_id")
        offset, ordinal = base.get("end_byte_offset"), base.get("end_ordinal_exclusive")
        if (not isinstance(parent_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", parent_id)
                or type(offset) is not int or type(ordinal) is not int or offset < 0 or ordinal < 0):
            raise ValueError("invalid inherited history boundary")
        candidates = self._active_candidates(parent_id) + self._archived_candidates(parent_id)
        # Same-thread rewind revisions use <thread>_<revision>.jsonl. Resolve
        # inheritance by the declared byte/ordinal boundary, never by recency.
        candidates += list(self.sessions_root.glob(f"*/*/*/rollout-*-{parent_id}_*.jsonl"))
        parents = [p.resolve() for p in candidates if self._is_allowed_session_path(p)
                   and p.resolve() != resolved and p.resolve() not in seen
                   and self._session_metadata(p).get("id") == parent_id
                   and offset <= self._file_signature(p)[2]
                   and self._valid_history_prefix(p, self._file_signature(p), offset, ordinal)]
        if len(set(parents)) != 1:
            raise ValueError("inherited parent missing or ambiguous")
        parent = parents[0]
        signature = self._file_signature(parent)
        if offset > signature[2] or not self._valid_history_prefix(parent, signature, offset, ordinal):
            raise ValueError("inherited history boundary does not match parent")
        # An empty prefix inherits nothing, including no ancestor metadata.
        inherited = self._history_segments(parent, offset, (*seen, resolved)) if offset else []
        return inherited + [(resolved, end)]

    def _history_view(self, path: Path) -> tuple[list, str]:
        try:
            return self._history_segments(path), ""
        except (OSError, ValueError, RuntimeError):
            return [(path, None)], "回退分支的继承历史无法完整核验，请在原始终端查看；网页回退已禁用。"

    def _history_signature(self, segments: list) -> tuple:
        return tuple((str(path), end, self._file_signature(path)) for path, end in segments)

    def _history_lines(self, segments: list):
        for path, end in segments:
            with path.open("rb") as handle:
                while end is None or handle.tell() < end:
                    line = handle.readline(-1 if end is None else end - handle.tell())
                    if not line:
                        break
                    yield line.decode("utf-8", errors="replace")

    def _history_tail(self, segments: list, wanted: int) -> tuple[list[str], bool]:
        result: list[str] = []
        for index in range(len(segments) - 1, -1, -1):
            path, end = segments[index]
            lines, full, _, _ = self._read_tail_lines(path, wanted - len(result), end)
            result = lines + result
            if not full or len(result) >= wanted:
                return result, full and index == 0
        return result, True
