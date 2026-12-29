#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="$ROOT/app"
ATTACHMENTS_SCRIPT="$ROOT/packages/attachments/server/start.py"
LOG_DIR="$ROOT/.runlogs"
ATTACHMENTS_LOG="$LOG_DIR/attachments.log"
ATTACHMENTS_LOG_ALIAS="$LOG_DIR/attachments_server.log"

RUNTIME_PY=""
if [[ -x "$APP_DIR/runtime/python/mac-universal/bin/python3" ]]; then
  RUNTIME_PY="$APP_DIR/runtime/python/mac-universal/bin/python3"
elif [[ "$(uname -m)" == "arm64" && -x "$APP_DIR/runtime/python/mac-arm64/bin/python3" ]]; then
  RUNTIME_PY="$APP_DIR/runtime/python/mac-arm64/bin/python3"
elif [[ -x "$APP_DIR/runtime/python/mac-x64/bin/python3" ]]; then
  RUNTIME_PY="$APP_DIR/runtime/python/mac-x64/bin/python3"
fi

if [[ -n "$RUNTIME_PY" ]]; then
  PYTHON_BIN="${PYTHON_BIN:-$RUNTIME_PY}"
else
  PYTHON_BIN="${PYTHON_BIN:-python3}"
fi

ATTACHMENTS_PY="$PYTHON_BIN"
if [[ -x "$ROOT/packages/attachments/server/.venv/bin/python" ]]; then
  ATTACHMENTS_PY="$ROOT/packages/attachments/server/.venv/bin/python"
fi

mkdir -p "$LOG_DIR"
ln -sfn "$(basename "$ATTACHMENTS_LOG")" "$ATTACHMENTS_LOG_ALIAS"

if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  echo "Error: $PYTHON_BIN not found. Install Python 3 and retry."
  exit 1
fi

# Finder-launched .command sessions often have a minimal PATH.
export PATH="$HOME/Library/pnpm:/opt/homebrew/bin:/usr/local/bin:$PATH"

PNPM_CMD=("pnpm")
if ! command -v pnpm >/dev/null 2>&1; then
  if command -v corepack >/dev/null 2>&1; then
    PNPM_CMD=("corepack" "pnpm")
  else
    echo "Error: pnpm not found. Install/enable pnpm and retry."
    echo "Tip: corepack enable && corepack prepare pnpm@latest --activate"
    exit 1
  fi
fi

export VITE_ATTACHMENTS_PORT="${VITE_ATTACHMENTS_PORT:-43319}"
export SPAWN_ATTACHMENTS_SIDECAR=0
export SPARKLE_FRAMEWORK_PATH="$ROOT/app/src-tauri/sparkle-bin"
if [[ -n "$RUNTIME_PY" ]]; then
  export LOCALSCRIBE_PYTHON_PATH="$RUNTIME_PY"
fi

PIDS=()

cleanup() {
  echo
  echo "Stopping LocalScribe dev services..."
  for pid in "${PIDS[@]:-}"; do
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT INT TERM

cd "$ROOT"

echo "Using Python runtime: $PYTHON_BIN"
echo "Attachments sidecar log: $ATTACHMENTS_LOG"

echo "Starting attachments sidecar on port $VITE_ATTACHMENTS_PORT (python: $ATTACHMENTS_PY)..."
"$ATTACHMENTS_PY" "$ATTACHMENTS_SCRIPT" >"$ATTACHMENTS_LOG" 2>&1 &
PIDS+=("$!")

echo "Starting Vite dev server on port 5173..."
(
  cd "$APP_DIR"
  "${PNPM_CMD[@]}" dev
) >"$LOG_DIR/vite.log" 2>&1 &
PIDS+=("$!")

sleep 3

if ! lsof -nP -iTCP:"$VITE_ATTACHMENTS_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Warning: attachments sidecar is not listening on $VITE_ATTACHMENTS_PORT."
  echo "Check $ATTACHMENTS_LOG for startup errors."
fi

if ! curl -sf "http://127.0.0.1:${VITE_ATTACHMENTS_PORT}/stt/probe" >/dev/null 2>&1; then
  echo "Warning: attachments STT probe failed on $VITE_ATTACHMENTS_PORT (/stt/probe)."
  echo "Check $ATTACHMENTS_LOG for startup errors."
fi

if ! curl -sf "http://127.0.0.1:${VITE_ATTACHMENTS_PORT}/v1/models/root" >/dev/null 2>&1; then
  echo "Warning: attachments model-management probe failed on $VITE_ATTACHMENTS_PORT (/v1/models/root)."
  echo "Check $ATTACHMENTS_LOG for startup errors."
fi

echo "Launching Tauri window..."
cd "$APP_DIR"
"${PNPM_CMD[@]}" tauri:dev
