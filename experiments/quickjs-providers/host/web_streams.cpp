#include "web_streams.h"
#include "qjs_util.h"
#include "web_abort.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <deque>
#include <memory>
#include <optional>
#include <utility>
#include <vector>

namespace exp_qjs {
namespace {

// Every core state struct (StreamCore, WritableCore, TransformCore, PipeState)
// is owned by EXACTLY ONE QuickJS core JSObject whose gc_mark marks the core's
// JSValues once and whose finalizer frees them once. All JS-visible wrappers
// (ReadableStream, Reader, Controller, AsyncIterator, WritableStream, Writer,
// TransformStream, etc.) hold a JSValue reference to that single core JSObject
// and mark/free ONLY that JSValue reference, preserving QuickJS's strict
// 1-to-1 refcount / gc_mark invariant.

JSClassID g_streamCoreClassId = 0;
JSClassID g_streamClassId = 0;
JSClassID g_readerClassId = 0;
JSClassID g_controllerClassId = 0;
JSClassID g_asyncIterClassId = 0;
JSClassID g_teeHolderClassId = 0;
JSClassID g_readAllClassId = 0;

JSClassID g_writableCoreClassId = 0;
JSClassID g_writableStreamClassId = 0;
JSClassID g_writerClassId = 0;
JSClassID g_writableCtrlClassId = 0;

JSClassID g_transformCoreClassId = 0;
JSClassID g_transformStreamClassId = 0;
JSClassID g_transformCtrlClassId = 0;

JSClassID g_pipeStateClassId = 0;

struct StreamCore;
struct WritableCore;
struct TransformCore;

void freeJsValRT(JSRuntime* rt, JSValue& v) {
  JSValue tmp = v;
  v = JS_UNDEFINED;
  JS_FreeValueRT(rt, tmp);
}

void silencePromise(JSContext* ctx, JSValueConst promise) {
  if (!JS_IsObject(promise)) return;
  ScopedValue catchFn(ctx, JS_GetPropertyStr(ctx, promise, "catch"));
  if (JS_IsException(catchFn.get())) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return;
  }
  if (!JS_IsFunction(ctx, catchFn.get())) return;
  ScopedValue noop(ctx, JS_NewCFunction(
                            ctx,
                            [](JSContext*, JSValueConst, int, JSValueConst*) -> JSValue {
                              return JS_UNDEFINED;
                            },
                            "", 0));
  JSValue argv[1] = {noop.get()};
  ScopedValue ignored(ctx, JS_Call(ctx, catchFn.get(), promise, 1, argv));
  if (JS_IsException(ignored.get())) {
    JS_FreeValue(ctx, JS_GetException(ctx));
  }
}

bool getThenFn(JSContext* ctx, JSValueConst val, ScopedValue& outThenFn) {
  if (!JS_IsObject(val)) return false;
  ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, val, "then"));
  if (JS_IsException(thenFn.get())) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return false;
  }
  if (!JS_IsFunction(ctx, thenFn.get())) return false;
  outThenFn = std::move(thenFn);
  return true;
}

bool parseQueuingStrategy(JSContext* ctx, JSValueConst strategy, double defaultHwm,
                          double& outHwm, JSValue& outSizeFn) {
  outHwm = defaultHwm;
  outSizeFn = JS_UNDEFINED;
  if (JS_IsUndefined(strategy)) return true;
  if (!JS_IsObject(strategy)) {
    JS_ThrowTypeError(ctx, "Queuing strategy must be an object");
    return false;
  }
  ScopedValue hwmVal(ctx, JS_GetPropertyStr(ctx, strategy, "highWaterMark"));
  if (JS_IsException(hwmVal.get())) return false;
  if (!JS_IsUndefined(hwmVal.get())) {
    double hwm = 0.0;
    if (JS_ToFloat64(ctx, &hwm, hwmVal.get()) < 0) return false;
    if (std::isnan(hwm) || hwm < 0.0) {
      JS_ThrowRangeError(ctx, "highWaterMark must be a non-negative number");
      return false;
    }
    outHwm = hwm;
  }
  ScopedValue sizeVal(ctx, JS_GetPropertyStr(ctx, strategy, "size"));
  if (JS_IsException(sizeVal.get())) return false;
  if (!JS_IsUndefined(sizeVal.get())) {
    if (!JS_IsFunction(ctx, sizeVal.get())) {
      JS_ThrowTypeError(ctx, "Queuing strategy size must be a function");
      return false;
    }
    outSizeFn = sizeVal.release();
  }
  return true;
}

void writableStartErroring(JSContext* ctx, const std::shared_ptr<WritableCore>& core,
                           JSValueConst wCoreObj, JSValue err);

// Shared ownership justification (native-rules #1): TransformCore is owned by
// one JSObject (g_transformCoreClassId) and referenced via std::shared_ptr from
// TransformStreamDefaultController and paired readable/writable cores.
// Back-references to readable/writable cores use std::weak_ptr to remain acyclic.
struct TransformCore {
  std::weak_ptr<StreamCore> readableCore;
  std::weak_ptr<WritableCore> writableCore;

  JSValue transformerObj = JS_UNDEFINED;
  JSValue transformFn = JS_UNDEFINED;
  JSValue flushFn = JS_UNDEFINED;
  JSValue cancelFn = JS_UNDEFINED;
  JSValue controllerObj = JS_UNDEFINED;

  double readableHighWaterMark = 1.0;
  bool freed = false;

  void freeJsValues(JSRuntime* rt) {
    if (freed) return;
    freed = true;
    freeJsValRT(rt, transformerObj);
    freeJsValRT(rt, transformFn);
    freeJsValRT(rt, flushFn);
    freeJsValRT(rt, cancelFn);
    freeJsValRT(rt, controllerObj);
  }

  void markJsValues(JSRuntime* rt, JS_MarkFunc* markFunc) const {
    if (freed) return;
    JS_MarkValue(rt, transformerObj, markFunc);
    JS_MarkValue(rt, transformFn, markFunc);
    JS_MarkValue(rt, flushFn, markFunc);
    JS_MarkValue(rt, cancelFn, markFunc);
    JS_MarkValue(rt, controllerObj, markFunc);
  }
};

struct TransformCoreBox {
  std::shared_ptr<TransformCore> core;
};

// --- ReadableStream Core ---

enum class StreamState {
  Readable,
  Closed,
  Errored,
};

struct ReadReq {
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
};

// Shared ownership justification (native-rules #1): StreamCore is owned by one
// JSObject (g_streamCoreClassId) and held via std::shared_ptr by wrappers and
// std::weak_ptr by NativeStreamController / TransformCore.
struct StreamCore {
  StreamState state = StreamState::Readable;
  std::deque<JSValue> queue;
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

  // Tee source keepalive (non-undefined only on tee branch streams).
  JSValue teeSrcCoreObj = JS_UNDEFINED;

  // TransformStream link (non-null only for a TransformStream's readable side).
  JSValue transformCoreObj = JS_UNDEFINED;
  std::shared_ptr<TransformCore> transformCore;

  // Closed promise capability.
  JSValue closedPromise = JS_UNDEFINED;
  JSValue closedResolve = JS_UNDEFINED;
  JSValue closedReject = JS_UNDEFINED;

  bool locked = false;
  bool pulling = false;
  bool pullAgain = false;
  bool freed = false;

  void freeJsValues(JSRuntime* rt) {
    if (freed) return;
    freed = true;
    auto localQueue = std::move(queue);
    queue.clear();
    for (JSValue v : localQueue) JS_FreeValueRT(rt, v);

    auto localReads = std::move(pendingReads);
    pendingReads.clear();
    for (auto& r : localReads) {
      JS_FreeValueRT(rt, r.resolve);
      JS_FreeValueRT(rt, r.reject);
    }

    freeJsValRT(rt, storedError);
    freeJsValRT(rt, jsSourceObj);
    freeJsValRT(rt, jsPullFn);
    freeJsValRT(rt, jsCancelFn);
    freeJsValRT(rt, controllerObj);
    freeJsValRT(rt, teeSrcCoreObj);
    freeJsValRT(rt, transformCoreObj);
    transformCore.reset();
    freeJsValRT(rt, closedPromise);
    freeJsValRT(rt, closedResolve);
    freeJsValRT(rt, closedReject);
  }

  void markJsValues(JSRuntime* rt, JS_MarkFunc* markFunc) const {
    if (freed) return;
    for (JSValue v : queue) JS_MarkValue(rt, v, markFunc);
    for (const auto& r : pendingReads) {
      JS_MarkValue(rt, r.resolve, markFunc);
      JS_MarkValue(rt, r.reject, markFunc);
    }
    JS_MarkValue(rt, storedError, markFunc);
    JS_MarkValue(rt, jsSourceObj, markFunc);
    JS_MarkValue(rt, jsPullFn, markFunc);
    JS_MarkValue(rt, jsCancelFn, markFunc);
    JS_MarkValue(rt, controllerObj, markFunc);
    JS_MarkValue(rt, teeSrcCoreObj, markFunc);
    JS_MarkValue(rt, transformCoreObj, markFunc);
    JS_MarkValue(rt, closedPromise, markFunc);
    JS_MarkValue(rt, closedResolve, markFunc);
    JS_MarkValue(rt, closedReject, markFunc);
  }
};

struct StreamCoreBox {
  std::shared_ptr<StreamCore> core;
};

struct StreamBox {
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<StreamCore> core;
};

struct ReaderBox {
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<StreamCore> core;
  bool released = false;
};

struct ControllerBox {
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<StreamCore> core;
};

struct AsyncIterBox {
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<StreamCore> core;
  bool released = false;
};

void streamCoreFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<StreamCoreBox*>(JS_GetOpaque(val, g_streamCoreClassId));
  std::unique_ptr<StreamCoreBox> owned(raw);
  if (owned && owned->core) {
    owned->core->freeJsValues(rt);
  }
}

void streamCoreGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<StreamCoreBox*>(JS_GetOpaque(val, g_streamCoreClassId))) {
    if (box->core) box->core->markJsValues(rt, markFunc);
  }
}

JSValue createStreamCoreObj(JSContext* ctx, std::shared_ptr<StreamCore>* outCore = nullptr) {
  auto core = std::make_shared<StreamCore>();
  PromiseCap closed = PromiseCap::create(ctx);
  silencePromise(ctx, closed.promise.get());
  core->closedPromise = closed.promise.release();
  core->closedResolve = closed.resolve.release();
  core->closedReject = closed.reject.release();

  JSValue coreObj = JS_NewObjectClass(ctx, g_streamCoreClassId);
  if (JS_IsException(coreObj)) {
    core->freeJsValues(JS_GetRuntime(ctx));
    return JS_EXCEPTION;
  }
  auto box = std::make_unique<StreamCoreBox>();
  box->core = core;
  JS_SetOpaque(coreObj, box.release());
  if (outCore) *outCore = std::move(core);
  return coreObj;
}

JSValue makeIterResult(JSContext* ctx, JSValue value, bool done) {
  ScopedValue obj(ctx, JS_NewObject(ctx));
  ScopedValue ownedVal(ctx, value);
  JS_SetPropertyStr(ctx, obj.get(), "value", ownedVal.release());
  JS_SetPropertyStr(ctx, obj.get(), "done", JS_NewBool(ctx, done));
  return obj.release();
}

void coreEnqueue(JSContext* ctx, const std::shared_ptr<StreamCore>& core, JSValue chunk) {
  if (!core || core->freed || core->state != StreamState::Readable) {
    JS_FreeValue(ctx, chunk);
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
  } else {
    core->queue.push_back(chunk);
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
  for (JSValue v : core->queue) JS_FreeValue(ctx, v);
  core->queue.clear();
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
  if (auto* box = static_cast<ControllerBox*>(JS_GetOpaque(data[0], g_controllerClassId))) {
    auto core = box->core;
    if (core && !core->freed) {
      core->pulling = false;
      if (core->pullAgain) {
        core->pullAgain = false;
        if (!core->pendingReads.empty()) coreMaybePull(ctx, core);
      }
    }
  }
  return JS_UNDEFINED;
}

JSValue onJsPullRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  if (auto* box = static_cast<ControllerBox*>(JS_GetOpaque(data[0], g_controllerClassId))) {
    auto core = box->core;
    if (core && !core->freed) {
      core->pulling = false;
      coreError(ctx, core, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
    }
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

  ScopedValue thenFn;
  if (getThenFn(ctx, res.get(), thenFn)) {
    JSValue ctrlVal = core->controllerObj;
    ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onJsPullResolved, 0, 0, 1, &ctrlVal));
    ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onJsPullRejected, 1, 0, 1, &ctrlVal));
    JSValue thenArgs[2] = {onOk.get(), onErr.get()};
    ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), res.get(), 2, thenArgs));
    if (JS_IsException(chained.get())) {
      JS_FreeValue(ctx, JS_GetException(ctx));
    }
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
    JSValue chunk = core->queue.front();
    core->queue.pop_front();
    return resolvedPromise(ctx, makeIterResult(ctx, chunk, false));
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
  for (JSValue v : core->queue) JS_FreeValue(ctx, v);
  core->queue.clear();
  coreClose(ctx, core);

  if (core->transformCore) {
    auto tc = core->transformCore;
    if (auto wc = tc->writableCore.lock()) {
      writableStartErroring(ctx, wc, JS_UNDEFINED, JS_DupValue(ctx, reason));
    }
    if (JS_IsFunction(ctx, tc->cancelFn)) {
      JSValue argv[1] = {reason};
      ScopedValue res(ctx, JS_Call(ctx, tc->cancelFn, tc->transformerObj, 1, argv));
      if (JS_IsException(res.get())) {
        return rejectedPromise(ctx, JS_GetException(ctx));
      }
      return resolvedPromise(ctx, res.release());
    }
    return resolvedPromise(ctx, JS_UNDEFINED);
  }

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

// --- ReadableStreamDefaultController ---

void controllerFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<ControllerBox*>(JS_GetOpaque(val, g_controllerClassId));
  std::unique_ptr<ControllerBox> owned(raw);
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
  }
}

void controllerGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<ControllerBox*>(JS_GetOpaque(val, g_controllerClassId))) {
    JS_MarkValue(rt, box->coreObj, markFunc);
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
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
  }
}

void readerGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<ReaderBox*>(JS_GetOpaque(val, g_readerClassId))) {
    JS_MarkValue(rt, box->coreObj, markFunc);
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
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
  }
}

void asyncIterGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<AsyncIterBox*>(JS_GetOpaque(val, g_asyncIterClassId))) {
    JS_MarkValue(rt, box->coreObj, markFunc);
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
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
  }
}

void streamGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<StreamBox*>(JS_GetOpaque(val, g_streamClassId))) {
    JS_MarkValue(rt, box->coreObj, markFunc);
  }
}

JSValue streamCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  std::shared_ptr<StreamCore> core;
  ScopedValue coreObj(ctx, createStreamCoreObj(ctx, &core));
  if (JS_IsException(coreObj.get())) return JS_EXCEPTION;

  // Create controller object.
  ScopedValue ctrlProto(ctx, JS_GetClassProto(ctx, g_controllerClassId));
  ScopedValue ctrlObj(ctx, JS_NewObjectProtoClass(ctx, ctrlProto.get(), g_controllerClassId));
  if (JS_IsException(ctrlObj.get())) return JS_EXCEPTION;
  auto cbox = std::make_unique<ControllerBox>();
  cbox->coreObj = coreObj.dup();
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
  if (!JS_IsObject(proto.get())) {
    proto = ScopedValue(ctx, JS_GetClassProto(ctx, g_streamClassId));
  }
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_streamClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  auto box = std::make_unique<StreamBox>();
  box->coreObj = coreObj.release();
  box->core = std::move(core);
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
  if (JS_IsException(obj)) {
    box->core->locked = false;
    return JS_EXCEPTION;
  }
  auto rbox = std::make_unique<ReaderBox>();
  rbox->coreObj = JS_DupValue(ctx, box->coreObj);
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
  if (JS_IsException(obj)) {
    box->core->locked = false;
    return JS_EXCEPTION;
  }
  auto ibox = std::make_unique<AsyncIterBox>();
  ibox->coreObj = JS_DupValue(ctx, box->coreObj);
  ibox->core = box->core;
  JS_SetOpaque(obj, ibox.release());
  return obj;
}

// --- Native tee() ---

// Shared ownership justification (native-rules #1): both branch streams' pull
// and cancel callbacks share this TeeState to coordinate pulling from the
// source stream and cancelling only when both branches cancel. Back-references
// use std::weak_ptr while each branch's StreamCore::teeSrcCoreObj keeps src alive.
struct TeeState {
  std::weak_ptr<StreamCore> src;
  std::weak_ptr<StreamCore> b1;
  std::weak_ptr<StreamCore> b2;
  bool canceled1 = false;
  bool canceled2 = false;
  bool reading = false;
};

struct TeeHolder {
  std::shared_ptr<TeeState> tee;
};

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
    if (auto src = tee->src.lock()) src->locked = false;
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
  auto src = tee->src.lock();
  if (!src || src->freed) return;
  tee->reading = true;
  ScopedValue readP(ctx, coreRead(ctx, src));
  ScopedValue thenFn;
  if (!getThenFn(ctx, readP.get(), thenFn)) {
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
  if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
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
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<StreamCore> core;
  std::vector<uint8_t> accumulated;
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
};

void readAllFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<ReadAllState*>(JS_GetOpaque(val, g_readAllClassId));
  std::unique_ptr<ReadAllState> owned(raw);
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
    freeJsValRT(rt, owned->resolve);
    freeJsValRT(rt, owned->reject);
  }
}

void readAllGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* st = static_cast<ReadAllState*>(JS_GetOpaque(val, g_readAllClassId))) {
    JS_MarkValue(rt, st->coreObj, markFunc);
    JS_MarkValue(rt, st->resolve, markFunc);
    JS_MarkValue(rt, st->reject, markFunc);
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
  ScopedValue thenFn;
  if (!getThenFn(ctx, p.get(), thenFn)) return;
  JSValue hv = holderObj;
  ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onReadAllChunk, 1, 0, 1, &hv));
  ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onReadAllError, 1, 0, 1, &hv));
  JSValue args[2] = {onOk.get(), onErr.get()};
  ScopedValue r(ctx, JS_Call(ctx, thenFn.get(), p.get(), 2, args));
  if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
}

// --- WritableStream / WritableStreamDefaultController / WritableStreamDefaultWriter ---

enum class WritableState {
  Writable,
  Erroring,
  Errored,
  Closed,
};

enum class WriteOpKind {
  Write,
  Close,
};

struct WriteReq {
  WriteOpKind kind = WriteOpKind::Write;
  JSValue chunk = JS_UNDEFINED;
  double chunkSize = 1.0;
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
};

struct AbortReq {
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
};

// Shared ownership justification (native-rules #1): WritableCore is owned by
// one JSObject (g_writableCoreClassId) and referenced via std::shared_ptr from
// WritableStream, DefaultWriter, and DefaultController wrappers.
struct WritableCore {
  WritableState state = WritableState::Writable;
  std::deque<WriteReq> pendingOps;
  bool inFlight = false;
  std::optional<WriteReq> inFlightOp;

  std::deque<AbortReq> pendingAborts;
  bool hasAbortReason = false;
  JSValue abortReason = JS_UNDEFINED;
  bool abortInFlight = false;

  JSValue storedError = JS_UNDEFINED;

  // JS underlying sink callbacks (if created via `new WritableStream(...)`).
  JSValue jsSinkObj = JS_UNDEFINED;
  JSValue jsWriteFn = JS_UNDEFINED;
  JSValue jsCloseFn = JS_UNDEFINED;
  JSValue jsAbortFn = JS_UNDEFINED;
  JSValue controllerObj = JS_UNDEFINED;
  JSValue sizeFn = JS_UNDEFINED;

  // TransformStream link (non-null only for a TransformStream's writable side).
  JSValue transformCoreObj = JS_UNDEFINED;
  std::shared_ptr<TransformCore> transformCore;

  // Ready promise capability.
  JSValue readyPromise = JS_UNDEFINED;
  JSValue readyResolve = JS_UNDEFINED;
  JSValue readyReject = JS_UNDEFINED;
  bool readySettled = false;

  // Closed promise capability.
  JSValue closedPromise = JS_UNDEFINED;
  JSValue closedResolve = JS_UNDEFINED;
  JSValue closedReject = JS_UNDEFINED;
  bool closedSettled = false;

  double highWaterMark = 1.0;
  double queueTotalSize = 0.0;
  bool locked = false;
  bool started = false;
  bool closeRequested = false;
  bool freed = false;

  void freeJsValues(JSRuntime* rt) {
    if (freed) return;
    freed = true;

    auto localOps = std::move(pendingOps);
    pendingOps.clear();
    for (auto& op : localOps) {
      JS_FreeValueRT(rt, op.chunk);
      JS_FreeValueRT(rt, op.resolve);
      JS_FreeValueRT(rt, op.reject);
    }

    if (inFlightOp.has_value()) {
      WriteReq op = *inFlightOp;
      inFlightOp.reset();
      JS_FreeValueRT(rt, op.chunk);
      JS_FreeValueRT(rt, op.resolve);
      JS_FreeValueRT(rt, op.reject);
    }

    auto localAborts = std::move(pendingAborts);
    pendingAborts.clear();
    for (auto& a : localAborts) {
      JS_FreeValueRT(rt, a.resolve);
      JS_FreeValueRT(rt, a.reject);
    }

    freeJsValRT(rt, abortReason);
    freeJsValRT(rt, storedError);
    freeJsValRT(rt, jsSinkObj);
    freeJsValRT(rt, jsWriteFn);
    freeJsValRT(rt, jsCloseFn);
    freeJsValRT(rt, jsAbortFn);
    freeJsValRT(rt, controllerObj);
    freeJsValRT(rt, sizeFn);
    freeJsValRT(rt, transformCoreObj);
    transformCore.reset();
    freeJsValRT(rt, readyPromise);
    freeJsValRT(rt, readyResolve);
    freeJsValRT(rt, readyReject);
    freeJsValRT(rt, closedPromise);
    freeJsValRT(rt, closedResolve);
    freeJsValRT(rt, closedReject);
  }

  void markJsValues(JSRuntime* rt, JS_MarkFunc* markFunc) const {
    if (freed) return;
    for (const auto& op : pendingOps) {
      JS_MarkValue(rt, op.chunk, markFunc);
      JS_MarkValue(rt, op.resolve, markFunc);
      JS_MarkValue(rt, op.reject, markFunc);
    }
    if (inFlightOp.has_value()) {
      JS_MarkValue(rt, inFlightOp->chunk, markFunc);
      JS_MarkValue(rt, inFlightOp->resolve, markFunc);
      JS_MarkValue(rt, inFlightOp->reject, markFunc);
    }
    for (const auto& a : pendingAborts) {
      JS_MarkValue(rt, a.resolve, markFunc);
      JS_MarkValue(rt, a.reject, markFunc);
    }
    JS_MarkValue(rt, abortReason, markFunc);
    JS_MarkValue(rt, storedError, markFunc);
    JS_MarkValue(rt, jsSinkObj, markFunc);
    JS_MarkValue(rt, jsWriteFn, markFunc);
    JS_MarkValue(rt, jsCloseFn, markFunc);
    JS_MarkValue(rt, jsAbortFn, markFunc);
    JS_MarkValue(rt, controllerObj, markFunc);
    JS_MarkValue(rt, sizeFn, markFunc);
    JS_MarkValue(rt, transformCoreObj, markFunc);
    JS_MarkValue(rt, readyPromise, markFunc);
    JS_MarkValue(rt, readyResolve, markFunc);
    JS_MarkValue(rt, readyReject, markFunc);
    JS_MarkValue(rt, closedPromise, markFunc);
    JS_MarkValue(rt, closedResolve, markFunc);
    JS_MarkValue(rt, closedReject, markFunc);
  }
};

struct WritableCoreBox {
  std::shared_ptr<WritableCore> core;
};

struct WritableStreamBox {
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<WritableCore> core;
};

struct WriterBox {
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<WritableCore> core;
  bool released = false;
  JSValue releasedReady = JS_UNDEFINED;
  JSValue releasedClosed = JS_UNDEFINED;
};

struct WritableControllerBox {
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<WritableCore> core;
};

void writableCoreFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<WritableCoreBox*>(JS_GetOpaque(val, g_writableCoreClassId));
  std::unique_ptr<WritableCoreBox> owned(raw);
  if (owned && owned->core) {
    owned->core->freeJsValues(rt);
  }
}

void writableCoreGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<WritableCoreBox*>(JS_GetOpaque(val, g_writableCoreClassId))) {
    if (box->core) box->core->markJsValues(rt, markFunc);
  }
}

JSValue createWritableCoreObj(JSContext* ctx, double hwm, JSValue sizeFn,
                              std::shared_ptr<WritableCore>* outCore = nullptr) {
  auto core = std::make_shared<WritableCore>();
  core->highWaterMark = hwm;
  core->sizeFn = sizeFn;

  PromiseCap ready = PromiseCap::create(ctx);
  silencePromise(ctx, ready.promise.get());
  core->readyPromise = ready.promise.release();
  core->readyResolve = ready.resolve.release();
  core->readyReject = ready.reject.release();
  core->readySettled = false;

  PromiseCap closed = PromiseCap::create(ctx);
  silencePromise(ctx, closed.promise.get());
  core->closedPromise = closed.promise.release();
  core->closedResolve = closed.resolve.release();
  core->closedReject = closed.reject.release();
  core->closedSettled = false;

  JSValue wCoreObj = JS_NewObjectClass(ctx, g_writableCoreClassId);
  if (JS_IsException(wCoreObj)) {
    core->freeJsValues(JS_GetRuntime(ctx));
    return JS_EXCEPTION;
  }
  auto box = std::make_unique<WritableCoreBox>();
  box->core = core;
  JS_SetOpaque(wCoreObj, box.release());
  if (outCore) *outCore = std::move(core);
  return wCoreObj;
}

void writableResetReadyPending(JSContext* ctx, const std::shared_ptr<WritableCore>& core) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  freeJsValRT(rt, core->readyPromise);
  freeJsValRT(rt, core->readyResolve);
  freeJsValRT(rt, core->readyReject);
  PromiseCap ready = PromiseCap::create(ctx);
  silencePromise(ctx, ready.promise.get());
  core->readyPromise = ready.promise.release();
  core->readyResolve = ready.resolve.release();
  core->readyReject = ready.reject.release();
  core->readySettled = false;
}

void writableRejectReady(JSContext* ctx, const std::shared_ptr<WritableCore>& core, JSValueConst err) {
  if (!core || core->freed) return;
  if (core->readySettled) {
    writableResetReadyPending(ctx, core);
  }
  core->readySettled = true;
  JSValue argv[1] = {err};
  ScopedValue r(ctx, JS_Call(ctx, core->readyReject, JS_UNDEFINED, 1, argv));
  if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
}

void writableUpdateReady(JSContext* ctx, const std::shared_ptr<WritableCore>& core) {
  if (!core || core->freed || core->state != WritableState::Writable) return;
  const double desired = core->highWaterMark - core->queueTotalSize;
  if (core->started && desired > 0.0) {
    if (!core->readySettled) {
      core->readySettled = true;
      JSValue undef = JS_UNDEFINED;
      ScopedValue r(ctx, JS_Call(ctx, core->readyResolve, JS_UNDEFINED, 1, &undef));
      if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
    }
  } else {
    if (core->readySettled) {
      writableResetReadyPending(ctx, core);
    }
  }
}

JSValue transformDoWrite(JSContext* ctx, const std::shared_ptr<TransformCore>& tc, JSValueConst chunk);
JSValue transformDoClose(JSContext* ctx, const std::shared_ptr<TransformCore>& tc);
JSValue transformDoAbort(JSContext* ctx, const std::shared_ptr<TransformCore>& tc, JSValueConst reason);

void writableAdvanceQueue(JSContext* ctx, const std::shared_ptr<WritableCore>& core, JSValueConst wCoreObj);
void writableFinishErroring(JSContext* ctx, const std::shared_ptr<WritableCore>& core, JSValueConst wCoreObj);

void writableCompleteErroring(JSContext* ctx, const std::shared_ptr<WritableCore>& core,
                              bool abortFailed, JSValue abortErr) {
  ScopedValue ownedAbortErr(ctx, abortErr);
  if (!core || core->freed) return;
  core->abortInFlight = false;
  core->state = WritableState::Errored;

  if (!core->closedSettled) {
    core->closedSettled = true;
    JSValue argv[1] = {core->storedError};
    ScopedValue r(ctx, JS_Call(ctx, core->closedReject, JS_UNDEFINED, 1, argv));
    if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
  }

  auto aborts = std::move(core->pendingAborts);
  core->pendingAborts.clear();
  for (auto& a : aborts) {
    if (abortFailed) {
      JSValue argv[1] = {ownedAbortErr.get()};
      ScopedValue r(ctx, JS_Call(ctx, a.reject, JS_UNDEFINED, 1, argv));
      if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
    } else {
      JSValue undef = JS_UNDEFINED;
      ScopedValue r(ctx, JS_Call(ctx, a.resolve, JS_UNDEFINED, 1, &undef));
      if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
    }
    JS_FreeValue(ctx, a.resolve);
    JS_FreeValue(ctx, a.reject);
  }
}

JSValue onWritableAbortResolved(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* box = static_cast<WritableCoreBox*>(JS_GetOpaque(data[0], g_writableCoreClassId))) {
    writableCompleteErroring(ctx, box->core, false, JS_UNDEFINED);
  }
  return JS_UNDEFINED;
}

JSValue onWritableAbortRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  if (auto* box = static_cast<WritableCoreBox*>(JS_GetOpaque(data[0], g_writableCoreClassId))) {
    JSValue err = argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED;
    writableCompleteErroring(ctx, box->core, true, err);
  }
  return JS_UNDEFINED;
}

void writableFinishErroring(JSContext* ctx, const std::shared_ptr<WritableCore>& core, JSValueConst wCoreObj) {
  if (!core || core->freed || core->state != WritableState::Erroring ||
      core->inFlight || core->abortInFlight) {
    return;
  }

  auto ops = std::move(core->pendingOps);
  core->pendingOps.clear();
  core->queueTotalSize = 0.0;
  for (auto& op : ops) {
    JS_FreeValue(ctx, op.chunk);
    JSValue argv[1] = {core->storedError};
    ScopedValue r(ctx, JS_Call(ctx, op.reject, JS_UNDEFINED, 1, argv));
    if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
    JS_FreeValue(ctx, op.resolve);
    JS_FreeValue(ctx, op.reject);
  }

  if (core->hasAbortReason) {
    core->abortInFlight = true;
    JSValue res = JS_UNDEFINED;
    if (core->transformCore) {
      res = transformDoAbort(ctx, core->transformCore, core->abortReason);
    } else if (JS_IsFunction(ctx, core->jsAbortFn)) {
      JSValue argv[1] = {core->abortReason};
      res = JS_Call(ctx, core->jsAbortFn, core->jsSinkObj, 1, argv);
    }
    ScopedValue ownedRes(ctx, res);
    if (JS_IsException(ownedRes.get())) {
      writableCompleteErroring(ctx, core, true, JS_GetException(ctx));
      return;
    }
    ScopedValue thenFn;
    if (getThenFn(ctx, ownedRes.get(), thenFn) && !JS_IsUndefined(wCoreObj)) {
      JSValue hv = wCoreObj;
      ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onWritableAbortResolved, 0, 0, 1, &hv));
      ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onWritableAbortRejected, 1, 0, 1, &hv));
      JSValue thenArgs[2] = {onOk.get(), onErr.get()};
      ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), ownedRes.get(), 2, thenArgs));
      if (JS_IsException(chained.get())) {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
      return;
    }
    writableCompleteErroring(ctx, core, false, JS_UNDEFINED);
    return;
  }

  writableCompleteErroring(ctx, core, false, JS_UNDEFINED);
}

void writableStartErroring(JSContext* ctx, const std::shared_ptr<WritableCore>& core,
                           JSValueConst wCoreObj, JSValue err) {
  if (!core || core->freed || core->state != WritableState::Writable) {
    JS_FreeValue(ctx, err);
    return;
  }
  core->state = WritableState::Erroring;
  core->storedError = err;
  writableRejectReady(ctx, core, core->storedError);
  if (!core->inFlight) {
    writableFinishErroring(ctx, core, wCoreObj);
  }
}

void writableFinishInFlightOk(JSContext* ctx, const std::shared_ptr<WritableCore>& core,
                              JSValueConst wCoreObj) {
  if (!core || core->freed || !core->inFlight || !core->inFlightOp.has_value()) return;
  WriteReq op = *core->inFlightOp;
  core->inFlightOp.reset();
  core->inFlight = false;

  if (op.kind == WriteOpKind::Write) {
    core->queueTotalSize = std::max(0.0, core->queueTotalSize - op.chunkSize);
    JS_FreeValue(ctx, op.chunk);
    JSValue undef = JS_UNDEFINED;
    {
      ScopedValue r(ctx, JS_Call(ctx, op.resolve, JS_UNDEFINED, 1, &undef));
      if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
    }
    JS_FreeValue(ctx, op.resolve);
    JS_FreeValue(ctx, op.reject);

    writableUpdateReady(ctx, core);
    if (core->state == WritableState::Erroring) {
      writableFinishErroring(ctx, core, wCoreObj);
    }
    return;
  }

  // WriteOpKind::Close
  JS_FreeValue(ctx, op.chunk);
  if (core->state == WritableState::Erroring) {
    JSValue argv[1] = {core->storedError};
    {
      ScopedValue r(ctx, JS_Call(ctx, op.reject, JS_UNDEFINED, 1, argv));
      if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
    }
    JS_FreeValue(ctx, op.resolve);
    JS_FreeValue(ctx, op.reject);
    writableFinishErroring(ctx, core, wCoreObj);
    return;
  }

  if (core->transformCore) {
    if (auto rc = core->transformCore->readableCore.lock()) {
      coreClose(ctx, rc);
    }
  }
  core->state = WritableState::Closed;
  JSValue undef = JS_UNDEFINED;
  {
    ScopedValue r(ctx, JS_Call(ctx, op.resolve, JS_UNDEFINED, 1, &undef));
    if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
  }
  JS_FreeValue(ctx, op.resolve);
  JS_FreeValue(ctx, op.reject);

  if (!core->closedSettled) {
    core->closedSettled = true;
    ScopedValue r(ctx, JS_Call(ctx, core->closedResolve, JS_UNDEFINED, 1, &undef));
    if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
  }
}

void writableFinishInFlightErr(JSContext* ctx, const std::shared_ptr<WritableCore>& core,
                               JSValueConst wCoreObj, JSValue err) {
  ScopedValue ownedErr(ctx, err);
  if (!core || core->freed || !core->inFlight || !core->inFlightOp.has_value()) return;
  WriteReq op = *core->inFlightOp;
  core->inFlightOp.reset();
  core->inFlight = false;

  if (op.kind == WriteOpKind::Write) {
    core->queueTotalSize = std::max(0.0, core->queueTotalSize - op.chunkSize);
  }
  JS_FreeValue(ctx, op.chunk);
  {
    JSValue argv[1] = {ownedErr.get()};
    ScopedValue r(ctx, JS_Call(ctx, op.reject, JS_UNDEFINED, 1, argv));
    if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
  }
  JS_FreeValue(ctx, op.resolve);
  JS_FreeValue(ctx, op.reject);

  if (core->transformCore) {
    if (auto rc = core->transformCore->readableCore.lock()) {
      coreError(ctx, rc, JS_DupValue(ctx, ownedErr.get()));
    }
  }

  if (core->state == WritableState::Writable) {
    writableStartErroring(ctx, core, wCoreObj, ownedErr.dup());
  } else if (core->state == WritableState::Erroring) {
    writableFinishErroring(ctx, core, wCoreObj);
  }
}

JSValue onWritableOpResolved(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* box = static_cast<WritableCoreBox*>(JS_GetOpaque(data[0], g_writableCoreClassId))) {
    auto core = box->core;
    writableFinishInFlightOk(ctx, core, data[0]);
    writableAdvanceQueue(ctx, core, data[0]);
  }
  return JS_UNDEFINED;
}

JSValue onWritableOpRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  if (auto* box = static_cast<WritableCoreBox*>(JS_GetOpaque(data[0], g_writableCoreClassId))) {
    auto core = box->core;
    JSValue err = argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED;
    writableFinishInFlightErr(ctx, core, data[0], err);
  }
  return JS_UNDEFINED;
}

void writableAdvanceQueue(JSContext* ctx, const std::shared_ptr<WritableCore>& core, JSValueConst wCoreObj) {
  while (core && !core->freed) {
    if (!core->started || core->inFlight) return;
    if (core->state == WritableState::Erroring) {
      writableFinishErroring(ctx, core, wCoreObj);
      return;
    }
    if (core->state != WritableState::Writable) return;
    if (core->pendingOps.empty()) return;

    WriteReq op = core->pendingOps.front();
    core->pendingOps.pop_front();
    core->inFlight = true;
    core->inFlightOp = op;

    JSValue res = JS_UNDEFINED;
    if (op.kind == WriteOpKind::Write) {
      if (core->transformCore) {
        res = transformDoWrite(ctx, core->transformCore, op.chunk);
      } else if (JS_IsFunction(ctx, core->jsWriteFn)) {
        JSValue argv[2] = {op.chunk, core->controllerObj};
        res = JS_Call(ctx, core->jsWriteFn, core->jsSinkObj, 2, argv);
      }
    } else {
      if (core->transformCore) {
        res = transformDoClose(ctx, core->transformCore);
      } else if (JS_IsFunction(ctx, core->jsCloseFn)) {
        res = JS_Call(ctx, core->jsCloseFn, core->jsSinkObj, 0, nullptr);
      }
    }

    ScopedValue ownedRes(ctx, res);
    if (JS_IsException(ownedRes.get())) {
      writableFinishInFlightErr(ctx, core, wCoreObj, JS_GetException(ctx));
      return;
    }

    ScopedValue thenFn;
    if (getThenFn(ctx, ownedRes.get(), thenFn)) {
      JSValue hv = wCoreObj;
      ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onWritableOpResolved, 0, 0, 1, &hv));
      ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onWritableOpRejected, 1, 0, 1, &hv));
      JSValue thenArgs[2] = {onOk.get(), onErr.get()};
      ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), ownedRes.get(), 2, thenArgs));
      if (JS_IsException(chained.get())) {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
      return;
    }

    writableFinishInFlightOk(ctx, core, wCoreObj);
  }
}

JSValue writableWrite(JSContext* ctx, const std::shared_ptr<WritableCore>& core,
                      JSValueConst wCoreObj, JSValueConst chunk) {
  if (!core || core->freed) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "WritableStream is closed"));
  }
  if (core->state == WritableState::Errored || core->state == WritableState::Erroring) {
    return rejectedPromise(ctx, JS_DupValue(ctx, core->storedError));
  }
  if (core->state == WritableState::Closed || core->closeRequested) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError",
                                               "Cannot write to a closing or closed WritableStream"));
  }

  double chunkSize = 1.0;
  if (JS_IsFunction(ctx, core->sizeFn)) {
    JSValue argv[1] = {chunk};
    ScopedValue szVal(ctx, JS_Call(ctx, core->sizeFn, JS_UNDEFINED, 1, argv));
    if (JS_IsException(szVal.get())) {
      JSValue err = JS_GetException(ctx);
      writableStartErroring(ctx, core, wCoreObj, JS_DupValue(ctx, err));
      return rejectedPromise(ctx, err);
    }
    if (JS_ToFloat64(ctx, &chunkSize, szVal.get()) < 0) {
      JSValue err = JS_GetException(ctx);
      writableStartErroring(ctx, core, wCoreObj, JS_DupValue(ctx, err));
      return rejectedPromise(ctx, err);
    }
    if (std::isnan(chunkSize) || chunkSize < 0.0 || std::isinf(chunkSize)) {
      JSValue err = makeNamedError(ctx, "RangeError", "Invalid chunk size");
      writableStartErroring(ctx, core, wCoreObj, JS_DupValue(ctx, err));
      return rejectedPromise(ctx, err);
    }
  }

  PromiseCap cap = PromiseCap::create(ctx);
  core->pendingOps.push_back(WriteReq{
      WriteOpKind::Write,
      JS_DupValue(ctx, chunk),
      chunkSize,
      cap.resolve.release(),
      cap.reject.release(),
  });
  core->queueTotalSize += chunkSize;
  writableUpdateReady(ctx, core);
  writableAdvanceQueue(ctx, core, wCoreObj);
  return cap.promise.release();
}

JSValue writableClose(JSContext* ctx, const std::shared_ptr<WritableCore>& core, JSValueConst wCoreObj) {
  if (!core || core->freed) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "WritableStream is closed"));
  }
  if (core->state == WritableState::Closed || core->closeRequested) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError",
                                               "WritableStream is already closing or closed"));
  }
  if (core->state == WritableState::Errored || core->state == WritableState::Erroring) {
    return rejectedPromise(ctx, JS_DupValue(ctx, core->storedError));
  }

  core->closeRequested = true;
  PromiseCap cap = PromiseCap::create(ctx);
  core->pendingOps.push_back(WriteReq{
      WriteOpKind::Close,
      JS_UNDEFINED,
      0.0,
      cap.resolve.release(),
      cap.reject.release(),
  });
  writableAdvanceQueue(ctx, core, wCoreObj);
  return cap.promise.release();
}

JSValue writableAbort(JSContext* ctx, const std::shared_ptr<WritableCore>& core,
                      JSValueConst wCoreObj, JSValueConst reason) {
  if (!core || core->freed || core->state == WritableState::Closed) {
    return resolvedPromise(ctx, JS_UNDEFINED);
  }
  if (core->state == WritableState::Errored) {
    return rejectedPromise(ctx, JS_DupValue(ctx, core->storedError));
  }

  PromiseCap cap = PromiseCap::create(ctx);
  core->pendingAborts.push_back(AbortReq{cap.resolve.release(), cap.reject.release()});
  if (!core->hasAbortReason) {
    core->hasAbortReason = true;
    core->abortReason = JS_DupValue(ctx, reason);
  }

  if (core->state == WritableState::Writable) {
    writableStartErroring(ctx, core, wCoreObj, JS_DupValue(ctx, reason));
  } else if (core->state == WritableState::Erroring && !core->inFlight && !core->abortInFlight) {
    writableFinishErroring(ctx, core, wCoreObj);
  }
  return cap.promise.release();
}

JSValue onWritableStartResolved(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* box = static_cast<WritableCoreBox*>(JS_GetOpaque(data[0], g_writableCoreClassId))) {
    auto core = box->core;
    if (core && !core->freed) {
      core->started = true;
      writableUpdateReady(ctx, core);
      writableAdvanceQueue(ctx, core, data[0]);
    }
  }
  return JS_UNDEFINED;
}

JSValue onWritableStartRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  if (auto* box = static_cast<WritableCoreBox*>(JS_GetOpaque(data[0], g_writableCoreClassId))) {
    JSValue err = argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED;
    writableStartErroring(ctx, box->core, data[0], err);
  }
  return JS_UNDEFINED;
}

// --- WritableStreamDefaultController ---

void writableCtrlFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<WritableControllerBox*>(JS_GetOpaque(val, g_writableCtrlClassId));
  std::unique_ptr<WritableControllerBox> owned(raw);
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
  }
}

void writableCtrlGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<WritableControllerBox*>(JS_GetOpaque(val, g_writableCtrlClassId))) {
    JS_MarkValue(rt, box->coreObj, markFunc);
  }
}

JSValue writableCtrlError(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<WritableControllerBox*>(JS_GetOpaque2(ctx, self, g_writableCtrlClassId));
  if (!box) return JS_EXCEPTION;
  writableStartErroring(ctx, box->core, box->coreObj, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
  return JS_UNDEFINED;
}

// --- WritableStreamDefaultWriter ---

void writerFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<WriterBox*>(JS_GetOpaque(val, g_writerClassId));
  std::unique_ptr<WriterBox> owned(raw);
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
    freeJsValRT(rt, owned->releasedReady);
    freeJsValRT(rt, owned->releasedClosed);
  }
}

void writerGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<WriterBox*>(JS_GetOpaque(val, g_writerClassId))) {
    JS_MarkValue(rt, box->coreObj, markFunc);
    JS_MarkValue(rt, box->releasedReady, markFunc);
    JS_MarkValue(rt, box->releasedClosed, markFunc);
  }
}

JSValue writerWrite(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<WriterBox*>(JS_GetOpaque2(ctx, self, g_writerClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Writer has been released"));
  }
  return writableWrite(ctx, box->core, box->coreObj, argc >= 1 ? argv[0] : JS_UNDEFINED);
}

JSValue writerClose(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<WriterBox*>(JS_GetOpaque2(ctx, self, g_writerClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Writer has been released"));
  }
  return writableClose(ctx, box->core, box->coreObj);
}

JSValue writerAbort(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<WriterBox*>(JS_GetOpaque2(ctx, self, g_writerClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Writer has been released"));
  }
  return writableAbort(ctx, box->core, box->coreObj, argc >= 1 ? argv[0] : JS_UNDEFINED);
}

JSValue writerReleaseLock(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<WriterBox*>(JS_GetOpaque2(ctx, self, g_writerClassId));
  if (!box) return JS_EXCEPTION;
  if (!box->released) {
    box->released = true;
    if (box->core) {
      box->core->locked = false;
      JSValue rr = rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Writer has been released"));
      silencePromise(ctx, rr);
      box->releasedReady = rr;
      if (box->core->state == WritableState::Closed || box->core->state == WritableState::Errored) {
        box->releasedClosed = JS_DupValue(ctx, box->core->closedPromise);
      } else {
        JSValue rc = rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Writer has been released"));
        silencePromise(ctx, rc);
        box->releasedClosed = rc;
      }
    }
  }
  return JS_UNDEFINED;
}

JSValue writerGetReady(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<WriterBox*>(JS_GetOpaque2(ctx, self, g_writerClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return JS_DupValue(ctx, box->releasedReady);
  }
  return JS_DupValue(ctx, box->core->readyPromise);
}

JSValue writerGetClosed(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<WriterBox*>(JS_GetOpaque2(ctx, self, g_writerClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return JS_DupValue(ctx, box->releasedClosed);
  }
  return JS_DupValue(ctx, box->core->closedPromise);
}

JSValue writerGetDesiredSize(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<WriterBox*>(JS_GetOpaque2(ctx, self, g_writerClassId));
  if (!box) return JS_EXCEPTION;
  if (box->released) {
    return JS_ThrowTypeError(ctx, "Writer has been released");
  }
  if (box->core->state == WritableState::Errored || box->core->state == WritableState::Erroring) {
    return JS_NULL;
  }
  if (box->core->state == WritableState::Closed) {
    return JS_NewInt32(ctx, 0);
  }
  return JS_NewFloat64(ctx, box->core->highWaterMark - box->core->queueTotalSize);
}

// --- WritableStream ---

void writableStreamFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<WritableStreamBox*>(JS_GetOpaque(val, g_writableStreamClassId));
  std::unique_ptr<WritableStreamBox> owned(raw);
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
  }
}

void writableStreamGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<WritableStreamBox*>(JS_GetOpaque(val, g_writableStreamClassId))) {
    JS_MarkValue(rt, box->coreObj, markFunc);
  }
}

JSValue writableStreamCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  JSValueConst sinkArg = argc >= 1 ? argv[0] : JS_UNDEFINED;
  JSValueConst stratArg = argc >= 2 ? argv[1] : JS_UNDEFINED;

  if (!JS_IsUndefined(sinkArg) && !JS_IsObject(sinkArg)) {
    return JS_ThrowTypeError(ctx, "WritableStream underlyingSink must be an object");
  }

  double hwm = 1.0;
  JSValue sizeFn = JS_UNDEFINED;
  if (!parseQueuingStrategy(ctx, stratArg, 1.0, hwm, sizeFn)) {
    return JS_EXCEPTION;
  }
  ScopedValue ownedSizeFn(ctx, sizeFn);

  ScopedValue startFn(ctx, JS_UNDEFINED);
  ScopedValue writeFn(ctx, JS_UNDEFINED);
  ScopedValue closeFn(ctx, JS_UNDEFINED);
  ScopedValue abortFn(ctx, JS_UNDEFINED);

  if (JS_IsObject(sinkArg)) {
    auto getOptFn = [&](const char* name, ScopedValue& out) -> bool {
      ScopedValue v(ctx, JS_GetPropertyStr(ctx, sinkArg, name));
      if (JS_IsException(v.get())) return false;
      if (!JS_IsUndefined(v.get()) && !JS_IsFunction(ctx, v.get())) {
        JS_ThrowTypeError(ctx, "WritableStream underlyingSink.%s must be a function", name);
        return false;
      }
      out = std::move(v);
      return true;
    };
    if (!getOptFn("start", startFn) || !getOptFn("write", writeFn) ||
        !getOptFn("close", closeFn) || !getOptFn("abort", abortFn)) {
      return JS_EXCEPTION;
    }
  }

  std::shared_ptr<WritableCore> core;
  ScopedValue wCoreObj(ctx, createWritableCoreObj(ctx, hwm, ownedSizeFn.release(), &core));
  if (JS_IsException(wCoreObj.get())) return JS_EXCEPTION;

  if (JS_IsObject(sinkArg)) {
    core->jsSinkObj = JS_DupValue(ctx, sinkArg);
    core->jsWriteFn = writeFn.release();
    core->jsCloseFn = closeFn.release();
    core->jsAbortFn = abortFn.release();
  }

  ScopedValue ctrlProto(ctx, JS_GetClassProto(ctx, g_writableCtrlClassId));
  ScopedValue ctrlObj(ctx, JS_NewObjectProtoClass(ctx, ctrlProto.get(), g_writableCtrlClassId));
  if (JS_IsException(ctrlObj.get())) return JS_EXCEPTION;
  auto cbox = std::make_unique<WritableControllerBox>();
  cbox->coreObj = wCoreObj.dup();
  cbox->core = core;
  JS_SetOpaque(ctrlObj.get(), cbox.release());
  core->controllerObj = ctrlObj.release();

  if (JS_IsFunction(ctx, startFn.get())) {
    JSValue callArgs[1] = {core->controllerObj};
    ScopedValue startRes(ctx, JS_Call(ctx, startFn.get(), core->jsSinkObj, 1, callArgs));
    if (JS_IsException(startRes.get())) {
      return JS_EXCEPTION;
    }
    ScopedValue thenFn;
    if (getThenFn(ctx, startRes.get(), thenFn)) {
      JSValue hv = wCoreObj.get();
      ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onWritableStartResolved, 0, 0, 1, &hv));
      ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onWritableStartRejected, 1, 0, 1, &hv));
      JSValue thenArgs[2] = {onOk.get(), onErr.get()};
      ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), startRes.get(), 2, thenArgs));
      if (JS_IsException(chained.get())) {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else {
      core->started = true;
      writableUpdateReady(ctx, core);
    }
  } else {
    core->started = true;
    writableUpdateReady(ctx, core);
  }

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  if (!JS_IsObject(proto.get())) {
    proto = ScopedValue(ctx, JS_GetClassProto(ctx, g_writableStreamClassId));
  }
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_writableStreamClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  auto box = std::make_unique<WritableStreamBox>();
  box->coreObj = wCoreObj.release();
  box->core = std::move(core);
  JS_SetOpaque(obj, box.release());
  return obj;
}

JSValue writableGetLocked(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<WritableStreamBox*>(JS_GetOpaque2(ctx, self, g_writableStreamClassId));
  return box ? JS_NewBool(ctx, box->core->locked) : JS_EXCEPTION;
}

JSValue writableGetWriter(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<WritableStreamBox*>(JS_GetOpaque2(ctx, self, g_writableStreamClassId));
  if (!box) return JS_EXCEPTION;
  if (box->core->locked) {
    return JS_ThrowTypeError(ctx, "WritableStream is already locked to a writer");
  }
  box->core->locked = true;
  ScopedValue wProto(ctx, JS_GetClassProto(ctx, g_writerClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, wProto.get(), g_writerClassId);
  if (JS_IsException(obj)) {
    box->core->locked = false;
    return JS_EXCEPTION;
  }
  auto wbox = std::make_unique<WriterBox>();
  wbox->coreObj = JS_DupValue(ctx, box->coreObj);
  wbox->core = box->core;
  JS_SetOpaque(obj, wbox.release());
  return obj;
}

JSValue writableStreamClose(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<WritableStreamBox*>(JS_GetOpaque2(ctx, self, g_writableStreamClassId));
  if (!box) return JS_EXCEPTION;
  if (box->core->locked) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Cannot close a locked WritableStream"));
  }
  return writableClose(ctx, box->core, box->coreObj);
}

JSValue writableStreamAbort(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<WritableStreamBox*>(JS_GetOpaque2(ctx, self, g_writableStreamClassId));
  if (!box) return JS_EXCEPTION;
  if (box->core->locked) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Cannot abort a locked WritableStream"));
  }
  return writableAbort(ctx, box->core, box->coreObj, argc >= 1 ? argv[0] : JS_UNDEFINED);
}

// --- TransformStream / TransformStreamDefaultController ---

struct TransformControllerBox {
  JSValue coreObj = JS_UNDEFINED;
  std::shared_ptr<TransformCore> core;
};

struct TransformStreamBox {
  JSValue readableObj = JS_UNDEFINED;
  JSValue writableObj = JS_UNDEFINED;
};

void transformCoreFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<TransformCoreBox*>(JS_GetOpaque(val, g_transformCoreClassId));
  std::unique_ptr<TransformCoreBox> owned(raw);
  if (owned && owned->core) {
    owned->core->freeJsValues(rt);
  }
}

void transformCoreGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<TransformCoreBox*>(JS_GetOpaque(val, g_transformCoreClassId))) {
    if (box->core) box->core->markJsValues(rt, markFunc);
  }
}

JSValue transformDoWrite(JSContext* ctx, const std::shared_ptr<TransformCore>& tc, JSValueConst chunk) {
  if (!tc || tc->freed) return JS_UNDEFINED;
  if (JS_IsFunction(ctx, tc->transformFn)) {
    JSValue argv[2] = {chunk, tc->controllerObj};
    return JS_Call(ctx, tc->transformFn, tc->transformerObj, 2, argv);
  }
  // Identity transform when `transform` callback is omitted.
  auto rc = tc->readableCore.lock();
  if (!rc || rc->freed || rc->state != StreamState::Readable) {
    return JS_ThrowTypeError(ctx, "TransformStream readable side is not readable");
  }
  coreEnqueue(ctx, rc, JS_DupValue(ctx, chunk));
  return JS_UNDEFINED;
}

JSValue transformDoClose(JSContext* ctx, const std::shared_ptr<TransformCore>& tc) {
  if (!tc || tc->freed) return JS_UNDEFINED;
  if (JS_IsFunction(ctx, tc->flushFn)) {
    JSValue argv[1] = {tc->controllerObj};
    return JS_Call(ctx, tc->flushFn, tc->transformerObj, 1, argv);
  }
  return JS_UNDEFINED;
}

JSValue transformDoAbort(JSContext* ctx, const std::shared_ptr<TransformCore>& tc, JSValueConst reason) {
  if (!tc || tc->freed) return JS_UNDEFINED;
  if (auto rc = tc->readableCore.lock()) {
    coreError(ctx, rc, JS_DupValue(ctx, reason));
  }
  if (JS_IsFunction(ctx, tc->cancelFn)) {
    JSValue argv[1] = {reason};
    return JS_Call(ctx, tc->cancelFn, tc->transformerObj, 1, argv);
  }
  return JS_UNDEFINED;
}

void transformCtrlFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<TransformControllerBox*>(JS_GetOpaque(val, g_transformCtrlClassId));
  std::unique_ptr<TransformControllerBox> owned(raw);
  if (owned) {
    freeJsValRT(rt, owned->coreObj);
  }
}

void transformCtrlGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<TransformControllerBox*>(JS_GetOpaque(val, g_transformCtrlClassId))) {
    JS_MarkValue(rt, box->coreObj, markFunc);
  }
}

JSValue transformCtrlEnqueue(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<TransformControllerBox*>(JS_GetOpaque2(ctx, self, g_transformCtrlClassId));
  if (!box) return JS_EXCEPTION;
  auto rc = box->core->readableCore.lock();
  if (!rc || rc->freed || rc->state != StreamState::Readable) {
    return JS_ThrowTypeError(ctx, "TransformStream readable side is not readable");
  }
  coreEnqueue(ctx, rc, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
  return JS_UNDEFINED;
}

JSValue transformCtrlTerminate(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<TransformControllerBox*>(JS_GetOpaque2(ctx, self, g_transformCtrlClassId));
  if (!box) return JS_EXCEPTION;
  if (auto rc = box->core->readableCore.lock()) {
    coreClose(ctx, rc);
  }
  if (auto wc = box->core->writableCore.lock()) {
    writableStartErroring(ctx, wc, JS_UNDEFINED,
                          makeNamedError(ctx, "TypeError", "TransformStream has been terminated"));
  }
  return JS_UNDEFINED;
}

JSValue transformCtrlError(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<TransformControllerBox*>(JS_GetOpaque2(ctx, self, g_transformCtrlClassId));
  if (!box) return JS_EXCEPTION;
  JSValueConst errArg = argc >= 1 ? argv[0] : JS_UNDEFINED;
  if (auto rc = box->core->readableCore.lock()) {
    coreError(ctx, rc, JS_DupValue(ctx, errArg));
  }
  if (auto wc = box->core->writableCore.lock()) {
    writableStartErroring(ctx, wc, JS_UNDEFINED, JS_DupValue(ctx, errArg));
  }
  return JS_UNDEFINED;
}

JSValue transformCtrlDesiredSize(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<TransformControllerBox*>(JS_GetOpaque2(ctx, self, g_transformCtrlClassId));
  if (!box) return JS_EXCEPTION;
  auto rc = box->core->readableCore.lock();
  if (!rc || rc->freed || rc->state == StreamState::Errored) {
    return JS_NULL;
  }
  if (rc->state == StreamState::Closed) {
    return JS_NewInt32(ctx, 0);
  }
  return JS_NewFloat64(ctx, box->core->readableHighWaterMark - static_cast<double>(rc->queue.size()));
}

JSValue onTransformStartResolved(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* wbox = static_cast<WritableCoreBox*>(JS_GetOpaque(data[1], g_writableCoreClassId))) {
    auto wc = wbox->core;
    if (wc && !wc->freed) {
      wc->started = true;
      writableUpdateReady(ctx, wc);
      writableAdvanceQueue(ctx, wc, data[1]);
    }
  }
  return JS_UNDEFINED;
}

JSValue onTransformStartRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  JSValueConst errArg = argc >= 1 ? argv[0] : JS_UNDEFINED;
  if (auto* tbox = static_cast<TransformCoreBox*>(JS_GetOpaque(data[0], g_transformCoreClassId))) {
    if (auto rc = tbox->core->readableCore.lock()) {
      coreError(ctx, rc, JS_DupValue(ctx, errArg));
    }
  }
  if (auto* wbox = static_cast<WritableCoreBox*>(JS_GetOpaque(data[1], g_writableCoreClassId))) {
    writableStartErroring(ctx, wbox->core, data[1], JS_DupValue(ctx, errArg));
  }
  return JS_UNDEFINED;
}

void transformStreamFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<TransformStreamBox*>(JS_GetOpaque(val, g_transformStreamClassId));
  std::unique_ptr<TransformStreamBox> owned(raw);
  if (owned) {
    freeJsValRT(rt, owned->readableObj);
    freeJsValRT(rt, owned->writableObj);
  }
}

void transformStreamGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<TransformStreamBox*>(JS_GetOpaque(val, g_transformStreamClassId))) {
    JS_MarkValue(rt, box->readableObj, markFunc);
    JS_MarkValue(rt, box->writableObj, markFunc);
  }
}

JSValue transformStreamCtor(JSContext* ctx, JSValueConst newTarget, int argc, JSValueConst* argv) {
  JSValueConst transformerArg = argc >= 1 ? argv[0] : JS_UNDEFINED;
  JSValueConst writableStratArg = argc >= 2 ? argv[1] : JS_UNDEFINED;
  JSValueConst readableStratArg = argc >= 3 ? argv[2] : JS_UNDEFINED;

  if (!JS_IsUndefined(transformerArg) && !JS_IsObject(transformerArg)) {
    return JS_ThrowTypeError(ctx, "TransformStream transformer must be an object");
  }

  double writableHwm = 1.0;
  JSValue writableSizeFn = JS_UNDEFINED;
  if (!parseQueuingStrategy(ctx, writableStratArg, 1.0, writableHwm, writableSizeFn)) {
    return JS_EXCEPTION;
  }
  ScopedValue ownedWritableSizeFn(ctx, writableSizeFn);

  double readableHwm = 1.0;
  JSValue readableSizeFn = JS_UNDEFINED;
  if (!parseQueuingStrategy(ctx, readableStratArg, 1.0, readableHwm, readableSizeFn)) {
    return JS_EXCEPTION;
  }
  ScopedValue ownedReadableSizeFn(ctx, readableSizeFn);

  ScopedValue startFn(ctx, JS_UNDEFINED);
  ScopedValue transformFn(ctx, JS_UNDEFINED);
  ScopedValue flushFn(ctx, JS_UNDEFINED);
  ScopedValue cancelFn(ctx, JS_UNDEFINED);

  if (JS_IsObject(transformerArg)) {
    auto getOptFn = [&](const char* name, ScopedValue& out) -> bool {
      ScopedValue v(ctx, JS_GetPropertyStr(ctx, transformerArg, name));
      if (JS_IsException(v.get())) return false;
      if (!JS_IsUndefined(v.get()) && !JS_IsFunction(ctx, v.get())) {
        JS_ThrowTypeError(ctx, "TransformStream transformer.%s must be a function", name);
        return false;
      }
      out = std::move(v);
      return true;
    };
    if (!getOptFn("start", startFn) || !getOptFn("transform", transformFn) ||
        !getOptFn("flush", flushFn) || !getOptFn("cancel", cancelFn)) {
      return JS_EXCEPTION;
    }
  }

  auto tc = std::make_shared<TransformCore>();
  tc->readableHighWaterMark = readableHwm;
  if (JS_IsObject(transformerArg)) {
    tc->transformerObj = JS_DupValue(ctx, transformerArg);
    tc->transformFn = transformFn.release();
    tc->flushFn = flushFn.release();
    tc->cancelFn = cancelFn.release();
  }

  ScopedValue tCoreObj(ctx, JS_NewObjectClass(ctx, g_transformCoreClassId));
  if (JS_IsException(tCoreObj.get())) {
    tc->freeJsValues(JS_GetRuntime(ctx));
    return JS_EXCEPTION;
  }
  {
    auto tCoreBox = std::make_unique<TransformCoreBox>();
    tCoreBox->core = tc;
    JS_SetOpaque(tCoreObj.get(), tCoreBox.release());
  }

  // Create TransformStreamDefaultController.
  ScopedValue tCtrlProto(ctx, JS_GetClassProto(ctx, g_transformCtrlClassId));
  ScopedValue tCtrlObj(ctx, JS_NewObjectProtoClass(ctx, tCtrlProto.get(), g_transformCtrlClassId));
  if (JS_IsException(tCtrlObj.get())) return JS_EXCEPTION;
  auto tcBox = std::make_unique<TransformControllerBox>();
  tcBox->coreObj = tCoreObj.dup();
  tcBox->core = tc;
  JS_SetOpaque(tCtrlObj.get(), tcBox.release());
  tc->controllerObj = tCtrlObj.release();

  // Create paired ReadableStream.
  std::shared_ptr<StreamCore> readableCore;
  ScopedValue rCoreObj(ctx, createStreamCoreObj(ctx, &readableCore));
  if (JS_IsException(rCoreObj.get())) return JS_EXCEPTION;
  readableCore->transformCoreObj = tCoreObj.dup();
  readableCore->transformCore = tc;
  tc->readableCore = readableCore;

  ScopedValue rProto(ctx, JS_GetClassProto(ctx, g_streamClassId));
  ScopedValue readableObj(ctx, JS_NewObjectProtoClass(ctx, rProto.get(), g_streamClassId));
  if (JS_IsException(readableObj.get())) return JS_EXCEPTION;
  auto rBox = std::make_unique<StreamBox>();
  rBox->coreObj = rCoreObj.release();
  rBox->core = std::move(readableCore);
  JS_SetOpaque(readableObj.get(), rBox.release());

  // Create paired WritableStream.
  std::shared_ptr<WritableCore> writableCore;
  ScopedValue wCoreObj(ctx, createWritableCoreObj(ctx, writableHwm, ownedWritableSizeFn.release(), &writableCore));
  if (JS_IsException(wCoreObj.get())) return JS_EXCEPTION;
  writableCore->transformCoreObj = tCoreObj.dup();
  writableCore->transformCore = tc;
  tc->writableCore = writableCore;

  ScopedValue wProto(ctx, JS_GetClassProto(ctx, g_writableStreamClassId));
  ScopedValue writableObj(ctx, JS_NewObjectProtoClass(ctx, wProto.get(), g_writableStreamClassId));
  if (JS_IsException(writableObj.get())) return JS_EXCEPTION;
  auto wBox = std::make_unique<WritableStreamBox>();
  wBox->coreObj = wCoreObj.dup();
  wBox->core = writableCore;
  JS_SetOpaque(writableObj.get(), wBox.release());

  // Invoke transformer.start(controller) synchronously.
  if (JS_IsFunction(ctx, startFn.get())) {
    JSValue callArgs[1] = {tc->controllerObj};
    ScopedValue startRes(ctx, JS_Call(ctx, startFn.get(), tc->transformerObj, 1, callArgs));
    if (JS_IsException(startRes.get())) {
      return JS_EXCEPTION;
    }
    ScopedValue thenFn;
    if (getThenFn(ctx, startRes.get(), thenFn)) {
      JSValue startData[2] = {tCoreObj.get(), wCoreObj.get()};
      ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onTransformStartResolved, 0, 0, 2, startData));
      ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onTransformStartRejected, 1, 0, 2, startData));
      JSValue thenArgs[2] = {onOk.get(), onErr.get()};
      ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), startRes.get(), 2, thenArgs));
      if (JS_IsException(chained.get())) {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    } else {
      writableCore->started = true;
      writableUpdateReady(ctx, writableCore);
    }
  } else {
    writableCore->started = true;
    writableUpdateReady(ctx, writableCore);
  }

  // Construct instance using newTarget.prototype to support ES6 subclassing.
  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) return JS_EXCEPTION;
  if (!JS_IsObject(proto.get())) {
    proto = ScopedValue(ctx, JS_GetClassProto(ctx, g_transformStreamClassId));
  }
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_transformStreamClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  auto tsBox = std::make_unique<TransformStreamBox>();
  tsBox->readableObj = readableObj.release();
  tsBox->writableObj = writableObj.release();
  JS_SetOpaque(obj, tsBox.release());
  return obj;
}

JSValue transformGetReadable(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<TransformStreamBox*>(JS_GetOpaque2(ctx, self, g_transformStreamClassId));
  return box ? JS_DupValue(ctx, box->readableObj) : JS_EXCEPTION;
}

JSValue transformGetWritable(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<TransformStreamBox*>(JS_GetOpaque2(ctx, self, g_transformStreamClassId));
  return box ? JS_DupValue(ctx, box->writableObj) : JS_EXCEPTION;
}

// --- ReadableStream.prototype.pipeTo / pipeThrough ---

// Shared ownership justification (native-rules #1): PipeState is owned by one
// JSObject (g_pipeStateClassId) passed to all promise callbacks; the optional
// AbortSignal native listener holds only std::weak_ptr<PipeState>.
struct PipeState {
  JSValue reader = JS_UNDEFINED;
  JSValue writer = JS_UNDEFINED;
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
  JSValue storedError = JS_UNDEFINED;
  JSValue signalObj = JS_UNDEFINED;
  uint64_t abortListenerId = 0;
  bool preventClose = false;
  bool preventAbort = false;
  bool preventCancel = false;
  bool shuttingDown = false;
  bool done = false;
  bool freed = false;

  void freeJsValues(JSRuntime* rt) {
    if (freed) return;
    freed = true;
    freeJsValRT(rt, reader);
    freeJsValRT(rt, writer);
    freeJsValRT(rt, resolve);
    freeJsValRT(rt, reject);
    freeJsValRT(rt, storedError);
    freeJsValRT(rt, signalObj);
  }

  void markJsValues(JSRuntime* rt, JS_MarkFunc* markFunc) const {
    if (freed) return;
    JS_MarkValue(rt, reader, markFunc);
    JS_MarkValue(rt, writer, markFunc);
    JS_MarkValue(rt, resolve, markFunc);
    JS_MarkValue(rt, reject, markFunc);
    JS_MarkValue(rt, storedError, markFunc);
    JS_MarkValue(rt, signalObj, markFunc);
  }
};

struct PipeBox {
  std::shared_ptr<PipeState> state;
};

void pipeStateFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<PipeBox*>(JS_GetOpaque(val, g_pipeStateClassId));
  std::unique_ptr<PipeBox> owned(raw);
  if (owned && owned->state) {
    owned->state->freeJsValues(rt);
  }
}

void pipeStateGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<PipeBox*>(JS_GetOpaque(val, g_pipeStateClassId))) {
    if (box->state) box->state->markJsValues(rt, markFunc);
  }
}

void callOptionalMethod(JSContext* ctx, JSValueConst obj, const char* methodName) {
  if (!JS_IsObject(obj)) return;
  ScopedValue fn(ctx, JS_GetPropertyStr(ctx, obj, methodName));
  if (JS_IsException(fn.get())) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return;
  }
  if (!JS_IsFunction(ctx, fn.get())) return;
  ScopedValue r(ctx, JS_Call(ctx, fn.get(), obj, 0, nullptr));
  if (JS_IsException(r.get())) {
    JS_FreeValue(ctx, JS_GetException(ctx));
  }
}

void pipeFinish(JSContext* ctx, const std::shared_ptr<PipeState>& st, bool isError, JSValue errVal) {
  ScopedValue ownedErr(ctx, errVal);
  if (!st || st->freed || st->done) return;
  st->done = true;

  if (st->abortListenerId != 0 && !JS_IsUndefined(st->signalObj)) {
    removeNativeAbortListener(ctx, st->signalObj, st->abortListenerId);
    st->abortListenerId = 0;
  }

  callOptionalMethod(ctx, st->reader, "releaseLock");
  callOptionalMethod(ctx, st->writer, "releaseLock");

  ScopedValue resolveFn(ctx, st->resolve);
  st->resolve = JS_UNDEFINED;
  ScopedValue rejectFn(ctx, st->reject);
  st->reject = JS_UNDEFINED;

  JSRuntime* rt = JS_GetRuntime(ctx);
  freeJsValRT(rt, st->reader);
  freeJsValRT(rt, st->writer);
  freeJsValRT(rt, st->storedError);
  freeJsValRT(rt, st->signalObj);

  if (isError) {
    JSValue argv[1] = {ownedErr.get()};
    ScopedValue r(ctx, JS_Call(ctx, rejectFn.get(), JS_UNDEFINED, 1, argv));
    if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
  } else {
    JSValue undef = JS_UNDEFINED;
    ScopedValue r(ctx, JS_Call(ctx, resolveFn.get(), JS_UNDEFINED, 1, &undef));
    if (JS_IsException(r.get())) JS_FreeValue(ctx, JS_GetException(ctx));
  }
}

JSValue onPipeShutdownOk(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* box = static_cast<PipeBox*>(JS_GetOpaque(data[0], g_pipeStateClassId))) {
    pipeFinish(ctx, box->state, false, JS_UNDEFINED);
  }
  return JS_UNDEFINED;
}

JSValue onPipeShutdownRejectWithStored(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* box = static_cast<PipeBox*>(JS_GetOpaque(data[0], g_pipeStateClassId))) {
    auto st = box->state;
    JSValue err = st ? JS_DupValue(ctx, st->storedError) : JS_UNDEFINED;
    pipeFinish(ctx, st, true, err);
  }
  return JS_UNDEFINED;
}

JSValue onPipeShutdownActionFailed(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  if (auto* box = static_cast<PipeBox*>(JS_GetOpaque(data[0], g_pipeStateClassId))) {
    JSValue err = argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED;
    pipeFinish(ctx, box->state, true, err);
  }
  return JS_UNDEFINED;
}

void pipeShutdownWithError(JSContext* ctx, const std::shared_ptr<PipeState>& st,
                           JSValueConst pipeObj, bool isSourceError, JSValueConst err) {
  if (!st || st->freed || st->shuttingDown || st->done) return;
  st->shuttingDown = true;
  st->storedError = JS_DupValue(ctx, err);

  const bool shouldAct = isSourceError ? !st->preventAbort : !st->preventCancel;
  if (!shouldAct) {
    pipeFinish(ctx, st, true, JS_DupValue(ctx, st->storedError));
    return;
  }

  JSValueConst target = isSourceError ? st->writer : st->reader;
  const char* methodName = isSourceError ? "abort" : "cancel";
  ScopedValue fn(ctx, JS_GetPropertyStr(ctx, target, methodName));
  if (JS_IsException(fn.get())) {
    pipeFinish(ctx, st, true, JS_GetException(ctx));
    return;
  }
  if (!JS_IsFunction(ctx, fn.get())) {
    pipeFinish(ctx, st, true, JS_DupValue(ctx, st->storedError));
    return;
  }

  JSValue argv[1] = {st->storedError};
  ScopedValue actionRes(ctx, JS_Call(ctx, fn.get(), target, 1, argv));
  if (JS_IsException(actionRes.get())) {
    pipeFinish(ctx, st, true, JS_GetException(ctx));
    return;
  }

  ScopedValue thenFn;
  if (getThenFn(ctx, actionRes.get(), thenFn)) {
    JSValue hv = pipeObj;
    ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onPipeShutdownRejectWithStored, 0, 0, 1, &hv));
    ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onPipeShutdownActionFailed, 1, 0, 1, &hv));
    JSValue thenArgs[2] = {onOk.get(), onErr.get()};
    ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), actionRes.get(), 2, thenArgs));
    if (JS_IsException(chained.get())) {
      JS_FreeValue(ctx, JS_GetException(ctx));
    }
    return;
  }

  pipeFinish(ctx, st, true, JS_DupValue(ctx, st->storedError));
}

void pipeStep(JSContext* ctx, const std::shared_ptr<PipeState>& st, JSValueConst pipeObj);
void pipeReadNext(JSContext* ctx, const std::shared_ptr<PipeState>& st, JSValueConst pipeObj);

JSValue onPipeSourceError(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  if (auto* box = static_cast<PipeBox*>(JS_GetOpaque(data[0], g_pipeStateClassId))) {
    pipeShutdownWithError(ctx, box->state, data[0], true, argc >= 1 ? argv[0] : JS_UNDEFINED);
  }
  return JS_UNDEFINED;
}

JSValue onPipeDestError(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  if (auto* box = static_cast<PipeBox*>(JS_GetOpaque(data[0], g_pipeStateClassId))) {
    pipeShutdownWithError(ctx, box->state, data[0], false, argc >= 1 ? argv[0] : JS_UNDEFINED);
  }
  return JS_UNDEFINED;
}

JSValue onPipeWriteOk(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* box = static_cast<PipeBox*>(JS_GetOpaque(data[0], g_pipeStateClassId))) {
    pipeStep(ctx, box->state, data[0]);
  }
  return JS_UNDEFINED;
}

JSValue onPipeReadOk(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int, JSValueConst* data) {
  auto* box = static_cast<PipeBox*>(JS_GetOpaque(data[0], g_pipeStateClassId));
  if (!box) return JS_UNDEFINED;
  auto st = box->state;
  if (!st || st->freed || st->shuttingDown || st->done) return JS_UNDEFINED;

  bool done = true;
  ScopedValue val(ctx, JS_UNDEFINED);
  if (argc >= 1 && JS_IsObject(argv[0])) {
    ScopedValue d(ctx, JS_GetPropertyStr(ctx, argv[0], "done"));
    if (JS_IsException(d.get())) {
      ScopedValue err(ctx, JS_GetException(ctx));
      pipeShutdownWithError(ctx, st, data[0], true, err.get());
      return JS_UNDEFINED;
    }
    done = JS_ToBool(ctx, d.get()) > 0;
    if (!done) {
      val = ScopedValue(ctx, JS_GetPropertyStr(ctx, argv[0], "value"));
      if (JS_IsException(val.get())) {
        ScopedValue err(ctx, JS_GetException(ctx));
        pipeShutdownWithError(ctx, st, data[0], true, err.get());
        return JS_UNDEFINED;
      }
    }
  }

  if (done) {
    st->shuttingDown = true;
    if (st->preventClose) {
      pipeFinish(ctx, st, false, JS_UNDEFINED);
      return JS_UNDEFINED;
    }
    ScopedValue closeFn(ctx, JS_GetPropertyStr(ctx, st->writer, "close"));
    if (JS_IsException(closeFn.get())) {
      pipeFinish(ctx, st, true, JS_GetException(ctx));
      return JS_UNDEFINED;
    }
    if (!JS_IsFunction(ctx, closeFn.get())) {
      pipeFinish(ctx, st, false, JS_UNDEFINED);
      return JS_UNDEFINED;
    }
    ScopedValue closeRes(ctx, JS_Call(ctx, closeFn.get(), st->writer, 0, nullptr));
    if (JS_IsException(closeRes.get())) {
      pipeFinish(ctx, st, true, JS_GetException(ctx));
      return JS_UNDEFINED;
    }
    ScopedValue thenFn;
    if (getThenFn(ctx, closeRes.get(), thenFn)) {
      JSValue hv = data[0];
      ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onPipeShutdownOk, 0, 0, 1, &hv));
      ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onPipeShutdownActionFailed, 1, 0, 1, &hv));
      JSValue thenArgs[2] = {onOk.get(), onErr.get()};
      ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), closeRes.get(), 2, thenArgs));
      if (JS_IsException(chained.get())) {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
      return JS_UNDEFINED;
    }
    pipeFinish(ctx, st, false, JS_UNDEFINED);
    return JS_UNDEFINED;
  }

  ScopedValue writeFn(ctx, JS_GetPropertyStr(ctx, st->writer, "write"));
  if (JS_IsException(writeFn.get())) {
    ScopedValue err(ctx, JS_GetException(ctx));
    pipeShutdownWithError(ctx, st, data[0], false, err.get());
    return JS_UNDEFINED;
  }
  if (!JS_IsFunction(ctx, writeFn.get())) {
    ScopedValue err(ctx, makeNamedError(ctx, "TypeError", "Writer has no write method"));
    pipeShutdownWithError(ctx, st, data[0], false, err.get());
    return JS_UNDEFINED;
  }

  JSValue wArg = val.get();
  ScopedValue writeRes(ctx, JS_Call(ctx, writeFn.get(), st->writer, 1, &wArg));
  if (JS_IsException(writeRes.get())) {
    ScopedValue err(ctx, JS_GetException(ctx));
    pipeShutdownWithError(ctx, st, data[0], false, err.get());
    return JS_UNDEFINED;
  }

  ScopedValue thenFn;
  if (getThenFn(ctx, writeRes.get(), thenFn)) {
    JSValue hv = data[0];
    ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onPipeWriteOk, 0, 0, 1, &hv));
    ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onPipeDestError, 1, 0, 1, &hv));
    JSValue thenArgs[2] = {onOk.get(), onErr.get()};
    ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), writeRes.get(), 2, thenArgs));
    if (JS_IsException(chained.get())) {
      JS_FreeValue(ctx, JS_GetException(ctx));
    }
    return JS_UNDEFINED;
  }

  pipeStep(ctx, st, data[0]);
  return JS_UNDEFINED;
}

void pipeReadNext(JSContext* ctx, const std::shared_ptr<PipeState>& st, JSValueConst pipeObj) {
  if (!st || st->freed || st->shuttingDown || st->done) return;
  ScopedValue readFn(ctx, JS_GetPropertyStr(ctx, st->reader, "read"));
  if (JS_IsException(readFn.get())) {
    ScopedValue err(ctx, JS_GetException(ctx));
    pipeShutdownWithError(ctx, st, pipeObj, true, err.get());
    return;
  }
  if (!JS_IsFunction(ctx, readFn.get())) {
    ScopedValue err(ctx, makeNamedError(ctx, "TypeError", "Reader has no read method"));
    pipeShutdownWithError(ctx, st, pipeObj, true, err.get());
    return;
  }
  ScopedValue readP(ctx, JS_Call(ctx, readFn.get(), st->reader, 0, nullptr));
  if (JS_IsException(readP.get())) {
    ScopedValue err(ctx, JS_GetException(ctx));
    pipeShutdownWithError(ctx, st, pipeObj, true, err.get());
    return;
  }
  ScopedValue thenFn;
  if (getThenFn(ctx, readP.get(), thenFn)) {
    JSValue hv = pipeObj;
    ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onPipeReadOk, 1, 0, 1, &hv));
    ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onPipeSourceError, 1, 0, 1, &hv));
    JSValue thenArgs[2] = {onOk.get(), onErr.get()};
    ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), readP.get(), 2, thenArgs));
    if (JS_IsException(chained.get())) {
      JS_FreeValue(ctx, JS_GetException(ctx));
    }
    return;
  }
  JSValue hv = pipeObj;
  JSValue arg = readP.get();
  onPipeReadOk(ctx, JS_UNDEFINED, 1, &arg, 0, &hv);
}

JSValue onPipeReadyOk(JSContext* ctx, JSValueConst, int, JSValueConst*, int, JSValueConst* data) {
  if (auto* box = static_cast<PipeBox*>(JS_GetOpaque(data[0], g_pipeStateClassId))) {
    pipeReadNext(ctx, box->state, data[0]);
  }
  return JS_UNDEFINED;
}

void pipeStep(JSContext* ctx, const std::shared_ptr<PipeState>& st, JSValueConst pipeObj) {
  if (!st || st->freed || st->shuttingDown || st->done) return;
  ScopedValue readyVal(ctx, JS_GetPropertyStr(ctx, st->writer, "ready"));
  if (JS_IsException(readyVal.get())) {
    ScopedValue err(ctx, JS_GetException(ctx));
    pipeShutdownWithError(ctx, st, pipeObj, false, err.get());
    return;
  }
  ScopedValue thenFn;
  if (getThenFn(ctx, readyVal.get(), thenFn)) {
    JSValue hv = pipeObj;
    ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onPipeReadyOk, 0, 0, 1, &hv));
    ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onPipeDestError, 1, 0, 1, &hv));
    JSValue thenArgs[2] = {onOk.get(), onErr.get()};
    ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), readyVal.get(), 2, thenArgs));
    if (JS_IsException(chained.get())) {
      JS_FreeValue(ctx, JS_GetException(ctx));
    }
    return;
  }
  pipeReadNext(ctx, st, pipeObj);
}

void pipeAbortBySignal(JSContext* ctx, const std::shared_ptr<PipeState>& st, JSValueConst reason) {
  if (!st || st->freed || st->shuttingDown || st->done) return;
  st->shuttingDown = true;
  st->storedError = JS_DupValue(ctx, reason);

  if (!st->preventAbort && JS_IsObject(st->writer)) {
    ScopedValue abortFn(ctx, JS_GetPropertyStr(ctx, st->writer, "abort"));
    if (JS_IsFunction(ctx, abortFn.get())) {
      JSValue argv[1] = {st->storedError};
      ScopedValue r(ctx, JS_Call(ctx, abortFn.get(), st->writer, 1, argv));
      if (JS_IsException(r.get())) {
        JS_FreeValue(ctx, JS_GetException(ctx));
      } else {
        silencePromise(ctx, r.get());
      }
    } else if (JS_IsException(abortFn.get())) {
      JS_FreeValue(ctx, JS_GetException(ctx));
    }
  }

  if (!st->preventCancel && JS_IsObject(st->reader)) {
    ScopedValue cancelFn(ctx, JS_GetPropertyStr(ctx, st->reader, "cancel"));
    if (JS_IsFunction(ctx, cancelFn.get())) {
      JSValue argv[1] = {st->storedError};
      ScopedValue r(ctx, JS_Call(ctx, cancelFn.get(), st->reader, 1, argv));
      if (JS_IsException(r.get())) {
        JS_FreeValue(ctx, JS_GetException(ctx));
      } else {
        silencePromise(ctx, r.get());
      }
    } else if (JS_IsException(cancelFn.get())) {
      JS_FreeValue(ctx, JS_GetException(ctx));
    }
  }

  pipeFinish(ctx, st, true, JS_DupValue(ctx, st->storedError));
}

JSValue streamPipeTo(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<StreamBox*>(JS_GetOpaque(self, g_streamClassId));
  if (!box) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "Expected ReadableStream"));
  }
  if (argc < 1 || !JS_IsObject(argv[0])) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "pipeTo destination must be a WritableStream"));
  }
  if (box->core->locked) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "ReadableStream is already locked"));
  }
  if (auto* wbox = static_cast<WritableStreamBox*>(JS_GetOpaque(argv[0], g_writableStreamClassId))) {
    if (wbox->core->locked) {
      return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "WritableStream is already locked"));
    }
  }

  bool preventClose = false;
  bool preventAbort = false;
  bool preventCancel = false;
  ScopedValue signalVal(ctx, JS_UNDEFINED);

  if (argc >= 2 && !JS_IsUndefined(argv[1])) {
    if (!JS_IsObject(argv[1])) {
      return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "pipeTo options must be an object"));
    }
    auto readBool = [&](const char* name, bool& out) -> bool {
      ScopedValue v(ctx, JS_GetPropertyStr(ctx, argv[1], name));
      if (JS_IsException(v.get())) return false;
      out = JS_ToBool(ctx, v.get()) > 0;
      return true;
    };
    if (!readBool("preventClose", preventClose) ||
        !readBool("preventAbort", preventAbort) ||
        !readBool("preventCancel", preventCancel)) {
      return rejectedPromise(ctx, JS_GetException(ctx));
    }
    ScopedValue sig(ctx, JS_GetPropertyStr(ctx, argv[1], "signal"));
    if (JS_IsException(sig.get())) {
      return rejectedPromise(ctx, JS_GetException(ctx));
    }
    if (!JS_IsUndefined(sig.get())) {
      if (!isAbortSignal(ctx, sig.get())) {
        return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "pipeTo options.signal must be an AbortSignal"));
      }
      signalVal = std::move(sig);
    }
  }

  // Acquire reader via getReader().
  ScopedValue getReaderFn(ctx, JS_GetPropertyStr(ctx, self, "getReader"));
  if (JS_IsException(getReaderFn.get())) {
    return rejectedPromise(ctx, JS_GetException(ctx));
  }
  if (!JS_IsFunction(ctx, getReaderFn.get())) {
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "ReadableStream has no getReader method"));
  }
  ScopedValue reader(ctx, JS_Call(ctx, getReaderFn.get(), self, 0, nullptr));
  if (JS_IsException(reader.get())) {
    return rejectedPromise(ctx, JS_GetException(ctx));
  }

  // Acquire writer via destination.getWriter().
  ScopedValue getWriterFn(ctx, JS_GetPropertyStr(ctx, argv[0], "getWriter"));
  if (JS_IsException(getWriterFn.get())) {
    callOptionalMethod(ctx, reader.get(), "releaseLock");
    return rejectedPromise(ctx, JS_GetException(ctx));
  }
  if (!JS_IsFunction(ctx, getWriterFn.get())) {
    callOptionalMethod(ctx, reader.get(), "releaseLock");
    return rejectedPromise(ctx, makeNamedError(ctx, "TypeError", "pipeTo destination has no getWriter method"));
  }
  ScopedValue writer(ctx, JS_Call(ctx, getWriterFn.get(), argv[0], 0, nullptr));
  if (JS_IsException(writer.get())) {
    callOptionalMethod(ctx, reader.get(), "releaseLock");
    return rejectedPromise(ctx, JS_GetException(ctx));
  }

  PromiseCap cap = PromiseCap::create(ctx);
  auto st = std::make_shared<PipeState>();
  st->reader = reader.release();
  st->writer = writer.release();
  st->resolve = cap.resolve.release();
  st->reject = cap.reject.release();
  st->preventClose = preventClose;
  st->preventAbort = preventAbort;
  st->preventCancel = preventCancel;

  ScopedValue pipeObj(ctx, JS_NewObjectClass(ctx, g_pipeStateClassId));
  if (JS_IsException(pipeObj.get())) {
    st->freeJsValues(JS_GetRuntime(ctx));
    return JS_EXCEPTION;
  }
  {
    auto pbox = std::make_unique<PipeBox>();
    pbox->state = st;
    JS_SetOpaque(pipeObj.get(), pbox.release());
  }

  if (!JS_IsUndefined(signalVal.get())) {
    if (isAbortSignalAborted(ctx, signalVal.get())) {
      ScopedValue reason(ctx, getAbortSignalReason(ctx, signalVal.get()));
      pipeAbortBySignal(ctx, st, reason.get());
      return cap.promise.release();
    }
    st->signalObj = signalVal.release();
    std::weak_ptr<PipeState> weakSt = st;
    st->abortListenerId = addNativeAbortListener(
        ctx, st->signalObj,
        [weakSt](JSContext* c, JSValueConst reason) {
          if (auto locked = weakSt.lock()) {
            pipeAbortBySignal(c, locked, reason);
          }
        });
  }

  // Watch writer.closed so errors/termination on destination abort the pipe promptly.
  ScopedValue writerClosed(ctx, JS_GetPropertyStr(ctx, st->writer, "closed"));
  if (JS_IsException(writerClosed.get())) {
    JS_FreeValue(ctx, JS_GetException(ctx));
  } else {
    ScopedValue thenFn;
    if (getThenFn(ctx, writerClosed.get(), thenFn)) {
      JSValue hv = pipeObj.get();
      ScopedValue noop(ctx, JS_NewCFunction(
                                ctx,
                                [](JSContext*, JSValueConst, int, JSValueConst*) -> JSValue {
                                  return JS_UNDEFINED;
                                },
                                "", 0));
      ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onPipeDestError, 1, 0, 1, &hv));
      JSValue thenArgs[2] = {noop.get(), onErr.get()};
      ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), writerClosed.get(), 2, thenArgs));
      if (JS_IsException(chained.get())) {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    }
  }

  pipeStep(ctx, st, pipeObj.get());
  return cap.promise.release();
}

JSValue streamPipeThrough(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<StreamBox*>(JS_GetOpaque2(ctx, self, g_streamClassId));
  if (!box) return JS_EXCEPTION;
  if (argc < 1 || !JS_IsObject(argv[0])) {
    return JS_ThrowTypeError(ctx, "pipeThrough requires a transform object with readable and writable");
  }
  ScopedValue readable(ctx, JS_GetPropertyStr(ctx, argv[0], "readable"));
  if (JS_IsException(readable.get())) return JS_EXCEPTION;
  ScopedValue writable(ctx, JS_GetPropertyStr(ctx, argv[0], "writable"));
  if (JS_IsException(writable.get())) return JS_EXCEPTION;
  if (!JS_IsObject(readable.get()) || !JS_IsObject(writable.get())) {
    return JS_ThrowTypeError(ctx, "pipeThrough transform must have readable and writable objects");
  }
  if (box->core->locked) {
    return JS_ThrowTypeError(ctx, "ReadableStream is already locked");
  }
  if (auto* wbox = static_cast<WritableStreamBox*>(JS_GetOpaque(writable.get(), g_writableStreamClassId))) {
    if (wbox->core->locked) {
      return JS_ThrowTypeError(ctx, "WritableStream is already locked");
    }
  }

  JSValue pipeArgs[2] = {writable.get(), argc >= 2 ? argv[1] : JS_UNDEFINED};
  ScopedValue pipePromise(ctx, streamPipeTo(ctx, self, argc >= 2 ? 2 : 1, pipeArgs));
  if (JS_IsException(pipePromise.get())) return JS_EXCEPTION;
  silencePromise(ctx, pipePromise.get());
  return readable.release();
}

}  // namespace

// --- NativeStreamController ---

NativeStreamController::NativeStreamController(std::weak_ptr<void> core)
    : core_(std::move(core)) {}

void NativeStreamController::enqueueBytes(JSContext* ctx, const uint8_t* data, size_t len) {
  if (auto locked = std::static_pointer_cast<StreamCore>(core_.lock())) {
    coreEnqueue(ctx, locked, JS_NewUint8ArrayCopy(ctx, data, len));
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
  std::shared_ptr<StreamCore> core;
  ScopedValue coreObj(ctx, createStreamCoreObj(ctx, &core));
  if (JS_IsException(coreObj.get())) return JS_EXCEPTION;

  core->nativeSource = std::move(source);
  core->hasNativeSource = true;

  if (outController) {
    *outController = NativeStreamController(std::weak_ptr<void>(core));
  }

  ScopedValue proto(ctx, JS_GetClassProto(ctx, g_streamClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_streamClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  auto box = std::make_unique<StreamBox>();
  box->coreObj = coreObj.release();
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

bool isWritableStream(JSContext*, JSValueConst val) {
  return JS_GetOpaque(val, g_writableStreamClassId) != nullptr;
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
  st->coreObj = JS_DupValue(ctx, box->coreObj);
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
      if (auto src = tee->src.lock()) {
        ScopedValue r(c, coreCancel(c, src, reason));
      }
    }
  };
  NativeStreamSource src2;
  src2.pull = [tee](JSContext* c, NativeStreamController&) { teePull(c, tee); };
  src2.cancel = [tee](JSContext* c, JSValueConst reason) {
    tee->canceled2 = true;
    if (tee->canceled1) {
      if (auto src = tee->src.lock()) {
        ScopedValue r(c, coreCancel(c, src, reason));
      }
    }
  };

  out1 = createNativeReadableStream(ctx, std::move(src1));
  out2 = createNativeReadableStream(ctx, std::move(src2));
  auto* b1 = static_cast<StreamBox*>(JS_GetOpaque(out1, g_streamClassId));
  auto* b2 = static_cast<StreamBox*>(JS_GetOpaque(out2, g_streamClassId));
  b1->core->teeSrcCoreObj = JS_DupValue(ctx, box->coreObj);
  b2->core->teeSrcCoreObj = JS_DupValue(ctx, box->coreObj);
  tee->b1 = b1->core;
  tee->b2 = b2->core;
  return true;
}

void installStreams(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  if (g_streamCoreClassId == 0) JS_NewClassID(rt, &g_streamCoreClassId);
  if (g_streamClassId == 0) JS_NewClassID(rt, &g_streamClassId);
  if (g_readerClassId == 0) JS_NewClassID(rt, &g_readerClassId);
  if (g_controllerClassId == 0) JS_NewClassID(rt, &g_controllerClassId);
  if (g_asyncIterClassId == 0) JS_NewClassID(rt, &g_asyncIterClassId);
  if (g_teeHolderClassId == 0) JS_NewClassID(rt, &g_teeHolderClassId);
  if (g_readAllClassId == 0) JS_NewClassID(rt, &g_readAllClassId);
  if (g_writableCoreClassId == 0) JS_NewClassID(rt, &g_writableCoreClassId);
  if (g_writableStreamClassId == 0) JS_NewClassID(rt, &g_writableStreamClassId);
  if (g_writerClassId == 0) JS_NewClassID(rt, &g_writerClassId);
  if (g_writableCtrlClassId == 0) JS_NewClassID(rt, &g_writableCtrlClassId);
  if (g_transformCoreClassId == 0) JS_NewClassID(rt, &g_transformCoreClassId);
  if (g_transformStreamClassId == 0) JS_NewClassID(rt, &g_transformStreamClassId);
  if (g_transformCtrlClassId == 0) JS_NewClassID(rt, &g_transformCtrlClassId);
  if (g_pipeStateClassId == 0) JS_NewClassID(rt, &g_pipeStateClassId);

  JSClassDef scDef{};
  scDef.class_name = "ReadableStreamCore";
  scDef.finalizer = streamCoreFinalizer;
  scDef.gc_mark = streamCoreGcMark;
  JS_NewClass(rt, g_streamCoreClassId, &scDef);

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
  raDef.gc_mark = readAllGcMark;
  JS_NewClass(rt, g_readAllClassId, &raDef);

  JSClassDef wCoreDef{};
  wCoreDef.class_name = "WritableStreamCore";
  wCoreDef.finalizer = writableCoreFinalizer;
  wCoreDef.gc_mark = writableCoreGcMark;
  JS_NewClass(rt, g_writableCoreClassId, &wCoreDef);

  JSClassDef wsDef{};
  wsDef.class_name = "WritableStream";
  wsDef.finalizer = writableStreamFinalizer;
  wsDef.gc_mark = writableStreamGcMark;
  JS_NewClass(rt, g_writableStreamClassId, &wsDef);

  JSClassDef wrDef{};
  wrDef.class_name = "WritableStreamDefaultWriter";
  wrDef.finalizer = writerFinalizer;
  wrDef.gc_mark = writerGcMark;
  JS_NewClass(rt, g_writerClassId, &wrDef);

  JSClassDef wcDef{};
  wcDef.class_name = "WritableStreamDefaultController";
  wcDef.finalizer = writableCtrlFinalizer;
  wcDef.gc_mark = writableCtrlGcMark;
  JS_NewClass(rt, g_writableCtrlClassId, &wcDef);

  JSClassDef tCoreDef{};
  tCoreDef.class_name = "TransformStreamCore";
  tCoreDef.finalizer = transformCoreFinalizer;
  tCoreDef.gc_mark = transformCoreGcMark;
  JS_NewClass(rt, g_transformCoreClassId, &tCoreDef);

  JSClassDef tsDef{};
  tsDef.class_name = "TransformStream";
  tsDef.finalizer = transformStreamFinalizer;
  tsDef.gc_mark = transformStreamGcMark;
  JS_NewClass(rt, g_transformStreamClassId, &tsDef);

  JSClassDef tcDef{};
  tcDef.class_name = "TransformStreamDefaultController";
  tcDef.finalizer = transformCtrlFinalizer;
  tcDef.gc_mark = transformCtrlGcMark;
  JS_NewClass(rt, g_transformCtrlClassId, &tcDef);

  JSClassDef psDef{};
  psDef.class_name = "PipeState";
  psDef.finalizer = pipeStateFinalizer;
  psDef.gc_mark = pipeStateGcMark;
  JS_NewClass(rt, g_pipeStateClassId, &psDef);

  // ReadableStreamDefaultController prototype
  ScopedValue ctrlProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, ctrlProto.get(), "desiredSize", ctrlDesiredSize);
  JS_SetPropertyStr(ctx, ctrlProto.get(), "enqueue", JS_NewCFunction(ctx, ctrlEnqueue, "enqueue", 1));
  JS_SetPropertyStr(ctx, ctrlProto.get(), "close", JS_NewCFunction(ctx, ctrlClose, "close", 0));
  JS_SetPropertyStr(ctx, ctrlProto.get(), "error", JS_NewCFunction(ctx, ctrlError, "error", 1));
  JS_SetClassProto(ctx, g_controllerClassId, ctrlProto.release());

  // ReadableStreamDefaultReader prototype
  ScopedValue rProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, rProto.get(), "closed", readerClosed);
  JS_SetPropertyStr(ctx, rProto.get(), "read", JS_NewCFunction(ctx, readerRead, "read", 0));
  JS_SetPropertyStr(ctx, rProto.get(), "cancel", JS_NewCFunction(ctx, readerCancel, "cancel", 1));
  JS_SetPropertyStr(ctx, rProto.get(), "releaseLock", JS_NewCFunction(ctx, readerReleaseLock, "releaseLock", 0));
  JS_SetClassProto(ctx, g_readerClassId, rProto.release());

  // ReadableStreamAsyncIterator prototype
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
  JS_SetPropertyStr(ctx, sProto.get(), "pipeTo", JS_NewCFunction(ctx, streamPipeTo, "pipeTo", 1));
  JS_SetPropertyStr(ctx, sProto.get(), "pipeThrough", JS_NewCFunction(ctx, streamPipeThrough, "pipeThrough", 1));
  JS_SetProperty(ctx, sProto.get(), asyncIterAtom,
                 JS_NewCFunction(ctx, streamAsyncIterator, "[Symbol.asyncIterator]", 0));
  JS_FreeAtom(ctx, asyncIterAtom);
  JS_SetClassProto(ctx, g_streamClassId, sProto.dup());

  ScopedValue sCtor(ctx, JS_NewCFunction2(ctx, streamCtor, "ReadableStream", 1,
                                          JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, sCtor.get(), sProto.get());

  // WritableStreamDefaultController prototype
  ScopedValue wcProto(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, wcProto.get(), "error", JS_NewCFunction(ctx, writableCtrlError, "error", 1));
  JS_SetClassProto(ctx, g_writableCtrlClassId, wcProto.release());

  // WritableStreamDefaultWriter prototype
  ScopedValue wrProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, wrProto.get(), "closed", writerGetClosed);
  defineGetter(ctx, wrProto.get(), "ready", writerGetReady);
  defineGetter(ctx, wrProto.get(), "desiredSize", writerGetDesiredSize);
  JS_SetPropertyStr(ctx, wrProto.get(), "write", JS_NewCFunction(ctx, writerWrite, "write", 1));
  JS_SetPropertyStr(ctx, wrProto.get(), "close", JS_NewCFunction(ctx, writerClose, "close", 0));
  JS_SetPropertyStr(ctx, wrProto.get(), "abort", JS_NewCFunction(ctx, writerAbort, "abort", 1));
  JS_SetPropertyStr(ctx, wrProto.get(), "releaseLock", JS_NewCFunction(ctx, writerReleaseLock, "releaseLock", 0));
  JS_SetClassProto(ctx, g_writerClassId, wrProto.release());

  // WritableStream prototype
  ScopedValue wsProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, wsProto.get(), "locked", writableGetLocked);
  JS_SetPropertyStr(ctx, wsProto.get(), "getWriter", JS_NewCFunction(ctx, writableGetWriter, "getWriter", 0));
  JS_SetPropertyStr(ctx, wsProto.get(), "close", JS_NewCFunction(ctx, writableStreamClose, "close", 0));
  JS_SetPropertyStr(ctx, wsProto.get(), "abort", JS_NewCFunction(ctx, writableStreamAbort, "abort", 1));
  JS_SetClassProto(ctx, g_writableStreamClassId, wsProto.dup());

  ScopedValue wsCtor(ctx, JS_NewCFunction2(ctx, writableStreamCtor, "WritableStream", 1,
                                           JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, wsCtor.get(), wsProto.get());

  // TransformStreamDefaultController prototype
  ScopedValue tcProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, tcProto.get(), "desiredSize", transformCtrlDesiredSize);
  JS_SetPropertyStr(ctx, tcProto.get(), "enqueue", JS_NewCFunction(ctx, transformCtrlEnqueue, "enqueue", 1));
  JS_SetPropertyStr(ctx, tcProto.get(), "terminate", JS_NewCFunction(ctx, transformCtrlTerminate, "terminate", 0));
  JS_SetPropertyStr(ctx, tcProto.get(), "error", JS_NewCFunction(ctx, transformCtrlError, "error", 1));
  JS_SetClassProto(ctx, g_transformCtrlClassId, tcProto.release());

  // TransformStream prototype
  ScopedValue tsProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, tsProto.get(), "readable", transformGetReadable);
  defineGetter(ctx, tsProto.get(), "writable", transformGetWritable);
  JS_SetClassProto(ctx, g_transformStreamClassId, tsProto.dup());

  ScopedValue tsCtor(ctx, JS_NewCFunction2(ctx, transformStreamCtor, "TransformStream", 0,
                                           JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, tsCtor.get(), tsProto.get());

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  JS_SetPropertyStr(ctx, global.get(), "ReadableStream", sCtor.release());
  JS_SetPropertyStr(ctx, global.get(), "WritableStream", wsCtor.release());
  JS_SetPropertyStr(ctx, global.get(), "TransformStream", tsCtor.release());
}

}  // namespace exp_qjs
