"""Command Center retirement surface for Herdr-only Web mode."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException


RETIRED_DETAIL = {
    "code": "herdr_worker_dispatch_unavailable",
    "message": "Command Center dispatch is paused until it has a native Herdr worker contract. Use Herdr Agent workspaces.",
}


def retired() -> None:
    raise HTTPException(status_code=410, detail=RETIRED_DETAIL)


def build_command_router() -> APIRouter:
    router = APIRouter(prefix="/command", tags=["command"])

    @router.get("/state")
    def state():
        return {
            "mode": "herdr_only",
            "worker_dispatch": "paused",
            "tasks": [],
            "workers": [],
            "reason": RETIRED_DETAIL["message"],
        }

    @router.get("/workers/registry")
    def workers():
        return {"workers": [], "mode": "herdr_only", "paused": True}

    @router.api_route(
        "/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False
    )
    def retired_command(path: str):
        retired()

    return router


__all__ = ["build_command_router"]
