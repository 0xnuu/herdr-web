"""Local account identity matching for quota display."""
import base64
import hashlib
import json
from pathlib import Path


def codex_quota_account() -> str:
    """Non-secret fingerprint of the locally selected ChatGPT billing identity.

    Decode only a local token claim for display matching, never authentication.
    API-key accounts must not borrow a ChatGPT subscription allowance.
    """
    try:
        auth = json.loads((Path.home() / ".codex" / "auth.json").read_text())
        if auth.get("OPENAI_API_KEY") or auth.get("auth_mode") not in {None, "chatgpt"}:
            return ""
        token = str((auth.get("tokens") or {}).get("id_token") or "")
        part = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
        email = str(claims.get("email") or "").strip().lower()
        return hashlib.sha256(email.encode()).hexdigest() if "@" in email else ""
    except (OSError, ValueError, IndexError, TypeError, AttributeError):
        return ""


