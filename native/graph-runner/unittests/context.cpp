#include "host/context.h"
#include "host/sandbox.h"
#include "kernel/guest.h"
#include "sanitizer_build.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <nlohmann/json.hpp>
#include <source_location>
#include <stdexcept>
#include <string>
#include <thread>
using Json = nlohmann::json;
// Runs focused native sandbox regressions without the guest fixture bundle.
int sandboxRegressions() {
  auto engine = gr::js::createQuickJsEngine();
  auto sandbox = engine->object();
  size_t interruptChecks = 0;
  size_t interruptAfter = 0;
  gr::host::installSandbox(*engine, sandbox,
                           [&] { return interruptAfter && ++interruptChecks >= interruptAfter; });
  int failures = 0;
  const auto check = [&](const std::string& name, const std::string& code,
                         const std::string& expectedError = "",
                         std::source_location line = std::source_location::current()) {
    interruptChecks = 0;
    interruptAfter = name == "F1.arrayLikeInterrupt" ? 32 : 0;
    try {
      auto id =
          engine->call(engine->get(sandbox, "start"), sandbox, {engine->string(Json{{"code", code}}.dump())});
      auto output = engine->call(engine->get(sandbox, "step"), sandbox, {id});
      auto result = Json::parse(engine->toString(output));
      for (int event = 0; event < 50 && !result.value("done", false) && result.contains("event"); ++event) {
        const auto token = result.at("event").at("token").get<double>();
        engine->call(engine->get(sandbox, "resume"), sandbox,
                     {id, engine->number(token), engine->string("null"), engine->boolean(false)});
        output = engine->call(engine->get(sandbox, "step"), sandbox, {id});
        result = Json::parse(engine->toString(output));
      }
      engine->call(engine->get(sandbox, "close"), sandbox, {id});
      const auto& outcome = result.at("result");
      const bool matched =
          expectedError.empty()
              ? outcome.value("success", false) && outcome.value("result", Json()) == true
              : !outcome.value("success", true) && outcome.dump().find(expectedError) != std::string::npos;
      const bool logMatched = name != "F7.consoleSymbols" ||
          outcome.value("logs", Json()) == Json::array({"Symbol(x) {\n  \"a\": \"Symbol(x)\"\n}"});
      if (!result.value("done", false) || !matched || !logMatched) {
        throw std::runtime_error(result.dump());
      }
      std::cout << "PASS " << name << '\n';
    } catch (const std::exception& error) {
      ++failures;
      std::cerr << "FAIL " << name << " at " << line.file_name() << ':' << line.line() << ": " << error.what()
                << '\n';
    }
  };
  check("F3.emptyUint8Decode", "return new TextDecoder().decode(new Uint8Array(0)) === '';");
  check("F3.emptyArrayBufferDecode", "return new TextDecoder().decode(new ArrayBuffer(0)) === '';");
  check("F3.emptyDataViewDecode",
        "return new TextDecoder().decode(new DataView(new ArrayBuffer(0))) === '';");
  check("F21.sharedBufferDecode", R"JS(
    const decoder = new TextDecoder();
    const buffer = new SharedArrayBuffer(1);
    return decoder.decode(buffer) === '\u0000' && decoder.decode(new SharedArrayBuffer(0)) === '';
  )JS");
  check("F21.sharedDataViewDecode", R"JS(
    const buffer = new SharedArrayBuffer(3);
    new Uint8Array(buffer).set([88, 65, 89]);
    return new TextDecoder().decode(new DataView(buffer, 1, 1)) === 'A' &&
      new TextDecoder().decode(new DataView(new SharedArrayBuffer(1))) === '\u0000';
  )JS");
  check("F3.emptyEncodeInto", "const r = new TextEncoder().encodeInto('abc', new Uint8Array(0)); return "
                              "r.read === 0 && r.written === 0;");
  check("F1.arrayLikeInterrupt", "toHex({ length: 1024 * 1024 }); return true;", "interrupted");
  check("F1.nonFiniteLength", R"JS(
    for (const length of [Infinity, -Infinity, NaN]) {
      try { toHex({ length }); return false; } catch (e) { if (e.name !== 'RangeError') throw e; }
    }
    return true;
  )JS");
  check("F1.elementConversion", R"JS(
    try { toHex({ length: 1, 0: Symbol('x') }); }
    catch (e) { return e.name === 'TypeError'; }
    return false;
  )JS");
  check("F2.sparseResultBudget", R"JS(
    const a = []; a.length = 0xffffffff;
    return a;
  )JS",
        "size limit exceeded");
  {
    for (const char *step : {"step", "stepValue"}) {
      try {
        auto opts = engine->object();
        engine->set(
            opts, "code",
            engine->string("return Array(600).fill(new Uint8Array(0));"));
        auto limits = engine->object();
        engine->set(limits, "maxOutputSize", engine->number(1024));
        engine->set(opts, "limits", limits);
        auto id = engine->call(engine->get(sandbox, "start"), sandbox, {opts});
        auto output = engine->call(engine->get(sandbox, step), sandbox, {id});
        engine->call(engine->get(sandbox, "close"), sandbox, {id});
        if (std::string(step) == "step") {
          auto json = engine->get(engine->global(), "JSON");
          output = engine->call(engine->get(json, "parse"), json, {output});
        }
        auto outcome = engine->get(output, "result");
        if (!engine->toBoolean(engine->get(outcome, "success"))) {
          throw std::runtime_error(
              engine->toString(engine->get(outcome, "error")));
        }
        auto values = engine->get(outcome, "result");
        if (engine->arrayLength(values) != 600) {
          throw std::runtime_error("Empty binary array lost elements");
        }
        for (size_t i = 0; i < 600; ++i) {
          auto value = engine->getIndex(values, i);
          if (std::string(step) == "step") {
            if (engine->toString(
                    engine->get(value, "__nodetool_sandbox_bytes__")) != "") {
              throw std::runtime_error("Empty binary JSON payload changed");
            }
          } else if (!engine->isUint8OrBuffer(value) ||
                     engine->byteLength(value) != 0) {
            throw std::runtime_error("Empty binary value changed");
          }
        }
        std::cout << "PASS F19.emptyBinaryArray." << step << '\n';
      } catch (const std::exception &error) {
        ++failures;
        std::cerr << "FAIL F19.emptyBinaryArray." << step << ": "
                  << error.what() << '\n';
      }
    }
  }
  for (const char *step : {"step", "stepValue"}) {
    for (const bool guarded : {false, true}) {
      try {
        auto opts = engine->object();
        std::string code = "const a = Array(100000).fill(new Uint8Array(0));";
        if (guarded) {
          // Reaching this getter means conversion built too many host values.
          code += "Object.defineProperty(a, 1024, { get() { "
                  "throw new Error('conversion continued past budget'); } });";
        }
        code += "return a;";
        engine->set(opts, "code", engine->string(code));
        auto limits = engine->object();
        engine->set(limits, "maxOutputSize", engine->number(1024));
        engine->set(opts, "limits", limits);
        auto id = engine->call(engine->get(sandbox, "start"), sandbox, {opts});
        auto output = engine->call(engine->get(sandbox, step), sandbox, {id});
        engine->call(engine->get(sandbox, "close"), sandbox, {id});
        if (std::string(step) == "step") {
          auto json = engine->get(engine->global(), "JSON");
          output = engine->call(engine->get(json, "parse"), json, {output});
        }
        auto outcome = engine->get(output, "result");
        const auto error = engine->toString(engine->get(outcome, "error"));
        if (!engine->toBoolean(engine->get(output, "done")) ||
            engine->toBoolean(engine->get(outcome, "success")) ||
            error.find("size limit exceeded") == std::string::npos) {
          throw std::runtime_error("Expected early size rejection: " + error);
        }
        std::cout << "PASS F22.emptyBinaryArray." << step << '.' << guarded
                  << '\n';
      } catch (const std::exception &error) {
        ++failures;
        std::cerr << "FAIL F22.emptyBinaryArray." << step << '.' << guarded
                  << ": " << error.what() << '\n';
      }
    }
  }
  check("F7.consoleSymbols", "await console.log(Symbol('x'), { a: Symbol('x') }); return true;");
  check("F8.throwingTag", R"JS(
    try { structuredClone({ get [Symbol.toStringTag]() { throw new Error('tag boom'); } }); }
    catch (e) { return e.message === 'tag boom'; } return false;
  )JS");
  check("F8.bufferBrand", R"JS(
    const c = structuredClone({ [Symbol.toStringTag]: 'ArrayBuffer', a: 1 });
    return !(c instanceof ArrayBuffer) && c.a === 1;
  )JS");
  check("F8.typedArraySubclass", R"JS(
    class Sub extends Uint8Array { get [Symbol.toStringTag]() { return 'Sub'; } }
    const c = structuredClone(new Sub([1, 2]));
    return c instanceof Uint8Array && c.length === 2 && c[1] === 2;
  )JS");
  check("F8.depthLimit", R"JS(
    const root = {}; let p = root; for (let i = 0; i < 300; ++i) p = p.child = {};
    try { structuredClone(root); } catch (e) { return e.name === 'RangeError'; } return false;
  )JS");
  check("F10.ipv4Endings", R"JS(
    for (const host of ['1.2.3.4.5', '08', '0x100000000', '1.2.3.4.5.', '999999999999999999']) {
      try { new URL('http://' + host + '/'); return false; } catch (e) { if (e.name !== 'TypeError') throw e; }
    } return true;
  )JS");
  check("F10.punycode",
        "try { new URL('https://xn--0.com/'); } catch (e) { return e.name === 'TypeError'; } return false;");
  check("F10.nonStrictIdna", "return new URL('https://-ü.example/').hostname.startsWith('xn--') && new "
                             "URL('https://ab--ü.example/').hostname.startsWith('xn--');");
  check("F11.sameSchemeRelative", R"JS(
    const base = 'http://example.com/a/b';
    return new URL('http:foo/bar', base).href === 'http://example.com/a/foo/bar' &&
      new URL('http:/foo', base).href === 'http://example.com/foo' &&
      new URL('http://other/a', base).href === 'http://other/a';
  )JS");
  check("F20.fileDriveResolution", R"JS(
    const base = 'file:///D:/base/a';
    return new URL('file:C:/x', base).href === 'file:///C:/x' &&
      new URL('file:C:/', base).href === 'file:///C:/' &&
      new URL('file:child', base).href === 'file:///D:/base/child';
  )JS");
  check("F23.fileDriveBaseHosts", R"JS(
    // Expected hrefs from Node's URL implementation for every input/base pair.
    const inputs = ['file:C:/x', 'file:C|/x', 'file:/C:/x', 'file:C:x', 'file:C:'];
    const cases = [
      ['file://server/a', [
        'file://server/C:/x', 'file://server/C:/x', 'file://server/C:/x',
        'file://server/C:x', 'file://server/C:'
      ]],
      ['file:///D:/base/a', [
        'file:///C:/x', 'file:///C:/x', 'file:///C:/x',
        'file:///D:/base/C:x', 'file:///C:'
      ]],
      ['file:///base/a', [
        'file:///C:/x', 'file:///C:/x', 'file:///C:/x',
        'file:///base/C:x', 'file:///C:'
      ]]
    ];
    for (const [base, expected] of cases) {
      for (let i = 0; i < inputs.length; ++i) {
        const href = new URL(inputs[i], base).href;
        if (href !== expected[i]) {
          throw new Error(inputs[i] + ' against ' + base + ': ' + href + ' !== ' + expected[i]);
        }
      }
    }
    return true;
  )JS");
  check("F12.constructorRequiresNew", "try { globalThis.URL('https://example.com'); } catch (e) { return "
                                      "e.name === 'TypeError'; } return false;");
  check("F12.detachedParse", "const { parse } = URL; const u = parse('https://example.com'); return u "
                             "instanceof URL && u.href === 'https://example.com/';");
  check("F12.setterReceivers", R"JS(
    for (const name of ['href', 'protocol', 'host', 'hostname', 'pathname', 'username', 'password', 'port', 'search', 'hash']) {
      try { Object.getOwnPropertyDescriptor(URL.prototype, name).set.call({}, 'a'); return false; }
      catch (e) { if (e.name !== 'TypeError') throw e; }
    } return true;
  )JS");
  check("F12.setterMissingArguments", R"JS(
    const u = new URL('https://example.com');
    Object.getOwnPropertyDescriptor(URL.prototype, 'pathname').set.call(u);
    return u.pathname === '/undefined';
  )JS");
  check("F13.hostSetter", R"JS(
    const u = new URL('https://example.com:8080/p'); u.host = 'other.com';
    if (u.href !== 'https://other.com:8080/p') return false;
    u.host = 'evil@next.com'; return u.href === 'https://other.com:8080/p';
  )JS");
  check("F13.fileSetters", R"JS(
    const u = new URL('file:///tmp/a'); u.port = '8080';
    const v = new URL('http://user:pass@example.com:8080/'); v.protocol = 'file:';
    return u.href === 'file:///tmp/a' && v.href === 'http://user:pass@example.com:8080/';
  )JS");
  check("F13.emptyDelimiters", "const u = new URL('https://example.com/?a=1#b'); u.search = '?'; u.hash = "
                               "'#'; return u.href === 'https://example.com/?#';");
  check("F14.fatalReset", R"JS(
    for (const bytes of [[65, 255], [65, 0xe2, 0x28]]) {
      const d = new TextDecoder('utf-8', { fatal: true }); try { d.decode(new Uint8Array(bytes)); } catch {}
      if (d.decode(new Uint8Array([0xef, 0xbb, 0xbf, 65])) !== 'A') return false;
    } return true;
  )JS");
  check("F14.viewRange",
        "try { new TextDecoder().decode({ buffer: new ArrayBuffer(8), byteOffset: 0x4000000000000000, "
        "byteLength: 0x4000000000000000 }); } catch (e) { return e.name === 'TypeError'; } return false;");
  check("F15.promiseResolveException", R"JS(
    Promise.resolve = () => { throw new Error('resolve boom'); };
    try { await parallelMap([1], x => x); } catch (e) { return e.message === 'resolve boom'; } return false;
  )JS");
  check("F16.utf16Sort", R"JS(
    const p = new URLSearchParams([['\uff41', '1'], ['😀', '2'], ['😀', '3']]); p.sort();
    return [...p.keys()].join(',') === '😀,😀,\uff41' && p.getAll('😀').join(',') === '2,3';
  )JS");
  check("F18.lazySiblings", R"JS(
    for (const [a, b] of [['TextEncoder', 'TextDecoder'], ['URL', 'URLSearchParams'], ['structuredClone', 'DOMException']]) {
      const custom = () => 1; globalThis[a] = custom; void globalThis[b];
      if (globalThis[a] !== custom) return false;
    } return true;
  )JS");
  check("F8.spoofedTransfer", R"JS(
    try { structuredClone(1, { transfer: [{ [Symbol.toStringTag]: 'ArrayBuffer' }] }); }
    catch (e) { return e.name === 'DataCloneError'; } return false;
  )JS");
  check("F8.spoofedViewCycle", R"JS(
    const fake = { [Symbol.toStringTag]: 'Uint8Array' }; fake.buffer = fake;
    const c = structuredClone(fake); return !(c instanceof Uint8Array) && c.buffer === c;
  )JS");
  check("F8.hasInstanceException", R"JS(
    Object.defineProperty(Promise, Symbol.hasInstance, { value() { throw new Error('instance boom'); } });
    try { structuredClone({}); } catch (e) { return e.message === 'instance boom'; } return false;
  )JS");
  check("F15.cloneGetters", R"JS(
    for (const [object, key] of [[new Error('e'), 'name'], [new Error('e'), 'stack'], [/a/, 'source'], [/a/, 'flags']]) {
      Object.defineProperty(object, key, { get() { throw new Error('clone boom'); } });
      try { structuredClone(object); return false; } catch (e) { if (e.message !== 'clone boom') throw e; }
    } return true;
  )JS");
  check("F15.paramsGetters", R"JS(
    for (const key of ['a', Symbol.iterator]) {
      const object = {}; Object.defineProperty(object, key, { enumerable: true, get() { throw new Error('params boom'); } });
      try { new URLSearchParams(object); return false; } catch (e) { if (e.message !== 'params boom') throw e; }
    } return true;
  )JS");
  check("F15.chainThenGetter", R"JS(
    Promise.resolve = () => ({ get then() { throw new Error('chain boom'); } });
    try { await parallelMap([1], x => x); } catch (e) { return e.message === 'chain boom'; } return false;
  )JS");
  check("F15.thenGetter", R"JS(
    try { await parallelMap([1], () => ({ get then() { throw new Error('then boom'); } })); }
    catch (e) { return e.message === 'then boom'; } return false;
  )JS");
  check("F14.viewGetters", R"JS(
    for (const key of ['buffer', 'byteOffset', 'byteLength']) {
      const view = { buffer: new ArrayBuffer(8), byteOffset: 0, byteLength: 8 };
      Object.defineProperty(view, key, { get() { throw new Error('view boom'); } });
      try { new TextDecoder().decode(view); return false; } catch (e) { if (e.message !== 'view boom') throw e; }
    } return true;
  )JS");
  check("F18.lazyDescriptors", R"JS(
    for (const [a, b] of [['TextDecoder', 'TextEncoder'], ['URLSearchParams', 'URL'], ['DOMException', 'structuredClone']]) {
      const get = () => 'custom'; Object.defineProperty(globalThis, a, { get, configurable: false });
      void globalThis[b]; if (Object.getOwnPropertyDescriptor(globalThis, a).get !== get) return false;
    } return true;
  )JS");
  check("F18.canonicalSiblings", R"JS(
    const url = new URL('https://example.com/?a=1');
    if (!(url.searchParams instanceof URLSearchParams)) return false;
    try { structuredClone(() => 1); } catch (e) { return e instanceof DOMException; } return false;
  )JS");
  check("F8.specialValues", R"JS(
    const key = {}; const map = new Map([[key, key]]); key.map = map;
    const input = { map, set: new Set([key]), date: new Date(1234), re: /a/gi, boxed: Object(12n) };
    const out = structuredClone(input); const clonedKey = [...out.map.keys()][0];
    return out.map.get(clonedKey) === clonedKey && clonedKey.map === out.map &&
      out.set.has(clonedKey) && out.date.getTime() === 1234 && out.re.source === 'a' &&
      out.re.flags === 'gi' && out.boxed.valueOf() === 12n;
  )JS");
  check("F8.viewAliases", R"JS(
    const buffer = new ArrayBuffer(16); const view = new DataView(buffer, 1, 7);
    view.setUint8(0, 42); const out = structuredClone({ buffer, view, typed: new Uint16Array(buffer, 2, 3) });
    return out.buffer !== buffer && out.view instanceof DataView && out.view.buffer === out.buffer &&
      out.typed.buffer === out.buffer && out.view.byteOffset === 1 && out.view.byteLength === 7 &&
      out.view.getUint8(0) === 42 && out.typed.byteOffset === 2 && out.typed.length === 3;
  )JS");
  check("F10.longIdna", R"JS(
    return new URL('https://' + 'ü'.repeat(65) + '.example/').hostname.startsWith('xn--') &&
      new URL('https://-ü.' + 'a.'.repeat(600) + 'com/').hostname.length > 1024;
  )JS");
  check("F12.allMissingArguments", R"JS(
    for (const name of ['protocol', 'host', 'hostname', 'username', 'password', 'port', 'search', 'hash', 'pathname']) {
      const u = new URL('https://example.com/'); Object.getOwnPropertyDescriptor(URL.prototype, name).set.call(u);
      if (['username', 'password', 'host', 'hostname'].includes(name) && u[name] !== 'undefined') return false;
      if (name === 'search' && u.search !== '?undefined') return false;
      if (name === 'hash' && u.hash !== '#undefined') return false;
      if (name === 'pathname' && u.pathname !== '/undefined') return false;
    }
    try { Object.getOwnPropertyDescriptor(URL.prototype, 'href').set.call(new URL('https://example.com/')); }
    catch (e) { return e.name === 'TypeError'; } return false;
  )JS");
  check("u09_01.encodeIntoTransfer", R"JS(
    const dst = new Uint8Array(16);
    const source = { toString() { dst.buffer.transfer(); return 'abc'; } };
    try {
      new TextEncoder().encodeInto(source, dst);
      return false;
    } catch (e) {
      if (e.name !== 'TypeError') return false;
    }
    if (typeof ArrayBuffer.prototype.resize === 'function') {
      const rab = new ArrayBuffer(16, { maxByteLength: 32 });
      const view = new Uint8Array(rab);
      const shrinkSource = { toString() { rab.resize(2); return 'abcdef'; } };
      const res = new TextEncoder().encodeInto(shrinkSource, view);
      if (res.read !== 2 || res.written !== 2 || view[0] !== 97 || view[1] !== 98) return false;
    }
    return true;
  )JS");
  {
    try {
      for (const int tailBytes : {64, 128, 256, 512, 1024}) {
        auto opts = engine->object();
        engine->set(opts, "code", engine->string(
            "const chunks = [];\n"
            "try { while (true) chunks.push(new Uint8Array(4096)); } catch {}\n"
            "try { while (true) chunks.push(new Uint8Array(" + std::to_string(tailBytes) + ")); } catch {}\n"
            "chunks.pop();\n"
            "const pending = [];\n"
            "try {\n"
            "  for (let i = 0; i < 64; ++i) pending.push(output('k', i));\n"
            "} catch {}\n"
            "return true;\n"));
        auto limits = engine->object();
        engine->set(limits, "memoryLimitBytes", engine->number(1024 * 1024));
        engine->set(opts, "limits", limits);
        auto id = engine->call(engine->get(sandbox, "start"), sandbox, {opts});
        auto output = engine->call(engine->get(sandbox, "step"), sandbox, {id});
        auto result = Json::parse(engine->toString(output));
        for (int ev = 0; ev < 128 && !result.value("done", false) && result.contains("event"); ++ev) {
          const auto token = result.at("event").at("token").get<double>();
          engine->call(engine->get(sandbox, "resume"), sandbox,
                       {id, engine->number(token), engine->string("null"), engine->boolean(false)});
          output = engine->call(engine->get(sandbox, "step"), sandbox, {id});
          result = Json::parse(engine->toString(output));
        }
        engine->call(engine->get(sandbox, "close"), sandbox, {id});
      }
      std::cout << "PASS u09_03.asyncBridgeOom\n";
    } catch (const std::exception& error) {
      ++failures;
      std::cerr << "FAIL u09_03.asyncBridgeOom: " << error.what() << '\n';
    }
  }
  return failures ? 1 : 0;
}

int main(int argc, char **argv) {
  try {
    if (argc != 2)
      throw std::runtime_error("Expected fixture bundle");
    if (sandboxRegressions() != 0) {
      return 1;
    }
    auto engine = gr::js::createQuickJsEngine();
    const auto temp =
        std::filesystem::temp_directory_path() /
        ("g5-context-" +
         std::to_string(
             std::chrono::steady_clock::now().time_since_epoch().count()));
    if (!std::filesystem::create_directory(temp))
      throw std::runtime_error("Cannot create isolated fixture workspace");
    struct RemoveDirectory {
      std::filesystem::path path;
      ~RemoveDirectory() {
        std::error_code error;
        std::filesystem::remove_all(path, error);
      }
    } cleanup{temp};
    gr::HostOptions options;
    options.workspaceDir = temp.string();
    options.assetDir = (temp / "assets").string();
    std::filesystem::create_directory(options.assetDir);
    options.secrets["ALLOWED"] = "fixture-secret";
    gr::Guest guest(*engine, options);
    auto host = engine->get(engine->global(), "__host");
    auto context = engine->object();
    std::atomic<bool> cancelled{false};
    int closed = 0, next = 0, httpCalls = 0;
    gr::host::ContextOptions grants;
    grants.cancelled = [&] { return cancelled.load(); };
    grants.ocrDataDirectory = GR_TEST_TESSDATA;
    grants.operations["http:request"] = [&](const std::string &payload) {
      const auto request = Json::parse(payload);
      if (request.at("url") != "https://fixture.invalid/echo")
        throw std::runtime_error("HTTP resource is not granted: " +
                                 request.at("url").get<std::string>());
      ++httpCalls;
      if (request.at("url") != "https://fixture.invalid/echo" ||
          request.at("method") != "POST" ||
          request.at("body") != "{\"value\":42}")
        throw std::runtime_error("Incorrect actual fetch request");
      return Json{{"status", 201},
                  {"headers", {{"content-type", "application/json"}}},
                  {"body", "{\"received\":42}"}}
          .dump();
    };
    grants.operations["provider:codex:webSearch"] = [](const std::string
                                                           &payload) {
      const auto args = Json::parse(payload);
      if (args.at("query") != "local deterministic search")
        throw std::runtime_error("Incorrect actual Codex web-search query");
      return std::string(
          R"({"text":"Fixture answer","sources":[{"title":"Local fixture","url":"https://fixture.invalid/source"}]})");
    };
    grants.operations["provider:gemini_vertex:postModel"] = [](const std::string
                                                            &payload) {
      const auto args = Json::parse(payload);
      if (args.at("model") != "fixture" ||
          args.at("method") != "generateContent")
        throw std::runtime_error("Incorrect actual Vertex request");
      const auto query = args.at("body")
                             .at("contents")
                             .at(0)
                             .at("parts")
                             .at(0)
                             .at("text")
                             .get<std::string>();
      if (query == "local failure")
        return std::string(
            R"({"status":503,"body":"fixture endpoint failure"})");
      if (query != "local deterministic search")
        throw std::runtime_error("Incorrect actual Vertex query");
      const auto data = Json{
          {"candidates",
           Json::array({Json{
               {"content",
                {{"parts",
                  Json::array({Json{{"text", "Grounded fixture answer"}}})}}},
               {"groundingMetadata",
                {{"groundingChunks",
                  Json::array({Json{{"web",
                                     {{"uri", "https://fixture.invalid/source"},
                                      {"title", "Local fixture"}}}}})}}}}})}};
      return Json{{"status", 200}, {"body", data.dump()}}.dump();
    };
    grants.operations["provider:native:open"] = [](auto) {
      return "\"cursor\"";
    };
    grants.operations["provider:native:next"] = [&](auto) {
      return next++ ? "{\"done\":true}"
                    : "{\"done\":false,\"value\":{\"type\":\"chunk\","
                      "\"content\":\"native\"}}";
    };
    grants.operations["provider:native:close"] = [&](auto) {
      ++closed;
      return "null";
    };
    gr::host::installContext(*engine, context, grants);
    engine->set(host, "context", context);
    auto sandbox = engine->object();
    gr::host::installSandbox(*engine, sandbox,
                             [&] { return cancelled.load(); });
    engine->set(host, "sandbox", sandbox);
    std::ifstream input(argv[1]);
    std::string source{std::istreambuf_iterator<char>(input), {}};
    guest.load({source.begin(), source.end()}, argv[1]);
    std::cout << engine->toString(engine->evaluateScript(
                     "JSON.stringify(__g5Result)", "result.js"))
              << '\n';
    if (httpCalls != 1)
      throw std::runtime_error(
          "Fetch grant count or private address policy differs");
    if (closed != 1)
      throw std::runtime_error("Native stream was not closed");
    const auto expectOcrError = [&](const gr::js::Value &object,
                                    const std::string &language,
                                    const std::string &expected) {
      const uint8_t invalidImage = 0;
      try {
        engine->call(
            engine->get(object, "ocr"), object,
            {engine->bytes(&invalidImage, 1), engine->string(language)});
        throw std::logic_error(
            "OCR accepted a missing or escaping resource grant");
      } catch (const gr::js::JsError &error) {
        if (std::string(error.what()).find(expected) == std::string::npos)
          throw;
      }
    };
    auto noOcr = engine->object();
    gr::host::installContext(*engine, noOcr, {});
    expectOcrError(noOcr, "eng", "not granted");
    expectOcrError(context, "../eng", "Invalid OCR language");
    const auto ocrRoot = temp / "ocr";
    std::filesystem::create_directory(ocrRoot);
    std::filesystem::create_symlink(std::filesystem::path(GR_TEST_TESSDATA) / "eng.traineddata",
                                    ocrRoot / "eng.traineddata");
    auto escapedOcr = engine->object();
    auto escapedGrants = grants;
    escapedGrants.ocrDataDirectory = ocrRoot.string();
    gr::host::installContext(*engine, escapedOcr, escapedGrants);
    expectOcrError(escapedOcr, "eng", "escapes its grant");
    cancelled = true;
    expectOcrError(context, "eng", "OCR cancelled");
    cancelled = false;
    const auto invoke = [&](Json options) {
      auto id = engine->call(engine->get(sandbox, "start"), sandbox,
                             {engine->string(options.dump())});
      auto output = engine->call(engine->get(sandbox, "step"), sandbox, {id});
      auto result = Json::parse(engine->toString(output));
      engine->call(engine->get(sandbox, "close"), sandbox, {id});
      if (!result.at("done").get<bool>())
        throw std::runtime_error("Pure sandbox did not settle");
      return result.at("result");
    };
    if (invoke({{"code", "return typeof __host + ':' + typeof process;"}})
            .at("result") != "undefined:undefined")
      throw std::runtime_error("Sandbox leaked host globals");
    if (invoke({{"code", "while(true) {}"}, {"timeoutMs", 5}}).at("success") !=
        false)
      throw std::runtime_error("Timeout not enforced");
    if (invoke({{"code",
                 "const x=[]; while(true) x.push(new Array(10000).fill(1));"},
                {"limits", {{"memoryLimitBytes", 1024 * 1024}}}})
            .at("success") != false)
      throw std::runtime_error("Memory not enforced");
    if (invoke({{"code", "return 'x'.repeat(5000);"},
                {"limits", {{"maxOutputSize", 1024}}}})
            .at("success") != false)
      throw std::runtime_error("Output not enforced");
    cancelled = true;
    if (invoke({{"code", "while(true) {}"}}).at("success") != false)
      throw std::runtime_error("Cancellation not enforced");
    try {
      engine->call(engine->get(context, "call"), context,
                   {engine->string("no-grant"), engine->string("{}")});
      throw std::logic_error("Missing grant accepted");
    } catch (const gr::js::JsError &) {
    }
    cancelled = false;
    {
      std::jthread cancelCpu([&] {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        cancelled = true;
      });
      const auto started = std::chrono::steady_clock::now();
      if (invoke({{"code", "while(true) {}"}, {"timeoutMs", 5000}})
              .at("success") != false)
        throw std::runtime_error("Live CPU cancellation ignored");
      if (std::chrono::steady_clock::now() - started > std::chrono::seconds(1))
        throw std::runtime_error("CPU cancellation waited for deadline");
    }
    cancelled = false;
    auto small = engine->object();
    grants.maxCalls = 1;
    grants.maxPayloadBytes = 32;
    grants.operations["small"] = [](auto input) { return input; };
    grants.operations["large"] = [](auto) { return std::string(100, 'x'); };
    gr::host::installContext(*engine, small, grants);
    auto call = [&](const char *op) {
      return engine->call(engine->get(small, "call"), small,
                          {engine->string(op), engine->string("{}")});
    };
    call("small");
    try {
      call("small");
      throw std::logic_error("Call limit ignored");
    } catch (const gr::js::JsError &) {
    }
    auto large = engine->object();
    grants.maxCalls = 100;
    gr::host::installContext(*engine, large, grants);
    try {
      engine->call(engine->get(large, "call"), large,
                   {engine->string("large"), engine->string("{}")});
      throw std::logic_error("Response limit ignored");
    } catch (const gr::js::JsError &) {
    }
    {
      // A 5 MB buffer crosses the bridge in each direction in < 100 ms. The
      // fastest of three crossings is measured, so one slow scheduling slice
      // on a shared runner does not decide the result.
      const std::string zeros64((5u << 20u) / 3 * 4 + 4, 'A');
      const auto ms = [](auto d) {
        return std::chrono::duration_cast<std::chrono::milliseconds>(d)
            .count();
      };
      long long outMs = -1, inMs = -1;
      for (int attempt = 0; attempt < 3; ++attempt) {
        const auto started = std::chrono::steady_clock::now();
        auto out = invoke({{"code", "return new Uint8Array(5*1024*1024);"},
                           {"limits", {{"maxOutputSize", 10 * 1024 * 1024}}}});
        const auto mid = std::chrono::steady_clock::now();
        auto in = invoke({{"code", "return buf.length;"},
                          {"globals",
                           {{"buf", {{"__nodetool_sandbox_bytes__", zeros64}}}}}});
        const auto ended = std::chrono::steady_clock::now();
        if (out.at("success") != true ||
            in.at("result") != (5u << 20u) / 3 * 3 + 3)
          throw std::runtime_error("5 MB bridge result differs: " +
                                   in.dump().substr(0, 200));
        const auto o = ms(mid - started), i = ms(ended - mid);
        outMs = outMs < 0 ? o : std::min(outMs, static_cast<long long>(o));
        inMs = inMs < 0 ? i : std::min(inMs, static_cast<long long>(i));
      }
      std::cout << "bridge 5MB out " << outMs << " ms, in " << inMs
                << " ms (fastest of 3)\n";
      const long long budget = 100 * gr::test::timeBudgetScale();
      if (outMs >= budget || inMs >= budget)
        throw std::runtime_error("5 MB bridge crossing took >= " +
                                 std::to_string(budget) + " ms");

      // Direct zero-JSON / zero-base64 crossing via start(object) + stepValue + resumeValue.
      std::vector<uint8_t> fiveMb(5u << 20u);
      for (size_t i = 0; i < fiveMb.size(); ++i)
        fiveMb[i] = uint8_t(i & 0xffu);
      auto directOutMs = -1LL, directInMs = -1LL;
      for (int attempt = 0; attempt < 3; ++attempt) {
        auto outOpts = engine->object();
        engine->set(outOpts, "code", engine->string("const b = new Uint8Array(5*1024*1024); b[0]=42; b[b.length-1]=99; return b;"));
        auto outLimits = engine->object();
        engine->set(outLimits, "maxOutputSize", engine->number(10 * 1024 * 1024));
        engine->set(outOpts, "limits", outLimits);
        const auto t0 = std::chrono::steady_clock::now();
        auto idOut = engine->call(engine->get(sandbox, "start"), sandbox, {outOpts});
        auto stepOut = engine->call(engine->get(sandbox, "stepValue"), sandbox, {idOut});
        engine->call(engine->get(sandbox, "close"), sandbox, {idOut});
        const auto t1 = std::chrono::steady_clock::now();
        auto resOut = engine->get(stepOut, "result");
        auto bytesOut = engine->get(resOut, "result");
        if (!engine->toBoolean(engine->get(resOut, "success")) ||
            !engine->isUint8OrBuffer(bytesOut) ||
            engine->byteLength(bytesOut) != (5u << 20u))
          throw std::runtime_error("Direct 5 MB out result is not a 5 MB Uint8Array");
        auto spanOut = engine->viewBytes(bytesOut);
        if (spanOut.front() != 42 || spanOut.back() != 99)
          throw std::runtime_error("Direct 5 MB out bytes corrupted");

        auto inOpts = engine->object();
        auto inGlobals = engine->object();
        engine->set(inGlobals, "buf", engine->bytes(fiveMb.data(), fiveMb.size()));
        engine->set(inOpts, "code", engine->string("return buf instanceof Uint8Array && buf.length === 5*1024*1024 && buf[7] === 7 && buf[buf.length-1] === 255;"));
        engine->set(inOpts, "globals", inGlobals);
        const auto t2 = std::chrono::steady_clock::now();
        auto idIn = engine->call(engine->get(sandbox, "start"), sandbox, {inOpts});
        auto stepIn = engine->call(engine->get(sandbox, "stepValue"), sandbox, {idIn});
        engine->call(engine->get(sandbox, "close"), sandbox, {idIn});
        const auto t3 = std::chrono::steady_clock::now();
        auto resIn = engine->get(stepIn, "result");
        if (!engine->toBoolean(engine->get(resIn, "success")) ||
            !engine->toBoolean(engine->get(resIn, "result")))
          throw std::runtime_error("Direct 5 MB in check failed");
        const auto o = ms(t1 - t0), i = ms(t3 - t2);
        directOutMs = directOutMs < 0 ? o : std::min(directOutMs, static_cast<long long>(o));
        directInMs = directInMs < 0 ? i : std::min(directInMs, static_cast<long long>(i));
      }
      std::cout << "direct bridge 5MB out " << directOutMs << " ms, in " << directInMs
                << " ms (fastest of 3)\n";
      if (directOutMs >= budget || directInMs >= budget)
        throw std::runtime_error("Direct 5 MB bridge crossing took >= " +
                                 std::to_string(budget) + " ms");

      // Native C++ TextEncoder / TextDecoder WHATWG contract checks.
      {
        auto te = invoke({{"code", R"JS(
          const enc = new TextEncoder();
          const a = Array.from(enc.encode("a\ud800😀")).join(",");
          const dst = new Uint8Array(5);
          const into = enc.encodeInto("a😀b", dst);
          const b = new TextDecoder().decode(new Uint8Array([0xe2, 0x28, 0xa1]));
          const c = new TextDecoder().decode(new Uint8Array([0xef, 0xbb, 0xbf, 65]));
          const d = new TextDecoder("utf-8", { ignoreBOM: true }).decode(new Uint8Array([0xef, 0xbb, 0xbf, 65]));
          const e = new TextDecoder().decode(new Uint8Array([0, 65, 66, 0]).subarray(1, 3));
          const dec = new TextDecoder();
          const f = dec.decode(new Uint8Array([0xf0, 0x9f]), { stream: true }) +
                    dec.decode(new Uint8Array([0x98, 0x80]));
          let fatalErr = "";
          try { new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array([255])); }
          catch (err) { fatalErr = err.name; }
          let badLabel = "";
          try { new TextDecoder("no-such-encoding"); }
          catch (err) { badLabel = err.name; }
          const win = new TextDecoder("windows-1252").decode(new Uint8Array([0x80, 0x41]));
          const u16 = new TextDecoder("utf-16le").decode(new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]));
          return {
            encoding: enc.encoding,
            a,
            into,
            dst: Array.from(dst),
            b, c, d, e, f,
            fatalErr,
            badLabel,
            win,
            u16
          };
        )JS"}});
        if (te.at("success") != true)
          throw std::runtime_error("Native TextEncoder/TextDecoder failed: " + te.dump());
        const auto& r = te.at("result");
        if (r.at("encoding") != "utf-8" ||
            r.at("a") != "97,239,191,189,240,159,152,128" ||
            r.at("into").at("read") != 3 || r.at("into").at("written") != 5 ||
            r.at("b") != "\xEF\xBF\xBD(\xEF\xBF\xBD" ||
            r.at("c") != "A" ||
            r.at("d") != "\xEF\xBB\xBF" "A" ||
            r.at("e") != "AB" ||
            r.at("f") != "\xF0\x9F\x98\x80" ||
            r.at("fatalErr") != "TypeError" ||
            r.at("badLabel") != "RangeError" ||
            r.at("win") != "\xE2\x82\xAC" "A" ||
            r.at("u16") != "Hi") {
          throw std::runtime_error("Native TextEncoder/TextDecoder mismatch: " + r.dump());
        }
      }

      // Native C++ URL, URLSearchParams, structuredClone, base64/hex, parallelMap, createCanvas, hardening.
      {
        auto nb = invoke({{"code", R"JS(
          // URL & URLSearchParams (matching url-cases.mjs)
          const u1 = new URL("../clip a.png", "file:///workspace/assets/index.json").href;
          const u2 = new URL("https://münich.example/😀?x=hello world").href;
          const u3 = new URL("https://user:pass@[::1]:443/a/../b#x").href;
          const sp1 = new URLSearchParams("x=%FF&y=%E2%82&z=a+b").toString();
          const sp2 = new URLSearchParams("x=%FF&y=%E2%82&z=a+b").get("x");
          const u4 = new URL("https://example.org/?a=1&a=2");
          u4.searchParams.set("a", "😀");
          u4.searchParams.append("b", "a b");
          const canParseOk = URL.canParse("../a", "https://example.org/b");
          const parsed443 = URL.parse("https://example.org:443").href;
          const parsedBad = URL.parse("http://[");
          let urlErr = "";
          try { new URL("http://["); } catch (e) { urlErr = e.name; }

          // structuredClone (cycles, Date, RegExp, Map/Set, shared TypedArray buffer, transfer, DataCloneError)
          const cyc = { n: 1 }; cyc.self = cyc;
          const cycClone = structuredClone(cyc);
          const u8 = new Uint8Array([1, 2, 3, 4]);
          const viewClone = structuredClone({ a: u8, b: u8.subarray(1, 3) });
          const ab = new ArrayBuffer(8);
          const abClone = structuredClone(ab, { transfer: [ab] });
          const errClone = structuredClone(new RangeError("r", { cause: "c" }));
          const protoClone = structuredClone(JSON.parse('{"__proto__":{"x":1}}'));
          let cloneErrName = "";
          try { structuredClone(() => 1); } catch (e) { cloneErrName = e.name; }

          // Base64 / Hex
          const b64 = toBase64(new Uint8Array([137, 80, 78, 71]));
          const b64Back = Array.from(fromBase64(b64)).join(",");
          const hex = toHex(new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
          const hexBack = Array.from(fromHex(hex)).join(",");
          let hugeErr = "";
          try { toBase64({ length: 16 * 1024 * 1024 + 1 }); } catch (e) { hugeErr = e.name; }

          // parallelMap
          const mapped = await parallelMap([1, 2, 3, 4], async (v, i) => v * 10 + i, 2);

          // createCanvas recorder
          const surface = createCanvas(10, 20);
          const ctx2d = surface.getContext("2d");
          const grad = ctx2d.createLinearGradient(0, 0, 10, 20);
          grad.addColorStop(0, "#000").addColorStop(1, "#fff");
          ctx2d.fillStyle = grad;
          ctx2d.fillRect(0, 0, 10, 20);
          const spec = surface.toSpec();

          return {
            u1, u2, u3, sp1, sp2,
            u4Href: u4.href,
            canParseOk, parsed443, parsedBad, urlErr,
            cycOk: cycClone !== cyc && cycClone.self === cycClone,
            viewOk: viewClone.a !== u8 && viewClone.a.buffer === viewClone.b.buffer && viewClone.b.byteOffset === 1,
            transferOk: ab.byteLength === 0 && abClone.byteLength === 8,
            errOk: errClone instanceof RangeError && errClone.message === "r" && errClone.cause === "c",
            protoOk: Object.hasOwn(protoClone, "__proto__") && Object.getPrototypeOf(protoClone) === Object.prototype,
            cloneErrName,
            b64, b64Back, hex, hexBack, hugeErr,
            mapped,
            canvasOk: spec.width === 10 && spec.height === 20 && spec.ops.length === 2 && spec.gradients.g0.stops.length === 2,
            hardened: typeof eval === "undefined" && typeof Function === "undefined"
          };
        )JS"}});
        if (nb.at("success") != true)
          throw std::runtime_error("Native sandbox builtins test failed: " + nb.dump());
        const auto& r = nb.at("result");
        if (r.at("hugeErr") != "RangeError" ||
            r.at("u1") != "file:///workspace/clip%20a.png" ||
            r.at("u2") != "https://xn--mnich-kva.example/%F0%9F%98%80?x=hello%20world" ||
            r.at("u3") != "https://user:pass@[::1]/b#x" ||
            r.at("sp1") != "x=%EF%BF%BD&y=%EF%BF%BD&z=a+b" ||
            r.at("sp2") != "\xEF\xBF\xBD" ||
            r.at("u4Href") != "https://example.org/?a=%F0%9F%98%80&b=a+b" ||
            r.at("canParseOk") != true ||
            r.at("parsed443") != "https://example.org/" ||
            !r.at("parsedBad").is_null() ||
            r.at("urlErr") != "TypeError" ||
            r.at("cycOk") != true ||
            r.at("viewOk") != true ||
            r.at("transferOk") != true ||
            r.at("errOk") != true ||
            r.at("protoOk") != true ||
            r.at("cloneErrName") != "DataCloneError" ||
            r.at("b64") != "iVBORw==" ||
            r.at("b64Back") != "137,80,78,71" ||
            r.at("hex") != "deadbeef" ||
            r.at("hexBack") != "222,173,190,239" ||
            r.at("mapped") != Json::array({10, 21, 32, 43}) ||
            r.at("canvasOk") != true ||
            r.at("hardened") != true) {
          throw std::runtime_error("Native sandbox builtins mismatch: " + r.dump());
        }
      }

      // Direct resumeValue + output() + state + __proto__ safety + cycle rejection.
      {
        auto opts = engine->object();
        auto globals = engine->object();
        auto stateObj = engine->object();
        engine->set(globals, "state", stateObj);
        engine->set(opts, "globals", globals);
        engine->set(opts, "code", engine->string(
            "const reply = await sleep(1);"
            "await output('bin', reply);"
            "state.saved = reply;"
            "return { ok: reply instanceof Uint8Array && reply[0] === 9 && reply[3] === 12, ['__proto__']: { polluted: true } };"));
        auto id = engine->call(engine->get(sandbox, "start"), sandbox, {opts});
        auto ev1 = engine->call(engine->get(sandbox, "stepValue"), sandbox, {id});
        auto event1 = engine->get(ev1, "event");
        if (engine->toString(engine->get(event1, "operation")) != "sleep")
          throw std::runtime_error("Expected sleep event in direct resumeValue test");
        const uint8_t payload[4] = {9, 10, 11, 12};
        engine->call(engine->get(sandbox, "resumeValue"), sandbox,
                     {id, engine->get(event1, "token"), engine->bytes(payload, 4), engine->boolean(false)});
        auto ev2 = engine->call(engine->get(sandbox, "stepValue"), sandbox, {id});
        auto event2 = engine->get(ev2, "event");
        if (engine->toString(engine->get(event2, "operation")) != "output")
          throw std::runtime_error("Expected output event in direct resumeValue test");
        engine->call(engine->get(sandbox, "resumeValue"), sandbox,
                     {id, engine->get(event2, "token"), engine->null(), engine->boolean(false)});
        auto done = engine->call(engine->get(sandbox, "stepValue"), sandbox, {id});
        engine->call(engine->get(sandbox, "close"), sandbox, {id});
        auto res = engine->get(done, "result");
        if (!engine->toBoolean(engine->get(res, "success")))
          throw std::runtime_error("Direct resumeValue run failed");
        auto retVal = engine->get(res, "result");
        if (!engine->toBoolean(engine->get(retVal, "ok")))
          throw std::runtime_error("Direct resumeValue Uint8Array mismatch inside sandbox");
        auto outBin = engine->get(engine->get(res, "outputs"), "bin");
        auto stateBin = engine->get(engine->get(res, "state"), "saved");
        if (!engine->isUint8OrBuffer(outBin) || engine->byteLength(outBin) != 4 ||
            engine->viewBytes(outBin)[0] != 9 || !engine->isUint8OrBuffer(stateBin) ||
            engine->byteLength(stateBin) != 4)
          throw std::runtime_error("Direct output/state Uint8Array mismatch");
        auto protoCheck = engine->evaluateScript("({}).polluted === undefined", "proto-check.js");
        if (!engine->toBoolean(protoCheck))
          throw std::runtime_error("Sandbox __proto__ key polluted outer Object.prototype");

        // Circular result fails cleanly instead of recursing forever.
        auto cycOpts = engine->object();
        engine->set(cycOpts, "code", engine->string("const a = {}; a.self = a; return a;"));
        auto cycId = engine->call(engine->get(sandbox, "start"), sandbox, {cycOpts});
        auto cycDone = engine->call(engine->get(sandbox, "stepValue"), sandbox, {cycId});
        engine->call(engine->get(sandbox, "close"), sandbox, {cycId});
        auto cycRes = engine->get(cycDone, "result");
        if (engine->toBoolean(engine->get(cycRes, "success")) ||
            engine->toString(engine->get(cycRes, "error")).find("circular") == std::string::npos)
          throw std::runtime_error("Circular result was not rejected cleanly");

        // O3/O4/O5: Native crypto.digest/hmac, direct transcode (Date/media-ref/atomCache),
        // and zero-copy ArrayBuffer transfer detaching outer adoptBytes buffer.
#if defined(__APPLE__)
        for (const bool bridgeCrypto : {false, true}) {
#else
        for (const bool bridgeCrypto : {true}) {
#endif
          struct VecBytes final : gr::js::AdoptedBytes {
            explicit VecBytes(std::vector<uint8_t> d) : data_(std::move(d)) {}
            uint8_t* data() override { return data_.data(); }
            size_t size() const override { return data_.size(); }
            uint8_t* resize(size_t n) noexcept override {
              try { data_.resize(n); return data_.data(); } catch (...) { return nullptr; }
            }
            std::vector<uint8_t> data_;
          };

          auto opts2 = engine->object();
          auto globals2 = engine->object();
          auto mediaRef = engine->object();
          const uint8_t imgBytes[4] = {0x89, 0x50, 0x4E, 0x47};
          engine->set(mediaRef, "type", engine->string("image"));
          engine->set(mediaRef, "data", engine->bytes(imgBytes, 4));
          engine->set(globals2, "img", mediaRef);
          engine->set(globals2, "when", engine->evaluateScript("new Date('2025-01-02T03:04:05.000Z')", "d.js"));
          engine->set(opts2, "globals", globals2);
          const std::string cryptoSetup =
              bridgeCrypto ? "delete crypto.digest; delete crypto.hmac;" : "";
          engine->set(
              opts2, "code",
              engine->string(
                  cryptoSetup +
                  "const d = toHex(await crypto.digest('SHA-256', 'abc'));"
                  "const h = toHex(await crypto.hmac('SHA-256', 'key', 'The "
                  "quick brown fox jumps over the lazy dog'));"
                  "const transferred = await sleep(1);"
                  "const rows = [{a:1,b:'x'},{a:2,b:'y'},{a:3,b:'z'}];"
                  "return { d, h, imgData: img.data, when, len: "
                  "transferred.byteLength, first: transferred[0], last: "
                  "transferred[1023], rows };"));
          auto id2 = engine->call(engine->get(sandbox, "start"), sandbox, {opts2});
          auto step1 = engine->call(engine->get(sandbox, "stepValue"), sandbox, {id2});
          auto ev = engine->get(step1, "event");
          // On macOS, crypto.digest and crypto.hmac settle natively without hitting the bridge,
          // so the very first bridge event is `sleep`.
#if defined(__APPLE__)
          if (!bridgeCrypto &&
              engine->toString(engine->get(ev, "operation")) != "sleep")
            throw std::runtime_error("Expected native crypto.digest/hmac to bypass async bridge");
#endif
          if (bridgeCrypto) {
            for (const auto &[method, hex] :
                 {std::pair{"digest", "ba7816bf8f01cfea414140de5dae2223b00361a3"
                                      "96177a9cb410ff61f20015ad"},
                  std::pair{"hmac", "f7bc83f430538424b13298e6aa6fb143ef4d59a149"
                                    "46175997479dbc2d1a3cd8"}}) {
              auto args = engine->get(ev, "args");
              if (engine->toString(engine->get(ev, "operation")) != "helper" ||
                  engine->toString(engine->getIndex(args, 0)) != "crypto" ||
                  engine->toString(engine->getIndex(args, 1)) != method) {
                throw std::runtime_error("Expected crypto bridge method: " +
                                         std::string(method));
              }
              std::vector<uint8_t> digest;
              for (size_t i = 0; i < 64; i += 2) {
                digest.push_back(static_cast<uint8_t>(
                    std::stoul(std::string(hex + i, 2), nullptr, 16)));
              }
              engine->call(engine->get(sandbox, "resumeValue"), sandbox,
                           {id2, engine->get(ev, "token"),
                            engine->bytes(digest.data(), digest.size()),
                            engine->boolean(false)});
              step1 = engine->call(engine->get(sandbox, "stepValue"), sandbox,
                                   {id2});
              ev = engine->get(step1, "event");
            }
            if (engine->toString(engine->get(ev, "operation")) != "sleep") {
              throw std::runtime_error(
                  "Expected sleep after crypto bridge operations");
            }
          }
          std::vector<uint8_t> bufData(1024, 0x5A);
          bufData[0] = 0x11;
          bufData[1023] = 0xEE;
          auto outerBuf = engine->adoptBytes(std::make_unique<VecBytes>(std::move(bufData)));
          engine->call(engine->get(sandbox, "resumeValue"), sandbox,
                       {id2, engine->get(ev, "token"), outerBuf, engine->boolean(false), engine->boolean(true)});
          if (!engine->isDetached(outerBuf))
            throw std::runtime_error("Zero-copy resumeValue(transfer=true) did not detach outer adoptBytes buffer");
          auto done2 = engine->call(engine->get(sandbox, "stepValue"), sandbox, {id2});
          engine->call(engine->get(sandbox, "close"), sandbox, {id2});
          auto res2 = engine->get(done2, "result");
          if (!engine->toBoolean(engine->get(res2, "success")))
            throw std::runtime_error("O3/O4/O5 sandbox test failed: " +
                                     engine->toString(engine->get(res2, "error")));
          auto val2 = engine->get(res2, "result");
          if (engine->toString(engine->get(val2, "d")) !=
                  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" ||
              engine->toString(engine->get(val2, "h")) !=
                  "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8" ||
              engine->toString(engine->get(val2, "imgData")) != "iVBORw==" ||
              engine->toString(engine->get(val2, "when")) != "2025-01-02T03:04:05.000Z" ||
              engine->toNumber(engine->get(val2, "len")) != 1024 ||
              engine->toNumber(engine->get(val2, "first")) != 0x11 ||
              engine->toNumber(engine->get(val2, "last")) != 0xEE ||
              engine->arrayLength(engine->get(val2, "rows")) != 3) {
            throw std::runtime_error("O3/O4/O5 sandbox result mismatch");
          }
          std::cout << "PASS L1.cryptoTransfer."
                    << (bridgeCrypto ? "bridge" : "native") << '\n';
        }
      }
    }
    {
      // Sandbox JSON input is limited to 256 levels of array/object nesting:
      // bridge payloads, resume results, the globals option and the result.
      const auto nested = [](size_t depth) {
        return std::string(depth, '[') + "0" + std::string(depth, ']');
      };
      const auto expectRejected = [&](const char *what, auto &&call) {
        try {
          call();
        } catch (const gr::js::JsError &error) {
          if (std::string(error.what()).find("nesting depth limit exceeded") ==
              std::string::npos)
            throw std::runtime_error(std::string(what) +
                                     " failed with another error: " +
                                     error.what());
          return;
        }
        throw std::runtime_error(std::string(what) +
                                 " accepted a value nested past the limit");
      };
      const auto start = [&](const std::string &options) {
        return engine->call(engine->get(sandbox, "start"), sandbox,
                            {engine->string(options)});
      };
      const auto step = [&](const gr::js::Value &id) {
        return Json::parse(engine->toString(
            engine->call(engine->get(sandbox, "step"), sandbox, {id})));
      };
      const auto close = [&](const gr::js::Value &id) {
        engine->call(engine->get(sandbox, "close"), sandbox, {id});
      };
      // Runs `code`, answering each bridge call with `answer`.
      const auto drive = [&](const std::string &code,
                             const std::string &answer) {
        auto id = start(Json{{"code", code}}.dump());
        for (int guard = 0; guard < 100; ++guard) {
          auto out = step(id);
          if (out.at("done").get<bool>()) {
            close(id);
            return out.at("result");
          }
          if (out.contains("event"))
            engine->call(engine->get(sandbox, "resume"), sandbox,
                         {id, engine->number(out.at("event").at("token")),
                          engine->string(answer), engine->boolean(false)});
        }
        close(id);
        throw std::runtime_error("Sandbox depth fixture did not settle");
      };
      const std::string build =
          "const nest=n=>{let v=0;for(let i=0;i<n;i++)v=[v];return v;};"
          "const depth=v=>{let d=0;while(Array.isArray(v)){v=v[0];++d;}return "
          "d;};";
      if (drive(build + "return typeof __nativeBridge + ':' + typeof __sync;",
                "null")
              .at("result") != "undefined:undefined")
        throw std::runtime_error("Native bridge functions stayed global");
      // output(name, value) sends [name, value], one level above the value.
      auto atLimit =
          drive(build + "await output('v', nest(255)); return 'sent';", "null");
      if (atLimit.at("result") != "sent")
        throw std::runtime_error("Bridge payload at the limit was rejected: " +
                                 atLimit.dump().substr(0, 200));
      // Bridge errors are InternalErrors, which end the run like the size limit.
      auto overLimit =
          drive(build + "await output('v', nest(256)); return 'sent';", "null");
      if (overLimit.at("success") != false ||
          overLimit.at("error").get<std::string>().find(
              "nesting depth limit exceeded") == std::string::npos)
        throw std::runtime_error("Bridge payload past the limit was accepted: " +
                                 overLimit.dump().substr(0, 200));
      auto resumed = drive(build + "return depth(await sleep(1));", nested(256));
      if (resumed.at("result") != 256)
        throw std::runtime_error("Resume result at the limit was rejected: " +
                                 resumed.dump().substr(0, 200));
      for (const size_t depth : {size_t(257), size_t(1000000)}) {
        auto id = start(Json{{"code", "return await sleep(1);"}}.dump());
        auto out = step(id);
        expectRejected("Resume result", [&] {
          engine->call(engine->get(sandbox, "resume"), sandbox,
                       {id, engine->number(out.at("event").at("token")),
                        engine->string(nested(depth)), engine->boolean(false)});
        });
        close(id);
      }
      // The globals object itself counts as one level.
      const auto withGlobal = [&](size_t depth) {
        return "{\"code\":\"return depth(g);\",\"bootstrap\":" +
               Json(build).dump() + ",\"globals\":{\"g\":" + nested(depth) +
               "}}";
      };
      {
        auto id = start(withGlobal(255));
        auto out = step(id);
        close(id);
        if (out.at("result").at("result") != 255)
          throw std::runtime_error("Globals at the limit were rejected: " +
                                   out.dump().substr(0, 200));
      }
      for (const size_t depth : {size_t(256), size_t(1000000)})
        expectRejected("Globals option", [&] { start(withGlobal(depth)); });
      if (drive(build + "return nest(256);", "null").at("success") != true)
        throw std::runtime_error("Result at the limit was rejected");
      auto deepResult = drive(build + "return nest(257);", "null");
      if (deepResult.at("success") != false ||
          deepResult.at("error").get<std::string>().find(
              "nesting depth limit exceeded") == std::string::npos)
        throw std::runtime_error("Result past the limit was accepted: " +
                                 deepResult.dump().substr(0, 200));
    }
    for (const char *bad : {"NaN", "-1", "1e20", "1.5", "Infinity"}) {
      for (const char *fn : {"step", "stepValue", "close"}) {
        try {
          engine->call(engine->get(sandbox, fn), sandbox,
                       {engine->evaluateScript(bad, "bad-id.js")});
          throw std::logic_error(std::string("Sandbox ") + fn +
                                 " accepted id " + bad);
        } catch (const gr::js::JsError &error) {
          if (std::string(error.what()).find("RangeError") ==
              std::string::npos)
            throw std::runtime_error(std::string("Sandbox ") + fn + " id " +
                                     bad + " was not a RangeError: " +
                                     error.what());
        }
      }
    }
    std::cout << "context grants, real nodes, sandbox isolation and resource "
                 "limits passed\n";
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
