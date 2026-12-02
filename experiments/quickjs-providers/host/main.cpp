#include "fetch_client.h"

#include <nlohmann/json.hpp>
#include <quickjs.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <fstream>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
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
// Thread affinity: QuickJS main thread only (QuickJS runtime is single-threaded).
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

// RAII owner for a JSValue.
class ScopedValue {
public:
  ScopedValue() = default;
  ScopedValue(JSContext* ctx, JSValue val) noexcept : ctx_(ctx), val_(val) {}
  ~ScopedValue() { reset(); }

  ScopedValue(const ScopedValue&) = delete;
  ScopedValue& operator=(const ScopedValue&) = delete;

  ScopedValue(ScopedValue&& other) noexcept : ctx_(other.ctx_), val_(other.val_) {
    other.ctx_ = nullptr;
    other.val_ = JS_UNDEFINED;
  }
  ScopedValue& operator=(ScopedValue&& other) noexcept {
    if (this != &other) {
      reset();
      ctx_ = other.ctx_;
      val_ = other.val_;
      other.ctx_ = nullptr;
      other.val_ = JS_UNDEFINED;
    }
    return *this;
  }

  void reset() noexcept {
    if (ctx_) {
      JS_FreeValue(ctx_, val_);
      ctx_ = nullptr;
      val_ = JS_UNDEFINED;
    }
  }

  JSValue get() const noexcept { return val_; }
  JSValue release() noexcept {
    JSValue out = val_;
    ctx_ = nullptr;
    val_ = JS_UNDEFINED;
    return out;
  }

private:
  JSContext* ctx_ = nullptr;
  JSValue val_ = JS_UNDEFINED;
};

struct JSRuntimeDeleter {
  void operator()(JSRuntime* rt) const noexcept {
    if (rt) JS_FreeRuntime(rt);
  }
};
using ScopedRuntime = std::unique_ptr<JSRuntime, JSRuntimeDeleter>;

struct JSContextDeleter {
  void operator()(JSContext* ctx) const noexcept {
    if (ctx) JS_FreeContext(ctx);
  }
};
using ScopedContext = std::unique_ptr<JSContext, JSContextDeleter>;

std::string jsToString(JSContext* ctx, JSValueConst val) {
  const char* raw = JS_ToCString(ctx, val);
  if (!raw) return {};
  std::string out(raw);
  JS_FreeCString(ctx, raw);
  return out;
}

std::string formatException(JSContext* ctx) {
  ScopedValue ex(ctx, JS_GetException(ctx));
  std::string msg = jsToString(ctx, ex.get());
  if (JS_IsError(ex.get())) {
    ScopedValue stack(ctx, JS_GetPropertyStr(ctx, ex.get(), "stack"));
    if (!JS_IsUndefined(stack.get()) && !JS_IsNull(stack.get())) {
      std::string st = jsToString(ctx, stack.get());
      if (!st.empty()) {
        msg += "\n" + st;
      }
    }
  }
  return msg;
}

struct PromiseCap {
  ScopedValue promise;
  ScopedValue resolve;
  ScopedValue reject;

  static PromiseCap create(JSContext* ctx) {
    JSValue funcs[2] = {JS_UNDEFINED, JS_UNDEFINED};
    JSValue p = JS_NewPromiseCapability(ctx, funcs);
    PromiseCap cap;
    cap.promise = ScopedValue(ctx, p);
    cap.resolve = ScopedValue(ctx, funcs[0]);
    cap.reject = ScopedValue(ctx, funcs[1]);
    return cap;
  }
};

JSValue makeNamedError(JSContext* ctx, const std::string& name, const std::string& message) {
  ScopedValue err(ctx, JS_NewError(ctx));
  JS_SetPropertyStr(ctx, err.get(), "name", JS_NewString(ctx, name.c_str()));
  JS_SetPropertyStr(ctx, err.get(), "message", JS_NewString(ctx, message.c_str()));
  return err.release();
}

void callResolver(JSContext* ctx, ScopedValue& fn, JSValue arg) {
  ScopedValue ownedArg(ctx, arg);
  JSValue argv[1] = {ownedArg.get()};
  ScopedValue res(ctx, JS_Call(ctx, fn.get(), JS_UNDEFINED, 1, argv));
}

struct GuestStream {
  uint64_t id = 0;
  std::optional<PromiseCap> openCap;
  std::optional<PromiseCap> nextCap;
  std::deque<std::vector<uint8_t>> chunks;
  bool headersDelivered = false;
  bool ended = false;
  bool aborted = false;
  std::string endError;
};

struct TimerEntry {
  uint64_t id = 0;
  Clock::time_point due;
  std::chrono::milliseconds interval{0};
  bool repeating = false;
  ScopedValue callback;
  std::vector<ScopedValue> args;
};

// Owns the QuickJS context state and event loop on the main thread.
//
// Thread affinity:
// - All JSContext / JSValue operations run exclusively on the main thread.
// - FetchClient pushes FetchEvent items into eventQueue_ guarded by eventMutex_
//   and signals eventCv_.
class HostApp {
public:
  HostApp(HostFetchConfig fetchCfg, std::string argsJson)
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
        std::move(fetchCfg),
        [this](FetchEvent ev) { pushFetchEvent(std::move(ev)); });
  }

  ~HostApp() {
    if (fetchClient_) fetchClient_->shutdown();
    // Release every JSValue before freeing JSContext/JSRuntime.
    streams_.clear();
    timers_.clear();
    ctx_.reset();
    rt_.reset();
  }

  // Inspect built-in globals of a completely untouched QuickJS-ng context.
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

  void installHostBindings() {
    JSContext* ctx = ctx_.get();
    ScopedValue global(ctx, JS_GetGlobalObject(ctx));

    // 1. Only network capability: __hostFetch = { open, next, cancel }
    ScopedValue hostFetch(ctx, JS_NewObject(ctx));
    JS_SetPropertyStr(ctx, hostFetch.get(), "open",
                      JS_NewCFunction(ctx, &HostApp::jsFetchOpen, "open", 1));
    JS_SetPropertyStr(ctx, hostFetch.get(), "next",
                      JS_NewCFunction(ctx, &HostApp::jsFetchNext, "next", 1));
    JS_SetPropertyStr(ctx, hostFetch.get(), "cancel",
                      JS_NewCFunction(ctx, &HostApp::jsFetchCancel, "cancel", 1));
    JS_SetPropertyStr(ctx, global.get(), "__hostFetch", hostFetch.release());

    // 2. Timers needed for SDK retries/timeouts/cancellation scheduling.
    JS_SetPropertyStr(ctx, global.get(), "setTimeout",
                      JS_NewCFunction(ctx, &HostApp::jsSetTimeout, "setTimeout", 2));
    JS_SetPropertyStr(ctx, global.get(), "clearTimeout",
                      JS_NewCFunction(ctx, &HostApp::jsClearTimer, "clearTimeout", 1));
    JS_SetPropertyStr(ctx, global.get(), "setInterval",
                      JS_NewCFunction(ctx, &HostApp::jsSetInterval, "setInterval", 2));
    JS_SetPropertyStr(ctx, global.get(), "clearInterval",
                      JS_NewCFunction(ctx, &HostApp::jsClearTimer, "clearInterval", 1));

    // 3. Experiment harness helper (__exp): args, clock, memory stats, report.
    ScopedValue expObj(ctx, JS_NewObject(ctx));
    JS_SetPropertyStr(ctx, expObj.get(), "argsJson",
                      JS_NewStringLen(ctx, argsJson_.data(), argsJson_.size()));
    JS_SetPropertyStr(ctx, expObj.get(), "nowMs",
                      JS_NewCFunction(ctx, &HostApp::jsNowMs, "nowMs", 0));
    JS_SetPropertyStr(ctx, expObj.get(), "memoryStats",
                      JS_NewCFunction(ctx, &HostApp::jsMemoryStats, "memoryStats", 0));
    JS_SetPropertyStr(ctx, expObj.get(), "report",
                      JS_NewCFunction(ctx, &HostApp::jsReport, "report", 1));
    JS_SetPropertyStr(ctx, expObj.get(), "log",
                      JS_NewCFunction(ctx, &HostApp::jsLog, "log", 1));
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

    // Track whether the module's evaluation promise has settled.
    bool moduleSettled = false;
    bool moduleRejected = false;
    std::string moduleError;

    auto attachSettlement = [&]() {
      ScopedValue global(ctx, JS_GetGlobalObject(ctx));
      JS_SetPropertyStr(
          ctx, global.get(), "__expOnModuleResolve",
          JS_NewCFunction(
              ctx,
              [](JSContext* c, JSValueConst, int, JSValueConst*) -> JSValue {
                auto* self = static_cast<HostApp*>(JS_GetContextOpaque(c));
                self->moduleDone_ = true;
                return JS_UNDEFINED;
              },
              "__expOnModuleResolve", 0));
      JS_SetPropertyStr(
          ctx, global.get(), "__expOnModuleReject",
          JS_NewCFunction(
              ctx,
              [](JSContext* c, JSValueConst, int argc, JSValueConst* argv) -> JSValue {
                auto* self = static_cast<HostApp*>(JS_GetContextOpaque(c));
                self->moduleDone_ = true;
                self->moduleFailed_ = true;
                if (argc > 0) {
                  std::string msg = jsToString(c, argv[0]);
                  if (JS_IsError(argv[0])) {
                    ScopedValue st(c, JS_GetPropertyStr(c, argv[0], "stack"));
                    if (!JS_IsUndefined(st.get()) && !JS_IsNull(st.get())) {
                      msg += "\n" + jsToString(c, st.get());
                    }
                  }
                  self->moduleError_ = std::move(msg);
                } else {
                  self->moduleError_ = "Module rejected";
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
    };

    attachSettlement();

    // Drain initial microtasks for synchronous module load timing.
    drainJobs();
    loadDurationMs_ = elapsedMs(evalStart);

    // Event loop: run until module settles and no fetch streams remain (or
    // module reports completion via __exp.report).
    while (!moduleDone_) {
      drainJobs();
      drainFetchEvents();
      fireDueTimers();
      drainJobs();

      if (moduleDone_) break;

      // Compute wait deadline from next timer.
      std::optional<Clock::time_point> nextDue;
      for (const auto& [_, t] : timers_) {
        if (!nextDue || t.due < *nextDue) nextDue = t.due;
      }

      const bool hasStreams = !streams_.empty();
      if (!hasStreams && !nextDue) {
        // Nothing left to wake the module's pending top-level await.
        std::cerr << "Deadlock: module evaluation promise did not settle and no async work remains.\n";
        return 1;
      }

      std::unique_lock<std::mutex> lock(eventMutex_);
      if (!eventQueue_.empty()) continue;
      if (nextDue) {
        eventCv_.wait_until(lock, *nextDue, [this] { return !eventQueue_.empty(); });
      } else {
        eventCv_.wait_for(lock, std::chrono::milliseconds(50),
                          [this] { return !eventQueue_.empty(); });
      }
    }

    // Drain any final microtasks/events from cancellation cleanup.
    drainFetchEvents();
    drainJobs();

    moduleSettled = moduleDone_;
    moduleRejected = moduleFailed_;
    moduleError = moduleError_;

    if (!moduleSettled || moduleRejected) {
      std::cerr << "Guest failed: " << moduleError << "\n";
      return 1;
    }

    JSMemoryUsage qjsStats{};
    JS_ComputeMemoryUsage(rt_.get(), &qjsStats);

    Json out;
    if (!reportedJson_.empty()) {
      out = Json::parse(reportedJson_);
    } else {
      out = Json::object();
    }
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
  void pushFetchEvent(FetchEvent ev) {
    {
      std::lock_guard<std::mutex> lock(eventMutex_);
      eventQueue_.push_back(std::move(ev));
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

      std::vector<JSValue> argv;
      argv.reserve(entry.args.size());
      for (const auto& a : entry.args) argv.push_back(a.get());

      ScopedValue res(
          ctx_.get(),
          JS_Call(ctx_.get(), entry.callback.get(), JS_UNDEFINED,
                  static_cast<int>(argv.size()), argv.empty() ? nullptr : argv.data()));
      if (JS_IsException(res.get())) {
        std::cerr << "Timer callback error: " << formatException(ctx_.get()) << "\n";
      }

      if (entry.repeating) {
        entry.due = Clock::now() + entry.interval;
        timers_.emplace(id, std::move(entry));
      }
      drainJobs();
    }
  }

  void drainFetchEvents() {
    std::deque<FetchEvent> batch;
    {
      std::lock_guard<std::mutex> lock(eventMutex_);
      batch.swap(eventQueue_);
    }
    JSContext* ctx = ctx_.get();
    for (auto& ev : batch) {
      auto it = streams_.find(ev.streamId);
      if (it == streams_.end()) continue;
      GuestStream& st = it->second;

      if (ev.kind == FetchEventKind::Headers) {
        if (st.aborted || st.headersDelivered) continue;
        st.headersDelivered = true;
        if (st.openCap) {
          ScopedValue obj(ctx, JS_NewObject(ctx));
          JS_SetPropertyStr(ctx, obj.get(), "status", JS_NewInt32(ctx, ev.status));
          JS_SetPropertyStr(ctx, obj.get(), "statusText",
                            JS_NewStringLen(ctx, ev.statusText.data(), ev.statusText.size()));
          JS_SetPropertyStr(ctx, obj.get(), "streamId",
                            JS_NewFloat64(ctx, static_cast<double>(ev.streamId)));

          ScopedValue hdrArr(ctx, JS_NewArray(ctx));
          for (uint32_t i = 0; i < ev.headers.size(); ++i) {
            ScopedValue pair(ctx, JS_NewArray(ctx));
            JS_SetPropertyUint32(
                ctx, pair.get(), 0,
                JS_NewStringLen(ctx, ev.headers[i].first.data(), ev.headers[i].first.size()));
            JS_SetPropertyUint32(
                ctx, pair.get(), 1,
                JS_NewStringLen(ctx, ev.headers[i].second.data(), ev.headers[i].second.size()));
            JS_SetPropertyUint32(ctx, hdrArr.get(), i, pair.release());
          }
          JS_SetPropertyStr(ctx, obj.get(), "headers", hdrArr.release());

          auto cap = std::move(*st.openCap);
          st.openCap.reset();
          callResolver(ctx, cap.resolve, obj.release());
        }
      } else if (ev.kind == FetchEventKind::Chunk) {
        if (st.aborted) continue;
        if (st.nextCap) {
          ScopedValue resObj(ctx, JS_NewObject(ctx));
          JS_SetPropertyStr(ctx, resObj.get(), "done", JS_NewBool(ctx, false));
          JS_SetPropertyStr(
              ctx, resObj.get(), "value",
              JS_NewUint8ArrayCopy(ctx, ev.chunk.data(), ev.chunk.size()));
          auto cap = std::move(*st.nextCap);
          st.nextCap.reset();
          callResolver(ctx, cap.resolve, resObj.release());
        } else {
          st.chunks.push_back(std::move(ev.chunk));
        }
      } else if (ev.kind == FetchEventKind::End) {
        st.ended = true;
        if (ev.aborted) st.aborted = true;
        if (!ev.ok && st.endError.empty()) st.endError = ev.errorMessage;

        if (!st.headersDelivered && st.openCap) {
          auto cap = std::move(*st.openCap);
          st.openCap.reset();
          JSValue err = st.aborted
                            ? makeNamedError(ctx, "AbortError", "The operation was aborted.")
                            : makeNamedError(ctx, "TypeError",
                                             st.endError.empty() ? "Network error" : st.endError);
          callResolver(ctx, cap.reject, err);
          streams_.erase(it);
          continue;
        }

        if (st.nextCap && st.chunks.empty()) {
          auto cap = std::move(*st.nextCap);
          st.nextCap.reset();
          if (st.aborted) {
            callResolver(ctx, cap.reject,
                         makeNamedError(ctx, "AbortError", "The operation was aborted."));
          } else if (!st.endError.empty()) {
            callResolver(ctx, cap.reject, makeNamedError(ctx, "TypeError", st.endError));
          } else {
            ScopedValue resObj(ctx, JS_NewObject(ctx));
            JS_SetPropertyStr(ctx, resObj.get(), "done", JS_NewBool(ctx, true));
            JS_SetPropertyStr(ctx, resObj.get(), "value", JS_UNDEFINED);
            callResolver(ctx, cap.resolve, resObj.release());
          }
          streams_.erase(it);
        } else if (st.aborted && st.chunks.empty()) {
          streams_.erase(it);
        }
      }
      drainJobs();
    }
  }

  static HostApp* self(JSContext* ctx) {
    return static_cast<HostApp*>(JS_GetContextOpaque(ctx));
  }

  static JSValue jsFetchOpen(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsObject(argv[0])) {
      return JS_ThrowTypeError(ctx, "__hostFetch.open expects a request object");
    }
    auto* app = self(ctx);
    FetchRequest req;

    ScopedValue urlVal(ctx, JS_GetPropertyStr(ctx, argv[0], "url"));
    req.url = jsToString(ctx, urlVal.get());

    ScopedValue methodVal(ctx, JS_GetPropertyStr(ctx, argv[0], "method"));
    if (!JS_IsUndefined(methodVal.get()) && !JS_IsNull(methodVal.get())) {
      req.method = jsToString(ctx, methodVal.get());
    }

    ScopedValue headersVal(ctx, JS_GetPropertyStr(ctx, argv[0], "headers"));
    if (JS_IsArray(headersVal.get())) {
      ScopedValue lenVal(ctx, JS_GetPropertyStr(ctx, headersVal.get(), "length"));
      uint32_t len = 0;
      JS_ToUint32(ctx, &len, lenVal.get());
      for (uint32_t i = 0; i < len; ++i) {
        ScopedValue pair(ctx, JS_GetPropertyUint32(ctx, headersVal.get(), i));
        ScopedValue k(ctx, JS_GetPropertyUint32(ctx, pair.get(), 0));
        ScopedValue v(ctx, JS_GetPropertyUint32(ctx, pair.get(), 1));
        req.headers.emplace_back(jsToString(ctx, k.get()), jsToString(ctx, v.get()));
      }
    }

    ScopedValue bodyVal(ctx, JS_GetPropertyStr(ctx, argv[0], "body"));
    if (!JS_IsUndefined(bodyVal.get()) && !JS_IsNull(bodyVal.get())) {
      if (JS_IsString(bodyVal.get())) {
        size_t len = 0;
        const char* raw = JS_ToCStringLen(ctx, &len, bodyVal.get());
        if (raw) {
          req.body.assign(reinterpret_cast<const uint8_t*>(raw),
                          reinterpret_cast<const uint8_t*>(raw) + len);
          JS_FreeCString(ctx, raw);
        }
      } else {
        size_t sz = 0;
        uint8_t* bytes = JS_GetUint8Array(ctx, &sz, bodyVal.get());
        if (bytes) {
          req.body.assign(bytes, bytes + sz);
        } else {
          size_t abSize = 0;
          uint8_t* ab = JS_GetArrayBuffer(ctx, &abSize, bodyVal.get());
          if (ab) {
            req.body.assign(ab, ab + abSize);
          } else {
            return JS_ThrowTypeError(ctx, "__hostFetch.open body must be string, Uint8Array, or ArrayBuffer");
          }
        }
      }
    }

    const uint64_t id = app->fetchClient_->open(std::move(req));
    PromiseCap cap = PromiseCap::create(ctx);
    JSValue retPromise = JS_DupValue(ctx, cap.promise.get());

    GuestStream st;
    st.id = id;
    st.openCap = std::move(cap);
    app->streams_.emplace(id, std::move(st));
    return retPromise;
  }

  static JSValue jsFetchNext(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_ThrowTypeError(ctx, "__hostFetch.next expects streamId");
    double rawId = 0;
    if (JS_ToFloat64(ctx, &rawId, argv[0]) < 0) return JS_EXCEPTION;
    const uint64_t id = static_cast<uint64_t>(rawId);

    auto* app = self(ctx);
    PromiseCap cap = PromiseCap::create(ctx);
    JSValue retPromise = JS_DupValue(ctx, cap.promise.get());

    auto it = app->streams_.find(id);
    if (it == app->streams_.end()) {
      ScopedValue resObj(ctx, JS_NewObject(ctx));
      JS_SetPropertyStr(ctx, resObj.get(), "done", JS_NewBool(ctx, true));
      JS_SetPropertyStr(ctx, resObj.get(), "value", JS_UNDEFINED);
      callResolver(ctx, cap.resolve, resObj.release());
      return retPromise;
    }

    GuestStream& st = it->second;
    if (!st.chunks.empty()) {
      auto chunk = std::move(st.chunks.front());
      st.chunks.pop_front();
      ScopedValue resObj(ctx, JS_NewObject(ctx));
      JS_SetPropertyStr(ctx, resObj.get(), "done", JS_NewBool(ctx, false));
      JS_SetPropertyStr(ctx, resObj.get(), "value",
                        JS_NewUint8ArrayCopy(ctx, chunk.data(), chunk.size()));
      callResolver(ctx, cap.resolve, resObj.release());
      return retPromise;
    }

    if (st.ended) {
      if (st.aborted) {
        callResolver(ctx, cap.reject,
                     makeNamedError(ctx, "AbortError", "The operation was aborted."));
      } else if (!st.endError.empty()) {
        callResolver(ctx, cap.reject, makeNamedError(ctx, "TypeError", st.endError));
      } else {
        ScopedValue resObj(ctx, JS_NewObject(ctx));
        JS_SetPropertyStr(ctx, resObj.get(), "done", JS_NewBool(ctx, true));
        JS_SetPropertyStr(ctx, resObj.get(), "value", JS_UNDEFINED);
        callResolver(ctx, cap.resolve, resObj.release());
      }
      app->streams_.erase(it);
      return retPromise;
    }

    st.nextCap = std::move(cap);
    return retPromise;
  }

  static JSValue jsFetchCancel(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    double rawId = 0;
    if (JS_ToFloat64(ctx, &rawId, argv[0]) < 0) return JS_EXCEPTION;
    const uint64_t id = static_cast<uint64_t>(rawId);

    auto* app = self(ctx);
    app->fetchClient_->cancel(id);

    auto it = app->streams_.find(id);
    if (it != app->streams_.end()) {
      GuestStream& st = it->second;
      st.aborted = true;
      st.ended = true;
      st.chunks.clear();
      if (st.openCap) {
        auto cap = std::move(*st.openCap);
        st.openCap.reset();
        callResolver(ctx, cap.reject,
                     makeNamedError(ctx, "AbortError", "The operation was aborted."));
      }
      if (st.nextCap) {
        auto cap = std::move(*st.nextCap);
        st.nextCap.reset();
        callResolver(ctx, cap.reject,
                     makeNamedError(ctx, "AbortError", "The operation was aborted."));
      }
      app->streams_.erase(it);
    }
    return JS_UNDEFINED;
  }

  static JSValue scheduleTimer(JSContext* ctx, int argc, JSValueConst* argv, bool repeating) {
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
    entry.callback = ScopedValue(ctx, JS_DupValue(ctx, argv[0]));
    for (int i = 2; i < argc; ++i) {
      entry.args.emplace_back(ctx, JS_DupValue(ctx, argv[i]));
    }
    app->timers_.emplace(id, std::move(entry));
    return JS_NewFloat64(ctx, static_cast<double>(id));
  }

  static JSValue jsSetTimeout(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return scheduleTimer(ctx, argc, argv, false);
  }

  static JSValue jsSetInterval(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    return scheduleTimer(ctx, argc, argv, true);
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
    if (argc >= 1) {
      self(ctx)->reportedJson_ = jsToString(ctx, argv[0]);
    }
    return JS_UNDEFINED;
  }

  static JSValue jsLog(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    for (int i = 0; i < argc; ++i) {
      if (i > 0) std::cerr << " ";
      std::cerr << jsToString(ctx, argv[i]);
    }
    std::cerr << "\n";
    return JS_UNDEFINED;
  }

  Clock::time_point startTime_;
  std::string argsJson_;
  MemoryTracker mem_;
  ScopedRuntime rt_;
  ScopedContext ctx_;
  std::unique_ptr<FetchClient> fetchClient_;

  std::mutex eventMutex_;
  std::condition_variable eventCv_;
  std::deque<FetchEvent> eventQueue_;

  std::unordered_map<uint64_t, GuestStream> streams_;
  std::map<uint64_t, TimerEntry> timers_;
  uint64_t nextTimerId_ = 1;

  bool moduleDone_ = false;
  bool moduleFailed_ = false;
  std::string moduleError_;
  std::string reportedJson_;
  double loadDurationMs_ = 0.0;
};

HostFetchConfig loadConfig(const std::string& path) {
  HostFetchConfig cfg;
  if (path.empty()) return cfg;
  std::ifstream in(path);
  if (!in) throw std::runtime_error("Cannot open config file: " + path);
  Json j = Json::parse(in);
  if (j.contains("originMap") && j["originMap"].is_object()) {
    for (auto& [k, v] : j["originMap"].items()) {
      cfg.originMap.emplace(k, v.get<std::string>());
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
      cfg.originHeaders.emplace(origin, std::move(list));
    }
  }
  return cfg;
}

}  // namespace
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
    app.installHostBindings();
    return app.runBundle(bundlePath);
  } catch (const std::exception& ex) {
    std::cerr << "Fatal host error: " << ex.what() << "\n";
    return 1;
  }
}
