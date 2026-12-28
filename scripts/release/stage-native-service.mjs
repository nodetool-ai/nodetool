#!/usr/bin/env node
/**
 * Build, stage, strip, relocate dynamic libraries, verify LGPL compliance, and
 * clean-env smoke-test NodeTool's two native platform package families (O2):
 *
 *   - `daemon`: `nodetool-daemon`, `nodetool-scheduler`, `nodetool-migrate`,
 *     `nodetool-realtime`, and `nodetool-mcp-relay` in one bundle.
 *   - `native-runtime`: `nodetool-graph-runner` and `timeline-document-service`
 *     in one bundle sharing a single `lib/` directory.
 *
 * Also supports `--build-guest` to write platform-independent
 * `packages/native-runtime/modules/guest.js` once for the host package.
 *
 * Usage:
 *   node scripts/release/stage-native-service.mjs --service <daemon|native-runtime> --out <dir>
 *     [--arch <arm64|x64>] [--prebuilt <dir>] [--verify] [--skip-smoke]
 *     [--no-strip] [--allow-local-gpl-ffmpeg]
 *   node scripts/release/stage-native-service.mjs --build-guest [--out <file>]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildAndStageDaemon } from "../../electron/scripts/build-daemon.mjs";
import {
  bundleLinuxRuntimeLibs,
  bundleMacRuntimeLibs,
  bundleWindowsRuntimeLibs,
  cleanSmokeEnv,
  resolveStageMarkerMetadata,
  STAGE_MARKER_FILE,
  STAGE_MARKER_SCHEMA_VERSION,
  swapStagedDirectory,
  validateStageDir,
  verifyStagedExecutables,
  writeStageMarker
} from "../../electron/scripts/stage-daemon.mjs";
import { bundleAssetsDir } from "../../native/graph-runner/guest/bundle-assets-build.mjs";
import { writeGuestNotices } from "../../native/graph-runner/guest/module-build.mjs";
import { DEFAULT_BUILD_DIRS, DEFAULT_FAMILY_BUILD_DIRS } from "./native-service-notices.mjs";
import { executablesForTarget, NATIVE_SERVICES, nativeServiceById, NOTICES_FILE } from "./native-services.mjs";

export {
  STAGE_MARKER_FILE,
  STAGE_MARKER_SCHEMA_VERSION,
  swapStagedDirectory,
  validateStageDir,
  writeStageMarker
};

const DAEMON_SERVICE = nativeServiceById("daemon");
const NATIVE_RUNTIME_SERVICE = nativeServiceById("native-runtime");

/** Maximum Linux ELF symbol versions allowed per published native service family. */
export const LINUX_SYMBOL_CEILINGS = Object.freeze(
  Object.fromEntries(NATIVE_SERVICES.map(service => [service.id, service.linuxSymbolCeilings]))
);

const ROOT = path.resolve(import.meta.dirname, "../..");

function runCommand(command, args, { env = process.env, cwd = ROOT } = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit", env, cwd });
  if (result.error) { throw result.error; }
  if (result.status !== 0) { throw new Error(`${command} exited with ${result.status}`); }
}

function detectTool(command, args = ["--version"]) {
  return spawnSync(command, args, { stdio: "ignore" }).status === 0;
}

function detectLldLink(platform) {
  if (platform !== "win32") { return null; }
  for (const name of ["lld-link.exe", "lld-link"]) {
    const check = spawnSync("where", [name], { encoding: "utf8" });
    if (check.status === 0 && check.stdout.trim()) {
      return check.stdout.trim().split(/\r?\n/)[0].replaceAll("\\", "/");
    }
  }
  return null;
}

function assertCleanSpawn(exePath, res) {
  if (res.error) { throw new Error(`Clean-env smoke failed for ${exePath}: ${res.error.message}`); }
  if (res.signal) {
    throw new Error(`Clean-env smoke killed by signal ${res.signal} for ${exePath}:\n${res.stdout ?? ""}\n${res.stderr ?? ""}`);
  }
}

/** CMake build, locate, and clean-env smoke recipes for sub-targets. */
const TARGET_SPECS = {
  realtime: {
    sourceDir: "native/realtime",
    buildDir: DEFAULT_BUILD_DIRS.realtime,
    target: "nodetool-realtime",
    exeBase: "nodetool-realtime",
    cmakeArgs: () => [
      "-DNT_REALTIME_BUILD_TESTS=OFF",
      "-DNT_REALTIME_BUILD_SPIKES=OFF"
    ],
    locate: (buildDir, exe) => [
      path.join(buildDir, exe),
      path.join(buildDir, "Release", exe)
    ],
    smokeCheck: (exePath, smokeEnv) => {
      const res = spawnSync(exePath, [], { encoding: "utf8", env: smokeEnv });
      assertCleanSpawn(exePath, res);
      const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
      if (!combined.includes("Usage:")) {
        throw new Error(`Clean-env smoke for ${exePath} exited ${res.status} without usage banner:\n${combined.trim()}`);
      }
    }
  },
  "mcp-relay": {
    sourceDir: "native/mcp",
    buildDir: DEFAULT_BUILD_DIRS["mcp-relay"],
    target: "nodetool-mcp-relay",
    exeBase: "nodetool-mcp-relay",
    cmakeArgs: () => ["-DBUILD_TESTING=OFF"],
    locate: (buildDir, exe) => [
      path.join(buildDir, exe),
      path.join(buildDir, "Release", exe)
    ],
    smokeCheck: (exePath, smokeEnv) => {
      const res = spawnSync(exePath, ["--help"], { encoding: "utf8", env: smokeEnv });
      assertCleanSpawn(exePath, res);
      if (res.status !== 0 || !res.stdout.includes("nodetool-mcp-relay")) {
        throw new Error(`Clean-env smoke for ${exePath} failed (status ${res.status}):\n${res.stdout}\n${res.stderr}`);
      }
    }
  },
  "graph-runner": {
    sourceDir: "native/graph-runner",
    buildDir: DEFAULT_BUILD_DIRS["graph-runner"],
    target: "nodetool-graph-runner",
    exeBase: "nodetool-graph-runner",
    osxDeploymentTarget: NATIVE_RUNTIME_SERVICE.macosMinOs,
    cmakeArgs: () => ["-DBUILD_TESTING=OFF"],
    locate: (buildDir, exe) => [
      path.join(buildDir, exe),
      path.join(buildDir, "Release", exe)
    ],
    smokeCheck: (exePath, smokeEnv) => {
      const res = spawnSync(exePath, [], { encoding: "utf8", env: smokeEnv });
      assertCleanSpawn(exePath, res);
      const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
      if (!combined.includes("usage:")) {
        throw new Error(`Clean-env smoke for ${exePath} exited ${res.status} without usage banner:\n${combined.trim()}`);
      }
    }
  },
  "document-service": {
    sourceDir: "native/timeline",
    buildDir: DEFAULT_BUILD_DIRS["document-service"],
    target: "timeline-document-service",
    exeBase: "timeline-document-service",
    osxDeploymentTarget: NATIVE_RUNTIME_SERVICE.macosMinOs,
    cmakeArgs: () => [
      "-DNT_TIMELINE_DOCUMENT_SERVICE_ONLY=ON",
      "-DNT_TIMELINE_DOCUMENT_SERVICE=ON",
      "-DBUILD_TESTING=OFF"
    ],
    locate: (buildDir, exe) => [
      path.join(buildDir, exe),
      path.join(buildDir, "Release", exe)
    ],
    smokeCheck: (exePath, smokeEnv) => {
      const res = spawnSync(exePath, ["--help"], { encoding: "utf8", env: smokeEnv });
      assertCleanSpawn(exePath, res);
      const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
      if (!/timeline-document-service|Usage:|Options:/i.test(combined)) {
        throw new Error(`Unexpected clean-env output for ${exePath}:\n${combined.trim()}`);
      }
    }
  }
};

export function buildTargetCmakeArgs({
  targetId,
  sourceDir,
  buildDir,
  platform = process.platform,
  arch = null,
  env = process.env,
  hasCache = false,
  hasNinja = false,
  hasLld = false,
  lldLinkPath = null
}) {
  const spec = TARGET_SPECS[targetId];
  if (!spec) { throw new Error(`No CMake build recipe for target: ${targetId}`); }
  const configure = [
    "-S", sourceDir,
    "-B", buildDir,
    "-DCMAKE_BUILD_TYPE=Release",
    ...spec.cmakeArgs()
  ];
  if (!hasCache && (env.CMAKE_GENERATOR === "Ninja" || hasNinja)) {
    configure.push("-G", "Ninja");
  }
  if (env.NT_COMPILER_LAUNCHER) {
    configure.push(
      `-DCMAKE_C_COMPILER_LAUNCHER=${env.NT_COMPILER_LAUNCHER}`,
      `-DCMAKE_CXX_COMPILER_LAUNCHER=${env.NT_COMPILER_LAUNCHER}`,
      `-DCMAKE_OBJCXX_COMPILER_LAUNCHER=${env.NT_COMPILER_LAUNCHER}`
    );
  }
  if (platform === "linux" && hasLld) {
    configure.push(
      "-DCMAKE_EXE_LINKER_FLAGS=-fuse-ld=lld",
      "-DCMAKE_SHARED_LINKER_FLAGS=-fuse-ld=lld"
    );
  }
  if (platform === "win32") {
    if (lldLinkPath) { configure.push(`-DCMAKE_LINKER=${lldLinkPath}`); }
    configure.push(
      "-DCMAKE_POLICY_DEFAULT_CMP0141=NEW",
      "-DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT=Embedded"
    );
  }
  if (platform === "darwin") {
    configure.push(`-DCMAKE_OSX_DEPLOYMENT_TARGET=${spec.osxDeploymentTarget ?? DAEMON_SERVICE.macosMinOs}`);
    if (arch) {
      const osxArch = arch === "x64" ? "x86_64" : arch;
      configure.push(`-DCMAKE_OSX_ARCHITECTURES=${osxArch}`);
    }
  }
  if (env.CMAKE_TOOLCHAIN_FILE && env.VCPKG_DEFAULT_TRIPLET) {
    configure.push(`-DVCPKG_TARGET_TRIPLET=${env.VCPKG_DEFAULT_TRIPLET}`);
  }
  if (env.QT_PREFIX && targetId === "document-service") {
    const delimiter = platform === "win32" ? ";" : ":";
    const envPrefixes = env.CMAKE_PREFIX_PATH
      ? env.CMAKE_PREFIX_PATH.split(delimiter).filter(Boolean)
      : [];
    const prefixes = [env.QT_PREFIX, ...envPrefixes].join(";");
    configure.push(`-DCMAKE_PREFIX_PATH=${prefixes}`);
  }
  if (env.WASMTIME_ROOT && targetId === "graph-runner") {
    configure.push(`-DWASMTIME_ROOT=${env.WASMTIME_ROOT}`);
  }

  const build = ["--build", buildDir, "--config", "Release", "--target", spec.target, "--parallel"];
  if (env.CMAKE_BUILD_PARALLEL_LEVEL) { build.push(env.CMAKE_BUILD_PARALLEL_LEVEL); }
  return { configure, build };
}

/** Strip local/debug symbols from staged non-Windows binaries before bundling. */
export function stripStagedBinaries(stageDir, filenames, platform = process.platform) {
  if (platform === "win32") { return; }
  const args = platform === "darwin" ? ["-x"] : ["--strip-unneeded"];
  for (const name of filenames) {
    const file = path.join(stageDir, name);
    if (!fs.existsSync(file)) { continue; }
    const res = spawnSync("strip", [...args, file], { encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`strip failed for ${file}: ${(res.stderr || res.stdout || "").trim()}`);
    }
  }
}

/**
 * Reject GPL/nonfree FFmpeg libraries (and libx264/libx265/libopenh264) in
 * staged bundles so published npm artifacts stay strictly LGPL-compliant.
 */
export function assertLgplFfmpegBundle(stageDir) {
  const libDirs = [path.join(stageDir, "lib"), stageDir].filter(dir => fs.existsSync(dir));
  const disallowedFiles = [];
  const disallowedConfig = [];
  for (const dir of libDirs) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) { continue; }
      const lower = entry.name.toLowerCase();
      if (/^(lib)?(x264|x265|openh264)([-.\d]|$)/.test(lower)) {
        disallowedFiles.push(entry.name);
        continue;
      }
      if (/^(lib)?(avcodec|avformat|avutil|avfilter|swscale|swresample)([-.\d]|$)/.test(lower)) {
        const bytes = fs.readFileSync(path.join(dir, entry.name));
        if (bytes.includes("--enable-gpl") || bytes.includes("--enable-nonfree") || bytes.includes("--enable-libopenh264")) {
          disallowedConfig.push(entry.name);
        }
      }
    }
  }
  if (disallowedFiles.length > 0 || disallowedConfig.length > 0) {
    const details = [
      disallowedFiles.length ? `Disallowed codec libraries bundled: ${disallowedFiles.join(", ")}` : "",
      disallowedConfig.length ? `FFmpeg libraries configured with --enable-gpl, --enable-nonfree, or --enable-libopenh264: ${disallowedConfig.join(", ")}` : ""
    ].filter(Boolean).join("; ");
    throw new Error(
      `LGPL compliance check failed for ${stageDir}: ${details}. Build FFmpeg with native/timeline/scripts/build-ffmpeg-lgpl.sh.`
    );
  }
}

function buildOrLocateTarget({ targetId, prebuiltDir, repoRoot, platform, arch, env, runner }) {
  const spec = TARGET_SPECS[targetId];
  const exe = platform === "win32" ? `${spec.exeBase}.exe` : spec.exeBase;
  const buildDir = path.join(repoRoot, spec.buildDir);
  if (prebuiltDir) {
    const found = [path.join(prebuiltDir, exe), ...spec.locate(prebuiltDir, exe)].find(c => fs.existsSync(c));
    if (found) { return { exe, binarySource: found, buildDir: prebuiltDir, built: false }; }
  }
  const { configure, build } = buildTargetCmakeArgs({
    targetId,
    sourceDir: path.join(repoRoot, spec.sourceDir),
    buildDir,
    platform,
    arch,
    env,
    hasCache: fs.existsSync(path.join(buildDir, "CMakeCache.txt")),
    hasNinja: detectTool("ninja"),
    hasLld: platform === "linux" && detectTool("ld.lld"),
    lldLinkPath: detectLldLink(platform)
  });
  runner("cmake", configure, { env, cwd: repoRoot });
  runner("cmake", build, { env, cwd: repoRoot });
  const found = spec.locate(buildDir, exe).find(c => fs.existsSync(c));
  if (!found) {
    throw new Error(`Built ${exe} not found under ${buildDir}`);
  }
  return { exe, binarySource: found, buildDir, built: true };
}

/** Build the single platform-independent `modules/guest.js` bundle inside `@nodetool-ai/native-runtime`. */
export function buildSharedGuestBundle({
  repoRoot = ROOT,
  outFile = path.join(ROOT, "packages/native-runtime/modules/guest.js"),
  env = process.env,
  runner = runCommand
} = {}) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  runner(process.execPath, [path.join(repoRoot, "native/graph-runner/guest/build.mjs"), outFile], { env, cwd: repoRoot });
  const metafilePath = `${outFile}.meta.json`;
  const noticesPath = path.join(path.dirname(outFile), NOTICES_FILE);
  writeGuestNotices({
    metafilePath,
    assetsDir: bundleAssetsDir(outFile),
    outFile: noticesPath,
    repoRoot
  });
  fs.rmSync(metafilePath, { force: true });
  return outFile;
}

/**
 * Resolve the macOS minimum-version ceiling enforced during staging
 * verification (`OPUS-7`): prefers trimmed `NT_MACOS_MAX_MINOS`, then falls
 * back to the service catalog's `macosMinOs` default, or `null` if neither is set.
 */
export function resolveMacosMaxMinOs(service, env = process.env) {
  const fromEnv = typeof env?.NT_MACOS_MAX_MINOS === "string" ? env.NT_MACOS_MAX_MINOS.trim() : "";
  if (fromEnv) {
    return fromEnv;
  }
  const fromService = typeof service?.macosMinOs === "string" ? service.macosMinOs.trim() : "";
  return fromService || null;
}

function normalizeTargetArch(arch) {
  if (!arch) { return process.arch; }
  if (arch === "x86_64" || arch === "x64") { return "x64"; }
  if (arch === "aarch64" || arch === "arm64") { return "arm64"; }
  return arch;
}

function stageMarkerMetadataForFamily(service, { repoRoot, target, version }) {
  const base = resolveStageMarkerMetadata(service.id, {
    repoRoot,
    version,
    noticesFile: NOTICES_FILE
  });
  return { ...base, target };
}

export function buildAndStageNativeService({
  service: serviceOrId,
  stageDir,
  prebuiltDir,
  repoRoot = ROOT,
  platform = process.platform,
  arch = null,
  version = null,
  bundleLibs = true,
  strip = true,
  verify = false,
  skipSmoke = false,
  allowLocalGplFfmpeg = false,
  env = process.env,
  runner = runCommand
}) {
  const service = typeof serviceOrId === "string" ? nativeServiceById(serviceOrId) : serviceOrId;
  const familyBuildDirs = (DEFAULT_FAMILY_BUILD_DIRS[service.id] ?? []).map(rel => path.join(repoRoot, rel));
  validateStageDir({ stageDir, repoRoot, prebuiltDir, buildDirs: familyBuildDirs });
  const target = `${platform}-${normalizeTargetArch(arch)}`;
  const markerMetadata = stageMarkerMetadataForFamily(service, { repoRoot, target, version });
  const allExecutables = executablesForTarget(service, target);
  const linuxCeilings = LINUX_SYMBOL_CEILINGS[service.id];
  const maxGlibc = env.NT_LINUX_MAX_GLIBC ?? linuxCeilings?.maxGlibc ?? null;
  const maxGlibcxx = env.NT_LINUX_MAX_GLIBCXX ?? linuxCeilings?.maxGlibcxx ?? null;
  const maxMinOs = resolveMacosMaxMinOs(service, env);
  const resolvedStageDir = path.resolve(stageDir);

  if (service.id === "daemon") {
    fs.mkdirSync(path.dirname(resolvedStageDir), { recursive: true });
    const tmpStage = fs.mkdtempSync(path.join(path.dirname(resolvedStageDir), `.${path.basename(resolvedStageDir)}.tmp-`));
    try {
      // 1. Build and stage nodetool-daemon, nodetool-scheduler, nodetool-migrate + modules.
      // Defer runtime library bundling until after stripStagedBinaries so patchelf/codesign
      // runs once on stripped binaries rather than before strip.
      // buildAndStageDaemon invokes runner(cmd, args, env), so adapt it to { env, cwd }.
      const daemonRes = buildAndStageDaemon({
        prebuiltDir,
        buildDir: path.join(repoRoot, DEFAULT_BUILD_DIRS.daemon),
        stageDir: tmpStage,
        repoRoot,
        platform,
        arch,
        bundleLibs: false,
        verify: false,
        skipSmoke: true,
        env,
        runner: (cmd, args, cmdEnv) => runner(cmd, args, { env: cmdEnv ?? env, cwd: repoRoot })
      });
      // 2. Build and copy companion lightweight binaries into the same bundle.
      const companionIds = ["realtime", "mcp-relay"];
      const companionResults = companionIds.map(targetId =>
        buildOrLocateTarget({ targetId, prebuiltDir, repoRoot, platform, arch, env, runner })
      );
      const extraSearchDirs = [];
      for (const res of companionResults) {
        const dst = path.join(tmpStage, res.exe);
        fs.copyFileSync(res.binarySource, dst);
        if (platform !== "win32") { fs.chmodSync(dst, 0o755); }
        extraSearchDirs.push(path.dirname(res.binarySource));
      }
      if (strip) {
        stripStagedBinaries(tmpStage, allExecutables, platform);
      }
      let bundledLibs = daemonRes.bundledLibs ?? [];
      if (bundleLibs) {
        if (platform === "darwin") {
          bundledLibs = bundleMacRuntimeLibs({ stageDir: tmpStage, sourceDir: daemonRes.sourceDir, stagedBinaries: allExecutables, env, libSearchDirs: extraSearchDirs });
        } else if (platform === "linux") {
          bundledLibs = bundleLinuxRuntimeLibs({ stageDir: tmpStage, sourceDir: daemonRes.sourceDir, stagedBinaries: allExecutables, env, libSearchDirs: extraSearchDirs });
        } else if (platform === "win32") {
          bundledLibs = bundleWindowsRuntimeLibs({ stageDir: tmpStage, sourceDir: daemonRes.sourceDir, stagedBinaries: allExecutables, env, libSearchDirs: extraSearchDirs });
        }
      }
      writeStageMarker(tmpStage, markerMetadata);
      if (verify) {
        verifyStagedExecutables({
          stageDir: tmpStage,
          executables: allExecutables,
          platform,
          env,
          expectedArch: arch,
          maxMinOs,
          maxGlibc,
          maxGlibcxx
        });
        if (!skipSmoke) {
          const smokeEnv = cleanSmokeEnv(platform, env);
          // Verify daemon, scheduler, migrate, and companion binaries in clean environment.
          for (const coreExe of allExecutables.slice(0, 3)) {
            const corePath = path.join(tmpStage, coreExe);
            const check = spawnSync(corePath, [], { encoding: "utf8", env: smokeEnv });
            assertCleanSpawn(corePath, check);
            const combined = `${check.stdout ?? ""}\n${check.stderr ?? ""}`;
            if (!combined.includes("usage: nodetool-")) {
              throw new Error(`Clean-env smoke for ${corePath} exited ${check.status} without usage banner:\n${combined.trim()}`);
            }
          }
          for (let i = 0; i < companionIds.length; i++) {
            TARGET_SPECS[companionIds[i]].smokeCheck(path.join(tmpStage, companionResults[i].exe), smokeEnv);
          }
        }
      }
      swapStagedDirectory(tmpStage, resolvedStageDir);
      return {
        service: service.id,
        stageDir: resolvedStageDir,
        executables: allExecutables,
        staged: [...new Set([...daemonRes.staged, ...companionResults.map(r => r.exe), ...bundledLibs])],
        bundledLibs
      };
    } catch (error) {
      fs.rmSync(tmpStage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      throw error;
    }
  }

  // `native-runtime`: build both `nodetool-graph-runner` and `timeline-document-service`
  // into a fresh sibling temp directory so they share one relocated `lib/` directory,
  // verify everything before touching an existing `stageDir`, then swap atomically.
  const subTargets = ["graph-runner", "document-service"];
  const builtTargets = subTargets.map(targetId =>
    buildOrLocateTarget({ targetId, prebuiltDir, repoRoot, platform, arch, env, runner })
  );

  fs.mkdirSync(path.dirname(resolvedStageDir), { recursive: true });
  const tmpStage = fs.mkdtempSync(path.join(path.dirname(resolvedStageDir), `.${path.basename(resolvedStageDir)}.tmp-`));
  let bundledLibs = [];
  try {
    const libSearchDirs = [];
    for (const res of builtTargets) {
      const dst = path.join(tmpStage, res.exe);
      fs.copyFileSync(res.binarySource, dst);
      if (platform !== "win32") { fs.chmodSync(dst, 0o755); }
      libSearchDirs.push(path.dirname(res.binarySource));
    }
    if (strip) {
      stripStagedBinaries(tmpStage, allExecutables, platform);
    }
    if (env.QT_PREFIX) {
      libSearchDirs.push(path.join(env.QT_PREFIX, "lib"), path.join(env.QT_PREFIX, "bin"));
    }
    if (env.WASMTIME_ROOT) {
      libSearchDirs.push(path.join(env.WASMTIME_ROOT, "lib"), path.join(env.WASMTIME_ROOT, "bin"));
    }
    if (env.FFMPEG_LGPL_BIN) {
      libSearchDirs.push(env.FFMPEG_LGPL_BIN);
    }
    if (env.FFMPEG_LGPL_PREFIX) {
      libSearchDirs.push(path.join(env.FFMPEG_LGPL_PREFIX, "lib"), path.join(env.FFMPEG_LGPL_PREFIX, "bin"));
    }
    if (env.DEPS_PREFIX) {
      libSearchDirs.push(
        path.join(env.DEPS_PREFIX, "lib"),
        path.join(env.DEPS_PREFIX, "lib64"),
        path.join(env.DEPS_PREFIX, "bin")
      );
    }

    if (bundleLibs) {
      if (platform === "darwin") {
        bundledLibs = bundleMacRuntimeLibs({ stageDir: tmpStage, sourceDir: libSearchDirs[0], stagedBinaries: allExecutables, env, libSearchDirs });
      } else if (platform === "linux") {
        bundledLibs = bundleLinuxRuntimeLibs({ stageDir: tmpStage, sourceDir: libSearchDirs[0], stagedBinaries: allExecutables, env, libSearchDirs });
      } else if (platform === "win32") {
        bundledLibs = bundleWindowsRuntimeLibs({ stageDir: tmpStage, sourceDir: libSearchDirs[0], stagedBinaries: allExecutables, env, libSearchDirs });
      }
    }

    if (!allowLocalGplFfmpeg) {
      assertLgplFfmpegBundle(tmpStage);
    }

    writeStageMarker(tmpStage, markerMetadata);

    if (verify) {
      verifyStagedExecutables({
        stageDir: tmpStage,
        executables: allExecutables,
        platform,
        env,
        expectedArch: arch,
        maxMinOs,
        maxGlibc,
        maxGlibcxx
      });
      if (!skipSmoke) {
        const smokeEnv = cleanSmokeEnv(platform, env);
        for (let i = 0; i < subTargets.length; i++) {
          TARGET_SPECS[subTargets[i]].smokeCheck(path.join(tmpStage, builtTargets[i].exe), smokeEnv);
        }
      }
    }

    swapStagedDirectory(tmpStage, resolvedStageDir);
  } catch (error) {
    fs.rmSync(tmpStage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    throw error;
  }

  return {
    service: service.id,
    stageDir: resolvedStageDir,
    executables: allExecutables,
    staged: [...allExecutables, ...bundledLibs],
    bundledLibs
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      service: { type: "string" },
      out: { type: "string" },
      arch: { type: "string" },
      prebuilt: { type: "string" },
      verify: { type: "boolean", default: false },
      "skip-smoke": { type: "boolean", default: false },
      "no-bundle-libs": { type: "boolean", default: false },
      "no-strip": { type: "boolean", default: false },
      "allow-local-gpl-ffmpeg": { type: "boolean", default: false },
      "build-guest": { type: "boolean", default: false }
    }
  });
  if (values["build-guest"]) {
    const outFile = values.out ? path.resolve(values.out) : undefined;
    const written = buildSharedGuestBundle({ outFile });
    console.log(`Built shared guest bundle: ${written}`);
  } else {
    if (!values.service || !values.out) {
      throw new Error("--service and --out are required (or pass --build-guest)");
    }
    const result = buildAndStageNativeService({
      service: values.service,
      stageDir: path.resolve(values.out),
      arch: values.arch ?? null,
      prebuiltDir: values.prebuilt ? path.resolve(values.prebuilt) : undefined,
      bundleLibs: !values["no-bundle-libs"],
      strip: !values["no-strip"],
      verify: values.verify,
      skipSmoke: values["skip-smoke"],
      allowLocalGplFfmpeg: values["allow-local-gpl-ffmpeg"]
    });
    console.log(
      `Staged ${values.service} into ${result.stageDir} (${result.staged.length} files, ${result.bundledLibs.length} bundled runtime libs)`
    );
  }
}
