#!/bin/bash
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $(basename "$0") <app-bundle-path> <dmg-path> [volume-name]"
  exit 1
fi

APP_BUNDLE="$1"
DMG_PATH="$2"
VOLUME_NAME="${3:-$(basename "$APP_BUNDLE" .app)}"
VERIFY_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/verify-macos-bundle-signing.sh"
STAGE_ROOT="$(mktemp -d)"
RW_DMG="$STAGE_ROOT/stage.dmg"
MOUNT_POINT="$STAGE_ROOT/mount"
ATTACHED_DEVICE=""

cleanup() {
  if [[ -n "$ATTACHED_DEVICE" ]]; then
    hdiutil detach "$ATTACHED_DEVICE" >/dev/null 2>&1 || true
    ATTACHED_DEVICE=""
  fi
  rm -rf "$STAGE_ROOT"
}

trap cleanup EXIT

if [[ ! -d "$APP_BUNDLE" ]]; then
  echo "Missing app bundle: $APP_BUNDLE"
  exit 1
fi

mkdir -p "$(dirname "$DMG_PATH")"
rm -f "$DMG_PATH"

APP_SIZE_KB="$(du -sk "$APP_BUNDLE" | awk '{print $1}')"
IMAGE_SIZE_KB=$((APP_SIZE_KB + APP_SIZE_KB / 5 + 102400))

mkdir -p "$MOUNT_POINT"
hdiutil create -size "${IMAGE_SIZE_KB}k" -fs HFS+ -volname "$VOLUME_NAME" -ov "$RW_DMG" >/dev/null
ATTACHED_DEVICE="$(hdiutil attach -nobrowse -mountpoint "$MOUNT_POINT" "$RW_DMG" | awk '/^\/dev\// { print $1; exit }')"

if [[ -z "$ATTACHED_DEVICE" ]]; then
  echo "Failed to attach writable DMG staging image." >&2
  exit 1
fi

ditto "$APP_BUNDLE" "$MOUNT_POINT/$(basename "$APP_BUNDLE")"
ln -s /Applications "$MOUNT_POINT/Applications"
hdiutil detach "$ATTACHED_DEVICE" >/dev/null
ATTACHED_DEVICE=""
hdiutil convert "$RW_DMG" -format UDZO -o "$DMG_PATH" >/dev/null

if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  codesign --force --timestamp --sign "${APPLE_SIGNING_IDENTITY}" "$DMG_PATH"
else
  codesign --force --sign - "$DMG_PATH" >/dev/null 2>&1 || true
fi

bash "$VERIFY_SCRIPT" "$APP_BUNDLE" --dmg "$DMG_PATH"
