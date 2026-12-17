#!/usr/bin/env bash
# Run from the repository root after building build-ci.
set -euo pipefail
out=native/timeline/build-ci/package-windows
rm -rf "$out" && mkdir -p "$out"
build=native/timeline/build-ci
cp "$build/nodetool-timeline.exe" "$out/"
# The daemon that owns the local database
# (docs/plans/native-apps/daemon.md 6.2), which the client looks for beside
# the app, and the service modules documents.bin and reads.bin of the
# in-process store, which the app reads from `modules` while NODETOOL_DAEMON
# is not set. The daemon reads neither module.
[[ -f "$build/nodetool-daemon.exe" ]] ||
    { echo "error: the build has no nodetool-daemon.exe in $build" >&2; exit 1; }
[[ -s "$build/modules/documents.bin" && -s "$build/modules/documents.manifest.json" && -s "$build/modules/reads.bin" && -s "$build/modules/reads.manifest.json" ]] ||
    { echo "error: the build has no service modules of the in-process store in $build/modules" >&2; exit 1; }
# nodetool-migrate.exe runs the database migrations for the daemon (section
# 8). It sits beside the daemon and reads migrate.bin from `modules`.
[[ -f "$build/nodetool-migrate.exe" && -s "$build/modules/migrate.bin" ]] ||
    { echo "error: the build has no nodetool-migrate.exe with its migrate.bin in $build" >&2; exit 1; }
[[ -f "$build/nodetool-scheduler.exe" ]] ||
    { echo "error: the build has no nodetool-scheduler.exe in $build" >&2; exit 1; }
[[ -s "$build/modules/descriptors.json" ]] ||
    { echo "error: the build has no descriptors.json in $build/modules" >&2; exit 1; }
# nodetool-mcp-relay.exe, the stdio MCP server an agent client starts
# (nodetool_mcp_ship_relay). It sits beside the daemon.
[[ -f "$build/nodetool-mcp-relay.exe" ]] ||
    { echo "error: the build has no nodetool-mcp-relay.exe in $build" >&2; exit 1; }
# The provider sidecar of local chat (nodetool_chat_local_ship_sidecar).
[[ -s "$build/modules/provider-sidecar.mjs" ]] ||
    { echo "error: the build has no provider sidecar in $build/modules" >&2; exit 1; }
# The LGPL ffmpeg CLI helper linked to the shared FFmpeg DLLs beside the app.
# The provider sidecar uses it for audio/video codecs without GPL addons.
[[ -f "$FFMPEG_LGPL_BIN/ffmpeg.exe" ]] ||
    { echo "error: the LGPL FFmpeg install has no ffmpeg.exe in $FFMPEG_LGPL_BIN" >&2; exit 1; }
# Wasmtime runtime DLL from the C API distribution configured via WASMTIME_ROOT.
wasmtime_dll=""
for cand in "${WASMTIME_ROOT:-}/lib/wasmtime.dll" "${WASMTIME_ROOT:-}/bin/wasmtime.dll"; do
    if [[ -f "$cand" ]]; then wasmtime_dll="$cand"; break; fi
done
[[ -n "$wasmtime_dll" ]] ||
    { echo "error: no wasmtime.dll under WASMTIME_ROOT (${WASMTIME_ROOT:-unset})" >&2; exit 1; }
[[ -s "${WASMTIME_ROOT}/LICENSE" ]] ||
    { echo "error: no LICENSE under WASMTIME_ROOT ($WASMTIME_ROOT)" >&2; exit 1; }
cp "$build/nodetool-daemon.exe" "$out/"
cp "$build/nodetool-migrate.exe" "$out/"
cp "$build/nodetool-scheduler.exe" "$out/"
if [[ -f "$build/nodetool-graph-runner.exe" ]]; then
    cp "$build/nodetool-graph-runner.exe" "$out/"
fi
cp "$build/nodetool-mcp-relay.exe" "$out/"
cp "$FFMPEG_LGPL_BIN/ffmpeg.exe" "$out/"
cp "$wasmtime_dll" "$out/"
cp -R "$build/modules" "$out/modules"
# The provider sidecar of local timelines (BundledServer.h): backend/sidecar.mjs
# beside backend/runtime/node.exe.
cmake --build "$build" --target nodetool_sidecar_bundle
NT_SIDECAR_LOG_DIR="$build" native/timeline/scripts/stage-sidecar.sh "$out/backend"
windeployqt --release --qmldir native/timeline/qml --no-translations "$out/nodetool-timeline.exe"
cp "$FFMPEG_LGPL_BIN"/*.dll "$out/"
bins=(nodetool-timeline.exe nodetool-daemon.exe nodetool-migrate.exe nodetool-scheduler.exe nodetool-mcp-relay.exe)
if [[ -f "$out/nodetool-graph-runner.exe" ]]; then
  bins+=(nodetool-graph-runner.exe)
fi
for bin in "${bins[@]}"; do
  pwsh -NoProfile -File "$VCPKG_INSTALLATION_ROOT/scripts/buildsystems/msbuild/applocal.ps1" \
    -targetBinary "$out/$bin" \
    -installedDir "$VCPKG_INSTALLATION_ROOT/installed/x64-windows/bin"
done
mkdir -p "$out/licenses"
for port in harfbuzz freetype zlib bzip2 libpng brotli libvips libwebp tesseract icu; do
  cp "$VCPKG_INSTALLATION_ROOT/installed/x64-windows/share/$port/copyright" "$out/licenses/$port.txt"
done
cp "$WASMTIME_ROOT/LICENSE" "$out/licenses/Wasmtime-Apache-2.0.txt"
cp native/timeline/licenses/*.txt native/ui_primitives/resources/licenses/* "$out/licenses/"
cp native/ui_primitives/resources/icons/providers/README.md "$out/licenses/Provider-Icons-notice.md"
