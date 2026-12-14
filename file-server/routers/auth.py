"""Portal authentication HTTP routes and middleware."""

from __future__ import annotations

from urllib.parse import urlsplit

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response

from services.auth import PortalAuth


PUBLIC_PATHS = frozenset({
    "/ping",
    "/portal-auth/check",
    "/portal-auth/login",
    "/portal-auth/accept",
})


def build_auth_router(auth: PortalAuth) -> APIRouter:
    router = APIRouter(tags=["auth"])

    @router.get("/portal-auth/check")
    def check(request: Request):
        token = request.cookies.get(auth.cookie_name)
        return Response(status_code=204 if auth.valid_token(token) or auth.trusted_bypass(request) else 401)

    @router.post("/portal-auth/login")
    async def login(request: Request):
        if not same_origin_write(request, auth):
            raise HTTPException(status_code=403, detail="origin rejected")
        auth.check_login_rate(request)
        try:
            body = await request.json()
        except Exception:
            body = {}
        password = str(body.get("password") or "").strip()
        if not password or not auth.verify_password(password):
            raise HTTPException(status_code=401, detail="invalid password")
        response = JSONResponse({"ok": True})
        auth.attach_session_cookie(response, request)
        return response

    @router.post("/portal-auth/handoff")
    async def handoff(request: Request):
        try:
            body = await request.json()
        except Exception:
            body = {}
        audience = auth.normalize_origin(str(body.get("audience") or ""))
        next_path = auth.sanitize_next(str(body.get("next") or "/mini"))
        if not audience or audience not in auth.handoff_audiences():
            raise HTTPException(status_code=400, detail="unknown handoff audience")
        if audience == auth.request_origin(request):
            raise HTTPException(status_code=400, detail="handoff audience is this host")
        ticket = auth.make_handoff_ticket(
            audience=audience,
            next_path=next_path,
            prefs=body.get("prefs"),
        )
        return JSONResponse({
            "ok": True,
            "ticket": ticket,
            "accept": f"{audience}/portal-auth/accept",
        })

    @router.get("/portal-auth/accept")
    def accept(request: Request):
        ticket = str(request.query_params.get("ticket") or "")
        payload = auth.consume_handoff_ticket(ticket, audience=auth.request_origin(request))
        if payload is None:
            return RedirectResponse("/portal-login?next=/mini", status_code=303)
        response = RedirectResponse(payload["next"], status_code=303)
        auth.attach_session_cookie(response, request)
        auth.attach_ui_prefs_cookie(response, request, payload.get("prefs") or {})
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store"
        return response

    @router.post("/portal-auth/logout")
    def logout(request: Request):
        auth.revoke(request.cookies.get(auth.cookie_name))
        response = JSONResponse({"ok": True})
        response.delete_cookie(auth.cookie_name, path="/")
        response.delete_cookie(auth.UI_PREFS_COOKIE, path="/")
        return response

    return router


def same_origin_write(request: Request, auth: PortalAuth | None = None) -> bool:
    """Cookie-authenticated browser writes must originate on this exact host."""
    origin = request.headers.get("origin")
    if not origin:
        # Non-browser clients do not send Fetch Metadata. Browsers cannot forge
        # these headers or omit Origin on ordinary cross-origin POSTs.
        return request.headers.get("sec-fetch-site") in {None, "same-origin", "none"}
    try:
        source = urlsplit(origin)
        scheme = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
        host = request.headers.get('host', '')
        if auth is not None:
            # Public HTTPS is terminated before local nginx. Use the configured
            # handoff origin's scheme, but never discard the incoming host/port.
            canonical = urlsplit(auth.request_origin(request))
            if canonical.hostname == urlsplit(f"{scheme}://{host}").hostname:
                scheme = canonical.scheme
        target = urlsplit(f"{scheme}://{host}")
        def identity(value):
            return (value.scheme, value.hostname, value.port or (443 if value.scheme == "https" else 80))
        return (source.scheme in {"http", "https"} and not source.username
                and not source.password and source.path in {"", "/"}
                and not source.query and not source.fragment
                and identity(source) == identity(target))
    except ValueError:
        return False


def install_auth_middleware(app: FastAPI, auth: PortalAuth) -> None:
    @app.middleware("http")
    async def portal_auth_middleware(request: Request, call_next):
        path = request.url.path.rstrip("/") or "/"
        if path in PUBLIC_PATHS:
            return await call_next(request)
        token = request.cookies.get(auth.cookie_name)
        if auth.valid_token(token) or auth.trusted_bypass(request):
            if request.method not in {"GET", "HEAD", "OPTIONS"} and not same_origin_write(request, auth):
                return JSONResponse({"detail": "origin rejected"}, status_code=403)
            return await call_next(request)
        return JSONResponse({"detail": "portal login required"}, status_code=401)


__all__ = ["build_auth_router", "install_auth_middleware"]
