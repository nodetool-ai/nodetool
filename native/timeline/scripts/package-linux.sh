#!/usr/bin/env bash
# Run from the repository root after building build-ci.
set -euo pipefail
build=native/timeline/build-ci
dir="$build/AppDir"
ffmpeg_dir=native/timeline/build-ffmpeg-lgpl/install
[[ -x "$build/nodetool-timeline" ]] ||
    { echo "error: the build has no nodetool-timeline in $build" >&2; exit 1; }
# The daemon that owns the local database (docs/plans/native-apps/daemon.md 6.2),
# its migration helper, the MCP relay, the LGPL ffmpeg CLI helper, and the
# modules folder (service modules, migrate.bin, and chat provider sidecar).
[[ -x "$build/nodetool-daemon" ]] ||
    { echo "error: the build has no nodetool-daemon in $build" >&2; exit 1; }
[[ -s "$build/modules/documents.bin" && -s "$build/modules/documents.manifest.json" && -s "$build/modules/reads.bin" && -s "$build/modules/reads.manifest.json" ]] ||
    { echo "error: the build has no service modules of the in-process store in $build/modules" >&2; exit 1; }
[[ -x "$build/nodetool-migrate" && -s "$build/modules/migrate.bin" ]] ||
    { echo "error: the build has no nodetool-migrate with its migrate.bin in $build" >&2; exit 1; }
[[ -x "$build/nodetool-scheduler" ]] ||
    { echo "error: the build has no nodetool-scheduler in $build" >&2; exit 1; }
[[ -s "$build/modules/descriptors.json" ]] ||
    { echo "error: the build has no descriptors.json in $build/modules" >&2; exit 1; }
[[ -x "$build/nodetool-mcp-relay" ]] ||
    { echo "error: the build has no nodetool-mcp-relay in $build" >&2; exit 1; }
[[ -s "$build/modules/provider-sidecar.mjs" ]] ||
    { echo "error: the build has no provider sidecar in $build/modules" >&2; exit 1; }
[[ -x "$ffmpeg_dir/bin/ffmpeg" ]] ||
    { echo "error: the LGPL FFmpeg install has no bin/ffmpeg in $ffmpeg_dir" >&2; exit 1; }
wasmtime_license=""
for cand in "${WASMTIME_ROOT:-}/LICENSE" "$build/_deps/gr_wasmtime-src/LICENSE"; do
    if [[ -s "$cand" ]]; then wasmtime_license="$cand"; break; fi
done
[[ -n "$wasmtime_license" ]] ||
    { echo "error: no Wasmtime LICENSE in WASMTIME_ROOT or $build/_deps/gr_wasmtime-src" >&2; exit 1; }
wasmtime_lib=""
for cand in "${WASMTIME_ROOT:-}/lib" "$build/_deps/gr_wasmtime-src/lib"; do
    if [[ -d "$cand" ]]; then wasmtime_lib=$(cd "$cand" && pwd); break; fi
done

rm -rf "$dir" && mkdir -p "$dir/usr/bin" "$dir/usr/share/licenses/nodetool-timeline"
cp -R "$build/modules" "$dir/usr/bin/modules"
cp native/timeline/licenses/*.txt native/ui_primitives/resources/licenses/* "$dir/usr/share/licenses/nodetool-timeline/"
cp "$wasmtime_license" "$dir/usr/share/licenses/nodetool-timeline/Wasmtime-Apache-2.0.txt"
cp native/ui_primitives/resources/icons/providers/README.md "$dir/usr/share/licenses/nodetool-timeline/Provider-Icons-notice.md"
# The provider sidecar of local timelines (BundledServer.h): backend/sidecar.mjs
# beside backend/runtime/node.
cmake --build "$build" --target nodetool_sidecar_bundle
NT_SIDECAR_LOG_DIR="$build" native/timeline/scripts/stage-sidecar.sh "$dir/usr/share/nodetool-timeline/backend"
printf '[Desktop Entry]\nType=Application\nName=NodeTool Timeline\nExec=nodetool-timeline\nIcon=nodetool-timeline\nCategories=AudioVideo;\n' > "$dir/nodetool-timeline.desktop"
# Write the existing solid-color icon without depending on ImageMagick or a distro logo.
python3 - "$dir/nodetool-timeline.png" <<'PYTHON'
import struct, sys, zlib
from pathlib import Path
def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
rows = (b'\x00' + b'\x20\x20\x24' * 256) * 256
Path(sys.argv[1]).write_bytes(b'\x89PNG\r\n\x1a\n' +
    chunk(b'IHDR', struct.pack('>IIBBBBB', 256, 256, 8, 2, 0, 0, 0)) +
    chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))
PYTHON
curl -sSfL -o "$RUNNER_TEMP/linuxdeploy" https://github.com/linuxdeploy/linuxdeploy/releases/download/1-alpha-20250213-2/linuxdeploy-x86_64.AppImage
curl -sSfL -o "$RUNNER_TEMP/linuxdeploy-qt" https://github.com/linuxdeploy/linuxdeploy-plugin-qt/releases/download/1-alpha-20250213-1/linuxdeploy-plugin-qt-x86_64.AppImage
(cd "$RUNNER_TEMP" && sha256sum -c - <<'SUMS'
4648f278ab3ef31f819e67c30d50f462640e5365a77637d7e6f2ad9fd0b4522a  linuxdeploy
15106be885c1c48a021198e7e1e9a48ce9d02a86dd0a1848f00bdbf3c1c92724  linuxdeploy-qt
SUMS
)
chmod +x "$RUNNER_TEMP/linuxdeploy" "$RUNNER_TEMP/linuxdeploy-qt"
export PATH="$RUNNER_TEMP:$PATH" QMAKE="$QT_PREFIX/bin/qmake" QML_SOURCES_PATHS=native/timeline/qml APPIMAGE_EXTRACT_AND_RUN=1
# Prepend the LGPL FFmpeg and Wasmtime library folders so linuxdeploy resolves
# libavfilter and the other FFmpeg SONAMEs from the LGPL build rather than system libs.
export LD_LIBRARY_PATH="$PWD/$ffmpeg_dir/lib${wasmtime_lib:+:$wasmtime_lib}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
ln -sf "$RUNNER_TEMP/linuxdeploy-qt" "$RUNNER_TEMP/linuxdeploy-plugin-qt"
optional_execs=()
if [[ -x "$build/nodetool-graph-runner" ]]; then
    optional_execs+=(--executable "$build/nodetool-graph-runner")
fi
linuxdeploy --appdir "$dir" \
  --executable "$build/nodetool-timeline" \
  --executable "$build/nodetool-daemon" \
  --executable "$build/nodetool-migrate" \
  --executable "$build/nodetool-scheduler" \
  ${optional_execs[@]+"${optional_execs[@]}"} \
  --executable "$build/nodetool-mcp-relay" \
  --executable "$ffmpeg_dir/bin/ffmpeg" \
  --desktop-file "$dir/nodetool-timeline.desktop" --icon-file "$dir/nodetool-timeline.png" \
  --plugin qt --output appimage
ls -la ./*.AppImage
