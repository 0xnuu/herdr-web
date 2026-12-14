"""Private durable long-prompt files, outside screenshot cleanup and web serving."""
import os
import re
import tempfile
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile

ARTIFACT_ROOT = Path.home() / "Library/Application Support/remote-code/prompt-artifacts"
NAME = re.compile(r"mini-prompt-\d{14}-[a-z0-9]{6,64}\.txt")
MAX_BYTES = 8 * 1024 * 1024
router = APIRouter(prefix="/prompt-artifacts", tags=["prompts"])


@router.post("")
async def upload_prompt(file: UploadFile = File(...)):
    name = str(file.filename or "")
    if not NAME.fullmatch(name):
        raise HTTPException(status_code=400, detail="invalid prompt filename")
    ARTIFACT_ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = ARTIFACT_ROOT / name
    fd, temp_path = tempfile.mkstemp(prefix=".upload-", dir=ARTIFACT_ROOT)
    temporary = Path(temp_path)
    try:
        with os.fdopen(fd, "wb") as output:
            os.chmod(temporary, 0o600)
            total = 0
            while chunk := await file.read(65536):
                total += len(chunk)
                if total > MAX_BYTES:
                    raise HTTPException(status_code=413, detail="prompt artifact exceeds 8 MiB")
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        # Link creates the final name exclusively. A colliding request can
        # neither replace a queued prompt nor change what its agent will read.
        os.link(temporary, target)
    except FileExistsError as exc:
        raise HTTPException(status_code=409, detail="prompt filename already exists") from exc
    finally:
        temporary.unlink(missing_ok=True)
    return {"ok": True, "name": name, "rel_path": "prompt-artifacts/" + name,
            "path": str(target), "abs_path": str(target), "bytes": total}


@router.delete("/{name}")
def discard_prompt(name: str):
    if not NAME.fullmatch(name):
        raise HTTPException(status_code=400, detail="invalid prompt filename")
    # Called only for definite pre-dispatch failures. Referenced queue inputs
    # remain protected even if another browser tries to discard the same file.
    from services.herdr_queue import _store
    if _store.path.is_file():
        with _store.connection() as conn:
            exists = conn.execute("SELECT 1 FROM queue_items WHERE instr(raw_text,?) > 0 LIMIT 1", (str(ARTIFACT_ROOT / name),)).fetchone()
            if exists:
                raise HTTPException(status_code=409, detail="prompt is referenced by a queue")
    (ARTIFACT_ROOT / name).unlink(missing_ok=True)
    return {"ok": True}


IMAGE_NAME = re.compile(r"terminal-paste-[A-Za-z0-9_-]{32}\.(?:png|jpg|gif|webp|tiff|heic|heif)")


@router.post("/images")
async def upload_image(file: UploadFile = File(...)):
    from services.terminal_image_paste import TerminalImagePasteService, ImagePasteError
    root = ARTIFACT_ROOT / "images"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    service = TerminalImagePasteService(upload_dir=root)
    try:
        result = await service.process_upload(file, "path")
    except ImagePasteError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    path = Path(result["abs_path"])
    path.chmod(0o600)
    return {"ok": True, "name": path.name, "path": str(path), "abs_path": str(path)}


@router.delete("/images/{name}")
def discard_image(name: str):
    if not IMAGE_NAME.fullmatch(name):
        raise HTTPException(status_code=400, detail="invalid image filename")
    path = ARTIFACT_ROOT / "images" / name
    from services.herdr_queue import _store, _LOCK
    with _LOCK:
        if _store.path.is_file():
            with _store.connection() as conn:
                referenced = conn.execute(
                    "SELECT 1 FROM queue_items WHERE instr(raw_text,?) > 0 LIMIT 1", (str(path),)
                ).fetchone()
                if referenced:
                    raise HTTPException(status_code=409, detail="image is referenced by a queue")
        path.unlink(missing_ok=True)
    return {"ok": True}
