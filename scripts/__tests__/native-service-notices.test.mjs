import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectFetchedNotices,
  debianLibraryNotices,
  formatServiceNotices,
  macLibraryNotices,
  nativeServiceNotices
} from "../release/native-service-notices.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "native-service-notices-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe("native service third-party notices", () => {
  it("collects unified native-runtime notices across graph-runner and document-service builds", () => {
    const root = tree({
      "build-gr/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "build-gr/_deps/rt_stb-src/LICENSE": "stb public domain",
      "build-gr/_deps/wgpu_native-src/include/webgpu/wgpu.h": "",
      "build-gr/_deps/gr_wasmtime-src/LICENSE": "wasmtime Apache-2.0",
      "build-doc/_deps/immer-src/LICENSE": "BSL-1.0 immer",
      "deps/lib/libvips.so.42": "",
      "deps/lib/libwebp.so.7": "",
      "deps/lib/libtesseract.so.5": "",
      "bundle/nodetool-graph-runner": "",
      "bundle/timeline-document-service": "",
      "bundle/lib/libQt6Core.so.6": "",
      "bundle/lib/libwasmtime.so": "",
      "bundle/lib/libvips.so.42": "",
      "bundle/lib/libwebp.so.7": "",
      "bundle/lib/libtesseract.so.5": ""
    });
    const found = nativeServiceNotices({
      service: "native-runtime",
      target: "linux-x64",
      bundle: join(root, "bundle"),
      builds: [join(root, "build-gr"), join(root, "build-doc")],
      depsPrefix: join(root, "deps")
    });
    expect(found.map(n => n.name)).toEqual([
      "Wasmtime",
      "JSON for Modern C++",
      "stb",
      "wgpu-native",
      "Immer",
      "Yoga",
      "miniaudio",
      "FilmCraft",
      "Qt 6",
      "Tesseract OCR",
      "libvips",
      "libwebp"
    ]);
    const formatted = formatServiceNotices("native-runtime", found);
    expect(formatted).toContain("GNU LESSER GENERAL PUBLIC LICENSE");
    expect(formatted).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(formatted).toContain("FilmCraft");
  });

  it("fails closed when build directories, _deps, or fetched sources are missing", () => {
    const root = tree({
      "empty-build/_deps/placeholder.txt": "",
      "no-deps-build/CMakeCache.txt": "",
      "bundle/nodetool-graph-runner": ""
    });
    expect(() => collectFetchedNotices(join(root, "does-not-exist"))).toThrow(/build directory missing/i);
    expect(() => collectFetchedNotices(join(root, "no-deps-build"))).toThrow(/_deps directory missing/i);
    expect(() => collectFetchedNotices(join(root, "empty-build"))).toThrow(/no fetched dependencies/i);
    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "linux-x64",
        bundle: join(root, "bundle"),
        builds: []
      })
    ).toThrow(/build directory/i);
    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "linux-x64",
        bundle: join(root, "bundle"),
        builds: [join(root, "does-not-exist")]
      })
    ).toThrow(/build directory missing/i);
  });

  it("records FFmpeg version, immutable source URL, checksum, and configure line on Unix", () => {
    const root = tree({
      "build-gr/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "bundle/nodetool-graph-runner": "",
      "bundle/lib/libavcodec.so.62": "configuration: --prefix=/tmp/ff --enable-shared --enable-libmp3lame",
      "ffmpeg/configure.log": "--prefix=/tmp/ff --enable-shared --enable-libmp3lame --enable-libopus --enable-libvpx\nLicense: LGPL version 2.1 or later\n"
    });
    const found = nativeServiceNotices({
      service: "native-runtime",
      target: "linux-x64",
      bundle: join(root, "bundle"),
      builds: [join(root, "build-gr")],
      ffmpegConfigureLog: join(root, "ffmpeg/configure.log")
    });
    const ffmpeg = found.find(n => n.name.startsWith("FFmpeg"));
    expect(ffmpeg).toBeDefined();
    expect(ffmpeg.note).toContain("8.0");
    expect(ffmpeg.note).toContain("https://ffmpeg.org/releases/ffmpeg-8.0.tar.xz");
    expect(ffmpeg.note).toContain("b2751fccb6cc4c77708113cd78b561059b6fa904b24162fa0be2d60273d27b8e");
    expect(ffmpeg.note).toContain("--enable-libmp3lame --enable-libopus --enable-libvpx");
  });

  it("attributes pinned graph-runner dependencies installed under depsPrefix/lib64", () => {
    const root = tree({
      "build-gr/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "deps/lib64/libtesseract.so.5": "",
      "deps/lib64/libwebp.so.7": "",
      "deps/lib/libfribidi.0.dylib": "",
      "deps/lib/libpango-1.0.0.dylib": "",
      "deps/lib/libpangocairo-1.0.0.dylib": "",
      "deps/lib/libpangoft2-1.0.0.dylib": "",
      "deps/lib/libleptonica.6.dylib": "",
      "bundle/nodetool-graph-runner": "",
      "bundle/lib/libtesseract.so.5": "",
      "bundle/lib/libwebp.so.7": "",
      "bundle/lib/libfribidi.0.dylib": "",
      "bundle/lib/libpango-1.0.0.dylib": "",
      "bundle/lib/libpangocairo-1.0.0.dylib": "",
      "bundle/lib/libpangoft2-1.0.0.dylib": "",
      "bundle/lib/libleptonica.6.dylib": ""
    });
    const found = nativeServiceNotices({
      service: "native-runtime",
      target: "linux-x64",
      bundle: join(root, "bundle"),
      builds: [join(root, "build-gr")],
      depsPrefix: join(root, "deps"),
      rpmQuery: () => { throw new Error("rpm should not be queried for pinned lib64 deps"); }
    });
    expect(found.map(n => n.name)).toContain("Tesseract OCR");
    expect(found.map(n => n.name)).toContain("libwebp");
    expect(found.map(n => n.name)).toContain("FriBidi");
    expect(found.map(n => n.name)).toContain("Pango");
    expect(found.map(n => n.name)).toContain("Leptonica");
  });

  it("splits colon-separated CMAKE_PREFIX_PATH for Linux static curl and fails closed when copyright is missing", () => {
    const root = tree({
      "build-gr/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "build-gr/net/CMakeFiles/dummy": "",
      "curl-prefix/share/curl/copyright": "curl MIT/X derivate license",
      "bundle/nodetool-graph-runner": ""
    });
    const found = nativeServiceNotices({
      service: "native-runtime",
      target: "linux-x64",
      bundle: join(root, "bundle"),
      builds: [join(root, "build-gr")],
      prefix: `${join(root, "curl-prefix")}:${join(root, "ffmpeg-prefix")}`
    });
    const curl = found.find(n => n.name === "curl");
    expect(curl).toBeDefined();
    expect(curl.text).toContain("curl MIT/X derivate license");

    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "linux-x64",
        bundle: join(root, "bundle"),
        builds: [join(root, "build-gr")],
        prefix: `${join(root, "missing-curl")}:${join(root, "ffmpeg-prefix")}`
      })
    ).toThrow(/curl.*copyright/i);
  });

  it("validates every required license file individually and rejects missing or empty companion texts", () => {
    const missingGplRoot = tree({
      "build-gr/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "native/game/licenses/Qt-LGPL-3.0.txt": "Qt LGPL 3.0 text",
      "bundle/nodetool-graph-runner": "",
      "bundle/lib/libQt6Core.so.6": ""
    });
    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "linux-x64",
        bundle: join(missingGplRoot, "bundle"),
        builds: [join(missingGplRoot, "build-gr")],
        root: missingGplRoot
      })
    ).toThrow(/Qt-GPL-3\.0\.txt/);

    const emptyGplRoot = tree({
      "build-gr/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "native/game/licenses/Qt-LGPL-3.0.txt": "Qt LGPL 3.0 text",
      "native/game/licenses/Qt-GPL-3.0.txt": "   \n",
      "bundle/nodetool-graph-runner": "",
      "bundle/lib/libQt6Core.so.6": ""
    });
    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "linux-x64",
        bundle: join(emptyGplRoot, "bundle"),
        builds: [join(emptyGplRoot, "build-gr")],
        root: emptyGplRoot
      })
    ).toThrow(/empty.*Qt-GPL-3\.0\.txt/i);
  });

  it("records FFmpeg 8.0 LGPL-2.1 upstream source metadata and codec licenses on Windows and fails closed when metadata or codecs are missing", () => {
    const root = tree({
      "build-gr/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "bundle/nodetool-graph-runner.exe": "",
      "bundle/avcodec-62.dll": "configuration: --prefix=C:/ff --enable-shared --enable-libmp3lame --enable-libopus --enable-libvpx --toolchain=msvc",
      "ffmpeg/configure.log": "--prefix=C:/ff --enable-shared --enable-libmp3lame --enable-libopus --enable-libvpx --toolchain=msvc\nLicense: LGPL version 2.1 or later\n",
      "vcpkg/installed/x64-windows/share/mp3lame/copyright": "LAME LGPL-2.0 license",
      "vcpkg/installed/x64-windows/share/opus/copyright": "Opus BSD-3-Clause license",
      "vcpkg/installed/x64-windows/share/libvpx/copyright": "libvpx BSD-3-Clause license"
    });
    const vcpkgPrefix = join(root, "vcpkg/installed/x64-windows");
    const found = nativeServiceNotices({
      service: "native-runtime",
      target: "win32-x64",
      bundle: join(root, "bundle"),
      builds: [join(root, "build-gr")],
      prefix: vcpkgPrefix,
      ffmpegConfigureLog: join(root, "ffmpeg/configure.log")
    });
    const ffmpeg = found.find(n => n.name.startsWith("FFmpeg"));
    expect(ffmpeg).toBeDefined();
    expect(ffmpeg.note).toContain("8.0");
    expect(ffmpeg.note).toContain("https://ffmpeg.org/releases/ffmpeg-8.0.tar.xz");
    expect(ffmpeg.note).toContain("b2751fccb6cc4c77708113cd78b561059b6fa904b24162fa0be2d60273d27b8e");
    expect(ffmpeg.note).toContain("--enable-libmp3lame --enable-libopus --enable-libvpx");
    expect(ffmpeg.note).not.toContain("BtbN");
    expect(ffmpeg.note).not.toContain("Source archive");
    expect(ffmpeg.text).toContain("GNU LESSER GENERAL PUBLIC LICENSE");
    expect(found.map(n => n.name)).toEqual(expect.arrayContaining(["mp3lame", "opus", "libvpx"]));

    // Fails closed if vcpkg codec copyright (e.g. statically linked libvpx) is missing
    rmSync(join(vcpkgPrefix, "share/libvpx/copyright"));
    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "win32-x64",
        bundle: join(root, "bundle"),
        builds: [join(root, "build-gr")],
        prefix: vcpkgPrefix,
        ffmpegConfigureLog: join(root, "ffmpeg/configure.log")
      })
    ).toThrow(/libvpx/i);

    // Fails closed if build-ffmpeg-lgpl.sh version/sha256 cannot be parsed
    const badScriptRoot = tree({
      "build-gr/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "native/timeline/scripts/build-ffmpeg-lgpl.sh": "#!/usr/bin/env bash\necho broken\n",
      "native/timeline/licenses/LGPL-2.1.txt": "LGPL 2.1 text",
      "bundle/nodetool-graph-runner": "",
      "bundle/lib/libavcodec.so.62": "configuration: --enable-shared"
    });
    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "linux-x64",
        bundle: join(badScriptRoot, "bundle"),
        builds: [join(badScriptRoot, "build-gr")],
        root: badScriptRoot
      })
    ).toThrow(/FFmpeg.*(version|sha256|metadata)/i);
  });

  it("refuses unknown CMake dependencies and unattributed macOS/Windows libraries", () => {
    const root = tree({
      "build/_deps/mystery_lib-src/foo.c": "",
      "bundle/nodetool-graph-runner": ""
    });
    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "darwin-arm64",
        bundle: join(root, "bundle"),
        builds: [join(root, "build")]
      })
    ).toThrow("Unknown native dependency mystery_lib");

    expect(() => macLibraryNotices(["libunknown_proprietary.dylib"], { cellarDirs: [] })).toThrow(
      "Bundled macOS libraries have no known license: libunknown_proprietary.dylib"
    );

    const winRoot = tree({
      "build/_deps/nlohmann_json-src/LICENSE.MIT": "nlohmann MIT",
      "bundle/nodetool-graph-runner.exe": "",
      "bundle/mystery.dll": ""
    });
    expect(() =>
      nativeServiceNotices({
        service: "native-runtime",
        target: "win32-x64",
        bundle: join(winRoot, "bundle"),
        builds: [join(winRoot, "build")]
      })
    ).toThrow("--prefix");
  });

  it("attributes Homebrew cellar dylibs on macOS including fallback license texts", () => {
    const root = tree({
      "cellar/libwebp/1.6.0/lib/libwebp.7.dylib": "",
      "cellar/libwebp/1.6.0/COPYING": "webp BSD license",
      "cellar/cfitsio/4.7.0/lib/libcfitsio.10.dylib": ""
    });
    const found = macLibraryNotices(["libwebp.7.dylib", "libcfitsio.10.dylib"], {
      cellarDirs: [join(root, "cellar")]
    });
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ name: "libwebp 1.6.0", text: "webp BSD license" });
    expect(found[1].name).toBe("cfitsio 4.7.0");
    expect(found[1].text).toContain("FITSIO");
  });

  it("attributes Debian/Ubuntu shared libraries via dpkg and fails closed on unknown packages", () => {
    const root = tree({
      "native/graph-runner/licenses/libcustom0.txt": "Custom Debian fallback license"
    });
    const fakeDpkg = (cmd, args) => {
      if (cmd === "dpkg" && args[0] === "-S" && args[1] === "libcustom.so.0") {
        return "libcustom0:amd64: /usr/lib/x86_64-linux-gnu/libcustom.so.0\n";
      }
      if (cmd === "dpkg-query") {
        return "libcustom0\t1.2.3-1\tlibcustom\n";
      }
      throw new Error("not found");
    };
    const found = debianLibraryNotices(["libcustom.so.0"], fakeDpkg, { root });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      name: "libcustom0 1.2.3-1",
      text: "Custom Debian fallback license"
    });
    expect(() => debianLibraryNotices(["libmissing.so.1"], () => "", { root })).toThrow(
      "No Debian package owns libmissing.so.1"
    );
  });
});
