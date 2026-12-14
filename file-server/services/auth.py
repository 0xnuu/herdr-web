"""Portal authentication service shared by HTTP and WebSocket routers."""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import threading
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from fastapi import HTTPException, Request
from starlette.responses import Response as StarletteResponse


APR64 = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"


class PortalAuth:
    """Signed, revocable Portal sessions. Environment auth bypass is disabled."""

    def __init__(self) -> None:
        self.user = os.environ.get("PORTAL_AUTH_USER", "admin")
        self.cookie_name = os.environ.get("PORTAL_COOKIE_NAME", "portal_auth")
        self.session_seconds = max(3600, int(os.environ.get("PORTAL_SESSION_SECONDS", str(30 * 24 * 3600))))
        self.htpasswd = Path(os.environ.get("PORTAL_HTPASSWD", "/opt/homebrew/etc/nginx/portal.htpasswd"))
        self.secret_file = Path(os.environ.get(
            "PORTAL_SECRET_FILE",
            "~/Library/Application Support/remote-code/portal-auth-secret.txt",
        )).expanduser()
        self.sessions_file = Path(os.environ.get(
            "PORTAL_SESSION_STORE_FILE",
            "~/Library/Application Support/remote-code/portal-sessions.json",
        )).expanduser()
        self.handoff_secret_file = Path(os.environ.get(
            "PORTAL_HANDOFF_SECRET_FILE",
            "~/Library/Application Support/remote-code/portal-handoff-secret.txt",
        )).expanduser()
        self.handoff_used_file = Path(os.environ.get(
            "PORTAL_HANDOFF_USED_FILE",
            "~/Library/Application Support/remote-code/portal-handoff-used.json",
        )).expanduser()
        self.devices_file = Path(os.environ.get(
            "PORTAL_DEVICES_FILE",
            str(Path(__file__).resolve().parents[2] / "terminal-web" / "devices.json"),
        )).expanduser()
        self.login_window_seconds = 300
        self.login_limit = 20
        self.handoff_seconds = max(15, min(300, int(os.environ.get("PORTAL_HANDOFF_SECONDS", "90"))))
        self._login_attempts: dict[str, list[int]] = {}
        self._session_lock = threading.Lock()

    @staticmethod
    def _parse_ip(value: str | None) -> ipaddress._BaseAddress | None:
        if not value:
            return None
        candidate = str(value).strip().strip("[]")
        try:
            return ipaddress.ip_address(candidate)
        except ValueError:
            if candidate.count(":") == 1:
                try:
                    return ipaddress.ip_address(candidate.rsplit(":", 1)[0])
                except ValueError:
                    return None
        return None

    def client_ip(self, request: Request) -> ipaddress._BaseAddress | None:
        peer = self._parse_ip(request.client.host if request.client else "")
        if peer is None:
            return None
        if peer.is_loopback:
            forwarded = self._parse_ip(request.headers.get("X-Real-IP"))
            if forwarded is not None:
                return forwarded
        return peer

    def trusted_bypass(self, request: Request) -> bool:
        del request
        return False

    def check_login_rate(self, request: Request) -> None:
        now = int(datetime.now(timezone.utc).timestamp())
        cutoff = now - self.login_window_seconds
        client = self.client_ip(request)
        key = str(client) if client is not None else (request.client.host if request.client else "unknown")
        recent = [stamp for stamp in self._login_attempts.get(key, []) if stamp >= cutoff]
        if len(recent) >= self.login_limit:
            self._login_attempts[key] = recent
            raise HTTPException(status_code=429, detail="too many login attempts")
        recent.append(now)
        self._login_attempts[key] = recent

    def _secret(self) -> bytes:
        try:
            value = self.secret_file.read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            self.secret_file.parent.mkdir(parents=True, exist_ok=True)
            value = secrets.token_urlsafe(48)
            self.secret_file.write_text(value + "\n", encoding="utf-8")
            self.secret_file.chmod(0o600)
        if len(value) < 32:
            raise HTTPException(status_code=500, detail="portal auth secret is too short")
        return value.encode("utf-8")

    @staticmethod
    def _apr1_to64(value: int, count: int) -> str:
        output = ""
        for _ in range(count):
            output += APR64[value & 0x3F]
            value >>= 6
        return output

    @classmethod
    def _apr1_hash(cls, password: str, salt: str) -> str:
        magic = "$apr1$"
        salt = salt.split("$", 1)[0][:8]
        password_bytes = password.encode("utf-8")
        salt_bytes = salt.encode("utf-8")
        context = hashlib.md5(password_bytes + magic.encode("ascii") + salt_bytes)
        final = hashlib.md5(password_bytes + salt_bytes + password_bytes).digest()
        for offset in range(len(password_bytes), 0, -16):
            context.update(final[: min(16, offset)])
        length = len(password_bytes)
        while length:
            context.update(b"\x00" if length & 1 else password_bytes[:1])
            length >>= 1
        final = context.digest()
        for index in range(1000):
            context = hashlib.md5()
            context.update(password_bytes if index & 1 else final)
            if index % 3:
                context.update(salt_bytes)
            if index % 7:
                context.update(password_bytes)
            context.update(final if index & 1 else password_bytes)
            final = context.digest()
        encoded = (
            cls._apr1_to64((final[0] << 16) | (final[6] << 8) | final[12], 4)
            + cls._apr1_to64((final[1] << 16) | (final[7] << 8) | final[13], 4)
            + cls._apr1_to64((final[2] << 16) | (final[8] << 8) | final[14], 4)
            + cls._apr1_to64((final[3] << 16) | (final[9] << 8) | final[15], 4)
            + cls._apr1_to64((final[4] << 16) | (final[10] << 8) | final[5], 4)
            + cls._apr1_to64(final[11], 2)
        )
        return f"{magic}{salt}${encoded}"

    def _password_hash(self) -> str:
        try:
            lines = self.htpasswd.read_text(encoding="utf-8").splitlines()
        except FileNotFoundError as exc:
            raise HTTPException(status_code=500, detail="portal password file missing") from exc
        for line in lines:
            if ":" not in line:
                continue
            user, hashed = line.split(":", 1)
            if user == self.user:
                return hashed.strip()
        raise HTTPException(status_code=500, detail="portal user missing")

    def verify_password(self, password: str) -> bool:
        hashed = self._password_hash()
        if not hashed.startswith("$apr1$"):
            return False
        parts = hashed.split("$")
        return len(parts) >= 4 and hmac.compare_digest(self._apr1_hash(password, parts[2]), hashed)

    @staticmethod
    def _b64(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")

    @staticmethod
    def _unb64(value: str) -> bytes:
        return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))

    def _password_version(self) -> str:
        return hashlib.sha256(self._password_hash().encode("utf-8")).hexdigest()

    def _load_sessions(self, now: int | None = None) -> tuple[dict[str, int], bool]:
        current = int(now if now is not None else datetime.now(timezone.utc).timestamp())
        try:
            payload = json.loads(self.sessions_file.read_text(encoding="utf-8"))
        except (FileNotFoundError, OSError, ValueError, json.JSONDecodeError):
            payload = {}
        sessions: dict[str, int] = {}
        changed = False
        source = payload.get("sessions") if isinstance(payload, dict) else {}
        if isinstance(source, dict):
            for nonce, expiry in source.items():
                try:
                    expiry_int = int(expiry)
                except (TypeError, ValueError):
                    changed = True
                    continue
                if expiry_int < current or not isinstance(nonce, str) or not nonce:
                    changed = True
                    continue
                sessions[nonce] = expiry_int
        elif source:
            changed = True
        return sessions, changed

    def _write_sessions(self, sessions: dict[str, int]) -> None:
        self.sessions_file.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.sessions_file.with_name(
            f".{self.sessions_file.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp"
        )
        try:
            temporary.write_text(json.dumps({"sessions": sessions}, separators=(",", ":")) + "\n", encoding="utf-8")
            temporary.chmod(0o600)
            os.replace(temporary, self.sessions_file)
        finally:
            temporary.unlink(missing_ok=True)

    def make_token(self) -> str:
        now = int(datetime.now(timezone.utc).timestamp())
        expiry = now + self.session_seconds
        nonce = secrets.token_urlsafe(18)
        payload = {"iat": now, "exp": expiry, "nonce": nonce, "auth_v": self._password_version()}
        body = self._b64(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        signature = self._b64(hmac.new(self._secret(), body.encode("ascii"), hashlib.sha256).digest())
        with self._session_lock:
            sessions, _ = self._load_sessions()
            sessions[nonce] = expiry
            self._write_sessions(sessions)
        return f"{body}.{signature}"

    def token_payload(self, token: str | None, *, verify_session: bool = True) -> dict | None:
        if not token or "." not in token:
            return None
        body, signature = token.rsplit(".", 1)
        expected = self._b64(hmac.new(self._secret(), body.encode("ascii"), hashlib.sha256).digest())
        if not hmac.compare_digest(signature, expected):
            return None
        try:
            payload = json.loads(self._unb64(body).decode("utf-8"))
            expiry = int(payload.get("exp") or 0)
        except (ValueError, TypeError, json.JSONDecodeError, UnicodeDecodeError):
            return None
        if not isinstance(payload, dict) or expiry < int(datetime.now(timezone.utc).timestamp()):
            return None
        nonce = str(payload.get("nonce") or "")
        if not nonce or not hmac.compare_digest(str(payload.get("auth_v") or ""), self._password_version()):
            return None
        if verify_session:
            with self._session_lock:
                sessions, changed = self._load_sessions()
                active = int(sessions.get(nonce) or 0) == expiry
                if changed:
                    self._write_sessions(sessions)
            if not active:
                return None
        return payload

    def valid_token(self, token: str | None) -> bool:
        try:
            return self.token_payload(token) is not None
        except HTTPException:
            return False

    def revoke(self, token: str | None) -> None:
        payload = self.token_payload(token, verify_session=False)
        nonce = str(payload.get("nonce") or "") if payload else ""
        if not nonce:
            return
        with self._session_lock:
            sessions, changed = self._load_sessions()
            if sessions.pop(nonce, None) is not None or changed:
                self._write_sessions(sessions)

    def attach_session_cookie(self, response: StarletteResponse, request: Request, token: str | None = None) -> None:
        response.set_cookie(
            self.cookie_name,
            token or self.make_token(),
            max_age=self.session_seconds,
            httponly=True,
            secure=self.secure_cookie(request),
            samesite="lax",
            path="/",
        )

    UI_PREF_THEMES = frozenset({
        "termius-green",
        "popular-2025-tokyo-night",
        "kaku-light-day",
        "grok-dark-knight",
        "sage-day",
        "comfort-night",
        "system",
    })
    UI_PREF_FONTS = frozenset({"default", "maple", "sarasa"})
    UI_PREFS_COOKIE = "portal_ui_prefs"
    SHARED_UI_PREFS_COOKIE = "mini_ui_prefs_v11"

    def sanitize_ui_prefs(self, value: object) -> dict:
        if not isinstance(value, dict):
            return {}
        prefs: dict[str, object] = {}
        theme = str(value.get("theme") or "").strip()
        if theme in self.UI_PREF_THEMES:
            prefs["theme"] = theme
        font = str(value.get("font") or "").strip()
        if font in self.UI_PREF_FONTS:
            prefs["font"] = font
        try:
            term_zoom = int(value.get("termZoom"))
        except (TypeError, ValueError):
            term_zoom = None
        if term_zoom is not None and 8 <= term_zoom <= 24:
            prefs["termZoom"] = term_zoom
        try:
            cl_fs = int(value.get("clFs"))
        except (TypeError, ValueError):
            cl_fs = None
        if cl_fs is not None and 11 <= cl_fs <= 24:
            prefs["clFs"] = cl_fs
        try:
            page_zoom = float(value.get("pageZoom"))
        except (TypeError, ValueError):
            page_zoom = None
        if page_zoom is not None and 0.7 <= page_zoom <= 2.0:
            prefs["pageZoom"] = round(page_zoom, 2)
        if "bottomTmux" in value:
            prefs["bottomTmux"] = bool(value.get("bottomTmux"))
        return prefs

    def ui_prefs_cookie_domain(self, request: Request) -> str | None:
        configured = os.environ.get("PORTAL_COOKIE_DOMAIN", "").strip().lower().lstrip(".")
        if not configured:
            return None
        host = (request.headers.get("Host") or request.url.netloc or "").split(":", 1)[0]
        hostname = host.strip("[]").lower()
        if hostname == configured or hostname.endswith(f".{configured}"):
            return f".{configured}"
        return None

    def attach_ui_prefs_cookie(self, response: StarletteResponse, request: Request, prefs: object) -> None:
        clean = self.sanitize_ui_prefs(prefs)
        if not clean:
            return
        payload = self._b64(json.dumps(clean, separators=(",", ":")).encode("utf-8"))
        common = {
            "httponly": False,
            "secure": self.secure_cookie(request),
            "samesite": "lax",
            "path": "/",
        }
        response.set_cookie(self.UI_PREFS_COOKIE, payload, max_age=120, **common)
        shared_kwargs = dict(common)
        domain = self.ui_prefs_cookie_domain(request)
        if domain:
            shared_kwargs["domain"] = domain
        response.set_cookie(
            self.SHARED_UI_PREFS_COOKIE,
            payload,
            max_age=31536000,
            **shared_kwargs,
        )

    def request_origin(self, request: Request) -> str:
        host = (request.headers.get("Host") or request.url.netloc or "").strip()
        forwarded = request.headers.get("X-Forwarded-Proto", "").split(",", 1)[0].strip().lower()
        scheme = forwarded or request.url.scheme or "http"
        hostname = host.split(":", 1)[0].strip("[]").lower()
        candidates = [
            self.normalize_origin(f"{scheme}://{host}"),
            self.normalize_origin(f"https://{host}"),
            self.normalize_origin(f"http://{host}"),
            self.normalize_origin(f"https://{hostname}"),
            self.normalize_origin(f"http://{hostname}:3000"),
        ]
        try:
            audiences = self.handoff_audiences()
        except HTTPException:
            audiences = set()
        for origin in candidates:
            if origin and origin in audiences:
                return origin
        return next((origin for origin in candidates if origin), "")

    @staticmethod
    def normalize_origin(value: str) -> str:
        raw = str(value or "").strip()
        if not raw:
            return ""
        parsed = urlparse(raw if "://" in raw else f"https://{raw}")
        scheme = (parsed.scheme or "https").lower()
        host = (parsed.hostname or "").lower()
        if not host:
            return ""
        port = parsed.port
        if port and not ((scheme == "https" and port == 443) or (scheme == "http" and port == 80)):
            return f"{scheme}://{host}:{port}"
        return f"{scheme}://{host}"

    @staticmethod
    def sanitize_next(value: str) -> str:
        raw = str(value or "").strip() or "/mini"
        if not raw.startswith("/") or raw.startswith("//") or "\\" in raw or "://" in raw:
            return "/mini"
        return raw

    def _handoff_secret(self) -> bytes:
        env = str(os.environ.get("PORTAL_HANDOFF_SECRET") or "").strip()
        if env:
            value = env
        else:
            try:
                value = self.handoff_secret_file.read_text(encoding="utf-8").strip()
            except FileNotFoundError as exc:
                raise HTTPException(status_code=503, detail="host handoff is not configured") from exc
        if len(value) < 32:
            raise HTTPException(status_code=500, detail="handoff secret is too short")
        return value.encode("utf-8")

    def handoff_audiences(self) -> set[str]:
        try:
            payload = json.loads(self.devices_file.read_text(encoding="utf-8"))
        except (FileNotFoundError, OSError, ValueError, json.JSONDecodeError) as exc:
            raise HTTPException(status_code=503, detail="host directory missing") from exc
        origins: set[str] = set()
        devices = payload.get("devices") if isinstance(payload, dict) else None
        if not isinstance(devices, list):
            return origins
        for device in devices:
            if not isinstance(device, dict):
                continue
            for key in ("lan", "wan"):
                origin = self.normalize_origin(str(device.get(key) or ""))
                if origin:
                    origins.add(origin)
            hosts = device.get("hosts") or []
            if not isinstance(hosts, list):
                continue
            for host in hosts:
                name = str(host or "").strip().lower()
                if not name:
                    continue
                try:
                    ipaddress.ip_address(name)
                    origin = self.normalize_origin(f"http://{name}:3000")
                except ValueError:
                    origin = self.normalize_origin(f"https://{name}")
                if origin:
                    origins.add(origin)
        return origins

    def _load_handoff_used(self, now: int) -> tuple[dict[str, int], bool]:
        try:
            payload = json.loads(self.handoff_used_file.read_text(encoding="utf-8"))
        except (FileNotFoundError, OSError, ValueError, json.JSONDecodeError):
            payload = {}
        used: dict[str, int] = {}
        changed = False
        source = payload.get("used") if isinstance(payload, dict) else {}
        if isinstance(source, dict):
            for nonce, expiry in source.items():
                try:
                    expiry_int = int(expiry)
                except (TypeError, ValueError):
                    changed = True
                    continue
                if expiry_int < now or not isinstance(nonce, str) or not nonce:
                    changed = True
                    continue
                used[nonce] = expiry_int
        elif source:
            changed = True
        return used, changed

    def _write_handoff_used(self, used: dict[str, int]) -> None:
        self.handoff_used_file.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.handoff_used_file.with_name(
            f".{self.handoff_used_file.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp"
        )
        try:
            temporary.write_text(json.dumps({"used": used}, separators=(",", ":")) + "\n", encoding="utf-8")
            temporary.chmod(0o600)
            os.replace(temporary, self.handoff_used_file)
        finally:
            temporary.unlink(missing_ok=True)

    def make_handoff_ticket(
        self,
        *,
        audience: str,
        next_path: str,
        prefs: object | None = None,
        now: int | None = None,
    ) -> str:
        current = int(now if now is not None else datetime.now(timezone.utc).timestamp())
        payload = {
            "iat": current,
            "exp": current + self.handoff_seconds,
            "nonce": secrets.token_urlsafe(18),
            "aud": self.normalize_origin(audience),
            "next": self.sanitize_next(next_path),
            "v": 1,
        }
        clean_prefs = self.sanitize_ui_prefs(prefs or {})
        if clean_prefs:
            payload["prefs"] = clean_prefs
        if not payload["aud"]:
            raise HTTPException(status_code=400, detail="unknown handoff audience")
        body = self._b64(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        signature = self._b64(hmac.new(self._handoff_secret(), body.encode("ascii"), hashlib.sha256).digest())
        return f"{body}.{signature}"

    def consume_handoff_ticket(self, ticket: str | None, *, audience: str, now: int | None = None) -> dict | None:
        if not ticket or "." not in ticket:
            return None
        current = int(now if now is not None else datetime.now(timezone.utc).timestamp())
        expected_audience = self.normalize_origin(audience)
        if not expected_audience:
            return None
        body, signature = ticket.rsplit(".", 1)
        try:
            expected = self._b64(hmac.new(self._handoff_secret(), body.encode("ascii"), hashlib.sha256).digest())
        except HTTPException:
            return None
        if not hmac.compare_digest(signature, expected):
            return None
        try:
            payload = json.loads(self._unb64(body).decode("utf-8"))
            expiry = int(payload.get("exp") or 0)
        except (ValueError, TypeError, json.JSONDecodeError, UnicodeDecodeError):
            return None
        if not isinstance(payload, dict) or expiry < current:
            return None
        nonce = str(payload.get("nonce") or "")
        ticket_audience = self.normalize_origin(str(payload.get("aud") or ""))
        if not nonce or ticket_audience != expected_audience or int(payload.get("v") or 0) != 1:
            return None
        with self._session_lock:
            used, _changed = self._load_handoff_used(current)
            if nonce in used:
                return None
            used[nonce] = expiry
            self._write_handoff_used(used)
        payload["next"] = self.sanitize_next(str(payload.get("next") or "/mini"))
        payload["aud"] = ticket_audience
        payload["prefs"] = self.sanitize_ui_prefs(payload.get("prefs") or {})
        return payload

    @staticmethod
    def secure_cookie(request: Request) -> bool:
        forwarded = request.headers.get("X-Forwarded-Proto", "").split(",", 1)[0].strip().lower()
        scheme = forwarded or request.url.scheme
        host = (request.headers.get("Host") or "").split(":", 1)[0].strip("[]").lower()
        local = host == "localhost"
        try:
            ip = ipaddress.ip_address(host)
            local = ip.is_private or ip.is_loopback or ip.is_link_local
        except ValueError:
            pass
        return not (scheme != "https" and local)


portal_auth = PortalAuth()


__all__ = ["PortalAuth", "portal_auth"]
