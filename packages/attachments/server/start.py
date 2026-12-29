#!/usr/bin/env python3
"""
Startup script for LocalScribe Attachments Service (Windows-safe output).

This script prefers a local virtual environment (.venv) when present so the
attachments runtime stays isolated from global Python packages.
"""
import os
import subprocess
import sys
from pathlib import Path
from typing import Dict

# Ensure stdout/err use UTF-8 when possible to avoid codepage errors on Windows
try:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass


def _venv_python_path() -> Path:
    root = Path(__file__).resolve().parent
    if os.name == "nt":
        return root / ".venv" / "Scripts" / "python.exe"
    return root / ".venv" / "bin" / "python"


def _venv_cfg_path() -> Path:
    return Path(__file__).resolve().parent / ".venv" / "pyvenv.cfg"


def _read_pyvenv_cfg(cfg_path: Path) -> Dict[str, str]:
    data: Dict[str, str] = {}
    try:
        for raw_line in cfg_path.read_text(encoding="utf-8").splitlines():
            if "=" not in raw_line:
                continue
            key, value = raw_line.split("=", 1)
            data[key.strip().lower()] = value.strip()
    except Exception:
        return {}
    return data


def _venv_looks_foreign(cfg: Dict[str, str]) -> bool:
    if not cfg:
        return False

    candidates = [
        cfg.get("home", ""),
        cfg.get("executable", ""),
        cfg.get("command", ""),
    ]
    haystack = " | ".join(part for part in candidates if part).lower()

    if os.name == "nt":
        return (
            "/opt/homebrew/" in haystack
            or "/usr/local/" in haystack
            or "/frameworks/python.framework/" in haystack
            or ("/" in haystack and "\\users\\" not in haystack and "c:\\" not in haystack)
        )

    return (
        "\\users\\" in haystack
        or "\\python312\\python.exe" in haystack
        or "\\scripts\\python.exe" in haystack
        or (":\\" in haystack)
    )


def maybe_reexec_into_venv() -> None:
    """Re-exec into .venv python when available and not already in that venv."""
    vpy = _venv_python_path()
    if not vpy.exists():
        return

    cfg_path = _venv_cfg_path()
    cfg = _read_pyvenv_cfg(cfg_path) if cfg_path.exists() else {}
    if _venv_looks_foreign(cfg):
        print(f"Skipping foreign-platform venv metadata in {cfg_path}")
        return

    # Guard against invalid cross-platform shims (e.g., a venv copied from another OS).
    # If the venv interpreter cannot execute, keep running with the current interpreter.
    try:
        probe = subprocess.run(
            [str(vpy), "--version"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        if probe.returncode != 0:
            print(f"Skipping unusable venv interpreter: {vpy}")
            return
    except Exception:
        print(f"Skipping unusable venv interpreter: {vpy}")
        return

    current = Path(sys.executable).resolve()
    try:
        vpy_resolved = vpy.resolve()
    except OSError:
        return

    if current == vpy_resolved:
        return

    if os.environ.get("LOCALSCRIBE_ATTACHMENTS_VENV_REEXEC") == "1":
        return

    env = os.environ.copy()
    env["LOCALSCRIBE_ATTACHMENTS_VENV_REEXEC"] = "1"
    cmd = [str(vpy_resolved), __file__, *sys.argv[1:]]
    print(f"Switching to isolated attachments runtime: {vpy_resolved}")
    raise SystemExit(subprocess.call(cmd, env=env))


def check_dependencies():
    """Check if required dependencies are installed"""
    required = [
        'fastapi',
        'uvicorn',
        'pydantic',
        'websockets',
        'requests',
        'huggingface_hub',
        'multipart',
    ]
    optional = [
        'pypdfium2',
        'pdfplumber',
        'docx',
        'pytesseract',
        'camelot',
        'cv2',
        'fastexcel',
        'pywhispercpp',
        'psutil',
    ]
    rag_optional = [
        'fastembed',
        'onnxruntime',
        'faiss',
    ]

    print("Checking dependencies...")

    missing_required = []
    missing_optional = []
    missing_rag = []

    for dep in required:
        try:
            __import__(dep)
            print(f" ok  {dep}")
        except ImportError:
            missing_required.append(dep)
            print(f" ERR {dep} (required)")

    for dep in optional:
        try:
            if dep == 'pypdfium2':
                import pypdfium2  # noqa: F401
            elif dep == 'pdfplumber':
                import pdfplumber  # noqa: F401
            elif dep == 'docx':
                from docx import Document  # noqa: F401
            elif dep == 'pytesseract':
                import pytesseract  # noqa: F401
            elif dep == 'camelot':
                import camelot  # noqa: F401
            elif dep == 'cv2':
                import cv2  # noqa: F401
            elif dep == 'fastexcel':
                import fastexcel  # noqa: F401
            elif dep == 'pywhispercpp':
                import pywhispercpp  # noqa: F401
            elif dep == 'psutil':
                import psutil  # noqa: F401
            print(f" ok  {dep} (optional)")
        except ImportError:
            missing_optional.append(dep)
            print(f" miss {dep} (optional)")

    for dep in rag_optional:
        try:
            if dep == 'fastembed':
                import fastembed  # noqa: F401
            elif dep == 'onnxruntime':
                import onnxruntime  # noqa: F401
            elif dep == 'faiss':
                import faiss  # noqa: F401
            print(f" ok  {dep} (rag)")
        except ImportError:
            missing_rag.append(dep)
            print(f" miss {dep} (rag)")

    if missing_required:
        print(f"\nMissing required dependencies: {', '.join(missing_required)}")
        print("Install with: pip install -r requirements.txt")
        return False

    if missing_optional:
        print(f"\nMissing optional dependencies: {', '.join(missing_optional)}")
        print("Some features may not work. Install as needed.")

    if missing_rag:
        print(f"\nMissing RAG dependencies: {', '.join(missing_rag)}")
        print("Attachment upload/extraction can still run, but Smart Retrieval / note-scoped RAG indexing will fail.")
        print("Install with: pip install -r requirements-rag.txt")

    return True


def main():
    """Main startup function"""
    maybe_reexec_into_venv()

    print("Starting LocalScribe Attachments Service")
    print("=" * 50)

    if not check_dependencies():
        sys.exit(1)

    print("\nStarting FastAPI server...")

    # Get port from environment or use default
    port = os.getenv('VITE_ATTACHMENTS_PORT', '43319')
    # macOS + uvloop + native extensions can be less stable under heavy STT workloads.
    # Default to asyncio loop on macOS; allow override via env for benchmarking.
    if os.getenv('LOCALSCRIBE_UVICORN_LOOP'):
        uvicorn_loop = os.getenv('LOCALSCRIBE_UVICORN_LOOP', 'auto')
    elif sys.platform == 'darwin':
        uvicorn_loop = 'asyncio'
    else:
        uvicorn_loop = 'auto'
    print(f"Service will run on http://127.0.0.1:{port}")
    print(f"Uvicorn loop mode: {uvicorn_loop}")

    try:
        # Import and run the main app
        from main import app
        import uvicorn

        print("\nService ready. Press Ctrl+C to stop.")

        uvicorn.run(
            app,
            host='127.0.0.1',
            port=int(port),
            log_level='info',
            loop=uvicorn_loop,
        )

    except KeyboardInterrupt:
        print("\nService stopped by user")
    except Exception as e:
        print(f"\nFailed to start service: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
