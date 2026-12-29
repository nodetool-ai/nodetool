import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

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
    // CHN-23: case-insensitive excluded directory names (Tests/, Unittests/, Build/).
    expect(isNativeSourceFile("native/instruments/drumx/Tests/RenderTest.cpp")).toBe(false);
    expect(isNativeSourceFile("native/core/Unittests/Foo.cpp")).toBe(false);
    expect(isNativeSourceFile("native/core/Build-Release/gen.cpp")).toBe(false);
    // CHN2-10: files whose basename starts with `build` must NOT be excluded as build directories.
    expect(isNativeSourceFile("native/core/src/BuildGraph.cpp")).toBe(true);
    expect(isNativeSourceFile("native/node-editor/src/builder.h")).toBe(true);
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
    expect(fns["Lane::Lane"].line).toBe(114);
    expect(fns["Lane::enqueue"].complexity).toBe(5);
    expect(fns["Lane::shutdown"].complexity).toBe(11);
    expect(fns["Lane::liveThreads"].complexity).toBe(1);
  });

  it("parses standalone extern \"C\" functions while treating extern \"C\" { ... } as a linkage block (CHN-15)", () => {
    const fns = byName(`
      extern "C" {
        int insideBlock(int x) { return x > 0 ? x : 0; }
      }
      extern "C" const char* standaloneC(int n) {
        if (n < 0) return nullptr;
        return "ok";
      }
    `);
    expect(Object.keys(fns)).toEqual(["insideBlock", "standaloneC"]);
    expect(fns.insideBlock.complexity).toBe(2);
    expect(fns.standaloneC.complexity).toBe(2);

    const dspSrc = readFileSync(join(root, "native/realtime/src/dsp.cpp"), "utf8");
    const dspFns = byName(dspSrc, "native/realtime/src/dsp.cpp");
    expect(dspFns.nt_dsp_builtin).toBeDefined();
    expect(dspFns.nt_dsp_builtin.complexity).toBe(4);
    expect(dspFns.nt_dsp_builtin_name).toBeDefined();
    expect(dspFns.nt_dsp_builtin_name.complexity).toBe(2);
  });

  it("does not count rvalue-reference declarator && as logical AND (CHN-16)", () => {
    const fns = byName(`
      void rangeForAuto(std::vector<int>& values) {
        for (auto&& v : values) {}
      }
      void rangeForBinding(Map& m) {
        for (auto&& [k, v] : m) {}
      }
      void rangeForTyped(std::vector<Item>& items) {
        for (Item&& item : items) {}
      }
      bool logicalAnd(bool a, bool b) {
        return a && b;
      }
      void localAndCast(Item x) {
        Item&& r = std::move(x);
        auto y = static_cast<Item&&>(r);
        auto fn = [](auto&& arg) { return arg.a && arg.b; };
        (void)y;
        (void)fn;
      }
      void constexprTemplateAnd(bool ok) {
        if constexpr (std::is_same_v<int, int> && ok) {}
      }
      void indexedCall(Fn* arr, bool a, bool b) {
        arr[0](a && b);
      }
      // CHN2-7: direct-init rvalue ref, temporary brace-init on RHS of &&, and fold expressions.
      void directInitRvalueRef(Item x) {
        Item&& r(std::move(x));
        (void)r;
      }
      bool tempBraceAnd(bool ok) {
        return ok && Foo{}.valid();
      }
      template <typename... Args>
      bool foldRight(Args... args) {
        return (args && ...);
      }
      template <typename... Args>
      bool foldLeft(Args... args) {
        return (... && args);
      }
      void forCondCall(bool ok) {
        for (int i = 0; ok && check(i); ++i) {}
      }
      void genericLambdaFold() {
        auto fn = []<typename... Args>(Args&&... args) { return (args && ...); };
        (void)fn;
      }
      // CHN3-9: known parameter / local variable names before && must count as logical AND, while Item&& r(...) stays CC 1.
      void paramGuardAnd(bool ok) {
        ok && flush();
      }
      void localGuardAnd() {
        bool ok = ready();
        ok && flush();
      }
      void scopedShadowAnd(Item x) {
        {
          bool Item = ready();
          Item && flush();
        }
        {
          Item&& r(std::move(x));
          (void)r;
        }
      }
      // CHN3-10: pointer-to-rvalue-ref declarator and rvalue-ref inside lambda passed to a call.
      void ptrRvalueRef() {
        int*&& p = nullptr;
        (void)p;
      }
      void lambdaInCallRvalueRef() {
        sink([&] { T&& r = get(); (void)r; });
      }
      void lambdaInCallLogicalAnd(bool a, bool b) {
        sink([&] { return a && b; });
      }
      // CHN3-11: binary * (args && ...) is a fold expression (CC 2), while void (*f)(Args&&...) stays CC 1.
      template <typename... Args>
      int mulFoldParam(Args... args) {
        return 2 * (args && ...);
      }
      template <typename... Args>
      int mulFoldUnbound() {
        return 2 * (xs && ...);
      }
      template <typename... Args>
      void fnPtrPackDecl() {
        void (*f)(Args&&...) = nullptr;
        (void)f;
      }
    `);
    expect(fns.rangeForAuto.complexity).toBe(2);
    expect(fns.rangeForBinding.complexity).toBe(2);
    expect(fns.rangeForTyped.complexity).toBe(2);
    expect(fns.logicalAnd.complexity).toBe(2);
    expect(fns.localAndCast.complexity).toBe(2);
    expect(fns.constexprTemplateAnd.complexity).toBe(3);
    expect(fns.indexedCall.complexity).toBe(2);
    expect(fns.directInitRvalueRef.complexity).toBe(1);
    expect(fns.tempBraceAnd.complexity).toBe(2);
    expect(fns.foldRight.complexity).toBe(2);
    expect(fns.foldLeft.complexity).toBe(2);
    expect(fns.forCondCall.complexity).toBe(3);
    expect(fns.genericLambdaFold.complexity).toBe(2);
    expect(fns.paramGuardAnd.complexity).toBe(2);
    expect(fns.localGuardAnd.complexity).toBe(2);
    expect(fns.scopedShadowAnd.complexity).toBe(2);
    expect(fns.ptrRvalueRef.complexity).toBe(1);
    expect(fns.lambdaInCallRvalueRef.complexity).toBe(1);
    expect(fns.lambdaInCallLogicalAnd.complexity).toBe(2);
    expect(fns.mulFoldParam.complexity).toBe(2);
    expect(fns.mulFoldUnbound.complexity).toBe(2);
    expect(fns.fnPtrPackDecl.complexity).toBe(1);

    // CHN2-7: logical && before a braced temporary (`QStringList{...}.contains(...)`) counts as a decision.
    const sdFns = byName(`
      bool patchShot(const QString& field, const QString& value) {
        if (field == "render_mode" && QStringList{"a", "b"}.contains(value)) {
          return true;
        }
        return false;
      }
    `);
    expect(sdFns.patchShot).toBeDefined();
    // 1 base + 1 if + 1 && before QStringList{...} = 3
    expect(sdFns.patchShot.complexity).toBe(3);
  });

  it("handles condition brace-init + else scopes, braced initializers vs lambda blocks, lambda init-captures, point-of-declaration + type shadowing, default-arg comparisons, and C-style pointer casts before folds (CHN4-11..CHN4-16)", () => {
    const fns = byName(`
      // CHN4-11: condition brace-init variables stay bound across both controlled statement and trailing else branch.
      void ifBraceElse() {
        if (bool ok{true}) { ok && flush(); } else { ok && flush(); }
      }
      void ifBraceElseBraceless() {
        if (bool ok{true}) ok && flush(); else ok && flush();
      }
      void whileBraceCond() {
        while (bool ok{next()}) { ok && flush(); }
      }
      void forBraceInit() {
        for (bool ok{true}; ok && ready(); ok = next()) { ok && flush(); }
      }
      void switchBraceInit() {
        switch (int ok{get()}) {
          case 1: ok && flush(); break;
        }
      }

      // CHN4-12: braced aggregate initializers stay in expression context while lambda bodies open statement blocks.
      void bracedInitInCall(bool ok) {
        sink({ok && flush(), true});
      }
      void bracedInitWithUnknownIdent() {
        sink({Item && flag(), true});
      }
      void bracedInitReturn(bool ok) {
        auto v = Foo{ok && flush()};
        (void)v;
      }
      void lambdaBodyInCall() {
        sink([&] { T&& r = get(); (void)r; });
      }

      // CHN4-13: lambda capture lists (including init-captures without parameter parens) register names in body scope.
      void lambdaInitCapture() {
        auto a = [ok=true] { ok && flush(); };
        (void)a;
      }
      void lambdaRefInitCapture(bool flag) {
        auto a = [&ok=flag] { ok && flush(); };
        (void)a;
      }
      void lambdaSimpleCapture() {
        auto a = [ok] { ok && flush(); };
        (void)a;
      }

      // CHN4-14: point of declaration for self-named declarators and inner type shadowing outer values.
      void selfNamedDeclarator(Item x) {
        Item&& Item(std::move(x));
        (void)Item;
      }
      void selfNamedThenUse(Item x) {
        Item&& Item(std::move(x));
        Item && flush();
      }
      void shadowedUsingType(bool Item) {
        {
          using Item = int;
          Item&& r = get();
          (void)r;
        }
        Item && flush();
      }
      void shadowedTypedefType(bool Item) {
        {
          typedef int Item;
          Item&& r = get();
          (void)r;
        }
        Item && flush();
      }
      void shadowedStructType(bool Item) {
        {
          struct Item {};
          Item&& r = get();
          (void)r;
        }
        Item && flush();
      }

      // CHN4-15: comparison < inside parameter default arguments must not swallow , separating later parameters.
      void defaultArgComparison(int a = 1 < 2, bool ok = true) {
        ok && flush();
      }
      void defaultArgTwoComparisons(int a = 1 < 2, int b = 3 > 1, bool ok = true) {
        ok && flush();
      }
      void defaultArgTemplateAndParam(std::pair<int, int> p = std::make_pair<int, int>(1, 2), bool ok = true) {
        ok && flush();
      }

      // CHN4-16: C-style pointer cast (int*)(xs && ...) is a fold expression (CC 2), while using Fn = int (*)(Args&&...); is CC 1.
      template <bool... xs>
      int* castFold() {
        return (int*)(xs && ...);
      }
      template <typename... Args>
      void usingFnPtrPack() {
        using Fn = int (*)(Args&&...);
        (void)sizeof(Fn);
      }
      template <bool... xs>
      int callFnPtrFold(int (*p)(bool)) {
        return (*p)(xs && ...);
      }
      template <bool... xs>
      int mulCallFnPtrFold(int a, int (*p)(bool)) {
        return a * (*p)(xs && ...);
      }
    `);

    // CHN4-11
    expect(fns.ifBraceElse.complexity).toBe(4);
    expect(fns.ifBraceElseBraceless.complexity).toBe(4);
    expect(fns.whileBraceCond.complexity).toBe(3);
    expect(fns.forBraceInit.complexity).toBe(4);
    expect(fns.switchBraceInit.complexity).toBe(3);

    // CHN4-12
    expect(fns.bracedInitInCall.complexity).toBe(2);
    expect(fns.bracedInitWithUnknownIdent.complexity).toBe(2);
    expect(fns.bracedInitReturn.complexity).toBe(2);
    expect(fns.lambdaBodyInCall.complexity).toBe(1);

    // CHN4-13
    expect(fns.lambdaInitCapture.complexity).toBe(2);
    expect(fns.lambdaRefInitCapture.complexity).toBe(2);
    expect(fns.lambdaSimpleCapture.complexity).toBe(2);

    // CHN4-14
    expect(fns.selfNamedDeclarator.complexity).toBe(1);
    expect(fns.selfNamedThenUse.complexity).toBe(2);
    expect(fns.shadowedUsingType.complexity).toBe(2);
    expect(fns.shadowedTypedefType.complexity).toBe(2);
    expect(fns.shadowedStructType.complexity).toBe(2);

    // CHN4-15
    expect(fns.defaultArgComparison.complexity).toBe(2);
    expect(fns.defaultArgTwoComparisons.complexity).toBe(2);
    expect(fns.defaultArgTemplateAndParam.complexity).toBe(2);

    // CHN4-16
    expect(fns.castFold.complexity).toBe(2);
    expect(fns.usingFnPtrPack.complexity).toBe(1);
    expect(fns.callFnPtrFold.complexity).toBe(2);
    expect(fns.mulCallFnPtrFold.complexity).toBe(2);
  });

  it("includes constructor member-initializer decisions in CC (CHN-17)", () => {
    const fns = byName(`
      class Stream {
      public:
        Stream(int* p, int fallback) : m_val(p && *p > 0 ? *p : fallback) {}
      };
    `);
    // 1 + && + ?: = 3
    expect(fns.Stream.complexity).toBe(3);

    const pcmSrc = readFileSync(join(root, "native/output-views/src/PcmStream.cpp"), "utf8");
    const pcmFns = byName(pcmSrc, "native/output-views/src/PcmStream.cpp");
    expect(pcmFns["PcmStream::PcmStream"]).toBeDefined();
    expect(pcmFns["PcmStream::PcmStream"].complexity).toBe(2);
  });

  it("handles constructor function-try-blocks with brace and pack-expanded member initializers (CHN-18, CHN2-8)", () => {
    const fns = byName(`
      struct X {
        int x;
        X() try : x{0} {
          if (x) ++x;
        } catch (...) {}
        X(int a) try : x{a > 0 ? a : 0} {
          if (x) ++x;
        } catch (...) {}
        template <typename... B>
        X(bool flag) try : B{}... {
          if (flag) throw 1;
        } catch (...) {}
        template <typename... B>
        X(bool flag, int a) try : B{}..., x{flag ? a : 0} {
          if (flag) throw 1;
        } catch (...) {}
      };
    `);
    // 1 + if + catch = 3
    expect(fns.X.complexity).toBe(3);
    // 1 + ?: + if + catch = 4
    expect(fns["X#2"].complexity).toBe(4);
    // 1 + if + catch = 3
    expect(fns["X#3"].complexity).toBe(3);
    // 1 + ?: + if + catch = 4
    expect(fns["X#4"].complexity).toBe(4);
  });

  it("skips balanced template arguments in return types when locating declarators (CHN-19)", () => {
    const fns = byName(`
      std::function<void(int, double)> testFault() {
        return [](int a, double b) { if (a > 0 && b > 0) {} };
      }
    `);
    expect(Object.keys(fns)).toEqual(["testFault"]);
    expect(fns.testFault.complexity).toBe(3);

    const ahSrc = readFileSync(join(root, "native/account-helper/src/main.cpp"), "utf8");
    const ahFns = byName(ahSrc, "native/account-helper/src/main.cpp");
    expect(ahFns.testFault).toBeDefined();
    expect(ahFns.void).toBeUndefined();
  });

  it("recognizes trailing Clang thread-safety annotation macros as declarator suffixes (CHN-20)", () => {
    const fns = byName(`
      class Guarded {
      public:
        void lock() NT_ACQUIRE() { m_m.lock(); }
        void unlock() NT_RELEASE() { m_m.unlock(); }
        int read() const NT_REQUIRES(m_m) { return m_v > 0 ? m_v : 0; }
        void write(int v) NT_EXCLUDES(m_m) { m_v = v; }
      };
    `);
    expect(Object.keys(fns)).toEqual(["lock", "unlock", "read", "write"]);
    expect(fns.read.complexity).toBe(2);

    const tsSrc = readFileSync(join(root, "native/timeline/src/platform/ThreadSafety.h"), "utf8");
    const tsFns = byName(tsSrc, "native/timeline/src/platform/ThreadSafety.h");
    expect(Object.keys(tsFns)).toEqual(["lock", "unlock", "MutexLocker", "~MutexLocker"]);
  });

  it("skips trailing and leading C++20 requires clauses including ref-qualifiers, alternative tokens, and nested requires-expressions (CHN-21, CHN2-9)", () => {
    const fns = byName(`
      template <typename T>
      int withRequiresExpr(T v) requires requires(T a) { a.x(); } {
        if (v.x() && v.y()) return 1;
        return 0;
      }
      template <typename T>
      int withConcept(T v) requires MyConcept<T> {
        return v ? 1 : 0;
      }
      template <typename T>
      requires requires(T a) { a.x(); }
      int leadingRequires(T v) {
        if (v.x()) return 1;
        return 0;
      }
      struct S {
        template <typename T>
        void refQualified() && requires (sizeof(T) > 0) {
          if (sizeof(T) > 4) return;
        }
        template <typename T>
        requires MyConcept<T>
        void bothClauses() && requires (sizeof(T) > 0) {
          if (sizeof(T) > 4) return;
        }
        // CHN3-12: operator= with ref-qualifier and trailing requires (...) must not trigger = initializer skip.
        template <typename T>
        S& operator=(T&&) && requires (sizeof(T) > 0) {
          return *this;
        }
      };
      template <typename T>
      int trailingAltTokens(T v) requires MyConcept<T> and requires(T a) { a.x(); } {
        if (v.x() || v.y()) return 1;
        return 0;
      }
      template <typename T>
      requires MyConcept<T> and not requires(T a) { a.x(); }
      int leadingAltTokens(T v) {
        return v ? 1 : 0;
      }
    `);
    expect(Object.keys(fns)).toEqual([
      "withRequiresExpr",
      "withConcept",
      "leadingRequires",
      "refQualified",
      "bothClauses",
      "operator=",
      "trailingAltTokens",
      "leadingAltTokens"
    ]);
    expect(fns.withRequiresExpr.complexity).toBe(3);
    expect(fns.withConcept.complexity).toBe(2);
    expect(fns.leadingRequires.complexity).toBe(2);
    expect(fns.refQualified.complexity).toBe(2);
    expect(fns.bothClauses.complexity).toBe(2);
    expect(fns["operator="].complexity).toBe(1);
    expect(fns.trailingAltTokens.complexity).toBe(3);
    expect(fns.leadingAltTokens.complexity).toBe(2);
  });

  it("handles repeated `> (` and `\"abc\"[i] < 65` comparisons in linear time without quadratic lambda-scan blowup (CHN2-11, CHN3-13)", () => {
    const repeats = Array.from({ length: 8000 }, () => "  sum += (a > (b + 1));").join("\n");
    const src = `int manyComparisons(int a, int b) {\n  int sum = 0;\n${repeats}\n  return sum;\n}\n`;
    const started = performance.now();
    const fns = byName(src);
    const elapsedMs = performance.now() - started;
    expect(fns.manyComparisons.complexity).toBe(1);
    expect(elapsedMs).toBeLessThan(250);

    // CHN3-13: `"abc"[i] < 65` repeated 8,000 times must exclude string subscripts and run in linear time.
    const strRepeats = Array.from({ length: 8000 }, () => '  sum += ("abc"[i] < 65);').join("\n");
    const strSrc = `int manyStringSubscripts(int i) {\n  int sum = 0;\n${strRepeats}\n  return sum;\n}\n`;
    const strStarted = performance.now();
    const strFns = byName(strSrc);
    const strElapsedMs = performance.now() - strStarted;
    expect(strFns.manyStringSubscripts.complexity).toBe(1);
    expect(strElapsedMs).toBeLessThan(150);

    // Unmatched `[0] < 65` in a single expression without semicolons also runs in linear time via memoized `<...>` pass.
    const exprParts = Array.from({ length: 4000 }, () => '("abc"[i] < 65)').join(" + ");
    const exprSrc = `int oneLongExpr(int i) {\n  return ${exprParts};\n}\n`;
    const exprStarted = performance.now();
    const exprFns = byName(exprSrc);
    const exprElapsedMs = performance.now() - exprStarted;
    expect(exprFns.oneLongExpr.complexity).toBe(1);
    expect(exprElapsedMs).toBeLessThan(150);

    // CHN4-17: 8,000 nested local lambda initializers must jump over balanced groups in O(1) via precomputed delimiterClose.
    const openLambdas = Array.from({ length: 8000 }, (_, idx) => `auto l${idx} = [] {`).join("\n");
    const closeLambdas = "};".repeat(8000);
    const nestedLambdaSrc = `void deepNestedLambdas() {\n${openLambdas}\n  int x = 1;\n${closeLambdas}\n}\n`;
    const nestedStarted = performance.now();
    const nestedFns = byName(nestedLambdaSrc);
    const nestedElapsedMs = performance.now() - nestedStarted;
    expect(nestedFns.deepNestedLambdas.complexity).toBe(1);
    expect(nestedElapsedMs).toBeLessThan(150);

    // CHN5-3: 8,000 chained `else if` arms must complete iteratively without stack overflow in milliseconds.
    const elseIfChain = `${"if (x); else ".repeat(8000)}if (x);`;
    const chainSrc = `void longElseIfChain(bool x) {\n  ${elseIfChain}\n}\n`;
    const chainStarted = performance.now();
    const chainFns = byName(chainSrc);
    const chainElapsedMs = performance.now() - chainStarted;
    expect(chainFns.longElseIfChain.complexity).toBe(8002);
    expect(chainElapsedMs).toBeLessThan(250);

    // CHN5-23: 16,000 unmatched `]` inside pending `(` openers (e.g. discarded macro brackets) must run in linear time.
    const unmatchedCloseSrc = `void manyUnmatchedBrackets() {\n  ${"(".repeat(2000)} ${"M] ".repeat(16000)} ${")".repeat(2000)};\n}\n`;
    const bracketStarted = performance.now();
    const bracketFns = byName(unmatchedCloseSrc);
    const bracketElapsedMs = performance.now() - bracketStarted;
    expect(bracketFns.manyUnmatchedBrackets.complexity).toBe(1);
    expect(bracketElapsedMs).toBeLessThan(150);
  });

  it("handles unbraced if/else scopes, self-referencing initializers, [[attr]] and if consteval, post-condition lambdas, multi-declarator typedefs, init-stmt types, braced template args, and decltype/&& fn-ptr declarators (CHN5-15..CHN5-22)", () => {
    const fns = byName(`
      // CHN5-15: unbraced then-branch declaration must NOT leak into else; condition binding stays visible in else.
      void chn5UnbracedIfScope(bool flag) {
        if (flag) bool T = false;
        else { T&& r = get(); }
      }
      void chn5IfCondVsThenScope() {
        if (bool x = get()) bool T = false;
        else { x && check(); T&& r = get(); }
        T&& after = get();
      }
      void chn5UnbracedElseScope(bool flag) {
        if (flag) {}
        else bool U = false;
        U&& r = get();
      }

      // CHN5-16: ordinary variable is in scope inside its own initializer (even shadowing an outer type alias).
      void chn5SelfInit() {
        using A = int;
        bool A = false && (A && check());
      }

      // CHN5-17: balanced [[...]] statement attributes preserve statement-start; C++23 if consteval / if ! consteval.
      void chn5AttrAndConsteval(bool flag) {
        if (flag) [[likely]] { T&& r = get(); }
        if consteval { T&& r = get(); }
        if ! consteval { T&& r = get(); }
      }

      // CHN5-18: lambda immediately after matched control condition ')' vs subscript after function-call ')'.
      void chn5PostCondLambda(bool flag) {
        if (flag) [A = true]{ A && check(); }();
      }
      void chn5CallSubscriptNotLambda() {
        int v = fn()[0] + 1;
      }

      // CHN5-19: multi-declarator typedefs including function declarators, activating each alias at its own declarator end.
      void chn5MultiTypedef() {
        bool T = false;
        bool Fn = false;
        typedef bool T, (*Fn)(T&& v);
        T&& a = get();
        Fn&& b = get();
      }
      void chn5FuncTypedef() {
        bool T = false;
        typedef bool T();
        T&& a = get();
      }

      // CHN5-20: C++17/23 init-statement type bindings in if/switch/for headers.
      void chn5InitStmtType(bool flag, int x) {
        bool T = false;
        if (using T = bool; flag) { T&& r = get(); }
        switch (typedef bool T; x) {
          case 0: { T&& r = get(); break; }
        }
        for (using T = bool; flag; ) { T&& r = get(); break; }
      }

      // CHN5-21: pending template '<' preserved across balanced '{}' in extractParamNames (function and lambda).
      void chn5BracedTemplateParam(Trait<Item, int{}> p) {
        Item&& r = get();
        auto fn = [](Trait<Other, int{}> q) { Other&& s = get(); };
      }

      // CHN5-22: decltype(...)::* and (&&) in isFunctionPointerDeclaratorParen.
      template <typename... Args>
      void chn5DecltypeAndRrefFnDeclarators() {
        using M = void (decltype(s)::*)(Args&&...);
        using R = void (&&)(Args&&...);
      }
      template <typename... Args>
      bool chn5CastFoldStillCounts(Args... xs) {
        return (int*)(xs && ...);
      }
    `);

    // CHN5-15
    expect(fns.chn5UnbracedIfScope.complexity).toBe(2); // 1 + if (T&& is rvalue-ref, not &&)
    expect(fns.chn5IfCondVsThenScope.complexity).toBe(3); // 1 + if + (x && check())
    expect(fns.chn5UnbracedElseScope.complexity).toBe(2); // 1 + if (U&& is rvalue-ref)

    // CHN5-16
    expect(fns.chn5SelfInit.complexity).toBe(3); // 1 + (false && ...) + (A && check())

    // CHN5-17
    expect(fns.chn5AttrAndConsteval.complexity).toBe(4); // 1 + 3 ifs (all T&& are rvalue-refs)

    // CHN5-18
    expect(fns.chn5PostCondLambda.complexity).toBe(3); // 1 + if + (A && check())
    expect(fns.chn5CallSubscriptNotLambda.complexity).toBe(1);

    // CHN5-19
    expect(fns.chn5MultiTypedef.complexity).toBe(1); // T&& in (*Fn)(T&& v), T&& a, Fn&& b are all rvalue-refs
    expect(fns.chn5FuncTypedef.complexity).toBe(1); // T&& a is rvalue-ref

    // CHN5-20
    expect(fns.chn5InitStmtType.complexity).toBe(4); // 1 + if + case + for (all T&& are rvalue-refs)

    // CHN5-21
    expect(fns.chn5BracedTemplateParam.complexity).toBe(1); // Item&& and Other&& are rvalue-refs

    // CHN5-22
    expect(fns.chn5DecltypeAndRrefFnDeclarators.complexity).toBe(1);
    expect(fns.chn5CastFoldStillCounts.complexity).toBe(2); // 1 + fold &&
  });

  it("handles deeply nested typedef declarator parentheses iteratively without stack overflow (CHN6-5)", () => {
    const depth = 8000;
    const src = `
      void chn6DeepTypedefParens() {
        typedef int ${"(".repeat(depth)}T${")".repeat(depth)};
        T&& ref = get();
      }
    `;
    const fns = byName(src);
    expect(fns.chn6DeepTypedefParens.complexity).toBe(1);
  });

  it("preserves operator<, operator<=, operator<<, operator<<=, and operator<=> names (CHN-22)", () => {
    const fns = byName(`
      template <typename T>
      struct Box {
        bool operator<(const Box& o) const { return v < o.v; }
        bool operator<=(const Box& o) const { return v <= o.v; }
        int operator<<(int n) const { return v << n; }
        int operator<<=(int n) { return v <<= n; }
        auto operator<=>(const Box& o) const { return v <=> o.v; }
      };
      template <typename T>
      bool Box<T>::operator<(const Box<T>& o) const { return v < o.v; }
    `);
    expect(Object.keys(fns)).toEqual([
      "operator<",
      "operator<=",
      "operator<<",
      "operator<<=",
      "operator<=>",
      "Box::operator<"
    ]);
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

  it("counts every nonblank physical line in multiline raw and continued quoted strings (CHN-24)", () => {
    const rawSample = [
      "const char* a = R\"(line1",
      "line2",
      "",
      "line4)\";",
      "const char* b = \"part1 \\",
      "part2 \\",
      "part3\";"
    ].join("\n");
    // 3 nonblank lines in rawSample's raw string + 3 nonblank lines in continued string = 6
    expect(nonBlankCppLines(rawSample)).toBe(6);

    const scb = readFileSync(join(root, "native/chat/src/backend/ScriptedChatBackend.cpp"), "utf8");
    // The 19-line raw string at lines 38..56 must contribute all 19 lines.
    expect(nonBlankCppLines(scb)).toBeGreaterThanOrEqual(330);
  });

  it("discovers real native packages in sorted order, includes BuildGraph.cpp, and excludes Tests/ and Build* dirs (CHN-23, CHN2-10)", () => {
    const pkgs = listNativePackages(root);
    expect(pkgs).toContain("core");
    expect(pkgs).toContain("net");
    expect(pkgs).toContain("timeline");
    expect(pkgs).not.toContain("cmake");
    expect(nativePackageSourceFiles("core", root).length).toBeGreaterThanOrEqual(4);
    const instrFiles = nativePackageSourceFiles("instruments", root);
    expect(instrFiles.filter((f) => /\/tests?\//i.test(f))).toEqual([]);

    const fakeRepo = makeTempDir("native-walk-");
    mkdirSync(join(fakeRepo, "native/sample/src"), { recursive: true });
    mkdirSync(join(fakeRepo, "native/sample/build-debug"), { recursive: true });
    mkdirSync(join(fakeRepo, "native/sample/drumx/Tests"), { recursive: true });
    writeFileSync(join(fakeRepo, "native/sample/src/BuildGraph.cpp"), "int buildGraph() { return 1; }\n");
    writeFileSync(join(fakeRepo, "native/sample/build-debug/gen.cpp"), "int gen() { return 0; }\n");
    writeFileSync(join(fakeRepo, "native/sample/drumx/Tests/RenderTest.cpp"), "int test() { return 0; }\n");

    const found = nativePackageSourceFiles("sample", fakeRepo);
    expect(found).toEqual([join(fakeRepo, "native/sample/src/BuildGraph.cpp")]);
  });
});
