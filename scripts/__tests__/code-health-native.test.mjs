import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { renderDashboard } from "../code-health.mjs";
import { parseLcov } from "../crap-score.mjs";
import {
  appendNativeHistory,
  buildNativeConfigureArgs,
  detectMultiConfigName,
  ensurePrepareArtifacts,
  exportCoverageFromProfraw,
  findCrapThresholdViolation,
  formatCrapThresholdViolation,
  loadMergedCoverage,
  measureNativePackage,
  mergeLcovRecords,
  nativeHealthScore,
  nativeRepoTotals,
  parseArgs,
  parseCtestCounts,
  parseOpenStepPlistObjects,
  relativizeAndFilterNativeLcov,
  resolveCompileCommandsBuildDir,
  resolveCoverageBuildPlan,
  resolveCoverageCompilers,
  resolveLlvmTools,
  selectCtestTargetsFromFileApi,
  selectPrepareItemsForBuild,
  summaryMarkdownNative,
  validateCoverageCompiler
} from "../code-health-native.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tempDirs = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("parseArgs", () => {
  it("defaults to run command and parses flags cleanly", () => {
    expect(parseArgs([])).toMatchObject({ command: "run", packages: [], noCoverage: false, complexity: "parser" });
    expect(
      parseArgs([
        "report",
        "--packages",
        "core,net",
        "--shard",
        "1/3",
        "--no-coverage",
        "--complexity",
        "clang-tidy",
        "--jobs",
        "4",
        "--threshold",
        "30",
        "--json"
      ])
    ).toMatchObject({
      command: "report",
      packages: ["core", "net"],
      shard: { index: 1, count: 3 },
      noCoverage: true,
      complexity: "clang-tidy",
      jobs: 4,
      threshold: 30,
      json: true
    });
    expect(() => parseArgs(["bogus"])).toThrow(/Unknown command/);
    expect(() => parseArgs(["--unknown"])).toThrow(/Unknown or incomplete/);
  });
});

describe("nativeHealthScore and nativeRepoTotals", () => {
  it("weights line coverage, simple functions share, and CRAP <= 30 share", () => {
    expect(nativeHealthScore({ lineCoverage: 100, simpleShare: 100, lowCrapShare: 100 })).toBe(100);
    expect(nativeHealthScore({ lineCoverage: null, simpleShare: 100, lowCrapShare: 100 })).toBe(60);
    expect(nativeHealthScore({ lineCoverage: 50, simpleShare: 80, lowCrapShare: 60 })).toBe(62);
    expect(nativeHealthScore({ lineCoverage: 0, simpleShare: 0, lowCrapShare: 0 })).toBe(0);
  });

  it("pools coverage hits and weights headline score by SLOC", () => {
    const totals = nativeRepoTotals([
      {
        name: "a",
        files: 2,
        sloc: 100,
        functions: 10,
        score: 40,
        complexity: { total: 20, complex: 1, mean: 2 },
        coverage: { lines: 20, linesFound: 100, linesHit: 20, branchesFound: 10, branchesHit: 2 },
        crap: { over: 1 },
        rules: { total: 2, byRule: { "native-rules #12": 2 } },
        tests: { status: "pass" }
      },
      {
        name: "b",
        files: 4,
        sloc: 300,
        functions: 30,
        score: 80,
        complexity: { total: 60, complex: 0, mean: 2 },
        coverage: { lines: 100, linesFound: 300, linesHit: 300, branchesFound: 10, branchesHit: 8 },
        crap: { over: 0 },
        rules: { total: 1, byRule: { "native-rules #2": 1 } },
        tests: { status: "fail" }
      }
    ]);
    expect(totals.lineCoverage).toBe(80);
    expect(totals.branchCoverage).toBe(50);
    expect(totals.rules).toBe(3);
    expect(totals.failing).toBe(1);
    expect(totals.score).toBe(70);
  });
});

describe("LCOV filtering and merging", () => {
  it("rewrites paths relative to repo root and drops external/test files", () => {
    const raw = [
      `SF:${join(root, "native/core/src/lane.cpp")}`,
      "DA:1,3",
      "BRDA:2,0,0,1",
      "end_of_record",
      `SF:${join(root, "native/core/tests/tst_core.cpp")}`,
      "DA:1,1",
      "end_of_record",
      "SF:/opt/homebrew/include/fmt/format.h",
      "DA:1,1",
      "end_of_record"
    ].join("\n");

    const filtered = relativizeAndFilterNativeLcov(raw, root);
    expect(filtered).toContain("SF:native/core/src/lane.cpp");
    expect(filtered).not.toContain("tst_core.cpp");
    expect(filtered).not.toContain("/opt/homebrew");
  });

  it("merges overlapping LCOV records taking max hit counts per line and branch", () => {
    const a = parseLcov("SF:native/core/include/x.h\nDA:10,0\nDA:11,1\nBRDA:12,0,0,0\nend_of_record\n");
    const b = parseLcov("SF:native/core/include/x.h\nDA:10,2\nDA:11,0\nBRDA:12,0,0,3\nend_of_record\n");
    const merged = new Map();
    mergeLcovRecords(merged, a);
    mergeLcovRecords(merged, b);
    const rec = merged.get("native/core/include/x.h");
    expect(rec.lines.get(10)).toBe(1);
    expect(rec.lines.get(11)).toBe(1);
    expect(rec.branches.get(12).get("0,0")).toBe(1);
  });
});

function writeMockVersionScript(filePath, versionText) {
  writeFileSync(filePath, `#!/bin/sh\necho '${versionText}'\n`);
  chmodSync(filePath, 0o755);
}

describe("resolveLlvmTools and configure args", () => {
  it("matches AppleClang to xcrun, validates LLVM major versions on all pairs, and stays deterministic regardless of host PATH (CHN-10, CHN3-3, CHN3-14)", () => {
    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER_ID: "AppleClang", CMAKE_CXX_COMPILER: "/usr/bin/c++" }, {}, "darwin")).toEqual({
      profdata: { command: "xcrun", argsPrefix: ["llvm-profdata"] },
      cov: { command: "xcrun", argsPrefix: ["llvm-cov"] }
    });

    const unversionedDir = makeTempDir("llvm-unver-");
    const unverProf = join(unversionedDir, "llvm-profdata");
    const unverCov = join(unversionedDir, "llvm-cov");
    writeMockVersionScript(unverProf, "LLVM version 18.1.3");
    writeMockVersionScript(unverCov, "LLVM version 18.1.3");
    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER: join(unversionedDir, "clang++") }, {}, "darwin")).toEqual({
      profdata: { command: unverProf, argsPrefix: [] },
      cov: { command: unverCov, argsPrefix: [] }
    });

    // When clang++-18 sits beside generic unversioned llvm-profdata/llvm-cov AND runnable version-18 tools, pick version-18.
    const bothDir = makeTempDir("llvm-both-");
    writeMockVersionScript(join(bothDir, "llvm-profdata"), "LLVM version 16.0.6");
    writeMockVersionScript(join(bothDir, "llvm-cov"), "LLVM version 16.0.6");
    writeMockVersionScript(join(bothDir, "llvm-profdata-18"), "LLVM version 18.1.3");
    writeMockVersionScript(join(bothDir, "llvm-cov-18"), "LLVM version 18.1.3");
    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(bothDir, "clang++-18") }, {}, "linux")).toEqual({
      profdata: { command: join(bothDir, "llvm-profdata-18"), argsPrefix: [] },
      cov: { command: join(bothDir, "llvm-cov-18"), argsPrefix: [] }
    });

    // CHN3-3 & CHN4-10: empty non-executable `llvm-*-18` siblings must NOT beat valid LLVM 18 explicit/PATH tools
    // (inject BOTH commandExists and readVersion so host PATH llvm-*-18 cannot leak into this fixture).
    const emptySibDir = makeTempDir("llvm-empty-sib-");
    writeFileSync(join(emptySibDir, "llvm-profdata-18"), "");
    writeFileSync(join(emptySibDir, "llvm-cov-18"), "");
    const validEnvDir = makeTempDir("llvm-valid-18-");
    const validProf18 = join(validEnvDir, "llvm-profdata");
    const validCov18 = join(validEnvDir, "llvm-cov");
    writeMockVersionScript(validProf18, "LLVM version 18.1.8");
    writeMockVersionScript(validCov18, "LLVM version 18.1.8");
    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(emptySibDir, "clang++-18") },
        { LLVM_PROFDATA: validProf18, LLVM_COV: validCov18 },
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === validProf18 || cmd === validCov18,
          readVersion: (cmd) => (cmd === validProf18 || cmd === validCov18 ? "LLVM version 18.1.8" : null)
        }
      )
    ).toEqual({
      profdata: { command: validProf18, argsPrefix: [] },
      cov: { command: validCov18, argsPrefix: [] }
    });

    // CHN3-3: runnable `llvm-*-18` siblings reporting wrong LLVM major (16) must NOT beat valid LLVM 18 env/PATH tools.
    const wrongMajorDir = makeTempDir("llvm-wrong-major-");
    const badProf18 = join(wrongMajorDir, "llvm-profdata-18");
    const badCov18 = join(wrongMajorDir, "llvm-cov-18");
    writeMockVersionScript(badProf18, "LLVM version 16.0.6");
    writeMockVersionScript(badCov18, "LLVM version 16.0.6");
    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(wrongMajorDir, "clang++-18") },
        { LLVM_PROFDATA: validProf18, LLVM_COV: validCov18 },
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === badProf18 || cmd === badCov18 || cmd === validProf18 || cmd === validCov18,
          readVersion: (cmd) => {
            if (cmd === badProf18 || cmd === badCov18) return "LLVM version 16.0.6";
            if (cmd === validProf18 || cmd === validCov18) return "LLVM version 18.1.8";
            return null;
          }
        }
      )
    ).toEqual({
      profdata: { command: validProf18, argsPrefix: [] },
      cov: { command: validCov18, argsPrefix: [] }
    });

    // CHN3-3: runnable PATH `llvm-*-18` reporting wrong major (16) must NOT beat valid LLVM 18 unversioned PATH tools.
    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(emptySibDir, "clang++-18") },
        {},
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === "llvm-profdata-18" || cmd === "llvm-cov-18" || cmd === "llvm-profdata" || cmd === "llvm-cov",
          readVersion: (cmd) => {
            if (cmd === "llvm-profdata-18" || cmd === "llvm-cov-18") return "LLVM version 16.0.6";
            if (cmd === "llvm-profdata" || cmd === "llvm-cov") return "LLVM version 18.1.8";
            return null;
          }
        }
      )
    ).toEqual({
      profdata: { command: "llvm-profdata", argsPrefix: [] },
      cov: { command: "llvm-cov", argsPrefix: [] }
    });

    // CHN2-5 & CHN3-14: generic-only dir beside clang++-18 with fully isolated `readVersion` mocks.
    const genericOnlyDir = makeTempDir("llvm-generic-only-");
    const mockProf16 = join(genericOnlyDir, "llvm-profdata");
    const mockCov16 = join(genericOnlyDir, "llvm-cov");
    writeMockVersionScript(mockProf16, "LLVM version 16.0.6");
    writeMockVersionScript(mockCov16, "LLVM version 16.0.6");

    // 1. When llvm-*-18 on PATH reports major 18, prefer it over mismatched version-16 sibling.
    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(genericOnlyDir, "clang++-18") },
        {},
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === "llvm-profdata-18" || cmd === "llvm-cov-18",
          readVersion: (cmd) => {
            if (cmd === "llvm-profdata-18" || cmd === "llvm-cov-18") return "LLVM version 18.1.3";
            if (cmd === mockProf16 || cmd === mockCov16) return "LLVM version 16.0.6";
            return null;
          }
        }
      )
    ).toEqual({
      profdata: { command: "llvm-profdata-18", argsPrefix: [] },
      cov: { command: "llvm-cov-18", argsPrefix: [] }
    });

    // 2. When llvm-*-18 is missing on PATH, verify real executable sibling --version major match (version 18).
    const matchingSiblingDir = makeTempDir("llvm-match-18-");
    const mockProf18 = join(matchingSiblingDir, "llvm-profdata");
    const mockCov18 = join(matchingSiblingDir, "llvm-cov");
    writeMockVersionScript(mockProf18, "LLVM version 18.1.3");
    writeMockVersionScript(mockCov18, "LLVM version 18.1.3");
    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(matchingSiblingDir, "clang++-18") },
        {},
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === mockProf18 || cmd === mockCov18,
          readVersion: (cmd) => (cmd === mockProf18 || cmd === mockCov18 ? "LLVM version 18.1.3" : null)
        }
      )
    ).toEqual({
      profdata: { command: mockProf18, argsPrefix: [] },
      cov: { command: mockCov18, argsPrefix: [] }
    });

    // 3. When explicit env.LLVM_* matches major version 18, pick it over mismatched version-16 sibling.
    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(genericOnlyDir, "clang++-18") },
        { LLVM_PROFDATA: mockProf18, LLVM_COV: mockCov18 },
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === mockProf18 || cmd === mockCov18,
          readVersion: (cmd) => {
            if (cmd === mockProf18 || cmd === mockCov18) return "LLVM version 18.1.3";
            if (cmd === mockProf16 || cmd === mockCov16) return "LLVM version 16.0.6";
            return null;
          }
        }
      )
    ).toEqual({
      profdata: { command: mockProf18, argsPrefix: [] },
      cov: { command: mockCov18, argsPrefix: [] }
    });

    // 4. CHN3-14: when no version-18 tool exists anywhere (host PATH isolated via mock readVersion),
    // fall back deterministically to the runnable sibling rather than unrunnable bare llvm-*-18.
    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(genericOnlyDir, "clang++-18") },
        {},
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === mockProf16 || cmd === mockCov16,
          readVersion: (cmd) => (cmd === mockProf16 || cmd === mockCov16 ? "LLVM version 16.0.6" : null)
        }
      )
    ).toEqual({
      profdata: { command: mockProf16, argsPrefix: [] },
      cov: { command: mockCov16, argsPrefix: [] }
    });

    // 5. CHN4-9: mismatched versioned fallback (`llvm-profdata-18` major 16 + `llvm-cov-18` major 12) must lose to
    // coherent unversioned `16/16`, and incompatible/missing-only tools must throw a diagnostic error.
    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(emptySibDir, "clang++-18") },
        {},
        "linux",
        null,
        {
          commandExists: (cmd) =>
            cmd === "llvm-profdata-18" || cmd === "llvm-cov-18" || cmd === "llvm-profdata" || cmd === "llvm-cov",
          readVersion: (cmd) => {
            if (cmd === "llvm-profdata-18") return "LLVM version 16.0.6";
            if (cmd === "llvm-cov-18") return "LLVM version 12.0.1";
            if (cmd === "llvm-profdata" || cmd === "llvm-cov") return "LLVM version 16.0.6";
            return null;
          }
        }
      )
    ).toEqual({
      profdata: { command: "llvm-profdata", argsPrefix: [] },
      cov: { command: "llvm-cov", argsPrefix: [] }
    });

    expect(() =>
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(emptySibDir, "clang++-18") },
        {},
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === "llvm-profdata-18" || cmd === "llvm-cov-18",
          readVersion: (cmd) => {
            if (cmd === "llvm-profdata-18") return "LLVM version 16.0.6";
            if (cmd === "llvm-cov-18") return "LLVM version 12.0.1";
            return null;
          }
        }
      )
    ).toThrow(/No compatible llvm-profdata\/llvm-cov pair/);
  });

  it("derives sibling compilers safely, rejects GCC disguised as clang, falls back to matching unversioned sibling, and validates PATH clang identity (CHN2-4, CHN3-6, CHN3-7)", () => {
    // Parent directory containing `clang` must NOT be corrupted when deriving clang++ sibling.
    expect(
      resolveCoverageCompilers({ CC: "/opt/clang/bin/clang-18" }, "linux", {
        commandExists: () => false,
        readVersion: () => null
      })
    ).toEqual({
      cCompiler: "/opt/clang/bin/clang-18",
      cxxCompiler: "/opt/clang/bin/clang++-18"
    });
    expect(
      resolveCoverageCompilers({ CXX: "/opt/clang/bin/clang++-21" }, "linux", {
        commandExists: () => false,
        readVersion: () => null
      })
    ).toEqual({
      cCompiler: "/opt/clang/bin/clang-21",
      cxxCompiler: "/opt/clang/bin/clang++-21"
    });

    // CHN3-7: when CC=/opt/llvm/bin/clang-23 sits next to unversioned /opt/llvm/bin/clang++ (no clang++-23),
    // probe versioned sibling first, then fall back to unversioned clang++ when its Clang major matches 23.
    expect(
      resolveCoverageCompilers({ CC: "/opt/llvm/bin/clang-23" }, "linux", {
        commandExists: (cmd) => cmd === "/opt/llvm/bin/clang-23" || cmd === "/opt/llvm/bin/clang++",
        readVersion: (cmd) => {
          if (cmd === "/opt/llvm/bin/clang-23" || cmd === "/opt/llvm/bin/clang++") return "clang version 23.1.0";
          return null;
        }
      })
    ).toEqual({
      cCompiler: "/opt/llvm/bin/clang-23",
      cxxCompiler: "/opt/llvm/bin/clang++"
    });
    // Mismatched unversioned sibling major (18 vs 23) must NOT be picked.
    expect(
      resolveCoverageCompilers({ CC: "/opt/llvm/bin/clang-23" }, "linux", {
        commandExists: (cmd) => cmd === "/opt/llvm/bin/clang-23" || cmd === "/opt/llvm/bin/clang++",
        readVersion: (cmd) => {
          if (cmd === "/opt/llvm/bin/clang-23") return "clang version 23.1.0";
          if (cmd === "/opt/llvm/bin/clang++") return "clang version 18.1.3";
          return null;
        }
      })
    ).toEqual({
      cCompiler: "/opt/llvm/bin/clang-23",
      cxxCompiler: "/opt/llvm/bin/clang++-23"
    });

    // CHN4-4: clang++-23 reporting Clang 16 must NOT beat adjacent clang++ reporting Clang 23.
    expect(
      resolveCoverageCompilers({ CC: "/opt/llvm/bin/clang-23" }, "linux", {
        commandExists: (cmd) =>
          cmd === "/opt/llvm/bin/clang-23" ||
          cmd === "/opt/llvm/bin/clang++-23" ||
          cmd === "/opt/llvm/bin/clang++",
        readVersion: (cmd) => {
          if (cmd === "/opt/llvm/bin/clang-23") return "clang version 23.1.0";
          if (cmd === "/opt/llvm/bin/clang++-23") return "clang version 16.0.6";
          if (cmd === "/opt/llvm/bin/clang++") return "clang version 23.1.0";
          return null;
        }
      })
    ).toEqual({
      cCompiler: "/opt/llvm/bin/clang-23",
      cxxCompiler: "/opt/llvm/bin/clang++"
    });

    // CHN4-4: when no major-matching sibling exists, fall back to verified Clang sibling.
    expect(
      resolveCoverageCompilers({ CC: "/opt/llvm/bin/clang-23" }, "linux", {
        commandExists: (cmd) => cmd === "/opt/llvm/bin/clang-23" || cmd === "/opt/llvm/bin/clang++-23",
        readVersion: (cmd) => {
          if (cmd === "/opt/llvm/bin/clang-23") return "clang version 23.1.0";
          if (cmd === "/opt/llvm/bin/clang++-23") return "clang version 16.0.6";
          return null;
        }
      })
    ).toEqual({
      cCompiler: "/opt/llvm/bin/clang-23",
      cxxCompiler: "/opt/llvm/bin/clang++-23"
    });

    // CHN4-4: clang++-23 reporting GCC with no unversioned clang++ must THROW instead of returning GCC.
    expect(() =>
      resolveCoverageCompilers({ CC: "/opt/llvm/bin/clang-23" }, "linux", {
        commandExists: (cmd) => cmd === "/opt/llvm/bin/clang-23" || cmd === "/opt/llvm/bin/clang++-23",
        readVersion: (cmd) => {
          if (cmd === "/opt/llvm/bin/clang-23") return "clang version 23.1.0";
          if (cmd === "/opt/llvm/bin/clang++-23") return "g++ (Ubuntu 13.2.0-23ubuntu4) 13.2.0";
          return null;
        }
      })
    ).toThrow(/failed Clang identity verification/);

    // AppleClang installed at `/usr/bin/gcc` on macOS must be recognized via `--version`, not rejected by filename.
    expect(
      resolveCoverageCompilers({ CC: "/usr/bin/gcc", CXX: "/usr/bin/g++" }, "darwin", {
        readVersion: () => "Apple clang version 16.0.0 (clang-1600.0.26.6)"
      })
    ).toEqual({
      cCompiler: "/usr/bin/gcc",
      cxxCompiler: "/usr/bin/g++"
    });
    // Real GNU GCC at `/usr/bin/gcc` must still be rejected.
    expect(() =>
      resolveCoverageCompilers({ CC: "/usr/bin/gcc" }, "linux", {
        readVersion: () => "gcc (Ubuntu 13.2.0-23ubuntu4) 13.2.0"
      })
    ).toThrow(/LLVM coverage requires Clang/);

    // CHN3-6: GCC reporting `"clang (Homebrew GCC 16.2.0) 16.2.0"` must be rejected both explicitly and on PATH.
    expect(() =>
      resolveCoverageCompilers({ CC: "/opt/homebrew/bin/clang" }, "linux", {
        readVersion: () => "clang (Homebrew GCC 16.2.0) 16.2.0"
      })
    ).toThrow(/LLVM coverage requires Clang/);
    expect(
      resolveCoverageCompilers({}, "linux", {
        commandExists: (cmd) => cmd === "clang" || cmd === "clang++" || cmd === "clang-19" || cmd === "clang++-19",
        readVersion: (cmd) => {
          if (cmd === "clang" || cmd === "clang++") return "clang (Homebrew GCC 16.2.0) 16.2.0";
          if (cmd === "clang-19" || cmd === "clang++-19") return "Homebrew clang version 19.1.7";
          return null;
        }
      })
    ).toEqual({
      cCompiler: "clang-19",
      cxxCompiler: "clang++-19"
    });

    // Arbitrary Clang versions beyond clang-20 (e.g. clang-21 and PATH-discovered clang-42).
    expect(
      resolveCoverageCompilers({}, "linux", {
        commandExists: (cmd) => cmd === "clang-21" || cmd === "clang++-21",
        readVersion: (cmd) => (cmd === "clang-21" || cmd === "clang++-21" ? "LLVM clang version 21.0.0" : null)
      })
    ).toEqual({
      cCompiler: "clang-21",
      cxxCompiler: "clang++-21"
    });

    const fakeBin = makeTempDir("clang-path-");
    writeFileSync(join(fakeBin, "clang-42"), "");
    writeFileSync(join(fakeBin, "clang++-42"), "");
    expect(
      resolveCoverageCompilers({ PATH: fakeBin }, "linux", {
        commandExists: (cmd) => cmd === "clang-42" || cmd === "clang++-42",
        readVersion: (cmd) => (cmd === "clang-42" || cmd === "clang++-42" ? "clang version 42.0.0" : null)
      })
    ).toEqual({
      cCompiler: "clang-42",
      cxxCompiler: "clang++-42"
    });
  });

  it("builds Debug coverage args, selects Clang on Linux, enables OBJCXX on Apple, account-helper tests, and isolated prepare paths (CHN-7, CHN-8, CHN-9, CHN-12)", () => {
    const hasClang18 = (cmd) => cmd === "clang-18" || cmd === "clang++-18";
    const linuxArgs = buildNativeConfigureArgs("core", "/tmp/build-cov", root, {}, "linux", {
      hasNinja: true,
      commandExists: hasClang18
    });
    expect(linuxArgs).toContain("-G");
    expect(linuxArgs).toContain("Ninja");
    expect(linuxArgs).toContain("-DCMAKE_C_COMPILER=clang-18");
    expect(linuxArgs).toContain("-DCMAKE_CXX_COMPILER=clang++-18");
    expect(linuxArgs).toContain("-DCMAKE_BUILD_TYPE=Debug");
    expect(linuxArgs).toContain("-DBUILD_TESTING=ON");
    expect(linuxArgs.some((a) => a.includes("-fprofile-instr-generate -fcoverage-mapping"))).toBe(true);
    expect(parseCtestCounts("100% tests passed, 0 tests failed out of 12")).toEqual({ passed: 12, failed: 0, total: 12 });

    // CHN-8: reject explicitly configured non-Clang compilers cleanly.
    expect(() => resolveCoverageCompilers({ CXX: "g++" }, "linux", { readVersion: () => null })).toThrow(/LLVM coverage requires Clang/);
    expect(() => resolveCoverageCompilers({ CC: "/usr/bin/gcc-13" }, "linux", { readVersion: () => null })).toThrow(/LLVM coverage requires Clang/);
    expect(() => resolveCoverageCompilers({}, "linux", { commandExists: () => false })).toThrow(/not found on PATH/);
    expect(validateCoverageCompiler({ CMAKE_CXX_COMPILER_ID: "GNU", CMAKE_CXX_COMPILER: "/usr/bin/g++" })).toMatch(/configured GNU/);
    expect(validateCoverageCompiler({ CMAKE_CXX_COMPILER_ID: "MSVC", CMAKE_CXX_COMPILER: "cl.exe" })).toMatch(/configured MSVC/);
    expect(validateCoverageCompiler({ CMAKE_CXX_COMPILER_ID: "Clang" })).toBeNull();
    expect(validateCoverageCompiler({ CMAKE_CXX_COMPILER_ID: "AppleClang" })).toBeNull();

    // CHN-9: Objective-C++ coverage flags on Apple.
    const darwinArgs = buildNativeConfigureArgs("timeline", "/tmp/build-timeline", root, {}, "darwin", { hasNinja: true });
    expect(darwinArgs).toContain("-DCMAKE_OBJCXX_FLAGS=-fprofile-instr-generate -fcoverage-mapping");

    // CHN-7: account-helper tests toggle.
    const ahArgs = buildNativeConfigureArgs("account-helper", "/tmp/build-ah", root, {}, "darwin", { hasNinja: true });
    expect(ahArgs).toContain("-DNODETOOL_ACCOUNT_HELPER_TESTS=ON");

    // CHN-12: isolated prepare outputs inside buildDir for graph-runner and dependents (node-editor, documents, chat).
    const grArgs = buildNativeConfigureArgs("graph-runner", "/tmp/cov-gr", root, {}, "darwin", { hasNinja: true });
    expect(grArgs).toContain(`-DNODETOOL_GUEST_BUNDLE=${join("/tmp/cov-gr", "coverage-guest-bundle.js")}`);
    expect(grArgs).toContain(`-DNODETOOL_GPU_CATALOG=${join("/tmp/cov-gr", "coverage-gpu-catalog.json")}`);

    const docArgs = buildNativeConfigureArgs("documents", "/tmp/cov-docs", root, {}, "darwin", { hasNinja: true });
    expect(docArgs).toContain(`-DNODETOOL_GUEST_BUNDLE=${join("/tmp/cov-docs", "coverage-guest-bundle.js")}`);
    expect(docArgs).toContain(`-DNODETOOL_GPU_CATALOG=${join("/tmp/cov-docs", "coverage-gpu-catalog.json")}`);

    const neArgs = buildNativeConfigureArgs("node-editor", "/tmp/cov-ne", root, {}, "darwin", { hasNinja: true });
    expect(neArgs).toContain(`-DNODETOOL_GUEST_BUNDLE=${join("/tmp/cov-ne", "coverage-guest-bundle.js")}`);
  });
});

describe("selectCtestTargetsFromFileApi", () => {
  it("selects CTest binary targets, generated-argument producer utilities, and Debug multi-config artifacts (CHN-5, CHN-11)", () => {
    const buildDir = makeTempDir("file-api-");
    const replyDir = join(buildDir, ".cmake", "api", "v1", "reply");
    mkdirSync(replyDir, { recursive: true });

    writeFileSync(
      join(replyDir, "index-1.json"),
      JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] })
    );
    writeFileSync(
      join(replyDir, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Release",
            targets: [{ jsonFile: "target-release.json" }]
          },
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-test.json" },
              { jsonFile: "target-bundle.json" },
              { jsonFile: "target-shared.json" },
              { jsonFile: "target-fixture.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(
      join(replyDir, "target-release.json"),
      JSON.stringify({ name: "tst_unit", type: "EXECUTABLE", artifacts: [{ path: "Release/tst_unit" }] })
    );
    writeFileSync(
      join(replyDir, "target-test.json"),
      JSON.stringify({ name: "tst_unit", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_unit" }] })
    );
    writeFileSync(
      join(replyDir, "target-bundle.json"),
      JSON.stringify({
        name: "MyApp",
        type: "EXECUTABLE",
        isAppBundle: true,
        artifacts: [{ path: "Debug/MyApp.app/Contents/MacOS/MyApp" }]
      })
    );
    writeFileSync(
      join(replyDir, "target-shared.json"),
      JSON.stringify({ name: "libshared", type: "SHARED_LIBRARY", artifacts: [{ path: "Debug/libshared.dylib" }] })
    );
    writeFileSync(
      join(replyDir, "target-fixture.json"),
      JSON.stringify({ name: "gr_fixture_bundle", type: "UTILITY", paths: { build: "." } })
    );
    const fixturePath = join(buildDir, "tests", "sqlite_fixture.js");
    writeFileSync(
      join(buildDir, "build.ninja"),
      `build CMakeFiles/gr_fixture_bundle ${fixturePath}: CUSTOM_COMMAND\n  DESC = bundle fixture\n`
    );
    writeFileSync(
      join(buildDir, "CMakeCache.txt"),
      "CMAKE_GENERATOR:INTERNAL=Ninja Multi-Config\nCMAKE_CONFIGURATION_TYPES:STRING=Release;Debug\n"
    );

    expect(detectMultiConfigName(buildDir)).toBe("Debug");

    const ctestJson = {
      tests: [
        { name: "unit_ok", command: [join(buildDir, "Debug/tst_unit"), fixturePath] },
        { name: "js_only", command: ["node", "scripts/check.mjs"] },
        { name: "bundle_skip", command: [join(buildDir, "Debug/MyApp.app/Contents/MacOS/MyApp")] }
      ]
    };

    const selected = selectCtestTargetsFromFileApi(buildDir, ctestJson);
    expect(selected.configName).toBe("Debug");
    expect(selected.targetNames).toEqual(["gr_fixture_bundle", "libshared", "tst_unit"]);
    expect(selected.binaryPaths).toEqual([join(buildDir, "Debug/libshared.dylib"), join(buildDir, "Debug/tst_unit")]);
    expect(selected.testNames).toEqual(["unit_ok", "js_only", "bundle_skip"]);

    // Pre-build CTest omits `command` when executables are not compiled yet; CTestTestfile.cmake provides them.
    writeFileSync(
      join(buildDir, "CTestTestfile.cmake"),
      `add_test([=[unit_ok]=] "${join(buildDir, "Debug/tst_unit")}" "${fixturePath}")\nadd_test([=[js_only]=] "node" "scripts/check.mjs")\n`
    );
    const preBuild = selectCtestTargetsFromFileApi(buildDir, {
      tests: [{ name: "unit_ok" }, { name: "js_only", command: ["node", "scripts/check.mjs"] }]
    });
    expect(preBuild.targetNames).toEqual(["gr_fixture_bundle", "libshared", "tst_unit"]);
    expect(preBuild.binaryPaths).toEqual([join(buildDir, "Debug/libshared.dylib"), join(buildDir, "Debug/tst_unit")]);
    expect(preBuild.unresolvedGeneratedInputs).toEqual([]);
  });

  it("resolves Ninja split phony + CUSTOM_COMMAND edges and multi-config impl-<Config>.ninja rules (CHN2-1)", () => {
    const buildDir = makeTempDir("ninja-split-");
    const replyDir = join(buildDir, ".cmake", "api", "v1", "reply");
    mkdirSync(replyDir, { recursive: true });
    writeFileSync(join(replyDir, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(replyDir, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-sqlite.json" },
              { jsonFile: "target-env.json" },
              { jsonFile: "target-wrapper.json" },
              { jsonFile: "target-process.json" },
              { jsonFile: "target-nightly.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(join(replyDir, "target-sqlite.json"), JSON.stringify({ name: "gr_sqlite_tests", type: "EXECUTABLE", artifacts: [{ path: "gr_sqlite_tests" }] }));
    writeFileSync(join(replyDir, "target-env.json"), JSON.stringify({ name: "gr_env_tests", type: "EXECUTABLE", artifacts: [{ path: "gr_env_tests" }] }));
    writeFileSync(join(replyDir, "target-wrapper.json"), JSON.stringify({ name: "gr_sqlite_wrapper_test", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(replyDir, "target-process.json"), JSON.stringify({ name: "gr_process_test_bundle", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(replyDir, "target-nightly.json"), JSON.stringify({ name: "Nightly", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(buildDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Ninja\n");

    const wrapperOut = join(buildDir, "sqlite-wrapper-test.js");
    const processOut = join(buildDir, "process-memfs-test.js");
    const orphanOut = join(buildDir, "orphan-fixture.js");
    writeFileSync(
      join(buildDir, "build.ninja"),
      [
        "build Nightly: phony CMakeFiles/Nightly",
        "build CMakeFiles/Nightly | ${cmake_ninja_workdir}CMakeFiles/Nightly: CUSTOM_COMMAND",
        "  COMMAND = ctest -D Nightly",
        "build gr_sqlite_wrapper_test: phony CMakeFiles/gr_sqlite_wrapper_test sqlite-wrapper-test.js",
        "build CMakeFiles/gr_sqlite_wrapper_test | ${cmake_ninja_workdir}CMakeFiles/gr_sqlite_wrapper_test: phony sqlite-wrapper-test.js",
        "build sqlite-wrapper-test.js | ${cmake_ninja_workdir}sqlite-wrapper-test.js: CUSTOM_COMMAND",
        `  COMMAND = esbuild sqlite-wrapper.test.mjs --outfile=${wrapperOut}`,
        "build gr_process_test_bundle: phony CMakeFiles/gr_process_test_bundle",
        "build CMakeFiles/gr_process_test_bundle | ${cmake_ninja_workdir}CMakeFiles/gr_process_test_bundle: CUSTOM_COMMAND",
        `  COMMAND = node build-process-memfs.mjs --out "${processOut}"`,
        "build orphan-fixture.js | ${cmake_ninja_workdir}orphan-fixture.js: CUSTOM_COMMAND",
        `  COMMAND = node build-orphan.mjs "${orphanOut}"`
      ].join("\n")
    );

    const selected = selectCtestTargetsFromFileApi(buildDir, {
      tests: [
        { name: "gr_sqlite_tests", command: [join(buildDir, "gr_sqlite_tests"), wrapperOut] },
        { name: "gr_env_tests", command: [join(buildDir, "gr_env_tests"), processOut] }
      ]
    });
    expect(selected.targetNames).toEqual([
      "gr_env_tests",
      "gr_process_test_bundle",
      "gr_sqlite_tests",
      "gr_sqlite_wrapper_test"
    ]);
    expect(selected.targetNames).not.toContain("Nightly");
    expect(selected.unresolvedGeneratedInputs).toEqual([]);

    // Declared CUSTOM_COMMAND output with no owning CMake target must be diagnosed explicitly.
    const unresolved = selectCtestTargetsFromFileApi(buildDir, {
      tests: [{ name: "gr_sqlite_tests", command: [join(buildDir, "gr_sqlite_tests"), orphanOut] }]
    });
    expect(unresolved.unresolvedGeneratedInputs).toEqual([orphanOut]);
    expect(unresolved.targetNames).toEqual(["gr_sqlite_tests"]);

    // Ninja Multi-Config: split edges live in CMakeFiles/impl-Debug.ninja with `$:Debug` targets.
    const mcDir = makeTempDir("ninja-mc-");
    const mcReply = join(mcDir, ".cmake", "api", "v1", "reply");
    mkdirSync(mcReply, { recursive: true });
    mkdirSync(join(mcDir, "CMakeFiles"), { recursive: true });
    writeFileSync(join(mcReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(mcReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          { name: "Release", targets: [] },
          {
            name: "Debug",
            targets: [{ jsonFile: "target-sqlite.json" }, { jsonFile: "target-wrapper.json" }]
          }
        ]
      })
    );
    writeFileSync(join(mcReply, "target-sqlite.json"), JSON.stringify({ name: "gr_sqlite_tests", type: "EXECUTABLE", artifacts: [{ path: "Debug/gr_sqlite_tests" }] }));
    writeFileSync(join(mcReply, "target-wrapper.json"), JSON.stringify({ name: "gr_sqlite_wrapper_test", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(mcDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Ninja Multi-Config\nCMAKE_CONFIGURATION_TYPES:STRING=Release;Debug\n");
    writeFileSync(join(mcDir, "build.ninja"), "build gr_sqlite_wrapper_test: phony gr_sqlite_wrapper_test$:Debug\n");
    writeFileSync(
      join(mcDir, "CMakeFiles", "impl-Debug.ninja"),
      [
        "build gr_sqlite_wrapper_test$:Debug: phony CMakeFiles/gr_sqlite_wrapper_test-Debug sqlite-wrapper-test.js",
        "build CMakeFiles/gr_sqlite_wrapper_test-Debug: phony sqlite-wrapper-test.js",
        "build sqlite-wrapper-test.js: CUSTOM_COMMAND"
      ].join("\n")
    );
    const mcSelected = selectCtestTargetsFromFileApi(mcDir, {
      tests: [{ name: "gr_sqlite_tests", command: [join(mcDir, "Debug/gr_sqlite_tests"), join(mcDir, "sqlite-wrapper-test.js")] }]
    });
    expect(mcSelected.targetNames).toEqual(["gr_sqlite_tests", "gr_sqlite_wrapper_test"]);
    expect(mcSelected.unresolvedGeneratedInputs).toEqual([]);
  });

  it("ignores test-output paths like node-editor --dump empty.json and resolves Xcode codemodel .rule outputs without pulling Nightly/Continuous/Experimental (CHN2-2)", () => {
    const buildDir = makeTempDir("xcode-model-");
    const replyDir = join(buildDir, ".cmake", "api", "v1", "reply");
    mkdirSync(replyDir, { recursive: true });
    writeFileSync(join(replyDir, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(replyDir, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-editor.json" },
              { jsonFile: "target-gen.json" },
              { jsonFile: "target-nightly.json" },
              { jsonFile: "target-continuous.json" },
              { jsonFile: "target-experimental.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(
      join(replyDir, "target-editor.json"),
      JSON.stringify({ name: "nodetool-node-editor", type: "EXECUTABLE", artifacts: [{ path: "Debug/nodetool-node-editor" }] })
    );
    const generatedJs = join(buildDir, "sqlite-wrapper-test.js");
    writeFileSync(
      join(replyDir, "target-gen.json"),
      JSON.stringify({
        name: "gr_sqlite_wrapper_test",
        type: "UTILITY",
        sources: [
          { isGenerated: true, path: join(buildDir, "CMakeFiles/gr_sqlite_wrapper_test.rule") },
          { isGenerated: true, path: `${generatedJs}.rule` }
        ]
      })
    );
    writeFileSync(join(replyDir, "target-nightly.json"), JSON.stringify({ name: "Nightly", type: "UTILITY" }));
    writeFileSync(join(replyDir, "target-continuous.json"), JSON.stringify({ name: "Continuous", type: "UTILITY" }));
    writeFileSync(join(replyDir, "target-experimental.json"), JSON.stringify({ name: "Experimental", type: "UTILITY" }));
    writeFileSync(join(buildDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Xcode\n");

    // node-editor smoke test passes `--dump empty.json` output path — must NEVER pull Nightly/Continuous/Experimental.
    const smokeOnly = selectCtestTargetsFromFileApi(buildDir, {
      tests: [
        {
          name: "node_editor_smoke",
          command: [
            join(buildDir, "Debug/nodetool-node-editor"),
            "--screenshot",
            join(buildDir, "editor.png"),
            "--dump",
            join(buildDir, "empty.json")
          ]
        }
      ]
    });
    expect(smokeOnly.targetNames).toEqual(["nodetool-node-editor"]);
    expect(smokeOnly.unresolvedGeneratedInputs).toEqual([]);

    // Codemodel `.rule` entry resolves `gr_sqlite_wrapper_test` even under Xcode (no build.ninja / build.make).
    const withGenerated = selectCtestTargetsFromFileApi(buildDir, {
      tests: [
        {
          name: "node_editor_smoke",
          command: [join(buildDir, "Debug/nodetool-node-editor"), generatedJs, "--dump", join(buildDir, "empty.json")]
        }
      ]
    });
    expect(withGenerated.targetNames).toEqual(["gr_sqlite_wrapper_test", "nodetool-node-editor"]);
    expect(withGenerated.unresolvedGeneratedInputs).toEqual([]);
  });

  it("stops Ninja BFS at other targets' roots (publish->gen), never substring-matches NightlyData to Nightly, and handles single-config Ninja Multi-Config + arbitrary extensions + bundle-owned .rule outputs (CHN3-1, CHN3-2, CHN3-4, CHN3-5)", () => {
    // CHN3-1 & CHN3-5: publish -> gen, NightlyData vs Nightly, orphan.dat (non-JS extension), and .app-owned .js.rule.
    const buildDir = makeTempDir("chn3-ninja-");
    const replyDir = join(buildDir, ".cmake", "api", "v1", "reply");
    mkdirSync(replyDir, { recursive: true });
    writeFileSync(join(replyDir, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(replyDir, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-test.json" },
              { jsonFile: "target-gen.json" },
              { jsonFile: "target-publish.json" },
              { jsonFile: "target-nightly.json" },
              { jsonFile: "target-nightly-data.json" },
              { jsonFile: "target-app.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(join(replyDir, "target-test.json"), JSON.stringify({ name: "tst_unit", type: "EXECUTABLE", artifacts: [{ path: "tst_unit" }] }));
    writeFileSync(join(replyDir, "target-gen.json"), JSON.stringify({ name: "gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(replyDir, "target-publish.json"), JSON.stringify({ name: "publish", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(replyDir, "target-nightly.json"), JSON.stringify({ name: "Nightly", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(replyDir, "target-nightly-data.json"), JSON.stringify({ name: "NightlyData", type: "UTILITY", paths: { build: "." } }));
    const bundleRuleJs = join(buildDir, "bundle-only.js");
    writeFileSync(
      join(replyDir, "target-app.json"),
      JSON.stringify({
        name: "MyApp",
        type: "EXECUTABLE",
        isAppBundle: true,
        artifacts: [{ path: "MyApp.app/Contents/MacOS/MyApp" }],
        sources: [{ isGenerated: true, path: `${bundleRuleJs}.rule` }]
      })
    );
    writeFileSync(join(buildDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Ninja\n");

    const genOut = join(buildDir, "gen-output.js");
    const nightlyDataOut = join(buildDir, "nightly-data.js");
    const orphanDat = join(buildDir, "orphan.dat");
    writeFileSync(
      join(buildDir, "build.ninja"),
      [
        "build publish: phony CMakeFiles/publish",
        "build CMakeFiles/publish: phony gen",
        "build gen: phony CMakeFiles/gen",
        "build CMakeFiles/gen: phony gen-output.js",
        "build gen-output.js: CUSTOM_COMMAND",
        `  COMMAND = node make-gen.mjs "${genOut}"`,
        "build Nightly: phony CMakeFiles/Nightly",
        "build CMakeFiles/Nightly: CUSTOM_COMMAND",
        "  COMMAND = ctest -D Nightly",
        "build NightlyData: phony CMakeFiles/NightlyData",
        `build CMakeFiles/NightlyData ${nightlyDataOut}: CUSTOM_COMMAND`,
        `  COMMAND = node make-data.mjs "${nightlyDataOut}"`,
        "build orphan.dat: CUSTOM_COMMAND",
        `  COMMAND = node make-orphan.mjs "${orphanDat}"`
      ].join("\n")
    );

    const genSelected = selectCtestTargetsFromFileApi(buildDir, {
      tests: [{ name: "tst_gen", command: [join(buildDir, "tst_unit"), genOut, nightlyDataOut] }]
    });
    expect(genSelected.targetNames).toEqual(["NightlyData", "gen", "tst_unit"]);
    expect(genSelected.targetNames).not.toContain("publish");
    expect(genSelected.targetNames).not.toContain("Nightly");
    expect(genSelected.unresolvedGeneratedInputs).toEqual([]);

    // CHN3-5: orphan.dat (non-JS extension) and .app-owned bundle-only.js.rule must both be reported unresolved.
    const orphanCheck = selectCtestTargetsFromFileApi(buildDir, {
      tests: [{ name: "tst_orphans", command: [join(buildDir, "tst_unit"), orphanDat, bundleRuleJs] }]
    });
    expect(orphanCheck.targetNames).toEqual(["tst_unit"]);
    expect(orphanCheck.unresolvedGeneratedInputs).toEqual([bundleRuleJs, orphanDat].sort());

    // CHN3-1 on Makefiles: NightlyData build.make must select NightlyData and NEVER Nightly.
    const makeDir = makeTempDir("chn3-make-");
    const makeReply = join(makeDir, ".cmake", "api", "v1", "reply");
    mkdirSync(makeReply, { recursive: true });
    mkdirSync(join(makeDir, "CMakeFiles", "Nightly.dir"), { recursive: true });
    mkdirSync(join(makeDir, "CMakeFiles", "NightlyData.dir"), { recursive: true });
    writeFileSync(join(makeReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(makeReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-test.json" },
              { jsonFile: "target-nightly.json" },
              { jsonFile: "target-nightly-data.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(join(makeReply, "target-test.json"), JSON.stringify({ name: "tst_unit", type: "EXECUTABLE", artifacts: [{ path: "tst_unit" }] }));
    writeFileSync(join(makeReply, "target-nightly.json"), JSON.stringify({ name: "Nightly", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(makeReply, "target-nightly-data.json"), JSON.stringify({ name: "NightlyData", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(makeDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Unix Makefiles\n");
    const makeOut = join(makeDir, "nightly-data.dat");
    writeFileSync(join(makeDir, "CMakeFiles", "Nightly.dir", "build.make"), "CMakeFiles/Nightly:\n\tctest -D Nightly\n");
    writeFileSync(
      join(makeDir, "CMakeFiles", "NightlyData.dir", "build.make"),
      `nightly-data.dat:\n\tnode make-data.mjs "${makeOut}"\n`
    );
    const makeSelected = selectCtestTargetsFromFileApi(makeDir, {
      tests: [{ name: "tst_make", command: [join(makeDir, "tst_unit"), makeOut] }]
    });
    expect(makeSelected.targetNames).toEqual(["NightlyData", "tst_unit"]);
    expect(makeSelected.targetNames).not.toContain("Nightly");

    // CHN3-4: Ninja Multi-Config with CMAKE_CONFIGURATION_TYPES=Debug (only 1 codemodel config) must still load impl-Debug.ninja!
    const singleMcDir = makeTempDir("chn3-nmc-single-");
    const singleMcReply = join(singleMcDir, ".cmake", "api", "v1", "reply");
    mkdirSync(singleMcReply, { recursive: true });
    mkdirSync(join(singleMcDir, "CMakeFiles"), { recursive: true });
    writeFileSync(join(singleMcReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(singleMcReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-gen.json" }]
          }
        ]
      })
    );
    writeFileSync(join(singleMcReply, "target-test.json"), JSON.stringify({ name: "gr_sqlite_tests", type: "EXECUTABLE", artifacts: [{ path: "Debug/gr_sqlite_tests" }] }));
    writeFileSync(join(singleMcReply, "target-gen.json"), JSON.stringify({ name: "gr_sqlite_wrapper_test", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(
      join(singleMcDir, "CMakeCache.txt"),
      "CMAKE_GENERATOR:INTERNAL=Ninja Multi-Config\nCMAKE_CONFIGURATION_TYPES:STRING=Debug\n"
    );
    writeFileSync(join(singleMcDir, "build.ninja"), "build gr_sqlite_wrapper_test: phony gr_sqlite_wrapper_test$:Debug\n");
    writeFileSync(
      join(singleMcDir, "CMakeFiles", "impl-Debug.ninja"),
      [
        "build gr_sqlite_wrapper_test$:Debug: phony CMakeFiles/gr_sqlite_wrapper_test-Debug",
        "build CMakeFiles/gr_sqlite_wrapper_test-Debug: phony sqlite-wrapper-test.js",
        "build sqlite-wrapper-test.js: CUSTOM_COMMAND"
      ].join("\n")
    );
    const singleMcSelected = selectCtestTargetsFromFileApi(singleMcDir, {
      tests: [{ name: "gr_sqlite_tests", command: [join(singleMcDir, "Debug/gr_sqlite_tests"), join(singleMcDir, "sqlite-wrapper-test.js")] }]
    });
    expect(singleMcSelected.configName).toBe("Debug");
    expect(singleMcSelected.targetNames).toEqual(["gr_sqlite_tests", "gr_sqlite_wrapper_test"]);
    expect(singleMcSelected.unresolvedGeneratedInputs).toEqual([]);

    // CHN3-2: Xcode codemodel `dependencies` (add_dependencies) + CMakeScripts custom-command rules + unattached detection.
    const xcodeDir = makeTempDir("chn3-xcode-deps-");
    const xcodeReply = join(xcodeDir, ".cmake", "api", "v1", "reply");
    mkdirSync(xcodeReply, { recursive: true });
    mkdirSync(join(xcodeDir, "CMakeScripts"), { recursive: true });
    writeFileSync(join(xcodeReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(xcodeReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-env.json" },
              { jsonFile: "target-process.json" },
              { jsonFile: "target-render.json" },
              { jsonFile: "target-zero.json" },
              { jsonFile: "target-bundle.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(
      join(xcodeReply, "target-env.json"),
      JSON.stringify({
        id: "gr_env_tests::@root",
        name: "gr_env_tests",
        type: "EXECUTABLE",
        artifacts: [{ path: "Debug/gr_env_tests" }],
        dependencies: [{ id: "gr_process_test_bundle::@root" }, { id: "ZERO_CHECK::@root" }]
      })
    );
    writeFileSync(
      join(xcodeReply, "target-process.json"),
      JSON.stringify({ id: "gr_process_test_bundle::@root", name: "gr_process_test_bundle", type: "UTILITY" })
    );
    writeFileSync(
      join(xcodeReply, "target-render.json"),
      JSON.stringify({ id: "gr_render_test_bundle::@root", name: "gr_render_test_bundle", type: "UTILITY" })
    );
    writeFileSync(
      join(xcodeReply, "target-zero.json"),
      JSON.stringify({ id: "ZERO_CHECK::@root", name: "ZERO_CHECK", type: "UTILITY", isGeneratorProvided: true })
    );
    const unattachedOut = join(xcodeDir, "unattached.bin");
    writeFileSync(
      join(xcodeReply, "target-bundle.json"),
      JSON.stringify({
        id: "MyApp::@root",
        name: "MyApp",
        type: "EXECUTABLE",
        isAppBundle: true,
        artifacts: [{ path: "Debug/MyApp.app/Contents/MacOS/MyApp" }],
        sources: [{ isGenerated: true, path: `${unattachedOut}.rule` }]
      })
    );
    writeFileSync(join(xcodeDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Xcode\n");
    const renderOut = join(xcodeDir, "render-test.js");
    writeFileSync(
      join(xcodeDir, "CMakeScripts", "gr_render_test_bundle_cmakeRulesBuildPhase.makeDebug"),
      `${join(xcodeDir, "CMakeFiles/gr_render_test_bundle")}:\n\tnode build-render.mjs -o "${renderOut}"\n`
    );

    const xcodeSelected = selectCtestTargetsFromFileApi(xcodeDir, {
      tests: [
        {
          name: "gr_env_tests",
          command: [join(xcodeDir, "Debug/gr_env_tests"), join(xcodeDir, "process-memfs-test.js"), renderOut]
        }
      ]
    });
    expect(xcodeSelected.configName).toBe("Debug");
    expect(xcodeSelected.targetNames).toEqual(["gr_env_tests", "gr_process_test_bundle", "gr_render_test_bundle"]);
    expect(xcodeSelected.targetNames).not.toContain("ZERO_CHECK");
    expect(xcodeSelected.unresolvedGeneratedInputs).toEqual([]);

    const xcodeUnattached = selectCtestTargetsFromFileApi(xcodeDir, {
      tests: [{ name: "gr_env_tests", command: [join(xcodeDir, "Debug/gr_env_tests"), unattachedOut] }]
    });
    expect(xcodeUnattached.unresolvedGeneratedInputs).toEqual([unattachedOut]);
  });

  it("parses modern Xcode project.pbxproj shell phases, rejects cp input-operand false ownership, stops at Ninja object-order phonies, isolates Xcode script prefixes/configs, and parses Make dotfiles + ./ outputs (CHN4-1, CHN4-2, CHN4-5, CHN4-6, CHN4-7)", () => {
    // CHN4-1: modern CMake Xcode `project.pbxproj` PBXShellScriptBuildPhase outputPaths resolution.
    const pbxDir = makeTempDir("chn4-pbxproj-");
    const pbxReply = join(pbxDir, ".cmake", "api", "v1", "reply");
    mkdirSync(pbxReply, { recursive: true });
    mkdirSync(join(pbxDir, "Demo.xcodeproj"), { recursive: true });
    writeFileSync(join(pbxReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(pbxReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-test.json" },
              { jsonFile: "target-agg.json" },
              { jsonFile: "target-native.json" },
              { jsonFile: "target-app.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(join(pbxReply, "target-test.json"), JSON.stringify({ name: "tst_pbx", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_pbx" }] }));
    writeFileSync(join(pbxReply, "target-agg.json"), JSON.stringify({ name: "gen_bundle", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(pbxReply, "target-native.json"), JSON.stringify({ name: "native_helper", type: "EXECUTABLE", artifacts: [{ path: "Debug/native_helper" }] }));
    writeFileSync(
      join(pbxReply, "target-app.json"),
      JSON.stringify({ name: "MyApp", type: "EXECUTABLE", isAppBundle: true, artifacts: [{ path: "Debug/MyApp.app/Contents/MacOS/MyApp" }] })
    );
    writeFileSync(join(pbxDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n");
    writeFileSync(
      join(pbxDir, "Demo.xcodeproj", "project.pbxproj"),
      `// !$*UTF8*$!
{
  archiveVersion = 1;
  objects = {
    111111111111111111111111 /* gen_bundle */ = {
      isa = PBXAggregateTarget;
      buildPhases = (
        AAAA1111AAAA1111AAAA1111 /* CMake Rules */,
      );
      name = gen_bundle;
      productName = gen_bundle;
    };
    222222222222222222222222 /* native_helper */ = {
      isa = PBXNativeTarget;
      buildPhases = (
        BBBB2222BBBB2222BBBB2222 /* Generate Shader */,
      );
      name = "native_helper_target";
      productName = "native_helper";
    };
    333333333333333333333333 /* MyApp */ = {
      isa = PBXNativeTarget;
      buildPhases = (
        CCCC3333CCCC3333CCCC3333 /* App Bundle Data */,
      );
      name = MyApp;
      productName = MyApp;
    };
    AAAA1111AAAA1111AAAA1111 /* CMake Rules */ = {
      isa = PBXShellScriptBuildPhase;
      inputPaths = (
        "$(BUILD_DIR)/coverage-guest-bundle.js",
      );
      outputPaths = (
        "$(CONFIGURATION)/bundle.js",
        "$(BUILD_DIR)/root-gen.json",
        "relative-gen.dat",
      );
      shellScript = "set -e\\necho gen\\n";
    };
    BBBB2222BBBB2222BBBB2222 /* Generate Shader */ = {
      isa = PBXShellScriptBuildPhase;
      inputPaths = ();
      outputPaths = (
        "$(TARGET_BUILD_DIR)/shader.spv",
      );
      shellScript = "glslc -o \\"$TARGET_BUILD_DIR/shader.spv\\"";
    };
    CCCC3333CCCC3333CCCC3333 /* App Bundle Data */ = {
      isa = PBXShellScriptBuildPhase;
      inputPaths = ();
      outputPaths = (
        "$(BUILD_DIR)/app-only.bin",
      );
      shellScript = "echo app > \\"$BUILD_DIR/app-only.bin\\"";
    };
  };
}
`
    );

    const pbxSelected = selectCtestTargetsFromFileApi(pbxDir, {
      tests: [
        {
          name: "tst_pbx",
          command: [
            join(pbxDir, "Debug/tst_pbx"),
            join(pbxDir, "Debug/bundle.js"),
            join(pbxDir, "root-gen.json"),
            join(pbxDir, "relative-gen.dat"),
            join(pbxDir, "Debug/shader.spv")
          ]
        }
      ]
    });
    expect(pbxSelected.targetNames).toEqual(["gen_bundle", "native_helper", "tst_pbx"]);
    expect(pbxSelected.unresolvedGeneratedInputs).toEqual([]);

    const pbxBundleOnly = selectCtestTargetsFromFileApi(pbxDir, {
      tests: [{ name: "tst_pbx", command: [join(pbxDir, "Debug/tst_pbx"), join(pbxDir, "app-only.bin")] }]
    });
    expect(pbxBundleOnly.targetNames).toEqual(["tst_pbx"]);
    expect(pbxBundleOnly.unresolvedGeneratedInputs).toEqual([join(pbxDir, "app-only.bin")]);

    // CHN4-2: `publish` running `cp /build/data.bin published.bin` with bundle-owned `data.bin.rule`
    // must NEVER steal ownership of `data.bin` across Make, Ninja, and Xcode!
    for (const genKind of ["Unix Makefiles", "Ninja", "Xcode"]) {
      const cpDir = makeTempDir(`chn4-cp-${genKind.split(" ")[0].toLowerCase()}-`);
      const cpReply = join(cpDir, ".cmake", "api", "v1", "reply");
      mkdirSync(cpReply, { recursive: true });
      writeFileSync(join(cpReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
      writeFileSync(
        join(cpReply, "codemodel.json"),
        JSON.stringify({
          configurations: [
            {
              name: "Debug",
              targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-publish.json" }, { jsonFile: "target-app.json" }]
            }
          ]
        })
      );
      const exeRel = genKind === "Xcode" ? "Debug/tst_cp" : "tst_cp";
      const dataBin = join(cpDir, "data.bin");
      writeFileSync(join(cpReply, "target-test.json"), JSON.stringify({ name: "tst_cp", type: "EXECUTABLE", artifacts: [{ path: exeRel }] }));
      writeFileSync(join(cpReply, "target-publish.json"), JSON.stringify({ name: "publish", type: "UTILITY", paths: { build: "." } }));
      writeFileSync(
        join(cpReply, "target-app.json"),
        JSON.stringify({
          name: "MyApp",
          type: "EXECUTABLE",
          isAppBundle: true,
          artifacts: [{ path: "MyApp.app/Contents/MacOS/MyApp" }],
          sources: [{ isGenerated: true, path: `${dataBin}.rule` }]
        })
      );
      writeFileSync(join(cpDir, "CMakeCache.txt"), `CMAKE_GENERATOR:INTERNAL=${genKind}\n`);
      if (genKind === "Unix Makefiles") {
        mkdirSync(join(cpDir, "CMakeFiles", "publish.dir"), { recursive: true });
        writeFileSync(
          join(cpDir, "CMakeFiles", "publish.dir", "build.make"),
          `CMakeFiles/publish:\n\tcp "${dataBin}" published.bin\n`
        );
      } else if (genKind === "Ninja") {
        writeFileSync(
          join(cpDir, "build.ninja"),
          [
            "build publish: phony CMakeFiles/publish",
            "build CMakeFiles/publish: CUSTOM_COMMAND",
            `  COMMAND = cp "${dataBin}" published.bin`
          ].join("\n")
        );
      } else {
        mkdirSync(join(cpDir, "CMakeScripts"), { recursive: true });
        writeFileSync(
          join(cpDir, "CMakeScripts", "publish_cmakeRulesBuildPhase.makeDebug"),
          `CMakeFiles/publish:\n\tcp "${dataBin}" published.bin\n`
        );
      }
      const cpRes = selectCtestTargetsFromFileApi(cpDir, {
        tests: [{ name: "tst_cp", command: [join(cpDir, exeRel), dataBin] }]
      });
      expect(cpRes.targetNames).toEqual(["tst_cp"]);
      expect(cpRes.unresolvedGeneratedInputs).toEqual([dataBin]);
    }

    // CHN4-5: Ninja BFS must stop at another target's `cmake_object_order_depends_target_<name>` phony node.
    const orderDir = makeTempDir("chn4-ninja-order-");
    const orderReply = join(orderDir, ".cmake", "api", "v1", "reply");
    mkdirSync(orderReply, { recursive: true });
    writeFileSync(join(orderReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(orderReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-test.json" },
              { jsonFile: "target-backend.json" },
              { jsonFile: "target-plugin.json" },
              { jsonFile: "target-gen.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(join(orderReply, "target-test.json"), JSON.stringify({ name: "tst_chat", type: "EXECUTABLE", artifacts: [{ path: "tst_chat" }] }));
    writeFileSync(join(orderReply, "target-backend.json"), JSON.stringify({ name: "nodetool_chat_host_backend", type: "STATIC_LIBRARY", paths: { build: "." } }));
    writeFileSync(join(orderReply, "target-plugin.json"), JSON.stringify({ name: "nodetool_chatplugin", type: "STATIC_LIBRARY", paths: { build: "." } }));
    writeFileSync(join(orderReply, "target-gen.json"), JSON.stringify({ name: "chat_schema_gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(orderDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Ninja\n");
    const schemaOut = join(orderDir, "schema.json");
    writeFileSync(
      join(orderDir, "build.ninja"),
      [
        "build nodetool_chat_host_backend: phony libbackend.a",
        "build libbackend.a: AR CMakeFiles/nodetool_chat_host_backend.dir/b.cpp.o",
        "build CMakeFiles/nodetool_chat_host_backend.dir/b.cpp.o: CXX_COMPILER b.cpp || cmake_object_order_depends_target_nodetool_chat_host_backend",
        "build cmake_object_order_depends_target_nodetool_chat_host_backend: phony || cmake_object_order_depends_target_nodetool_chatplugin",
        "build cmake_object_order_depends_target_nodetool_chatplugin: phony || cmake_object_order_depends_target_chat_schema_gen",
        "build cmake_object_order_depends_target_chat_schema_gen: phony || schema.json",
        "build chat_schema_gen: phony CMakeFiles/chat_schema_gen schema.json",
        "build schema.json: CUSTOM_COMMAND",
        `  COMMAND = node gen-schema.mjs -o "${schemaOut}"`
      ].join("\n")
    );
    const orderRes = selectCtestTargetsFromFileApi(orderDir, {
      tests: [{ name: "tst_chat", command: [join(orderDir, "tst_chat"), schemaOut] }]
    });
    expect(orderRes.targetNames).toEqual(["chat_schema_gen", "tst_chat"]);
    expect(orderRes.targetNames).not.toContain("nodetool_chat_host_backend");
    expect(orderRes.targetNames).not.toContain("nodetool_chatplugin");

    // CHN4-6: Xcode CMakeScripts exact target prefix (`gen` vs `gen_data`) and strict config (`Debug` vs `Release`).
    const xcPrefixDir = makeTempDir("chn4-xcode-prefix-");
    const xcPrefixReply = join(xcPrefixDir, ".cmake", "api", "v1", "reply");
    mkdirSync(xcPrefixReply, { recursive: true });
    mkdirSync(join(xcPrefixDir, "CMakeScripts"), { recursive: true });
    writeFileSync(join(xcPrefixReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(xcPrefixReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-gen.json" }, { jsonFile: "target-gen-data.json" }]
          }
        ]
      })
    );
    writeFileSync(join(xcPrefixReply, "target-test.json"), JSON.stringify({ name: "tst_gen", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_gen" }] }));
    writeFileSync(join(xcPrefixReply, "target-gen.json"), JSON.stringify({ name: "gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(xcPrefixReply, "target-gen-data.json"), JSON.stringify({ name: "gen_data", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(xcPrefixDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n");
    const genDataOut = join(xcPrefixDir, "gen-data.bin");
    const releaseOnlyOut = join(xcPrefixDir, "release-only.bin");
    writeFileSync(
      join(xcPrefixDir, "CMakeScripts", "gen_data_cmakeRulesBuildPhase.makeDebug"),
      `${genDataOut}:\n\techo data > $@\n`
    );
    writeFileSync(
      join(xcPrefixDir, "CMakeScripts", "gen_cmakeRulesBuildPhase.makeRelease"),
      `${releaseOnlyOut}:\n\techo rel > $@\n`
    );
    const xcPrefixRes = selectCtestTargetsFromFileApi(xcPrefixDir, {
      tests: [{ name: "tst_gen", command: [join(xcPrefixDir, "Debug/tst_gen"), genDataOut, releaseOnlyOut] }]
    });
    expect(xcPrefixRes.targetNames).toEqual(["gen_data", "tst_gen"]);
    expect(xcPrefixRes.targetNames).not.toContain("gen");

    // CHN4-7: Make parser allows dotfiles (`.hidden:`) and normalizes leading `./` outputs while excluding `.PHONY:`.
    const dotMakeDir = makeTempDir("chn4-make-dot-");
    const dotMakeReply = join(dotMakeDir, ".cmake", "api", "v1", "reply");
    mkdirSync(dotMakeReply, { recursive: true });
    mkdirSync(join(dotMakeDir, "CMakeFiles", "dot_gen.dir"), { recursive: true });
    writeFileSync(join(dotMakeReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(dotMakeReply, "codemodel.json"),
      JSON.stringify({
        configurations: [{ name: "Debug", targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-dot.json" }] }]
      })
    );
    writeFileSync(join(dotMakeReply, "target-test.json"), JSON.stringify({ name: "tst_dot", type: "EXECUTABLE", artifacts: [{ path: "tst_dot" }] }));
    writeFileSync(join(dotMakeReply, "target-dot.json"), JSON.stringify({ name: "dot_gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(dotMakeDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Unix Makefiles\n");
    writeFileSync(
      join(dotMakeDir, "CMakeFiles", "dot_gen.dir", "build.make"),
      ".PHONY: dot_gen\n.hidden:\n\techo ok > $@\n./rel-out.dat:\n\techo ok > $@\n"
    );
    const dotRes = selectCtestTargetsFromFileApi(dotMakeDir, {
      tests: [{ name: "tst_dot", command: [join(dotMakeDir, "tst_dot"), join(dotMakeDir, ".hidden"), join(dotMakeDir, "rel-out.dat")] }]
    });
    expect(dotRes.targetNames).toEqual(["dot_gen", "tst_dot"]);
    expect(dotRes.unresolvedGeneratedInputs).toEqual([]);
  });

  it("closes all CHN5 Xcode, Ninja Multi-Config, Make, shell, plist, CTest, compiler, and LLVM tool findings (CHN5-1, CHN5-2, CHN5-4..CHN5-14)", () => {
    // CHN5-1 & CHN5-2: Xcode preBuildCommands/preLinkCommands exact matching + *_buildpart_<n> exclusion before recipe inspection.
    const xcCmdDir = makeTempDir("chn5-xc-cmd-");
    const xcCmdReply = join(xcCmdDir, ".cmake", "api", "v1", "reply");
    mkdirSync(xcCmdReply, { recursive: true });
    mkdirSync(join(xcCmdDir, "CMakeScripts"), { recursive: true });
    writeFileSync(join(xcCmdReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(xcCmdReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-test.json" },
              { jsonFile: "target-gen.json" },
              { jsonFile: "target-linkgen.json" },
              { jsonFile: "target-gen-other.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(join(xcCmdReply, "target-test.json"), JSON.stringify({ name: "tst_xc", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_xc" }] }));
    writeFileSync(join(xcCmdReply, "target-gen.json"), JSON.stringify({ name: "gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(xcCmdReply, "target-linkgen.json"), JSON.stringify({ name: "linkgen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(xcCmdReply, "target-gen-other.json"), JSON.stringify({ name: "gen_other", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(xcCmdDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n");
    const preBuildOut = join(xcCmdDir, "data.bin");
    const preLinkOut = join(xcCmdDir, "linked.bin");
    const otherPhaseOut = join(xcCmdDir, "other.bin");
    writeFileSync(
      join(xcCmdDir, "CMakeScripts", "gen_preBuildCommands.makeDebug"),
      `all: gen_buildpart_0\n\ngen_buildpart_0:\n\tgen --output=${preBuildOut}\n`
    );
    writeFileSync(
      join(xcCmdDir, "CMakeScripts", "linkgen_preLinkCommands.makeDebug"),
      `linkgen_buildpart_1:\n\tgen -o ${preLinkOut}\n`
    );
    writeFileSync(
      join(xcCmdDir, "CMakeScripts", "gen_other_preBuildCommands.makeDebug"),
      `gen_other_buildpart_0:\n\tgen --output=${otherPhaseOut}\n`
    );
    const xcCmdRes = selectCtestTargetsFromFileApi(xcCmdDir, {
      tests: [{ name: "tst_xc", command: [join(xcCmdDir, "Debug/tst_xc"), preBuildOut, preLinkOut] }]
    });
    expect(xcCmdRes.targetNames).toEqual(["gen", "linkgen", "tst_xc"]);
    expect(xcCmdRes.targetNames).not.toContain("gen_other");
    expect(xcCmdRes.unresolvedGeneratedInputs).toEqual([]);

    // CHN5-4: Multi-config Ninja `cmake_object_order_depends_target_<name>_<UPPERCASE_CONFIG>` isolation in BOTH
    // resolveBuildOutputProducers AND selectPrepareItemsForBuild.
    const mcDir = makeTempDir("chn5-ninja-mc-");
    const mcReply = join(mcDir, ".cmake", "api", "v1", "reply");
    mkdirSync(mcReply, { recursive: true });
    writeFileSync(join(mcReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(mcReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          { name: "Debug", targets: [{ jsonFile: "target-foo.json" }, { jsonFile: "target-bar.json" }] },
          { name: "Release", targets: [{ jsonFile: "target-foo.json" }, { jsonFile: "target-bar.json" }] }
        ]
      })
    );
    writeFileSync(join(mcReply, "target-foo.json"), JSON.stringify({ name: "foo", type: "EXECUTABLE", artifacts: [{ path: "Debug/foo" }] }));
    writeFileSync(join(mcReply, "target-bar.json"), JSON.stringify({ name: "bar", type: "UTILITY", paths: { build: "." } }));
    const mcGuest = join(mcDir, "coverage-guest-bundle.js");
    const mcData = join(mcDir, "data.bin");
    writeFileSync(
      join(mcDir, "CMakeCache.txt"),
      `CMAKE_GENERATOR:INTERNAL=Ninja Multi-Config\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\nNODETOOL_GUEST_BUNDLE:FILEPATH=${mcGuest}\n`
    );
    mkdirSync(join(mcDir, "CMakeFiles"), { recursive: true });
    writeFileSync(
      join(mcDir, "CMakeFiles", "impl-Debug.ninja"),
      [
        "build Debug/foo: CXX_EXECUTABLE_LINKER CMakeFiles/foo.dir/Debug/foo.cpp.o",
        "build CMakeFiles/foo.dir/Debug/foo.cpp.o: CXX_COMPILER foo.cpp || cmake_object_order_depends_target_foo_DEBUG",
        "build cmake_object_order_depends_target_foo_DEBUG: phony || cmake_object_order_depends_target_bar_DEBUG",
        "build cmake_object_order_depends_target_bar_DEBUG: phony || data.bin",
        "build bar:Debug: phony CMakeFiles/bar-Debug data.bin",
        "build data.bin: CUSTOM_COMMAND",
        `  COMMAND = node gen.mjs --input "${mcGuest}" -o "${mcData}"`
      ].join("\n")
    );
    const mcSelected = selectCtestTargetsFromFileApi(mcDir, {
      tests: [{ name: "foo", command: [join(mcDir, "Debug/foo"), mcData] }]
    });
    expect(mcSelected.targetNames).toEqual(["bar", "foo"]);
    // Prepare traversal for `foo` alone must stop at unselected `cmake_object_order_depends_target_bar_DEBUG`.
    expect(
      selectPrepareItemsForBuild("graph-runner", mcDir, [[join(mcDir, "Debug/foo")]], { selectedTargetNames: ["foo"] })
    ).toEqual([]);
    // When `bar` is selected, `bar` DOES consume `NODETOOL_GUEST_BUNDLE`.
    expect(
      selectPrepareItemsForBuild("graph-runner", mcDir, [[join(mcDir, "Debug/foo")]], { selectedTargetNames: ["bar"] }).map((i) => i.cacheVar)
    ).toEqual(["NODETOOL_GUEST_BUNDLE"]);

    // CHN5-5 & CHN5-6: Multiline PBX `cd /build/sub\ngen -o data.bin` persists cwd strictly to subdir (never matching root);
    // independent Make recipes reset cwd per line; quoted `">data.bin"` and `# >data.bin` comments never emit redirect tokens.
    const shellPbxDir = makeTempDir("chn5-shell-pbx-");
    const shellPbxReply = join(shellPbxDir, ".cmake", "api", "v1", "reply");
    mkdirSync(shellPbxReply, { recursive: true });
    mkdirSync(join(shellPbxDir, "Demo.xcodeproj"), { recursive: true });
    writeFileSync(join(shellPbxReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(shellPbxReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-test.json" },
              { jsonFile: "target-cdgen.json" },
              { jsonFile: "target-quoted.json" },
              { jsonFile: "target-comment.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(join(shellPbxReply, "target-test.json"), JSON.stringify({ name: "tst_sh", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_sh" }] }));
    writeFileSync(join(shellPbxReply, "target-cdgen.json"), JSON.stringify({ name: "cdgen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(shellPbxReply, "target-quoted.json"), JSON.stringify({ name: "quoted_echo", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(shellPbxReply, "target-comment.json"), JSON.stringify({ name: "comment_printf", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(shellPbxDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n");
    const subDirPath = join(shellPbxDir, "sub");
    writeFileSync(
      join(shellPbxDir, "Demo.xcodeproj", "project.pbxproj"),
      `{
  objects = {
    T1 = { isa = PBXAggregateTarget; name = cdgen; buildPhases = (P1); };
    T2 = { isa = PBXAggregateTarget; name = quoted_echo; buildPhases = (P2); };
    T3 = { isa = PBXAggregateTarget; name = comment_printf; buildPhases = (P3); };
    P1 = { isa = PBXShellScriptBuildPhase; inputPaths = (); outputPaths = (); shellScript = "cd \\"${subDirPath}\\"\\ngen -o data.bin\\n"; };
    P2 = { isa = PBXShellScriptBuildPhase; inputPaths = (); outputPaths = (); shellScript = "echo \\">data.bin\\"\\necho '>data.bin'\\necho \\\\>data.bin\\n"; };
    P3 = { isa = PBXShellScriptBuildPhase; inputPaths = (); outputPaths = (); shellScript = "printf ok # >data.bin\\n"; };
  };
}`
    );
    // Subdir output matches `cdgen`!
    const subRes = selectCtestTargetsFromFileApi(shellPbxDir, {
      tests: [{ name: "tst_sh", command: [join(shellPbxDir, "Debug/tst_sh"), join(shellPbxDir, "sub", "data.bin")] }]
    });
    expect(subRes.targetNames).toEqual(["cdgen", "tst_sh"]);
    // Root `data.bin` must NOT match `cdgen` (active cwd was `/build/sub`), nor `quoted_echo`, nor `comment_printf`!
    const rootRes = selectCtestTargetsFromFileApi(shellPbxDir, {
      tests: [{ name: "tst_sh", command: [join(shellPbxDir, "Debug/tst_sh"), join(shellPbxDir, "data.bin")] }]
    });
    expect(rootRes.targetNames).toEqual(["tst_sh"]);

    // Independent Make recipes reset working directory across lines (and CHN5-11: `.NOTINTERMEDIATE` is ignored).
    const makeResetDir = makeTempDir("chn5-make-reset-");
    const makeResetReply = join(makeResetDir, ".cmake", "api", "v1", "reply");
    mkdirSync(makeResetReply, { recursive: true });
    mkdirSync(join(makeResetDir, "CMakeFiles", "mkgen.dir"), { recursive: true });
    writeFileSync(join(makeResetReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(makeResetReply, "codemodel.json"),
      JSON.stringify({ configurations: [{ name: "Debug", targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-mk.json" }] }] })
    );
    writeFileSync(join(makeResetReply, "target-test.json"), JSON.stringify({ name: "tst_mk", type: "EXECUTABLE", artifacts: [{ path: "tst_mk" }] }));
    writeFileSync(join(makeResetReply, "target-mk.json"), JSON.stringify({ name: "mkgen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(makeResetDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Unix Makefiles\n");
    writeFileSync(
      join(makeResetDir, "CMakeFiles", "mkgen.dir", "build.make"),
      [
        ".NOTINTERMEDIATE: mkgen",
        "CMakeFiles/mkgen:",
        `\tcd ${join(makeResetDir, "sub")}`,
        "\tgen -o data.bin",
        ""
      ].join("\n")
    );
    // Because Make runs each tab line in a fresh subshell, `gen -o data.bin` writes root `data.bin`, NOT `sub/data.bin`!
    expect(
      selectCtestTargetsFromFileApi(makeResetDir, {
        tests: [{ name: "tst_mk", command: [join(makeResetDir, "tst_mk"), join(makeResetDir, "data.bin")] }]
      }).targetNames
    ).toEqual(["mkgen", "tst_mk"]);
    expect(
      selectCtestTargetsFromFileApi(makeResetDir, {
        tests: [{ name: "tst_mk", command: [join(makeResetDir, "tst_mk"), join(makeResetDir, "sub", "data.bin")] }]
      }).targetNames
    ).toEqual(["tst_mk"]);
    // `.NOTINTERMEDIATE` must never be registered as a build output.
    expect(
      selectCtestTargetsFromFileApi(makeResetDir, {
        tests: [{ name: "tst_mk", command: [join(makeResetDir, "tst_mk"), join(makeResetDir, ".NOTINTERMEDIATE")] }]
      }).targetNames
    ).toEqual(["tst_mk"]);

    // CHN5-7: CMake Xcode `if test "$CONFIGURATION" = "Release"; then ... fi` skipped under Debug selection for BOTH outputs and prepare inputs.
    const cfgDir = makeTempDir("chn5-xc-cfg-");
    const cfgReply = join(cfgDir, ".cmake", "api", "v1", "reply");
    mkdirSync(cfgReply, { recursive: true });
    mkdirSync(join(cfgDir, "Demo.xcodeproj"), { recursive: true });
    const cfgGuest = join(cfgDir, "coverage-guest-bundle.js");
    const cfgGpu = join(cfgDir, "coverage-gpu-catalog.json");
    const debugOut = join(cfgDir, "debug-data.bin");
    const releaseOut = join(cfgDir, "release-data.bin");
    writeFileSync(join(cfgReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(cfgReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          { name: "Debug", targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-gen.json" }] },
          { name: "Release", targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-gen.json" }] }
        ]
      })
    );
    writeFileSync(join(cfgReply, "target-test.json"), JSON.stringify({ name: "tst_cfg", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_cfg" }] }));
    writeFileSync(join(cfgReply, "target-gen.json"), JSON.stringify({ name: "cfg_gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(
      join(cfgDir, "CMakeCache.txt"),
      [
        "CMAKE_GENERATOR:INTERNAL=Xcode",
        "CMAKE_CONFIGURATION_TYPES:STRING=Debug;Release",
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${cfgGuest}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${cfgGpu}`
      ].join("\n")
    );
    const cfgScript = [
      "set -e",
      'if test "$CONFIGURATION" = "Debug"; then :',
      `  gen --input "${cfgGuest}" --output "${debugOut}"`,
      "fi",
      'if test "$CONFIGURATION" = "Release"; then :',
      `  gen --input "${cfgGpu}" --output "${releaseOut}"`,
      "fi"
    ]
      .join("\\n")
      .replace(/"/g, '\\"');
    writeFileSync(
      join(cfgDir, "Demo.xcodeproj", "project.pbxproj"),
      `{
  objects = {
    T1 = { isa = PBXAggregateTarget; name = cfg_gen; buildPhases = (P1); };
    P1 = { isa = PBXShellScriptBuildPhase; inputPaths = (); outputPaths = (); shellScript = "${cfgScript}"; };
  };
}`
    );
    // Under Debug: `debugOut` selects `cfg_gen`, while `releaseOut` does NOT!
    expect(
      selectCtestTargetsFromFileApi(cfgDir, {
        tests: [{ name: "tst_cfg", command: [join(cfgDir, "Debug/tst_cfg"), debugOut] }]
      }).targetNames
    ).toEqual(["cfg_gen", "tst_cfg"]);
    expect(
      selectCtestTargetsFromFileApi(cfgDir, {
        tests: [{ name: "tst_cfg", command: [join(cfgDir, "Debug/tst_cfg"), releaseOut] }]
      }).targetNames
    ).toEqual(["tst_cfg"]);
    // Under Debug: prepare selects ONLY `NODETOOL_GUEST_BUNDLE` (from Debug block), skipping `NODETOOL_GPU_CATALOG` (Release-only)!
    expect(
      selectPrepareItemsForBuild("graph-runner", cfgDir, [[join(cfgDir, "Debug/tst_cfg")]], {
        selectedTargetNames: ["cfg_gen"],
        configName: "Debug"
      }).map((i) => i.cacheVar)
    ).toEqual(["NODETOOL_GUEST_BUNDLE"]);

    // CHN5-8: `PBXProject.projectDirPath` resolved from `rootObject` relative to `.xcodeproj` parent (`/src/out/Demo.xcodeproj` + `..` -> `/src`).
    const srcRootDir = makeTempDir("chn5-projdir-");
    const outBuildDir = join(srcRootDir, "out");
    const outReply = join(outBuildDir, ".cmake", "api", "v1", "reply");
    mkdirSync(outReply, { recursive: true });
    mkdirSync(join(outBuildDir, "Demo.xcodeproj"), { recursive: true });
    writeFileSync(join(outReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(outReply, "codemodel.json"),
      JSON.stringify({ configurations: [{ name: "Debug", targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-gen.json" }] }] })
    );
    writeFileSync(join(outReply, "target-test.json"), JSON.stringify({ name: "tst_pd", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_pd" }] }));
    writeFileSync(join(outReply, "target-gen.json"), JSON.stringify({ name: "pd_gen", type: "UTILITY", paths: { build: "." } }));
    const pdGuest = join(srcRootDir, "prepared", "coverage-guest-bundle.js");
    writeFileSync(
      join(outBuildDir, "CMakeCache.txt"),
      `CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\nNODETOOL_GUEST_BUNDLE:FILEPATH=${pdGuest}\n`
    );
    writeFileSync(
      join(outBuildDir, "Demo.xcodeproj", "project.pbxproj"),
      `{
  rootObject = PROJ0001;
  objects = {
    PROJ0001 = { isa = PBXProject; projectDirPath = ".."; };
    T1 = { isa = PBXAggregateTarget; name = pd_gen; buildPhases = (P1, P2); };
    P1 = {
      isa = PBXShellScriptBuildPhase;
      inputPaths = ("$(SRCROOT)/prepared/coverage-guest-bundle.js");
      outputPaths = ("$(PROJECT_DIR)/out/from-projdir.bin", "out/from-rel.bin");
      shellScript = "";
    };
    P2 = {
      isa = PBXShellScriptBuildPhase;
      inputPaths = ();
      outputPaths = ();
      shellScript = "gen -o out/from-shell.bin";
    };
  };
}`
    );
    const pdRes = selectCtestTargetsFromFileApi(outBuildDir, {
      tests: [
        {
          name: "tst_pd",
          command: [
            join(outBuildDir, "Debug/tst_pd"),
            join(outBuildDir, "from-projdir.bin"),
            join(outBuildDir, "from-rel.bin"),
            join(outBuildDir, "from-shell.bin")
          ]
        }
      ]
    });
    expect(pdRes.targetNames).toEqual(["pd_gen", "tst_pd"]);
    expect(
      selectPrepareItemsForBuild("graph-runner", outBuildDir, [[join(outBuildDir, "Debug/tst_pd")]], {
        selectedTargetNames: ["pd_gen"]
      }).map((i) => i.cacheVar)
    ).toEqual(["NODETOOL_GUEST_BUNDLE"]);

    // CHN5-9: PBX target maps to at most one codemodel target; exact `target.name` across full codemodel wins over `productName`
    // (bundle `name = gen_app, productName = gen` must NOT leak phases onto utility `name = gen`).
    const ambigDir = makeTempDir("chn5-pbx-ambig-");
    const ambigReply = join(ambigDir, ".cmake", "api", "v1", "reply");
    mkdirSync(ambigReply, { recursive: true });
    mkdirSync(join(ambigDir, "Demo.xcodeproj"), { recursive: true });
    writeFileSync(join(ambigReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(ambigReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [{ jsonFile: "target-test.json" }, { jsonFile: "target-bundle.json" }, { jsonFile: "target-util.json" }]
          }
        ]
      })
    );
    writeFileSync(join(ambigReply, "target-test.json"), JSON.stringify({ name: "tst_amb", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_amb" }] }));
    writeFileSync(
      join(ambigReply, "target-bundle.json"),
      JSON.stringify({ name: "gen_app", type: "EXECUTABLE", isAppBundle: true, nameOnDisk: "gen.app", artifacts: [{ path: "Debug/gen.app/Contents/MacOS/gen" }] })
    );
    writeFileSync(join(ambigReply, "target-util.json"), JSON.stringify({ name: "gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(join(ambigDir, "CMakeCache.txt"), "CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n");
    writeFileSync(
      join(ambigDir, "Demo.xcodeproj", "project.pbxproj"),
      `{
  objects = {
    B1 = { isa = PBXNativeTarget; name = gen_app; productName = gen; buildPhases = (PB1); };
    U1 = { isa = PBXAggregateTarget; name = gen; productName = gen; buildPhases = (); };
    PB1 = { isa = PBXShellScriptBuildPhase; inputPaths = (); outputPaths = ("$(BUILD_DIR)/bundle-secret.bin"); shellScript = ""; };
  };
}`
    );
    const ambigRes = selectCtestTargetsFromFileApi(ambigDir, {
      tests: [{ name: "tst_amb", command: [join(ambigDir, "Debug/tst_amb"), join(ambigDir, "bundle-secret.bin")] }]
    });
    expect(ambigRes.targetNames).toEqual(["tst_amb"]);
    expect(ambigRes.unresolvedGeneratedInputs).toEqual([join(ambigDir, "bundle-secret.bin")]);

    // CHN5-10: Malformed OpenStep plist `outputPaths=(a;` fails fast cleanly without infinite loop.
    const plistStart = performance.now();
    expect(() => parseOpenStepPlistObjects("outputPaths=(a;")).toThrow(/OpenStep plist/);
    expect(() => parseOpenStepPlistObjects("{ objects = { A = { outputPaths = (a; }; }; }")).toThrow(/OpenStep plist/);
    expect(performance.now() - plistStart).toBeLessThan(100);

    // CHN5-12: Flagged output operands (`--output /build/Debug/other` and `--output=/build/Debug/other`) skipped BEFORE
    // `exeByArtifact` lookup in BOTH `selectCtestTargetsFromFileApi` and `selectPrepareItemsForBuild`.
    const flagDir = makeTempDir("chn5-flag-out-");
    const flagReply = join(flagDir, ".cmake", "api", "v1", "reply");
    mkdirSync(flagReply, { recursive: true });
    writeFileSync(join(flagReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(flagReply, "codemodel.json"),
      JSON.stringify({ configurations: [{ name: "Debug", targets: [{ jsonFile: "target-runner.json" }, { jsonFile: "target-other.json" }] }] })
    );
    const flagGuest = join(flagDir, "coverage-guest-bundle.js");
    writeFileSync(join(flagReply, "target-runner.json"), JSON.stringify({ name: "runner", type: "EXECUTABLE", artifacts: [{ path: "Debug/runner" }] }));
    writeFileSync(
      join(flagReply, "target-other.json"),
      JSON.stringify({
        name: "other",
        type: "EXECUTABLE",
        artifacts: [{ path: "Debug/other" }],
        compileGroups: [{ defines: [{ define: `GUEST="${flagGuest}"` }] }]
      })
    );
    writeFileSync(
      join(flagDir, "CMakeCache.txt"),
      `CMAKE_GENERATOR:INTERNAL=Ninja Multi-Config\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\nNODETOOL_GUEST_BUNDLE:FILEPATH=${flagGuest}\n`
    );
    const flagCmds = [
      [join(flagDir, "Debug/runner"), "--output", join(flagDir, "Debug/other")],
      [join(flagDir, "Debug/runner"), `--output=${join(flagDir, "Debug/other")}`]
    ];
    const flagRes = selectCtestTargetsFromFileApi(flagDir, {
      tests: [
        { name: "t1", command: flagCmds[0] },
        { name: "t2", command: flagCmds[1] }
      ]
    });
    expect(flagRes.targetNames).toEqual(["runner"]);
    expect(flagRes.targetNames).not.toContain("other");
    // Prepare selection must NOT select `other` (or its compileGroup guest bundle) from flagged output operands!
    expect(selectPrepareItemsForBuild("graph-runner", flagDir, flagCmds)).toEqual([]);

    // CHN5-13: `CC=clang-23` + GCC `clang++-23` + Clang-16 `clang++` must throw Clang identity error cleanly.
    expect(() =>
      resolveCoverageCompilers({ CC: "/opt/llvm/bin/clang-23" }, "linux", {
        commandExists: (cmd) =>
          cmd === "/opt/llvm/bin/clang-23" || cmd === "/opt/llvm/bin/clang++-23" || cmd === "/opt/llvm/bin/clang++",
        readVersion: (cmd) => {
          if (cmd === "/opt/llvm/bin/clang-23") return "clang version 23.1.0";
          if (cmd === "/opt/llvm/bin/clang++-23") return "g++ (GCC) 13.2.0";
          if (cmd === "/opt/llvm/bin/clang++") return "clang version 16.0.6";
          return null;
        }
      })
    ).toThrow(/failed Clang identity verification/);

    // CHN5-14: Unversioned compiler + mismatched LLVM 18 profdata override and LLVM 12 cov override must throw cleanly!
    expect(() =>
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: "/usr/bin/clang++" },
        { LLVM_PROFDATA: "/opt/llvm18/bin/llvm-profdata", LLVM_COV: "/opt/llvm12/bin/llvm-cov" },
        "linux",
        null,
        {
          commandExists: (cmd) => cmd === "/opt/llvm18/bin/llvm-profdata" || cmd === "/opt/llvm12/bin/llvm-cov",
          readVersion: (cmd) => {
            if (cmd === "/opt/llvm18/bin/llvm-profdata") return "LLVM version 18.1.8";
            if (cmd === "/opt/llvm12/bin/llvm-cov") return "LLVM version 12.0.1";
            return null;
          }
        }
      )
    ).toThrow(/No compatible llvm-profdata\/llvm-cov pair/);
  });

  it("handles CHN6 Xcode cd prepare, one-line if/else, global multi-xcodeproj claims, and LLVM 14 profdata merge --version fallback (CHN6-1..CHN6-4)", () => {
    // CHN6-1: Xcode prepare tracks `cd` working directory across PBX shell script lines when `projectDirPath = ".."`.
    const cdSrcRoot = makeTempDir("chn6-xc-cd-prep-");
    const cdBuildDir = join(cdSrcRoot, "out");
    const cdReply = join(cdBuildDir, ".cmake", "api", "v1", "reply");
    mkdirSync(cdReply, { recursive: true });
    mkdirSync(join(cdBuildDir, "Demo.xcodeproj"), { recursive: true });
    const cdGuest = join(cdBuildDir, "coverage-guest-bundle.js");
    const cdGpu = join(cdBuildDir, "coverage-gpu-catalog.json");
    writeFileSync(join(cdReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(cdReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          { name: "Debug", targets: [{ jsonFile: "target-tst.json" }, { jsonFile: "target-stage.json" }, { jsonFile: "target-wrongcd.json" }] }
        ]
      })
    );
    writeFileSync(
      join(cdReply, "target-tst.json"),
      JSON.stringify({
        id: "tst_cd::@root",
        name: "tst_cd",
        type: "EXECUTABLE",
        artifacts: [{ path: "Debug/tst_cd" }],
        dependencies: [{ id: "stage_after_cd::@root" }]
      })
    );
    writeFileSync(join(cdReply, "target-stage.json"), JSON.stringify({ id: "stage_after_cd::@root", name: "stage_after_cd", type: "UTILITY" }));
    writeFileSync(join(cdReply, "target-wrongcd.json"), JSON.stringify({ id: "wrong_cd::@root", name: "wrong_cd", type: "UTILITY" }));
    writeFileSync(
      join(cdBuildDir, "CMakeCache.txt"),
      [
        "CMAKE_GENERATOR:INTERNAL=Xcode",
        "CMAKE_CONFIGURATION_TYPES:STRING=Debug;Release",
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${cdGuest}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${cdGpu}`
      ].join("\n")
    );
    writeFileSync(
      join(cdBuildDir, "Demo.xcodeproj", "project.pbxproj"),
      `{
  rootObject = PROJ0001;
  objects = {
    PROJ0001 = { isa = PBXProject; projectDirPath = ".."; };
    T1 = { isa = PBXAggregateTarget; name = stage_after_cd; buildPhases = (P1); };
    T2 = { isa = PBXAggregateTarget; name = wrong_cd; buildPhases = (P2); };
    P1 = {
      isa = PBXShellScriptBuildPhase;
      inputPaths = ();
      outputPaths = ();
      shellScript = "cd \\"${cdBuildDir}\\"\\ncp coverage-guest-bundle.js staged.js";
    };
    P2 = {
      isa = PBXShellScriptBuildPhase;
      inputPaths = ();
      outputPaths = ();
      shellScript = "cd other\\ncp coverage-gpu-catalog.json staged.json";
    };
  };
}`
    );
    expect(
      selectPrepareItemsForBuild("graph-runner", cdBuildDir, [[join(cdBuildDir, "Debug/tst_cd")]]).map((i) => i.cacheVar)
    ).toEqual(["NODETOOL_GUEST_BUNDLE"]);
    // `cd other` changes cwd away from `cdBuildDir`, so relative `coverage-gpu-catalog.json` must NOT match `cdGpu`!
    expect(
      selectPrepareItemsForBuild("graph-runner", cdBuildDir, [], { selectedTargetNames: ["wrong_cd"] })
    ).toEqual([]);

    // CHN6-2: One-line semicolon-delimited Xcode `if ... ; then ... ; else ... ; fi` selects Debug vs Release cleanly.
    const inlineIfDir = makeTempDir("chn6-xc-inline-if-");
    const inlineIfReply = join(inlineIfDir, ".cmake", "api", "v1", "reply");
    mkdirSync(inlineIfReply, { recursive: true });
    mkdirSync(join(inlineIfDir, "Inline.xcodeproj"), { recursive: true });
    writeFileSync(join(inlineIfReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(inlineIfReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          { name: "Debug", targets: [{ jsonFile: "target-tst-d.json" }, { jsonFile: "target-gen.json" }] },
          { name: "Release", targets: [{ jsonFile: "target-tst-r.json" }, { jsonFile: "target-gen.json" }] }
        ]
      })
    );
    writeFileSync(join(inlineIfReply, "target-tst-d.json"), JSON.stringify({ name: "tst_inline", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_inline" }] }));
    writeFileSync(join(inlineIfReply, "target-tst-r.json"), JSON.stringify({ name: "tst_inline", type: "EXECUTABLE", artifacts: [{ path: "Release/tst_inline" }] }));
    writeFileSync(join(inlineIfReply, "target-gen.json"), JSON.stringify({ name: "gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(
      join(inlineIfDir, "CMakeCache.txt"),
      "CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n"
    );
    writeFileSync(
      join(inlineIfDir, "Inline.xcodeproj", "project.pbxproj"),
      `{
  objects = {
    T1 = { isa = PBXAggregateTarget; name = gen; buildPhases = (P1); };
    P1 = {
      isa = PBXShellScriptBuildPhase;
      inputPaths = ();
      outputPaths = ();
      shellScript = "if test \\"$CONFIGURATION\\" = \\"Debug\\"; then echo \\"a; else b; fi\\"; gen -o debug.bin; else gen -o release.bin; fi";
    };
  };
}`
    );
    // Debug: `debug.bin` selects `gen`, while `release.bin` does NOT.
    expect(
      selectCtestTargetsFromFileApi(
        inlineIfDir,
        { tests: [{ name: "t", command: [join(inlineIfDir, "Debug/tst_inline"), join(inlineIfDir, "debug.bin")] }] },
        { configName: "Debug" }
      ).targetNames
    ).toEqual(["gen", "tst_inline"]);
    expect(
      selectCtestTargetsFromFileApi(
        inlineIfDir,
        { tests: [{ name: "t", command: [join(inlineIfDir, "Debug/tst_inline"), join(inlineIfDir, "release.bin")] }] },
        { configName: "Debug" }
      ).targetNames
    ).toEqual(["tst_inline"]);
    // Release: `release.bin` selects `gen`, while `debug.bin` does NOT.
    expect(
      selectCtestTargetsFromFileApi(
        inlineIfDir,
        { tests: [{ name: "t", command: [join(inlineIfDir, "Release/tst_inline"), join(inlineIfDir, "release.bin")] }] },
        { configName: "Release" }
      ).targetNames
    ).toEqual(["gen", "tst_inline"]);
    expect(
      selectCtestTargetsFromFileApi(
        inlineIfDir,
        { tests: [{ name: "t", command: [join(inlineIfDir, "Release/tst_inline"), join(inlineIfDir, "debug.bin")] }] },
        { configName: "Release" }
      ).targetNames
    ).toEqual(["tst_inline"]);

    // CHN6-3: Exact `target.name` claims accumulate globally across ALL `.xcodeproj` files before `productName` fallback.
    // Case A: Two projects where `A_First.xcodeproj` has `foreign` (`productName = gen`, output `foreign.bin`) and
    // `Z_Second.xcodeproj` has exact `gen`, plus codemodel target `foreign` producing `foreign.bin` (via isGenerated)
    // and/or exact-name match. Requesting `foreign.bin` must select `foreign`, NEVER `gen`.
    const twoProjDir = makeTempDir("chn6-two-xcodeproj-");
    const twoProjReply = join(twoProjDir, ".cmake", "api", "v1", "reply");
    mkdirSync(twoProjReply, { recursive: true });
    mkdirSync(join(twoProjDir, "A_First.xcodeproj"), { recursive: true });
    mkdirSync(join(twoProjDir, "Z_Second.xcodeproj"), { recursive: true });
    writeFileSync(join(twoProjReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(twoProjReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [
              { jsonFile: "target-tst.json" },
              { jsonFile: "target-gen.json" },
              { jsonFile: "target-foreign.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(join(twoProjReply, "target-tst.json"), JSON.stringify({ name: "tst_two", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_two" }] }));
    writeFileSync(join(twoProjReply, "target-gen.json"), JSON.stringify({ name: "gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(
      join(twoProjReply, "target-foreign.json"),
      JSON.stringify({
        name: "foreign",
        type: "UTILITY",
        paths: { build: "." },
        sources: [{ path: join(twoProjDir, "foreign.bin"), isGenerated: true }]
      })
    );
    writeFileSync(
      join(twoProjDir, "CMakeCache.txt"),
      "CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n"
    );
    // `A_First.xcodeproj` sorts first and has an unmatched PBX target `foreign_pbx` with `productName = gen` outputting `foreign.bin`;
    // `Z_Second.xcodeproj` has exact target `gen`. Global exact-name pass claims `gen` first so `foreign_pbx` cannot hijack `gen`.
    writeFileSync(
      join(twoProjDir, "A_First.xcodeproj", "project.pbxproj"),
      `{
  objects = {
    F1 = { isa = PBXAggregateTarget; name = foreign_pbx; productName = gen; buildPhases = (PF1); };
    PF1 = { isa = PBXShellScriptBuildPhase; inputPaths = (); outputPaths = ("$(BUILD_DIR)/foreign.bin"); shellScript = ""; };
  };
}`
    );
    writeFileSync(
      join(twoProjDir, "Z_Second.xcodeproj", "project.pbxproj"),
      `{
  objects = {
    G1 = { isa = PBXAggregateTarget; name = gen; productName = gen; buildPhases = (); };
  };
}`
    );
    expect(
      selectCtestTargetsFromFileApi(twoProjDir, {
        tests: [{ name: "t", command: [join(twoProjDir, "Debug/tst_two"), join(twoProjDir, "foreign.bin")] }]
      }).targetNames
    ).toEqual(["foreign", "tst_two"]);

    // Case B: Second `.xcodeproj` has target `foreign` (not in codemodel) with `productName = gen` and output `foreign.bin`
    // while first `.xcodeproj` has exact target `gen`. Requesting `foreign.bin` must NOT select `gen`.
    const twoProjUnmatchedDir = makeTempDir("chn6-two-xcodeproj-unmatched-");
    const twoProjUnmatchedReply = join(twoProjUnmatchedDir, ".cmake", "api", "v1", "reply");
    mkdirSync(twoProjUnmatchedReply, { recursive: true });
    mkdirSync(join(twoProjUnmatchedDir, "App1.xcodeproj"), { recursive: true });
    mkdirSync(join(twoProjUnmatchedDir, "App2.xcodeproj"), { recursive: true });
    writeFileSync(join(twoProjUnmatchedReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(twoProjUnmatchedReply, "codemodel.json"),
      JSON.stringify({
        configurations: [{ name: "Debug", targets: [{ jsonFile: "target-tst.json" }, { jsonFile: "target-gen.json" }] }]
      })
    );
    writeFileSync(join(twoProjUnmatchedReply, "target-tst.json"), JSON.stringify({ name: "tst_two2", type: "EXECUTABLE", artifacts: [{ path: "Debug/tst_two2" }] }));
    writeFileSync(join(twoProjUnmatchedReply, "target-gen.json"), JSON.stringify({ name: "gen", type: "UTILITY", paths: { build: "." } }));
    writeFileSync(
      join(twoProjUnmatchedDir, "CMakeCache.txt"),
      "CMAKE_GENERATOR:INTERNAL=Xcode\nCMAKE_CONFIGURATION_TYPES:STRING=Debug;Release\n"
    );
    writeFileSync(
      join(twoProjUnmatchedDir, "App1.xcodeproj", "project.pbxproj"),
      `{
  objects = {
    G1 = { isa = PBXAggregateTarget; name = gen; productName = gen; buildPhases = (); };
  };
}`
    );
    writeFileSync(
      join(twoProjUnmatchedDir, "App2.xcodeproj", "project.pbxproj"),
      `{
  objects = {
    F1 = { isa = PBXAggregateTarget; name = foreign; productName = gen; buildPhases = (PF1); };
    PF1 = { isa = PBXShellScriptBuildPhase; inputPaths = (); outputPaths = ("$(BUILD_DIR)/foreign.bin"); shellScript = ""; };
  };
}`
    );
    expect(
      selectCtestTargetsFromFileApi(twoProjUnmatchedDir, {
        tests: [{ name: "t", command: [join(twoProjUnmatchedDir, "Debug/tst_two2"), join(twoProjUnmatchedDir, "foreign.bin")] }]
      }).targetNames
    ).toEqual(["tst_two2"]);

    // CHN6-4: LLVM 14 `llvm-profdata --version` exits 1 while `llvm-profdata merge --version` prints `LLVM version 14.0.6`.
    const llvm14Dir = makeTempDir("chn6-llvm14-");
    const clang14 = join(llvm14Dir, "clang++");
    const prof14 = join(llvm14Dir, "llvm-profdata");
    const cov14 = join(llvm14Dir, "llvm-cov");
    writeFileSync(clang14, "#!/bin/sh\necho 'clang version 14.0.6'\n");
    writeFileSync(
      prof14,
      "#!/bin/sh\nif [ \"$1\" = \"merge\" ] && [ \"$2\" = \"--version\" ]; then\n  echo 'LLVM version 14.0.6'\n  exit 0\nfi\necho 'llvm-profdata: Unknown command line argument --version' >&2\nexit 1\n"
    );
    writeFileSync(cov14, "#!/bin/sh\necho 'LLVM version 14.0.6'\n");
    chmodSync(clang14, 0o755);
    chmodSync(prof14, 0o755);
    chmodSync(cov14, 0o755);

    expect(
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: clang14 },
        {},
        "linux"
      )
    ).toEqual({
      profdata: { command: prof14, argsPrefix: [] },
      cov: { command: cov14, argsPrefix: [] }
    });

    // Strict `profMajor === covMajor` check still rejects LLVM 14 profdata paired with LLVM 16 cov.
    const cov16 = join(llvm14Dir, "llvm-cov-16");
    writeFileSync(cov16, "#!/bin/sh\necho 'LLVM version 16.0.6'\n");
    chmodSync(cov16, 0o755);
    expect(() =>
      resolveLlvmTools(
        { CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: clang14 },
        { LLVM_PROFDATA: prof14, LLVM_COV: cov16 },
        "linux",
        null,
        {
          readVersion: (cmd, args = ["--version"]) => {
            if (cmd === clang14) return "clang version 14.0.6";
            if (cmd === prof14) return args[0] === "merge" ? "LLVM version 14.0.6" : null;
            if (cmd === cov16) return "LLVM version 16.0.6";
            return null;
          }
        }
      )
    ).toThrow(/No compatible llvm-profdata\/llvm-cov pair/);
  });
});

describe("prepare selection per project (CHN2-6, CHN3-8)", () => {
  it("selects prepare steps strictly from CTest args, target compileGroups, or target build rules, never unused CMakeCache FILEPATH entries", () => {
    // CHN3-8: even with stale/reused `FILEPATH` entries in CMakeCache.txt, `providers` must NOT run graph-runner prepare steps.
    const buildDir = makeTempDir("prep-providers-");
    const guestOut = join(buildDir, "coverage-guest-bundle.js");
    const gpuOut = join(buildDir, "coverage-gpu-catalog.json");
    writeFileSync(
      join(buildDir, "CMakeCache.txt"),
      [
        "CMAKE_GENERATOR:INTERNAL=Ninja",
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${guestOut}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${gpuOut}`
      ].join("\n")
    );
    writeFileSync(
      join(buildDir, "build.ninja"),
      [
        "build tst_providers: CXX_EXECUTABLE_LINKER CMakeFiles/tst_providers.dir/tst_providers.cpp.o",
        "build CMakeFiles/tst_providers.dir/tst_providers.cpp.o: CXX_COMPILER",
        "  DEFINES = -DPROVIDERS_ONLY=1"
      ].join("\n")
    );

    const providerCommands = [[join(buildDir, "tst_providers"), "stream"]];
    expect(selectPrepareItemsForBuild("providers", buildDir, providerCommands)).toEqual([]);

    const calls = [];
    const executed = ensurePrepareArtifacts("providers", buildDir, root, {
      ctestCommands: providerCommands,
      runProcess: (cmd, args) => {
        calls.push([cmd, ...args]);
        return { status: 0, signal: null };
      }
    });
    expect(executed).toEqual([]);
    expect(calls).toEqual([]);

    // graph-runner itself (CTest arg references) selects both prepare steps.
    const grDir = makeTempDir("prep-gr-");
    const grGuest = join(grDir, "coverage-guest-bundle.js");
    const grGpu = join(grDir, "coverage-gpu-catalog.json");
    writeFileSync(
      join(grDir, "CMakeCache.txt"),
      [
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${grGuest}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${grGpu}`
      ].join("\n")
    );
    const grItems = selectPrepareItemsForBuild("graph-runner", grDir, [
      [join(grDir, "gr_state_tests"), grGuest],
      [join(grDir, "gr_gpu_tests"), grGpu]
    ]);
    expect(grItems.map((i) => i.cacheVar)).toEqual(["NODETOOL_GUEST_BUNDLE", "NODETOOL_GPU_CATALOG"]);

    // node-editor consumes NODETOOL_GUEST_BUNDLE via target compileGroups defines, NOT NODETOOL_GPU_CATALOG.
    const neDir = makeTempDir("prep-ne-");
    const neReply = join(neDir, ".cmake", "api", "v1", "reply");
    mkdirSync(neReply, { recursive: true });
    const neGuest = join(neDir, "coverage-guest-bundle.js");
    const neGpu = join(neDir, "coverage-gpu-catalog.json");
    writeFileSync(
      join(neDir, "CMakeCache.txt"),
      [
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${neGuest}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${neGpu}`
      ].join("\n")
    );
    writeFileSync(join(neReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(neReply, "codemodel.json"),
      JSON.stringify({ configurations: [{ name: "Debug", targets: [{ jsonFile: "target-local.json" }] }] })
    );
    writeFileSync(
      join(neReply, "target-local.json"),
      JSON.stringify({
        id: "node_editor_local_run_tests::@root",
        name: "node_editor_local_run_tests",
        type: "EXECUTABLE",
        artifacts: [{ path: "node_editor_local_run_tests" }],
        compileGroups: [{ defines: [{ define: `GUEST_BUNDLE="${neGuest}"` }] }]
      })
    );
    const neItems = selectPrepareItemsForBuild("node-editor", neDir, [[join(neDir, "node_editor_local_run_tests")]]);
    expect(neItems.map((i) => i.cacheVar)).toEqual(["NODETOOL_GUEST_BUNDLE"]);

    // Selected target Ninja DEFINES rule also triggers prepare consumption even without codemodel compileGroups.
    const ninjaPrepDir = makeTempDir("prep-ne-ninja-");
    const ninjaGuest = join(ninjaPrepDir, "coverage-guest-bundle.js");
    writeFileSync(
      join(ninjaPrepDir, "CMakeCache.txt"),
      [
        "CMAKE_GENERATOR:INTERNAL=Ninja",
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${ninjaGuest}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${join(ninjaPrepDir, "coverage-gpu-catalog.json")}`
      ].join("\n")
    );
    writeFileSync(
      join(ninjaPrepDir, "build.ninja"),
      [
        "build node_editor_local_run_tests: CXX_EXECUTABLE_LINKER CMakeFiles/node_editor_local_run_tests.dir/test.cpp.o",
        "build CMakeFiles/node_editor_local_run_tests.dir/test.cpp.o: CXX_COMPILER",
        `  DEFINES = -DGUEST_BUNDLE=\\"${ninjaGuest}\\"`
      ].join("\n")
    );
    const ninjaPrepItems = selectPrepareItemsForBuild("node-editor", ninjaPrepDir, [
      [join(ninjaPrepDir, "node_editor_local_run_tests")]
    ]);
    expect(ninjaPrepItems.map((i) => i.cacheVar)).toEqual(["NODETOOL_GUEST_BUNDLE"]);

    // CHN4-3: Xcode selected utility with legacy `.makeDebug` prereq (`data.bin: /build/coverage-guest-bundle.js`)
    // triggers NODETOOL_GUEST_BUNDLE (while unselected target referencing gpu catalog does not).
    const xcMakePrepDir = makeTempDir("prep-xc-make-");
    const xcMakeReply = join(xcMakePrepDir, ".cmake", "api", "v1", "reply");
    mkdirSync(xcMakeReply, { recursive: true });
    mkdirSync(join(xcMakePrepDir, "CMakeScripts"), { recursive: true });
    const xcMakeGuest = join(xcMakePrepDir, "coverage-guest-bundle.js");
    const xcMakeGpu = join(xcMakePrepDir, "coverage-gpu-catalog.json");
    writeFileSync(
      join(xcMakePrepDir, "CMakeCache.txt"),
      [
        "CMAKE_GENERATOR:INTERNAL=Xcode",
        "CMAKE_CONFIGURATION_TYPES:STRING=Debug;Release",
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${xcMakeGuest}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${xcMakeGpu}`
      ].join("\n")
    );
    writeFileSync(join(xcMakeReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(xcMakeReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [{ jsonFile: "target-tst.json" }, { jsonFile: "target-util.json" }, { jsonFile: "target-other.json" }]
          }
        ]
      })
    );
    writeFileSync(
      join(xcMakeReply, "target-tst.json"),
      JSON.stringify({
        id: "tst_xc::@root",
        name: "tst_xc",
        type: "EXECUTABLE",
        artifacts: [{ path: "Debug/tst_xc" }],
        dependencies: [{ id: "stage_guest::@root" }]
      })
    );
    writeFileSync(join(xcMakeReply, "target-util.json"), JSON.stringify({ id: "stage_guest::@root", name: "stage_guest", type: "UTILITY" }));
    writeFileSync(join(xcMakeReply, "target-other.json"), JSON.stringify({ id: "unused_gpu::@root", name: "unused_gpu", type: "UTILITY" }));
    writeFileSync(
      join(xcMakePrepDir, "CMakeScripts", "stage_guest_cmakeRulesBuildPhase.makeDebug"),
      `data.bin: ${xcMakeGuest}\n\tcp $< $@\n`
    );
    writeFileSync(
      join(xcMakePrepDir, "CMakeScripts", "unused_gpu_cmakeRulesBuildPhase.makeDebug"),
      `gpu.bin: ${xcMakeGpu}\n\tcp $< $@\n`
    );
    const xcMakeItems = selectPrepareItemsForBuild("graph-runner", xcMakePrepDir, [[join(xcMakePrepDir, "Debug/tst_xc")]]);
    expect(xcMakeItems.map((i) => i.cacheVar)).toEqual(["NODETOOL_GUEST_BUNDLE"]);

    // CHN4-3: Modern Xcode `project.pbxproj` PBXShellScriptBuildPhase `inputPaths` triggers NODETOOL_GUEST_BUNDLE.
    const xcPbxPrepDir = makeTempDir("prep-xc-pbx-");
    const xcPbxReply = join(xcPbxPrepDir, ".cmake", "api", "v1", "reply");
    mkdirSync(xcPbxReply, { recursive: true });
    mkdirSync(join(xcPbxPrepDir, "App.xcodeproj"), { recursive: true });
    const xcPbxGuest = join(xcPbxPrepDir, "coverage-guest-bundle.js");
    const xcPbxGpu = join(xcPbxPrepDir, "coverage-gpu-catalog.json");
    writeFileSync(
      join(xcPbxPrepDir, "CMakeCache.txt"),
      [
        "CMAKE_GENERATOR:INTERNAL=Xcode",
        "CMAKE_CONFIGURATION_TYPES:STRING=Debug;Release",
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${xcPbxGuest}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${xcPbxGpu}`
      ].join("\n")
    );
    writeFileSync(join(xcPbxReply, "index-1.json"), JSON.stringify({ objects: [{ kind: "codemodel", jsonFile: "codemodel.json" }] }));
    writeFileSync(
      join(xcPbxReply, "codemodel.json"),
      JSON.stringify({
        configurations: [
          {
            name: "Debug",
            targets: [{ jsonFile: "target-tst.json" }, { jsonFile: "target-util.json" }, { jsonFile: "target-other.json" }]
          }
        ]
      })
    );
    writeFileSync(
      join(xcPbxReply, "target-tst.json"),
      JSON.stringify({
        id: "tst_pbx::@root",
        name: "tst_pbx",
        type: "EXECUTABLE",
        artifacts: [{ path: "Debug/tst_pbx" }],
        dependencies: [{ id: "stage_guest::@root" }]
      })
    );
    writeFileSync(join(xcPbxReply, "target-util.json"), JSON.stringify({ id: "stage_guest::@root", name: "stage_guest", type: "UTILITY" }));
    writeFileSync(join(xcPbxReply, "target-other.json"), JSON.stringify({ id: "unused_gpu::@root", name: "unused_gpu", type: "UTILITY" }));
    writeFileSync(
      join(xcPbxPrepDir, "App.xcodeproj", "project.pbxproj"),
      `// !$*UTF8*$!
{
  objects = {
    1001 = { isa = PBXAggregateTarget; name = stage_guest; productName = stage_guest; buildPhases = ( 2001, ); };
    1002 = { isa = PBXAggregateTarget; name = unused_gpu; productName = unused_gpu; buildPhases = ( 2002, ); };
    2001 = { isa = PBXShellScriptBuildPhase; inputPaths = ( "$(BUILD_DIR)/coverage-guest-bundle.js", ); outputPaths = ( "data.bin", ); shellScript = "true"; };
    2002 = { isa = PBXShellScriptBuildPhase; inputPaths = ( "$(BUILD_DIR)/coverage-gpu-catalog.json", ); outputPaths = ( "gpu.bin", ); shellScript = "true"; };
  };
}
`
    );
    const xcPbxItems = selectPrepareItemsForBuild("graph-runner", xcPbxPrepDir, [[join(xcPbxPrepDir, "Debug/tst_pbx")]]);
    expect(xcPbxItems.map((i) => i.cacheVar)).toEqual(["NODETOOL_GUEST_BUNDLE"]);

    // CHN4-8: CTest output flags (`--output=<catalog>` and `--output <catalog>`) must NOT trigger NODETOOL_GPU_CATALOG prepare.
    const outFlagDir = makeTempDir("prep-out-flags-");
    const outFlagGuest = join(outFlagDir, "coverage-guest-bundle.js");
    const outFlagGpu = join(outFlagDir, "coverage-gpu-catalog.json");
    writeFileSync(
      join(outFlagDir, "CMakeCache.txt"),
      [
        "CMAKE_GENERATOR:INTERNAL=Ninja",
        `NODETOOL_GUEST_BUNDLE:FILEPATH=${outFlagGuest}`,
        `NODETOOL_GPU_CATALOG:FILEPATH=${outFlagGpu}`
      ].join("\n")
    );
    const outFlagItems = selectPrepareItemsForBuild("graph-runner", outFlagDir, [
      [join(outFlagDir, "gr_smoke"), `--output=${outFlagGpu}`],
      [join(outFlagDir, "gr_smoke2"), "--output", outFlagGpu],
      [join(outFlagDir, "gr_smoke3"), "-o", outFlagGpu]
    ]);
    expect(outFlagItems).toEqual([]);
  });
});

describe("coverage export, build plan, compile_commands, external LCOV, and CRAP threshold", () => {
  it("detects llvm-profdata/llvm-cov failures and publishes LCOV atomically via .tmp (CHN-2, CHN-3)", () => {
    const dir = makeTempDir("cov-export-");
    const profraw = join(dir, "1.profraw");
    const bin = join(dir, "tst_unit");
    const profdata = join(dir, "merged.profdata");
    const lcovPath = join(dir, "coverage", "core.lcov");
    writeFileSync(profraw, "raw");
    writeFileSync(bin, "bin");
    const tools = {
      profdata: { command: "llvm-profdata", argsPrefix: [] },
      cov: { command: "llvm-cov", argsPrefix: [] }
    };

    // profdata failure
    const profFail = exportCoverageFromProfraw({
      profrawFiles: [profraw],
      existingBinaries: [bin],
      tools,
      profdataFile: profdata,
      lcovPath,
      root,
      runProcess: () => ({ status: 1, signal: null, stderr: "corrupt profraw" })
    });
    expect(profFail.ok).toBe(false);
    expect(profFail.stage).toBe("profdata-failed");
    expect(existsSync(lcovPath)).toBe(false);
    expect(existsSync(`${lcovPath}.tmp`)).toBe(false);

    // cov export failure
    const covFail = exportCoverageFromProfraw({
      profrawFiles: [profraw],
      existingBinaries: [bin],
      tools,
      profdataFile: profdata,
      lcovPath,
      root,
      runProcess: (cmd) => {
        if (cmd === "llvm-profdata") {
          writeFileSync(profdata, "merged");
          return { status: 0, signal: null };
        }
        return { status: 0, signal: "SIGSEGV", stdout: "", stderr: "crashed" };
      }
    });
    expect(covFail.ok).toBe(false);
    expect(covFail.stage).toBe("cov-export-failed");
    expect(covFail.error).toContain("SIGSEGV");
    expect(existsSync(lcovPath)).toBe(false);
    expect(existsSync(`${lcovPath}.tmp`)).toBe(false);

    // success writes atomically and cleans up .tmp
    const okRes = exportCoverageFromProfraw({
      profrawFiles: [profraw],
      existingBinaries: [bin],
      tools,
      profdataFile: profdata,
      lcovPath,
      root,
      runProcess: (cmd) => {
        if (cmd === "llvm-profdata") {
          writeFileSync(profdata, "merged");
          return { status: 0, signal: null };
        }
        return {
          status: 0,
          signal: null,
          stdout: `SF:${join(root, "native/core/src/lane.cpp")}\nDA:1,1\nend_of_record\n`
        };
      }
    });
    expect(okRes.ok).toBe(true);
    expect(existsSync(lcovPath)).toBe(true);
    expect(existsSync(`${lcovPath}.tmp`)).toBe(false);
    expect(readFileSync(lcovPath, "utf8")).toContain("SF:native/core/src/lane.cpp");
  });

  it("resolves partOf parents once for explicit --packages while keeping report scope (CHN-6)", () => {
    const single = resolveCoverageBuildPlan(["juce-bridge"], { explicitPackages: true });
    expect(single.buildTargets).toEqual(["timeline"]);
    expect(single.childrenByParent.get("timeline")).toEqual(["juce-bridge"]);

    const multi = resolveCoverageBuildPlan(["juce-bridge", "timeline-player", "timeline"], { explicitPackages: true });
    expect(multi.buildTargets).toEqual(["timeline"]);
    expect(multi.childrenByParent.get("timeline")).toEqual(["juce-bridge", "timeline-player"]);

    const fullRun = resolveCoverageBuildPlan(["juce-bridge", "timeline"], { explicitPackages: false });
    expect(fullRun.buildTargets).toEqual(["timeline"]);
    expect(fullRun.skippedChildren).toEqual([{ name: "juce-bridge", parent: "timeline" }]);
  });

  it("resolves compile_commands.json build directory for standalone and partOf packages (CHN-13)", () => {
    const workDir = makeTempDir("ccdb-");
    mkdirSync(join(workDir, "builds", "core"), { recursive: true });
    writeFileSync(join(workDir, "builds", "core", "compile_commands.json"), "[]");
    mkdirSync(join(workDir, "builds", "timeline"), { recursive: true });
    writeFileSync(join(workDir, "builds", "timeline", "compile_commands.json"), "[]");

    expect(resolveCompileCommandsBuildDir("core", workDir)).toBe(join(workDir, "builds", "core"));
    expect(resolveCompileCommandsBuildDir("juce-bridge", workDir)).toBe(join(workDir, "builds", "timeline"));
    expect(resolveCompileCommandsBuildDir("net", workDir)).toBeNull();
  });

  it("resolves package-relative SF paths in external --lcov files via loadLcov and filters Tests/ (CHN-14, CHN-23)", () => {
    const fakeRepo = makeTempDir("lcov-rel-");
    mkdirSync(join(fakeRepo, "native/core/src"), { recursive: true });
    mkdirSync(join(fakeRepo, "native/core/Tests"), { recursive: true });
    mkdirSync(join(fakeRepo, "native/core/coverage"), { recursive: true });
    writeFileSync(join(fakeRepo, "native/core/src/lane.cpp"), "int f() { return 1; }\n");
    writeFileSync(join(fakeRepo, "native/core/Tests/lane_test.cpp"), "int t() { return 1; }\n");
    writeFileSync(
      join(fakeRepo, "native/core/coverage/lcov.info"),
      "SF:src/lane.cpp\nDA:1,2\nend_of_record\nSF:Tests/lane_test.cpp\nDA:1,1\nend_of_record\n"
    );

    const merged = loadMergedCoverage(
      { workDir: join(fakeRepo, ".work"), lcov: ["native/core/coverage/lcov.info"] },
      fakeRepo
    );
    expect(merged.has(join(fakeRepo, "native/core/src/lane.cpp"))).toBe(true);
    expect(merged.has(join(fakeRepo, "native/core/Tests/lane_test.cpp"))).toBe(false);
  });

  it("isolates combined run coverage to invocation-published LCOV files while standalone report merges all shard LCOV files (CHN2-3)", () => {
    const fakeRepo = makeTempDir("lcov-iso-");
    const workDir = join(fakeRepo, ".work");
    mkdirSync(join(fakeRepo, "native/core/src"), { recursive: true });
    mkdirSync(join(workDir, "coverage"), { recursive: true });
    const coreSrc = join(fakeRepo, "native/core/src/lane.cpp");
    writeFileSync(coreSrc, "int lane(int x) {\n  if (x > 0) return x;\n  return 0;\n}\n");
    // Stale unrelated `net.lcov` in workDir/coverage contains coverage for `native/core/src/lane.cpp`.
    writeFileSync(
      join(workDir, "coverage", "net.lcov"),
      "SF:native/core/src/lane.cpp\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n"
    );

    // Combined `run --packages core` when `core.lcov` failed/was not published passes `lcovFiles: []`.
    const runRecords = loadMergedCoverage({ workDir, lcovFiles: [], lcov: [] }, fakeRepo);
    expect(runRecords.size).toBe(0);
    const corePkg = measureNativePackage("core", runRecords, { workDir, complexity: "parser" }, fakeRepo);
    expect(corePkg.coverage.lines).toBeNull();
    expect(nativeRepoTotals([corePkg]).untested).toBe(1);

    // Standalone `report` (no `lcovFiles` restriction) merges directory-wide shard `.lcov` files.
    const reportRecords = loadMergedCoverage({ workDir, lcov: [] }, fakeRepo);
    expect(reportRecords.has(coreSrc)).toBe(true);
    const mergedPkg = measureNativePackage("core", reportRecords, { workDir, complexity: "parser" }, fakeRepo);
    expect(mergedPkg.coverage.lines).toBe(66.7);
  });

  it("compares --threshold against unrounded exact CRAP score and formats exact unrounded CRAP in diagnostic (CHN-4, CHN2-12)", () => {
    // CC = 13, 23 of 43 branch outcomes covered => 13^2 * (20/43)^3 + 13 = 30.00479203089036 (rounds to 30.0 and 30.00!)
    const fakeRepo = makeTempDir("crap-exact-");
    mkdirSync(join(fakeRepo, "native/sample/src"), { recursive: true });
    const srcFile = join(fakeRepo, "native/sample/src/fn.cpp");
    const ifs = Array.from({ length: 12 }, (_, i) => `  if (x == ${i}) r += ${i};`).join("\n");
    writeFileSync(srcFile, `int edgeCase(int x) {\n  int r = 0;\n${ifs}\n  return r;\n}\n`);

    const branches = new Map();
    const lineBranches = new Map();
    for (let b = 0; b < 43; b += 1) {
      lineBranches.set(`0,${b}`, b < 23 ? 1 : 0);
    }
    branches.set(3, lineBranches);
    const records = new Map([[srcFile, { lines: new Map([[1, 1], [3, 1]]), branches }]]);

    const pkg = measureNativePackage("sample", records, { workDir: join(fakeRepo, ".work"), complexity: "parser" }, fakeRepo);
    expect(pkg.crap.over).toBe(1);
    expect(pkg.crap.worst[0].crap).toBe(30); // display value rounded to 1 decimal
    expect(pkg.crap.max).toBeCloseTo(30.00479203089036, 10);

    const violation = findCrapThresholdViolation([pkg], 30);
    expect(violation).not.toBeNull();
    expect(violation.exactCrap).toBeGreaterThan(30);
    expect(findCrapThresholdViolation([pkg], 31)).toBeNull();

    const msg = formatCrapThresholdViolation(violation, 30);
    expect(msg).toContain("30.004792");
    expect(msg).not.toContain("30.00 > 30");
  });
});

describe("native dashboard template and markdown summary", () => {
  it("inlines escaped JSON payload and renders summary markdown + history", () => {
    const template = readFileSync(join(root, "scripts/code-health/native-dashboard.html"), "utf8");
    expect(template).toContain("/*__CODE_HEALTH_DATA__*/null");
    const html = renderDashboard(template, { name: "</script><b>$'$$$&" }, []);
    expect(html).not.toContain("/*__CODE_HEALTH_DATA__*/");
    expect(html).toContain("\\u003c/script>");
    // CHN-25: `$'` must stay literal inside the JSON payload without duplicating the template suffix.
    expect(html).toContain("$'$$$&");
    expect(html.split("</html>")).toHaveLength(2);

    // CHN-1 & CHN-26: DOM link construction, URL segment percent-encoding, status class allowlist, and dash for unmeasured CRAP.
    expect(template).toContain("split(\"/\").map(encodeURIComponent).join(\"/\")");
    expect(template).toContain("a.href = srcUrl(f.file, f.line)");
    expect(template).toContain("commitLink.href = commitUrl()");
    expect(template).toContain("VALID_STATUS_CLASSES");
    expect(template).toContain("p.coverage.lines === null ? -1 : p.crap.over");
    expect(template).not.toContain('href="\' + srcUrl(');
    expect(template).not.toContain('href="\' + repoUrl');

    const data = {
      generatedAt: "2026-12-04T15:00:00Z",
      commit: "abcdef1234567",
      totals: {
        packages: 1,
        files: 2,
        sloc: 100,
        functions: 5,
        meanComplexity: 2.2,
        complex: 0,
        crapOver: 1,
        lineCoverage: 75,
        branchCoverage: 60,
        rules: 0,
        untested: 0,
        failing: 0,
        score: 82
      },
      packages: [
        {
          name: "core",
          grade: "B",
          score: 82,
          sloc: 100,
          complexity: { mean: 2.2, complex: 0 },
          coverage: { lines: 75 },
          crap: { over: 1 }
        }
      ]
    };
    const md = summaryMarkdownNative(data);
    expect(md).toContain("## Code health: native/*");
    expect(md).toContain("| `core` | B | 82 |");
    const hist = appendNativeHistory([], data);
    expect(hist[0].totals.crapOver).toBe(1);
    expect(appendNativeHistory(hist, data)).toHaveLength(1);
  });
});
