#pragma once

#include <quickjs.h>

#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace exp_qjs {

// RAII owner for a JSValue tied to a JSContext.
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
  JSValue dup() const noexcept { return ctx_ ? JS_DupValue(ctx_, val_) : JS_UNDEFINED; }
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

inline std::string jsToString(JSContext* ctx, JSValueConst val) {
  size_t len = 0;
  const char* raw = JS_ToCStringLen(ctx, &len, val);
  if (!raw) return {};
  std::string out(raw, len);
  JS_FreeCString(ctx, raw);
  return out;
}

inline JSValue makeNamedError(JSContext* ctx, std::string_view name, std::string_view message) {
  ScopedValue err(ctx, JS_NewError(ctx));
  JS_SetPropertyStr(ctx, err.get(), "name", JS_NewStringLen(ctx, name.data(), name.size()));
  JS_SetPropertyStr(ctx, err.get(), "message", JS_NewStringLen(ctx, message.data(), message.size()));
  return err.release();
}

inline JSValue makeDOMException(JSContext* ctx, std::string_view message, std::string_view name) {
  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  ScopedValue ctor(ctx, JS_GetPropertyStr(ctx, global.get(), "DOMException"));
  if (JS_IsConstructor(ctx, ctor.get())) {
    ScopedValue msgVal(ctx, JS_NewStringLen(ctx, message.data(), message.size()));
    ScopedValue nameVal(ctx, JS_NewStringLen(ctx, name.data(), name.size()));
    JSValue argv[2] = {msgVal.get(), nameVal.get()};
    JSValue res = JS_CallConstructor(ctx, ctor.get(), 2, argv);
    if (!JS_IsException(res)) return res;
    JS_FreeValue(ctx, JS_GetException(ctx));
  }
  return makeNamedError(ctx, name, message);
}

inline JSValue resolvedPromise(JSContext* ctx, JSValue val) {
  PromiseCap cap = PromiseCap::create(ctx);
  ScopedValue ownedVal(ctx, val);
  JSValue argv[1] = {ownedVal.get()};
  ScopedValue r(ctx, JS_Call(ctx, cap.resolve.get(), JS_UNDEFINED, 1, argv));
  return cap.promise.release();
}

inline JSValue rejectedPromise(JSContext* ctx, JSValue err) {
  PromiseCap cap = PromiseCap::create(ctx);
  ScopedValue ownedErr(ctx, err);
  JSValue argv[1] = {ownedErr.get()};
  ScopedValue r(ctx, JS_Call(ctx, cap.reject.get(), JS_UNDEFINED, 1, argv));
  return cap.promise.release();
}

inline void settlePromise(JSContext* ctx, ScopedValue& resolver, JSValue arg) {
  ScopedValue ownedArg(ctx, arg);
  JSValue argv[1] = {ownedArg.get()};
  ScopedValue res(ctx, JS_Call(ctx, resolver.get(), JS_UNDEFINED, 1, argv));
}

// Extracts raw bytes from Uint8Array, any TypedArray/DataView, or ArrayBuffer.
inline bool extractBytes(JSContext* ctx, JSValueConst val, std::vector<uint8_t>& out) {
  if (JS_GetTypedArrayType(val) >= 0) {
    size_t byteOffset = 0;
    size_t byteLen = 0;
    size_t elemSize = 0;
    ScopedValue ab(ctx, JS_GetTypedArrayBuffer(ctx, val, &byteOffset, &byteLen, &elemSize));
    if (!JS_IsException(ab.get())) {
      size_t abSz = 0;
      uint8_t* buf = JS_GetArrayBuffer(ctx, &abSz, ab.get());
      if (byteLen == 0) {
        if (!buf && JS_HasException(ctx)) {
          JS_FreeValue(ctx, JS_GetException(ctx));
          return false;
        }
        out.clear();
        return true;
      }
      if (buf && byteOffset <= abSz && byteLen <= abSz - byteOffset) {
        out.assign(buf + byteOffset, buf + byteOffset + byteLen);
        return true;
      }
    }
    if (JS_HasException(ctx)) JS_FreeValue(ctx, JS_GetException(ctx));
    return false;
  }
  if (JS_IsDataView(val)) {
    ScopedValue ab(ctx, JS_GetPropertyStr(ctx, val, "buffer"));
    ScopedValue offVal(ctx, JS_GetPropertyStr(ctx, val, "byteOffset"));
    ScopedValue lenVal(ctx, JS_GetPropertyStr(ctx, val, "byteLength"));
    if (!JS_IsException(ab.get()) && !JS_IsException(offVal.get()) &&
        !JS_IsException(lenVal.get())) {
      uint64_t byteOffset = 0;
      uint64_t byteLen = 0;
      if (JS_ToIndex(ctx, &byteOffset, offVal.get()) == 0 &&
          JS_ToIndex(ctx, &byteLen, lenVal.get()) == 0) {
        size_t abSz = 0;
        uint8_t* buf = JS_GetArrayBuffer(ctx, &abSz, ab.get());
        if (byteLen == 0) {
          if (!buf && JS_HasException(ctx)) {
            JS_FreeValue(ctx, JS_GetException(ctx));
            return false;
          }
          out.clear();
          return true;
        }
        if (buf && byteOffset <= abSz && byteLen <= abSz - byteOffset) {
          out.assign(buf + byteOffset, buf + byteOffset + byteLen);
          return true;
        }
      }
    }
    if (JS_HasException(ctx)) JS_FreeValue(ctx, JS_GetException(ctx));
    return false;
  }
  if (JS_IsArrayBuffer(val)) {
    size_t abSz = 0;
    uint8_t* buf = JS_GetArrayBuffer(ctx, &abSz, val);
    if (abSz == 0) {
      if (!buf && JS_HasException(ctx)) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return false;
      }
      out.clear();
      return true;
    }
    if (buf) {
      out.assign(buf, buf + abSz);
      return true;
    }
    if (JS_HasException(ctx)) JS_FreeValue(ctx, JS_GetException(ctx));
    return false;
  }
  return false;
}

// Returns an iterator over a JS Array via Array.prototype[Symbol.iterator]().
inline JSValue arrayToIterator(JSContext* ctx, JSValue arrayVal) {
  ScopedValue ownedArr(ctx, arrayVal);
  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  ScopedValue symCtor(ctx, JS_GetPropertyStr(ctx, global.get(), "Symbol"));
  ScopedValue iterSym(ctx, JS_GetPropertyStr(ctx, symCtor.get(), "iterator"));
  JSAtom iterAtom = JS_ValueToAtom(ctx, iterSym.get());
  ScopedValue iterFn(ctx, JS_GetProperty(ctx, ownedArr.get(), iterAtom));
  JS_FreeAtom(ctx, iterAtom);
  if (!JS_IsFunction(ctx, iterFn.get())) {
    return JS_ThrowTypeError(ctx, "Array is not iterable");
  }
  return JS_Call(ctx, iterFn.get(), ownedArr.get(), 0, nullptr);
}

inline JSAtom symbolAtom(JSContext* ctx, const char* symbolName) {
  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  ScopedValue symCtor(ctx, JS_GetPropertyStr(ctx, global.get(), "Symbol"));
  ScopedValue symVal(ctx, JS_GetPropertyStr(ctx, symCtor.get(), symbolName));
  return JS_ValueToAtom(ctx, symVal.get());
}

inline void defineGetter(JSContext* ctx, JSValueConst proto, const char* name, JSCFunction* getter) {
  JSAtom atom = JS_NewAtom(ctx, name);
  ScopedValue fn(ctx, JS_NewCFunction(ctx, getter, name, 0));
  JS_DefinePropertyGetSet(ctx, proto, atom, fn.release(), JS_UNDEFINED,
                          JS_PROP_CONFIGURABLE | JS_PROP_ENUMERABLE);
  JS_FreeAtom(ctx, atom);
}

inline void defineGetterSetter(JSContext* ctx, JSValueConst proto, const char* name,
                               JSCFunction* getter, JSCFunction* setter) {
  JSAtom atom = JS_NewAtom(ctx, name);
  ScopedValue g(ctx, JS_NewCFunction(ctx, getter, name, 0));
  ScopedValue s(ctx, JS_NewCFunction(ctx, setter, name, 1));
  JS_DefinePropertyGetSet(ctx, proto, atom, g.release(), s.release(),
                          JS_PROP_CONFIGURABLE | JS_PROP_ENUMERABLE);
  JS_FreeAtom(ctx, atom);
}

// Per-context host services that C++ web classes call (timers, fetch, logging).
// Thread affinity: QuickJS main thread only.
class HostServices {
public:
  virtual ~HostServices() = default;
  virtual uint64_t scheduleTimer(std::chrono::milliseconds delay, std::function<void()> fn) = 0;
  virtual void cancelTimer(uint64_t timerId) = 0;
  virtual void logLine(const std::string& line) = 0;
};

HostServices& hostServices(JSContext* ctx);

}  // namespace exp_qjs
