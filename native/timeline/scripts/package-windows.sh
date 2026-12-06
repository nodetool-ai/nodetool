#!/usr/bin/env bash
# Run from the repository root after building build-ci.
set -euo pipefail
out=native/timeline/build-ci/package-windows
rm -rf "$out" && mkdir -p "$out"
cp native/timeline/build-ci/nodetool-timeline.exe "$out/"
# The daemon that owns the local database
# (docs/plans/native-apps/daemon.md 6.2), which the client looks for beside
# the app, and the service modules documents.bin and reads.bin of the
# in-process store, which the app reads from `modules` while NODETOOL_DAEMON
# is not set. The daemon reads neither module.
build=native/timeline/build-ci
[[ -f "$build/nodetool-daemon.exe" ]] ||
    { echo "error: the build has no nodetool-daemon.exe in $build" >&2; exit 1; }
[[ -s "$build/modules/documents.bin" && -s "$build/modules/reads.bin" ]] ||
    { echo "error: the build has no service modules of the in-process store in $build/modules" >&2; exit 1; }
# nodetool-migrate.exe runs the database migrations for the daemon (section
# 8). It sits beside the daemon and reads migrate.bin from `modules`.
[[ -f "$build/nodetool-migrate.exe" && -s "$build/modules/migrate.bin" ]] ||
    { echo "error: the build has no nodetool-migrate.exe with its migrate.bin in $build" >&2; exit 1; }
# The provider sidecar of local chat (nodetool_chat_local_ship_sidecar).
[[ -s "$build/modules/provider-sidecar.mjs" ]] ||
    { echo "error: the build has no provider sidecar in $build/modules" >&2; exit 1; }
cp "$build/nodetool-daemon.exe" "$out/"
cp "$build/nodetool-migrate.exe" "$out/"
cp -R "$build/modules" "$out/modules"
# The provider sidecar of local timelines (BundledServer.h): backend/sidecar.mjs
# beside backend/runtime/node.exe.
cmake --build "$build" --target nodetool_sidecar_bundle
NT_SIDECAR_LOG_DIR="$build" native/timeline/scripts/stage-sidecar.sh "$out/backend"
windeployqt --release --qmldir native/timeline/qml --no-translations "$out/nodetool-timeline.exe"
cp "$FFMPEG_LGPL_BIN"/*.dll "$out/"
pwsh -NoProfile -File "$VCPKG_INSTALLATION_ROOT/scripts/buildsystems/msbuild/applocal.ps1" \
  -targetBinary "$out/nodetool-timeline.exe" \
  -installedDir "$VCPKG_INSTALLATION_ROOT/installed/x64-windows/bin"
pwsh -NoProfile -File "$VCPKG_INSTALLATION_ROOT/scripts/buildsystems/msbuild/applocal.ps1" \
  -targetBinary "$out/nodetool-daemon.exe" \
  -installedDir "$VCPKG_INSTALLATION_ROOT/installed/x64-windows/bin"
pwsh -NoProfile -File "$VCPKG_INSTALLATION_ROOT/scripts/buildsystems/msbuild/applocal.ps1" \
  -targetBinary "$out/nodetool-migrate.exe" \
  -installedDir "$VCPKG_INSTALLATION_ROOT/installed/x64-windows/bin"
mkdir -p "$out/licenses"
for port in harfbuzz freetype zlib bzip2 libpng brotli; do
  cp "$VCPKG_INSTALLATION_ROOT/installed/x64-windows/share/$port/copyright" "$out/licenses/$port.txt"
done
cp native/timeline/licenses/*.txt native/ui_primitives/resources/licenses/* "$out/licenses/"
cp native/ui_primitives/resources/icons/providers/README.md "$out/licenses/Provider-Icons-notice.md"
