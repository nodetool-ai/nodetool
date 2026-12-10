#!/usr/bin/env bash
# Packages NodeTool Timeline with the NodeTool server inside, for a test
# build that runs on its own. It runs package-macos.sh, then stages the
# server into Contents/Resources/backend with scripts/stage-server.sh. With
# no arguments the app starts that server (src/server/BundledServer.h) and
# lists its timelines.
#
# The copy keeps the daemon in Contents/Helpers and the service modules of the
# in-process store in Contents/Resources/modules, which package-macos.sh put there.
#
# The bundle has only an ad-hoc signature, like the bundle of
# package-macos.sh. check-package-macos.sh does not apply to it: the backend
# holds native Node modules outside the licence audit of that script.
#
#   scripts/package-macos-with-server.sh
#   # writes build-package/NodeTool Timeline (with server).app and a .zip
set -euo pipefail

cd "$(dirname "$0")/.."
build=${BUILD_DIR:-build-package}

scripts/package-macos.sh

app="$build/NodeTool Timeline (with server).app"
rm -rf "$app"
cp -R "$build/NodeTool Timeline.app" "$app"
NT_SERVER_LOG_DIR="$build" scripts/stage-server.sh "$app/Contents/Resources/backend"
# stage-server.sh replaced the backend folder: stage the provider sidecar again.
NT_SIDECAR_LOG_DIR="$build" scripts/stage-sidecar.sh "$app/Contents/Resources/backend"

# Every Mach-O file needs a valid signature on Apple silicon.
codesign --force --deep --sign - "$app" > "$build/package-with-server-codesign.log" 2>&1 || {
    status=$?
    tail -n 80 "$build/package-with-server-codesign.log" >&2
    exit "$status"
}
codesign --verify --deep "$app"
[[ -x "$app/Contents/Helpers/nodetool-daemon" && -s "$app/Contents/Resources/modules/documents.bin" ]] ||
    { echo "error: the app has no daemon in Contents/Helpers or no service modules of the in-process store in Contents/Resources/modules" >&2; exit 1; }
codesign --verify --strict "$app/Contents/Helpers/nodetool-daemon"
[[ -x "$app/Contents/Helpers/nodetool-migrate" && -s "$app/Contents/Resources/modules/migrate.bin" ]] ||
    { echo "error: the app has no nodetool-migrate in Contents/Helpers or no migrate.bin in Contents/Resources/modules" >&2; exit 1; }
codesign --verify --strict "$app/Contents/Helpers/nodetool-migrate"
[[ -x "$app/Contents/Helpers/nodetool-mcp-relay" ]] ||
    { echo "error: the app has no nodetool-mcp-relay in Contents/Helpers" >&2; exit 1; }
codesign --verify --strict "$app/Contents/Helpers/nodetool-mcp-relay"
[[ -x "$app/Contents/Helpers/ffmpeg" ]] ||
    { echo "error: the app has no LGPL ffmpeg helper in Contents/Helpers" >&2; exit 1; }
codesign --verify --strict "$app/Contents/Helpers/ffmpeg"

arch=$(uname -m)
[[ $arch == x86_64 ]] && arch=x64
zip="$build/nodetool-timeline-with-server-macos-$arch.zip"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
du -sh "$app" "$zip"
