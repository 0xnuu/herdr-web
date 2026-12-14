"""Pause reusable assistant sessions until Herdr exposes a native contract."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException


DETAIL = {
    "code": "herdr_assistant_unavailable",
    "message": "The reusable assistant session API is paused until it has a native Herdr session contract.",
}


def build_assistant_router() -> APIRouter:
    router = APIRouter(prefix="/term/assistant", tags=["assistant"])

    @router.get("/status")
    def status():
        return {"mode": "herdr_only", "paused": True, "reason": DETAIL["message"]}

    @router.api_route(
        "/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False
    )
    def retired_assistant(path: str):
        raise HTTPException(status_code=410, detail=DETAIL)

    return router


__all__ = ["build_assistant_router"]
