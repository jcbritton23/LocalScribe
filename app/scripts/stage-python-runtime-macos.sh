#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
RUNTIME_DIR="${APP_DIR}/runtime/python"
MIN_PY_MAJOR=3
MIN_PY_MINOR=10
ONE_GIB=1073741824

runtime_stats() {
  local root="$1"
  local files bytes
  files="$(find "$root" -type f 2>/dev/null | wc -l | tr -d ' ')"
  bytes="$(du -sk "$root" 2>/dev/null | awk '{print $1 * 1024}')"
  echo "${files:-0} ${bytes:-0}"
}

print_runtime_stats() {
  local label="$1"
  local root="$2"
  local stats files bytes gib
  stats="$(runtime_stats "$root")"
  files="$(awk '{print $1}' <<<"$stats")"
  bytes="$(awk '{print $2}' <<<"$stats")"
  gib="$(awk -v b="$bytes" -v one="$ONE_GIB" 'BEGIN { printf "%.3f", b / one }')"
  echo "$label: files=$files size=${gib} GiB"
}

prune_runtime() {
  local root="$1"
  local site_pkg

  rm -rf "$root/Doc" "$root/share/doc" "$root/share/man" 2>/dev/null || true
  find "$root" -type d -name '__pycache__' -prune -exec rm -rf {} + 2>/dev/null || true
  find "$root" -type f \( -name '*.pyc' -o -name '*.pyo' \) -delete 2>/dev/null || true
  if [[ -d "$root/lib" ]]; then
    find "$root/lib" -type d -path '*/python*/test' -prune -exec rm -rf {} + 2>/dev/null || true
    find "$root/lib" -type d -path '*/python*/tkinter/test' -prune -exec rm -rf {} + 2>/dev/null || true

    while IFS= read -r -d '' site_pkg; do
      find "$site_pkg" -type d \( -name '__pycache__' -o -name test -o -name tests -o -name testing \) -prune -exec rm -rf {} + 2>/dev/null || true
      find "$site_pkg" -mindepth 1 -maxdepth 1 -type d -name '~*' -exec rm -rf {} + 2>/dev/null || true
    done < <(find "$root/lib" -type d \( -name site-packages -o -name dist-packages \) -print0 2>/dev/null)
  fi
}

is_macho_file() {
  local target="$1"
  [[ -f "$target" ]] || return 1
  file -b "$target" 2>/dev/null | grep -q 'Mach-O'
}

ad_hoc_sign_if_macho() {
  local target="$1"
  if is_macho_file "$target"; then
    codesign --force --sign - "$target" >/dev/null 2>&1 || true
  fi
}

patch_framework_binary() {
  local binary="$1"
  local version="$2"
  if [[ ! -f "$binary" ]]; then
    return
  fi

  install_name_tool \
    -change "/Library/Frameworks/Python.framework/Versions/${version}/Python" \
    "@rpath/Python" \
    "$binary" >/dev/null 2>&1 || true

  ad_hoc_sign_if_macho "$binary"
}

normalize_pywhispercpp_signatures() {
  local root="$1"
  local version="$2"
  local site_packages="$root/Python.framework/Versions/${version}/lib/python${version}/site-packages"
  local target

  for target in \
    "$site_packages/_pywhispercpp.cpython-"*-darwin.so \
    "$site_packages/pywhispercpp/.dylibs/"*.dylib
  do
    [[ -f "$target" ]] || continue
    xcrun codesign --remove-signature "$target" >/dev/null 2>&1 || true
  done
}

patch_runtime_for_pyinstaller() {
  local root="$1"
  local py="$root/bin/python3"
  local version framework_root python_lib lib_dynload_path so_file dep_path rel_dep
  version="$("$py" -c 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")')"
  framework_root="$root/Python.framework/Versions/${version}"
  python_lib="$framework_root/Python"
  lib_dynload_path="$framework_root/lib/python${version}/lib-dynload"

  if [[ ! -d "$framework_root" || ! -f "$python_lib" ]]; then
    return
  fi

  install_name_tool -id "@rpath/Python" "$python_lib" >/dev/null 2>&1 || true
  ad_hoc_sign_if_macho "$python_lib"

  patch_framework_binary "$framework_root/bin/python${version}" "$version"
  patch_framework_binary "$framework_root/bin/python${version}-intel64" "$version"
  patch_framework_binary "$framework_root/Resources/Python.app/Contents/MacOS/Python" "$version"

  if [[ -d "$lib_dynload_path" ]]; then
    while IFS= read -r -d '' so_file; do
      while IFS= read -r dep_path; do
        rel_dep="@loader_path/../../$(basename "$dep_path")"
        install_name_tool -change "$dep_path" "$rel_dep" "$so_file" >/dev/null 2>&1 || true
      done < <(
        otool -L "$so_file" 2>/dev/null |
          awk '/\/Library\/Frameworks\/Python\.framework\/Versions\/[^/]+\/lib\// { print $1 }'
      )
      ad_hoc_sign_if_macho "$so_file"
    done < <(find "$lib_dynload_path" -type f -name '*.so' -print0 2>/dev/null)
  fi

  normalize_pywhispercpp_signatures "$root" "$version"
}

usage() {
  cat <<USAGE
Usage:
  $(basename "$0") [--install-deps] <universal-python-root>
  $(basename "$0") [--install-deps] <arm64-python-root> <x64-python-root>

Examples:
  $(basename "$0") ~/Downloads/python-macos-universal
  $(basename "$0") ~/Downloads/python-macos-arm64 ~/Downloads/python-macos-x64

Expected input:
  - A Python runtime root where bin/python3 exists.
USAGE
}

require_supported_python() {
  local py="$1"
  if [[ ! -x "$py" ]]; then
    echo "Error: expected python executable not found: $py"
    exit 1
  fi
  local version
  version="$("$py" -c 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")' 2>/dev/null || true)"
  if [[ -z "$version" ]]; then
    echo "Error: failed to detect Python version from: $py"
    exit 1
  fi
  local major="${version%%.*}"
  local minor="${version##*.}"
  if (( major < MIN_PY_MAJOR )) || (( major == MIN_PY_MAJOR && minor < MIN_PY_MINOR )); then
    echo "Error: unsupported Python ${version} at $py"
    echo "LocalScribe attachments runtime requires Python ${MIN_PY_MAJOR}.${MIN_PY_MINOR}+ (pywhispercpp requirement)."
    exit 1
  fi
  if (( major == 3 && minor < 12 )); then
    echo "Warning: Python ${version} is supported, but Python 3.12 is recommended for macOS runtime consistency."
  fi
}

stage_one() {
  local src="$1"
  local out="$2"
  local src_abs out_abs
  if [[ ! -x "$src/bin/python3" ]]; then
    echo "Error: expected executable not found: $src/bin/python3"
    exit 1
  fi
  src_abs="$(cd "$src" && pwd -P)"
  out_abs="$(mkdir -p "$out" && cd "$out" && pwd -P)"
  if [[ "$src_abs" == "$out_abs" ]]; then
    echo "Error: source runtime path equals output runtime path ($src_abs). Use a separate source root."
    exit 1
  fi
  require_supported_python "$src/bin/python3"
  rm -rf "$out"
  mkdir -p "$out"
  ditto "$src" "$out"
  chmod +x "$out/bin/python3" || true
  patch_runtime_for_pyinstaller "$out"
  echo "Staged Python runtime -> $out"
  print_runtime_stats "Runtime snapshot (post-copy)" "$out"
  STAGED_TARGETS+=("$out")
}

install_deps() {
  local runtime_root="$1"
  local py="$runtime_root/bin/python3"
  local req_main="${APP_DIR}/../packages/attachments/server/requirements.txt"
  local req_rag="${APP_DIR}/../packages/attachments/server/requirements-rag.txt"

  if [[ ! -x "$py" ]]; then
    echo "Error: staged runtime missing python: $py"
    exit 1
  fi
  if [[ ! -f "$req_main" || ! -f "$req_rag" ]]; then
    echo "Error: requirements files not found under packages/attachments/server/"
    exit 1
  fi

  echo "Installing sidecar dependencies into $runtime_root ..."
  "$py" -m ensurepip --upgrade >/dev/null 2>&1 || true
  "$py" -m pip install --upgrade pip setuptools wheel
  "$py" -m pip install -r "$req_main"
  "$py" -m pip install -r "$req_rag"
}

INSTALL_DEPS=0
POSITIONAL=()
for arg in "$@"; do
  if [[ "$arg" == "--install-deps" ]]; then
    INSTALL_DEPS=1
  else
    POSITIONAL+=("$arg")
  fi
done
set -- "${POSITIONAL[@]}"

if [[ "${1:-}" == "" ]]; then
  if [[ -n "${LOCALSCRIBE_PYTHON_SOURCE_ROOT:-}" ]]; then
    set -- "${LOCALSCRIBE_PYTHON_SOURCE_ROOT}"
  elif [[ -n "${LOCALSCRIBE_PYTHON_SOURCE_ROOT_ARM64:-}" && -n "${LOCALSCRIBE_PYTHON_SOURCE_ROOT_X64:-}" ]]; then
    set -- "${LOCALSCRIBE_PYTHON_SOURCE_ROOT_ARM64}" "${LOCALSCRIBE_PYTHON_SOURCE_ROOT_X64}"
  else
    usage
    echo
    echo "Tip: you can also set LOCALSCRIBE_PYTHON_SOURCE_ROOT or LOCALSCRIBE_PYTHON_SOURCE_ROOT_ARM64/LOCALSCRIBE_PYTHON_SOURCE_ROOT_X64."
    exit 1
  fi
fi

mkdir -p "$RUNTIME_DIR"
STAGED_TARGETS=()

if [[ $# -eq 1 ]]; then
  stage_one "$1" "$RUNTIME_DIR/mac-universal"
elif [[ $# -eq 2 ]]; then
  stage_one "$1" "$RUNTIME_DIR/mac-arm64"
  stage_one "$2" "$RUNTIME_DIR/mac-x64"
else
  usage
  exit 1
fi

if [[ $INSTALL_DEPS -eq 1 ]]; then
  for target in "${STAGED_TARGETS[@]}"; do
    install_deps "$target"
  done
fi

for target in "${STAGED_TARGETS[@]}"; do
  before="$(runtime_stats "$target")"
  before_files="$(awk '{print $1}' <<<"$before")"
  before_bytes="$(awk '{print $2}' <<<"$before")"
  prune_runtime "$target"
  after="$(runtime_stats "$target")"
  after_files="$(awk '{print $1}' <<<"$after")"
  after_bytes="$(awk '{print $2}' <<<"$after")"
  removed_files=$(( before_files - after_files ))
  saved_gib="$(awk -v b="$before_bytes" -v a="$after_bytes" -v one="$ONE_GIB" 'BEGIN { printf "%.3f", (b - a) / one }')"
  echo "Pruned runtime junk: removed_files=$removed_files saved=${saved_gib} GiB"
  print_runtime_stats "Runtime snapshot (post-prune)" "$target"
done

echo "Python runtime staging complete."
