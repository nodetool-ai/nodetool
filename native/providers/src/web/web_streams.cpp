#include "web_streams.h"
#include "qjs_util.h"

#include <cstdio>
#include <cstring>
#include <deque>
#include <memory>
#include <optional>
#include <utility>
#include <vector>

namespace nodetool::web {
namespace {

JSClassID g_streamClassId = 0;
JSClassID g_readerClassId = 0;
JSClassID g_controllerClassId = 0;
JSClassID g_asyncIterClassId = 0;

enum class StreamState {
  Readable,
  Closed,
  Errored,
};

struct ReadReq {
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
};

struct QueuedChunk {
  JSValue value = JS_UNDEFINED;
  size_t bytes = 0;
};

// Shared ownership justification (native-rules #1): ReadableStream, its
// DefaultReader, DefaultController, AsyncIterator, and NativeStreamController
// all reference the same underlying stream state; readers/controllers may
// outlive the original JS reference to ReadableStream or vice versa.
struct StreamCore {
  JSRuntime* rt = nullptr;
  StreamState state = StreamState::Readable;
  std::deque<QueuedChunk> queue;
  std::deque<ReadReq> pendingReads;
  JSValue storedError = JS_UNDEFINED;

  // JS underlying source callbacks (if created from JS `new ReadableStream(...)`).
  JSValue jsSourceObj = JS_UNDEFINED;
  JSValue jsPullFn = JS_UNDEFINED;
  JSValue jsCancelFn = JS_UNDEFINED;
  JSValue controllerObj = JS_UNDEFINED;

  // C++ underlying source callbacks (if created by native fetch()).
  NativeStreamSource nativeSource;
  bool hasNativeSource = false;

  // Closed promise capability.
  JSValue closedPromise = JS_UNDEFINED;
  JSValue closedResolve = JS_UNDEFINED;
  JSValue closedReject = JS_UNDEFINED;

  bool locked = false;
  bool pulling = false;
  bool pullAgain = false;
  bool freed = false;

  StreamCore() = default;
  StreamCore(const StreamCore&) = delete;
  StreamCore& operator=(const StreamCore&) = delete;
  StreamCore(StreamCore&&) = delete;
  StreamCore& operator=(StreamCore&&) = delete;

  ~StreamCore() noexcept {
    if (rt) {
      try {
        freeJsValues(rt);
      } catch (...) {
        std::fputs("nodetool_providers: StreamCore cleanup threw\n", stderr);
      }
    }
  }

  void freeJsValues(JSRuntime* rt) {
    if (freed) return;
    freed = true;
    const bool wasReadable = (state == StreamState::Readable);
    size_t drained = 0;
    for (const auto& entry : queue) {
      drained += entry.bytes;
      JS_FreeValueRT(rt, entry.value);
    }
    queue.clear();
    for (auto& r : pendingReads) {
      JS_FreeValueRT(rt, r.resolve);
      JS_FreeValueRT(rt, r.reject);
    }
    pendingReads.clear();
    JS_FreeValueRT(rt, storedError);
    storedError = JS_UNDEFINED;
    JS_FreeValueRT(rt, jsSourceObj);
    jsSourceObj = JS_UNDEFINED;
    JS_FreeValueRT(rt, jsPullFn);
    jsPullFn = JS_UNDEFINED;
    JS_FreeValueRT(rt, jsCancelFn);
    jsCancelFn = JS_UNDEFINED;
    JS_FreeValueRT(rt, controllerObj);
    controllerObj = JS_UNDEFINED;
    JS_FreeValueRT(rt, closedPromise);
    closedPromise = JS_UNDEFINED;
    JS_FreeValueRT(rt, closedResolve);
    closedResolve = JS_UNDEFINED;
    JS_FreeValueRT(rt, closedReject);
    closedReject = JS_UNDEFINED;
    if (hasNativeSource) {
      if (wasReadable && nativeSource.onAbandon) {
        auto abandon = std::move(nativeSource.onAbandon);
        abandon();
      } else if (drained > 0 && nativeSource.onDequeue) {
        nativeSource.onDequeue(drained);
      }
    }
  }

  void markJsValues(JSRuntime* rt, JS_MarkFunc* markFunc) const {
    if (freed) return;
    for (const auto& entry : queue) JS_MarkValue(rt, entry.value, markFunc);
    for (const auto& r : pendingReads) {
      JS_MarkValue(rt, r.resolve, markFunc);
      JS_MarkValue(rt, r.reject, markFunc);
    }
    JS_MarkValue(rt, storedError, markFunc);
    JS_MarkValue(rt, jsSourceObj, markFunc);
    JS_MarkValue(rt, jsPullFn, markFunc);
    JS_MarkValue(rt, jsCancelFn, markFunc);
    JS_MarkValue(rt, controllerObj, markFunc);
    JS_MarkValue(rt, closedPromise, markFunc);
    JS_MarkValue(rt, closedResolve, markFunc);
    JS_MarkValue(rt, closedReject, markFunc);
  }
};

struct StreamBox {
  std::shared_ptr<StreamCore> core;
};

struct ReaderBox {
  std::shared_ptr<StreamCore> core;
  bool released = false;
};

struct ControllerBox {
  std::shared_ptr<StreamCore> core;
};

struct AsyncIterBox {
  std::shared_ptr<StreamCore> core;
  bool released = false;
};

JSValue makeIterResult(JSContext* ctx, JSValue value, bool done) {
  ScopedValue obj(ctx, JS_NewObject(ctx));
  ScopedValue ownedVal(ctx, value);
  JS_SetPropertyStr(ctx, obj.get(), "value", ownedVal.release());
  JS_SetPropertyStr(ctx, obj.get(), "done", JS_NewBool(ctx, done));
  return obj.release();
}

void notifyDequeue(const std::shared_ptr<StreamCore>& core, size_t bytes) {
  if (bytes > 0 && core && core->hasNativeSource && core->nativeSource.onDequeue) {
    core->nativeSource.onDequeue(bytes);
  }
}

void coreEnqueue(JSContext* ctx, const std::shared_ptr<StreamCore>& core, JSValue chunk, size_t bytes = 0) {
  if (!core || core->freed || core->state != StreamState::Readable) {
    JS_FreeValue(ctx, chunk);
    notifyDequeue(core, bytes);
    return;
  }
  if (!core->pendingReads.empty()) {
    ReadReq req = core->pendingReads.front();
    core->pendingReads.pop_front();
    ScopedValue resObj(ctx, makeIterResult(ctx, chunk, false));
    JSValue argv[1] = {resObj.get()};
    ScopedValue r(ctx, JS_Call(ctx, req.resolve, JS_UNDEFINED, 1, argv));
    JS_FreeValue(ctx, req.resolve);
    JS_FreeValue(ctx, req.reject);
    notifyDequeue(core, bytes);
  } else {
    core->queue.push_back(QueuedChunk{chunk, bytes});
  }
}

void coreClose(JSContext* ctx, const std::shared_ptr<StreamCore>& core) {
  if (!core || core->freed || core->state != StreamState::Readable) return;
  core->state = StreamState::Closed;
  while (!core->pendingReads.empty()) {
    ReadReq req = core->pendingReads.front();
    core->pendingReads.pop_front();
    ScopedValue resObj(ctx, makeIterResult(ctx, JS_UNDEFINED, true));
    JSValue argv[1] = {resObj.get()};
    ScopedValue r(ctx, JS_Call(ctx, req.resolve, JS_UNDEFINED, 1, argv));
    JS_FreeValue(ctx, req.resolve);
    JS_FreeValue(ctx, req.reject);
  }
  if (JS_IsFunction(ctx, core->closedResolve)) {
    JSValue undef = JS_UNDEFINED;
    ScopedValue r(ctx, JS_Call(ctx, core->closedResolve, JS_UNDEFINED, 1, &undef));
  }
}

void coreError(JSContext* ctx, const std::shared_ptr<StreamCore>& core, JSValue err) {
  if (!core || core->freed || core->state != StreamState::Readable) {
    JS_FreeValue(ctx, err);
    return;
  }
  core->state = StreamState::Errored;
  core->storedError = err;
  size_t drained = 0;
  for (const auto& entry : core->queue) {
    drained += entry.bytes;
    JS_FreeValue(ctx, entry.value);
  }
  core->queue.clear();
  notifyDequeue(core, drained);
  while (!core->pendingReads.empty()) {
    ReadReq req = core->pendingReads.front();
    core->pendingReads.pop_front();
    JSValue argv[1] = {core->storedError};
    ScopedValue r(ctx, JS_Call(ctx, req.reject, JS_UNDEFINED, 1, argv));
    JS_FreeValue(ctx, req.resolve);
    JS_FreeValue(ctx, req.reject);
  }
  if (JS_IsFunction(ctx, core->closedReject)) {
    JSValue argv[1] = {core->storedError};
    ScopedValue r(ctx, JS_Call(ctx, core->closedReject, JS_UNDEFINED, 1, argv));
  }
}

void coreMaybePull(JSContext* ctx, const std::shared_ptr<StreamCore>& core);

JSValue onJsPullResolved(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* box = static_cast<StreamBox*>(JS_GetOpaque(data[0], g_streamClassId))) {
    auto core = box->core;
    core->pulling = false;
    if (core->pullAgain) {
      core->pullAgain = false;
      if (!core->pendingReads.empty()) coreMaybePull(ctx, core);
    }
  }
  return JS_UNDEFINED;
}

JSValue onJsPullRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  if (auto* box = static_cast<StreamBox*>(JS_GetOpaque(data[0], g_streamClassId))) {
    auto core = box->core;
    core->pulling = false;
    coreError(ctx, core, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
  }
  return JS_UNDEFINED;
}

void coreMaybePull(JSContext* ctx, const std::shared_ptr<StreamCore>& core) {
  if (!core || core->freed || core->state != StreamState::Readable) return;
  if (!core->queue.empty()) return;

  if (core->hasNativeSource) {
    if (core->nativeSource.pull) {
      NativeStreamController ctrl{std::weak_ptr<void>(core)};
      core->nativeSource.pull(ctx, ctrl);
    }
    return;
  }

  if (!JS_IsFunction(ctx, core->jsPullFn)) return;
  if (core->pulling) {
    core->pullAgain = true;
    return;
  }
  core->pulling = true;

  JSValue argv[1] = {core->controllerObj};
  ScopedValue res(ctx, JS_Call(ctx, core->jsPullFn, core->jsSourceObj, 1, argv));
  if (JS_IsException(res.get())) {
    core->pulling = false;
    coreError(ctx, core, JS_GetException(ctx));
    return;
  }

  ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, res.get(), "then"));
  if (JS_IsFunction(ctx, thenFn.get())) {
    // Wrap core in a tiny StreamBox JSValue for the promise callbacks.
    ScopedValue proto(ctx, JS_GetClassProto(ctx, g_streamClassId));
    ScopedValue holder(ctx, JS_NewObjectProtoClass(ctx, proto.get(), g_streamClassId));
    auto box = std::make_unique<StreamBox>();
    box->core = core;
    JS_SetOpaque(holder.get(), box.release());

    JSValue hVal = holder.get();
    ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onJsPullResolved, 0, 0, 1, &hVal));
    ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onJsPullRejected, 1, 0, 1, &hVal));
    JSValue thenArgs[2] = {onOk.get(), onErr.get()};
    ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), res.get(), 2, thenArgs));
  } else {
    core->pulling = false;
    if (core->pullAgain) {
      core->pullAgain = false;
      if (!core->pendingReads.empty()) coreMaybePull(ctx, core);
    }
  }
}

JSValue coreRead(JSContext* ctx, const std::shared_ptr<StreamCore>& core) {
  if (!core || core->freed) {
    return resolvedPromise(ctx, makeIterResult(ctx, JS_UNDEFINED, true));
  }
  if (!core->queue.empty()) {
    QueuedChunk entry = core->queue.front();
    core->queue.pop_front();
    notifyDequeue(core, entry.bytes);
    return resolvedPromise(ctx, makeIterResult(ctx, entry.value, false));
  }
  if (core->state == StreamState::Closed) {
    return resolvedPromise(ctx, makeIterResult(ctx, JS_UNDEFINED, true));
  }
  if (core->state == StreamState::Errored) {
    return rejectedPromise(ctx, JS_DupValue(ctx, core->storedError));
  }

  PromiseCap cap = PromiseCap::create(ctx);
  core->pendingReads.push_back(ReadReq{cap.resolve.release(), cap.reject.release()});
  coreMaybePull(ctx, core);
  return cap.promise.release();
}

JSValue coreCancel(JSContext* ctx, const std::shared_ptr<StreamCore>& core, JSValueConst reason) {
  if (!core || core->freed || core->state == StreamState::Closed) {
    return resolvedPromise(ctx, JS_UNDEFINED);
  }
  if (core->state == StreamState::Errored) {
    return rejectedPromise(ctx, JS_DupValue(ctx, core->storedError));
  }
  size_t drained = 0;
  for (const auto& entry : core->queue) {
    drained += entry.bytes;
    JS_FreeValue(ctx, entry.value);
  }
  core->queue.clear();
  notifyDequeue(core, drained);
  coreClose(ctx, core);

  if (core->hasNativeSource) {
    if (core->nativeSource.cancel) {
      core->nativeSource.cancel(ctx, reason);
    }
    return resolvedPromise(ctx, JS_UNDEFINED);
  }
  if (JS_IsFunction(ctx, core->jsCancelFn)) {
    JSValue argv[1] = {reason};
    ScopedValue res(ctx, JS_Call(ctx, core->jsCancelFn, core->jsSourceObj, 1, argv));
    if (JS_IsException(res.get())) {
      return rejectedPromise(ctx, JS_GetException(ctx));
    }
    return resolvedPromise(ctx, res.release());
  }
  return resolvedPromise(ctx, JS_UNDEFINED);
}

std::shared_ptr<StreamCore> createCore(JSContext* ctx) {
  auto core = std::make_shared<StreamCore>();
  core->rt = JS_GetRuntime(ctx);
  PromiseCap closed = PromiseCap::create(ctx);
  // Silence unhandled-rejection if closedPromise rejects and nobody awaits it.
  ScopedValue noop(ctx, JS_NewCFunction(ctx, [](JSContext*, JSValueConst, int, JSValueConst*) -> JSValue {
                     return JS_UNDEFINED;
                   }, "", 0));
  ScopedValue catchFn(ctx, JS_GetPropertyStr(ctx, closed.promise.get(), "catch"));
  if (JS_IsFunction(ctx, catchFn.get())) {
    JSValue argv[1] = {noop.get()};
    ScopedValue ignored(ctx, JS_Call(ctx, catchFn.get(), closed.promise.get(), 1, argv));
  }
  core->closedPromise = closed.promise.release();
  core->closedResolve = closed.resolve.release();
  core->closedReject = closed.reject.release();
  return core;
}

// --- ReadableStreamDefaultController ---

void controllerFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<ControllerBox*>(JS_GetOpaque(val, g_controllerClassId));
  std::unique_ptr<ControllerBox> owned(raw);
  if (owned && owned->core && owned->core.use_count() == 1) {
    owned->core->freeJsValues(rt);
  }
}

void controllerGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<ControllerBox*>(JS_GetOpaque(val, g_controllerClassId))) {
    if (box->core) box->core->markJsValues(rt, markFunc);
  }
}

JSValue ctrlEnqueue(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<ControllerBox*>(JS_GetOpaque2(ctx, self, g_controllerClassId));
  if (!box) return JS_EXCEPTION;
  coreEnqueue(ctx, box->core, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
  return JS_UNDEFINED;
}

JSValue ctrlClose(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<ControllerBox*>(JS_GetOpaque2(ctx, self, g_controllerClassId));
  if (!box) return JS_EXCEPTION;
  coreClose(ctx, box->core);
  return JS_UNDEFINED;
}

JSValue ctrlError(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<ControllerBox*>(JS_GetOpaque2(ctx, self, g_controllerClassId));
  if (!box) return JS_EXCEPTION;
  coreError(ctx, box->core, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
  return JS_UNDEFINED;
}

JSValue ctrlDesiredSize(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<ControllerBox*>(JS_GetOpaque2(ctx, self, g_controllerClassId));
  if (!box) return JS_EXCEPTION;
  return JS_NewInt32(ctx, 1);
}

// --- ReadableStreamDefaultReader ---

void readerFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<ReaderBox*>(JS_GetOpaque(val, g_readerClassId));
  std::unique_ptr<ReaderBox> owned(raw);
  if (owned && owned->core && owned->core.use_count() == 1) {
    owned->core->freeJsValues(rt);
  }
}

void readerGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<ReaderBox*>(JS_GetOpaque(val, g_readerClassId))) {
    if (box->core) box->core->markJsValues(rt, markFunc);
  }
}

JSValue readerRead(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<ReaderBox*>(JS_GetOpaque2(ctx, self, g_readerClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Reader has been released"));
  }
  return coreRead(ctx, box->core);
}

JSValue readerCancel(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<ReaderBox*>(JS_GetOpaque2(ctx, self, g_readerClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Reader has been released"));
  }
  return coreCancel(ctx, box->core, argc >= 1 ? argv[0] : JS_UNDEFINED);
}

JSValue readerReleaseLock(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<ReaderBox*>(JS_GetOpaque2(ctx, self, g_readerClassId));
  if (!box) return JS_EXCEPTION;
  if (!box->released) {
    box->released = true;
    if (box->core) box->core->locked = false;
  }
  return JS_UNDEFINED;
}

JSValue readerClosed(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<ReaderBox*>(JS_GetOpaque2(ctx, self, g_readerClassId));
  if (!box) return JS_EXCEPTION;
  return JS_DupValue(ctx, box->core->closedPromise);
}

// --- ReadableStreamAsyncIterator ---

void asyncIterFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<AsyncIterBox*>(JS_GetOpaque(val, g_asyncIterClassId));
  std::unique_ptr<AsyncIterBox> owned(raw);
  if (owned && owned->core && owned->core.use_count() == 1) {
    owned->core->freeJsValues(rt);
  }
}

void asyncIterGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<AsyncIterBox*>(JS_GetOpaque(val, g_asyncIterClassId))) {
    if (box->core) box->core->markJsValues(rt, markFunc);
  }
}

JSValue asyncIterNext(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<AsyncIterBox*>(JS_GetOpaque2(ctx, self, g_asyncIterClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return resolvedPromise(ctx, makeIterResult(ctx, JS_UNDEFINED, true));
  }
  return coreRead(ctx, box->core);
}

JSValue asyncIterReturn(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<AsyncIterBox*>(JS_GetOpaque2(ctx, self, g_asyncIterClassId));
  if (!box) return JS_EXCEPTION;
  if (!box->released) {
    box->released = true;
    if (box->core) {
      ScopedValue cancelP(ctx, coreCancel(ctx, box->core, argc >= 1 ? argv[0] : JS_UNDEFINED));
      box->core->locked = false;
    }
  }
  return resolvedPromise(ctx, makeIterResult(ctx, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED, true));
}

JSValue asyncIterSelf(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  return JS_DupValue(ctx, self);
}

// --- ReadableStream ---

void streamFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<StreamBox*>(JS_GetOpaque(val, g_streamClassId));
  std::unique_ptr<StreamBox> owned(raw);
  if (owned && owned->core && owned->core.use_count() == 1) {
    owned->core->freeJsValues(rt);
  }
}

void streamGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<StreamBox*>(JS_GetOpaque(val, g_streamClassId))) {
    if (box->core) box->core->markJsValues(rt, markFunc);
  }
}

JSValue streamCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  auto core = createCore(ctx);

  // Create controller object.
  ScopedValue ctrlProto(ctx, JS_GetClassProto(ctx, g_controllerClassId));
  ScopedValue ctrlObj(ctx, JS_NewObjectProtoClass(ctx, ctrlProto.get(), g_controllerClassId));
  auto cbox = std::make_unique<ControllerBox>();
  cbox->core = core;
  JS_SetOpaque(ctrlObj.get(), cbox.release());
  core->controllerObj = ctrlObj.release();

  if (argc >= 1 && JS_IsObject(argv[0])) {
    core->jsSourceObj = JS_DupValue(ctx, argv[0]);
    core->jsPullFn = JS_GetPropertyStr(ctx, argv[0], "pull");
    core->jsCancelFn = JS_GetPropertyStr(ctx, argv[0], "cancel");
    ScopedValue startFn(ctx, JS_GetPropertyStr(ctx, argv[0], "start"));
    if (JS_IsFunction(ctx, startFn.get())) {
      JSValue callArgs[1] = {core->controllerObj};
      ScopedValue r(ctx, JS_Call(ctx, startFn.get(), core->jsSourceObj, 1, callArgs));
      if (JS_IsException(r.get())) {
        coreError(ctx, core, JS_GetException(ctx));
      }
    }
  }

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_streamClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  auto box = std::make_unique<StreamBox>();
  box->core = core;
  JS_SetOpaque(obj, box.release());
  return obj;
}

JSValue streamGetLocked(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<StreamBox*>(JS_GetOpaque2(ctx, self, g_streamClassId));
  return box ? JS_NewBool(ctx, box->core->locked) : JS_EXCEPTION;
}

JSValue streamGetReader(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<StreamBox*>(JS_GetOpaque2(ctx, self, g_streamClassId));
  if (!box) return JS_EXCEPTION;
  if (box->core->locked) {
    return JS_ThrowTypeError(ctx, "ReadableStream is already locked to a reader");
  }
  box->core->locked = true;
  ScopedValue rProto(ctx, JS_GetClassProto(ctx, g_readerClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, rProto.get(), g_readerClassId);
  auto rbox = std::make_unique<ReaderBox>();
  rbox->core = box->core;
  JS_SetOpaque(obj, rbox.release());
  return obj;
}

JSValue streamCancel(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<StreamBox*>(JS_GetOpaque2(ctx, self, g_streamClassId));
  if (!box) return JS_EXCEPTION;
  return coreCancel(ctx, box->core, argc >= 1 ? argv[0] : JS_UNDEFINED);
}

JSValue streamAsyncIterator(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<StreamBox*>(JS_GetOpaque2(ctx, self, g_streamClassId));
  if (!box) return JS_EXCEPTION;
  if (box->core->locked) {
    return JS_ThrowTypeError(ctx, "ReadableStream is already locked to a reader");
  }
  box->core->locked = true;
  ScopedValue iProto(ctx, JS_GetClassProto(ctx, g_asyncIterClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, iProto.get(), g_asyncIterClassId);
  auto ibox = std::make_unique<AsyncIterBox>();
  ibox->core = box->core;
  JS_SetOpaque(obj, ibox.release());
  return obj;
}

// --- Native tee() ---

// Shared ownership justification (native-rules #1): both branch streams' pull
// and cancel callbacks share this TeeState to coordinate pulling from the
// source stream and cancelling only when both branches cancel.
struct TeeState {
  std::shared_ptr<StreamCore> src;
  std::weak_ptr<StreamCore> b1;
  std::weak_ptr<StreamCore> b2;
  bool canceled1 = false;
  bool canceled2 = false;
  bool reading = false;
};

void teePull(JSContext* ctx, const std::shared_ptr<TeeState>& tee);

struct TeeHolder {
  std::shared_ptr<TeeState> tee;
};
JSClassID g_teeHolderClassId = 0;

void teeHolderFinalizer(JSRuntime*, JSValue val) {
  auto* raw = static_cast<TeeHolder*>(JS_GetOpaque(val, g_teeHolderClassId));
  std::unique_ptr<TeeHolder> owned(raw);
}

JSValue onTeeReadResolved(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  auto* holder = static_cast<TeeHolder*>(JS_GetOpaque(data[0], g_teeHolderClassId));
  if (!holder) return JS_UNDEFINED;
  auto tee = holder->tee;
  tee->reading = false;

  bool done = true;
  JSValue value = JS_UNDEFINED;
  if (argc >= 1 && JS_IsObject(argv[0])) {
    ScopedValue d(ctx, JS_GetPropertyStr(ctx, argv[0], "done"));
    done = JS_ToBool(ctx, d.get()) > 0;
    value = JS_GetPropertyStr(ctx, argv[0], "value");
  }

  auto s1 = tee->b1.lock();
  auto s2 = tee->b2.lock();
  if (done) {
    JS_FreeValue(ctx, value);
    if (!tee->canceled1 && s1) coreClose(ctx, s1);
    if (!tee->canceled2 && s2) coreClose(ctx, s2);
    tee->src->locked = false;
  } else {
    if (!tee->canceled1 && s1) coreEnqueue(ctx, s1, JS_DupValue(ctx, value));
    if (!tee->canceled2 && s2) coreEnqueue(ctx, s2, JS_DupValue(ctx, value));
    JS_FreeValue(ctx, value);
  }
  return JS_UNDEFINED;
}

JSValue onTeeReadRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  auto* holder = static_cast<TeeHolder*>(JS_GetOpaque(data[0], g_teeHolderClassId));
  if (!holder) return JS_UNDEFINED;
  auto tee = holder->tee;
  tee->reading = false;
  JSValue err = argc >= 1 ? argv[0] : JS_UNDEFINED;
  if (!tee->canceled1) {
    if (auto s1 = tee->b1.lock()) coreError(ctx, s1, JS_DupValue(ctx, err));
  }
  if (!tee->canceled2) {
    if (auto s2 = tee->b2.lock()) coreError(ctx, s2, JS_DupValue(ctx, err));
  }
  return JS_UNDEFINED;
}

void teePull(JSContext* ctx, const std::shared_ptr<TeeState>& tee) {
  if (tee->reading) return;
  tee->reading = true;
  ScopedValue readP(ctx, coreRead(ctx, tee->src));
  ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, readP.get(), "then"));
  if (!JS_IsFunction(ctx, thenFn.get())) {
    tee->reading = false;
    return;
  }
  ScopedValue hObj(ctx, JS_NewObjectClass(ctx, g_teeHolderClassId));
  auto h = std::make_unique<TeeHolder>();
  h->tee = tee;
  JS_SetOpaque(hObj.get(), h.release());
  JSValue hv = hObj.get();
  ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onTeeReadResolved, 1, 0, 1, &hv));
  ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onTeeReadRejected, 1, 0, 1, &hv));
  JSValue args[2] = {onOk.get(), onErr.get()};
  ScopedValue r(ctx, JS_Call(ctx, thenFn.get(), readP.get(), 2, args));
}

JSValue streamTee(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  JSValue s1 = JS_UNDEFINED;
  JSValue s2 = JS_UNDEFINED;
  if (!teeReadableStream(ctx, self, s1, s2)) return JS_EXCEPTION;
  ScopedValue arr(ctx, JS_NewArray(ctx));
  JS_SetPropertyUint32(ctx, arr.get(), 0, s1);
  JS_SetPropertyUint32(ctx, arr.get(), 1, s2);
  return arr.release();
}

// --- Read-all helper for Response.bytes() / text() / json() ---

struct ReadAllState {
  std::shared_ptr<StreamCore> core;
  std::vector<uint8_t> accumulated;
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
};

JSClassID g_readAllClassId = 0;

void readAllFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<ReadAllState*>(JS_GetOpaque(val, g_readAllClassId));
  std::unique_ptr<ReadAllState> owned(raw);
  if (owned) {
    JS_FreeValueRT(rt, owned->resolve);
    JS_FreeValueRT(rt, owned->reject);
    if (owned->core && owned->core.use_count() == 1) {
      owned->core->freeJsValues(rt);
    }
  }
}

void readAllStep(JSContext* ctx, JSValueConst holderObj);

JSValue onReadAllChunk(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  auto* st = static_cast<ReadAllState*>(JS_GetOpaque(data[0], g_readAllClassId));
  if (!st) return JS_UNDEFINED;

  bool done = true;
  ScopedValue val(ctx, JS_UNDEFINED);
  if (argc >= 1 && JS_IsObject(argv[0])) {
    ScopedValue d(ctx, JS_GetPropertyStr(ctx, argv[0], "done"));
    done = JS_ToBool(ctx, d.get()) > 0;
    val = ScopedValue(ctx, JS_GetPropertyStr(ctx, argv[0], "value"));
  }

  if (done) {
    st->core->locked = false;
    ScopedValue out(ctx, JS_NewUint8ArrayCopy(ctx, st->accumulated.data(), st->accumulated.size()));
    JSValue arg = out.get();
    ScopedValue r(ctx, JS_Call(ctx, st->resolve, JS_UNDEFINED, 1, &arg));
    return JS_UNDEFINED;
  }

  std::vector<uint8_t> chunk;
  if (extractBytes(ctx, val.get(), chunk)) {
    st->accumulated.insert(st->accumulated.end(), chunk.begin(), chunk.end());
  }
  readAllStep(ctx, data[0]);
  return JS_UNDEFINED;
}

JSValue onReadAllError(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  auto* st = static_cast<ReadAllState*>(JS_GetOpaque(data[0], g_readAllClassId));
  if (!st) return JS_UNDEFINED;
  st->core->locked = false;
  JSValue err = argc >= 1 ? argv[0] : JS_UNDEFINED;
  ScopedValue r(ctx, JS_Call(ctx, st->reject, JS_UNDEFINED, 1, &err));
  return JS_UNDEFINED;
}

void readAllStep(JSContext* ctx, JSValueConst holderObj) {
  auto* st = static_cast<ReadAllState*>(JS_GetOpaque(holderObj, g_readAllClassId));
  if (!st) return;
  ScopedValue p(ctx, coreRead(ctx, st->core));
  ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, p.get(), "then"));
  JSValue hv = holderObj;
  ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onReadAllChunk, 1, 0, 1, &hv));
  ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onReadAllError, 1, 0, 1, &hv));
  JSValue args[2] = {onOk.get(), onErr.get()};
  ScopedValue r(ctx, JS_Call(ctx, thenFn.get(), p.get(), 2, args));
}

}  // namespace

// --- NativeStreamController ---

NativeStreamController::NativeStreamController(std::weak_ptr<void> core)
    : core_(std::move(core)) {}

void NativeStreamController::enqueueBytes(JSContext* ctx, const uint8_t* data, size_t len) {
  if (auto locked = std::static_pointer_cast<StreamCore>(core_.lock())) {
    coreEnqueue(ctx, locked, JS_NewUint8ArrayCopy(ctx, data, len), len);
  }
}

void NativeStreamController::close(JSContext* ctx) {
  if (auto locked = std::static_pointer_cast<StreamCore>(core_.lock())) {
    coreClose(ctx, locked);
  }
}

void NativeStreamController::error(JSContext* ctx, JSValue errVal) {
  if (auto locked = std::static_pointer_cast<StreamCore>(core_.lock())) {
    coreError(ctx, locked, errVal);
  } else {
    JS_FreeValue(ctx, errVal);
  }
}

bool NativeStreamController::isClosedOrErrored() const {
  auto locked = std::static_pointer_cast<StreamCore>(core_.lock());
  return !locked || locked->freed || locked->state != StreamState::Readable;
}

JSValue createNativeReadableStream(JSContext* ctx, NativeStreamSource source,
                                   NativeStreamController* outController) {
  auto core = createCore(ctx);
  core->nativeSource = std::move(source);
  core->hasNativeSource = true;

  if (outController) {
    *outController = NativeStreamController(std::weak_ptr<void>(core));
  }

  ScopedValue proto(ctx, JS_GetClassProto(ctx, g_streamClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_streamClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  auto box = std::make_unique<StreamBox>();
  box->core = std::move(core);
  JS_SetOpaque(obj, box.release());
  return obj;
}

JSValue createBytesReadableStream(JSContext* ctx, const uint8_t* data, size_t len) {
  NativeStreamController ctrl;
  JSValue stream = createNativeReadableStream(ctx, NativeStreamSource{}, &ctrl);
  if (JS_IsException(stream)) return JS_EXCEPTION;
  ctrl.enqueueBytes(ctx, data, len);
  ctrl.close(ctx);
  return stream;
}

bool isReadableStream(JSContext*, JSValueConst val) {
  return JS_GetOpaque(val, g_streamClassId) != nullptr;
}

JSValue readAllReadableStreamBytes(JSContext* ctx, JSValueConst streamVal) {
  auto* box = static_cast<StreamBox*>(JS_GetOpaque(streamVal, g_streamClassId));
  if (!box) return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Expected ReadableStream"));
  if (box->core->locked) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "ReadableStream is locked"));
  }
  box->core->locked = true;

  PromiseCap cap = PromiseCap::create(ctx);
  ScopedValue holder(ctx, JS_NewObjectClass(ctx, g_readAllClassId));
  auto st = std::make_unique<ReadAllState>();
  st->core = box->core;
  st->resolve = cap.resolve.release();
  st->reject = cap.reject.release();
  JS_SetOpaque(holder.get(), st.release());

  readAllStep(ctx, holder.get());
  return cap.promise.release();
}

bool teeReadableStream(JSContext* ctx, JSValueConst streamVal, JSValue& out1, JSValue& out2) {
  auto* box = static_cast<StreamBox*>(JS_GetOpaque2(ctx, streamVal, g_streamClassId));
  if (!box) return false;
  if (box->core->locked) {
    JS_ThrowTypeError(ctx, "ReadableStream is already locked");
    return false;
  }
  box->core->locked = true;

  auto tee = std::make_shared<TeeState>();
  tee->src = box->core;

  NativeStreamSource src1;
  src1.pull = [tee](JSContext* c, NativeStreamController&) { teePull(c, tee); };
  src1.cancel = [tee](JSContext* c, JSValueConst reason) {
    tee->canceled1 = true;
    if (tee->canceled2) {
      ScopedValue r(c, coreCancel(c, tee->src, reason));
    }
  };
  NativeStreamSource src2;
  src2.pull = [tee](JSContext* c, NativeStreamController&) { teePull(c, tee); };
  src2.cancel = [tee](JSContext* c, JSValueConst reason) {
    tee->canceled2 = true;
    if (tee->canceled1) {
      ScopedValue r(c, coreCancel(c, tee->src, reason));
    }
  };

  out1 = createNativeReadableStream(ctx, std::move(src1));
  out2 = createNativeReadableStream(ctx, std::move(src2));
  auto* b1 = static_cast<StreamBox*>(JS_GetOpaque(out1, g_streamClassId));
  auto* b2 = static_cast<StreamBox*>(JS_GetOpaque(out2, g_streamClassId));
  tee->b1 = b1->core;
  tee->b2 = b2->core;
  return true;
}

void installStreams(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  static std::once_flag classIds;
  assignClassIds(classIds, {&g_streamClassId, &g_readerClassId, &g_controllerClassId, &g_asyncIterClassId, &g_teeHolderClassId, &g_readAllClassId});

  JSClassDef sDef{};
  sDef.class_name = "ReadableStream";
  sDef.finalizer = streamFinalizer;
  sDef.gc_mark = streamGcMark;
  JS_NewClass(rt, g_streamClassId, &sDef);

  JSClassDef rDef{};
  rDef.class_name = "ReadableStreamDefaultReader";
  rDef.finalizer = readerFinalizer;
  rDef.gc_mark = readerGcMark;
  JS_NewClass(rt, g_readerClassId, &rDef);

  JSClassDef cDef{};
  cDef.class_name = "ReadableStreamDefaultController";
  cDef.finalizer = controllerFinalizer;
  cDef.gc_mark = controllerGcMark;
  JS_NewClass(rt, g_controllerClassId, &cDef);

  JSClassDef iDef{};
  iDef.class_name = "ReadableStreamAsyncIterator";
  iDef.finalizer = asyncIterFinalizer;
  iDef.gc_mark = asyncIterGcMark;
  JS_NewClass(rt, g_asyncIterClassId, &iDef);

  JSClassDef tDef{};
  tDef.class_name = "TeeHolder";
  tDef.finalizer = teeHolderFinalizer;
  JS_NewClass(rt, g_teeHolderClassId, &tDef);

  JSClassDef raDef{};
  raDef.class_name = "ReadAllState";
  raDef.finalizer = readAllFinalizer;
  JS_NewClass(rt, g_readAllClassId, &raDef);

  // Controller prototype
  ScopedValue ctrlProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, ctrlProto.get(), "desiredSize", ctrlDesiredSize);
  JS_SetPropertyStr(ctx, ctrlProto.get(), "enqueue", JS_NewCFunction(ctx, ctrlEnqueue, "enqueue", 1));
  JS_SetPropertyStr(ctx, ctrlProto.get(), "close", JS_NewCFunction(ctx, ctrlClose, "close", 0));
  JS_SetPropertyStr(ctx, ctrlProto.get(), "error", JS_NewCFunction(ctx, ctrlError, "error", 1));
  JS_SetClassProto(ctx, g_controllerClassId, ctrlProto.release());

  // Reader prototype
  ScopedValue rProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, rProto.get(), "closed", readerClosed);
  JS_SetPropertyStr(ctx, rProto.get(), "read", JS_NewCFunction(ctx, readerRead, "read", 0));
  JS_SetPropertyStr(ctx, rProto.get(), "cancel", JS_NewCFunction(ctx, readerCancel, "cancel", 1));
  JS_SetPropertyStr(ctx, rProto.get(), "releaseLock", JS_NewCFunction(ctx, readerReleaseLock, "releaseLock", 0));
  JS_SetClassProto(ctx, g_readerClassId, rProto.release());

  // AsyncIterator prototype
  ScopedValue iProto(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, iProto.get(), "next", JS_NewCFunction(ctx, asyncIterNext, "next", 0));
  JS_SetPropertyStr(ctx, iProto.get(), "return", JS_NewCFunction(ctx, asyncIterReturn, "return", 1));
  JSAtom asyncIterAtom = symbolAtom(ctx, "asyncIterator");
  JS_SetProperty(ctx, iProto.get(), asyncIterAtom, JS_NewCFunction(ctx, asyncIterSelf, "[Symbol.asyncIterator]", 0));
  JS_SetClassProto(ctx, g_asyncIterClassId, iProto.release());

  // ReadableStream prototype
  ScopedValue sProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, sProto.get(), "locked", streamGetLocked);
  JS_SetPropertyStr(ctx, sProto.get(), "getReader", JS_NewCFunction(ctx, streamGetReader, "getReader", 0));
  JS_SetPropertyStr(ctx, sProto.get(), "cancel", JS_NewCFunction(ctx, streamCancel, "cancel", 1));
  JS_SetPropertyStr(ctx, sProto.get(), "tee", JS_NewCFunction(ctx, streamTee, "tee", 0));
  JS_SetProperty(ctx, sProto.get(), asyncIterAtom,
                 JS_NewCFunction(ctx, streamAsyncIterator, "[Symbol.asyncIterator]", 0));
  JS_FreeAtom(ctx, asyncIterAtom);
  JS_SetClassProto(ctx, g_streamClassId, sProto.dup());

  ScopedValue sCtor(ctx, JS_NewCFunction2(ctx, streamCtor, "ReadableStream", 1,
                                          JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, sCtor.get(), sProto.get());
  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  JS_SetPropertyStr(ctx, global.get(), "ReadableStream", sCtor.release());
}

}  // namespace nodetool::web
