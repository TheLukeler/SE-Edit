#!/bin/bash
# Builds a self-contained ffmpeg + ffprobe for Apple Silicon Macs, bundled inside SE Repackage's Mac app.
#
#   Apple VideoToolbox  hardware ProRes decode, the H.264 encoder, scale_vt (the HDR -> SDR converter)
#   libx264             the "CPU x264" encoder option
#   zimg (zscale)       the CPU HDR -> SDR converter (Settings -> HDR -> SDR converter -> CPU)
#
# Everything is linked statically, so the binaries depend only on macOS's own libraries.
# Output: vendor/ffmpeg/mac/ffmpeg and vendor/ffmpeg/mac/ffprobe (ad-hoc signed).
#
#   bash scripts/build-ffmpeg-mac.sh           build (skips parts already built)
#   bash scripts/build-ffmpeg-mac.sh --check   only check an existing build
#
# Needs: Apple Silicon Mac, Xcode command line tools, git, pkg-config, autoconf/automake/libtool.
set -euo pipefail

FFMPEG_TAG=${FFMPEG_TAG:-n9.0.2}
ZIMG_TAG=${ZIMG_TAG:-release-3.0.6}
X264_BRANCH=${X264_BRANCH:-stable}
MIN_MACOS=${MIN_MACOS:-13.0}

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:-$ROOT/build/ffmpeg-mac}"
PREFIX="$WORK/prefix"
OUT="$ROOT/vendor/ffmpeg/mac"

check() {
  local ok=true
  for b in ffmpeg ffprobe; do
    [ -x "$OUT/$b" ] || { echo "::error::$OUT/$b is missing"; return 1; }
    # Only macOS's own libraries: nothing from Homebrew or anywhere else.
    if otool -L "$OUT/$b" | tail -n +2 | grep -vE '^[[:space:]]*(/usr/lib/|/System/Library/)'; then
      echo "::error::$b links to a library that isn't part of macOS (above)"; ok=false
    fi
    lipo -archs "$OUT/$b" | grep -qw arm64 || { echo "::error::$b isn't an Apple Silicon binary"; ok=false; }
    codesign --verify "$OUT/$b" || { echo "::error::$b isn't signed"; ok=false; }
  done
  "$OUT/ffmpeg" -hide_banner -version | head -1
  local enc filt hw
  enc=$("$OUT/ffmpeg" -hide_banner -encoders)
  filt=$("$OUT/ffmpeg" -hide_banner -filters)
  hw=$("$OUT/ffmpeg" -hide_banner -hwaccels)
  for want in h264_videotoolbox libx264 prores_ks aac; do
    grep -q " $want " <<<"$enc" || { echo "::error::encoder $want is missing"; ok=false; }
  done
  for want in scale_vt zscale tonemap setparams; do
    grep -q " $want " <<<"$filt" || { echo "::error::filter $want is missing"; ok=false; }
  done
  grep -q videotoolbox <<<"$hw" || { echo "::error::the VideoToolbox decoder is missing"; ok=false; }
  # Real work that doesn't need the media engine: HDR -> SDR on the CPU, then x264.
  "$OUT/ffmpeg" -hide_banner -nostdin -loglevel error \
    -f lavfi -i "testsrc2=s=640x360:r=60:d=1,format=yuv422p10le,setparams=color_trc=smpte2084:color_primaries=bt2020:colorspace=bt2020nc:range=tv" \
    -vf "zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:rin=tv:t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv:d=error_diffusion,format=yuv420p" \
    -c:v libx264 -preset veryfast -f null - || { echo "::error::the CPU HDR -> SDR + x264 test failed"; ok=false; }
  $ok && echo "ffmpeg for Mac: OK"
  $ok
}

if [ "${1:-}" = "--check" ]; then check; exit $?; fi

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || { echo "Run this on an Apple Silicon Mac."; exit 1; }
JOBS=$(sysctl -n hw.ncpu)
export MACOSX_DEPLOYMENT_TARGET=$MIN_MACOS
ARCHFLAGS="-arch arm64 -mmacosx-version-min=$MIN_MACOS"
export PKG_CONFIG_PATH="$PREFIX/lib/pkgconfig"
export PKG_CONFIG_LIBDIR="$PREFIX/lib/pkgconfig"   # never pick up Homebrew's copies
mkdir -p "$WORK/src" "$PREFIX" "$OUT"
cd "$WORK/src"

echo "== x264 ($X264_BRANCH)"
if [ ! -f "$PREFIX/lib/libx264.a" ]; then
  rm -rf x264
  git clone --depth 1 --branch "$X264_BRANCH" https://code.videolan.org/videolan/x264.git \
    || git clone --depth 1 --branch "$X264_BRANCH" https://github.com/mirror/x264.git
  (cd x264 && ./configure --prefix="$PREFIX" --enable-static --disable-cli --enable-pic \
      --extra-cflags="$ARCHFLAGS" --extra-ldflags="$ARCHFLAGS" \
    && make -j"$JOBS" && make install)
fi

echo "== zimg ($ZIMG_TAG)"
if [ ! -f "$PREFIX/lib/libzimg.a" ]; then
  rm -rf zimg
  git clone --depth 1 --branch "$ZIMG_TAG" --recurse-submodules --shallow-submodules https://github.com/sekrit-twc/zimg.git
  (cd zimg && ./autogen.sh \
    && CFLAGS="$ARCHFLAGS -O2" CXXFLAGS="$ARCHFLAGS -O2" LDFLAGS="$ARCHFLAGS" \
       ./configure --prefix="$PREFIX" --enable-static --disable-shared \
    && make -j"$JOBS" && make install)
  # zimg is C++; on macOS the C++ library is libc++.
  sed -i '' 's/-lstdc++/-lc++/g' "$PREFIX/lib/pkgconfig/zimg.pc"
fi

echo "== FFmpeg ($FFMPEG_TAG)"
rm -rf ffmpeg
git clone --depth 1 --branch "$FFMPEG_TAG" https://github.com/FFmpeg/FFmpeg.git ffmpeg
cd ffmpeg
./configure \
  --prefix="$PREFIX" --arch=arm64 --cc=clang --cxx=clang++ \
  --pkg-config-flags=--static \
  --extra-cflags="$ARCHFLAGS -I$PREFIX/include" \
  --extra-ldflags="$ARCHFLAGS -L$PREFIX/lib" \
  --extra-libs="-lc++" \
  --enable-static --disable-shared \
  --disable-autodetect \
  --enable-gpl --enable-version3 \
  --enable-videotoolbox --enable-audiotoolbox --enable-zlib \
  --enable-libx264 --enable-libzimg \
  --disable-ffplay --disable-doc --disable-debug
make -j"$JOBS"
cp ffmpeg ffprobe "$OUT/"
cd "$OUT"
strip ffmpeg ffprobe
codesign --force --sign - ffmpeg
codesign --force --sign - ffprobe
check
