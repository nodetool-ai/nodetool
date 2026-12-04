#!/usr/bin/env node
/**
 * Unified native C/C++ code health for native/*: LLVM source-based test
 * coverage (`llvm-cov` LCOV), McCabe cyclomatic complexity, CRAP scores
 * (CRAP = CC^2 * (1 - cov)^3 + CC), native-rules markers, and static HTML
 * dashboard generation.
 *
 *   npm run code-health:native
 *   node scripts/code-health-native.mjs [run|coverage|report] [options]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assignShards,
  COMPLEX_CC,
  coverageTotals,
  CRAP_THRESHOLD,
  grade,
  parseShard,
  renderDashboard
} from "./code-health.mjs";
import { crapScore, functionsInCppFiles, parseLcov, percentForSpan } from "./crap-score.mjs";
import {
  countNativeRuleMarkers,
  functionsInCppSource,
  isNativeSourceFile,
  listNativePackages,
  nativePackageSourceFiles,
  nonBlankCppLines
} from "./native-complexity.mjs";
import { projectConfig, readCache } from "./test-affected-native.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_WORK_DIR = join(repoRoot, ".code-health", "native");
const HISTORY_LIMIT = 180;
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;
const QT_MAC_PREFIX = "/opt/homebrew/opt/qt";
const ICU_MAC_PREFIX = "/opt/homebrew/opt/icu4c";
const NLOHMANN_CACHE_DIR = join("native", "graph-runner", "build", "_deps", "nlohmann_json-src");
const SCRIPT_RUNNERS = new Set(["node", "python", "python3", "sh", "bash", "zsh", "pwsh", "powershell", "cmd"]);

export const HELP = `Usage: node scripts/code-health-native.mjs [run|coverage|report] [options]

Measure test coverage, cyclomatic complexity, CRAP scores, and native-rules
debt across native/* packages and write a terminal + HTML report.

Commands:
  run        Run instrumented LLVM coverage (unless --no-coverage) and report. (default)
  coverage   Build instrumented test targets, run CTest, and write per-package LCOV.
  report     Compute complexity, merge LCOV, and write dashboard + summary files.

Options:
  --packages a,b         Comma-separated native package names (default: all native/*).
  --shard i/n            Run coverage shard i of n weighted by source file count.
  --work-dir <dir>       Scratch directory for builds/profraw/coverage (default: .code-health/native).
  --out <dir>            Report output directory (default: <work-dir>/site).
  --history <file>       Previous history.json file for trend sparklines.
  --pages-url <url>      Published dashboard URL shown in summary.md.
  --lcov <file>          Additional LCOV file to merge (repeatable).
  --no-coverage          Skip building/running tests; score complexity using existing LCOV.
  --complexity <mode>    parser (default, fast C++20 McCabe) or clang-tidy.
  --jobs <n>             Parallel build jobs per native package (default: 2).
  --timeout-ms <ms>      Per-package build/test timeout in ms (default: 1200000).
  --threshold <number>   Exit 2 when the worst scored CRAP exceeds this value.
  --json                 Print report JSON to stdout instead of the text summary table.
  -h, --help             Show this help and exit.
`;

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function round1(value) {
  return value === null || value === undefined ? null : Math.round(value * 10) / 10;
}

function toPosix(path) {
  return path.split(sep).join("/");
}

/**
 * Weighted health score, 0-100:
 *   40% line coverage (0 if untested)
 *   30% share of functions at or below CC 10
 *   30% share of functions at or below CRAP 30 (using 0% coverage when unmeasured)
 */
export function nativeHealthScore({ lineCoverage, simpleShare, lowCrapShare }) {
  const coverage = lineCoverage ?? 0;
  return Math.round(0.4 * coverage + 0.3 * simpleShare + 0.3 * lowCrapShare);
}

/** Merge two `parseLcov` maps, keeping the max hit count per line and branch. */
export function mergeLcovRecords(into, from) {
  for (const [file, record] of from) {
    const existing = into.get(file);
    if (!existing) {
      const lines = new Map(record.lines);
      const branches = new Map();
      for (const [lineNo, branchMap] of record.branches) {
        branches.set(lineNo, new Map(branchMap));
      }
      into.set(file, { lines, branches });
      continue;
    }
    for (const [lineNo, hit] of record.lines) {
      existing.lines.set(lineNo, Math.max(hit, existing.lines.get(lineNo) ?? 0));
    }
    for (const [lineNo, branchMap] of record.branches) {
      const target = existing.branches.get(lineNo) ?? new Map();
      for (const [key, hit] of branchMap) {
        target.set(key, Math.max(hit, target.get(key) ?? 0));
      }
      existing.branches.set(lineNo, target);
    }
  }
  return into;
}

/**
 * Rewrite `SF:` records to repo-relative POSIX paths and keep only records
 * whose source path satisfies `isNativeSourceFile`.
 */
export function relativizeAndFilterNativeLcov(text, root = repoRoot) {
  const keptBlocks = [];
  let currentBlock = null;
  let keepCurrent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.startsWith("SF:")) {
      const rawPath = rawLine.slice(3).trim();
      const absPath = isAbsolute(rawPath) ? rawPath : resolve(root, rawPath);
      const relPath = toPosix(relative(root, absPath));
      keepCurrent = isNativeSourceFile(relPath);
      currentBlock = keepCurrent ? [`SF:${relPath}`] : null;
      continue;
    }
    if (!currentBlock) {
      continue;
    }
    currentBlock.push(rawLine);
    if (rawLine.trim() === "end_of_record") {
      if (keepCurrent) {
        keptBlocks.push(currentBlock.join("\n"));
      }
      currentBlock = null;
      keepCurrent = false;
    }
  }

  return keptBlocks.length > 0 ? `${keptBlocks.join("\n")}\n` : "";
}

function readCompilerIdFromBuild(buildDir) {
  const cmakeFilesDir = join(buildDir, "CMakeFiles");
  if (!existsSync(cmakeFilesDir)) return null;
  for (const entry of readdirSync(cmakeFilesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const compilerFile = join(cmakeFilesDir, entry.name, "CMakeCXXCompiler.cmake");
    if (!existsSync(compilerFile)) continue;
    const match = /set\(CMAKE_CXX_COMPILER_ID\s+"([^"]+)"\)/.exec(readFileSync(compilerFile, "utf8"));
    if (match) return match[1];
  }
  return null;
}

/**
 * Resolve matching `llvm-profdata` and `llvm-cov` binaries so the profraw
 * version matches the instrumented compiler (`AppleClang` vs Homebrew/Linux LLVM).
 */
export function resolveLlvmTools(cache = {}, env = process.env, platform = process.platform, buildDir = null) {
  const compilerId = cache?.CMAKE_CXX_COMPILER_ID || (buildDir ? readCompilerIdFromBuild(buildDir) : null) || "";
  const compilerPath = cache?.CMAKE_CXX_COMPILER || env.CXX || "";

  if (compilerId === "AppleClang" || (platform === "darwin" && /^\/usr\/bin\/(?:c\+\+|clang\+\+)$/.test(compilerPath))) {
    return {
      profdata: { command: "xcrun", argsPrefix: ["llvm-profdata"] },
      cov: { command: "xcrun", argsPrefix: ["llvm-cov"] }
    };
  }

  if (compilerPath && (compilerPath.includes("/") || compilerPath.includes("\\"))) {
    const dir = dirname(compilerPath);
    const profCandidate = join(dir, platform === "win32" ? "llvm-profdata.exe" : "llvm-profdata");
    const covCandidate = join(dir, platform === "win32" ? "llvm-cov.exe" : "llvm-cov");
    if (existsSync(profCandidate) && existsSync(covCandidate)) {
      return {
        profdata: { command: profCandidate, argsPrefix: [] },
        cov: { command: covCandidate, argsPrefix: [] }
      };
    }
  }

  const verMatch = /clang\+\+-(\d+)$/.exec(basename(compilerPath));
  if (verMatch) {
    const suffix = verMatch[1];
    return {
      profdata: { command: `llvm-profdata-${suffix}`, argsPrefix: [] },
      cov: { command: `llvm-cov-${suffix}`, argsPrefix: [] }
    };
  }

  return {
    profdata: { command: env.LLVM_PROFDATA || "llvm-profdata", argsPrefix: [] },
    cov: { command: env.LLVM_COV || "llvm-cov", argsPrefix: [] }
  };
}

function isCommandOnPath(cmd) {
  const res = spawnSync(cmd, ["--version"], { stdio: "ignore" });
  return !res.error && res.status === 0;
}

/** Construct CMake configure arguments for an isolated LLVM coverage build. */
export function buildNativeConfigureArgs(
  name,
  buildDir,
  root = repoRoot,
  env = process.env,
  platform = process.platform,
  { hasNinja = isCommandOnPath("ninja") } = {}
) {
  const srcDir = join(root, "native", name);
  const args = ["-S", srcDir, "-B", buildDir];
  if (hasNinja) {
    args.push("-G", "Ninja");
  }
  const profFlags = "-fprofile-instr-generate -fcoverage-mapping";
  args.push(
    "-DCMAKE_BUILD_TYPE=Debug",
    "-DBUILD_TESTING=ON",
    "-DCMAKE_EXPORT_COMPILE_COMMANDS=ON",
    `-DCMAKE_C_FLAGS=${profFlags}`,
    `-DCMAKE_CXX_FLAGS=${profFlags}`,
    "-DCMAKE_EXE_LINKER_FLAGS=-fprofile-instr-generate",
    "-DCMAKE_SHARED_LINKER_FLAGS=-fprofile-instr-generate"
  );

  if (platform === "darwin") {
    const prefixes = [];
    if (env.CMAKE_PREFIX_PATH) prefixes.push(env.CMAKE_PREFIX_PATH);
    if (existsSync(QT_MAC_PREFIX) && !prefixes.some((p) => p.includes(QT_MAC_PREFIX))) prefixes.push(QT_MAC_PREFIX);
    if (existsSync(ICU_MAC_PREFIX) && !prefixes.some((p) => p.includes(ICU_MAC_PREFIX))) prefixes.push(ICU_MAC_PREFIX);
    if (prefixes.length > 0) {
      args.push(`-DCMAKE_PREFIX_PATH=${prefixes.join(";")}`);
    }
    if (!env.ICU_ROOT && existsSync(ICU_MAC_PREFIX)) {
      args.push(`-DICU_ROOT=${ICU_MAC_PREFIX}`, `-DICU_INCLUDE_DIR=${join(ICU_MAC_PREFIX, "include")}`);
    }
  }

  const cachedNlohmann = join(root, NLOHMANN_CACHE_DIR);
  if (existsSync(cachedNlohmann)) {
    args.push(`-DFETCHCONTENT_SOURCE_DIR_NLOHMANN_JSON=${cachedNlohmann}`);
  }
  if (name === "account" && (env.CMAKE_PREFIX_PATH || existsSync(QT_MAC_PREFIX))) {
    args.push("-DNODETOOL_ACCOUNT_QT=ON");
  }

  for (const extra of projectConfig(name).configureArgs) {
    if (!extra.startsWith("-DCMAKE_BUILD_TYPE=")) {
      args.push(extra);
    }
  }

  return args;
}

function isScriptRunnerCommand(cmd) {
  const base = basename(cmd).toLowerCase().replace(/\.exe$/, "");
  return SCRIPT_RUNNERS.has(base);
}

function splitCmakeArgs(raw) {
  const args = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i += 1;
    if (i >= raw.length) break;
    if (raw[i] === '"') {
      i += 1;
      let val = "";
      while (i < raw.length && raw[i] !== '"') {
        if (raw[i] === "\\" && i + 1 < raw.length) {
          val += raw[i + 1];
          i += 2;
        } else {
          val += raw[i];
          i += 1;
        }
      }
      if (raw[i] === '"') i += 1;
      args.push(val);
      continue;
    }
    const bracket = /^\[(=*)\[/.exec(raw.slice(i));
    if (bracket) {
      const close = `]${bracket[1]}]`;
      const start = i + bracket[0].length;
      const end = raw.indexOf(close, start);
      if (end >= 0) {
        args.push(raw.slice(start, end));
        i = end + close.length;
        continue;
      }
    }
    let end = i;
    while (end < raw.length && !/\s/.test(raw[end])) end += 1;
    args.push(raw.slice(i, end));
    i = end;
  }
  return args;
}

/** Recursively extract CTest command lists from `CTestTestfile.cmake`. */
export function parseCtestTestfiles(buildDir) {
  const commands = [];
  const visited = new Set();

  const walk = (dir) => {
    const file = join(dir, "CTestTestfile.cmake");
    const canonical = resolve(file);
    if (visited.has(canonical) || !existsSync(canonical)) return;
    visited.add(canonical);
    const text = readFileSync(canonical, "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const addMatch = /^add_test\((.*)\)$/.exec(line);
      if (addMatch) {
        const parts = splitCmakeArgs(addMatch[1]);
        if (parts.length >= 2) {
          commands.push(parts.slice(1));
        }
        continue;
      }
      const subMatch = /^subdirs\((.*)\)$/.exec(line);
      if (subMatch) {
        for (const sub of splitCmakeArgs(subMatch[1])) {
          walk(resolve(dir, sub));
        }
      }
    }
  };

  walk(buildDir);
  return commands;
}

/**
 * Inspect CMake File API `codemodel-v2` reply + `ctest --show-only=json-v1`
 * (falling back to `CTestTestfile.cmake` when pre-build CTest omits `command`)
 * to return only the compiled CTest targets inside `buildDir` (never `.app`
 * bundles or external runners) plus any built shared libraries for `llvm-cov`.
 */
export function selectCtestTargetsFromFileApi(buildDir, ctestJson) {
  const replyDir = join(buildDir, ".cmake", "api", "v1", "reply");
  const absBuild = resolve(buildDir);
  const tests = ctestJson?.tests ?? [];
  const testNames = tests.map((t) => t.name).filter(Boolean);

  if (!existsSync(replyDir)) {
    return { targetNames: [], binaryPaths: [], testNames };
  }

  const indexFile = readdirSync(replyDir)
    .filter((f) => f.startsWith("index-") && f.endsWith(".json"))
    .sort()
    .at(-1);
  if (!indexFile) {
    return { targetNames: [], binaryPaths: [], testNames };
  }

  const index = JSON.parse(readFileSync(join(replyDir, indexFile), "utf8"));
  const codemodelRef = (index.objects ?? []).find((obj) => obj.kind === "codemodel");
  if (!codemodelRef?.jsonFile) {
    return { targetNames: [], binaryPaths: [], testNames };
  }

  const codemodel = JSON.parse(readFileSync(join(replyDir, codemodelRef.jsonFile), "utf8"));
  const config = codemodel.configurations?.[0];
  const exeByArtifact = new Map();
  const sharedLibraries = [];

  for (const ref of config?.targets ?? []) {
    if (!ref.jsonFile) continue;
    const targetPath = join(replyDir, ref.jsonFile);
    if (!existsSync(targetPath)) continue;
    const target = JSON.parse(readFileSync(targetPath, "utf8"));
    const isBundle =
      target.bundle !== undefined ||
      target.isAppBundle === true ||
      /\.app(?:\/|$)/.test(target.nameOnDisk ?? "") ||
      (target.artifacts ?? []).some((a) => /\.app(?:\/|$)/.test(a.path));
    if (isBundle) continue;

    for (const artifact of target.artifacts ?? []) {
      const absArtifact = resolve(absBuild, artifact.path);
      if (!absArtifact.startsWith(`${absBuild}${sep}`) && absArtifact !== absBuild) continue;
      if (target.type === "EXECUTABLE") {
        exeByArtifact.set(absArtifact, target.name);
      } else if (target.type === "SHARED_LIBRARY" || target.type === "MODULE_LIBRARY") {
        sharedLibraries.push({ name: target.name, path: absArtifact });
      }
    }
  }

  const targetNames = new Set();
  const binaryPaths = new Set();
  const commands = [
    ...tests.map((t) => t.command).filter((cmd) => Array.isArray(cmd) && cmd.length > 0),
    ...parseCtestTestfiles(buildDir)
  ];

  for (const cmd of commands) {
    const candidates = isScriptRunnerCommand(cmd[0]) ? cmd.slice(1) : cmd;
    for (const rawArg of candidates) {
      if (!rawArg || rawArg.startsWith("-")) continue;
      const absArg = resolve(absBuild, rawArg);
      const targetName = exeByArtifact.get(absArg);
      if (targetName) {
        targetNames.add(targetName);
        binaryPaths.add(absArg);
      }
    }
  }

  for (const lib of sharedLibraries) {
    if (targetNames.size > 0) {
      targetNames.add(lib.name);
    }
    binaryPaths.add(lib.path);
  }

  return {
    targetNames: [...targetNames].sort(),
    binaryPaths: [...binaryPaths].sort(),
    testNames
  };
}

/** Parse CTest summary lines (`100% tests passed, 0 tests failed out of N`). */
export function parseCtestCounts(output) {
  const match = /(\d+)\s+tests failed out of\s+(\d+)/i.exec(output ?? "");
  if (!match) return { passed: null, failed: null, total: null };
  const failed = Number(match[1]);
  const total = Number(match[2]);
  return { passed: Math.max(0, total - failed), failed, total };
}

function ensurePrepareArtifacts(name, buildDir, root) {
  const cache = readCache(buildDir);
  if (!cache) return;
  for (const item of projectConfig(name).prepare) {
    const outPath = cache[item.cacheVar];
    if (!outPath) continue;
    const scriptPath = join(root, item.script);
    if (!existsSync(scriptPath)) continue;
    const res = spawnSync("node", [scriptPath, resolve(outPath), ...(item.args ?? [])], {
      cwd: root,
      encoding: "utf8",
      timeout: 180_000
    });
    if (res.status !== 0) {
      throw new Error(`prepare step ${item.script} failed: ${res.stderr?.trim() || res.stdout?.trim() || res.status}`);
    }
  }
}

function runNativePackageCoverage(name, options) {
  const pkgDir = join(repoRoot, "native", name);
  const cmakePath = join(pkgDir, "CMakeLists.txt");
  const config = projectConfig(name);

  if (!existsSync(cmakePath)) {
    return { status: "no-tests", durationMs: 0 };
  }
  if (!options.explicitPackages && config.partOf) {
    return { status: "covered-by-parent", parent: config.partOf, durationMs: 0 };
  }

  const buildDir = join(options.workDir, "builds", name);
  const profrawDir = join(options.workDir, "profraw", name);
  const queryDir = join(buildDir, ".cmake", "api", "v1", "query", "client-codehealth");
  const started = Date.now();

  try {
    mkdirSync(queryDir, { recursive: true });
    writeFileSync(join(queryDir, "codemodel-v2"), "");

    const cfgArgs = buildNativeConfigureArgs(name, buildDir, repoRoot, process.env, process.platform);
    const cfg = spawnSync("cmake", cfgArgs, {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: 32 * 1024 * 1024
    });
    if (cfg.error?.code === "ETIMEDOUT") {
      return { status: "timeout", durationMs: Date.now() - started, error: "CMake configure timed out" };
    }
    if (cfg.status !== 0) {
      return {
        status: "error",
        durationMs: Date.now() - started,
        error: `cmake configure failed: ${(cfg.stderr || cfg.stdout || "").trim().slice(-400)}`
      };
    }

    ensurePrepareArtifacts(name, buildDir, repoRoot);

    const ctestProbe = spawnSync("ctest", ["--test-dir", buildDir, "--show-only=json-v1"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 30_000
    });
    if (ctestProbe.status !== 0) {
      return {
        status: "error",
        durationMs: Date.now() - started,
        error: `ctest probe failed: ${(ctestProbe.stderr || "").trim().slice(-300)}`
      };
    }

    const ctestJson = JSON.parse(ctestProbe.stdout || "{}");
    const { targetNames, binaryPaths, testNames } = selectCtestTargetsFromFileApi(buildDir, ctestJson);
    if (targetNames.length === 0 || testNames.length === 0) {
      return { status: "no-tests", durationMs: Date.now() - started };
    }

    const build = spawnSync("cmake", ["--build", buildDir, "--target", ...targetNames, `-j${options.jobs}`], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: 64 * 1024 * 1024
    });
    if (build.error?.code === "ETIMEDOUT") {
      return { status: "timeout", durationMs: Date.now() - started, error: "CMake build timed out" };
    }
    if (build.status !== 0) {
      return {
        status: "error",
        durationMs: Date.now() - started,
        error: `cmake build failed: ${(build.stderr || build.stdout || "").trim().slice(-500)}`
      };
    }

    rmSync(profrawDir, { recursive: true, force: true });
    mkdirSync(profrawDir, { recursive: true });

    const ctestArgs = ["--test-dir", buildDir, "--output-on-failure"];
    if (testNames.includes("account_keychain_tests")) {
      ctestArgs.push("-E", "^account_keychain_tests$");
    }

    const testRun = spawnSync("ctest", ctestArgs, {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        LLVM_PROFILE_FILE: join(profrawDir, "%p-%m.profraw"),
        QT_QPA_PLATFORM: "offscreen",
        QT_QUICK_BACKEND: "software"
      }
    });

    const durationMs = Date.now() - started;
    const ctestOut = `${testRun.stdout ?? ""}\n${testRun.stderr ?? ""}`;
    const counts = parseCtestCounts(ctestOut);
    const status = testRun.error?.code === "ETIMEDOUT" ? "timeout" : testRun.status === 0 ? "pass" : "fail";

    const profrawFiles = readdirSync(profrawDir)
      .filter((f) => f.endsWith(".profraw"))
      .map((f) => join(profrawDir, f));
    const existingBinaries = binaryPaths.filter((p) => existsSync(p));

    if (profrawFiles.length > 0 && existingBinaries.length > 0) {
      const cache = readCache(buildDir) ?? {};
      const tools = resolveLlvmTools(cache, process.env, process.platform, buildDir);
      const profdataFile = join(profrawDir, "merged.profdata");
      const merge = spawnSync(
        tools.profdata.command,
        [...tools.profdata.argsPrefix, "merge", "-sparse", ...profrawFiles, "-o", profdataFile],
        { cwd: repoRoot, encoding: "utf8", timeout: 120_000 }
      );
      if (merge.status === 0 && existsSync(profdataFile)) {
        const covArgs = [
          ...tools.cov.argsPrefix,
          "export",
          "--format=lcov",
          `--instr-profile=${profdataFile}`,
          existingBinaries[0],
          ...existingBinaries.slice(1).flatMap((bin) => ["-object", bin]),
          "--ignore-filename-regex=(^|/)(\\.code-health|_deps|third_party|vendor|tests?|unittests)/"
        ];
        const exported = spawnSync(tools.cov.command, covArgs, {
          cwd: repoRoot,
          encoding: "utf8",
          timeout: 120_000,
          maxBuffer: 256 * 1024 * 1024
        });
        if (exported.status === 0 && exported.stdout) {
          const filtered = relativizeAndFilterNativeLcov(exported.stdout, repoRoot);
          if (filtered) {
            writeFileSync(join(options.workDir, "coverage", `${name}.lcov`), filtered);
          }
        }
      }
    }

    return {
      status,
      durationMs,
      ...counts,
      ...(status === "fail" ? { error: ctestOut.trim().slice(-400) } : {})
    };
  } catch (error) {
    return {
      status: "error",
      durationMs: Date.now() - started,
      error: error.message
    };
  }
}

function selectPackages(options) {
  const all = listNativePackages(repoRoot);
  if (options.packages.length > 0) {
    const unknown = options.packages.filter((p) => !all.includes(p));
    if (unknown.length > 0) {
      throw new Error(`Unknown native package(s): ${unknown.join(", ")}`);
    }
    return options.packages;
  }
  return all;
}

function coverageCommand(options) {
  let names = selectPackages(options);
  const explicitPackages = options.packages.length > 0;
  if (options.shard && !explicitPackages) {
    const weights = names.map((name) => ({ name, weight: nativePackageSourceFiles(name, repoRoot).length }));
    names = assignShards(weights, options.shard.count)[options.shard.index - 1];
  }
  mkdirSync(join(options.workDir, "coverage"), { recursive: true });
  mkdirSync(join(options.workDir, "tests"), { recursive: true });
  mkdirSync(join(options.workDir, "builds"), { recursive: true });
  mkdirSync(join(options.workDir, "profraw"), { recursive: true });

  console.error(`code-health-native: running coverage for ${names.length} native package(s): ${names.join(", ")}`);
  for (const name of names) {
    const outcome = runNativePackageCoverage(name, { ...options, explicitPackages });
    writeFileSync(join(options.workDir, "tests", `${name}.json`), `${JSON.stringify(outcome)}\n`);
    console.error(`code-health-native: ${name} -> ${outcome.status} (${(outcome.durationMs / 1000).toFixed(1)}s)`);
  }
  return 0;
}

function loadMergedCoverage(options) {
  const merged = new Map();
  const covDir = join(options.workDir, "coverage");
  if (existsSync(covDir)) {
    for (const entry of readdirSync(covDir)) {
      if (!entry.endsWith(".lcov")) continue;
      mergeLcovRecords(merged, parseAbsoluteLcov(readFileSync(join(covDir, entry), "utf8"), repoRoot));
    }
  }
  for (const extra of options.lcov) {
    const abs = resolve(repoRoot, extra);
    if (!existsSync(abs)) {
      throw new Error(`LCOV file not found: ${extra}`);
    }
    mergeLcovRecords(merged, parseAbsoluteLcov(readFileSync(abs, "utf8"), repoRoot));
  }
  return merged;
}

function parseAbsoluteLcov(text, root) {
  const out = new Map();
  for (const [sf, record] of parseLcov(text)) {
    out.set(isAbsolute(sf) ? sf : resolve(root, sf), record);
  }
  return out;
}

function readTestOutcome(name, workDir) {
  const path = join(workDir, "tests", `${name}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { status: "not-run", durationMs: 0 };
}

function measureNativePackage(name, records, options) {
  const files = nativePackageSourceFiles(name, repoRoot);
  const tests = readTestOutcome(name, options.workDir);
  const hasCoverage = files.some((file) => records.has(file));

  let sloc = 0;
  const byRule = {};
  const functions = [];

  let tidyEntriesByFile = null;
  if (options.complexity === "clang-tidy") {
    const cppOnly = files.filter((f) => /\.(?:c|cc|cpp|cxx|mm)$/.test(f));
    const parsed = functionsInCppFiles(cppOnly, repoRoot, {});
    tidyEntriesByFile = new Map();
    for (const fn of parsed) {
      const list = tidyEntriesByFile.get(fn.absFile) ?? [];
      list.push(fn);
      tidyEntriesByFile.set(fn.absFile, list);
    }
  }

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    sloc += nonBlankCppLines(source);
    for (const [rule, cnt] of Object.entries(countNativeRuleMarkers(source))) {
      byRule[rule] = (byRule[rule] ?? 0) + cnt;
    }
    const relPath = toPosix(relative(repoRoot, file));
    const fileFns = tidyEntriesByFile ? (tidyEntriesByFile.get(file) ?? []) : functionsInCppSource(source, relPath, file);
    const record = records.get(file);
    for (const fn of fileFns) {
      const coverage = hasCoverage ? (record ? percentForSpan(record, fn.line, fn.endLine) : 0) : null;
      functions.push({ ...fn, coverage, crap: crapScore(fn.complexity, coverage) });
    }
  }

  const complexities = functions.map((fn) => fn.complexity).sort((a, b) => a - b);
  const complex = complexities.filter((cc) => cc > COMPLEX_CC).length;
  const totals = coverageTotals(records, files);
  const lineCoverage = hasCoverage && totals.lines > 0 ? (100 * totals.linesHit) / totals.lines : null;
  const branchCoverage = hasCoverage && totals.branches > 0 ? (100 * totals.branchesHit) / totals.branches : null;
  const simpleShare = functions.length > 0 ? (100 * (functions.length - complex)) / functions.length : 100;
  const lowCrapCount = functions.filter((fn) => {
    const effective = hasCoverage ? fn.crap : crapScore(fn.complexity, 0);
    return effective <= CRAP_THRESHOLD;
  }).length;
  const lowCrapShare = functions.length > 0 ? (100 * lowCrapCount) / functions.length : 100;
  const score = nativeHealthScore({ lineCoverage, simpleShare, lowCrapShare });

  const rulesTotal = Object.values(byRule).reduce((sum, count) => sum + count, 0);
  const pick = ({ name: fn, file, line, complexity, coverage, crap }) => ({
    name: fn,
    file,
    line,
    complexity,
    coverage: round1(coverage),
    crap: round1(crap)
  });

  return {
    name,
    files: files.length,
    sloc,
    functions: functions.length,
    complexity: {
      mean: round1(complexities.reduce((sum, cc) => sum + cc, 0) / Math.max(1, complexities.length)),
      p90: percentile(complexities, 90),
      max: complexities.at(-1) ?? 0,
      complex,
      simpleShare: round1(simpleShare),
      total: complexities.reduce((sum, cc) => sum + cc, 0)
    },
    coverage: {
      lines: round1(lineCoverage),
      branches: round1(branchCoverage),
      linesFound: totals.lines,
      linesHit: totals.linesHit,
      branchesFound: totals.branches,
      branchesHit: totals.branchesHit
    },
    crap: {
      over: functions.filter((fn) => fn.crap !== null && fn.crap > CRAP_THRESHOLD).length,
      worst: functions.filter((fn) => fn.crap !== null).sort((a, b) => b.crap - a.crap).slice(0, 8).map(pick)
    },
    mostComplex: [...functions].sort((a, b) => b.complexity - a.complexity).slice(0, 8).map(pick),
    rules: { total: rulesTotal, byRule },
    tests,
    score,
    grade: grade(score)
  };
}

export function nativeRepoTotals(packages) {
  const sum = (pick) => packages.reduce((total, pkg) => total + pick(pkg), 0);
  const linesFound = sum((pkg) => pkg.coverage.linesFound);
  const branchesFound = sum((pkg) => pkg.coverage.branchesFound);
  const functions = sum((pkg) => pkg.functions);
  const rulesByRule = {};
  for (const pkg of packages) {
    for (const [rule, count] of Object.entries(pkg.rules?.byRule ?? {})) {
      rulesByRule[rule] = (rulesByRule[rule] ?? 0) + count;
    }
  }
  return {
    packages: packages.length,
    files: sum((pkg) => pkg.files),
    sloc: sum((pkg) => pkg.sloc),
    functions,
    meanComplexity: round1(sum((pkg) => pkg.complexity.total) / Math.max(1, functions)),
    complex: sum((pkg) => pkg.complexity.complex),
    crapOver: sum((pkg) => pkg.crap.over),
    lineCoverage: linesFound > 0 ? round1((100 * sum((pkg) => pkg.coverage.linesHit)) / linesFound) : null,
    branchCoverage: branchesFound > 0 ? round1((100 * sum((pkg) => pkg.coverage.branchesHit)) / branchesFound) : null,
    rules: sum((pkg) => pkg.rules?.total ?? 0),
    rulesByRule,
    untested: packages.filter((pkg) => pkg.coverage.lines === null).length,
    failing: packages.filter((pkg) => pkg.tests.status === "fail" || pkg.tests.status === "timeout" || pkg.tests.status === "error").length,
    score: Math.round(sum((pkg) => pkg.score * Math.max(1, pkg.sloc)) / Math.max(1, sum((pkg) => Math.max(1, pkg.sloc))))
  };
}

/** Append a native report snapshot to history, deduplicated by commit SHA. */
export function appendNativeHistory(history, data, limit = HISTORY_LIMIT) {
  const point = {
    date: data.generatedAt,
    sha: data.commit,
    totals: {
      score: data.totals.score,
      lineCoverage: data.totals.lineCoverage,
      branchCoverage: data.totals.branchCoverage,
      meanComplexity: data.totals.meanComplexity,
      complex: data.totals.complex,
      crapOver: data.totals.crapOver,
      rules: data.totals.rules,
      sloc: data.totals.sloc
    },
    packages: Object.fromEntries(
      data.packages.map((pkg) => [
        pkg.name,
        { score: pkg.score, lines: pkg.coverage.lines, crapOver: pkg.crap.over, cc: pkg.complexity.mean }
      ])
    )
  };
  const kept = (Array.isArray(history) ? history : []).filter((entry) => entry.sha !== point.sha);
  return [...kept, point].slice(-limit);
}

function fmt(value, suffix = "") {
  return value === null || value === undefined ? "–" : `${value}${suffix}`;
}

function delta(current, previous, suffix = "") {
  if (current === null || current === undefined || previous === null || previous === undefined) return "";
  const diff = Math.round((current - previous) * 10) / 10;
  return diff === 0 ? " (±0)" : ` (${diff > 0 ? "+" : ""}${diff}${suffix})`;
}

export function summaryMarkdownNative(data, previous = null, pagesUrl = null) {
  const t = data.totals;
  const p = previous?.totals ?? {};
  const lines = [
    "## Code health: native/*",
    "",
    pagesUrl ? `Dashboard: ${pagesUrl}` : "",
    "",
    "| metric | value |",
    "|---|---:|",
    `| Health score (SLOC-weighted) | ${t.score}${delta(t.score, p.score)} |`,
    `| Line coverage | ${fmt(t.lineCoverage, "%")}${delta(t.lineCoverage, p.lineCoverage, " pt")} |`,
    `| Branch coverage | ${fmt(t.branchCoverage, "%")}${delta(t.branchCoverage, p.branchCoverage, " pt")} |`,
    `| Mean cyclomatic complexity | ${t.meanComplexity}${delta(t.meanComplexity, p.meanComplexity)} |`,
    `| Functions with CC > ${COMPLEX_CC} | ${t.complex}${delta(t.complex, p.complex)} |`,
    `| Functions with CRAP > ${CRAP_THRESHOLD} | ${t.crapOver}${delta(t.crapOver, p.crapOver)} |`,
    `| Native rule markers | ${t.rules}${delta(t.rules, p.rules)} |`,
    `| Packages without coverage | ${t.untested} of ${t.packages} |`,
    `| Packages failing / unbuilt | ${t.failing} |`,
    "",
    "### Lowest scores",
    "",
    `| package | grade | score | lines | mean CC | CC > ${COMPLEX_CC} | line cov | CRAP > ${CRAP_THRESHOLD} |`,
    `|---|:-:|---:|---:|---:|---:|---:|---:|`
  ];
  const row = (pkg) =>
    `| \`${pkg.name}\` | ${pkg.grade} | ${pkg.score} | ${pkg.sloc} | ${pkg.complexity.mean} | ${pkg.complexity.complex} | ${fmt(pkg.coverage.lines, "%")} | ${pkg.coverage.lines === null ? "–" : pkg.crap.over} |`;
  const ordered = [...data.packages].sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  lines.push(...ordered.slice(0, 10).map(row));
  lines.push("", `<details><summary>All ${data.packages.length} native packages</summary>`, "");
  lines.push(
    `| package | grade | score | lines | mean CC | CC > ${COMPLEX_CC} | line cov | CRAP > ${CRAP_THRESHOLD} |`,
    "|---|:-:|---:|---:|---:|---:|---:|---:|"
  );
  lines.push(...[...data.packages].sort((a, b) => a.name.localeCompare(b.name)).map(row));
  lines.push("", "</details>", "");
  return lines.filter((line, index, all) => !(line === "" && all[index - 1] === "")).join("\n");
}

export function formatTerminalReport(data, outDirRel) {
  const lines = [
    `NodeTool Native Code Health — ${data.totals.packages} packages, ${data.totals.sloc} SLOC, ${data.totals.functions} functions`,
    `Score: ${data.totals.score} (${grade(data.totals.score)}) | Line cov: ${fmt(data.totals.lineCoverage, "%")} | Branch cov: ${fmt(data.totals.branchCoverage, "%")} | Mean CC: ${data.totals.meanComplexity} | CC>${COMPLEX_CC}: ${data.totals.complex} | CRAP>${CRAP_THRESHOLD}: ${data.totals.crapOver} | Rules: ${data.totals.rules}`,
    ""
  ];
  const w = Math.max(12, ...data.packages.map((p) => p.name.length));
  lines.push(
    `${"Package".padEnd(w)}  Grade  ${"SLOC".padStart(7)}  ${"Fns".padStart(5)}  ${"MeanCC".padStart(6)}  ${"CC>10".padStart(6)}  ${"Line%".padStart(6)}  ${"Br%".padStart(6)}  ${"CRAP>30".padStart(7)}  Status`
  );
  for (const pkg of [...data.packages].sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))) {
    lines.push(
      `${pkg.name.padEnd(w)}  ${pkg.grade} ${String(pkg.score).padStart(3)}  ${String(pkg.sloc).padStart(7)}  ${String(pkg.functions).padStart(5)}  ${pkg.complexity.mean.toFixed(1).padStart(6)}  ${String(pkg.complexity.complex).padStart(6)}  ${fmt(pkg.coverage.lines, "%").padStart(6)}  ${fmt(pkg.coverage.branches, "%").padStart(6)}  ${(pkg.coverage.lines === null ? "–" : String(pkg.crap.over)).padStart(7)}  ${pkg.tests.status}`
    );
  }
  const worstCrap = data.packages.flatMap((p) => p.crap.worst).sort((a, b) => b.crap - a.crap).slice(0, 10);
  if (worstCrap.length > 0) {
    lines.push("", "Worst CRAP functions:");
    for (const fn of worstCrap) {
      lines.push(`  CRAP ${fn.crap.toFixed(1).padStart(6)} | CC ${String(fn.complexity).padStart(3)} | Cov ${fmt(fn.coverage, "%").padStart(6)} | ${fn.name} (${fn.file}:${fn.line})`);
    }
  }
  if (outDirRel) {
    lines.push("", `Dashboard: ${join(outDirRel, "index.html")}`, `Summary:   ${join(outDirRel, "summary.md")}`);
  }
  return `${lines.join("\n")}\n`;
}

function git(args) {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function reportCommand(options) {
  const names = selectPackages(options);
  const out = resolve(repoRoot, options.out ?? join(options.workDir, "site"));
  const records = loadMergedCoverage(options);
  const packages = names.map((name) => measureNativePackage(name, records, options));
  const data = {
    generatedAt: new Date().toISOString(),
    commit: process.env.GITHUB_SHA ?? git(["rev-parse", "HEAD"]),
    repository: process.env.GITHUB_REPOSITORY ?? "nodetool-ai/nodetool",
    runUrl: process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null,
    thresholds: { complex: COMPLEX_CC, crap: CRAP_THRESHOLD },
    totals: nativeRepoTotals(packages),
    packages
  };

  const previousHistory = options.history && existsSync(options.history) ? JSON.parse(readFileSync(options.history, "utf8")) : [];
  const previous = previousHistory.filter((entry) => entry.sha !== data.commit).at(-1) ?? null;
  const history = appendNativeHistory(previousHistory, data);
  const template = readFileSync(join(repoRoot, "scripts", "code-health", "native-dashboard.html"), "utf8");

  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "index.html"), renderDashboard(template, data, history));
  writeFileSync(join(out, "data.json"), `${JSON.stringify(data, null, 2)}\n`);
  writeFileSync(join(out, "history.json"), `${JSON.stringify(history)}\n`);
  writeFileSync(join(out, "summary.md"), summaryMarkdownNative(data, previous, options.pagesUrl ?? null));

  const outRel = toPosix(relative(repoRoot, out)) || out;
  if (options.json) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    process.stdout.write(formatTerminalReport(data, outRel));
  }

  if (options.threshold !== null) {
    const worst = packages.flatMap((p) => p.crap.worst).sort((a, b) => b.crap - a.crap)[0];
    if (worst && worst.crap > options.threshold) {
      process.stderr.write(`CRAP threshold exceeded: ${worst.crap.toFixed(1)} > ${options.threshold} (${worst.name} at ${worst.file}:${worst.line})\n`);
      return 2;
    }
  }
  return 0;
}

export function parseArgs(argv) {
  const rest = [...argv];
  let command = "run";
  if (rest[0] && !rest[0].startsWith("-")) {
    command = rest.shift();
  }
  if (!["run", "coverage", "report"].includes(command)) {
    throw new Error(`Unknown command: ${command}`);
  }

  const options = {
    command,
    packages: [],
    shard: null,
    workDir: DEFAULT_WORK_DIR,
    out: null,
    history: null,
    pagesUrl: null,
    lcov: [],
    noCoverage: false,
    complexity: "parser",
    jobs: Math.max(1, Math.min(2, availableParallelism?.() ?? 2)),
    timeoutMs: DEFAULT_TIMEOUT_MS,
    threshold: null,
    json: false,
    help: false
  };

  const valueFlags = new Set(["--packages", "--shard", "--work-dir", "--out", "--history", "--pages-url", "--lcov", "--complexity", "--jobs", "--timeout-ms", "--threshold"]);

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (arg === "--no-coverage") {
      options.noCoverage = true;
      continue;
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (!valueFlags.has(arg) || rest[i + 1] === undefined) {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
    const val = rest[i + 1];
    i += 1;
    if (arg === "--packages") options.packages.push(...val.split(",").map((s) => s.trim()).filter(Boolean));
    else if (arg === "--shard") options.shard = parseShard(val);
    else if (arg === "--work-dir") options.workDir = resolve(repoRoot, val);
    else if (arg === "--out") options.out = val;
    else if (arg === "--history") options.history = resolve(repoRoot, val);
    else if (arg === "--pages-url") options.pagesUrl = val;
    else if (arg === "--lcov") options.lcov.push(val);
    else if (arg === "--complexity") {
      if (val !== "parser" && val !== "clang-tidy") throw new Error(`Invalid --complexity mode: ${val}`);
      options.complexity = val;
    } else if (arg === "--jobs") {
      options.jobs = Math.max(1, Number(val));
      if (!Number.isFinite(options.jobs)) throw new Error(`Invalid --jobs: ${val}`);
    } else if (arg === "--timeout-ms") {
      options.timeoutMs = Math.max(1000, Number(val));
      if (!Number.isFinite(options.timeoutMs)) throw new Error(`Invalid --timeout-ms: ${val}`);
    } else if (arg === "--threshold") {
      options.threshold = Number(val);
      if (!Number.isFinite(options.threshold)) throw new Error(`Invalid --threshold: ${val}`);
    }
  }

  return options;
}

export function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (options.command === "coverage") {
    return coverageCommand(options);
  }
  if (options.command === "run" && !options.noCoverage) {
    coverageCommand(options);
  }
  return reportCommand(options);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`code-health-native: ${error.message}\n`);
    process.exitCode = 1;
  }
}
