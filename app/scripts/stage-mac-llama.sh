#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_DIR="${APP_DIR}/llama/mac-universal"
OUT_BIN="${OUT_DIR}/llama-server"
OUT_VERSION="${OUT_DIR}/VERSION.json"

usage() {
  cat <<USAGE
Usage:
  $(basename "$0") <universal-llama-server>
  $(basename "$0") <arm64-llama-server> <x64-llama-server>

Examples:
  $(basename "$0") ~/Downloads/llama-server-universal
  $(basename "$0") ~/bin/arm64/llama-server ~/bin/x64/llama-server
USAGE
}

if [[ "${1:-}" == "" ]]; then
  usage
  exit 1
fi

mkdir -p "$OUT_DIR"

if [[ $# -eq 1 ]]; then
  cp "$1" "$OUT_BIN"
elif [[ $# -eq 2 ]]; then
  if ! command -v lipo >/dev/null 2>&1; then
    echo "Error: lipo not found (Xcode command line tools required)."
    exit 1
  fi

  arm_bin="$1"
  x64_bin="$2"
  arm_dir="$(cd "$(dirname "$arm_bin")" && pwd)"
  x64_dir="$(cd "$(dirname "$x64_bin")" && pwd)"

  lipo -create "$arm_bin" "$x64_bin" -output "$OUT_BIN"

  while IFS= read -r lib; do
    [[ -z "$lib" ]] && continue
    lipo -create "$arm_dir/$lib" "$x64_dir/$lib" -output "$OUT_DIR/$lib"
  done < <(
    comm -12 \
      <(find "$arm_dir" -maxdepth 1 -type f -name '*.dylib' -exec basename {} \; | sort) \
      <(find "$x64_dir" -maxdepth 1 -type f -name '*.dylib' -exec basename {} \; | sort)
  )

  if [[ -f "$arm_dir/libggml-metal.0.9.7.dylib" ]]; then
    cp "$arm_dir/libggml-metal.0.9.7.dylib" "$OUT_DIR/libggml-metal.0.9.7.dylib"
  fi

  for f in "$OUT_DIR"/*.dylib; do
    base="$(basename "$f")"
    if [[ "$base" =~ ^(lib[[:alnum:]-]+\.[0-9]+)\..*\.dylib$ ]]; then
      link="${BASH_REMATCH[1]}.dylib"
      ln -sf "$base" "$OUT_DIR/$link"
    fi
  done
else
  usage
  exit 1
fi

chmod +x "$OUT_BIN"

VERSION_TEXT="$($OUT_BIN --version 2>&1 || true)"
if [[ -z "$VERSION_TEXT" ]]; then
  VERSION_TEXT="unknown"
fi
ESCAPED_VERSION_TEXT="$(printf '%s' "$VERSION_TEXT" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read())[1:-1])')"

cat > "$OUT_VERSION" <<JSON
{
  "source": "manual-stage",
  "platform": "mac-universal",
  "captured_at": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")",
  "version_output": "$ESCAPED_VERSION_TEXT"
}
JSON

echo "Staged mac llama-server: $OUT_BIN"
echo "Wrote metadata: $OUT_VERSION"
