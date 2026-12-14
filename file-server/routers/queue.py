"""Herdr preinput queue HTTP API (classic Mini contract)."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request

from services import herdr_queue as queue_svc


def build_queue_router() -> APIRouter:
    router = APIRouter(prefix="/term/queue", tags=["queue"])

    def terminal(request: Request):
        return request.app.state.terminal_service

    @router.get("")
    def queue_get(pane_id: str = Query(...)):
        return queue_svc.get_queue(pane_id)

    @router.post("")
    async def queue_create_or_append(request: Request, body: dict | None = None):
        if str((body or {}).get("pane_id", "")).startswith("core:"):
            raise HTTPException(status_code=409, detail={
                "code": "capability_unavailable", "message": "Core 任务目前请手动发送；自动队列尚未支持",
            })
        return await queue_svc.create_or_append(terminal(request), body or {})

    @router.post("/reset")
    async def queue_reset(request: Request, body: dict | None = None):
        return await queue_svc.reset_queue(terminal(request), body or {})

    @router.post("/{queue_id}/pause")
    def queue_pause(queue_id: str):
        return queue_svc.pause_queue(queue_id)

    @router.post("/{queue_id}/resume")
    def queue_resume(queue_id: str):
        return queue_svc.resume_queue(queue_id)

    @router.patch("/{queue_id}/items/{item_id}")
    def queue_update_item(queue_id: str, item_id: str, body: dict | None = None):
        return queue_svc.update_item(queue_id, item_id, body or {})

    @router.patch("/{queue_id}/order")
    def queue_reorder(queue_id: str, body: dict):
        return queue_svc.reorder_items(queue_id, body)

    @router.delete("/{queue_id}/items/{item_id}")
    def queue_delete_waiting_item(queue_id: str, item_id: str):
        return queue_svc.delete_waiting_item(queue_id, item_id)

    @router.get("/{queue_id}/events")
    def queue_events(queue_id: str, limit: int = Query(default=40, ge=1, le=200)):
        return queue_svc.get_events(queue_id, limit)

    @router.get("/{queue_id}/log")
    def queue_log(queue_id: str):
        data = queue_svc.get_queue_by_id(queue_id)
        queue = (data or {}).get("queue") or {}
        path = str(queue.get("work_log_path") or "")
        text = ""
        if path:
            try:
                from pathlib import Path
                p = Path(path)
                if p.is_file():
                    text = p.read_text(encoding="utf-8", errors="replace")[-12000:]
            except Exception:
                text = ""
        return {"ok": True, "path": path, "text": text}

    return router


__all__ = ["build_queue_router"]
