# LocalScribe Architecture

## High-Level Shape

LocalScribe is a cross-platform desktop application built as:

- React frontend in `app/src`
- Tauri desktop shell in `app/src-tauri`
- Native local LLM runtime launched directly from the shell
- One attachments sidecar for documents, OCR, STT, and optional RAG

## Runtime Boundaries

### Desktop Shell

Owns:

- application lifecycle
- secure storage and compliance log commands
- model scanning and native LLM startup
- runtime asset discovery across dev and packaged layouts
- sidecar supervision and sidecar auth token generation
- platform-specific native integrations

### Native LLM Runtime

Owned by `app/src-tauri/src/llm/*`.

Primary production behavior:

- Windows: bundled Vulkan `llama-server`
- macOS: bundled Metal or CPU `llama-server`
- Legacy Python LLM code is archive-only, not part of the live runtime path
- Python LLM fallback is opt-in only for troubleshooting

### Attachments Sidecar

Owned by `packages/attachments/server/*`.

Responsibilities:

- attachment upload/prepare/status flows
- PDF, DOCX, spreadsheet, and HTML extraction
- OCR
- live dictation and audio transcription endpoints
- optional RAG indexing and retrieval

## Cross-Platform Runtime Layout

### Windows

- `app/llama/win-x64-vulkan`
- `app/bin/ffmpeg/win-x64`
- `app/bin/whispercpp/win-x64`
- `app/qpdf/win-x64`
- `app/runtime/python/win-x64`
- `app/runtime/sidecars/win-x64`

### macOS

Universal or split-arch payloads are supported:

- `app/llama/mac-universal` or `mac-arm64-metal` plus `mac-x64-metal`
- `app/bin/ffmpeg/mac-universal` or `mac-arm64` plus `mac-x64`
- `app/bin/whispercpp/mac-universal` or `mac-arm64` plus `mac-x64`
- `app/qpdf/mac-universal` or `app/qpdf/mac-arm64` plus `app/qpdf/mac-x64`
- build-time Python input at `app/runtime/python/mac-arm64` plus `app/runtime/python/mac-x64`
- optional manual universal2 build input at `app/runtime/python/mac-universal`
- release sidecar outputs at `app/runtime/sidecars/mac-arm64`, `app/runtime/sidecars/mac-x64`, and merged `app/runtime/sidecars/mac-universal`

## Build/Release Flow

1. Stage platform build inputs when a compiled sidecar build needs them.
2. Install sidecar dependencies into that build-time Python environment.
3. On macOS release builds, rebuild `mac-arm64` and `mac-x64` sidecars and merge them into `mac-universal`.
4. Run binary/runtime verification.
5. Package with Tauri using the platform-specific config overlay.

For the one-DMG macOS release path, the intended output is a universal app bundle plus a merged universal compiled attachments sidecar. The staged Python runtimes are build inputs only, not part of the shipped architecture.

## Dev Entry Points

- macOS: `scripts/start_macos.sh`
- Windows: `scripts/start_windows.ps1` (runs `pnpm tauri:dev`)
- Frontend only: `pnpm --dir app dev` (no native runtime; model and attachments features need the sidecar)

## Important Non-Goals

- Do not treat legacy Python LLM code as part of the live production inference architecture.
- Do not assume dev mode and packaged mode resolve runtime assets the same way.
- Do not copy runtime payloads blindly between Windows and macOS without preservation rules.
