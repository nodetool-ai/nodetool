#!/usr/bin/env bash
# Builds FFmpeg as LGPL shared libraries for packaging (PLAN M6: "FFmpeg as
# an LGPL build, linked dynamically"). Homebrew's FFmpeg is configured with
# --enable-gpl (libx264, libx265 and others), so it cannot ship in the app.
# This build enables no GPL or nonfree part; its configure prints
# "License: LGPL version 2.1 or later", and the script fails otherwise.
#
# Output: build-ffmpeg-lgpl/install (bin/ffmpeg, lib/, include/, lib/pkgconfig/),
# with @rpath install names so the app bundle can relocate the libraries.
#
#   scripts/build-ffmpeg-lgpl.sh            # build once, keep an existing install
#   scripts/build-ffmpeg-lgpl.sh --force    # rebuild
set -euo pipefail

cd "$(dirname "$0")/.."
version=8.0
sha256=b2751fccb6cc4c77708113cd78b561059b6fa904b24162fa0be2d60273d27b8e
root=build-ffmpeg-lgpl
prefix="$PWD/$root/install"
[[ "${1:-}" == "--force" ]] && rm -rf "$root"
macos_target="${MACOSX_DEPLOYMENT_TARGET:-14.0}"
export_codecs_configured() {
    [[ -f "$root/configure.log" ]] || return 1
    local codec
    for codec in libmp3lame libopus libvpx; do
        grep -qw "$codec" "$root/configure.log" || return 1
    done
    ! grep -qw libopenh264 "$root/configure.log" || return 1
    ! grep -qE -- '--enable-(gpl|nonfree|libopenh264)' "$root/configure.log" || return 1
    if [[ "$(uname -s)" == "Darwin" ]]; then
        grep -qE -- "-mmacosx-version-min=${macos_target//./\\.}([[:space:]]|\$)" "$root/configure.log" || return 1
    fi
}
print_failure_logs() {
    if [[ -f "$root/obj/ffbuild/config.log" ]]; then
        echo "--- tail of $root/obj/ffbuild/config.log ---" >&2
        tail -n 100 "$root/obj/ffbuild/config.log" >&2 || true
    fi
    if [[ -f "$root/make.log" ]]; then
        echo "--- tail of $root/make.log ---" >&2
        tail -n 100 "$root/make.log" >&2 || true
    fi
}
if [[ -f "$prefix/lib/pkgconfig/libavcodec.pc" && ( -x "$prefix/bin/ffmpeg" || -x "$prefix/bin/ffmpeg.exe" ) ]] && export_codecs_configured; then
    echo "kept $prefix"
    exit 0
fi
mkdir -p "$root/src" "$root/obj"
pkg-config --exists opus vpx || {
    echo "error: export needs Opus and libvpx development packages" >&2
    exit 1
}
codec_cflags="$(pkg-config --cflags opus vpx)"
codec_ldflags="$(pkg-config --libs-only-L opus vpx)"
if pkg-config --exists lame; then
    # LAME's pkg-config flags name include/lame, while FFmpeg includes lame/lame.h.
    # Its parent is not a default compiler include directory on Homebrew.
    codec_cflags="$codec_cflags $(pkg-config --cflags lame) -I$(pkg-config --variable=includedir lame)"
    codec_ldflags="$codec_ldflags $(pkg-config --libs-only-L lame)"
fi
tarball="$root/ffmpeg-$version.tar.xz"
# ffmpeg.org goes down at times. The checksum below holds for either source.
sources=(
    "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz"
    "https://ftp.osuosl.org/pub/blfs/conglomeration/ffmpeg/ffmpeg-$version.tar.xz"
)
if [[ ! -f "$tarball" ]]; then
    for source in "${sources[@]}"; do
        if curl -sSfL --retry 3 --retry-all-errors --retry-delay 2 --retry-max-time 60 --connect-timeout 20 \
            -o "$tarball.part" "$source"; then
            mv "$tarball.part" "$tarball"
            break
        fi
        echo "warning: could not download $source" >&2
    done
    [[ -f "$tarball" ]] || { echo "error: no FFmpeg source could be downloaded" >&2; exit 1; }
fi
if command -v sha256sum >/dev/null 2>&1; then
    echo "$sha256  $tarball" | sha256sum -c -
else
    echo "$sha256  $tarball" | shasum -a 256 -c -
fi
tar xf "$tarball" -C "$root/src"
prefix_arg="$prefix"
case "$(uname -s)" in
    Darwin)
        export MACOSX_DEPLOYMENT_TARGET="$macos_target"
        codec_cflags="$codec_cflags -mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"
        codec_ldflags="$codec_ldflags -mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"
        platform=(
            --enable-videotoolbox --enable-audiotoolbox --install-name-dir=@rpath
            --disable-xlib --disable-libxcb --disable-sdl2
            "--extra-objcflags=-mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"
        )
        ;;
    Linux)
        if [[ "${FFMPEG_DISABLE_VAAPI:-0}" == "1" ]]; then
            platform=(--disable-vaapi --disable-xlib --disable-libxcb)
        else
            platform=(--enable-vaapi)  # the app imports VAAPI frames itself (VulkanInterop)
        fi
        ;;
    MINGW*|MSYS*|CYGWIN*)
        command -v cl >/dev/null 2>&1 || {
            echo "error: MSVC cl not found on PATH" >&2
            exit 1
        }
        prefix_arg="$(cygpath -m "$prefix")"
        if [[ -n "${FFMPEG_VCPKG_ROOT:-}" ]]; then
            vcpkg_unix="$(cygpath -u "$FFMPEG_VCPKG_ROOT")"
            vcpkg_win="$(cygpath -m "$FFMPEG_VCPKG_ROOT")"
            codec_cflags="$codec_cflags -I$vcpkg_win/include"
            codec_ldflags="$codec_ldflags -LIBPATH:$vcpkg_win/lib"
            # FFmpeg maps -lmp3lame to mp3lame.lib under MSVC, while vcpkg installs
            # libmp3lame.lib (import library for libmp3lame.dll).
            if [[ -f "$vcpkg_unix/lib/libmp3lame.lib" && ! -f "$vcpkg_unix/lib/mp3lame.lib" ]]; then
                mkdir -p "$root/win-libs"
                cp -f "$vcpkg_unix/lib/libmp3lame.lib" "$root/win-libs/mp3lame.lib"
                codec_ldflags="$codec_ldflags -LIBPATH:$(cygpath -m "$PWD/$root/win-libs")"
            fi
        fi
        codec_cflags="$codec_cflags -MD -DHAVE_UNISTD_H=0"
        platform=(--toolchain=msvc --disable-d3d12va)
        ;;
    *) platform=() ;;
esac
command -v nasm >/dev/null 2>&1 || {
    echo "error: nasm not found on PATH" >&2
    exit 1
}
rm -f "$root/make.log" "$root/install.log"
(
    cd "$root/obj"
    configure_args=(
        --prefix="$prefix_arg" --enable-shared --disable-static --disable-ffplay --disable-ffprobe
        --enable-libmp3lame --enable-libopus --enable-libvpx
        --disable-doc --disable-avdevice --disable-network
        --extra-cflags="$codec_cflags" --extra-ldflags="$codec_ldflags"
        "${platform[@]}"
    )
    {
        printf '%s\n' "${configure_args[*]}"
        "../src/ffmpeg-$version/configure" "${configure_args[@]}"
    } | tee ../configure.log
) || {
    print_failure_logs
    exit 1
}
grep -q "^License: LGPL version 2.1 or later" "$root/configure.log" || {
    echo "error: the FFmpeg configuration is not LGPL" >&2
    exit 1
}
! grep -qE -- '--enable-(gpl|nonfree|libopenh264)' "$root/configure.log" || {
    echo "error: disallowed FFmpeg configure option present" >&2
    exit 1
}
MAKE_BIN="${MAKE:-make}"
use_nice=1
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
        # Avoid spawning an extra MSYS wrapper around make on Windows.
        use_nice=0
        if [[ -z "${MAKE:-}" ]] && ! command -v make >/dev/null 2>&1 && [[ -x /c/msys64/usr/bin/make ]]; then
            MAKE_BIN=/c/msys64/usr/bin/make
        fi
        ;;
esac
# FFmpeg 8.0 out-of-tree parallel make can race creating fftools/resources/ before
# writing graph.html.gz and graph.css.min.
mkdir -p "$root/obj/fftools/resources"
# Few jobs at low priority: other builds share the machine (NT_JOBS overrides).
if [[ "$use_nice" == "1" ]] && command -v nice >/dev/null 2>&1; then
    nice -n 10 "$MAKE_BIN" MAKE="$MAKE_BIN" -C "$root/obj" -j"${NT_JOBS:-3}" > "$root/make.log" 2>&1
else
    "$MAKE_BIN" MAKE="$MAKE_BIN" -C "$root/obj" -j"${NT_JOBS:-3}" > "$root/make.log" 2>&1
fi || {
    print_failure_logs
    exit 1
}
"$MAKE_BIN" MAKE="$MAKE_BIN" -C "$root/obj" install > "$root/install.log" 2>&1 || {
    print_failure_logs
    exit 1
}
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
        # FFmpeg MSVC puts import .lib files in bin/; move them into lib/ to match
        # libdir in the generated .pc files and normalize MSVC linker syntax for CMake.
        mkdir -p "$prefix/lib"
        for libfile in "$prefix"/bin/*.lib; do
            [[ -f "$libfile" ]] && mv -f "$libfile" "$prefix/lib/"
        done
        for pcfile in "$prefix"/lib/pkgconfig/*.pc; do
            [[ -f "$pcfile" ]] || continue
            sed -i -E \
                -e '/^Libs(\.private)?:/ s/-libpath:/-L/g' \
                -e '/^Libs(\.private)?:/ s/ ([A-Za-z0-9_.-]+)\.lib/ -l\1/g' \
                "$pcfile"
        done
        ;;
esac
[[ -x "$prefix/bin/ffmpeg" || -x "$prefix/bin/ffmpeg.exe" ]] || {
    echo "error: the FFmpeg install has no bin/ffmpeg helper" >&2
    exit 1
}
if [[ "$(uname -s)" == "Darwin" ]]; then
    # Allow running bin/ffmpeg directly from build-ffmpeg-lgpl/install in dev builds;
    # package-macos.sh replaces this rpath with @executable_path/../Frameworks.
    otool -l "$prefix/bin/ffmpeg" | grep -q "path @executable_path/../lib " ||
        install_name_tool -add_rpath "@executable_path/../lib" "$prefix/bin/ffmpeg"
    codesign --force --sign - "$prefix/bin/ffmpeg" > /dev/null 2>&1
fi
echo "wrote $prefix"
