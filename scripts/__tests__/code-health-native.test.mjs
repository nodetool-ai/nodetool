import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  exportCoverageFromProfraw,
  findCrapThresholdViolation,
  loadMergedCoverage,
  measureNativePackage,
  mergeLcovRecords,
  nativeHealthScore,
  nativeRepoTotals,
  parseArgs,
  parseCtestCounts,
  relativizeAndFilterNativeLcov,
  resolveCompileCommandsBuildDir,
  resolveCoverageBuildPlan,
  resolveCoverageCompilers,
  resolveLlvmTools,
  selectCtestTargetsFromFileApi,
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

describe("resolveLlvmTools and configure args", () => {
  it("matches AppleClang to xcrun, prefers versioned LLVM tools over generic siblings, and uses isolated temp dirs (CHN-10)", () => {
    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER_ID: "AppleClang", CMAKE_CXX_COMPILER: "/usr/bin/c++" }, {}, "darwin")).toEqual({
      profdata: { command: "xcrun", argsPrefix: ["llvm-profdata"] },
      cov: { command: "xcrun", argsPrefix: ["llvm-cov"] }
    });

    const unversionedDir = makeTempDir("llvm-unver-");
    writeFileSync(join(unversionedDir, "llvm-profdata"), "");
    writeFileSync(join(unversionedDir, "llvm-cov"), "");
    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER: join(unversionedDir, "clang++") }, {}, "darwin")).toEqual({
      profdata: { command: join(unversionedDir, "llvm-profdata"), argsPrefix: [] },
      cov: { command: join(unversionedDir, "llvm-cov"), argsPrefix: [] }
    });

    // When clang++-18 sits beside generic unversioned llvm-profdata/llvm-cov AND version-18 tools, pick version-18.
    const bothDir = makeTempDir("llvm-both-");
    writeFileSync(join(bothDir, "llvm-profdata"), "");
    writeFileSync(join(bothDir, "llvm-cov"), "");
    writeFileSync(join(bothDir, "llvm-profdata-18"), "");
    writeFileSync(join(bothDir, "llvm-cov-18"), "");
    expect(resolveLlvmTools({ CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(bothDir, "clang++-18") }, {}, "linux")).toEqual({
      profdata: { command: join(bothDir, "llvm-profdata-18"), argsPrefix: [] },
      cov: { command: join(bothDir, "llvm-cov-18"), argsPrefix: [] }
    });

    // Even when ONLY generic unversioned tools sit in the same dir as clang++-18, prefer llvm-*-18 over generic sibling.
    const genericOnlyDir = makeTempDir("llvm-generic-only-");
    writeFileSync(join(genericOnlyDir, "llvm-profdata"), "");
    writeFileSync(join(genericOnlyDir, "llvm-cov"), "");
    expect(
      resolveLlvmTools({ CMAKE_CXX_COMPILER_ID: "Clang", CMAKE_CXX_COMPILER: join(genericOnlyDir, "clang++-18") }, {}, "linux")
    ).toEqual({
      profdata: { command: "llvm-profdata-18", argsPrefix: [] },
      cov: { command: "llvm-cov-18", argsPrefix: [] }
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
    expect(() => resolveCoverageCompilers({ CXX: "g++" }, "linux")).toThrow(/LLVM coverage requires Clang/);
    expect(() => resolveCoverageCompilers({ CC: "/usr/bin/gcc-13" }, "linux")).toThrow(/LLVM coverage requires Clang/);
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

  it("compares --threshold against unrounded exact CRAP score (CHN-4)", () => {
    // CC = 19, 11 of 16 branch outcomes covered => 19^2 * (5/16)^3 + 19 = 30.016845703125 (rounds to 30.0)
    const fakeRepo = makeTempDir("crap-exact-");
    mkdirSync(join(fakeRepo, "native/sample/src"), { recursive: true });
    const srcFile = join(fakeRepo, "native/sample/src/fn.cpp");
    const ifs = Array.from({ length: 18 }, (_, i) => `  if (x == ${i}) r += ${i};`).join("\n");
    writeFileSync(srcFile, `int edgeCase(int x) {\n  int r = 0;\n${ifs}\n  return r;\n}\n`);

    const branches = new Map();
    const lineBranches = new Map();
    for (let b = 0; b < 16; b += 1) {
      lineBranches.set(`0,${b}`, b < 11 ? 1 : 0);
    }
    branches.set(3, lineBranches);
    const records = new Map([[srcFile, { lines: new Map([[1, 1], [3, 1]]), branches }]]);

    const pkg = measureNativePackage("sample", records, { workDir: join(fakeRepo, ".work"), complexity: "parser" }, fakeRepo);
    expect(pkg.crap.over).toBe(1);
    expect(pkg.crap.worst[0].crap).toBe(30); // display value rounded to 1 decimal
    expect(pkg.crap.max).toBeCloseTo(30.016845703125, 10);

    const violation = findCrapThresholdViolation([pkg], 30);
    expect(violation).not.toBeNull();
    expect(violation.exactCrap).toBeGreaterThan(30);
    expect(findCrapThresholdViolation([pkg], 31)).toBeNull();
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
