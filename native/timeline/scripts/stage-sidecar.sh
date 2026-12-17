#!/usr/bin/env bash
# Stages the provider sidecar of local timelines (docs/plans/native-apps/sidecar.md,
# step T6) into the backend folder DEST: packages/sidecar/dist/sidecar.mjs as
# DEST/sidecar.mjs, beside the Node runtime that Electron ships in
# DEST/runtime/node (runtime/node.exe on Windows). The app starts it through
# src/server/BundledServer.h at the first generation call of a local timeline.
# Runs on macOS, Windows (Git Bash) and Linux, for the host platform.
#
# The bundle comes from the CMake target nodetool_sidecar_bundle
# (npm run bundle --workspace=packages/sidecar). It is one ES module with no
# native addon. A "with server" package calls this script again after
# scripts/stage-server.sh, which replaces DEST and its runtime.
#
#   scripts/stage-sidecar.sh DEST
#   NT_SIDECAR_LOG_DIR=build-package scripts/stage-sidecar.sh DEST
set -euo pipefail

[[ $# == 1 ]] || { echo "usage: $0 DEST" >&2; exit 2; }
mkdir -p "$1"
dest=$(cd "$1" && pwd)
root=$(cd "$(dirname "$0")/../../.." && pwd)
logs=${NT_SIDECAR_LOG_DIR:-$(dirname "$dest")}
mkdir -p "$logs"
logs=$(cd "$logs" && pwd)

bundle="$root/packages/sidecar/dist/sidecar.mjs"
[[ -s "$bundle" ]] ||
    { echo "error: no provider sidecar at $bundle: build the CMake target nodetool_sidecar_bundle first" >&2; exit 1; }

version=$(cd "$root" && node -p "require('./electron/scripts/node-runtime.constants.cjs').NODE_RUNTIME_VERSION")
platform=$(node -p process.platform)
arch=$(node -p process.arch)
binary=node
[[ $platform == win32 ]] && binary=node.exe
if [[ ! -x "$dest/runtime/$binary" ]]; then
    (cd "$root/electron" && node scripts/fetch-node-runtime.mjs "$platform-$arch" > "$logs/sidecar-node.log")
    runtime="$root/electron/.node-runtime/$version/$platform-$arch/$binary"
    [[ -f "$runtime" ]] || { echo "error: no Node runtime at $runtime" >&2; exit 1; }
    mkdir -p "$dest/runtime"
    cp "$runtime" "$dest/runtime/$binary"
    chmod 755 "$dest/runtime/$binary"
fi
cp "$bundle" "$dest/sidecar.mjs"
rm -f "$dest"/sidecar-*.mjs
# The provider data files and split ES module chunks the bundle reads beside
# itself (model manifests, the Comfy GPU catalog, lazy provider/route chunks),
# as packages/sidecar/scripts/bundle.mjs staged them.
assets="$root/packages/sidecar/dist/sidecar-assets.json"
[[ -s "$assets" ]] ||
    { echo "error: no $assets: build the CMake target nodetool_sidecar_bundle first" >&2; exit 1; }
for name in $(node -e 'for (const n of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))) console.log(n)' "$assets"); do
    cp "$root/packages/sidecar/dist/$name" "$dest/$name"
done
du -sh "$dest/sidecar.mjs"
