#!/usr/bin/env bash
# Packages nodetool-timeline as a macOS .app (PLAN M6): Qt through
# macdeployqt, FFmpeg as the LGPL shared libraries of
# scripts/build-ffmpeg-lgpl.sh, miniaudio compiled in. The bundle is not
# signed with an identity and not notarized: it carries only the ad-hoc
# signature that Apple silicon needs to run any binary. A release needs a
# Developer ID signature and notarization; that is the user's step.
#
#   scripts/package-macos.sh        # writes build-package/NodeTool Timeline.app
# Then scripts/check-package-macos.sh verifies it.
set -euo pipefail

cd "$(dirname "$0")/.."
build=${BUILD_DIR:-build-package}
qt=${QT_PREFIX:-$(brew --prefix qt)}
[[ -x "$qt/bin/qmake" && -x "$qt/bin/macdeployqt" ]] || {
    echo "error: QT_PREFIX must name a Qt SDK with qmake and macdeployqt" >&2
    exit 1
}
qt_version=$("$qt/bin/qmake" -query QT_VERSION)
scripts/build-ffmpeg-lgpl.sh
ffmpeg="$PWD/build-ffmpeg-lgpl/install"
mkdir -p "$build"

# The graph runner links the ICU that Qt links, so the bundle holds one ICU.
# Homebrew's default icu4c can be newer than the one its Qt was built with,
# and macdeployqt does not copy the data library of a second ICU.
icu=()
qt_icu=$({ otool -L "$qt/lib/QtCore.framework/QtCore" 2>/dev/null || true; } | awk '/libicuuc\./ { print $1; exit }')
if [[ -n "$qt_icu" ]]; then
    icu=(-U 'ICU_*' -DICU_ROOT="$(dirname "$(dirname "$qt_icu")")")
fi

# Prefer the LGPL FFmpeg while keeping caller pkg-config paths (such as
# Homebrew's keg-only libarchive required by vips-cpp.pc).
pkg_config_path="$ffmpeg/lib/pkgconfig"
if libarchive_prefix=$(brew --prefix libarchive 2>/dev/null) && [[ -d "$libarchive_prefix/lib/pkgconfig" ]]; then
    pkg_config_path+=":$libarchive_prefix/lib/pkgconfig"
fi
if [[ -n "${PKG_CONFIG_PATH:-}" ]]; then
    pkg_config_path+=":$PKG_CONFIG_PATH"
fi
PKG_CONFIG_PATH="$pkg_config_path" \
    cmake -S . -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH="$qt" -DNT_MACOS_BUNDLE=ON \
    ${icu[@]+"${icu[@]}"} > "$build/package-configure.log" || {
        status=$?
        tail -n 80 "$build/package-configure.log" >&2
        exit "$status"
    }
# Few jobs at low priority: the machine is shared (NT_JOBS overrides).
nice -n 10 cmake --build "$build" -j "${NT_JOBS:-3}" --target nodetool-timeline nodetool_sidecar_bundle > "$build/package-build.log" || {
    status=$?
    tail -n 120 "$build/package-build.log" >&2
    exit "$status"
}

app="$build/NodeTool Timeline.app"
rm -rf "$app"
cp -R "$build/nodetool-timeline.app" "$app"
app=$(cd "$app" && pwd -P)
# The daemon that owns the local database
# (docs/plans/native-apps/daemon.md 6.2), and the service modules
# documents.bin and reads.bin of the in-process store, which the app uses
# while NODETOOL_DAEMON is not set. The daemon reads neither module. The build
# puts all of them beside the bundle. The client looks for the daemon in
# Contents/Helpers, and the app for the modules in Contents/Resources/modules.
# Not in Contents/MacOS: the modules are data, and sign-macos.sh refuses data
# there.
# nodetool-migrate runs the database migrations for the daemon (section 8). It
# sits beside the daemon, and reads migrate.bin from the same modules folder.
[[ -x "$build/nodetool-daemon" ]] ||
    { echo "error: the build has no nodetool-daemon in $build" >&2; exit 1; }
[[ -s "$build/modules/documents.bin" && -s "$build/modules/reads.bin" ]] ||
    { echo "error: the build has no service modules of the in-process store in $build/modules" >&2; exit 1; }
[[ -x "$build/nodetool-migrate" && -s "$build/modules/migrate.bin" ]] ||
    { echo "error: the build has no nodetool-migrate with its migrate.bin in $build" >&2; exit 1; }
[[ -x "$build/nodetool-scheduler" ]] ||
    { echo "error: the build has no nodetool-scheduler in $build" >&2; exit 1; }
[[ -s "$build/modules/descriptors.json" ]] ||
    { echo "error: the build has no descriptors.json in $build/modules" >&2; exit 1; }
# nodetool-mcp-relay, the stdio MCP server an agent client starts
# (nodetool_mcp_ship_relay). It sits beside the daemon, so a client config
# names one stable path.
[[ -x "$build/nodetool-mcp-relay" ]] ||
    { echo "error: the build has no nodetool-mcp-relay in $build" >&2; exit 1; }
# The provider sidecar of local chat (nodetool_chat_local_ship_sidecar).
[[ -s "$build/modules/provider-sidecar.mjs" ]] ||
    { echo "error: the build has no provider sidecar in $build/modules" >&2; exit 1; }
# The LGPL ffmpeg CLI helper linked to the shared FFmpeg libraries in
# Contents/Frameworks. The provider sidecar uses it for audio/video codecs
# without shipping GPL native Node addons.
[[ -x "$ffmpeg/bin/ffmpeg" ]] ||
    { echo "error: the LGPL FFmpeg install has no bin/ffmpeg in $ffmpeg" >&2; exit 1; }
mkdir -p "$app/Contents/Helpers" "$app/Contents/Resources"
cp "$build/nodetool-daemon" "$app/Contents/Helpers/nodetool-daemon"
cp "$build/nodetool-migrate" "$app/Contents/Helpers/nodetool-migrate"
cp "$build/nodetool-scheduler" "$app/Contents/Helpers/nodetool-scheduler"
if [[ -x "$build/nodetool-graph-runner" ]]; then
    cp "$build/nodetool-graph-runner" "$app/Contents/Helpers/nodetool-graph-runner"
fi
cp "$build/nodetool-mcp-relay" "$app/Contents/Helpers/nodetool-mcp-relay"
cp "$ffmpeg/bin/ffmpeg" "$app/Contents/Helpers/ffmpeg"
rm -rf "$app/Contents/Resources/modules"
cp -R "$build/modules" "$app/Contents/Resources/modules"
# The provider sidecar of local timelines (BundledServer.h): backend/sidecar.mjs
# beside backend/runtime/node. It holds no native addon (check-package-macos.sh).
NT_SIDECAR_LOG_DIR="$build" scripts/stage-sidecar.sh "$app/Contents/Resources/backend"
# Qt frameworks and plugins, the QML imports the module uses, and every
# non-system dylib (FFmpeg) into Contents/Frameworks.
"$qt/bin/macdeployqt" "$app" -qmldir=qml -libpath="$ffmpeg/lib" -always-overwrite -verbose=1 > "$build/package-deploy.log" 2>&1 || {
    status=$?
    tail -n 80 "$build/package-deploy.log" >&2
    exit "$status"
}
# Contents/Helpers/ffmpeg links libavfilter in addition to the five FFmpeg
# libraries the main executable links. Copy its SONAME dylib before the
# install_name_tool pass below rewrites absolute references to @rpath.
libavfilter_soname=$(otool -L "$app/Contents/Helpers/ffmpeg" | awk '/libavfilter\./ { sub(/^@rpath\//, "", $1); print $1; exit }')
if [[ -n "$libavfilter_soname" && ! -e "$app/Contents/Frameworks/$libavfilter_soname" ]]; then
    cp -L "$ffmpeg/lib/$libavfilter_soname" "$app/Contents/Frameworks/$libavfilter_soname"
fi

# Homebrew ICU links libicudata through @loader_path, which macdeployqt does
# not follow, so the copied libicuuc and libicui18n would load nothing. Copy
# each @loader_path library a framework names from its Homebrew keg.
brew_opt="$(brew --prefix)/opt"
for f in "$app/Contents/Frameworks/"*.dylib; do
    while IFS= read -r name; do
        [[ -e "$app/Contents/Frameworks/$name" ]] && continue
        src=$(find -L "$brew_opt" -maxdepth 3 -path "*/lib/$name" -print -quit 2> /dev/null || true)
        [[ -n "$src" ]] ||
            { echo "error: $(basename "$f") needs @loader_path/$name, which no keg in $brew_opt has" >&2; exit 1; }
        cp -L "$src" "$app/Contents/Frameworks/$name"
        chmod u+w "$app/Contents/Frameworks/$name"
    done < <(otool -L "$f" | sed -nE 's|^[[:space:]]+@loader_path/([^ /]+) \(compatibility.*|\1|p')
done

# macdeployqt rewrites the Qt paths it knows, but Homebrew splits Qt into
# kegs (qtbase, qtdeclarative, ...) whose frameworks link each other by
# absolute paths, and some libraries keep their Cellar rpaths. Point every
# absolute reference at the copy in Contents/Frameworks (@rpath), and drop
# every rpath outside the bundle. Missing application/framework dependencies
# fail here. Broken plug-ins reach the pruning and final dependency audit below.
frameworks="$app/Contents/Frameworks"
missing=0
while IFS= read -r f; do
    file -b "$f" | grep -q "Mach-O" || continue
    id=$(otool -D "$f" | sed -E '/:$/d; /^[[:space:]]*$/d; s/^[[:space:]]+//' | sort -u)  # a dylib's own install name, listed first by otool -L
    while IFS= read -r dep; do
        case "$dep" in /System/* | /usr/lib/* | @*) continue ;; esac
        if [[ "$dep" == *.framework/* ]]; then
            rel=$(sed -E 's|.*/([^/]+\.framework/.*)|\1|' <<< "$dep")  # Name.framework/Versions/A/Name
        else
            rel=$(basename "$dep")
        fi
        if [[ "$dep" == "$id" ]]; then
            install_name_tool -id "@rpath/$rel" "$f" 2> /dev/null
        elif [[ -e "$frameworks/$rel" ]]; then
            install_name_tool -change "$dep" "@rpath/$rel" "$f" 2> /dev/null
        elif [[ "$f" == "$app/Contents/PlugIns/"* || "$f" == "$app/Contents/Resources/qml/"* ]]; then
            echo "prune candidate: $(basename "$f") needs missing $dep" >&2
        else
            echo "error: $(basename "$f") needs $dep, which the bundle does not have" >&2
            missing=1
        fi
    done < <(otool -L "$f" | tail -n +2 | sed -E '/ \(compatibility/!d; s/^[[:space:]]+//; s/ \(compatibility.*$//')
done < <(find "$app" -type f)
[[ $missing == 0 ]] || exit 1
# The helpers link their libraries through @rpath, as the app does, so each
# one looks in Contents/Frameworks. macdeployqt gives that rpath to the app
# only.
for helper in "$app/Contents/Helpers/"*; do
    otool -L "$helper" | grep -q "@rpath/" || continue
    if otool -l "$helper" | grep -q "path @executable_path/../lib "; then
        install_name_tool -delete_rpath "@executable_path/../lib" "$helper"
    fi
    otool -l "$helper" | grep -q "path @executable_path/../Frameworks " ||
        install_name_tool -add_rpath "@executable_path/../Frameworks" "$helper"
done
# Every rpath that leaves the bundle goes, and so does every plug-in whose
# libraries the bundle does not have (QtPdf, the virtual keyboard, Qt 3D...):
# the app uses none of them, or their libraries would be here.
# The report goes to a file, so print it when problems remain: a bare exit
# status leaves the CI log without a reason.
python3 scripts/macho-deps.py prune "$app" > "$build/package-prune.json" || {
    status=$?
    echo "error: dependency problems remain after pruning ($build/package-prune.json):" >&2
    cat "$build/package-prune.json" >&2
    exit "$status"
}

# Licences, notices and source (review F8). Full texts only, from
# licenses/ in this repository, from the FFmpeg source and from the Node.js
# release; a missing text fails the script.
lic="$app/Contents/Resources/licenses"
rm -rf "$lic"
mkdir -p "$lic"
ffsrc=$(ls -d build-ffmpeg-lgpl/src/ffmpeg-* | head -1)
cp licenses/LGPL-3.0.txt "$lic/Qt-LGPL-3.0.txt"
cp licenses/GPL-3.0.txt "$lic/Qt-GPL-3.0.txt"  # the LGPL v3 adds its terms to the GPL v3
cp "$ffsrc/COPYING.LGPLv2.1" "$lic/FFmpeg-LGPL-2.1.txt"
awk '/^This software is available as a choice/{f=1} f' ../audio-io/third_party/miniaudio.h > "$lic/miniaudio.txt"
cp ../ui_primitives/resources/licenses/LICENSE-Inter.txt "$lic/Inter-OFL-1.1.txt"
cp ../ui_primitives/resources/licenses/LICENSE-JetBrainsMono.txt "$lic/JetBrainsMono-OFL-1.1.txt"
cp ../ui_primitives/resources/licenses/LICENSE-MUI.txt "$lic/MUI-MIT.txt"
cp ../ui_primitives/resources/licenses/LICENSE-Material-Icons.txt "$lic/Material-Icons-Apache-2.0.txt"
cp ../ui_primitives/resources/licenses/MATERIAL-ICONS.md "$lic/Material-Icons-notice.md"
cp ../ui_primitives/resources/icons/providers/README.md "$lic/Provider-Icons-notice.md"
cp ../timeline-player/third_party/yoga/LICENSE "$lic/Yoga-MIT.txt"
cp licenses/FilmCraft-MIT.txt "$lic/FilmCraft-MIT.txt"
# Node.js runs the provider sidecar: backend/runtime/node is the nodejs.org
# build that stage-sidecar.sh copied. Its LICENSE holds the MIT terms and the
# notices of the libraries built into it. The text comes from the release tag,
# the source checksum from the release's SHASUMS256.txt.
node_version=$(cd ../.. && node -p "require('./electron/scripts/node-runtime.constants.cjs').NODE_RUNTIME_VERSION")
node_tar="node-v$node_version.tar.xz"
node_source="https://nodejs.org/dist/v$node_version/$node_tar"
curl -fsSL --retry 3 "https://raw.githubusercontent.com/nodejs/node/v$node_version/LICENSE" -o "$lic/Node.js-LICENSE.txt"
node_sha=$(curl -fsSL --retry 3 "https://nodejs.org/dist/v$node_version/SHASUMS256.txt" | awk -v f="$node_tar" '$2 == f { print $1 }')
[[ $node_sha =~ ^[0-9a-f]{64}$ ]] || { echo "error: no SHA-256 for $node_tar in the Node.js $node_version checksums" >&2; exit 1; }
node_local="{\"name\":\"Node.js\",\"match\":\"^node\$\",\"version\":\"$node_version\",\"licenses\":[\"Node.js-LICENSE.txt\"],\"source\":{\"url\":\"$node_source\",\"sha256\":\"$node_sha\"}}"
for f in "$lic"/*.txt; do [[ -s "$f" ]] || { echo "error: empty licence $f" >&2; exit 1; }; done
# Wasmtime comes from FetchContent, not from a keg. The archive URL and the
# SHA-256 are the ones native/graph-runner/cmake/host-wasm.cmake pins for this
# machine; the Apache-2.0 text is the LICENSE in the fetched archive.
case "$(uname -m)" in
    arm64) wasmtime_platform=aarch64-macos ;;
    x86_64) wasmtime_platform=x86_64-macos ;;
    *) echo "error: no Wasmtime platform for $(uname -m)" >&2; exit 1 ;;
esac
wasmtime_cmake=../graph-runner/cmake/host-wasm.cmake
wasmtime_version=$(sed -nE 's|.*/download/v([0-9.]+)/wasmtime-v.*|\1|p' "$wasmtime_cmake" | head -1)
wasmtime_sha=$(awk -v p="$wasmtime_platform" '$0 ~ "gr_wasmtime_platform " p "[)]" { getline; gsub(/[)]/, "", $2); print $2; exit }' "$wasmtime_cmake")
[[ $wasmtime_version =~ ^[0-9.]+$ && $wasmtime_sha =~ ^[0-9a-f]{64}$ ]] || { echo "error: no Wasmtime version or SHA-256 for $wasmtime_platform in $wasmtime_cmake" >&2; exit 1; }
wasmtime_url="https://github.com/bytecodealliance/wasmtime/releases/download/v$wasmtime_version/wasmtime-v$wasmtime_version-$wasmtime_platform-c-api.tar.xz"
cp "$build/_deps/gr_wasmtime-src/LICENSE" "$lic/Wasmtime-Apache-2.0.txt"
wasmtime_local="{\"name\":\"Wasmtime\",\"match\":\"^libwasmtime[.]\",\"version\":\"$wasmtime_version\",\"licenses\":[\"Wasmtime-Apache-2.0.txt\"],\"source\":{\"url\":\"$wasmtime_url\",\"sha256\":\"$wasmtime_sha\"}}"
# The cfitsio and leptonica kegs ship no licence text. Each text comes from the
# source archive the keg's own install record names, after the archive matches
# the SHA-256 in that record (the same record macho-deps.py reads).
keg_licence() { # formula, member of the archive, output file
    local keg url sha archive
    keg=$(compgen -G "$(brew --prefix)/Cellar/$1/*/" | head -1) || true
    [[ -n $keg ]] || { echo "error: no $1 keg in $(brew --prefix)/Cellar" >&2; exit 1; }
    read -r url sha < <(python3 - "$keg/sbom.spdx.json" "$1" <<'PYTHON'
import json, sys
path, formula = sys.argv[1:]
pkg = next(p for p in json.load(open(path))["packages"] if p["name"] == formula)
print(pkg["downloadLocation"], next(c["checksumValue"] for c in pkg["checksums"] if c["algorithm"] == "SHA256"))
PYTHON
)
    [[ $url =~ ^https://.*[.]tar[.]gz$ && $sha =~ ^[0-9a-f]{64}$ ]] || { echo "error: the $1 keg record names no source archive" >&2; exit 1; }
    archive="$build/keg-source-$1.tar.gz"
    curl -fsSL --retry 3 "$url" -o "$archive"
    [[ $(shasum -a 256 "$archive" | cut -d' ' -f1) == "$sha" ]] || { echo "error: $url does not match the SHA-256 in the $1 keg record" >&2; exit 1; }
    tar -xzOf "$archive" "$(tar -tzf "$archive" | head -1 | cut -d/ -f1)/$2" > "$3"
    [[ -s $3 ]] || { echo "error: no licence $2 in $url" >&2; exit 1; }
}
keg_licence cfitsio licenses/License.txt "$lic/cfitsio-licence.txt"
keg_licence leptonica leptonica-license.txt "$lic/leptonica-licence.txt"
# The corresponding source of the LGPL libraries. FFmpeg: the exact source
# tarball and configure line, in the bundle. Qt comes from the selected SDK
# or Homebrew. Other copied libraries (OpenSSL, GLib, PCRE2, ICU, FreeType...)
# come from their unmodified Homebrew bottles. The list comes from the Mach-O files in the bundle, and
# each keg's own install record (sbom.spdx.json, .brew/<formula>.rb) names
# its source archive, patches and licence texts, so a newer Homebrew metadata
# cannot name a source the bundle was not built from (review F4, M6 F8).
src="$app/Contents/Resources/source"
rm -rf "$src"
mkdir -p "$src"
cp build-ffmpeg-lgpl/ffmpeg-*.tar.xz "$src/"
ffmpeg_tar=$(basename "$src"/ffmpeg-*.tar.xz)
ffmpeg_version=${ffmpeg_tar#ffmpeg-}
ffmpeg_version=${ffmpeg_version%.tar.xz}
# Qt uses the full LGPL and GPL texts copied above.
qt_notice=()
if [[ -n "${QT_PREFIX:-}" ]]; then
    qt_archive="qt-everywhere-src-$qt_version.tar.xz"
    qt_source_url="https://download.qt.io/official_releases/qt/${qt_version%.*}/$qt_version/single/$qt_archive"
    curl -fsSL --retry 3 "$qt_source_url.sha256" -o "$build/qt-source.sha256"
    qt_sdk=$(python3 - "$qt" "$qt_version" "$qt_source_url" "$build/qt-source.sha256" "$qt_archive" <<'PYTHON'
import json, re, sys
prefix, version, url, checksum_file, archive = sys.argv[1:]
checksum, filename = open(checksum_file).read().split()
if not re.fullmatch(r"[0-9a-f]{64}", checksum) or filename.lstrip("*") != archive:
    raise SystemExit("Qt source checksum does not name the selected SDK version")
print(json.dumps({"prefix": prefix, "version": version,
                  "licenses": ["Qt-LGPL-3.0.txt", "Qt-GPL-3.0.txt"],
                  "source": {"url": url, "sha256": checksum}}))
PYTHON
)
    qt_notice=(--qt-sdk "$qt_sdk")
fi
python3 scripts/macho-deps.py notices "$app" --brew-prefix "$(brew --prefix)" ${qt_notice[@]+"${qt_notice[@]}"} \
    --local "$node_local" --local "$wasmtime_local" \
    --local "{\"name\":\"FFmpeg\",\"match\":\"^lib(avcodec|avformat|avutil|avfilter|swscale|swresample)[.]\",\"version\":\"$ffmpeg_version\",\"licenses\":[\"FFmpeg-LGPL-2.1.txt\"],\"source\":{\"file\":\"$ffmpeg_tar\"}}" \
    --default-licence "qt=Qt-LGPL-3.0.txt,Qt-GPL-3.0.txt" \
    --default-licence "cfitsio=cfitsio-licence.txt" --default-licence "leptonica=leptonica-licence.txt" > "$build/package-notices.txt"
{
    echo "NodeTool Timeline $(git rev-parse --short HEAD 2> /dev/null || echo unknown): corresponding source and build information"
    echo
    echo "This application links the following libraries dynamically. You may replace them with"
    echo "modified versions built from the sources below; the application loads them from"
    echo "Contents/Frameworks through @rpath."
    echo
    echo "FFmpeg (GNU LGPL 2.1 or later, licenses/FFmpeg-LGPL-2.1.txt), Contents/Frameworks/libav* and Contents/Helpers/ffmpeg"
    echo "  source: $(basename "$src"/ffmpeg-*.tar.xz) in this folder, sha256 $(shasum -a 256 "$src"/ffmpeg-*.tar.xz | cut -d' ' -f1)"
    # The configuration the shipped library reports (avcodec_configuration()).
    strings "$app/Contents/Frameworks/libavcodec.62.dylib" > "$build/avcodec-strings.txt"
    echo "  configured with: $(grep -m1 -- '^--prefix=' "$build/avcodec-strings.txt")"
    echo "  built by: native/timeline/scripts/build-ffmpeg-lgpl.sh"
    echo
    echo "Qt (GNU LGPL 3, licenses/Qt-LGPL-3.0.txt and Qt-GPL-3.0.txt) and other libraries in"
    echo "Contents/Frameworks and Contents/PlugIns: selected SDK or Homebrew kegs, with source, patches,"
    echo "recipe and licence texts (licenses/third-party/<formula>/; components.json in this folder):"
    cat "$build/package-notices.txt"
    echo
    echo "Node.js $node_version (MIT, licenses/Node.js-LICENSE.txt with the notices of the libraries built into it),"
    echo "the nodejs.org build in Contents/Resources/backend/runtime/node that runs the provider sidecar."
    echo "  source: $node_source"
    echo "    sha256 $node_sha"
    echo
    echo "miniaudio 0.11.22 (public domain or MIT No Attribution, licenses/miniaudio.txt), compiled in."
    echo "Wasmtime $wasmtime_version (Apache 2.0, licenses/Wasmtime-Apache-2.0.txt), Contents/Frameworks/libwasmtime.dylib."
    echo "  source: $wasmtime_url"
    echo "    sha256 $wasmtime_sha"
    echo "Yoga 3.2.1 (MIT), compiled in (licenses/Yoga-MIT.txt)."
    echo "FilmCraft (MIT), algorithms ported to this editor (licenses/FilmCraft-MIT.txt)."
    echo "Inter and JetBrains Mono (SIL Open Font License 1.1), embedded."
    echo "MUI icons (MIT), Material Icons (Apache 2.0), and provider icons: see licenses/."
} > "$src/SOURCES.txt"

# install_name_tool invalidated the linker's ad-hoc signatures: renew them
# (ad-hoc, no identity).
codesign --force --deep --sign - "$app" > "$build/package-codesign.log" 2>&1 || {
    status=$?
    tail -n 40 "$build/package-codesign.log" >&2
    exit "$status"
}
echo "wrote $app"
