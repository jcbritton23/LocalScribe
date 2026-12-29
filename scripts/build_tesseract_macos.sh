#!/usr/bin/env bash
set -euo pipefail

# Build Tesseract for macOS as one self-contained universal program, so scanned
# pages and pictures can be read without anything else installed.
# Output:
#   app/bin/tesseract/mac-universal/tesseract
#   app/bin/tesseract/mac-universal/tessdata/eng.traineddata
#   app/bin/tesseract/mac-universal/licenses/
# Needs cmake (brew install cmake).

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK_DIR="${WORK_DIR:-/tmp/tesseract-build}"
OUT_DIR="${ROOT_DIR}/app/bin/tesseract/mac-universal"
PNG_VERSION=1.6.58
LEPTONICA_VERSION=1.87.0
TESSERACT_VERSION=5.5.3
MIN_MACOS=11.0
ENG_SHA256=7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2

command -v cmake >/dev/null 2>&1 || { echo "cmake is required. Install with: brew install cmake"; exit 1; }
mkdir -p "$WORK_DIR"
cd "$WORK_DIR"

fetch() {
  [[ -f "$1" ]] || { curl -fL --retry 3 -o "$1.part" "$2"; mv "$1.part" "$1"; }
}
fetch libpng.tar.xz "https://download.sourceforge.net/libpng/libpng-${PNG_VERSION}.tar.xz"
fetch leptonica.tar.gz "https://github.com/DanBloomberg/leptonica/releases/download/${LEPTONICA_VERSION}/leptonica-${LEPTONICA_VERSION}.tar.gz"
fetch tesseract.tar.gz "https://github.com/tesseract-ocr/tesseract/archive/refs/tags/${TESSERACT_VERSION}.tar.gz"
fetch eng.traineddata "https://github.com/tesseract-ocr/tessdata_fast/raw/4.1.0/eng.traineddata"
echo "${ENG_SHA256}  eng.traineddata" | shasum -a 256 -c -
for archive in libpng.tar.xz leptonica.tar.gz tesseract.tar.gz; do tar -xf "$archive"; done

SDK="$(xcrun --show-sdk-path)"

build_arch() {
  local arch="$1" out="${WORK_DIR}/out-$1"
  local common=(
    -DCMAKE_BUILD_TYPE=Release
    -DCMAKE_SYSTEM_NAME=Darwin
    -DCMAKE_SYSTEM_PROCESSOR="$arch"
    -DCMAKE_OSX_ARCHITECTURES="$arch"
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$MIN_MACOS"
    -DCMAKE_OSX_SYSROOT="$SDK"
    -DCMAKE_INSTALL_PREFIX="$out"
    -DCMAKE_PREFIX_PATH="$out"
    -DCMAKE_IGNORE_PREFIX_PATH="/opt/homebrew;/usr/local"
    -DCMAKE_POLICY_VERSION_MINIMUM=3.5
    -DBUILD_SHARED_LIBS=OFF
  )
  local jobs; jobs="$(sysctl -n hw.ncpu)"
  # Only system libraries and the ones built here, never Homebrew's.
  export PKG_CONFIG_LIBDIR="${out}/lib/pkgconfig"

  cmake -S "libpng-${PNG_VERSION}" -B "build-png-$arch" "${common[@]}" \
    -DPNG_SHARED=OFF -DPNG_STATIC=ON -DPNG_TESTS=OFF -DPNG_TOOLS=OFF -DPNG_FRAMEWORK=OFF
  cmake --build "build-png-$arch" -j"$jobs" --target install

  cmake -S "leptonica-${LEPTONICA_VERSION}" -B "build-lept-$arch" "${common[@]}" \
    -DENABLE_ZLIB=ON -DENABLE_PNG=ON -DENABLE_GIF=OFF -DENABLE_JPEG=OFF \
    -DENABLE_TIFF=OFF -DENABLE_WEBP=OFF -DENABLE_OPENJPEG=OFF -DBUILD_PROG=OFF -DSW_BUILD=OFF
  cmake --build "build-lept-$arch" -j"$jobs" --target install

  cmake -S "tesseract-${TESSERACT_VERSION}" -B "build-tess-$arch" "${common[@]}" \
    -DBUILD_TRAINING_TOOLS=OFF -DBUILD_TESTS=OFF -DSW_BUILD=OFF -DENABLE_NATIVE=OFF \
    -DOPENMP_BUILD=OFF -DGRAPHICS_DISABLED=ON -DDISABLE_CURL=ON -DDISABLE_ARCHIVE=ON -DDISABLE_TIFF=ON -DLEPT_TIFF_RESULT=1
  cmake --build "build-tess-$arch" -j"$jobs" --target tesseract
}

build_arch arm64
build_arch x86_64

find_program() { find "build-tess-$1" -type f -name tesseract -perm +111 | head -n 1; }
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR/tessdata" "$OUT_DIR/licenses"
lipo -create "$(find_program arm64)" "$(find_program x86_64)" -output "$OUT_DIR/tesseract"
strip -x "$OUT_DIR/tesseract"
codesign --force --sign - "$OUT_DIR/tesseract"
chmod 755 "$OUT_DIR/tesseract"
cp eng.traineddata "$OUT_DIR/tessdata/"
cp "tesseract-${TESSERACT_VERSION}/LICENSE" "$OUT_DIR/licenses/tesseract-LICENSE.txt"
cp "leptonica-${LEPTONICA_VERSION}/leptonica-license.txt" "$OUT_DIR/licenses/leptonica-LICENSE.txt"
cp "libpng-${PNG_VERSION}/LICENSE" "$OUT_DIR/licenses/libpng-LICENSE.txt"

if otool -L "$OUT_DIR/tesseract" | grep -E '^\s' | grep -vE '^\s+/(usr/lib|System)/'; then
  echo "ERROR: Tesseract depends on a library that is not part of macOS."
  exit 1
fi
"$OUT_DIR/tesseract" --version
echo "Tesseract staged at $OUT_DIR"
