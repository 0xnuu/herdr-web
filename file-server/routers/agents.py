"""Runtime-prefixed transcript, HUD, command and attachment routes."""

from __future__ import annotations

import asyncio
import mimetypes
import os
import re
import secrets
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from agent_backends.registry import AgentBackendRegistry
from core.config import get_settings
from core.errors import CapabilityUnavailableError
from runtime.models import RuntimePane
from services.native_composer import native_composer_state
from services.terminal_notices import enrich_terminal_notice, prefetch_terminal_notice
from services.pane_submission import (
    pane_submission_lock,
    choice_screen_token,
    codex_empty_composer_ansi,
    send_choice_keys_serialized,
)
from services.queue_completion import read_session_activity
from services.terminal import TerminalService


MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024


async def _refine_cursor_hud(terminal, pane, backend, payload: dict) -> dict:
    """Fill an Auto Cursor HUD from the live TUI footer when store.db is empty."""
    if str(getattr(backend, "backend_id", "") or "").lower() != "cursor":
        return payload
    refine = getattr(backend, "refine_hud_from_screen", None)
    if not callable(refine):
        return payload
    alias = str((payload or {}).get("model_alias") or "").strip().lower()
    model = str((payload or {}).get("model") or "").strip().lower()
    if alias not in {"", "auto"} and model not in {"", "auto", "default"}:
        return payload
    try:
        screen = await terminal.read(pane.id, "visible", 40)
    except Exception:  # noqa: BLE001 - HUD stays on the file-backed label
        return payload
    return refine(payload, str((screen or {}).get("text") or ""))


class HerdrSessionCreateRequest(BaseModel):
    """Create a Herdr named session (module-level for OpenAPI / pydantic rebuild)."""

    name: str = Field(min_length=1, max_length=63)


class HerdrSessionRenameRequest(BaseModel):
    """Rename a Herdr named session."""

    name: str = Field(min_length=1, max_length=63)


class CodexRewindRequest(BaseModel):
    """Select one canonical Codex prompt and execute its native rewind."""

    selected_rewind_receipt: str = Field(min_length=64, max_length=64)
    expected_session_id: str = Field(min_length=1, max_length=512)
    expected_session_meta_id: str = Field(min_length=1, max_length=512)
    expected_forked_from_session: str = Field(default="", max_length=512)
    expected_user_turn_cursor: str = Field(min_length=1, max_length=512)


class NativeRewindRequest(BaseModel):
    expected_session_id: str = Field(min_length=1, max_length=512)
    expected_backend: str = Field(pattern=r"^(grok|kimi|opencode|agy)$")
    expected_revision: int = Field(ge=0)
    expected_screen_token: str = Field(pattern=r"^[0-9a-f]{64}$")


def runtime_pane(value: dict) -> RuntimePane:
    fields = RuntimePane.__dataclass_fields__
    payload = {name: value.get(name, field.default) for name, field in fields.items()}
    payload["capabilities"] = tuple(payload.get("capabilities") or ())
    return RuntimePane(**payload)


def authoritative_transcript_state(
    pane: RuntimePane,
    backend,
    transcript_state: dict | None,
) -> dict:
    """Merge transcript evidence with the live Herdr pane status.

    ``resolve()`` has already refreshed the pane through ``pane.get`` for this
    request.  Carry that status in the frequently-polled transcript response so
    the browser can replace a stale full-inventory snapshot as soon as a turn
    finishes (or starts).
    """
    state = dict(transcript_state or {})
    runtime = str(pane.status or "unknown").strip().lower()
    allowed = {"idle", "working", "blocked", "done", "unknown", "unavailable"}
    if runtime in allowed and runtime not in {"unknown", "unavailable"}:
        effective = runtime
    else:
        effective = str(backend.normalize_status(pane.status, state) or "unknown").strip().lower()
        if effective not in allowed:
            effective = "unknown"
    if state.get("error") and runtime in {"idle", "done", "unknown", "unavailable"}:
        effective = "blocked"
    elif runtime == "working":
        state.pop("error", None)
    state.update({
        "runtime_status": effective,
        "runtime_revision": pane.revision,
        "runtime_updated_at": pane.updated_at,
        "status_source": pane.status_source,
        "status": effective,
        "ui_status": effective,
        "busy": effective == "working" or (effective == "blocked" and not state.get("error")),
    })
    return state


def read_activity_payload(pane: RuntimePane, backend, session) -> dict:
    """Read the smallest transcript projection that can determine activity.

    Herdr may report ``unknown`` for an otherwise healthy Codex pane. Backend
    transcript tails carry the missing working/idle boundary, so status lights
    poll this bounded projection instead of guessing from elapsed time.
    """
    runtime = str(pane.status or "unknown").strip().lower()
    if backend is None:
        effective = runtime if runtime in {"working", "blocked"} else "idle"
        return {
            "backend": "terminal",
            "session": None,
            "state": {
                "status": effective,
                "ui_status": effective,
                "runtime_status": pane.status,
                "busy": effective in {"working", "blocked"},
                "mode": "terminal",
                "evidence": (
                    "runtime_active_backend_unresolved"
                    if effective in {"working", "blocked"}
                    else "terminal_settled"
                ),
            },
        }
    backend_id = str(getattr(backend, "backend_id", None) or pane.backend or "unknown")
    if session is None:
        # A newly-started CLI can be identified before its durable session path
        # exists. Never turn that temporary gap into a false Terminal/idle
        # completion. Only forward an unambiguous live runtime state.
        effective = runtime if runtime in {"working", "blocked", "done"} else "unknown"
        return {
            "backend": backend_id,
            "session": None,
            "cursor": None,
            "state": {
                "status": effective,
                "ui_status": effective,
                "runtime_status": runtime,
                "busy": effective in {"working", "blocked"},
                "mode": "agent",
                "evidence": "session_pending",
            },
        }
    activity = read_session_activity(backend_id, session)
    durable = str(activity.get("status") or "unknown").strip().lower()
    if durable not in {"idle", "working", "blocked", "done", "unknown"}:
        durable = "unknown"
    effective = durable
    status_source = "activity_tail"
    evidence = str(activity.get("evidence") or "")
    runtime_active = runtime in {"working", "blocked"}
    durable_active = durable in {"working", "blocked"}
    durable_settled = durable in {"idle", "done"}

    if runtime_active:
        if runtime == "working" and activity.get("error"):
            effective = "working"
            status_source = "runtime_freshness"
            evidence = "runtime_retry_after_failure"
        elif durable_active:
            # A blocking prompt is more specific than generic transcript work.
            effective = "blocked" if runtime == "blocked" else durable
            evidence = evidence or "durable_active"
        else:
            # A fresh ``pane.get`` working/blocked state is the only direct
            # proof that the CLI is still executing. A settled transcript row
            # may belong to the previous turn or precede an automatic
            # continuation, so it must never turn a live runtime blue merely
            # because time elapsed. Settled status is accepted after Herdr
            # itself reports idle/done below.
            effective = runtime
            status_source = "runtime_freshness"
            if durable_settled:
                evidence = f"runtime_fence:{evidence or 'older_durable_settled'}"
            else:
                evidence = f"runtime_active:{evidence or 'durable_unknown'}"
    else:
        if durable == "unknown" and runtime in {"idle", "done"}:
            effective = runtime
            status_source = pane.status_source or "runtime"
            evidence = evidence or "runtime_settled"

    state = {
        "status": effective,
        "ui_status": effective,
        "runtime_status": runtime,
        "durable_status": durable,
        "error": activity.get("error") if runtime != "working" else None,
        "runtime_revision": pane.revision,
        "runtime_updated_at": pane.updated_at,
        "status_source": status_source,
        "busy": effective == "working" or (effective == "blocked" and not activity.get("error")),
        "mode": "agent",
        "evidence": evidence,
        "durable_event": activity.get("event") or "",
        "durable_event_at": activity.get("event_at"),
        "durable_event_cursor": activity.get("event_cursor") or "",
        "bounded_bytes": int(activity.get("bounded_bytes") or 0),
    }
    return {
        "backend": backend_id,
        "session": session.session_id,
        "cursor": activity.get("cursor"),
        "state": state,
    }


def pending_agent_transcript_payload(pane: RuntimePane, backend) -> dict:
    """Keep a recognized Agent structured while its durable session resolves."""
    activity = read_activity_payload(pane, backend, None)
    return {
        "backend": activity["backend"],
        "session": None,
        "messages": [],
        "cursor": None,
        "has_more_before": False,
        "before": 0,
        "source": "session_pending",
        "state": activity["state"],
    }


def build_agents_router(terminal: TerminalService, backends: AgentBackendRegistry) -> APIRouter:
    router = APIRouter(prefix="/term/runtime", tags=["agents"])
    attachment_root = get_settings().file_root / "Screenshot"

    _SHELL_BACKENDS = frozenset({"", "unknown", "none", "null", "shell", "zsh", "bash", "sh", "fish", "terminal"})

    def _set_backend(pane: RuntimePane, backend_id: str) -> None:
        try:
            pane.backend = backend_id  # type: ignore[misc]
        except Exception:  # noqa: BLE001
            pass

    def resolve_backend(pane: RuntimePane):
        """Resolve backend/session for an already-fetched runtime pane."""
        backend_id = str(pane.backend or "").strip().lower()

        # An explicit terminal backend means Herdr no longer sees a live Agent.
        # Do not re-detect from a stale tab label/command after the CLI exits.
        if backend_id == "terminal":
            _set_backend(pane, "terminal")
            return None, None

        # Unknown runtimes may still expose a real command without a backend.
        if backend_id in _SHELL_BACKENDS:
            best = None
            best_score = 0.0
            for candidate in backends.all():
                try:
                    score = float(candidate.detect(pane) or 0.0)
                except Exception:  # noqa: BLE001
                    score = 0.0
                if score > best_score:
                    best_score = score
                    best = candidate
            if best is not None and best_score >= 1.0:
                _set_backend(pane, best.backend_id)
                return best, best.resolve_session(pane)
            _set_backend(pane, "terminal")
            return None, None

        try:
            backend = backends.get(backend_id)
        except KeyError:
            # Last-chance detect from command/label
            best = None
            best_score = 0.0
            for candidate in backends.all():
                try:
                    score = float(candidate.detect(pane) or 0.0)
                except Exception:  # noqa: BLE001
                    score = 0.0
                if score > best_score:
                    best_score = score
                    best = candidate
            if best is None or best_score < 1.0:
                # Plain shell without a known CLI → terminal mode (not 409)
                _set_backend(pane, "terminal")
                return None, None
            backend = best
            _set_backend(pane, backend.backend_id)
        return backend, backend.resolve_session(pane)

    async def resolve(pane_id: str):
        """Resolve agent backend, or fall back to live terminal mode.

        Plain shell panes (no Claude/Codex/Grok) return ``backend=None`` and
        ``session=None`` so transcript/hud use Herdr ``pane.read`` live output
        instead of 409 "Agent backend is not identified".
        """
        pane = runtime_pane(await terminal.pane(pane_id))
        backend, session = await asyncio.to_thread(resolve_backend, pane)
        return pane, backend, session

    async def reconcile_codex_session(pane: RuntimePane, backend, session):
        """Use pane-scoped visible output to reject a stale Herdr resume ID."""
        if (
            backend is None
            or str(getattr(backend, "backend_id", "")).lower() != "codex"
            or not pane.agent_process_id
            or not hasattr(backend, "resolve_session_from_screen")
        ):
            return session
        content = await terminal.read(pane.id, "recent_unwrapped", 200)
        screen_text = str(content.get("text") or "")
        return await asyncio.to_thread(
            backend.resolve_session_from_screen,
            pane,
            screen_text,
        )

    @router.get("/herdr-sessions")
    async def herdr_sessions(include_snapshot: bool = Query(default=True)):
        from services.herdr_inventory import list_herdr_sessions

        sessions = await list_herdr_sessions(include_snapshot=include_snapshot)
        for runtime in terminal.registry.enabled():
            if runtime.runtime_id == "core":
                sessions.append(await runtime.inventory())
        settings = get_settings()
        return {
            "primary": settings.herdr_session,
            "sessions": sessions,
        }

    def require_legacy_session(name: str):
        if name.strip() == "core" and any(r.runtime_id == "core" for r in terminal.registry.enabled()):
            raise HTTPException(status_code=409, detail={
                "code": "reserved_session", "message": "Core 请通过工作区管理；不能作为旧 Herdr Session 停止、删除或改名",
            })

    @router.post("/herdr-sessions")
    async def herdr_session_create(payload: HerdrSessionCreateRequest):
        from services.herdr_session_admin import HerdrSessionAdminError, create_session

        require_legacy_session(payload.name)
        try:
            return await create_session(payload.name)
        except HerdrSessionAdminError as exc:
            status = 409 if exc.code in {"reserved_session", "already_exists", "primary_session"} else 400
            if exc.code in {"start_failed", "timeout"}:
                status = 503
            raise HTTPException(status_code=status, detail={"code": exc.code, "message": str(exc)}) from exc

    @router.post("/herdr-sessions/{name}/stop")
    async def herdr_session_stop(name: str):
        from services.herdr_session_admin import HerdrSessionAdminError, stop_session

        require_legacy_session(name)
        try:
            return await stop_session(name)
        except HerdrSessionAdminError as exc:
            raise HTTPException(
                status_code=409 if exc.code == "reserved_session" else 400,
                detail={"code": exc.code, "message": str(exc)},
            ) from exc

    @router.delete("/herdr-sessions/{name}")
    async def herdr_session_delete(name: str):
        from services.herdr_session_admin import HerdrSessionAdminError, delete_session

        require_legacy_session(name)
        try:
            return await delete_session(name)
        except HerdrSessionAdminError as exc:
            status = 409 if exc.code in {"reserved_session", "primary_session"} else 400
            raise HTTPException(status_code=status, detail={"code": exc.code, "message": str(exc)}) from exc

    @router.patch("/herdr-sessions/{name}")
    async def herdr_session_rename(name: str, payload: HerdrSessionRenameRequest):
        from services.herdr_session_admin import HerdrSessionAdminError, rename_session

        require_legacy_session(name)
        require_legacy_session(payload.name)
        try:
            return await rename_session(name, payload.name)
        except HerdrSessionAdminError as exc:
            status = 409 if exc.code in {
                "reserved_session", "primary_session", "session_running", "already_exists", "not_found",
            } else 400
            raise HTTPException(status_code=status, detail={"code": exc.code, "message": str(exc)}) from exc

    @router.get("/agy-media/{session_id}/{filename}")
    async def agy_uploaded_media(session_id: str, filename: str):
        """Serve verified user-uploaded images from an agy brain session directory."""
        from agent_backends.agy import agy_home, _safe_session_id, _SAFE_IMAGE_EXTS, _SAFE_MEDIA_NAME

        try:
            safe_sid = _safe_session_id(session_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="invalid session id") from exc
        clean_name = str(filename or "").strip()
        if not _SAFE_MEDIA_NAME.fullmatch(clean_name) or Path(clean_name).suffix.lower() not in _SAFE_IMAGE_EXTS:
            raise HTTPException(status_code=400, detail="invalid media filename")
        base_dir = (agy_home() / "brain" / safe_sid / ".user_uploaded").resolve()
        target = (base_dir / clean_name).resolve()
        if not target.is_relative_to(base_dir) or not target.is_file():
            raise HTTPException(status_code=404, detail="media not found")
        media_type = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        return FileResponse(
            target,
            media_type=media_type,
            headers={
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, max-age=3600",
            },
        )

    @router.get("/history-sessions")
    async def history_sessions(
        backend: str = Query(..., min_length=1, max_length=32),
        cwd: str = Query(..., min_length=1, max_length=4096),
        limit: int = Query(40, ge=1, le=100),
    ):
        from services.history_catalog import list_history_sessions

        backend_id = backend.strip().lower()
        if backend_id == "gemini":
            backend_id = "agy"
        if backend_id not in {"codex", "claude", "cursor", "grok", "kimi", "opencode", "agy"}:
            raise HTTPException(status_code=400, detail="backend must be codex|claude|cursor|grok|kimi|opencode|agy")
        new_command = backends.get(backend_id).build_new_command(cwd)
        items = await asyncio.to_thread(list_history_sessions, backend_id, cwd, limit=limit)
        return {
            "backend": backend_id,
            "cwd": cwd,
            "new_command": new_command,
            "sessions": items,
        }

    @router.get("/panes/{pane_id:path}/transcript")
    async def transcript(
        pane_id: str,
        cursor: str | None = None,
        limit: int = Query(80, ge=1, le=300),
        before: int = Query(0, ge=0, le=50000),
        rewind: bool = Query(False),
    ):
        """Return a transcript page.

        ``before`` = number of **newest** projected messages to skip (for upward
        infinite scroll).  ``before=0`` is the live tail; ``before=80`` is the
        previous page when the client already holds 80 newest rows.
        """
        pane, backend, session = await resolve(pane_id)
        async with prefetch_terminal_notice(terminal, pane.as_dict(), enabled=before == 0) as capture:
            session = await reconcile_codex_session(pane, backend, session)
            if backend is None:
                # Live terminal / shell pane — stream recent screen text
                content = await terminal.read(pane.id, "recent_unwrapped", max(40, min(int(limit or 80), 200)))
                text = str(content.get("text") or "")
                return {
                    "backend": "terminal",
                    "session": None,
                    "messages": (
                        [{
                            "id": "runtime-terminal",
                            "role": "assistant",
                            "kind": "terminal",
                            "text": text or "(empty terminal)",
                        }]
                        if True
                        else []
                    ),
                    "cursor": cursor or str(len(text)),
                    "has_more_before": False,
                    "before": 0,
                    "source": "herdr_terminal",
                    "state": {"status": "idle", "ui_status": "idle", "busy": False, "mode": "terminal"},
                }
            if session is None:
                # A recognized Agent may briefly lack a resolvable rollout while
                # Codex rotates sessions or starts a nested command. Returning raw
                # terminal text here would destroy the structured transcript DOM
                # and strand optimistic user rows at the bottom of that surface.
                return await enrich_terminal_notice(terminal, pane.as_dict(), pending_agent_transcript_payload(pane, backend), capture=capture)
            # Prefer backends that accept before=; fall back for older signatures.
            try:
                payload = await asyncio.to_thread(backend.read_transcript, session, cursor, limit, before=before)  # type: ignore[call-arg]
            except TypeError:
                payload = await asyncio.to_thread(backend.read_transcript, session, cursor, limit)
            payload = dict(payload)
            if (
                rewind
                and str(getattr(backend, "backend_id", "")).lower() == "codex"
                and hasattr(backend, "read_rewind_snapshot")
            ):
                rewind_snapshot = await asyncio.to_thread(
                    backend.read_rewind_snapshot,
                    session,
                    125,
                )
                payload.update({
                    "history_incomplete": bool(payload.get("history_incomplete") or rewind_snapshot.get("history_incomplete")),
                    "history_warning": payload.get("history_warning") or rewind_snapshot.get("history_warning") or "",
                    "rewind_points": list(rewind_snapshot.get("points") or []),
                    "rewind_cursor": str(rewind_snapshot.get("cursor") or ""),
                    "rewind_has_more_before": bool(
                        rewind_snapshot.get("has_more_before")
                    ),
                    "user_turn_cursor": str(
                        rewind_snapshot.get("user_turn_cursor") or ""
                    ),
                    "session_meta": dict(
                        rewind_snapshot.get("session_meta") or {}
                    ),
                })
            payload["state"] = authoritative_transcript_state(
                pane,
                backend,
                payload.get("state") if isinstance(payload.get("state"), dict) else {},
            )
            result = {"backend": pane.backend, "session": session.session_id, **payload}
            if before == 0:
                result = await enrich_terminal_notice(terminal, pane.as_dict(), result, capture=capture)
            return result

    @router.post("/panes/{pane_id:path}/native-rewind")
    async def native_rewind(pane_id: str, payload: NativeRewindRequest):
        async def validate():
            pane, backend, session = await resolve(pane_id)
            if (backend is None or session is None or pane.backend != payload.expected_backend
                    or session.session_id != payload.expected_session_id):
                raise CapabilityUnavailableError("会话已变化，请重新打开回退", code="stale_rewind_epoch")
            activity = await asyncio.to_thread(read_session_activity, pane.backend, session)
            if pane.status not in {"idle", "done"} or activity.get("busy"):
                raise CapabilityUnavailableError("Agent 尚未空闲，未执行回退", code="unsafe_rewind_active")
            from services.herdr_queue import get_queue
            queue = (await asyncio.to_thread(get_queue, pane_id)).get("queue") or {}
            counts = queue.get("counts") or {}
            if counts.get("running") or (counts.get("waiting") and queue.get("status") != "paused"):
                raise CapabilityUnavailableError("请先暂停队列并等待当前任务结束", code="rewind_queue_active")
            styled = await terminal.read(pane_id, "visible", 120, ansi=True)
            if native_composer_state(pane.backend, styled.get("text", ""))["state"] != "empty":
                raise CapabilityUnavailableError("终端已有草稿或选择菜单，请先处理后再回退", code="herdr_prompt_composer_conflict")
            # Delegate history/file semantics to the CLI. No history database
            # edits, synthetic fork, or cross-session server is involved.
            return ["C-x", "u"] if pane.backend == "opencode" else ["Escape", "Escape"]

        if payload.expected_backend in {"grok", "agy", "gemini"}:
            async with pane_submission_lock(pane_id):
                screen = await terminal.read(pane_id, "visible", 80)
                if (screen.get("revision") != payload.expected_revision or
                        choice_screen_token(pane_id, screen.get("text")) != payload.expected_screen_token):
                    raise CapabilityUnavailableError("终端画面已变化，请重试", code="stale_cli_choice")
                await validate()
                # Both Grok and Agy 1.5.x document /rewind as their native rewind
                # command; double Escape does not trigger rewind in agy 1.5.24.
                return await terminal.send(pane_id, "/rewind", True)

        return await send_choice_keys_serialized(
            terminal, pane_id, [], expected_revision=payload.expected_revision,
            expected_screen_token=payload.expected_screen_token,
            before_choice_send=validate,
        )

    @router.post("/panes/{pane_id:path}/rewind")
    async def execute_codex_rewind(
        pane_id: str,
        payload: CodexRewindRequest,
    ):
        """Execute one fail-closed Codex rewind transaction.

        The transcript identity and ANSI composer proof are re-read inside the
        pane submission lock. The normal terminal screen CAS then runs
        immediately before the key batch is written.
        """

        async def validate_rewind_epoch() -> list[str]:
            pane, backend, session = await resolve(pane_id)
            session = await reconcile_codex_session(pane, backend, session)
            if (
                backend is None
                or session is None
                or str(getattr(backend, "backend_id", "")).lower() != "codex"
            ):
                raise CapabilityUnavailableError(
                    "当前 Pane 不是可回退的 Codex 会话",
                    code="stale_rewind_epoch",
                )
            runtime_status = str(pane.status or "unknown").strip().lower()
            durable_activity = await asyncio.to_thread(
                read_session_activity,
                "codex",
                session,
            )
            durable_status = str(
                durable_activity.get("status") or "unknown"
            ).strip().lower()
            if (
                runtime_status in {"working", "blocked"}
                or durable_status in {"working", "blocked"}
            ):
                raise CapabilityUnavailableError(
                    "Codex 仍在工作或等待输入，未执行回退",
                    code="unsafe_rewind_active",
                )
            rewind_snapshot = await asyncio.to_thread(
                backend.read_rewind_snapshot,
                session,
                125,
            )
            session_meta = (
                rewind_snapshot.get("session_meta")
                if isinstance(rewind_snapshot.get("session_meta"), dict)
                else {}
            )
            live_epoch = (
                str(session.session_id or ""),
                str(session_meta.get("id") or ""),
                str(session_meta.get("forked_from_id") or ""),
                str(rewind_snapshot.get("user_turn_cursor") or ""),
            )
            expected_epoch = (
                payload.expected_session_id,
                payload.expected_session_meta_id,
                payload.expected_forked_from_session,
                payload.expected_user_turn_cursor,
            )
            if live_epoch != expected_epoch:
                raise CapabilityUnavailableError(
                    "Codex 对话已变化，请重新打开回退选择",
                    code="stale_rewind_epoch",
                )
            points = list(rewind_snapshot.get("points") or [])
            selected_index = next(
                (
                    index
                    for index, point in enumerate(points)
                    if str(point.get("receipt") or "")
                    == payload.selected_rewind_receipt
                ),
                -1,
            )
            if selected_index < 0:
                raise CapabilityUnavailableError(
                    "所选 Codex 回退点已不在当前会话，请重新打开回退选择",
                    code="stale_rewind_epoch",
                )
            selected_from_end = points[selected_index].get("native_from_end")
            if (
                not isinstance(selected_from_end, int)
                or isinstance(selected_from_end, bool)
                or selected_from_end < 0
            ):
                raise CapabilityUnavailableError(
                    "所选 Codex 回退点缺少原生导航位置，请重新打开回退选择",
                    code="stale_rewind_epoch",
                )
            keys = (
                ["Right", "Escape", "Escape"]
                + (["Left"] * selected_from_end)
                + ["Enter"]
            )
            if len(keys) > 128:
                raise CapabilityUnavailableError(
                    "所选 Codex 回退点超过一次安全回退上限",
                    code="stale_rewind_epoch",
                )
            styled = await terminal.read(pane.id, "visible", 80, ansi=True)
            if not codex_empty_composer_ansi(styled.get("text")):
                raise CapabilityUnavailableError(
                    "Codex 终端输入框不是空闲状态，未执行回退",
                    code="unsafe_rewind_composer",
                )
            return keys

        return await send_choice_keys_serialized(
            terminal,
            pane_id,
            None,
            before_choice_send=validate_rewind_epoch,
        )

    @router.get("/panes/{pane_id:path}/activity")
    async def activity(pane_id: str):
        pane = runtime_pane(await terminal.pane(pane_id))
        # Session resolution and bounded JSONL tail reads are filesystem work.
        # Keep them off the FastAPI event loop so multiple status lights cannot
        # stall unrelated API requests.
        backend, session = await asyncio.to_thread(resolve_backend, pane)
        payload = await asyncio.to_thread(read_activity_payload, pane, backend, session)
        return await enrich_terminal_notice(terminal, pane.as_dict(), payload)

    @router.get("/panes/{pane_id:path}/hud")
    async def hud(pane_id: str):
        pane, backend, session = await resolve(pane_id)
        if backend is None:
            return {
                "backend": "terminal",
                "session_id": None,
                "runtime_status": pane.status,
                "status_source": pane.status_source,
                "mode": "terminal",
            }
        if session is None:
            if str(getattr(backend, "backend_id", "") or "").lower() == "agy":
                payload = await asyncio.to_thread(backend.read_hud, None)
                return {**payload, "runtime_status": pane.status, "status_source": pane.status_source, "mode": "agent"}
            return {
                "backend": "terminal",
                "session_id": None,
                "runtime_status": pane.status,
                "status_source": pane.status_source,
                "mode": "terminal",
            }
        payload = await asyncio.to_thread(backend.read_hud, session)
        payload = await _refine_cursor_hud(terminal, pane, backend, payload)
        return {**payload, "runtime_status": pane.status, "status_source": pane.status_source}

    @router.get("/panes/{pane_id:path}/commands")
    async def commands(pane_id: str):
        pane, backend, _session = await resolve(pane_id)
        if backend is None:
            return {"commands": [], "mode": "terminal", "sigils": [], "backend": "terminal"}
        bid = getattr(backend, "backend_id", None) or getattr(pane, "backend", None) or "unknown"
        # Claude/Cursor/Kimi/OpenCode/Agy expose slash commands. Codex/Grok also use $ skills.
        sigils = ["/"] if str(bid).lower() in {"claude", "cursor", "kimi", "opencode", "agy", "gemini"} else ["/", "$"]
        return {
            "commands": await asyncio.to_thread(backend.list_commands),
            "mode": "agent",
            "backend": bid,
            "sigils": sigils,
        }

    @router.post("/panes/{pane_id:path}/attachments")
    async def upload_attachment(pane_id: str, file: UploadFile = File(...)):
        await terminal.pane(pane_id)
        filename = Path(file.filename or "attachment").name
        if not filename or filename.startswith("."):
            raise HTTPException(status_code=400, detail="invalid attachment filename")
        attachment_root.mkdir(parents=True, exist_ok=True)
        target = attachment_root / f"{secrets.token_hex(8)}-{filename}"
        temporary = target.with_suffix(target.suffix + ".tmp")
        total = 0
        try:
            with temporary.open("xb") as output:
                while chunk := await file.read(1024 * 1024):
                    total += len(chunk)
                    if total > MAX_ATTACHMENT_BYTES:
                        raise HTTPException(status_code=413, detail="attachment too large")
                    output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
        abs_path = str(target)
        return {
            "ok": True,
            "name": filename,
            "path": abs_path,
            "abs_path": abs_path,
            "rel_path": abs_path,
            "bytes": total,
        }

    return router


__all__ = [
    "authoritative_transcript_state",
    "build_agents_router",
    "pending_agent_transcript_payload",
    "read_activity_payload",
    "runtime_pane",
]
