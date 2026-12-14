"""Compatibility tombstone for the retired Web preview proxy."""
from fastapi import APIRouter, HTTPException


def build_proxy_router() -> APIRouter:
    router = APIRouter(tags=["proxy"])

    @router.get("/proxy")
    def retired_preview():
        raise HTTPException(status_code=410, detail="Web preview has been retired")

    return router
