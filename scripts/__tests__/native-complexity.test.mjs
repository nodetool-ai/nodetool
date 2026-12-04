import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  countNativeRuleMarkers,
  functionsInCppSource,
  isNativeSourceFile,
  listNativePackages,
  nativePackageSourceFiles,
  nonBlankCppLines
} from "../native-complexity.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const byName = (source, file = "native/x/src/a.cpp") =>
  Object.fromEntries(functionsInCppSource(source, file).map((fn) => [fn.name, fn]));

describe("isNativeSourceFile", () => {
  it("accepts non-test C/C++ sources and headers under native/*", () => {
    expect(isNativeSourceFile("native/core/src/lane.cpp")).toBe(true);
    expect(isNativeSourceFile("native/core/include/nodetool/core/lane.h")).toBe(true);
    expect(isNativeSourceFile("native/account/src/keychain_mac.mm")).toBe(true);
  });

  it("rejects non-native paths, tests, benchmarks, build dirs, and third-party trees", () => {
    expect(isNativeSourceFile("packages/core/src/index.ts")).toBe(false);
    expect(isNativeSourceFile("native/core/tests/tst_core.cpp")).toBe(false);
    expect(isNativeSourceFile("native/graph-runner/unittests/host.cpp")).toBe(false);
    expect(isNativeSourceFile("native/game/benchmarks/bench.cpp")).toBe(false);
    expect(isNativeSourceFile("native/net/build-asan/generated.cpp")).toBe(false);
    expect(isNativeSourceFile("native/realtime/third_party/foo.c")).toBe(false);
    expect(isNativeSourceFile("native/net/_deps/json/json.hpp")).toBe(false);
    expect(isNativeSourceFile("native/realtime/src/dsp_tests.cpp")).toBe(false);
    expect(isNativeSourceFile("native/realtime/src/test_dsp.cpp")).toBe(false);
  });
});

describe("functionsInCppSource", () => {
  it("counts McCabe decision points without double-counting do-while", () => {
    const fns = byName(`
      int decisionRich(int a, int b) {
        if (a > 0 && b > 0) {
          for (int i = 0; i < a; ++i) {
            while (b > 0) { --b; }
          }
        } else if (a == 0 || b == 0) {
          do { ++a; } while (a < 2);
        }
        try {
          switch (a) {
            case 1: return 1;
            case 2: return 2;
            default: break;
          }
        } catch (...) {
          return -1;
        }
        return (a > b and b > 0 or a == 0) ? 10 : 20;
      }
    `);
    // 1 + if + && + for + while + if + || + while(do) + case(2) + default + catch + and + or + ?: = 15
    expect(fns.decisionRich.complexity).toBe(15);
  });

  it("handles constructors with member-initializer braces, destructors, =default, and =delete", () => {
    const fns = byName(`
      namespace ns {
      class Widget {
      public:
        Widget() = default;
        Widget(const Widget&) = delete;
        virtual ~Widget() {}
        Widget(int x) : m_a(x), m_b{x + 1}, m_c{1, 2} {
          if (x < 0) m_a = 0;
        }
        bool operator==(const Widget& o) const noexcept { return m_a == o.m_a; }
        int operator()(int v) const { return v > 0 ? v : 0; }
        int operator[](int i) const { return m_b[i]; }
      };
      }
    `);
    expect(Object.keys(fns)).toEqual(["~Widget", "Widget", "operator==", "operator()", "operator[]"]);
    expect(fns.Widget.complexity).toBe(2);
    expect(fns["operator()"].complexity).toBe(2);
  });

  it("handles C++14 digit separators, C++11 raw strings, comments, preprocessor lines, and function-try-blocks", () => {
    const fns = byName(`
      #define FAKE_BRANCH if (x && y) { return; }
      #if defined(FOO) \\
          && defined(BAR)
      constexpr int kLarge = 1'000'000;
      constexpr int kArr[] = {1, 2, 3};
      #endif
      const char* rawText() {
        const char* s = R"delim(if (a && b) { while (true) {} })delim";
        // comment with if (a || b) ? c : d
        /* multi-line
           if (x) for (;;) */
        if (kLarge > 10'000) return s;
        return "";
      }
      int safeMain(int argc) try {
        return argc > 1 ? 0 : 1;
      } catch (const std::exception&) {
        return 2;
      } catch (...) {
        return 3;
      }
    `);
    expect(Object.keys(fns)).toEqual(["rawText", "safeMain"]);
    expect(fns.rawText.complexity).toBe(2);
    // 1 + ?: + catch + catch = 4
    expect(fns.safeMain.complexity).toBe(4);
    expect(fns.safeMain.endLine).toBeGreaterThan(fns.safeMain.line + 4);
  });

  it("folds nested lambdas into the enclosing function and disambiguates overloads", () => {
    const fns = byName(`
      int foo(int x) { return x > 0 ? x : 0; }
      int foo(const char* s) { return s ? 1 : 0; }
      int outer(const std::vector<int>& xs) {
        auto fn = [](int v) { return (v > 0 && v < 10) ? 1 : 0; };
        for (int x : xs) { fn(x); }
        return 0;
      }
    `);
    expect(Object.keys(fns)).toEqual(["foo", "foo#2", "outer"]);
    // outer: 1 + && + ?: + for = 4
    expect(fns.outer.complexity).toBe(4);
  });

  it("parses real native repo sources accurately", () => {
    const src = readFileSync(join(root, "native/core/src/lane.cpp"), "utf8");
    const fns = byName(src, "native/core/src/lane.cpp");
    expect(fns["Lane::Lane"]).toBeDefined();
    expect(fns["Lane::Lane"].line).toBe(36);
    expect(fns["Lane::enqueue"].complexity).toBe(5);
    expect(fns["Lane::shutdown"].complexity).toBe(5);
    expect(fns["Lane::liveThreads"].complexity).toBe(1);
  });
});

describe("nonBlankCppLines, countNativeRuleMarkers, and package discovery", () => {
  it("counts non-blank non-comment lines and native-rules markers", () => {
    const src = [
      "// header comment",
      "/* block",
      "   comment */",
      "// native-rules #12: raw this capture",
      "int x = 1; // native-rules #2: naked new",
      "",
      "int y = 2;"
    ].join("\n");
    expect(nonBlankCppLines(src)).toBe(2);
    expect(countNativeRuleMarkers(src)).toEqual({
      "native-rules #12": 1,
      "native-rules #2": 1
    });
  });

  it("discovers real native packages in sorted order", () => {
    const pkgs = listNativePackages(root);
    expect(pkgs).toContain("core");
    expect(pkgs).toContain("net");
    expect(pkgs).toContain("timeline");
    expect(pkgs).not.toContain("cmake");
    expect(nativePackageSourceFiles("core", root).length).toBeGreaterThanOrEqual(4);
  });
});
