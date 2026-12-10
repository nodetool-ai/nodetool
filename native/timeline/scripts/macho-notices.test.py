#!/usr/bin/env python3
"""Portable notice checks for Qt SDK frameworks and plug-ins."""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("macho_deps", Path(__file__).with_name("macho-deps.py"))
macho = importlib.util.module_from_spec(spec)
spec.loader.exec_module(macho)


class QtSdkNoticesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.bundle = self.root / "Timeline.app"
        self.resources = self.bundle / "Contents/Resources"
        self.sdk = self.root / "qt"
        self.framework = "Contents/Frameworks/QtCore.framework"
        self.plugin = "Contents/PlugIns/platforms/libqcocoa.dylib"
        for path in [self.bundle / self.framework / "Versions/A/QtCore",
                     self.bundle / self.plugin,
                     self.sdk / "lib/QtCore.framework/Versions/A/QtCore",
                     self.sdk / "plugins/platforms/libqcocoa.dylib"]:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"\xcf\xfa\xed\xfe")
        license_file = self.resources / "licenses/Qt-LGPL-3.0.txt"
        license_file.parent.mkdir(parents=True)
        license_file.write_text("Full license text\n" * 2000)
        self.metadata = {"prefix": str(self.sdk), "version": "6.12.0",
                         "licenses": ["Qt-LGPL-3.0.txt"],
                         "source": {"url": "https://download.qt.io/official_releases/qt/6.12/6.12.0/single/qt-everywhere-src-6.12.0.tar.xz",
                                    "sha256": "a" * 64}}

    def generate(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(io.StringIO()):
            result = macho.notices([str(self.bundle), "--brew-prefix", str(self.root / "brew"),
                                    "--qt-sdk", json.dumps(self.metadata)])
        (self.resources / "source/SOURCES.txt").write_text(output.getvalue())
        return result

    def test_sdk_framework_and_plugin_have_versioned_source_notices(self):
        self.assertEqual(self.generate(), 0)
        with patch.object(macho, "framework_version", return_value="6.12.0"):
            result = macho.notices_check(str(self.bundle))
        self.assertTrue(result["pass"], result)
        self.assertEqual(result["units"], 2)
        self.assertEqual(result["components"], 1)

    def test_framework_version_mismatch_still_fails(self):
        self.assertEqual(self.generate(), 0)
        with patch.object(macho, "framework_version", return_value="6.11.0"):
            result = macho.notices_check(str(self.bundle))
        self.assertFalse(result["pass"])
        self.assertTrue(any("version" in p["reason"] for p in result["problems"]))

    def test_unidentified_plugin_still_fails(self):
        (self.sdk / "plugins/platforms/libqcocoa.dylib").unlink()
        self.assertEqual(self.generate(), 1)
        with patch.object(macho, "framework_version", return_value="6.12.0"):
            result = macho.notices_check(str(self.bundle))
        self.assertFalse(result["pass"])
        self.assertTrue(any(p.get("unit") == self.plugin for p in result["problems"]))


class NodeRuntimeNoticeTest(unittest.TestCase):
    """The Node.js runtime of the provider sidecar has a notice, through the
    Node block and SOURCES.txt lines of package-macos.sh, and the helpers in
    Contents/Helpers count as the app's own executables."""

    STUBS = r'''
node() { echo 24.22.1; }
curl() {
    local out="" url=""
    while [[ $# -gt 0 ]]; do
        case "$1" in -o) out=$2; shift 2 ;; --retry) shift 2 ;; -*) shift ;; *) url=$1; shift ;; esac
    done
    case "$url" in
        https://raw.githubusercontent.com/nodejs/node/v24.22.1/LICENSE) printf 'Node.js is licensed for use as follows:\n%.0s' {1..50} > "$out" ;;
        https://nodejs.org/dist/v24.22.1/SHASUMS256.txt) printf '%064d  node-v24.22.1.tar.gz\n%s  node-v24.22.1.tar.xz\n' 0 "$SHA" ;;
        *) return 22 ;;
    esac
}
lic=$LIC
'''

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.bundle = self.root / "Timeline.app"
        self.resources = self.bundle / "Contents/Resources"
        self.node = "Contents/Resources/backend/runtime/node"
        for rel in ["Contents/MacOS/nodetool-timeline", "Contents/Helpers/nodetool-daemon",
                    "Contents/Helpers/nodetool-migrate", self.node]:
            (self.bundle / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.bundle / rel).write_bytes(b"\xcf\xfa\xed\xfe")
        (self.resources / "licenses").mkdir(parents=True)
        (self.resources / "source").mkdir(parents=True)

    def run_node_block(self, sha):
        script = Path(__file__).with_name("package-macos.sh").read_text()
        block = script.split("# Node.js runs the provider sidecar", 1)[1].split("\nfor f in", 1)[0]
        lines = script.split('cat "$build/package-notices.txt"\n', 1)[1].split('    echo "miniaudio', 1)[0]
        cwd = self.root / "native/timeline"
        cwd.mkdir(parents=True)
        program = (self.STUBS + "\n#" + block + '\nprintf "%s" "$node_local" > "$OUT"\n{\n' + lines + '} > "$SOURCES"\n')
        return subprocess.run(["bash", "-euo", "pipefail", "-c", program], cwd=cwd, capture_output=True, text=True,
                              env={**os.environ, "LIC": str(self.resources / "licenses"), "SHA": sha,
                                   "OUT": str(self.root / "node-local.json"), "SOURCES": str(self.root / "node-sources.txt")})

    def notices(self, *extra):
        output, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            result = macho.notices([str(self.bundle), "--brew-prefix", str(self.root / "brew"), *extra])
        return result, output.getvalue(), errors.getvalue()

    def test_node_runtime_has_a_notice_with_source_and_licence(self):
        sha = "c" * 64
        ran = self.run_node_block(sha)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        result, output, errors = self.notices("--local", (self.root / "node-local.json").read_text())
        self.assertEqual(result, 0, errors)
        (self.resources / "source/SOURCES.txt").write_text(output + (self.root / "node-sources.txt").read_text())
        check = macho.notices_check(str(self.bundle))
        self.assertTrue(check["pass"], check)
        self.assertEqual((check["units"], check["components"]), (1, 1))
        component = json.loads((self.resources / "source/components.json").read_text())["components"]["Node.js"]
        self.assertEqual(component["files"], [self.node])
        self.assertEqual(component["source"], {"url": "https://nodejs.org/dist/v24.22.1/node-v24.22.1.tar.xz", "sha256": sha})

    def test_node_runtime_without_the_entry_fails(self):
        result, _, errors = self.notices()
        self.assertEqual(result, 1)
        self.assertIn(self.node, errors)
        self.assertNotIn("Contents/Helpers", errors)

    def test_missing_release_checksum_stops_the_script(self):
        ran = self.run_node_block("not-a-checksum")
        self.assertNotEqual(ran.returncode, 0)
        self.assertIn("no SHA-256 for node-v24.22.1.tar.xz", ran.stderr)


class SeveralKegsTest(unittest.TestCase):
    """Two kegs ship libomp.dylib: the keg of the bundled copy wins by bytes or
    by Mach-O UUID, and only a single match decides."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.bundle = self.root / "Timeline.app"
        (self.bundle / "Contents/Frameworks").mkdir(parents=True)
        (self.bundle / "Contents/Resources/licenses").mkdir(parents=True)
        for formula in ("libomp", "llvm"):
            keg = self.root / "brew/Cellar" / formula / "1.0"
            (keg / "lib").mkdir(parents=True)
            (keg / "LICENSE").write_text("licence text of the keg " * 20)
            (keg / "sbom.spdx.json").write_text(json.dumps({"packages": [{
                "name": formula, "versionInfo": "1.0", "downloadLocation": f"https://example.test/{formula}.tar.xz",
                "checksums": [{"algorithm": "SHA256", "checksumValue": "d" * 64}]}]}))
            (self.root / "brew/opt").mkdir(parents=True, exist_ok=True)
            (self.root / "brew/opt" / formula).symlink_to(keg)

    def keg_lib(self, formula, tail):
        path = self.root / "brew/Cellar" / formula / "1.0/lib/libomp.dylib"
        path.write_bytes(b"\xcf\xfa\xed\xfe" + tail)

    def bundled(self, tail):
        (self.bundle / "Contents/Frameworks/libomp.dylib").write_bytes(b"\xcf\xfa\xed\xfe" + tail)

    def notices(self):
        output, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            result = macho.notices([str(self.bundle), "--brew-prefix", str(self.root / "brew")])
        return result, errors.getvalue()

    def components(self):
        data = json.loads((self.bundle / "Contents/Resources/source/components.json").read_text())
        return sorted(data["components"])

    def test_the_keg_with_the_same_bytes_wins(self):
        self.keg_lib("libomp", b"one")
        self.keg_lib("llvm", b"two")
        self.bundled(b"two")
        result, errors = self.notices()
        self.assertEqual((result, errors), (0, ""))
        self.assertEqual(self.components(), ["llvm"])

    def test_the_keg_with_the_same_uuid_wins_when_the_bytes_changed(self):
        self.keg_lib("libomp", b"one")
        self.keg_lib("llvm", b"two")
        self.bundled(b"stripped and re-signed")
        ids = {os.path.realpath(self.root / "brew/Cellar/libomp/1.0/lib/libomp.dylib"): frozenset({"A"}),
               os.path.realpath(self.root / "brew/Cellar/llvm/1.0/lib/libomp.dylib"): frozenset({"B"}),
               os.path.realpath(self.bundle / "Contents/Frameworks/libomp.dylib"): frozenset({"B"})}
        with patch.object(macho, "uuids", lambda path: ids.get(os.path.realpath(path), frozenset())):
            result, errors = self.notices()
        self.assertEqual((result, errors), (0, ""))
        self.assertEqual(self.components(), ["llvm"])

    def test_no_match_stays_ambiguous(self):
        self.keg_lib("libomp", b"one")
        self.keg_lib("llvm", b"two")
        self.bundled(b"three")
        result, errors = self.notices()
        self.assertEqual(result, 1)
        self.assertIn("several origins", errors)

    def test_identical_kegs_stay_ambiguous(self):
        self.keg_lib("libomp", b"same")
        self.keg_lib("llvm", b"same")
        self.bundled(b"same")
        result, errors = self.notices()
        self.assertEqual(result, 1)
        self.assertIn("several origins", errors)


class QtPackagingSelectionTest(unittest.TestCase):
    def test_rewrite_preserves_spaces_in_library_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            app = root / "NodeTool Timeline.app"
            dependency = app / "Contents/Frameworks/QtCore.framework/Versions/A/QtCore"
            dependency.parent.mkdir(parents=True)
            dependency.write_text("Mach-O fixture")
            script = Path(__file__).with_name("package-macos.sh").read_text()
            rewrite = 'frameworks="$app/Contents/Frameworks"' + script.split(
                'frameworks="$app/Contents/Frameworks"', 1)[1].split("# Every rpath", 1)[0]
            stubs = r'''
file() { echo Mach-O; }
otool() {
    for arch in x86_64 arm64; do
        if [[ "$1" == -D ]]; then
            printf '%s (architecture %s):\n@rpath/QtCore.framework/Versions/A/QtCore\n' "$2" "$arch"
        else
            printf '%s (architecture %s):\n\t%s (compatibility version 6.0.0, current version 6.12.0)\n' "$2" "$arch" "$DEPENDENCY"
        fi
    done
}
install_name_tool() { printf '%s\n' "$@" >> "$CAPTURE"; }
app=$APP
'''
            capture = root / "rewrite-args"
            result = subprocess.run(["bash", "-euo", "pipefail", "-c", stubs + rewrite],
                                    env={**os.environ, "APP": str(app), "DEPENDENCY": str(dependency),
                                         "CAPTURE": str(capture)}, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(str(dependency), capture.read_text().splitlines())
            self.assertIn("@rpath/QtCore.framework/Versions/A/QtCore", capture.read_text().splitlines())

    def test_optional_plugins_reach_pruning_but_missing_frameworks_fail(self):
        for location, expected in [("PlugIns/sqldrivers/libqsqlpsql.dylib", 0),
                                   ("Frameworks/QtCore.framework/Versions/A/QtCore", 1)]:
            with self.subTest(location=location), tempfile.TemporaryDirectory() as directory:
                app = Path(directory) / "Timeline.app"
                unit = app / "Contents" / location
                unit.parent.mkdir(parents=True)
                unit.write_text("Mach-O fixture")
                script = Path(__file__).with_name("package-macos.sh").read_text()
                rewrite = 'frameworks="$app/Contents/Frameworks"' + script.split(
                    'frameworks="$app/Contents/Frameworks"', 1)[1].split("# Every rpath", 1)[0]
                stubs = r'''
file() { echo Mach-O; }
otool() {
    if [[ "$1" == -D ]]; then
        printf '%s:\n@rpath/fixture\n' "$2"
    else
        printf '%s:\n\t/missing/libpq.dylib (compatibility version 1.0.0, current version 1.0.0)\n' "$2"
    fi
}
app=$APP
'''
                result = subprocess.run(["bash", "-euo", "pipefail", "-c", stubs + rewrite],
                                        env={**os.environ, "APP": str(app)}, capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertIn("prune candidate" if expected == 0 else "error:", result.stderr)

    def test_universal_dependencies_skip_architecture_headers_and_own_id(self):
        own = "@rpath/QtCore.framework/Versions/A/QtCore"
        dependency = "@rpath/QtGui.framework/Versions/A/QtGui"
        ids = "".join(f"QtCore (architecture {arch}):\n{own}\n" for arch in ["x86_64", "arm64"])
        links = "".join(f"QtCore (architecture {arch}):\n\t{own} (compatibility version 6.0.0, current version 6.12.0)\n\t{dependency} (compatibility version 6.0.0, current version 6.12.0)\n" for arch in ["x86_64", "arm64"])
        with patch.object(macho, "otool", side_effect=lambda args, path: ids if args == ["-D"] else links):
            self.assertEqual(macho.install_name("fixture"), own)
            self.assertEqual(macho.linked("fixture"), [dependency])

    def test_rpaths_preserve_spaces(self):
        output = "Load command 1\n          cmd LC_RPATH\n      cmdsize 80\n         path /tmp/NodeTool Timeline.app/Contents/Frameworks (offset 12)\n"
        with patch.object(macho, "otool", return_value=output * 2):
            self.assertEqual(macho.rpaths("fixture"), ["/tmp/NodeTool Timeline.app/Contents/Frameworks"])

    def test_configure_uses_selected_sdk_before_homebrew(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            scripts = root / "scripts"
            scripts.mkdir()
            shutil.copy(Path(__file__).with_name("package-macos.sh"), scripts)
            tools = root / "tools"
            tools.mkdir()
            sdk = root / "selected Qt SDK"
            (sdk / "bin").mkdir(parents=True)
            commands = {
                scripts / "build-ffmpeg-lgpl.sh": "exit 0",
                sdk / "bin/qmake": "echo 6.12.0",
                sdk / "bin/macdeployqt": "exit 0",
                tools / "brew": "exit 2",
                tools / "cmake": 'printf "%s\\n" "$@" > "$CAPTURE"; printf "%s" "$PKG_CONFIG_PATH" > "$CAPTURE.pc"; exit 17',
            }
            for path, body in commands.items():
                path.write_text("#!/bin/sh\n" + body + "\n")
                path.chmod(0o755)
            capture = root / "configure-args"
            result = subprocess.run(["bash", str(scripts / "package-macos.sh")],
                                    env={**os.environ, "PATH": str(tools) + os.pathsep + os.environ["PATH"],
                                         "QT_PREFIX": str(sdk), "PKG_CONFIG_PATH": "/opt/extra/lib/pkgconfig",
                                         "CAPTURE": str(capture)},
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 17, result.stderr)
            self.assertIn("-DCMAKE_PREFIX_PATH=" + str(sdk), capture.read_text().splitlines())
            pc_paths = Path(str(capture) + ".pc").read_text().split(":")
            self.assertTrue(pc_paths[0].endswith("/build-ffmpeg-lgpl/install/lib/pkgconfig"), pc_paths)
            self.assertIn("/opt/extra/lib/pkgconfig", pc_paths)

    def test_package_macos_copies_icudata_next_to_linked_icuuc(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            build = root / "build"
            app = build / "NodeTool Timeline.app"
            (app / "Contents/Frameworks").mkdir(parents=True)
            (build / "nodetool-timeline.app/Contents/MacOS").mkdir(parents=True)
            icu_lib = root / "icu/lib"
            icu_lib.mkdir(parents=True)
            icuuc = icu_lib / "libicuuc.78.dylib"
            icudata_real = icu_lib / "libicudata.78.3.dylib"
            icudata_real.write_bytes(b"icudata")
            icudata_real.chmod(0o444)
            (icu_lib / "libicudata.78.dylib").symlink_to(icudata_real.name)
            icuuc.write_bytes(b"icuuc")
            script = Path(__file__).with_name("package-macos.sh").read_text()
            copy_block = "icuuc_path=" + script.split("icuuc_path=", 1)[1].split(
                "# macdeployqt rewrites", 1)[0]
            stubs = r'''
otool() {
    if [[ "$2" == *nodetool-timeline ]]; then
        printf '%s:\n\t%s (compatibility version 78.0.0, current version 78.3.0)\n' "$2" "$ICUUC"
    elif [[ "$2" == "$ICUUC" ]]; then
        printf '%s:\n\t@loader_path/libicudata.78.dylib (compatibility version 78.0.0, current version 78.3.0)\n' "$2"
    fi
}
build=$BUILD
app=$APP
'''
            result = subprocess.run(
                ["bash", "-euo", "pipefail", "-c", stubs + copy_block],
                env={**os.environ, "BUILD": str(build), "APP": str(app), "ICUUC": str(icuuc)},
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            copied = app / "Contents/Frameworks/libicudata.78.dylib"
            self.assertTrue(copied.is_file() and not copied.is_symlink())
            self.assertEqual(copied.read_bytes(), b"icudata")
            self.assertTrue(os.access(copied, os.W_OK))


if __name__ == "__main__":
    unittest.main()
