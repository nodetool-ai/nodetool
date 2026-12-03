#include "web_abort.h"
#include "qjs_util.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace nodetool::host::web {
namespace {

JSClassID g_signalClassId = 0;
JSClassID g_controllerClassId = 0;

struct JsListener {
  JSValue fn = JS_UNDEFINED;
  bool once = false;
};

struct NativeListener {
  uint64_t id = 0;
  std::function<void(JSContext*, JSValueConst)> cb;
};

// Shared ownership justification (native-rules #1): AbortSignal.timeout()
// timers and AbortSignal.any() source links hold std::weak_ptr<SignalState>
// so callbacks never dangle if the JS AbortSignal is garbage-collected first.
struct SignalState {
  JSContext* ctx = nullptr;
  bool aborted = false;
  JSValue reason = JS_UNDEFINED;
  JSValue onabort = JS_UNDEFINED;
  std::vector<JsListener> jsListeners;
  std::vector<NativeListener> nativeListeners;
  uint64_t nextNativeId = 1;
  bool alive = true;

  void freeJsValues(JSRuntime* rt) {
    JS_FreeValueRT(rt, reason);
    reason = JS_UNDEFINED;
    JS_FreeValueRT(rt, onabort);
    onabort = JS_UNDEFINED;
    for (auto& l : jsListeners) JS_FreeValueRT(rt, l.fn);
    jsListeners.clear();
    nativeListeners.clear();
    alive = false;
  }
};

struct SignalBox {
  std::shared_ptr<SignalState> state;
};

struct ControllerBox {
  JSValue signalObj = JS_UNDEFINED;
  std::weak_ptr<SignalState> signalState;
};

void triggerAbort(JSContext* ctx, const std::shared_ptr<SignalState>& st,
                  JSValueConst signalObj, JSValueConst explicitReason) {
  if (!st || !st->alive || st->aborted) return;
  st->aborted = true;
  if (!JS_IsUndefined(explicitReason)) {
    st->reason = JS_DupValue(ctx, explicitReason);
  } else {
    st->reason = makeDOMException(ctx, "This operation was aborted", "AbortError");
  }

  ScopedValue ev(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, ev.get(), "type", JS_NewString(ctx, "abort"));
  if (!JS_IsUndefined(signalObj)) {
    JS_SetPropertyStr(ctx, ev.get(), "target", JS_DupValue(ctx, signalObj));
    JS_SetPropertyStr(ctx, ev.get(), "currentTarget", JS_DupValue(ctx, signalObj));
  }

  auto jsSnapshot = std::move(st->jsListeners);
  st->jsListeners.clear();
  for (auto& l : jsSnapshot) {
    JSValue argv[1] = {ev.get()};
    ScopedValue res(ctx, JS_Call(ctx, l.fn, signalObj, 1, argv));
    JS_FreeValue(ctx, l.fn);
  }

  if (JS_IsFunction(ctx, st->onabort)) {
    JSValue argv[1] = {ev.get()};
    ScopedValue res(ctx, JS_Call(ctx, st->onabort, signalObj, 1, argv));
  }

  auto nativeSnapshot = std::move(st->nativeListeners);
  st->nativeListeners.clear();
  for (auto& nl : nativeSnapshot) {
    if (nl.cb) nl.cb(ctx, st->reason);
  }
}

JSValue createSignalObject(JSContext* ctx, std::shared_ptr<SignalState>* outState = nullptr) {
  ScopedValue proto(ctx, JS_GetClassProto(ctx, g_signalClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_signalClassId);
  if (JS_IsException(obj)) return JS_EXCEPTION;
  auto st = std::make_shared<SignalState>();
  st->ctx = ctx;
  auto box = std::make_unique<SignalBox>();
  box->state = st;
  if (outState) *outState = st;
  JS_SetOpaque(obj, box.release());
  return obj;
}

std::shared_ptr<SignalState> getSignalState(JSContext* ctx, JSValueConst val) {
  auto* box = static_cast<SignalBox*>(JS_GetOpaque2(ctx, val, g_signalClassId));
  return box ? box->state : nullptr;
}

std::shared_ptr<SignalState> tryGetSignalState(JSValueConst val) {
  auto* box = static_cast<SignalBox*>(JS_GetOpaque(val, g_signalClassId));
  return box ? box->state : nullptr;
}

void signalFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<SignalBox*>(JS_GetOpaque(val, g_signalClassId));
  std::unique_ptr<SignalBox> owned(raw);
  if (owned && owned->state) {
    owned->state->freeJsValues(rt);
  }
}

void signalGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<SignalBox*>(JS_GetOpaque(val, g_signalClassId))) {
    if (box->state) {
      JS_MarkValue(rt, box->state->reason, markFunc);
      JS_MarkValue(rt, box->state->onabort, markFunc);
      for (const auto& l : box->state->jsListeners) {
        JS_MarkValue(rt, l.fn, markFunc);
      }
    }
  }
}

JSValue signalCtor(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  return JS_ThrowTypeError(ctx, "Illegal constructor");
}

JSValue signalGetAborted(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto st = getSignalState(ctx, self);
  return st ? JS_NewBool(ctx, st->aborted) : JS_EXCEPTION;
}

JSValue signalGetReason(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto st = getSignalState(ctx, self);
  return st ? JS_DupValue(ctx, st->reason) : JS_EXCEPTION;
}

JSValue signalGetOnabort(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto st = getSignalState(ctx, self);
  return st ? JS_DupValue(ctx, st->onabort) : JS_EXCEPTION;
}

JSValue signalSetOnabort(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto st = getSignalState(ctx, self);
  if (!st) return JS_EXCEPTION;
  JS_FreeValue(ctx, st->onabort);
  st->onabort = (argc >= 1 && JS_IsFunction(ctx, argv[0])) ? JS_DupValue(ctx, argv[0]) : JS_NULL;
  return JS_UNDEFINED;
}

JSValue signalThrowIfAborted(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto st = getSignalState(ctx, self);
  if (!st) return JS_EXCEPTION;
  if (st->aborted) return JS_Throw(ctx, JS_DupValue(ctx, st->reason));
  return JS_UNDEFINED;
}

JSValue signalAddEventListener(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto st = getSignalState(ctx, self);
  if (!st || argc < 2) return JS_UNDEFINED;
  if (jsToString(ctx, argv[0]) != "abort" || !JS_IsFunction(ctx, argv[1])) return JS_UNDEFINED;
  if (st->aborted) return JS_UNDEFINED;

  bool once = false;
  if (argc >= 3 && JS_IsObject(argv[2])) {
    ScopedValue o(ctx, JS_GetPropertyStr(ctx, argv[2], "once"));
    once = JS_ToBool(ctx, o.get()) > 0;
  }
  for (const auto& existing : st->jsListeners) {
    if (JS_VALUE_GET_PTR(existing.fn) == JS_VALUE_GET_PTR(argv[1])) return JS_UNDEFINED;
  }
  st->jsListeners.push_back(JsListener{JS_DupValue(ctx, argv[1]), once});
  return JS_UNDEFINED;
}

JSValue signalRemoveEventListener(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto st = getSignalState(ctx, self);
  if (!st || argc < 2) return JS_UNDEFINED;
  if (jsToString(ctx, argv[0]) != "abort") return JS_UNDEFINED;
  void* ptr = JS_VALUE_GET_PTR(argv[1]);
  for (auto it = st->jsListeners.begin(); it != st->jsListeners.end(); ++it) {
    if (JS_VALUE_GET_PTR(it->fn) == ptr) {
      JS_FreeValue(ctx, it->fn);
      st->jsListeners.erase(it);
      break;
    }
  }
  return JS_UNDEFINED;
}

JSValue signalDispatchEvent(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto st = getSignalState(ctx, self);
  if (!st || argc < 1 || !JS_IsObject(argv[0])) return JS_TRUE;
  ScopedValue typeVal(ctx, JS_GetPropertyStr(ctx, argv[0], "type"));
  if (jsToString(ctx, typeVal.get()) != "abort") return JS_TRUE;

  std::vector<JsListener> keep;
  auto snapshot = std::move(st->jsListeners);
  st->jsListeners.clear();
  for (auto& l : snapshot) {
    JSValue callArgs[1] = {argv[0]};
    ScopedValue r(ctx, JS_Call(ctx, l.fn, self, 1, callArgs));
    if (l.once) {
      JS_FreeValue(ctx, l.fn);
    } else {
      keep.push_back(l);
    }
  }
  for (auto& l : keep) st->jsListeners.push_back(l);
  if (JS_IsFunction(ctx, st->onabort)) {
    JSValue callArgs[1] = {argv[0]};
    ScopedValue r(ctx, JS_Call(ctx, st->onabort, self, 1, callArgs));
  }
  return JS_TRUE;
}

JSValue signalStaticAbort(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  std::shared_ptr<SignalState> st;
  ScopedValue obj(ctx, createSignalObject(ctx, &st));
  if (JS_IsException(obj.get())) return JS_EXCEPTION;
  triggerAbort(ctx, st, obj.get(), argc >= 1 ? argv[0] : JS_UNDEFINED);
  return obj.release();
}

JSValue signalStaticTimeout(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  double ms = 0;
  if (argc >= 1) JS_ToFloat64(ctx, &ms, argv[0]);
  if (ms < 0 || !std::isfinite(ms)) ms = 0;
  std::shared_ptr<SignalState> st;
  ScopedValue obj(ctx, createSignalObject(ctx, &st));
  if (JS_IsException(obj.get())) return JS_EXCEPTION;

  std::weak_ptr<SignalState> weak = st;
  hostServices(ctx).scheduleTimer(
      std::chrono::milliseconds(static_cast<int64_t>(ms)), [weak, ctx]() {
        if (auto locked = weak.lock(); locked && locked->alive) {
          ScopedValue reason(ctx, makeDOMException(ctx, "The operation timed out.", "TimeoutError"));
          triggerAbort(ctx, locked, JS_UNDEFINED, reason.get());
        }
      });
  return obj.release();
}

JSValue signalStaticAny(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  std::shared_ptr<SignalState> outSt;
  ScopedValue outObj(ctx, createSignalObject(ctx, &outSt));
  if (JS_IsException(outObj.get())) return JS_EXCEPTION;
  if (argc < 1) return outObj.release();

  // Read input signals array/iterable.
  std::vector<std::shared_ptr<SignalState>> sources;
  ScopedValue lenVal(ctx, JS_GetPropertyStr(ctx, argv[0], "length"));
  uint32_t len = 0;
  if (JS_ToUint32(ctx, &len, lenVal.get()) == 0) {
    for (uint32_t i = 0; i < len; ++i) {
      ScopedValue item(ctx, JS_GetPropertyUint32(ctx, argv[0], i));
      if (auto src = tryGetSignalState(item.get())) {
        if (src->aborted) {
          triggerAbort(ctx, outSt, outObj.get(), src->reason);
          return outObj.release();
        }
        sources.push_back(std::move(src));
      }
    }
  }

  std::weak_ptr<SignalState> weakOut = outSt;
  for (auto& src : sources) {
    uint64_t lid = src->nextNativeId++;
    src->nativeListeners.push_back(NativeListener{
        lid, [weakOut](JSContext* c, JSValueConst reason) {
          if (auto locked = weakOut.lock(); locked && locked->alive) {
            triggerAbort(c, locked, JS_UNDEFINED, reason);
          }
        }});
  }
  return outObj.release();
}

// --- AbortController ---

void controllerFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<ControllerBox*>(JS_GetOpaque(val, g_controllerClassId));
  std::unique_ptr<ControllerBox> owned(raw);
  if (owned) {
    JS_FreeValueRT(rt, owned->signalObj);
  }
}

void controllerGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* box = static_cast<ControllerBox*>(JS_GetOpaque(val, g_controllerClassId))) {
    JS_MarkValue(rt, box->signalObj, markFunc);
  }
}

JSValue controllerCtor(JSContext* ctx, JSValueConst newTarget, int, JSValueConst*) {
  std::shared_ptr<SignalState> st;
  ScopedValue sigObj(ctx, createSignalObject(ctx, &st));
  if (JS_IsException(sigObj.get())) return JS_EXCEPTION;

  auto box = std::make_unique<ControllerBox>();
  box->signalObj = sigObj.release();
  box->signalState = st;

  ScopedValue proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) {
    JS_FreeValue(ctx, box->signalObj);
    return JS_EXCEPTION;
  }
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_controllerClassId);
  if (JS_IsException(obj)) {
    JS_FreeValue(ctx, box->signalObj);
    return JS_EXCEPTION;
  }
  JS_SetOpaque(obj, box.release());
  return obj;
}

JSValue controllerGetSignal(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* box = static_cast<ControllerBox*>(JS_GetOpaque2(ctx, self, g_controllerClassId));
  return box ? JS_DupValue(ctx, box->signalObj) : JS_EXCEPTION;
}

JSValue controllerAbort(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
  auto* box = static_cast<ControllerBox*>(JS_GetOpaque2(ctx, self, g_controllerClassId));
  if (!box) return JS_EXCEPTION;
  if (auto st = box->signalState.lock()) {
    triggerAbort(ctx, st, box->signalObj, argc >= 1 ? argv[0] : JS_UNDEFINED);
  }
  return JS_UNDEFINED;
}

}  // namespace

bool isAbortSignal(JSContext*, JSValueConst val) {
  return tryGetSignalState(val) != nullptr;
}

bool isAbortSignalAborted(JSContext*, JSValueConst signalVal) {
  auto st = tryGetSignalState(signalVal);
  return st && st->aborted;
}

JSValue getAbortSignalReason(JSContext* ctx, JSValueConst signalVal) {
  auto st = tryGetSignalState(signalVal);
  if (st && !JS_IsUndefined(st->reason)) return JS_DupValue(ctx, st->reason);
  return makeDOMException(ctx, "The operation was aborted.", "AbortError");
}

uint64_t addNativeAbortListener(JSContext*, JSValueConst signalVal,
                                std::function<void(JSContext*, JSValueConst reason)> cb) {
  auto st = tryGetSignalState(signalVal);
  if (!st || !st->alive || st->aborted) return 0;
  uint64_t id = st->nextNativeId++;
  st->nativeListeners.push_back(NativeListener{id, std::move(cb)});
  return id;
}

void removeNativeAbortListener(JSContext*, JSValueConst signalVal, uint64_t listenerId) {
  if (listenerId == 0) return;
  auto st = tryGetSignalState(signalVal);
  if (!st) return;
  std::erase_if(st->nativeListeners, [listenerId](const NativeListener& n) {
    return n.id == listenerId;
  });
}

void installAbort(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  if (g_signalClassId == 0) JS_NewClassID(rt, &g_signalClassId);
  if (g_controllerClassId == 0) JS_NewClassID(rt, &g_controllerClassId);

  JSClassDef sigDef{};
  sigDef.class_name = "AbortSignal";
  sigDef.finalizer = signalFinalizer;
  sigDef.gc_mark = signalGcMark;
  JS_NewClass(rt, g_signalClassId, &sigDef);

  JSClassDef ctrlDef{};
  ctrlDef.class_name = "AbortController";
  ctrlDef.finalizer = controllerFinalizer;
  ctrlDef.gc_mark = controllerGcMark;
  JS_NewClass(rt, g_controllerClassId, &ctrlDef);

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));

  // AbortSignal
  ScopedValue sigProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, sigProto.get(), "aborted", signalGetAborted);
  defineGetter(ctx, sigProto.get(), "reason", signalGetReason);
  defineGetterSetter(ctx, sigProto.get(), "onabort", signalGetOnabort, signalSetOnabort);
  JS_SetPropertyStr(ctx, sigProto.get(), "throwIfAborted",
                    JS_NewCFunction(ctx, signalThrowIfAborted, "throwIfAborted", 0));
  JS_SetPropertyStr(ctx, sigProto.get(), "addEventListener",
                    JS_NewCFunction(ctx, signalAddEventListener, "addEventListener", 3));
  JS_SetPropertyStr(ctx, sigProto.get(), "removeEventListener",
                    JS_NewCFunction(ctx, signalRemoveEventListener, "removeEventListener", 2));
  JS_SetPropertyStr(ctx, sigProto.get(), "dispatchEvent",
                    JS_NewCFunction(ctx, signalDispatchEvent, "dispatchEvent", 1));
  JS_SetClassProto(ctx, g_signalClassId, sigProto.dup());

  ScopedValue sigCtor(ctx, JS_NewCFunction2(ctx, signalCtor, "AbortSignal", 0,
                                            JS_CFUNC_constructor, 0));
  JS_SetPropertyStr(ctx, sigCtor.get(), "abort",
                    JS_NewCFunction(ctx, signalStaticAbort, "abort", 1));
  JS_SetPropertyStr(ctx, sigCtor.get(), "timeout",
                    JS_NewCFunction(ctx, signalStaticTimeout, "timeout", 1));
  JS_SetPropertyStr(ctx, sigCtor.get(), "any",
                    JS_NewCFunction(ctx, signalStaticAny, "any", 1));
  JS_SetConstructor(ctx, sigCtor.get(), sigProto.get());
  JS_SetPropertyStr(ctx, global.get(), "AbortSignal", sigCtor.release());

  // AbortController
  ScopedValue ctrlProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, ctrlProto.get(), "signal", controllerGetSignal);
  JS_SetPropertyStr(ctx, ctrlProto.get(), "abort",
                    JS_NewCFunction(ctx, controllerAbort, "abort", 1));
  JS_SetClassProto(ctx, g_controllerClassId, ctrlProto.dup());

  ScopedValue ctrlCtor(ctx, JS_NewCFunction2(ctx, controllerCtor, "AbortController", 0,
                                             JS_CFUNC_constructor, 0));
  JS_SetConstructor(ctx, ctrlCtor.get(), ctrlProto.get());
  JS_SetPropertyStr(ctx, global.get(), "AbortController", ctrlCtor.release());
}

}  // namespace nodetool::host::web
