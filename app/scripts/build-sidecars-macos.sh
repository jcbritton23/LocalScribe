#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${APP_DIR}/.." && pwd)"
DIST_ROOT="${APP_DIR}/runtime/sidecars"
WORK_ROOT="${APP_DIR}/.build/pyinstaller"
SPEC_ROOT="${APP_DIR}/.build/pyinstaller/spec"

INSTALL_PYINSTALLER=0
PYTHON_CMD=""
MIN_PY_MAJOR=3
MIN_PY_MINOR=10
REQUIRE_UNIVERSAL="${LOCALSCRIBE_MAC_REQUIRE_UNIVERSAL_SIDECAR:-0}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-pyinstaller)
      INSTALL_PYINSTALLER=1
      shift
      ;;
    --python)
      PYTHON_CMD="${2:-}"
      shift 2
      ;;
    --require-universal)
      REQUIRE_UNIVERSAL=1
      shift
      ;;
    *)
      echo "Unknown argument: $1"
      echo "Usage: $(basename "$0") [--install-pyinstaller] [--python <python-executable>] [--require-universal]"
      exit 1
      ;;
  esac
done

is_truthy() {
  case "${1:-}" in
    1|true|TRUE|yes|YES|on|ON) return 0 ;;
    *) return 1 ;;
  esac
}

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

sign_macho_file() {
  local target="$1"
  local -a cmd
  [[ -f "$target" ]] || return 0
  if ! is_macho_file "$target"; then
    return 0
  fi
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

sign_macho_tree() {
  local root="$1"
  local main_bin="$2"
  local target
  while IFS= read -r -d '' target; do
    [[ "$target" == "$main_bin" ]] && continue
    sign_macho_file "$target"
  done < <(find "$root" -type f -print0 2>/dev/null)
  sign_framework_dirs "$root"
  sign_macho_file "$main_bin"
}

detect_python_target_arch() {
  local py="$1"
  local desc machine version framework_bin
  case "$py" in
    */runtime/python/mac-arm64/*)
      echo "arm64"
      return
      ;;
    */runtime/python/mac-x64/*)
      echo "x86_64"
      return
      ;;
    */runtime/python/mac-universal/*)
      echo "universal2"
      return
      ;;
  esac
  desc="$(file -b "$py" 2>/dev/null || true)"
  if [[ "$desc" == *"universal binary"* ]]; then
    echo "universal2"
    return
  fi

  version="$("$py" -c 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")' 2>/dev/null || true)"
  if [[ -n "$version" ]]; then
    framework_bin="$(cd "$(dirname "$py")/../Python.framework/Versions/${version}" 2>/dev/null && pwd -P)/Python"
    if [[ -f "$framework_bin" ]]; then
      desc="$(file -b "$framework_bin" 2>/dev/null || true)"
      if [[ "$desc" == *"universal binary"* ]]; then
        echo "universal2"
        return
      fi
      if [[ "$desc" == *"arm64"* && "$desc" != *"x86_64"* ]]; then
        echo "arm64"
        return
      fi
      if [[ "$desc" == *"x86_64"* && "$desc" != *"arm64"* ]]; then
        echo "x86_64"
        return
      fi
    fi
  fi

  machine="$("$py" -c 'import platform; print(platform.machine())' 2>/dev/null || true)"
  case "$machine" in
    arm64|aarch64)
      echo "arm64"
      return
      ;;
    x86_64|amd64)
      echo "x86_64"
      return
      ;;
  esac

  if [[ "$desc" == *"arm64"* ]]; then
    echo "arm64"
    return
  fi
  if [[ "$desc" == *"x86_64"* ]]; then
    echo "x86_64"
    return
  fi

  echo "unknown"
}

resolve_python() {
  require_supported_python() {
    local py="$1"
    local version major minor
    version="$("$py" -c 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")' 2>/dev/null || true)"
    if [[ -z "$version" ]]; then
      echo "Failed to detect Python version from: $py"
      exit 1
    fi
    major="${version%%.*}"
    minor="${version##*.}"
    if (( major < MIN_PY_MAJOR )) || (( major == MIN_PY_MAJOR && minor < MIN_PY_MINOR )); then
      echo "Unsupported Python ${version} at ${py}"
      echo "LocalScribe attachments sidecar build requires Python ${MIN_PY_MAJOR}.${MIN_PY_MINOR}+."
      exit 1
    fi
  }

  if [[ -n "${PYTHON_CMD}" ]]; then
    if [[ ! -x "${PYTHON_CMD}" ]]; then
      echo "Requested Python executable not found: ${PYTHON_CMD}"
      exit 1
    fi
    require_supported_python "${PYTHON_CMD}"
    echo "${PYTHON_CMD}"
    return
  fi

  local candidates=(
    "${APP_DIR}/runtime/python/mac-universal/bin/python3"
    "${APP_DIR}/runtime/python/mac-arm64/bin/python3"
    "${APP_DIR}/runtime/python/mac-x64/bin/python3"
    "${REPO_ROOT}/packages/attachments/server/.venv/bin/python"
    "/opt/homebrew/bin/python3.12"
  )
  for c in "${candidates[@]}"; do
    if [[ -x "$c" ]]; then
      require_supported_python "$c"
      echo "$c"
      return
    fi
  done

  if command -v python3 >/dev/null 2>&1; then
    require_supported_python "$(command -v python3)"
    command -v python3
    return
  fi

  if command -v python >/dev/null 2>&1; then
    require_supported_python "$(command -v python)"
    command -v python
    return
  fi

  echo "No Python executable found. Provide --python or stage runtime/python/mac-*."
  exit 1
}

build_one_arch() {
  local arch="$1"
  local pyinstaller_target="$2"
  local runtime_python="$3"
  local attachments_script="${REPO_ROOT}/packages/attachments/server/main.py"
  local attachments_dir
  attachments_dir="$(cd "$(dirname "${attachments_script}")" && pwd -P)"
  local arch_dist="${DIST_ROOT}/${arch}"
  local arch_work="${WORK_ROOT}/${arch}"

  if [[ ! -f "${attachments_script}" ]]; then
    echo "Missing attachments script: ${attachments_script}"
    exit 1
  fi

  mkdir -p "${arch_dist}" "${arch_work}" "${SPEC_ROOT}"
  rm -rf "${arch_dist}/attachments"

  echo "Building sidecars for ${arch} (${pyinstaller_target}) using ${runtime_python}"

  if [[ ${INSTALL_PYINSTALLER} -eq 1 ]]; then
    "${runtime_python}" -m pip install --upgrade pip setuptools wheel pyinstaller
  fi

  if ! "${runtime_python}" -m PyInstaller --version >/dev/null 2>&1; then
    echo "PyInstaller is not installed in ${runtime_python}"
    echo "Run with --install-pyinstaller or install it into the selected environment."
    exit 1
  fi

  "${runtime_python}" -m PyInstaller \
    --noconfirm \
    --clean \
    --onedir \
    --target-arch "${pyinstaller_target}" \
    --name localscribe-attachments \
    --paths "${attachments_dir}" \
    --distpath "${arch_dist}/attachments" \
    --workpath "${arch_work}/attachments" \
    --specpath "${SPEC_ROOT}" \
    "${attachments_script}"

  local attachments_bin="${arch_dist}/attachments/localscribe-attachments/localscribe-attachments"
  if [[ ! -x "${attachments_bin}" ]]; then
    echo "Missing attachments sidecar after build: ${attachments_bin}"
    exit 1
  fi

  sign_macho_tree "${arch_dist}/attachments/localscribe-attachments" "${attachments_bin}"
}

PY="$(resolve_python)"
PY_ARCH="$(detect_python_target_arch "${PY}")"
echo "Using Python: ${PY} (${PY_ARCH})"

if is_truthy "${REQUIRE_UNIVERSAL}" && [[ "${PY_ARCH}" != "universal2" ]]; then
  echo "Universal mac sidecar build requires a universal2 Python interpreter."
  echo "Selected interpreter is ${PY_ARCH}: ${PY}"
  echo "Stage a universal runtime under app/runtime/python/mac-universal or pass --python to a universal2 interpreter."
  exit 1
fi

case "${PY_ARCH}" in
  universal2)
    build_one_arch "mac-universal" "universal2" "${PY}"
    ;;
  arm64)
    build_one_arch "mac-arm64" "arm64" "${PY}"
    ;;
  x86_64)
    build_one_arch "mac-x64" "x86_64" "${PY}"
    ;;
  *)
    echo "Could not determine Python architecture for ${PY}"
    exit 1
    ;;
esac

echo "Sidecar build complete."
