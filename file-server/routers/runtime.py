"""Runtime-neutral HTTP and SSE API."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from core.errors import CapabilityUnavailableError
from services.native_composer import native_composer_state
from services.native_drafts import recent_native_drafts
from services.pane_submission import codex_composer_draft_matches_ansi
from core.config import HERDR_SESSION_NAME_PATTERN
from events.bus import EventBus
from runtime.models import RuntimeEvent
from services.agent_board import AgentBoardService, AgentBoardStore
from services.herdr_queue import active_queue_pane_ids, arm_manual_submission_fence
from services.pane_submission import (
    choice_screen_token,
    interrupt_serialized,
    send_choice_keys_serialized,
    send_keys_serialized,
    send_text_serialized,
)
from services.terminal import TerminalService
from services.runtime_creation import CreationConflict, CreationOperations
from storage.target_store import TargetStore

from agent_naming import compact_label, generate_title


MAX_PROMPT_BYTES = 64 * 1024
MAX_PROMPT_REQUEST_CHARS = 1024 * 1024


def require_prompt_transport_size(value: str | None) -> None:
    encoded_bytes = len(str(value or "").encode("utf-8"))
    if encoded_bytes <= MAX_PROMPT_BYTES:
        return
    raise HTTPException(
        status_code=413,
        detail={
            "code": "prompt_too_large",
            "message": (
                "发送内容超过 64 KiB；请缩短内容，或使用网页自动生成的文本文件路径发送"
            ),
            "max_bytes": MAX_PROMPT_BYTES,
            "actual_bytes": encoded_bytes,
        },
    )


class TargetRequest(BaseModel):
    pane_id: str = Field(min_length=1, max_length=512)
    backend: str = Field(default="unknown", max_length=32)


class SendRequest(BaseModel):
    pane_id: str = Field(min_length=1, max_length=512)
    # The route applies the real UTF-8 transport boundary before arming a
    # manual fence. This larger character cap only bounds JSON parsing for
    # stale/non-Web clients; the current Web client stages >64 KiB as a file.
    text: str = Field(min_length=1, max_length=MAX_PROMPT_REQUEST_CHARS)
    submit: bool = True


class KeysRequest(BaseModel):
    pane_id: str = Field(min_length=1, max_length=512)
    # A rewind confirmation can atomically step across a longer prompt history
    # before sending the single Enter. Keep the batch bounded and allowlisted.
    keys: list[str] = Field(min_length=1, max_length=128)
    interaction: bool = False
    expected_revision: int | None = Field(default=None, ge=0)
    expected_screen_token: str | None = Field(
        default=None,
        pattern=r"^[0-9a-f]{64}$",
    )
    submit_prompt: bool = False
    prompt_text: str | None = Field(default=None, max_length=MAX_PROMPT_REQUEST_CHARS)


class PaneRequest(BaseModel):
    pane_id: str = Field(min_length=1, max_length=512)


class ChoiceTextRequest(PaneRequest):
    text: str = Field(min_length=1, max_length=4096)
    expected_revision: int = Field(ge=0)
    expected_screen_token: str = Field(pattern=r"^[0-9a-f]{64}$")


class PaneRenameRequest(BaseModel):
    label: str = Field(min_length=1, max_length=80)


class PaneNameSuggestionRequest(BaseModel):
    apply: bool = True


class ScrollRequest(PaneRequest):
    direction: str
    amount: int = Field(default=1, ge=1, le=200)


class CreateRequest(BaseModel):
    request_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{15,127}$")


class WorkspaceRequest(CreateRequest):
    runtime: str | None = None
    runtime_session: str | None = Field(
        default=None, max_length=63, pattern=HERDR_SESSION_NAME_PATTERN
    )
    cwd: str = Field(min_length=1, max_length=4096)
    label: str = Field(min_length=1, max_length=80)


class RuntimeFocusRequest(BaseModel):
    runtime: str = Field(min_length=1, max_length=32)
    runtime_session: str | None = Field(
        default=None, max_length=63, pattern=HERDR_SESSION_NAME_PATTERN
    )
    workspace_id: str = Field(min_length=1, max_length=128)
    tab_id: str | None = Field(default=None, min_length=1, max_length=128)


class PaneCreateRequest(CreateRequest):
    runtime: str = Field(min_length=1, max_length=32)
    runtime_session: str | None = Field(
        default=None, max_length=63, pattern=HERDR_SESSION_NAME_PATTERN
    )
    workspace_id: str | None = Field(default=None, min_length=1, max_length=128)
    command: str = Field(min_length=1, max_length=256)
    cwd: str = Field(min_length=1, max_length=4096)
    label: str = Field(default="", max_length=80)


class WorkspaceCloseRequest(BaseModel):
    runtime: str = Field(min_length=1, max_length=32)
    runtime_session: str | None = Field(
        default=None, max_length=63, pattern=HERDR_SESSION_NAME_PATTERN
    )
    workspace_id: str = Field(min_length=1, max_length=128)


class WorkspaceRenameRequest(WorkspaceCloseRequest):
    label: str = Field(min_length=1, max_length=80)


class WorkspaceMoveBlockRequest(BaseModel):
    runtime: str = Field(min_length=1, max_length=32)
    runtime_session: str | None = Field(
        default=None, max_length=63, pattern=HERDR_SESSION_NAME_PATTERN
    )
    workspace_ids: list[str] = Field(min_length=1, max_length=256)
    before_workspace_id: str | None = Field(default=None, min_length=1, max_length=128)


class WorktreeCreateRequest(WorkspaceCloseRequest):
    branch: str = Field(min_length=1, max_length=255)
    base: str = Field(min_length=1, max_length=255)
    path: str = Field(min_length=1, max_length=4096)
    label: str = Field(min_length=1, max_length=80)


class WorktreeOpenRequest(WorkspaceCloseRequest):
    path: str = Field(min_length=1, max_length=4096)
    label: str = Field(min_length=1, max_length=80)


class DirectoryCreateRequest(BaseModel):
    path: str = Field(min_length=1, max_length=4096)


class BoardActionRequest(BaseModel):
    pane_id: str = Field(min_length=1, max_length=512)
    action: str = Field(pattern=r"^(seen|pin|unpin|dismiss|restore)$")
    turn_id: str = Field(default="", max_length=256)


def _runtime_home_path(raw: str) -> Path:
    value = str(raw or "").strip()
    if not value.startswith(("/", "~")):
        raise ValueError("path must be absolute")
    path = Path(value).expanduser().resolve()
    home = Path.home().resolve()
    if path != home and home not in path.parents:
        raise ValueError("path must be inside $HOME")
    return path


def build_runtime_router(
    terminal: TerminalService,
    event_bus: EventBus,
    target_store: TargetStore,
    board_service: AgentBoardService | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/term/runtime", tags=["runtime"])
    target_select_lock = asyncio.Lock()
    creations = CreationOperations(target_store.path.with_name("runtime-creations.sqlite3"))
    if board_service is None:
        from agent_backends.registry import build_default_registry

        board_service = AgentBoardService(
            build_default_registry(),
            AgentBoardStore(target_store.path.with_name("agent-board.json")),
        )

    async def create_once(kind, payload, create):
        try:
            return await creations.run(
                payload.request_id,
                {"kind": kind, **payload.model_dump(exclude={"request_id"})},
                create,
            )
        except CreationConflict as exc:
            raise HTTPException(status_code=409, detail={"code": exc.code, "message": str(exc)}) from exc

    @router.get("/snapshot")
    async def runtime_snapshot():
        return await terminal.snapshot()

    def _extract_snapshot_panes(snap: Any) -> list[dict]:
        if not isinstance(snap, dict):
            return []
        collected: list[dict] = []
        seen: set[str] = set()
        for rt in snap.get("runtimes") or []:
            if not isinstance(rt, dict):
                continue
            for pane in rt.get("panes") or []:
                if isinstance(pane, dict):
                    pid = str(pane.get("id") or "")
                    if pid and pid not in seen:
                        seen.add(pid)
                        collected.append(pane)
        for pane in snap.get("panes") or []:
            if isinstance(pane, dict):
                pid = str(pane.get("id") or "")
                if pid and pid not in seen:
                    seen.add(pid)
                    collected.append(pane)
        return collected

    @router.get("/board")
    async def runtime_board(response: Response):
        response.headers["Cache-Control"] = "no-store"
        snap = await terminal.snapshot()
        panes = _extract_snapshot_panes(snap)
        queue_panes = await asyncio.to_thread(active_queue_pane_ids)
        return await asyncio.to_thread(
            board_service.build_board,
            panes,
            active_queue_pane_ids=queue_panes,
        )

    @router.post("/board/action")
    async def runtime_board_action(payload: BoardActionRequest):
        entry = await asyncio.to_thread(
            board_service.store.apply_action,
            payload.pane_id,
            payload.action,
            turn_id=payload.turn_id,
        )
        return {"ok": True, "entry": entry}

    @router.get("/health")
    async def runtime_health():
        return await terminal.health()

    @router.get("/directories")
    async def runtime_directories():
        repos_root = Path.home() / "study" / "repos"
        suggestions = []
        if repos_root.is_dir():
            for entry in sorted(repos_root.iterdir(), key=lambda item: item.name.casefold()):
                if entry.is_dir() and not entry.name.startswith("."):
                    suggestions.append({
                        "cwd": str(entry.resolve()),
                        "source": "repos",
                        "base_name": entry.name,
                        "latest_mtime": 0,
                    })
        return {"suggestions": suggestions}

    @router.post("/directories")
    async def runtime_create_directory(payload: DirectoryCreateRequest):
        target = _runtime_home_path(payload.path)
        if target.exists():
            if not target.is_dir():
                raise ValueError("path exists and is not a directory")
            return {"ok": True, "created": False, "cwd": str(target)}
        target.mkdir(parents=True, exist_ok=False)
        return {"ok": True, "created": True, "cwd": str(target)}

    @router.get("/panes/{pane_id:path}")
    async def runtime_pane(
        pane_id: str,
        source: str = "recent",
        lines: int = Query(120, ge=1, le=1000),
        include_style: bool = Query(default=False),
    ):
        pane = await terminal.pane(pane_id)
        content = await terminal.read(pane_id, source, lines)
        content["screen_token"] = choice_screen_token(pane_id, content.get("text"))
        # Core terminal.read returns plain text; treating it as ANSI would
        # misclassify the CLI's dim placeholder as an unconfirmed composer.
        if include_style and pane.get("runtime") != "core":
            styled = await terminal.read(pane_id, source, lines, ansi=True)
            content["styled_text"] = str(styled.get("text") or "")
            content["style_screen_token"] = choice_screen_token(
                pane_id,
                content["styled_text"],
            )
            content["style_revision"] = styled.get("revision")
            if source == "visible":
                content["composer"] = native_composer_state(str(pane.get("backend") or ""), content["styled_text"])
                content["saved_native_drafts"] = await asyncio.to_thread(recent_native_drafts, pane_id)
        pane["content"] = content
        return pane

    @router.get("/target")
    async def runtime_target(response: Response):
        response.headers["Cache-Control"] = "no-store"
        async with target_select_lock:
            return {"ok": True, "target": target_store.read()}

    @router.post("/select")
    async def runtime_select(payload: TargetRequest):
        # Resolve and persist inside one lock so a slower, older selection
        # cannot overwrite a newer cross-device pane choice.
        async with target_select_lock:
            pane = await terminal.pane(payload.pane_id)
            target = {
                "pane_id": pane["id"],
                "backend": payload.backend,
                "runtime": pane["runtime"],
            }
            for key in ("runtime_session", "workspace_id"):
                value = str(pane.get(key) or "").strip()
                if value:
                    target[key] = value
            target_store.write(target)
            return {"ok": True, "target": target_store.read()}

    @router.post("/send")
    async def runtime_send(payload: SendRequest):
        require_prompt_transport_size(payload.text)
        result = await send_text_serialized(
            terminal,
            payload.pane_id,
            payload.text,
            payload.submit,
            before_submit=lambda pane: arm_manual_submission_fence(
                payload.pane_id,
                pane,
                payload.text,
            ),
        )
        if payload.submit:
            try:
                await asyncio.to_thread(board_service.store.record_user_send, payload.pane_id)
            except Exception:
                pass
        return result

    @router.post("/keys")
    async def runtime_keys(payload: KeysRequest):
        if payload.interaction:
            if payload.submit_prompt:
                require_prompt_transport_size(payload.prompt_text)
            if payload.submit_prompt and (
                [str(key or "").lower() for key in payload.keys] != ["enter"]
                or not str(payload.prompt_text or "").strip()
            ):
                raise HTTPException(
                    status_code=422,
                    detail="submit_prompt requires one Enter key and prompt_text",
                )
            async def validate_native_submit():
                pane = await terminal.pane(payload.pane_id)
                if pane.get("status") not in {"idle", "done"}:
                    raise CapabilityUnavailableError("终端尚未空闲，未提交草稿", code="herdr_prompt_composer_conflict")
                styled = await terminal.read(payload.pane_id, "visible", 120, ansi=True)
                backend = str(pane.get("backend") or "")
                state = native_composer_state(backend, styled.get("text", ""))
                matches = (codex_composer_draft_matches_ansi(styled.get("text"), payload.prompt_text)
                           if backend == "codex" else state == {"state": "draft", "text": payload.prompt_text})
                if not matches:
                    raise CapabilityUnavailableError("终端草稿已变化，未提交；请刷新后重试", code="herdr_prompt_composer_conflict")

            return await send_choice_keys_serialized(
                terminal,
                payload.pane_id,
                payload.keys,
                expected_revision=payload.expected_revision,
                expected_screen_token=payload.expected_screen_token,
                before_choice_send=validate_native_submit if payload.submit_prompt else None,
                before_submit=(
                    lambda pane: arm_manual_submission_fence(
                        payload.pane_id,
                        pane,
                        payload.prompt_text,
                    )
                ) if payload.submit_prompt else None,
            )
        return await send_keys_serialized(
            terminal,
            payload.pane_id,
            payload.keys,
            before_submit=lambda pane: arm_manual_submission_fence(payload.pane_id, pane),
        )

    @router.post("/composer-clear")
    async def runtime_composer_clear(payload: ChoiceTextRequest):
        async def validate_clear():
            pane = await terminal.pane(payload.pane_id)
            if pane.get("status") not in {"idle", "done"} or pane.get("backend") not in {"codex", "grok", "kimi", "opencode", "agy"}:
                raise CapabilityUnavailableError("当前终端不能安全清空草稿", code="herdr_prompt_composer_conflict")
            styled = await terminal.read(payload.pane_id, "visible", 120, ansi=True)
            if native_composer_state(pane["backend"], styled.get("text", "")) != {"state": "draft", "text": payload.text}:
                raise CapabilityUnavailableError("草稿已变化，未清空；请刷新后重试", code="herdr_prompt_composer_conflict")
        return await send_choice_keys_serialized(
            terminal, payload.pane_id, ["C-e", "C-u"], expected_revision=payload.expected_revision,
            expected_screen_token=payload.expected_screen_token, before_choice_send=validate_clear,
        )

    @router.post("/interrupt")
    async def runtime_interrupt(payload: PaneRequest):
        return await interrupt_serialized(terminal, payload.pane_id)

    @router.post("/choice-text")
    async def runtime_choice_text(payload: ChoiceTextRequest):
        return await send_choice_keys_serialized(
            terminal, payload.pane_id, [], choice_text=payload.text,
            expected_revision=payload.expected_revision,
            expected_screen_token=payload.expected_screen_token,
        )

    @router.post("/scroll")
    async def runtime_scroll(payload: ScrollRequest):
        return await terminal.scroll(payload.pane_id, payload.direction, payload.amount)

    @router.post("/workspaces")
    async def runtime_workspace(payload: WorkspaceRequest):
        return await create_once("workspace", payload, lambda: terminal.create_workspace(
            payload.runtime,
            payload.cwd,
            payload.label,
            runtime_session=payload.runtime_session,
        ))

    @router.post("/focus")
    async def runtime_focus(payload: RuntimeFocusRequest):
        # A native tab focus is atomic and also focuses its owning Workspace.
        # Workspace-only entries use the corresponding native focus method.
        if payload.tab_id:
            return await terminal.focus_tab(
                payload.runtime,
                payload.tab_id,
                runtime_session=payload.runtime_session,
            )
        return await terminal.focus_workspace(
            payload.runtime,
            payload.workspace_id,
            runtime_session=payload.runtime_session,
        )

    @router.post("/workspaces/move-block")
    async def runtime_move_workspace_block(payload: WorkspaceMoveBlockRequest):
        try:
            return await terminal.move_workspace_block(
                payload.runtime,
                payload.workspace_ids,
                payload.before_workspace_id,
                runtime_session=payload.runtime_session,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail={"code": "invalid_workspace_order", "message": str(exc)},
            ) from exc

    @router.get("/worktrees")
    async def runtime_worktrees(
        workspace_id: str = Query(min_length=1, max_length=128),
        runtime: str = Query(default="herdr", min_length=1, max_length=32),
        runtime_session: str | None = Query(
            default=None, max_length=63, pattern=HERDR_SESSION_NAME_PATTERN
        ),
    ):
        try:
            return await terminal.list_worktrees(
                runtime,
                workspace_id,
                runtime_session=runtime_session,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail={"code": "invalid_worktree_request", "message": str(exc)},
            ) from exc

    @router.post("/worktrees")
    async def runtime_create_worktree(payload: WorktreeCreateRequest):
        try:
            return await terminal.create_worktree(
                payload.runtime,
                payload.workspace_id,
                payload.branch,
                payload.base,
                payload.path,
                payload.label,
                runtime_session=payload.runtime_session,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail={"code": "invalid_worktree_request", "message": str(exc)},
            ) from exc

    @router.post("/worktrees/open")
    async def runtime_open_worktree(payload: WorktreeOpenRequest):
        try:
            return await terminal.open_worktree(
                payload.runtime,
                payload.workspace_id,
                payload.path,
                payload.label,
                runtime_session=payload.runtime_session,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail={"code": "invalid_worktree_request", "message": str(exc)},
            ) from exc

    @router.post("/panes")
    async def runtime_create_pane(payload: PaneCreateRequest):
        return await create_once("pane", payload, lambda: terminal.create_pane(
            payload.runtime,
            payload.workspace_id,
            payload.command,
            payload.cwd,
            label=payload.label,
            runtime_session=payload.runtime_session,
        ))

    @router.patch("/panes/{pane_id:path}")
    async def runtime_rename_pane(pane_id: str, payload: PaneRenameRequest):
        return await terminal.rename_pane(pane_id, payload.label)

    @router.post("/panes/{pane_id:path}/suggest-name")
    async def runtime_suggest_pane_name(pane_id: str, payload: PaneNameSuggestionRequest):
        pane = await terminal.pane(pane_id)
        content = await terminal.read(pane_id, "recent_unwrapped", 240)
        text = str(content.get("text") or "").strip()
        cwd = str(pane.get("cwd") or "").strip()
        backend = str(pane.get("backend") or "agent").strip().lower()
        evidence = "最近终端内容：\n" + text[-8000:] if text else ""
        label = await asyncio.to_thread(generate_title, evidence, backend)
        label = compact_label(label or "") or compact_label(f"{Path(cwd).name or 'Agent'} {backend}")
        if not label:
            raise ValueError("unable to generate a safe Agent label")
        result = {"id": pane_id, "label": label, "applied": False}
        if payload.apply:
            await terminal.rename_pane(pane_id, label)
            result["applied"] = True
        return result

    @router.patch("/workspaces")
    async def runtime_rename_workspace(payload: WorkspaceRenameRequest):
        return await terminal.rename_workspace(
            payload.runtime,
            payload.workspace_id,
            payload.label,
            runtime_session=payload.runtime_session,
        )

    @router.delete("/workspaces")
    async def runtime_close_workspace(payload: WorkspaceCloseRequest):
        return await terminal.close_workspace(
            payload.runtime,
            payload.workspace_id,
            runtime_session=payload.runtime_session,
        )

    @router.delete("/panes/{pane_id:path}")
    async def runtime_close_pane(pane_id: str):
        return await terminal.close_pane(pane_id)

    @router.get("/events")
    async def runtime_events(request: Request):
        async def _next_event(iterator, timeout: float):
            """Wait for next bus event; None means the async iterator ended.

            Catch StopAsyncIteration inside this coroutine so PEP 479 does not
            turn a normal SSE teardown into `RuntimeError: async generator raised
            StopAsyncIteration` (surfaced as HTTP 500 / nginx 579-byte error).
            """
            try:
                return await asyncio.wait_for(iterator.__anext__(), timeout=timeout)
            except asyncio.TimeoutError:
                raise
            except StopAsyncIteration:
                return None
            except RuntimeError as exc:
                # Defensive: some stacks wrap StopAsyncIteration as RuntimeError.
                if "StopAsyncIteration" in str(exc):
                    return None
                raise

        async def stream():
            initial = RuntimeEvent(
                event_type="runtime.snapshot_invalidated",
                runtime="system",
                runtime_session="all",
                resource_id="runtime-registry",
                revision=0,
                payload={"reason": "subscriber_connected", "snapshot_required": True},
            )
            try:
                async with event_bus.subscribe() as events:
                    # Subscribe before the bootstrap frame. Events published
                    # while the client processes bootstrap are now queued
                    # instead of falling into a connection-time race window.
                    overflow_seen = event_bus.overflow_count
                    iterator = events.__aiter__()
                    yield f"id: {initial.event_id}\nevent: {initial.event_type}\ndata: {json.dumps(initial.as_dict(), separators=(',', ':'))}\n\n"
                    while not await request.is_disconnected():
                        overflow_before = event_bus.overflow_count
                        if overflow_before != overflow_seen:
                            dropped = max(1, overflow_before - overflow_seen)
                            overflow_seen = overflow_before
                            overflow = RuntimeEvent(
                                event_type="runtime.snapshot_invalidated",
                                runtime="system",
                                runtime_session="all",
                                resource_id="runtime-registry",
                                revision=overflow_before,
                                payload={
                                    "reason": "event_bus_overflow",
                                    "snapshot_required": True,
                                    "dropped_event_count": dropped,
                                },
                            )
                            payload = json.dumps(
                                overflow.as_dict(), ensure_ascii=False, separators=(",", ":")
                            )
                            yield f"id: {overflow.event_id}\nevent: {overflow.event_type}\ndata: {payload}\n\n"
                            continue
                        try:
                            event = await _next_event(iterator, 15)
                        except asyncio.TimeoutError:
                            yield ": keepalive\n\n"
                            continue
                        if event is None:
                            break
                        overflow_after = event_bus.overflow_count
                        if overflow_after != overflow_seen:
                            dropped = max(1, overflow_after - overflow_seen)
                            overflow_seen = overflow_after
                            overflow = RuntimeEvent(
                                event_type="runtime.snapshot_invalidated",
                                runtime="system",
                                runtime_session="all",
                                resource_id="runtime-registry",
                                revision=overflow_after,
                                payload={
                                    "reason": "event_bus_overflow",
                                    "snapshot_required": True,
                                    "dropped_event_count": dropped,
                                },
                            )
                            payload = json.dumps(
                                overflow.as_dict(), ensure_ascii=False, separators=(",", ":")
                            )
                            yield f"id: {overflow.event_id}\nevent: {overflow.event_type}\ndata: {payload}\n\n"
                        payload = json.dumps(event.as_dict(), ensure_ascii=False, separators=(",", ":"))
                        yield f"id: {event.event_id}\nevent: {event.event_type}\ndata: {payload}\n\n"
            except asyncio.CancelledError:
                raise
            except GeneratorExit:
                return
            except Exception:
                # Never let bus teardown bubble as ASGI 500; client will reconnect.
                return

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return router


__all__ = ["build_runtime_router"]
