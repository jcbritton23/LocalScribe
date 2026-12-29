# LocalScribe Dependencies

Current production dependency reference for the cross-platform desktop build.

This document focuses on what the packaged app actually depends on now, not on retired architecture notes.

## Production Dependency Shape

- Frontend/UI: `app/` plus workspace package `packages/ui`
- Desktop shell: `app/src-tauri`
- Native LLM runtime: bundled `llama-server`
- Attachments sidecar: Python executable built from `packages/attachments/server`
- Staged Python runtime: build input for the compiled attachments sidecar and troubleshooting when needed

## 1. Node / pnpm

Primary manifests:

- `package.json`
- `app/package.json`
- `packages/ui/package.json`

### Production app dependencies

From `app/package.json`:

- `@choochmeque/tauri-plugin-biometry-api`
- `@radix-ui/react-tabs`
- `@tauri-apps/api`
- `@tauri-apps/plugin-dialog`
- `@tauri-apps/plugin-fs`
- `@tauri-apps/plugin-http`
- `@tauri-apps/plugin-shell`
- `@wcj/html-to-markdown`
- `html2pdf.js`
- `jspdf`
- `lucide-react`
- `markdown-it`
- `mobx`
- `mobx-react-lite`
- `pdfjs-dist`
- `react`
- `react-dom`
- `react-router-dom`
- `recharts`
- `tauri-plugin-clipboard-x-api`

### Workspace package

`packages/ui/package.json`:

- runtime dependency: `lucide-react`
- peer dependencies: `react`, `react-dom`

### Root tooling

Root `package.json` contains workspace tooling and release/audit scripts, including:

- `check:deps:lockfile`
- `check:deps:audit`
- `report:licenses`
- `report:sbom`
- `prebundle:check`

## 2. Rust / Cargo

Manifest:

- `app/src-tauri/Cargo.toml`

### Core production crates

- `tauri`
- `tauri-build`
- `serde`
- `serde_json`
- `tokio`
- `reqwest`
- `chrono`
- `uuid`
- `dirs`
- `tempfile`
- `cpal`
- `lazy_static`

### Security / storage

- `aes-gcm`
- `pbkdf2`
- `sha2`
- `rand`
- `base64`
- `keyring`

### Tauri plugins

- `tauri-plugin-biometry`
- `tauri-plugin-clipboard-x`
- `tauri-plugin-dialog`
- `tauri-plugin-fs`
- `tauri-plugin-http`
- `tauri-plugin-shell`
- `tauri-plugin-single-instance`
- `tauri-plugin-store`

### Platform-specific crates

Windows:

- `windows`
- `winreg`
- `keyring` with `windows-native`

## 3. Attachments Sidecar Python Dependencies

Primary production Python manifest:

- `packages/attachments/server/requirements.txt`

Optional RAG extension:

- `packages/attachments/server/requirements-rag.txt`

### Core API/runtime

- `fastapi`
- `uvicorn[standard]`
- `websockets`
- `wsproto`
- `pydantic`
- `python-multipart`
- `requests`
- `huggingface_hub`

### Documents / OCR / tables

- `pypdfium2`
- `Pillow`
- `pdfplumber`
- `camelot-py`
- `python-docx`
- `pytesseract`
- `fastexcel`
- `pandas`
- `numpy`
- `opencv-python-headless`

### Audio / STT

- `pywhispercpp`
- `psutil`

### Optional RAG

- `fastembed`
- `onnxruntime`
- `faiss-cpu`
- `nltk`

The intended workflow is layered, not monolithic:

- install `requirements.txt` for the base attachments runtime
- install `requirements-rag.txt` when Smart Retrieval / note-scoped RAG must function
- apply the same dependency split on Windows and macOS
- do not share `packages/attachments/server/.venv` across platforms

## 4. Bundled Runtime Assets

These are production dependencies even though they are not installed through npm or pip:

### Windows

- `app/llama/win-x64-vulkan/*`
- `app/bin/ffmpeg/win-x64/*`
- `app/bin/whispercpp/win-x64/*`
- `app/qpdf/win-x64/*`
- `app/runtime/python/win-x64/*`
- `app/runtime/sidecars/win-x64/*`

The production-required compiled sidecar is the attachments sidecar. A deprecated backend sidecar may still exist in the repo or old staged payloads, but it is no longer required by the release gate.

### macOS

- `app/llama/mac-universal/*` or split `mac-arm64-metal` plus `mac-x64-metal`
- `app/bin/ffmpeg/mac-universal/*` or split `mac-arm64` plus `mac-x64`
- `app/bin/whispercpp/mac-universal/*` or split `mac-arm64` plus `mac-x64`
- `app/qpdf/mac-universal/*` or split `mac-arm64/*` plus `mac-x64/*`
- build-time Python inputs under `app/runtime/python/mac-arm64/*` plus `app/runtime/python/mac-x64/*`
- optional manual universal build input under `app/runtime/python/mac-universal/*`
- release sidecar output under `app/runtime/sidecars/mac-universal/*`
- intermediate sidecar build outputs under `app/runtime/sidecars/mac-arm64/*` and `app/runtime/sidecars/mac-x64/*`

For macOS, the staged Python runtimes are build inputs. The shipped release artifact is the compiled sidecar under `app/runtime/sidecars/*`, not a full raw Python runtime.

### External system dependency

- Tesseract OCR must be installed separately by the user/machine

## 5. Audit and Verification Commands

Repo root:

```powershell
pnpm -w check:deps:lockfile
pnpm -w check:deps:audit
pnpm -w report:licenses
pnpm -w report:sbom
```

App runtime checks:

```powershell
pnpm -C app check:binary-policy
pnpm -C app test:stt:runtimes
pnpm -C app verify:python:runtime:win
```

macOS:

```bash
pnpm -C app check:binary-policy
pnpm -C app test:stt:runtimes
pnpm -C app test:mac:regression
```

Use `pnpm -C app verify:python:runtime:mac` only when you intentionally stage a raw Python runtime under `app/runtime/python/mac-*`.

For full resolved trees:

```powershell
pnpm list -r --depth=Infinity
cd app/src-tauri; cargo tree -e no-dev
```

For Python runtime inspection, use the staged runtime or the sidecar build environment that matches the target package.

For day-to-day development, treat the layered attachments runtime as the default expectation whenever you are validating attachments retrieval behavior. Windows and macOS should mirror each other here: same sidecar features, same dependency split, different staged binaries only.
