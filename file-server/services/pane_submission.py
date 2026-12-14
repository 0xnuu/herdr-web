"""Pane-scoped serialization for prompt/input writes."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import inspect
import re
import threading
import weakref
from collections.abc import Callable
from typing import Any

from core.errors import CapabilityUnavailableError


_GUARD = threading.Lock()
_CHOICE_KEYS = frozenset({
    "Up", "Down", "Left", "Right", "PageUp", "PageDown",
    "Home", "End", "Tab", "Escape", "Enter", "q",
    "C-w", "C-s", "C-q", "C-u", "C-e",
    "Space", "S-Tab", "C-c", "C-x", "u", "s",
    *[str(n) for n in range(1, 10)],
})
_ANSI_SGR_RE = re.compile(r"\x1b\[([0-9;:]*)m")
_LOOP_LOCKS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop,
    dict[str, asyncio.Lock],
] = weakref.WeakKeyDictionary()


def pane_submission_lock(pane_id: str) -> asyncio.Lock:
    """Return the submission mutex for this pane in the current event loop."""
    loop = asyncio.get_running_loop()
    key = str(pane_id or "")
    with _GUARD:
        locks = _LOOP_LOCKS.setdefault(loop, {})
        return locks.setdefault(key, asyncio.Lock())


def choice_screen_token(pane_id: str, text: Any) -> str:
    """Return a stable digest for the exact terminal screen used by a choice."""
    material = f"{str(pane_id or '')}\0{str(text or '')}"
    return hashlib.sha256(material.encode("utf-8", "replace")).hexdigest()


def _ansi_dim_projection(line: str) -> tuple[str, list[bool], bool]:
    """Project one ANSI line while retaining the SGR dim state per character."""
    plain: list[str] = []
    dim_states: list[bool] = []
    dim = False
    offset = 0
    for match in _ANSI_SGR_RE.finditer(str(line or "")):
        segment = line[offset:match.start()]
        plain.extend(segment)
        dim_states.extend([dim] * len(segment))
        raw_params = match.group(1).replace(":", ";")
        params = [int(value) for value in raw_params.split(";") if value.isdigit()]
        if not params:
            params = [0]
        index = 0
        while index < len(params):
            code = params[index]
            if code == 0:
                dim = False
            elif code == 2:
                dim = True
            elif code == 22:
                dim = False
            elif code in {38, 48, 58}:
                # Extended colours use the next numeric value as a mode.
                # In ``48;2;r;g;b`` that 2 means true-colour, not dim.
                color_mode = params[index + 1] if index + 1 < len(params) else None
                if color_mode == 2:
                    index += 4
                elif color_mode == 5:
                    index += 2
            index += 1
        offset = match.end()
    tail = line[offset:]
    plain.extend(tail)
    dim_states.extend([dim] * len(tail))
    return "".join(plain).rstrip("\r"), dim_states, dim


def codex_composer_without_particles(text: Any) -> str:
    """Ignore styled background dots only inside a complete painted composer.

    Codex paints single-dot Braille particles in otherwise blank cells. Require
    the exact reset/true-colour/background style run, both painted padding rows,
    and the model footer. Ordinary typed Braille and transcript text survive.
    """
    rows = str(text or "").splitlines()
    particle = re.compile(
        r"(\x1b\[0m\x1b\[38;2;\d+;\d+;\d+m"
        r"\x1b\[48;2;\d+;\d+;\d+m)[⠁⠂⠄⡀⠈⠐⠠⢀](?=\x1b\[0m)"
    )
    for i in range(len(rows) - 3, 0, -1):
        if not re.match(r"^\s*[»›]", _ANSI_SGR_RE.sub('', rows[i])):
            continue
        frame = [particle.sub(r"\1 ", row) for row in rows[i-1:i+2]]
        plain = [_ANSI_SGR_RE.sub('', row) for row in frame]
        backgrounds = [set(re.findall(r'48;2;\d+;\d+;\d+', row)) for row in frame]
        footer = _ANSI_SGR_RE.sub('', rows[i+2])
        if (not plain[0].strip() and not plain[2].strip()
                and set.intersection(*backgrounds)
                and re.match(r'^\s*[\w.-]+[^\n]* · ', footer)):
            rows[i-1:i+2] = frame
            break
    return '\n'.join(rows)


def codex_empty_composer_ansi(text: Any) -> bool:
    """Prove that the visible Codex composer contains a dim placeholder.

    Plain terminal text cannot distinguish a real placeholder from a user draft
    containing the same words. Codex renders its rotating placeholder text with
    SGR dim, while typed text uses the normal style. The wording is intentionally
    not allowlisted because Codex may add or localize placeholders between CLI
    releases. Unknown, mixed-style, empty or truncated screens fail closed.
    """
    lines = codex_composer_without_particles(text).splitlines()[-16:]
    for raw_line in reversed(lines):
        plain, dim_states, final_dim = _ansi_dim_projection(raw_line)
        marker_match = re.match(r"\s*[»›]", plain)
        if marker_match is None:
            continue
        marker_index = marker_match.end() - 1
        after_marker = plain[marker_index + 1:]
        prompt = after_marker.strip()
        if not prompt:
            return False
        prompt_start = (
            marker_index
            + 1
            + len(after_marker)
            - len(after_marker.lstrip())
        )
        prompt_end = prompt_start + len(prompt)
        return all(
            dim_states[index]
            for index in range(prompt_start, prompt_end)
            if 0 <= index < len(dim_states) and not plain[index].isspace()
        ) and prompt_end <= len(dim_states) and not final_dim
    return False


def codex_composer_draft_matches_ansi(text: Any, expected: Any) -> bool:
    """Prove that Codex's visible one-line composer holds ``expected``.

    Recovery after ``agent.prompt`` is allowed only when the retained native
    draft is exactly the text from that request.  ANSI style is part of the
    proof: placeholder text is dim, while a real draft remains non-dim even
    when a completion token uses a different foreground colour.  Multiline or
    wrapped drafts deliberately fail closed because their visual projection is
    not an unambiguous byte-for-byte receipt.
    """
    expected_text = str(expected or "").rstrip()
    if not expected_text or "\n" in expected_text or "\r" in expected_text:
        return False
    for raw_line in reversed(codex_composer_without_particles(text).splitlines()[-16:]):
        plain, dim_states, _final_dim = _ansi_dim_projection(raw_line)
        marker_match = re.match(r"\s*[»›]", plain)
        if marker_match is None:
            continue
        marker_index = marker_match.end() - 1
        after_marker = plain[marker_index + 1:]
        draft = after_marker.strip()
        if draft != expected_text:
            return False
        draft_start = (
            marker_index
            + 1
            + len(after_marker)
            - len(after_marker.lstrip())
        )
        draft_end = draft_start + len(draft)
        return any(
            not dim_states[index]
            for index in range(draft_start, draft_end)
            if 0 <= index < len(dim_states) and not plain[index].isspace()
        )
    return False


async def send_text_serialized(
    terminal: Any,
    pane_id: str,
    text: str,
    submit: bool,
    before_submit: Callable[[dict], None] | None = None,
) -> dict:
    async with pane_submission_lock(pane_id):
        if submit and before_submit is not None:
            before_submit(await terminal.pane(pane_id))
        return await terminal.send(pane_id, text, submit)


async def send_keys_serialized(
    terminal: Any,
    pane_id: str,
    keys: list[str],
    before_submit: Callable[[dict], None] | None = None,
) -> dict:
    async with pane_submission_lock(pane_id):
        submits = any(str(key or "").lower() in {"enter", "return"} for key in keys)
        if submits and before_submit is not None:
            before_submit(await terminal.pane(pane_id))
        return await terminal.keys(pane_id, keys)


async def send_choice_keys_serialized(
    terminal: Any,
    pane_id: str,
    keys: list[str] | None,
    *,
    expected_revision: int | None = None,
    expected_screen_token: str | None = None,
    before_submit: Callable[[dict], None] | None = None,
    before_choice_send: Callable[[], Any] | None = None,
    choice_text: str | None = None,
) -> dict:
    """Send navigation keys to an existing CLI choice without arming a task fence."""
    if str(pane_id).startswith("core:"):
        raise CapabilityUnavailableError("Core 的选择与回退请在实时终端操作")
    normalized = [str(key or "") for key in (keys or [])]
    if (
        (not normalized and before_choice_send is None and choice_text is None)
        or any(key not in _CHOICE_KEYS for key in normalized)
    ):
        raise CapabilityUnavailableError(
            "key is not allowlisted for CLI choice",
            code="invalid_cli_choice_key",
        )
    if choice_text is not None and (
        not choice_text or len(choice_text.encode("utf-8")) > 4096
        or any(ord(c) < 32 or ord(c) == 127 for c in choice_text)
        or normalized
    ):
        raise CapabilityUnavailableError("选择菜单文本须为不超过 4 KiB 的单行内容", code="invalid_choice_text")
    if expected_screen_token is None and before_choice_send is None:
        raise CapabilityUnavailableError(
            "缺少 CLI 画面校验，请刷新后重试",
            code="stale_cli_choice",
        )
    async with pane_submission_lock(pane_id):
        if expected_revision is not None or expected_screen_token is not None:
            screen = await terminal.read(pane_id, "visible", 80)
            if expected_revision is not None:
                live_revision = screen.get("revision")
                revision_matches = (
                    isinstance(live_revision, int)
                    and not isinstance(live_revision, bool)
                    and live_revision == expected_revision
                )
                if not revision_matches:
                    raise CapabilityUnavailableError(
                        "CLI 画面已变化，请刷新后重试",
                        code="stale_cli_choice",
                    )
            if expected_screen_token is not None and not hmac.compare_digest(
                choice_screen_token(pane_id, screen.get("text")),
                expected_screen_token,
            ):
                raise CapabilityUnavailableError(
                    "CLI 画面已变化，请刷新后重试",
                    code="stale_cli_choice",
                )
        # Run the strongest operation-specific proof last, immediately before
        # the key batch. For rewind this re-reads both transcript identity and
        # the ANSI composer style, closing the plain-text placeholder collision.
        if before_choice_send is not None:
            validation = before_choice_send()
            if inspect.isawaitable(validation):
                validation = await validation
            if validation is not None:
                normalized = [str(key or "") for key in validation]
                if not normalized or any(key not in _CHOICE_KEYS for key in normalized):
                    raise CapabilityUnavailableError(
                        "key is not allowlisted for CLI choice",
                        code="invalid_cli_choice_key",
                    )
        submits = any(str(key or "").lower() in {"enter", "return"} for key in normalized)
        submit_pane = (
            await terminal.pane(pane_id)
            if submits and before_submit is not None
            else None
        )
        if submits and before_submit is not None:
            before_submit(submit_pane)
        if choice_text is not None:
            # Fill only. The user reviews the refreshed native screen before
            # pressing Enter; never treat an answer field as a new agent task.
            return await terminal.send(pane_id, choice_text, False)
        return await terminal.keys(pane_id, normalized)


async def interrupt_serialized(terminal: Any, pane_id: str) -> dict:
    async with pane_submission_lock(pane_id):
        return await terminal.interrupt(pane_id)


__all__ = [
    "choice_screen_token",
    "codex_composer_draft_matches_ansi",
    "codex_empty_composer_ansi",
    "interrupt_serialized",
    "pane_submission_lock",
    "send_choice_keys_serialized",
    "send_keys_serialized",
    "send_text_serialized",
]
