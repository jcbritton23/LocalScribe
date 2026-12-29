"""Run Tesseract through pipes, so pictures of client records are never written to disk.

pytesseract saves each picture and its result as temporary files.
"""
import io
import os
import shlex
import shutil
import subprocess
from typing import Any, Dict, List, Optional

_COLUMNS = ("level", "page_num", "block_num", "par_num", "line_num", "word_num", "left", "top", "width", "height", "conf")


def _png(img) -> bytes:
    if img.mode in ("RGBA", "LA", "PA") or "transparency" in img.info:
        from PIL import Image
        rgba = img.convert("RGBA")
        flat = Image.new("RGB", rgba.size, (255, 255, 255))
        flat.paste(rgba, mask=rgba.getchannel("A"))
        img = flat
    elif img.mode not in ("1", "L", "RGB"):
        img = img.convert("RGB")
    out = io.BytesIO()
    options = {"dpi": img.info["dpi"]} if img.info.get("dpi") else {}
    img.save(out, format="PNG", compress_level=1, **options)
    return out.getvalue()


def _hidden_window() -> Dict[str, Any]:
    return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if os.name == "nt" else {}


def _run(img, config: str, command: Optional[str], extra: List[str]) -> str:
    command = command or (os.environ.get("LOCALSCRIBE_TESSERACT_CMD") or "").strip() or shutil.which("tesseract")
    if not command:
        raise RuntimeError("no_ocr")
    result = subprocess.run([command, "stdin", "stdout", *shlex.split(config or ""), *extra],
                            input=_png(img), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=300, **_hidden_window())
    if result.returncode != 0:
        raise RuntimeError(f"tesseract exited with code {result.returncode}")
    return result.stdout.decode("utf-8", errors="replace").replace("\r\n", "\n")


def run_tesseract(img, config: str = "", command: Optional[str] = None) -> str:
    """The text of a picture."""
    return _run(img, config, command, [])


def run_tesseract_words(img, config: str = "", command: Optional[str] = None) -> Dict[str, List[Any]]:
    """One entry per word, with its position, line and how sure Tesseract is."""
    table: Dict[str, List[Any]] = {name: [] for name in (*_COLUMNS, "text")}
    for line in _run(img, config, command, ["-c", "tessedit_create_tsv=1"]).split("\n")[1:]:
        cells = line.split("\t", 11)
        if len(cells) < 11:
            continue
        for name, cell in zip(_COLUMNS, cells):
            table[name].append(float(cell) if name == "conf" else int(cell))
        table["text"].append(cells[11] if len(cells) > 11 else "")
    return table
