import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { renderDashboard } from "../code-health.mjs";
import { parseLcov } from "../crap-score.mjs";
import {
  appendNativeHistory,
  buildNativeConfigureArgs,
  mergeLcovRecords,
  nativeHealthScore,
  nativeRepoTotals,
  parseArgs,
  parseCtestCounts,
  relativizeAndFilterNativeLcov,
  resolveLlvmTools,
  selectCtestTargetsFromFileApi,
  summaryMarkdownNative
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

describe("resolveLlvmTools and configure args", () => {
  it("matches AppleClang to xcrun, sibling LLVM tools to compiler dir, and versioned clang++ on Linux", () => {
    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER_ID: "AppleClang", CMAKE_CXX_COMPILER: "/usr/bin/c++" }, {}, "darwin")).toEqual({
      profdata: { command: "xcrun", argsPrefix: ["llvm-profdata"] },
      cov: { command: "xcrun", argsPrefix: ["llvm-cov"] }
    });

    const binDir = makeTempDir("llvm-bin-");
    writeFileSync(join(binDir, "llvm-profdata"), "");
    writeFileSync(join(binDir, "llvm-cov"), "");
    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER: join(binDir, "clang++") }, {}, "darwin")).toEqual({
      profdata: { command: join(binDir, "llvm-profdata"), argsPrefix: [] },
      cov: { command: join(binDir, "llvm-cov"), argsPrefix: [] }
    });

    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: "/usr/bin/clang++-18" }, {}, "linux")).toEqual({
      profdata: { command: "llvm-profdata-18", argsPrefix: [] },
      cov: { command: "llvm-cov-18", argsPrefix: [] }
    });
  });

  it("builds Debug coverage configure args with instrumentation and zero Release override", () => {
    const args = buildNativeConfigureArgs("core", "/tmp/build-cov", root, {}, "linux", { hasNinja: true });
    expect(args).toContain("-G");
    expect(args).toContain("Ninja");
    expect(args).toContain("-DCMAKE_BUILD_TYPE=Debug");
    expect(args).toContain("-DBUILD_TESTING=ON");
    expect(args.some((a) => a.includes("-fprofile-instr-generate -fcoverage-mapping"))).toBe(true);
    expect(parseCtestCounts("100% tests passed, 0 tests failed out of 12")).toEqual({ passed: 12, failed: 0, total: 12 });
  });
});

describe("selectCtestTargetsFromFileApi", () => {
  it("selects CTest binary targets inside buildDir while skipping .app bundles and script runners", () => {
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
            targets: [
              { jsonFile: "target-test.json" },
              { jsonFile: "target-bundle.json" },
              { jsonFile: "target-shared.json" }
            ]
          }
        ]
      })
    );
    writeFileSync(
      join(replyDir, "target-test.json"),
      JSON.stringify({ name: "tst_unit", type: "EXECUTABLE", artifacts: [{ path: "tst_unit" }] })
    );
    writeFileSync(
      join(replyDir, "target-bundle.json"),
      JSON.stringify({
        name: "MyApp",
        type: "EXECUTABLE",
        isAppBundle: true,
        artifacts: [{ path: "MyApp.app/Contents/MacOS/MyApp" }]
      })
    );
    writeFileSync(
      join(replyDir, "target-shared.json"),
      JSON.stringify({ name: "libshared", type: "SHARED_LIBRARY", artifacts: [{ path: "libshared.dylib" }] })
    );

    const ctestJson = {
      tests: [
        { name: "unit_ok", command: [join(buildDir, "tst_unit"), "--case"] },
        { name: "js_only", command: ["node", "scripts/check.mjs"] },
        { name: "bundle_skip", command: [join(buildDir, "MyApp.app/Contents/MacOS/MyApp")] }
      ]
    };

    const selected = selectCtestTargetsFromFileApi(buildDir, ctestJson);
    expect(selected.targetNames).toEqual(["libshared", "tst_unit"]);
    expect(selected.binaryPaths).toEqual([join(buildDir, "libshared.dylib"), join(buildDir, "tst_unit")]);
    expect(selected.testNames).toEqual(["unit_ok", "js_only", "bundle_skip"]);

    // Pre-build CTest omits `command` when executables are not compiled yet; CTestTestfile.cmake provides them.
    writeFileSync(
      join(buildDir, "CTestTestfile.cmake"),
      `add_test([=[unit_ok]=] "${join(buildDir, "tst_unit")}" "--case")\nadd_test([=[js_only]=] "node" "scripts/check.mjs")\n`
    );
    const preBuild = selectCtestTargetsFromFileApi(buildDir, {
      tests: [{ name: "unit_ok" }, { name: "js_only", command: ["node", "scripts/check.mjs"] }]
    });
    expect(preBuild.targetNames).toEqual(["libshared", "tst_unit"]);
    expect(preBuild.binaryPaths).toEqual([join(buildDir, "libshared.dylib"), join(buildDir, "tst_unit")]);
  });
});

describe("native dashboard template and markdown summary", () => {
  it("inlines escaped JSON payload and renders summary markdown + history", () => {
    const template = readFileSync(join(root, "scripts/code-health/native-dashboard.html"), "utf8");
    expect(template).toContain("/*__CODE_HEALTH_DATA__*/null");
    const html = renderDashboard(template, { name: "</script><b>" }, []);
    expect(html).not.toContain("/*__CODE_HEALTH_DATA__*/");
    expect(html).toContain("\\u003c/script>");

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
