#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ARM_PY="${APP_DIR}/runtime/python/mac-arm64/bin/python3"
X64_PY="${APP_DIR}/runtime/python/mac-x64/bin/python3"

if [[ ! -x "$ARM_PY" ]]; then
  echo "Missing mac arm64 Python runtime: $ARM_PY"
  exit 1
fi

if [[ ! -x "$X64_PY" ]]; then
  echo "Missing mac x64 Python runtime: $X64_PY"
  exit 1
fi

env LOCALSCRIBE_MAC_REQUIRE_UNIVERSAL_SIDECAR=0 bash "${SCRIPT_DIR}/build-sidecars-macos.sh" --python "$ARM_PY"
env LOCALSCRIBE_MAC_REQUIRE_UNIVERSAL_SIDECAR=0 bash "${SCRIPT_DIR}/build-sidecars-macos.sh" --python "$X64_PY"
bash "${SCRIPT_DIR}/merge-sidecars-macos-universal.sh"

echo "Universal mac sidecar build complete."
