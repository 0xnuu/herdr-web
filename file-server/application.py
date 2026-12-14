"""FastAPI application composition for the Herdr-only Remote Code Web API."""

from __future__ import annotations

import logging
import os
import time
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from agent_backends.registry import build_default_registry
from core.config import get_settings
from core.errors import ApplicationError, CapabilityUnavailableError, ResourceNotFoundError
from events.bus import EventBus
from events.transcript_watcher import TranscriptWatcher
from routers.agents import build_agents_router
from routers.assistant import build_assistant_router
from routers.auth import build_auth_router, install_auth_middleware
from routers.command import build_command_router
from routers.files import build_files_router
from routers.logs import build_logs_router
from routers.proxy import build_proxy_router
from routers.prompt_artifacts import router as prompt_artifacts_router
from routers.queue import build_queue_router
from routers.runtime import build_runtime_router
from routers.system import build_system_router
from routers.terminal_bridge import build_terminal_bridge_router
from routers.usage import build_usage_router
from runtime.errors import RuntimeUnavailableError
from runtime.herdr_client import HerdrClient
from runtime.herdr_event_supervisor import HerdrEventSupervisor
from runtime.herdr_events import HerdrEventPump
from runtime.herdr_runtime import HerdrRuntime
from runtime.herdr_session_pool import HerdrSessionPool
from runtime.registry import RuntimeRegistry
from runtime.read_observation import read_observation
from services.agent_board import AgentBoardService, AgentBoardStore
from services.auth import portal_auth
from services.herdr_queue import QueueScheduler
from services.herdr_terminal_bridge import HerdrTerminalBridgeManager, TerminalBridgeLimits
from services.terminal import TerminalService
from services.terminal_image_paste import build_terminal_image_paste_router
from storage.target_store import TargetStore


def application_error_status(exc: ApplicationError) -> int:
    if isinstance(exc, ResourceNotFoundError):
        return 404
    if isinstance(exc, RuntimeUnavailableError):
        return 503
    if isinstance(exc, CapabilityUnavailableError):
        return 409
    return 409


def sanitized_validation_errors(exc: RequestValidationError) -> list[dict]:
    return [
        {
            key: value
            for key, value in error.items()
            if key not in {"input", "url"}
        }
        for error in exc.errors()
    ]


def create_app() -> FastAPI:
    settings = get_settings()
    if "herdr" not in settings.terminal_runtime_enabled:
        raise RuntimeError("Herdr-only Web mode requires TERMINAL_RUNTIME_ENABLED=herdr")

    app = FastAPI(title="Remote Code Herdr API", version="5")
    install_auth_middleware(app, portal_auth)

    event_bus = EventBus(queue_size=settings.runtime_event_queue_size)
    registry = RuntimeRegistry(default_runtime="herdr")
    client = HerdrClient(
        settings.herdr_socket_path,
        schema_path=settings.herdr_schema_path,
        allowed_protocols=settings.herdr_allowed_protocols,
        timeout_ms=settings.herdr_request_timeout_ms,
        max_inflight=settings.herdr_max_inflight,
    )
    # Primary (WEB) runtime — HERDR_SESSION — kept for default create target + event pump.
    runtime = HerdrRuntime(
        client,
        session_name=settings.herdr_session,
        event_bus=event_bus,
        allowed_root=settings.file_root,
        workspace_env=(
            {"ZDOTDIR": str(settings.herdr_workspace_zdotdir)}
            if settings.herdr_workspace_zdotdir is not None
            else None
        ),
    )
    registry.register(runtime)
    session_pool = HerdrSessionPool(
        primary_session=settings.herdr_session,
        schema_path=settings.herdr_schema_path,
        allowed_protocols=settings.herdr_allowed_protocols,
        timeout_ms=settings.herdr_request_timeout_ms,
        max_inflight=settings.herdr_max_inflight,
        event_bus=event_bus,
        allowed_root=settings.file_root,
        workspace_env=(
            {"ZDOTDIR": str(settings.herdr_workspace_zdotdir)}
            if settings.herdr_workspace_zdotdir is not None
            else None
        ),
        primary_runtime=runtime,
    )
    event_pump = HerdrEventPump(runtime, event_bus, reconnect_max_ms=settings.herdr_event_reconnect_max_ms)
    event_supervisor = HerdrEventSupervisor(
        session_pool,
        event_bus,
        primary_pump=event_pump,
        reconnect_max_ms=settings.herdr_event_reconnect_max_ms,
    )
    terminal = TerminalService(registry, session_pool=session_pool)
    backends = build_default_registry()
    state_dir = Path(os.environ.get("REMOTE_CODE_STATE_DIR", "~/Library/Application Support/remote-code")).expanduser()
    target_store = TargetStore(state_dir / "runtime-target.json")
    watcher = TranscriptWatcher(event_bus)

    bridge = None
    if settings.herdr_terminal_bridge_enabled:
        bridge = HerdrTerminalBridgeManager(
            settings.herdr_binary_path,
            session_name=settings.herdr_session,
            socket_path=settings.herdr_socket_path,
            limits=TerminalBridgeLimits(
                max_clients=settings.herdr_terminal_bridge_max_clients,
                max_frame_bytes=settings.herdr_terminal_bridge_max_frame_bytes,
                max_input_bytes=settings.herdr_terminal_bridge_max_input_bytes,
            ),
        )
    if os.environ.get("HERDR_CORE_ENABLED", "0") == "1":
        from runtime.core_client import CoreClient
        from runtime.core_runtime import CoreRuntime
        from services.core_terminal_bridge import CoreBridgeManager
        core_binary = Path(os.environ.get("HERDR_CORE_BINARY", "~/.local/bin/hc")).expanduser()
        core_runtime = CoreRuntime(CoreClient(core_binary), settings.file_root, event_bus)
        registry.register(core_runtime)
        app.router.add_event_handler("startup", core_runtime.start)
        app.router.add_event_handler("shutdown", core_runtime.close)
        if bridge is not None:
            bridge = CoreBridgeManager(bridge, core_binary)
    queue_scheduler = QueueScheduler(
        terminal,
        controller_active=bridge.has_controller if bridge is not None else None,
    )

    app.router.add_event_handler("startup", event_supervisor.start)
    app.router.add_event_handler("startup", queue_scheduler.start)
    app.router.add_event_handler("shutdown", queue_scheduler.stop)
    app.router.add_event_handler("shutdown", event_supervisor.stop)
    app.router.add_event_handler("shutdown", client.close)
    app.router.add_event_handler("shutdown", session_pool.close)
    if bridge is not None:
        app.router.add_event_handler("shutdown", bridge.close_all)

    @app.exception_handler(ApplicationError)
    async def application_error_handler(request: Request, exc: ApplicationError):
        # Code and path only: messages may quote pane state, never log request bodies.
        logging.getLogger("uvicorn.error").warning(
            "application_error path=%s code=%s", request.url.path, exc.code
        )
        return JSONResponse(
            status_code=application_error_status(exc),
            content={"detail": {"code": exc.code, "message": str(exc)}},
        )

    @app.exception_handler(RequestValidationError)
    async def request_validation_error_handler(_request: Request, exc: RequestValidationError):
        # FastAPI includes the rejected `input` value in its default body. A
        # prompt length failure would otherwise echo hundreds of KiB of private
        # user text back through nginx just to explain one validation error.
        return JSONResponse(
            status_code=422,
            content=jsonable_encoder({"detail": sanitized_validation_errors(exc)}),
        )

    @app.middleware("http")
    async def runtime_timing(request: Request, call_next):
        started = time.perf_counter()
        if request.method == "GET" and request.url.path.startswith("/term/runtime/panes/"):
            with read_observation():
                response = await call_next(request)
        else:
            response = await call_next(request)
        if request.url.path.startswith("/term/runtime"):
            response.headers["X-Mini-Api-Duration-Ms"] = f"{(time.perf_counter() - started) * 1000:.1f}"
            response.headers["X-Runtime"] = "herdr"
        return response

    board_service = AgentBoardService(
        backends,
        AgentBoardStore(target_store.path.with_name("agent-board.json")),
    )
    for router in (
        build_auth_router(portal_auth),
        build_files_router(),
        build_logs_router(),
        build_proxy_router(),
        prompt_artifacts_router,
        build_usage_router(),
        build_system_router(),
        build_terminal_image_paste_router(),
        build_command_router(),
        build_queue_router(),
        build_assistant_router(),
        build_agents_router(terminal, backends),
        build_runtime_router(terminal, event_bus, target_store, board_service),
    ):
        app.include_router(router)

    if bridge is not None:
        app.include_router(build_terminal_bridge_router(
            bridge,
            terminal=terminal,
            cookie_name=portal_auth.cookie_name,
            validate_token=portal_auth.valid_token,
            trusted_bypass=portal_auth.trusted_bypass,
            allowed_origins=settings.herdr_terminal_bridge_allowed_origins,
        ))

    app.state.runtime_registry = registry
    app.state.herdr_session_pool = session_pool
    app.state.terminal_service = terminal
    app.state.queue_scheduler = queue_scheduler
    app.state.agent_backend_registry = backends
    app.state.runtime_event_bus = event_bus
    app.state.transcript_watcher = watcher
    app.state.runtime_target_store = target_store
    app.state.agent_board_service = board_service
    app.state.herdr_event_pump = event_pump
    app.state.herdr_event_supervisor = event_supervisor
    app.state.herdr_client = client
    app.state.herdr_terminal_bridge = bridge
    app.state.runtime_mode = "herdr_only"
    app.state.started_at = datetime.now(timezone.utc).isoformat()
    return app


__all__ = ["application_error_status", "create_app", "sanitized_validation_errors"]
