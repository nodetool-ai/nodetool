#!/usr/bin/env node
/**
 * Write THIRD_PARTY_NOTICES.txt into a staged native service bundle: the
 * license of every third-party component in it. Run on the machine that built
 * the bundle, because the texts come from the CMake build trees, vendored
 * headers, node_modules, and the package manager or SDK that owns each bundled
 * shared library.
 *
 * Fails closed when any fetched dependency or bundled dynamic library lacks a
 * known license text.
 *
 * Usage:
 *   node scripts/release/native-service-notices.mjs --service <daemon|native-runtime> --target <platform-arch> --bundle <dir> [--build <dir>...] [--prefix <dir>]
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  daemonNotices,
  formatNotices as formatDaemonNotices,
  linuxLibraryNotices,
  NOTICES_FILE,
  windowsLibraryNotices
} from "./daemon-notices.mjs";
import { nativeServiceById } from "./native-services.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const DAEMON_LICENSES = join(ROOT, "native/daemon/licenses");
const GAME_LICENSES = join(ROOT, "native/game/licenses");
const GRAPH_RUNNER_LICENSES = join(ROOT, "native/graph-runner/licenses");
const LICENSE_NAME = /^(licen[cs]e|copying|notice|copyright|gpl|lgpl|agpl|mit|bsd|apache|mpl|isc|zlib|unlicense)/i;

const firstExistingFile = (candidates) =>
  candidates.find(file => file && existsSync(file) && statSync(file).isFile()) ?? null;

const entry = (name, files, note) => {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error(`No license text for ${name}`);
  }
  const texts = files.map(file => {
    if (!file || !existsSync(file)) {
      throw new Error(`Missing required license file for ${name}: ${file || "(empty path)"}`);
    }
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
    if (!text) {
      throw new Error(`Empty license file for ${name}: ${file}`);
    }
    return text;
  });
  return { name, note, text: texts.join("\n\n") };
};

function splitPrefixPaths(prefix, target = "") {
  if (!prefix) { return []; }
  if (Array.isArray(prefix)) { return prefix.map(p => String(p).trim()).filter(Boolean); }
  const str = String(prefix);
  if (target.startsWith("win32-") || /^[a-zA-Z]:[\\/]/.test(str) || str.includes(";")) {
    return str.split(";").map(p => p.trim()).filter(Boolean);
  }
  return str.split(":").map(p => p.trim()).filter(Boolean);
}

function findPrefixFile(prefix, relPath, target = "") {
  for (const dir of splitPrefixPaths(prefix, target)) {
    const candidate = join(dir, relPath);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function resolveVcpkgPrefix(prefix, target = "win32-x64") {
  const dirs = splitPrefixPaths(prefix, target);
  for (const dir of dirs) {
    if (existsSync(resolve(dir, "../vcpkg/info"))) {
      return dir;
    }
  }
  return dirs[0] ?? null;
}

function licenseFilesIn(directory) {
  if (!directory || !existsSync(directory)) { return []; }
  const found = readdirSync(directory, { withFileTypes: true })
    .filter(file => file.isFile() && LICENSE_NAME.test(file.name))
    .map(file => join(directory, file.name))
    .sort();
  for (const sub of ["LICENSES", "licenses", "share/licenses"]) {
    const subDir = join(directory, sub);
    if (!existsSync(subDir)) { continue; }
    for (const file of readdirSync(subDir, { withFileTypes: true })) {
      if (file.isFile()) { found.push(join(subDir, file.name)); }
    }
  }
  return [...new Set(found)].sort();
}

/** CMake FetchContent sources (`_deps/<key>-src`) across both native service families. */
export const FETCHED_DEPENDENCIES = {
  nlohmann_json: { name: "JSON for Modern C++", files: src => [join(src, "LICENSE.MIT")] },
  json: { name: "JSON for Modern C++", files: src => [join(src, "LICENSE.MIT")] },
  quickjs: { name: "QuickJS-ng", files: src => [join(src, "LICENSE")] },
  sqlite_vec: { name: "sqlite-vec", files: () => [join(DAEMON_LICENSES, "sqlite-vec.txt")] },
  sqlite_amalgamation: null, // Public domain.
  stb: { name: "stb", files: src => licenseFilesIn(src) },
  rt_stb: { name: "stb", files: src => licenseFilesIn(src) },
  immer: { name: "Immer", files: src => [join(src, "LICENSE")] },
  wgpu_native: {
    name: "wgpu-native",
    files: src => {
      const found = licenseFilesIn(src);
      return found.length > 0 ? found : [join(GRAPH_RUNNER_LICENSES, "wgpu-native.txt")];
    }
  },
  gr_wasmtime: { name: "Wasmtime", files: src => licenseFilesIn(src) }
};

const FFMPEG_LIB_RE = /^(lib)?(avcodec|avformat|avutil|avfilter|swscale|swresample)([-.\d]|$)/i;
const WINDOWS_FFMPEG_CODEC_PORTS = ["mp3lame", "opus", "libvpx"];

function readFfmpegSourceMetadata(root = ROOT) {
  const rootScript = join(root, "native/timeline/scripts/build-ffmpeg-lgpl.sh");
  const script = existsSync(rootScript)
    ? rootScript
    : join(ROOT, "native/timeline/scripts/build-ffmpeg-lgpl.sh");
  if (!existsSync(script)) {
    throw new Error(`FFmpeg build script missing; cannot read source metadata: ${script}`);
  }
  const content = readFileSync(script, "utf8");
  const version = /^version=([^\s#]+)/m.exec(content)?.[1];
  const sha256 = /^sha256=([0-9a-f]{64})/m.exec(content)?.[1];
  if (!version || !sha256) {
    throw new Error(`Failed to parse FFmpeg version/sha256 metadata from ${script}`);
  }
  return {
    version,
    sha256,
    urls: [
      `https://ffmpeg.org/releases/ffmpeg-${version}.tar.xz`,
      `https://ftp.osuosl.org/pub/blfs/conglomeration/ffmpeg/ffmpeg-${version}.tar.xz`
    ]
  };
}

function extractFfmpegConfigureLine({ bundle, libraries, configureLog }) {
  if (configureLog) {
    if (!existsSync(configureLog)) {
      throw new Error(`FFmpeg configure log missing: ${configureLog}`);
    }
    const line = readFileSync(configureLog, "utf8")
      .split(/\r?\n/)
      .find(l => l.trim().startsWith("--prefix=") || l.includes("--enable-shared"));
    if (line) { return line.trim().replace(/^configure:\s*/, ""); }
  }
  const searchDirs = [join(bundle, "lib"), bundle];
  for (const lib of libraries) {
    if (!/^(lib)?avcodec([-.\d]|$)/i.test(lib)) { continue; }
    for (const dir of searchDirs) {
      const fullPath = join(dir, lib);
      if (!existsSync(fullPath)) { continue; }
      const ascii = readFileSync(fullPath).toString("latin1");
      const match = /configuration:\s*([^\x00-\x1f]{10,2000})/.exec(ascii) ??
        /(--prefix=[^\x00-\x1f]{10,2000})/.exec(ascii);
      if (match) { return match[1].trim(); }
    }
  }
  return null;
}

/** Vendored third-party libraries compiled statically into each family. */
const VENDORED_BY_SERVICE = {
  daemon: [
    { name: "miniaudio", files: () => [join(GAME_LICENSES, "miniaudio-LICENSE")] }
  ],
  "native-runtime": [
    { name: "Yoga", files: () => [join(ROOT, "native/timeline-player/third_party/yoga/LICENSE")] },
    { name: "miniaudio", files: () => [join(GAME_LICENSES, "miniaudio-LICENSE")] },
    { name: "FilmCraft", files: () => [join(ROOT, "native/timeline/licenses/FilmCraft-MIT.txt")] }
  ]
};

/** Default CMake build directories per sub-target. */
export const DEFAULT_BUILD_DIRS = {
  daemon: "native/daemon/build-release",
  realtime: "native/realtime/build-release",
  "mcp-relay": "native/mcp/build-release",
  "graph-runner": "native/graph-runner/build-release",
  "document-service": "native/timeline/build-document-service"
};

/** Default CMake build directory list inspected for each family. */
export const DEFAULT_FAMILY_BUILD_DIRS = {
  daemon: [DEFAULT_BUILD_DIRS.daemon, DEFAULT_BUILD_DIRS.realtime, DEFAULT_BUILD_DIRS["mcp-relay"]],
  "native-runtime": [DEFAULT_BUILD_DIRS["graph-runner"], DEFAULT_BUILD_DIRS["document-service"]]
};

/** Inspect CMake `_deps/*-src` folders in `build` and fail closed when missing or unknown. */
export function collectFetchedNotices(build, { includeStb = false } = {}) {
  if (!build || !existsSync(build)) {
    throw new Error(`CMake build directory missing: ${build}`);
  }
  const depsDir = join(build, "_deps");
  if (!existsSync(depsDir)) {
    throw new Error(`CMake _deps directory missing: ${depsDir}`);
  }
  const sources = readdirSync(depsDir).filter(name => name.endsWith("-src")).sort();
  if (sources.length === 0) {
    throw new Error(`No fetched dependencies (*-src) in ${depsDir}`);
  }
  return sources.flatMap(folder => {
    const key = folder.slice(0, -"-src".length);
    if (!(key in FETCHED_DEPENDENCIES)) {
      throw new Error(`Unknown native dependency ${key}: add its license to scripts/release/native-service-notices.mjs`);
    }
    if ((key === "stb" || key === "rt_stb") && !includeStb) { return []; }
    const known = FETCHED_DEPENDENCIES[key];
    return known ? [entry(known.name, known.files(join(depsDir, folder)))] : [];
  });
}

/**
 * Match a bundled shared library (`.dylib`, `.so*`, `.dll`, or macOS framework
 * binary like `QtCore`) against known SDK/framework/pinned-source licenses
 * before falling back to OS package managers (RPM / dpkg / vcpkg / Homebrew).
 */
function matchKnownBundledLibrary(filename, {
  prefix,
  wasmtimeRoot,
  buildDirs = [],
  depsPrefix,
  root = ROOT,
  target = "",
  bundle,
  ffmpegConfigureLog
} = {}) {
  const lower = filename.toLowerCase();
  if (/^(qt6?(core|network|gui|qml|quick|svg|websockets)|libqt6(core|network|gui|qml|quick|svg|websockets))(\.|$)/i.test(lower)) {
    return {
      key: "qt6",
      name: "Qt 6",
      files: [
        join(root, "native/game/licenses/Qt-LGPL-3.0.txt"),
        join(root, "native/game/licenses/Qt-GPL-3.0.txt")
      ],
      note: "Dynamic Qt 6 runtime libraries licensed under LGPL-3.0-or-later (accompanying GPL-3.0 text included per LGPL-3.0 section 4(b))."
    };
  }
  if (FFMPEG_LIB_RE.test(lower)) {
    const lgplPath = firstExistingFile([
      join(root, "native/timeline/licenses/LGPL-2.1.txt"),
      join(ROOT, "native/timeline/licenses/LGPL-2.1.txt")
    ]);
    if (!lgplPath) {
      throw new Error(`Missing LGPL-2.1.txt license text for FFmpeg under ${root}`);
    }
    const meta = readFfmpegSourceMetadata(root);
    const configLine = extractFfmpegConfigureLine({ bundle, libraries: [filename], configureLog: ffmpegConfigureLog });
    if (!configLine) {
      throw new Error(`Missing FFmpeg build configuration for ${filename}; pass --ffmpeg-configure-log.`);
    }
    const noteLines = [
      "Dynamic FFmpeg shared libraries licensed under LGPL-2.1-or-later.",
      `Version: ${meta.version}`,
      `Source URL: ${meta.urls.join(" (mirror: ")}${meta.urls.length > 1 ? ")" : ""}`,
      `SHA-256: ${meta.sha256}`,
      `Build configuration: ${configLine}`
    ];
    return {
      key: "ffmpeg",
      name: "FFmpeg (LGPL)",
      files: [lgplPath],
      note: noteLines.join("\n")
    };
  }
  if (/^(lib)?wasmtime(\.|$)/i.test(lower)) {
    const dirs = [
      wasmtimeRoot,
      ...buildDirs.map(dir => join(dir, "_deps/gr_wasmtime-src"))
    ].filter(Boolean);
    const files = [...new Set(dirs.flatMap(dir => licenseFilesIn(dir)))];
    return {
      key: "wasmtime",
      name: "Wasmtime",
      files,
      note: "Wasmtime C API runtime library."
    };
  }
  if (/^(lib)?icu(uc|i18n|data|dt|in)\d*(\.|$)/i.test(lower)) {
    return {
      key: "icu",
      name: "ICU",
      files: [join(root, "native/game/licenses/ICU-LICENSE")]
    };
  }
  const curlCopyright = /^(lib)?curl(\.|$)/i.test(lower)
    ? findPrefixFile(prefix, "share/curl/copyright", target)
    : null;
  if (curlCopyright) {
    return {
      key: "curl",
      name: "curl",
      files: [curlCopyright]
    };
  }
  const inDepsPrefix = Boolean(
    depsPrefix &&
    ["lib", "lib64", "lib/x86_64-linux-gnu"].some(sub => existsSync(join(depsPrefix, sub, filename)))
  );
  if (inDepsPrefix) {
    if (/^libfribidi(\.|$)/i.test(lower)) {
      return {
        key: "fribidi",
        name: "FriBidi",
        files: [join(root, "native/graph-runner/licenses/fribidi.txt")],
        note: "Pinned FriBidi shared library licensed under LGPL-2.1-or-later."
      };
    }
    if (/^libpango(cairo|ft2)?-1\.0(\.|$)/i.test(lower)) {
      return {
        key: "pango",
        name: "Pango",
        files: [join(root, "native/graph-runner/licenses/pango.txt")],
        note: "Pinned Pango shared libraries licensed under LGPL-2.0-or-later."
      };
    }
    if (/^liblept(onica)?(\.|$)/i.test(lower)) {
      return {
        key: "leptonica",
        name: "Leptonica",
        files: [join(root, "native/graph-runner/licenses/leptonica.txt")]
      };
    }
    if (/^libvips(-cpp)?(\.|$)/i.test(lower)) {
      return {
        key: "libvips",
        name: "libvips",
        files: [join(root, "native/timeline/licenses/LGPL-2.1.txt")],
        note: "Pinned libvips shared library licensed under LGPL-2.1-or-later."
      };
    }
    if (/^lib(webp(demux|mux)?|sharpyuv)(\.|$)/i.test(lower)) {
      return {
        key: "libwebp",
        name: "libwebp",
        files: [join(root, "native/graph-runner/licenses/libwebp.txt")]
      };
    }
    if (/^libtesseract(\.|$)/i.test(lower)) {
      return {
        key: "tesseract",
        name: "Tesseract OCR",
        files: [join(root, "native/graph-runner/licenses/tesseract.txt")]
      };
    }
  }
  return null;
}

function dpkg(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${result.error?.message ?? (result.stderr || result.stdout)}`);
  }
  return result.stdout.trim();
}

/** Bundled Linux libraries on Debian/Ubuntu, by the dpkg package that owns each one. */
export function debianLibraryNotices(libraries, query = dpkg, { root = ROOT } = {}) {
  const owners = new Map();
  for (const library of libraries) {
    const matches = query("dpkg", ["-S", library])
      .split("\n")
      .map(line => line.trim())
      .filter(Boolean)
      .filter(line => {
        const colon = line.indexOf(":");
        if (colon === -1) { return false; }
        const pathPart = line.slice(line.lastIndexOf(":") + 1).trim();
        return pathPart.endsWith(`/${library}`);
      });
    if (matches.length === 0) {
      throw new Error(`No Debian package owns ${library}`);
    }
    const pkg = matches[0].slice(0, matches[0].indexOf(":")).split(",")[0].trim();
    const owner = owners.get(pkg) ?? { libraries: [] };
    owner.libraries.push(library);
    owners.set(pkg, owner);
  }
  const missing = [];
  const notices = [];
  for (const [pkg, { libraries: owned }] of owners) {
    const [name, version, source] = query("dpkg-query", ["-W", "-f=${Package}\\t${Version}\\t${source:Package}\\n", pkg])
      .split("\n")[0]
      .split("\t");
    const copyright = `/usr/share/doc/${name}/copyright`;
    const candidates = [
      copyright,
      join(root, "native/graph-runner/licenses", `${name}.txt`),
      join(root, "native/daemon/licenses", `${name}.txt`)
    ].filter(file => existsSync(file) && statSync(file).isFile());
    if (candidates.length === 0) {
      missing.push(name);
      continue;
    }
    notices.push(entry(
      `${name} ${version}`,
      [candidates[0]],
      `${owned.join(", ")}\nUnmodified Ubuntu/Debian library, apart from its library search path. Source package: ${source || name}`
    ));
  }
  if (missing.length > 0) {
    throw new Error(`No license text for ${missing.join(", ")}`);
  }
  return notices;
}

/** Locate Homebrew cellar license files for a macOS dylib when present. */
export function macLibraryNotices(libraries, options = {}) {
  const {
    prefix,
    wasmtimeRoot,
    build,
    buildDirs = build ? [build] : [],
    depsPrefix,
    root = ROOT,
    target = "darwin",
    bundle,
    ffmpegConfigureLog,
    cellarDirs = ["/opt/homebrew/Cellar", "/usr/local/Cellar"]
  } = options;
  const knownGroups = new Map();
  const notices = [];
  const unknown = [];

  for (const library of libraries) {
    const matched = matchKnownBundledLibrary(library, {
      prefix,
      wasmtimeRoot,
      buildDirs,
      depsPrefix,
      root,
      target,
      bundle,
      ffmpegConfigureLog
    });
    if (matched) {
      const group = knownGroups.get(matched.key) ?? { ...matched, libraries: [] };
      group.libraries.push(library);
      knownGroups.set(matched.key, group);
      continue;
    }
    let found = null;
    for (const cellar of cellarDirs) {
      if (!existsSync(cellar)) { continue; }
      for (const formula of readdirSync(cellar)) {
        const formulaDir = join(cellar, formula);
        for (const version of readdirSync(formulaDir)) {
          const versionDir = join(formulaDir, version);
          if (existsSync(join(versionDir, "lib", library))) {
            let files = licenseFilesIn(versionDir);
            if (files.length === 0) {
              files = [
                join(root, "native/graph-runner/licenses", `${formula}.txt`),
                join(root, "native/daemon/licenses", `${formula}.txt`)
              ].filter(existsSync);
            }
            if (files.length > 0) {
              found = { key: `brew:${formula}@${version}`, name: `${formula} ${version}`, files };
              break;
            }
          }
        }
        if (found) { break; }
      }
      if (found) { break; }
    }
    if (found) {
      const group = knownGroups.get(found.key) ?? { ...found, libraries: [] };
      group.libraries.push(library);
      knownGroups.set(found.key, group);
    } else {
      unknown.push(library);
    }
  }
  if (unknown.length > 0) {
    throw new Error(`Bundled macOS libraries have no known license: ${unknown.join(", ")}`);
  }
  for (const group of knownGroups.values()) {
    const note = [group.libraries.join(", "), group.note].filter(Boolean).join("\n");
    notices.push(entry(group.name, group.files, note || undefined));
  }
  return notices;
}

/** Deduplicate notice entries by name, preserving first occurrence order. */
function dedupeNotices(notices) {
  const seen = new Set();
  const out = [];
  for (const item of notices) {
    if (seen.has(item.name)) { continue; }
    seen.add(item.name);
    out.push(item);
  }
  return out;
}

export function nativeServiceNotices({
  service: serviceOrId,
  target,
  bundle,
  build,
  builds,
  prefix,
  wasmtimeRoot = process.env.WASMTIME_ROOT,
  depsPrefix = process.env.DEPS_PREFIX ?? "/opt/nt-graph-runner-deps",
  ffmpegConfigureLog = process.env.FFMPEG_CONFIGURE_LOG ?? (process.env.FFMPEG_LGPL_PREFIX ? join(resolve(process.env.FFMPEG_LGPL_PREFIX, ".."), "configure.log") : undefined),
  root = ROOT,
  rpmQuery,
  dpkgQuery
}) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  const buildDirs = builds?.length ? builds : (build ? [build] : []);
  const matchOptions = {
    prefix,
    wasmtimeRoot,
    buildDirs,
    depsPrefix,
    root,
    target,
    bundle,
    ffmpegConfigureLog
  };

  if (service.id === "daemon") {
    const primaryBuild = buildDirs[0] ?? join(root, DEFAULT_BUILD_DIRS.daemon);
    const notices = [...daemonNotices({ target, bundle, build: primaryBuild, prefix, root })];
    for (const extraBuild of buildDirs.slice(1)) {
      notices.push(...collectFetchedNotices(extraBuild, { includeStb: false }));
    }
    for (const vendored of VENDORED_BY_SERVICE.daemon) {
      notices.push(entry(vendored.name, vendored.files()));
    }
    return dedupeNotices(notices);
  }

  if (buildDirs.length === 0) {
    throw new Error(`At least one CMake build directory is required for ${service.id} notices`);
  }
  const notices = [];
  for (const dir of buildDirs) {
    notices.push(...collectFetchedNotices(dir, { includeStb: true }));
  }
  for (const vendored of VENDORED_BY_SERVICE[service.id] ?? []) {
    notices.push(entry(vendored.name, vendored.files()));
  }

  const libDir = join(bundle, "lib");
  const bundledUnixLibs = existsSync(libDir) ? readdirSync(libDir).sort() : [];

  if (target.startsWith("linux-")) {
    const knownGroups = new Map();
    const osLibraries = [];
    for (const lib of bundledUnixLibs) {
      const matched = matchKnownBundledLibrary(lib, matchOptions);
      if (matched) {
        const group = knownGroups.get(matched.key) ?? { ...matched, libraries: [] };
        group.libraries.push(lib);
        knownGroups.set(matched.key, group);
      } else {
        osLibraries.push(lib);
      }
    }
    const staticCurlCopyright = findPrefixFile(prefix, "share/curl/copyright", target);
    const hasDynamicCurl = knownGroups.has("curl") || osLibraries.some(lib => /^libcurl(\.|$)/i.test(lib));
    const expectsStaticCurl = Boolean(prefix) || buildDirs.some(dir => existsSync(join(dir, "net")));
    if (staticCurlCopyright) {
      notices.push(entry("curl", [staticCurlCopyright]));
    } else if (!hasDynamicCurl && expectsStaticCurl) {
      throw new Error(`Missing static curl copyright (share/curl/copyright) under --prefix (${prefix || "(unset)"})`);
    }
    for (const group of knownGroups.values()) {
      const note = [group.libraries.join(", "), group.note].filter(Boolean).join("\n");
      notices.push(entry(group.name, group.files, note || undefined));
    }
    if (osLibraries.length > 0) {
      if (rpmQuery) {
        notices.push(...linuxLibraryNotices(osLibraries, rpmQuery));
      } else if (dpkgQuery) {
        notices.push(...debianLibraryNotices(osLibraries, dpkgQuery, { root }));
      } else if (spawnSync("rpm", ["--version"], { stdio: "ignore" }).status === 0) {
        notices.push(...linuxLibraryNotices(osLibraries));
      } else if (spawnSync("dpkg-query", ["--version"], { stdio: "ignore" }).status === 0) {
        notices.push(...debianLibraryNotices(osLibraries, dpkg, { root }));
      } else {
        throw new Error(`No supported Linux package manager (rpm or dpkg-query) to attribute: ${osLibraries.join(", ")}`);
      }
    }
  } else if (target.startsWith("win32-")) {
    const dlls = readdirSync(bundle).filter(file => /\.dll$/i.test(file)).sort();
    const knownGroups = new Map();
    const vcpkgDlls = [];
    for (const dll of dlls) {
      if (/^(msvcp|vcruntime|concrt|vcomp)\d/i.test(dll)) { continue; }
      const matched = matchKnownBundledLibrary(dll, matchOptions);
      if (matched) {
        const group = knownGroups.get(matched.key) ?? { ...matched, libraries: [] };
        group.libraries.push(dll);
        knownGroups.set(matched.key, group);
      } else {
        vcpkgDlls.push(dll);
      }
    }
    for (const group of knownGroups.values()) {
      const note = [group.libraries.join(", "), group.note].filter(Boolean).join("\n");
      notices.push(entry(group.name, group.files, note || undefined));
    }
    if (knownGroups.has("ffmpeg")) {
      if (!prefix) {
        throw new Error("--prefix (vcpkg installed triplet directory) is required to attribute Windows FFmpeg codec dependencies (mp3lame, opus, libvpx)");
      }
      for (const port of WINDOWS_FFMPEG_CODEC_PORTS) {
        const copyright = findPrefixFile(prefix, join("share", port, "copyright"), target);
        if (!copyright) {
          throw new Error(`Missing Windows FFmpeg codec license file share/${port}/copyright under --prefix (${prefix})`);
        }
        notices.push(entry(port, [copyright]));
      }
    }
    if (vcpkgDlls.length > 0) {
      const vcpkgPrefix = resolveVcpkgPrefix(prefix, target);
      if (!vcpkgPrefix) {
        throw new Error(`--prefix (vcpkg installed triplet directory) is required to attribute Windows DLLs: ${vcpkgDlls.join(", ")}`);
      }
      notices.push(...windowsLibraryNotices(vcpkgDlls, vcpkgPrefix));
    }
  } else if (bundledUnixLibs.length > 0) {
    notices.push(...macLibraryNotices(bundledUnixLibs, matchOptions));
  }

  return dedupeNotices(notices);
}

export function formatServiceNotices(serviceOrId, notices) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  if (service.id === "daemon") {
    return formatDaemonNotices(notices);
  }
  const rule = "=".repeat(78);
  const header = `The ${service.bundlePrefix} binaries contain the third-party software below.\n`;
  if (notices.length === 0) {
    return `${header}\nNo bundled third-party components.\n`;
  }
  return `${header}${
    notices.map(({ name, note, text }) => `\n${rule}\n${name}\n${note ? `${note}\n` : ""}${rule}\n\n${text}\n`).join("")
  }`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      service: { type: "string" },
      target: { type: "string" },
      bundle: { type: "string" },
      build: { type: "string", multiple: true },
      prefix: { type: "string", default: process.env.CMAKE_PREFIX_PATH },
      "wasmtime-root": { type: "string", default: process.env.WASMTIME_ROOT },
      "deps-prefix": { type: "string", default: process.env.DEPS_PREFIX },
      "ffmpeg-configure-log": { type: "string" }
    }
  });
  if (!values.service || !values.target || !values.bundle) {
    throw new Error("--service, --target and --bundle are required");
  }
  const service = nativeServiceById(values.service);
  const buildDirs = values.build?.length
    ? values.build.map(dir => resolve(dir))
    : DEFAULT_FAMILY_BUILD_DIRS[service.id].map(rel => join(ROOT, rel));
  const bundleDir = resolve(values.bundle);
  const notices = nativeServiceNotices({
    service,
    target: values.target,
    bundle: bundleDir,
    builds: buildDirs,
    prefix: values.prefix,
    wasmtimeRoot: values["wasmtime-root"],
    depsPrefix: values["deps-prefix"],
    ffmpegConfigureLog: values["ffmpeg-configure-log"] ? resolve(values["ffmpeg-configure-log"]) : undefined
  });
  writeFileSync(join(bundleDir, NOTICES_FILE), formatServiceNotices(service, notices));
  console.log(`Wrote ${service.id} notices for ${notices.length} component(s): ${notices.map(({ name }) => name).join(", ")}`);
}
