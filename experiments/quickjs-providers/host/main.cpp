#include "fetch_client.h"
#include "qjs_util.h"
#include "web_abort.h"
#include "web_crypto.h"
#include "web_fetch.h"
#include "web_loopback_http.h"
#include "web_process.h"
#include "web_streams.h"
#include "web_text_encoding.h"
#include "web_url.h"

#include <nlohmann/json.hpp>
#include <quickjs.h>

#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <fstream>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#if defined(__APPLE__)
#include <malloc/malloc.h>
#elif defined(__linux__)
#include <malloc.h>
#endif

namespace exp_qjs {
namespace {

using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

double elapsedMs(Clock::time_point start) {
  return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

// Tracks QuickJS heap allocations to report exact peak guest memory.
// Thread affinity: QuickJS main thread only.
struct MemoryTracker {
  size_t currentBytes = 0;
  size_t peakBytes = 0;

  static size_t usableSize(const void* ptr) noexcept {
    if (!ptr) return 0;
#if defined(__APPLE__)
    return malloc_size(ptr);
#elif defined(__linux__)
    return malloc_usable_size(const_cast<void*>(ptr));
#else
    return 0;
#endif
  }

  void onAlloc(const void* ptr) noexcept {
    const size_t sz = usableSize(ptr);
    currentBytes += sz;
    if (currentBytes > peakBytes) peakBytes = currentBytes;
  }

  void onFree(const void* ptr) noexcept {
    const size_t sz = usableSize(ptr);
    currentBytes = (sz <= currentBytes) ? (currentBytes - sz) : 0;
  }

  static void* jsCalloc(void* opaque, size_t count, size_t size) {
    auto* self = static_cast<MemoryTracker*>(opaque);
    void* ptr = std::calloc(count, size);
    if (ptr) self->onAlloc(ptr);
    return ptr;
  }

  static void* jsMalloc(void* opaque, size_t size) {
    auto* self = static_cast<MemoryTracker*>(opaque);
    void* ptr = std::malloc(size);
    if (ptr) self->onAlloc(ptr);
    return ptr;
  }

  static void jsFree(void* opaque, void* ptr) {
    if (!ptr) return;
    auto* self = static_cast<MemoryTracker*>(opaque);
    self->onFree(ptr);
    std::free(ptr);
  }

  static void* jsRealloc(void* opaque, void* ptr, size_t size) {
    auto* self = static_cast<MemoryTracker*>(opaque);
    const size_t oldSz = usableSize(ptr);
    void* next = std::realloc(ptr, size);
    if (next || size == 0) {
      self->currentBytes = (oldSz <= self->currentBytes) ? (self->currentBytes - oldSz) : 0;
      if (next) self->onAlloc(next);
    }
    return next;
  }
};

std::string formatException(JSContext* ctx) {
  ScopedValue ex(ctx, JS_GetException(ctx));
  std::string msg = jsToString(ctx, ex.get());
  if (JS_IsError(ex.get())) {
    ScopedValue stack(ctx, JS_GetPropertyStr(ctx, ex.get(), "stack"));
    if (!JS_IsUndefined(stack.get()) && !JS_IsNull(stack.get())) {
      std::string st = jsToString(ctx, stack.get());
      if (!st.empty()) msg += "\n" + st;
    }
  }
  return msg;
}

struct TimerEntry {
  uint64_t id = 0;
  Clock::time_point due;
  std::chrono::milliseconds interval{0};
  bool repeating = false;
  ScopedValue jsCallback;
  std::vector<ScopedValue> jsArgs;
  std::function<void()> nativeCallback;
};

struct HostConfig {
  HostFetchConfig fetch;
  HostProcessConfig process;
};

// Owns the QuickJS-ng context, C++ Web API bindings, allowlisted subprocess
// host, loopback JSON server host, and event loop on the main thread.
//
// Thread affinity:
// - All JSContext / JSValue operations run exclusively on the main thread.
// - FetchClient, ProcessHost, and LoopbackHttpHost push events into queues
//   guarded by eventMutex_ and wake the main loop via eventCv_.
class HostApp final : public HostServices {
public:
  HostApp(HostConfig cfg, std::string argsJson)
      : startTime_(Clock::now()), argsJson_(std::move(argsJson)) {
    JSMallocFunctions mf{};
    mf.js_calloc = &MemoryTracker::jsCalloc;
    mf.js_malloc = &MemoryTracker::jsMalloc;
    mf.js_free = &MemoryTracker::jsFree;
    mf.js_realloc = &MemoryTracker::jsRealloc;
    mf.js_malloc_usable_size = &MemoryTracker::usableSize;

    rt_.reset(JS_NewRuntime2(&mf, &mem_));
    if (!rt_) throw std::runtime_error("JS_NewRuntime2 failed");
    JS_SetMaxStackSize(rt_.get(), 16u * 1024 * 1024);
    JS_SetMemoryLimit(rt_.get(), 512u * 1024 * 1024);

    ctx_.reset(JS_NewContext(rt_.get()));
    if (!ctx_) throw std::runtime_error("JS_NewContext failed");
    JS_SetContextOpaque(ctx_.get(), this);

    fetchClient_ = std::make_unique<FetchClient>(
        std::move(cfg.fetch),
        [this](FetchEvent ev) { pushFetchEvent(std::move(ev)); });
    fetchBridge_ = std::make_unique<FetchBridge>(*fetchClient_);

    processHost_ = std::make_unique<ProcessHost>(
        std::move(cfg.process),
        [this](ProcessEvent ev) { pushProcessEvent(std::move(ev)); });

    loopbackHttpHost_ = std::make_unique<LoopbackHttpHost>(
        [this](LoopbackHttpRequest req) { pushHttpRequest(std::move(req)); });
  }

  ~HostApp() override {
    if (loopbackHttpHost_) loopbackHttpHost_->shutdown();
    if (processHost_) processHost_->shutdown();
    if (fetchClient_) fetchClient_->shutdown();
    if (loopbackHttpHost_ && rt_) loopbackHttpHost_->clearAll(rt_.get());
    if (processHost_ && rt_) processHost_->clearAll(rt_.get());
    if (fetchBridge_ && rt_) fetchBridge_->clearAll(rt_.get());
    timers_.clear();
    ctx_.reset();
    rt_.reset();
  }

  uint64_t scheduleTimer(std::chrono::milliseconds delay, std::function<void()> fn) override {
    const uint64_t id = nextTimerId_++;
    TimerEntry entry;
    entry.id = id;
    entry.due = Clock::now() + delay;
    entry.nativeCallback = std::move(fn);
    timers_.emplace(id, std::move(entry));
    return id;
  }

  void cancelTimer(uint64_t timerId) override {
    timers_.erase(timerId);
  }

  void logLine(const std::string& line) override {
    std::cerr << line << "\n";
  }

  Json probeBareGlobals() {
    const char* probeSrc = R"JS(
      (() => {
        const names = [
          "URL", "URLSearchParams", "TextEncoder", "TextDecoder",
          "TextDecoderStream", "TextEncoderStream",
          "fetch", "Headers", "Request", "Response",
          "ReadableStream", "WritableStream", "TransformStream",
          "AbortController", "AbortSignal", "DOMException",
          "Event", "EventTarget", "Blob", "File", "FormData",
          "Buffer", "process", "crypto", "SubtleCrypto",
          "setTimeout", "clearTimeout", "setInterval", "clearInterval",
          "setImmediate", "queueMicrotask", "structuredClone",
          "performance", "console", "atob", "btoa", "WeakRef",
          "FinalizationRegistry", "Intl"
        ];
        const result = {};
        for (const n of names) {
          result[n] = typeof globalThis[n];
        }
        return JSON.stringify(result);
      })();
    )JS";
    ScopedValue val(ctx_.get(), JS_Eval(ctx_.get(), probeSrc, std::strlen(probeSrc),
                                        "<bare-probe>", JS_EVAL_TYPE_GLOBAL));
    if (JS_IsException(val.get())) {
      throw std::runtime_error("bare probe failed: " + formatException(ctx_.get()));
    }
    return Json::parse(jsToString(ctx_.get(), val.get()));
  }

  void installNativeWebApis() {
    JSContext* ctx = ctx_.get();

    // All Web APIs and Option B subprocess/crypto/loopback helpers in native C++.
    installTextEncoding(ctx);
    installUrl(ctx);
    installAbort(ctx);
    installStreams(ctx);
    installFormDataAndConsole(ctx);
    installCrypto(ctx);
    fetchBridge_->install(ctx);
    processHost_->install(ctx);
    loopbackHttpHost_->install(ctx);

    ScopedValue global(ctx, JS_GetGlobalObject(ctx));
    JS_SetPropertyStr(ctx, global.get(), "setTimeout",
                      JS_NewCFunction(ctx, &HostApp::jsSetTimeout, "setTimeout", 2));
    JS_SetPropertyStr(ctx, global.get(), "clearTimeout",
                      JS_NewCFunction(ctx, &HostApp::jsClearTimer, "clearTimeout", 1));
    JS_SetPropertyStr(ctx, global.get(), "setInterval",
                      JS_NewCFunction(ctx, &HostApp::jsSetInterval, "setInterval", 2));
    JS_SetPropertyStr(ctx, global.get(), "clearInterval",
                      JS_NewCFunction(ctx, &HostApp::jsClearTimer, "clearInterval", 1));

    ScopedValue expObj(ctx, JS_NewObject(ctx));
    JS_SetPropertyStr(ctx, expObj.get(), "argsJson",
                      JS_NewStringLen(ctx, argsJson_.data(), argsJson_.size()));
    JS_SetPropertyStr(ctx, expObj.get(), "nowMs",
                      JS_NewCFunction(ctx, &HostApp::jsNowMs, "nowMs", 0));
    JS_SetPropertyStr(ctx, expObj.get(), "memoryStats",
                      JS_NewCFunction(ctx, &HostApp::jsMemoryStats, "memoryStats", 0));
    JS_SetPropertyStr(ctx, expObj.get(), "report",
                      JS_NewCFunction(ctx, &HostApp::jsReport, "report", 1));
    JS_SetPropertyStr(ctx, global.get(), "__exp", expObj.release());
  }

  int runBundle(const std::string& bundlePath) {
    std::ifstream in(bundlePath, std::ios::binary);
    if (!in) {
      std::cerr << "Failed to open bundle: " << bundlePath << "\n";
      return 2;
    }
    std::ostringstream ss;
    ss << in.rdbuf();
    const std::string source = ss.str();

    JSContext* ctx = ctx_.get();

    // Disallow dynamic module loading from disk: bundle must be self-contained.
    JS_SetModuleLoaderFunc(
        rt_.get(), nullptr,
        [](JSContext* c, const char* moduleName, void*) -> JSModuleDef* {
          JS_ThrowReferenceError(c, "Host module loading is disabled: %s", moduleName);
          return nullptr;
        },
        nullptr);

    const auto evalStart = Clock::now();
    ScopedValue evalRes(
        ctx, JS_Eval(ctx, source.c_str(), source.size(), bundlePath.c_str(),
                     JS_EVAL_TYPE_MODULE));
    if (JS_IsException(evalRes.get())) {
      std::cerr << "Bundle evaluation error: " << formatException(ctx) << "\n";
      return 1;
    }

    {
      ScopedValue global(ctx, JS_GetGlobalObject(ctx));
      JS_SetPropertyStr(
          ctx, global.get(), "__expOnModuleResolve",
          JS_NewCFunction(
              ctx,
              [](JSContext* c, JSValueConst, int, JSValueConst*) -> JSValue {
                self(c)->moduleDone_ = true;
                return JS_UNDEFINED;
              },
              "__expOnModuleResolve", 0));
      JS_SetPropertyStr(
          ctx, global.get(), "__expOnModuleReject",
          JS_NewCFunction(
              ctx,
              [](JSContext* c, JSValueConst, int argc, JSValueConst* argv) -> JSValue {
                auto* app = self(c);
                app->moduleDone_ = true;
                app->moduleFailed_ = true;
                if (argc > 0) {
                  std::string msg = jsToString(c, argv[0]);
                  if (JS_IsError(argv[0])) {
                    ScopedValue st(c, JS_GetPropertyStr(c, argv[0], "stack"));
                    if (!JS_IsUndefined(st.get()) && !JS_IsNull(st.get())) {
                      msg += "\n" + jsToString(c, st.get());
                    }
                  }
                  app->moduleError_ = std::move(msg);
                } else {
                  app->moduleError_ = "Module rejected";
                }
                return JS_UNDEFINED;
              },
              "__expOnModuleReject", 1));

      ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, evalRes.get(), "then"));
      if (JS_IsFunction(ctx, thenFn.get())) {
        ScopedValue onOk(ctx, JS_GetPropertyStr(ctx, global.get(), "__expOnModuleResolve"));
        ScopedValue onErr(ctx, JS_GetPropertyStr(ctx, global.get(), "__expOnModuleReject"));
        JSValue argv[2] = {onOk.get(), onErr.get()};
        ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), evalRes.get(), 2, argv));
        if (JS_IsException(chained.get())) {
          moduleFailed_ = true;
          moduleDone_ = true;
          moduleError_ = formatException(ctx);
        }
      } else {
        moduleDone_ = true;
      }
    }

    drainJobs();
    loadDurationMs_ = elapsedMs(evalStart);

    while (!moduleDone_) {
      drainJobs();
      drainAsyncEvents();
      fireDueTimers();
      drainJobs();

      if (moduleDone_) break;

      std::optional<Clock::time_point> nextDue;
      for (const auto& [_, t] : timers_) {
        if (!nextDue || t.due < *nextDue) nextDue = t.due;
      }

      const bool hasAsyncWork =
          fetchBridge_->hasActiveTransfers() ||
          processHost_->hasActiveProcesses() ||
          loopbackHttpHost_->hasActiveServers();

      if (!hasAsyncWork && !nextDue) {
        std::cerr << "Deadlock: module evaluation promise did not settle and no async work remains.\n";
        return 1;
      }

      std::unique_lock<std::mutex> lock(eventMutex_);
      auto hasQueued = [this] {
        return !fetchQueue_.empty() || !processQueue_.empty() || !httpQueue_.empty();
      };
      if (hasQueued()) continue;
      if (nextDue) {
        eventCv_.wait_until(lock, *nextDue, hasQueued);
      } else {
        eventCv_.wait_for(lock, std::chrono::milliseconds(50), hasQueued);
      }
    }

    drainAsyncEvents();
    drainJobs();

    if (!moduleDone_ || moduleFailed_) {
      std::cerr << "Guest failed: " << moduleError_ << "\n";
      return 1;
    }

    JSMemoryUsage qjsStats{};
    JS_ComputeMemoryUsage(rt_.get(), &qjsStats);

    Json out = reportedJson_.empty() ? Json::object() : Json::parse(reportedJson_);
    out["_hostMetrics"] = {
        {"bundleLoadMs", loadDurationMs_},
        {"totalRunMs", elapsedMs(startTime_)},
        {"peakMallocBytes", mem_.peakBytes},
        {"currentMallocBytes", mem_.currentBytes},
        {"qjsMallocSize", qjsStats.malloc_size},
        {"qjsMemoryUsedSize", qjsStats.memory_used_size},
        {"qjsObjCount", qjsStats.obj_count},
    };
    std::cout << out.dump() << "\n";
    return 0;
  }

private:
  static HostApp* self(JSContext* ctx) {
    return static_cast<HostApp*>(JS_GetContextOpaque(ctx));
  }

  void pushFetchEvent(FetchEvent ev) {
    {
      std::lock_guard<std::mutex> lock(eventMutex_);
      fetchQueue_.push_back(std::move(ev));
    }
    eventCv_.notify_one();
  }

  void pushProcessEvent(ProcessEvent ev) {
    {
      std::lock_guard<std::mutex> lock(eventMutex_);
      processQueue_.push_back(std::move(ev));
    }
    eventCv_.notify_one();
  }

  void pushHttpRequest(LoopbackHttpRequest req) {
    {
      std::lock_guard<std::mutex> lock(eventMutex_);
      httpQueue_.push_back(std::move(req));
    }
    eventCv_.notify_one();
  }

  void drainJobs() {
    JSContext* jobCtx = nullptr;
    for (;;) {
      int rc = JS_ExecutePendingJob(rt_.get(), &jobCtx);
      if (rc == 0) break;
      if (rc < 0) {
        std::cerr << "Unhandled QuickJS job exception: " << formatException(jobCtx) << "\n";
      }
    }
  }

  void drainAsyncEvents() {
    std::deque<FetchEvent> fBatch;
    std::deque<ProcessEvent> pBatch;
    std::deque<LoopbackHttpRequest> hBatch;
    {
      std::lock_guard<std::mutex> lock(eventMutex_);
      fBatch.swap(fetchQueue_);
      pBatch.swap(processQueue_);
      hBatch.swap(httpQueue_);
    }
    for (auto& ev : fBatch) {
      fetchBridge_->handleFetchEvent(ctx_.get(), std::move(ev));
      drainJobs();
    }
    for (auto& ev : pBatch) {
      processHost_->handleEvent(ctx_.get(), std::move(ev));
      drainJobs();
    }
    for (auto& req : hBatch) {
      loopbackHttpHost_->handleRequest(ctx_.get(), std::move(req));
      drainJobs();
    }
  }

  void fireDueTimers() {
    const auto now = Clock::now();
    std::vector<uint64_t> dueIds;
    for (const auto& [id, t] : timers_) {
      if (t.due <= now) dueIds.push_back(id);
    }
    for (uint64_t id : dueIds) {
      auto it = timers_.find(id);
      if (it == timers_.end()) continue;
      TimerEntry entry = std::move(it->second);
      timers_.erase(it);

      if (entry.nativeCallback) {
        entry.nativeCallback();
      } else {
        std::vector<JSValue> argv;
        argv.reserve(entry.jsArgs.size());
        for (const auto& a : entry.jsArgs) argv.push_back(a.get());

        ScopedValue res(
            ctx_.get(),
            JS_Call(ctx_.get(), entry.jsCallback.get(), JS_UNDEFINED,
                    static_cast<int>(argv.size()), argv.empty() ? nullptr : argv.data()));
        if (JS_IsException(res.get())) {
          std::cerr << "Timer callback error: " << formatException(ctx_.get()) << "\n";
        }
        if (entry.repeating) {
          entry.due = Clock::now() + entry.interval;
          timers_.emplace(id, std::move(entry));
        }
      }
      drainJobs();
    }
  }

  static JSValue scheduleJsTimer(JSContext* ctx, int argc, JSValueConst* argv, bool repeating) {
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
      return JS_ThrowTypeError(ctx, "Timer callback must be a function");
    }
    double delayMs = 0;
    if (argc >= 2 && !JS_IsUndefined(argv[1])) {
      JS_ToFloat64(ctx, &delayMs, argv[1]);
    }
    if (delayMs < 0 || !std::isfinite(delayMs)) delayMs = 0;
    auto ms = std::chrono::milliseconds(static_cast<int64_t>(delayMs));

    auto* app = self(ctx);
    const uint64_t id = app->nextTimerId_++;
    TimerEntry entry;
    entry.id = id;
    entry.due = Clock::now() + ms;
    entry.interval = ms;
    entry.repeating = repeating;
    entry.jsCallback = ScopedValue(ctx, JS_DupValue(ctx, argv[0]));
    for (int i = 2; i < argc; ++i) {
      entry.jsArgs.emplace_back(ctx, JS_DupValue(ctx, argv[i]));
    }
    app->timers_.emplace(id, std::move(entry));
    return JS_NewFloat64(ctx, static_cast<double>(id));
  }

  static JSValue jsSetTimeout(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return scheduleJsTimer(ctx, argc, argv, false);
  }
  static JSValue jsSetInterval(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return scheduleJsTimer(ctx, argc, argv, true);
  }
  static JSValue jsClearTimer(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || JS_IsUndefined(argv[0]) || JS_IsNull(argv[0])) return JS_UNDEFINED;
    double rawId = 0;
    if (JS_ToFloat64(ctx, &rawId, argv[0]) < 0) return JS_UNDEFINED;
    self(ctx)->timers_.erase(static_cast<uint64_t>(rawId));
    return JS_UNDEFINED;
  }
  static JSValue jsNowMs(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    return JS_NewFloat64(ctx, elapsedMs(self(ctx)->startTime_));
  }
  static JSValue jsMemoryStats(JSContext* ctx, JSValueConst, int, JSValueConst*) {
    auto* app = self(ctx);
    JSMemoryUsage s{};
    JS_ComputeMemoryUsage(app->rt_.get(), &s);
    ScopedValue obj(ctx, JS_NewObject(ctx));
    JS_SetPropertyStr(ctx, obj.get(), "currentMallocBytes",
                      JS_NewFloat64(ctx, static_cast<double>(app->mem_.currentBytes)));
    JS_SetPropertyStr(ctx, obj.get(), "peakMallocBytes",
                      JS_NewFloat64(ctx, static_cast<double>(app->mem_.peakBytes)));
    JS_SetPropertyStr(ctx, obj.get(), "qjsMallocSize",
                      JS_NewFloat64(ctx, static_cast<double>(s.malloc_size)));
    JS_SetPropertyStr(ctx, obj.get(), "qjsMemoryUsedSize",
                      JS_NewFloat64(ctx, static_cast<double>(s.memory_used_size)));
    return obj.release();
  }
  static JSValue jsReport(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc >= 1) self(ctx)->reportedJson_ = jsToString(ctx, argv[0]);
    return JS_UNDEFINED;
  }

  Clock::time_point startTime_;
  std::string argsJson_;
  MemoryTracker mem_;
  ScopedRuntime rt_;
  ScopedContext ctx_;
  std::unique_ptr<FetchClient> fetchClient_;
  std::unique_ptr<FetchBridge> fetchBridge_;
  std::unique_ptr<ProcessHost> processHost_;
  std::unique_ptr<LoopbackHttpHost> loopbackHttpHost_;

  std::mutex eventMutex_;
  std::condition_variable eventCv_;
  std::deque<FetchEvent> fetchQueue_;
  std::deque<ProcessEvent> processQueue_;
  std::deque<LoopbackHttpRequest> httpQueue_;

  std::map<uint64_t, TimerEntry> timers_;
  uint64_t nextTimerId_ = 1;

  bool moduleDone_ = false;
  bool moduleFailed_ = false;
  std::string moduleError_;
  std::string reportedJson_;
  double loadDurationMs_ = 0.0;
};

HostConfig loadConfig(const std::string& path) {
  HostConfig cfg;
  if (path.empty()) return cfg;
  std::ifstream in(path);
  if (!in) throw std::runtime_error("Cannot open config file: " + path);
  Json j = Json::parse(in);
  if (j.contains("originMap") && j["originMap"].is_object()) {
    for (auto& [k, v] : j["originMap"].items()) {
      cfg.fetch.originMap.emplace(k, v.get<std::string>());
    }
  }
  if (j.contains("originHeaders") && j["originHeaders"].is_object()) {
    for (auto& [origin, hdrs] : j["originHeaders"].items()) {
      std::vector<HeaderPair> list;
      if (hdrs.is_object()) {
        for (auto& [hk, hv] : hdrs.items()) {
          list.emplace_back(hk, hv.get<std::string>());
        }
      }
      cfg.fetch.originHeaders.emplace(origin, std::move(list));
    }
  }
  if (j.contains("allowedExecutables") && j["allowedExecutables"].is_array()) {
    for (const auto& item : j["allowedExecutables"]) {
      if (item.is_string()) cfg.process.allowedExecutables.insert(item.get<std::string>());
    }
  }
  return cfg;
}

}  // namespace

HostServices& hostServices(JSContext* ctx) {
  return *static_cast<HostApp*>(JS_GetContextOpaque(ctx));
}

}  // namespace exp_qjs

int main(int argc, char** argv) {
  std::string bundlePath;
  std::string configPath;
  std::string argsJson = "{}";
  bool bareProbe = false;

  for (int i = 1; i < argc; ++i) {
    std::string arg = argv[i];
    if (arg == "--bundle" && i + 1 < argc) {
      bundlePath = argv[++i];
    } else if (arg == "--config" && i + 1 < argc) {
      configPath = argv[++i];
    } else if (arg == "--args" && i + 1 < argc) {
      argsJson = argv[++i];
    } else if (arg == "--bare-probe") {
      bareProbe = true;
    } else {
      std::cerr << "Usage: qjs-provider-host [--bare-probe] --bundle <file.mjs> [--config <cfg.json>] [--args <json>]\n";
      return 2;
    }
  }

  try {
    auto cfg = exp_qjs::loadConfig(configPath);
    exp_qjs::HostApp app(std::move(cfg), std::move(argsJson));
    if (bareProbe) {
      std::cout << app.probeBareGlobals().dump(2) << "\n";
      return 0;
    }
    if (bundlePath.empty()) {
      std::cerr << "Missing --bundle <file.mjs>\n";
      return 2;
    }
    app.installNativeWebApis();
    return app.runBundle(bundlePath);
  } catch (const std::exception& ex) {
    std::cerr << "Fatal host error: " << ex.what() << "\n";
    return 1;
  }
}
