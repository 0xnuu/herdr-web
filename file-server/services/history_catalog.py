"""List recoverable CLI sessions for a working directory."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlparse

from agent_backends.grok_contract import grok_resume_command


def _norm_cwd(cwd: str) -> str:
    try:
        return str(Path(cwd).expanduser().resolve())
    except OSError:
        return str(cwd or "").strip()


def _title_from_text(text: str, limit: int = 72) -> str:
    cleaned = " ".join(str(text or "").split())
    if not cleaned:
        return ""
    return cleaned if len(cleaned) <= limit else cleaned[: limit - 1] + "…"


def list_codex_sessions(cwd: str, *, limit: int = 40) -> list[dict]:
    root = Path("~/.codex/sessions").expanduser()
    if not root.is_dir():
        return []
    expected = _norm_cwd(cwd)
    names: dict[str, str] = {}
    index = Path("~/.codex/session_index.jsonl").expanduser()
    if index.is_file():
        try:
            for line in index.read_text(encoding="utf-8", errors="replace").splitlines()[-2000:]:
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                sid = str(row.get("id") or row.get("session_id") or "")
                title = str(row.get("thread_name") or row.get("title") or "")
                if sid and title:
                    names[sid] = title
        except OSError:
            pass

    hits: list[dict] = []
    files = sorted(root.glob("*/*/*/rollout-*.jsonl"), key=lambda p: p.stat().st_mtime_ns, reverse=True)
    for path in files[:800]:
        try:
            session_id = ""
            session_cwd = ""
            first_user = ""
            with path.open("r", encoding="utf-8", errors="replace") as handle:
                for _ in range(40):
                    line = handle.readline()
                    if not line:
                        break
                    try:
                        record = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
                    rtype = str(record.get("type") or "")
                    ptype = str(payload.get("type") or "")
                    if rtype == "session_meta" or ptype == "session_meta":
                        meta = payload.get("payload") if isinstance(payload.get("payload"), dict) else payload
                        session_id = str(meta.get("id") or session_id)
                        session_cwd = str(meta.get("cwd") or session_cwd)
                    if not first_user and rtype == "event_msg" and ptype == "user_message":
                        first_user = str(payload.get("message") or payload.get("text") or "")
                    if not first_user and rtype == "response_item" and ptype == "message" and payload.get("role") == "user":
                        content = payload.get("content")
                        if isinstance(content, list):
                            first_user = "\n".join(
                                str(item.get("text") or "")
                                for item in content
                                if isinstance(item, dict) and item.get("type") == "input_text"
                            )
            if not session_cwd:
                continue
            if _norm_cwd(session_cwd) != expected:
                continue
            mtime = path.stat().st_mtime
            sid = session_id or path.stem
            title = names.get(sid) or _title_from_text(first_user) or sid[:18]
            hits.append({
                "backend": "codex",
                "session_id": sid,
                "title": title,
                "cwd": session_cwd,
                "mtime": mtime,
                "path": str(path),
                "resume_command": f"codex resume {sid}" if session_id else "codex",
            })
            if len(hits) >= limit:
                break
        except OSError:
            continue
    return hits


def _claude_project_dir(cwd: str) -> Path | None:
    # Claude encodes cwd as /Users/foo/bar -> -Users-foo-bar
    encoded = cwd.replace("/", "-")
    if not encoded.startswith("-"):
        encoded = "-" + encoded.lstrip("-")
    root = Path("~/.claude/projects").expanduser()
    candidate = root / encoded
    if candidate.is_dir():
        return candidate
    # fuzzy: find project dir whose jsonl header matches cwd
    if not root.is_dir():
        return None
    expected = _norm_cwd(cwd)
    for path in root.iterdir():
        if not path.is_dir():
            continue
        for jsonl in sorted(path.glob("*.jsonl"), key=lambda p: p.stat().st_mtime_ns, reverse=True)[:3]:
            try:
                with jsonl.open("r", encoding="utf-8", errors="replace") as handle:
                    for _ in range(20):
                        line = handle.readline()
                        if not line:
                            break
                        try:
                            record = json.loads(line)
                        except json.JSONDecodeError:
                            continue
                        if str(record.get("cwd") or "") and _norm_cwd(str(record.get("cwd"))) == expected:
                            return path
            except OSError:
                continue
    return None


def list_claude_sessions(cwd: str, *, limit: int = 40) -> list[dict]:
    expected = _norm_cwd(cwd)
    project = _claude_project_dir(expected)
    if project is None:
        return []
    names: dict[str, str] = {}
    name_file = Path("~/.claude/session-names.json").expanduser()
    if name_file.is_file():
        try:
            payload = json.loads(name_file.read_text(encoding="utf-8"))
            if isinstance(payload, dict):
                names = {str(k): str(v) for k, v in payload.items()}
        except (OSError, json.JSONDecodeError):
            pass
    hits: list[dict] = []
    files = sorted(project.glob("*.jsonl"), key=lambda p: p.stat().st_mtime_ns, reverse=True)
    for path in files[:200]:
        try:
            session_id = path.stem
            session_cwd = ""
            first_user = ""
            with path.open("r", encoding="utf-8", errors="replace") as handle:
                for _ in range(30):
                    line = handle.readline()
                    if not line:
                        break
                    try:
                        record = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not session_cwd and record.get("cwd"):
                        session_cwd = str(record.get("cwd"))
                    if record.get("type") == "user" and not first_user:
                        msg = record.get("message") if isinstance(record.get("message"), dict) else {}
                        content = msg.get("content")
                        if isinstance(content, str):
                            first_user = content
                        elif isinstance(content, list):
                            first_user = "\n".join(
                                str(item.get("text") or "")
                                for item in content
                                if isinstance(item, dict) and item.get("type") == "text"
                            )
            if session_cwd and _norm_cwd(session_cwd) != expected:
                continue
            mtime = path.stat().st_mtime
            title = names.get(session_id) or _title_from_text(first_user) or session_id[:18]
            hits.append({
                "backend": "claude",
                "session_id": session_id,
                "title": title,
                "cwd": session_cwd or expected,
                "mtime": mtime,
                "path": str(path),
                "resume_command": f"claude --resume {session_id}",
            })
            if len(hits) >= limit:
                break
        except OSError:
            continue
    return hits


def list_grok_sessions(cwd: str, *, limit: int = 40) -> list[dict]:
    root = Path("~/.grok").expanduser()
    if not root.is_dir():
        return []
    expected = _norm_cwd(cwd)
    hits: list[dict] = []
    # Prefer chat_history.jsonl under session dirs; also scan shallow jsonl
    candidates = list(root.glob("**/chat_history.jsonl")) + list(root.glob("**/*.jsonl"))
    candidates = sorted({p.resolve() for p in candidates if p.is_file()}, key=lambda p: p.stat().st_mtime_ns, reverse=True)
    seen: set[str] = set()
    for path in candidates[:400]:
        key = str(path)
        if key in seen:
            continue
        seen.add(key)
        try:
            session_cwd = ""
            first_user = ""
            with path.open("r", encoding="utf-8", errors="replace") as handle:
                for _ in range(40):
                    line = handle.readline()
                    if not line:
                        break
                    try:
                        record = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    for field in ("cwd", "working_directory", "workspace"):
                        if record.get(field):
                            session_cwd = str(record.get(field))
                            break
                    role = str(record.get("role") or record.get("type") or "").lower()
                    text = str(record.get("text") or record.get("content") or "")
                    if role in {"user", "human"} and text and not first_user:
                        first_user = text
            if session_cwd and _norm_cwd(session_cwd) != expected:
                continue
            if not session_cwd:
                # no cwd marker — skip to avoid false positives
                continue
            mtime = path.stat().st_mtime
            sid = path.parent.name if path.name == "chat_history.jsonl" else path.stem
            try:
                resume_command = grok_resume_command(sid)
            except ValueError:
                continue
            hits.append({
                "backend": "grok",
                "session_id": sid,
                "title": _title_from_text(first_user) or sid[:18],
                "cwd": session_cwd,
                "mtime": mtime,
                "path": str(path),
                "resume_command": resume_command,
            })
            if len(hits) >= limit:
                break
        except OSError:
            continue
    return hits


def list_cursor_sessions(cwd: str, *, limit: int = 40) -> list[dict]:
    """Bounded catalog of cursor-agent conversations for this exact cwd.

    ``~/.cursor/chats`` keys folders by md5 of the launch path, so the hash
    directory itself is the cwd equality proof; ``meta.json`` carries the
    original cwd, title, and timestamps.
    """
    from agent_backends.cursor import BACKEND as cursor_backend, _cursor_home, _cwd_hash_candidates

    hits: list[dict] = []
    chats_root = _cursor_home() / "chats"
    for digest in _cwd_hash_candidates(cwd):
        base = chats_root / digest
        if not base.is_dir():
            continue
        try:
            children = list(base.iterdir())
        except OSError:
            continue
        for child in children:
            meta_path = child / "meta.json"
            if not child.is_dir() or not meta_path.is_file():
                continue
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8", errors="replace") or "{}")
            except (OSError, json.JSONDecodeError):
                continue
            if not isinstance(meta, dict) or not meta.get("hasConversation"):
                continue
            try:
                resume_command = cursor_backend.build_resume_command(child.name)
            except ValueError:
                continue
            updated_ms = float(meta.get("updatedAtMs") or meta.get("createdAtMs") or 0)
            hits.append({
                "backend": "cursor",
                "session_id": child.name,
                "title": str(meta.get("title") or "").strip() or child.name[:18],
                "cwd": str(meta.get("cwd") or cwd),
                "mtime": updated_ms / 1000.0,
                "path": str(meta_path),
                "resume_command": resume_command,
            })
    hits.sort(key=lambda item: item["mtime"], reverse=True)
    return hits[:limit]


def list_kimi_sessions(cwd: str, *, limit: int = 40) -> list[dict]:
    """List indexed Kimi sessions whose self-described cwd matches exactly."""
    from agent_backends.kimi import BACKEND as kimi_backend, read_kimi_session_index

    expected = _norm_cwd(cwd)
    hits: list[dict] = []
    for entry in read_kimi_session_index().values():
        session_id = str(entry.get("session_id") or "")
        session_dir = Path(entry["session_dir"])
        state = entry.get("state") if isinstance(entry.get("state"), dict) else {}
        work_dir = str(entry.get("work_dir") or "")
        if not work_dir or _norm_cwd(work_dir) != expected:
            continue
        wire = session_dir / "agents" / "main" / "wire.jsonl"
        if not wire.is_file():
            continue
        try:
            mtime = max(wire.stat().st_mtime, (session_dir / "state.json").stat().st_mtime)
            resume_command = kimi_backend.build_resume_command(session_id)
        except (OSError, ValueError):
            continue
        title = _title_from_text(str(state.get("title") or state.get("lastPrompt") or ""))
        hits.append({
            "backend": "kimi",
            "session_id": session_id,
            "title": title or session_id[:18],
            "cwd": work_dir,
            "mtime": mtime,
            "path": str(wire),
            "resume_command": resume_command,
        })
    hits.sort(key=lambda item: item["mtime"], reverse=True)
    return hits[:limit]


def _parse_iso_mtime(value: object) -> float:
    text = str(value or "").strip()
    if not text:
        return 0.0
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp()
    except ValueError:
        return 0.0


def _agy_workspace_paths(raw_uris: object) -> list[str]:
    if not raw_uris:
        return []
    try:
        items = json.loads(str(raw_uris))
    except (TypeError, ValueError, json.JSONDecodeError):
        return []
    if not isinstance(items, list):
        return []
    paths: list[str] = []
    for item in items:
        uri = str(item or "").strip()
        if not uri:
            continue
        if uri.startswith("file://"):
            uri = unquote(urlparse(uri).path)
        norm = _norm_cwd(uri)
        if norm:
            paths.append(norm)
    return paths


def list_agy_sessions(cwd: str, *, limit: int = 40) -> list[dict]:
    """List agy sessions whose workspace matches cwd exactly.

    Prefer ``conversation_summaries.db`` (complete catalog with titles and
    multi-workspace URIs), then merge any remaining entries from
    ``history.jsonl``.
    """
    from agent_backends.agy import BACKEND as agy_backend, agy_home, _norm_cwd

    home = agy_home()
    norm_target = _norm_cwd(cwd)
    hits: list[dict] = []
    seen_ids: set[str] = set()

    db_path = home / "conversation_summaries.db"
    if db_path.is_file():
        conn = None
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
            rows = conn.execute(
                """
                SELECT conversation_id, title, preview, workspace_uris,
                       last_modified_time, parent_conversation_id
                FROM conversation_summaries
                WHERE COALESCE(parent_conversation_id, '') = ''
                ORDER BY last_modified_time DESC
                LIMIT 500
                """
            ).fetchall()
            for row in rows:
                session_id = str(row[0] or "").strip()
                if not session_id or session_id in seen_ids:
                    continue
                workspaces = _agy_workspace_paths(row[3])
                if norm_target not in workspaces:
                    continue
                brain_dir = home / "brain" / session_id
                if not brain_dir.is_dir():
                    continue
                try:
                    resume_command = agy_backend.build_resume_command(session_id)
                except ValueError:
                    continue
                seen_ids.add(session_id)
                title = _title_from_text(str(row[1] or "") or str(row[2] or "")) or session_id[:18]
                mtime = _parse_iso_mtime(row[4])
                if not mtime:
                    try:
                        mtime = brain_dir.stat().st_mtime
                    except OSError:
                        mtime = 0.0
                hits.append({
                    "backend": "agy",
                    "session_id": session_id,
                    "title": title,
                    "cwd": norm_target,
                    "mtime": mtime,
                    "path": str(brain_dir / ".system_generated" / "logs" / "transcript.jsonl"),
                    "resume_command": resume_command,
                })
                if len(hits) >= limit:
                    break
        except sqlite3.Error:
            pass
        finally:
            if conn is not None:
                conn.close()

    history_file = home / "history.jsonl"
    if len(hits) < limit and history_file.is_file():
        try:
            lines = history_file.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            lines = []
        for line in reversed(lines):
            try:
                record = json.loads(line)
            except Exception:
                continue
            session_id = str(record.get("conversationId") or "").strip()
            ws = _norm_cwd(record.get("workspace") or "")
            if not session_id or session_id in seen_ids or ws != norm_target:
                continue
            brain_dir = home / "brain" / session_id
            if not brain_dir.is_dir():
                continue
            try:
                resume_command = agy_backend.build_resume_command(session_id)
            except ValueError:
                continue
            seen_ids.add(session_id)
            ts = record.get("timestamp")
            mtime = (float(ts) / 1000.0) if isinstance(ts, (int, float)) and ts > 0 else 0.0
            first_prompt = _title_from_text(str(record.get("display") or ""))
            hits.append({
                "backend": "agy",
                "session_id": session_id,
                "title": first_prompt or session_id[:18],
                "cwd": norm_target,
                "mtime": mtime,
                "path": str(brain_dir / ".system_generated" / "logs" / "transcript.jsonl"),
                "resume_command": resume_command,
            })
            if len(hits) >= limit:
                break

    hits.sort(key=lambda item: float(item.get("mtime") or 0.0), reverse=True)
    return hits[:limit]


def list_history_sessions(backend: str, cwd: str, *, limit: int = 40) -> list[dict]:
    backend_id = str(backend or "").strip().lower()
    if backend_id == "opencode":
        from agent_backends.opencode import list_sessions
        return list_sessions(cwd, limit=limit)
    if backend_id == "codex":
        return list_codex_sessions(cwd, limit=limit)
    if backend_id == "claude":
        return list_claude_sessions(cwd, limit=limit)
    if backend_id == "grok":
        return list_grok_sessions(cwd, limit=limit)
    if backend_id == "cursor":
        return list_cursor_sessions(cwd, limit=limit)
    if backend_id == "kimi":
        return list_kimi_sessions(cwd, limit=limit)
    if backend_id in {"agy", "gemini"}:
        return list_agy_sessions(cwd, limit=limit)
    return []


__all__ = ["list_history_sessions"]
