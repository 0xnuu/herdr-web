"""Read SuperGrok / Heavy weekly usage from the same billing API as `/usage`."""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

import httpx


BILLING_CREDITS_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits"
DEFAULT_OIDC_ISSUER = "https://auth.x.ai"
USAGE_TZ = "Asia/Shanghai"
REFRESH_SKEW_SECONDS = 300
REQUEST_TIMEOUT_SECONDS = 15.0
USER_AGENT = "remote-code-grok-usage/1.0"


class GrokUsageError(Exception):
    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def grok_home() -> Path:
    raw = str(os.environ.get("GROK_HOME") or "").strip()
    if raw:
        return Path(raw).expanduser()
    return Path.home() / ".grok"


def grok_auth_path(home: Path | None = None) -> Path:
    return (home or grok_home()) / "auth.json"


def _parse_iso(raw: str | None) -> datetime | None:
    text = str(raw or "").strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _format_expires_at(value: datetime) -> str:
    utc = value.astimezone(timezone.utc)
    return utc.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _format_reset(raw: str | None, tz_name: str = USAGE_TZ) -> str:
    parsed = _parse_iso(raw)
    if parsed is None:
        return ""
    try:
        local = parsed.astimezone(ZoneInfo(tz_name))
    except Exception:  # noqa: BLE001
        local = parsed.astimezone(timezone.utc)
        tz_name = "UTC"
    return local.strftime(f"%b %d, %I:%M%p ({tz_name})")


def _render_bar(pct: float, width: int = 40) -> str:
    bounded = max(0, min(100, int(round(float(pct)))))
    filled = bounded * width // 100
    return ("█" * filled) + (" " * (width - filled))


def _as_percent(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        pct = float(value)
    except (TypeError, ValueError):
        return None
    if pct != pct:  # NaN
        return None
    return max(0.0, min(100.0, pct))


def load_grok_session(auth_path: Path | None = None) -> dict[str, Any]:
    path = auth_path or grok_auth_path()
    if not path.is_file():
        raise GrokUsageError("未找到 Grok 登录，请先运行 grok login")
    try:
        root = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise GrokUsageError("无法读取 Grok 登录状态") from exc
    if not isinstance(root, dict):
        raise GrokUsageError("Grok 登录文件格式无效")
    for entry_key, entry in root.items():
        if not isinstance(entry, dict):
            continue
        token = str(entry.get("key") or "").strip()
        if not token:
            continue
        return {
            "entry_key": str(entry_key),
            "token": token,
            "refresh_token": str(entry.get("refresh_token") or "").strip(),
            "expires_at": str(entry.get("expires_at") or "").strip(),
            "oidc_issuer": str(entry.get("oidc_issuer") or DEFAULT_OIDC_ISSUER).rstrip("/"),
            "oidc_client_id": str(entry.get("oidc_client_id") or "").strip(),
            "auth_path": path,
        }
    raise GrokUsageError("Grok 登录文件里没有可用会话")


def session_needs_refresh(session: dict[str, Any], *, now: datetime | None = None, skew_seconds: int = REFRESH_SKEW_SECONDS) -> bool:
    expires = _parse_iso(str(session.get("expires_at") or ""))
    if expires is None:
        return True
    current = now or datetime.now(timezone.utc)
    return expires <= current + timedelta(seconds=max(0, int(skew_seconds)))


def persist_grok_tokens(
    session: dict[str, Any],
    *,
    access_token: str,
    refresh_token: str,
    expires_at: datetime,
    auth_path: Path | None = None,
) -> None:
    path = Path(auth_path or session.get("auth_path") or grok_auth_path())
    entry_key = str(session.get("entry_key") or "")
    if not entry_key or not path.is_file():
        raise GrokUsageError("无法写回 Grok 登录状态")
    try:
        root = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise GrokUsageError("无法写回 Grok 登录状态") from exc
    entry = root.get(entry_key) if isinstance(root, dict) else None
    if not isinstance(entry, dict):
        raise GrokUsageError("无法写回 Grok 登录状态")
    entry["key"] = access_token
    entry["refresh_token"] = refresh_token
    entry["expires_at"] = _format_expires_at(expires_at)
    root[entry_key] = entry
    payload = json.dumps(root, indent=2, ensure_ascii=False) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=".auth.json.", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, path)
        os.chmod(path, 0o600)
    except OSError as exc:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise GrokUsageError("无法写回 Grok 登录状态") from exc


def refresh_grok_session(
    session: dict[str, Any],
    *,
    client: httpx.Client | None = None,
    persist: bool = True,
) -> dict[str, Any]:
    refresh_token = str(session.get("refresh_token") or "").strip()
    client_id = str(session.get("oidc_client_id") or "").strip()
    issuer = str(session.get("oidc_issuer") or DEFAULT_OIDC_ISSUER).rstrip("/")
    if not refresh_token or not client_id:
        raise GrokUsageError("Grok 登录已过期，请重新运行 grok login")
    owns_client = client is None
    http = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS, follow_redirects=False, trust_env=True)
    try:
        response = http.post(
            f"{issuer}/oauth2/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": refresh_token,
                "client_id": client_id,
            },
            headers={
                "Accept": "application/json",
                "User-Agent": USER_AGENT,
            },
        )
    except httpx.HTTPError as exc:
        raise GrokUsageError("Grok 登录刷新失败") from exc
    finally:
        if owns_client:
            http.close()
    if response.status_code in {400, 401}:
        raise GrokUsageError("Grok 登录已过期，请重新运行 grok login")
    if response.status_code >= 400:
        raise GrokUsageError("Grok 登录刷新失败")
    try:
        payload = response.json()
    except ValueError as exc:
        raise GrokUsageError("Grok 登录刷新失败") from exc
    access_token = str((payload or {}).get("access_token") or "").strip()
    if not access_token:
        raise GrokUsageError("Grok 登录刷新失败")
    next_refresh = str(payload.get("refresh_token") or "").strip() or refresh_token
    expires_in = payload.get("expires_in")
    try:
        seconds = float(expires_in)
    except (TypeError, ValueError):
        seconds = 21600.0
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=max(60.0, seconds))
    updated = dict(session)
    updated["token"] = access_token
    updated["refresh_token"] = next_refresh
    updated["expires_at"] = _format_expires_at(expires_at)
    if persist:
        persist_grok_tokens(
            updated,
            access_token=access_token,
            refresh_token=next_refresh,
            expires_at=expires_at,
        )
    return updated


def fetch_grok_billing(token: str, *, client: httpx.Client | None = None) -> dict[str, Any]:
    if not str(token or "").strip():
        raise GrokUsageError("Grok 登录不可用")
    owns_client = client is None
    http = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS, follow_redirects=False, trust_env=True)
    try:
        response = http.get(
            BILLING_CREDITS_URL,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
                "User-Agent": USER_AGENT,
            },
        )
    except httpx.HTTPError as exc:
        raise GrokUsageError("Grok Usage 查询失败") from exc
    finally:
        if owns_client:
            http.close()
    if response.status_code in {401, 403}:
        raise GrokUsageError("unauthorized")
    if response.status_code >= 400:
        raise GrokUsageError("Grok Usage 查询失败")
    try:
        payload = response.json()
    except ValueError as exc:
        raise GrokUsageError("Grok Usage 返回无效数据") from exc
    if not isinstance(payload, dict):
        raise GrokUsageError("Grok Usage 返回无效数据")
    return payload


def format_grok_usage_output(payload: dict[str, Any], *, tz_name: str = USAGE_TZ) -> str:
    config = payload.get("config") if isinstance(payload, dict) else None
    if not isinstance(config, dict):
        config = payload if isinstance(payload, dict) else {}
    period = config.get("currentPeriod") if isinstance(config.get("currentPeriod"), dict) else {}
    reset = _format_reset(
        str(period.get("end") or config.get("billingPeriodEnd") or ""),
        tz_name,
    )
    lines = ["Grok Usage", "-----------"]
    weekly = _as_percent(config.get("creditUsagePercent"))
    if weekly is not None:
        lines.extend([
            "Current week",
            f"  {_render_bar(weekly)}  {int(round(weekly))}% used",
        ])
        if reset:
            lines.append(f"  Resets {reset}")
        lines.append("")
    return "\n".join(lines).rstrip() + ("\n" if lines else "")


def collect_grok_usage(
    *,
    auth_path: Path | None = None,
    now: datetime | None = None,
    billing_get: Callable[[str], dict[str, Any]] | None = None,
    refresher: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
) -> dict[str, str | bool]:
    try:
        session = load_grok_session(auth_path)
        do_refresh = refresher or refresh_grok_session
        if session_needs_refresh(session, now=now):
            session = do_refresh(session)
        fetch = billing_get or fetch_grok_billing
        try:
            payload = fetch(str(session.get("token") or ""))
        except GrokUsageError as exc:
            if exc.message != "unauthorized":
                raise
            session = do_refresh(session)
            payload = fetch(str(session.get("token") or ""))
        output = format_grok_usage_output(payload)
        if "% used" not in output:
            return {"ok": False, "output": output, "error": "未返回可用窗口"}
        return {"ok": True, "output": output, "error": ""}
    except GrokUsageError as exc:
        return {"ok": False, "output": "", "error": exc.message}


__all__ = [
    "BILLING_CREDITS_URL",
    "GrokUsageError",
    "collect_grok_usage",
    "fetch_grok_billing",
    "format_grok_usage_output",
    "grok_auth_path",
    "load_grok_session",
    "persist_grok_tokens",
    "refresh_grok_session",
    "session_needs_refresh",
]
