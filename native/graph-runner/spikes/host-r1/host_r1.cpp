// The spike's host: one engine and one guest on this thread, as a private
// GraphRunner worker would hold them, with calls in place of jobs.
//
//   host-r1 compile <bundle.js> <bundle.bin>
//   host-r1 start <bundle> <fixture.json> [--native]
//   host-r1 run <bundle> <fixture.json> <plan.json> [--native]
//
// --native adds the host operations listed in README.md (SHA-256 and UTF-8).
// Every mode prints one JSON document. Thread affinity: main thread only.
#include "host/capabilities.h"
#include "js/engine.h"
#include "js/quickjs_interop.h"
#include "kernel/guest.h"
#include "kernel/task.h"

#include <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <mach/mach.h>
#include <malloc/malloc.h>
#include <pthread.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <sys/time.h>
#include <unistd.h>

#include <chrono>
#include <csignal>
#include <cstdlib>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <stdexcept>
#include <string>
#include <vector>

namespace js = gr::js;
using Clock = std::chrono::steady_clock;

static double ms(Clock::time_point from) { return std::chrono::duration<double, std::milli>(Clock::now() - from).count(); }

static std::string readAll(const std::string& path) {
  std::ifstream file(path, std::ios::binary);
  if (!file) throw std::runtime_error("cannot read " + path);
  return {std::istreambuf_iterator<char>(file), {}};
}

struct Memory {
  uint64_t resident;
  uint64_t footprint;
};
static Memory memory() {
  task_vm_info_data_t info{};
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  if (task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&info), &count) != KERN_SUCCESS) throw std::runtime_error("task_info");
  return {info.resident_size, info.phys_footprint};
}

// The QuickJS heap after a forced GC, with every JSMemoryUsage field, and
// the live malloc heap.
static nlohmann::json heapBreakdown(js::Engine& e, bool gc = true) {
  JSRuntime* rt = JS_GetRuntime(js::quickJsContext(e));
  if (gc) JS_RunGC(rt);
  JSMemoryUsage u{};
  JS_ComputeMemoryUsage(rt, &u);
  malloc_statistics_t m{};
  malloc_zone_statistics(nullptr, &m);
  return {{"malloc", u.malloc_size}, {"used", u.memory_used_size}, {"atoms", u.atom_count}, {"atomBytes", u.atom_size},
          {"strings", u.str_count}, {"stringBytes", u.str_size}, {"objects", u.obj_count}, {"objectBytes", u.obj_size},
          {"properties", u.prop_count}, {"propertyBytes", u.prop_size}, {"shapes", u.shape_count}, {"shapeBytes", u.shape_size},
          {"arrays", u.array_count}, {"fastArrays", u.fast_array_count}, {"fastArrayElements", u.fast_array_elements},
          {"functions", u.js_func_count}, {"functionBytes", u.js_func_size}, {"bytecodeBytes", u.js_func_code_size},
          {"cFunctions", u.c_func_count}, {"binaryObjects", u.binary_object_count}, {"binaryObjectBytes", u.binary_object_size},
          {"mallocInUse", m.size_in_use}};
}

static std::string errnoName() {
  switch (errno) {
    case ENOENT: return "ENOENT";
    case EEXIST: return "EEXIST";
    case EACCES: return "EACCES";
    case EINVAL: return "EINVAL";
    case ESRCH: return "ESRCH";
    default: return "EIO";
  }
}
static void require(bool ok) {
  if (!ok) throw js::JsError(errnoName());
}

static std::string hex(const uint8_t* digest, size_t size) {
  static const char* digits = "0123456789abcdef";
  std::string out;
  for (size_t i = 0; i < size; ++i) {
    out += digits[digest[i] >> 4];
    out += digits[digest[i] & 15];
  }
  return out;
}

static void installSpike(js::Engine& e, bool native) {
  using Args = const std::vector<js::Value>&;
  js::Value spike = e.object();
  const auto add = [&](const char* name, js::HostFunction fn) { e.set(spike, name, e.function(name, 2, std::move(fn))); };
  add("pid", [](js::Engine& e, Args) { return e.number(getpid()); });
  add("alive", [](js::Engine& e, Args a) {
    require(::kill(static_cast<pid_t>(e.toNumber(a.at(0))), 0) == 0);
    return e.boolean(true);
  });
  add("hostname", [](js::Engine& e, Args) {
    char name[256] = {};
    gethostname(name, sizeof name - 1);
    return e.string(name);
  });
  add("uptime", [](js::Engine& e, Args) {
    timeval boot{};
    size_t size = sizeof boot;
    sysctlbyname("kern.boottime", &boot, &size, nullptr, 0);
    timeval now{};
    gettimeofday(&now, nullptr);
    return e.number(double(now.tv_sec - boot.tv_sec));
  });
  add("isDirectory", [](js::Engine& e, Args a) {
    struct stat info {};
    return e.boolean(::stat(e.toString(a.at(0)).c_str(), &info) == 0 && S_ISDIR(info.st_mode));
  });
  add("openExclusive", [](js::Engine& e, Args a) {
    const int fd = ::open(e.toString(a.at(0)).c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
    require(fd >= 0);
    return e.number(fd);
  });
  add("write", [](js::Engine& e, Args a) {
    const std::string text = e.toString(a.at(1));
    require(::write(int(e.toNumber(a.at(0))), text.data(), text.size()) == ssize_t(text.size()));
    return e.undefined();
  });
  add("fsync", [](js::Engine& e, Args a) { require(::fsync(int(e.toNumber(a.at(0)))) == 0); return e.undefined(); });
  add("touch", [](js::Engine& e, Args a) { require(::futimes(int(e.toNumber(a.at(0))), nullptr) == 0); return e.undefined(); });
  add("close", [](js::Engine& e, Args a) { require(::close(int(e.toNumber(a.at(0)))) == 0); return e.undefined(); });
  add("link", [](js::Engine& e, Args a) {
    require(::link(e.toString(a.at(0)).c_str(), e.toString(a.at(1)).c_str()) == 0);
    return e.undefined();
  });
  add("readlink", [](js::Engine& e, Args a) {
    char target[4096];
    const ssize_t n = ::readlink(e.toString(a.at(0)).c_str(), target, sizeof target);
    require(n >= 0);
    return e.string(std::string_view(target, size_t(n)));
  });
  if (native) {
    add("sha256", [](js::Engine& e, Args a) {
      uint8_t digest[CC_SHA256_DIGEST_LENGTH];
      if (e.isString(a.at(0))) {
        const std::string text = e.toString(a[0]);
        CC_SHA256(text.data(), CC_LONG(text.size()), digest);
      } else {
        const auto bytes = e.viewBytes(a[0]);
        CC_SHA256(bytes.data(), CC_LONG(bytes.size()), digest);
      }
      return e.string(hex(digest, sizeof digest));
    });
    add("encode", [](js::Engine& e, Args a) {
      const std::string text = e.toString(a.at(0));
      return e.bytes(reinterpret_cast<const uint8_t*>(text.data()), text.size());
    });
    add("decode", [](js::Engine& e, Args a) {
      const auto bytes = e.viewBytes(a.at(0));
      return e.string(std::string_view(reinterpret_cast<const char*>(bytes.data()), bytes.size()));
    });
  }
  // The QuickJS heap after a forced GC: what a save holds live at one mark.
  add("liveHeap", [](js::Engine& e, Args) {
    JSRuntime* rt = JS_GetRuntime(js::quickJsContext(e));
    JS_RunGC(rt);
    JSMemoryUsage u{};
    JS_ComputeMemoryUsage(rt, &u);
    return e.number(double(u.malloc_size));
  });
  e.set(e.global(), "__spike", spike);
  if (native) {
    // Before the bundle's banner, which installs the JavaScript codecs only
    // when there are none. UTF-8 without options, as the save path uses it.
    e.evaluateScript(
        "globalThis.TextEncoder = class { get encoding() { return 'utf-8'; } encode(s = '') { return __spike.encode(String(s)); } };"
        "globalThis.TextDecoder = class { get encoding() { return 'utf-8'; } decode(b) { return b === undefined ? '' : __spike.decode(ArrayBuffer.isView(b) ? b : new Uint8Array(b)); } };",
        "native-codecs.js");
  }
}

class Host {
public:
  Host(const std::string& bundlePath, const nlohmann::json& fixture, bool native) {
    gr::HostOptions options;
    options.workspaceDir = fixture.at("projectDir");
    const std::string database = fixture.at("database");
    options.sqliteDirectory = database.substr(0, database.rfind('/'));
    options.gpu.enabled = false;
    before = memory();
    const auto start = Clock::now();
    engine = js::createQuickJsEngine();
    // SPIKE_GC_THRESHOLD=<bytes> raises the QuickJS GC threshold (variant).
    if (const char* threshold = std::getenv("SPIKE_GC_THRESHOLD")) JS_SetGCThreshold(JS_GetRuntime(js::quickJsContext(*engine)), std::strtoull(threshold, nullptr, 10));
    installSpike(*engine, native);
    guest = std::make_unique<gr::Guest>(*engine, options);
    engineMs = ms(start);
    const auto read = Clock::now();
    const std::string bundle = readAll(bundlePath);
    readMs = ms(read);
    bundleBytes = bundle.size();
    const auto load = Clock::now();
    guest->load(std::vector<uint8_t>(bundle.begin(), bundle.end()), bundlePath);
    loadMs = ms(load);
    startMs = ms(start);
    collectedHeap = engine->heapBytes();
  }

  std::string call(const std::string& op, const std::string& text) {
    struct Settled {
      bool done = false;
      std::string value, error;
    } settled;
    gr::Loop& loop = gr::Loop::current();
    loop.setPump([this] { return engine->drainJobs() > 0; });
    js::then(
        *engine, engine->call(guest->api("call"), engine->undefined(), {engine->string(op), engine->string(text)}),
        [&](js::Engine& e, const js::Value& v) { settled.value = e.toString(v); settled.done = true; },
        [&](js::Engine& e, const js::Value& v) {
          settled.error = (e.isObject(v) ? e.toString(e.get(v, "message")) + "\n" + e.toString(e.get(v, "stack")) : e.toString(v));
          settled.done = true;
        });
    loop.run([&] { return settled.done; });
    loop.setPump(nullptr);
    // As GraphRunner once idle after a service call: a collection when the
    // heap grew past 1.25 times its collected size. The plan's next call
    // arrives after it, so the call's time leaves it out (gcMs).
    // SPIKE_NO_CALL_GC=1 leaves it out.
    lastGcMs = 0;
    if (!std::getenv("SPIKE_NO_CALL_GC") && engine->heapBytes() > collectedHeap + collectedHeap / 4) {
      const auto gc = Clock::now();
      engine->collectGarbage();
      collectedHeap = engine->heapBytes();
      lastGcMs = ms(gc);
    }
    if (!settled.done) throw std::runtime_error(op + " did not settle");
    if (!settled.error.empty()) throw std::runtime_error(op + ": " + settled.error);
    return std::move(settled.value);
  }

  std::unique_ptr<js::Engine> engine;
  std::unique_ptr<gr::Guest> guest;
  Memory before{};
  double engineMs = 0, readMs = 0, loadMs = 0, startMs = 0, lastGcMs = 0;
  size_t collectedHeap = 0;
  size_t bundleBytes = 0;
};

static int run(int argc, char** argv) {
  const std::string mode = argv[1];
  if (mode == "compile" && argc == 4) {
    auto engine = js::createQuickJsEngine();
    installSpike(*engine, false);
    gr::Guest guest(*engine);
    const auto bytes = guest.compile(readAll(argv[2]), argv[2]);
    std::ofstream(argv[3], std::ios::binary).write(reinterpret_cast<const char*>(bytes.data()), std::streamsize(bytes.size()));
    std::printf("{\"bytes\":%zu}\n", bytes.size());
    return 0;
  }
  const bool native = std::string(argv[argc - 1]) == "--native";
  const auto fixture = nlohmann::json::parse(readAll(argv[3]));
  nlohmann::json out;
  Host host(argv[2], fixture, native);
  const Memory loaded = memory();
  out["bundleBytes"] = host.bundleBytes;
  out["engineMs"] = host.engineMs;
  out["readMs"] = host.readMs;
  out["loadMs"] = host.loadMs;
  out["startMs"] = host.startMs;
  out["footprintBefore"] = host.before.footprint;
  out["residentBefore"] = host.before.resident;
  out["footprint"] = loaded.footprint;
  out["resident"] = loaded.resident;
  if (std::getenv("SPIKE_HEAP")) out["heapLoad"] = heapBreakdown(*host.engine);
  const auto open = Clock::now();
  out["open"] = nlohmann::json::parse(host.call("open", fixture.dump()));
  out["openMs"] = ms(open);
  // Live heap, and the footprint after the allocator returned its free pages.
  malloc_statistics_t heap{};
  malloc_zone_statistics(nullptr, &heap);
  out["heapInUse"] = heap.size_in_use;
  malloc_zone_pressure_relief(nullptr, 0);
  out["footprintRelieved"] = memory().footprint;
  out["footprintOpen"] = memory().footprint;
  if (std::getenv("SPIKE_HEAP")) out["heapOpen"] = heapBreakdown(*host.engine);
  if (mode == "run") {
    int calls = 0;
    // A plan step is {op, text | textFile, repeat?, keep?, after?}. "$id" in
    // the text is the timeline id and "$base" its current updated_at.
    const auto plan = nlohmann::json::parse(readAll(argv[4]));
    out["results"] = nlohmann::json::array();
    for (const auto& step : plan) {
      const std::string op = step.at("op");
      std::string text = step.contains("textFile") ? readAll(step["textFile"].get<std::string>()) : step.value("text", "");
      const int repeat = step.value("repeat", 1);
      for (int i = 0; i < repeat; ++i) {
        std::string sent = text;
        const auto fill = [&](const std::string& name, const std::string& value) {
          if (auto at = sent.find(name); at != std::string::npos) sent.replace(at, name.size(), value);
        };
        fill("$id", fixture.at("id").get<std::string>());
        if (sent.find("$base") != std::string::npos) fill("$base", host.call("updatedAt", fixture.at("id").get<std::string>()));
        fill("\"$seq\"", std::to_string(i + 1));
        char mutation[33];
        std::snprintf(mutation, sizeof mutation, "%08x%024d", unsigned(getpid()) ^ unsigned(time(nullptr)), ++calls);
        fill("$mutation", mutation);
        nlohmann::json result = {{"op", op}, {"label", step.value("label", op)}};
        const auto start = Clock::now();
        try {
          const std::string reply = host.call(op, sent);
          result["ms"] = ms(start) - host.lastGcMs;
          result["gcMs"] = host.lastGcMs;
          if (step.value("keepReply", false)) result["reply"] = nlohmann::json::parse(reply);
          else result["replyBytes"] = reply.size();
        } catch (const std::exception& error) {
          result["ms"] = ms(start);
          result["error"] = error.what();
        }
        if (step.value("spans", false)) result["reply"] = nlohmann::json::parse(host.call("spansOfLast", ""));
        result["footprint"] = memory().footprint;
        // "heap": true records the heap after a forced GC (heapBreakdown).
        // "heapRaw": true records it before the GC, then "heap" after it.
        if (step.value("heapRaw", false)) result["heapRaw"] = heapBreakdown(*host.engine, false);
        if (step.value("heap", false)) result["heap"] = heapBreakdown(*host.engine);
        out["results"].push_back(std::move(result));
      }
    }
  }
  // Memory after the plan: the QuickJS heap, the malloc heap and the footprint.
  JSMemoryUsage usage{};
  JS_ComputeMemoryUsage(JS_GetRuntime(js::quickJsContext(*host.engine)), &usage);
  malloc_statistics_t after{};
  malloc_zone_statistics(nullptr, &after);
  out["after"] = {{"jsMallocSize", usage.malloc_size}, {"jsMemoryUsed", usage.memory_used_size}, {"jsObjects", usage.obj_count},
                  {"mallocInUse", after.size_in_use}, {"footprint", memory().footprint}};
  std::printf("%s\n", out.dump().c_str());
  std::fflush(stdout);
  gr::Loop::current().clearTimers();
  // No teardown: the process ends here and the guest holds open statements.
  std::_Exit(0);
}

// JavaScript gets 24 MiB of stack, so the host runs on a 32 MiB thread, as
// the runner's worker does.
int main(int argc, char** argv) {
  if (argc < 4) return 2;
  struct Arguments {
    int argc;
    char** argv;
    int status;
  } arguments{argc, argv, 0};
  pthread_attr_t attributes;
  pthread_attr_init(&attributes);
  pthread_attr_setstacksize(&attributes, js::kWorkerStackBytes);
  pthread_t thread;
  pthread_create(&thread, &attributes, [](void* p) -> void* {
    auto& a = *static_cast<Arguments*>(p);
    try {
      a.status = run(a.argc, a.argv);
    } catch (const std::exception& error) {
      std::fprintf(stderr, "%s\n", error.what());
      a.status = 1;
    }
    return nullptr;
  }, &arguments);
  pthread_join(thread, nullptr);
  return arguments.status;
}
