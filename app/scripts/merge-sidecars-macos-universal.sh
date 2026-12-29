#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ARM_ROOT="${APP_DIR}/runtime/sidecars/mac-arm64/attachments/localscribe-attachments"
X64_ROOT="${APP_DIR}/runtime/sidecars/mac-x64/attachments/localscribe-attachments"
OUT_ROOT="${APP_DIR}/runtime/sidecars/mac-universal/attachments/localscribe-attachments"

usage() {
  cat <<USAGE
Usage: $(basename "$0") [--arm-root <path>] [--x64-root <path>] [--out-root <path>]

Merge fresh mac-arm64 and mac-x64 sidecar trees into a true universal mac-universal tree.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arm-root)
      ARM_ROOT="${2:-}"
      shift 2
      ;;
    --x64-root)
      X64_ROOT="${2:-}"
      shift 2
      ;;
    --out-root)
      OUT_ROOT="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1"
      usage
      exit 1
      ;;
  esac
done

if [[ ! -d "$ARM_ROOT" ]]; then
  echo "Missing arm64 sidecar tree: $ARM_ROOT"
  exit 1
fi

if [[ ! -d "$X64_ROOT" ]]; then
  echo "Missing x64 sidecar tree: $X64_ROOT"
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

copy_file() {
  local src="$1"
  local dst="$2"
  mkdir -p "$(dirname "$dst")"
  cp -f "$src" "$dst"
}

copy_symlink() {
  local src="$1"
  local dst="$2"
  local link_target
  link_target="$(readlink "$src")"
  mkdir -p "$(dirname "$dst")"
  rm -f "$dst"
  ln -s "$link_target" "$dst"
}

sign_if_macho() {
  local target="$1"
  local -a cmd
  if is_macho_file "$target"; then
    xcrun codesign --remove-signature "$target" >/dev/null 2>&1 || true
    if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
      cmd=(codesign --force --timestamp)
      if is_macho_executable "$target"; then
        cmd+=(--options runtime)
      fi
      cmd+=(--sign "${APPLE_SIGNING_IDENTITY}" "$target")
      "${cmd[@]}"
    else
      codesign --force --sign - "$target" >/dev/null 2>&1 || true
    fi
  fi
}

sign_framework_dirs() {
  local root="$1"
  local framework
  [[ -d "$root" ]] || return 0
  while IFS= read -r -d '' framework; do
    if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
      codesign --force --timestamp --sign "${APPLE_SIGNING_IDENTITY}" "$framework"
    else
      codesign --force --sign - "$framework" >/dev/null 2>&1 || true
    fi
  done < <(find "$root" -depth -type d -name '*.framework' -print0 2>/dev/null)
}

is_expected_metadata_difference() {
  local rel="$1"
  case "$rel" in
    _internal/base_library.zip) return 0 ;;
    _internal/*.dist-info/RECORD) return 0 ;;
    _internal/*.dist-info/WHEEL) return 0 ;;
    _internal/cv2/typing/__init__.py) return 0 ;;
    *) return 1 ;;
  esac
}

relativize() {
  local root="$1"
  local target="$2"
  target="${target#$root/}"
  printf '%s\n' "$target"
}

rm -rf "$OUT_ROOT"
mkdir -p "$OUT_ROOT"

tmp_paths="$(mktemp)"
trap 'rm -f "$tmp_paths"' EXIT

while IFS= read -r -d '' entry; do
  relativize "$ARM_ROOT" "$entry"
done < <(find "$ARM_ROOT" -mindepth 1 \( -type f -o -type l \) -print0) >>"$tmp_paths"

while IFS= read -r -d '' entry; do
  relativize "$X64_ROOT" "$entry"
done < <(find "$X64_ROOT" -mindepth 1 \( -type f -o -type l \) -print0) >>"$tmp_paths"

while IFS= read -r rel; do
  arm_path="${ARM_ROOT}/${rel}"
  x64_path="${X64_ROOT}/${rel}"
  out_path="${OUT_ROOT}/${rel}"

  if [[ -L "$arm_path" && -L "$x64_path" ]]; then
    if [[ "$(readlink "$arm_path")" != "$(readlink "$x64_path")" ]]; then
      echo "Unmergeable mac sidecar symlink mismatch: $rel"
      exit 1
    fi
    copy_symlink "$arm_path" "$out_path"
    continue
  fi

  if [[ -L "$arm_path" ]]; then
    copy_symlink "$arm_path" "$out_path"
    continue
  fi

  if [[ -L "$x64_path" ]]; then
    copy_symlink "$x64_path" "$out_path"
    continue
  fi

  if [[ -f "$arm_path" && -f "$x64_path" ]]; then
    if is_macho_file "$arm_path" && is_macho_file "$x64_path"; then
      mkdir -p "$(dirname "$out_path")"
      lipo -create "$arm_path" "$x64_path" -output "$out_path"
      chmod --reference="$arm_path" "$out_path" 2>/dev/null || true
      sign_if_macho "$out_path"
      continue
    fi

    if cmp -s "$arm_path" "$x64_path"; then
      copy_file "$arm_path" "$out_path"
      continue
    fi

    if is_expected_metadata_difference "$rel"; then
      copy_file "$arm_path" "$out_path"
      continue
    fi

    echo "Unmergeable mac sidecar file mismatch: $rel"
    exit 1
  fi

  if [[ -f "$arm_path" ]]; then
    copy_file "$arm_path" "$out_path"
    continue
  fi

  if [[ -f "$x64_path" ]]; then
    copy_file "$x64_path" "$out_path"
    continue
  fi
done < <(sort -u "$tmp_paths")

main_bin="${OUT_ROOT}/localscribe-attachments"
if [[ ! -x "$main_bin" ]]; then
  echo "Missing merged universal sidecar binary: $main_bin"
  exit 1
fi

sign_framework_dirs "$OUT_ROOT"

echo "Merged mac universal sidecar -> $OUT_ROOT"
