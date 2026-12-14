"""Authenticated WebSocket endpoint for the Herdr terminal bridge."""

from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Callable
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from services.herdr_terminal_bridge import HerdrTerminalBridgeManager, TerminalBridgeError
from services.herdr_queue import arm_manual_submission_fence
from services.pane_submission import pane_submission_lock


def _terminal_input_submits(payload: dict) -> bool:
    if str(payload.get("type") or "") != "terminal.input":
        return False
    text = payload.get("text")
    if isinstance(text, str):
        return "\r" in text or "\n" in text
    encoded = payload.get("bytes")
    if not isinstance(encoded, str):
        return False
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        return False
    return b"\r" in raw or b"\n" in raw


def _origin_allowed(websocket: WebSocket, allowed_origins: tuple[str, ...]) -> bool:
    origin = str(websocket.headers.get("origin") or "").strip().lower()
    if not origin:
        return bool(websocket.client and websocket.client.host in {"127.0.0.1", "::1"})
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return False
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return False
    if allowed_origins:
        normalized = origin.rstrip("/")
        return normalized in {value.rstrip("/") for value in allowed_origins}
    host = str(websocket.headers.get("host") or "").strip().lower()
    return parsed.netloc == host


async def _safe_close(websocket: WebSocket, code: int, reason: str = "") -> None:
    if websocket.application_state != WebSocketState.DISCONNECTED:
        try:
            await websocket.close(code=code, reason=reason[:120])
        except (RuntimeError, WebSocketDisconnect):
            pass


def build_terminal_bridge_router(
    manager: HerdrTerminalBridgeManager,
    *,
    terminal: Any | None = None,
    cookie_name: str,
    validate_token: Callable[[str | None], bool],
    trusted_bypass: Callable[[Request | WebSocket], bool],
    allowed_origins: tuple[str, ...] = (),
) -> APIRouter:
    router = APIRouter(prefix="/term/runtime/terminal", tags=["runtime-terminal"])

    async def authorize(websocket: WebSocket) -> bool:
        if not validate_token(websocket.cookies.get(cookie_name)) and not trusted_bypass(websocket):
            await _safe_close(websocket, 4401, "portal login required")
            return False
        if not _origin_allowed(websocket, allowed_origins):
            await _safe_close(websocket, 4403, "origin rejected")
            return False
        return True

    async def serve(
        websocket: WebSocket,
        open_bridge,
        ready_payload: dict,
        pane_id: str = "",
    ) -> None:
        await websocket.accept()
        session = None
        tasks = set()
        try:
            session = await open_bridge()
            await websocket.send_json({
                "type": "terminal.ready",
                "mode": session.mode,
                "input_ack": True,
                **ready_payload,
            })

            async def send_frames() -> None:
                while True:
                    frame = await session.next_frame()
                    if frame is None:
                        return
                    await websocket.send_json(frame)
                    if frame.get("type") == "terminal.closed":
                        return

            async def receive_commands() -> None:
                while True:
                    if not await authorize(websocket):
                        return
                    try:
                        payload = await asyncio.wait_for(websocket.receive_json(), timeout=5)
                    except asyncio.TimeoutError:
                        continue
                    if not await authorize(websocket):
                        return
                    if not isinstance(payload, dict):
                        raise TerminalBridgeError("invalid terminal command", code="invalid_command")
                    if pane_id and session.mode == "control" and str(payload.get("type") or "") == "terminal.input":
                        async with pane_submission_lock(pane_id):
                            if not await authorize(websocket):
                                return
                            if terminal is not None and _terminal_input_submits(payload):
                                arm_manual_submission_fence(
                                    pane_id,
                                    await terminal.pane(pane_id),
                                )
                            released = await session.send(payload)
                    else:
                        released = await session.send(payload)
                    if payload.get("type") == "terminal.input":
                        input_id = payload.get("input_id")
                        if type(input_id) is int and 0 < input_id <= 9007199254740991:
                            await websocket.send_json({"type": "terminal.input_ack", "input_id": input_id})
                    if released:
                        return

            tasks = {
                asyncio.create_task(send_frames()),
                asyncio.create_task(receive_commands()),
            }
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            # Drain every completed task before propagating any one error.
            # Both directions can disconnect during the same event-loop turn.
            await asyncio.gather(*done, return_exceptions=True)
            for task in done:
                task.result()
        except WebSocketDisconnect:
            pass
        except TerminalBridgeError as exc:
            if websocket.application_state == WebSocketState.CONNECTED:
                await websocket.send_json({"type": "terminal.error", "code": exc.code, "message": str(exc)})
            policy_error = exc.code in {
                "client_limit",
                "controller_busy",
                "invalid_command",
                "invalid_input",
                "invalid_pane_id",
                "invalid_resize",
                "invalid_scroll",
                "invalid_session_name",
                "observe_only",
            }
            await _safe_close(websocket, 4409 if policy_error else 1011, str(exc))
        except (ValueError, TypeError):
            if websocket.application_state == WebSocketState.CONNECTED:
                await websocket.send_json({
                    "type": "terminal.error",
                    "code": "invalid_command",
                    "message": "invalid terminal command",
                })
            await _safe_close(websocket, 1008, "invalid terminal command")
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if session is not None:
                await session.close()
            await _safe_close(websocket, 1000)

    # This route must precede the pane-id catch-all. It owns a real PTY running
    # `herdr session attach <name>` and therefore renders the complete Session TUI.
    @router.websocket("/session/{session_name}")
    async def session_terminal_bridge(
        websocket: WebSocket,
        session_name: str,
        cols: int = Query(default=100, ge=1, le=1000),
        rows: int = Query(default=30, ge=1, le=500),
    ):
        if not await authorize(websocket):
            return

        async def open_bridge():
            return await manager.open_session(session_name, cols=cols, rows=rows)

        await serve(websocket, open_bridge, {
            "target": "session",
            "session_name": session_name,
        })

    @router.websocket("/{pane_id:path}")
    async def terminal_bridge(
        websocket: WebSocket,
        pane_id: str,
        cols: int = Query(default=100, ge=1, le=1000),
        rows: int = Query(default=30, ge=1, le=500),
        takeover: bool = Query(default=False),
    ):
        if not await authorize(websocket):
            return

        async def open_bridge():
            async with pane_submission_lock(pane_id):
                return await manager.open(pane_id, cols=cols, rows=rows, takeover=takeover)

        await serve(websocket, open_bridge, {
            "pane_id": pane_id,
            "takeover": bool(takeover),
        }, pane_id)

    @router.get("/status")
    async def terminal_bridge_status(request: Request):
        if not validate_token(request.cookies.get(cookie_name)) and not trusted_bypass(request):
            raise HTTPException(status_code=401, detail="portal login required")
        return await manager.status()

    return router


__all__ = ["build_terminal_bridge_router", "_origin_allowed"]
