"""Authenticated file browsing routes confined to FILE_ROOT."""

from __future__ import annotations

import mimetypes
import os
import secrets
import stat
from datetime import datetime, timedelta, timezone
from pathlib import Path

import markdown
from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse

from core.config import get_settings
from core.security import path_within


HIDDEN = frozenset({".git", ".DS_Store", "__pycache__", ".venv", "node_modules", ".mypy_cache", ".pytest_cache"})
MAX_UPLOAD = 50 * 1024 * 1024
TZ = timezone(timedelta(hours=8))


def build_files_router() -> APIRouter:
    router = APIRouter(tags=["files"])
    root = get_settings().file_root

    def safe_path(relative: str) -> Path:
        target = (root / relative).resolve() if relative else root
        if not path_within(target, root):
            raise HTTPException(status_code=403, detail="path traversal blocked")
        return target

    def file_info(path: Path) -> dict:
        stat = path.stat()
        return {
            "name": path.name,
            "type": "dir" if path.is_dir() else "file",
            "size": None if path.is_dir() else stat.st_size,
            "mtime": datetime.fromtimestamp(stat.st_mtime, tz=TZ).strftime("%Y-%m-%d %H:%M"),
            "mtime_ts": int(stat.st_mtime),
        }

    @router.get("/ls")
    def list_directory(path: str = Query(default="")):
        target = safe_path(path)
        if not target.exists():
            raise HTTPException(status_code=404, detail="not found")
        if not target.is_dir():
            raise HTTPException(status_code=400, detail="not a directory")
        items = []
        for child in sorted(target.iterdir(), key=lambda item: (not item.is_dir(), item.name.casefold())):
            if child.name.startswith(".") or child.name in HIDDEN:
                continue
            try:
                items.append(file_info(child))
            except (PermissionError, OSError):
                continue
        relative = str(target.relative_to(root))
        return {"items": items, "path": "" if relative == "." else relative}

    @router.get("/read")
    def read_file(path: str = Query(...)):
        target = safe_path(path)
        if not target.exists():
            raise HTTPException(status_code=404, detail="not found")
        if target.is_dir():
            raise HTTPException(status_code=400, detail="is a directory")
        suffix = target.suffix.lower()
        if suffix in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico"}:
            media_type = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
            headers = {"X-Content-Type-Options": "nosniff"}
            if suffix == ".svg":
                headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
            return FileResponse(target, media_type=media_type, headers=headers)
        raw = target.read_text(encoding="utf-8", errors="replace")
        if suffix == ".md":
            html = markdown.markdown(raw, extensions=["tables", "fenced_code", "codehilite", "toc"])
            return {"html": html, "raw": raw, "name": target.name}
        return {"raw": raw, "name": target.name}

    @router.get("/download")
    def download(path: str = Query(...)):
        target = safe_path(path)
        if not target.is_file():
            raise HTTPException(status_code=404, detail="file not found")
        return FileResponse(
            target,
            media_type=mimetypes.guess_type(str(target))[0] or "application/octet-stream",
            filename=target.name,
        )

    @router.post("/upload")
    async def upload(path: str = Form(default=""), file: UploadFile = File(...)):
        target_dir = safe_path(path)
        if not target_dir.is_dir():
            raise HTTPException(status_code=400, detail="target is not a directory")
        filename = Path(file.filename or "").name
        if not filename or filename.startswith("."):
            raise HTTPException(status_code=400, detail="invalid filename")
        temporary = f".upload-{secrets.token_hex(12)}.tmp"
        directory_fd = os.open(target_dir, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        temporary_fd: int | None = None
        total = 0
        try:
            temporary_fd = os.open(
                temporary,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0),
                0o600,
                dir_fd=directory_fd,
            )
            with os.fdopen(temporary_fd, "wb", closefd=True) as output:
                temporary_fd = None
                while chunk := await file.read(1024 * 1024):
                    total += len(chunk)
                    if total > MAX_UPLOAD:
                        raise HTTPException(status_code=413, detail="file too large (max 50MB)")
                    output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
            os.chmod(temporary, 0o644, dir_fd=directory_fd, follow_symlinks=False)
            os.replace(temporary, filename, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
        finally:
            if temporary_fd is not None:
                os.close(temporary_fd)
            try:
                os.unlink(temporary, dir_fd=directory_fd)
            except FileNotFoundError:
                pass
            os.close(directory_fd)
        destination = target_dir / filename
        relative = str(destination.relative_to(root))
        return {"ok": True, "name": filename, "path": relative, "rel_path": relative, "abs_path": str(destination)}

    @router.delete("/rm")
    def remove(path: str = Query(...)):
        # Resolve the parent for confinement, never dereference the selected
        # directory entry: deleting a symlink must not delete its target.
        candidate = root / path
        if candidate.name in {"", ".", ".."} or candidate == root:
            raise HTTPException(status_code=403, detail="cannot delete root")
        parent = candidate.parent.resolve()
        canonical_root = root.resolve()
        if not path_within(parent, canonical_root):
            raise HTTPException(status_code=403, detail="path traversal blocked")
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        fd = os.open(canonical_root, flags)
        try:
            for part in parent.relative_to(canonical_root).parts:
                next_fd = os.open(part, flags, dir_fd=fd)
                os.close(fd)
                fd = next_fd
            info = os.stat(candidate.name, dir_fd=fd, follow_symlinks=False)
            if stat.S_ISDIR(info.st_mode):
                os.rmdir(candidate.name, dir_fd=fd)
            else:
                os.unlink(candidate.name, dir_fd=fd)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="not found") from exc
        except OSError as exc:
            raise HTTPException(status_code=400, detail="directory not empty or path changed") from exc
        finally:
            os.close(fd)
        return {"ok": True}

    @router.post("/mkdir")
    def make_directory(body: dict):
        relative = str(body.get("path") or "")
        if not relative:
            raise HTTPException(status_code=400, detail="path required")
        target = safe_path(relative)
        if target.exists():
            raise HTTPException(status_code=409, detail="already exists")
        target.mkdir(parents=True, exist_ok=False)
        return {"ok": True, "path": str(target.relative_to(root))}

    return router


__all__ = ["build_files_router"]
