#!/bin/bash
set -euo pipefail

usage() {
  echo "Usage: $(basename "$0") <app-bundle-path> [--dmg <dmg-path>]"
}

if [[ $# -lt 1 ]]; then
  usage
  exit 1
fi

APP_BUNDLE=""
DMG_PATH=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dmg)
      DMG_PATH="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      if [[ -z "$APP_BUNDLE" ]]; then
        APP_BUNDLE="$1"
        shift
      else
        echo "Unknown argument: $1" >&2
        usage
        exit 1
      fi
      ;;
  esac
done

if [[ ! -d "$APP_BUNDLE" ]]; then
  echo "Missing app bundle: $APP_BUNDLE" >&2
  exit 1
fi

is_macho_file() {
  local target="$1"
  [[ -f "$target" ]] || return 1
  file -b "$target" 2>/dev/null | grep -q 'Mach-O'
}

is_macho_executable() {
  local target="$1"
  [[ -f "$target" ]] || return 1
  local desc
  desc="$(file -b "$target" 2>/dev/null || true)"
  [[ "$desc" == *"executable"* ]]
}

ensure_report_contains() {
  local report="$1"
  local needle="$2"
  local path_label="$3"
  local message="$4"
  if [[ "$report" != *"$needle"* ]]; then
    echo "$message: $path_label" >&2
    exit 1
  fi
}

verify_signed_path() {
  local target="$1"
  local label="$2"
  local report
  local require_developer_id=0

  if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
    require_developer_id=1
  fi

  if ! codesign --verify --strict "$target" >/dev/null 2>&1; then
    echo "codesign verification failed: $label" >&2
    exit 1
  fi

  report="$(codesign -dvv "$target" 2>&1 || true)"
  if [[ "$report" == *"not signed at all"* ]]; then
    echo "Unsigned code found: $label" >&2
    exit 1
  fi

  if [[ $require_developer_id -eq 0 ]]; then
    return
  fi

  if [[ "$report" == *"Signature=adhoc"* ]]; then
    echo "Ad-hoc signature found: $label" >&2
    exit 1
  fi

  ensure_report_contains "$report" "Authority=Developer ID Application:" "$label" "Missing Developer ID signature"
  ensure_report_contains "$report" "Timestamp=" "$label" "Missing secure timestamp"

  if [[ -f "$target" ]] && is_macho_executable "$target"; then
    ensure_report_contains "$report" "Runtime Version=" "$label" "Missing hardened runtime"
  fi
}

scan_macho_tree() {
  local root="$1"
  while IFS= read -r -d '' target; do
    if is_macho_file "$target"; then
      verify_signed_path "$target" "$target"
    fi
  done < <(find "$root" -type f -print0 2>/dev/null)
}

verify_app_bundle() {
  local bundle="$1"
  verify_signed_path "$bundle" "$bundle"
  scan_macho_tree "$bundle"
}

MOUNT_ROOT=""
ATTACHED_DEVICE=""

cleanup_mount() {
  if [[ -n "$ATTACHED_DEVICE" ]]; then
    hdiutil detach -quiet "$ATTACHED_DEVICE" >/dev/null 2>&1 || true
    ATTACHED_DEVICE=""
  fi
  if [[ -n "$MOUNT_ROOT" && -d "$MOUNT_ROOT" ]]; then
    rmdir "$MOUNT_ROOT" >/dev/null 2>&1 || true
    MOUNT_ROOT=""
  fi
}

trap cleanup_mount EXIT

verify_app_bundle "$APP_BUNDLE"

if [[ -n "$DMG_PATH" ]]; then
  if [[ ! -f "$DMG_PATH" ]]; then
    echo "Missing DMG: $DMG_PATH" >&2
    exit 1
  fi

  verify_signed_path "$DMG_PATH" "$DMG_PATH"

  MOUNT_ROOT="$(mktemp -d)"
  ATTACH_OUTPUT="$(hdiutil attach -nobrowse -readonly -mountpoint "$MOUNT_ROOT" "$DMG_PATH")"
  ATTACHED_DEVICE="$(printf '%s\n' "$ATTACH_OUTPUT" | awk '/^\/dev\// { device=$1 } END { print device }')"
  if [[ -z "$ATTACHED_DEVICE" ]]; then
    echo "Unable to determine attached device for DMG: $DMG_PATH" >&2
    exit 1
  fi

  MOUNTED_APP="$(find "$MOUNT_ROOT" -maxdepth 1 -type d -name '*.app' -print -quit)"
  if [[ -z "$MOUNTED_APP" ]]; then
    echo "Mounted DMG does not contain an app bundle: $DMG_PATH" >&2
    exit 1
  fi

  verify_app_bundle "$MOUNTED_APP"
  cleanup_mount
fi
