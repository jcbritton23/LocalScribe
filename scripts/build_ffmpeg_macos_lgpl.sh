#!/usr/bin/env bash
set -euo pipefail

# Build FFmpeg for macOS as LGPL-only and produce universal binaries.
# Output:
#   app/bin/ffmpeg/mac-universal/ffmpeg
#   app/bin/ffmpeg/mac-universal/ffprobe
#   plus mirrored copies in mac-arm64/ and mac-x64/

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
FFMPEG_VERSION="${FFMPEG_VERSION:-8.0.1}"
WORK_DIR="${WORK_DIR:-/tmp/ffmpeg-build}"
SRC_ARCHIVE="${WORK_DIR}/ffmpeg-${FFMPEG_VERSION}.tar.xz"
SRC_DIR="${WORK_DIR}/ffmpeg-${FFMPEG_VERSION}"
ARM_BUILD_DIR="${SRC_DIR}/build-arm64"
X64_BUILD_DIR="${SRC_DIR}/build-x64"
OUT_BASE="${ROOT_DIR}/app/bin/ffmpeg"

mkdir -p "${WORK_DIR}"

if ! command -v nasm >/dev/null 2>&1; then
  echo "nasm is required. Install with: brew install nasm"
  exit 1
fi

if ! command -v pkg-config >/dev/null 2>&1; then
  echo "pkg-config is required. Install with: brew install pkg-config"
  exit 1
fi

if [[ ! -f "${SRC_ARCHIVE}" ]]; then
  curl -L -o "${SRC_ARCHIVE}" "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"
fi

if [[ ! -d "${SRC_DIR}" ]]; then
  tar -xf "${SRC_ARCHIVE}" -C "${WORK_DIR}"
fi

build_arch() {
  local arch="$1"
  local build_dir="$2"
  local cc_arch_flag="$3"

  mkdir -p "${build_dir}"
  pushd "${build_dir}" >/dev/null

  "${SRC_DIR}/configure" \
    --prefix="${build_dir}/out" \
    --arch="${arch}" \
    --target-os=darwin \
    --enable-static \
    --disable-shared \
    --disable-gpl \
    --disable-nonfree \
    --enable-pthreads \
    --cc="clang ${cc_arch_flag}" \
    --cxx="clang++ ${cc_arch_flag}" \
    --extra-cflags="${cc_arch_flag} -mmacosx-version-min=11.0" \
    --extra-ldflags="${cc_arch_flag} -mmacosx-version-min=11.0"

  make -j"$(sysctl -n hw.ncpu)"
  make install

  popd >/dev/null
}

build_arch "arm64" "${ARM_BUILD_DIR}" "-arch arm64"
build_arch "x86_64" "${X64_BUILD_DIR}" "-arch x86_64"

mkdir -p "${OUT_BASE}/mac-universal" "${OUT_BASE}/mac-arm64" "${OUT_BASE}/mac-x64"

lipo -create \
  "${ARM_BUILD_DIR}/out/bin/ffmpeg" \
  "${X64_BUILD_DIR}/out/bin/ffmpeg" \
  -output "${OUT_BASE}/mac-universal/ffmpeg"

lipo -create \
  "${ARM_BUILD_DIR}/out/bin/ffprobe" \
  "${X64_BUILD_DIR}/out/bin/ffprobe" \
  -output "${OUT_BASE}/mac-universal/ffprobe"

cp -f "${OUT_BASE}/mac-universal/ffmpeg" "${OUT_BASE}/mac-arm64/ffmpeg"
cp -f "${OUT_BASE}/mac-universal/ffmpeg" "${OUT_BASE}/mac-x64/ffmpeg"
cp -f "${OUT_BASE}/mac-universal/ffprobe" "${OUT_BASE}/mac-arm64/ffprobe"
cp -f "${OUT_BASE}/mac-universal/ffprobe" "${OUT_BASE}/mac-x64/ffprobe"

chmod +x \
  "${OUT_BASE}/mac-universal/ffmpeg" "${OUT_BASE}/mac-universal/ffprobe" \
  "${OUT_BASE}/mac-arm64/ffmpeg" "${OUT_BASE}/mac-arm64/ffprobe" \
  "${OUT_BASE}/mac-x64/ffmpeg" "${OUT_BASE}/mac-x64/ffprobe"

"${OUT_BASE}/mac-universal/ffmpeg" -version | head -n 4
if "${OUT_BASE}/mac-universal/ffmpeg" -version | rg --quiet -- '--enable-gpl|--enable-nonfree'; then
  echo "ERROR: FFmpeg build includes GPL or nonfree flags."
  exit 1
fi

echo "FFmpeg universal LGPL build staged at ${OUT_BASE}/mac-universal"
