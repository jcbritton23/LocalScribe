# Third-Party Licenses

LocalScribe's own source is licensed under the Apache License 2.0 (see `LICENSE` and `NOTICE`). This file lists third-party software and models it uses and the licenses they carry. It was checked against the lock files and manifests in this repository on 2026-12-29 and is not legal advice. Re-run the commands under "How this was checked" when dependencies change.

## Items that need attention

| Item | License | What it means |
| --- | --- | --- |
| FFmpeg (staged by you, run as a separate program) | LGPL-2.1-or-later when built without `--enable-gpl` | `scripts/build_ffmpeg_macos_lgpl.sh` builds with GPL and nonfree disabled and refuses a binary that reports `--enable-gpl` or `--enable-nonfree`. A GPL build of FFmpeg must not be shipped with LocalScribe. If you distribute FFmpeg, provide its source and license text. |
| `opencv-python-headless` wheel (Python sidecar) | Apache-2.0, with a bundled FFmpeg library (`libavcodec`) under LGPL-2.1 | The wheel carries its own third-party notice file. Keep that notice with any distributed sidecar. |
| `certifi`, `tqdm` (Python, transitive) | MPL-2.0 (`tqdm`: MPL-2.0 AND MIT) | File-level copyleft. Fine to ship unmodified; changes to those files must be shared under MPL-2.0. |
| `cssparser`, `cssparser-macros`, `selectors`, `dtoa-short`, `option-ext` (Rust, transitive via Tauri) | MPL-2.0 | Same as above. |
| `dompurify` (JavaScript) | MPL-2.0 OR Apache-2.0 | Used under Apache-2.0. |
| `PyInstaller` (build tool for the sidecar) | GPL-2.0-or-later with a bootloader exception | The exception allows the frozen application to be distributed under any license. PyInstaller itself is not shipped. |
| `r-efi` (Rust, transitive) | MIT OR Apache-2.0 OR LGPL-2.1-or-later | Used under MIT or Apache-2.0. |
| `caniuse-lite` (JavaScript, build-time only) | CC-BY-4.0 | Data used by build tools; not shipped in the app. |
| Language and speech models | Their own licenses | Downloaded by the user at run time and not part of this repository. See below. |

No GPL, AGPL, or non-commercial licensed package was found in the JavaScript lock file or the resolved Rust dependency graph. The Python sidecar's declared requirements are permissive (below).

## JavaScript (pnpm)

All 200+ production packages in the lock file are MIT, ISC, BSD-2/3-Clause, Apache-2.0, or dual-licensed combinations of those, plus `argparse` (Python-2.0, permissive), `pako` (MIT AND Zlib), and `victory-vendor` (MIT AND ISC). Direct dependencies of `app`:

| Package | License |
| --- | --- |
| react, react-dom, react-router-dom | MIT |
| @tauri-apps/api, @tauri-apps/plugin-dialog, -fs, -http, -shell | MIT OR Apache-2.0 |
| @choochmeque/tauri-plugin-biometry-api, tauri-plugin-clipboard-x-api | MIT |
| @radix-ui/react-tabs, mobx, mobx-react-lite, recharts, markdown-it, @wcj/html-to-markdown, html2pdf.js, jspdf | MIT |
| lucide-react | ISC |
| pdfjs-dist | Apache-2.0 |

## Rust (Cargo)

649 crates in `Cargo.lock` (all target platforms). Licenses are MIT, Apache-2.0, or both for the large majority; the rest are BSD-2/3-Clause, ISC, Zlib, Unicode-3.0, BSL-1.0, CC0, 0BSD, CDLA-Permissive-2.0, and MPL-2.0 (listed above). Direct crates include `tauri`, `tauri-plugin-*` (MIT OR Apache-2.0), `tauri-plugin-biometry` (MIT, vendored in `app/src-tauri/vendor/tauri-plugin-biometry` with its LICENSE), `keyring`, `aes-gcm`, `pbkdf2`, `sha2`, `tokio`, `reqwest`, `serde`, `chrono`, `cpal`.

## Python (attachments sidecar)

Declared in `packages/attachments/server/requirements.txt` and `requirements-rag.txt`:

| Package | License |
| --- | --- |
| fastapi, pydantic, pandas*, python-docx, pdfplumber, camelot-py, fastexcel, pywhispercpp, onnxruntime, faiss-cpu, wsproto | MIT (*pandas: BSD-3-Clause) |
| uvicorn, websockets, numpy, psutil | BSD-3-Clause |
| requests, huggingface_hub, python-multipart, pytesseract, fastembed, nltk, opencv-python-headless | Apache-2.0 |
| pypdfium2 | BSD-3-Clause and Apache-2.0 (PDFium) |
| Pillow | MIT-CMU (HPND-style) |

Transitive packages seen in a development environment (not exhaustive) are MIT, BSD, Apache-2.0, ISC, PSF, MPL-2.0 (certifi, tqdm), or the PyInstaller build tool noted above. Note that `chardet` was LGPL-2.1 before version 7; version 7.0.1 (MIT) was installed, but `camelot-py` does not pin it.

`beautifulsoup4` (MIT) is imported by `services/text_table_parser.py` but is not listed in `requirements.txt`; add it if you use that code path.

## Models and runtimes you obtain separately

| Component | License | Notes |
| --- | --- | --- |
| llama.cpp (`llama-server`) | MIT | Staged by you; see README. |
| whisper.cpp and `pywhispercpp` | MIT | |
| Distil-Whisper (`distil-small.en`, `distil-medium.en`) | MIT (per the upstream model cards; verify) | Downloaded from Hugging Face. |
| Qwen3.5 language model (quantized GGUF) | Apache-2.0 (upstream Qwen license; verify the exact repository you download from) | The repository named in `routes/models.py` is the maintainer's own quantized copy. |
| Qwen3.5-4B picture add-on (`mmproj-F16.gguf`, optional) | Apache-2.0 (per the `unsloth/Qwen3.5-4B-GGUF` model card) | Downloaded from Hugging Face when the user asks, at a pinned revision, and checked against a SHA-256. |
| Tesseract OCR, with its English language file | Apache-2.0 | Built by `scripts/build_tesseract_macos.sh`; included in the Mac download. |
| Leptonica (inside Tesseract) | BSD-2-Clause | As above. |
| libpng (inside Tesseract) | libpng-2.0 | As above. |
| qpdf | Apache-2.0 | Staged by you. |
| FFmpeg | LGPL-2.1-or-later (see above) | Staged by you. |

## How this was checked

```sh
pnpm licenses list --json --prod
cargo metadata --format-version 1 --locked   # in app/src-tauri
python -c "import importlib.metadata"   # run in an existing sidecar venv, not a clean install
```
