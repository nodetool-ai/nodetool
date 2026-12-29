#!/usr/bin/env node
/**
 * Stage the built `nodetool-daemon` bundle into `electron/daemon/` so
 * `electron-builder` packs it into `resources/daemon/` (T12 / W2-4 / W3-4).
 *
 * Copies:
 *   - `nodetool-daemon(.exe)` (required)
 *   - `nodetool-scheduler(.exe)` (when present)
 *   - `nodetool-migrate(.exe)` (when present)
 *   - `modules/descriptors.json` (required)
 *   - `modules/migrate.bin` (required)
 *   - All transitive non-system dynamic libraries:
 *       - macOS: copied into `lib/`, install names rewritten to `@loader_path`,
 *         ad-hoc re-signed via `codesign --force --sign -`.
 *       - Linux: copied into `lib/`, `RUNPATH` set via `patchelf` (`$ORIGIN/lib`
 *         on executables, `$ORIGIN` on bundled `.so*` files).
 *       - Windows: non-system DLLs copied alongside the executables in `stageDir`.
 *
 * Usage:
 *   node scripts/stage-daemon.mjs [--source <dir>] [--out <dir>] [--optional]
 *                                 [--verify] [--skip-smoke] [--arch <arm64|x86_64|x64>]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectBinaryFormat } from "./native-binary-manifest.mjs";

export { detectBinaryFormat };

const ELECTRON_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = path.dirname(ELECTRON_DIR);
const DEFAULT_STAGE_DIR = path.join(ELECTRON_DIR, "daemon");
export const STAGE_MARKER_FILE = ".nodetool-staged";
export const STAGE_MARKER_SCHEMA_VERSION = 1;
const DEFAULT_NOTICES_FILE = "THIRD_PARTY_NOTICES.txt";
const TRANSIENT_RENAME_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"]);

function exeName(base, platform) {
  return platform === "win32" ? `${base}.exe` : base;
}

function normalizeExpectedArch(arch) {
  if (!arch) return null;
  if (arch === "x64" || arch === "x86_64") return "x86_64";
  if (arch === "arm64" || arch === "aarch64") return "arm64";
  return arch;
}

function normalizeTargetArch(arch) {
  if (!arch) return process.arch;
  if (arch === "x86_64" || arch === "x64") return "x64";
  if (arch === "aarch64" || arch === "arm64") return "arm64";
  return arch;
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function stageProtocolVersionFromSpec(spec) {
  if (typeof spec?.protocolVersion === "number" && Number.isFinite(spec.protocolVersion)) {
    return spec.protocolVersion;
  }
  if (typeof spec?.wireProtocolVersion === "number" && Number.isFinite(spec.wireProtocolVersion)) {
    return spec.wireProtocolVersion;
  }
  return undefined;
}

/**
 * Resolve bundle metadata (version, protocolVersions, noticesFile) from
 * `packages/native-services/catalog.json` and the family's host manifest.
 * Combines npm manifest `protocolVersion` and daemon `wireProtocolVersion`
 * (mirroring `familyStageProtocolVersions()` in `@nodetool-ai/native-services/catalog`).
 * Safe to run before `npm ci` or against isolated temporary `repoRoot` paths.
 */
export function resolveStageMarkerMetadata(
  family,
  { repoRoot = REPO_ROOT, version = null, protocolVersions = null, noticesFile = null } = {}
) {
  const catalog =
    readJsonIfExists(path.join(repoRoot, "packages", "native-services", "catalog.json")) ??
    readJsonIfExists(path.join(REPO_ROOT, "packages", "native-services", "catalog.json"));
  const familySpec = family && catalog?.families ? catalog.families[family] : null;
  const resolvedNoticesFile =
    (typeof noticesFile === "string" && noticesFile.length > 0 ? noticesFile : null) ??
    (typeof catalog?.noticesFile === "string" && catalog.noticesFile.length > 0
      ? catalog.noticesFile
      : DEFAULT_NOTICES_FILE);

  let resolvedProtocolVersions = {};
  if (protocolVersions && typeof protocolVersions === "object" && !Array.isArray(protocolVersions)) {
    resolvedProtocolVersions = protocolVersions;
  } else if (familySpec && Array.isArray(familySpec.executables) && catalog?.services) {
    const collected = {};
    for (const serviceId of familySpec.executables) {
      const protoVersion = stageProtocolVersionFromSpec(catalog.services[serviceId]);
      if (protoVersion !== undefined) {
        collected[serviceId] = protoVersion;
      }
    }
    resolvedProtocolVersions = collected;
  }

  let resolvedVersion =
    typeof version === "string" && version.length > 0 ? version : null;
  if (!resolvedVersion) {
    const hostDir =
      typeof familySpec?.hostDir === "string"
        ? familySpec.hostDir
        : family === "daemon"
          ? path.join("packages", "daemon-client")
          : null;
    const candidates = [];
    if (hostDir) {
      candidates.push(path.join(repoRoot, hostDir, "package.json"));
      if (path.resolve(repoRoot) !== path.resolve(REPO_ROOT)) {
        candidates.push(path.join(REPO_ROOT, hostDir, "package.json"));
      }
    }
    candidates.push(path.join(repoRoot, "package.json"));
    if (path.resolve(repoRoot) !== path.resolve(REPO_ROOT)) {
      candidates.push(path.join(REPO_ROOT, "package.json"));
    }
    for (const candidate of candidates) {
      const manifest = readJsonIfExists(candidate);
      if (typeof manifest?.version === "string" && manifest.version.length > 0) {
        resolvedVersion = manifest.version;
        break;
      }
    }
  }

  return {
    family: family ?? null,
    version: resolvedVersion,
    protocolVersions: resolvedProtocolVersions,
    noticesFile: resolvedNoticesFile,
  };
}

function runTool(command, args, { env = process.env, allowFailure = false } = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    if (allowFailure) return result;
    throw result.error;
  }
  if (!allowFailure && result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} exited with ${result.status}:\n${(result.stderr || result.stdout || "").trim()}`
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// OS allowlists and dependency parsers (exported for unit tests)
// ---------------------------------------------------------------------------

/** True when a macOS dylib/framework reference is part of the host OS. */
export function isMacSystemLib(depPath) {
  return (
    depPath.startsWith("/System/Library/") ||
    depPath.startsWith("/usr/lib/") ||
    depPath.startsWith("/Library/Apple/")
  );
}

/** True when a Linux shared object is part of the core glibc/C++ ABI. */
export function isLinuxSystemLib(soname) {
  const base = path.basename(soname);
  return (
    base.startsWith("linux-vdso.so") ||
    base.startsWith("ld-linux") ||
    /^libc\.so(\.|$)/.test(base) ||
    /^libm\.so(\.|$)/.test(base) ||
    /^libdl\.so(\.|$)/.test(base) ||
    /^librt\.so(\.|$)/.test(base) ||
    /^libpthread\.so(\.|$)/.test(base) ||
    /^libresolv\.so(\.|$)/.test(base) ||
    /^libutil\.so(\.|$)/.test(base) ||
    /^libgcc_s\.so(\.|$)/.test(base) ||
    /^libstdc\+\+\.so(\.|$)/.test(base) ||
    /^libnss_/.test(base)
  );
}

const WINDOWS_SYSTEM_DLLS = new Set([
  "advapi32.dll",
  "authz.dll",
  "avifil32.dll",
  "avrt.dll",
  "bcrypt.dll",
  "bcryptprimitives.dll",
  "cabinet.dll",
  "cfgmgr32.dll",
  "combase.dll",
  "comctl32.dll",
  "comdlg32.dll",
  "credui.dll",
  "crypt32.dll",
  "cryptnet.dll",
  "cryptui.dll",
  "d2d1.dll",
  "d3d11.dll",
  "d3d12.dll",
  "d3d9.dll",
  "d3dcompiler_47.dll",
  "dbghelp.dll",
  "dcomp.dll",
  "dnsapi.dll",
  "dsound.dll",
  "dwmapi.dll",
  "dwrite.dll",
  "dxgi.dll",
  "dxva2.dll",
  "evr.dll",
  "gdi32.dll",
  "gdiplus.dll",
  "glu32.dll",
  "hid.dll",
  "httpapi.dll",
  "icu.dll",
  "icuin.dll",
  "icuuc.dll",
  "imm32.dll",
  "iphlpapi.dll",
  "kernel32.dll",
  "kernelbase.dll",
  "ksuser.dll",
  "mf.dll",
  "mfplat.dll",
  "mfreadwrite.dll",
  "mmdevapi.dll",
  "mpr.dll",
  "msacm32.dll",
  "msimg32.dll",
  "msvcrt.dll",
  "msvfw32.dll",
  "mswsock.dll",
  "ncrypt.dll",
  "netapi32.dll",
  "normaliz.dll",
  "ntdll.dll",
  "ole32.dll",
  "oleacc.dll",
  "oleaut32.dll",
  "opengl32.dll",
  "pdh.dll",
  "powrprof.dll",
  "propsys.dll",
  "psapi.dll",
  "rpcrt4.dll",
  "runtimeobject.dll",
  "schannel.dll",
  "sechost.dll",
  "secur32.dll",
  "setupapi.dll",
  "shcore.dll",
  "shell32.dll",
  "shlwapi.dll",
  "sspicli.dll",
  "synchronization.dll",
  "ucrtbase.dll",
  "uiautomationcore.dll",
  "urlmon.dll",
  "user32.dll",
  "userenv.dll",
  "usp10.dll",
  "uxtheme.dll",
  "version.dll",
  "windowscodecs.dll",
  "winhttp.dll",
  "wininet.dll",
  "winmm.dll",
  "winspool.drv",
  "wintrust.dll",
  "wldap32.dll",
  "ws2_32.dll",
  "wsock32.dll",
  "wtsapi32.dll",
  "xmllite.dll",
]);

/** True when a Windows DLL is provided by the OS itself. */
export function isWindowsSystemDll(dllName) {
  const lower = path.basename(dllName).toLowerCase();
  if (WINDOWS_SYSTEM_DLLS.has(lower)) return true;
  if (lower.startsWith("api-ms-win-") || lower.startsWith("ext-ms-win-")) {
    return true;
  }
  return false;
}

/** Parse `otool -L` output into dependency paths, excluding the binary's own header/ID. */
export function parseOtoolDependencies(output, selfId = null) {
  const lines = output.split(/\r?\n/);
  const deps = [];
  for (let i = 1; i < lines.length; i += 1) {
    const match = /^\s+(.+?)\s+\(compatibility version /.exec(lines[i]);
    if (!match) continue;
    const dep = match[1].trim();
    if (selfId && dep === selfId) continue;
    deps.push(dep);
  }
  return deps;
}

/** Parse the maximum `LC_BUILD_VERSION` `minos` (or legacy `LC_VERSION_MIN_MACOSX` `version`) across all slices in `otool -l`. */
export function parseOtoolBuildVersionMinos(output) {
  const lines = output.split(/\r?\n/);
  let section = null;
  let maxMinos = null;
  for (const line of lines) {
    if (line.includes("cmd LC_BUILD_VERSION")) {
      section = "build_version";
      continue;
    }
    if (line.includes("cmd LC_VERSION_MIN_MACOSX")) {
      section = "version_min";
      continue;
    }
    if (section && (line.includes("cmd ") || /^\s*Load command\b/.test(line))) {
      section = null;
    }
    if (section === "build_version") {
      const match = /^\s+minos\s+(\d+(?:\.\d+)*)\s*$/.exec(line);
      if (match) {
        if (!maxMinos || compareMacVersion(match[1], maxMinos) > 0) {
          maxMinos = match[1];
        }
        section = null;
      }
    } else if (section === "version_min") {
      const match = /^\s+version\s+(\d+(?:\.\d+)*)\s*$/.exec(line);
      if (match) {
        if (!maxMinos || compareMacVersion(match[1], maxMinos) > 0) {
          maxMinos = match[1];
        }
        section = null;
      }
    }
  }
  return maxMinos;
}

function compareDottedVersion(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return 0;
}

function compareMacVersion(a, b) {
  return compareDottedVersion(a, b);
}

/**
 * Parse `.gnu.version_r` ("Version needs section") from `readelf -W -V`
 * output and return sorted `GLIBC` / `GLIBCXX` versions plus their maxima.
 */
export function parseReadelfVersionNeeds(output) {
  const glibc = new Set();
  const glibcxx = new Set();
  let inVersionNeeds = false;
  for (const line of output.split(/\r?\n/)) {
    if (/^Version needs section\b/.test(line)) {
      inVersionNeeds = true;
      continue;
    }
    if (inVersionNeeds && /^\S/.test(line)) {
      inVersionNeeds = false;
      continue;
    }
    if (!inVersionNeeds) continue;
    const match = /\bName:\s+(GLIBC|GLIBCXX)_(\d+(?:\.\d+)*)\b/.exec(line);
    if (!match) continue;
    if (match[1] === "GLIBC") {
      glibc.add(match[2]);
    } else {
      glibcxx.add(match[2]);
    }
  }
  const sortedGlibc = [...glibc].sort(compareDottedVersion);
  const sortedGlibcxx = [...glibcxx].sort(compareDottedVersion);
  return {
    glibc: sortedGlibc,
    glibcxx: sortedGlibcxx,
    maxGlibc: sortedGlibc.at(-1) ?? null,
    maxGlibcxx: sortedGlibcxx.at(-1) ?? null,
  };
}

/**
 * Fail if an ELF binary's `.gnu.version_r` requires a `GLIBC_` or `GLIBCXX_`
 * symbol version newer than the configured ceiling.
 */
export function verifyLinuxSymbolCeilings(
  file,
  { maxGlibc = null, maxGlibcxx = null } = {},
  readelfOutput
) {
  if (!maxGlibc && !maxGlibcxx) return null;
  const needs = parseReadelfVersionNeeds(readelfOutput);
  if (maxGlibc && needs.maxGlibc && compareDottedVersion(needs.maxGlibc, maxGlibc) > 0) {
    throw new Error(
      `Linux GLIBC symbol ceiling exceeded for ${file}: found GLIBC_${needs.maxGlibc}, maximum allowed is GLIBC_${maxGlibc}`
    );
  }
  if (maxGlibcxx && needs.maxGlibcxx && compareDottedVersion(needs.maxGlibcxx, maxGlibcxx) > 0) {
    throw new Error(
      `Linux GLIBCXX symbol ceiling exceeded for ${file}: found GLIBCXX_${needs.maxGlibcxx}, maximum allowed is GLIBCXX_${maxGlibcxx}`
    );
  }
  return needs;
}

/** Fail if a Mach-O binary lacks a deployment version or requires macOS newer than `maxMinOs`. */
export function verifyMacMinOs(file, maxMinOs, otoolOutput) {
  if (!maxMinOs) return null;
  const minos = parseOtoolBuildVersionMinos(otoolOutput);
  if (!minos) {
    throw new Error(
      `macOS deployment target missing for ${file}: no LC_BUILD_VERSION or LC_VERSION_MIN_MACOSX load command found`
    );
  }
  if (compareMacVersion(minos, maxMinOs) > 0) {
    throw new Error(
      `macOS deployment target exceeded for ${file}: found minos ${minos}, maximum allowed is ${maxMinOs}`
    );
  }
  return minos;
}

/** Parse `LC_RPATH` entries from `otool -l` output. */
export function parseOtoolRpaths(output) {
  const rpaths = [];
  const lines = output.split(/\r?\n/);
  let inRpath = false;
  for (const line of lines) {
    if (line.includes("cmd LC_RPATH")) {
      inRpath = true;
      continue;
    }
    if (inRpath && line.includes("cmd ")) {
      inRpath = false;
    }
    if (inRpath) {
      const match = /^\s+path\s+(.+?)\s+\(offset /.exec(line);
      if (match) {
        rpaths.push(match[1].trim());
        inRpath = false;
      }
    }
  }
  return rpaths;
}

/** Parse `ldd` output into `{ soname, resolvedPath, notFound }` entries. */
export function parseLddOutput(output) {
  const entries = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const arrowMatch = /^(\S+)\s+=>\s+(.+?)(?:\s+\(0x[0-9a-fA-F]+\))?$/.exec(line);
    if (arrowMatch) {
      const soname = arrowMatch[1];
      const target = arrowMatch[2].trim();
      if (target === "not found") {
        entries.push({ soname, resolvedPath: null, notFound: true });
      } else {
        entries.push({ soname, resolvedPath: target, notFound: false });
      }
      continue;
    }
    const directMatch = /^(\/\S+)\s+\(0x[0-9a-fA-F]+\)$/.exec(line);
    if (directMatch) {
      entries.push({
        soname: path.basename(directMatch[1]),
        resolvedPath: directMatch[1],
        notFound: false,
      });
    }
  }
  return entries;
}

/**
 * Pure-JS PE32/PE32+ import-table parser returning imported DLL names.
 * Avoids requiring `dumpbin` on PATH and lets unit tests run on any OS.
 */
export function parsePeImports(buffer) {
  if (buffer.length < 0x40 || buffer[0] !== 0x4d || buffer[1] !== 0x5a) {
    return [];
  }
  const peOffset = buffer.readUInt32LE(0x3c);
  if (
    peOffset + 24 > buffer.length ||
    buffer.toString("ascii", peOffset, peOffset + 4) !== "PE\0\0"
  ) {
    return [];
  }
  const numSections = buffer.readUInt16LE(peOffset + 6);
  const optHeaderSize = buffer.readUInt16LE(peOffset + 20);
  const optOffset = peOffset + 24;
  if (optOffset + optHeaderSize > buffer.length) return [];
  const magic = buffer.readUInt16LE(optOffset);
  let dataDirOffset;
  if (magic === 0x10b) {
    dataDirOffset = optOffset + 96; // PE32
  } else if (magic === 0x20b) {
    dataDirOffset = optOffset + 112; // PE32+
  } else {
    return [];
  }
  // Import directory is data directory index 1 (offset +8 from dataDirOffset)
  if (dataDirOffset + 16 > buffer.length) return [];
  const importRva = buffer.readUInt32LE(dataDirOffset + 8);
  const importSize = buffer.readUInt32LE(dataDirOffset + 12);
  if (importRva === 0 || importSize === 0) return [];

  const sectionTableOffset = optOffset + optHeaderSize;
  const sections = [];
  for (let i = 0; i < numSections; i += 1) {
    const off = sectionTableOffset + i * 40;
    if (off + 40 > buffer.length) break;
    sections.push({
      virtualSize: buffer.readUInt32LE(off + 8),
      virtualAddress: buffer.readUInt32LE(off + 12),
      rawSize: buffer.readUInt32LE(off + 16),
      rawPointer: buffer.readUInt32LE(off + 20),
    });
  }

  const rvaToOffset = (rva) => {
    for (const sec of sections) {
      const span = Math.max(sec.virtualSize, sec.rawSize);
      if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
        const offset = sec.rawPointer + (rva - sec.virtualAddress);
        return offset < buffer.length ? offset : -1;
      }
    }
    return -1;
  };

  const readCString = (offset) => {
    if (offset < 0 || offset >= buffer.length) return "";
    let end = offset;
    while (end < buffer.length && buffer[end] !== 0) end += 1;
    return buffer.toString("ascii", offset, end);
  };

  const imports = [];
  let descOffset = rvaToOffset(importRva);
  while (descOffset >= 0 && descOffset + 20 <= buffer.length) {
    const origFirstThunk = buffer.readUInt32LE(descOffset);
    const timeDateStamp = buffer.readUInt32LE(descOffset + 4);
    const forwarderChain = buffer.readUInt32LE(descOffset + 8);
    const nameRva = buffer.readUInt32LE(descOffset + 12);
    const firstThunk = buffer.readUInt32LE(descOffset + 16);
    if (
      origFirstThunk === 0 &&
      timeDateStamp === 0 &&
      forwarderChain === 0 &&
      nameRva === 0 &&
      firstThunk === 0
    ) {
      break;
    }
    const name = readCString(rvaToOffset(nameRva));
    if (name) imports.push(name);
    descOffset += 20;
  }
  return imports;
}

// ---------------------------------------------------------------------------
// Per-OS runtime library bundling and relocation
// ---------------------------------------------------------------------------

function resolveMacDylibPath(dep, originFile, rpaths, searchDirs) {
  if (dep.startsWith("/")) {
    return fs.existsSync(dep) ? fs.realpathSync(dep) : null;
  }
  if (dep.startsWith("@loader_path/")) {
    const rel = dep.slice("@loader_path/".length);
    const candidate = path.resolve(path.dirname(originFile), rel);
    if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
  }
  if (dep.startsWith("@executable_path/")) {
    const rel = dep.slice("@executable_path/".length);
    for (const dir of searchDirs) {
      const candidate = path.resolve(dir, rel);
      if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
    }
  }
  if (dep.startsWith("@rpath/")) {
    const rel = dep.slice("@rpath/".length);
    for (const rp of rpaths) {
      let base = rp;
      if (rp === "@loader_path") {
        base = path.dirname(originFile);
      } else if (rp.startsWith("@loader_path/")) {
        base = path.resolve(path.dirname(originFile), rp.slice("@loader_path/".length));
      } else if (rp === "@executable_path") {
        base = searchDirs[0] ?? path.dirname(originFile);
      } else if (rp.startsWith("@executable_path/")) {
        base = path.resolve(
          searchDirs[0] ?? path.dirname(originFile),
          rp.slice("@executable_path/".length)
        );
      }
      const candidate = path.resolve(base, rel);
      if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
    }
  }
  const baseName = path.basename(dep);
  for (const dir of searchDirs) {
    const candidate = path.join(dir, baseName);
    if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
  }
  return null;
}

export function bundleMacRuntimeLibs({
  stageDir,
  sourceDir,
  stagedBinaries,
  env,
  libSearchDirs = [],
}) {
  const libDir = path.join(stageDir, "lib");
  const searchDirs = [
    sourceDir,
    path.join(sourceDir, "lib"),
    ...libSearchDirs,
    ...(env.DYLD_LIBRARY_PATH ? env.DYLD_LIBRARY_PATH.split(":").filter(Boolean) : []),
    "/opt/homebrew/lib",
    "/usr/local/lib",
  ].filter((d) => fs.existsSync(d));

  // Map from staged lib basename -> original real path on disk.
  const copiedLibs = new Map();
  // Queue of `{ stagedPath, originPath, isExe }` to inspect and rewrite.
  const queue = stagedBinaries.map((relPath) => ({
    stagedPath: path.join(stageDir, relPath),
    originPath: path.join(sourceDir, relPath),
    isExe: true,
  }));
  const rewritten = [];

  while (queue.length > 0) {
    const item = queue.shift();
    if (detectBinaryFormat(item.stagedPath) !== "macho") continue;

    const idOut = !item.isExe
      ? runTool("otool", ["-D", item.stagedPath], { env }).stdout.split(/\r?\n/)[1]?.trim() ?? null
      : null;
    const otoolOut = runTool("otool", ["-L", item.stagedPath], { env }).stdout;
    const rpaths = parseOtoolRpaths(
      runTool("otool", ["-l", item.stagedPath], { env }).stdout
    );
    const deps = parseOtoolDependencies(otoolOut, idOut);
    const changes = [];

    for (const dep of deps) {
      if (isMacSystemLib(dep)) continue;
      const baseName = path.basename(dep);
      const targetRef = item.isExe ? `@loader_path/lib/${baseName}` : `@loader_path/${baseName}`;

      if (!copiedLibs.has(baseName)) {
        const resolved = resolveMacDylibPath(dep, item.originPath, rpaths, searchDirs);
        if (!resolved) {
          throw new Error(
            `Could not resolve non-system macOS dylib "${dep}" required by ${item.stagedPath}`
          );
        }
        fs.mkdirSync(libDir, { recursive: true });
        const dstLib = path.join(libDir, baseName);
        fs.copyFileSync(resolved, dstLib);
        fs.chmodSync(dstLib, 0o755);
        copiedLibs.set(baseName, resolved);
        queue.push({ stagedPath: dstLib, originPath: resolved, isExe: false });
      }
      if (dep !== targetRef) {
        changes.push([dep, targetRef]);
      }
    }

    if (!item.isExe) {
      const desiredId = `@loader_path/${path.basename(item.stagedPath)}`;
      if (idOut !== desiredId) {
        fs.chmodSync(item.stagedPath, 0o755);
        runTool("install_name_tool", ["-id", desiredId, item.stagedPath], { env });
      }
    }
    if (changes.length > 0) {
      fs.chmodSync(item.stagedPath, 0o755);
      const args = [];
      for (const [oldRef, newRef] of changes) {
        args.push("-change", oldRef, newRef);
      }
      args.push(item.stagedPath);
      runTool("install_name_tool", args, { env });
    }
    rewritten.push(item.stagedPath);
  }

  // Ad-hoc re-sign every modified Mach-O binary so Apple Silicon dyld accepts it.
  if (copiedLibs.size > 0) {
    for (const target of rewritten) {
      runTool("codesign", ["--force", "--sign", "-", target], { env });
    }
  }

  return [...copiedLibs.keys()].sort().map((name) => path.join("lib", name));
}

/** Read the ELF `DT_RUNPATH` or `DT_RPATH` entry via `readelf -d`, or `null` if absent. */
export function readElfRunpath(filePath, env = process.env) {
  const out = runTool("readelf", ["-d", filePath], { env }).stdout;
  const match = out.match(
    /\((?:RUNPATH|RPATH)\)\s+Library (?:runpath|rpath):\s+\[([^\]]*)\]/
  );
  return match ? match[1] : null;
}

export function bundleLinuxRuntimeLibs({
  stageDir,
  sourceDir,
  stagedBinaries,
  env,
  libSearchDirs = [],
}) {
  const libDir = path.join(stageDir, "lib");
  const extraLibPaths = [
    path.join(sourceDir, "lib"),
    ...libSearchDirs,
    ...(env.LD_LIBRARY_PATH ? env.LD_LIBRARY_PATH.split(":").filter(Boolean) : []),
  ].filter((d) => fs.existsSync(d));
  const lddEnv =
    extraLibPaths.length > 0
      ? { ...env, LD_LIBRARY_PATH: extraLibPaths.join(":") }
      : env;

  const copiedLibs = new Map();
  const queue = stagedBinaries.map((relPath) => ({
    stagedPath: path.join(stageDir, relPath),
    isExe: true,
  }));
  const targetsToPatch = [];

  while (queue.length > 0) {
    const item = queue.shift();
    if (detectBinaryFormat(item.stagedPath) !== "elf") continue;

    const lddOut = runTool("ldd", [item.stagedPath], { env: lddEnv }).stdout;
    const deps = parseLddOutput(lddOut);
    for (const dep of deps) {
      if (isLinuxSystemLib(dep.soname)) continue;
      if (dep.notFound || !dep.resolvedPath) {
        throw new Error(
          `Unresolved Linux shared library "${dep.soname}" required by ${item.stagedPath}`
        );
      }
      if (!copiedLibs.has(dep.soname)) {
        fs.mkdirSync(libDir, { recursive: true });
        const realSrc = fs.realpathSync(dep.resolvedPath);
        const dstLib = path.join(libDir, dep.soname);
        fs.copyFileSync(realSrc, dstLib);
        fs.chmodSync(dstLib, 0o755);
        copiedLibs.set(dep.soname, realSrc);
        queue.push({ stagedPath: dstLib, isExe: false });
      }
    }
    targetsToPatch.push(item);
  }

  if (copiedLibs.size > 0) {
    for (const item of targetsToPatch) {
      const rpath = item.isExe ? "$ORIGIN/lib" : "$ORIGIN";
      if (readElfRunpath(item.stagedPath, env) === rpath) {
        continue;
      }
      runTool("patchelf", ["--set-rpath", rpath, item.stagedPath], { env });
    }
  }

  return [...copiedLibs.keys()].sort().map((name) => path.join("lib", name));
}

function findWindowsDll(dllName, searchDirs) {
  const lower = dllName.toLowerCase();
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    const direct = path.join(dir, dllName);
    if (fs.existsSync(direct)) return direct;
    // Case-insensitive match when cross-testing on case-sensitive filesystems.
    for (const entry of fs.readdirSync(dir)) {
      if (entry.toLowerCase() === lower) {
        return path.join(dir, entry);
      }
    }
  }
  return null;
}

/** Split a Windows or cross-tested path list without splitting drive letters like `C:\...`. */
export function splitWindowsPathList(value) {
  if (!value) { return []; }
  const str = String(value);
  if (str.includes(";") || /^[a-zA-Z]:[\\/]/.test(str)) {
    return str
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean);
  }
  return str
    .split(":")
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Locate MSVC redistributable CRT and OpenMP directories under `VCToolsRedistDir`. */
export function findVcRedistDirs(env = process.env) {
  const redistRoot = env.VCToolsRedistDir || env.VCTOOLSREDISTDIR;
  if (!redistRoot) { return []; }
  const x64Dir = path.join(redistRoot, "x64");
  if (!fs.existsSync(x64Dir)) { return []; }
  const dirs = [];
  for (const entry of fs.readdirSync(x64Dir, { withFileTypes: true })) {
    if (entry.isDirectory() && /^Microsoft\.VC\d+\.(CRT|OpenMP)$/i.test(entry.name)) {
      dirs.push(path.join(x64Dir, entry.name));
    }
  }
  return dirs.sort();
}

export function bundleWindowsRuntimeLibs({
  stageDir,
  sourceDir,
  stagedBinaries,
  env,
  libSearchDirs = [],
}) {
  const pathDirs = splitWindowsPathList(env.PATH || env.Path || "").filter(
    (d) => !/^[a-zA-Z]:[\\/]windows([\\/]|$)/i.test(d)
  );
  const vcpkgDirs = [];
  if (env.VCPKG_INSTALLATION_ROOT) {
    const triplet = env.VCPKG_DEFAULT_TRIPLET || "x64-windows";
    vcpkgDirs.push(path.join(env.VCPKG_INSTALLATION_ROOT, "installed", triplet, "bin"));
  }
  if (env.CMAKE_PREFIX_PATH) {
    for (const prefix of splitWindowsPathList(env.CMAKE_PREFIX_PATH)) {
      vcpkgDirs.push(path.join(prefix, "bin"));
    }
  }
  const vcRedistDirs = findVcRedistDirs(env);
  const searchDirs = [sourceDir, ...libSearchDirs, ...vcpkgDirs, ...vcRedistDirs, ...pathDirs].filter(
    (d, i, arr) => arr.indexOf(d) === i && fs.existsSync(d)
  );

  const copiedDlls = new Map();
  const queue = stagedBinaries.map((relPath) => path.join(stageDir, relPath));

  // Also seed any DLLs already co-located in sourceDir (e.g. from vcpkg applocal or prebuilt artifact).
  for (const entry of fs.readdirSync(sourceDir)) {
    if (!entry.toLowerCase().endsWith(".dll")) continue;
    if (isWindowsSystemDll(entry)) continue;
    const key = entry.toLowerCase();
    if (!copiedDlls.has(key)) {
      const dst = path.join(stageDir, entry);
      fs.copyFileSync(path.join(sourceDir, entry), dst);
      copiedDlls.set(key, entry);
      queue.push(dst);
    }
  }

  while (queue.length > 0) {
    const current = queue.shift();
    if (detectBinaryFormat(current) !== "pe") continue;
    const imports = parsePeImports(fs.readFileSync(current));
    for (const dll of imports) {
      if (isWindowsSystemDll(dll)) continue;
      const key = dll.toLowerCase();
      if (copiedDlls.has(key)) continue;
      const resolved = findWindowsDll(dll, searchDirs);
      if (!resolved) {
        throw new Error(
          `Could not locate non-system Windows DLL "${dll}" required by ${current} (searched: ${searchDirs.join(", ")})`
        );
      }
      const dst = path.join(stageDir, path.basename(resolved));
      fs.copyFileSync(resolved, dst);
      copiedDlls.set(key, path.basename(resolved));
      queue.push(dst);
    }
  }

  return [...copiedDlls.values()].sort();
}

// ---------------------------------------------------------------------------
// Clean-env dynamic-dependency + smoke-boot verification
// ---------------------------------------------------------------------------

export function cleanSmokeEnv(platform, env = process.env) {
  if (platform === "win32") {
    const systemRoot = env.SystemRoot || "C:\\Windows";
    return {
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      PATH: `${systemRoot}\\System32;${systemRoot}`,
      TEMP: env.TEMP || env.TMP || `${systemRoot}\\Temp`,
      TMP: env.TMP || env.TEMP || `${systemRoot}\\Temp`,
    };
  }
  return {
    PATH: "/usr/bin:/bin",
    HOME: env.HOME || "/tmp",
    TMPDIR: env.TMPDIR || "/tmp",
  };
}

/**
 * Verify that every staged executable and bundled library in `stageDir` is
 * self-contained (zero external non-system runtime library references) and
 * matches `expectedArch` when provided.
 */
export function verifyStagedExecutables({
  stageDir,
  executables,
  platform = process.platform,
  env = process.env,
  expectedArch = null,
  maxMinOs = null,
  maxGlibc = null,
  maxGlibcxx = null,
}) {
  const normArch = normalizeExpectedArch(expectedArch);
  for (const exe of executables) {
    const exePath = path.join(stageDir, exe);
    if (!fs.existsSync(exePath)) {
      throw new Error(`Staged binary missing: ${exePath}`);
    }
  }

  const libDir = path.join(stageDir, "lib");
  const bundledLibs = fs.existsSync(libDir)
    ? fs
        .readdirSync(libDir)
        .filter((f) => fs.statSync(path.join(libDir, f)).isFile())
        .map((f) => path.join(libDir, f))
    : [];

  if (platform === "darwin") {
    const allMacho = [
      ...executables.map((e) => ({ file: path.join(stageDir, e), isExe: true })),
      ...bundledLibs.map((f) => ({ file: f, isExe: false })),
    ];
    for (const { file, isExe } of allMacho) {
      if (detectBinaryFormat(file) !== "macho") {
        throw new Error(`Expected Mach-O binary at ${file}`);
      }
      if (normArch) {
        const archs = runTool("lipo", ["-archs", file], { env }).stdout.trim().split(/\s+/);
        if (!archs.includes(normArch)) {
          throw new Error(
            `Expected ${normArch} architecture in ${file}, found: ${archs.join(", ")}`
          );
        }
      }
      const archArgs = normArch ? ["-arch", normArch] : [];
      const idOut = !isExe
        ? runTool("otool", [...archArgs, "-D", file], { env }).stdout.split(/\r?\n/)[1]?.trim() ?? null
        : null;
      const deps = parseOtoolDependencies(
        runTool("otool", [...archArgs, "-L", file], { env }).stdout,
        idOut
      );
      for (const dep of deps) {
        if (isMacSystemLib(dep)) continue;
        const expectedPrefix = isExe ? "@loader_path/lib/" : "@loader_path/";
        if (!dep.startsWith(expectedPrefix)) {
          throw new Error(
            `Non-relocated macOS dylib dependency "${dep}" in ${file} (expected ${expectedPrefix}...)`
          );
        }
        const resolved = path.join(libDir, dep.slice(expectedPrefix.length));
        if (!fs.existsSync(resolved)) {
          throw new Error(`Missing bundled macOS dylib ${resolved} referenced by ${file}`);
        }
      }
      if (maxMinOs) {
        const loadCmds = runTool("otool", [...archArgs, "-l", file], { env }).stdout;
        verifyMacMinOs(file, maxMinOs, loadCmds);
      }
    }
  } else if (platform === "linux") {
    const cleanEnv = cleanSmokeEnv("linux", env);
    const allElf = [
      ...executables.map((e) => path.join(stageDir, e)),
      ...bundledLibs,
    ];
    const realLibDir = fs.existsSync(libDir) ? fs.realpathSync(libDir) : null;
    for (const file of allElf) {
      if (detectBinaryFormat(file) !== "elf") {
        throw new Error(`Expected ELF binary at ${file}`);
      }
      const deps = parseLddOutput(runTool("ldd", [file], { env: cleanEnv }).stdout);
      for (const dep of deps) {
        if (isLinuxSystemLib(dep.soname)) continue;
        if (dep.notFound || !dep.resolvedPath) {
          throw new Error(`Unresolved Linux dependency "${dep.soname}" in ${file} under clean env`);
        }
        const realResolved = fs.realpathSync(dep.resolvedPath);
        if (!realLibDir || !realResolved.startsWith(`${realLibDir}${path.sep}`)) {
          throw new Error(
            `Non-bundled Linux dependency "${dep.soname}" -> ${realResolved} in ${file}`
          );
        }
      }
      if (maxGlibc || maxGlibcxx) {
        const readelfOut = runTool("readelf", ["-W", "-V", file], { env }).stdout;
        verifyLinuxSymbolCeilings(file, { maxGlibc, maxGlibcxx }, readelfOut);
      }
    }
  } else if (platform === "win32") {
    const stagedDlls = new Set(
      fs
        .readdirSync(stageDir)
        .filter((f) => f.toLowerCase().endsWith(".dll"))
        .map((f) => f.toLowerCase())
    );
    const allPe = [
      ...executables.map((e) => path.join(stageDir, e)),
      ...fs
        .readdirSync(stageDir)
        .filter((f) => f.toLowerCase().endsWith(".dll"))
        .map((f) => path.join(stageDir, f)),
    ];
    for (const file of allPe) {
      if (detectBinaryFormat(file) !== "pe") {
        throw new Error(`Expected PE binary at ${file}`);
      }
      for (const dll of parsePeImports(fs.readFileSync(file))) {
        if (isWindowsSystemDll(dll)) continue;
        if (!stagedDlls.has(dll.toLowerCase())) {
          throw new Error(`Missing bundled Windows DLL "${dll}" required by ${file}`);
        }
      }
    }
  }

  return {
    executables,
    bundledLibs: bundledLibs.map((f) => path.relative(stageDir, f)),
  };
}

/**
 * Verify that every staged executable and bundled library in `stageDir` is
 * self-contained (zero external non-system runtime library references), matches
 * `expectedArch` when provided, and executes `main()` under a clean environment.
 */
export function verifyStagedDaemon({
  stageDir = DEFAULT_STAGE_DIR,
  platform = process.platform,
  env = process.env,
  skipSmoke = false,
  expectedArch = null,
  maxGlibc = env.NT_LINUX_MAX_GLIBC || null,
  maxGlibcxx = env.NT_LINUX_MAX_GLIBCXX || null,
} = {}) {
  const daemonExe = exeName("nodetool-daemon", platform);
  const candidateExes = [
    daemonExe,
    exeName("nodetool-scheduler", platform),
    exeName("nodetool-migrate", platform),
    exeName("nodetool-realtime", platform),
  ].filter((name) => fs.existsSync(path.join(stageDir, name)));

  if (!candidateExes.includes(daemonExe)) {
    throw new Error(`Staged daemon binary missing: ${path.join(stageDir, daemonExe)}`);
  }

  const { bundledLibs } = verifyStagedExecutables({
    stageDir,
    executables: candidateExes,
    platform,
    env,
    expectedArch,
    maxGlibc,
    maxGlibcxx,
  });

  if (!skipSmoke) {
    const smokeEnv = cleanSmokeEnv(platform, env);
    for (const exe of candidateExes) {
      const exePath = path.join(stageDir, exe);
      const res = runTool(exePath, [], { env: smokeEnv, allowFailure: true });
      const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
      if (res.error) {
        throw new Error(`Clean-env smoke boot failed for ${exePath}: ${res.error.message}`);
      }
      if (res.signal) {
        throw new Error(
          `Clean-env smoke boot killed by signal ${res.signal} for ${exePath}:\n${combined.trim()}`
        );
      }
      if (!combined.includes("usage: nodetool-") && !combined.includes("Usage:")) {
        throw new Error(
          `Clean-env smoke boot for ${exePath} exited ${res.status} without expected usage banner:\n${combined.trim()}`
        );
      }
    }
  }

  return {
    verified: true,
    executables: candidateExes,
    bundledLibs,
    smoked: !skipSmoke,
  };
}

// ---------------------------------------------------------------------------
// Safe staging destination checks and shared directory swap
// ---------------------------------------------------------------------------

function canonicalPath(targetPath) {
  const resolved = path.resolve(targetPath);
  const missing = [];
  let cursor = resolved;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missing.unshift(path.basename(cursor));
    cursor = parent;
  }
  const base = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
  return missing.length > 0 ? path.join(base, ...missing) : base;
}

function isSameOrDescendant(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function sleepSync(ms) {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameWithRetry(
  src,
  dst,
  { maxRetries = 5, retryDelayMs = 100, renameFn = fs.renameSync, sleepFn = sleepSync } = {}
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameFn(src, dst);
      return;
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : null;
      if (!TRANSIENT_RENAME_ERRORS.has(code) || attempt >= maxRetries) {
        throw error;
      }
      sleepFn(retryDelayMs * (attempt + 1));
    }
  }
}

/**
 * Reject unsafe `--out` staging destinations before building or deleting
 * anything: filesystem root, `.git`, home, repoRoot, cwd, their ancestors,
 * overlaps with `prebuiltDir` or CMake build directories, non-directories /
 * symlinks, or any existing non-empty directory that lacks the `.nodetool-staged`
 * marker file.
 */
export function validateStageDir({
  stageDir,
  repoRoot = REPO_ROOT,
  prebuiltDir,
  buildDirs = [],
  cwd = process.cwd(),
  homeDir = os.homedir(),
}) {
  if (!stageDir || typeof stageDir !== "string") {
    throw new Error("Unsafe --out stageDir: path is required");
  }
  const canonStage = canonicalPath(stageDir);
  if (path.parse(canonStage).root === canonStage) {
    throw new Error(`Unsafe --out stageDir: cannot use filesystem root (${canonStage})`);
  }
  if (canonStage.split(path.sep).includes(".git")) {
    throw new Error(`Unsafe --out stageDir (${canonStage}): cannot stage into a .git directory`);
  }
  const protectedDirs = [
    ["home directory", homeDir],
    ["repoRoot", repoRoot],
    ["working directory", cwd],
  ];
  for (const [label, dir] of protectedDirs) {
    if (!dir) continue;
    const canonProtected = canonicalPath(dir);
    if (isSameOrDescendant(canonProtected, canonStage)) {
      throw new Error(
        `Unsafe --out stageDir (${canonStage}): cannot be ${label} or an ancestor of ${canonProtected}`
      );
    }
  }
  if (prebuiltDir) {
    const canonPrebuilt = canonicalPath(prebuiltDir);
    if (
      isSameOrDescendant(canonStage, canonPrebuilt) ||
      isSameOrDescendant(canonPrebuilt, canonStage)
    ) {
      throw new Error(
        `Unsafe --out stageDir (${canonStage}): overlaps prebuiltDir (${canonPrebuilt})`
      );
    }
  }
  for (const dir of buildDirs) {
    if (!dir) continue;
    const canonBuild = canonicalPath(dir);
    if (isSameOrDescendant(canonStage, canonBuild) || isSameOrDescendant(canonBuild, canonStage)) {
      throw new Error(
        `Unsafe --out stageDir (${canonStage}): overlaps build directory (${canonBuild})`
      );
    }
  }
  const resolvedStage = path.resolve(stageDir);
  let stat = null;
  try {
    stat = fs.lstatSync(resolvedStage);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(
        `Unsafe --out stageDir (${canonStage}): existing path must be a directory, not a file or symlink`
      );
    }
    const entries = fs.readdirSync(canonStage);
    if (entries.length > 0) {
      const markerPath = path.join(canonStage, STAGE_MARKER_FILE);
      let hasMarker = false;
      try {
        hasMarker = fs.lstatSync(markerPath).isFile();
      } catch {
        hasMarker = false;
      }
      if (!hasMarker) {
        throw new Error(
          `Unsafe --out stageDir (${canonStage}): existing directory is not empty and lacks ${STAGE_MARKER_FILE} marker`
        );
      }
    }
  }
  return canonStage;
}

/**
 * Write the structured staging ownership and bundle metadata marker inside a
 * staged bundle directory. Intentionally omits in-bundle binary hashes because
 * post-staging code signing and notarization mutate binary bytes.
 */
export function writeStageMarker(stageDir, metadata = {}) {
  const family =
    typeof metadata.family === "string" && metadata.family.length > 0
      ? metadata.family
      : typeof metadata.service === "string" && metadata.service.length > 0
        ? metadata.service
        : null;
  const protocolVersions =
    metadata.protocolVersions &&
    typeof metadata.protocolVersions === "object" &&
    !Array.isArray(metadata.protocolVersions)
      ? Object.fromEntries(
          Object.entries(metadata.protocolVersions)
            .filter(([, value]) => typeof value === "number" && Number.isFinite(value))
            .sort(([a], [b]) => a.localeCompare(b))
        )
      : {};
  const payload = {
    schemaVersion: STAGE_MARKER_SCHEMA_VERSION,
    stagedBy: "nodetool",
    family,
    version:
      typeof metadata.version === "string" && metadata.version.length > 0
        ? metadata.version
        : null,
    target:
      typeof metadata.target === "string" && metadata.target.length > 0
        ? metadata.target
        : null,
    protocolVersions,
    noticesFile:
      typeof metadata.noticesFile === "string" && metadata.noticesFile.length > 0
        ? metadata.noticesFile
        : DEFAULT_NOTICES_FILE,
  };
  fs.writeFileSync(path.join(stageDir, STAGE_MARKER_FILE), `${JSON.stringify(payload, null, 2)}\n`);
  return payload;
}

/**
 * Replace `finalStage` with `tmpStage` by moving any existing directory aside
 * first, renaming `tmpStage` into place, and removing the backup after the
 * swap succeeds.
 *
 * Neither POSIX `rename(2)` nor Windows `MoveFileExW` can atomically replace a
 * non-empty directory in one syscall, so `finalStage` is briefly absent
 * between the two renames. If the second rename fails, the backup is restored.
 * Transient Windows `EPERM`/`EBUSY`/`EACCES` rename errors are retried with
 * bounded linear backoff.
 */
export function swapStagedDirectory(tmpStage, finalStage, options = {}) {
  const {
    existsFn = fs.existsSync,
    renameFn = fs.renameSync,
    rmFn = fs.rmSync,
    maxRetries = 5,
    retryDelayMs = 100,
    sleepFn = sleepSync,
  } = options;
  const retryOpts = { maxRetries, retryDelayMs, renameFn, sleepFn };
  let backup = null;
  if (existsFn(finalStage)) {
    backup = `${finalStage}.prev-${process.pid}-${Date.now()}`;
    renameWithRetry(finalStage, backup, retryOpts);
  }
  try {
    renameWithRetry(tmpStage, finalStage, retryOpts);
  } catch (error) {
    if (backup && existsFn(backup) && !existsFn(finalStage)) {
      try {
        renameWithRetry(backup, finalStage, retryOpts);
      } catch {
        // Preserve the original swap error if rollback also fails.
      }
    }
    throw error;
  }
  if (backup) {
    rmFn(backup, { recursive: true, force: true, maxRetries, retryDelay: retryDelayMs });
  }
}

// ---------------------------------------------------------------------------
// Source discovery and staging
// ---------------------------------------------------------------------------

/**
 * Find the directory containing a built `nodetool-daemon` executable and its
 * `modules/{descriptors.json,migrate.bin}` assets.
 */
export function resolveDaemonSourceDir({
  sourceDir,
  repoRoot = REPO_ROOT,
  env = process.env,
  platform = process.platform,
} = {}) {
  const daemonExe = exeName("nodetool-daemon", platform);
  const explicit = sourceDir || env.NODETOOL_DAEMON_BUILD_DIR?.trim();
  const candidates = [];
  if (explicit) {
    candidates.push(explicit);
    if (platform === "win32") {
      candidates.push(path.join(explicit, "Release"), path.join(explicit, "Debug"));
    }
  } else {
    const releaseServer = path.join(repoRoot, "native", "daemon", "build-release", "server");
    const debugServer = path.join(repoRoot, "native", "daemon", "build", "server");
    candidates.push(releaseServer);
    if (platform === "win32") {
      candidates.push(path.join(releaseServer, "Release"));
    }
    candidates.push(debugServer);
    if (platform === "win32") {
      candidates.push(path.join(debugServer, "Release"), path.join(debugServer, "Debug"));
    }
  }

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, daemonExe)) &&
      fs.existsSync(path.join(dir, "modules", "descriptors.json")) &&
      fs.existsSync(path.join(dir, "modules", "migrate.bin"))
    ) {
      return dir;
    }
  }
  return null;
}

/**
 * Find the built `nodetool-realtime` executable beside `nodetool-daemon`, in an
 * explicit override dir, or under `native/realtime/build{,-release}/`.
 */
export function resolveRealtimeBinaryPath({
  realtimeSourceDir,
  sourceDir,
  repoRoot = REPO_ROOT,
  env = process.env,
  platform = process.platform,
  searchRepoDefaults = false,
} = {}) {
  const exe = exeName("nodetool-realtime", platform);
  const candidates = [];
  const explicit = realtimeSourceDir || env.NODETOOL_REALTIME_BUILD_DIR?.trim();
  if (explicit) {
    if (explicit.endsWith(exe)) {
      candidates.push(explicit);
    } else {
      candidates.push(path.join(explicit, exe));
      if (platform === "win32") {
        candidates.push(path.join(explicit, "Release", exe), path.join(explicit, "Debug", exe));
      }
    }
  }
  if (sourceDir) {
    candidates.push(path.join(sourceDir, exe));
  }
  if (searchRepoDefaults) {
    const releaseDir = path.join(repoRoot, "native", "realtime", "build-release");
    const debugDir = path.join(repoRoot, "native", "realtime", "build");
    candidates.push(path.join(releaseDir, exe));
    if (platform === "win32") {
      candidates.push(path.join(releaseDir, "Release", exe));
    }
    candidates.push(path.join(debugDir, exe));
    if (platform === "win32") {
      candidates.push(path.join(debugDir, "Release", exe), path.join(debugDir, "Debug", exe));
    }
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

/**
 * Find the built `nodetool-graph-runner` executable in an explicit override dir
 * or under `native/graph-runner/build{,-release}/`.
 */
export function resolveGraphRunnerBinaryPath({
  graphRunnerSourceDir,
  repoRoot = REPO_ROOT,
  env = process.env,
  platform = process.platform,
} = {}) {
  const exe = exeName("nodetool-graph-runner", platform);
  const candidates = [];
  const explicit = graphRunnerSourceDir || env.NODETOOL_GRAPH_RUNNER_BUILD_DIR?.trim();
  if (explicit) {
    if (explicit.endsWith(exe)) {
      candidates.push(explicit);
    } else {
      candidates.push(path.join(explicit, exe));
      if (platform === "win32") {
        candidates.push(path.join(explicit, "Release", exe), path.join(explicit, "Debug", exe));
      }
    }
  } else {
    const releaseDir = path.join(repoRoot, "native", "graph-runner", "build-release");
    const debugDir = path.join(repoRoot, "native", "graph-runner", "build");
    candidates.push(path.join(releaseDir, exe));
    if (platform === "win32") {
      candidates.push(path.join(releaseDir, "Release", exe));
    }
    candidates.push(path.join(debugDir, exe));
    if (platform === "win32") {
      candidates.push(path.join(debugDir, "Release", exe), path.join(debugDir, "Debug", exe));
    }
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

/**
 * Stage `nodetool-graph-runner` into its own `native-runtime/` directory so its
 * heavy runtime libraries (FFmpeg/vips/wasmtime) never mix into `daemon/lib/`.
 */
export function stageGraphRunnerBundle({
  sourceDir,
  stageDir = path.join(ELECTRON_DIR, "native-runtime"),
  repoRoot = REPO_ROOT,
  env = process.env,
  platform = process.platform,
  bundleLibs = true,
  verify = false,
  skipSmoke = false,
  expectedArch = null,
  libSearchDirs = [],
  maxGlibc = env.NT_LINUX_MAX_GLIBC || null,
  maxGlibcxx = env.NT_LINUX_MAX_GLIBCXX || null,
} = {}) {
  const binarySource = resolveGraphRunnerBinaryPath({
    graphRunnerSourceDir: sourceDir,
    repoRoot,
    env,
    platform,
  });
  if (!binarySource) {
    throw new Error(
      "Built nodetool-graph-runner was not found. Build native/graph-runner/build-release first or pass --graph-runner-source <dir> / NODETOOL_GRAPH_RUNNER_BUILD_DIR."
    );
  }
  const resolvedStageDir = path.resolve(stageDir);
  const resolvedSourceDir = path.dirname(binarySource);
  if (path.resolve(resolvedSourceDir) === resolvedStageDir) {
    throw new Error(`graphRunnerStageDir cannot equal sourceDir (${resolvedSourceDir})`);
  }
  validateStageDir({
    stageDir: resolvedStageDir,
    repoRoot,
    prebuiltDir: resolvedSourceDir,
  });
  const exe = exeName("nodetool-graph-runner", platform);
  fs.mkdirSync(path.dirname(resolvedStageDir), { recursive: true });
  const tmpStage = fs.mkdtempSync(
    path.join(path.dirname(resolvedStageDir), `.${path.basename(resolvedStageDir)}.tmp-`)
  );
  let bundledLibs = [];
  try {
    const dst = path.join(tmpStage, exe);
    fs.copyFileSync(binarySource, dst);
    if (platform !== "win32") {
      fs.chmodSync(dst, 0o755);
    }
    const extraDirs = [...libSearchDirs];
    if (env.QT_PREFIX) {
      extraDirs.push(path.join(env.QT_PREFIX, "lib"), path.join(env.QT_PREFIX, "bin"));
    }
    if (env.WASMTIME_ROOT) {
      extraDirs.push(path.join(env.WASMTIME_ROOT, "lib"), path.join(env.WASMTIME_ROOT, "bin"));
    }
    if (env.FFMPEG_LGPL_BIN) {
      extraDirs.push(env.FFMPEG_LGPL_BIN);
    }
    if (env.FFMPEG_LGPL_PREFIX) {
      extraDirs.push(
        path.join(env.FFMPEG_LGPL_PREFIX, "lib"),
        path.join(env.FFMPEG_LGPL_PREFIX, "bin")
      );
    }
    if (env.DEPS_PREFIX) {
      extraDirs.push(
        path.join(env.DEPS_PREFIX, "lib"),
        path.join(env.DEPS_PREFIX, "lib64"),
        path.join(env.DEPS_PREFIX, "bin")
      );
    }
    if (bundleLibs) {
      if (platform === "darwin") {
        bundledLibs = bundleMacRuntimeLibs({
          stageDir: tmpStage,
          sourceDir: resolvedSourceDir,
          stagedBinaries: [exe],
          env,
          libSearchDirs: extraDirs,
        });
      } else if (platform === "linux") {
        bundledLibs = bundleLinuxRuntimeLibs({
          stageDir: tmpStage,
          sourceDir: resolvedSourceDir,
          stagedBinaries: [exe],
          env,
          libSearchDirs: extraDirs,
        });
      } else if (platform === "win32") {
        bundledLibs = bundleWindowsRuntimeLibs({
          stageDir: tmpStage,
          sourceDir: resolvedSourceDir,
          stagedBinaries: [exe],
          env,
          libSearchDirs: extraDirs,
        });
      }
    }
    writeStageMarker(tmpStage, { service: "native-runtime" });
    if (verify) {
      verifyStagedExecutables({
        stageDir: tmpStage,
        executables: [exe],
        platform,
        env,
        expectedArch,
        maxGlibc,
        maxGlibcxx,
      });
      if (!skipSmoke) {
        const smokeEnv = cleanSmokeEnv(platform, env);
        const exePath = path.join(tmpStage, exe);
        const res = runTool(exePath, [], { env: smokeEnv, allowFailure: true });
        const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
        if (res.error) {
          throw new Error(`Clean-env smoke boot failed for ${exePath}: ${res.error.message}`);
        }
        if (res.signal) {
          throw new Error(
            `Clean-env smoke boot killed by signal ${res.signal} for ${exePath}:\n${combined.trim()}`
          );
        }
        if (!combined.includes("usage:")) {
          throw new Error(
            `Clean-env smoke boot for ${exePath} exited ${res.status} without expected usage banner:\n${combined.trim()}`
          );
        }
      }
    }
    swapStagedDirectory(tmpStage, resolvedStageDir);
  } catch (error) {
    fs.rmSync(tmpStage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    throw error;
  }
  return {
    sourceDir: resolvedSourceDir,
    stageDir: resolvedStageDir,
    graphRunnerPath: path.join(resolvedStageDir, exe),
    staged: [exe, ...bundledLibs],
    bundledLibs,
  };
}

/**
 * Stage `nodetool-daemon`, companion binaries (`nodetool-scheduler`,
 * `nodetool-migrate`, and `nodetool-realtime` when present or required),
 * `modules/{descriptors.json,migrate.bin}`, and all transitive non-system
 * dynamic libraries into `stageDir`. Optionally stages `nodetool-graph-runner`
 * into its own sibling `native-runtime/` directory so its libs stay isolated.
 */
export function stageDaemon({
  sourceDir,
  stageDir = DEFAULT_STAGE_DIR,
  repoRoot = REPO_ROOT,
  env = process.env,
  platform = process.platform,
  bundleLibs = true,
  verify = false,
  skipSmoke = false,
  expectedArch = null,
  version = null,
  libSearchDirs = [],
  realtimeSourceDir,
  stageRealtime = false,
  requireRealtime = false,
  graphRunnerSourceDir,
  graphRunnerStageDir,
  stageGraphRunner = false,
  requireGraphRunner = false,
  maxGlibc = env.NT_LINUX_MAX_GLIBC || null,
  maxGlibcxx = env.NT_LINUX_MAX_GLIBCXX || null,
} = {}) {
  const resolvedSource = resolveDaemonSourceDir({
    sourceDir,
    repoRoot,
    env,
    platform,
  });
  if (!resolvedSource) {
    throw new Error(
      "Built nodetool-daemon (with modules/descriptors.json and modules/migrate.bin) was not found. " +
        "Build native/daemon/build first or pass --source <dir> / NODETOOL_DAEMON_BUILD_DIR."
    );
  }

  const resolvedStageDir = path.resolve(stageDir);
  if (path.resolve(resolvedSource) === resolvedStageDir) {
    throw new Error(`stageDir cannot equal sourceDir (${stageDir})`);
  }
  validateStageDir({
    stageDir: resolvedStageDir,
    repoRoot,
    prebuiltDir: resolvedSource,
  });

  const daemonExe = exeName("nodetool-daemon", platform);
  const requiredFiles = [
    [daemonExe, true],
    [path.join("modules", "descriptors.json"), false],
    [path.join("modules", "migrate.bin"), false],
  ];
  const optionalExecutables = [
    exeName("nodetool-scheduler", platform),
    exeName("nodetool-migrate", platform),
  ];

  fs.mkdirSync(path.dirname(resolvedStageDir), { recursive: true });
  const tmpStage = fs.mkdtempSync(
    path.join(path.dirname(resolvedStageDir), `.${path.basename(resolvedStageDir)}.tmp-`)
  );
  const staged = [];
  const stagedBinaries = [];
  let bundledLibs = [];
  try {
    fs.mkdirSync(path.join(tmpStage, "modules"), { recursive: true });

    for (const [relPath, executable] of requiredFiles) {
      const src = path.join(resolvedSource, relPath);
      if (!fs.existsSync(src)) {
        throw new Error(`Required daemon asset missing: ${src}`);
      }
      const dst = path.join(tmpStage, relPath);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      if (executable && platform !== "win32") {
        fs.chmodSync(dst, 0o755);
      }
      staged.push(relPath);
      if (executable) stagedBinaries.push(relPath);
    }

    for (const bin of optionalExecutables) {
      const src = path.join(resolvedSource, bin);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(tmpStage, bin);
      fs.copyFileSync(src, dst);
      if (platform !== "win32") {
        fs.chmodSync(dst, 0o755);
      }
      staged.push(bin);
      stagedBinaries.push(bin);
    }

    const effectiveLibSearchDirs = [...libSearchDirs];
    const realtimeExe = exeName("nodetool-realtime", platform);
    const realtimeSrc = resolveRealtimeBinaryPath({
      realtimeSourceDir,
      sourceDir: resolvedSource,
      repoRoot,
      env,
      platform,
      searchRepoDefaults: stageRealtime || requireRealtime || Boolean(realtimeSourceDir),
    });
    if (realtimeSrc) {
      const dst = path.join(tmpStage, realtimeExe);
      fs.copyFileSync(realtimeSrc, dst);
      if (platform !== "win32") {
        fs.chmodSync(dst, 0o755);
      }
      staged.push(realtimeExe);
      stagedBinaries.push(realtimeExe);
      const rtDir = path.dirname(realtimeSrc);
      if (!effectiveLibSearchDirs.includes(rtDir)) {
        effectiveLibSearchDirs.push(rtDir);
      }
    } else if (requireRealtime) {
      throw new Error(
        "Required nodetool-realtime binary was not found. Build native/realtime/build-release first or pass --realtime-source <dir> / NODETOOL_REALTIME_BUILD_DIR."
      );
    }

    if (bundleLibs) {
      if (platform === "darwin") {
        bundledLibs = bundleMacRuntimeLibs({
          stageDir: tmpStage,
          sourceDir: resolvedSource,
          stagedBinaries,
          env,
          libSearchDirs: effectiveLibSearchDirs,
        });
      } else if (platform === "linux") {
        bundledLibs = bundleLinuxRuntimeLibs({
          stageDir: tmpStage,
          sourceDir: resolvedSource,
          stagedBinaries,
          env,
          libSearchDirs: effectiveLibSearchDirs,
        });
      } else if (platform === "win32") {
        bundledLibs = bundleWindowsRuntimeLibs({
          stageDir: tmpStage,
          sourceDir: resolvedSource,
          stagedBinaries,
          env,
          libSearchDirs: effectiveLibSearchDirs,
        });
      }
    }
    staged.push(...bundledLibs);
    const target = `${platform}-${normalizeTargetArch(expectedArch)}`;
    writeStageMarker(tmpStage, {
      ...resolveStageMarkerMetadata("daemon", { repoRoot, version }),
      target,
    });

    if (verify) {
      verifyStagedDaemon({
        stageDir: tmpStage,
        platform,
        env,
        skipSmoke,
        expectedArch,
        maxGlibc,
        maxGlibcxx,
      });
    }

    swapStagedDirectory(tmpStage, resolvedStageDir);
  } catch (error) {
    fs.rmSync(tmpStage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    throw error;
  }

  let graphRunner = null;
  if (stageGraphRunner || requireGraphRunner || graphRunnerSourceDir || graphRunnerStageDir) {
    const grSource = resolveGraphRunnerBinaryPath({
      graphRunnerSourceDir,
      repoRoot,
      env,
      platform,
    });
    if (grSource) {
      const targetGrStageDir =
        graphRunnerStageDir ?? path.join(path.dirname(resolvedStageDir), "native-runtime");
      graphRunner = stageGraphRunnerBundle({
        sourceDir: grSource,
        stageDir: targetGrStageDir,
        repoRoot,
        env,
        platform,
        bundleLibs,
        verify,
        skipSmoke,
        expectedArch,
        libSearchDirs,
        maxGlibc,
        maxGlibcxx,
      });
    } else if (requireGraphRunner) {
      throw new Error(
        "Required nodetool-graph-runner binary was not found. Build native/graph-runner/build-release first or pass --graph-runner-source <dir> / NODETOOL_GRAPH_RUNNER_BUILD_DIR."
      );
    }
  }

  return {
    sourceDir: resolvedSource,
    stageDir: resolvedStageDir,
    daemonPath: path.join(resolvedStageDir, daemonExe),
    staged,
    bundledLibs,
    graphRunner,
  };
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
}

if (isExecutedDirectly()) {
  const args = process.argv.slice(2);
  let sourceDir;
  let stageDir = DEFAULT_STAGE_DIR;
  let optional = false;
  let verify = false;
  let skipSmoke = false;
  let bundleLibs = true;
  let expectedArch = null;
  let realtimeSourceDir;
  let requireRealtime = false;
  let graphRunnerSourceDir;
  let graphRunnerStageDir;
  let stageGraphRunner = false;
  let requireGraphRunner = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--source" && args[i + 1]) {
      sourceDir = path.resolve(args[++i]);
    } else if (args[i] === "--out" && args[i + 1]) {
      stageDir = path.resolve(args[++i]);
    } else if (args[i] === "--arch" && args[i + 1]) {
      expectedArch = args[++i];
    } else if (args[i] === "--realtime-source" && args[i + 1]) {
      realtimeSourceDir = path.resolve(args[++i]);
    } else if (args[i] === "--require-realtime") {
      requireRealtime = true;
    } else if (args[i] === "--graph-runner-source" && args[i + 1]) {
      graphRunnerSourceDir = path.resolve(args[++i]);
    } else if (args[i] === "--graph-runner-out" && args[i + 1]) {
      graphRunnerStageDir = path.resolve(args[++i]);
    } else if (args[i] === "--stage-graph-runner") {
      stageGraphRunner = true;
    } else if (args[i] === "--require-graph-runner") {
      requireGraphRunner = true;
    } else if (args[i] === "--optional") {
      optional = true;
    } else if (args[i] === "--verify") {
      verify = true;
    } else if (args[i] === "--skip-smoke") {
      skipSmoke = true;
    } else if (args[i] === "--no-bundle-libs") {
      bundleLibs = false;
    }
  }
  try {
    const result = stageDaemon({
      sourceDir,
      stageDir,
      bundleLibs,
      verify,
      skipSmoke,
      expectedArch,
      realtimeSourceDir,
      stageRealtime: true,
      requireRealtime,
      graphRunnerSourceDir,
      graphRunnerStageDir,
      stageGraphRunner,
      requireGraphRunner,
    });
    console.log(
      `Staged nodetool-daemon from ${result.sourceDir} into ${result.stageDir} ` +
        `(${result.staged.length} files, ${result.bundledLibs.length} bundled runtime libs)`
    );
    if (result.graphRunner) {
      console.log(
        `Staged nodetool-graph-runner from ${result.graphRunner.sourceDir} into ${result.graphRunner.stageDir} ` +
          `(${result.graphRunner.staged.length} files, ${result.graphRunner.bundledLibs.length} bundled runtime libs)`
      );
    }
  } catch (error) {
    if (optional) {
      console.warn(
        `stage-daemon (--optional): ${error instanceof Error ? error.message : String(error)}`
      );
      process.exit(0);
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
