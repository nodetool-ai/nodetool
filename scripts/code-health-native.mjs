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
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
import { crapScore, functionsInCppFiles, loadLcov, parseLcov, percentForSpan } from "./crap-score.mjs";
import {
  countNativeRuleMarkers,
  functionsInCppSource,
  isNativeSourceFile,
  listNativePackages,
  nativePackageSourceFiles,
  nonBlankCppLines
} from "./native-complexity.mjs";
import { dependencyClosure, projectConfig, readCache } from "./test-affected-native.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_WORK_DIR = join(repoRoot, ".code-health", "native");
const HISTORY_LIMIT = 180;
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;
const QT_MAC_PREFIX = "/opt/homebrew/opt/qt";
const ICU_MAC_PREFIX = "/opt/homebrew/opt/icu4c";
const NLOHMANN_CACHE_DIR = join("native", "graph-runner", "build", "_deps", "nlohmann_json-src");
const SCRIPT_RUNNERS = new Set(["node", "python", "python3", "sh", "bash", "zsh", "pwsh", "powershell", "cmd"]);
const PREPARE_CACHE_FILENAMES = {
  NODETOOL_GUEST_BUNDLE: "coverage-guest-bundle.js",
  NODETOOL_GPU_CATALOG: "coverage-gpu-catalog.json"
};
const FAILING_STATUSES = new Set(["fail", "timeout", "error", "profdata-failed", "cov-export-failed"]);
const INCOMPATIBLE_COMPILER_BASENAME_RE = /^(?:g\+\+|gcc|cl)(?:-[\d.]+)?(?:\.exe)?$/i;
const CLANG_VERSION_IDENTITY_RE = /(?:Apple clang|LLVM clang|FreeBSD clang|\bclang)\s+version\s+(\d+)/i;
const FALLBACK_CLANG_MAJORS = Array.from({ length: 17 }, (_, i) => 30 - i);
const TEST_OUTPUT_FLAGS = new Set(["--dump", "--output", "--out", "-o", "--screenshot"]);
const MULTI_CONFIG_GENERATOR_RE = /^(?:Ninja Multi-Config|Xcode|Visual Studio)/;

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

function readCompilerIdsFromBuild(buildDir) {
  const cmakeFilesDir = join(buildDir, "CMakeFiles");
  const ids = { cxx: null, c: null };
  if (!existsSync(cmakeFilesDir)) return ids;
  for (const entry of readdirSync(cmakeFilesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!ids.cxx) {
      const cxxFile = join(cmakeFilesDir, entry.name, "CMakeCXXCompiler.cmake");
      if (existsSync(cxxFile)) {
        const match = /set\(CMAKE_CXX_COMPILER_ID\s+"([^"]+)"\)/.exec(readFileSync(cxxFile, "utf8"));
        if (match) ids.cxx = match[1];
      }
    }
    if (!ids.c) {
      const cFile = join(cmakeFilesDir, entry.name, "CMakeCCompiler.cmake");
      if (existsSync(cFile)) {
        const match = /set\(CMAKE_C_COMPILER_ID\s+"([^"]+)"\)/.exec(readFileSync(cFile, "utf8"));
        if (match) ids.c = match[1];
      }
    }
  }
  return ids;
}

function readCommandVersion(cmd) {
  const res = spawnSync(cmd, ["--version"], { encoding: "utf8", timeout: 5000 });
  if (res.error || res.status !== 0) return null;
  return `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
}

function extractLlvmMajorVersion(text) {
  if (!text) return null;
  const match = /\bLLVM version (\d+)\./i.exec(text) ?? /\bversion (\d+)\./i.exec(text);
  return match ? match[1] : null;
}

function pairMatchesLlvmMajor(profCmd, covCmd, major, readVersion) {
  const profVer = extractLlvmMajorVersion(readVersion(profCmd));
  const covVer = extractLlvmMajorVersion(readVersion(covCmd));
  return profVer === major && covVer === major;
}

/**
 * Resolve matching `llvm-profdata` and `llvm-cov` binaries so the profraw
 * version matches the instrumented compiler (`AppleClang` vs Homebrew/Linux LLVM).
 * When the compiler carries an explicit major-version suffix (e.g. `clang++-18`),
 * probe sibling and PATH versioned tools first, then verify major-version matches
 * on explicit `LLVM_*` overrides and unversioned siblings before runnable fallbacks.
 */
export function resolveLlvmTools(
  cache = {},
  env = process.env,
  platform = process.platform,
  buildDir = null,
  { commandExists = isCommandOnPath, readVersion = readCommandVersion } = {}
) {
  const buildIds = buildDir ? readCompilerIdsFromBuild(buildDir) : { cxx: null, c: null };
  const compilerId = cache?.CMAKE_CXX_COMPILER_ID || buildIds.cxx || "";
  const compilerPath = cache?.CMAKE_CXX_COMPILER || env.CXX || "";
  const exeExt = platform === "win32" ? ".exe" : "";

  if (
    compilerId === "AppleClang" ||
    (platform === "darwin" && /^\/usr\/bin\/(?:c\+\+|clang\+\+|g\+\+|gcc)$/.test(compilerPath))
  ) {
    return {
      profdata: { command: "xcrun", argsPrefix: ["llvm-profdata"] },
      cov: { command: "xcrun", argsPrefix: ["llvm-cov"] }
    };
  }

  const hasDir = Boolean(compilerPath && (compilerPath.includes("/") || compilerPath.includes("\\")));
  const verMatch = /clang(?:\+\+)?-(\d+)(?:\.exe)?$/i.exec(basename(compilerPath));
  if (verMatch) {
    const suffix = verMatch[1];
    const dir = hasDir ? dirname(compilerPath) : null;
    const profVersioned = dir ? join(dir, `llvm-profdata-${suffix}${exeExt}`) : null;
    const covVersioned = dir ? join(dir, `llvm-cov-${suffix}${exeExt}`) : null;
    const hasVersionedSiblings = Boolean(
      profVersioned && covVersioned && existsSync(profVersioned) && existsSync(covVersioned)
    );
    const pathProfVersioned = `llvm-profdata-${suffix}${exeExt}`;
    const pathCovVersioned = `llvm-cov-${suffix}${exeExt}`;
    const hasEnvOverride = Boolean(env.LLVM_PROFDATA || env.LLVM_COV);
    const envProf = env.LLVM_PROFDATA || `llvm-profdata${exeExt}`;
    const envCov = env.LLVM_COV || `llvm-cov${exeExt}`;
    const sibProf = dir ? join(dir, `llvm-profdata${exeExt}`) : null;
    const sibCov = dir ? join(dir, `llvm-cov${exeExt}`) : null;
    const hasSiblings = Boolean(sibProf && sibCov && existsSync(sibProf) && existsSync(sibCov));
    const pathProf = `llvm-profdata${exeExt}`;
    const pathCov = `llvm-cov${exeExt}`;

    // Pass 1: accept a pair only when both commands succeed on `--version` and report LLVM major `suffix`.
    if (hasVersionedSiblings && pairMatchesLlvmMajor(profVersioned, covVersioned, suffix, readVersion)) {
      return {
        profdata: { command: profVersioned, argsPrefix: [] },
        cov: { command: covVersioned, argsPrefix: [] }
      };
    }
    if (pairMatchesLlvmMajor(pathProfVersioned, pathCovVersioned, suffix, readVersion)) {
      return {
        profdata: { command: pathProfVersioned, argsPrefix: [] },
        cov: { command: pathCovVersioned, argsPrefix: [] }
      };
    }
    if (hasEnvOverride && pairMatchesLlvmMajor(envProf, envCov, suffix, readVersion)) {
      return {
        profdata: { command: envProf, argsPrefix: [] },
        cov: { command: envCov, argsPrefix: [] }
      };
    }
    if (hasSiblings && pairMatchesLlvmMajor(sibProf, sibCov, suffix, readVersion)) {
      return {
        profdata: { command: sibProf, argsPrefix: [] },
        cov: { command: sibCov, argsPrefix: [] }
      };
    }
    if (pairMatchesLlvmMajor(pathProf, pathCov, suffix, readVersion)) {
      return {
        profdata: { command: pathProf, argsPrefix: [] },
        cov: { command: pathCov, argsPrefix: [] }
      };
    }

    // Pass 2: no exact major match found; fall back to runnable tools in priority order.
    if (hasVersionedSiblings && commandExists(profVersioned) && commandExists(covVersioned)) {
      return {
        profdata: { command: profVersioned, argsPrefix: [] },
        cov: { command: covVersioned, argsPrefix: [] }
      };
    }
    if (commandExists(pathProfVersioned) && commandExists(pathCovVersioned)) {
      return {
        profdata: { command: pathProfVersioned, argsPrefix: [] },
        cov: { command: pathCovVersioned, argsPrefix: [] }
      };
    }
    if (hasEnvOverride && commandExists(envProf) && commandExists(envCov)) {
      return {
        profdata: { command: envProf, argsPrefix: [] },
        cov: { command: envCov, argsPrefix: [] }
      };
    }
    if (hasSiblings && commandExists(sibProf) && commandExists(sibCov)) {
      return {
        profdata: { command: sibProf, argsPrefix: [] },
        cov: { command: sibCov, argsPrefix: [] }
      };
    }
    if (commandExists(pathProf) && commandExists(pathCov)) {
      return {
        profdata: { command: pathProf, argsPrefix: [] },
        cov: { command: pathCov, argsPrefix: [] }
      };
    }

    return {
      profdata: { command: pathProfVersioned, argsPrefix: [] },
      cov: { command: pathCovVersioned, argsPrefix: [] }
    };
  }

  if (hasDir) {
    const dir = dirname(compilerPath);
    const profCandidate = join(dir, `llvm-profdata${exeExt}`);
    const covCandidate = join(dir, `llvm-cov${exeExt}`);
    if (existsSync(profCandidate) && existsSync(covCandidate) && commandExists(profCandidate) && commandExists(covCandidate)) {
      return {
        profdata: { command: profCandidate, argsPrefix: [] },
        cov: { command: covCandidate, argsPrefix: [] }
      };
    }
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

function deriveSiblingCompiler(compilerPath, direction) {
  const hasDir = compilerPath.includes("/") || compilerPath.includes("\\");
  const base = basename(compilerPath);
  let nextBase = null;
  if (direction === "cxx-to-c") {
    if (/clang\+\+/i.test(base)) {
      nextBase = base.replace(/clang\+\+/i, "clang");
    }
  } else if (direction === "c-to-cxx") {
    if (/clang(?!\+\+)/i.test(base)) {
      nextBase = base.replace(/clang(?!\+\+)/i, "clang++");
    }
  }
  if (!nextBase) return null;
  return hasDir ? join(dirname(compilerPath), nextBase) : nextBase;
}

function deriveUnversionedSiblingCompiler(compilerPath, direction) {
  const hasDir = compilerPath.includes("/") || compilerPath.includes("\\");
  const base = basename(compilerPath);
  let nextBase = null;
  if (direction === "cxx-to-c" && /clang\+\+-\d+/i.test(base)) {
    nextBase = base.replace(/clang\+\+-\d+/i, "clang");
  } else if (direction === "c-to-cxx" && /clang-\d+/i.test(base)) {
    nextBase = base.replace(/clang-\d+/i, "clang++");
  }
  if (!nextBase) return null;
  return hasDir ? join(dirname(compilerPath), nextBase) : nextBase;
}

function extractClangMajorVersion(text) {
  if (!text) return null;
  const match = CLANG_VERSION_IDENTITY_RE.exec(text);
  return match ? match[1] : null;
}

function extractBasenameClangMajor(compilerPath) {
  const match = /clang(?:\+\+)?-(\d+)(?:\.exe)?$/i.exec(basename(compilerPath));
  return match ? match[1] : null;
}

function isCompatibleClangCompiler(compilerCmd, { readVersion }) {
  const versionText = readVersion(compilerCmd);
  if (versionText !== null) {
    return CLANG_VERSION_IDENTITY_RE.test(versionText);
  }
  return !INCOMPATIBLE_COMPILER_BASENAME_RE.test(basename(compilerCmd));
}

function resolveSiblingCompiler(compilerPath, direction, { commandExists, readVersion }) {
  const derived = deriveSiblingCompiler(compilerPath, direction);
  if (derived && commandExists(derived) && isCompatibleClangCompiler(derived, { readVersion })) {
    return derived;
  }
  const unversioned = deriveUnversionedSiblingCompiler(compilerPath, direction);
  if (unversioned && commandExists(unversioned)) {
    const expectedMajor = extractClangMajorVersion(readVersion(compilerPath)) ?? extractBasenameClangMajor(compilerPath);
    const candidateMajor = extractClangMajorVersion(readVersion(unversioned));
    if (expectedMajor !== null && candidateMajor === expectedMajor) {
      return unversioned;
    }
  }
  return derived;
}

function discoverClangMajorsOnPath(env, platform) {
  const pathEnv = env?.PATH || env?.Path || "";
  if (!pathEnv) return [];
  const delim = platform === "win32" ? ";" : ":";
  const majors = new Set();
  for (const dir of pathEnv.split(delim)) {
    if (!dir || !existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const match = /^clang\+\+-(\d+)(?:\.exe)?$/i.exec(entry);
      if (match) {
        majors.add(Number(match[1]));
      }
    }
  }
  return [...majors].sort((a, b) => b - a);
}

/**
 * Resolve a Clang/Clang++ compiler pair for LLVM coverage builds on non-Apple
 * platforms, and reject explicitly configured non-Clang compilers (GCC/MSVC).
 */
export function resolveCoverageCompilers(
  env = process.env,
  platform = process.platform,
  { commandExists = isCommandOnPath, readVersion = readCommandVersion } = {}
) {
  const envC = env.CC?.trim() || "";
  const envCxx = env.CXX?.trim() || "";

  if (envC && !isCompatibleClangCompiler(envC, { readVersion })) {
    throw new Error(`LLVM coverage requires Clang, but CC is set to incompatible compiler "${envC}". Set CC=clang CXX=clang++.`);
  }
  if (envCxx && !isCompatibleClangCompiler(envCxx, { readVersion })) {
    throw new Error(`LLVM coverage requires Clang, but CXX is set to incompatible compiler "${envCxx}". Set CC=clang CXX=clang++.`);
  }

  if (platform === "darwin") {
    return { cCompiler: envC || null, cxxCompiler: envCxx || null };
  }

  if (envCxx) {
    const derivedC = envC || resolveSiblingCompiler(envCxx, "cxx-to-c", { commandExists, readVersion });
    return { cCompiler: derivedC, cxxCompiler: envCxx };
  }
  if (envC) {
    const derivedCxx = resolveSiblingCompiler(envC, "c-to-cxx", { commandExists, readVersion });
    return { cCompiler: envC, cxxCompiler: derivedCxx };
  }

  const isVerifiedClangPair = (c, cxx) =>
    commandExists(c) &&
    commandExists(cxx) &&
    isCompatibleClangCompiler(c, { readVersion }) &&
    isCompatibleClangCompiler(cxx, { readVersion });

  if (isVerifiedClangPair("clang", "clang++")) {
    return { cCompiler: "clang", cxxCompiler: "clang++" };
  }

  const tried = new Set();
  const discoveredMajors = discoverClangMajorsOnPath(env, platform);
  for (const major of [...discoveredMajors, ...FALLBACK_CLANG_MAJORS]) {
    if (tried.has(major)) continue;
    tried.add(major);
    const c = `clang-${major}`;
    const cxx = `clang++-${major}`;
    if (isVerifiedClangPair(c, cxx)) {
      return { cCompiler: c, cxxCompiler: cxx };
    }
  }

  throw new Error("LLVM coverage requires Clang (clang/clang++), which was not found on PATH. Install Clang or set CC and CXX.");
}

/** Verify a configured CMake build uses Clang or AppleClang before compiling. */
export function validateCoverageCompiler(cache = {}, buildDir = null) {
  const buildIds = buildDir ? readCompilerIdsFromBuild(buildDir) : { cxx: null, c: null };
  const cxxId = cache?.CMAKE_CXX_COMPILER_ID || buildIds.cxx || "";
  const cId = cache?.CMAKE_C_COMPILER_ID || buildIds.c || "";
  for (const [id, pathKey] of [
    [cxxId, "CMAKE_CXX_COMPILER"],
    [cId, "CMAKE_C_COMPILER"]
  ]) {
    if (id && id !== "Clang" && id !== "AppleClang") {
      const compilerPath = cache?.[pathKey] || cache?.CMAKE_CXX_COMPILER || cache?.CMAKE_C_COMPILER || "unknown";
      return `LLVM coverage requires Clang/AppleClang, but CMake configured ${id} (${compilerPath}). Set CC=clang CXX=clang++ or use a fresh --work-dir.`;
    }
  }
  return null;
}

function collectPrepareItems(name) {
  const items = [];
  const seen = new Set();
  for (const proj of [name, ...dependencyClosure(name)]) {
    for (const item of projectConfig(proj).prepare) {
      if (seen.has(item.cacheVar)) continue;
      seen.add(item.cacheVar);
      items.push(item);
    }
  }
  return items;
}

/** Construct CMake configure arguments for an isolated LLVM coverage build. */
export function buildNativeConfigureArgs(
  name,
  buildDir,
  root = repoRoot,
  env = process.env,
  platform = process.platform,
  { hasNinja = isCommandOnPath("ninja"), commandExists = isCommandOnPath, readVersion = readCommandVersion, compilers } = {}
) {
  const srcDir = join(root, "native", name);
  const args = ["-S", srcDir, "-B", buildDir];
  if (hasNinja) {
    args.push("-G", "Ninja");
  }
  const resolvedCompilers = compilers ?? resolveCoverageCompilers(env, platform, { commandExists, readVersion });
  if (resolvedCompilers.cCompiler) {
    args.push(`-DCMAKE_C_COMPILER=${resolvedCompilers.cCompiler}`);
  }
  if (resolvedCompilers.cxxCompiler) {
    args.push(`-DCMAKE_CXX_COMPILER=${resolvedCompilers.cxxCompiler}`);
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
    args.push(`-DCMAKE_OBJCXX_FLAGS=${profFlags}`);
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
  if (name === "account-helper") {
    args.push("-DNODETOOL_ACCOUNT_HELPER_TESTS=ON");
  }

  // Isolate generated prepare artifacts (guest bundle, GPU catalog) inside the coverage buildDir.
  for (const item of collectPrepareItems(name)) {
    const filename = PREPARE_CACHE_FILENAMES[item.cacheVar] ?? `${item.cacheVar.toLowerCase()}.out`;
    args.push(`-D${item.cacheVar}=${join(buildDir, filename)}`);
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

function argCandidatePaths(rawArg, absBuild) {
  const candidates = [rawArg];
  const eq = rawArg.indexOf("=");
  if (eq > 0) {
    candidates.push(rawArg.slice(eq + 1));
  }
  return candidates.filter((p) => p && !p.startsWith("-")).map((p) => resolve(absBuild, p));
}

function readCodemodel(buildDir) {
  const replyDir = join(buildDir, ".cmake", "api", "v1", "reply");
  if (!existsSync(replyDir)) return null;
  const indexFile = readdirSync(replyDir)
    .filter((f) => f.startsWith("index-") && f.endsWith(".json"))
    .sort()
    .at(-1);
  if (!indexFile) return null;
  const index = JSON.parse(readFileSync(join(replyDir, indexFile), "utf8"));
  const codemodelRef = (index.objects ?? []).find((obj) => obj.kind === "codemodel");
  if (!codemodelRef?.jsonFile) return null;
  return {
    replyDir,
    codemodel: JSON.parse(readFileSync(join(replyDir, codemodelRef.jsonFile), "utf8"))
  };
}

/**
 * Return `"Debug"` (or the first available configuration) for multi-config CMake
 * generators, and `null` for single-config generators.
 */
export function detectMultiConfigName(buildDir, cache = readCache(buildDir)) {
  const types = (cache?.CMAKE_CONFIGURATION_TYPES ?? "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (types.length > 0) {
    return types.includes("Debug") ? "Debug" : types[0];
  }
  const generator = cache?.CMAKE_GENERATOR ?? "";
  const reply = readCodemodel(buildDir);
  const configs = reply?.codemodel?.configurations ?? [];
  if (configs.length > 1 || MULTI_CONFIG_GENERATOR_RE.test(generator)) {
    return configs.find((c) => c.name === "Debug")?.name ?? configs[0]?.name ?? "Debug";
  }
  return null;
}

function splitNinjaTokens(raw) {
  const tokens = [];
  let current = "";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "$" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === " " || next === ":" || next === "$") {
        current += next;
        i += 2;
        continue;
      }
      if (next === "{") {
        const close = raw.indexOf("}", i + 2);
        if (close >= 0) {
          const varName = raw.slice(i + 2, close);
          if (varName !== "cmake_ninja_workdir") {
            current += raw.slice(i, close + 1);
          }
          i = close + 1;
          continue;
        }
      }
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  if (current) tokens.push(current);
  return tokens;
}

function findUnescapedColon(line) {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "$" && i + 1 < line.length) {
      i += 1;
      continue;
    }
    if (line[i] === ":") return i;
  }
  return -1;
}

function isInsideBuildDir(absBuild, absPath) {
  const rel = relative(absBuild, absPath);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function isCmakeInternalBuildFile(absBuild, absPath) {
  const rel = toPosix(relative(absBuild, absPath));
  return rel === "CMakeFiles" || rel.startsWith("CMakeFiles/") || rel.includes("/CMakeFiles/");
}

function parseNinjaBuildFiles(absBuild, configName) {
  const candidateFiles = configName
    ? [
        join(absBuild, "CMakeFiles", `impl-${configName}.ninja`),
        join(absBuild, `build-${configName}.ninja`),
        join(absBuild, "build.ninja")
      ]
    : [join(absBuild, "build.ninja")];
  const existingFiles = candidateFiles.filter((f) => existsSync(f));
  if (existingFiles.length === 0) return null;

  const depsByNode = new Map();
  const varsByNode = new Map();
  const customCommandBlocks = [];
  const declaredOutputs = new Set();

  for (const file of existingFiles) {
    const joined = readFileSync(file, "utf8").replace(/\$\r?\n[ \t]*/g, " ");
    const lines = joined.split(/\r?\n/);
    let currentCustomBlock = null;
    let currentOutputs = null;
    for (const line of lines) {
      if (line.startsWith("build ")) {
        const colonIdx = findUnescapedColon(line);
        if (colonIdx < 0) {
          currentCustomBlock = null;
          currentOutputs = null;
          continue;
        }
        const rawOutputs = splitNinjaTokens(line.slice(6, colonIdx)).filter((t) => t !== "|");
        const rhsTokens = splitNinjaTokens(line.slice(colonIdx + 1));
        const rule = rhsTokens[0] ?? "";
        const deps = rhsTokens.slice(1).filter((t) => t !== "|" && t !== "||");

        const outputs = [...new Set(rawOutputs.map((t) => t.replace(/^\.\//, "")).filter(Boolean))];
        const normDeps = [...new Set(deps.map((t) => t.replace(/^\.\//, "")).filter(Boolean))];
        currentOutputs = outputs;

        for (const out of outputs) {
          let depSet = depsByNode.get(out);
          if (!depSet) {
            depSet = new Set();
            depsByNode.set(out, depSet);
          }
          for (const dep of normDeps) {
            depSet.add(dep);
          }
        }

        if (rule === "CUSTOM_COMMAND" || rule.startsWith("CUSTOM_COMMAND_")) {
          currentCustomBlock = { outputs, deps: normDeps, commands: [] };
          customCommandBlocks.push(currentCustomBlock);
          for (const out of outputs) {
            const absOut = resolve(absBuild, out);
            if (isInsideBuildDir(absBuild, absOut) && !isCmakeInternalBuildFile(absBuild, absOut)) {
              declaredOutputs.add(absOut);
            }
          }
        } else {
          currentCustomBlock = null;
        }
        continue;
      }
      if (currentOutputs && /^[ \t]+(?:COMMAND|DEFINES|INCLUDES|FLAGS|POST_BUILD|PRE_LINK)\s*=/.test(line)) {
        const value = line.replace(/^[ \t]+[A-Z_]+\s*=\s*/, "");
        for (const out of currentOutputs) {
          let list = varsByNode.get(out);
          if (!list) {
            list = [];
            varsByNode.set(out, list);
          }
          list.push(value);
        }
        if (currentCustomBlock && /^[ \t]+COMMAND\s*=/.test(line)) {
          currentCustomBlock.commands.push(value);
        }
      } else if (line.trim() === "" || !/^[ \t]/.test(line)) {
        currentCustomBlock = null;
        currentOutputs = null;
      }
    }
  }

  return { depsByNode, varsByNode, customCommandBlocks, declaredOutputs };
}

function commandMentionsPath(commandText, absBuild, absArg) {
  const absCandidates = [...new Set([absArg, toPosix(absArg)].filter(Boolean))];
  for (const cand of absCandidates) {
    const escaped = cand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?:^|[\\s"'=;])${escaped}(?:$|[\\s"';]|\\\\")`);
    if (re.test(commandText)) return true;
  }
  const relCand = toPosix(relative(absBuild, absArg));
  if (relCand && !relCand.startsWith("..") && !isAbsolute(relCand) && (relCand.includes("/") || relCand.includes("."))) {
    const escaped = relCand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?:[\\s"'=;])(?:\\.\\/)?${escaped}(?:$|[\\s"';]|\\\\")`);
    if (re.test(commandText)) return true;
  }
  return false;
}

function splitMakeTargets(lhs) {
  const out = [];
  let cur = "";
  for (let i = 0; i < lhs.length; i += 1) {
    if (lhs[i] === "\\" && lhs[i + 1] === " ") {
      cur += " ";
      i += 1;
      continue;
    }
    if (/\s/.test(lhs[i])) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      continue;
    }
    cur += lhs[i];
  }
  if (cur) out.push(cur);
  return out;
}

function parseMakeRulesFile(filePath, absBuild) {
  const outputs = new Set();
  const commands = [];
  const joined = readFileSync(filePath, "utf8").replace(/\\\r?\n/g, " ");
  for (const rawLine of joined.split(/\r?\n/)) {
    if (!rawLine) continue;
    if (rawLine.startsWith("\t")) {
      const cmd = rawLine.slice(1).trim();
      if (cmd && !cmd.startsWith("#")) commands.push(cmd);
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    let colonIdx = -1;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] !== ":") continue;
      if (i === 1 && /[A-Za-z]/.test(trimmed[0]) && (trimmed[2] === "/" || trimmed[2] === "\\")) continue;
      if (trimmed[i + 1] === "=") continue;
      colonIdx = i;
      break;
    }
    if (colonIdx <= 0) continue;
    if (eqIdx >= 0 && eqIdx < colonIdx) continue;
    const lhs = trimmed.slice(0, colonIdx).trim();
    if (!lhs || lhs.startsWith(".")) continue;
    for (const tok of splitMakeTargets(lhs)) {
      const absOut = resolve(absBuild, tok);
      if (isInsideBuildDir(absBuild, absOut) && !isCmakeInternalBuildFile(absBuild, absOut)) {
        outputs.add(absOut);
      }
    }
  }
  return { outputs, commands };
}

function buildTargetRootNodes(target, absBuild, selectedMultiConfig) {
  const roots = [target.name, `CMakeFiles/${target.name}`];
  if (selectedMultiConfig) {
    roots.push(`${target.name}:${selectedMultiConfig}`, `CMakeFiles/${target.name}-${selectedMultiConfig}`);
  }
  const relDir = toPosix(relative(absBuild, target.buildDir));
  if (relDir && relDir !== "." && !relDir.startsWith("..")) {
    roots.push(`${relDir}/${target.name}`, `${relDir}/CMakeFiles/${target.name}`);
    if (selectedMultiConfig) {
      roots.push(
        `${relDir}/${target.name}:${selectedMultiConfig}`,
        `${relDir}/CMakeFiles/${target.name}-${selectedMultiConfig}`
      );
    }
  }
  for (const absArtifact of target.artifacts ?? []) {
    const relArt = toPosix(relative(absBuild, absArtifact));
    if (relArt && !relArt.startsWith("..") && !isAbsolute(relArt)) {
      roots.push(relArt);
    }
  }
  return [...new Set(roots)];
}

function findXcodeTargetScriptFiles(target, absBuild, selectedMultiConfig) {
  const scriptDirs = [...new Set([join(target.buildDir, "CMakeScripts"), join(absBuild, "CMakeScripts")])];
  const prefix = `${target.name}_`;
  const files = [];
  for (const dir of scriptDirs) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    const matching = entries.filter((f) => f.startsWith(prefix) && /\.make(?:[A-Za-z0-9_-]*)?$/.test(f));
    const configMatching = selectedMultiConfig
      ? matching.filter((f) => f.endsWith(`.make${selectedMultiConfig}`) || f.endsWith(".make"))
      : matching;
    for (const entry of configMatching.length > 0 ? configMatching : matching) {
      files.push(join(dir, entry));
    }
  }
  return files;
}

function resolveBuildOutputProducers(candidateArgs, allTargets, absBuild, resolvedCache, selectedMultiConfig) {
  const producersByPath = new Map();
  const declaredBuildOutputs = new Set();
  const addProducer = (absPath, targetName) => {
    let set = producersByPath.get(absPath);
    if (!set) {
      set = new Set();
      producersByPath.set(absPath, set);
    }
    set.add(targetName);
  };

  // 1. Codemodel `isGenerated` target sources (works across Ninja, Makefiles, Xcode, and Visual Studio).
  // Record ALL generated outputs into `declaredBuildOutputs` before skipping bundle / generator-provided targets.
  for (const target of allTargets) {
    for (const src of target.generatedOutputs ?? []) {
      if (!isInsideBuildDir(absBuild, src) || isCmakeInternalBuildFile(absBuild, src)) continue;
      declaredBuildOutputs.add(src);
      if (!target.isBundle && !target.generatorProvided) {
        addProducer(src, target.name);
      }
    }
  }

  const generator = resolvedCache?.CMAKE_GENERATOR ?? "";
  const isNinja = /Ninja/.test(generator) || existsSync(join(absBuild, "build.ninja"));

  // 2. Ninja build graph: resolve split phony + CUSTOM_COMMAND dependency edges and COMMAND outputs.
  if (isNinja) {
    const ninja = parseNinjaBuildFiles(absBuild, selectedMultiConfig);
    if (ninja) {
      for (const out of ninja.declaredOutputs) {
        declaredBuildOutputs.add(out);
      }

      const rootsByTarget = new Map();
      const allTargetRoots = new Set();
      for (const target of allTargets) {
        const roots = new Set(buildTargetRootNodes(target, absBuild, selectedMultiConfig));
        rootsByTarget.set(target, roots);
        for (const root of roots) {
          allTargetRoots.add(root);
        }
      }

      const nonGenTargets = allTargets.filter((t) => !t.isBundle && !t.generatorProvided);
      const markerToTarget = new Map();
      const markerToAnyTarget = new Map();
      for (const target of allTargets) {
        for (const root of rootsByTarget.get(target) ?? []) {
          if (root.includes("CMakeFiles/")) {
            markerToAnyTarget.set(root, target);
            if (!target.isBundle && !target.generatorProvided) {
              markerToTarget.set(root, target.name);
            }
          }
        }
      }

      // 2a. Follow phony / build dependency edges from every non-generator target without crossing into another target's roots.
      for (const target of nonGenTargets) {
        const ownRoots = rootsByTarget.get(target) ?? new Set();
        const visited = new Set();
        const queue = [...ownRoots].filter((r) => ninja.depsByNode.has(r));
        while (queue.length > 0) {
          const node = queue.pop();
          if (visited.has(node)) continue;
          visited.add(node);
          const absNode = resolve(absBuild, node);
          if (isInsideBuildDir(absBuild, absNode) && !isCmakeInternalBuildFile(absBuild, absNode)) {
            if (ninja.declaredOutputs.has(absNode)) {
              declaredBuildOutputs.add(absNode);
              addProducer(absNode, target.name);
            }
          }
          for (const dep of ninja.depsByNode.get(node) ?? []) {
            if (!ownRoots.has(dep) && allTargetRoots.has(dep)) continue;
            if (!visited.has(dep)) queue.push(dep);
          }
        }
      }

      // 2b. Match co-outputs and `COMMAND = ...` paths on CUSTOM_COMMAND blocks using exact target-marker ownership.
      for (const block of ninja.customCommandBlocks) {
        const owners = new Set();
        let hasAnyOwner = false;
        for (const out of block.outputs) {
          if (markerToAnyTarget.has(out)) hasAnyOwner = true;
          const owner = markerToTarget.get(out);
          if (owner) owners.add(owner);
        }
        if (!hasAnyOwner) continue;
        for (const out of block.outputs) {
          const absOut = resolve(absBuild, out);
          if (isInsideBuildDir(absBuild, absOut) && !isCmakeInternalBuildFile(absBuild, absOut)) {
            declaredBuildOutputs.add(absOut);
            for (const owner of owners) addProducer(absOut, owner);
          }
        }
        if (block.commands.length > 0) {
          const joinedCmd = block.commands.join("\n");
          for (const absArg of candidateArgs) {
            if (commandMentionsPath(joinedCmd, absBuild, absArg)) {
              declaredBuildOutputs.add(absArg);
              for (const owner of owners) addProducer(absArg, owner);
            }
          }
        }
      }
    }
  } else if (/Makefiles/.test(generator)) {
    // 3. Makefiles: parse each target's own `CMakeFiles/<target>.dir/build.make` for exact outputs and commands.
    for (const target of allTargets) {
      const rulesFile = join(target.buildDir, "CMakeFiles", `${target.name}.dir`, "build.make");
      if (!existsSync(rulesFile)) continue;
      const { outputs, commands } = parseMakeRulesFile(rulesFile, absBuild);
      for (const absOut of outputs) {
        declaredBuildOutputs.add(absOut);
        if (!target.isBundle && !target.generatorProvided) {
          addProducer(absOut, target.name);
        }
      }
      if (commands.length > 0) {
        const joinedCmd = commands.join("\n");
        for (const absArg of candidateArgs) {
          if (commandMentionsPath(joinedCmd, absBuild, absArg)) {
            declaredBuildOutputs.add(absArg);
            if (!target.isBundle && !target.generatorProvided) {
              addProducer(absArg, target.name);
            }
          }
        }
      }
    }
  } else if (/Xcode/.test(generator) || existsSync(join(absBuild, "CMakeScripts"))) {
    // 4. Xcode: inspect target-specific `CMakeScripts/<target>_*.make*` rule files (exact target prefix).
    for (const target of allTargets) {
      for (const rulesFile of findXcodeTargetScriptFiles(target, absBuild, selectedMultiConfig)) {
        const { outputs, commands } = parseMakeRulesFile(rulesFile, absBuild);
        for (const absOut of outputs) {
          declaredBuildOutputs.add(absOut);
          if (!target.isBundle && !target.generatorProvided) {
            addProducer(absOut, target.name);
          }
        }
        if (commands.length > 0) {
          const joinedCmd = commands.join("\n");
          for (const absArg of candidateArgs) {
            if (commandMentionsPath(joinedCmd, absBuild, absArg)) {
              declaredBuildOutputs.add(absArg);
              if (!target.isBundle && !target.generatorProvided) {
                addProducer(absArg, target.name);
              }
            }
          }
        }
      }
    }
  }

  return { producersByPath, declaredBuildOutputs };
}

/**
 * Inspect CMake File API `codemodel-v2` reply + `ctest --show-only=json-v1`
 * (falling back to `CTestTestfile.cmake` when pre-build CTest omits `command`)
 * to return compiled CTest targets inside `buildDir` (never `.app` bundles or
 * external runners), utility producer targets for declared generated CTest
 * inputs, unresolved declared generated inputs, and built shared libraries
 * for `llvm-cov`.
 */
export function selectCtestTargetsFromFileApi(buildDir, ctestJson, { cache = null, configName = null, preparePaths = [] } = {}) {
  const absBuild = resolve(buildDir);
  const tests = ctestJson?.tests ?? [];
  const testNames = tests.map((t) => t.name).filter(Boolean);
  const reply = readCodemodel(buildDir);

  if (!reply) {
    return { targetNames: [], binaryPaths: [], testNames, configName: null, unresolvedGeneratedInputs: [] };
  }

  const { replyDir, codemodel } = reply;
  const resolvedCache = cache ?? readCache(buildDir) ?? {};
  const generator = resolvedCache?.CMAKE_GENERATOR ?? "";
  const sourceDir = codemodel.paths?.source ? resolve(codemodel.paths.source) : absBuild;
  const configs = codemodel.configurations ?? [];
  const isMultiConfig =
    configs.length > 1 ||
    Boolean(resolvedCache.CMAKE_CONFIGURATION_TYPES) ||
    MULTI_CONFIG_GENERATOR_RE.test(generator);
  const resolvedConfigName = configName ?? (isMultiConfig ? "Debug" : null);
  const config =
    (resolvedConfigName ? configs.find((c) => c.name === resolvedConfigName) : null) ??
    configs.find((c) => c.name === "Debug") ??
    configs[0];
  const selectedMultiConfig = isMultiConfig ? (config?.name ?? "Debug") : null;

  const exeByArtifact = new Map();
  const sharedLibraries = [];
  const allTargets = [];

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
    const generatedOutputs = [];
    for (const src of target.sources ?? []) {
      if (src.isGenerated !== true || !src.path) continue;
      const rawPath = src.path.endsWith(".rule") ? src.path.slice(0, -5) : src.path;
      const absOut = isAbsolute(rawPath) ? resolve(rawPath) : resolve(sourceDir, rawPath);
      generatedOutputs.push(absOut);
    }
    const artifactPaths = [];
    for (const artifact of target.artifacts ?? []) {
      const absArtifact = resolve(absBuild, artifact.path);
      if (!absArtifact.startsWith(`${absBuild}${sep}`) && absArtifact !== absBuild) continue;
      artifactPaths.push(absArtifact);
    }
    const targetEntry = {
      id: target.id ?? target.name,
      name: target.name,
      type: target.type,
      generatorProvided: target.isGeneratorProvided === true,
      isBundle,
      buildDir: resolve(absBuild, target.paths?.build ?? "."),
      artifacts: artifactPaths,
      dependencies: (target.dependencies ?? []).map((d) => d.id).filter(Boolean),
      generatedOutputs
    };
    allTargets.push(targetEntry);
    if (isBundle) continue;

    for (const absArtifact of artifactPaths) {
      if (target.type === "EXECUTABLE") {
        exeByArtifact.set(absArtifact, targetEntry);
      } else if (target.type === "SHARED_LIBRARY" || target.type === "MODULE_LIBRARY") {
        sharedLibraries.push({ name: target.name, path: absArtifact });
      }
    }
  }

  const prepareSet = new Set(preparePaths.map((p) => resolve(p)));
  for (const key of Object.keys(PREPARE_CACHE_FILENAMES)) {
    if (resolvedCache[key]) prepareSet.add(resolve(resolvedCache[key]));
  }

  const targetNames = new Set();
  const selectedExeIds = new Set();
  const binaryPaths = new Set();
  const candidateGeneratedArgs = new Set();
  const commands = [
    ...tests.map((t) => t.command).filter((cmd) => Array.isArray(cmd) && cmd.length > 0),
    ...parseCtestTestfiles(buildDir)
  ];

  for (const cmd of commands) {
    const candidates = isScriptRunnerCommand(cmd[0]) ? cmd.slice(1) : cmd;
    for (let idx = 0; idx < candidates.length; idx += 1) {
      const rawArg = candidates[idx];
      if (!rawArg) continue;
      const prevFlag = idx > 0 ? candidates[idx - 1] : null;
      const isFlaggedOutput =
        (prevFlag && TEST_OUTPUT_FLAGS.has(prevFlag)) ||
        (rawArg.includes("=") && TEST_OUTPUT_FLAGS.has(rawArg.slice(0, rawArg.indexOf("="))));
      for (const absArg of argCandidatePaths(rawArg, absBuild)) {
        const exeTarget = exeByArtifact.get(absArg);
        if (exeTarget) {
          targetNames.add(exeTarget.name);
          selectedExeIds.add(exeTarget.id);
          binaryPaths.add(absArg);
          continue;
        }
        if (isFlaggedOutput) continue;
        if (isInsideBuildDir(absBuild, absArg) && !prepareSet.has(absArg)) {
          candidateGeneratedArgs.add(absArg);
        }
      }
    }
  }

  // Follow declared codemodel `dependencies` from selected test executables so
  // `add_dependencies(test_exe util_bundle)` targets are selected cleanly across
  // all generators (including Xcode / non-Ninja).
  const targetsById = new Map(allTargets.map((t) => [t.id, t]));
  const visitedDeps = new Set(selectedExeIds);
  const depQueue = [...selectedExeIds];
  while (depQueue.length > 0) {
    const currentId = depQueue.pop();
    const current = targetsById.get(currentId);
    if (!current) continue;
    for (const depId of current.dependencies ?? []) {
      if (visitedDeps.has(depId)) continue;
      visitedDeps.add(depId);
      const depTarget = targetsById.get(depId);
      if (!depTarget || depTarget.isBundle || depTarget.generatorProvided) continue;
      if (depTarget.type === "UTILITY") {
        targetNames.add(depTarget.name);
      }
      depQueue.push(depId);
    }
  }

  const unresolvedGeneratedInputs = new Set();
  if (candidateGeneratedArgs.size > 0) {
    const { producersByPath, declaredBuildOutputs } = resolveBuildOutputProducers(
      candidateGeneratedArgs,
      allTargets,
      absBuild,
      resolvedCache,
      selectedMultiConfig
    );
    for (const path of candidateGeneratedArgs) {
      const producers = producersByPath.get(path);
      if (producers && producers.size > 0) {
        for (const producerName of producers) {
          targetNames.add(producerName);
        }
      } else if (declaredBuildOutputs.has(path)) {
        unresolvedGeneratedInputs.add(path);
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
    testNames,
    configName: selectedMultiConfig,
    unresolvedGeneratedInputs: [...unresolvedGeneratedInputs].sort()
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

function loadCodemodelTargetsForPrepare(buildDir, cache, configName) {
  const reply = readCodemodel(buildDir);
  if (!reply) return { targets: [], selectedMultiConfig: configName ?? null };
  const absBuild = resolve(buildDir);
  const { replyDir, codemodel } = reply;
  const configs = codemodel.configurations ?? [];
  const generator = cache?.CMAKE_GENERATOR ?? "";
  const isMultiConfig =
    configs.length > 1 ||
    Boolean(cache?.CMAKE_CONFIGURATION_TYPES) ||
    MULTI_CONFIG_GENERATOR_RE.test(generator);
  const resolvedConfigName = configName ?? (isMultiConfig ? "Debug" : null);
  const config =
    (resolvedConfigName ? configs.find((c) => c.name === resolvedConfigName) : null) ??
    configs.find((c) => c.name === "Debug") ??
    configs[0];
  const selectedMultiConfig = isMultiConfig ? (config?.name ?? "Debug") : null;

  const targets = [];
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
    const artifacts = (target.artifacts ?? [])
      .map((a) => resolve(absBuild, a.path))
      .filter((absArtifact) => absArtifact.startsWith(`${absBuild}${sep}`) || absArtifact === absBuild);
    targets.push({
      id: target.id ?? target.name,
      name: target.name,
      type: target.type,
      generatorProvided: target.isGeneratorProvided === true,
      isBundle,
      buildDir: resolve(absBuild, target.paths?.build ?? "."),
      artifacts,
      dependencies: (target.dependencies ?? []).map((d) => d.id).filter(Boolean),
      compileGroups: target.compileGroups ?? []
    });
  }
  return { targets, selectedMultiConfig };
}

function collectSelectedTargetsForPrepare(allTargets, selectedTargetNames, ctestCommands, absBuild) {
  const byId = new Map(allTargets.map((t) => [t.id, t]));
  const byName = new Map(allTargets.map((t) => [t.name, t]));
  const exeByArtifact = new Map();
  for (const t of allTargets) {
    if (t.isBundle || t.generatorProvided) continue;
    for (const art of t.artifacts ?? []) {
      exeByArtifact.set(art, t);
    }
  }

  const seedIds = new Set();
  if (selectedTargetNames !== null && selectedTargetNames !== undefined) {
    for (const targetName of selectedTargetNames) {
      const target = byName.get(targetName);
      if (target && !target.isBundle && !target.generatorProvided) {
        seedIds.add(target.id);
      }
    }
  } else {
    for (const cmd of ctestCommands) {
      if (!Array.isArray(cmd) || cmd.length === 0) continue;
      for (const rawArg of cmd) {
        if (!rawArg) continue;
        for (const absArg of argCandidatePaths(rawArg, absBuild)) {
          const matched = exeByArtifact.get(absArg);
          if (matched) seedIds.add(matched.id);
        }
      }
      const baseName = basename(cmd[0]).replace(/\.exe$/i, "");
      const byCmdName = byName.get(baseName);
      if (byCmdName && !byCmdName.isBundle && !byCmdName.generatorProvided) {
        seedIds.add(byCmdName.id);
      }
    }
  }

  const selected = [];
  const visited = new Set(seedIds);
  const queue = [...seedIds];
  while (queue.length > 0) {
    const id = queue.pop();
    const target = byId.get(id);
    if (!target || target.isBundle || target.generatorProvided) continue;
    selected.push(target);
    for (const depId of target.dependencies ?? []) {
      if (visited.has(depId)) continue;
      visited.add(depId);
      queue.push(depId);
    }
  }
  return selected;
}

function compileGroupsMentionPath(target, absBuild, resolvedOut) {
  for (const group of target.compileGroups ?? []) {
    for (const def of group.defines ?? []) {
      if (def?.define && commandMentionsPath(def.define, absBuild, resolvedOut)) return true;
    }
    for (const inc of group.includes ?? []) {
      if (inc?.path && resolve(absBuild, inc.path) === resolvedOut) return true;
    }
    for (const frag of group.compileCommandFragments ?? []) {
      if (frag?.fragment && commandMentionsPath(frag.fragment, absBuild, resolvedOut)) return true;
    }
  }
  return false;
}

function collectSelectedNinjaNodes(ninja, selectedTargets, allTargets, selectedTargetNames, ctestCommands, absBuild, selectedMultiConfig) {
  const selectedSet = new Set(selectedTargets);
  const unselectedRoots = new Set();
  for (const target of allTargets) {
    if (selectedSet.has(target)) continue;
    for (const root of buildTargetRootNodes(target, absBuild, selectedMultiConfig)) {
      unselectedRoots.add(root);
    }
  }

  const startNodes = new Set();
  for (const target of selectedTargets) {
    for (const root of buildTargetRootNodes(target, absBuild, selectedMultiConfig)) {
      if (ninja.depsByNode.has(root) || ninja.varsByNode.has(root)) {
        startNodes.add(root);
      }
    }
  }

  // When codemodel is absent, seed Ninja traversal from explicit target names or CTest command targets.
  if (startNodes.size === 0) {
    const fallbackNames = new Set();
    if (selectedTargetNames) {
      for (const n of selectedTargetNames) fallbackNames.add(n);
    } else {
      for (const cmd of ctestCommands) {
        if (!Array.isArray(cmd) || cmd.length === 0) continue;
        const rel = toPosix(relative(absBuild, resolve(absBuild, cmd[0])));
        if (rel && !rel.startsWith("..") && !isAbsolute(rel)) fallbackNames.add(rel);
        fallbackNames.add(basename(cmd[0]).replace(/\.exe$/i, ""));
      }
    }
    for (const n of fallbackNames) {
      const candidates = [n, `CMakeFiles/${n}`];
      if (selectedMultiConfig) {
        candidates.push(`${n}:${selectedMultiConfig}`, `CMakeFiles/${n}-${selectedMultiConfig}`);
      }
      for (const c of candidates) {
        if (ninja.depsByNode.has(c) || ninja.varsByNode.has(c)) startNodes.add(c);
      }
    }
  }

  const visited = new Set();
  const queue = [...startNodes];
  while (queue.length > 0) {
    const node = queue.pop();
    if (visited.has(node)) continue;
    visited.add(node);
    for (const dep of ninja.depsByNode.get(node) ?? []) {
      if (!startNodes.has(dep) && unselectedRoots.has(dep)) continue;
      if (!visited.has(dep)) queue.push(dep);
    }
  }
  return visited;
}

/**
 * Return only the `prepare` steps actually consumed by `name`'s selected CMake
 * targets (via Ninja/Make build rules or codemodel `compileGroups`) or CTest
 * test arguments, never merely by unused `CMakeCache.txt` `FILEPATH` entries.
 */
export function selectPrepareItemsForBuild(
  name,
  buildDir,
  ctestCommands = [],
  { cache = readCache(buildDir), selectedTargetNames = null, configName = null } = {}
) {
  if (!cache) return [];
  const absBuild = resolve(buildDir);
  const allCommands = [...ctestCommands, ...parseCtestTestfiles(buildDir)];
  const ctestArgPaths = new Set();
  for (const cmd of allCommands) {
    if (!Array.isArray(cmd)) continue;
    for (const rawArg of cmd) {
      if (!rawArg) continue;
      for (const absArg of argCandidatePaths(rawArg, absBuild)) {
        ctestArgPaths.add(absArg);
      }
    }
  }

  const { targets: allTargets, selectedMultiConfig } = loadCodemodelTargetsForPrepare(buildDir, cache, configName);
  const resolvedConfig = selectedMultiConfig ?? detectMultiConfigName(buildDir, cache);
  const selectedTargets = collectSelectedTargetsForPrepare(allTargets, selectedTargetNames, allCommands, absBuild);

  const generator = cache?.CMAKE_GENERATOR ?? "";
  const isNinja = /Ninja/.test(generator) || existsSync(join(absBuild, "build.ninja"));
  const ninja = isNinja ? parseNinjaBuildFiles(absBuild, resolvedConfig) : null;
  const selectedNinjaNodes = ninja
    ? collectSelectedNinjaNodes(ninja, selectedTargets, allTargets, selectedTargetNames, allCommands, absBuild, resolvedConfig)
    : null;

  const makeRuleTexts = [];
  if (!isNinja && /Makefiles/.test(generator)) {
    for (const target of selectedTargets) {
      for (const fileName of ["build.make", "flags.make"]) {
        const filePath = join(target.buildDir, "CMakeFiles", `${target.name}.dir`, fileName);
        if (existsSync(filePath)) {
          makeRuleTexts.push(readFileSync(filePath, "utf8"));
        }
      }
    }
  }

  const isConsumedByBuild = (resolvedOut) => {
    if (ctestArgPaths.has(resolvedOut)) return true;
    for (const target of selectedTargets) {
      if (compileGroupsMentionPath(target, absBuild, resolvedOut)) return true;
    }
    if (ninja && selectedNinjaNodes) {
      for (const node of selectedNinjaNodes) {
        if (resolve(absBuild, node) === resolvedOut) return true;
        for (const val of ninja.varsByNode.get(node) ?? []) {
          if (commandMentionsPath(val, absBuild, resolvedOut)) return true;
        }
      }
    }
    for (const text of makeRuleTexts) {
      if (commandMentionsPath(text, absBuild, resolvedOut)) return true;
    }
    return false;
  };

  const selected = [];
  for (const item of collectPrepareItems(name)) {
    const outPath = cache[item.cacheVar];
    if (!outPath) continue;
    const resolvedOut = resolve(outPath);
    if (isConsumedByBuild(resolvedOut)) {
      selected.push(item);
    }
  }
  return selected;
}

export function ensurePrepareArtifacts(
  name,
  buildDir,
  root = repoRoot,
  { ctestCommands = [], cache = readCache(buildDir), selectedTargetNames = null, configName = null, runProcess = spawnSync } = {}
) {
  const executed = [];
  if (!cache) return executed;
  for (const item of selectPrepareItemsForBuild(name, buildDir, ctestCommands, { cache, selectedTargetNames, configName })) {
    const outPath = cache[item.cacheVar];
    if (!outPath) continue;
    const scriptPath = join(root, item.script);
    if (!existsSync(scriptPath)) continue;
    const resolvedOut = resolve(outPath);
    mkdirSync(dirname(resolvedOut), { recursive: true });
    const res = runProcess("node", [scriptPath, resolvedOut, ...(item.args ?? [])], {
      cwd: root,
      encoding: "utf8",
      timeout: 180_000
    });
    if (res.error || res.signal || res.status !== 0) {
      const detail = res.error?.message || res.signal || res.stderr?.trim() || res.stdout?.trim() || res.status;
      throw new Error(`prepare step ${item.script} failed: ${detail}`);
    }
    executed.push(item.cacheVar);
  }
  return executed;
}

function formatSubprocessFailure(label, res) {
  const parts = [];
  if (res.error) parts.push(res.error.message);
  if (res.signal) parts.push(`signal ${res.signal}`);
  if (res.status !== null && res.status !== undefined && res.status !== 0) parts.push(`exit ${res.status}`);
  const detail = (res.stderr || res.stdout || "").trim().slice(-400);
  if (detail) parts.push(detail);
  return `${label} failed: ${parts.join(": ") || "unknown error"}`;
}

/**
 * Merge `.profraw` files with `llvm-profdata`, export LCOV via `llvm-cov`,
 * filter to native source files, and atomically publish `lcovPath`.
 */
export function exportCoverageFromProfraw({
  profrawFiles,
  existingBinaries,
  tools,
  profdataFile,
  lcovPath,
  root = repoRoot,
  runProcess = spawnSync
}) {
  if (profrawFiles.length === 0) {
    return { ok: false, stage: "cov-export-failed", error: "No .profraw profile files produced by CTest run" };
  }
  if (existingBinaries.length === 0) {
    return { ok: false, stage: "cov-export-failed", error: "No instrumented binaries found for llvm-cov export" };
  }

  const merge = runProcess(
    tools.profdata.command,
    [...tools.profdata.argsPrefix, "merge", "-sparse", ...profrawFiles, "-o", profdataFile],
    { cwd: root, encoding: "utf8", timeout: 120_000 }
  );
  const profdataNonEmpty = existsSync(profdataFile) && statSync(profdataFile).size > 0;
  if (merge.error || merge.signal || merge.status !== 0 || !profdataNonEmpty) {
    return {
      ok: false,
      stage: "profdata-failed",
      error: !profdataNonEmpty && !merge.error && !merge.signal && merge.status === 0
        ? `llvm-profdata merge wrote empty or missing ${profdataFile}`
        : formatSubprocessFailure("llvm-profdata merge", merge)
    };
  }

  const covArgs = [
    ...tools.cov.argsPrefix,
    "export",
    "--format=lcov",
    `--instr-profile=${profdataFile}`,
    existingBinaries[0],
    ...existingBinaries.slice(1).flatMap((bin) => ["-object", bin]),
    "--ignore-filename-regex=(^|/)(\\.code-health|_deps|third_party|vendor|[Tt]ests?|[Uu]nittests?)/"
  ];
  const exported = runProcess(tools.cov.command, covArgs, {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 256 * 1024 * 1024
  });
  if (exported.error || exported.signal || exported.status !== 0 || !exported.stdout) {
    return {
      ok: false,
      stage: "cov-export-failed",
      error: !exported.stdout && !exported.error && !exported.signal && exported.status === 0
        ? "llvm-cov export produced empty stdout"
        : formatSubprocessFailure("llvm-cov export", exported)
    };
  }

  const filtered = relativizeAndFilterNativeLcov(exported.stdout, root);
  if (!filtered) {
    return {
      ok: false,
      stage: "cov-export-failed",
      error: "llvm-cov export produced no native source coverage records after filtering"
    };
  }

  const tmpPath = `${lcovPath}.tmp`;
  mkdirSync(dirname(lcovPath), { recursive: true });
  try {
    writeFileSync(tmpPath, filtered);
    if (!existsSync(tmpPath) || statSync(tmpPath).size === 0) {
      throw new Error(`Failed to write non-empty LCOV file ${tmpPath}`);
    }
    renameSync(tmpPath, lcovPath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    return { ok: false, stage: "cov-export-failed", error: error.message };
  }

  return { ok: true, lcovPath };
}

/**
 * Resolve which native CMake projects must be configured and run for `names`.
 * Explicit `--packages` selections map `partOf` children onto their parent project
 * once, while keeping the requested package names as the report scope.
 */
export function resolveCoverageBuildPlan(names, { explicitPackages = false } = {}) {
  const buildTargets = [];
  const seenTargets = new Set();
  const childrenByParent = new Map();
  const skippedChildren = [];

  for (const name of names) {
    const parent = projectConfig(name).partOf;
    if (parent) {
      if (explicitPackages) {
        if (!seenTargets.has(parent)) {
          seenTargets.add(parent);
          buildTargets.push(parent);
        }
        const list = childrenByParent.get(parent) ?? [];
        list.push(name);
        childrenByParent.set(parent, list);
      } else {
        skippedChildren.push({ name, parent });
      }
      continue;
    }
    if (!seenTargets.has(name)) {
      seenTargets.add(name);
      buildTargets.push(name);
    }
  }

  return { buildTargets, childrenByParent, skippedChildren };
}

function clearPackageLcov(workDir, name) {
  const lcovPath = join(workDir, "coverage", `${name}.lcov`);
  rmSync(lcovPath, { force: true });
  rmSync(`${lcovPath}.tmp`, { force: true });
}

function runNativePackageCoverage(name, options) {
  const pkgDir = join(repoRoot, "native", name);
  const cmakePath = join(pkgDir, "CMakeLists.txt");
  const config = projectConfig(name);

  clearPackageLcov(options.workDir, name);

  if (!existsSync(cmakePath)) {
    return { status: "no-tests", durationMs: 0 };
  }
  if (!options.explicitPackages && config.partOf) {
    return { status: "covered-by-parent", parent: config.partOf, durationMs: 0 };
  }

  const buildDir = join(options.workDir, "builds", name);
  const profrawDir = join(options.workDir, "profraw", name);
  const queryDir = join(buildDir, ".cmake", "api", "v1", "query", "client-codehealth");
  const lcovPath = join(options.workDir, "coverage", `${name}.lcov`);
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
      return { status: "timeout", stage: "configure", durationMs: Date.now() - started, error: "CMake configure timed out" };
    }
    if (cfg.error || cfg.signal || cfg.status !== 0) {
      return {
        status: "error",
        stage: "configure",
        durationMs: Date.now() - started,
        error: formatSubprocessFailure("cmake configure", cfg)
      };
    }

    const cache = readCache(buildDir) ?? {};
    const compilerError = validateCoverageCompiler(cache, buildDir);
    if (compilerError) {
      return {
        status: "error",
        stage: "configure",
        durationMs: Date.now() - started,
        error: compilerError
      };
    }

    const detectedConfig = detectMultiConfigName(buildDir, cache);
    const ctestProbeArgs = ["--test-dir", buildDir, ...(detectedConfig ? ["-C", detectedConfig] : []), "--show-only=json-v1"];
    const ctestProbe = spawnSync("ctest", ctestProbeArgs, {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 30_000
    });
    if (ctestProbe.error || ctestProbe.signal || ctestProbe.status !== 0) {
      return {
        status: "error",
        stage: "ctest-probe",
        durationMs: Date.now() - started,
        error: formatSubprocessFailure("ctest probe", ctestProbe)
      };
    }

    const ctestJson = JSON.parse(ctestProbe.stdout || "{}");
    const { targetNames, binaryPaths, testNames, configName, unresolvedGeneratedInputs } = selectCtestTargetsFromFileApi(
      buildDir,
      ctestJson,
      {
        cache,
        configName: detectedConfig
      }
    );
    if (unresolvedGeneratedInputs.length > 0) {
      return {
        status: "error",
        stage: "ctest-probe",
        durationMs: Date.now() - started,
        error: `Unresolved generated CTest input(s) with no CMake producer target: ${unresolvedGeneratedInputs.join(", ")}`
      };
    }
    if (targetNames.length === 0 || testNames.length === 0) {
      return { status: "no-tests", durationMs: Date.now() - started };
    }

    const buildConfig = configName ?? detectedConfig;
    const ctestCommands = [
      ...(ctestJson?.tests ?? []).map((t) => t.command).filter((cmd) => Array.isArray(cmd) && cmd.length > 0),
      ...parseCtestTestfiles(buildDir)
    ];
    ensurePrepareArtifacts(name, buildDir, repoRoot, {
      ctestCommands,
      cache,
      selectedTargetNames: targetNames,
      configName: buildConfig
    });

    const buildArgs = [
      "--build",
      buildDir,
      ...(buildConfig ? ["--config", buildConfig] : []),
      "--target",
      ...targetNames,
      `-j${options.jobs}`
    ];
    const build = spawnSync("cmake", buildArgs, {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: options.timeoutMs,
      maxBuffer: 64 * 1024 * 1024
    });
    if (build.error?.code === "ETIMEDOUT") {
      return { status: "timeout", stage: "build", durationMs: Date.now() - started, error: "CMake build timed out" };
    }
    if (build.error || build.signal || build.status !== 0) {
      return {
        status: "error",
        stage: "build",
        durationMs: Date.now() - started,
        error: formatSubprocessFailure("cmake build", build)
      };
    }

    rmSync(profrawDir, { recursive: true, force: true });
    mkdirSync(profrawDir, { recursive: true });

    const ctestArgs = ["--test-dir", buildDir, ...(buildConfig ? ["-C", buildConfig] : []), "--output-on-failure"];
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
    let status = testRun.error?.code === "ETIMEDOUT" ? "timeout" : !testRun.error && !testRun.signal && testRun.status === 0 ? "pass" : "fail";
    let stage = status === "pass" ? undefined : "ctest";
    let error = status === "fail" ? ctestOut.trim().slice(-400) : status === "timeout" ? "CTest timed out" : undefined;

    const profrawFiles = readdirSync(profrawDir)
      .filter((f) => f.endsWith(".profraw"))
      .map((f) => join(profrawDir, f));
    const existingBinaries = binaryPaths.filter((p) => existsSync(p));
    const tools = resolveLlvmTools(cache, process.env, process.platform, buildDir);
    const profdataFile = join(profrawDir, "merged.profdata");
    const exported = exportCoverageFromProfraw({
      profrawFiles,
      existingBinaries,
      tools,
      profdataFile,
      lcovPath,
      root: repoRoot
    });

    if (!exported.ok) {
      if (status === "pass") {
        status = "error";
        stage = exported.stage;
        error = exported.error;
      } else {
        error = error ? `${error}\n${exported.error}` : exported.error;
      }
    }

    return {
      status,
      ...(stage ? { stage } : {}),
      durationMs,
      ...counts,
      ...(error ? { error } : {}),
      ...(exported.ok ? { lcovPath } : {})
    };
  } catch (error) {
    return {
      status: "error",
      stage: "failed",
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

  const plan = resolveCoverageBuildPlan(names, { explicitPackages });
  for (const name of [...new Set([...names, ...plan.buildTargets])]) {
    clearPackageLcov(options.workDir, name);
  }

  for (const skipped of plan.skippedChildren) {
    const outcome = { status: "covered-by-parent", parent: skipped.parent, durationMs: 0 };
    writeFileSync(join(options.workDir, "tests", `${skipped.name}.json`), `${JSON.stringify(outcome)}\n`);
  }

  console.error(
    `code-health-native: running coverage for ${plan.buildTargets.length} native build(s): ${plan.buildTargets.join(", ")}`
  );
  let hasFailures = false;
  const publishedLcovFiles = [];
  for (const target of plan.buildTargets) {
    const outcome = runNativePackageCoverage(target, { ...options, explicitPackages });
    const { lcovPath: publishedLcov, ...storedOutcome } = outcome;
    if (publishedLcov && existsSync(publishedLcov)) {
      publishedLcovFiles.push(publishedLcov);
    }
    writeFileSync(join(options.workDir, "tests", `${target}.json`), `${JSON.stringify(storedOutcome)}\n`);
    console.error(`code-health-native: ${target} -> ${outcome.status} (${(outcome.durationMs / 1000).toFixed(1)}s)`);
    if (FAILING_STATUSES.has(outcome.status)) {
      hasFailures = true;
    }
    for (const child of plan.childrenByParent.get(target) ?? []) {
      const childOutcome = FAILING_STATUSES.has(outcome.status)
        ? {
            status: outcome.status,
            parent: target,
            ...(outcome.stage ? { stage: outcome.stage } : {}),
            durationMs: outcome.durationMs,
            error: `via native/${target}: ${outcome.error ?? outcome.status}`
          }
        : { status: "covered-by-parent", parent: target, durationMs: 0 };
      writeFileSync(join(options.workDir, "tests", `${child}.json`), `${JSON.stringify(childOutcome)}\n`);
    }
  }
  return { exitCode: hasFailures ? 1 : 0, publishedLcovFiles };
}

export function loadMergedCoverage(options, root = repoRoot) {
  const merged = new Map();
  if (Array.isArray(options.lcovFiles)) {
    for (const file of options.lcovFiles) {
      if (!existsSync(file)) continue;
      mergeLcovRecords(merged, parseAbsoluteLcov(readFileSync(file, "utf8"), root));
    }
  } else {
    const covDir = join(options.workDir, "coverage");
    if (existsSync(covDir)) {
      for (const entry of readdirSync(covDir)) {
        if (!entry.endsWith(".lcov")) continue;
        mergeLcovRecords(merged, parseAbsoluteLcov(readFileSync(join(covDir, entry), "utf8"), root));
      }
    }
  }
  for (const extra of options.lcov ?? []) {
    const abs = resolve(root, extra);
    if (!existsSync(abs)) {
      throw new Error(`LCOV file not found: ${extra}`);
    }
    const loaded = loadLcov([abs], root);
    const filtered = new Map();
    for (const [absFile, record] of loaded) {
      const relPath = toPosix(relative(root, absFile));
      if (isNativeSourceFile(relPath)) {
        filtered.set(absFile, record);
      }
    }
    mergeLcovRecords(merged, filtered);
  }
  return merged;
}

function parseAbsoluteLcov(text, root) {
  const out = new Map();
  for (const [sf, record] of parseLcov(text)) {
    const abs = isAbsolute(sf) ? sf : resolve(root, sf);
    const relPath = toPosix(relative(root, abs));
    if (isNativeSourceFile(relPath)) {
      out.set(abs, record);
    }
  }
  return out;
}

/** Resolve the coverage build directory with `compile_commands.json` for a package (or its `partOf` parent). */
export function resolveCompileCommandsBuildDir(name, workDir) {
  if (!workDir) return null;
  const owner = projectConfig(name).partOf ?? name;
  const candidates = [join(workDir, "builds", owner)];
  if (owner !== name) {
    candidates.push(join(workDir, "builds", name));
  }
  return candidates.find((dir) => existsSync(join(dir, "compile_commands.json"))) ?? null;
}

function readTestOutcome(name, workDir) {
  const path = join(workDir, "tests", `${name}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { status: "not-run", durationMs: 0 };
}

export function measureNativePackage(name, records, options, root = repoRoot) {
  const files = nativePackageSourceFiles(name, root);
  const tests = readTestOutcome(name, options.workDir);
  const hasCoverage = files.some((file) => records.has(file));

  let sloc = 0;
  const byRule = {};
  const functions = [];

  let tidyEntriesByFile = null;
  if (options.complexity === "clang-tidy") {
    const cppOnly = files.filter((f) => /\.(?:c|cc|cpp|cxx|mm)$/.test(f));
    const buildDir = resolveCompileCommandsBuildDir(name, options.workDir);
    const parsed = functionsInCppFiles(cppOnly, root, buildDir ? { build: buildDir } : {});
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
    const relPath = toPosix(relative(root, file));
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
  const scoredByCrap = functions.filter((fn) => fn.crap !== null).sort((a, b) => b.crap - a.crap);
  const worstExact = scoredByCrap[0] ?? null;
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
      max: worstExact ? worstExact.crap : null,
      worst: scoredByCrap.slice(0, 8).map(pick)
    },
    mostComplex: [...functions].sort((a, b) => b.complexity - a.complexity).slice(0, 8).map(pick),
    rules: { total: rulesTotal, byRule },
    tests,
    score,
    grade: grade(score)
  };
}

/** Find the worst unrounded CRAP violation above `threshold`, or `null` when compliant. */
export function findCrapThresholdViolation(packages, threshold) {
  if (threshold === null || threshold === undefined) return null;
  let worst = null;
  for (const pkg of packages) {
    const exactMax = pkg.crap?.max ?? pkg.crap?.worst?.[0]?.crap ?? null;
    if (exactMax === null || exactMax <= threshold) continue;
    const top = pkg.crap?.worst?.[0];
    if (!worst || exactMax > worst.exactCrap) {
      worst = {
        exactCrap: exactMax,
        displayCrap: round1(exactMax),
        name: top?.name ?? pkg.name,
        file: top?.file ?? `native/${pkg.name}`,
        line: top?.line ?? 1
      };
    }
  }
  return worst;
}

/** Format a threshold violation using the exact unrounded CRAP value. */
export function formatCrapThresholdViolation(violation, threshold) {
  return `CRAP threshold exceeded: ${String(violation.exactCrap)} > ${threshold} (${violation.name} at ${violation.file}:${violation.line})`;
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
    failing: packages.filter((pkg) => FAILING_STATUSES.has(pkg.tests.status)).length,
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

function reportCommand(options, { publishedLcovFiles } = {}) {
  const names = selectPackages(options);
  const out = resolve(repoRoot, options.out ?? join(options.workDir, "site"));
  const records = loadMergedCoverage(
    Array.isArray(publishedLcovFiles) ? { ...options, lcovFiles: publishedLcovFiles } : options
  );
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
    const violation = findCrapThresholdViolation(packages, options.threshold);
    if (violation) {
      process.stderr.write(`${formatCrapThresholdViolation(violation, options.threshold)}\n`);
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
    return coverageCommand(options).exitCode;
  }
  if (options.command === "run" && !options.noCoverage) {
    const covResult = coverageCommand(options);
    const repStatus = reportCommand(options, { publishedLcovFiles: covResult.publishedLcovFiles });
    return repStatus !== 0 ? repStatus : covResult.exitCode;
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
