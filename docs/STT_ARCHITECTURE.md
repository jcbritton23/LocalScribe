# LocalScribe Speech-to-Text Architecture

This document describes the current STT architecture after the cross-platform sidecar/runtime rework.

## Current Production Design

LocalScribe uses one attachments sidecar for all speech and attachment processing.

- Sidecar host: `packages/attachments/server/main.py`
- Default port: `43319`
- Auth: sidecar token header enforced by the desktop shell
- CORS: restricted to approved localhost origins

## STT Paths

### Live Dictation

- Transport: WebSocket
- Endpoint: `/stt/live`
- Runtime owner: attachments sidecar
- Intended model path: bundled/local Whisper.cpp assets coordinated by the sidecar

### Audio Attachments / Session Transcription

- Transport: HTTP
- Endpoints under the attachments service
- Runtime owner: attachments sidecar
- Audio decoding: FFmpeg
- OCR/table extraction remains in the same sidecar process family

## Supported Runtime Components

- `pywhispercpp`
- bundled `whisper-cli`
- bundled or staged Whisper model files resolved by the shell/sidecar
- FFmpeg for decode/transcode
- Tesseract for OCR-backed document flows

## Explicitly Outdated Architecture Notes

The following are not the current production design and should not be reintroduced into docs:

- Vosk as the fixed live-dictation engine
- Faster-Whisper as the primary packaged STT runtime
- Separate production STT engines split across multiple localhost services

Older or experimental paths may still exist in the repo, but the production packaging model is the unified attachments sidecar.

## Shell Responsibilities

`app/src-tauri/src/main.rs` is responsible for:

- resolving staged runtime roots
- locating bundled `whisper-cli` and model files
- launching/supervising the attachments sidecar
- injecting sidecar auth and runtime environment variables
- restarting the sidecar when auth or liveness checks fail

## Packaging Requirements

### Windows

- `app/bin/whispercpp/win-x64/*`
- `app/bin/ffmpeg/win-x64/*`
- `app/runtime/python/win-x64/*`
- `app/runtime/sidecars/win-x64/*`

### macOS

- `app/bin/whispercpp/mac-universal/*` or split arch payloads
- `app/bin/ffmpeg/mac-universal/*` or split arch payloads
- `app/runtime/python/mac-*/*`
- `app/runtime/sidecars/mac-*/*`

## Verification

Windows:

```powershell
pnpm -C app check:binary-policy
pnpm -C app verify:python:runtime:win
```

macOS:

```bash
pnpm -C app verify:python:runtime:mac
```

If these checks fail, do not assume the packaged STT flow is production-ready.
