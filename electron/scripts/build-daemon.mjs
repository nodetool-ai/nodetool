#!/usr/bin/env node
/**
 * Build `nodetool-daemon` (along with `nodetool-scheduler`, `nodetool-migrate`,
 * `modules/descriptors.json`, and `modules/migrate.bin`) with CMake and stage
 * the bundle into `electron/daemon/` for `electron-builder` (T12 / W2-4).
 *
 * If `NODETOOL_DAEMON_BUILD_DIR` (or `--prebuilt <dir>`) already points to a
 * valid built daemon directory, skips CMake compilation and stages directly
 * from that directory.
 *
 * Usage:
 *   node scripts/build-daemon.mjs [--prebuilt <dir>] [--build-dir <dir>] [--out <dir>]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDaemonSourceDir, stageDaemon } from "./stage-daemon.mjs";

const ELECTRON_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = path.dirname(ELECTRON_DIR);
const DEFAULT_SOURCE_DIR = path.join(REPO_ROOT, "native", "daemon");
const DEFAULT_BUILD_DIR = path.join(DEFAULT_SOURCE_DIR, "build-release");
const DEFAULT_STAGE_DIR = path.join(ELECTRON_DIR, "daemon");

/**
 * Compute CMake configure and build argv arrays for `native/daemon`.
 * Pure helper exported for unit testing.
 */
export function buildDaemonCmakeArgs({
  sourceDir = DEFAULT_SOURCE_DIR,
  buildDir = DEFAULT_BUILD_DIR,
  platform = process.platform,
  arch = null,
  env = process.env,
  hasCache = false,
  hasNinja = false,
  hasLld = false,
  lldLinkPath = null,
} = {}) {
  const configure = [
    "-S",
    sourceDir,
    "-B",
    buildDir,
    "-DCMAKE_BUILD_TYPE=Release",
  ];
  if (!hasCache && (env.CMAKE_GENERATOR === "Ninja" || hasNinja)) {
    configure.push("-G", "Ninja");
  }
  if (env.NT_COMPILER_LAUNCHER) {
    configure.push(
      `-DCMAKE_C_COMPILER_LAUNCHER=${env.NT_COMPILER_LAUNCHER}`,
      `-DCMAKE_CXX_COMPILER_LAUNCHER=${env.NT_COMPILER_LAUNCHER}`,
    );
  }
  if (platform === "linux" && hasLld) {
    configure.push(
      "-DCMAKE_EXE_LINKER_FLAGS=-fuse-ld=lld",
      "-DCMAKE_SHARED_LINKER_FLAGS=-fuse-ld=lld",
    );
  }
  if (platform === "win32") {
    if (lldLinkPath) {
      configure.push(`-DCMAKE_LINKER=${lldLinkPath}`);
    }
    configure.push(
      "-DCMAKE_POLICY_DEFAULT_CMP0141=NEW",
      "-DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT=Embedded",
    );
  }
  if (platform === "darwin") {
    configure.push("-DCMAKE_OSX_DEPLOYMENT_TARGET=11.0");
    if (arch) {
      const osxArch = arch === "x64" ? "x86_64" : arch;
      configure.push(`-DCMAKE_OSX_ARCHITECTURES=${osxArch}`);
    }
  }
  if (env.CMAKE_TOOLCHAIN_FILE && env.VCPKG_DEFAULT_TRIPLET) {
    configure.push(`-DVCPKG_TARGET_TRIPLET=${env.VCPKG_DEFAULT_TRIPLET}`);
  }

  const build = [
    "--build",
    buildDir,
    "--config",
    "Release",
    "--target",
    "nodetool-daemon",
    "--parallel",
  ];

  return { configure, build };
}

function runCommand(command, args, env = process.env) {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} exited with ${result.status}`);
  }
}

function detectTool(command, args = ["--version"]) {
  return spawnSync(command, args, { stdio: "ignore" }).status === 0;
}

function detectLldLink(platform) {
  if (platform !== "win32") return null;
  for (const name of ["lld-link.exe", "lld-link"]) {
    const check = spawnSync("where", [name], { encoding: "utf8" });
    if (check.status === 0 && check.stdout.trim()) {
      return check.stdout.trim().split(/\r?\n/)[0].replaceAll("\\", "/");
    }
  }
  return null;
}

/**
 * Build `nodetool-daemon` (unless `prebuiltDir` / `NODETOOL_DAEMON_BUILD_DIR`
 * already contains the built daemon bundle) and stage it into `stageDir`.
 */
export function buildAndStageDaemon({
  prebuiltDir,
  sourceDir = DEFAULT_SOURCE_DIR,
  buildDir = DEFAULT_BUILD_DIR,
  stageDir = DEFAULT_STAGE_DIR,
  repoRoot = REPO_ROOT,
  platform = process.platform,
  arch = null,
  bundleLibs = true,
  verify = false,
  skipSmoke = false,
  realtimeSourceDir,
  stageRealtime = false,
  requireRealtime = false,
  graphRunnerSourceDir,
  graphRunnerStageDir,
  stageGraphRunner = false,
  requireGraphRunner = false,
  env = process.env,
  runner = runCommand,
} = {}) {
  const stageOptions = {
    stageDir,
    repoRoot,
    env,
    platform,
    bundleLibs,
    verify,
    skipSmoke,
    expectedArch: arch,
    realtimeSourceDir,
    stageRealtime,
    requireRealtime,
    graphRunnerSourceDir,
    graphRunnerStageDir,
    stageGraphRunner,
    requireGraphRunner,
  };
  const existingSource =
    prebuiltDir || env.NODETOOL_DAEMON_BUILD_DIR?.trim()
      ? resolveDaemonSourceDir({
          sourceDir: prebuiltDir || env.NODETOOL_DAEMON_BUILD_DIR?.trim(),
          repoRoot,
          env,
          platform,
        })
      : null;

  if (existingSource) {
    return {
      built: false,
      ...stageDaemon({
        sourceDir: existingSource,
        ...stageOptions,
      }),
    };
  }

  const { configure, build } = buildDaemonCmakeArgs({
    sourceDir,
    buildDir,
    platform,
    arch,
    env,
    hasCache: fs.existsSync(path.join(buildDir, "CMakeCache.txt")),
    hasNinja: detectTool("ninja"),
    hasLld: platform === "linux" && detectTool("ld.lld"),
    lldLinkPath: detectLldLink(platform),
  });

  runner("cmake", configure, env);
  runner("cmake", build, env);

  return {
    built: true,
    ...stageDaemon({
      sourceDir: path.join(buildDir, "server"),
      ...stageOptions,
    }),
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--prebuilt" && i + 1 < argv.length) {
      opts.prebuiltDir = argv[++i];
    } else if (arg === "--build-dir" && i + 1 < argv.length) {
      opts.buildDir = argv[++i];
    } else if (arg === "--out" && i + 1 < argv.length) {
      opts.stageDir = argv[++i];
    } else if (arg === "--arch" && i + 1 < argv.length) {
      opts.arch = argv[++i];
    } else if (arg === "--realtime-source" && i + 1 < argv.length) {
      opts.realtimeSourceDir = argv[++i];
    } else if (arg === "--require-realtime") {
      opts.requireRealtime = true;
    } else if (arg === "--graph-runner-source" && i + 1 < argv.length) {
      opts.graphRunnerSourceDir = argv[++i];
    } else if (arg === "--graph-runner-out" && i + 1 < argv.length) {
      opts.graphRunnerStageDir = argv[++i];
    } else if (arg === "--stage-graph-runner") {
      opts.stageGraphRunner = true;
    } else if (arg === "--require-graph-runner") {
      opts.requireGraphRunner = true;
    } else if (arg === "--verify") {
      opts.verify = true;
    } else if (arg === "--skip-smoke") {
      opts.skipSmoke = true;
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = buildAndStageDaemon({ stageRealtime: true, ...parseArgs(process.argv.slice(2)) });
  console.log(
    `${result.built ? "Built and staged" : "Staged prebuilt"} nodetool-daemon from ${result.sourceDir} -> ${result.stageDir} (${result.staged.length} files, ${result.bundledLibs.length} bundled runtime libs)`
  );
  if (result.graphRunner) {
    console.log(
      `Staged nodetool-graph-runner from ${result.graphRunner.sourceDir} -> ${result.graphRunner.stageDir} (${result.graphRunner.staged.length} files, ${result.graphRunner.bundledLibs.length} bundled runtime libs)`
    );
  }
}
