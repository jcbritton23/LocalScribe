# pyright: reportMissingImports=false
from fastapi import FastAPI, HTTPException, UploadFile, File, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
from typing import Dict, List, Optional, Any, Tuple, Literal, Set
import json
import os
import uuid
import asyncio
from datetime import datetime
import mimetypes
import io
import base64
import shutil
import logging
from logging.handlers import RotatingFileHandler
import time
import sys
import subprocess
import re
import platform
import tempfile
from pathlib import Path

# Fix Unicode logging crash by setting UTF-8 encoding
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

CURRENT_DIR = os.path.abspath(os.path.dirname(__file__))
if CURRENT_DIR not in sys.path:
    sys.path.append(CURRENT_DIR)

# Import measures routes
try:
    from routes.measures import router as measures_router
except ImportError:
    measures_router = None

try:
    from routes.models import router as models_router
except ImportError:
    models_router = None

from security import (
    load_sidecar_security_config,
    matching_allowed_origin,
    token_is_valid,
)

LOG_FORMAT = '%(asctime)s - %(name)s - %(levelname)s - %(message)s'


def _best_effort_console_stream():
    for stream in (sys.stderr, sys.stdout):
        if stream is not None and hasattr(stream, "write"):
            return stream
    return None


def _windows_hidden_process_kwargs() -> dict:
    if not sys.platform.startswith("win"):
        return {}
    kwargs: dict = {}
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if creation_flags:
        kwargs["creationflags"] = creation_flags
    startupinfo_cls = getattr(subprocess, "STARTUPINFO", None)
    use_show_window = getattr(subprocess, "STARTF_USESHOWWINDOW", 0)
    if startupinfo_cls is not None:
        startupinfo = startupinfo_cls()
        if use_show_window:
            startupinfo.dwFlags |= use_show_window
        kwargs["startupinfo"] = startupinfo
    return kwargs


def _default_app_data_dir() -> Optional[str]:
    override = os.getenv("LOCALSCRIBE_APP_DATA_DIR", "").strip()
    if override:
        return os.path.abspath(os.path.expandvars(os.path.expanduser(override)))

    localappdata = os.getenv("LOCALAPPDATA", "").strip()
    if localappdata:
        return os.path.join(localappdata, "com.localscribe.desktop")

    home = str(Path.home())
    if os.name == "nt":
        return os.path.join(home, "AppData", "Local", "com.localscribe.desktop")
    if platform.system().lower() == "darwin":
        return os.path.join(home, "Library", "Application Support", "com.localscribe.desktop")

    xdg_data_home = os.getenv("XDG_DATA_HOME", "").strip()
    if xdg_data_home:
        return os.path.join(os.path.abspath(os.path.expanduser(xdg_data_home)), "com.localscribe.desktop")

    return os.path.join(home, ".local", "share", "com.localscribe.desktop")


def _default_log_file_path() -> str:
    configured = os.getenv("LOCALSCRIBE_ATTACHMENTS_LOG_FILE", "").strip()
    if configured:
        return configured

    app_data_dir = _default_app_data_dir()
    if app_data_dir:
        return os.path.join(app_data_dir, "logs", "attachments_server.log")

    return os.path.join(tempfile.gettempdir(), "com.localscribe.desktop", "logs", "attachments_server.log")


def _managed_runtime_paths_present() -> bool:
    managed_env_keys = (
        "LOCALSCRIBE_APP_DATA_DIR",
        "LOCALSCRIBE_MODELS_DIR",
        "LOCALSCRIBE_STT_SESSION_MODEL_PATH",
        "LOCALSCRIBE_STT_LIVE_MODEL_PATH",
        "LOCALSCRIBE_WHISPER_CLI_PATH",
    )
    return any(os.getenv(key, "").strip() for key in managed_env_keys)


def _runtime_candidate_roots() -> List[str]:
    current_file_dir = os.path.dirname(os.path.abspath(__file__))
    roots: List[str] = []

    enable_cwd_fallbacks = os.getenv("LOCALSCRIBE_ENABLE_CWD_FALLBACKS", "").strip().lower()
    include_cwd = enable_cwd_fallbacks in {"1", "true", "yes", "on"} or not _managed_runtime_paths_present()
    if include_cwd:
        roots.append(os.getcwd())

    roots.append(current_file_dir)
    walk = current_file_dir
    for _ in range(8):
        parent = os.path.dirname(walk)
        if not parent or parent == walk:
            break
        roots.append(parent)
        walk = parent

    out: List[str] = []
    seen: Set[str] = set()
    for root in roots:
        normalized = os.path.normpath(root)
        if normalized in seen:
            continue
        seen.add(normalized)
        out.append(normalized)
    return out


def _configure_logging() -> logging.Logger:
    logger = logging.getLogger()
    logger.setLevel(logging.DEBUG)

    for existing in logger.handlers[:]:
        logger.removeHandler(existing)

    formatter = logging.Formatter(LOG_FORMAT)

    enable_file_log = os.getenv("LOCALSCRIBE_ATTACHMENTS_FILE_LOG", "").strip().lower() in {"1", "true", "yes", "on"}
    if enable_file_log:
        log_file = _default_log_file_path()
        try:
            log_dir = os.path.dirname(log_file)
            if log_dir:
                os.makedirs(log_dir, exist_ok=True)
        except Exception:
            log_file = os.path.join(tempfile.gettempdir(), "com.localscribe.desktop", "logs", "attachments_server.log")
            os.makedirs(os.path.dirname(log_file), exist_ok=True)
        file_handler = RotatingFileHandler(log_file, maxBytes=1 * 1024 * 1024, backupCount=3)
        file_handler.setFormatter(formatter)
        file_handler.setLevel(logging.DEBUG)
        logger.addHandler(file_handler)

    console_stream = _best_effort_console_stream()
    if console_stream is not None:
        console_handler = logging.StreamHandler(console_stream)
        console_handler.setFormatter(formatter)
        console_handler.setLevel(logging.INFO)
        logger.addHandler(console_handler)

    return logger


logger = _configure_logging()

# Tame extremely chatty third-party loggers (pdfminer floods at DEBUG)
for noisy_logger in [
    "pdfminer",
    "pdfminer.pdfinterp",
    "pdfminer.pdfparser",
    "pdfminer.pdfdocument",
    "pdfminer.pdfpage",
    "pdfminer.psparser",
    "pdfminer.layout",
    "camelot",
]:
    logging.getLogger(noisy_logger).setLevel(logging.WARNING)


def _get_bundled_ffmpeg_dir() -> Optional[str]:
    """Return directory containing bundled ffmpeg (app/bin/ffmpeg/<platform>), or None.
    Prefer LOCALSCRIBE_FFMPEG_DIR env; else resolve from repo layout (dev)."""
    import platform
    env_dir = os.environ.get("LOCALSCRIBE_FFMPEG_DIR")
    if env_dir and os.path.isdir(env_dir):
        exe = "ffmpeg.exe" if platform.system() == "Windows" else "ffmpeg"
        if os.path.isfile(os.path.join(env_dir, exe)):
            return env_dir
    try:
        _base = os.path.dirname(os.path.abspath(__file__))
        if platform.system() == "Windows":
            candidates = [("win-x64", "ffmpeg.exe")]
        elif platform.system() == "Darwin":
            # Prefer universal build, then architecture-specific fallbacks.
            candidates = [("mac-universal", "ffmpeg"), ("mac-arm64", "ffmpeg"), ("mac-x64", "ffmpeg")]
        else:
            candidates = [("linux-x64", "ffmpeg"), ("linux-arm64", "ffmpeg")]
        search_roots = []
        cursor = _base
        for _ in range(8):
            search_roots.append(cursor)
            parent = os.path.dirname(cursor)
            if parent == cursor:
                break
            cursor = parent
        for root in search_roots:
            for subdir, exe in candidates:
                for prefix in (("app", "bin", "ffmpeg", subdir), ("bin", "ffmpeg", subdir)):
                    cand = os.path.join(root, *prefix)
                    if os.path.isfile(os.path.join(cand, exe)):
                        return cand
    except Exception:
        pass
    return None


def _build_ffmpeg_env() -> dict:
    """Return a copy of os.environ with bundled/common FFmpeg paths prepended to PATH.
    Centralises the PATH-building logic so all call sites stay in sync."""
    import platform as _plat
    env = os.environ.copy()
    _bundled = _get_bundled_ffmpeg_dir()
    ffmpeg_paths: list[str] = []
    if _bundled:
        ffmpeg_paths.append(_bundled)
    if _plat.system() == "Windows":
        uname = os.getenv('USERNAME', '')
        ffmpeg_paths.extend([
            rf"C:\Users\{uname}\AppData\Local\Microsoft\WinGet\Links",
            r"C:\ffmpeg\bin",
            r"C:\Program Files\ffmpeg\bin",
            r"C:\Program Files (x86)\ffmpeg\bin",
        ])
    current_path = env.get('PATH', '')
    for p in ffmpeg_paths:
        if os.path.exists(p) and p not in current_path:
            env['PATH'] = p + os.pathsep + current_path
            break
    return env


# In-memory cache for derived artifacts (RAM only, keyed by attachmentId)
# This serves as short-term memory for RAG integration:
# - Measures data is stored here for real-time editing
# - Edited measures flow to the frontend MeasuresStore
# - Data is passed to the RAG system for AI draft generation
# - Cleared on session/note close for PHI safety
attachment_cache: Dict[str, Dict[str, Any]] = {}

# Crash/kill resilience: if the UI goes away, this sidecar may keep running.
# To reduce PHI risk, purge in-memory caches after a short period of inactivity.
SIDECAR_WATCHDOG_ENABLED = os.getenv("LOCALSCRIBE_SIDECAR_WATCHDOG", "").strip().lower() not in {"0", "false", "no", "off"}
SIDECAR_IDLE_PURGE_SECONDS = int(os.getenv("LOCALSCRIBE_SIDECAR_IDLE_PURGE_SECONDS", "120"))
_last_heartbeat_at = time.time()
_watchdog_task: Optional[asyncio.Task] = None
SECURITY_CONFIG = load_sidecar_security_config()
SIDECAR_AUTH_EXEMPT_PATHS = {"/health/heartbeat"}
SIDECAR_AUTH_EXEMPT_PATTERNS = [
    re.compile(r"^/attachments/[^/]+/pages/\d+/image$"),
    re.compile(r"^/attachments/[^/]+/pages/\d+/thumb$"),
    re.compile(r"^/attachments/[^/]+/pages/\d+/images$"),
]


def _thumbnail_cache_root() -> str:
    app_data_dir = _default_app_data_dir()
    if app_data_dir:
        base = app_data_dir
    else:
        base = os.path.join(tempfile.gettempdir(), "com.localscribe.desktop")
    path = os.path.join(base, "attachment_preview_cache")
    os.makedirs(path, exist_ok=True)
    return path


def _use_private_temp_folder() -> None:
    """Send every temporary file to one folder only this user can open, emptied each time the service starts.

    Client content stays in memory where it can. A few libraries only read files (table detection, some audio
    formats), and a crash could otherwise leave their files in the system's temporary folder.
    """
    base = _default_app_data_dir() or os.path.join(tempfile.gettempdir(), "com.localscribe.desktop")
    path = os.path.join(base, "private_temp")
    try:
        shutil.rmtree(path, ignore_errors=True)
        os.makedirs(path, mode=0o700, exist_ok=True)
        tempfile.tempdir = path
    except OSError as exc:
        logger.warning("private_temp_unavailable error=%s", type(exc).__name__)


def _request_is_auth_exempt(request: Request) -> bool:
    if request.method.upper() == "OPTIONS":
        return True
    if request.url.path in SIDECAR_AUTH_EXEMPT_PATHS:
        return True
    if request.method.upper() == "GET":
        path = request.url.path or ""
        for pattern in SIDECAR_AUTH_EXEMPT_PATTERNS:
            if pattern.match(path):
                return True
    return False


def _apply_cors_headers(request: Request, response: Response) -> None:
    allowed_origin = matching_allowed_origin(request.headers.get("origin"), SECURITY_CONFIG)
    if not allowed_origin:
        return
    response.headers.setdefault("Access-Control-Allow-Origin", allowed_origin)
    response.headers.setdefault("Access-Control-Allow-Methods", "DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT")
    response.headers.setdefault("Access-Control-Allow-Headers", "*")
    response.headers.setdefault("Vary", "Origin")


def purge_sensitive_caches(reason: str = "unknown") -> None:
    # Best-effort only: never raise from the watchdog.
    try:
        attachment_cache.clear()
    except Exception:
        pass

    try:
        shutil.rmtree(_thumbnail_cache_root(), ignore_errors=True)
    except Exception:
        pass

    try:
        from services.rag.indexer import clear_all_cached_indices  # local import avoids import-order issues
        clear_all_cached_indices()
    except Exception:
        pass

    try:
        logger.info(f"[Watchdog] Purged in-memory caches (reason={reason})")
    except Exception:
        pass


def _log_pdf_attachment_debug(event: str, attachment_id: str, entry: Optional[Dict[str, Any]] = None, **extra: Any) -> None:
    try:
        snapshot = {
            "event": event,
            "attachment_id": attachment_id,
            "cache_size": len(attachment_cache),
        }
        if entry is not None:
            snapshot.update({
                "type": entry.get("type"),
                "name": entry.get("name"),
                "text_status": entry.get("text_status"),
                "measures_status": entry.get("measures_status"),
                "measures_generation": entry.get("_measures_generation"),
                "measures_running": entry.get("_measures_job_running"),
                "has_content": bool(entry.get("content")),
                "content_bytes": len(entry.get("content") or b""),
            })
        snapshot.update(extra)
        logger.info(f"[PDF DEBUG] {snapshot}")
    except Exception:
        pass


async def _idle_watchdog_loop() -> None:
    global _last_heartbeat_at
    while True:
        await asyncio.sleep(5)
        idle_for = time.time() - _last_heartbeat_at
        if idle_for >= SIDECAR_IDLE_PURGE_SECONDS:
            purge_sensitive_caches(reason=f"idle>{SIDECAR_IDLE_PURGE_SECONDS}s")
            # Keep running: the frontend may reconnect later; we only clear sensitive in-RAM state.
            _last_heartbeat_at = time.time()

# Types matching the TypeScript interfaces
class PrepareRequest(BaseModel):
    attachmentId: str
    mime: str
    size: int
    name: str

class PrepareResponse(BaseModel):
    attachmentId: str
    detectedType: str  # "pdf", "docx", "txt", "audio", etc.
    canProcess: bool

class TextResponse(BaseModel):
    byPage: Dict[int, str]
    charCount: int
    # Optional OCR metadata
    ocr: Optional[bool] = None
    ocrEngine: Optional[str] = None
    ocrTried: Optional[bool] = None
    ocrError: Optional[str] = None

class TranscriptSegment(BaseModel):
    start: float
    end: float
    text: str

class TranscriptResponse(BaseModel):
    segments: List[TranscriptSegment]
    fullText: str

class MeasureRow(BaseModel):
    instrument: Optional[str] = None
    subscale: Optional[str] = None
    scoreType: str  # "raw"|"t"|"standard"|"scaled"|"percentile"|"composite"|"stanine"
    value: float
    unit: Optional[str] = None
    page: Optional[int] = None
    lineRef: Optional[int] = None
    confidence: str  # "low"|"med"|"high"
    genericBand: Optional[str] = None

class MeasuresResult(BaseModel):
    rows: List[MeasureRow]
    computedAt: str  # ISO timestamp
    partial: Optional[bool] = None  # NEW: indicates if results are partial due to caps

# FastAPI app setup
PORT = int(os.getenv('VITE_ATTACHMENTS_PORT', 43319))
MAX_ATTACHMENT_UPLOAD_BYTES = int(os.getenv("LOCALSCRIBE_ATTACHMENTS_MAX_BYTES", str(100 * 1024 * 1024)))
app = FastAPI(title="LocalScribe Attachments Service")


@app.on_event("startup")
async def _startup_watchdog() -> None:
    global _watchdog_task
    _use_private_temp_folder()
    try:
        shutil.rmtree(_thumbnail_cache_root(), ignore_errors=True)  # left by versions that kept previews on disk
    except Exception:
        pass
    if not SIDECAR_WATCHDOG_ENABLED:
        return
    # Start watchdog once per process.
    if _watchdog_task is None:
        _watchdog_task = asyncio.create_task(_idle_watchdog_loop())


@app.on_event("shutdown")
async def _shutdown_watchdog() -> None:
    global _watchdog_task
    try:
        if _watchdog_task is not None:
            _watchdog_task.cancel()
    finally:
        _watchdog_task = None


@app.post("/health/heartbeat")
async def health_heartbeat(_: Request) -> Dict[str, Any]:
    global _last_heartbeat_at
    _last_heartbeat_at = time.time()
    return {"ok": True, "ts": datetime.utcnow().isoformat() + "Z"}
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(SECURITY_CONFIG.allow_origins),
    allow_origin_regex=SECURITY_CONFIG.allow_origin_regex,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def _cors_failsafe_middleware(request: Request, call_next):
    """
    Ensure CORS headers are present even for unhandled failures so frontend
    receives a real JSON error instead of an opaque browser CORS error.
    """
    if not _request_is_auth_exempt(request):
        incoming_token = request.headers.get("x-localscribe-sidecar-token")
        if not token_is_valid(incoming_token, SECURITY_CONFIG):
            response = JSONResponse(
                status_code=401,
                content={"detail": "unauthorized"},
            )
            _apply_cors_headers(request, response)
            return response

    try:
        response = await call_next(request)
    except Exception as exc:
        logger.exception("Unhandled request error", extra={"path": request.url.path})
        msg = str(exc).strip() or type(exc).__name__
        if len(msg) > 300:
            msg = msg[:300] + "..."
        response = JSONResponse(
            status_code=500,
            content={"detail": f"internal_server_error: {type(exc).__name__}: {msg}"}
        )

    _apply_cors_headers(request, response)
    return response

# Register measures routes if available
if measures_router:
    app.include_router(measures_router)

# Register repo model-management routes
if models_router:
    app.include_router(models_router, prefix="/v1/models", tags=["models"])

# Register websocket live STT route (Vosk-only)
try:
    import routes.stt_live as stt_live_module  # type: ignore
    from routes.stt_live import router as stt_live_router  # type: ignore
    # Inject canonical main module reference for live route runtime lookups.
    stt_live_module.SERVER_MAIN_MODULE = sys.modules.get(__name__)
    app.include_router(stt_live_router)
except Exception as _e:
    logger.warning(f"Failed to include stt_live router: {_e}")

# Register terminology packs routes
try:
    from routes.packs import router as packs_router  # type: ignore
    app.include_router(packs_router, prefix="/terminology")
except Exception as _e:
    logger.warning(f"Failed to include terminology packs router: {_e}")

def detect_file_type(mime: str, name: str) -> str:
    """Detect file type from mime and filename"""
    if mime.startswith('application/pdf'):
        return 'pdf'
    elif mime.startswith('application/vnd.openxmlformats-officedocument.wordprocessingml.document'):
        return 'docx'
    elif mime.startswith('application/msword'):
        return 'doc'
    elif mime.startswith('text/html'):
        return 'html'
    elif mime.startswith('text/csv') or 'csv' in mime:
        return 'csv'
    elif mime.startswith('text/'):
        return 'txt'
    elif mime.startswith('audio'):
        return 'audio'
    elif mime.startswith('image'):
        return 'image'
    elif 'spreadsheetml.sheet' in mime or 'ms-excel' in mime:
        return 'excel'
    else:
        # Fallback to extension-based detection
        ext = name.lower().split('.')[-1] if '.' in name else ''
        if ext == 'pdf':
            return 'pdf'
        elif ext == 'docx':
            return 'docx'
        elif ext == 'doc':
            return 'doc'
        elif ext == 'csv':
            return 'csv'  # Separate CSV type for better handling
        elif ext in ['txt', 'md']:
            return 'txt'
        elif ext in ['html', 'htm']:
            return 'html'
        elif ext in ['xlsx', 'xls']:
            return 'excel'
        elif ext in ['mp3', 'wav', 'flac', 'm4a']:
            return 'audio'
        elif ext in ['png', 'jpg', 'jpeg', 'tif', 'tiff', 'gif', 'bmp', 'webp']:
            return 'image'
        else:
            return 'unknown'


def _refine_word_type_from_content(initial_type: str, mime: str, name: str, content: bytes) -> str:
    """
    Refine .doc/.docx detection using magic bytes.

    - Legacy binary .doc files start with OLE header: D0 CF 11 E0 A1 B1 1A E1
    - .docx files are ZIP containers (PK...) with Word parts under word/
    """
    if not content:
        return initial_type

    lower_name = (name or '').lower()
    lower_mime = (mime or '').lower()
    is_word_like = (
        initial_type in {'doc', 'docx'}
        or lower_name.endswith('.doc')
        or lower_name.endswith('.docx')
        or 'msword' in lower_mime
        or 'wordprocessingml.document' in lower_mime
    )
    if not is_word_like:
        return initial_type

    # Legacy OLE2 compound document (.doc)
    if content.startswith(b'\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1'):
        return 'doc'

    # ZIP container; classify as docx only if it has Word-specific members.
    if content.startswith(b'PK'):
        try:
            import zipfile
            with zipfile.ZipFile(io.BytesIO(content)) as zf:
                names = zf.namelist()
                if any(n.startswith('word/') for n in names):
                    return 'docx'
        except Exception:
            # Keep initial type on malformed zip-like content.
            return initial_type

    return initial_type

def _resolve_tesseract_cmd() -> Optional[str]:
    """Resolve a usable Tesseract executable path across platforms."""
    env_cmd = (os.environ.get("LOCALSCRIBE_TESSERACT_CMD") or "").strip()
    if env_cmd:
        return env_cmd

    if os.name == "nt":
        win_default = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
        if os.path.isfile(win_default):
            return win_default

    return shutil.which("tesseract")


_WORKING_TESSERACT: Set[str] = set()


def _tesseract_available() -> bool:
    tesseract_cmd = _resolve_tesseract_cmd()
    if not tesseract_cmd:
        return False
    if tesseract_cmd not in _WORKING_TESSERACT:
        try:
            subprocess.run([tesseract_cmd, "--version"], check=True, timeout=30, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, **_windows_hidden_process_kwargs())
        except Exception:
            return False
        _WORKING_TESSERACT.add(tesseract_cmd)
    return True


def _ocr_pil_image(img, config: str = "") -> str:
    """Run Tesseract on an already-open PIL image (shared by PDF pages and photos)."""
    try:
        from services.ocr_pipe import run_tesseract
        tesseract_cmd = _resolve_tesseract_cmd()
        if not tesseract_cmd:
            raise HTTPException(status_code=503, detail="no_ocr")
        return run_tesseract(img, config, command=tesseract_cmd)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"ocr_failed: {e}")


def _ocr_pil_image_scored(img, config: str = "", words: Optional[Dict[str, Any]] = None) -> Tuple[str, float]:
    """Like _ocr_pil_image, plus a score that rises with the amount of text read confidently.

    Words Tesseract is unsure of (below 40 of 100) count against a reading, so noise cannot win on length.
    `words`, if given, receives Tesseract's full list of words and positions.
    """
    try:
        from services.ocr_pipe import run_tesseract_words
        tesseract_cmd = _resolve_tesseract_cmd()
        if not tesseract_cmd:
            raise HTTPException(status_code=503, detail="no_ocr")
        data = run_tesseract_words(img, config, command=tesseract_cmd)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"ocr_failed: {e}")
    if words is not None:
        words.update(data)
    parts: List[str] = []
    score = 0.0
    prev = None
    for word, conf, block, par, line in zip(data["text"], data["conf"], data["block_num"], data["par_num"], data["line_num"]):
        word = str(word)
        if not word.strip():
            continue
        if prev is not None:
            parts.append(" " if prev == (block, par, line) else "\n" if prev[:2] == (block, par) else "\n\n")
        parts.append(word)
        prev = (block, par, line)
        score += len(word) * (float(conf) - 40.0) / 60.0
    return "".join(parts), score


def _ocr_image_bytes(img_bytes: bytes) -> str:
    """Read a scanned PDF page. A tilted page is also straightened and read again, and the better reading kept."""
    try:
        from PIL import Image
        import io as _io
        img = Image.open(_io.BytesIO(img_bytes)).convert("L")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"ocr_failed: {e}")
    text, score = _ocr_pil_image_scored(img)
    try:
        import numpy as np
        tilted = abs(_photo_tilt_degrees(np.asarray(img))) >= 0.4
    except Exception:
        tilted = False  # OpenCV/numpy unavailable
    # Most scans are straight and read well the first time, so the second reading is only for the rest.
    if tilted or score < 0.8 * len(re.sub(r"\s", "", text)) or not text.strip():
        for variant, config in _image_ocr_variants(img)[-1:]:
            again, again_score = _ocr_pil_image_scored(variant, config=config)
            if again and again_score > score:
                text, score = again, again_score
    return text


def _pdf_page_needs_ocr(page, text: str) -> bool:
    """True for a page with no typed text, and for a scan that only has a typed line stamped on it.

    A fax header or "Page 3 of 12" used to count as the page's text, so the scan underneath was never read.
    """
    typed = len((text or "").strip())
    if typed < 10:
        return True
    try:
        import pypdfium2.raw as pdfium_c
        width, height = page.get_size()
        covered = False
        shown_text = False  # typed on top of the picture, not the hidden text layer of a scan that was already read
        for obj in page.get_objects(filter=[pdfium_c.FPDF_PAGEOBJ_IMAGE, pdfium_c.FPDF_PAGEOBJ_TEXT]):
            if obj.type == pdfium_c.FPDF_PAGEOBJ_TEXT:
                hidden = pdfium_c.FPDFTextObj_GetTextRenderMode(obj.raw) == pdfium_c.FPDF_TEXTRENDERMODE_INVISIBLE
                shown_text = shown_text or (covered and not hidden)
                continue
            left, bottom, right, top = obj.get_bounds() if hasattr(obj, "get_bounds") else obj.get_pos()
            seen = max(0.0, min(right, width) - max(left, 0.0)) * max(0.0, min(top, height) - max(bottom, 0.0))
            if seen >= 0.5 * width * height:
                covered = True
        # A long hidden layer is the scan's own text. A long typed one may be a form filled in over a scan.
        return covered and (typed <= 400 or shown_text)
    except Exception:
        return False


def _merge_typed_and_ocr_text(typed: str, ocr_text: str) -> str:
    """Keep the typed text and add every line of the scan that it does not already hold.

    Lines are compared word by word. Comparing lengths dropped a short line such as "No SI" under a fax header.
    """
    from difflib import SequenceMatcher
    typed, ocr_text = (typed or "").strip(), (ocr_text or "").strip()
    if len(typed) < 10:
        return ocr_text or typed
    if not ocr_text or typed in ocr_text:
        return ocr_text or typed

    def words_of(line: str) -> List[str]:
        # A capital I straight after a small letter is a misread l ("weII").
        return re.findall(r"\w+", re.sub(r"(?<=[a-z])I+", lambda m: "l" * len(m.group()), line).lower())

    have = words_of(typed)
    where: Dict[str, List[int]] = {}
    for index, word in enumerate(have):
        where.setdefault(word, []).append(index)

    def same(read: str, word: str) -> bool:
        # Small misreadings of a longer word are the same word. Numbers and short words ("no", "SI") must match exactly.
        return read == word or (min(len(read), len(word)) >= 5 and not re.search(r"\d", read + word)
                                and SequenceMatcher(None, read, word).ratio() >= 0.8)

    def already_typed(line: str) -> bool:
        words = words_of(line)
        if not words:
            return not re.search(r"[^\s\W_]", line)
        starts = {index - offset for offset, word in enumerate(words) for index in where.get(word, [])}
        return any(0 <= start <= len(have) - len(words) and all(same(w, have[start + n]) for n, w in enumerate(words))
                   for start in starts)

    new_lines = [line for line in ocr_text.split("\n") if line.strip() and not already_typed(line)]
    return "\n".join([typed] + new_lines)


def _decode_text_file(content: bytes) -> str:
    """Decode a text or CSV file without losing characters. Windows programs often save cp1252 or UTF-16."""
    content = content or b""
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        return content.decode("utf-16", errors="replace")
    try:
        return content.decode("utf-8-sig")
    except UnicodeDecodeError:
        return content.decode("cp1252", errors="replace")


def _safe_close_pdfium_resource(resource: Any) -> None:
    if resource is None:
        return
    close = getattr(resource, "close", None)
    if callable(close):
        try:
            close()
        except Exception:
            pass

def extract_text_from_pdf(content: bytes) -> TextResponse:
    """Extract text from PDF using pypdfium2 primary, pdfplumber fallback.
    If pages have little/zero text, optionally OCR those pages with Tesseract.
    """
    by_page: Dict[int, str] = {}
    total_chars = 0
    used_ocr = False
    ocr_tried = False
    ocr_error: Optional[str] = None
    try:
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument(content)
        page_count = len(doc)
        empty_pages_0idx = []
        for page_num in range(page_count):
            page = None
            textpage = None
            try:
                page = doc[page_num]
                textpage = page.get_textpage()
                text = textpage.get_text_bounded() or ""
                by_page[page_num + 1] = text
                total_chars += len(text)
                if _pdf_page_needs_ocr(page, text):
                    empty_pages_0idx.append(page_num)
            finally:
                _safe_close_pdfium_resource(textpage)
                _safe_close_pdfium_resource(page)

        if empty_pages_0idx:
            ocr_tried = True
            if _tesseract_available():
                try:
                    for p0 in empty_pages_0idx:
                        p = None
                        bitmap = None
                        try:
                            p = doc[p0]
                            bitmap = p.render(scale=3.0)  # ~216 DPI
                            pil_image = bitmap.to_pil()
                            import io as _io
                            buf = _io.BytesIO()
                            pil_image.save(buf, format='PNG')
                            png_bytes = buf.getvalue()
                            try:
                                page_text = _ocr_image_bytes(png_bytes)
                            except HTTPException as he:
                                ocr_error = he.detail if hasattr(he, 'detail') else 'ocr_failed'
                                page_text = ""
                            if page_text.strip():
                                by_page[p0 + 1] = _merge_typed_and_ocr_text(by_page.get(p0 + 1) or "", page_text)
                                used_ocr = True
                        finally:
                            _safe_close_pdfium_resource(bitmap)
                            _safe_close_pdfium_resource(p)
                    total_chars = sum(len(t or "") for t in by_page.values())
                except Exception as e:
                    ocr_error = f"ocr_failed: {e}"
            else:
                ocr_error = 'no_ocr'
        _safe_close_pdfium_resource(doc)
        return TextResponse(byPage=by_page, charCount=total_chars, ocr=used_ocr or None, ocrEngine=('tesseract' if used_ocr else None), ocrTried=ocr_tried or None, ocrError=ocr_error)

    except ImportError:
        try:
            import pdfplumber
            by_page = {}
            total_chars = 0

            with pdfplumber.open(io.BytesIO(content)) as pdf:
                for page_num, page in enumerate(pdf.pages):
                    text = page.extract_text() or ""
                    by_page[page_num + 1] = text
                    total_chars += len(text)

                # If pages are still empty, try OCR each
                empty_keys = [k for k, v in by_page.items() if len((v or '').strip()) < 10]
                used_ocr = False
                ocr_tried = False
                ocr_error = None
                if empty_keys:
                    ocr_tried = True
                    if _tesseract_available():
                        try:
                            for idx in empty_keys:
                                page_zero = idx - 1
                                try:
                                    im = pdf.pages[page_zero].to_image(resolution=216).original
                                    import io as _io
                                    buf = _io.BytesIO()
                                    im.save(buf, format='PNG')
                                    txt = _ocr_image_bytes(buf.getvalue())
                                    if txt.strip():
                                        by_page[idx] = txt
                                        used_ocr = True
                                except Exception:
                                    pass
                            total_chars = sum(len(t or "") for t in by_page.values())
                        except Exception as e:
                            ocr_error = f"ocr_failed: {e}"
                    else:
                        ocr_error = 'no_ocr'

            return TextResponse(byPage=by_page, charCount=total_chars, ocr=used_ocr or None, ocrEngine=('tesseract' if used_ocr else None), ocrTried=ocr_tried or None, ocrError=ocr_error)

        except ImportError:
            raise HTTPException(status_code=500, detail="PDF processing libraries not available")

def extract_text_from_pdf_capped(
    content: bytes,
    max_pages: int = 30,
    max_seconds: int = 12,
    max_bytes: int = 25 * 1024 * 1024,
    allow_ocr: bool = True,
) -> Dict[str, Any]:
    """Extract text from at most the first max_pages of a PDF with a time and size cap.
    Returns dict compatible with TextResponse plus { partial, pagesProcessed }.
    """
    import time
    started = time.monotonic()
    by_page: Dict[int, str] = {}
    total_chars = 0
    used_ocr = False
    ocr_tried = False
    ocr_error: Optional[str] = None
    partial = False
    pages_processed = 0

    # File size cap first
    try:
        if len(content or b"") > int(max_bytes):
            partial = True
    except Exception:
        pass

    try:
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument(content)
        page_count = len(doc)
        limit = max(1, min(page_count, int(max_pages)))
        empty_pages_0idx = []
        for page_num in range(limit):
            # Time cap check
            if (time.monotonic() - started) >= max_seconds:
                partial = True
                break
            page = None
            textpage = None
            try:
                page = doc[page_num]
                textpage = page.get_textpage()
                text = textpage.get_text_bounded() or ""
                by_page[page_num + 1] = text
                total_chars += len(text)
                pages_processed += 1
                if _pdf_page_needs_ocr(page, text):
                    empty_pages_0idx.append(page_num)
            finally:
                _safe_close_pdfium_resource(textpage)
                _safe_close_pdfium_resource(page)

        # OCR empty pages among processed subset
        if empty_pages_0idx and allow_ocr:
            ocr_tried = True
            if _tesseract_available():
                try:
                    for p0 in empty_pages_0idx:
                        # Time cap check
                        if (time.monotonic() - started) >= max_seconds:
                            partial = True
                            break
                        p = None
                        bitmap = None
                        try:
                            p = doc[p0]
                            bitmap = p.render(scale=3.0)  # ~216 DPI
                            pil_image = bitmap.to_pil()
                            import io as _io
                            buf = _io.BytesIO()
                            pil_image.save(buf, format='PNG')
                            png_bytes = buf.getvalue()
                            try:
                                page_text = _ocr_image_bytes(png_bytes)
                            except HTTPException as he:
                                ocr_error = he.detail if hasattr(he, 'detail') else 'ocr_failed'
                                page_text = ""
                            if page_text.strip():
                                by_page[p0 + 1] = _merge_typed_and_ocr_text(by_page.get(p0 + 1) or "", page_text)
                                used_ocr = True
                        finally:
                            _safe_close_pdfium_resource(bitmap)
                            _safe_close_pdfium_resource(p)
                    total_chars = sum(len(t or "") for t in by_page.values())
                except Exception as e:
                    ocr_error = f"ocr_failed: {e}"
            else:
                ocr_error = 'no_ocr'
        elif empty_pages_0idx and not allow_ocr:
            ocr_tried = True
            ocr_error = 'skipped_due_to_pressure'
        _safe_close_pdfium_resource(doc)
        return {
            'byPage': by_page,
            'charCount': total_chars,
            'ocr': used_ocr or None,
            'ocrEngine': ('tesseract' if used_ocr else None),
            'ocrTried': ocr_tried or None,
            'ocrError': ocr_error,
            'partial': partial or (page_count > limit),
            'pagesProcessed': pages_processed,
        }
    except ImportError:
        try:
            import pdfplumber
            by_page = {}
            total_chars = 0
            used_ocr = False
            ocr_tried = False
            ocr_error = None
            pages_processed = 0
            with pdfplumber.open(io.BytesIO(content)) as pdf:
                page_count = len(pdf.pages)
                limit = max(1, min(page_count, int(max_pages)))
                for page_num in range(limit):
                    if (time.monotonic() - started) >= max_seconds:
                        partial = True
                        break
                    page = pdf.pages[page_num]
                    text = page.extract_text() or ""
                    by_page[page_num + 1] = text
                    total_chars += len(text)
                    pages_processed += 1
                # OCR for empty processed pages
                empty_keys = [k for k, v in by_page.items() if len((v or '').strip()) < 10]
                if empty_keys and allow_ocr:
                    ocr_tried = True
                    if _tesseract_available():
                        try:
                            for idx in empty_keys:
                                if (time.monotonic() - started) >= max_seconds:
                                    partial = True
                                    break
                                page_zero = idx - 1
                                try:
                                    im = pdf.pages[page_zero].to_image(resolution=216).original
                                    import io as _io
                                    buf = _io.BytesIO()
                                    im.save(buf, format='PNG')
                                    txt = _ocr_image_bytes(buf.getvalue())
                                    if txt.strip():
                                        by_page[idx] = txt
                                        used_ocr = True
                                except Exception:
                                    pass
                            total_chars = sum(len(t or "") for t in by_page.values())
                        except Exception as e:
                            ocr_error = f"ocr_failed: {e}"
                    else:
                        ocr_error = 'no_ocr'
                elif empty_keys and not allow_ocr:
                    ocr_tried = True
                    ocr_error = 'skipped_due_to_pressure'
            return {
                'byPage': by_page,
                'charCount': total_chars,
                'ocr': used_ocr or None,
                'ocrEngine': ('tesseract' if used_ocr else None),
                'ocrTried': ocr_tried or None,
                'ocrError': ocr_error,
                'partial': partial or (page_count > limit),
                'pagesProcessed': pages_processed,
            }
        except ImportError:
            raise HTTPException(status_code=500, detail="PDF processing libraries not available")

def extract_text_from_pdf_page(content: bytes, page_one_based: int, allow_ocr: bool = True) -> Dict[str, Any]:
    """Extract text for a single PDF page with OCR fallback."""
    try:
        import pypdfium2 as pdfium
        page_index = max(0, int(page_one_based) - 1)
        doc = pdfium.PdfDocument(content)
        page_index = min(page_index, len(doc) - 1)
        page = None
        textpage = None
        page = doc[page_index]
        textpage = page.get_textpage()
        text = textpage.get_text_bounded() or ""
        used_ocr = False
        ocr_tried = False
        ocr_error = None
        needs_ocr = _pdf_page_needs_ocr(page, text)
        if needs_ocr and allow_ocr and _tesseract_available():
            ocr_tried = True
            try:
                bitmap = None
                try:
                    bitmap = page.render(scale=3.0)  # ~216 DPI
                    pil_image = bitmap.to_pil()
                    import io as _io
                    buf = _io.BytesIO()
                    pil_image.save(buf, format='PNG')
                    png_bytes = buf.getvalue()
                    txt = _ocr_image_bytes(png_bytes)
                    if txt.strip():
                        text = _merge_typed_and_ocr_text(text, txt)
                        used_ocr = True
                finally:
                    _safe_close_pdfium_resource(bitmap)
            except Exception as e:
                ocr_error = f"ocr_failed: {e}"
        elif needs_ocr and not allow_ocr:
            ocr_tried = True
            ocr_error = 'skipped_due_to_pressure'
        _safe_close_pdfium_resource(textpage)
        _safe_close_pdfium_resource(page)
        _safe_close_pdfium_resource(doc)
        return {
            'text': text,
            'ocr': used_ocr or None,
            'ocrEngine': ('tesseract' if used_ocr else None),
            'ocrTried': ocr_tried or None,
            'ocrError': ocr_error,
        }
    except ImportError:
        try:
            import pdfplumber
            page_index = max(0, int(page_one_based) - 1)
            with pdfplumber.open(io.BytesIO(content)) as pdf:
                page_index = min(page_index, len(pdf.pages) - 1)
                page = pdf.pages[page_index]
                text = page.extract_text() or ""
                used_ocr = False
                ocr_tried = False
                ocr_error = None
                if len(text.strip()) < 10 and allow_ocr and _tesseract_available():
                    ocr_tried = True
                    try:
                        im = page.to_image(resolution=216).original
                        import io as _io
                        buf = _io.BytesIO()
                        im.save(buf, format='PNG')
                        txt = _ocr_image_bytes(buf.getvalue())
                        if txt.strip():
                            text = txt
                            used_ocr = True
                    except Exception as e:
                        ocr_error = f"ocr_failed: {e}"
                elif len(text.strip()) < 10 and not allow_ocr:
                    ocr_tried = True
                    ocr_error = 'skipped_due_to_pressure'
                return {
                    'text': text,
                    'ocr': used_ocr or None,
                    'ocrEngine': ('tesseract' if used_ocr else None),
                    'ocrTried': ocr_tried or None,
                    'ocrError': ocr_error,
                }
        except ImportError:
            raise HTTPException(status_code=500, detail="PDF processing libraries not available")

_DOCX_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_DOCX_CHARS_PER_PAGE = 3000  # about 1 printed page, for documents with no page breaks
# Tracked deletions, the old place of moved text, and the duplicate copy Word keeps of each text box.
_DOCX_SKIP = {_DOCX_W + "del", _DOCX_W + "moveFrom", _DOCX_W + "pPr", _DOCX_W + "rPr",
              "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"}


def _docx_is_on(element) -> bool:
    """Word's on/off setting: present means on, unless its value says otherwise."""
    if element is None:
        return False
    value = next((v for k, v in element.attrib.items() if k.endswith("}val")), "1")
    return str(value).lower() not in ("0", "false", "off")


# Check marks and signs that Word stores as a character number in a symbol font.
_DOCX_SYMBOLS = {
    "wingdings": {"FE": "[x]", "FD": "[x]", "FC": "\u2713", "FB": "\u2717", "A8": "[ ]", "6F": "[ ]", "71": "[ ]", "72": "[ ]"},
    "wingdings 2": {"51": "[x]", "52": "[x]", "53": "[x]", "54": "[x]", "50": "\u2713", "4F": "\u2717", "A3": "[ ]", "2A": "[ ]", "30": "[ ]"},
    "symbol": {"B3": "\u2265", "A3": "\u2264", "B1": "\u00b1", "B0": "\u00b0", "B9": "\u2260", "61": "\u03b1", "62": "\u03b2",
               "63": "\u03c7", "6D": "\u03bc", "73": "\u03c3", "44": "\u0394", "AE": "\u2192", "AD": "\u2191", "AF": "\u2193"},
}


def _docx_symbol(element) -> str:
    font = str(element.get(_DOCX_W + "font") or "").lower()
    code = str(element.get(_DOCX_W + "char") or "").upper()
    # An unknown symbol is shown as unreadable, not dropped: it could be a ticked box.
    return _DOCX_SYMBOLS.get(font, {}).get(code[-2:], "[symbol]")


def _docx_legacy_field(ffdata) -> str:
    """The state of an old-style form checkbox or drop-down. Word keeps it in settings, not in the text."""
    box = ffdata.find(_DOCX_W + "checkBox")
    if box is not None:
        state = box.find(_DOCX_W + "checked")
        return "[x]" if _docx_is_on(state if state is not None else box.find(_DOCX_W + "default")) else "[ ]"
    choices = ffdata.find(_DOCX_W + "ddList")
    if choices is not None:
        entries = [str(e.get(_DOCX_W + "val") or "") for e in choices.findall(_DOCX_W + "listEntry")]
        picked = choices.find(_DOCX_W + "result")
        if picked is None:
            picked = choices.find(_DOCX_W + "default")
        index = str(picked.get(_DOCX_W + "val") or "0") if picked is not None else "0"
        if index.isdigit() and int(index) < len(entries):
            return entries[int(index)]
    return ""


def _docx_paragraph_text(paragraph) -> List[str]:
    """All the text a reader sees in one paragraph, then the lines of any text box anchored to it.

    A form feed marks a page break inside the paragraph.

    python-docx's paragraph.text leaves out form fields and tracked insertions, which turned
    "Client is not at risk" into "Client is at risk" when "not" had been added with Track Changes.
    """
    parts: List[str] = []
    boxes: List[str] = []

    def walk(element) -> None:
        for child in element.iterchildren():
            tag = child.tag
            if tag in _DOCX_SKIP:
                continue
            if tag == _DOCX_W + "t":
                parts.append(child.text or "")
            elif tag == _DOCX_W + "br" and child.get(_DOCX_W + "type") == "page":
                parts.append("\f")
            elif tag == _DOCX_W + "sym":
                parts.append(_docx_symbol(child))
            elif tag == _DOCX_W + "ffData":
                parts.append(_docx_legacy_field(child))
            elif tag == _DOCX_W + "sdt" and (checkbox := next(
                    (e for e in child.iterfind(f"{_DOCX_W}sdtPr/*") if str(e.tag).endswith("}checkbox")), None)) is not None:
                parts.append("[x]" if _docx_is_on(next((e for e in checkbox if str(e.tag).endswith("}checked")), None)) else "[ ]")
            elif tag in (_DOCX_W + "tab", _DOCX_W + "cr", _DOCX_W + "br"):
                parts.append(" " if tag != _DOCX_W + "tab" else "\t")
            elif tag == _DOCX_W + "noBreakHyphen":
                parts.append("-")
            elif tag == _DOCX_W + "txbxContent":
                boxes.extend(line.replace("\f", " ") for _kind, lines, _p in _docx_blocks(child) for line in _docx_block_lines(_kind, lines))
            elif isinstance(tag, str):
                walk(child)

    walk(paragraph)
    text = "".join(parts).strip(" \t\r\n")
    return ([text] if text else []) + boxes


def _docx_block_lines(kind: str, content: List[Any]) -> List[str]:
    if kind == "text":
        return content
    return [line for line in (" | ".join(row).strip(" |") for row in content) if line]


def _docx_blocks(container):
    """Yield (kind, content, element) in reading order: "text" with its lines, or "table" with its rows of cells."""
    for child in container.iterchildren():
        tag = child.tag
        if tag in _DOCX_SKIP or not isinstance(tag, str):
            continue
        if tag == _DOCX_W + "p":
            yield "text", _docx_paragraph_text(child), child
        elif tag == _DOCX_W + "tbl":
            rows: List[List[str]] = []
            for row in child.iter(_DOCX_W + "tr"):
                if next(row.iterancestors(_DOCX_W + "tbl")) is not child:
                    continue  # a row of a table inside a cell, read with that cell
                trPr = row.find(_DOCX_W + "trPr")
                if trPr is not None and trPr.find(_DOCX_W + "del") is not None:
                    continue
                cells: List[str] = []
                for cell in row.iter(_DOCX_W + "tc"):
                    if next(cell.iterancestors(_DOCX_W + "tr")) is not row:
                        continue
                    lines = [ln for kind, content, _e in _docx_blocks(cell) for ln in _docx_block_lines(kind, content)]
                    cells.append(" ".join(" ".join(lines).split()))
                    span = cell.find(f"{_DOCX_W}tcPr/{_DOCX_W}gridSpan")
                    width = str(span.get(_DOCX_W + "val") or "1") if span is not None else "1"
                    cells.extend([""] * (min(int(width), 60) - 1 if width.isdigit() else 0))  # keep columns lined up
                while cells and not cells[-1]:
                    cells.pop()
                rows.append(cells)
            yield "table", rows, child
        else:  # form fields, tracked insertions and similar wrappers around whole paragraphs or tables
            yield from _docx_blocks(child)


def _read_docx(content: bytes) -> Dict[str, Any]:
    """Read a Word file once, in order: pages of text (tables included), and the tables with their page.

    Word files have no fixed pages. Page and section breaks are used, or else about 3000 characters a page.
    """
    from docx import Document
    from docx.oxml.ns import qn

    # Every line in reading order as (text, table number, row number), with None for a page break.
    flow: List[Optional[Tuple[str, Optional[int], int]]] = []
    grids: List[Tuple[List[List[str]], bool]] = []
    for kind, block, element in _docx_blocks(Document(io.BytesIO(content)).element.body):
        if kind == "table":
            repeats = element.find(f"{qn('w:tr')}/{qn('w:trPr')}/{qn('w:tblHeader')}")
            for number, row in enumerate(block):
                line = " | ".join(row).strip(" |")
                if line:
                    flow.append((line, len(grids), number))
            grids.append((block, _docx_is_on(repeats)))
            continue
        hard_break = any("\f" in line for line in block)
        if not hard_break and next(element.iter(qn("w:lastRenderedPageBreak")), None) is not None:
            flow.append(None)  # Word last showed a new page here; the paragraph is kept in one piece
        for line in block:
            for position, piece in enumerate(line.split("\f")):
                if position:
                    flow.append(None)
                if piece.strip():
                    flow.append((piece.strip(), None, 0))
        if element.find(f"{qn('w:pPr')}/{qn('w:sectPr')}") is not None:
            flow.append(None)  # this paragraph ends its section

    written = [n for n, item in enumerate(flow) if item is not None]
    has_breaks = bool(written) and any(item is None for item in flow[written[0]:written[-1]])
    by_size = not has_breaks and sum(len(item[0]) + 1 for item in flow if item) > _DOCX_CHARS_PER_PAGE * 1.5
    pages: List[List[str]] = [[]]
    row_pages: Dict[Tuple[int, int], int] = {}
    prose: Dict[int, List[str]] = {}  # paragraph lines by page, without Word's own tables
    used = 0
    for item in flow:
        if item is None:
            if pages[-1]:
                pages.append([])
            continue
        line, table, number = item
        if by_size and pages[-1] and used + len(line) > _DOCX_CHARS_PER_PAGE:
            pages.append([])
            used = 0
        pages[-1].append(line)
        used += len(line) + 1
        if table is not None:
            row_pages[(table, number)] = len(pages)
        else:
            prose.setdefault(len(pages), []).append(line)
    if len(pages) > 1 and not pages[-1]:
        pages.pop()

    # A table that runs over a page is listed once per page. Listed whole, it stayed in the draft when one of
    # its pages was left out, or took the other pages' rows out with it.
    tables: List[Dict[str, Any]] = []
    for table, (rows, repeats) in enumerate(grids):
        part: Optional[Dict[str, Any]] = None
        for number, row in enumerate(rows):
            page = row_pages.get((table, number), part["page"] if part else len(pages))
            if part is None or part["page"] != page:
                part = {"rows": [], "page": page}
                if tables and tables[-1].get("table") == table:
                    part["first_row"] = rows[0]
                    part["first_page"] = page if repeats else row_pages.get((table, 0), page)
                part["table"] = table
                tables.append(part)
            part["rows"].append(row)
    return {"pages": ["\n".join(page) for page in pages], "tables": tables,
            "prose": {page: "\n".join(lines) for page, lines in prose.items()}}


def extract_text_from_docx(content: bytes) -> TextResponse:
    """Text of a Word file, including tables in place, form fields, tracked insertions and text boxes."""
    try:
        by_page = {number: page for number, page in enumerate(_read_docx(content)["pages"], start=1)}
        return TextResponse(byPage=by_page, charCount=sum(len(page) for page in by_page.values()))

    except ImportError:
        raise HTTPException(status_code=500, detail="DOCX processing library not available")

def extract_tables_from_docx(content: bytes) -> Dict[str, Any]:
    """Extract native DOCX tables as rows for Data tab. No regex; uses Word table objects.
    Returns { tables: [ { headers: [..], rows: [[..]], page: 1, caption: str } ], count: int, file_type: 'docx' }
    """
    try:
        tables_out: List[Dict[str, Any]] = []

        for table in _read_docx(content)["tables"]:
            continued = "first_row" in table  # the rest of a table that began on an earlier page
            rows: List[List[str]] = ([table["first_row"]] if continued else []) + table["rows"]
            max_cols = max((len(r) for r in rows), default=0)

            # Normalize row widths
            norm_rows: List[List[str]] = []
            for r in rows:
                if len(r) < max_cols:
                    r = r + [""] * (max_cols - len(r))
                norm_rows.append(r)

            headers: List[str] = []
            data_rows: List[List[str]] = norm_rows
            if norm_rows:
                # Heuristic: if first row has all non-empty and next rows have numbers/text, treat first row as headers
                first = norm_rows[0]
                non_empty_ratio = sum(1 for c in first if (c or '').strip()) / len(first) if first else 0
                if non_empty_ratio >= 0.6:
                    headers = [c or '' for c in first]
                if headers or continued:
                    data_rows = norm_rows[1:]

            tables_out.append({
                'headers': headers,
                'rows': data_rows,
                'page': table["page"],
                'header_page': table.get("first_page", table["page"]),
                'caption': f'Table {table["table"] + 1}' + (' (continued)' if continued else ''),
            })

        return {
            'tables': tables_out,
            'count': len(tables_out),
            'file_type': 'docx'
        }
    except ImportError:
        raise HTTPException(status_code=500, detail="DOCX processing library not available")
    except Exception as e:
        # If DOCX parsing fails (e.g., legacy .doc), try optional mammoth conversion if available
        try:
            import mammoth  # type: ignore
            import io
            # Convert to HTML then do a very light table scrape
            result = mammoth.convert_to_html(io.BytesIO(content))
            html = result.value or ''
            # Minimal HTML table parse without external deps
            tables_out: List[Dict[str, Any]] = []
            import re
            for idx, tbl_html in enumerate(re.findall(r'<table[\s\S]*?</table>', html, flags=re.I), start=1):
                rows = re.findall(r'<tr[\s\S]*?</tr>', tbl_html, flags=re.I)
                parsed_rows: List[List[str]] = []
                for row_html in rows:
                    cells = re.findall(r'<t[dh][^>]*>([\s\S]*?)</t[dh]>', row_html, flags=re.I)
                    # Strip tags crudely
                    cell_texts = [re.sub(r'<[^>]+>', '', c).strip() for c in cells]
                    parsed_rows.append(cell_texts)
                headers: List[str] = parsed_rows[0] if parsed_rows else []
                data_rows: List[List[str]] = parsed_rows[1:] if len(parsed_rows) > 1 else []
                tables_out.append({
                    'headers': headers,
                    'rows': data_rows,
                    'page': 1,
                    'caption': f'Table {idx}',
                })
            return {
                'tables': tables_out,
                'count': len(tables_out),
                'file_type': 'docx'
            }
        except Exception:
            # Fall back: no tables
            return {'tables': [], 'count': 0, 'file_type': 'docx'}

def _extract_excel_sheet_rows(content: bytes, max_rows: int, max_cols: int) -> List[Dict[str, Any]]:
    """Parse Excel sheets once into row matrices shared by text and table extraction."""
    try:
        import fastexcel

        reader = fastexcel.read_excel(content)
        sheets: List[Dict[str, Any]] = []
        for sheet_idx, sheet_name in enumerate(reader.sheet_names):
            sheet = reader.load_sheet(sheet_idx)
            df = sheet.to_pandas()

            if max_rows and max_rows > 0:
                df = df.head(max_rows)
            if max_cols and max_cols > 0 and len(df.columns) > max_cols:
                df = df.iloc[:, :max_cols]

            header_row = ["" if col is None else str(col).strip() for col in df.columns.tolist()]
            data_rows = []
            for row in df.values.tolist():
                normalized_row = ["" if cell is None else str(cell).strip() for cell in row]
                data_rows.append(normalized_row)

            sheets.append({
                'sheet_name': sheet_name,
                'page': sheet_idx + 1,
                'raw_rows': [header_row] + data_rows,
                'confidence': 0.85,
            })
        if sheets:
            return sheets
    except Exception as e:
        print(f"[DEBUG] fastexcel sheet row extraction failed: {e}")

    try:
        import io as _io
        import openpyxl

        wb = openpyxl.load_workbook(filename=_io.BytesIO(content), data_only=True, read_only=True)
        sheets = []
        for sheet_idx, sheet_name in enumerate(wb.sheetnames):
            ws = wb[sheet_name]
            max_row_bound = max_rows if max_rows and max_rows > 0 else ws.max_row
            max_col_bound = max_cols if max_cols and max_cols > 0 else ws.max_column
            raw_rows: List[List[Any]] = []
            for row in ws.iter_rows(min_row=1, max_row=max_row_bound, max_col=max_col_bound, values_only=True):
                raw_rows.append(list(row) if row is not None else [])
            sheets.append({
                'sheet_name': sheet_name,
                'page': sheet_idx + 1,
                'raw_rows': raw_rows,
                'confidence': 0.9,
            })
        if sheets:
            return sheets
    except Exception as e:
        print(f"[DEBUG] openpyxl sheet row extraction failed: {e}")

    try:
        by_page = _extract_with_xml_fallback(content, max_rows, max_cols)
        sheets = []
        for page_idx, page_text in by_page.items():
            lines = [line for line in str(page_text).splitlines() if line.strip()]
            sheet_name = f"Sheet {page_idx}"
            if lines and lines[0].startswith('Sheet:'):
                sheet_name = lines[0].split(':', 1)[1].strip() or sheet_name
                lines = lines[1:]
            raw_rows = [[part.strip() for part in line.split('\t')] for line in lines if not line.startswith('... (')]
            sheets.append({
                'sheet_name': sheet_name,
                'page': int(page_idx),
                'raw_rows': raw_rows,
                'confidence': 0.7,
            })
        return sheets
    except Exception as e:
        print(f"[DEBUG] XML sheet row extraction failed: {e}")
        return []


def extract_text_from_excel(content: bytes, max_rows: int = 500, max_cols: int = 100, file_type: str = 'excel', mime_type: str = '') -> TextResponse:
    """Extract text from Excel files using the same parsed sheet rows as table extraction."""
    print(f"[DEBUG] Excel extraction started: {len(content)} bytes, file_type={file_type}, mime={mime_type}")

    sheets = _extract_excel_sheet_rows(content, max_rows=max_rows + 1, max_cols=max_cols)  # one extra row shows whether it was cut
    if not sheets:
        print(f"[DEBUG] All extraction methods failed for Excel file")
        return TextResponse(byPage={}, charCount=0)

    by_page: Dict[int, str] = {}
    for sheet in sheets:
        sheet_name = sheet.get('sheet_name') or f"Sheet {sheet.get('page', 1)}"
        lines: List[str] = [f"Sheet: {sheet_name}"]
        rows = sheet.get('raw_rows', [])
        for row in rows[:max_rows]:
            values = ["" if cell is None else str(cell).strip() for cell in row]
            if any(value != '' for value in values):
                lines.append("\t".join(values))
        if len(rows) > max_rows:
            lines.append(f"... this sheet has more rows. Only the first {max_rows} were read.")
        by_page[int(sheet.get('page', 1))] = "\n".join(lines)

    total_chars = sum(len(text) for text in by_page.values())
    print(f"[DEBUG] Excel extracted {total_chars} chars from {len(sheets)} sheets")
    return TextResponse(byPage=by_page, charCount=total_chars)

def _extract_with_openpyxl_fallback(content: bytes, max_rows: int, max_cols: int) -> TextResponse:
    """Fallback openpyxl extraction when fastexcel is not available."""
    try:
        import openpyxl
        import io as _io
        
        wb = openpyxl.load_workbook(filename=_io.BytesIO(content), data_only=True, read_only=True)
        print(f"[DEBUG] openpyxl fallback: {len(wb.sheetnames)} sheets")
        
        by_page: Dict[int, str] = {}
        page_idx = 1
        
        for sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            lines: List[str] = [f"Sheet: {sheet_name}"]
            
            for r_idx, row in enumerate(ws.iter_rows(min_row=1, max_row=max_rows, max_col=max_cols, values_only=True), start=1):
                vals = [("" if v is None else str(v).strip()) for v in row if v is not None and str(v).strip()]
                
                if vals:
                    lines.append("\t".join(vals))
            
            if ws.max_row > max_rows:
                lines.append(f"... ({ws.max_row - max_rows} more rows)")
            
            page_text = "\n".join(lines)
            by_page[page_idx] = page_text
            page_idx += 1
        
        total_chars = sum(len(text) for text in by_page.values())
        print(f"[DEBUG] openpyxl fallback extracted {total_chars} chars")
        
        return TextResponse(byPage=by_page, charCount=total_chars)
        
    except Exception as e:
        print(f"[DEBUG] openpyxl fallback failed: {e}")
        return TextResponse(byPage={}, charCount=0)

def _extract_with_xml_fallback(content: bytes, max_rows: int, max_cols: int) -> Dict[int, str]:
    """XML parsing fallback for corrupted Excel files."""
    import zipfile
    import xml.etree.ElementTree as ET
    import re
    
    by_page: Dict[int, str] = {}
    page_idx = 1
    
    with zipfile.ZipFile(io.BytesIO(content), 'r') as zf:
        # Get shared strings first
        shared_strings = []
        if 'xl/sharedStrings.xml' in zf.namelist():
            try:
                shared_strings_xml = zf.read('xl/sharedStrings.xml')
                ss_root = ET.fromstring(shared_strings_xml)
                for si in ss_root.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}si'):
                    t = si.find('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t')
                    if t is not None and t.text:
                        shared_strings.append(t.text)
                print(f"[DEBUG] Loaded {len(shared_strings)} shared strings")
            except Exception as e:
                print(f"[DEBUG] Failed to load shared strings: {e}")
        
        # Find all worksheet files
        worksheet_files = [f for f in zf.namelist() if f.startswith('xl/worksheets/sheet') and f.endswith('.xml')]
        print(f"[DEBUG] Found worksheets: {worksheet_files}")
        
        for ws_file in worksheet_files[:10]:  # Limit to first 10 sheets
            try:
                ws_xml = zf.read(ws_file)
                root = ET.fromstring(ws_xml)
                
                # Extract sheet name
                sheet_name = f"Sheet {page_idx}"
                try:
                    wb_xml = zf.read('xl/workbook.xml')
                    wb_root = ET.fromstring(wb_xml)
                    sheets = wb_root.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheet')
                    if len(sheets) >= page_idx:
                        sheet_name = sheets[page_idx-1].get('name', f"Sheet {page_idx}")
                except:
                    pass
                
                # Parse cells into a grid structure
                cell_grid = {}  # {(row, col): value}
                max_row = 0
                max_col = 0
                
                cells = root.findall('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}c')
                print(f"[DEBUG] Found {len(cells)} cells in {ws_file}")
                
                for cell in cells[:max_rows * max_cols]:  # Limit cells
                    cell_ref = cell.get('r', '')
                    cell_type = cell.get('t', '')
                    
                    # Parse cell reference (e.g., "A1" -> row=1, col=1)
                    match = re.match(r'([A-Z]+)(\d+)', cell_ref)
                    if match:
                        col_letters = match.group(1)
                        row_num = int(match.group(2))
                        
                        # Convert column letters to number
                        col_num = 0
                        for char in col_letters:
                            col_num = col_num * 26 + (ord(char) - ord('A') + 1)
                        
                        # Get cell value
                        v_elem = cell.find('.//{http://schemas.openxmlformats.org/spreadsheetml/2006/main}v')
                        if v_elem is not None and v_elem.text:
                            value = v_elem.text
                            
                            # Handle shared strings
                            if cell_type == 's' and value.isdigit():
                                idx = int(value)
                                if idx < len(shared_strings):
                                    value = shared_strings[idx]
                            
                            cell_grid[(row_num, col_num)] = value
                            max_row = max(max_row, row_num)
                            max_col = max(max_col, col_num)
                
                # Convert grid to tabular format
                if cell_grid:
                    lines: List[str] = [f"Sheet: {sheet_name}"]
                    
                    for row in range(1, min(max_row + 1, max_rows + 1)):
                        row_values = []
                        for col in range(1, min(max_col + 1, max_cols + 1)):
                            value = cell_grid.get((row, col), '')
                            if value:
                                row_values.append(str(value))
                        
                        # Skip empty rows
                        if row_values:
                            lines.append("\t".join(row_values))
                    
                    if max_row > max_rows:
                        lines.append(f"... ({max_row - max_rows} more rows)")
                    
                    page_text = "\n".join(lines)
                    by_page[page_idx] = page_text
                    page_idx += 1
                    
            except Exception as e:
                print(f"[DEBUG] Failed to extract from {ws_file}: {e}")
                continue
    
    return by_page

def _normalize_tabular_rows(raw_rows: List[List[Any]], max_cols: int = 0) -> Tuple[List[str], List[List[str]]]:
    """Normalize row matrix while preserving column positions (including empty cells)."""
    if not raw_rows:
        return [], []

    clipped_rows: List[List[str]] = []
    for row in raw_rows:
        if not isinstance(row, list):
            row = list(row) if row is not None else []
        values = ["" if cell is None else str(cell).strip() for cell in row]
        if max_cols and max_cols > 0:
            values = values[:max_cols]
        clipped_rows.append(values)

    non_empty_rows = [row for row in clipped_rows if any(cell != "" for cell in row)]
    if not non_empty_rows:
        return [], []

    max_width = max(len(row) for row in non_empty_rows)
    padded_rows = [row + [""] * (max_width - len(row)) for row in non_empty_rows]

    last_non_empty_col = -1
    for row in padded_rows:
        for idx, cell in enumerate(row):
            if cell != "" and idx > last_non_empty_col:
                last_non_empty_col = idx

    if last_non_empty_col < 0:
        return [], []

    width = last_non_empty_col + 1
    normalized_rows = [row[:width] for row in padded_rows]

    if len(normalized_rows) == 1:
        single_row = normalized_rows[0][:]
        headers = [f"Col {idx + 1}" for idx in range(len(single_row))]
        return headers, [single_row]

    headers = normalized_rows[0][:]
    data_rows = [row[:] for row in normalized_rows[1:]]

    if not any(headers) and normalized_rows:
        headers = [f"Col {idx + 1}" for idx in range(len(normalized_rows[0]))]
        data_rows = [row[:] for row in normalized_rows]

    return headers, data_rows


def extract_tables_from_excel(content: bytes, max_rows: int = 2000, max_cols: int = 200) -> Dict[str, Any]:
    """Extract Excel tables per sheet while preserving full column structure."""
    tables: List[Dict[str, Any]] = []

    for sheet in _extract_excel_sheet_rows(content, max_rows=max_rows, max_cols=max_cols):
        headers, data_rows = _normalize_tabular_rows(sheet.get('raw_rows', []), max_cols=max_cols)
        if not headers and not data_rows:
            continue

        tables.append({
            'headers': headers,
            'rows': data_rows,
            'page': sheet.get('page', 1),
            'caption': f"Sheet: {sheet.get('sheet_name', sheet.get('page', 1))}",
            'sheet_name': sheet.get('sheet_name'),
            'confidence': sheet.get('confidence', 0.85),
        })

    return {'tables': tables, 'count': len(tables), 'file_type': 'excel'}

def _docx_split_pages(content: bytes) -> Dict[str, Any]:
    """The same pages extract_text_from_docx returns, so page counts, previews and exclusions agree."""
    try:
        return {'pages': _read_docx(content)["pages"]}
    except ImportError:
        raise HTTPException(status_code=500, detail="DOCX processing library not available")
    except Exception:
        # Fallback single page
        try:
            t = extract_text_from_docx(content)
            return {'pages': ["\n".join((t.byPage or {}).values())]}
        except Exception:
            return {'pages': [""]}

def extract_text_from_txt(content: bytes) -> TextResponse:
    """Extract text from plain text files"""
    try:
        text = _decode_text_file(content)
        return TextResponse(byPage={1: text}, charCount=len(text))
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="Invalid text encoding")

def extract_text_from_csv(content: bytes, max_rows: int = 500, max_cols: int = 100) -> TextResponse:
    """Extract text from CSV files with better formatting and pagination support"""
    try:
        import csv
        import io as _io
        
        text = _decode_text_file(content)
        reader = csv.reader(_io.StringIO(text))
        rows = list(reader)
        
        # Format as readable text
        if not rows:
            return TextResponse(byPage={1: ""}, charCount=0)
        
        # Limit rows and columns for display
        limited_rows = rows[:max_rows]
        limited_cols_data = []
        for row in limited_rows:
            limited_cols_data.append(row[:max_cols])
        
        # Find maximum column width for formatting
        max_widths = []
        for row in limited_cols_data:
            for i, cell in enumerate(row):
                if i >= len(max_widths):
                    max_widths.append(0)
                max_widths[i] = max(max_widths[i], len(str(cell)))
        
        # Format rows with proper alignment
        formatted_lines = []
        for row in limited_cols_data:
            formatted_cells = []
            for i, cell in enumerate(row):
                width = max_widths[i] if i < len(max_widths) else 20
                formatted_cells.append(str(cell).ljust(width))
            formatted_lines.append(" | ".join(formatted_cells))
        
        # Add truncation indicators if needed
        if len(rows) > max_rows:
            formatted_lines.append(f"... and {len(rows) - max_rows} more rows")
        if len(rows) > 0 and len(rows[0]) > max_cols:
            formatted_lines.append(f"... and {len(rows[0]) - max_cols} more columns")
        
        formatted_text = "\n".join(formatted_lines)
        return TextResponse(byPage={1: formatted_text}, charCount=len(formatted_text))
        
    except Exception as e:
        # Fallback to plain text extraction
        try:
            text = _decode_text_file(content)
            return TextResponse(byPage={1: text}, charCount=len(text))
        except:
            raise HTTPException(status_code=400, detail=f"CSV processing failed: {e}")

# --- Standalone image attachments (photos/scans of forms, worksheets, results pages) ---
IMAGE_MAX_PIXELS = int(os.getenv("LOCALSCRIBE_IMAGE_MAX_PIXELS", str(50_000_000)))  # ~50 megapixels
IMAGE_OCR_MAX_SIDE = 4000          # longest side handed to Tesseract (keeps OCR time bounded)
IMAGE_PREVIEW_MAX_SIDE = 1600      # in-memory preview only; never written to disk
IMAGE_MIN_TEXT_CHARS = 10          # fewer visible characters than this is treated as "no text found"
_IMAGE_OK_FORMATS = {"PNG", "JPEG", "TIFF"}

# User-facing messages (shown as-is by the app; contain no file content or names).
IMG_ERR_NO_OCR = "Reading text from images is not available on this computer. Attach a PDF instead, or open Troubleshooting."
IMG_ERR_TOO_BIG = "This image is too large to read safely. Try a smaller or lower-resolution photo or scan."
IMG_ERR_MULTIPAGE = "Multi-page TIFF files are not supported. Save each page as its own image, or combine them into a PDF."
IMG_ERR_UNREADABLE = "This image could not be opened. It may be damaged or not a supported image."
IMG_ERR_FORMAT = "This image format is not supported. Use PNG, JPG or TIFF."
IMG_ERR_NO_TEXT = "No readable text was found in this image. Try a sharper, straighter, better-lit photo or scan."
IMG_ERR_LITTLE_TEXT = "Almost no text was found in this image, so nothing was attached. Try a sharper, straighter photo or scan."


def _open_image_for_ocr(content: bytes):
    """Validate and normalise an uploaded image fully in memory.

    Returns (ocr_image, preview_jpeg_bytes). Raises HTTPException with a user-facing detail.
    """
    from PIL import Image, ImageOps
    import io as _io
    try:
        try:
            img = Image.open(_io.BytesIO(content))
            fmt = (img.format or "").upper()
            width, height = img.size  # header only; pixels not decoded yet
        except Image.DecompressionBombError:
            raise HTTPException(status_code=413, detail=IMG_ERR_TOO_BIG)
        except Exception:
            raise HTTPException(status_code=422, detail=IMG_ERR_UNREADABLE)
        if fmt not in _IMAGE_OK_FORMATS:
            raise HTTPException(status_code=415, detail=IMG_ERR_FORMAT)
        if width <= 0 or height <= 0 or width * height > IMAGE_MAX_PIXELS:
            raise HTTPException(status_code=413, detail=IMG_ERR_TOO_BIG)
        if int(getattr(img, "n_frames", 1) or 1) > 1:
            raise HTTPException(status_code=422, detail=IMG_ERR_MULTIPAGE)
        try:
            img.load()
            img = ImageOps.exif_transpose(img) or img  # honour camera rotation
            if img.mode in ("RGBA", "LA", "P", "PA"):
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[-1])
                img = bg
            elif img.mode != "RGB" and img.mode != "L":
                img = img.convert("L" if img.mode in ("1", "I", "I;16", "F") else "RGB")
        except HTTPException:
            raise
        except Image.DecompressionBombError:
            raise HTTPException(status_code=413, detail=IMG_ERR_TOO_BIG)
        except Exception:
            raise HTTPException(status_code=422, detail=IMG_ERR_UNREADABLE)
    finally:
        pass

    # Default page segmentation reads tables column by column and silently drops numbers; a plain
    # grayscale + contrast stretch and 2x enlargement of small images (used with psm 4 below) was far
    # more reliable on small-print results tables in testing.
    work = img.convert("L")
    if max(work.size) > IMAGE_OCR_MAX_SIDE:
        scale = IMAGE_OCR_MAX_SIDE / float(max(work.size))
        work = work.resize((max(1, int(work.width * scale)), max(1, int(work.height * scale))), Image.LANCZOS)

    prev = img
    if max(prev.size) > IMAGE_PREVIEW_MAX_SIDE:
        scale = IMAGE_PREVIEW_MAX_SIDE / float(max(prev.size))
        prev = prev.resize((max(1, int(prev.width * scale)), max(1, int(prev.height * scale))), Image.LANCZOS)
    buf = _io.BytesIO()
    prev.convert("RGB").save(buf, format="JPEG", quality=85)
    return work, buf.getvalue()


def _photo_tilt_degrees(gray_array) -> float:
    """Angle (-8 to 8) that makes the text lines level, from how sharply rows alternate ink and paper."""
    import numpy as np
    import cv2
    g = gray_array
    scale = 1000.0 / max(g.shape)
    if scale < 1:
        g = cv2.resize(g, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    ink = cv2.adaptiveThreshold(cv2.GaussianBlur(g, (3, 3), 0), 255, cv2.ADAPTIVE_THRESH_MEAN_C,
                                cv2.THRESH_BINARY_INV, 31, 12)
    h, w = ink.shape
    m = int(min(h, w) * 0.04)  # ignore the photo's edges, which are not text

    def sharpness(angle: float) -> float:
        turned = cv2.warpAffine(ink, cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1), (w, h))
        rows = turned[m:h - m, m:w - m].sum(1).astype(float)
        return float(((rows[1:] - rows[:-1]) ** 2).sum())

    coarse = max(np.arange(-8, 8.1, 0.5), key=sharpness)
    return float(max(np.arange(coarse - 0.5, coarse + 0.51, 0.1), key=sharpness))


def _image_ocr_variants(gray):
    """Preparations of the same photo, each with the page layout setting it reads best under.

    1. Contrast-stretched. 2. Lighting flattened: a shadow or glare made Tesseract read nothing at all.
    3. Flattened and straightened, read as one block: a tilt of even 1 degree lost most of the numbers in
       small-print tables. The caller keeps the reading Tesseract is most confident in.
    """
    from PIL import Image, ImageOps
    variants = []
    ac = ImageOps.autocontrast(gray, cutoff=1)
    variants.append((ac, "--psm 4"))
    try:
        import numpy as np
        import cv2
        g = np.asarray(gray)
        ks = max(15, (min(g.shape[:2]) // 20) | 1)
        bg = cv2.dilate(g, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ks, ks)))
        bg = cv2.GaussianBlur(bg, (0, 0), ks / 2)
        flat = np.clip(g.astype(np.float32) / np.maximum(bg, 1) * 255, 0, 255).astype(np.uint8)
        flat = cv2.normalize(flat, None, 0, 255, cv2.NORM_MINMAX)
        variants.append((Image.fromarray(flat), "--psm 4"))
        tilt = _photo_tilt_degrees(g)
        if abs(tilt) >= 0.2:
            h, w = flat.shape
            flat = cv2.warpAffine(flat, cv2.getRotationMatrix2D((w / 2, h / 2), tilt, 1), (w, h),
                                  flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        variants.append((Image.fromarray(flat), "--psm 6"))
    except Exception:
        pass  # OpenCV/numpy unavailable: contrast-stretched version only
    out = []
    for v, config in variants:
        if max(v.size) <= 2000:
            v = v.resize((v.width * 2, v.height * 2), Image.LANCZOS)  # small print reads better enlarged
        out.append((v, config))
    return out


def _tidy_image_ocr_text(text: str) -> str:
    """Whitespace-only tidy. Never rewrite words or drop lines here: this is clinical source text."""
    lines = [ln.rstrip() for ln in (text or "").replace("\r\n", "\n").replace("\r", "\n").replace("\x0c", "\n").split("\n")]
    out = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    return out


def _straightened_jpeg(jpeg: bytes) -> bytes:
    """A level copy for the drafting model: on a tilted table it slides numbers into the wrong rows."""
    from PIL import Image
    import numpy as np
    import io as _io
    img = Image.open(_io.BytesIO(jpeg))
    tilt = _photo_tilt_degrees(np.asarray(img.convert("L")))
    if abs(tilt) < 0.4:
        return jpeg
    fill = "white" if img.mode == "RGB" else 255
    out = _io.BytesIO()
    img.rotate(tilt, resample=Image.BICUBIC, expand=True, fillcolor=fill).save(out, format="JPEG", quality=92)
    return out.getvalue()


def _picture_is_legible(image, words: Dict[str, Any]) -> bool:
    """Whether a picture is clear enough for the drafting model, which invents scores it cannot see.

    Counting clear words is not enough: sharp headings over blurred scores would pass. So the marks on the page
    are found first, and nearly all of them, in every part of the page, must be readable.
    """
    known = [(str(text), float(conf) >= 60) for text, conf in zip(words["text"], words["conf"]) if re.search(r"\w\w", str(text))]
    clear = sum(ok for _, ok in known)
    if clear < 5 or clear < 0.6 * len(known):
        return False
    try:
        import cv2
        import numpy as np
        from PIL import Image
    except ImportError:
        return False
    boxes = [(left, top, left + width, top + height) for text, conf, left, top, width, height
             in zip(words["text"], words["conf"], words["left"], words["top"], words["width"], words["height"])
             if float(conf) >= 60 and re.search(r"\w", str(text))]
    letter = float(np.median([bottom - top for _, top, _, bottom in boxes]))
    gray = np.asarray(image.convert("L"))
    height, width = gray.shape
    smooth = cv2.GaussianBlur(gray, (0, 0), max(1.0, letter / 10))
    paper = cv2.medianBlur(cv2.resize(smooth, None, fx=0.25, fy=0.25), min(255, 2 * int(letter / 4) + 31))
    darkness = cv2.resize(paper, (width, height)).astype(int) - smooth
    ink = (darkness > 0.25 * max(20.0, float(np.percentile(darkness, 99)))).astype(np.uint8)
    ink = cv2.dilate(ink, np.ones((1, max(1, int(letter * 0.5))), np.uint8))  # letters of one word become one mark
    _, _, stats, _ = cv2.connectedComponentsWithStats(ink)
    marks = [(x, y, x + w, y + h) for x, y, w, h, _ in stats[1:].tolist()
             if 0.4 * letter <= h <= 2.5 * letter and 0.3 * letter <= w <= 25 * letter
             and x > 2 and y > 2 and x + w < width - 2 and y + h < height - 2]

    def was_read(mark) -> bool:
        return any(min(mark[2], box[2]) - max(mark[0], box[0]) > 0.4 * (mark[2] - mark[0])
                   and min(mark[3], box[3]) > max(mark[1], box[1]) for box in boxes)

    unread = [mark for mark in marks if not was_read(mark)]
    if len(unread) > 150:
        return False
    if unread:
        # Tesseract skips clear rows when a page slopes, so what it skipped is read again as a plain list.
        line, step, edge = 48, 82, int(letter * 0.25)
        sheet = Image.new("L", (900, step * len(unread) + 40), int(np.percentile(gray, 80)))
        for index, (x0, y0, x1, y1) in enumerate(unread):
            piece = image.convert("L").crop((max(0, x0 - edge), max(0, y0 - edge), x1 + edge, y1 + edge))
            piece = piece.resize((min(860, max(1, piece.width * line // piece.height)), line))
            sheet.paste(piece, (20, 20 + index * step))
        again: Dict[str, Any] = {}
        _ocr_pil_image_scored(sheet, config="--psm 6", words=again)
        found = {int((top + tall / 2 - 20) // step) for text, conf, top, tall
                 in zip(again["text"], again["conf"], again["top"], again["height"])
                 if float(conf) >= 60 and re.search(r"\w", str(text))}
        unread = [mark for index, mark in enumerate(unread) if index not in found]
    if len(unread) * 3 > len(marks):
        return False
    rows: List[Tuple[float, List[bool]]] = []
    missing = set(unread)
    for mark in sorted(marks, key=lambda m: m[1] + m[3]):
        middle = (mark[1] + mark[3]) / 2
        if not rows or middle - rows[-1][0] >= 0.7 * letter:
            rows.append((middle, []))
        rows[-1][1].append(mark in missing)
    for index in range(max(1, len(rows) - 2)):
        nearby = [is_missing for _, row in rows[index:index + 3] for is_missing in row]
        if sum(nearby) >= 4 and sum(nearby) > 0.4 * len(nearby):
            return False  # one unreadable part, such as the score column
    return True


def extract_text_from_image(content: bytes, entry: Optional[Dict[str, Any]] = None) -> TextResponse:
    """OCR a PNG/JPEG/TIFF photo or scan with local Tesseract. Memory only; nothing is logged."""
    if not _tesseract_available():
        raise HTTPException(status_code=503, detail=IMG_ERR_NO_OCR)
    work, preview = _open_image_for_ocr(content)
    if entry is not None:
        entry['_image_preview'] = preview  # in memory only, for the preview pane
    try:
        # Keep the preparation with the most confidently read text (dropped digits are the main failure).
        raw = ""
        best = float("-inf")
        for variant, config in _image_ocr_variants(work):
            words: Dict[str, Any] = {}
            candidate, score = _ocr_pil_image_scored(variant, config=config, words=words)
            if entry is not None and not entry.get('_image_legible') and _picture_is_legible(variant, words):
                entry['_image_legible'] = True
            if candidate and score > best:
                raw, best = candidate, score
    except HTTPException as exc:
        if exc.status_code == 503:
            raise HTTPException(status_code=503, detail=IMG_ERR_NO_OCR)
        raise HTTPException(status_code=500, detail="This image could not be read. Try again or use a different file.")
    text = _tidy_image_ocr_text(raw)
    visible = len(re.sub(r"\s", "", text))
    if visible == 0:
        raise HTTPException(status_code=422, detail=IMG_ERR_NO_TEXT)
    if visible < IMAGE_MIN_TEXT_CHARS:
        raise HTTPException(status_code=422, detail=IMG_ERR_LITTLE_TEXT)
    return TextResponse(byPage={1: text}, charCount=len(text), ocr=True, ocrEngine='tesseract', ocrTried=True)

def extract_text_from_html(content: bytes) -> TextResponse:
    """Extract visible text from HTML using html2text library for reliable conversion."""
    try:
        import html2text
    except ImportError:
        # Fallback: use BeautifulSoup if html2text not available
        try:
            from bs4 import BeautifulSoup  # type: ignore
            html = _decode_text_file(content)
            soup = BeautifulSoup(html, 'html.parser')
            
            # Remove unwanted elements (but keep tables for text extraction)
            for tag in soup(['script', 'style', 'noscript', 'head']):
                tag.decompose()
            
            # Get clean text
            text = soup.get_text(separator='\n', strip=True)
            # Clean up multiple newlines
            text = '\n'.join(line.strip() for line in text.split('\n') if line.strip())
            
            return TextResponse(byPage={1: text}, charCount=len(text))
        except ImportError:
            # Final fallback: basic regex
            import re
            text = _decode_text_file(content)
            text = re.sub(r'<script[\s\S]*?</script>', ' ', text, flags=re.I)
            text = re.sub(r'<style[\s\S]*?</style>', ' ', text, flags=re.I)
            text = re.sub(r'<[^>]+>', ' ', text)
            text = re.sub(r'\s+', ' ', text).strip()
            return TextResponse(byPage={1: text}, charCount=len(text))

    # Use html2text for reliable HTML to text conversion
    html = _decode_text_file(content)
    
    # Clean up HTML and remove tables to avoid duplication with Data tab
    try:
        from bs4 import BeautifulSoup  # type: ignore
        soup = BeautifulSoup(html, 'html.parser')
        # Remove unwanted elements and tables to avoid duplication
        for tag in soup(['script', 'style', 'noscript', 'head', 'table']):
            tag.decompose()
        # Get the cleaned HTML without tables
        cleaned_html = str(soup)
    except Exception:
        # If BeautifulSoup isn't available, proceed with raw html
        cleaned_html = html
    
    # Configure html2text for comprehensive text extraction
    h = html2text.HTML2Text()
    h.ignore_links = False
    h.ignore_images = True
    h.ignore_emphasis = False
    h.ignore_tables = True  # Ignore tables since they're handled in Data tab
    h.ignore_anchors = False  # Include anchor text
    h.body_width = 0  # Don't wrap lines
    h.unicode_snob = True
    h.escape_snob = False  # Don't escape special characters
    h.mark_code = True  # Mark code blocks
    h.wrap_links = False  # Don't wrap links
    h.wrap_list_items = False  # Better list formatting
    
    # Convert HTML to text
    text = h.handle(cleaned_html)
    
    # Clean up the text with better spacing
    lines = []
    for line in text.split('\n'):
        line = line.strip()
        if line and not line.isspace():
            lines.append(line)
    
    # Preserve markdown/list structure for notes rendering.
    clean_text = text.replace('\r\n', '\n').replace('\r', '\n')

    # Clean up spacing while keeping paragraph/list boundaries.
    import re
    clean_text = re.sub(r'[ \t]+\n', '\n', clean_text)
    clean_text = re.sub(r'\n{3,}', '\n\n', clean_text)  # Max 2 newlines
    clean_text = clean_text.strip()
    
    return TextResponse(byPage={1: clean_text}, charCount=len(clean_text))

def extract_transcript_from_audio(content: bytes, mime: str) -> TranscriptResponse:
    """
    Extract transcript from audio attachments using Whisper.cpp Distil-medium.

    Live dictation remains separate and uses Vosk WebSocket streaming.
    """
    try:
        import tempfile
        import os
        import wave

        model_file = _ensure_whispercpp_session_model(download_if_missing=False)
        if not model_file:
            raise HTTPException(status_code=503, detail="stt_session_model_missing")

        runtime, runtime_error, _cli_path = _resolve_session_stt_runtime()
        if runtime is None:
            raise HTTPException(status_code=503, detail=str(runtime_error or "stt_session_model_unavailable"))

        if runtime == "pywhispercpp":
            model = WARMED_MODELS.get('whispercpp')
            if model is None:
                _apply_whispercpp_backend_env(STT_BACKEND_TARGET)
                model, _backend = _load_whispercpp_model_with_gpu_fallback(model_file)
                WARMED_MODELS['whispercpp'] = model
            result_text = _transcribe_wav_with_model(model, content)
        else:
            result_text, _mode = _run_whisper_cli_transcribe_wav(content, model_file, STT_BACKEND_TARGET)
            result_text = (result_text or "").strip()
        result_text = _drop_non_speech_text(result_text)
        if result_text:
            with wave.open(io.BytesIO(content), 'rb') as wf:
                duration_s = wf.getnframes() / float(wf.getframerate() or 16000)
        else:
            duration_s = 0.0
        transcript_segments = [
            TranscriptSegment(start=0.0, end=float(duration_s), text=result_text)
        ] if result_text else []
        formatted_text = result_text

        return TranscriptResponse(segments=transcript_segments, fullText=formatted_text)

    except ImportError:
        raise HTTPException(status_code=503, detail="whispercpp_not_available")

@app.get('/healthz')
async def healthz():
    return {"status": "ok", "service": "attachments", "ocr": _tesseract_available()}

def _build_attachment_status_payload(attachment_id: str) -> Dict[str, Any]:
    """Return standardized diagnostic/status payload for an attachment."""
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    mime = entry.get('mime') or ''
    detected = entry.get('type') or detect_file_type(mime, entry.get('name', ''))

    codes: List[str] = []
    details: Dict[str, Any] = {}

    # Content presence
    if not entry.get('content'):
        codes.append('no_content')

    # Unsupported types
    if detected not in ['pdf', 'docx', 'txt', 'audio', 'html', 'csv', 'excel', 'image', 'unknown']:
        codes.append('unsupported')

    # Library availability diagnostics for likely operations
    if detected == 'pdf':
        try:
            import pypdfium2 as pdfium  # noqa: F401
            details['pypdfium2'] = 'ok'
        except Exception:
            codes.append('lib_missing:pypdfium2')
            details['pypdfium2'] = 'missing'
        try:
            import pdfplumber  # noqa: F401
            details['pdfplumber'] = 'ok'
        except Exception:
            details['pdfplumber'] = 'missing'

    # DOCX
    if detected == 'docx':
        try:
            from docx import Document  # noqa: F401
            details['docx'] = 'ok'
        except Exception:
            codes.append('lib_missing:docx')
            details['docx'] = 'missing'
    elif detected == 'doc':
        details['doc'] = 'legacy_unsupported'

    # OCR availability if needed (scanned PDFs and standalone images)
    if detected in ['pdf', 'image']:
        if not _tesseract_available():
            codes.append('no_ocr')
            details['ocr'] = 'missing'
        else:
            details['ocr'] = 'ok'

    # Partial flag: reflect measures partial if present
    if isinstance(entry.get('measures'), dict) and entry['measures'].get('partial'):
        codes.append('partial')

    # Also reflect if text extraction tried OCR and failed
    try:
        t = entry.get('text') or {}
        if t.get('ocrTried') and (t.get('ocrError') or '').startswith('no_ocr'):
            if 'no_ocr' not in codes:
                codes.append('no_ocr')
    except Exception:
        pass

    return {
        'codes': codes,
        'detectedType': detected,
        'details': details,
        'textStatus': entry.get('text_status', 'pending'),
        'textError': entry.get('text_error', None),
        'measures_status': entry.get('measures_status', 'pending'),
        'measuresStatus': entry.get('measures_status', 'pending'),
    }


@app.get('/attachments/{attachment_id}/status')
async def get_attachment_status(attachment_id: str):
    """Return standardized diagnostic codes for an attachment.
    codes: no_content, unsupported, no_ocr, lib_missing:pypdfium2, lib_missing:pdfplumber, lib_missing:docx, partial
    """
    return _build_attachment_status_payload(attachment_id)

@app.post('/attachments/prepare')
async def prepare_attachment(req: PrepareRequest):
    """Prepare attachment for processing - detect type and validate"""
    logging.info("PREPARE endpoint called")
    # ... (rest of the code remains the same)
    
    detected_type = detect_file_type(req.mime, req.name)
    logging.debug(f"Detected type: {detected_type}")

    # Store basic attachment info in cache
    attachment_cache[req.attachmentId] = {
        'type': detected_type,
        'mime': req.mime,
        'size': req.size,
        'name': req.name,
        'prepared_at': datetime.utcnow().isoformat(),
        'text_status': 'pending',  # Initialize status
        'measures_status': 'pending',
        'measures': None,
        '_measures_generation': 0,
        '_source_generation': 0,
        'source_released': False,
        'released_page_count': None,
        'thumbnail_cache_ready': False,
    }

    can_process = detected_type in ['pdf', 'docx', 'txt', 'csv', 'excel', 'audio', 'html', 'image']
    logging.debug(f"Can process: {can_process}")
    logging.debug(f"Stored in cache. Cache size: {len(attachment_cache)}")
    if detected_type == 'pdf':
        _log_pdf_attachment_debug('prepare_attachment', req.attachmentId, attachment_cache.get(req.attachmentId))

    return PrepareResponse(
        attachmentId=req.attachmentId,
        detectedType=detected_type,
        canProcess=can_process
    )

# --- Compatibility endpoints expected by the front-end client ---
@app.put('/attachments/{attachment_id}/content')
async def put_attachment_content(attachment_id: str, request: Request):
    """Accept raw bytes for an attachment and cache them in memory."""
    print(f"\n[DEBUG] ===== CONTENT UPLOAD ENDPOINT CALLED =====")
    print(f"[DEBUG] Timestamp: {datetime.utcnow().isoformat()}")
    print(f"[DEBUG] Attachment ID: {attachment_id}")
    print(f"[DEBUG] Content-Type: {request.headers.get('content-type')}")
    print(f"[DEBUG] Content-Length: {request.headers.get('content-length')}")
    
    content_length_raw = request.headers.get('content-length')
    if content_length_raw:
        try:
            declared_bytes = int(content_length_raw)
            if declared_bytes > MAX_ATTACHMENT_UPLOAD_BYTES:
                raise HTTPException(
                    status_code=413,
                    detail=f"Attachment exceeds max upload size ({MAX_ATTACHMENT_UPLOAD_BYTES} bytes)",
                )
        except ValueError:
            pass

    body = await request.body()
    print(f"[DEBUG] Body size: {len(body)} bytes")
    if len(body) > MAX_ATTACHMENT_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Attachment exceeds max upload size ({MAX_ATTACHMENT_UPLOAD_BYTES} bytes)",
        )
    
    if not body:
        print(f"[DEBUG] ERROR: Empty body")
        raise HTTPException(status_code=400, detail="Empty body")
        
    if attachment_id not in attachment_cache:
        print(f"[DEBUG] WARNING: Attachment {attachment_id} not in cache, creating entry")
        # This case is unlikely if 'prepare' is always called first, but good for robustness
        attachment_cache[attachment_id] = {
            'type': 'unknown',
            'mime': request.headers.get('content-type', 'application/octet-stream'),
            'size': len(body),
            'name': f'{attachment_id}',
            'prepared_at': datetime.utcnow().isoformat(),
            'text_status': 'pending',
            'measures_status': 'pending',
            'measures': None,
            '_measures_generation': 0,
            '_source_generation': 0,
            'source_released': False,
            'released_page_count': None,
            'thumbnail_cache_ready': False,
        }
    else:
        print(f"[DEBUG] Attachment {attachment_id} found in cache")
        
    entry = attachment_cache[attachment_id]
    entry['content'] = body
    entry['size'] = len(body)
    entry['mime'] = request.headers.get('content-type', entry.get('mime', 'application/octet-stream'))
    entry['type'] = _refine_word_type_from_content(
        str(entry.get('type') or 'unknown'),
        str(entry.get('mime') or ''),
        str(entry.get('name') or ''),
        body,
    )
    entry['_source_generation'] = int(entry.get('_source_generation', 0) or 0) + 1
    entry['source_released'] = False
    entry['released_page_count'] = None
    entry['thumbnail_cache_ready'] = False
    entry.pop('_thumbnails', None)
    entry['text_status'] = 'pending'
    entry.pop('text_error', None)
    entry.pop('text', None)
    entry.pop('_image_preview', None)
    entry.pop('_image_legible', None)  # each picture earns this for itself
    entry['measures_status'] = 'queued'
    entry.pop('measures_error', None)
    entry.pop('_measures_job_running', None)
    entry['_measures_generation'] = int(entry.get('_measures_generation', 0) or 0) + 1
    generation = entry['_measures_generation']
    is_pdf = entry.get('type') == 'pdf' or (entry.get('mime') or '').startswith('application/pdf')
    pressure_profile = _build_attachment_pressure_profile(entry)
    entry['_pressure_profile'] = pressure_profile
    print(
        f"[DEBUG] Attachment pressure profile for {attachment_id}: "
        f"reason={pressure_profile.get('reason')} size={pressure_profile.get('sizeBytes')} "
        f"stt_active={pressure_profile.get('sttActive')} stt_waiting={pressure_profile.get('sttWaiting')}"
    )

    # Legacy .doc is not supported by the local parser stack.
    if entry.get('type') == 'doc':
        entry['text_status'] = 'failed'
        entry['text_error'] = 'Legacy .doc format is not supported. Please convert to .docx or PDF and upload again.'
        entry['measures_status'] = 'completed'
        entry.pop('measures', None)
        print(f"[DEBUG] Legacy DOC detected for {attachment_id}; skipping processing with explicit guidance.")
        return {'ok': True}
    
    # Only run async job for PDFs - other files get simple sync extraction
    if is_pdf:
        entry['measures'] = {
            'rows': [],
            'count': 0,
            'computedAt': datetime.utcnow().isoformat(),
            'partial': True,
            'progress': {'completedPages': 0, 'totalPages': None},
        }
        if pressure_profile.get('measuresDelaySeconds'):
            entry['measures_status'] = 'queued'
    else:
        # For non-PDF: mark as completed, will extract tables sync in /measures endpoint
        entry.pop('measures', None)
        entry['measures_status'] = 'completed'
    entry.pop('facts', None)
    entry.pop('_ocr_original_pages', None)

    print(f"[DEBUG] Content stored. Cache size: {len(attachment_cache)}")
    print(f"[DEBUG] Cache keys: {list(attachment_cache.keys())}")
    if is_pdf:
        print(f"[DEBUG] Measures generation {generation} queued for {attachment_id}")
        _log_pdf_attachment_debug('content_uploaded_pdf', attachment_id, entry, generation=generation, pressure_profile=pressure_profile)
    else:
        print(f"[DEBUG] Measures extraction skipped for type={entry.get('type')} mime={entry.get('mime')} (not a PDF)")

    # Trigger background processing for non-audio files only.
    is_audio = (entry.get('type') == 'audio') or str(entry.get('mime') or '').startswith('audio/')
    if is_audio:
        print(f"[DEBUG] Skipping generic background text extraction for audio attachment {attachment_id} (handled by STT pipeline)")
    else:
        print(f"[DEBUG] Starting background processing for {attachment_id}")
        asyncio.create_task(_process_attachment_background_safe(attachment_id))
    if is_pdf:
        _schedule_measures_job(attachment_id, generation)

    return { 'ok': True }

class CorrectedPageText(BaseModel):
    text: str


@app.put('/attachments/{attachment_id}/text/page/{idx}')
async def put_corrected_image_text(attachment_id: str, idx: int, payload: CorrectedPageText):
    """Store the clinician's corrected OCR text for an image attachment.

    Replaces the cached original so Smart Retrieval, facts and page-text reads
    can never serve the pre-correction text. Image attachments only.
    """
    entry = attachment_cache.get(attachment_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Attachment not found")
    if entry.get('type') != 'image':
        raise HTTPException(status_code=400, detail="Corrections are only stored for image attachments")
    if len(payload.text) > 2_000_000:
        raise HTTPException(status_code=413, detail="Text too long")
    pages = _normalize_text_pages(entry)
    # Keep the first reading in memory so "Revert to original" can bring it back.
    entry.setdefault('_ocr_original_pages', dict(pages))
    pages[max(1, int(idx))] = payload.text
    _replace_image_text(attachment_id, entry, pages)
    return {'ok': True}


def _replace_image_text(attachment_id: str, entry: Dict[str, Any], pages: Dict[int, str]) -> None:
    _update_entry_text_pages(entry, pages)
    entry.pop('facts', None)  # re-derived from the new text on next read
    entry.pop('rag', None)
    entry['rag_status'] = 'not_started'
    try:
        from services.rag.indexer import drop_cached_index
        drop_cached_index(attachment_id)
    except Exception:
        pass


@app.delete('/attachments/{attachment_id}/text/corrections')
async def discard_image_text_corrections(attachment_id: str):
    """Restore the text as first read from an image attachment."""
    entry = attachment_cache.get(attachment_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Attachment not found")
    if entry.get('type') != 'image':
        raise HTTPException(status_code=400, detail="Corrections are only stored for image attachments")
    original = entry.pop('_ocr_original_pages', None)
    if original is not None:
        _replace_image_text(attachment_id, entry, dict(original))
    return {'ok': True}


@app.get('/attachments/{attachment_id}/text')
async def get_attachment_text(attachment_id: str, maxPages: Optional[int] = None, maxSeconds: Optional[int] = None, maxBytes: Optional[int] = None):
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]

    # Return text only if it has been processed and is available
    if entry.get('text_status') == 'completed' and 'text' in entry:
        return entry['text']
    
    # For other statuses ('pending', 'processing', 'failed'), return nothing.
    # The client should use the '/status' endpoint to know the state.
    return None

def _schedule_measures_job(attachment_id: str, generation: Optional[int] = None) -> None:
    entry = attachment_cache.get(attachment_id)
    if not entry:
        return
    if generation is None:
        generation = entry.get('_measures_generation')
    if generation is None:
        return
    delay_seconds = 0.0
    pressure_profile = entry.get('_pressure_profile')
    if isinstance(pressure_profile, dict):
        try:
            delay_seconds = max(0.0, float(pressure_profile.get('measuresDelaySeconds') or 0.0))
        except Exception:
            delay_seconds = 0.0
    if entry.get('_measures_job_running') == generation:
        return
    if entry.get('_measures_job_scheduled') == generation:
        return
    if not entry.get('content'):
        return
    entry['_measures_job_scheduled'] = generation

    async def _schedule() -> None:
        try:
            if delay_seconds > 0:
                await asyncio.sleep(delay_seconds)
            current_entry = attachment_cache.get(attachment_id)
            if not current_entry:
                return
            if current_entry.get('_measures_generation') != generation:
                return
            if current_entry.get('_measures_job_running') == generation:
                return
            current_entry['_measures_job_running'] = generation
            await _run_measures_background_job(attachment_id, generation)
        finally:
            final_entry = attachment_cache.get(attachment_id)
            if final_entry and final_entry.get('_measures_job_scheduled') == generation:
                final_entry.pop('_measures_job_scheduled', None)

    asyncio.create_task(_schedule())


def _format_measures_payload(entry: Dict[str, Any], payload: Optional[Dict[str, Any]] = None, *, partial_override: Optional[bool] = None) -> Dict[str, Any]:
    base = dict(payload or {})
    rows = base.get('rows')
    if not isinstance(rows, list):
        rows = []
    base['rows'] = rows
    base['count'] = len(rows)
    base.setdefault('computedAt', datetime.utcnow().isoformat())
    if partial_override is not None:
        base['partial'] = partial_override
    else:
        partial_flag = base.get('partial')
        if partial_flag is None:
            base['partial'] = entry.get('measures_status') != 'completed'
        else:
            base['partial'] = bool(partial_flag)
    completed = entry.get('measures_completed_pages')
    total = entry.get('measures_total_pages')
    progress = base.get('progress') if isinstance(base.get('progress'), dict) else None
    if not progress or ('completedPages' not in progress and 'totalPages' not in progress):
        if completed is not None or total is not None:
            base['progress'] = {
                'completedPages': completed or 0,
                'totalPages': total,
            }
    status = entry.get('measures_status')
    if status:
        base['status'] = status
    error = entry.get('measures_error')
    if error:
        base['error'] = error
    return base


async def _run_measures_background_job(attachment_id: str, generation: int) -> None:
    entry = attachment_cache.get(attachment_id)
    if not entry:
        _log_pdf_attachment_debug('measures_job_missing_entry_on_start', attachment_id, None, generation=generation)
        return
    if entry.get('_measures_generation') != generation:
        _log_pdf_attachment_debug('measures_job_generation_mismatch_on_start', attachment_id, entry, generation=generation)
        return
    content = entry.get('content')
    if not content:
        entry['measures_status'] = 'failed'
        entry['measures_error'] = 'no_content'
        entry.pop('_measures_job_running', None)
        return
    import tempfile
    import os as _os
    tmp_file_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.pdf', delete=False) as tmp_file:
            tmp_file.write(content)
            tmp_file_path = tmp_file.name
        try:
            from services.data_extractor import start_extraction_job, get_extraction_progress  # type: ignore
        except ImportError:
            entry['measures_status'] = 'failed'
            entry['measures_error'] = 'extractor_unavailable'
            return
        try:
            job = start_extraction_job(tmp_file_path)
        except Exception as exc:
            entry['measures_status'] = 'failed'
            entry['measures_error'] = str(exc)
            _log_pdf_attachment_debug('measures_job_start_failed', attachment_id, entry, generation=generation, error=str(exc))
            return
        _log_pdf_attachment_debug('measures_job_started', attachment_id, entry, generation=generation, job_id=job.get('job_id'))
        total_pages = int(job.get('total_pages') or 0)
        entry['measures_total_pages'] = total_pages or None
        total_pages_value = entry['measures_total_pages']
        entry['measures_completed_pages'] = 0
        entry['measures_status'] = 'processing'
        entry['measures_error'] = None
        snapshot_rows: List[Dict[str, Any]] = []
        
        # Add overall job timeout (5 minutes)
        job_start_time = time.time()
        job_timeout = 300  # 5 minutes
        
        page_table_counts: Dict[int, int] = {}
        last_progress_signature: Optional[Tuple[int, int, int, bool]] = None

        while True:
            await asyncio.sleep(0.5)
            
            # Check overall job timeout
            if time.time() - job_start_time > job_timeout:
                print(f"[DEBUG] Job timeout ({job_timeout}s) - completing with partial results")
                entry['measures_status'] = 'completed'
                entry['measures_error'] = f'Job timeout after {job_timeout}s - partial results'
                break
            
            current_entry = attachment_cache.get(attachment_id)
            if not current_entry or current_entry.get('_measures_generation') != generation:
                _log_pdf_attachment_debug(
                    'measures_job_entry_lost_or_generation_changed',
                    attachment_id,
                    current_entry,
                    generation=generation,
                )
                break
            progress = get_extraction_progress(job['job_id'])
            if progress.get('error'):
                entry['measures_status'] = 'failed'
                entry['measures_error'] = progress['error']
                entry['measures'] = _format_measures_payload(
                    entry,
                    {
                        'rows': snapshot_rows,
                        'progress': {
                            'completedPages': progress.get('completed_count', 0),
                            'totalPages': total_pages_value,
                        },
                    },
                    partial_override=True,
                )
                _log_pdf_attachment_debug('measures_job_failed', attachment_id, entry, generation=generation, error=progress['error'])
                break
            results = progress.get('results') or []
            rows: List[Dict[str, Any]] = []
            current_page_counts: Dict[int, int] = {}
            for item in sorted(results, key=lambda x: x.get('page', 0)):
                page_tables = item.get('tables') or []
                page_number = item.get('page')
                table_count = len(page_tables)
                current_page_counts[page_number] = table_count
                previous_count = page_table_counts.get(page_number)
                # Only log when a page sees new or different table count
                if previous_count is None or previous_count != table_count:
                    print(f"[DEBUG] Page {page_number}: {table_count} tables")
                rows.extend(page_tables)
            page_table_counts = current_page_counts
            snapshot_rows = rows
            
            # Log failed pages
            failed_pages = progress.get('failed_pages', [])
            failed_details = progress.get('failed_details', {})
            if failed_pages:
                print(f"[DEBUG] Failed pages: {failed_pages}")
                for page, error in failed_details.items():
                    print(f"[DEBUG]   Page {page}: {error}")
            
            completed_count = progress.get('completed_count', len(progress.get('completed_pages', [])))
            processed_count = progress.get('processed_count', completed_count)
            entry['measures_completed_pages'] = processed_count  # Show total processed (success + failed)
            payload = {
                'rows': rows,
                'progress': {
                    'completedPages': completed_count,
                    'totalPages': total_pages_value,
                },
                'partial': not progress.get('done', False),
            }
            entry['measures'] = _format_measures_payload(entry, payload)

            progress_signature = (
                completed_count,
                len(rows),
                len(failed_pages),
                bool(progress.get('done')),
            )
            if progress_signature != last_progress_signature:
                print(
                    f"[DEBUG] Progress update: completed {completed_count}/{total_pages_value} pages, "
                    f"{len(failed_pages)} failed, tables collected {len(rows)}, "
                    f"done={progress.get('done', False)}"
                )
                last_progress_signature = progress_signature
                _log_pdf_attachment_debug(
                    'measures_job_progress',
                    attachment_id,
                    entry,
                    generation=generation,
                    completed_count=completed_count,
                    failed_pages=len(failed_pages),
                    table_rows=len(rows),
                    done=bool(progress.get('done')),
                )

            # Some extractor runs can leave `done` false even after every page has
            # been accounted for. Treat "all pages processed" as terminal so the
            # frontend does not poll and spin indefinitely once the useful PDF
            # results are already available.
            all_pages_accounted_for = bool(total_pages_value) and processed_count >= int(total_pages_value)
            if all_pages_accounted_for and not progress.get('done'):
                progress = dict(progress)
                progress['done'] = True

            if progress.get('done'):
                # Include failed pages info in completion message if any
                if failed_pages:
                    entry['measures_error'] = f"{len(failed_pages)} pages failed: {', '.join(map(str, failed_pages))}"
                    print(f"[DEBUG] Job completed with {len(failed_pages)} failed pages")
                else:
                    print(f"[DEBUG] Job completed successfully - all pages processed")
                
                entry['measures_status'] = 'completed'
                entry['measures'] = _format_measures_payload(
                    entry,
                    {
                        'rows': rows,
                        'progress': {
                            'completedPages': processed_count,
                            'totalPages': total_pages_value,
                        },
                        'error': entry.get('measures_error'),
                    },
                    partial_override=False,
                )
                _log_pdf_attachment_debug('measures_job_completed', attachment_id, entry, generation=generation, failed_pages=failed_pages)
                # Clean up temp file AFTER job is done
                if tmp_file_path:
                    try:
                        if _os.path.exists(tmp_file_path):
                            _os.unlink(tmp_file_path)
                    except Exception:
                        pass
                break
            entry['measures_status'] = 'processing'
    finally:
        entry = attachment_cache.get(attachment_id)
        if entry and entry.get('_measures_job_running') == generation:
            entry.pop('_measures_job_running', None)


@app.get('/attachments/{attachment_id}/measures')
async def get_attachment_measures(attachment_id: str):
    """
    Get extracted measures data for RAG integration.
    
    This endpoint serves as the primary interface for the frontend to access
    extracted psychometric measures data. The data is stored in short-term memory
    (attachment_cache) to enable real-time editing and RAG integration for AI draft generation.
    
    RAG Integration:
    - Measures data flows to the frontend MeasuresStore (ephemeral session storage)
    - Edited measures are passed to the RAG system for AI draft generation
    - Data is cleared on session/note close for PHI safety
    
    Returns:
        - rows: List of extracted measures tables
        - count: Number of measures found
        - computedAt: Timestamp of extraction
        - partial: Always false (synchronous extraction)
    """
    logging.info(f"--- GET /measures endpoint called for attachment {attachment_id} ---")
    if attachment_id not in attachment_cache:
        _log_pdf_attachment_debug('get_measures_missing_attachment', attachment_id, None)
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    # Prefer vector-PDF pipeline for PDFs using cached bytes
    try:
        mime = entry.get('mime') or ''
        detected = entry.get('type') or detect_file_type(mime, entry.get('name', ''))
    except Exception:
        mime = ''
        detected = ''

    if (detected == 'pdf' or mime.startswith('application/pdf')):
        if entry.get('content'):
            measures_status = entry.get('measures_status')
            cached_data = entry.get('measures')
            if measures_status != 'completed' or not cached_data:
                _schedule_measures_job(attachment_id, entry.get('_measures_generation'))
        cached_payload = entry.get('measures') if isinstance(entry.get('measures'), dict) else None
        if cached_payload:
            formatted = _format_measures_payload(entry, cached_payload)
            _log_pdf_attachment_debug(
                'get_measures_formatted_payload',
                attachment_id,
                entry,
                row_count=len(formatted.get('rows', [])),
                status=formatted.get('status'),
                partial=formatted.get('partial'),
                progress=formatted.get('progress'),
                raw_cached_partial=cached_payload.get('partial'),
                measures_status=entry.get('measures_status'),
            )
            _log_pdf_attachment_debug('get_measures_return_cached', attachment_id, entry, row_count=len(formatted.get('rows', [])), status=formatted.get('status'))
            print(f"[DEBUG] Returning cached measures: {len(formatted.get('rows', []))} tables, status={formatted.get('status')}")
            return formatted
        empty_result = _format_measures_payload(entry, {'rows': []}, partial_override=True)
        _log_pdf_attachment_debug('get_measures_return_empty_partial', attachment_id, entry, status=empty_result.get('status'))
        print(f"[DEBUG] Returning empty measures (no cache yet): status={empty_result.get('status')}")
        return empty_result


    # Text-based pipeline (non-PDFs only)
    content = entry.get('content')
    if not content:
        raise HTTPException(status_code=400, detail="Text extraction required before measures calculation")

    requires_text_hydration = detected in {'docx', 'txt', 'html'}
    if requires_text_hydration and 'text' not in entry:
        # Attempt to compute text if content exists
        await get_attachment_text(attachment_id)
    text_entry = entry.get('text') or {}
    try:
        text_data = TextResponse(**text_entry)
    except Exception:
        entry = attachment_cache[attachment_id] # Re-fetch entry in case it was updated by get_attachment_text
        text_entry = entry.get('text') or {}
        by_page = text_entry.get('byPage') or text_entry.get('pages') or {}
        char_count = text_entry.get('charCount') or len("".join(by_page.values()))
        text_data = TextResponse(byPage=by_page, charCount=char_count)

    # Diagnostics
    try:
        pages = list((text_data.byPage or {}).keys())
        sample_lens = {int(k): len(text_data.byPage[int(k)] or '') for k in pages[:3]}
        print(f"[DEBUG] get_attachment_measures(text): pages={len(text_data.byPage or {})} charCount={text_data.charCount} sampleLens={sample_lens}")
    except Exception:
        pass

    # For non-PDF files, extract tables if available (DOCX, TXT, CSV, Excel, HTML)
    flexible_tables = []
    detected = detected or entry.get('type') or detect_file_type(entry.get('mime', ''), entry.get('name', ''))
    content = content or entry.get('content')
    
    if detected == 'docx' and content:
        try:
            # Extract native Word tables
            docx_result = extract_tables_from_docx(content)
            for tbl in docx_result.get('tables', []):
                flexible_tables.append({
                    'table_name': tbl.get('caption', 'Table'),
                    'headers': tbl.get('headers', []),
                    'data': tbl.get('rows', []),
                    'page': tbl.get('page', 1),
                    'header_page': tbl.get('header_page', tbl.get('page', 1)),
                })
            print(f"[DEBUG] Extracted {len(flexible_tables)} native DOCX tables")
            
            # Also try to extract ASCII/text tables from the text content
            try:
                from services.text_table_parser import extract_text_tables
                # Word's own tables are already listed above, so only the paragraphs are searched.
                text_tables = []
                for page_number, page_prose in _read_docx(content)["prose"].items():
                    text_tables.extend({**found, 'page': page_number} for found in extract_text_tables(page_prose))
                flexible_tables.extend(text_tables)
                print(f"[DEBUG] Extracted {len(text_tables)} text tables from DOCX")
            except Exception as te:
                print(f"[DEBUG] Text table extraction failed: {te}")
                
        except Exception as e:
            print(f"[DEBUG] DOCX table extraction failed: {e}")
    elif detected == 'txt' and content:
        try:
            # Try to extract ASCII/text tables from TXT files
            from services.text_table_parser import extract_text_tables
            text_content = "\n".join(text_data.byPage.values()) if text_data.byPage else ""
            text_tables = extract_text_tables(text_content)
            flexible_tables.extend(text_tables)
            print(f"[DEBUG] Extracted {len(text_tables)} text tables from TXT")
        except Exception as e:
            print(f"[DEBUG] TXT table extraction failed: {e}")
    elif detected == 'csv' and content:
        try:
            import csv
            import io
            text = _decode_text_file(content)
            reader = csv.reader(io.StringIO(text))
            rows = list(reader)
            if rows:
                headers = rows[0] if rows else []
                data_rows = rows[1:] if len(rows) > 1 else []
                flexible_tables.append({
                    'table_name': 'CSV Data',
                    'headers': headers,
                    'data': data_rows,
                    'page': 1
                })
                print(f"[DEBUG] Extracted CSV table with {len(data_rows)} rows")
        except Exception as e:
            print(f"[DEBUG] CSV table extraction failed: {e}")
    elif detected == 'excel' and content:
        try:
            excel_result = extract_tables_from_excel(content, max_rows=5000, max_cols=300)
            for tbl in excel_result.get('tables', []):
                flexible_tables.append({
                    'table_name': tbl.get('caption', f"Sheet {tbl.get('sheet_name', 1)}"),
                    'headers': tbl.get('headers', []),
                    'data': tbl.get('rows', []),
                    'page': tbl.get('page', 1),
                    'sheet_name': tbl.get('sheet_name'),
                    'caption': tbl.get('caption')
                })
            print(f"[DEBUG] Extracted {len(flexible_tables)} native Excel tables")
        except Exception as e:
            print(f"[DEBUG] Excel table extraction failed: {e}")
    elif detected == 'html' and content:
        try:
            from services.text_table_parser import extract_text_tables
            html = _decode_text_file(content)
            html_tables = extract_text_tables(html)
            for tbl in html_tables:
                flexible_tables.append({
                    'table_name': tbl.get('table_name', 'HTML Table'),
                    'headers': tbl.get('headers', []),
                    'data': tbl.get('data', []),
                    'page': tbl.get('page', 1)
                })
            print(f"[DEBUG] Extracted {len(flexible_tables)} HTML tables")
        except Exception as e:
            print(f"[DEBUG] HTML table extraction failed: {e}")

    # Return in wrapper format expected by frontend
    result = {
        'rows': flexible_tables,
        'count': len(flexible_tables),
        'computedAt': datetime.utcnow().isoformat(),
        'partial': False
    }
    entry['measures_status'] = 'completed'
    entry['measures_error'] = None
    entry['measures_total_pages'] = None
    entry['measures_completed_pages'] = None
    entry['measures'] = _format_measures_payload(entry, result, partial_override=False)
    logging.info(f"Text-based fallback returned {len(flexible_tables)} flexible tables.")
    logging.info(f"Sending {len(flexible_tables)} tables in wrapper to frontend.")
    return result

@app.post('/attachments/{attachment_id}/measures/ocr')
async def ocr_measures_for_attachment(attachment_id: str, pages: Optional[str] = None):
    """Run OCR-enhanced measures extraction for the given attachment and optional page list.
    Stores the result in cache and returns it synchronously.
    """
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    content = entry.get('content')
    if not content:
        raise HTTPException(status_code=404, detail="No content uploaded")
    # Parse pages
    page_numbers: Optional[List[int]] = None
    if pages:
        try:
            page_numbers = [int(p.strip()) for p in str(pages).split(',') if str(p).strip().isdigit()]
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid pages parameter")
    # Write bytes to a temp file and run OCR-enhanced pipeline
    import tempfile
    import os
    tmp_file_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.pdf', delete=False) as tmp_file:
            tmp_file.write(content)
            tmp_file_path = tmp_file.name
        # Import locally to avoid hard dependency if services are unavailable
        # Ensure services package is importable when running as a module
        try:
            from services.data_extractor import extract_tables_from_pdf_with_ocr  # type: ignore
        except Exception:
            # Best-effort path fix (matches background task approach)
            import sys
            sys.path.append(os.path.dirname(__file__))
            from services.data_extractor import extract_tables_from_pdf_with_ocr  # type: ignore
        flexible_tables = extract_tables_from_pdf_with_ocr(tmp_file_path, page_numbers)

        existing_measures = entry.get('measures') if isinstance(entry.get('measures'), dict) else None
        existing_rows = []
        if existing_measures:
            existing_rows = [row for row in existing_measures.get('rows', []) if isinstance(row, dict)]

        target_pages = {int(p) for p in page_numbers} if page_numbers else None
        if target_pages:
            preserved_rows = []
            for row in existing_rows:
                try:
                    row_page = int(row.get('page') or 0)
                except Exception:
                    row_page = 0
                if row_page not in target_pages:
                    preserved_rows.append(row)
        else:
            preserved_rows = existing_rows

        new_rows = []
        for row in flexible_tables:
            try:
                row_page = int((row or {}).get('page') or 0)
            except Exception:
                row_page = 0
            if not target_pages or row_page in target_pages:
                new_rows.append(row)

        merged_rows = preserved_rows + new_rows
        merged_rows.sort(key=lambda row: (
            int((row or {}).get('page') or 0),
            (row or {}).get('data_name') or (row or {}).get('title') or ''
        ))

        logger.info('ocr_merge', {
            'attachment': attachment_id,
            'pages': sorted(target_pages) if target_pages else None,
            'preserved': len(preserved_rows),
            'new': len(new_rows),
            'merged': len(merged_rows)
        })

        result = {
            'rows': merged_rows,
            'count': len(merged_rows),
            'computedAt': datetime.utcnow().isoformat(),
            'partial': False
        }
        entry['_measures_generation'] = int(entry.get('_measures_generation', 0) or 0) + 1
        entry.pop('_measures_job_running', None)
        entry['measures_status'] = 'completed'
        entry['measures_error'] = None
        entry['measures_total_pages'] = entry.get('measures_total_pages') or None
        try:
            entry['measures_completed_pages'] = len({int((row or {}).get('page') or 0) for row in merged_rows if isinstance(row, dict)})
        except Exception:
            entry['measures_completed_pages'] = None
        entry['measures'] = _format_measures_payload(entry, result, partial_override=False)
        return entry['measures']
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"ocr_measures_failed: {e}")
    finally:
        try:
            if tmp_file_path and os.path.exists(tmp_file_path):
                os.unlink(tmp_file_path)
        except Exception:
            pass


@app.post('/attachments/{attachment_id}/tables/ocr')
async def ocr_tables_for_attachment(attachment_id: str, pages: Optional[str] = None):
    """Run OCR-enhanced table extraction for the given attachment and optional page list."""
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    content = entry.get('content')
    if not content:
        raise HTTPException(status_code=404, detail="No content uploaded")
    
    detected = entry.get('type') or detect_file_type(entry.get('mime', ''), entry.get('name', ''))
    
    # Parse pages
    page_numbers: Optional[List[int]] = None
    if pages:
        try:
            page_numbers = [int(p.strip()) for p in str(pages).split(',') if str(p).strip().isdigit()]
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid pages parameter")
    
    try:
        if detected == 'pdf':
            # Use OCR for PDF tables
            import tempfile
            import os
            tmp_file_path = None
            try:
                with tempfile.NamedTemporaryFile(suffix='.pdf', delete=False) as tmp_file:
                    tmp_file.write(content)
                    tmp_file_path = tmp_file.name
                try:
                    from services.data_extractor import extract_tables_from_pdf_with_ocr  # type: ignore
                except Exception:
                    import sys
                    sys.path.append(os.path.dirname(__file__))
                    from services.data_extractor import extract_tables_from_pdf_with_ocr  # type: ignore
                
                tables = extract_tables_from_pdf_with_ocr(tmp_file_path, page_numbers)
                
                # Convert to standard table format
                formatted_tables = []
                for table in tables:
                    formatted_tables.append({
                        'headers': table.get('headers', []),
                        'rows': table.get('data', []),
                        'page': table.get('page', 1),
                        'caption': table.get('title', f'Table {len(formatted_tables) + 1}')
                    })
                
                return {
                    'tables': formatted_tables,
                    'count': len(formatted_tables),
                    'file_type': 'pdf',
                    'ocr_processed': True
                }
            finally:
                if tmp_file_path and os.path.exists(tmp_file_path):
                    os.unlink(tmp_file_path)
        # Image table processing commented out
        # elif detected == 'image':
        #     # Use OCR for image tables
        #     try:
        #         from services.data_extractor import _tables_from_tsv_image  # type: ignore
        #         from PIL import Image
        #         import io
        #         
        #         img = Image.open(io.BytesIO(content))
        #         tables = _tables_from_tsv_image(img, 1)
        #         
        #         # Convert to standard table format
        #         formatted_tables = []
        #         for table in tables:
        #             formatted_tables.append({
        #                 'headers': table.get('headers', []),
        #                 'rows': table.get('data', []),
        #                 'page': 1,
        #                 'caption': f'Table {len(formatted_tables) + 1}'
        #             })
        #         
        #         return {
        #             'tables': formatted_tables,
        #             'count': len(formatted_tables),
        #             'file_type': 'image',
        #             'ocr_processed': True
        #         }
        #     except ImportError:
        #         raise HTTPException(status_code=503, detail="OCR dependencies not available")
        # else:
            # For other file types, return empty result
            return {
                'tables': [],
                'count': 0,
                'file_type': detected,
                'ocr_processed': False
            }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"OCR table extraction failed: {str(e)}")

@app.post('/attachments/{attachment_id}/text/ocr')
async def ocr_text_for_attachment(attachment_id: str, pages: Optional[str] = None):
    """Run OCR text extraction for specific pages and merge into cached text."""
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    content = entry.get('content')
    if not content:
        raise HTTPException(status_code=404, detail="No content uploaded")

    page_numbers: Optional[List[int]] = None
    if pages:
        try:
            page_numbers = [int(p.strip()) for p in str(pages).split(',') if str(p).strip().isdigit()]
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid pages parameter")

    import tempfile
    import os
    tmp_file_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix='.pdf', delete=False) as tmp_file:
            tmp_file.write(content)
            tmp_file_path = tmp_file.name
        try:
            from services.data_extractor import extract_text_from_pdf_with_ocr  # type: ignore
        except Exception:
            import sys
            sys.path.append(os.path.dirname(__file__))
            from services.data_extractor import extract_text_from_pdf_with_ocr  # type: ignore

        text_payload = extract_text_from_pdf_with_ocr(tmp_file_path, page_numbers)
        new_by_page = text_payload.get('byPage') or {}

        existing_text = entry.get('text') if isinstance(entry.get('text'), dict) else {}
        existing_by_page = {}
        if isinstance(existing_text.get('byPage'), dict):
            for key, value in existing_text['byPage'].items():
                try:
                    existing_by_page[int(key)] = value
                except Exception:
                    try:
                        existing_by_page[int(float(key))] = value
                    except Exception:
                        pass

        for key, value in new_by_page.items():
            try:
                page_key = int(key)
            except Exception:
                try:
                    page_key = int(float(key))
                except Exception:
                    continue
            existing_by_page[page_key] = value

        char_count = sum(len(text or '') for text in existing_by_page.values())
        combined_pages = dict(sorted(existing_by_page.items(), key=lambda kv: kv[0]))

        updated_text = dict(existing_text)
        updated_text['byPage'] = combined_pages
        updated_text['charCount'] = char_count
        updated_text['ocr'] = text_payload.get('ocr', updated_text.get('ocr', False))
        if text_payload.get('ocrEngine') is not None:
            updated_text['ocrEngine'] = text_payload.get('ocrEngine')
        updated_text['ocrTried'] = True
        existing_ocr_pages = set(updated_text.get('ocrPages', []) or [])
        payload_pages = set(text_payload.get('ocrPages', []) or [])
        updated_text['ocrPages'] = sorted(existing_ocr_pages.union(payload_pages))
        updated_text['pagesProcessed'] = len(combined_pages)

        entry['text'] = updated_text
        entry['text_status'] = 'completed'

        logger.info("ocr_text_merge", {
            "attachment": attachment_id,
            "pages": sorted(payload_pages) or (page_numbers or []),
            "totalPages": len(combined_pages),
            "charCount": char_count,
        })

        return updated_text
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"ocr_text_failed: {e}")
    finally:
        try:
            if tmp_file_path and os.path.exists(tmp_file_path):
                os.unlink(tmp_file_path)
        except Exception:
            pass


def _normalize_text_pages(entry: Dict[str, Any]) -> Dict[int, str]:
    payload = entry.get('text')
    if not isinstance(payload, dict):
        return {}
    by_page = payload.get('byPage')
    if not isinstance(by_page, dict):
        return {}
    normalized: Dict[int, str] = {}
    for key, value in by_page.items():
        try:
            page_num = int(key)
        except Exception:
            try:
                page_num = int(float(key))
            except Exception:
                continue
        normalized[page_num] = str(value or "")
    return dict(sorted(normalized.items(), key=lambda item: item[0]))


def _update_entry_text_pages(entry: Dict[str, Any], by_page: Dict[int, str]) -> None:
    existing = entry.get('text') if isinstance(entry.get('text'), dict) else {}
    next_text = dict(existing)
    next_text['byPage'] = dict(sorted(by_page.items(), key=lambda item: item[0]))
    next_text['charCount'] = sum(len(text or "") for text in next_text['byPage'].values())
    next_text['pagesProcessed'] = len(next_text['byPage'])
    entry['text'] = next_text
    entry['text_status'] = 'completed'


def _resolve_attachment_page_count_from_content(entry: Dict[str, Any]) -> int:
    content = entry.get('content')
    if not content:
        return 0
    mime = entry.get('mime') or ''
    detected = entry.get('type') or detect_file_type(mime, entry.get('name', ''))
    try:
        if detected == 'pdf' or mime.startswith('application/pdf'):
            try:
                import pypdfium2 as pdfium
                doc = pdfium.PdfDocument(content)
                count = len(doc)
                doc.close()
                return int(count)
            except Exception:
                try:
                    import pdfplumber
                    import io as _io
                    with pdfplumber.open(_io.BytesIO(content)) as pdf:
                        return int(len(pdf.pages))
                except Exception:
                    return 1
        if detected == 'docx':
            split = _docx_split_pages(content)
            return int(max(1, len(split.get('pages') or [])))
        if detected == 'excel' or 'spreadsheetml.sheet' in mime or 'ms-excel' in mime:
            txt = extract_text_from_excel(content)
            return int(max(1, len((txt.byPage or {}))))
        if detected in {'csv', 'txt', 'html'} or mime.startswith('text/'):
            return 1
        return 1
    except Exception:
        return 1


def _resolve_attachment_page_count(entry: Dict[str, Any], attachment_id: str) -> int:
    if entry.get('content'):
        return _resolve_attachment_page_count_from_content(entry)
    released_page_count = entry.get('released_page_count')
    if isinstance(released_page_count, int) and released_page_count > 0:
        return released_page_count
    if isinstance(released_page_count, str) and released_page_count.isdigit():
        return int(released_page_count)
    if entry.get('_thumbnails'):
        return len(entry['_thumbnails'])
    text_pages = _normalize_text_pages(entry)
    if text_pages:
        return max(text_pages.keys())
    detected = entry.get('type') or detect_file_type(entry.get('mime', ''), entry.get('name', ''))
    return 0 if detected == 'pdf' else 1


def _render_text_thumbnail_bytes(text: str, width: int = 220, height: int = 286) -> bytes:
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new('RGB', (width, height), color=(255, 255, 255))
    draw = ImageDraw.Draw(image)
    try:
        font = ImageFont.load_default()
    except Exception:
        font = None
    x = 16
    y = 16
    max_w = width - (x * 2)
    line_height = 12
    for para in (text or '').split('\n'):
        line = ''
        for word in para.split(' '):
            test = (line + (' ' if line else '') + word).strip()
            measured = draw.textlength(test, font=font) if test else 0
            if measured <= max_w or not line:
                line = test
                continue
            draw.text((x, y), line, fill=(32, 32, 32), font=font)
            y += line_height
            line = word
            if y > height - 18:
                break
        if line and y <= height - 18:
            draw.text((x, y), line, fill=(32, 32, 32), font=font)
            y += line_height + 2
        if y > height - 18:
            break
    buf = io.BytesIO()
    image.save(buf, format='JPEG', quality=68, optimize=True)
    return buf.getvalue()


def _build_thumbnail_bytes(entry: Dict[str, Any], page_idx: int) -> bytes:
    content = entry.get('content')
    mime = entry.get('mime') or ''
    detected = entry.get('type') or detect_file_type(mime, entry.get('name', ''))
    page_number = max(1, int(page_idx))
    if detected == 'pdf' or mime.startswith('application/pdf'):
        if not content:
            raise HTTPException(status_code=404, detail="No content uploaded")
        try:
            import pypdfium2 as pdfium
            doc = pdfium.PdfDocument(content)
            page_index = max(0, min(len(doc) - 1, page_number - 1))
            page = doc[page_index]
            bitmap = page.render(scale=0.45)
            pil_image = bitmap.to_pil().convert('RGB')
            buf = io.BytesIO()
            pil_image.save(buf, format='JPEG', quality=64, optimize=True)
            doc.close()
            return buf.getvalue()
        except ImportError:
            raise HTTPException(status_code=500, detail="PDF rendering library not available")
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"thumb_render_failed: {exc}")

    by_page = _normalize_text_pages(entry)
    if not by_page and content:
        if detected == 'docx':
            split = _docx_split_pages(content)
            by_page = {idx + 1: page or '' for idx, page in enumerate(split.get('pages') or [])}
        elif detected == 'excel':
            by_page = {int(k): v or '' for k, v in (extract_text_from_excel(content).byPage or {}).items()}
        elif detected == 'csv':
            by_page = {1: (extract_text_from_csv(content).byPage or {}).get(1, '')}
        elif detected == 'html' or mime.startswith('text/html'):
            by_page = {1: (extract_text_from_html(content).byPage or {}).get(1, '')}
        else:
            by_page = {1: (extract_text_from_txt(content).byPage or {}).get(1, '')}
    text = by_page.get(page_number) or by_page.get(1) or ''
    return _render_text_thumbnail_bytes(text)


def _ensure_thumbnail_cached(entry: Dict[str, Any], page_idx: int) -> bytes:
    """The page preview, kept in memory with the attachment because it shows client content."""
    cache = entry.setdefault('_thumbnails', {})
    if page_idx not in cache:
        thumb = _build_thumbnail_bytes(entry, page_idx)
        if entry.get('_thumbnails') is not cache:
            return thumb  # the file was replaced while this page was being drawn
        cache[page_idx] = thumb
    return cache[page_idx]


def _precompute_attachment_thumbnails(attachment_id: str, entry: Dict[str, Any], page_count: int) -> int:
    created = 0
    if page_count <= 0:
        return created
    for page_idx in range(1, page_count + 1):
        _ensure_thumbnail_cached(entry, page_idx)
        created += 1
    entry['thumbnail_cache_ready'] = created > 0
    return created


def _cache_pdf_page_texts_before_release(entry: Dict[str, Any], page_count: int) -> None:
    content = entry.get('content')
    if not content or page_count <= 0:
        return
    existing_pages = _normalize_text_pages(entry)
    pressure_profile = _build_attachment_pressure_profile(entry)
    entry['_pressure_profile'] = pressure_profile
    for page_num in range(1, page_count + 1):
        if page_num in existing_pages and existing_pages[page_num].strip():
            continue
        try:
            result = extract_text_from_pdf_page(
                content,
                page_num,
                allow_ocr=bool(pressure_profile.get('allowPdfOcr', True)),
            )
            existing_pages[page_num] = str(result.get('text') or '')
        except Exception:
            existing_pages[page_num] = existing_pages.get(page_num, '')
    _update_entry_text_pages(entry, existing_pages)


# --- Page images (PDF thumbnails/full pages) ---
@app.get('/attachments/{attachment_id}/pages/{idx}/image')
async def get_page_image(attachment_id: str, idx: int, reading: bool = False):
    """Render a PDF page as a PNG image. Expects 1-based page index.
    Returns 404 for non-PDFs or if content not uploaded.
    """
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    content = entry.get('content')
    mime = entry.get('mime') or ''
    detected = entry.get('type') or detect_file_type(mime, entry.get('name', ''))
    # A picture's preview outlives its original file, which is let go when the attachments window closes.
    if not content and not entry.get('_image_preview'):
        raise HTTPException(status_code=404, detail="No content uploaded")
    # PDF preview
    if detected == 'pdf' or mime.startswith('application/pdf'):
        try:
            import pypdfium2 as pdfium
            doc = pdfium.PdfDocument(content)
            page_index = max(0, min(len(doc) - 1, int(idx) - 1))
            page = doc[page_index]
            # Render at 2x for readability
            bitmap = page.render(scale=2.0)
            pil_image = bitmap.to_pil()
            import io as _io
            buf = _io.BytesIO()
            pil_image.save(buf, format='PNG')
            png_bytes = buf.getvalue()
            doc.close()
            return Response(content=png_bytes, media_type='image/png')
        except ImportError:
            raise HTTPException(status_code=500, detail="PDF rendering library not available")
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"render_failed: {e}")
    # DOCX preview: render pseudo-page text to PNG
    if detected == 'docx':
        try:
            from PIL import Image, ImageDraw, ImageFont
            split = _docx_split_pages(content)
            pages: List[str] = split.get('pages') or []
            if not pages:
                raise HTTPException(status_code=404, detail='no_pages')
            page_index = max(0, min(len(pages) - 1, int(idx) - 1))
            text = pages[page_index]
            W, H = 864, 1120
            img = Image.new('RGB', (W, H), color=(255, 255, 255))
            draw = ImageDraw.Draw(img)
            try:
                font = ImageFont.load_default()
            except Exception:
                font = None
            x, y = 40, 40
            max_w = W - 80
            for para in (text or '').split('\n'):
                line = ''
                for word in para.split(' '):
                    test = (line + (' ' if line else '') + word)
                    w = draw.textlength(test, font=font)
                    if w <= max_w:
                        line = test
                    else:
                        draw.text((x, y), line, fill=(0, 0, 0), font=font)
                        y += 16
                        line = word
                        if y > H - 40:
                            break
                if line:
                    draw.text((x, y), line, fill=(0, 0, 0), font=font)
                    y += 18
                if y > H - 40:
                    break
            import io as _io
            buf = _io.BytesIO()
            img.save(buf, format='PNG')
            return Response(content=buf.getvalue(), media_type='image/png')
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"docx_render_failed: {e}")
    # Excel preview: render sheet text summary
    if detected == 'excel':
        try:
            from PIL import Image, ImageDraw, ImageFont
            txt = extract_text_from_excel(content)
            pages = txt.byPage or {}
            if not pages:
                raise HTTPException(status_code=404, detail='no_pages')
            idx0 = max(1, min(len(pages), int(idx)))
            text = pages.get(idx0, '')
            W, H = 864, 1120
            img = Image.new('RGB', (W, H), color=(255, 255, 255))
            draw = ImageDraw.Draw(img)
            try:
                font = ImageFont.load_default()
            except Exception:
                font = None
            x, y = 40, 40
            max_w = W - 80
            for para in (text or '').split('\n'):
                line = ''
                for word in para.split(' '):
                    test = (line + (' ' if line else '') + word)
                    w = draw.textlength(test, font=font)
                    if w <= max_w:
                        line = test
                    else:
                        draw.text((x, y), line, fill=(0, 0, 0), font=font)
                        y += 16
                        line = word
                        if y > H - 40:
                            break
                if line:
                    draw.text((x, y), line, fill=(0, 0, 0), font=font)
                    y += 18
                if y > H - 40:
                    break
            import io as _io
            buf = _io.BytesIO()
            img.save(buf, format='PNG')
            return Response(content=buf.getvalue(), media_type='image/png')
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"excel_render_failed: {e}")
    # TXT and CSV preview: render the (single) page text
    if detected == 'txt' or detected == 'csv' or mime.startswith('text/'):
        try:
            from PIL import Image, ImageDraw, ImageFont
            if detected == 'csv':
                txt = extract_text_from_csv(content)
            else:
                txt = extract_text_from_txt(content)
            text = (txt.byPage or {}).get(1, '')
            W, H = 864, 1120
            img = Image.new('RGB', (W, H), color=(255, 255, 255))
            draw = ImageDraw.Draw(img)
            try:
                font = ImageFont.load_default()
            except Exception:
                font = None
            x, y = 40, 40
            max_w = W - 80
            for para in (text or '').split('\n'):
                line = ''
                for word in para.split(' '):
                    test = (line + (' ' if line else '') + word)
                    w = draw.textlength(test, font=font)
                    if w <= max_w:
                        line = test
                    else:
                        draw.text((x, y), line, fill=(0, 0, 0), font=font)
                        y += 16
                        line = word
                        if y > H - 40:
                            break
                if line:
                    draw.text((x, y), line, fill=(0, 0, 0), font=font)
                    y += 18
                if y > H - 40:
                    break
            import io as _io
            buf = _io.BytesIO()
            img.save(buf, format='PNG')
            return Response(content=buf.getvalue(), media_type='image/png')
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"txt_render_failed: {e}")
    if detected == 'image' or mime.startswith('image/'):
        preview = entry.get('_image_preview')
        if not preview:
            raise HTTPException(status_code=404, detail="Not previewable")
        # The drafting model invents believable tables from pictures nobody could read (measured 2026-12-29),
        # so it only gets pictures in which the standard reader was sure of most words.
        if reading and not entry.get('_image_legible'):
            raise HTTPException(status_code=422, detail="Too unclear to read")
        if reading:
            preview = await asyncio.to_thread(_straightened_jpeg, preview)
        return Response(content=preview, media_type='image/jpeg')
    # Others: no preview
    raise HTTPException(status_code=404, detail="Not previewable")


@app.get('/attachments/{attachment_id}/pages/{idx}/thumb')
async def get_page_thumbnail(attachment_id: str, idx: int):
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    page_idx = max(1, int(idx))
    if (entry.get('type') == 'image') or str(entry.get('mime') or '').startswith('image/'):
        # Photos/scans may contain PHI: build the thumbnail in memory, never in the on-disk cache.
        preview = entry.get('_image_preview')
        if not preview:
            raise HTTPException(status_code=404, detail="Thumbnail not available")
        from PIL import Image
        im = Image.open(io.BytesIO(preview))
        im.thumbnail((220, 286))
        tbuf = io.BytesIO()
        im.convert('RGB').save(tbuf, format='JPEG', quality=70)
        return Response(content=tbuf.getvalue(), media_type='image/jpeg')
    try:
        thumb = _ensure_thumbnail_cached(entry, page_idx)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"thumb_cache_failed: {exc}")
    return Response(content=thumb, media_type='image/jpeg')

# --- Page count helper ---
@app.get('/attachments/{attachment_id}/pages/count')
async def get_pages_count(attachment_id: str):
    """Return total page count (PDF pages, DOCX pseudo-pages, Excel sheets, TXT/Image=1)."""
    if attachment_id not in attachment_cache:
        _log_pdf_attachment_debug('get_pages_count_missing_attachment', attachment_id, None)
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    return { 'pages': int(max(0, _resolve_attachment_page_count(entry, attachment_id))) }

# --- Per-page text ---
@app.get('/attachments/{attachment_id}/pages/{idx}/text')
async def get_page_text(attachment_id: str, idx: int):
    if attachment_id not in attachment_cache:
        _log_pdf_attachment_debug('get_page_text_missing_attachment', attachment_id, None, page=idx)
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    content = entry.get('content')
    if not content:
        cached_pages = _normalize_text_pages(entry)
        if cached_pages:
            page_number = max(1, int(idx))
            return { 'text': cached_pages.get(page_number, cached_pages.get(1, '')) }
        raise HTTPException(status_code=404, detail="No content uploaded")
    mime = entry.get('mime') or ''
    detected = entry.get('type') or detect_file_type(mime, entry.get('name', ''))
    if detected == 'pdf' or mime.startswith('application/pdf'):
        try:
            pressure_profile = _build_attachment_pressure_profile(entry)
            entry['_pressure_profile'] = pressure_profile
            res = extract_text_from_pdf_page(
                content,
                int(idx),
                allow_ocr=bool(pressure_profile.get('allowPdfOcr', True)),
            )
            return res
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"page_text_failed: {e}")
    if detected == 'docx':
        # Return pseudo-page text
        split = _docx_split_pages(content)
        pages: List[str] = split.get('pages') or []
        if not pages:
            return { 'text': '' }
        page_index = max(0, min(len(pages) - 1, int(idx) - 1))
        return { 'text': pages[page_index] or '' }
    if detected == 'excel':
        txt = extract_text_from_excel(content)
        page_index = max(1, min(len(txt.byPage or {}), int(idx)))
        return { 'text': (txt.byPage or {}).get(page_index, '') }
    if detected == 'csv':
        txt = extract_text_from_csv(content)
        return { 'text': (txt.byPage or {}).get(1, '') }
    if detected == 'html' or mime.startswith('text/html'):
        print(f"[DEBUG] get_page_text - processing HTML file, content length: {len(content)}")
        txt = extract_text_from_html(content)
        result_text = (txt.byPage or {}).get(1, '')
        print(f"[DEBUG] get_page_text - returning text length: {len(result_text)}")
        return { 'text': result_text }
    if detected == 'txt' or (mime.startswith('text/') and not mime.startswith('text/html')):
        txt = extract_text_from_txt(content)
        return { 'text': (txt.byPage or {}).get(1, '') }
    if detected == 'image' or mime.startswith('image/'):
        # Reuse the text already read for this attachment; never re-run OCR per page request.
        cached_pages = _normalize_text_pages(entry)
        return { 'text': cached_pages.get(1, '') }
    raise HTTPException(status_code=404, detail="Not a paged format")

# --- Inline images with bbox + naive captions ---
@app.get('/attachments/{attachment_id}/pages/{idx}/images')
async def get_page_inline_images(attachment_id: str, idx: int):
    """Return inline images on a PDF page with bbox and a naive caption.
    Response: { images: [{ dataUrl, bbox: [x0,y0,x1,y1], caption }] }
    """
    if attachment_id not in attachment_cache:
        _log_pdf_attachment_debug('get_page_images_missing_attachment', attachment_id, None, page=idx)
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    content = entry.get('content')
    if not content:
        raise HTTPException(status_code=404, detail="No content uploaded")
    mime = entry.get('mime') or ''
    detected = entry.get('type') or detect_file_type(mime, entry.get('name', ''))
    if detected != 'pdf' and not mime.startswith('application/pdf'):
        return { 'images': [] }
    try:
        import pypdfium2 as pdfium
        from PIL import Image as PILImage
        import io as _io
        doc = pdfium.PdfDocument(content)
        page_index = max(0, min(len(doc) - 1, int(idx) - 1))
        page = doc[page_index]

        # Extract embedded image objects from the page
        images: List[Dict[str, Any]] = []
        try:
            for j, obj in enumerate(page.get_objects()):
                if obj.type != pdfium.PdfObject.IMAGE:
                    continue
                try:
                    bitmap = obj.get_bitmap()
                    pil_image = bitmap.to_pil()
                    buf = _io.BytesIO()
                    pil_image.save(buf, format='PNG')
                    data_url = 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode('ascii')
                except Exception:
                    data_url = ''
                # pypdfium2 doesn't provide image bboxes directly through page objects
                bbox = None
                caption = None
                images.append({ 'dataUrl': data_url, 'bbox': bbox, 'caption': caption })
        except Exception:
            pass

        doc.close()
        return { 'images': images }
    except ImportError:
        raise HTTPException(status_code=500, detail="PDF processing libraries not available")
    except Exception as e:
        # Be resilient - return empty if something fails
        return { 'images': [] }

# --- Server-extracted facts (simple heuristic) ---
@app.get('/attachments/{attachment_id}/facts')
async def get_attachment_facts(attachment_id: str):
    """Return saved facts if present; otherwise derive heuristics from text."""
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    entry = attachment_cache[attachment_id]
    # If facts were saved for this attachment during the session, return them
    if 'facts' in entry and isinstance(entry['facts'], list):
        return { 'facts': entry['facts'] }

    # Use basic text-derived paragraphs for all file types
    by_page: Dict[Any, str] = {}
    if 'text' in entry and isinstance(entry.get('text'), dict):
        by_page = (entry['text'].get('byPage') or {})
    else:
        text_status = str(entry.get('text_status') or '').lower()
        if text_status in {'pending', 'processing'}:
            return { 'facts': [] }
        if not entry.get('content'):
            return { 'facts': [] }
        await get_attachment_text(attachment_id)
        by_page = (attachment_cache[attachment_id].get('text') or {}).get('byPage') or {}

    if not by_page:
        return { 'facts': [] }
    

    results: List[Dict[str, Any]] = []
    total_cap = 80
    for k in sorted(by_page.keys(), key=lambda x: int(x) if isinstance(x, int) or str(x).isdigit() else 999999):
        try:
            page_num = int(k)
        except Exception:
            try:
                page_num = int(str(k))
            except Exception:
                page_num = 1
        raw = by_page.get(k) or ''
        if entry.get('type') == 'image':
            # OCR of a form/results page: short lines matter. Keep the whole page as one note
            # instead of dropping paragraphs under 40 characters.
            if raw.strip():
                results.append({
                    'id': str(uuid.uuid4()),
                    'text': raw.strip(),
                    'group': f'Page {page_num}',
                    'source_span': f'p{page_num}'
                })
            continue
        for para in [p.strip() for p in raw.split('\n\n') if p and p.strip()]:
            if 40 <= len(para) <= 600:
                results.append({
                    'id': str(uuid.uuid4()),
                    'text': para,
                    'group': f'Page {page_num}',
                    'source_span': f'p{page_num}'
                })
                if len(results) >= total_cap:
                    break
        if len(results) >= total_cap:
            break
    entry['facts'] = results
    return { 'facts': results }

class FactsPayload(BaseModel):
    facts: List[Dict[str, Any]]

@app.post('/attachments/{attachment_id}/facts')
async def post_attachment_facts(attachment_id: str, payload: FactsPayload):
    """Save facts for this attachment in memory for the current session."""
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    # Store a sanitized copy (id, text, group, source_span if present)
    cleaned: List[Dict[str, Any]] = []
    for f in payload.facts or []:
        cleaned.append({
            'id': str(f.get('id') or uuid.uuid4()),
            'text': str(f.get('text') or ''),
            'group': f.get('group') if f.get('group') is not None else None,
            'source_span': f.get('source_span') if f.get('source_span') is not None else None
        })
    attachment_cache[attachment_id]['facts'] = cleaned
    return { 'ok': True }


@app.post('/attachments/{attachment_id}/release-source')
async def release_attachment_source(attachment_id: str):
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")

    entry = attachment_cache[attachment_id]
    if not entry.get('content'):
        return {
            'ok': True,
            'hasThumbnailCache': bool(entry.get('thumbnail_cache_ready')),
            'released': bool(entry.get('source_released')),
        }

    detected = entry.get('type') or detect_file_type(entry.get('mime', ''), entry.get('name', ''))
    page_count = _resolve_attachment_page_count_from_content(entry)

    if detected == 'pdf':
        _cache_pdf_page_texts_before_release(entry, page_count)

    if detected in {'pdf', 'docx', 'excel', 'csv', 'txt', 'html'} or str(entry.get('mime') or '').startswith('text/'):
        _precompute_attachment_thumbnails(attachment_id, entry, page_count)

    entry['released_page_count'] = page_count
    entry['content'] = None
    entry['source_released'] = True

    return {
        'ok': True,
        'hasThumbnailCache': bool(entry.get('thumbnail_cache_ready')),
        'released': True,
        'pageCount': page_count,
    }

@app.post('/attachments/transcript')
async def extract_transcript(request: Request):
    """Extract transcript from audio attachment"""
    data = await request.json()
    attachment_id = data.get('attachmentId')

    if not attachment_id or attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")

    files = await request.form()
    if 'file' not in files:
        raise HTTPException(status_code=400, detail="No file provided")

    file_content = await files['file'].read()
    attachment_info = attachment_cache[attachment_id]

    if attachment_info['type'] != 'audio':
        raise HTTPException(status_code=400, detail="Not an audio file")

    try:
        result = extract_transcript_from_audio(file_content, attachment_info['mime'])
        # Cache the result
        attachment_cache[attachment_id]['transcript'] = result.dict()
        return result
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Transcription failed: {str(e)}")

# REMOVED: Legacy POST /attachments/measures endpoint
# This endpoint was redundant and not used by the frontend.
# The main GET /attachments/{id}/measures endpoint handles all measures extraction
# and stores data in short-term memory for RAG integration.


@app.delete('/attachments/{attachment_id}')
async def delete_attachment(attachment_id: str):
    """Delete attachment and its cached data"""
    if attachment_id in attachment_cache:
            # Clear any RAG index cached in memory (and on disk if persistence is enabled).
        try:
            from services.rag.indexer import drop_cached_index  # type: ignore
            drop_cached_index(attachment_id)
        except Exception:
            pass
        # Add a check to see if the attachment has a 'measures' key before deleting it
        if 'measures' in attachment_cache[attachment_id]:
            del attachment_cache[attachment_id]['measures']
        del attachment_cache[attachment_id]
        return {"status": "deleted"}
    else:
        raise HTTPException(status_code=404, detail="Attachment not found")

if SECURITY_CONFIG.allow_debug_endpoints:
    @app.get('/attachments')
    async def list_attachments():
        """List all cached attachments (for debugging)"""
        return {
            "attachments": list(attachment_cache.keys()),
            "count": len(attachment_cache)
        }

# STT (Speech-to-Text) endpoints
# Distil models: download via Settings Models tab (HF hub, progress) or fallback URL.
STT_SESSION_MODEL_ID = "distil-medium.en"
STT_SESSION_MODEL_FILENAME = os.getenv("LOCALSCRIBE_STT_SESSION_MODEL_FILENAME", "ggml-medium-32-2.en.bin")
STT_SESSION_MODEL_PATH = os.getenv("LOCALSCRIBE_STT_SESSION_MODEL_PATH", "").strip() or None
STT_SESSION_MODEL_REPO_ID = os.getenv("LOCALSCRIBE_STT_SESSION_MODEL_REPO_ID", "distil-whisper/distil-medium.en").strip() or "distil-whisper/distil-medium.en"
STT_SESSION_MODEL_DOWNLOAD_URL = os.getenv(
    "LOCALSCRIBE_STT_SESSION_MODEL_DOWNLOAD_URL",
    "https://huggingface.co/distil-whisper/distil-medium.en/resolve/main/ggml-medium-32-2.en.bin?download=true"
)
STT_LIVE_MODEL_ID = "distil-small.en"
STT_LIVE_MODEL_FILENAME = os.getenv("LOCALSCRIBE_STT_LIVE_MODEL_FILENAME", "ggml-distil-small.en.bin")
STT_LIVE_MODEL_PATH = os.getenv("LOCALSCRIBE_STT_LIVE_MODEL_PATH", "").strip() or None
STT_LIVE_MODEL_REPO_ID = os.getenv("LOCALSCRIBE_STT_LIVE_MODEL_REPO_ID", "distil-whisper/distil-small.en").strip() or "distil-whisper/distil-small.en"
STT_LIVE_MODEL_DOWNLOAD_URL = os.getenv(
    "LOCALSCRIBE_STT_LIVE_MODEL_DOWNLOAD_URL",
    "https://huggingface.co/distil-whisper/distil-small.en/resolve/main/ggml-distil-small.en.bin?download=true"
)
STT_BACKEND_TARGET = os.getenv("LOCALSCRIBE_STT_BACKEND_TARGET", "auto").strip().lower()
STT_RUNTIME = (os.getenv("LOCALSCRIBE_STT_RUNTIME", "auto").strip().lower() or "auto")
STT_WARMUP_ON_STARTUP = os.getenv("LOCALSCRIBE_STT_WARMUP_ON_STARTUP", "").strip().lower() in {"1", "true", "yes", "on"}
STT_WHISPER_CLI_LANGUAGE = (os.getenv("LOCALSCRIBE_WHISPER_CLI_LANGUAGE", "en").strip() or "en")
STT_WHISPER_CLI_TIMEOUT_SECONDS = int(os.getenv("LOCALSCRIBE_WHISPER_CLI_TIMEOUT_SECONDS", "600"))
STT_WHISPER_CLI_EXTRA_ARGS = os.getenv("LOCALSCRIBE_WHISPER_CLI_EXTRA_ARGS", "-nfa").strip()
STT_CLI_CHUNKING_POLICY = (os.getenv("LOCALSCRIBE_STT_CLI_CHUNKING", "auto").strip().lower() or "auto")
STT_CLI_CHUNK_SECONDS = int(os.getenv("LOCALSCRIBE_STT_CLI_CHUNK_SECONDS", "30"))
STT_CLI_CHUNK_AUTO_MIN_DURATION_SECONDS = int(os.getenv("LOCALSCRIBE_STT_CLI_CHUNK_AUTO_MIN_DURATION_SECONDS", "120"))
_default_cli_retry_bad_chunks = "0" if sys.platform == "darwin" else "1"
STT_CLI_RETRY_BAD_CHUNKS = str(os.getenv("LOCALSCRIBE_STT_CLI_RETRY_BAD_CHUNKS", _default_cli_retry_bad_chunks)).lower() in ("1", "true", "yes", "on")
STT_VK_DEVICE_POLICY = (os.getenv("LOCALSCRIBE_STT_VK_DEVICE_POLICY", "auto").strip().lower() or "auto")
_stt_live_engine_requested = (os.getenv("LOCALSCRIBE_STT_LIVE_ENGINE", "whispercpp").strip().lower() or "whispercpp")
STT_LIVE_ENGINE = "whispercpp"
if _stt_live_engine_requested != "whispercpp":
    logger.warning(
        "LOCALSCRIBE_STT_LIVE_ENGINE='%s' ignored: live dictation is Whisper chunked in this build",
        _stt_live_engine_requested,
    )
# ── Deprecated Sherpa constants (archived 2026-02) ──
# See DEPRECATED_STT_ENGINES.md for details.
STT_LIVE_SHERPA_MODEL_ID = "sherpa-onnx-streaming-zipformer-en-2023-06-26"  # archived
STT_LIVE_SHERPA_PUNCT_MODEL_ID = "sherpa-onnx-online-punct-en-2024-08-06"  # archived

STT_MODELS = {
    'whispercpp': {
        'available': False,
        'path': None,       # model directory
        'model_file': None, # fully qualified model file path
        'model_id': STT_SESSION_MODEL_ID,
        'runtime': None,
        'cli_path': None,
        'rtf': None,
        'error': None,
    },
    'whispercpp_live': {
        'available': False,
        'path': None,
        'model_file': None,
        'model_id': STT_LIVE_MODEL_ID,
        'runtime': None,
        'cli_path': None,
        'rtf': None,
        'error': None,
    },
    'vosk': {
        'available': False,
        'path': None,
        'rtf': None
    },
    # Sherpa/Vosk entries kept as compat stubs; always report unavailable.
    'sherpa': {
        'available': False,
        'path': None,
        'rtf': None,
        'model_id': STT_LIVE_SHERPA_MODEL_ID,
        'model_files': {},
        'punct_available': False,
        'punct_model_id': STT_LIVE_SHERPA_PUNCT_MODEL_ID,
        'punct_model_files': {},
    }
}

# In-memory progress registry for /stt/stream requests.
# Keyed by client-provided request_id, short-lived for UI progress polling.
STT_PROGRESS: Dict[str, Dict[str, Any]] = {}
STT_PROGRESS_TTL_SECONDS = int(os.getenv("LOCALSCRIBE_STT_PROGRESS_TTL_SECONDS", "600"))
_WHISPER_VK_DEVICE_CACHE: Dict[str, Any] = {"resolved": False, "device": None}
STT_STREAM_MAX_CONCURRENCY = max(1, int(os.getenv("LOCALSCRIBE_STT_STREAM_MAX_CONCURRENCY", "1")))
STT_STREAM_MAX_QUEUE = max(0, int(os.getenv("LOCALSCRIBE_STT_STREAM_MAX_QUEUE", "3")))
STT_STREAM_QUEUE_ACQUIRE_TIMEOUT_SECONDS = max(
    5.0, float(os.getenv("LOCALSCRIBE_STT_STREAM_QUEUE_ACQUIRE_TIMEOUT_SECONDS", "180"))
)
STT_PRESSURE_ACTIVE_WINDOW_SECONDS = max(
    15.0, float(os.getenv("LOCALSCRIBE_STT_PRESSURE_ACTIVE_WINDOW_SECONDS", "90"))
)
ATTACHMENTS_LARGE_FILE_BYTES = max(
    1024 * 1024, int(os.getenv("LOCALSCRIBE_ATTACHMENTS_LARGE_FILE_BYTES", str(8 * 1024 * 1024)))
)
ATTACHMENTS_HUGE_FILE_BYTES = max(
    ATTACHMENTS_LARGE_FILE_BYTES,
    int(os.getenv("LOCALSCRIBE_ATTACHMENTS_HUGE_FILE_BYTES", str(20 * 1024 * 1024)))
)
ATTACHMENTS_STT_PRESSURE_DELAY_SECONDS = max(
    0.0, float(os.getenv("LOCALSCRIBE_ATTACHMENTS_STT_PRESSURE_DELAY_SECONDS", "20"))
)
_stt_stream_waiting = 0
STT_STREAM_SEMAPHORE: Optional[asyncio.Semaphore] = None
_stt_stream_waiting_lock: Optional[asyncio.Lock] = None
_stt_stream_loop: Optional[asyncio.AbstractEventLoop] = None


def _ensure_stt_stream_primitives() -> tuple[asyncio.Semaphore, asyncio.Lock]:
    """
    Lazily bind asyncio primitives to the active event loop.
    Avoids cross-loop errors when uvicorn/runtime creates a new loop.
    """
    global STT_STREAM_SEMAPHORE, _stt_stream_waiting_lock, _stt_stream_waiting, _stt_stream_loop
    loop = asyncio.get_running_loop()
    if (
        STT_STREAM_SEMAPHORE is None
        or _stt_stream_waiting_lock is None
        or _stt_stream_loop is not loop
    ):
        STT_STREAM_SEMAPHORE = asyncio.Semaphore(STT_STREAM_MAX_CONCURRENCY)
        _stt_stream_waiting_lock = asyncio.Lock()
        _stt_stream_waiting = 0
        _stt_stream_loop = loop
    return STT_STREAM_SEMAPHORE, _stt_stream_waiting_lock


def _stt_progress_gc(now_ts: Optional[float] = None) -> None:
    now = now_ts if now_ts is not None else time.time()
    expired: list[str] = []
    for req_id, entry in STT_PROGRESS.items():
        basis = float(entry.get("finished_at") or entry.get("updated_at") or entry.get("created_at") or 0.0)
        if basis > 0 and (now - basis) > STT_PROGRESS_TTL_SECONDS:
            expired.append(req_id)
    for req_id in expired:
        STT_PROGRESS.pop(req_id, None)


def _stt_progress_upsert(request_id: str, **fields: Any) -> Dict[str, Any]:
    now = time.time()
    _stt_progress_gc(now)
    entry = STT_PROGRESS.get(request_id)
    if entry is None:
        entry = {"request_id": request_id, "created_at": now}
        STT_PROGRESS[request_id] = entry
    prev_progress = entry.get("progress")
    prev_status_text = entry.get("status_text")
    entry.update(fields)
    entry["updated_at"] = now
    try:
        progress_val = float(entry.get("progress", 0.0) or 0.0)
    except Exception:
        progress_val = 0.0
    status_val = str(entry.get("status", "processing") or "processing")
    status_text_val = str(entry.get("status_text", "Processing...") or "Processing...")
    err_val = entry.get("error")
    now_mono = time.monotonic()
    last_log_at = float(entry.get("_last_log_at") or 0.0)
    last_log_progress = float(entry.get("_last_log_progress") or -1.0)
    last_log_status_text = str(entry.get("_last_log_status_text") or "")
    progress_changed = (prev_progress != entry.get("progress"))
    status_text_changed = (prev_status_text != entry.get("status_text"))
    should_log = (
        status_val in {"failed", "completed"}
        or err_val not in (None, "", "http_exception")
        or status_text_changed
        or (progress_changed and abs(progress_val - last_log_progress) >= 3.0)
        or (now_mono - last_log_at) >= 15.0
    )
    if should_log:
        logger.info(
            "stt_progress req=%s status=%s progress=%.1f status_text=%s eta=%s chunks=%s/%s err=%s",
            request_id,
            status_val,
            progress_val,
            status_text_val,
            entry.get("estimated_time_remaining"),
            entry.get("completed_chunks"),
            entry.get("total_chunks"),
            err_val,
        )
        entry["_last_log_at"] = now_mono
        entry["_last_log_progress"] = progress_val
        entry["_last_log_status_text"] = status_text_val
    return entry


async def _stt_stream_enter_queue() -> int:
    global _stt_stream_waiting
    _sem, waiting_lock = _ensure_stt_stream_primitives()
    async with waiting_lock:
        _stt_stream_waiting += 1
        return _stt_stream_waiting


async def _stt_stream_leave_queue() -> int:
    global _stt_stream_waiting
    _sem, waiting_lock = _ensure_stt_stream_primitives()
    async with waiting_lock:
        _stt_stream_waiting = max(0, _stt_stream_waiting - 1)
        return _stt_stream_waiting


async def _stt_stream_current_waiting() -> int:
    _sem, waiting_lock = _ensure_stt_stream_primitives()
    async with waiting_lock:
        return _stt_stream_waiting


def _stt_active_request_count(now_ts: Optional[float] = None) -> int:
    now = now_ts if now_ts is not None else time.time()
    active = 0
    for entry in STT_PROGRESS.values():
        status = str(entry.get("status") or "").lower()
        if status not in {"queued", "processing", "starting"}:
            continue
        updated_at = float(entry.get("updated_at") or entry.get("created_at") or 0.0)
        if updated_at <= 0 or (now - updated_at) > STT_PRESSURE_ACTIVE_WINDOW_SECONDS:
            continue
        active += 1
    return active


def _build_attachment_pressure_profile(entry: Dict[str, Any]) -> Dict[str, Any]:
    size_bytes = int(entry.get("size") or len(entry.get("content") or b"") or 0)
    mime = str(entry.get("mime") or "")
    detected = str(entry.get("type") or detect_file_type(mime, str(entry.get("name") or "")) or "unknown")
    now = time.time()
    stt_active = _stt_active_request_count(now)
    stt_waiting = max(0, int(_stt_stream_waiting or 0))
    stt_pressure = (stt_active + stt_waiting) > 0
    is_large = size_bytes >= ATTACHMENTS_LARGE_FILE_BYTES
    is_huge = size_bytes >= ATTACHMENTS_HUGE_FILE_BYTES
    is_pdf = detected == "pdf" or mime.startswith("application/pdf")

    profile = {
        "detected": detected,
        "sizeBytes": size_bytes,
        "sttActive": stt_active,
        "sttWaiting": stt_waiting,
        "sttPressure": stt_pressure,
        "isLarge": is_large,
        "isHuge": is_huge,
        "reducePdfWork": False,
        "allowPdfOcr": True,
        "pdfMaxPages": 50,
        "pdfMaxSeconds": 60,
        "pdfMaxBytes": 50 * 1024 * 1024,
        "measuresDelaySeconds": 0.0,
        "reason": "normal",
    }

    if not is_pdf:
        return profile

    if is_huge:
        profile.update({
            "reducePdfWork": True,
            "allowPdfOcr": False,
            "pdfMaxPages": 15,
            "pdfMaxSeconds": 15,
            "pdfMaxBytes": min(size_bytes, 12 * 1024 * 1024) if size_bytes > 0 else 12 * 1024 * 1024,
            "reason": "huge_pdf",
        })
        return profile

    if stt_pressure and is_large:
        profile.update({
            "reducePdfWork": True,
            "allowPdfOcr": False,
            "pdfMaxPages": 12,
            "pdfMaxSeconds": 12,
            "pdfMaxBytes": min(size_bytes, 10 * 1024 * 1024) if size_bytes > 0 else 10 * 1024 * 1024,
            "measuresDelaySeconds": ATTACHMENTS_STT_PRESSURE_DELAY_SECONDS,
            "reason": "stt_pressure_large_pdf",
        })
        return profile

    if stt_pressure:
        profile.update({
            "reducePdfWork": True,
            "allowPdfOcr": False,
            "pdfMaxPages": 20,
            "pdfMaxSeconds": 20,
            "pdfMaxBytes": min(size_bytes, 18 * 1024 * 1024) if size_bytes > 0 else 18 * 1024 * 1024,
            "measuresDelaySeconds": ATTACHMENTS_STT_PRESSURE_DELAY_SECONDS,
            "reason": "stt_pressure",
        })
        return profile

    if is_large:
        profile.update({
            "reducePdfWork": True,
            "allowPdfOcr": False,
            "pdfMaxPages": 25,
            "pdfMaxSeconds": 25,
            "pdfMaxBytes": min(size_bytes, 20 * 1024 * 1024) if size_bytes > 0 else 20 * 1024 * 1024,
            "reason": "large_pdf",
        })

    return profile


class SttBackendTargetRequest(BaseModel):
    target: Literal["auto", "gpu", "cpu"] = "auto"
    device: Optional[str] = None

class SttCustomModelRequest(BaseModel):
    role: Literal["live", "session"]
    path: Optional[str] = None  # None or empty goes back to the recommended model

class SttCustomModelCheckRequest(BaseModel):
    path: str

class SttWarmupRequest(BaseModel):
    include_session: bool = True
    include_live: bool = True

class SttRuntimeRequest(BaseModel):
    runtime: Literal["auto", "pywhispercpp", "whisper_cli", "native"] = "auto"


def _normalize_stt_runtime(runtime: Optional[str]) -> str:
    value = (runtime or "").strip().lower()
    if value in {"native", "whisper_cli", "whispercpp_cli"}:
        return "whisper_cli"
    if value in {"py", "pywhispercpp", "python"}:
        return "pywhispercpp"
    if value == "auto":
        return "auto"
    return "auto"


STT_RUNTIME = _normalize_stt_runtime(STT_RUNTIME)


def _normalize_stt_backend_target(target: Optional[str]) -> str:
    value = (target or "").strip().lower()
    if value in {"gpu", "cpu", "auto"}:
        return value
    return "auto"


def _repo_root_dir() -> str:
    current_file_dir = os.path.dirname(os.path.abspath(__file__))
    return os.path.dirname(os.path.dirname(os.path.dirname(current_file_dir)))


def _resolve_whisper_cli_binary_path() -> Optional[str]:
    env_path = os.getenv("LOCALSCRIBE_WHISPER_CLI_PATH", "").strip()
    if env_path and os.path.isfile(env_path):
        return env_path

    repo_root = _repo_root_dir()
    if sys.platform.startswith("win"):
        candidates = [
            os.path.join(repo_root, "app", "bin", "whispercpp", "win-x64", "whisper-cli.exe"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "win-x64", "whisper.cpp.exe"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "win-x64", "main.exe"),
        ]
    elif sys.platform == "darwin":
        candidates = [
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-universal", "whisper-cli"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-universal", "whisper.cpp"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-universal", "main"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-arm64", "whisper-cli"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-arm64", "whisper.cpp"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-arm64", "main"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-x64", "whisper-cli"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-x64", "whisper.cpp"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "mac-x64", "main"),
        ]
    else:
        candidates = [
            os.path.join(repo_root, "app", "bin", "whispercpp", "linux-x64", "whisper-cli"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "linux-x64", "whisper.cpp"),
            os.path.join(repo_root, "app", "bin", "whispercpp", "linux-x64", "main"),
        ]

    for candidate in candidates:
        if os.path.isfile(candidate):
            return candidate
    return None


def _probe_pywhispercpp_import_error() -> Optional[str]:
    # pywhispercpp (and some of its deps) require Python >= 3.10 syntax/runtime.
    if sys.version_info < (3, 10):
        return (
            f"python_runtime_unsupported:{sys.version.split()[0]} "
            "(requires >=3.10 for pywhispercpp)"
        )
    try:
        from pywhispercpp.model import Model  # noqa: F401
        return None
    except Exception as e:
        return str(e)


def _format_pywhispercpp_error(err: str) -> str:
    if "Application Control policy has blocked this file" in err:
        return (
            "stt_whispercpp_policy_blocked: Windows Application Control blocked "
            "the Whisper runtime DLL. Ask IT to allowlist pywhispercpp/_pywhispercpp."
        )
    return f"whispercpp_import_failed: {err}"


def _resolve_session_stt_runtime() -> tuple[Optional[str], Optional[str], Optional[str]]:
    """
    Resolve session STT runtime.
    Returns (runtime, error, cli_path), where runtime is one of:
    - 'whisper_cli'
    - 'pywhispercpp'
    """
    preferred = _normalize_stt_runtime(os.getenv("LOCALSCRIBE_STT_RUNTIME", STT_RUNTIME))
    cli_path = _resolve_whisper_cli_binary_path()

    if preferred == "whisper_cli":
        if cli_path:
            return "whisper_cli", None, cli_path
        return None, "stt_whisper_cli_missing", None

    if preferred == "pywhispercpp":
        py_err = _probe_pywhispercpp_import_error()
        if py_err is None:
            return "pywhispercpp", None, None
        return None, _format_pywhispercpp_error(py_err), None

    # auto:
    # - prefer whisper-cli first across platforms for packaging consistency.
    # - allow explicit migration override:
    #   LOCALSCRIBE_STT_AUTO_PREFER_PY=1 forces py-first; =0 forces cli-first.
    py_err = _probe_pywhispercpp_import_error()
    prefer_py_raw = os.getenv("LOCALSCRIBE_STT_AUTO_PREFER_PY", "").strip().lower()
    if prefer_py_raw in {"1", "true", "yes", "on"}:
        prefer_py_auto = True
    elif prefer_py_raw in {"0", "false", "no", "off"}:
        prefer_py_auto = False
    else:
        prefer_py_auto = False

    if prefer_py_auto:
        if py_err is None:
            return "pywhispercpp", None, None
        if cli_path:
            return "whisper_cli", None, cli_path
        return None, _format_pywhispercpp_error(py_err), None

    if cli_path:
        return "whisper_cli", None, cli_path
    if py_err is None:
        return "pywhispercpp", None, None
    return None, _format_pywhispercpp_error(py_err), None


def _stt_runtime_capabilities() -> Dict[str, Dict[str, Any]]:
    """Report explicit runtime availability for diagnostics and release gating."""
    cli_path = _resolve_whisper_cli_binary_path()
    py_err = _probe_pywhispercpp_import_error()
    py_error = _format_pywhispercpp_error(py_err) if py_err else None
    return {
        "whisper_cli": {
            "available": bool(cli_path),
            "error": None if cli_path else "stt_whisper_cli_missing",
            "cli_path": cli_path,
        },
        "pywhispercpp": {
            "available": py_err is None,
            "error": py_error,
            "python_version": sys.version.split()[0],
        },
    }


def _load_whispercpp_model_with_gpu_fallback(model_file: str):
    """Load Whisper.cpp model with deterministic constructor args.

    Important: avoid repeated in-process constructor retries, because some
    pywhispercpp builds can segfault in __del__ after failed init attempts.
    """
    logger.info(f"[GPU_DEBUG] Model file: {model_file}")
    backend_target = os.getenv("LOCALSCRIBE_STT_BACKEND_TARGET", "auto").strip().lower()
    logger.info(f"[GPU_DEBUG] Backend target: {backend_target}")
    logger.info(f"[GPU_DEBUG] GGML_VK_DISABLE: {os.getenv('GGML_VK_DISABLE', '0').strip()}")

    from pywhispercpp.model import Model
    import inspect

    gpu_layers_param: Optional[str] = None
    try:
        sig = inspect.signature(Model.__init__)
        if "n_gpu_layers" in sig.parameters:
            gpu_layers_param = "n_gpu_layers"
        elif "gpu_layers" in sig.parameters:
            gpu_layers_param = "gpu_layers"
    except Exception:
        gpu_layers_param = None

    wants_gpu = backend_target != "cpu" and os.getenv("GGML_VK_DISABLE", "0").strip() != "1"
    model_kwargs: dict[str, int] = {}
    backend_name = "gpu" if wants_gpu else "cpu"
    if gpu_layers_param:
        model_kwargs[gpu_layers_param] = -1 if wants_gpu else 0

    try:
        logger.info("[GPU_DEBUG] Loading pywhispercpp model (backend=%s kwargs=%s)", backend_name, model_kwargs)
        model = Model(model_file, **model_kwargs)
        logger.info("[GPU_DEBUG] Model load succeeded (backend=%s)", backend_name)
        return model, backend_name
    except Exception as e:
        logger.error("[GPU_DEBUG] Model load failed (backend=%s): %s", backend_name, e)
        raise RuntimeError(f"pywhispercpp_model_load_failed:{e}") from e


def _parse_cli_args(raw: str) -> list[str]:
    import shlex
    value = (raw or "").strip()
    if not value:
        return []
    try:
        return shlex.split(value, posix=not sys.platform.startswith("win"))
    except Exception:
        return value.split()


def _whisper_cli_backend_arg_sets(target: str) -> list[list[str]]:
    gpu_args = _parse_cli_args(os.getenv("LOCALSCRIBE_WHISPER_CLI_GPU_ARGS", ""))
    cpu_args = _parse_cli_args(os.getenv("LOCALSCRIBE_WHISPER_CLI_CPU_ARGS", "-ng"))
    gpu_only = str(os.getenv("LOCALSCRIBE_STT_GPU_ONLY", "0")).lower() in ("1", "true", "yes", "on")
    deterministic = str(os.getenv("LOCALSCRIBE_STT_DETERMINISTIC", "1")).lower() in ("1", "true", "yes", "on")
    candidates: list[list[str]] = []
    if deterministic:
        if target == "cpu":
            candidates = [cpu_args]
        elif target == "gpu":
            candidates = [gpu_args] if gpu_only else [gpu_args, cpu_args]
        else:
            candidates = [gpu_args] if gpu_only else [gpu_args, cpu_args]
        return candidates
    if target == "cpu":
        candidates.extend([cpu_args, []])
    else:
        candidates.extend([gpu_args, cpu_args, []])
    deduped: list[list[str]] = []
    seen: set[tuple[str, ...]] = set()
    for argset in candidates:
        key = tuple(argset)
        if key in seen:
            continue
        seen.add(key)
        deduped.append(argset)
    return deduped


def _select_preferred_vulkan_device(cli_path: str, env: dict, backend_target: str) -> Optional[str]:
    import subprocess

    if backend_target == "cpu":
        return None
    if env.get("GGML_VK_VISIBLE_DEVICES"):
        return str(env.get("GGML_VK_VISIBLE_DEVICES"))
    if STT_VK_DEVICE_POLICY in {"off", "none", "disabled"}:
        return None

    if bool(_WHISPER_VK_DEVICE_CACHE.get("resolved")):
        cached = _WHISPER_VK_DEVICE_CACHE.get("device")
        return str(cached) if cached is not None else None

    try:
        probe = subprocess.run(
            [cli_path, "--help"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="ignore",
            env=env,
            timeout=20,
            **_windows_hidden_process_kwargs(),
        )
        output = (probe.stdout or "") + "\n" + (probe.stderr or "")
    except Exception:
        _WHISPER_VK_DEVICE_CACHE["resolved"] = True
        _WHISPER_VK_DEVICE_CACHE["device"] = None
        return None

    devices: list[dict] = []
    for raw_line in output.splitlines():
        line = raw_line.strip()
        if not line.startswith("ggml_vulkan:") or "=" not in line or "|" not in line:
            continue
        body = line[len("ggml_vulkan:"):].strip()
        left, right = body.split("=", 1)
        try:
            idx = int(left.strip())
        except Exception:
            continue
        parts = [p.strip() for p in right.split("|")]
        if not parts:
            continue
        name = parts[0]
        attrs: dict[str, str] = {}
        for p in parts[1:]:
            if ":" not in p:
                continue
            k, v = p.split(":", 1)
            attrs[k.strip().lower()] = v.strip()
        try:
            uma = int(attrs.get("uma", "1"))
        except Exception:
            uma = 1
        try:
            shared_mem = int(attrs.get("shared memory", "0"))
        except Exception:
            shared_mem = 0
        bf16 = 1 if attrs.get("bf16", "0").strip() == "1" else 0
        int_dot = 1 if attrs.get("int dot", "0").strip() == "1" else 0
        matrix_cores = attrs.get("matrix cores", "none").strip().lower()
        matrix_score = 1 if matrix_cores != "none" else 0
        score = (
            (1000000 if uma == 0 else 0)
            + (10000 * matrix_score)
            + (1000 * bf16)
            + (500 * int_dot)
            + shared_mem
        )
        devices.append({"idx": idx, "score": score, "name": name, "uma": uma})

    preferred: Optional[str] = None
    if devices:
        best = max(devices, key=lambda d: int(d["score"]))
        preferred = str(best["idx"])
        logger.info(
            "whisper_cli_vulkan_device_selected idx=%s name=%s uma=%s policy=%s",
            preferred,
            str(best.get("name") or "").strip(),
            best.get("uma"),
            STT_VK_DEVICE_POLICY,
        )

    _WHISPER_VK_DEVICE_CACHE["resolved"] = True
    _WHISPER_VK_DEVICE_CACHE["device"] = preferred
    return preferred


# What Whisper writes when nobody is speaking. Seen in testing during pauses, fan hum and typing.
_NON_SPEECH_TAGS = re.compile(
    r"[\[(]\s*(?:blank[_ ]audio|silence|no (?:audio|speech)|music(?: playing)?|background noise|applause|static)\s*[\])]"
    r"|\[[?.\s]*\]?(?=\s|$)",
    re.IGNORECASE,
)
_SILENCE_PHRASES = {"thank you", "thank you very much", "thanks for watching", "thank you for watching",
                    "you", "youre", "im", "bye", "so"}


def _rises_above_nearby_noise(levels):
    """Which 30 ms frames are clearly louder than the background within 4 seconds of them."""
    import numpy as np
    power = levels ** 2
    smooth = np.sqrt(np.convolve(np.pad(power, 2, mode="edge"), np.ones(5) / 5, mode="valid"))  # 0.15 s
    block = 17  # 0.5 s
    floors = np.array([np.percentile(smooth[max(0, start - 8 * block): start + 9 * block], 15)
                       for start in range(0, len(smooth), block)])
    floor = np.repeat(floors, block)[: len(smooth)]
    return (smooth >= 1.35 * floor) & (smooth >= 0.0004)


def _shorten_long_pauses(pcm_float32):
    """Cut pauses over 1 second down to 0.6 seconds before transcription.

    The recommended (distilled) Whisper models stop writing when a long pause falls inside a piece of audio,
    which silently lost whole sentences from recorded sessions. Only steady background is cut, with 0.3 seconds
    kept on each side. Speech rises and falls, so anything that rises above the noise right around it is kept,
    however quiet: a soft reply after a loud question used to be cut along with the pause.

    Returns (audio, to_original): to_original maps a time in the shortened audio back to the recording.
    The audio is empty when nothing rises above the room noise.
    """
    import numpy as np
    pcm = np.asarray(pcm_float32, dtype=np.float32)
    frame = 480  # 30 ms at 16 kHz
    count = len(pcm) // frame
    if count < 40:
        return pcm, lambda seconds: seconds
    # Loudness without low rumble (fans, traffic, a bumped table), which hides both pauses and quiet speech.
    total = np.cumsum(np.concatenate([np.zeros(41), pcm.astype(np.float64), np.zeros(40)]))
    clean = pcm - (total[81:] - total[:-81])[: len(pcm)] / 81.0
    levels = np.sqrt((clean[: count * frame].reshape(count, frame) ** 2).mean(axis=1))
    # Quietest tenth of the audio stands for the room. The cap keeps soft speech from counting as a pause.
    quiet_below = float(np.clip(np.percentile(levels, 10) * 2.0, 0.0008, 0.012))
    loud = np.flatnonzero((levels >= quiet_below) | _rises_above_nearby_noise(levels))
    if loud.size == 0:
        return pcm[:0], lambda seconds: seconds
    keep = 10  # 0.3 s
    spans: List[List[int]] = []  # kept ranges, in frames
    for index in loud:
        if spans and index - spans[-1][1] <= 33:  # a gap of up to 1 s stays as it was
            spans[-1][1] = int(index)
        else:
            spans.append([int(index), int(index)])
    ranges = [(max(0, a - keep) * frame, len(pcm) if b + keep + 1 >= count else (b + keep + 1) * frame) for a, b in spans]
    # Whisper judges loudness against the loudest sound nearby, so a soft reply after a loud question is raised
    # toward the same level. The room noise under it limits how far.
    gains = []
    for start, end in ranges:
        part = levels[start // frame: max(start // frame + 1, end // frame)]
        gains.append(float(np.clip(min(0.04 / max(1e-6, np.percentile(part, 90)), 0.008 / max(1e-6, np.percentile(part, 10))), 1.0, 12.0)))
    if len(ranges) == 1 and ranges[0] == (0, len(pcm)) and gains[0] == 1.0:
        return pcm, lambda seconds: seconds
    offsets = []  # (start in shortened audio, start in recording), in samples
    position = 0
    for start, end in ranges:
        offsets.append((position, start))
        position += end - start

    def to_original(seconds: float) -> float:
        sample = float(seconds) * 16000.0
        short_start, start = [pair for pair in offsets if pair[0] <= max(0.0, sample)][-1]
        return (start + max(0.0, sample) - short_start) / 16000.0

    return np.ascontiguousarray(np.concatenate([np.clip(pcm[a:b] * gain, -1.0, 1.0) for (a, b), gain in zip(ranges, gains)])), to_original


def _drop_non_speech_text(text: Any, pcm_float32=None) -> str:
    """Remove Whisper's silence markers, and stock phrases it invents when the audio is nearly silent.

    A phrase like "Thank you." (or a sound label) is removed only when it is the entire result and the audio holds under
    0.3 seconds of sound at speaking level, so a phrase someone really said is kept.
    """
    raw = str(text or "")
    cleaned = _NON_SPEECH_TAGS.sub("", raw)
    if cleaned != raw:
        cleaned = re.sub(r"[ \t]{2,}", " ", "\n".join(ln for ln in cleaned.split("\n") if ln.strip())).strip()
    invented = re.sub(r"[^a-z ]", "", cleaned.lower()).strip() in _SILENCE_PHRASES \
        or re.fullmatch(r"\s*(?:\([^()]*\)|\[[^\[\]]*\])\s*", cleaned)  # only a sound label, like "(keyboard clicking)"
    if pcm_float32 is not None and invented:
        import numpy as np
        window = 1600  # 0.1 s at 16 kHz
        usable = np.asarray(pcm_float32, dtype=np.float64)
        usable = usable[: len(usable) - len(usable) % window].reshape(-1, window)
        if int((np.sqrt((usable ** 2).mean(axis=1)) >= 0.02).sum()) < 3:
            return ""
    return cleaned


def _pcm_to_wav_bytes(pcm_float32) -> bytes:
    import wave
    import numpy as np
    out = io.BytesIO()
    with wave.open(out, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(16000)
        wav_file.writeframes((np.clip(pcm_float32, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes())
    return out.getvalue()


def _wav_bytes_to_pcm(wav: bytes):
    """Decode a 16-bit WAV to 16 kHz mono without writing it to disk."""
    import wave
    import numpy as np
    with wave.open(io.BytesIO(wav), "rb") as wav_file:
        if wav_file.getsampwidth() != 2:
            raise ValueError("wav_must_be_16bit")
        channels, rate = wav_file.getnchannels(), wav_file.getframerate()
        pcm = np.frombuffer(wav_file.readframes(wav_file.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm[: len(pcm) - len(pcm) % channels].reshape(-1, channels).mean(axis=1)
    if rate != 16000 and len(pcm):
        times = np.arange(int(len(pcm) * 16000 / rate)) * (rate / 16000)
        pcm = np.interp(times, np.arange(len(pcm)), pcm).astype(np.float32)
    return pcm


def _whisper_cli_text(stdout: str) -> str:
    """The words from Whisper's output. Every line of speech starts with "[00:00:00.000 --> 00:00:02.000]"."""
    lines = re.findall(r"^\[\d[\d:.,]* --> \d[\d:.,]*\](.*)$", stdout.replace("\r", ""), re.MULTILINE)
    return "\n".join(line.strip() for line in lines).strip()


def _transcribe_wav_with_model(model, wav: bytes) -> str:
    """Transcribe with the in-process Whisper runtime. Older versions return text, newer ones a list of segments."""
    result = model.transcribe(_wav_bytes_to_pcm(wav))
    if result is None or isinstance(result, str):
        return (result or "").strip()
    pieces = result if isinstance(result, (list, tuple)) else [result]
    texts = [str(piece.get("text") or "") if isinstance(piece, dict) else str(getattr(piece, "text", piece)) for piece in pieces if piece]
    return " ".join(text.strip() for text in texts if text.strip())


_whisper_pipe_works = False  # set once piped audio has produced words on this computer


def _run_whisper_cli_transcribe_wav(wav: bytes, model_file: str, backend_target: str) -> tuple[str, str]:
    """Transcribe a WAV held in memory. The audio goes in and the words come out through pipes, so neither is saved.

    Some Whisper builds accept piped audio but print nothing. Until piping has worked once, an empty result is
    checked again from a file in the private temporary folder, so speech is never mistaken for silence.
    """
    global _whisper_pipe_works
    text, mode = _run_whisper_cli(wav, "-", model_file, backend_target)
    if text:
        _whisper_pipe_works = True
    elif not _whisper_pipe_works:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as wav_file:
            wav_file.write(wav)
        try:
            text, mode = _run_whisper_cli(None, wav_file.name, model_file, backend_target)
        finally:
            os.unlink(wav_file.name)
    return text, mode


def _run_whisper_cli(wav: Optional[bytes], source: str, model_file: str, backend_target: str) -> tuple[str, str]:
    cli_path = _resolve_whisper_cli_binary_path()
    if not cli_path:
        raise RuntimeError("stt_whisper_cli_missing")

    cli_dir = os.path.dirname(cli_path)
    env = os.environ.copy()
    if sys.platform.startswith("win"):
        env["PATH"] = cli_dir + os.pathsep + env.get("PATH", "")
        env["PYTHONUTF8"] = "1"

    normalized_target = _normalize_stt_backend_target(backend_target)
    vk_device = _select_preferred_vulkan_device(cli_path, env, normalized_target)
    if vk_device:
        env["GGML_VK_VISIBLE_DEVICES"] = vk_device
    extra_args = _parse_cli_args(STT_WHISPER_CLI_EXTRA_ARGS)
    errors: list[str] = []
    heard_nothing = False

    for backend_args in _whisper_cli_backend_arg_sets(normalized_target):
        mode = "cpu" if any(arg in {"-ng", "--no-gpu"} for arg in backend_args) else "gpu"
        # "-of" names an output file that is never written (no output format is asked for). Without it, piped audio
        # makes Whisper keep the words to itself.
        cmd = [cli_path, "-m", model_file, "-f", source, "-of", "unused", "-l", STT_WHISPER_CLI_LANGUAGE, *extra_args, *backend_args]
        try:
            proc = subprocess.run(
                cmd,
                **({"input": wav} if wav is not None else {"stdin": subprocess.DEVNULL}),
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=env,
                timeout=max(30, STT_WHISPER_CLI_TIMEOUT_SECONDS),
                **_windows_hidden_process_kwargs(),
            )
        except Exception as e:
            errors.append(f"exec_failed backend_args={backend_args} err={type(e).__name__}")
            continue
        if proc.returncode == 0:
            text = _whisper_cli_text(proc.stdout.decode("utf-8", errors="ignore"))
            if text:
                logger.info("whisper_cli_transcribe_ok mode=%s target=%s", mode, normalized_target)
                return text, mode
            heard_nothing = True  # ran correctly but wrote no words; try the next backend before accepting that
        stderr = proc.stderr.decode("utf-8", errors="ignore").strip()
        errors.append(f"rc={proc.returncode} backend_args={backend_args} err={stderr[:240] or 'unknown_error'}")

    if heard_nothing:
        return "", "no_speech"  # silence is a normal result, not a failure (raising here ended live dictation)
    raise RuntimeError("stt_whisper_cli_failed: " + " | ".join(errors[:4]))


def _transcribe_float32_pcm_with_whisper_cli(pcm_float32, model_file: str, backend_target: str) -> tuple[str, str]:
    return _run_whisper_cli_transcribe_wav(_pcm_to_wav_bytes(pcm_float32), model_file, backend_target)


def _apply_whispercpp_backend_env(target: str) -> dict:
    normalized = _normalize_stt_backend_target(target)
    if normalized == "cpu":
        os.environ["GGML_VK_DISABLE"] = "1"
    else:
        os.environ.pop("GGML_VK_DISABLE", None)
    os.environ["LOCALSCRIBE_STT_BACKEND_TARGET"] = normalized
    return {
        "GGML_VK_DISABLE": os.environ.get("GGML_VK_DISABLE"),
        "LOCALSCRIBE_STT_BACKEND_TARGET": os.environ.get("LOCALSCRIBE_STT_BACKEND_TARGET"),
    }


def _set_stt_backend_target(target: Optional[str], *, reason: str = "runtime_update", device: Optional[str] = None) -> dict:
    global STT_BACKEND_TARGET
    normalized = _normalize_stt_backend_target(target)
    gpu_only = str(os.getenv("LOCALSCRIBE_STT_GPU_ONLY", "0")).lower() in ("1", "true", "yes", "on")
    if gpu_only and normalized != "gpu":
        logger.info(
            "Whisper.cpp backend target override ignored due GPU-only mode: requested=%s reason=%s",
            normalized,
            reason,
        )
        normalized = "gpu"
    previous = STT_BACKEND_TARGET
    changed = normalized != previous
    STT_BACKEND_TARGET = normalized
    env_state = _apply_whispercpp_backend_env(normalized)

    cleared_warmed = False
    if changed:
        if WARMED_MODELS.get("whispercpp") is not None:
            WARMED_MODELS["whispercpp"] = None
            cleared_warmed = True
        if WARMED_MODELS.get("whispercpp_live") is not None:
            WARMED_MODELS["whispercpp_live"] = None
            cleared_warmed = True

    logger.info(
        f"Whisper.cpp backend target set: {previous} -> {normalized} "
        f"(reason={reason}, device={device or 'auto'}, warmed_cleared={cleared_warmed})"
    )
    return {
        "target": normalized,
        "previous": previous,
        "changed": changed,
        "device": device,
        "cleared_warmed": cleared_warmed,
        "env": env_state,
    }


def _set_stt_runtime(runtime: Optional[str], *, reason: str = "runtime_update") -> dict:
    global STT_RUNTIME
    normalized = _normalize_stt_runtime(runtime)
    previous = STT_RUNTIME
    changed = normalized != previous
    STT_RUNTIME = normalized
    os.environ["LOCALSCRIBE_STT_RUNTIME"] = normalized

    cleared_warmed = False
    if changed:
        if WARMED_MODELS.get("whispercpp") is not None:
            WARMED_MODELS["whispercpp"] = None
            cleared_warmed = True
        if WARMED_MODELS.get("whispercpp_live") is not None:
            WARMED_MODELS["whispercpp_live"] = None
            cleared_warmed = True

    check_whispercpp_availability()
    logger.info(
        "Whisper.cpp runtime set: %s -> %s (reason=%s, warmed_cleared=%s)",
        previous,
        normalized,
        reason,
        cleared_warmed,
    )
    return {
        "runtime": normalized,
        "previous": previous,
        "changed": changed,
        "cleared_warmed": cleared_warmed,
        "selected_runtime": STT_MODELS["whispercpp"].get("runtime"),
        "error": STT_MODELS["whispercpp"].get("error"),
        "cli_path": STT_MODELS["whispercpp"].get("cli_path"),
    }

def _resolve_app_managed_models_dir() -> str:
    env_override = os.getenv("LOCALSCRIBE_MODELS_DIR", "").strip()
    if env_override:
        return str(Path(env_override).expanduser())

    def _dir_contains_models(path: Path) -> bool:
        direct_candidates = (
            "Qwen3.5-2B-Q4_K_M.gguf",
            "Qwen3.5-4B-Q4_K_M.gguf",
            STT_SESSION_MODEL_FILENAME,
            STT_LIVE_MODEL_FILENAME,
        )
        for filename in direct_candidates:
            if (path / filename).exists() or (path / "whispercpp" / filename).exists():
                return True
        try:
            return any(child.is_file() and child.suffix.lower() == ".gguf" for child in path.iterdir())
        except Exception:
            return False

    def _shared_root_candidates() -> list[Path]:
        candidates: list[Path] = []
        appdata = os.getenv("APPDATA", "").strip()
        if appdata:
            candidates.append(Path(appdata).expanduser() / "com.localscribe.desktop" / "models")

        localappdata = os.getenv("LOCALAPPDATA", "").strip()
        if localappdata:
            candidates.append(Path(localappdata).expanduser() / "com.localscribe.desktop" / "models")

        home = Path.home()
        candidates.extend([
            home / "AppData" / "Roaming" / "com.localscribe.desktop" / "models",
            home / "AppData" / "Local" / "com.localscribe.desktop" / "models",
        ])

        deduped: list[Path] = []
        seen = set()
        for candidate in candidates:
            key = str(candidate).lower()
            if key in seen:
                continue
            seen.add(key)
            deduped.append(candidate)
        return deduped

    app_data_override = os.getenv("LOCALSCRIBE_APP_DATA_DIR", "").strip()
    if app_data_override:
        app_data_models_dir = Path(app_data_override).expanduser() / "models"
        if _dir_contains_models(app_data_models_dir):
            return str(app_data_models_dir)

    for candidate in _shared_root_candidates():
        if _dir_contains_models(candidate):
            return str(candidate)

    if app_data_override:
        return str(Path(app_data_override).expanduser() / "models")

    localappdata = os.getenv("LOCALAPPDATA", "").strip()
    if localappdata:
        return str(Path(localappdata).expanduser() / "com.localscribe.desktop" / "models")

    home = Path.home()
    if os.name == "nt":
        return str(home / "AppData" / "Local" / "com.localscribe.desktop" / "models")
    if platform.system().lower() == "darwin":
        return str(home / "Library" / "Application Support" / "com.localscribe.desktop" / "models")

    xdg_data_home = os.getenv("XDG_DATA_HOME", "").strip()
    if xdg_data_home:
        return str(Path(xdg_data_home).expanduser() / "com.localscribe.desktop" / "models")

    return str(home / ".local" / "share" / "com.localscribe.desktop" / "models")


def _resolve_whispercpp_models_dir() -> str:
    """Resolve active whisper.cpp model directory with app-data first and legacy fallbacks."""
    current_file_dir = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(current_file_dir)))
    app_models_dir = _resolve_app_managed_models_dir()
    candidates = [
        os.path.join(app_models_dir, 'whispercpp'),
        app_models_dir,
        os.path.join(Path.home(), 'AppData', 'Roaming', 'com.localscribe.desktop', 'models', 'whispercpp'),
        os.path.join(Path.home(), 'AppData', 'Roaming', 'com.localscribe.desktop', 'models'),
        os.path.join(repo_root, 'app_data', 'models', 'whispercpp'),
        os.path.join(repo_root, 'app', 'models'),
    ]
    local_models_dir = next((d for d in candidates if os.path.isdir(d)), app_models_dir)
    os.makedirs(local_models_dir, exist_ok=True)
    return local_models_dir


def _session_model_candidates() -> list[str]:
    """Ordered session model candidate locations (preferred first)."""
    current_file_dir = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(current_file_dir)))
    app_models_dir = _resolve_app_managed_models_dir()
    return [
        os.path.join(app_models_dir, STT_SESSION_MODEL_FILENAME),
        os.path.join(app_models_dir, 'whispercpp', STT_SESSION_MODEL_FILENAME),
        os.path.join(Path.home(), 'AppData', 'Roaming', 'com.localscribe.desktop', 'models', STT_SESSION_MODEL_FILENAME),
        os.path.join(Path.home(), 'AppData', 'Roaming', 'com.localscribe.desktop', 'models', 'whispercpp', STT_SESSION_MODEL_FILENAME),
        os.path.join(repo_root, 'app', 'models', STT_SESSION_MODEL_FILENAME),
        os.path.join(repo_root, 'app_data', 'models', 'whispercpp', STT_SESSION_MODEL_FILENAME),
    ]


def _live_model_candidates() -> list[str]:
    """Ordered live model candidate locations (preferred first)."""
    current_file_dir = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(current_file_dir)))
    return [
        os.path.join(_resolve_app_managed_models_dir(), STT_LIVE_MODEL_FILENAME),
        os.path.join(_resolve_app_managed_models_dir(), 'whispercpp', STT_LIVE_MODEL_FILENAME),
        os.path.join(Path.home(), 'AppData', 'Roaming', 'com.localscribe.desktop', 'models', STT_LIVE_MODEL_FILENAME),
        os.path.join(Path.home(), 'AppData', 'Roaming', 'com.localscribe.desktop', 'models', 'whispercpp', STT_LIVE_MODEL_FILENAME),
        os.path.join(repo_root, 'app', 'models', STT_LIVE_MODEL_FILENAME),
        os.path.join(repo_root, 'app_data', 'models', 'whispercpp', STT_LIVE_MODEL_FILENAME),
    ]


# ── Deprecated Sherpa helper functions removed (2026-02) ──
# _sherpa_model_dir_candidates, _resolve_sherpa_models_dir, _build_sherpa_model_files,
# _sherpa_punct_model_dir_candidates, _resolve_sherpa_punct_models_dir, _build_sherpa_punct_model_files
# were deleted. See DEPRECATED_STT_ENGINES.md and git history.

def check_faster_whisper_availability():
    """Deprecated: session STT now uses Whisper.cpp Distil medium only."""
    logger.info("Faster-Whisper availability check skipped (disabled in medium-only STT architecture)")

def check_whispercpp_availability():
    """Check if Whisper.cpp models (Session and Live) are available."""
    local_models_dir = _resolve_whispercpp_models_dir()
    
    # 1. Resolve Session Model (Distil Medium)
    configured_model_file = _get_whispercpp_session_model_file()
    runtime, runtime_error, cli_path = _resolve_session_stt_runtime()
    session_exists = os.path.isfile(configured_model_file)

    STT_MODELS['whispercpp']['path'] = os.path.dirname(configured_model_file) if session_exists else local_models_dir
    STT_MODELS['whispercpp']['model_file'] = configured_model_file
    session_custom = _active_custom_stt_model("session")
    STT_MODELS['whispercpp']['model_id'] = Path(session_custom).stem if session_custom else STT_SESSION_MODEL_ID
    STT_MODELS['whispercpp']['runtime'] = runtime
    STT_MODELS['whispercpp']['cli_path'] = cli_path

    if not session_exists:
        STT_MODELS['whispercpp']['available'] = False
        STT_MODELS['whispercpp']['rtf'] = None
        STT_MODELS['whispercpp']['error'] = "stt_session_model_missing"
    elif runtime is None:
        STT_MODELS['whispercpp']['available'] = False
        STT_MODELS['whispercpp']['error'] = runtime_error or "stt_session_model_unavailable"
    else:
        STT_MODELS['whispercpp']['available'] = True
        STT_MODELS['whispercpp']['rtf'] = 0.25
        STT_MODELS['whispercpp']['error'] = None

    # 2. Resolve Live Model (Distil Small)
    configured_live_model_file = _get_whispercpp_live_model_file()
    live_exists = os.path.isfile(configured_live_model_file)
    
    logger.info(f"STT Model Path Resolve: session='{configured_model_file}' (exists={session_exists}), live='{configured_live_model_file}' (exists={live_exists})")

    STT_MODELS['whispercpp_live']['path'] = os.path.dirname(configured_live_model_file) if live_exists else local_models_dir
    STT_MODELS['whispercpp_live']['model_file'] = configured_live_model_file
    live_custom = _active_custom_stt_model("live")
    STT_MODELS['whispercpp_live']['model_id'] = Path(live_custom).stem if live_custom else STT_LIVE_MODEL_ID
    STT_MODELS['whispercpp_live']['runtime'] = runtime
    STT_MODELS['whispercpp_live']['cli_path'] = cli_path
    
    if not live_exists:
        STT_MODELS['whispercpp_live']['available'] = False
        STT_MODELS['whispercpp_live']['rtf'] = None
        STT_MODELS['whispercpp_live']['error'] = "stt_live_model_missing"
    elif runtime is None:
        STT_MODELS['whispercpp_live']['available'] = False
        STT_MODELS['whispercpp_live']['error'] = runtime_error or "stt_live_model_unavailable"
    else:
        STT_MODELS['whispercpp_live']['available'] = True
        STT_MODELS['whispercpp_live']['rtf'] = 0.25
        STT_MODELS['whispercpp_live']['error'] = None

def check_vosk_availability():
    """Deprecated: Vosk live path has been retired in favor of Whisper chunked live dictation."""
    STT_MODELS['vosk']['available'] = False
    STT_MODELS['vosk']['path'] = None
    STT_MODELS['vosk']['rtf'] = None
    return


def check_sherpa_live_availability():
    """Deprecated: Sherpa live path has been retired in favor of Whisper chunked live dictation."""
    STT_MODELS['sherpa']['available'] = False
    STT_MODELS['sherpa']['punct_available'] = False
    STT_MODELS['sherpa']['path'] = None
    STT_MODELS['sherpa']['model_files'] = {}
    STT_MODELS['sherpa']['punct_model_files'] = {}
    STT_MODELS['sherpa']['rtf'] = None
    return

# Parakeet disabled - requires GPU setup
# def check_parakeet_availability():
#     """Check if Parakeet service is available"""
#     try:
#         import requests
#         response = requests.get(f"{STT_MODELS['parakeet']['url']}/healthz", timeout=5)
#         if response.status_code == 200:
#             STT_MODELS['parakeet']['available'] = True
#             logger.info("Parakeet service is available")
#         else:
#             STT_MODELS['parakeet']['available'] = False
#             logger.warning(f"Parakeet service error: {response.status_code}")
#     except Exception as e:
#         STT_MODELS['parakeet']['available'] = False
#         logger.warning(f"Parakeet service unavailable: {e}")

# Global model cache for warmup
WARMED_MODELS = {
    'whispercpp': None,
    'whispercpp_live': None,
    'vosk': None  # deprecated compat key; always None
}
# Ensure runtime env reflects configured startup backend target.
_apply_whispercpp_backend_env(STT_BACKEND_TARGET)

# --- Dictation models the user chose themselves (Settings > Dictation) ---
# Only the chosen file's location is saved, next to the app's models. Nothing is copied or downloaded.
STT_CUSTOM_MODEL_KEYS = {"live": "whispercpp_live", "session": "whispercpp"}
STT_CUSTOM_MODELS_FILENAME = "dictation_custom_models.json"
STT_CUSTOM_MODELS: Dict[str, Optional[str]] = {"live": None, "session": None}
_STT_CUSTOM_MODELS_LOADED = False

STT_CUSTOM_ERR_MISSING = "That file could not be found. It may have been moved or its drive disconnected."
STT_CUSTOM_ERR_FORMAT = "This is not a dictation model LocalScribe can use. Choose a whisper.cpp model file (its name usually starts with ggml- and ends in .bin)."
STT_CUSTOM_ERR_INCOMPLETE = "This model file looks incomplete. Download it again, then choose it."


def _inspect_whisper_model_file(path: str) -> Dict[str, Any]:
    """Read only the header of a whisper.cpp model. Raises HTTPException with a user-facing message."""
    import struct
    raw = (path or "").strip()
    if not raw or not os.path.isabs(raw) or not os.path.isfile(raw):
        raise HTTPException(status_code=404, detail=STT_CUSTOM_ERR_MISSING)
    try:
        size = os.path.getsize(raw)
        with open(raw, "rb") as handle:
            head = handle.read(48)
    except OSError:
        raise HTTPException(status_code=404, detail=STT_CUSTOM_ERR_MISSING)
    if len(head) < 48:
        raise HTTPException(status_code=422, detail=STT_CUSTOM_ERR_FORMAT)
    magic, n_vocab, audio_ctx, audio_state, _ah, audio_layers, _tc, text_state, _th, text_layers, n_mels, _ft = struct.unpack("<I11i", head)
    if magic != 0x67676D6C or n_vocab < 51864 or audio_ctx != 1500 or n_mels not in (80, 128) \
            or not (0 < audio_state <= 4096 and 0 < text_state <= 4096 and 0 < audio_layers <= 64 and 0 < text_layers <= 64):
        raise HTTPException(status_code=422, detail=STT_CUSTOM_ERR_FORMAT)
    # The smallest real model (tiny, 4-bit or lower) is about 25 MB; anything under 20 MB was cut short.
    if size < 20 * 1024 * 1024:
        raise HTTPException(status_code=422, detail=STT_CUSTOM_ERR_INCOMPLETE)
    return {
        "path": os.path.normpath(raw),
        "name": os.path.basename(raw),
        "size_mb": round(size / (1024 * 1024)),
        "english_only": n_vocab == 51864,
    }


def _stt_custom_models_file() -> str:
    return os.path.join(_resolve_app_managed_models_dir(), STT_CUSTOM_MODELS_FILENAME)


def _load_stt_custom_models() -> Dict[str, Optional[str]]:
    global _STT_CUSTOM_MODELS_LOADED
    if not _STT_CUSTOM_MODELS_LOADED:
        _STT_CUSTOM_MODELS_LOADED = True
        try:
            with open(_stt_custom_models_file(), encoding="utf-8") as handle:
                saved = json.load(handle)
            for role in STT_CUSTOM_MODELS:
                value = saved.get(role) if isinstance(saved, dict) else None
                if isinstance(value, str) and os.path.isabs(value):
                    STT_CUSTOM_MODELS[role] = value
        except FileNotFoundError:
            pass
        except Exception as exc:
            logger.warning("Saved dictation model choice could not be read (%s); using the recommended models", type(exc).__name__)
    return STT_CUSTOM_MODELS


def _active_custom_stt_model(role: str) -> Optional[str]:
    """The chosen file, or None when nothing was chosen or the file is gone (the recommended model is used)."""
    chosen = _load_stt_custom_models().get(role)
    return chosen if chosen and os.path.isfile(chosen) else None


def _set_custom_stt_model(role: str, path: Optional[str]) -> None:
    models = dict(_load_stt_custom_models())
    models[role] = path
    target = _stt_custom_models_file()
    os.makedirs(os.path.dirname(target), exist_ok=True)
    partial = target + ".tmp"
    with open(partial, "w", encoding="utf-8") as handle:
        json.dump(models, handle)
    os.replace(partial, target)
    STT_CUSTOM_MODELS[role] = path
    key = STT_CUSTOM_MODEL_KEYS[role]
    STT_MODELS[key]["model_file"] = None  # forget the last resolved file
    WARMED_MODELS[key] = None
    check_whispercpp_availability()


def _custom_stt_models_status() -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for role, chosen in _load_stt_custom_models().items():
        if not chosen:
            out[role] = None
            continue
        found = os.path.isfile(chosen)
        out[role] = {
            "path": chosen,
            "name": os.path.basename(chosen),
            "size_mb": round(os.path.getsize(chosen) / (1024 * 1024)) if found else None,
            "missing": not found,
        }
    return out


def _get_whispercpp_session_model_file() -> str:
    custom = _active_custom_stt_model("session")
    if custom:
        return custom
    configured = STT_MODELS['whispercpp'].get('model_file')
    if isinstance(configured, str) and configured.strip() and configured != STT_CUSTOM_MODELS["session"]:
        return configured
    if STT_SESSION_MODEL_PATH:
        resolved = _resolve_stt_model_override_path(STT_SESSION_MODEL_PATH, STT_SESSION_MODEL_FILENAME)
        if resolved:
            return resolved
    for candidate in _session_model_candidates():
        if os.path.isfile(candidate):
            return candidate
    return _session_model_candidates()[0]


def _get_whispercpp_live_model_file() -> str:
    custom = _active_custom_stt_model("live")
    if custom:
        return custom
    configured = STT_MODELS['whispercpp_live'].get('live_model_file')
    if isinstance(configured, str) and configured.strip():
        return configured
    if STT_LIVE_MODEL_PATH:
        resolved = _resolve_stt_model_override_path(STT_LIVE_MODEL_PATH, STT_LIVE_MODEL_FILENAME)
        if resolved:
            return resolved
    for candidate in _live_model_candidates():
        if os.path.isfile(candidate):
            return candidate
    return _live_model_candidates()[0]


def _resolve_stt_model_override_path(raw_path: str, expected_filename: str) -> Optional[str]:
    """
    Resolve optional STT model override paths robustly.

    Supports absolute paths and relative paths persisted across rebuilds/runtime moves.
    For relative paths, probe likely roots and only return the override if it resolves.
    Returning None allows normal fallback candidate discovery to proceed.
    """
    raw = (raw_path or "").strip()
    if not raw:
        return None

    expanded = os.path.expandvars(os.path.expanduser(raw))
    if os.path.isabs(expanded):
        normalized_abs = os.path.normpath(expanded)
        if os.path.isfile(normalized_abs):
            return normalized_abs
        logger.warning(
            "Absolute STT model override does not exist: '%s'; falling back to default model discovery",
            normalized_abs,
        )
        return None

    root_hints = _runtime_candidate_roots()

    # Include roots with app/models and app_data/models/whispercpp conventions.
    candidate_paths: List[str] = []
    for root in root_hints:
        candidate_paths.extend([
            os.path.join(root, expanded),
            os.path.join(root, "app", expanded),
            os.path.join(root, "models", expanded),
            os.path.join(root, "app", "models", expanded),
            os.path.join(root, "app_data", "models", "whispercpp", os.path.basename(expanded) or expected_filename),
        ])

    # De-duplicate while preserving order.
    seen: Set[str] = set()
    deduped: List[str] = []
    for p in candidate_paths:
        n = os.path.normpath(p)
        if n in seen:
            continue
        seen.add(n)
        deduped.append(n)

    for p in deduped:
        if os.path.isfile(p):
            logger.info("Resolved relative STT model override '%s' -> '%s'", raw, p)
            return p

    # Unresolved relative override: log and allow fallback discovery paths.
    logger.warning("Could not resolve relative STT model override '%s'; falling back to default model discovery", raw)
    return None


def _ensure_whispercpp_session_model(download_if_missing: bool = False) -> Optional[str]:
    model_file = _get_whispercpp_session_model_file()
    if os.path.isfile(model_file):
        return model_file
    if not download_if_missing:
        return None
    try:
        from huggingface_hub import hf_hub_download
        target_dir = os.path.dirname(model_file)
        os.makedirs(target_dir, exist_ok=True)
        logger.info("Downloading session STT model via Hugging Face Hub (%s)...", STT_SESSION_MODEL_REPO_ID)
        path = hf_hub_download(
            repo_id=STT_SESSION_MODEL_REPO_ID,
            filename=STT_SESSION_MODEL_FILENAME,
            revision="main",
            local_dir=target_dir,
            local_dir_use_symlinks=False,
        )
        # hf_hub_download may return path to file inside local_dir
        if path and os.path.isfile(path):
            return path
    except Exception as e:
        logger.warning(f"Failed downloading session STT model via HF Hub: {e}")
        try:
            import urllib.request
            logger.info(f"Fallback: direct download from {STT_SESSION_MODEL_DOWNLOAD_URL}")
            urllib.request.urlretrieve(STT_SESSION_MODEL_DOWNLOAD_URL, model_file)
        except Exception as e2:
            logger.warning(f"Fallback download also failed: {e2}")
    return model_file if os.path.isfile(model_file) else None

def _ensure_whispercpp_live_model(download_if_missing: bool = False) -> Optional[str]:
    model_file = _get_whispercpp_live_model_file()
    if os.path.isfile(model_file):
        return model_file
    if not download_if_missing:
        return None
    try:
        from huggingface_hub import hf_hub_download
        target_dir = os.path.dirname(model_file)
        os.makedirs(target_dir, exist_ok=True)
        logger.info("Downloading live STT model via Hugging Face Hub (%s)...", STT_LIVE_MODEL_REPO_ID)
        path = hf_hub_download(
            repo_id=STT_LIVE_MODEL_REPO_ID,
            filename=STT_LIVE_MODEL_FILENAME,
            revision="main",
            local_dir=target_dir,
            local_dir_use_symlinks=False,
        )
        if path and os.path.isfile(path):
            return path
    except Exception as e:
        logger.warning(f"Failed downloading live STT model via HF Hub: {e}")
        try:
            import urllib.request
            logger.info(f"Fallback: direct download from {STT_LIVE_MODEL_DOWNLOAD_URL}")
            urllib.request.urlretrieve(STT_LIVE_MODEL_DOWNLOAD_URL, model_file)
        except Exception as e2:
            logger.warning(f"Fallback download also failed: {e2}")
    return model_file if os.path.isfile(model_file) else None


def warmup_whispercpp():
    """Warm up Whisper.cpp session model on startup."""
    try:
        import tempfile
        import numpy as np

        logger.info(f"Warming up Whisper.cpp session model ({STT_SESSION_MODEL_ID})...")

        model_file = _ensure_whispercpp_session_model(download_if_missing=False)
        if not model_file:
            logger.warning("Whisper.cpp session model missing; skipping warmup")
            WARMED_MODELS['whispercpp'] = None
            return

        _apply_whispercpp_backend_env(STT_BACKEND_TARGET)
        runtime, runtime_error, _cli_path = _resolve_session_stt_runtime()
        if runtime is None:
            raise RuntimeError(runtime_error or "stt_session_model_unavailable")

        # Create dummy audio data (1 second of silence at 16kHz).
        dummy_audio = np.zeros(16000, dtype=np.float32)

        if runtime == "pywhispercpp":
            logger.info("Loading Whisper.cpp (pywhispercpp) model with GPU fallback for warmup")
            model, backend_type = _load_whispercpp_model_with_gpu_fallback(model_file)
            logger.info(f"Warmup backend selected: {backend_type}")
            _ = model.transcribe(dummy_audio)
            WARMED_MODELS['whispercpp'] = model
            logger.info(f"Whisper.cpp session model warmed up successfully: {model_file}")
        else:
            text, mode = _transcribe_float32_pcm_with_whisper_cli(dummy_audio, model_file, STT_BACKEND_TARGET)
            logger.info(f"Whisper.cpp native CLI warmup completed: mode={mode}, text_chars={len(text)}")
            WARMED_MODELS['whispercpp'] = None

    except Exception as e:
        logger.warning(f"Failed to warm up Whisper.cpp: {e}")
        WARMED_MODELS['whispercpp'] = None

def warmup_vosk():
    """Deprecated: Vosk warmup disabled. See DEPRECATED_STT_ENGINES.md."""
    pass

# Initialize STT models on startup
@app.on_event("startup")
async def startup_event():
    """Check STT model availability on startup and warm up models.

    Architecture (2026-02):
    - Live dictation: Whisper.cpp chunked decoding (distil-small)
    - Session/audio attachments: Whisper.cpp Distil-medium
    - Sherpa/Vosk: deprecated, compat stubs only
    """
    logger.info("Checking STT model availability...")
    logger.info(f"Configured live dictation engine: {STT_LIVE_ENGINE}")
    logger.info(f"Configured startup STT warmup: {STT_WARMUP_ON_STARTUP}")

    # Check each model availability
    logger.info("Checking Whisper.cpp availability...")
    check_whispercpp_availability()

    # Legacy availability stubs (always report unavailable).
    check_vosk_availability()
    check_sherpa_live_availability()

    # Log results
    logger.info("STT models availability summary:")
    logger.info(f"  - Session STT (Whisper.cpp Distil-medium): {'[OK] Available' if STT_MODELS['whispercpp']['available'] else '[FAIL] Not available'}")
    if STT_MODELS['whispercpp']['available']:
        logger.info(f"  - Session model file: {STT_MODELS['whispercpp']['model_file']}")
        logger.info(f"  - Backend target hint: {STT_BACKEND_TARGET}")
        logger.info(f"  - STT runtime configured: {_normalize_stt_runtime(os.getenv('LOCALSCRIBE_STT_RUNTIME', STT_RUNTIME))}")
        logger.info(f"  - STT runtime selected: {STT_MODELS['whispercpp'].get('runtime')}")
        if STT_MODELS['whispercpp'].get('cli_path'):
            logger.info(f"  - Whisper CLI path: {STT_MODELS['whispercpp'].get('cli_path')}")
    logger.info(f"  - Active live engine: {STT_LIVE_ENGINE}")
    logger.info("  - Vosk: [DEPRECATED] disabled")
    logger.info("  - Sherpa: [DEPRECATED] disabled")
    logger.info("STT model initialization completed")
    
    if STT_WARMUP_ON_STARTUP:
        # Warm up models for faster first use
        logger.info("Starting STT model warmup (startup warmup enabled)...")

        # Warm up session STT model.
        if STT_MODELS['whispercpp']['available']:
            warmup_whispercpp()
            if WARMED_MODELS['whispercpp'] is not None:
                logger.info("[OK] Whisper.cpp session warmup successful - ready for session recordings")
            else:
                logger.warning("[FAIL] Whisper.cpp session warmup failed")

        logger.info("STT warmup completed (Sherpa/Vosk paths deprecated; skipped)")
    else:
        logger.info("STT startup warmup disabled; models will load on first use")

@app.get('/stt/probe')
async def probe_stt_models():
    """
    Probe available STT models and return their status.
    Returns availability and estimated RTF for each model.
    """
    # Re-check availability (in case models were added/removed)
    check_whispercpp_availability()
    check_vosk_availability()
    check_sherpa_live_availability()

    session_available = STT_MODELS['whispercpp']['available']
    session_rtf = STT_MODELS['whispercpp']['rtf'] if session_available else None
    
    live_available = STT_MODELS['whispercpp_live']['available']
    live_rtf = STT_MODELS['whispercpp_live']['rtf'] if live_available else None
    
    live_model_id = STT_MODELS['whispercpp_live']['model_id']
    live_model_file = STT_MODELS['whispercpp_live']['model_file']
    live_model_files = {"model_file": live_model_file} if live_available and isinstance(live_model_file, str) else {}
    
    runtime_capabilities = _stt_runtime_capabilities()
    return {
        "backend_target": STT_BACKEND_TARGET,
        "warmup_on_startup": STT_WARMUP_ON_STARTUP,
        "ggml_vk_disable": os.environ.get("GGML_VK_DISABLE"),
        "session_stt": session_available,
        "session_model_id": STT_MODELS['whispercpp']['model_id'],
        "session_model_file": STT_MODELS['whispercpp']['model_file'],
        "whispercpp_error": STT_MODELS['whispercpp'].get('error'),
        "stt_runtime_configured": _normalize_stt_runtime(os.getenv("LOCALSCRIBE_STT_RUNTIME", STT_RUNTIME)),
        "stt_runtime_selected": STT_MODELS['whispercpp'].get('runtime'),
        "stt_runtime_capabilities": runtime_capabilities,
        "whisper_cli_path": STT_MODELS['whispercpp'].get('cli_path'),
        "session_stt_rtf": session_rtf,
        "live_stt": live_available,
        "live_engine": STT_LIVE_ENGINE,
        "live_stt_rtf": live_rtf,
        "live_model_id": live_model_id,
        "live_model_files": live_model_files,
        "custom_models": _custom_stt_models_status(),
        "live_punctuation_available": False,
        "live_punctuation_model_id": None,
        "live_punctuation_model_files": {},
        # Compatibility keys for existing UI while migrating names.
        "faster_whisper": session_available,
        "whispercpp": session_available,
        "vosk": False,
        "sherpa": False,
        "sherpa_punctuation_available": False,
        "faster_whisper_rtf": session_rtf,
        "whispercpp_rtf": session_rtf,
        "vosk_rtf": None,
        "sherpa_rtf": None
    }


@app.get('/stt/progress/{request_id}')
async def get_stt_progress(request_id: str):
    _stt_progress_gc()
    entry = STT_PROGRESS.get(request_id)
    if not entry:
        # Avoid noisy frontend 404s during request bootstrap races.
        return {
            "request_id": request_id,
            "status": "processing",
            "status_text": "Queued...",
            "progress": 0.0,
            "estimated_time_remaining": None,
            "total_chunks": None,
            "completed_chunks": 0,
            "duration_sec": None,
            "runtime": None,
            "backend_mode": None,
            "engine": "whispercpp",
            "backend_target": STT_BACKEND_TARGET,
            "error": None,
            "updated_at": time.time(),
            "finished_at": None,
        }
    return {
        "request_id": request_id,
        "status": entry.get("status", "processing"),
        "status_text": entry.get("status_text", "Processing..."),
        "progress": entry.get("progress", 0.0),
        "estimated_time_remaining": entry.get("estimated_time_remaining"),
        "total_chunks": entry.get("total_chunks"),
        "completed_chunks": entry.get("completed_chunks"),
        "duration_sec": entry.get("duration_sec"),
        "runtime": entry.get("runtime"),
        "backend_mode": entry.get("backend_mode"),
        "engine": entry.get("engine"),
        "backend_target": entry.get("backend_target"),
        "error": entry.get("error"),
        "updated_at": entry.get("updated_at"),
        "finished_at": entry.get("finished_at"),
    }


@app.get('/stt/result/{request_id}')
async def get_stt_result(request_id: str):
    _stt_progress_gc()
    entry = STT_PROGRESS.get(request_id)
    if not entry:
        # Keep result polling non-fatal while progress entry is still initializing.
        return JSONResponse(status_code=202, content={"status": "pending", "detail": "stt_result_pending"})
    if entry.get("status") == "failed":
        raise HTTPException(status_code=409, detail=entry.get("error") or "stt_transcription_failed")
    result = entry.get("result")
    if not isinstance(result, dict):
        raise HTTPException(status_code=409, detail='stt_result_not_ready')
    return result


@app.post('/stt/backend-target')
async def set_stt_backend_target(payload: SttBackendTargetRequest):
    applied = _set_stt_backend_target(
        payload.target,
        reason="api",
        device=(payload.device or None),
    )
    return {
        "status": "success",
        "backend_target": applied["target"],
        "previous_backend_target": applied["previous"],
        "changed": applied["changed"],
        "device": applied["device"],
        "cleared_warmed_model": applied["cleared_warmed"],
        "env": applied["env"],
    }


@app.post('/stt/runtime')
async def set_stt_runtime(payload: SttRuntimeRequest):
    applied = _set_stt_runtime(payload.runtime, reason="api")
    requested_runtime = _normalize_stt_runtime(payload.runtime)
    runtime_capabilities = _stt_runtime_capabilities()
    requested_capability = runtime_capabilities.get(requested_runtime) if requested_runtime != "auto" else None
    return {
        "status": "success",
        "runtime": applied["runtime"],
        "requested_runtime": requested_runtime,
        "requested_runtime_available": (
            bool(requested_capability.get("available")) if isinstance(requested_capability, dict) else None
        ),
        "previous_runtime": applied["previous"],
        "changed": applied["changed"],
        "cleared_warmed_model": applied["cleared_warmed"],
        "selected_runtime": applied["selected_runtime"],
        "error": applied["error"],
        "runtime_capabilities": runtime_capabilities,
        "whisper_cli_path": applied["cli_path"],
    }

@app.post('/stt/custom-model/check')
async def check_custom_stt_model(payload: SttCustomModelCheckRequest):
    """Describe a dictation model file without using it, so the app can warn about memory first."""
    return _inspect_whisper_model_file(payload.path)


@app.post('/stt/custom-model')
async def set_custom_stt_model(payload: SttCustomModelRequest):
    """Use a dictation model already on this computer, or go back to the recommended one."""
    path = (payload.path or "").strip()
    chosen = _inspect_whisper_model_file(path)["path"] if path else None
    try:
        _set_custom_stt_model(payload.role, chosen)
    except OSError:
        raise HTTPException(status_code=500, detail="Your choice could not be saved. Check that this computer has free disk space.")
    return {"status": "success", "custom_models": _custom_stt_models_status()}


@app.post('/stt/warmup')
async def warmup_stt_models(payload: Optional[SttWarmupRequest] = None):
    """
    Warm up STT models to avoid cold start delays.
    Usually called on first dictation/audio use (or at startup if enabled).
    """
    try:
        include_session = True if payload is None else bool(payload.include_session)
        include_live = True if payload is None else bool(payload.include_live)
        logger.info(
            "Starting STT model warmup... include_session=%s include_live=%s",
            include_session,
            include_live
        )

        # Check availability first
        check_whispercpp_availability()
        check_vosk_availability()
        check_sherpa_live_availability()

        warmed_models = {}

        # Warm up Whisper.cpp when either session or live path requests it.
        warm_whispercpp = (include_session or include_live) and STT_MODELS['whispercpp']['available']
        if warm_whispercpp:
            warmup_whispercpp()
            warmed_models['whispercpp'] = WARMED_MODELS['whispercpp'] is not None
        else:
            warmed_models['whispercpp'] = False

        # Compatibility key used by some frontend paths.
        warmed_models['faster_whisper'] = warmed_models['whispercpp']

        # Legacy compatibility key only. Live dictation is Sherpa-only.
        warmed_models['vosk'] = False
        logger.info("Vosk warmup skipped (legacy live path disabled)")

        # Keep compatibility flag for old UI paths.
        warmed_models['sherpa'] = False
        
        logger.info("STT model warmup completed")
        logger.info(f"Warmup results: {warmed_models}")
        
        return {
            "status": "success",
            "warmed_models": warmed_models,
            "message": "STT models warmed up successfully"
        }
        
    except Exception as e:
        logger.error(f"STT warmup failed: {e}")
        return {
            "status": "error",
            "message": f"STT warmup failed: {str(e)}"
        }

@app.post('/stt/unload')
async def unload_stt_models():
    """
    Unload STT models to free memory.
    This should be called on app close or when user wants to free memory.
    """
    try:
        logger.info("Unloading STT models to free memory...")

        unloaded_models = {}

        # Unload Whisper.cpp session model if warmed
        if WARMED_MODELS['whispercpp'] is not None:
            WARMED_MODELS['whispercpp'] = None
            unloaded_models['whispercpp'] = True
        else:
            unloaded_models['whispercpp'] = False

        # Unload Whisper.cpp live model if warmed
        if WARMED_MODELS.get('whispercpp_live') is not None:
            WARMED_MODELS['whispercpp_live'] = None
            unloaded_models['whispercpp_live'] = True
        else:
            unloaded_models['whispercpp_live'] = False

        # Compatibility key used by some frontend paths.
        unloaded_models['faster_whisper'] = unloaded_models['whispercpp']

        # Unload Vosk if warmed
        if WARMED_MODELS['vosk'] is not None:
            WARMED_MODELS['vosk'] = None
            unloaded_models['vosk'] = True
        else:
            unloaded_models['vosk'] = False
        
        logger.info("STT models unloaded successfully", unloaded_models)
        
        return {
            "status": "success",
            "unloaded_models": unloaded_models,
            "message": "STT models unloaded successfully"
        }
        
    except Exception as e:
        logger.error(f"STT unload failed: {e}")
        return {
            "status": "error",
            "message": f"STT unload failed: {str(e)}"
        }

def _apply_confidence_substitution(segments: list[dict]) -> list[dict]:
    """
    Apply low-confidence substitution rules.
    Replace entire segment text with [unclear] if:
    - avg_logprob < -1.5 OR
    - (avg_logprob < -1.0 AND compression_ratio > 2.4)
    """
    processed_segments = []
    for segment in segments:
        # Check if segment has confidence metrics
        avg_logprob = getattr(segment, 'avg_logprob', None) if hasattr(segment, 'avg_logprob') else None
        compression_ratio = getattr(segment, 'compression_ratio', None) if hasattr(segment, 'compression_ratio') else None
        
        # Convert dict segments to have the same attributes
        if isinstance(segment, dict):
            avg_logprob = segment.get('avg_logprob')
            compression_ratio = segment.get('compression_ratio')
        
        # Apply substitution rules
        should_substitute = False
        if avg_logprob is not None:
            if avg_logprob < -1.5:
                should_substitute = True
            elif avg_logprob < -1.0 and compression_ratio is not None and compression_ratio > 2.4:
                should_substitute = True
        
        # Create processed segment
        if isinstance(segment, dict):
            processed_segment = segment.copy()
            if should_substitute:
                processed_segment['text'] = '[unclear]'
            processed_segments.append(processed_segment)
        else:
            # Handle object segments
            processed_segment = {
                'start': getattr(segment, 'start', 0.0),
                'end': getattr(segment, 'end', 0.0),
                'text': '[unclear]' if should_substitute else getattr(segment, 'text', '')
            }
            processed_segments.append(processed_segment)
    
    return processed_segments

def _apply_pause_formatting(segments: list[dict]) -> str:
    """
    Apply pause-based formatting rules:
    - <1s gap: concatenate normally (just add a space)
    - 1–2s gap: insert an inline em dash (—) between segments
    - 2–3s gap: insert a single line break (\n)
    - ≥3s gap: insert a new paragraph (\n\n)
    """
    if not segments:
        return ""
    
    formatted_parts = []
    
    for i, segment in enumerate(segments):
        text = segment.get('text', '') if isinstance(segment, dict) else getattr(segment, 'text', '')
        if not text.strip():
            continue
            
        formatted_parts.append(text.strip())
        
        # Check gap to next segment
        if i < len(segments) - 1:
            current_end = segment.get('end', 0.0) if isinstance(segment, dict) else getattr(segment, 'end', 0.0)
            next_start = segments[i + 1].get('start', 0.0) if isinstance(segments[i + 1], dict) else getattr(segments[i + 1], 'start', 0.0)
            gap = next_start - current_end
            
            if gap < 1.0:
                # <1s gap: concatenate normally (just add a space)
                formatted_parts.append(' ')
            elif gap < 2.0:
                # 1–2s gap: insert an inline em dash (—) between segments
                formatted_parts.append(' — ')
            elif gap < 3.0:
                # 2–3s gap: insert a single line break (\n)
                formatted_parts.append('\n')
            else:
                # ≥3s gap: insert a new paragraph (\n\n)
                formatted_parts.append('\n\n')
    
    return ''.join(formatted_parts).strip()

@app.post('/stt/stream')
async def stream_audio_transcription(request: Request):
    """
    HTTP endpoint for processing audio attachments and session recordings.
    
    ARCHITECTURE NOTE:
    - Primary Engine: Whisper.cpp Distil-medium
    - Use Cases: Audio file uploads, session recording post-processing
    
    For real-time live dictation, use the WebSocket endpoint /stt/live
    which is dedicated to Vosk streaming for low-latency performance.
    
    
    Attachment-oriented transcription endpoint.
    - Accepts multipart/form-data with a single 'file' field containing audio
      (wav, mp3, m4a/mp4, webm, ogg/opus). Also accepts JSON { audio_data: base64 } as fallback.
    - Decodes to 16 kHz mono float32 using ffmpeg (required) or pydub if available.
    - Runs Whisper.cpp Distil-medium and returns
      { text, segments, isFinal: true } with final text normalization.
    - Guardrails: reject >100 MB payloads or >3 hours duration (after resample).
    """
    import base64 as _b64
    import numpy as _np
    import tempfile as _tempfile
    import subprocess as _sp
    import sys as _sys
    import io as _io
    import json as _json
    import time as _time

    SUPPORTED_EXTS = {'.wav', '.mp3', '.m4a', '.mp4', '.webm', '.ogg', '.opus', '.flac'}
    SUPPORTED_MIMES = {
        'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/webm', 'audio/ogg', 'audio/opus',
        'video/mp4', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/flac', 'audio/x-flac'
    }

    def _normalize_text_final_stream(text: str) -> str:
        try:
            import re as _re
            # Don't use ' '.join(text.split()) as it strips line breaks!
            # Just normalize spaces within lines, not between lines
            t = _re.sub(r'[ \t]+', ' ', text)  # Normalize spaces within lines
            t = _re.sub(r'([.,!?])\1+', r'\1', t)
            # Don't normalize em dashes (—) as they're used for pause formatting
            # Only normalize regular hyphens and en dashes
            t = _re.sub(r'\s*[-–]{1,3}\s*', r' - ', t)
            t = _re.sub(r'\s+([.,!?])', r'\1', t)
            t = _re.sub(r'([.!?,])(\S)', r'\1 \2', t)
            t = _re.sub(r'([a-z])([A-Z])', r'\1 \2', t)
            return t.strip()
        except Exception:
            return text

    def _coerce_transcription_text(result) -> str:
        """Convert whisper.cpp return values into plain text safely."""
        def _item_text(item) -> str:
            if item is None:
                return ''
            if isinstance(item, str):
                return item
            if isinstance(item, bytes):
                try:
                    return item.decode('utf-8', errors='ignore')
                except Exception:
                    return str(item)
            if isinstance(item, dict):
                text_value = item.get('text')
                return '' if text_value is None else str(text_value)
            # pywhispercpp segment-like objects often expose .text
            text_attr = getattr(item, 'text', None)
            if text_attr is not None:
                return str(text_attr)
            return ''

        if result is None:
            return ''
        if isinstance(result, str):
            return result
        if isinstance(result, bytes):
            try:
                return result.decode('utf-8', errors='ignore')
            except Exception:
                return str(result)
        if isinstance(result, dict):
            text_value = result.get('text')
            return '' if text_value is None else str(text_value)
        if isinstance(result, (list, tuple)):
            parts: list[str] = []
            for item in result:
                text_part = _item_text(item)
                if text_part:
                    parts.append(text_part)
            return ' '.join(p for p in parts if p).strip()
        # Some wrappers return an object containing .text or .segments
        direct_text = getattr(result, 'text', None)
        if direct_text is not None:
            return str(direct_text)
        segments = getattr(result, 'segments', None)
        if isinstance(segments, (list, tuple)):
            parts = [p for p in (_item_text(seg) for seg in segments) if p]
            if parts:
                return ' '.join(parts).strip()
        # Generic iterable fallback (for generators/custom sequence wrappers)
        try:
            iterator = iter(result)
            parts = [p for p in (_item_text(item) for item in iterator) if p]
            if parts:
                return ' '.join(parts).strip()
        except Exception:
            pass
        return str(result)

    def _coerce_transcription_segments(result, fallback_duration: float) -> list[dict]:
        """Convert whisper.cpp segment-like results to JSON-safe segment dicts."""
        if result is None:
            return []

        items = result if isinstance(result, (list, tuple)) else [result]
        out: list[dict] = []

        for item in items:
            if item is None:
                continue
            text = ''
            start = 0.0
            end = float(fallback_duration)

            if isinstance(item, str):
                text = item
            elif isinstance(item, bytes):
                try:
                    text = item.decode('utf-8', errors='ignore')
                except Exception:
                    text = str(item)
            elif isinstance(item, dict):
                text = str(item.get('text') or '')
                start = float(item.get('start', 0.0) or 0.0)
                end = float(item.get('end', fallback_duration) or fallback_duration)
            else:
                # pywhispercpp Segment has t0/t1 in 10ms units.
                t0 = getattr(item, 't0', None)
                t1 = getattr(item, 't1', None)
                text_attr = getattr(item, 'text', None)
                if text_attr is not None:
                    text = str(text_attr)
                if t0 is not None:
                    start = float(t0) / 100.0
                if t1 is not None:
                    end = float(t1) / 100.0

            text = text.strip()
            if not text:
                continue
            if end < start:
                end = start
            out.append({
                'start': float(start),
                'end': float(end),
                'text': text,
            })

        return out

    def _merge_chunk_text(existing: str, incoming: str, max_overlap_words: int = 30) -> str:
        """Merge chunk text by removing repeated boundary phrases.

        Uses normalized token comparison so overlap still matches when punctuation/case differs.
        """
        merged, _overlap = _merge_chunk_text_with_overlap(existing, incoming, max_overlap_words=max_overlap_words)
        return merged

    def _merge_chunk_text_with_overlap(existing: str, incoming: str, max_overlap_words: int = 30) -> tuple[str, int]:
        """Merge chunk text and return (merged_text, overlap_words)."""
        import re as _re

        left = (existing or '').strip()
        right = (incoming or '').strip()
        if not left:
            return right, 0
        if not right:
            return left, 0

        left_words = left.split()
        right_words = right.split()
        if not left_words or not right_words:
            return f"{left} {right}".strip(), 0

        def _norm(word: str) -> str:
            return _re.sub(r"[^a-z0-9]+", "", (word or "").lower())

        left_norm = [_norm(w) for w in left_words]
        right_norm = [_norm(w) for w in right_words]
        max_n = min(max_overlap_words, len(left_words), len(right_words))
        overlap = 0
        for n in range(max_n, 2, -1):
            if left_norm[-n:] == right_norm[:n]:
                overlap = n
                break
        # Secondary seam pass: allow 2-word overlap for short repeated boundaries.
        if overlap == 0:
            for n in range(min(8, max_n), 1, -1):
                if left_norm[-n:] == right_norm[:n]:
                    overlap = n
                    break
        if overlap > 0:
            merged_words = left_words + right_words[overlap:]
            return ' '.join(merged_words).strip(), int(overlap)
        return f"{left} {right}".strip(), 0

    def _dedupe_immediate_phrase_repeats(text: str, max_phrase_words: int = 8) -> str:
        """Remove immediate duplicated short phrases in a chunk string.

        Example: "in minutes. in minutes" -> "in minutes."
        """
        import re as _re

        words = (text or "").split()
        if len(words) < 4:
            return (text or "").strip()

        def _norm(word: str) -> str:
            return _re.sub(r"[^a-z0-9]+", "", (word or "").lower())

        out: list[str] = []
        i = 0
        total = len(words)
        while i < total:
            # Single-word stutter cleanup: collapse only when repeated 3+ times.
            cur_norm = _norm(words[i])
            if cur_norm:
                run_len = 1
                while (i + run_len) < total and _norm(words[i + run_len]) == cur_norm:
                    run_len += 1
                if run_len >= 3:
                    out.append(words[i])
                    i += run_len
                    continue

            max_n = min(max_phrase_words, (total - i) // 2)
            removed = False
            for n in range(max_n, 1, -1):
                left_n = [_norm(w) for w in words[i:i + n]]
                right_n = [_norm(w) for w in words[i + n:i + (2 * n)]]
                if left_n and left_n == right_n:
                    out.extend(words[i:i + n])
                    i += 2 * n
                    removed = True
                    break
            if removed:
                continue
            out.append(words[i])
            i += 1
        return " ".join(out).strip()

    def _dedupe_adjacent_sentence_repeats(text: str) -> str:
        """Remove adjacent repeated/overlapping sentences from seam artifacts.

        Keeps the longer sentence when one is a prefix of the next:
        "in the loop ... final. in the loop ... final ruling." -> keep latter.
        """
        import re as _re

        raw = (text or "").strip()
        if not raw:
            return raw

        parts = _re.findall(r"[^.!?]+[.!?]?", raw)
        if not parts:
            return raw

        def _norm(s: str) -> str:
            return _re.sub(r"\s+", " ", _re.sub(r"[^a-z0-9 ]+", " ", (s or "").lower())).strip()

        def _wc(s: str) -> int:
            return len((s or "").split())

        kept: list[str] = []
        kept_norm: list[str] = []
        for part in parts:
            cur = (part or "").strip()
            if not cur:
                continue
            cur_n = _norm(cur)
            if not cur_n:
                continue
            if not kept:
                kept.append(cur)
                kept_norm.append(cur_n)
                continue

            prev_n = kept_norm[-1]

            # Exact adjacent duplicate sentence.
            if cur_n == prev_n and _wc(cur_n) >= 3:
                continue

            # Current is expanded version of previous (prefer current).
            if cur_n.startswith(prev_n) and _wc(prev_n) >= 4 and len(cur_n) > len(prev_n):
                kept[-1] = cur
                kept_norm[-1] = cur_n
                continue

            # Current is truncated duplicate of previous.
            if prev_n.startswith(cur_n) and _wc(cur_n) >= 4:
                continue

            kept.append(cur)
            kept_norm.append(cur_n)

        merged = " ".join(kept)
        merged = _re.sub(r"\s+([.,!?])", r"\1", merged)
        merged = _re.sub(r"\s+", " ", merged).strip()
        return merged

    def _chunk_quality_metrics(text: str) -> dict[str, float]:
        import re as _re
        words = _re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?", (text or '').strip())
        if not words:
            return {
                'word_count': 0.0,
                'single_letter_ratio': 1.0,
                'repeat_ratio': 0.0,
                'unique_ratio': 0.0,
                'penalty': 10.0,
            }
        total = float(len(words))
        lowered = [w.lower() for w in words]
        single_letter = sum(1 for w in words if len(w) == 1)
        repeated_adjacent = sum(1 for i in range(1, len(lowered)) if lowered[i] == lowered[i - 1])
        unique_ratio = len(set(lowered)) / total
        single_ratio = single_letter / total
        repeat_ratio = repeated_adjacent / max(1.0, total - 1.0)
        penalty = (single_ratio * 3.0) + (repeat_ratio * 2.0) + max(0.0, 0.35 - unique_ratio)
        return {
            'word_count': total,
            'single_letter_ratio': single_ratio,
            'repeat_ratio': repeat_ratio,
            'unique_ratio': unique_ratio,
            'penalty': penalty,
        }

    def _is_low_quality_chunk(text: str) -> bool:
        m = _chunk_quality_metrics(text)
        if m['word_count'] < 20:
            return False
        return bool(
            m['single_letter_ratio'] > 0.24
            or m['repeat_ratio'] > 0.16
            or m['unique_ratio'] < 0.32
            or m['penalty'] > 1.0
        )

    async def _decode_to_float32(audio_bytes: bytes) -> _np.ndarray:
        """Decode audio to mono 16kHz float32 PCM. Try ffmpeg first, fallback to pydub, then WAV-only."""
        ffmpeg_timeout_seconds = max(10.0, float(os.getenv("LOCALSCRIBE_STT_FFMPEG_DECODE_TIMEOUT_SECONDS", "35")))
        decode_total_timeout_seconds = max(
            ffmpeg_timeout_seconds,
            float(os.getenv("LOCALSCRIBE_STT_DECODE_TOTAL_TIMEOUT_SECONDS", "60")),
        )
        enable_pydub_fallback = str(os.getenv("LOCALSCRIBE_STT_ENABLE_PYDUB_FALLBACK", "0")).lower() in ("1", "true", "yes", "on")

        def _decode_sync() -> _np.ndarray:
            # Try ffmpeg first, with several fallbacks to handle edge-case MP3s.
            try:
                import os
                env = _build_ffmpeg_env()

                ffmpeg_errors: list[str] = []

                def _decode_with_ffmpeg_input(input_args: list[str], input_bytes: Optional[bytes] = None) -> Optional[_np.ndarray]:
                    cmd = [
                        'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error',
                        *input_args,
                        '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'
                    ]
                    proc = _sp.Popen(
                        cmd,
                        stdin=_sp.PIPE if input_bytes is not None else None,
                        stdout=_sp.PIPE,
                        stderr=_sp.PIPE,
                        env=env,
                        **_windows_hidden_process_kwargs(),
                    )
                    try:
                        out, err = proc.communicate(input=input_bytes, timeout=ffmpeg_timeout_seconds)
                    except _sp.TimeoutExpired:
                        try:
                            proc.kill()
                        except Exception:
                            pass
                        try:
                            _out_k, _err_k = proc.communicate(timeout=2)
                        except Exception:
                            _err_k = b''
                        err_text = (_err_k.decode(errors='ignore') if _err_k else '').strip()
                        ffmpeg_errors.append(f"timeout>{ffmpeg_timeout_seconds}s input={input_args}: {err_text[:180]}")
                        return None
                    err_text = (err.decode(errors='ignore') if err else '').strip()
                    if proc.returncode != 0:
                        ffmpeg_errors.append(f"rc={proc.returncode} input={input_args}: {err_text[:180]}")
                        return None
                    if not out:
                        ffmpeg_errors.append(f"empty_output input={input_args}")
                        return None
                    try:
                        return _np.frombuffer(out, dtype=_np.float32)
                    except ValueError as ve:
                        ffmpeg_errors.append(f"frombuffer_value_error input={input_args}: {ve}")
                        return None

                # 1) stdin input
                decoded = _decode_with_ffmpeg_input(['-i', 'pipe:0'], input_bytes=audio_bytes)
                if decoded is not None:
                    return decoded

                # 2) temp-file input fallback
                with _tempfile.NamedTemporaryFile(suffix='.input', delete=False) as _tmp_in:
                    _tmp_in.write(audio_bytes)
                    tmp_in_path = _tmp_in.name
                try:
                    decoded = _decode_with_ffmpeg_input(['-i', tmp_in_path], input_bytes=None)
                    if decoded is not None:
                        return decoded
                finally:
                    try:
                        if os.path.exists(tmp_in_path):
                            os.unlink(tmp_in_path)
                    except Exception:
                        pass

                if ffmpeg_errors:
                    logger.warning("FFmpeg decode attempts failed: %s", " | ".join(ffmpeg_errors[:4]))
            except FileNotFoundError:
                pass  # ffmpeg not available, try other methods

            # Optional pydub fallback. Disabled by default because some environments
            # can hang in AudioSegment.from_file for malformed media.
            if enable_pydub_fallback:
                try:
                    from pydub import AudioSegment
                    import shutil

                    # Point pydub at the bundled/discovered ffmpeg binary directly
                    # instead of mutating os.environ (avoids race conditions in async server).
                    _ffenv = _build_ffmpeg_env()
                    _ffmpeg_bin = shutil.which("ffmpeg", path=_ffenv.get('PATH', ''))
                    if _ffmpeg_bin:
                        AudioSegment.converter = _ffmpeg_bin
                        _ffprobe_bin = shutil.which("ffprobe", path=_ffenv.get('PATH', ''))
                        if _ffprobe_bin:
                            AudioSegment.ffprobe = _ffprobe_bin
                        audio = AudioSegment.from_file(_io.BytesIO(audio_bytes))
                        audio = audio.set_channels(1).set_frame_rate(16000)
                        # Convert to float32 numpy array
                        samples = _np.array(audio.get_array_of_samples(), dtype=_np.float32)
                        if audio.channels == 2:
                            samples = samples.reshape((-1, 2)).mean(axis=1)  # Convert stereo to mono
                        return samples / 32768.0  # Normalize to [-1, 1]
                except ImportError:
                    pass  # pydub not available

            # Fallback: try to read as WAV directly
            try:
                import wave
                with _io.BytesIO(audio_bytes) as wav_io:
                    with wave.open(wav_io, 'rb') as wav_file:
                        if wav_file.getnchannels() != 1:
                            raise HTTPException(status_code=400, detail='wav_must_be_mono')
                        if wav_file.getframerate() != 16000:
                            raise HTTPException(status_code=400, detail='wav_must_be_16khz')
                        if wav_file.getsampwidth() != 2:
                            raise HTTPException(status_code=400, detail='wav_must_be_16bit')

                        frames = wav_file.readframes(wav_file.getnframes())
                        samples = _np.frombuffer(frames, dtype=_np.int16)
                        return samples.astype(_np.float32) / 32768.0
            except Exception:
                pass

            # If all else fails, require ffmpeg
            raise HTTPException(status_code=500, detail='audio_decode_failed_need_ffmpeg')

        try:
            return await asyncio.wait_for(asyncio.to_thread(_decode_sync), timeout=decode_total_timeout_seconds)
        except asyncio.TimeoutError:
            raise HTTPException(status_code=504, detail='audio_decode_timeout')

    async def _probe_audio_duration_seconds(audio_bytes: bytes) -> Optional[float]:
        ffprobe_timeout_seconds = max(8.0, float(os.getenv("LOCALSCRIBE_STT_FFPROBE_TIMEOUT_SECONDS", "20")))

        def _probe_sync() -> Optional[float]:
            try:
                import wave
                with _io.BytesIO(audio_bytes) as wav_io:
                    with wave.open(wav_io, 'rb') as wav_file:
                        frame_rate = float(wav_file.getframerate() or 0.0)
                        if frame_rate > 0:
                            return float(wav_file.getnframes()) / frame_rate
            except Exception:
                pass

            try:
                env = _build_ffmpeg_env()
                cmd = [
                    'ffprobe', '-v', 'error',
                    '-show_entries', 'format=duration',
                    '-of', 'default=noprint_wrappers=1:nokey=1',
                    'pipe:0',
                ]
                proc = _sp.run(
                    cmd,
                    input=audio_bytes,
                    stdout=_sp.PIPE,
                    stderr=_sp.PIPE,
                    env=env,
                    timeout=ffprobe_timeout_seconds,
                    **_windows_hidden_process_kwargs(),
                )
                if proc.returncode != 0:
                    return None
                text = (proc.stdout.decode(errors='ignore') if proc.stdout else '').strip()
                value = float(text) if text else 0.0
                return value if value > 0 else None
            except Exception:
                return None

        return await asyncio.to_thread(_probe_sync)

    async def _iter_stream_decoded_chunks(
        audio_bytes: bytes,
        chunk_samples: int,
        overlap_samples: int,
    ):
        env = _build_ffmpeg_env()
        proc = await asyncio.create_subprocess_exec(
            'ffmpeg',
            '-hide_banner', '-loglevel', 'error',
            '-i', 'pipe:0',
            '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1',
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=env,
            creationflags=_windows_hidden_process_kwargs().get("creationflags", 0),
        )
        if proc.stdin is None or proc.stdout is None or proc.stderr is None:
            raise RuntimeError('audio_decode_stream_pipe_unavailable')

        chunk_bytes = max(1, int(chunk_samples)) * 4
        overlap_bytes = max(0, int(overlap_samples)) * 4
        step_bytes = max(4, chunk_bytes - overlap_bytes)
        buffer = bytearray()
        chunk_index = 0
        start_sample = 0

        async def _feed_input() -> None:
            view = memoryview(audio_bytes)
            try:
                for offset in range(0, len(view), 1024 * 1024):
                    proc.stdin.write(view[offset:offset + (1024 * 1024)])
                    await proc.stdin.drain()
            finally:
                try:
                    proc.stdin.close()
                    await proc.stdin.wait_closed()
                except Exception:
                    pass

        feed_task = asyncio.create_task(_feed_input())
        stderr_text = ''
        try:
            while True:
                block = await proc.stdout.read(64 * 1024)
                if not block:
                    break
                buffer.extend(block)
                while len(buffer) >= chunk_bytes:
                    chunk_pcm = _np.frombuffer(buffer[:chunk_bytes], dtype=_np.float32).copy()
                    yield chunk_index, start_sample, chunk_pcm
                    chunk_index += 1
                    start_sample += step_bytes // 4
                    del buffer[:step_bytes]

            trimmed = len(buffer) - (len(buffer) % 4)
            if trimmed > 0 and (chunk_index == 0 or trimmed > overlap_bytes):
                chunk_pcm = _np.frombuffer(buffer[:trimmed], dtype=_np.float32).copy()
                if chunk_pcm.size > 0:
                    yield chunk_index, start_sample, chunk_pcm

            stderr_bytes = await proc.stderr.read()
            stderr_text = (stderr_bytes.decode(errors='ignore') if stderr_bytes else '').strip()
            await feed_task
            returncode = await proc.wait()
            if returncode != 0:
                if len(stderr_text) > 240:
                    stderr_text = stderr_text[:240]
                raise RuntimeError(f'audio_decode_stream_failed: {stderr_text or returncode}')
        finally:
            if not feed_task.done():
                feed_task.cancel()
                try:
                    await feed_task
                except BaseException:
                    pass
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
                except Exception:
                    pass
                try:
                    await proc.wait()
                except Exception:
                    pass

    def _ext_from_name(name: str) -> str:
        import os as _os
        return ('.' + name.lower().split('.')[-1]) if ('.' in name) else ''

    try:
        # Allow both multipart and JSON
        content_type = request.headers.get('content-type', '')
        raw_bytes: Optional[bytes] = None
        filename: str = ''
        mime: str = ''
        attachment_id_for_store: Optional[str] = None
        request_id = (request.headers.get('x-stt-request-id', '') or '').strip()
        engine = 'auto'
        prefer_speed = False

        # Register request progress as early as possible when client supplied request id.
        # This avoids initial /stt/progress 404 races while multipart form parsing begins.
        if request_id:
            _stt_progress_upsert(
                request_id,
                status='processing',
                status_text='Request accepted...',
                progress=0.5,
                estimated_time_remaining=None,
                total_chunks=None,
                completed_chunks=0,
                duration_sec=None,
                engine='whispercpp',
                backend_target=STT_BACKEND_TARGET,
                error=None,
                finished_at=None,
            )

        if 'multipart/form-data' in content_type:
            form = await request.form()
            upload = form.get('file')
            if upload is None:
                raise HTTPException(status_code=400, detail='No file provided')
            if hasattr(upload, 'read'):
                raw_bytes = await upload.read()
                filename = getattr(upload, 'filename', '') or ''
                mime = getattr(upload, 'content_type', '') or ''
            else:
                raise HTTPException(status_code=400, detail='Invalid file field')
            form_request_id = form.get('request_id')
            if isinstance(form_request_id, str) and form_request_id.strip():
                request_id = form_request_id.strip()
            form_attachment_id = form.get('attachment_id')
            if isinstance(form_attachment_id, str) and form_attachment_id.strip():
                attachment_id_for_store = form_attachment_id.strip()
            engine = form.get('engine', 'auto')
            prefer_speed = form.get('prefer_speed', 'false') in ('true', '1', True)
        else:
            # JSON fallback: { audio_data: base64, engine?, prefer_speed? }
            try:
                data = await request.json()
            except Exception:
                data = {}
            b64 = data.get('audio_data')
            if not b64:
                raise HTTPException(status_code=400, detail='No audio provided')
            try:
                raw_bytes = _b64.b64decode(b64)
            except Exception:
                raise HTTPException(status_code=400, detail='Invalid base64 audio')
            filename = data.get('filename') or ''
            mime = data.get('mime') or ''
            json_request_id = data.get('request_id')
            if isinstance(json_request_id, str) and json_request_id.strip():
                request_id = json_request_id.strip()
            engine = data.get('engine', 'auto')
            prefer_speed = bool(data.get('prefer_speed', False))

        if not request_id:
            request_id = str(uuid.uuid4())

        # Queue/semaphore guard disabled due cross-loop instability on some macOS runtimes.
        # Keep processing single request path and rely on downstream timeouts/limits.

        _stt_progress_upsert(
            request_id,
            status='processing',
            status_text='Loading audio...',
            progress=1.0,
            estimated_time_remaining=None,
            total_chunks=None,
            completed_chunks=0,
            duration_sec=None,
            engine='whispercpp',
            backend_target=STT_BACKEND_TARGET,
            error=None,
            finished_at=None,
        )

        # Guardrail: size
        if raw_bytes is None:
            raise HTTPException(status_code=400, detail='Empty audio payload')
        if len(raw_bytes) > 100 * 1024 * 1024:
            raise HTTPException(status_code=413, detail='File too large (max 100 MB)')

        # Guardrail: type
        ext = _ext_from_name(filename)
        if not (ext in SUPPORTED_EXTS or mime in SUPPORTED_MIMES):
            raise HTTPException(status_code=415, detail='Audio format not supported — please upload WAV/MP3/M4A/WEBM/OGG')

        streaming_decode_enabled = str(os.getenv("LOCALSCRIBE_STT_STREAMING_DECODE", "1")).lower() in ("1", "true", "yes", "on")
        probed_duration_sec: Optional[float] = None
        if streaming_decode_enabled:
            _stt_progress_upsert(
                request_id,
                status='processing',
                status_text='Inspecting audio...',
                progress=4.0,
                estimated_time_remaining=None,
            )
            probed_duration_sec = await _probe_audio_duration_seconds(raw_bytes)
            if probed_duration_sec is None:
                logger.warning("stt_stream_probe_failed request_id=%s falling back to legacy decode path", request_id)
        duration_sec: Optional[float] = float(probed_duration_sec) if probed_duration_sec and probed_duration_sec > 0 else None

        # Session STT is Whisper.cpp Distil-medium only.
        selected_engine = select_stt_engine(engine, prefer_speed)
        if selected_engine != 'whispercpp':
            detail = STT_MODELS['whispercpp'].get('error') or 'stt_session_model_unavailable'
            raise HTTPException(status_code=503, detail=str(detail))

        _stt_progress_upsert(
            request_id,
            status='processing',
            status_text='Preparing transcription...',
            progress=8.0,
            estimated_time_remaining=None,
            total_chunks=None,
            completed_chunks=0,
            duration_sec=float(duration_sec) if duration_sec is not None else None,
            engine='whispercpp',
            backend_target=STT_BACKEND_TARGET,
            error=None,
            finished_at=None,
        )

        env_debug_enabled = str(os.environ.get("LOCALSCRIBE_STT_DEBUG", "0")).lower() in ("1", "true", "yes", "on")
        request_debug_enabled = str(request.headers.get("x-stt-debug", "0")).lower() in ("1", "true", "yes", "on")
        debug_enabled = bool(env_debug_enabled or request_debug_enabled)
        request_started_at = _time.perf_counter()
        debug_metrics: dict[str, object] = {
            'enabled': debug_enabled,
            'requested_via_header': request_debug_enabled,
            'enabled_via_env': env_debug_enabled,
            'mode': 'single',
            'duration_sec': float(duration_sec or 0.0),
            'chunk_seconds': None,
            'overlap_seconds': None,
            'chunk_count': 1,
            'chunks': [],
            'segments_emitted': 0,
            'segments_dropped_overlap': 0,
            'text_chars': 0,
            'coverage_start_sec': 0.0,
            'coverage_end_sec': 0.0,
            'coverage_ratio': 0.0,
            'elapsed_sec': 0.0,
        }

        text_out = ''
        segments_out: list[dict] = []
        last_cli_mode: Optional[str] = None
        runtime_mode_for_progress: str = "unknown"
        backend_mode_for_progress: str = "unknown"
        try:
            _stt_progress_upsert(
                request_id,
                status='processing',
                status_text='Loading STT model...',
                progress=12.0,
                estimated_time_remaining=None,
            )
            await asyncio.sleep(0)
            model_file = _ensure_whispercpp_session_model(download_if_missing=False)
            if not model_file:
                raise HTTPException(status_code=503, detail='stt_session_model_missing')

            runtime, runtime_error, _cli_path = _resolve_session_stt_runtime()
            if runtime is None:
                raise HTTPException(status_code=503, detail=str(runtime_error or "stt_session_model_unavailable"))
            runtime_mode_for_progress = str(runtime)

            float32_pcm: Optional[_np.ndarray] = None
            use_streaming_decode = bool(streaming_decode_enabled and probed_duration_sec and probed_duration_sec > 0)
            if use_streaming_decode:
                duration_sec = float(probed_duration_sec or 0.0)
            else:
                _stt_progress_upsert(
                    request_id,
                    status='processing',
                    status_text='Decoding audio...',
                    progress=4.0,
                    estimated_time_remaining=None,
                )
                decode_started_at = _time.perf_counter()
                decode_task = asyncio.create_task(_decode_to_float32(raw_bytes))
                try:
                    while not decode_task.done():
                        await asyncio.sleep(2.5)
                        if decode_task.done():
                            break
                        elapsed_decode = max(0, int(_time.perf_counter() - decode_started_at))
                        _stt_progress_upsert(
                            request_id,
                            status='processing',
                            status_text=f'Decoding audio... ({elapsed_decode}s)',
                            progress=4.0,
                            estimated_time_remaining=None,
                        )
                finally:
                    if not decode_task.done():
                        decode_task.cancel()
                float32_pcm = await decode_task
                raw_bytes = None
                duration_sec = float(float32_pcm.size / 16000.0)

            # Guardrail: length (allow up to 3 hours for long-form transcription)
            if duration_sec > 3 * 60 * 60:  # 3 hours
                raise HTTPException(status_code=413, detail='Audio too long (max 3 hours)')
            debug_metrics['duration_sec'] = float(duration_sec)

            _stt_progress_upsert(
                request_id,
                status='processing',
                status_text='Initializing transcription runtime...',
                progress=16.0,
                estimated_time_remaining=None,
                runtime=runtime_mode_for_progress,
                backend_mode=backend_mode_for_progress,
            )
            await asyncio.sleep(0)

            debug_metrics['runtime'] = runtime
            backend_type = "unknown"
            if runtime == "pywhispercpp":
                wc = WARMED_MODELS.get('whispercpp')
                if wc is None:
                    # Use GPU fallback loading for maximum compatibility
                    logger.info("[STT_DEBUG] Loading Whisper.cpp (pywhispercpp) model with GPU fallback...")
                    wc, backend_type = await asyncio.to_thread(_load_whispercpp_model_with_gpu_fallback, model_file)
                    logger.info(f"[STT_DEBUG] Model loaded with backend: {backend_type}")
                    WARMED_MODELS['whispercpp'] = wc
                else:
                    logger.info("[STT_DEBUG] Using warmed Whisper.cpp model")
                    backend_type = "cached"
                backend_mode_for_progress = str(backend_type or "unknown")
                _stt_progress_upsert(
                    request_id,
                    status='processing',
                    status_text='Transcription runtime ready',
                    progress=18.0,
                    estimated_time_remaining=None,
                    runtime=runtime_mode_for_progress,
                    backend_mode=backend_mode_for_progress,
                )

                def _transcribe_pcm(pcm):
                    speech, to_original = _shorten_long_pauses(pcm)
                    if not speech.size:
                        return []
                    out = []
                    for seg in wc.transcribe(speech):  # t0/t1 are in 10 ms units
                        text = _drop_non_speech_text(getattr(seg, 'text', seg))
                        if text:
                            out.append({'start': to_original(float(getattr(seg, 't0', 0) or 0) / 100.0),
                                        'end': to_original(float(getattr(seg, 't1', 0) or 0) / 100.0), 'text': text})
                    return out
            else:
                logger.info("[STT_DEBUG] Using Whisper.cpp native CLI runtime")
                _stt_progress_upsert(
                    request_id,
                    status='processing',
                    status_text='Transcription runtime ready',
                    progress=18.0,
                    estimated_time_remaining=None,
                    runtime=runtime_mode_for_progress,
                    backend_mode=backend_mode_for_progress,
                )

                def _transcribe_pcm(pcm):
                    nonlocal last_cli_mode
                    speech, _to_original = _shorten_long_pauses(pcm)
                    if not speech.size:
                        return ""
                    text, mode = _transcribe_float32_pcm_with_whisper_cli(speech, model_file, STT_BACKEND_TARGET)
                    last_cli_mode = mode
                    return _drop_non_speech_text(text, pcm)  # judged on the recording, not the raised copy

            async def _transcribe_pcm_async(pcm):
                # Always run decode/transcribe work off the main event loop so
                # /stt/progress remains responsive during long jobs on slower hosts.
                return await asyncio.to_thread(_transcribe_pcm, pcm)

            chunk_progress_start = 20.0
            chunk_progress_end = 96.0

            def _chunk_phase_progress(done_chunks: float, total_chunks: int) -> float:
                if total_chunks <= 0:
                    return chunk_progress_start
                clamped = max(0.0, min(float(total_chunks), float(done_chunks)))
                ratio = clamped / float(total_chunks)
                return min(chunk_progress_end, chunk_progress_start + (ratio * (chunk_progress_end - chunk_progress_start)))

            # Transcribe long audio in chunks to avoid early-stop behavior on some files/backends.
            samples_per_second = 16000
            chunk_seconds = int(STT_CLI_CHUNK_SECONDS) if runtime == "whisper_cli" else 30
            if chunk_seconds < 10:
                chunk_seconds = 10
            chunk_overlap_seconds = 2
            chunk_samples = chunk_seconds * samples_per_second
            chunk_step_samples = max(1, chunk_samples - (chunk_overlap_seconds * samples_per_second))
            if runtime == "whisper_cli":
                policy = STT_CLI_CHUNKING_POLICY
                if policy in {"1", "true", "yes", "on", "always"}:
                    use_chunking = duration_sec > float(chunk_seconds)
                elif policy in {"0", "false", "no", "off", "never"}:
                    use_chunking = False
                else:
                    use_chunking = duration_sec > float(chunk_seconds)
                debug_metrics['cli_chunking_policy'] = policy
            else:
                use_chunking = duration_sec > float(chunk_seconds)

            effective_chunk_samples = chunk_samples if use_chunking else max(chunk_samples, int(duration_sec * samples_per_second) + 1)
            effective_overlap_samples = chunk_overlap_seconds * samples_per_second if use_chunking else 0
            effective_step_samples = max(1, effective_chunk_samples - effective_overlap_samples)

            async def _iter_pcm_chunks():
                if use_streaming_decode:
                    if raw_bytes is None:
                        raise RuntimeError('audio_decode_stream_missing_bytes')
                    async for idx, start_sample, chunk_pcm in _iter_stream_decoded_chunks(
                        raw_bytes,
                        effective_chunk_samples,
                        effective_overlap_samples,
                    ):
                        yield idx, start_sample, chunk_pcm
                else:
                    if float32_pcm is None:
                        raise RuntimeError('audio_decode_missing_pcm')
                    total_samples = int(float32_pcm.size)
                    chunk_count_local = int((total_samples + effective_step_samples - 1) // effective_step_samples)
                    for idx in range(chunk_count_local):
                        start_sample = idx * effective_step_samples
                        end_sample = min(total_samples, start_sample + effective_chunk_samples)
                        chunk_pcm = _np.ascontiguousarray(float32_pcm[start_sample:end_sample], dtype=_np.float32)
                        if chunk_pcm.size == 0:
                            continue
                        yield idx, start_sample, chunk_pcm

            if use_chunking:
                debug_metrics['mode'] = 'chunked'
                debug_metrics['chunk_seconds'] = int(chunk_seconds)
                debug_metrics['overlap_seconds'] = int(chunk_overlap_seconds)
                logger.info(
                    "stt_stream_chunked_transcription enabled duration_sec=%.2f chunk_seconds=%d overlap_seconds=%d",
                    duration_sec,
                    chunk_seconds,
                    chunk_overlap_seconds,
                )
                all_segments: list[dict] = []
                merged_text_out = ''
                estimated_sample_count = max(1, int(round(duration_sec * samples_per_second)))
                chunk_count = max(1, int((estimated_sample_count + effective_step_samples - 1) // effective_step_samples))
                debug_metrics['chunk_count'] = int(chunk_count)
                _stt_progress_upsert(
                    request_id,
                    status='processing',
                    status_text='Preparing audio transcription...',
                    progress=chunk_progress_start,
                    estimated_time_remaining=None,
                    total_chunks=int(chunk_count),
                    completed_chunks=0,
                )
                await asyncio.sleep(0)
                processed_chunk_count = 0
                async for chunk_idx, start_sample, chunk_pcm in _iter_pcm_chunks():
                    chunk_started_at = _time.perf_counter()
                    display_total_chunks = max(chunk_count, chunk_idx + 1)
                    chunk_start_sec = float(start_sample / samples_per_second)
                    chunk_duration_sec = float(chunk_pcm.size / samples_per_second)
                    _stt_progress_upsert(
                        request_id,
                        status='processing',
                        status_text=f'Transcribing audio ({chunk_idx + 1}/{display_total_chunks})...',
                        progress=round(_chunk_phase_progress(float(chunk_idx), int(display_total_chunks)), 3),
                        estimated_time_remaining=None,
                        total_chunks=int(display_total_chunks),
                        completed_chunks=int(chunk_idx),
                    )
                    await asyncio.sleep(0)

                    if runtime == "whisper_cli":
                        chunk_task = asyncio.create_task(asyncio.to_thread(_transcribe_pcm, chunk_pcm))
                        while not chunk_task.done():
                            await asyncio.sleep(0.35)
                            if chunk_task.done():
                                break
                            elapsed_chunks = max(0.001, _time.perf_counter() - request_started_at)
                            if chunk_idx > 0:
                                avg_per_chunk_est = max(0.25, elapsed_chunks / float(chunk_idx))
                            else:
                                avg_per_chunk_est = max(1.0, min(12.0, float(chunk_duration_sec) / 5.0))
                            elapsed_this_chunk = max(0.0, _time.perf_counter() - chunk_started_at)
                            est_denom = max(0.5, avg_per_chunk_est)
                            chunk_fraction = min(0.98, elapsed_this_chunk / (elapsed_this_chunk + est_denom))
                            virtual_completed = float(chunk_idx) + chunk_fraction
                            eta_est = max(0.0, (float(display_total_chunks) - virtual_completed) * avg_per_chunk_est)
                            _stt_progress_upsert(
                                request_id,
                                status='processing',
                                status_text=f'Transcribing audio ({chunk_idx + 1}/{display_total_chunks})...',
                                progress=round(_chunk_phase_progress(virtual_completed, int(display_total_chunks)), 3),
                                estimated_time_remaining=round(eta_est, 3),
                                total_chunks=int(display_total_chunks),
                                completed_chunks=int(chunk_idx),
                            )
                        raw_chunk = await chunk_task
                        if last_cli_mode in {"gpu", "cpu"} and backend_mode_for_progress != last_cli_mode:
                            backend_mode_for_progress = str(last_cli_mode)
                            _stt_progress_upsert(
                                request_id,
                                runtime=runtime_mode_for_progress,
                                backend_mode=backend_mode_for_progress,
                            )
                    else:
                        raw_chunk = await _transcribe_pcm_async(chunk_pcm)
                    chunk_segments = _coerce_transcription_segments(raw_chunk, chunk_duration_sec)
                    kept_in_chunk = 0
                    fallback_used = False
                    chunk_text_for_merge = ''

                    if chunk_segments:
                        chunk_text_for_merge = ' '.join(
                            str(seg.get('text', '')).strip() for seg in chunk_segments if str(seg.get('text', '')).strip()
                        ).strip()
                        chunk_text_for_merge = _dedupe_immediate_phrase_repeats(chunk_text_for_merge)
                        if chunk_text_for_merge:
                            all_segments.append({
                                'start': chunk_start_sec,
                                'end': chunk_start_sec + chunk_duration_sec,
                                'text': chunk_text_for_merge,
                            })
                            kept_in_chunk += 1
                    else:
                        chunk_text = _coerce_transcription_text(raw_chunk).strip()
                        chunk_text = _dedupe_immediate_phrase_repeats(chunk_text)
                        if chunk_text:
                            fallback_used = True
                            chunk_text_for_merge = chunk_text
                            all_segments.append({
                                'start': chunk_start_sec,
                                'end': chunk_start_sec + chunk_duration_sec,
                                'text': chunk_text,
                            })
                            kept_in_chunk += 1

                    retry_subchunked = False
                    quality_before = _chunk_quality_metrics(chunk_text_for_merge) if chunk_text_for_merge else None
                    quality_after = None
                    retry_allowed = (runtime != "whisper_cli") and STT_CLI_RETRY_BAD_CHUNKS
                    if retry_allowed and chunk_text_for_merge and _is_low_quality_chunk(chunk_text_for_merge):
                        retry_subchunked = True
                        _stt_progress_upsert(
                            request_id,
                            status='processing',
                            status_text=f'Improving transcription quality ({chunk_idx + 1}/{display_total_chunks})...',
                            progress=round(_chunk_phase_progress(float(chunk_idx) + 0.9, int(display_total_chunks)), 3),
                            estimated_time_remaining=None,
                            total_chunks=int(display_total_chunks),
                            completed_chunks=int(chunk_idx),
                        )
                        await asyncio.sleep(0)
                        sub_seconds = 10
                        sub_overlap_seconds = 1
                        sub_samples = sub_seconds * samples_per_second
                        sub_step_samples = max(1, sub_samples - (sub_overlap_seconds * samples_per_second))
                        sub_count = int((chunk_pcm.size + sub_step_samples - 1) // sub_step_samples)
                        rebuilt = ''
                        for sub_idx in range(sub_count):
                            sub_start = sub_idx * sub_step_samples
                            sub_end = min(chunk_pcm.size, sub_start + sub_samples)
                            sub_pcm = _np.ascontiguousarray(chunk_pcm[sub_start:sub_end], dtype=_np.float32)
                            if sub_pcm.size == 0:
                                continue
                            raw_sub = await _transcribe_pcm_async(sub_pcm)
                            sub_segments = _coerce_transcription_segments(raw_sub, float(sub_pcm.size / samples_per_second))
                            if sub_segments:
                                sub_text = ' '.join(
                                    str(seg.get('text', '')).strip()
                                    for seg in sub_segments
                                    if str(seg.get('text', '')).strip()
                                ).strip()
                            else:
                                sub_text = _coerce_transcription_text(raw_sub).strip()
                            rebuilt, _sub_overlap = _merge_chunk_text_with_overlap(rebuilt, sub_text)

                        rebuilt = rebuilt.strip()
                        rebuilt = _dedupe_immediate_phrase_repeats(rebuilt)
                        if rebuilt:
                            quality_after = _chunk_quality_metrics(rebuilt)
                            if not quality_before or quality_after['penalty'] <= quality_before['penalty']:
                                if all_segments:
                                    all_segments[-1] = {
                                        'start': chunk_start_sec,
                                        'end': chunk_start_sec + chunk_duration_sec,
                                        'text': rebuilt,
                                    }
                                chunk_text_for_merge = rebuilt

                    merged_text_out, merge_overlap_words = _merge_chunk_text_with_overlap(merged_text_out, chunk_text_for_merge)

                    raw_type = type(raw_chunk).__name__ if raw_chunk is not None else 'NoneType'
                    raw_len = len(raw_chunk) if isinstance(raw_chunk, (list, tuple)) else None
                    chunk_elapsed = _time.perf_counter() - chunk_started_at
                    chunk_text_chars = len(chunk_text_for_merge or "")
                    chunk_diag = {
                        'idx': int(chunk_idx),
                        'start_sec': round(chunk_start_sec, 3),
                        'end_sec': round(chunk_start_sec + chunk_duration_sec, 3),
                        'duration_sec': round(chunk_duration_sec, 3),
                        'raw_type': raw_type,
                        'raw_len': raw_len,
                        'segment_candidates': int(len(chunk_segments)),
                        'segments_kept': int(kept_in_chunk),
                        'fallback_used': bool(fallback_used),
                        'chunk_text_chars': int(chunk_text_chars),
                        'retry_subchunked': bool(retry_subchunked),
                        'merge_overlap_words': int(merge_overlap_words),
                        'quality_before': quality_before,
                        'quality_after': quality_after,
                        'elapsed_sec': round(chunk_elapsed, 3),
                    }
                    debug_metrics['chunks'].append(chunk_diag)
                    if debug_enabled:
                        logger.info("stt_chunk_diag %s", chunk_diag)

                    completed_chunks = chunk_idx + 1
                    processed_chunk_count = completed_chunks
                    elapsed_chunks = _time.perf_counter() - request_started_at
                    avg_per_chunk = (elapsed_chunks / completed_chunks) if completed_chunks > 0 else 0.0
                    total_chunks_for_eta = max(chunk_count, completed_chunks)
                    remaining_chunks = max(0, total_chunks_for_eta - completed_chunks)
                    eta = max(0.0, avg_per_chunk * remaining_chunks)
                    progress_pct = _chunk_phase_progress(float(completed_chunks), int(total_chunks_for_eta))
                    _stt_progress_upsert(
                        request_id,
                        status='processing',
                        status_text='Finalizing transcript...' if remaining_chunks == 0 else f'Transcribing audio ({completed_chunks + 1}/{total_chunks_for_eta})...',
                        progress=round(progress_pct, 3),
                        estimated_time_remaining=round(eta, 3),
                        total_chunks=int(total_chunks_for_eta),
                        completed_chunks=int(completed_chunks),
                        runtime=runtime_mode_for_progress,
                        backend_mode=backend_mode_for_progress,
                    )
                    await asyncio.sleep(0)

                segments_out = [seg for seg in all_segments if seg.get('text')]
                text_out = _dedupe_immediate_phrase_repeats(merged_text_out.strip(), max_phrase_words=12)
                debug_metrics['segments_dropped_overlap'] = 0
            else:
                # Transcribe directly from decoded float32 for shorter files.
                single_started_at = _time.perf_counter()
                _stt_progress_upsert(
                    request_id,
                    status='processing',
                    status_text='Transcribing audio...',
                    progress=30.0,
                    estimated_time_remaining=None,
                    total_chunks=1,
                    completed_chunks=0,
                )
                await asyncio.sleep(0)
                if use_streaming_decode:
                    stream_chunks: list[_np.ndarray] = []
                    async for _chunk_idx, _start_sample, chunk_pcm in _iter_pcm_chunks():
                        stream_chunks.append(chunk_pcm)
                    if not stream_chunks:
                        raise HTTPException(status_code=400, detail='audio_decode_stream_empty')
                    pcm_for_single = stream_chunks[0] if len(stream_chunks) == 1 else _np.concatenate(stream_chunks)
                else:
                    if float32_pcm is None:
                        raise RuntimeError('audio_decode_missing_pcm')
                    pcm_for_single = float32_pcm
                raw_transcription = await _transcribe_pcm_async(pcm_for_single)
                if runtime == "whisper_cli" and last_cli_mode in {"gpu", "cpu"}:
                    backend_mode_for_progress = str(last_cli_mode)
                segments_out = _coerce_transcription_segments(raw_transcription, duration_sec)
                if segments_out:
                    text_out = ' '.join(seg['text'] for seg in segments_out).strip()
                else:
                    text_out = _coerce_transcription_text(raw_transcription)
                raw_type = type(raw_transcription).__name__ if raw_transcription is not None else 'NoneType'
                raw_len = len(raw_transcription) if isinstance(raw_transcription, (list, tuple)) else None
                debug_metrics['chunks'].append({
                    'idx': 0,
                    'start_sec': 0.0,
                    'end_sec': round(float(duration_sec), 3),
                    'duration_sec': round(float(duration_sec), 3),
                    'raw_type': raw_type,
                    'raw_len': raw_len,
                    'segment_candidates': int(len(segments_out)),
                    'segments_kept': int(len(segments_out)),
                    'fallback_used': bool(not segments_out and bool(text_out)),
                    'chunk_text_chars': int(sum(len((seg.get('text') or '')) for seg in segments_out)),
                    'elapsed_sec': round(_time.perf_counter() - single_started_at, 3),
                })
                _stt_progress_upsert(
                    request_id,
                    status='processing',
                    status_text='Finalizing transcript...',
                    progress=96.0,
                    estimated_time_remaining=0.0,
                    total_chunks=1,
                    completed_chunks=1,
                    runtime=runtime_mode_for_progress,
                    backend_mode=backend_mode_for_progress,
                )
                await asyncio.sleep(0)

            logger.info(
                "stt_stream_transcription_result duration_sec=%.2f segments=%d text_chars=%d",
                duration_sec,
                len(segments_out),
                len(text_out or ''),
            )
            debug_metrics['backend_mode'] = last_cli_mode if runtime == "whisper_cli" else backend_type
            debug_metrics['segments_emitted'] = int(len(segments_out))
            debug_metrics['text_chars'] = int(len(text_out or ''))
            if segments_out:
                try:
                    starts = [float(seg.get('start', 0.0) or 0.0) for seg in segments_out]
                    ends = [float(seg.get('end', 0.0) or 0.0) for seg in segments_out]
                    coverage_start = min(starts) if starts else 0.0
                    coverage_end = max(ends) if ends else 0.0
                    coverage_ratio = (coverage_end / float(duration_sec)) if duration_sec > 0 else 0.0
                    debug_metrics['coverage_start_sec'] = round(max(0.0, coverage_start), 3)
                    debug_metrics['coverage_end_sec'] = round(max(0.0, coverage_end), 3)
                    debug_metrics['coverage_ratio'] = round(max(0.0, min(1.0, coverage_ratio)), 4)
                except Exception:
                    pass
            debug_metrics['elapsed_sec'] = round(_time.perf_counter() - request_started_at, 3)
            if debug_enabled:
                logger.info("stt_debug_summary %s", debug_metrics)
            _stt_progress_upsert(
                request_id,
                status='processing',
                status_text='Saving transcript...',
                progress=99.0,
                estimated_time_remaining=0.0,
                total_chunks=int(debug_metrics.get('chunk_count') or 1),
                completed_chunks=int(debug_metrics.get('chunk_count') or 1),
                runtime=runtime_mode_for_progress,
                backend_mode=backend_mode_for_progress,
            )

        except HTTPException:
            _stt_progress_upsert(
                request_id,
                status='failed',
                status_text='Failed',
                progress=0.0,
                estimated_time_remaining=0.0,
                error='http_exception',
                finished_at=time.time(),
            )
            raise
        except Exception as e:
            logger.exception('Transcription error')
            msg = str(e).strip() or type(e).__name__
            if len(msg) > 300:
                msg = msg[:300] + "..."
            _stt_progress_upsert(
                request_id,
                status='failed',
                status_text='Failed',
                progress=0.0,
                estimated_time_remaining=0.0,
                error=msg,
                finished_at=time.time(),
            )
            raise HTTPException(status_code=500, detail=f"transcription_failed: {msg}")

        if text_out:
            text_out = _normalize_text_final_stream(_drop_non_speech_text(text_out))
            text_out = _dedupe_immediate_phrase_repeats(str(text_out), max_phrase_words=12)
            text_out = _dedupe_adjacent_sentence_repeats(str(text_out))
            if not segments_out:
                segments_out = [{
                    'start': 0.0,
                    'end': float(duration_sec),
                    'text': str(text_out),
                }]

        try:
            response_payload = {
                'text': str(text_out or ''),
                'segments': segments_out,
                'isFinal': True,
                'engine': str(selected_engine),
                'runtime': str(debug_metrics.get('runtime') or STT_MODELS['whispercpp'].get('runtime') or 'unknown'),
                'backend_mode': str(debug_metrics.get('backend_mode') or 'unknown'),
                'backend_target': str(STT_BACKEND_TARGET),
                'ggml_vk_disable': os.environ.get("GGML_VK_DISABLE"),
                'request_id': request_id,
                'debug': debug_metrics,
            }
            logger.info(
                "SESSION_DIAG BACKEND_SUMMARY request_id=%s attachment_id=%s duration_sec=%s text_chars=%d segments=%d coverage_ratio=%s",
                request_id,
                attachment_id_for_store or "",
                debug_metrics.get('duration_sec'),
                len(str(text_out or '')),
                len(segments_out or []),
                debug_metrics.get('coverage_ratio'),
            )
            if attachment_id_for_store and text_out:
                entry = attachment_cache.get(attachment_id_for_store)
                if entry is not None:
                    incoming_text = str(text_out or '')
                    existing_text = ''
                    try:
                        existing_text = str((((entry.get('text') or {}).get('byPage') or {}).get(1)) or '')
                    except Exception:
                        existing_text = ''

                    # Session recording sends repeated chunk uploads under one attachment id.
                    # Keep backend cache cumulative so re-fetch/rehydrate cannot regress to "last chunk only".
                    is_session_chunk_request = bool(
                        str(request_id or '').startswith('session-') or
                        str(filename or '').lower().startswith('chunk.')
                    )
                    if is_session_chunk_request and existing_text:
                        merged_text, overlap_words = _merge_chunk_text_with_overlap(
                            existing_text,
                            incoming_text,
                            max_overlap_words=36,
                        )
                        stored_text = _dedupe_adjacent_sentence_repeats(
                            _dedupe_immediate_phrase_repeats(merged_text, max_phrase_words=12)
                        )
                        debug_metrics['attachment_merge_overlap_words'] = int(overlap_words)
                        debug_metrics['attachment_existing_chars'] = int(len(existing_text))
                    else:
                        stored_text = incoming_text

                    entry['text'] = {
                        'byPage': {1: stored_text},
                        'charCount': int(len(stored_text)),
                    }
                    entry['text_status'] = 'completed'
                    entry.pop('text_error', None)
                    logger.info(
                        "stt_stream_attachment_text_saved attachment_id=%s char_count=%d mode=%s",
                        attachment_id_for_store,
                        int(len(stored_text)),
                        "append" if (is_session_chunk_request and existing_text) else "replace",
                    )
                    logger.info(
                        "SESSION_DIAG ATTACHMENT_SAVE request_id=%s attachment_id=%s existing_chars=%d incoming_chars=%d stored_chars=%d mode=%s overlap_words=%s",
                        request_id,
                        attachment_id_for_store,
                        int(len(existing_text)),
                        int(len(incoming_text)),
                        int(len(stored_text)),
                        "append" if (is_session_chunk_request and existing_text) else "replace",
                        debug_metrics.get('attachment_merge_overlap_words'),
                    )
                else:
                    logger.warning(
                        "stt_stream_attachment_text_save_skipped attachment_id_not_found=%s",
                        attachment_id_for_store,
                    )
            _stt_progress_upsert(
                request_id,
                status='completed',
                status_text='Complete',
                progress=100.0,
                estimated_time_remaining=0.0,
                total_chunks=int(debug_metrics.get('chunk_count') or 1),
                completed_chunks=int(debug_metrics.get('chunk_count') or 1),
                runtime=runtime_mode_for_progress,
                backend_mode=backend_mode_for_progress,
                finished_at=time.time(),
            )
            if attachment_id_for_store:
                response_payload['attachment_id'] = attachment_id_for_store
            _stt_progress_upsert(
                request_id,
                result=response_payload,
            )
            return response_payload
        except Exception as e:
            msg = str(e).strip() or type(e).__name__
            if len(msg) > 300:
                msg = msg[:300] + "..."
            raise HTTPException(status_code=500, detail=f"response_serialization_failed: {msg}")

    except HTTPException:
        try:
            if 'request_id' in locals() and request_id:
                _stt_progress_upsert(
                    request_id,
                    status='failed',
                    status_text='Failed',
                    progress=0.0,
                    estimated_time_remaining=0.0,
                    error='http_exception',
                    finished_at=time.time(),
                )
        except Exception:
            pass
        raise
    except Exception as e:
        logger.exception('STT streaming error')
        msg = str(e).strip() or type(e).__name__
        if len(msg) > 300:
            msg = msg[:300] + "..."
        try:
            if 'request_id' in locals() and request_id:
                _stt_progress_upsert(
                    request_id,
                    status='failed',
                    status_text='Failed',
                    progress=0.0,
                    estimated_time_remaining=0.0,
                    error=msg,
                    finished_at=time.time(),
                )
        except Exception:
            pass
        raise HTTPException(status_code=500, detail=f"stt_stream_failed: {msg}")
@app.post('/stt/session/chunk')
async def transcribe_session_chunk(request: Request):
    """
    Transcribe a single audio chunk from a session recording using Whisper.cpp Distil-medium.

    Request: Multipart form-data with 'file' field containing audio chunk (WAV/WebM)
    Response: { "text": "transcribed text", "duration": seconds }
    """
    import base64 as _b64
    import numpy as _np
    import tempfile as _tempfile
    import subprocess as _sp
    import json as _json
    import time

    logger.info("=== Session chunk transcription request received ===")

    try:
        # Parse form data or JSON
        content_type = request.headers.get('content-type', '')
        audio_bytes = None
        
        if 'multipart/form-data' in content_type:
            form = await request.form()
            file_field = form.get('file')
            if not file_field:
                raise HTTPException(status_code=400, detail='Missing file field in form-data')
            audio_bytes = await file_field.read()
            logger.info(f"[Session] Received multipart chunk: {len(audio_bytes)} bytes")
        elif 'application/json' in content_type:
            body = await request.json()
            b64_data = body.get('audio_data')
            if not b64_data:
                raise HTTPException(status_code=400, detail='Missing audio_data in JSON')
            audio_bytes = _b64.b64decode(b64_data)
            logger.info(f"[Session] Received JSON chunk: {len(audio_bytes)} bytes")
        else:
            raise HTTPException(status_code=400, detail='Unsupported content type')

        logger.info(f"[Session] Audio bytes received: {len(audio_bytes)} bytes")

        # Decode audio to float32 PCM at 16kHz
        try:
            logger.info(f"[Session] Decoding audio chunk...")
            async def _decode_to_float32(audio_bytes: bytes) -> _np.ndarray:
                """Decode audio to mono 16kHz float32 PCM using ffmpeg."""
                try:
                    import os
                    env = _build_ffmpeg_env()
                    
                    logger.info(f"[Session] Running ffmpeg with: {' '.join(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'])}")
                    proc = _sp.Popen([
                        'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error',
                        '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'
                    ], stdin=_sp.PIPE, stdout=_sp.PIPE, stderr=_sp.PIPE, env=env, **_windows_hidden_process_kwargs())
                    out, err = proc.communicate(input=audio_bytes)
                    if proc.returncode == 0 and out:
                        logger.info(f"[Session] FFmpeg decoded successfully: {len(out)} bytes -> {len(out)//4} samples")
                        return _np.frombuffer(out, dtype=_np.float32)
                    else:
                        error_msg = err.decode() if err else 'unknown error'
                        logger.error(f"[Session] FFmpeg failed with return code {proc.returncode}: {error_msg}")
                        raise Exception(f"FFmpeg failed: {error_msg}")
                except Exception as e:
                    logger.error(f"[Session] Audio decode failed: {e}")
                    raise HTTPException(status_code=400, detail=f'Failed to decode audio: {str(e)}')

            float32_pcm = await _decode_to_float32(audio_bytes)
            duration_seconds = len(float32_pcm) / 16000.0
            logger.info(f"[Session] Decoded audio: {len(float32_pcm)} samples ({duration_seconds:.2f}s)")
        except Exception as e:
            logger.error(f"[Session] Decoding step failed: {e}", exc_info=True)
            raise

        # Validate chunk duration (1-minute chunks expected, allow up to 5 minutes)
        if duration_seconds > 300:
            logger.warning(f"[Session] Chunk too long: {duration_seconds:.2f}s > 300s")
            raise HTTPException(status_code=400, detail='Chunk too long (max 5 minutes)')
        if duration_seconds < 0.5:
            logger.warning(f"[Session] Chunk too short: {duration_seconds:.2f}s < 0.5s, returning empty transcript")
            return {"text": "", "duration": duration_seconds}

        model_file = _ensure_whispercpp_session_model(download_if_missing=False)
        if not model_file:
            raise HTTPException(status_code=503, detail='stt_session_model_missing')
        runtime, runtime_error, _cli_path = _resolve_session_stt_runtime()
        if runtime is None:
            raise HTTPException(status_code=503, detail=str(runtime_error or "stt_session_model_unavailable"))

        model = None
        if runtime == "pywhispercpp":
            # Session STT model (warmed or load).
            model = WARMED_MODELS.get('whispercpp')
            if model is None:
                logger.info("Whisper.cpp session model not warmed, loading now...")
                _apply_whispercpp_backend_env(STT_BACKEND_TARGET)
                model, _backend = _load_whispercpp_model_with_gpu_fallback(model_file)
                WARMED_MODELS['whispercpp'] = model

        logger.info(f"[Session] Prepared float32 PCM array: {len(float32_pcm)} samples ({duration_seconds:.2f}s) at 16kHz mono")

        try:
            start_time = time.time()
            logger.info("[Session] Starting whisper.cpp Distil-medium transcription...")
            speech_pcm, _to_original = _shorten_long_pauses(float32_pcm)
            if not speech_pcm.size:
                transcribed_text = ""
            elif runtime == "pywhispercpp":
                transcribed_text = _transcribe_wav_with_model(model, _pcm_to_wav_bytes(speech_pcm))
            else:
                transcribed_text, _mode = _transcribe_float32_pcm_with_whisper_cli(speech_pcm, model_file, STT_BACKEND_TARGET)
            transcribed_text = _drop_non_speech_text(transcribed_text, float32_pcm)
            processing_time = time.time() - start_time
            segments_out = []
            logger.info(f"[Session] Transcription complete: {len(transcribed_text)} chars, {processing_time:.2f}s")
            # Never log transcript previews; transcripts can contain PHI.
            if not transcribed_text:
                logger.warning("[Session] EMPTY transcription result")

            response_data = {
                'text': transcribed_text,
                'segments': segments_out,
                'duration': duration_seconds,
                'processing_time': processing_time
            }
            
            logger.info(f"[Session] Returning response", {
                'text_length': len(response_data['text']),
                'segment_count': len(response_data['segments']),
                'has_data': bool(transcribed_text.strip())
            })
            
            return response_data
            
        except Exception as transcribe_error:
            logger.error(f'[Session] Transcription failed: {transcribe_error}', exc_info=True)
            raise HTTPException(status_code=500, detail=f'Transcription failed: {str(transcribe_error)}')

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f'Session chunk transcription error: {e}', exc_info=True)
        raise HTTPException(status_code=500, detail=f'Transcription failed: {str(e)}')

@app.post('/stt/install')
async def install_stt_models():
    """
    Ensure both STT models are installed (live distil-small + session distil-medium) without warming.
    """
    try:
        installed = {'whispercpp': False, 'whispercpp_live': False, 'faster_whisper': False}
        session_model_file = _ensure_whispercpp_session_model(download_if_missing=True)
        live_model_file = _ensure_whispercpp_live_model(download_if_missing=True)
        installed['whispercpp'] = bool(session_model_file and os.path.isfile(session_model_file))
        installed['whispercpp_live'] = bool(live_model_file and os.path.isfile(live_model_file))
        # Compatibility key for existing UI paths.
        installed['faster_whisper'] = installed['whispercpp']

        check_whispercpp_availability()
        check_vosk_availability()
        check_sherpa_live_availability()

        return {
            'status': 'success',
            'installed': installed,
            'available': {
                'whispercpp': STT_MODELS['whispercpp']['available'],
                'faster_whisper': STT_MODELS['whispercpp']['available'],
                'vosk': False,   # deprecated
                'sherpa': False,  # deprecated
                'sherpa_punctuation': False,  # deprecated
                'live_stt': STT_MODELS['whispercpp_live']['available'],
            },
            'session_model_file': STT_MODELS['whispercpp'].get('model_file'),
            'session_model_id': STT_MODELS['whispercpp'].get('model_id'),
            'live_model_file': STT_MODELS['whispercpp_live'].get('model_file'),
            'live_model_id': STT_MODELS['whispercpp_live'].get('model_id'),
            'stt_runtime_configured': _normalize_stt_runtime(os.getenv("LOCALSCRIBE_STT_RUNTIME", STT_RUNTIME)),
            'stt_runtime_selected': STT_MODELS['whispercpp'].get('runtime'),
            'whisper_cli_path': STT_MODELS['whispercpp'].get('cli_path'),
            'live_engine': STT_LIVE_ENGINE,
        }
    except Exception as e:
        logger.error(f"STT install failed: {e}")
        return {'status': 'error', 'detail': 'install_failed'}

"""Legacy inline /stt/live deleted; live WebSocket route is defined in routes/stt_live."""

def select_stt_engine(requested_engine: str, prefer_speed: bool) -> str:
    """
    Select STT engine for attachment/session post-processing.
    Live dictation is handled separately via WebSocket (/stt/live).
    """
    whispercpp_available = STT_MODELS['whispercpp']['available']
    requested = (requested_engine or "auto").strip().lower()
    if requested in {'auto', 'whispercpp', 'faster_whisper'} and whispercpp_available:
        return 'whispercpp'
    return 'none'

async def process_audio_with_engine(audio_data: str, engine: str) -> str:
    """
    Process audio data with the specified STT engine.
    Returns transcribed text.
    """
    try:
        if engine in {'whispercpp', 'faster_whisper'}:
            return await process_whispercpp_audio(audio_data)
        else:
            raise HTTPException(status_code=400, detail="Unsupported STT engine")
    except Exception as e:
        logger.error(f"Error processing audio with {engine}", {"error": str(e)})
        raise HTTPException(status_code=500, detail=f"{engine} processing failed")

async def process_whispercpp_audio(audio_data: str) -> str:
    """Process audio using Whisper.cpp"""
    try:
        import base64
        import tempfile
        import os

        # Decode base64 audio data
        audio_bytes = base64.b64decode(audio_data)
        
        model_file = _ensure_whispercpp_session_model(download_if_missing=False)
        if not model_file:
            raise HTTPException(status_code=503, detail="stt_session_model_missing")
        runtime, runtime_error, _cli_path = _resolve_session_stt_runtime()
        if runtime is None:
            raise HTTPException(status_code=503, detail=str(runtime_error or "stt_session_model_unavailable"))

        if runtime == "pywhispercpp":
            # Use warmed model if available, otherwise load new model
            if WARMED_MODELS['whispercpp'] is not None:
                model = WARMED_MODELS['whispercpp']
                logger.debug("Using warmed Whisper.cpp model")
            else:
                _apply_whispercpp_backend_env(STT_BACKEND_TARGET)
                model, _backend = _load_whispercpp_model_with_gpu_fallback(model_file)
                logger.debug("Loaded new Whisper.cpp model")
            return _transcribe_wav_with_model(model, audio_bytes)

        result, _mode = _run_whisper_cli_transcribe_wav(audio_bytes, model_file, STT_BACKEND_TARGET)
        return str(result or "").strip()

    except ImportError:
        raise HTTPException(status_code=503, detail="whispercpp_not_available")
    except Exception as e:
        logger.error(f"Whisper.cpp processing error: {str(e)}", {"error": str(e), "error_type": type(e).__name__})
        raise HTTPException(status_code=500, detail=f"whispercpp_processing_failed: {str(e)}")

async def process_vosk_audio(audio_data: str) -> str:
    """Deprecated: Vosk audio processing removed. Use Whisper.cpp paths instead."""
    raise HTTPException(status_code=410, detail="vosk_deprecated")

# Parakeet disabled - requires GPU setup
# async def process_parakeet_audio(audio_data: str) -> str:
#     """Process audio using Parakeet API"""
#     try:
#         import requests
#         import base64
#         import tempfile
#         import os

#         # Decode base64 audio data
#         audio_bytes = base64.b64decode(audio_data)

#         # Create temporary file for audio
#         with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as temp_file:
#             temp_file.write(audio_bytes)
#             temp_file_path = temp_file.name

#         try:
#             # Send to Parakeet API
#             with open(temp_file_path, 'rb') as audio_file:
#                 files = {'file': audio_file}
#                 response = requests.post(
#                     f"{STT_MODELS['parakeet']['url']}/transcribe",
#                     files=files,
#                     timeout=30
#                 )

#                 if response.status_code == 200:
#                     result = response.json()
#                     return result.get('text', '').strip()
#                 else:
#                     logger.error(f"Parakeet API error: {response.status_code} - {response.text}")
#                     raise HTTPException(status_code=500, detail=f"parakeet_api_error: {response.status_code}")

#         finally:
#             # Clean up temporary file
#             if os.path.exists(temp_file_path):
#                 os.unlink(temp_file_path)

#     except Exception as e:
#         logger.error(f"Parakeet processing error: {str(e)}", {"error": str(e), "error_type": type(e).__name__})
#         raise HTTPException(status_code=500, detail=f"parakeet_processing_failed: {str(e)}")

async def _process_attachment_background_safe(attachment_id: str):
    """Safe wrapper for background processing that ensures exceptions are caught."""
    import traceback
    try:
        await _process_attachment_background(attachment_id)
    except Exception as e:
        print(f"[DEBUG] UNCAUGHT EXCEPTION in background task: {e}")
        print(f"[DEBUG] Traceback: {traceback.format_exc()}")
        # Ensure the attachment is marked as failed
        if attachment_id in attachment_cache:
            entry = attachment_cache[attachment_id]
            entry['text_status'] = 'failed'
            # Clean up error message if it's an HTTPException
            if hasattr(e, 'detail') and e.detail:
                err_str = str(e.detail)
            else:
                err_str = str(e)
            entry['text_error'] = err_str
            # Ensure text entry exists to prevent crashes in other endpoints
            if not entry.get('text'):
                entry['text'] = {'byPage': {}, 'charCount': 0}

async def _process_attachment_background(attachment_id: str):
    """Run text extraction in the background for a newly uploaded attachment."""
    print(f"\n[DEBUG] ===== BACKGROUND PROCESSING STARTED =====")
    print(f"[DEBUG] Attachment ID: {attachment_id}")
    print(f"[DEBUG] Timestamp: {datetime.utcnow().isoformat()}")
    
    # Initialize variables
    codes = []
    details = {}
    detected = 'unknown'
    
    if attachment_id not in attachment_cache:
        print(f"[DEBUG] ERROR: Attachment {attachment_id} not in cache during background processing")
        return
    
    entry = attachment_cache[attachment_id]
    print(f"[DEBUG] Entry keys: {list(entry.keys())}")
    print(f"[DEBUG] Entry type: {entry.get('type')}")
    print(f"[DEBUG] Entry mime: {entry.get('mime')}")
    pressure_profile = _build_attachment_pressure_profile(entry)
    entry['_pressure_profile'] = pressure_profile
    print(f"[DEBUG] Pressure profile: {pressure_profile}")
    
    entry['text_status'] = 'processing'
    print(f"[DEBUG] Set text_status to 'processing'")

    try:
        content = entry.get('content')
        print(f"[DEBUG] Content size: {len(content) if content else 'None'}")
        if not content:
            raise ValueError("No content found for attachment")

        # This logic is moved from the original get_attachment_text endpoint
        detected = entry.get('type') or detect_file_type(entry.get('mime', ''), entry.get('name', ''))
        print(f"[DEBUG] Detected type for processing: {detected}")
        res = None
        if detected == 'pdf' or (entry.get('mime') or '').startswith('application/pdf'):
            print(f"[DEBUG] Processing as PDF")
            res = extract_text_from_pdf_capped(
                content,
                max_pages=int(pressure_profile.get('pdfMaxPages') or 50),
                max_seconds=int(pressure_profile.get('pdfMaxSeconds') or 60),
                max_bytes=int(pressure_profile.get('pdfMaxBytes') or (50 * 1024 * 1024)),
                allow_ocr=bool(pressure_profile.get('allowPdfOcr', True)),
            )
        elif detected == 'docx':
            print(f"[DEBUG] Processing as DOCX")
            res = extract_text_from_docx(content)
        elif detected == 'excel':
            print(f"[DEBUG] Processing as Excel")
            res = extract_text_from_excel(content, file_type=detected, mime_type=entry.get('mime', ''))
        elif detected == 'csv':
            print(f"[DEBUG] Processing as CSV")
            res = extract_text_from_csv(content)
        elif detected == 'html' or (entry.get('mime') or '').startswith('text/html'):
            print(f"[DEBUG] Processing as HTML")
            res = extract_text_from_html(content)
        elif detected == 'txt' or ((entry.get('mime') or '').startswith('text/') and not (entry.get('mime') or '').startswith('text/html')):
            print(f"[DEBUG] Processing as TXT")
            res = extract_text_from_txt(content)
        elif detected == 'image' or (entry.get('mime') or '').startswith('image/'):
            print(f"[DEBUG] Processing as Image")
            res = await asyncio.to_thread(extract_text_from_image, content, entry)
        else:
            print(f"[DEBUG] Unsupported type: {detected}")
            # For unsupported types, we just mark as completed with no text
            entry['text_status'] = 'completed'
            entry['text'] = None
            return

        print(f"[DEBUG] Text extraction result: {type(res)}")
        if hasattr(res, 'dict'):
            print(f"[DEBUG] Text extraction pages: {len(res.dict().get('byPage', {}))}")
            print(f"[DEBUG] Text extraction char count: {res.dict().get('charCount', 0)}")
        
        # Store the original text
        entry['text'] = res.dict() if hasattr(res, 'dict') else res
        
        # Table-text deduplication is handled in the frontend:
        # - AttachmentDetailModal applies filterTableDuplicatesFromText for the Notes tab display
        # - attachmentsContextBuilder applies the same filter before sending text to the SLM prompt
        # This ensures the SLM receives narrative text without duplicated table content.
        
        entry['text_status'] = 'completed'
        print(f"[DEBUG] Background processing completed successfully")
        
        # No indexing here: Smart Retrieval is indexed on demand from the text the app will actually send
        # (edits applied, excluded pages removed), via POST /attachments/{id}/rag/index.
        entry['rag_status'] = 'not_started'

    except Exception as e:
        print(f"[DEBUG] ERROR in background processing: {e}")
        import traceback
        print(f"[DEBUG] Traceback: {traceback.format_exc()}")
        entry['text_status'] = 'failed'
        # Clean up error message if it's an HTTPException
        if hasattr(e, 'detail') and e.detail:
            # HTTPException has a .detail property with the user-friendly message
            err_str = str(e.detail)
        else:
            # For other exceptions, use the string representation
            err_str = str(e)
        
        entry['text_error'] = err_str
        # Ensure text entry exists to prevent crashes in other endpoints
        if not entry.get('text'):
             entry['text'] = {'byPage': {}, 'charCount': 0}

    # Also reflect if text extraction tried OCR and failed
    try:
        t = entry.get('text') or {}
        if t.get('ocrTried') and (t.get('ocrError') or '').startswith('no_ocr'):
            if 'no_ocr' not in codes:
                codes.append('no_ocr')
    except Exception:
        pass

    return {
        'codes': codes,
        'detectedType': detected,
        'details': details,
        'textStatus': entry.get('text_status', 'pending'),
        'textError': entry.get('text_error', None),
        'measures_status': entry.get('measures_status', 'pending'),
        'measuresStatus': entry.get('measures_status', 'pending'),
    }

@app.post('/attachments/{attachment_id}/status')
async def post_attachment_status(attachment_id: str, request: Request):
    """Backward-compatible status endpoint for clients that still POST."""
    return _build_attachment_status_payload(attachment_id)

@app.post('/attachments/{attachment_id}/tables')
async def get_attachment_tables(attachment_id: str, request: Request):
    """Return extracted tables for DOCX and CSV (and potentially others) from cached content.
    Shape: { tables: [ { headers: string[], rows: any[][], page?: number, caption?: string } ], count, file_type }
    """
    print(f"[TABLES DEBUG] Tables endpoint called for attachment: {attachment_id}")
    
    if attachment_id not in attachment_cache:
        print(f"[TABLES DEBUG] Attachment not found in cache: {attachment_id}")
        raise HTTPException(status_code=404, detail="Attachment not found")

    entry = attachment_cache[attachment_id]
    detected = entry.get('type') or detect_file_type(entry.get('mime', ''), entry.get('name', ''))
    content = entry.get('content')
    print(f"[TABLES DEBUG] File type detected: {detected}, content length: {len(content) if content else 0}")
    
    if not content:
        raise HTTPException(status_code=400, detail="No content")

    try:
        if detected == 'docx':
            return extract_tables_from_docx(content)
        elif detected == 'csv':
            # Build a single table from CSV rows
            import csv
            import io as _io
            text = _decode_text_file(content)
            reader = csv.reader(_io.StringIO(text))
            rows = list(reader)
            headers, data_rows = _normalize_tabular_rows([list(row) for row in rows], max_cols=0)
            return {
                'tables': [{
                    'headers': headers,
                    'rows': data_rows,
                    'page': 1,
                    'caption': 'CSV Table'
                }],
                'count': 1 if rows else 0,
                'file_type': 'csv'
            }
        elif detected == 'excel':
            # Use fastexcel for high-performance Excel table extraction
            print(f"[TABLES DEBUG] Processing Excel file with fastexcel...")
            result = extract_tables_from_excel(content, max_rows=5000, max_cols=300)
            print(f"[TABLES DEBUG] Excel extraction result: {result}")
            return result
        elif detected == 'html':
            # Parse HTML tables robustly (thead/tbody, th-only header rows, simple colspan/rowspan flatten)
            def extract_markdown_tables_from_text(text: str) -> List[Dict[str, Any]]:
                """Extract markdown tables from text content."""
                tables = []
                lines = text.split('\n')
                
                i = 0
                while i < len(lines):
                    line = lines[i].strip()
                    
                    # Look for markdown table pattern (contains | and has multiple columns)
                    if '|' in line and len(line.split('|')) >= 3:
                        # Found a potential table row
                        table_lines = [line]
                        i += 1
                        
                        # Collect consecutive table rows
                        while i < len(lines):
                            next_line = lines[i].strip()
                            if '|' in next_line and len(next_line.split('|')) >= 3:
                                table_lines.append(next_line)
                                i += 1
                            else:
                                break
                        
                        # Check if we have at least 2 rows (header + data or separator)
                        if len(table_lines) >= 2:
                            # Parse the table
                            headers = []
                            rows = []
                            
                            # First row is usually headers
                            header_line = table_lines[0]
                            headers = [cell.strip() for cell in header_line.split('|') if cell.strip()]
                            
                            # Check if second line is a separator (contains -)
                            if len(table_lines) > 1 and '-' in table_lines[1]:
                                # Skip separator line, data starts from third line
                                data_start = 2
                            else:
                                # No separator, data starts from second line
                                data_start = 1
                            
                            # Parse data rows
                            for j in range(data_start, len(table_lines)):
                                row_line = table_lines[j]
                                row_data = [cell.strip() for cell in row_line.split('|') if cell.strip()]
                                if row_data:  # Only add non-empty rows
                                    rows.append(row_data)
                            
                            # Only add table if we have headers and at least one data row
                            if headers and rows:
                                tables.append({
                                    'headers': headers,
                                    'rows': rows,
                                    'page': 1,
                                    'caption': f'Markdown Table {len(tables) + 1}'
                                })
                    else:
                        i += 1
                
                return tables
            
            try:
                from bs4 import BeautifulSoup  # type: ignore
                html = _decode_text_file(content)
                soup = BeautifulSoup(html, 'html.parser')
                tables: List[Dict[str, Any]] = []

                def extract_table(tbl) -> Dict[str, Any]:
                    # Simple table extraction - just get all rows and cells
                    rows: List[List[str]] = []
                    headers: List[str] = []
                    
                    # Get all table rows
                    trs = tbl.find_all('tr')
                    if not trs:
                        return {'headers': [], 'rows': []}
                    
                    # Process each row
                    for row_idx, tr in enumerate(trs):
                        cells = tr.find_all(['td', 'th'])
                        if not cells:
                            continue
                            
                        row_data = []
                        for cell in cells:
                            cell_text = cell.get_text(separator=' ', strip=True)
                            row_data.append(cell_text)
                        
                        if row_data:
                            rows.append(row_data)
                    
                    if not rows:
                        return {'headers': [], 'rows': []}
                    
                    # Determine headers - use first row if it has th elements or looks like headers
                    first_row = rows[0]
                    has_th_in_first = any(cell.name == 'th' for cell in trs[0].find_all(['td', 'th']))
                    
                    if has_th_in_first or all(cell.strip() for cell in first_row):
                        headers = first_row
                        data_rows = rows[1:]
                    else:
                        headers = []
                        data_rows = rows
                    
                    # Normalize row widths
                    max_cols = max(len(row) for row in [headers] + data_rows) if headers or data_rows else 0
                    
                    # Pad headers
                    if headers:
                        while len(headers) < max_cols:
                            headers.append('')
                    
                    # Pad data rows
                    norm_rows: List[List[str]] = []
                    for row in data_rows:
                        while len(row) < max_cols:
                            row.append('')
                        norm_rows.append(row)
                    
                    return {
                        'headers': headers,
                        'rows': norm_rows,
                    }

                # First, try to extract HTML tables
                for idx, tbl in enumerate(soup.find_all('table'), start=1):
                    parsed = extract_table(tbl)
                    tables.append({
                        'headers': parsed['headers'],
                        'rows': parsed['rows'],
                        'page': 1,
                        'caption': f'HTML Table {idx}'
                    })

                # If no HTML tables found, try to extract markdown tables from text content
                if not tables:
                    # Get the text content and look for markdown tables
                    text_content = soup.get_text(separator='\n', strip=True)
                    markdown_tables = extract_markdown_tables_from_text(text_content)
                    tables.extend(markdown_tables)

                return { 'tables': tables, 'count': len(tables), 'file_type': 'html' }
            except ImportError:
                return { 'tables': [], 'count': 0, 'file_type': 'html' }
        else:
            # No tables for other types via this endpoint
            return {'tables': [], 'count': 0, 'file_type': detected}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"tables_failed: {str(e)}")

# ============================================================================
# RAG ENDPOINTS
# ============================================================================

class RagIndexBody(BaseModel):
    # The text the app would put in the prompt: edits applied, excluded pages left out.
    pages: Dict[str, str]


def _rag_pages_hash(pages: Dict[int, str]) -> str:
    import hashlib
    h = hashlib.sha256()
    for page in sorted(pages):
        h.update(f"{page}\n{len(pages[page])}\n".encode('utf-8'))
        h.update(pages[page].encode('utf-8'))
    return h.hexdigest()


@app.post('/attachments/{attachment_id}/rag/index')
async def index_attachment_for_rag(
    attachment_id: str,
    body: Optional[RagIndexBody] = None,
    force: bool = False,
    scope: str = "attachment",
):
    """
    Index the text supplied by the app for RAG (embed and create FAISS index), in memory only.

    The server's own extracted text is never indexed: excluded pages and clinician corrections live in
    the app. Re-uses the current index only when the supplied text is identical; otherwise the old index
    is dropped first so a failed rebuild can never leave stale text retrievable.
    """
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")

    entry = attachment_cache[attachment_id]
    if body is None:
        raise HTTPException(status_code=400, detail="pages_required")

    try:
        from services.rag.indexer import (
            drop_cached_index, embedding_model_available, EmbeddingModelMissing, RAGIndexer
        )
        from services.rag.strategies import process_pdf_for_rag, process_text_for_rag

        pages: Dict[int, str] = {}
        for key, value in body.pages.items():
            try:
                page_no = int(key)
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="invalid_page_number")
            if str(value or '').strip():
                pages[page_no] = value
        text_hash = _rag_pages_hash(pages)

        if entry.get('rag_text_hash') == text_hash and entry.get('rag_status') == 'completed' \
                and entry.get('rag', {}).get('rag_ready') and RAGIndexer().load_index(attachment_id):
            return {**entry['rag'], 'cached': True, 'text_hash': text_hash}

        # Anything built from earlier text is gone before we start.
        drop_cached_index(attachment_id)
        entry.pop('rag', None)
        entry.pop('rag_text_hash', None)
        entry.pop('rag_error', None)
        entry['rag_status'] = 'not_started'
        entry['rag_scope'] = scope

        if not pages:
            result = {"rag_ready": False, "reason": "no_text", "chunks": 0, "tokens": 0}
            entry['rag'] = result
            entry['rag_status'] = 'skipped'
            return {**result, 'text_hash': text_hash}

        if not embedding_model_available():
            raise EmbeddingModelMissing("embedding_model_missing")

        detected = entry.get('type') or 'txt'
        if detected == 'pdf':
            measures_rows = (entry.get('measures') or {}).get('rows', [])
            measures_pages = {row['page'] for row in measures_rows if isinstance(row, dict) and row.get('page')}
            result = process_pdf_for_rag(
                attachment_id, pages, measures_pages if measures_pages else None, force_rag=force
            )
        else:
            result = process_text_for_rag(
                attachment_id, '\n\n'.join(pages[n] for n in sorted(pages)), detected, force_rag=force
            )

        entry['rag'] = result
        entry['rag_status'] = 'completed' if result.get('rag_ready') else 'skipped'
        if result.get('rag_ready'):
            entry['rag_text_hash'] = text_hash
        if force and not result.get('rag_ready') and not result.get('reason'):
            result['reason'] = 'forced_not_ready'
        return {**result, 'text_hash': text_hash}

    except HTTPException:
        raise
    except Exception as e:
        entry.pop('rag_text_hash', None)
        if e.__class__.__name__ == 'EmbeddingModelMissing':
            entry['rag_status'] = 'failed'
            entry['rag_error'] = 'embedding_model_missing'
            raise HTTPException(status_code=409, detail="embedding_model_missing")
        logger.error(f"RAG indexing failed: {e.__class__.__name__}")
        entry['rag_status'] = 'failed'
        entry['rag_error'] = str(e)
        raise HTTPException(status_code=500, detail=f"RAG indexing failed: {e}")


@app.get('/attachments/{attachment_id}/rag/retrieve')
async def retrieve_rag_context(
    attachment_id: str,
    section_key: str,
    section_instruction: str,
    model_name: str = "default",
    top_k: Optional[int] = None,
    text_hash: str = ""
):
    """
    Retrieve section-specific context using RAG.

    text_hash must be the value returned by the index call for the text the app is sending now; if the
    index was built from anything else (or is gone), nothing is returned.
    
    Args:
        attachment_id: Unique attachment ID
        section_key: Section key (e.g., "subjective")
        section_instruction: Full section instruction
        model_name: LLM model name for config
        top_k: Override number of chunks to retrieve
        
    Returns:
        {chunks: [...], total_tokens: int, retrieval_time_s: float}
    """
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    
    entry = attachment_cache[attachment_id]
    
    # Check if RAG is ready
    rag_status = entry.get('rag_status')
    if rag_status != 'completed':
        raise HTTPException(
            status_code=400,
            detail=f"RAG not ready (status: {rag_status})"
        )
    if not text_hash or text_hash != entry.get('rag_text_hash'):
        raise HTTPException(status_code=409, detail="index_out_of_date")
    
    try:
        from services.rag.retriever import get_section_context, format_rag_chunks
        
        # Retrieve chunks
        result = get_section_context(
            attachment_id,
            section_key,
            section_instruction,
            model_name,
            top_k
        )
        
        # Format chunks as plain text for response
        chunks_data = []
        for chunk in result.get('chunks', []):
            chunks_data.append({
                'text': chunk.text,
                'page': chunk.page,
                'score': chunk.score,
                'chunk_id': chunk.chunk_id,
                'heading': chunk.heading
            })
        
        return {
            'chunks': chunks_data,
            'total_tokens': result.get('total_tokens', 0),
            'retrieval_time_s': result.get('retrieval_time_s', 0),
            'section_key': section_key
        }
        
    except Exception as e:
        if e.__class__.__name__ == 'EmbeddingModelMissing':
            raise HTTPException(status_code=409, detail="embedding_model_missing")
        logger.error(f"RAG retrieval failed: {e.__class__.__name__}")
        raise HTTPException(status_code=500, detail=f"RAG retrieval failed: {e}")


@app.get('/attachments/{attachment_id}/rag/status')
async def get_rag_status(attachment_id: str):
    """
    Get RAG status for an attachment.
    
    Returns:
        {rag_ready: bool, chunks: int, tokens: int, status: str}
    """
    if attachment_id not in attachment_cache:
        raise HTTPException(status_code=404, detail="Attachment not found")
    
    entry = attachment_cache[attachment_id]
    rag_data = entry.get('rag', {})
    
    return {
        'rag_ready': rag_data.get('rag_ready', False),
        'chunks': rag_data.get('chunks', 0),
        'tokens': rag_data.get('tokens', 0),
        'status': entry.get('rag_status', 'not_started'),
        'error': entry.get('rag_error'),
        'reason': rag_data.get('reason'),
        'scope': entry.get('rag_scope', 'attachment')
    }


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(
        app,
        host='127.0.0.1',
        port=PORT,
        log_config=None,
        access_log=False,
    )
