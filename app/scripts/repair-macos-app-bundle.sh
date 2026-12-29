#!/bin/bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $(basename "$0") <app-bundle-path>"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_BUNDLE="$1"
RESOURCES_UP_ROOT="${APP_BUNDLE}/Contents/Resources/_up_"
SIDECARS_ROOT="${RESOURCES_UP_ROOT}/runtime/sidecars"
BIN_ROOT="${RESOURCES_UP_ROOT}/bin"
QPDF_ROOT="${RESOURCES_UP_ROOT}/qpdf"
LLAMA_ROOT="${RESOURCES_UP_ROOT}/llama"
SIGN_SCRIPT="${SCRIPT_DIR}/sign-macos-resource-trees.sh"
VERIFY_SCRIPT="${SCRIPT_DIR}/verify-macos-bundle-signing.sh"
ENTITLEMENTS_FILE="${APP_DIR}/src-tauri/macos/entitlements.plist"

if [[ ! -d "${APP_BUNDLE}/Contents/Resources" ]]; then
  echo "Missing app bundle resources: ${APP_BUNDLE}"
  exit 1
fi

copy_tree() {
  local src="$1"
  local dst="$2"
  [[ -d "$src" ]] || return 0
  rm -rf "$dst"
  mkdir -p "$(dirname "$dst")"
  ditto "$src" "$dst"
}

rm -rf "${RESOURCES_UP_ROOT}/runtime/python"
rm -rf "${SIDECARS_ROOT}/mac-arm64" "${SIDECARS_ROOT}/mac-x64"
rm -rf "${SIDECARS_ROOT}/mac-universal/backend"
rm -rf "${BIN_ROOT}/whispercpp/mac-arm64" "${BIN_ROOT}/whispercpp/mac-x64"
rm -rf "${BIN_ROOT}/ffmpeg/mac-arm64" "${BIN_ROOT}/ffmpeg/mac-x64"
rm -rf "${QPDF_ROOT}/mac-arm64" "${QPDF_ROOT}/mac-x64"
rm -rf "${LLAMA_ROOT}/mac-arm64-metal" "${LLAMA_ROOT}/mac-x64-metal"

copy_tree "${APP_DIR}/runtime/sidecars/mac-universal/attachments" "${SIDECARS_ROOT}/mac-universal/attachments"
copy_tree "${APP_DIR}/bin/whispercpp/mac-universal" "${BIN_ROOT}/whispercpp/mac-universal"
copy_tree "${APP_DIR}/bin/ffmpeg/mac-universal" "${BIN_ROOT}/ffmpeg/mac-universal"
copy_tree "${APP_DIR}/bin/tesseract/mac-universal" "${BIN_ROOT}/tesseract/mac-universal"
copy_tree "${APP_DIR}/qpdf/mac-universal" "${QPDF_ROOT}/mac-universal"
copy_tree "${APP_DIR}/llama/mac-universal" "${LLAMA_ROOT}/mac-universal"

bash "$SIGN_SCRIPT" \
  "${SIDECARS_ROOT}/mac-universal" \
  "${BIN_ROOT}/whispercpp/mac-universal" \
  "${BIN_ROOT}/ffmpeg/mac-universal" \
  "${BIN_ROOT}/tesseract/mac-universal" \
  "${QPDF_ROOT}/mac-universal" \
  "${LLAMA_ROOT}/mac-universal"

EXECUTABLE_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "${APP_BUNDLE}/Contents/Info.plist")"
MAIN_BINARY="${APP_BUNDLE}/Contents/MacOS/${EXECUTABLE_NAME}"

xcrun codesign --remove-signature "$MAIN_BINARY" >/dev/null 2>&1 || true
xcrun codesign --remove-signature "$APP_BUNDLE" >/dev/null 2>&1 || true

if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  codesign --force --timestamp --options runtime --entitlements "$ENTITLEMENTS_FILE" --sign "${APPLE_SIGNING_IDENTITY}" "$MAIN_BINARY"
  codesign --force --timestamp --options runtime --entitlements "$ENTITLEMENTS_FILE" --sign "${APPLE_SIGNING_IDENTITY}" "$APP_BUNDLE"
else
  codesign --force --sign - "$MAIN_BINARY" >/dev/null 2>&1 || true
  codesign --force --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true
fi

codesign --verify --deep --strict "$APP_BUNDLE"
bash "$VERIFY_SCRIPT" "$APP_BUNDLE"
