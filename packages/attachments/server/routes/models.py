from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import Dict, Optional, List, Any
import hashlib
import logging
import os
import shutil
import platform
import re
from pathlib import Path
import threading
import time

try:
    from huggingface_hub import hf_hub_download, snapshot_download
    HUGGINGFACE_HUB_AVAILABLE = True
except Exception:
    hf_hub_download = None  # type: ignore[assignment]
    snapshot_download = None  # type: ignore[assignment]
    HUGGINGFACE_HUB_AVAILABLE = False

router = APIRouter()


def _debug_log(*parts: Any) -> None:
    logging.getLogger("localscribe.attachments").debug(
        " ".join(str(part) for part in parts)
    )

# --- CONFIGURATION (The "Source of Truth") ---
# Whisper Distil models use Hugging Face hub for download with progress; wheels are in-app.
MODEL_MANIFEST = {
    "whisper-distil-small": {
        "name": "Whisper Distil Small (English)",
        "repo": "distil-whisper/distil-small.en",
        "file": "ggml-distil-small.en.bin",
        "revision": "main",
        "size_mb": 336,
        "description": "Fast local Whisper model for real-time live dictation.",
        "type": "stt"
    },
    "whisper-distil-medium": {
        "name": "Whisper Distil Medium (English)",
        "repo": "distil-whisper/distil-medium.en",
        "file": "ggml-medium-32-2.en.bin",
        "revision": "main",
        "size_mb": 794,
        "description": "Higher-accuracy Whisper for session recordings and Studio workflows.",
        "type": "stt"
    },
    "qwen35-4b": {
        "name": "Qwen 3.5 4B (IQ3_XXS)",
        "repo": "LocalScribe/Qwen3.5-4B-Q4_K_M.gguf",
        "file": "Qwen3.5-4B-IQ3_XXS.gguf",
        "revision": "main",
        "size_bytes": 1984990240,
        "sha256": "fbf6d8bb3227268901f7d4b84f2c842b4f7bc6a14928d075b32cd76ba51a2912",
        "size_mb": 1893,
        "description": "LocalScribe drafting model for notes and reports. Runs locally after download.",
        "type": "llm"
    },
    # Optional add-on that lets the drafting model read pictures. Never downloaded implicitly. The local
    # name must not look like a drafting model, or model scans would offer it as one. The size is also
    # checked in app/src-tauri/src/llm/picture_reader.rs.
    "picture-reader": {
        "name": "Picture reading",
        "repo": "unsloth/Qwen3.5-4B-GGUF",
        "remote_file": "mmproj-F16.gguf",
        "file": "picture-reader-mmproj-F16.gguf",
        "revision": "e87f176479d0855a907a41277aca2f8ee7a09523",
        "size_bytes": 672423616,
        "sha256": "cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864",
        "size_mb": 641,
        "description": "Optional. Lets the drafting model read photos and scans that the standard text reader gets wrong. Runs on this computer.",
        "type": "picture"
    },
    # Optional search model for long attachments. Never downloaded implicitly. Drafting does not use
    # search yet (long attachments are shortened instead), so Settings does not offer this download.
    "retrieval-bge-small": {
        "name": "Document search model",
        "repo": "qdrant/bge-small-en-v1.5-onnx-q",
        "revision": "aa8f8b060edb00e03bfdd08813a2949946c8ba55",
        "is_dir": True,
        "local_dir_name": "bge-small-en-v1.5-onnx-q",
        # Only the files fastembed needs, each pinned by size and sha256.
        "files": [
            {"path": "config.json", "size_bytes": 706,
             "sha256": "13582bcf2effc85b7bf3d3f5532e686bc1c9ce86bb009d10f0ec33cbe92299dd"},
            {"path": "special_tokens_map.json", "size_bytes": 695,
             "sha256": "5d5b662e421ea9fac075174bb0688ee0d9431699900b90662acd44b2a350503a"},
            {"path": "tokenizer_config.json", "size_bytes": 1242,
             "sha256": "0b29c7bfc889e53b36d9dd3e686dd4300f6525110eaa98c76a5dafceb2029f53"},
            {"path": "tokenizer.json", "size_bytes": 711396,
             "sha256": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66"},
            {"path": "model_optimized.onnx", "size_bytes": 66465124,
             "sha256": "51f1bd0addd6e859e42c2c8021a5e5461385bb676a649f4b269aa445449f2431"},
        ],
        "size_mb": 64,
        "description": "Optional. Helps drafts use the right parts of long attachments.",
        "type": "retrieval"
    }
}


def _dir_contains_models(path: Path) -> bool:
    direct_candidates = (
        "Qwen3.5-2B-Q4_K_M.gguf",
        "Qwen3.5-4B-Q4_K_M.gguf",
        "ggml-distil-small.en.bin",
        "ggml-medium-32-2.en.bin",
    )
    for filename in direct_candidates:
        if (path / filename).exists() or (path / "whispercpp" / filename).exists():
            return True

    try:
        return any(child.is_file() and child.suffix.lower() == ".gguf" for child in path.iterdir())
    except Exception:
        return False


def _shared_models_root_candidates() -> List[Path]:
    candidates: List[Path] = []

    appdata = os.getenv("APPDATA", "").strip()
    if appdata:
        candidates.append(Path(appdata) / "com.localscribe.desktop" / "models")

    localappdata = os.getenv("LOCALAPPDATA", "").strip()
    if localappdata:
        candidates.append(Path(localappdata) / "com.localscribe.desktop" / "models")

    home = Path.home()
    candidates.extend([
        home / "AppData" / "Roaming" / "com.localscribe.desktop" / "models",
        home / "AppData" / "Local" / "com.localscribe.desktop" / "models",
    ])

    deduped: List[Path] = []
    seen = set()
    for candidate in candidates:
        key = str(candidate).lower()
        if key in seen:
            continue
        seen.add(key)
        deduped.append(candidate)
    return deduped


def _resolve_models_dir() -> Path:
    # 1) Explicit override always wins.
    env_override = os.getenv("LOCALSCRIBE_MODELS_DIR", "").strip()
    if env_override:
        return Path(env_override)

    # 2) Prefer an existing shared user models dir so packaged MSIX installs reuse
    # the same downloaded model store as prior EXE/dev installs.
    for candidate in _shared_models_root_candidates():
        if _dir_contains_models(candidate):
            return candidate

    # 3) App-data models dir (deterministic, cross-platform).
    app_data_override = os.getenv("LOCALSCRIBE_APP_DATA_DIR", "").strip()
    if app_data_override:
        return Path(app_data_override) / "models"

    localappdata = os.getenv("LOCALAPPDATA", "").strip()
    if localappdata:
        return Path(localappdata) / "com.localscribe.desktop" / "models"

    home = Path.home()
    if os.name == "nt":
        return home / "AppData" / "Local" / "com.localscribe.desktop" / "models"
    if platform.system().lower() == "darwin":
        return home / "Library" / "Application Support" / "com.localscribe.desktop" / "models"

    xdg_data_home = os.getenv("XDG_DATA_HOME", "").strip()
    if xdg_data_home:
        return Path(xdg_data_home) / "com.localscribe.desktop" / "models"

    return home / ".local" / "share" / "com.localscribe.desktop" / "models"


MODELS_DIR = _resolve_models_dir()
if not MODELS_DIR.exists():
    MODELS_DIR.mkdir(parents=True, exist_ok=True)


class ModelStatus(BaseModel):
    id: str
    name: str
    description: str
    size_mb: int
    type: str  # 'llm' or 'stt'
    is_downloaded: bool
    is_verified: bool
    path: Optional[str] = None


class DownloadRequest(BaseModel):
    model_id: str


class LegacyModelCleanupRequest(BaseModel):
    paths: List[str]


class DownloadStatus(BaseModel):
    model_id: str
    status: str
    progress: int
    message: str
    error: Optional[str] = None
    updated_at: float


MODEL_DOWNLOADS: Dict[str, Dict[str, Any]] = {}
MODEL_DOWNLOAD_THREADS: Dict[str, threading.Thread] = {}
MODEL_MONITOR_STOP: Dict[str, threading.Event] = {}
MODEL_MONITOR_THREADS: Dict[str, threading.Thread] = {}
MODEL_CANCEL_FLAGS: Dict[str, threading.Event] = {}
MODEL_UPGRADE_LOCK = threading.Lock()


def _set_download_state(model_id: str, status: str, progress: int, message: str, error: Optional[str] = None):
    MODEL_DOWNLOADS[model_id] = {
        "model_id": model_id,
        "status": status,
        "progress": max(0, min(100, int(progress))),
        "message": message,
        "error": error,
        "updated_at": time.time(),
    }


def _path_size_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    if path.is_file():
        return path.stat().st_size
    total = 0
    for p in path.rglob("*"):
        if p.is_file():
            try:
                total += p.stat().st_size
            except Exception:
                pass
    return total


def _candidate_paths(info: dict, model_id: str) -> List[Path]:
    model_roots: List[Path] = [MODELS_DIR]
    if os.name == "nt":
        model_roots.extend(_shared_models_root_candidates())

    if info.get("is_dir"):
        paths: List[Path] = []
        local_dir_name = info.get("local_dir_name")
        repo_name = str(info.get("repo", "")).split("/")[-1]
        for models_root in model_roots:
            if local_dir_name:
                paths.append(models_root / local_dir_name)
            if repo_name:
                paths.append(models_root / repo_name)
            paths.append(models_root / model_id)
    else:
        paths = []
        for models_root in model_roots:
            paths.append(models_root / info["file"])
            if info.get("type") == "stt":
                paths.append(models_root / "whispercpp" / info["file"])

    deduped: List[Path] = []
    seen = set()
    for p in paths:
        s = str(p)
        if s in seen:
            continue
        seen.add(s)
        deduped.append(p)
    return deduped


def _dir_has_all_files(path: Path, info: dict) -> bool:
    """A folder model with a `files` list counts as installed only when every file is there at its exact size."""
    try:
        return path.is_dir() and all(
            (path / f["path"]).is_file() and (path / f["path"]).stat().st_size == f["size_bytes"]
            for f in info["files"]
        )
    except OSError:
        return False


def _resolve_existing_path(info: dict, model_id: str) -> Optional[Path]:
    for p in _candidate_paths(info, model_id):
        if info.get("files"):
            if _dir_has_all_files(p, info):
                return p
            continue
        if p.exists() and (not info.get("size_bytes") or (p.is_file() and p.stat().st_size == info["size_bytes"])):
            return p
    return None


def _resolve_existing_paths(info: dict, model_id: str) -> List[Path]:
    existing: List[Path] = []
    seen = set()
    for p in _candidate_paths(info, model_id):
        s = str(p)
        if s in seen:
            continue
        seen.add(s)
        if p.exists():
            existing.append(p)
    return existing


def _target_path_for_download(info: dict, model_id: str) -> Path:
    if info.get("is_dir"):
        return MODELS_DIR / info.get("local_dir_name", model_id)
    return MODELS_DIR / info["file"]


def _partial_download_path(info: dict, model_id: str, models_dir: Optional[Path] = None) -> Optional[Path]:
    if info.get("is_dir"):
        return None
    root = models_dir or MODELS_DIR
    return root / f"{info['file']}.downloading"


def _format_download_progress_message(downloaded: int, total: int) -> str:
    downloaded_mb = downloaded / (1024 * 1024)
    total_mb = total / (1024 * 1024)
    return f"Downloading... {downloaded_mb:.1f} MB / {total_mb:.1f} MB"


def _download_worker(model_id: str, info: dict, models_dir: str):
    import requests

    models_dir_path = Path(models_dir)
    # Ensure fallback is at least 1 byte to avoid division by zero
    expected_bytes_fallback = max(1, int(info.get("size_mb", 0)) * 1024 * 1024)

    _debug_log(f"DEBUG: Starting download for {model_id}...")
    _debug_log(f"DEBUG: Info: {info}")
    _debug_log(f"DEBUG: Models dir: {models_dir}")
    _set_download_state(model_id, "downloading", 2, "Starting download...")

    if info.get("is_dir"):
        if not HUGGINGFACE_HUB_AVAILABLE:
            raise RuntimeError("huggingface_hub is not installed in backend runtime")
        target_dir = models_dir_path / info.get("local_dir_name", model_id)
        _set_download_state(model_id, "downloading", 5, "Downloading model files...")
        if info.get("files"):
            # Only the listed files, from the pinned revision, each checked by size and sha256.
            cancel_flag = MODEL_CANCEL_FLAGS.get(model_id)
            total = max(1, sum(f["size_bytes"] for f in info["files"]))
            done = 0
            for f in info["files"]:
                if cancel_flag and cancel_flag.is_set():
                    raise Exception("Download cancelled by user.")
                if not (target_dir / f["path"]).is_file() or (target_dir / f["path"]).stat().st_size != f["size_bytes"]:
                    hf_hub_download(
                        repo_id=info["repo"],
                        filename=f["path"],
                        revision=info["revision"],
                        local_dir=target_dir,
                    )
                done += f["size_bytes"]
                _set_download_state(model_id, "downloading", max(5, int(done * 95 / total)),
                                    _format_download_progress_message(done, total))
            _set_download_state(model_id, "verifying", 98, "Verifying model files...")
            _verify_model_download(target_dir, info)
        else:
            snapshot_download(
                repo_id=info["repo"],
                revision=info.get("revision", "main"),
                local_dir=target_dir,
                local_dir_use_symlinks=False,
            )
    else:
        repo = info["repo"]
        revision = info.get("revision", "main")
        filename = info["file"]
        url = f"https://huggingface.co/{repo}/resolve/{revision}/{info.get('remote_file', filename)}?download=true"

        target_path = models_dir_path / filename
        models_dir_path.mkdir(parents=True, exist_ok=True)
        temp_path = _partial_download_path(info, model_id, models_dir_path)
        if temp_path is None:
            raise RuntimeError("Missing partial-download path for file model")

        headers = {}
        downloaded = 0
        if temp_path.exists():
            downloaded = temp_path.stat().st_size
            headers["Range"] = f"bytes={downloaded}-"
            _debug_log(f"DEBUG: Resuming download from {downloaded} bytes for {model_id}")
            _set_download_state(model_id, "downloading", 3, "Resuming download...")
        else:
            _debug_log(f"DEBUG: Starting new download for {model_id} via {url}")
            _set_download_state(model_id, "downloading", 3, "Connecting to download host...")

        with requests.get(url, stream=True, headers=headers, timeout=30) as r:
            _debug_log(f"DEBUG: Response status {r.status_code} received for {model_id}")
            if r.status_code == 416:
                if temp_path.exists():
                    _debug_log(f"DEBUG: Range request returned 416 for {model_id}; finalizing completed partial file")
                    _verify_model_download(temp_path, info)
                    temp_path.rename(target_path)
                    _set_download_state(model_id, "verifying", 99, "Verifying model files...")
                    return
                raise Exception("Range resume failed and no partial file remained. Please click Resume to try again.")
            r.raise_for_status()

            if r.status_code == 206:
                mode = "ab"
                remaining_bytes = int(r.headers.get("content-length", 0))
                total_bytes = downloaded + remaining_bytes
                _debug_log(f"DEBUG: Resuming download. Remaining: {remaining_bytes} bytes for {model_id}")
                _set_download_state(
                    model_id,
                    "downloading",
                    max(4, int((downloaded / max(1, total_bytes)) * 100)),
                    _format_download_progress_message(downloaded, max(1, total_bytes))
                )
            else:
                mode = "wb"
                if downloaded > 0:
                    _debug_log(f"DEBUG: Download host ignored resume for {model_id}; restarting from the beginning")
                downloaded = 0
                total_bytes = int(r.headers.get("content-length", expected_bytes_fallback))
                _debug_log(f"DEBUG: Starting fresh download. Expected: {total_bytes} bytes for {model_id}")
                _set_download_state(model_id, "downloading", 4, "Downloading model files...")

            cancel_flag = MODEL_CANCEL_FLAGS.get(model_id)

            last_update = time.time()
            chunk_count = 0
            with open(temp_path, mode) as f:
                for chunk in r.iter_content(chunk_size=1024 * 1024):
                    chunk_count += 1
                    if chunk_count % 5 == 0:
                        _debug_log(f"DEBUG: Received {chunk_count} MB for {model_id}...")

                    if cancel_flag and cancel_flag.is_set():
                        raise Exception("Download cancelled by user.")

                    if chunk:
                        f.write(chunk)
                        downloaded += len(chunk)

                        now = time.time()
                        if now - last_update > 0.1 or downloaded == total_bytes:
                            last_update = now
                            estimated = int((downloaded / max(1, total_bytes)) * 100)
                            estimated = max(1, min(100, estimated))

                            state = MODEL_DOWNLOADS.get(model_id) or {}
                            if state.get("status") in {"queued", "downloading"}:
                                _set_download_state(
                                    model_id,
                                    "downloading",
                                    estimated,
                                    _format_download_progress_message(downloaded, max(1, total_bytes))
                                )

        if temp_path.exists():
            _set_download_state(model_id, "verifying", 98, "Verifying model files...")
            _verify_model_download(temp_path, info)
            temp_path.rename(target_path)



def _verify_model_download(path: Path, info: dict):
    if path.is_dir() and info.get("files"):
        for f in info["files"]:
            item = path / f["path"]
            if not item.is_file() or item.stat().st_size != f["size_bytes"] or calculate_sha256(item) != f["sha256"]:
                shutil.rmtree(path, ignore_errors=True)
                raise RuntimeError("Model verification failed. Please download again.")
        return
    expected = info.get("sha256", "")
    if info.get("size_bytes") and path.stat().st_size != info["size_bytes"]:
        path.unlink(missing_ok=True)
        raise RuntimeError("Incomplete model download. Please download again.")
    if len(expected) == 64 and calculate_sha256(path) != expected:
        path.unlink(missing_ok=True)
        raise RuntimeError("Model verification failed. Please download again.")


def _download_worker_wrapper(model_id: str, info: dict, models_dir: str):
    try:
        _download_worker(model_id, info, models_dir)
    except Exception as exc:
        current = MODEL_DOWNLOADS.get(model_id) or {}
        if current.get("status") in {"cancelled", "paused"}:
            return
        message = str(exc).strip() or exc.__class__.__name__
        _set_download_state(model_id, "error", current.get("progress", 0), "Download failed.", message)


def _cleanup_monitor(model_id: str):
    pass


def _finalize_download_if_needed(model_id: str):
    thread = MODEL_DOWNLOAD_THREADS.get(model_id)
    if not thread:
        return
    if thread.is_alive():
        return

    thread.join(timeout=0)
    MODEL_DOWNLOAD_THREADS.pop(model_id, None)
    MODEL_CANCEL_FLAGS.pop(model_id, None)

    current = MODEL_DOWNLOADS.get(model_id) or {}
    status = current.get("status")
    if status in {"cancelled", "paused"}:
        return

    info = MODEL_MANIFEST.get(model_id)
    target_exists = bool(info and _resolve_existing_path(info, model_id))
    if status == "error":
        return
    if target_exists:
        _set_download_state(model_id, "verifying", 98, "Verifying model files...")
        _set_download_state(model_id, "complete", 100, "Download complete.")
    else:
        _set_download_state(model_id, "error", current.get("progress", 0), "Download failed.", "No model files were produced.")


def _start_download(model_id: str, info: dict):
    cancel_flag = threading.Event()
    MODEL_CANCEL_FLAGS[model_id] = cancel_flag

    worker_thread = threading.Thread(
        target=_download_worker_wrapper,
        args=(model_id, info, str(MODELS_DIR)),
        daemon=True
    )
    MODEL_DOWNLOAD_THREADS[model_id] = worker_thread
    worker_thread.start()


def calculate_sha256(file_path: Path) -> str:
    sha256_hash = hashlib.sha256()
    if file_path.is_dir():
        return "dir_hash_placeholder"
    with open(file_path, "rb") as f:
        for byte_block in iter(lambda: f.read(4096), b""):
            sha256_hash.update(byte_block)
    return sha256_hash.hexdigest()


@router.get("/", response_model=List[ModelStatus])
def list_models():
    for model_id in list(MODEL_DOWNLOAD_THREADS.keys()):
        _finalize_download_if_needed(model_id)

    results = []
    for mid, info in MODEL_MANIFEST.items():
        target_path = _resolve_existing_path(info, mid)
        is_downloaded = target_path is not None
        is_verified = bool(is_downloaded)

        results.append(ModelStatus(
            id=mid,
            name=info["name"],
            description=info["description"],
            size_mb=info["size_mb"],
            type=info.get("type", "llm"),
            is_downloaded=is_downloaded,
            is_verified=is_verified,
            path=str(target_path) if target_path else None
        ))
    return results


@router.get("/root")
def get_models_root():
    return {"models_dir": str(MODELS_DIR)}


def _legacy_model_inventory() -> List[dict]:
    """Inventory earlier drafting files only in the existing managed model roots."""
    current = MODEL_MANIFEST["qwen35-4b"]
    roots = {path.parent for path in _candidate_paths(current, "qwen35-4b")}
    found = {}
    for root in roots:
        if not root.is_dir():
            continue
        for path in root.iterdir():
            if (path.is_symlink() or not path.is_file()
                    or path.name.lower() == current["file"].lower()
                    or not re.fullmatch(r"Qwen3(?:\.5)?-(?:2B|4B)-[A-Za-z0-9_]+\.gguf", path.name, re.IGNORECASE)):
                continue
            key = os.path.normcase(os.path.abspath(path))
            found[key] = {"name": path.name, "path": str(path.absolute()),
                          "size_mb": path.stat().st_size / (1024 * 1024)}
    return sorted(found.values(), key=lambda item: item["path"])


@router.get("/upgrade")
def get_model_upgrade():
    return {"legacy_models": _legacy_model_inventory(),
            "replacement_available": _resolve_existing_path(MODEL_MANIFEST["qwen35-4b"], "qwen35-4b") is not None}


@router.post("/upgrade/cleanup")
def cleanup_legacy_models(req: LegacyModelCleanupRequest):
    if not MODEL_UPGRADE_LOCK.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="Wait for the current model removal to finish.")
    try:
        return _cleanup_legacy_models(req)
    finally:
        MODEL_UPGRADE_LOCK.release()


def _cleanup_legacy_models(req: LegacyModelCleanupRequest):
    # Validate the whole selection before deleting anything. Never accept an
    # arbitrary filesystem path or follow a symlink supplied by the caller.
    inventory = {os.path.normcase(os.path.abspath(item["path"])): item for item in _legacy_model_inventory()}
    keys = list(dict.fromkeys(os.path.normcase(os.path.abspath(path)) for path in req.paths))
    if not keys or any(key not in inventory for key in keys):
        raise HTTPException(status_code=400, detail="Select only the older drafting models currently listed in Settings.")
    if (MODEL_DOWNLOADS.get("qwen35-4b") or {}).get("status") in {"queued", "downloading", "verifying"}:
        raise HTTPException(status_code=409, detail="Wait for the new model download to finish before removing older models.")
    info = MODEL_MANIFEST["qwen35-4b"]
    replacement = _resolve_existing_path(info, "qwen35-4b")
    if replacement is None or calculate_sha256(replacement) != info.get("sha256"):
        # Do not use _verify_model_download here: it removes corrupt downloads.
        # A failed cleanup verification must leave all files untouched.
        raise HTTPException(status_code=409, detail="The new model could not be verified. Download it again before removing older models.")
    removed, failed = [], []
    freed_mb = 0.0
    for key in keys:
        item = inventory[key]
        path = Path(item["path"])
        try:
            if path.is_symlink():
                raise OSError("The model path changed. Refresh the model list and try again.")
            path.unlink()
            removed.append(item["path"])
            freed_mb += item["size_mb"]
        except OSError as exc:
            failed.append({"path": item["path"], "error": str(exc)})
    return {"removed_paths": removed, "failed": failed, "freed_mb": freed_mb}


@router.post("/download")
def download_model(req: DownloadRequest):
    if req.model_id not in MODEL_MANIFEST:
        raise HTTPException(status_code=404, detail="Model not found into manifest")

    model_id = req.model_id
    info = MODEL_MANIFEST[model_id]
    _finalize_download_if_needed(model_id)

    if _resolve_existing_path(info, model_id):
        _set_download_state(model_id, "complete", 100, "Model already downloaded.")
        return {"status": "already_exists", "message": "Model already downloaded"}

    existing = MODEL_DOWNLOADS.get(model_id, {})
    if existing.get("status") in {"queued", "downloading", "verifying"} and model_id in MODEL_DOWNLOAD_THREADS:
        return {"status": "in_progress", "message": "Download already in progress"}

    if info.get("size_bytes"):
        partial = _partial_download_path(info, model_id)
        partial_bytes = partial.stat().st_size if partial and partial.is_file() else 0
        required = max(0, info["size_bytes"] - partial_bytes) + 256 * 1024 * 1024
        if shutil.disk_usage(MODELS_DIR).free < required:
            raise HTTPException(status_code=507, detail=f"Free at least {required / (1024 ** 3):.2f} GiB for the new model download. Older models will be kept until the replacement is ready.")

    _debug_log(f"DEBUG: download_model request: {model_id}")
    _set_download_state(model_id, "downloading", 1, "Connecting to model host...")
    _start_download(model_id, info)
    _debug_log(f"DEBUG: download_model started for {model_id}")
    return {"status": "started", "message": f"Download started for {model_id}"}


@router.post("/download/{model_id}/cancel")
def cancel_download(model_id: str):
    if model_id not in MODEL_MANIFEST:
        raise HTTPException(status_code=404, detail="Model not found")

    _finalize_download_if_needed(model_id)
    thread = MODEL_DOWNLOAD_THREADS.get(model_id)
    current = MODEL_DOWNLOADS.get(model_id, {})
    if not thread and current.get("status") not in {"queued", "downloading", "verifying"}:
        return {"status": "idle", "message": "No active download to cancel"}

    cancel_flag = MODEL_CANCEL_FLAGS.get(model_id)
    if cancel_flag:
        cancel_flag.set()
    _cleanup_monitor(model_id)
    progress = int((MODEL_DOWNLOADS.get(model_id) or {}).get("progress", 0))
    _set_download_state(
        model_id,
        "paused",
        progress,
        "Download paused. Partial files will be reused on resume."
    )
    return {"status": "paused", "message": "Download paused"}


@router.get("/download/{model_id}", response_model=DownloadStatus)
def get_download_status(model_id: str):
    if model_id not in MODEL_MANIFEST:
        raise HTTPException(status_code=404, detail="Model not found")

    _finalize_download_if_needed(model_id)
    state = MODEL_DOWNLOADS.get(model_id)
    if state:
        return DownloadStatus(**state)
    return DownloadStatus(
        model_id=model_id,
        status="idle",
        progress=0,
        message="Not downloading.",
        error=None,
        updated_at=time.time()
    )


@router.delete("/{model_id}")
def delete_model(model_id: str):
    if model_id != "qwen35-4b":
        return _delete_model(model_id)
    if not MODEL_UPGRADE_LOCK.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="Wait for older model cleanup to finish before removing the new model.")
    try:
        return _delete_model(model_id)
    finally:
        MODEL_UPGRADE_LOCK.release()


def _delete_model(model_id: str):
    if model_id not in MODEL_MANIFEST:
        raise HTTPException(status_code=404, detail="Model not found")

    _debug_log(f"DEBUG: delete_model request for {model_id}")
    try:
        cancel_download(model_id)
    except Exception:
        pass

    info = MODEL_MANIFEST[model_id]
    target_paths = _resolve_existing_paths(info, model_id)

    # Also find partial download temp file
    temp_path = None
    if not info.get("is_dir"):
        filename = info.get("file")
        if filename:
            temp_path = MODELS_DIR / f"{filename}.downloading"

    deleted_anything = False

    # 1. Delete actual model candidates
    for target_path in target_paths:
        if not target_path.exists():
            continue
        _debug_log(f"DEBUG: Deleting target path {target_path}")
        if target_path.is_dir():
            shutil.rmtree(target_path)
        else:
            os.remove(target_path)
        deleted_anything = True

    # 2. Delete partial download if exists
    if temp_path and temp_path.exists():
        _debug_log(f"DEBUG: Deleting partial temp path {temp_path}")
        os.remove(temp_path)
        deleted_anything = True

    # Always clear state to allow a fresh start
    MODEL_DOWNLOADS.pop(model_id, None)

    if deleted_anything:
        return {"status": "deleted", "message": f"Model {model_id} deleted"}
    return {"status": "not_found", "message": "No files found to delete, state reset anyway."}
