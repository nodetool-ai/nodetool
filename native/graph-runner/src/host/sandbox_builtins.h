// Native C++ sandbox built-in functions, bridge bindings, console formatter,
// byte codecs (base64/hex), parallelMap, Canvas 2D recorder, fetch/stream
// wrappers, and global hardening. Zero bootstrap JavaScript required.
#pragma once

#include "host/sandbox_structured_clone.h"
#include "host/sandbox_text_encoding.h"
#include "host/sandbox_url.h"
#include <quickjs.h>
#if defined(__APPLE__)
#include <CommonCrypto/CommonDigest.h>
#include <CommonCrypto/CommonHMAC.h>
#endif
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

namespace gr::host::builtins_native {

// Direct C++ entry points into Session (no JS bridge globals exposed).
struct BridgeHooks {
  using AsyncFn = JSValue (*)(JSContext* ctx, const char* op, JSValueConst argsArray);
  using SyncFn = JSValue (*)(JSContext* ctx, const char* op, JSValueConst argsArray);
  using OpenFn = JSValue (*)(JSContext* ctx, JSValueConst nameVal);

  AsyncFn invokeAsync = nullptr;
  SyncFn invokeSync = nullptr;
  OpenFn invokeOpen = nullptr;
};

// Per-context hook holder (owned by Session; valid for the lifetime of ctx).
inline JSValue makeArgsArray(JSContext* ctx, int argc, JSValueConst* argv) {
  JSValue arr = JS_NewArray(ctx);
  if (JS_IsException(arr)) return JS_EXCEPTION;
  for (int i = 0; i < argc; ++i) {
    JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), JS_DupValue(ctx, argv[i]));
  }
  return arr;
}

inline JSValue resolvePromise(JSContext* ctx, JSValue value) {
  JSValue funcs[2] = {JS_UNDEFINED, JS_UNDEFINED};
  JSValue p = JS_NewPromiseCapability(ctx, funcs);
  if (JS_IsException(p)) {
    JS_FreeValue(ctx, funcs[0]);
    JS_FreeValue(ctx, funcs[1]);
    JS_FreeValue(ctx, value);
    return JS_EXCEPTION;
  }
  JSValue res = JS_Call(ctx, funcs[0], JS_UNDEFINED, 1, &value);
  JS_FreeValue(ctx, res);
  JS_FreeValue(ctx, value);
  JS_FreeValue(ctx, funcs[0]);
  JS_FreeValue(ctx, funcs[1]);
  return p;
}

inline JSValue rejectPromise(JSContext* ctx, JSValue err) {
  JSValue funcs[2] = {JS_UNDEFINED, JS_UNDEFINED};
  JSValue p = JS_NewPromiseCapability(ctx, funcs);
  if (JS_IsException(p)) {
    JS_FreeValue(ctx, funcs[0]);
    JS_FreeValue(ctx, funcs[1]);
    JS_FreeValue(ctx, err);
    return JS_EXCEPTION;
  }
  JSValue res = JS_Call(ctx, funcs[1], JS_UNDEFINED, 1, &err);
  JS_FreeValue(ctx, res);
  JS_FreeValue(ctx, err);
  JS_FreeValue(ctx, funcs[0]);
  JS_FreeValue(ctx, funcs[1]);
  return p;
}

inline JSValue chainPromiseThen(JSContext* ctx, JSValue promise, JSValue onFulfilled,
                                JSValue onRejected = JS_UNDEFINED) {
  if (JS_IsException(promise)) {
    JS_FreeValue(ctx, onFulfilled);
    JS_FreeValue(ctx, onRejected);
    return JS_EXCEPTION;
  }
  JSValue thenFn = JS_GetPropertyStr(ctx, promise, "then");
  if (JS_IsException(thenFn)) {
    JS_FreeValue(ctx, promise);
    JS_FreeValue(ctx, onFulfilled);
    JS_FreeValue(ctx, onRejected);
    return JS_EXCEPTION;
  }
  JSValue args[2] = {onFulfilled, onRejected};
  JSValue chained = JS_Call(ctx, thenFn, promise, JS_IsUndefined(onRejected) ? 1 : 2, args);
  JS_FreeValue(ctx, thenFn);
  JS_FreeValue(ctx, promise);
  JS_FreeValue(ctx, onFulfilled);
  JS_FreeValue(ctx, onRejected);
  return chained;
}

// ---------------------------------------------------------------------------
// toBase64 / fromBase64 / toHex / fromHex
// ---------------------------------------------------------------------------

// Largest array-like (`{length: n}`) accepted as bytes. Real byte buffers are
// already bounded by the guest memory limit.
inline constexpr int64_t kMaxArrayLikeBytes = int64_t{16} * 1024 * 1024;

bool pollBytesInterrupt(JSContext* ctx);

inline bool extractBytesInput(JSContext* ctx, JSValueConst input, const char* where,
                              std::vector<uint8_t>& owned, const uint8_t*& outPtr,
                              size_t& outLen) try {
  if (JS_IsString(input)) {
    size_t len = 0;
    const auto freeString = [ctx](const char* value) { JS_FreeCString(ctx, value); };
    std::unique_ptr<const char, decltype(freeString)> s(JS_ToCStringLen(ctx, &len, input), freeString);
    if (!s) return false;
    const auto* bytes = reinterpret_cast<const uint8_t*>(s.get());
    owned.clear();
    owned.reserve(len);
    size_t nextPoll = 0;
    for (size_t i = 0; i < len;) {
      if (i >= nextPoll) {
        if (!pollBytesInterrupt(ctx)) {
          return false;
        }
        nextPoll = i + 4096;
      }
      if (text_encoding::isWtf8Surrogate(bytes + i, len - i)) {
        owned.push_back(0xEF);
        owned.push_back(0xBF);
        owned.push_back(0xBD);
        i += 3;
      } else {
        owned.push_back(bytes[i]);
        ++i;
      }
    }
    outPtr = owned.data();
    outLen = owned.size();
    return true;
  }

  // Fast path: Uint8Array / TypedArray. Keep a copy because extracting a
  // second argument (HMAC) can invoke a guest getter that detaches this buffer.
  if (JS_GetTypedArrayType(input) == JS_TYPED_ARRAY_UINT8) {
    size_t off = 0, len = 0;
    QuickJsValueOwner buf(ctx, JS_GetTypedArrayBuffer(ctx, input, &off, &len, nullptr));
    if (JS_IsException(buf.get())) {
      return false;
    }
    size_t bufSize = 0;
    uint8_t* ptr = JS_GetArrayBuffer(ctx, &bufSize, buf.get());
    if (JS_HasException(ctx)) {
      return false;
    }
    if (off <= bufSize && len <= bufSize - off) {
      owned.clear();
      if (len) {
        owned.assign(ptr + off, ptr + off + len);
      }
      outPtr = owned.data();
      outLen = owned.size();
      return true;
    }
  }

  // Array-like fallback with numeric `.length` (matching interpreter.ts __asBytes).
  if (JS_IsObject(input)) {
    JSValue lenVal = JS_GetPropertyStr(ctx, input, "length");
    if (JS_IsException(lenVal)) return false;
    if (JS_IsNumber(lenVal)) {
      double rawLength = 0;
      const int status = JS_ToFloat64(ctx, &rawLength, lenVal);
      JS_FreeValue(ctx, lenVal);
      if (status < 0) {
        return false;
      }
      if (!std::isfinite(rawLength) || rawLength > static_cast<double>(kMaxArrayLikeBytes)) {
        JS_ThrowRangeError(ctx, "%s: array-like input exceeds byte limit", where);
        return false;
      }
      const int64_t len = rawLength > 0 ? static_cast<int64_t>(rawLength) : 0;
      if (!pollBytesInterrupt(ctx)) {
        return false;
      }
      owned.resize(static_cast<size_t>(len));
      for (int64_t i = 0; i < len; ++i) {
        if ((static_cast<uint64_t>(i) & uint64_t{4095}) == 0 && !pollBytesInterrupt(ctx)) {
          return false;
        }
        JSValue item = JS_GetPropertyUint32(ctx, input, static_cast<uint32_t>(i));
        if (JS_IsException(item)) return false;
        uint32_t v = 0;
        const int converted = JS_ToUint32(ctx, &v, item);
        JS_FreeValue(ctx, item);
        if (converted < 0) {
          return false;
        }
        owned[static_cast<size_t>(i)] = static_cast<uint8_t>(v & 0xFFu);
      }
      outPtr = owned.data();
      outLen = owned.size();
      return true;
    }
    JS_FreeValue(ctx, lenVal);

    JSValue thenVal = JS_GetPropertyStr(ctx, input, "then");
    if (JS_IsException(thenVal)) {
      return false;
    }
    const bool isThenable = JS_IsFunction(ctx, thenVal);
    JS_FreeValue(ctx, thenVal);
    if (isThenable) {
      JS_ThrowTypeError(ctx, "%s: expected a Uint8Array or string, got a Promise — await it first", where);
      return false;
    }
  }

  const char* kind = "undefined";
  if (JS_IsNull(input)) kind = "null";
  else if (JS_IsBool(input)) kind = "boolean";
  else if (JS_IsNumber(input)) kind = "number";
  else if (JS_IsBigInt(input)) kind = "bigint";
  else if (JS_IsSymbol(input)) kind = "symbol";
  else if (JS_IsFunction(ctx, input)) kind = "function";
  else if (JS_IsObject(input)) kind = "object";
  JS_ThrowTypeError(ctx, "%s: expected a Uint8Array or string, got a %s", where, kind);
  return false;
} catch (const std::bad_alloc&) {
  JS_ThrowOutOfMemory(ctx);
  return false;
}

inline JSValue toBase64Fn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  static constexpr char kAlpha[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::vector<uint8_t> owned;
  const uint8_t* data = nullptr;
  size_t len = 0;
  if (!extractBytesInput(ctx, argc >= 1 ? argv[0] : JS_UNDEFINED, "toBase64", owned, data, len)) {
    return JS_EXCEPTION;
  }
  std::string out;
  out.resize(((len + 2) / 3) * 4);
  size_t o = 0;
  for (size_t i = 0; i < len; i += 3) {
    const uint32_t c =
        (static_cast<uint32_t>(data[i]) << 16u) |
        (i + 1 < len ? static_cast<uint32_t>(data[i + 1]) << 8u : 0) |
        (i + 2 < len ? static_cast<uint32_t>(data[i + 2]) : 0);
    out[o++] = kAlpha[(c >> 18u) & 63u];
    out[o++] = kAlpha[(c >> 12u) & 63u];
    out[o++] = i + 1 < len ? kAlpha[(c >> 6u) & 63u] : '=';
    out[o++] = i + 2 < len ? kAlpha[c & 63u] : '=';
  }
  return JS_NewStringLen(ctx, out.data(), out.size());
}

inline JSValue fromBase64Fn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  static constexpr auto kLookup = []() {
    std::array<int8_t, 128> t{};
    t.fill(-1);
    constexpr char kAlpha[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (int i = 0; i < 64; ++i)
      t[static_cast<unsigned char>(kAlpha[i])] = static_cast<int8_t>(i);
    t['-'] = 62;
    t['_'] = 63;
    return t;
  }();

  size_t len = 0;
  const char* s = JS_ToCStringLen(ctx, &len, argc >= 1 ? argv[0] : JS_UNDEFINED);
  if (!s) return JS_EXCEPTION;

  std::vector<uint8_t> out;
  out.reserve((len * 3) / 4);
  uint32_t acc = 0;
  int bits = 0;
  for (size_t i = 0; i < len; ++i) {
    const unsigned char c = static_cast<unsigned char>(s[i]);
    const int8_t val = c < 128 ? kLookup[c] : -1;
    if (val < 0) continue;
    acc = ((acc << 6u) | static_cast<uint32_t>(val)) & 0xFFFFFFu;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(
          static_cast<uint8_t>((acc >> static_cast<unsigned>(bits)) & 0xFFu));
    }
  }
  JS_FreeCString(ctx, s);
  return JS_NewUint8ArrayCopy(ctx, out.data(), out.size());
}

inline JSValue toHexFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  static constexpr char kHex[] = "0123456789abcdef";
  std::vector<uint8_t> owned;
  const uint8_t* data = nullptr;
  size_t len = 0;
  if (!extractBytesInput(ctx, argc >= 1 ? argv[0] : JS_UNDEFINED, "toHex", owned, data, len)) {
    return JS_EXCEPTION;
  }
  std::string out;
  out.resize(len * 2);
  for (size_t i = 0; i < len; ++i) {
    out[i * 2] = kHex[(static_cast<unsigned>(data[i]) >> 4u) & 0x0Fu];
    out[i * 2 + 1] = kHex[data[i] & 0x0Fu];
  }
  return JS_NewStringLen(ctx, out.data(), out.size());
}

inline JSValue fromHexFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  size_t len = 0;
  const char* s = JS_ToCStringLen(ctx, &len, argc >= 1 ? argv[0] : JS_UNDEFINED);
  if (!s) return JS_EXCEPTION;

  std::vector<uint8_t> out;
  out.reserve(len / 2);
  int hi = -1;
  for (size_t i = 0; i < len; ++i) {
    const unsigned char c = static_cast<unsigned char>(s[i]);
    int nib = -1;
    if (c >= '0' && c <= '9') nib = c - '0';
    else if (c >= 'a' && c <= 'f') nib = c - 'a' + 10;
    else if (c >= 'A' && c <= 'F') nib = c - 'A' + 10;
    else continue;
    if (hi < 0) {
      hi = nib;
    } else {
      out.push_back(static_cast<uint8_t>((static_cast<unsigned>(hi) << 4u) |
                                         static_cast<unsigned>(nib)));
      hi = -1;
    }
  }
  JS_FreeCString(ctx, s);
  return JS_NewUint8ArrayCopy(ctx, out.data(), out.size());
}

// ---------------------------------------------------------------------------
// Console formatting (circular-safe, function-label safe)
// ---------------------------------------------------------------------------

inline std::string consoleScalarString(JSContext* ctx, JSValueConst value) {
  JSValue rendered = JS_UNDEFINED;
  if (JS_IsSymbol(value)) {
    QuickJsValueOwner global(ctx, JS_GetGlobalObject(ctx));
    QuickJsValueOwner stringFn(ctx, JS_GetPropertyStr(ctx, global.get(), "String"));
    if (!JS_IsException(stringFn.get())) {
      rendered = JS_Call(ctx, stringFn.get(), JS_UNDEFINED, 1, &value);
    } else {
      rendered = JS_EXCEPTION;
    }
  } else {
    rendered = JS_ToString(ctx, value);
  }
  QuickJsValueOwner text(ctx, rendered);
  if (JS_IsException(text.get())) {
    QuickJsValueOwner error(ctx, JS_GetException(ctx));
    return "[unprintable]";
  }
  const auto freeString = [ctx](const char* str) { JS_FreeCString(ctx, str); };
  std::unique_ptr<const char, decltype(freeString)> str(JS_ToCString(ctx, text.get()), freeString);
  if (!str) {
    QuickJsValueOwner error(ctx, JS_GetException(ctx));
    return "[unprintable]";
  }
  return str.get();
}

inline void formatJsonValue(JSContext* ctx, JSValueConst val, std::unordered_set<void*>& seen,
                            int indent, std::string& out);

inline void appendJsonString(std::string_view s, std::string& out) {
  out.push_back('"');
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
        break;
    }
  }
  out.push_back('"');
}

inline std::string functionLabel(JSContext* ctx, JSValueConst fn) {
  JSValue nameVal = JS_GetPropertyStr(ctx, fn, "name");
  std::string label = "[Function: ";
  if (JS_IsString(nameVal)) {
    const char* s = JS_ToCString(ctx, nameVal);
    if (s && s[0] != '\0') label += s;
    else label += "anonymous";
    if (s) JS_FreeCString(ctx, s);
  } else {
    label += "anonymous";
  }
  JS_FreeValue(ctx, nameVal);
  label.push_back(']');
  return label;
}

inline void formatJsonValue(JSContext* ctx, JSValueConst val, std::unordered_set<void*>& seen,
                            int indent, std::string& out) {
  if (out.size() > 4100) return;  // Truncated at 4000 chars anyway.
  if (JS_IsNull(val)) {
    out += "null";
    return;
  }
  if (JS_IsBool(val)) {
    out += (JS_ToBool(ctx, val) > 0 ? "true" : "false");
    return;
  }
  if (JS_IsNumber(val)) {
    double d = 0;
    JS_ToFloat64(ctx, &d, val);
    if (!std::isfinite(d)) {
      out += "null";
      return;
    }
    const char* s = JS_ToCString(ctx, val);
    if (s) {
      out += s;
      JS_FreeCString(ctx, s);
    }
    return;
  }
  if (JS_IsString(val)) {
    size_t len = 0;
    const char* s = JS_ToCStringLen(ctx, &len, val);
    if (s) {
      appendJsonString(std::string_view(s, len), out);
      JS_FreeCString(ctx, s);
    }
    return;
  }
  if (JS_IsFunction(ctx, val)) {
    appendJsonString(functionLabel(ctx, val), out);
    return;
  }
  if (JS_IsBigInt(val) || JS_IsSymbol(val)) {
    appendJsonString(consoleScalarString(ctx, val), out);
    return;
  }
  if (!JS_IsObject(val)) {
    out += "null";
    return;
  }
  void* ptr = JS_VALUE_GET_PTR(val);
  if (!seen.insert(ptr).second) {
    out += "\"[Circular]\"";
    return;
  }

  const std::string pad(static_cast<size_t>(indent), ' ');
  const std::string childPad(static_cast<size_t>(indent + 2), ' ');

  if (JS_IsArray(val)) {
    int64_t len = 0;
    JS_GetLength(ctx, val, &len);
    if (len == 0) {
      out += "[]";
    } else {
      out += "[\n";
      for (int64_t i = 0; i < len && out.size() <= 4100; ++i) {
        if (i > 0) out += ",\n";
        out += childPad;
        JSValue elem = JS_GetPropertyUint32(ctx, val, static_cast<uint32_t>(i));
        if (JS_IsException(elem)) {
          JS_FreeValue(ctx, JS_GetException(ctx));
          out += "null";
        } else if (JS_IsUndefined(elem)) {
          out += "null";
          JS_FreeValue(ctx, elem);
        } else {
          formatJsonValue(ctx, elem, seen, indent + 2, out);
          JS_FreeValue(ctx, elem);
        }
      }
      out += "\n" + pad + "]";
    }
  } else {
    JSPropertyEnum* props = nullptr;
    uint32_t count = 0;
    if (JS_GetOwnPropertyNames(ctx, &props, &count, val,
                               kQuickJsEnumerableStrings) < 0) {
      JS_FreeValue(ctx, JS_GetException(ctx));
      out += "{}";
    } else {
      bool first = true;
      for (uint32_t i = 0; i < count && out.size() <= 4100; ++i) {
        JSValue pv = JS_GetProperty(ctx, val, props[i].atom);
        if (JS_IsException(pv)) {
          JS_FreeValue(ctx, JS_GetException(ctx));
          continue;
        }
        if (JS_IsUndefined(pv)) {
          JS_FreeValue(ctx, pv);
          continue;
        }
        if (first) {
          out += "{\n";
          first = false;
        } else {
          out += ",\n";
        }
        out += childPad;
        const char* k = JS_AtomToCString(ctx, props[i].atom);
        if (k) {
          appendJsonString(k, out);
          JS_FreeCString(ctx, k);
        } else {
          out += "\"\"";
        }
        out += ": ";
        formatJsonValue(ctx, pv, seen, indent + 2, out);
        JS_FreeValue(ctx, pv);
      }
      if (first) out += "{}";
      else out += "\n" + pad + "}";
      for (uint32_t j = 0; j < count; ++j) JS_FreeAtom(ctx, props[j].atom);
      js_free(ctx, props);
    }
  }
  seen.erase(ptr);
}

inline std::string formatConsoleArg(JSContext* ctx, JSValueConst val) {
  if (JS_IsNull(val)) return "null";
  if (JS_IsUndefined(val)) return "undefined";
  if (JS_IsString(val)) {
    size_t len = 0;
    const char* s = JS_ToCStringLen(ctx, &len, val);
    std::string out = s ? std::string(s, len) : std::string{};
    if (s) JS_FreeCString(ctx, s);
    return out;
  }
  if (JS_IsFunction(ctx, val)) return functionLabel(ctx, val);
  if (JS_IsSymbol(val) || JS_IsBigInt(val) || JS_IsBool(val) || JS_IsNumber(val)) {
    return consoleScalarString(ctx, val);
  }
  std::unordered_set<void*> seen;
  std::string out;
  formatJsonValue(ctx, val, seen, 0, out);
  return out;
}

// ---------------------------------------------------------------------------
// parallelMap(items, fn, concurrency = 5)
// ---------------------------------------------------------------------------

// Thread affinity: owning QuickJS runtime thread only.
struct ParallelMapState {
  ParallelMapState() = default;
  ParallelMapState(const ParallelMapState &) = delete;
  ParallelMapState &operator=(const ParallelMapState &) = delete;
  JSRuntime* runtime = nullptr;
  JSValue list = JS_UNDEFINED;
  JSValue fn = JS_UNDEFINED;
  JSValue results = JS_UNDEFINED;
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
  uint32_t total = 0, next = 0, remaining = 0;
  bool settled = false;
  JSClassID classId = 0;
  ~ParallelMapState() {
    JS_FreeValueRT(runtime, list);
    JS_FreeValueRT(runtime, fn);
    JS_FreeValueRT(runtime, results);
    JS_FreeValueRT(runtime, resolve);
    JS_FreeValueRT(runtime, reject);
  }
};

inline void parallelMapFinalizer(JSRuntime*, JSValue value) {
  std::unique_ptr<ParallelMapState> state(
      static_cast<ParallelMapState*>(JS_GetOpaque(value, JS_GetClassID(value))));
}

inline void parallelMapGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  auto* st = static_cast<ParallelMapState*>(JS_GetOpaque(val, JS_GetClassID(val)));
  if (!st) return;
  JS_MarkValue(rt, st->list, markFunc);
  JS_MarkValue(rt, st->fn, markFunc);
  JS_MarkValue(rt, st->results, markFunc);
  JS_MarkValue(rt, st->resolve, markFunc);
  JS_MarkValue(rt, st->reject, markFunc);
}

inline void parallelMapPumpOne(JSContext* ctx, JSValueConst holder);
inline void parallelMapRejectPending(JSContext* ctx, ParallelMapState& state);

inline JSValue parallelMapOnFulfilled(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                                      int, JSValue* funcData) {
  JSValueConst holder = funcData[0];
  uint32_t index = 0;
  JS_ToUint32(ctx, &index, funcData[1]);
  auto* st = static_cast<ParallelMapState*>(JS_GetOpaque(holder, JS_GetClassID(holder)));
  if (!st || st->settled) return JS_UNDEFINED;

  JSValue val = argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED;
  if (JS_SetPropertyUint32(ctx, st->results, index, val) < 0) {
    parallelMapRejectPending(ctx, *st);
    return JS_UNDEFINED;
  }
  --st->remaining;
  if (st->remaining == 0) {
    st->settled = true;
    JSValue res = JS_Call(ctx, st->resolve, JS_UNDEFINED, 1, &st->results);
    JS_FreeValue(ctx, res);
    return JS_UNDEFINED;
  }
  parallelMapPumpOne(ctx, holder);
  return JS_UNDEFINED;
}

inline JSValue parallelMapOnRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                                     int, JSValue* funcData) {
  JSValueConst holder = funcData[0];
  auto* st = static_cast<ParallelMapState*>(JS_GetOpaque(holder, JS_GetClassID(holder)));
  if (!st || st->settled) return JS_UNDEFINED;
  st->settled = true;
  JSValue err = argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED;
  JSValue res = JS_Call(ctx, st->reject, JS_UNDEFINED, 1, &err);
  JS_FreeValue(ctx, err);
  JS_FreeValue(ctx, res);
  return JS_UNDEFINED;
}

inline void parallelMapRejectPending(JSContext* ctx, ParallelMapState& state) {
  state.settled = true;
  QuickJsValueOwner error(ctx, JS_GetException(ctx));
  JSValue arg = error.get();
  QuickJsValueOwner result(ctx, JS_Call(ctx, state.reject, JS_UNDEFINED, 1, &arg));
}

inline void parallelMapPumpOne(JSContext* ctx, JSValueConst holder) {
  auto* state = static_cast<ParallelMapState*>(JS_GetOpaque(holder, JS_GetClassID(holder)));
  if (!state || state->settled || state->next >= state->total) {
    return;
  }
  const uint32_t index = state->next++;
  const auto fail = [&] { parallelMapRejectPending(ctx, *state); };
  QuickJsValueOwner item(ctx, JS_GetPropertyUint32(ctx, state->list, index));
  if (JS_IsException(item.get())) {
    fail();
    return;
  }
  JSValue args[2] = {item.get(), JS_NewUint32(ctx, index)};
  QuickJsValueOwner ret(ctx, JS_Call(ctx, state->fn, JS_UNDEFINED, 2, args));
  if (JS_IsException(ret.get())) {
    fail();
    return;
  }
  QuickJsValueOwner global(ctx, JS_GetGlobalObject(ctx));
  QuickJsValueOwner promiseCtor(ctx, JS_GetPropertyStr(ctx, global.get(), "Promise"));
  if (JS_IsException(promiseCtor.get())) {
    fail();
    return;
  }
  QuickJsValueOwner resolve(ctx, JS_GetPropertyStr(ctx, promiseCtor.get(), "resolve"));
  if (JS_IsException(resolve.get())) {
    fail();
    return;
  }
  JSValue value = ret.get();
  QuickJsValueOwner promise(ctx, JS_Call(ctx, resolve.get(), promiseCtor.get(), 1, &value));
  if (JS_IsException(promise.get())) {
    fail();
    return;
  }
  JSValue fulfilledData[2] = {holder, JS_NewUint32(ctx, index)};
  QuickJsValueOwner fulfilled(ctx, JS_NewCFunctionData(ctx, parallelMapOnFulfilled, 1, 0, 2, fulfilledData));
  if (JS_IsException(fulfilled.get())) {
    fail();
    return;
  }
  JSValue rejectedData[1] = {holder};
  QuickJsValueOwner rejected(ctx, JS_NewCFunctionData(ctx, parallelMapOnRejected, 1, 0, 1, rejectedData));
  if (JS_IsException(rejected.get())) {
    fail();
    return;
  }
  QuickJsValueOwner chained(
      ctx, chainPromiseThen(ctx, promise.release(), fulfilled.release(), rejected.release()));
  if (JS_IsException(chained.get())) {
    fail();
  }
}

inline JSValue parallelMapFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int magic) {
  try {
    if (argc < 2 || !JS_IsFunction(ctx, argv[1])) {
      JS_ThrowTypeError(ctx, "parallelMap: fn must be a function");
      return rejectPromise(ctx, JS_GetException(ctx));
    }
    QuickJsValueOwner global(ctx, JS_GetGlobalObject(ctx));
    QuickJsValueOwner arrayCtor(ctx, JS_GetPropertyStr(ctx, global.get(), "Array"));
    if (JS_IsException(arrayCtor.get())) {
      return rejectPromise(ctx, JS_GetException(ctx));
    }
    QuickJsValueOwner from(ctx, JS_GetPropertyStr(ctx, arrayCtor.get(), "from"));
    if (JS_IsException(from.get())) {
      return rejectPromise(ctx, JS_GetException(ctx));
    }
    QuickJsValueOwner list(ctx, JS_Call(ctx, from.get(), arrayCtor.get(), 1, &argv[0]));
    if (JS_IsException(list.get())) {
      return rejectPromise(ctx, JS_GetException(ctx));
    }
    double concurrency = 5;
    if (argc >= 3 && !JS_IsUndefined(argv[2]) && JS_ToFloat64(ctx, &concurrency, argv[2]) < 0) {
      return rejectPromise(ctx, JS_GetException(ctx));
    }
    const uint32_t limit = std::isfinite(concurrency)
                               ? static_cast<uint32_t>(std::clamp(std::floor(concurrency), 1.0, 32.0))
                               : 5;
    int64_t total = 0;
    if (JS_GetLength(ctx, list.get(), &total) < 0) {
      return rejectPromise(ctx, JS_GetException(ctx));
    }
    if (total == 0) {
      return resolvePromise(ctx, JS_NewArray(ctx));
    }
    JSValue funcs[2] = {JS_UNDEFINED, JS_UNDEFINED};
    QuickJsValueOwner outer(ctx, JS_NewPromiseCapability(ctx, funcs));
    QuickJsValueOwner resolve(ctx, funcs[0]), reject(ctx, funcs[1]);
    if (JS_IsException(outer.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner holder(ctx, JS_NewObjectClass(ctx, magic));
    if (JS_IsException(holder.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner results(ctx, JS_NewArray(ctx));
    if (JS_IsException(results.get())) {
      return JS_EXCEPTION;
    }
    auto state = std::make_unique<ParallelMapState>();
    state->runtime = JS_GetRuntime(ctx);
    state->list = list.release();
    state->fn = JS_DupValue(ctx, argv[1]);
    state->results = results.release();
    state->resolve = resolve.release();
    state->reject = reject.release();
    state->total = static_cast<uint32_t>(total);
    state->remaining = state->total;
    state->classId = static_cast<JSClassID>(magic);
    JS_SetOpaque(holder.get(), state.release());
    for (uint32_t worker = 0; worker < std::min(limit, static_cast<uint32_t>(total)); ++worker) {
      parallelMapPumpOne(ctx, holder.get());
    }
    return outer.release();
  } catch (const std::bad_alloc&) {
    return JS_ThrowOutOfMemory(ctx);
  }
}

// ---------------------------------------------------------------------------
// createCanvas(width, height) — Canvas 2D draw-list recorder
// ---------------------------------------------------------------------------

inline constexpr const char* kCanvasGradMarker = "__nodetool_canvas_gradient__";

inline constexpr std::array<const char*, 21> kAllCanvasProperties = {
    "fillStyle",
    "strokeStyle",
    "lineWidth",
    "lineCap",
    "lineJoin",
    "miterLimit",
    "lineDashOffset",
    "globalAlpha",
    "globalCompositeOperation",
    "filter",
    "font",
    "textAlign",
    "textBaseline",
    "direction",
    "letterSpacing",
    "imageSmoothingEnabled",
    "imageSmoothingQuality",
    "shadowColor",
    "shadowBlur",
    "shadowOffsetX",
    "shadowOffsetY",
};

inline constexpr std::array<const char*, 28> kCanvasMethods = {
    "save",      "restore",       "translate",     "rotate",
    "scale",     "transform",     "setTransform",  "resetTransform",
    "beginPath", "closePath",     "moveTo",        "lineTo",
    "bezierCurveTo", "quadraticCurveTo", "arc",    "arcTo",
    "ellipse",   "rect",          "roundRect",     "fill",
    "stroke",    "clip",          "fillRect",      "strokeRect",
    "clearRect", "fillText",      "strokeText",    "setLineDash",
};

inline constexpr std::array<std::pair<const char*, const char*>, 3> kCanvasGradientFactories = {{
    {"createLinearGradient", "linear"},
    {"createRadialGradient", "radial"},
    {"createConicGradient", "conic"},
}};

inline void pushCanvasOp(JSContext* ctx, JSValueConst opsArr, const char* opName, JSValue argsArr) {
  int64_t len = 0;
  JS_GetLength(ctx, opsArr, &len);
  JSValue entry = JS_NewObject(ctx);
  JS_DefinePropertyValueStr(ctx, entry, "op", JS_NewString(ctx, opName),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, entry, "args", argsArr,
                            kQuickJsEnumerableWritableConfigurable);
  JS_SetPropertyUint32(ctx, opsArr, static_cast<uint32_t>(len), entry);
}

inline JSValue canvasMethodFn(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                              int, JSValue* funcData) {
  // funcData: [opsArr, opNameStr]
  const char* opName = JS_ToCString(ctx, funcData[1]);
  if (!opName) return JS_EXCEPTION;
  pushCanvasOp(ctx, funcData[0], opName, makeArgsArray(ctx, argc, argv));
  JS_FreeCString(ctx, opName);
  return JS_DupValue(ctx, thisVal);
}

inline JSValue canvasPropGetter(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                                JSValue* funcData) {
  // funcData: [valuesObj, propNameStr]
  JSAtom atom = JS_ValueToAtom(ctx, funcData[1]);
  JSValue v = JS_GetProperty(ctx, funcData[0], atom);
  JS_FreeAtom(ctx, atom);
  return v;
}

inline JSValue canvasPropSetter(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                                JSValue* funcData) {
  // funcData: [valuesObj, opsArr, propNameStr]
  JSValueConst val = argc >= 1 ? argv[0] : JS_UNDEFINED;
  JSAtom atom = JS_ValueToAtom(ctx, funcData[2]);
  JS_SetProperty(ctx, funcData[0], atom, JS_DupValue(ctx, val));
  JS_FreeAtom(ctx, atom);

  // Convert gradient handle to { [kCanvasGradMarker]: id }.
  JSValue styleVal = JS_DupValue(ctx, val);
  if (JS_IsObject(val)) {
    JSValue marker = JS_GetPropertyStr(ctx, val, kCanvasGradMarker);
    if (JS_IsString(marker)) {
      JS_FreeValue(ctx, styleVal);
      styleVal = JS_NewObject(ctx);
      JS_DefinePropertyValueStr(ctx, styleVal, kCanvasGradMarker, marker,
                                kQuickJsEnumerableWritableConfigurable);
    } else {
      JS_FreeValue(ctx, marker);
    }
  }

  JSValue args = JS_NewArray(ctx);
  JS_SetPropertyUint32(ctx, args, 0, JS_DupValue(ctx, funcData[2]));
  JS_SetPropertyUint32(ctx, args, 1, styleVal);
  pushCanvasOp(ctx, funcData[1], "set", args);
  return JS_UNDEFINED;
}

inline JSValue gradientAddColorStop(JSContext* ctx, JSValueConst thisVal, int argc,
                                    JSValueConst* argv, int, JSValue* funcData) {
  // funcData: [stopsArr]
  int64_t len = 0;
  JS_GetLength(ctx, funcData[0], &len);
  JSValue stop = JS_NewArray(ctx);
  JS_SetPropertyUint32(ctx, stop, 0, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
  JS_SetPropertyUint32(ctx, stop, 1, argc >= 2 ? JS_DupValue(ctx, argv[1]) : JS_UNDEFINED);
  JS_SetPropertyUint32(ctx, funcData[0], static_cast<uint32_t>(len), stop);
  return JS_DupValue(ctx, thisVal);
}

inline JSValue canvasGradientFactory(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                                     int, JSValue* funcData) {
  // funcData: [gradientsObj, seqObj, typeStr]
  JSValue seqVal = JS_GetPropertyStr(ctx, funcData[1], "n");
  uint32_t seq = 0;
  JS_ToUint32(ctx, &seq, seqVal);
  JS_FreeValue(ctx, seqVal);
  JS_SetPropertyStr(ctx, funcData[1], "n", JS_NewUint32(ctx, seq + 1));

  std::string id = "g" + std::to_string(seq);
  JSValue stops = JS_NewArray(ctx);
  JSValue spec = JS_NewObject(ctx);
  JS_DefinePropertyValueStr(ctx, spec, "type", JS_DupValue(ctx, funcData[2]),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, spec, "coords", makeArgsArray(ctx, argc, argv),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, spec, "stops", JS_DupValue(ctx, stops),
                            kQuickJsEnumerableWritableConfigurable);
  JS_SetPropertyStr(ctx, funcData[0], id.c_str(), spec);

  JSValue handle = JS_NewObject(ctx);
  JS_DefinePropertyValueStr(ctx, handle, kCanvasGradMarker,
                            JS_NewStringLen(ctx, id.data(), id.size()),
                            kQuickJsEnumerableWritableConfigurable);
  JSValue stopData[1] = {stops};
  JS_DefinePropertyValueStr(
      ctx, handle, "addColorStop",
      JS_NewCFunctionData(ctx, gradientAddColorStop, 2, 0, 1, stopData),
      kQuickJsEnumerableWritableConfigurable);
  JS_FreeValue(ctx, stops);
  return handle;
}

inline JSValue canvasGetContext(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                                JSValue* funcData) {
  // funcData: [ctxObj]
  if (argc >= 1 && !JS_IsUndefined(argv[0])) {
    const char* kind = JS_ToCString(ctx, argv[0]);
    const bool ok = kind && std::strcmp(kind, "2d") == 0;
    if (kind) JS_FreeCString(ctx, kind);
    if (!ok) return JS_ThrowInternalError(ctx, "createCanvas: only the \"2d\" context exists");
  }
  return JS_DupValue(ctx, funcData[0]);
}

inline JSValue canvasToSpec(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                            JSValue* funcData) {
  // funcData: [width, height, gradientsObj, opsArr]
  JSValue spec = JS_NewObject(ctx);
  JS_DefinePropertyValueStr(ctx, spec, "width", JS_DupValue(ctx, funcData[0]),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, spec, "height", JS_DupValue(ctx, funcData[1]),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, spec, "gradients",
                            JS_DupValue(ctx, funcData[2]),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, spec, "ops", JS_DupValue(ctx, funcData[3]),
                            kQuickJsEnumerableWritableConfigurable);
  if (argc >= 1 && JS_IsObject(argv[0])) {
    JSPropertyEnum* props = nullptr;
    uint32_t count = 0;
    if (JS_GetOwnPropertyNames(ctx, &props, &count, argv[0],
                               kQuickJsEnumerableStrings) == 0) {
      for (uint32_t i = 0; i < count; ++i) {
        JSValue pv = JS_GetProperty(ctx, argv[0], props[i].atom);
        JS_DefinePropertyValue(ctx, spec, props[i].atom, pv,
                               kQuickJsEnumerableWritableConfigurable);
      }
      for (uint32_t i = 0; i < count; ++i) JS_FreeAtom(ctx, props[i].atom);
      js_free(ctx, props);
    }
  }
  return spec;
}

inline JSValue canvasToImage(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                             int, JSValue* funcData) {
  // funcData: [toSpecFn]
  JSValue spec = JS_Call(ctx, funcData[0], thisVal, argc, argv);
  if (JS_IsException(spec)) return JS_EXCEPTION;
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue canvasNs = JS_GetPropertyStr(ctx, global, "canvas");
  JSValue renderFn = JS_GetPropertyStr(ctx, canvasNs, "render");
  JSValue res = JS_Call(ctx, renderFn, canvasNs, 1, &spec);
  JS_FreeValue(ctx, renderFn);
  JS_FreeValue(ctx, canvasNs);
  JS_FreeValue(ctx, global);
  JS_FreeValue(ctx, spec);
  return res;
}

inline JSValue imageBytesThen(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue imgNs = JS_GetPropertyStr(ctx, global, "image");
  JSValue bytesFn = JS_GetPropertyStr(ctx, imgNs, "bytes");
  JSValue handle = argc >= 1 ? argv[0] : JS_UNDEFINED;
  JSValue res = JS_Call(ctx, bytesFn, imgNs, 1, &handle);
  JS_FreeValue(ctx, bytesFn);
  JS_FreeValue(ctx, imgNs);
  JS_FreeValue(ctx, global);
  return res;
}

inline JSValue canvasToBytes(JSContext* ctx, JSValueConst thisVal, int argc, JSValueConst* argv,
                             int, JSValue* funcData) {
  // funcData: [toSpecFn]
  JSValue rendered = canvasToImage(ctx, thisVal, argc, argv, 0, funcData);
  if (JS_IsException(rendered)) return rejectPromise(ctx, JS_GetException(ctx));
  return chainPromiseThen(ctx, rendered,
                          JS_NewCFunction(ctx, imageBytesThen, "imageBytesThen", 1));
}

inline JSValue createCanvasFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  JSValue width = argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED;
  JSValue height = argc >= 2 ? JS_DupValue(ctx, argv[1]) : JS_UNDEFINED;
  JSValue ops = JS_NewArray(ctx);
  JSValue gradients = JS_NewObject(ctx);
  JSValue seqObj = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, seqObj, "n", JS_NewUint32(ctx, 0));
  JSValue values = JS_NewObject(ctx);
  JSValue drawCtx = JS_NewObject(ctx);

  for (const char* method : kCanvasMethods) {
    JSValue mName = JS_NewString(ctx, method);
    JSValue data[2] = {ops, mName};
    JS_DefinePropertyValueStr(
        ctx, drawCtx, method,
        JS_NewCFunctionData(ctx, canvasMethodFn, 0, 0, 2, data),
        kQuickJsEnumerableWritableConfigurable);
    JS_FreeValue(ctx, mName);
  }
  {
    JSValue mName = JS_NewString(ctx, "drawImage");
    JSValue data[2] = {ops, mName};
    JS_DefinePropertyValueStr(
        ctx, drawCtx, "drawImage",
        JS_NewCFunctionData(ctx, canvasMethodFn, 1, 0, 2, data),
        kQuickJsEnumerableWritableConfigurable);
    JS_FreeValue(ctx, mName);
  }
  for (const char* prop : kAllCanvasProperties) {
    JSValue pName = JS_NewString(ctx, prop);
    JSValue getData[2] = {values, pName};
    JSValue setData[3] = {values, ops, pName};
    JSAtom atom = JS_NewAtom(ctx, prop);
    JS_DefinePropertyGetSet(
        ctx, drawCtx, atom,
        JS_NewCFunctionData(ctx, canvasPropGetter, 0, 0, 2, getData),
        JS_NewCFunctionData(ctx, canvasPropSetter, 1, 0, 3, setData),
        kQuickJsConfigurable | kQuickJsEnumerable);
    JS_FreeAtom(ctx, atom);
    JS_FreeValue(ctx, pName);
  }
  for (const auto& [factoryName, typeName] : kCanvasGradientFactories) {
    JSValue tStr = JS_NewString(ctx, typeName);
    JSValue gData[3] = {gradients, seqObj, tStr};
    JS_DefinePropertyValueStr(
        ctx, drawCtx, factoryName,
        JS_NewCFunctionData(ctx, canvasGradientFactory, 0, 0, 3, gData),
        kQuickJsEnumerableWritableConfigurable);
    JS_FreeValue(ctx, tStr);
  }

  JSValue specData[4] = {width, height, gradients, ops};
  JSValue toSpecFn = JS_NewCFunctionData(ctx, canvasToSpec, 1, 0, 4, specData);

  JSValue surface = JS_NewObject(ctx);
  JS_DefinePropertyValueStr(ctx, surface, "width", width,
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, surface, "height", height,
                            kQuickJsEnumerableWritableConfigurable);
  JSValue ctxData[1] = {drawCtx};
  JS_DefinePropertyValueStr(
      ctx, surface, "getContext",
      JS_NewCFunctionData(ctx, canvasGetContext, 1, 0, 1, ctxData),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, surface, "toSpec", JS_DupValue(ctx, toSpecFn),
                            kQuickJsEnumerableWritableConfigurable);
  JSValue imgData[1] = {toSpecFn};
  JS_DefinePropertyValueStr(
      ctx, surface, "toImage",
      JS_NewCFunctionData(ctx, canvasToImage, 1, 0, 1, imgData),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, surface, "toBytes",
      JS_NewCFunctionData(ctx, canvasToBytes, 1, 0, 1, imgData),
      kQuickJsEnumerableWritableConfigurable);

  JS_FreeValue(ctx, toSpecFn);
  JS_FreeValue(ctx, drawCtx);
  JS_FreeValue(ctx, values);
  JS_FreeValue(ctx, seqObj);
  JS_FreeValue(ctx, gradients);
  JS_FreeValue(ctx, ops);
  return surface;
}

// ---------------------------------------------------------------------------
// Bridge dispatch, fetch, stream, helper Proxies, console, hardening
// ---------------------------------------------------------------------------

inline JSValue bridgeOpWrapper(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                               JSValue* funcData, BridgeHooks::AsyncFn invoke) {
  const char* op = JS_ToCString(ctx, funcData[0]);
  if (!op) return JS_EXCEPTION;
  JSValue args = makeArgsArray(ctx, argc, argv);
  JSValue res = invoke(ctx, op, args);
  JS_FreeValue(ctx, args);
  JS_FreeCString(ctx, op);
  return res;
}

// Generic bridge invoker using BridgeHooks stored via opaque class holder.
struct HookBox {
  BridgeHooks hooks;
};

inline void hookBoxFinalizer(JSRuntime*, JSValue val) {
  std::unique_ptr<HookBox> owner(
      static_cast<HookBox *>(JS_GetOpaque(val, JS_GetClassID(val))));
}

inline const BridgeHooks& getHooks(JSValueConst box) {
  return static_cast<HookBox*>(JS_GetOpaque(box, JS_GetClassID(box)))->hooks;
}

// Standard 0..N-arg passthrough: bridge(op, [arg0, arg1, ...])
inline JSValue directBridgeFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                              JSValue* funcData) {
  // funcData: [hookBox, opNameStr, fixedArityInt (-1 = variadic)]
  int32_t arity = -1;
  JS_ToInt32(ctx, &arity, funcData[2]);
  const int count = arity >= 0 ? arity : argc;
  JSValue args = JS_NewArray(ctx);
  for (int i = 0; i < count; ++i) {
    JS_SetPropertyUint32(ctx, args, static_cast<uint32_t>(i),
                         i < argc ? JS_DupValue(ctx, argv[i]) : JS_UNDEFINED);
  }
  const char* op = JS_ToCString(ctx, funcData[1]);
  JSValue res = getHooks(funcData[0]).invokeAsync(ctx, op, args);
  JS_FreeCString(ctx, op);
  JS_FreeValue(ctx, args);
  return res;
}

inline JSValue consoleMethodFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                               JSValue* funcData) {
  // funcData: [hookBox, levelStr]
  std::string line;
  for (int i = 0; i < argc; ++i) {
    if (i > 0) line.push_back(' ');
    line += formatConsoleArg(ctx, argv[i]);
    if (line.size() >= 4000) break;
  }
  if (line.size() > 4000) line.resize(4000);

  JSValue args = JS_NewArray(ctx);
  JS_SetPropertyUint32(ctx, args, 0, JS_DupValue(ctx, funcData[1]));
  JS_SetPropertyUint32(ctx, args, 1, JS_NewStringLen(ctx, line.data(), line.size()));
  JSValue res = getHooks(funcData[0]).invokeAsync(ctx, "log", args);
  JS_FreeValue(ctx, args);
  return res;
}

// fetch() response methods
inline JSValue fetchTextFn(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                           JSValue* funcData) {
  return resolvePromise(ctx, JS_DupValue(ctx, funcData[0]));
}

inline JSValue fetchJsonFn(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                           JSValue* funcData) {
  size_t len = 0;
  const char* s = JS_ToCStringLen(ctx, &len, funcData[0]);
  if (!s) return rejectPromise(ctx, JS_GetException(ctx));
  JSValue parsed = JS_ParseJSON(ctx, s, len, "<fetch.json>");
  JS_FreeCString(ctx, s);
  if (JS_IsException(parsed)) return rejectPromise(ctx, JS_GetException(ctx));
  return resolvePromise(ctx, parsed);
}

inline JSValue fetchBytesFn(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                            JSValue* funcData) {
  return resolvePromise(ctx, JS_DupValue(ctx, funcData[0]));
}

inline JSValue fetchArrayBufferFn(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                                  JSValue* funcData) {
  JSValue buf = JS_GetPropertyStr(ctx, funcData[0], "buffer");
  if (JS_IsException(buf)) return rejectPromise(ctx, JS_GetException(ctx));
  return resolvePromise(ctx, buf);
}

inline JSValue fetchWrapResponse(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1 || !JS_IsObject(argv[0])) return argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED;
  JSValueConst raw = argv[0];
  JSValue bodyBytes = JS_GetPropertyStr(ctx, raw, "bodyBytes");
  JSValue bodyText = JS_GetPropertyStr(ctx, raw, "body");

  JSValue out = JS_NewObject(ctx);
  JSPropertyEnum* props = nullptr;
  uint32_t count = 0;
  if (JS_GetOwnPropertyNames(ctx, &props, &count, raw,
                             kQuickJsEnumerableStrings) == 0) {
    for (uint32_t i = 0; i < count; ++i) {
      const char* k = JS_AtomToCString(ctx, props[i].atom);
      const bool skip = k && std::strcmp(k, "bodyBytes") == 0;
      if (k) JS_FreeCString(ctx, k);
      if (!skip) {
        JS_DefinePropertyValue(ctx, out, props[i].atom,
                               JS_GetProperty(ctx, raw, props[i].atom),
                               kQuickJsEnumerableWritableConfigurable);
      }
    }
    for (uint32_t i = 0; i < count; ++i) JS_FreeAtom(ctx, props[i].atom);
    js_free(ctx, props);
  }

  JSValue textData[1] = {bodyText};
  JSValue bytesData[1] = {bodyBytes};
  JS_DefinePropertyValueStr(
      ctx, out, "text",
      JS_NewCFunctionData(ctx, fetchTextFn, 0, 0, 1, textData),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, out, "json",
      JS_NewCFunctionData(ctx, fetchJsonFn, 0, 0, 1, textData),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, out, "bytes",
      JS_NewCFunctionData(ctx, fetchBytesFn, 0, 0, 1, bytesData),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, out, "arrayBuffer",
      JS_NewCFunctionData(ctx, fetchArrayBufferFn, 0, 0, 1, bytesData),
      kQuickJsEnumerableWritableConfigurable);

  JS_FreeValue(ctx, bodyBytes);
  JS_FreeValue(ctx, bodyText);
  return out;
}

inline JSValue fetchFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                       JSValue* funcData) {
  // funcData: [hookBox]
  JSValue args = makeArgsArray(ctx, argc, argv);
  JSValue p = getHooks(funcData[0]).invokeAsync(ctx, "fetch", args);
  JS_FreeValue(ctx, args);
  return chainPromiseThen(ctx, p, JS_NewCFunction(ctx, fetchWrapResponse, "fetchWrapResponse", 1));
}

// Helper namespace Proxy (format, crypto, image, canvas, audio, video, media)
inline JSValue helperCallFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                            JSValue* funcData) {
  // funcData: [hookBox, nsStr, memberStr]
  JSValue args = JS_NewArray(ctx);
  JS_SetPropertyUint32(ctx, args, 0, JS_DupValue(ctx, funcData[1]));
  JS_SetPropertyUint32(ctx, args, 1, JS_DupValue(ctx, funcData[2]));
  JS_SetPropertyUint32(ctx, args, 2, makeArgsArray(ctx, argc, argv));
  JSValue res = getHooks(funcData[0]).invokeAsync(ctx, "helper", args);
  JS_FreeValue(ctx, args);
  return res;
}

inline JSValue helperProxyGet(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                              JSValue* funcData) {
  // argv: [target, prop, receiver], funcData: [hookBox, nsStr]
  if (argc < 2) return JS_UNDEFINED;
  JSAtom propAtom = JS_ValueToAtom(ctx, argv[1]);
  const int hasOwn = JS_GetOwnProperty(ctx, nullptr, argv[0], propAtom);
  if (hasOwn > 0) {
    JSValue own = JS_GetProperty(ctx, argv[0], propAtom);
    JS_FreeAtom(ctx, propAtom);
    return own;
  }
  JS_FreeAtom(ctx, propAtom);
  if (JS_IsString(argv[1])) {
    const char* s = JS_ToCString(ctx, argv[1]);
    const bool isThen = s && std::strcmp(s, "then") == 0;
    if (s) JS_FreeCString(ctx, s);
    if (isThen) return JS_UNDEFINED;
  }
  JSValue callData[3] = {funcData[0], funcData[1], argv[1]};
  return JS_NewCFunctionData(ctx, helperCallFn, 0, 0, 3, callData);
}

inline JSValue cryptoRandomUuidFn(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                                  JSValue* funcData) {
  JSValue args = JS_NewArray(ctx);
  JSValue res = getHooks(funcData[0]).invokeSync(ctx, "randomUUID", args);
  JS_FreeValue(ctx, args);
  return res;
}

inline JSValue cryptoGetRandomValuesFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                                       int, JSValue* funcData) {
  JSValue args = JS_NewArray(ctx);
  JS_SetPropertyUint32(ctx, args, 0, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
  JSValue res = getHooks(funcData[0]).invokeSync(ctx, "randomBytes", args);
  JS_FreeValue(ctx, args);
  return res;
}

#if defined(__APPLE__)
enum class NativeHashAlgo { Sha1, Sha256, Sha384, Sha512 };

inline bool parseHashAlgorithm(JSContext* ctx, JSValueConst val, NativeHashAlgo& out) {
  const char* raw = JS_ToCString(ctx, val);
  if (!raw) return false;
  std::string norm;
  for (const char* p = raw; *p; ++p) {
    unsigned char c = static_cast<unsigned char>(*p);
    if (c == '-' || c == '_' || c == ' ') continue;
    norm.push_back(static_cast<char>(std::toupper(c)));
  }
  JS_FreeCString(ctx, raw);
  if (norm == "SHA1") { out = NativeHashAlgo::Sha1; return true; }
  if (norm == "SHA256") { out = NativeHashAlgo::Sha256; return true; }
  if (norm == "SHA384") { out = NativeHashAlgo::Sha384; return true; }
  if (norm == "SHA512") { out = NativeHashAlgo::Sha512; return true; }
  JS_ThrowRangeError(ctx, "Unsupported digest algorithm (expected SHA-1, SHA-256, SHA-384, or SHA-512)");
  return false;
}

inline JSValue cryptoDigestFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) {
    JS_ThrowTypeError(ctx, "crypto.digest requires algorithm and data");
    return rejectPromise(ctx, JS_GetException(ctx));
  }
  NativeHashAlgo algo;
  if (!parseHashAlgorithm(ctx, argv[0], algo)) {
    return rejectPromise(ctx, JS_GetException(ctx));
  }
  std::vector<uint8_t> owned;
  const uint8_t* ptr = nullptr;
  size_t len = 0;
  if (!extractBytesInput(ctx, argv[1], "crypto.digest", owned, ptr, len)) {
    return rejectPromise(ctx, JS_GetException(ctx));
  }
  uint8_t digest[CC_SHA512_DIGEST_LENGTH];
  size_t digestLen = 0;
  switch (algo) {
    case NativeHashAlgo::Sha1:
      CC_SHA1(ptr, static_cast<CC_LONG>(len), digest);
      digestLen = CC_SHA1_DIGEST_LENGTH;
      break;
    case NativeHashAlgo::Sha256:
      CC_SHA256(ptr, static_cast<CC_LONG>(len), digest);
      digestLen = CC_SHA256_DIGEST_LENGTH;
      break;
    case NativeHashAlgo::Sha384:
      CC_SHA384(ptr, static_cast<CC_LONG>(len), digest);
      digestLen = CC_SHA384_DIGEST_LENGTH;
      break;
    case NativeHashAlgo::Sha512:
      CC_SHA512(ptr, static_cast<CC_LONG>(len), digest);
      digestLen = CC_SHA512_DIGEST_LENGTH;
      break;
  }
  return resolvePromise(ctx, JS_NewUint8ArrayCopy(ctx, digest, digestLen));
}

inline JSValue cryptoHmacFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 3) {
    JS_ThrowTypeError(ctx, "crypto.hmac requires algorithm, key, and data");
    return rejectPromise(ctx, JS_GetException(ctx));
  }
  NativeHashAlgo algo;
  if (!parseHashAlgorithm(ctx, argv[0], algo)) {
    return rejectPromise(ctx, JS_GetException(ctx));
  }
  std::vector<uint8_t> keyOwned, dataOwned;
  const uint8_t* keyPtr = nullptr;
  const uint8_t* dataPtr = nullptr;
  size_t keyLen = 0, dataLen = 0;
  if (!extractBytesInput(ctx, argv[1], "crypto.hmac", keyOwned, keyPtr, keyLen) ||
      !extractBytesInput(ctx, argv[2], "crypto.hmac", dataOwned, dataPtr, dataLen)) {
    return rejectPromise(ctx, JS_GetException(ctx));
  }
  uint8_t mac[CC_SHA512_DIGEST_LENGTH];
  CCHmacAlgorithm ccAlgo = kCCHmacAlgSHA256;
  size_t macLen = CC_SHA256_DIGEST_LENGTH;
  switch (algo) {
    case NativeHashAlgo::Sha1: ccAlgo = kCCHmacAlgSHA1; macLen = CC_SHA1_DIGEST_LENGTH; break;
    case NativeHashAlgo::Sha256: ccAlgo = kCCHmacAlgSHA256; macLen = CC_SHA256_DIGEST_LENGTH; break;
    case NativeHashAlgo::Sha384: ccAlgo = kCCHmacAlgSHA384; macLen = CC_SHA384_DIGEST_LENGTH; break;
    case NativeHashAlgo::Sha512: ccAlgo = kCCHmacAlgSHA512; macLen = CC_SHA512_DIGEST_LENGTH; break;
  }
  CCHmac(ccAlgo, keyPtr, keyLen, dataPtr, dataLen, mac);
  return resolvePromise(ctx, JS_NewUint8ArrayCopy(ctx, mac, macLen));
}
#endif

// stream(name) / stream.any() / stream.first(name) / stream.open(name)
inline JSValue streamNextTransform(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                                   int, JSValue* funcData) {
  // funcData: [isAnyBool]
  const bool isAny = JS_ToBool(ctx, funcData[0]) > 0;
  JSValueConst item = argc >= 1 ? argv[0] : JS_UNDEFINED;
  JSValue doneVal = JS_GetPropertyStr(ctx, item, "done");
  const bool done = JS_ToBool(ctx, doneVal) > 0;
  JS_FreeValue(ctx, doneVal);

  JSValue out = JS_NewObject(ctx);
  JS_DefinePropertyValueStr(ctx, out, "done", JS_NewBool(ctx, done),
                            kQuickJsEnumerableWritableConfigurable);
  if (done) {
    JS_DefinePropertyValueStr(ctx, out, "value", JS_UNDEFINED,
                              kQuickJsEnumerableWritableConfigurable);
    return out;
  }
  if (isAny) {
    JSValue pair = JS_NewArray(ctx);
    JS_SetPropertyUint32(ctx, pair, 0, JS_GetPropertyStr(ctx, item, "handle"));
    JS_SetPropertyUint32(ctx, pair, 1, JS_GetPropertyStr(ctx, item, "value"));
    JS_DefinePropertyValueStr(ctx, out, "value", pair,
                              kQuickJsEnumerableWritableConfigurable);
  } else {
    JS_DefinePropertyValueStr(ctx, out, "value",
                              JS_GetPropertyStr(ctx, item, "value"),
                              kQuickJsEnumerableWritableConfigurable);
  }
  return out;
}

inline JSValue streamIterNext(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                              JSValue* funcData) {
  // funcData: [hookBox, nameOrNull, isAnyBool]
  JSValue args = JS_NewArray(ctx);
  JS_SetPropertyUint32(ctx, args, 0, JS_DupValue(ctx, funcData[1]));
  JSValue p = getHooks(funcData[0]).invokeAsync(ctx, "take", args);
  JS_FreeValue(ctx, args);
  JSValue xformData[1] = {funcData[2]};
  return chainPromiseThen(ctx, p,
                          JS_NewCFunctionData(ctx, streamNextTransform, 1, 0, 1, xformData));
}

inline JSValue streamSelfIterator(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                                  JSValue* funcData) {
  // funcData: [hookBox, nameOrNull, isAnyBool]
  JSValue iter = JS_NewObject(ctx);
  JS_DefinePropertyValueStr(
      ctx, iter, "next",
      JS_NewCFunctionData(ctx, streamIterNext, 0, 0, 3, funcData),
      kQuickJsEnumerableWritableConfigurable);
  return iter;
}

inline JSValue makeStreamIterable(JSContext* ctx, JSValueConst hookBox, JSValueConst nameOrNull,
                                  bool isAny) {
  JSValue iterable = JS_NewObject(ctx);
  JSValue data[3] = {JS_DupValue(ctx, hookBox), JS_DupValue(ctx, nameOrNull),
                     JS_NewBool(ctx, isAny)};
  JSValue fn = JS_NewCFunctionData(ctx, streamSelfIterator, 0, 0, 3, data);
  JS_FreeValue(ctx, data[0]);
  JS_FreeValue(ctx, data[1]);
  JS_FreeValue(ctx, data[2]);

  JSValue global = JS_GetGlobalObject(ctx);
  JSValue sym = JS_GetPropertyStr(ctx, global, "Symbol");
  JSValue asyncIterSym = JS_GetPropertyStr(ctx, sym, "asyncIterator");
  JSAtom atom = JS_ValueToAtom(ctx, asyncIterSym);
  JS_DefinePropertyValue(ctx, iterable, atom, fn,
                         kQuickJsEnumerableWritableConfigurable);
  JS_FreeAtom(ctx, atom);
  JS_FreeValue(ctx, asyncIterSym);
  JS_FreeValue(ctx, sym);
  JS_FreeValue(ctx, global);
  return iterable;
}

inline JSValue streamFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                        JSValue* funcData) {
  return makeStreamIterable(ctx, funcData[0], argc >= 1 ? argv[0] : JS_UNDEFINED, false);
}

inline JSValue streamAnyFn(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                           JSValue* funcData) {
  return makeStreamIterable(ctx, funcData[0], JS_NULL, true);
}

inline JSValue streamFirstTransform(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  JSValueConst item = argc >= 1 ? argv[0] : JS_UNDEFINED;
  JSValue doneVal = JS_GetPropertyStr(ctx, item, "done");
  const bool done = JS_ToBool(ctx, doneVal) > 0;
  JS_FreeValue(ctx, doneVal);
  return done ? JS_UNDEFINED : JS_GetPropertyStr(ctx, item, "value");
}

inline JSValue streamFirstFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                             JSValue* funcData) {
  JSValue args = JS_NewArray(ctx);
  JS_SetPropertyUint32(ctx, args, 0, argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED);
  JSValue p = getHooks(funcData[0]).invokeAsync(ctx, "take", args);
  JS_FreeValue(ctx, args);
  return chainPromiseThen(ctx, p,
                          JS_NewCFunction(ctx, streamFirstTransform, "streamFirstTransform", 1));
}

inline JSValue streamOpenFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv, int,
                            JSValue* funcData) {
  return getHooks(funcData[0]).invokeOpen(ctx, argc >= 1 ? argv[0] : JS_UNDEFINED);
}

inline JSValue makeDirectBridge(JSContext* ctx, JSValueConst hookBox, const char* opName,
                                int arity) {
  JSValue opVal = JS_NewString(ctx, opName);
  JSValue arityVal = JS_NewInt32(ctx, arity);
  JSValue data[3] = {JS_DupValue(ctx, hookBox), opVal, arityVal};
  JSValue fn = JS_NewCFunctionData(ctx, directBridgeFn, arity >= 0 ? arity : 0, 0, 3, data);
  JS_FreeValue(ctx, data[0]);
  JS_FreeValue(ctx, opVal);
  JS_FreeValue(ctx, arityVal);
  return fn;
}

inline void deleteGlobalProp(JSContext* ctx, JSValueConst global, const char* name) {
  JSAtom atom = JS_NewAtom(ctx, name);
  JS_DeleteProperty(ctx, global, atom, 0);
  JS_FreeAtom(ctx, atom);
}

inline JSValue lazyGlobalSetter(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                                int, JSValue* funcData) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSAtom atom = JS_ValueToAtom(ctx, funcData[0]);
  JS_DeleteProperty(ctx, global, atom, 0);
  JS_DefinePropertyValue(ctx, global, atom,
                         argc >= 1 ? JS_DupValue(ctx, argv[0]) : JS_UNDEFINED,
                         kQuickJsEnumerableWritableConfigurable);
  JS_FreeAtom(ctx, atom);
  JS_FreeValue(ctx, global);
  return JS_UNDEFINED;
}

inline void defineLazyGetter(JSContext* ctx, JSValueConst global, const char* name,
                             JSValue getter) {
  JSValue nameVal = JS_NewString(ctx, name);
  JSValue setter = JS_NewCFunctionData(ctx, lazyGlobalSetter, 1, 0, 1, &nameVal);
  JSAtom atom = JS_NewAtom(ctx, name);
  JS_DefinePropertyGetSet(ctx, global, atom, getter, setter,
                          kQuickJsConfigurable | kQuickJsEnumerable);
  JS_FreeAtom(ctx, atom);
  JS_FreeValue(ctx, nameVal);
}

enum LazyStaticKind : int {
  kLazyTextEncoder = 0,
  kLazyTextDecoder = 1,
  kLazyUrl = 2,
  kLazyUrlSearchParams = 3,
  kLazyStructuredClone = 4,
  kLazyDomException = 5,
  kLazyParallelMap = 6,
};

inline bool removeOriginalLazy(JSContext* ctx, JSValueConst global, const char* name, JSValueConst originals,
                               int kind) {
  // Thread affinity: this stack guard stays on the owning context thread.
  struct AtomOwner {
    AtomOwner(JSContext* context, JSAtom key) : ctx(context), atom(key) {}
    AtomOwner(const AtomOwner&) = delete;
    AtomOwner& operator=(const AtomOwner&) = delete;
    AtomOwner(AtomOwner&&) = delete;
    AtomOwner& operator=(AtomOwner&&) = delete;
    JSContext* ctx;
    JSAtom atom;
    ~AtomOwner() { JS_FreeAtom(ctx, atom); }
  } key{ctx, JS_NewAtom(ctx, name)};
  if (key.atom == JS_ATOM_NULL) {
    return false;
  }
  JSPropertyDescriptor desc{};
  const int found = JS_GetOwnProperty(ctx, &desc, global, key.atom);
  if (found <= 0) {
    return false;
  }
  QuickJsValueOwner value(ctx, desc.value), getter(ctx, desc.getter), setter(ctx, desc.setter);
  QuickJsValueOwner original(ctx, JS_GetPropertyUint32(ctx, originals, static_cast<uint32_t>(kind)));
  const bool same = (static_cast<unsigned>(desc.flags) & kQuickJsGetSet) && JS_IsStrictEqual(ctx, getter.get(), original.get());
  if (same) {
    JS_DeleteProperty(ctx, global, key.atom, 0);
  }
  return same;
}

inline JSValue lazyStaticGetter(JSContext* ctx, JSValueConst, int, JSValueConst*, int magic,
                                JSValue* funcData) {
  QuickJsValueOwner global(ctx, JS_GetGlobalObject(ctx));
  const char* returnName = nullptr;
  switch (magic) {
    case kLazyTextEncoder:
    case kLazyTextDecoder: {
      const bool encoder =
          removeOriginalLazy(ctx, global.get(), "TextEncoder", funcData[0], kLazyTextEncoder);
      if (JS_HasException(ctx)) {
        return JS_EXCEPTION;
      }
      const bool decoder =
          removeOriginalLazy(ctx, global.get(), "TextDecoder", funcData[0], kLazyTextDecoder);
      if (JS_HasException(ctx)) {
        return JS_EXCEPTION;
      }
      text_encoding::install(ctx, encoder, decoder);
      returnName = magic == kLazyTextEncoder ? "TextEncoder" : "TextDecoder";
      break;
    }
    case kLazyUrl:
    case kLazyUrlSearchParams: {
      const bool url = removeOriginalLazy(ctx, global.get(), "URL", funcData[0], kLazyUrl);
      if (JS_HasException(ctx)) {
        return JS_EXCEPTION;
      }
      const bool params =
          removeOriginalLazy(ctx, global.get(), "URLSearchParams", funcData[0], kLazyUrlSearchParams);
      if (JS_HasException(ctx)) {
        return JS_EXCEPTION;
      }
      url_native::install(ctx, url, params);
      returnName = magic == kLazyUrl ? "URL" : "URLSearchParams";
      break;
    }
    case kLazyStructuredClone:
    case kLazyDomException: {
      const bool clone =
          removeOriginalLazy(ctx, global.get(), "structuredClone", funcData[0], kLazyStructuredClone);
      if (JS_HasException(ctx)) {
        return JS_EXCEPTION;
      }
      const bool dom = removeOriginalLazy(ctx, global.get(), "DOMException", funcData[0], kLazyDomException);
      if (JS_HasException(ctx)) {
        return JS_EXCEPTION;
      }
      structured_clone_native::install(ctx, clone, dom);
      returnName = magic == kLazyStructuredClone ? "structuredClone" : "DOMException";
      break;
    }
    case kLazyParallelMap: {
      deleteGlobalProp(ctx, global.get(), "parallelMap");
      JSRuntime* rt = JS_GetRuntime(ctx);
      JSClassID parallelClassId = 0;
      JS_NewClassID(rt, &parallelClassId);
      static const JSClassDef kParallelClass = {"ParallelMapState", parallelMapFinalizer,
                                                parallelMapGcMark, nullptr, nullptr};
      JS_NewClass(rt, parallelClassId, &kParallelClass);
      JS_DefinePropertyValueStr(
          ctx, global.get(), "parallelMap",
          JS_NewCFunctionMagic(ctx, parallelMapFn, "parallelMap", 2,
                               JS_CFUNC_generic_magic,
                               static_cast<int>(parallelClassId)),
          kQuickJsEnumerableWritableConfigurable);
      returnName = "parallelMap";
      break;
    }
    default:
      return JS_ThrowInternalError(ctx, "Unknown lazy sandbox builtin");
    }
  JSValue result = returnName ? JS_GetPropertyStr(ctx, global.get(), returnName) : JS_UNDEFINED;
  return result;
}

inline JSValue lazyConsoleGetter(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                                 JSValue* funcData) {
  JSValue global = JS_GetGlobalObject(ctx);
  deleteGlobalProp(ctx, global, "console");
  JSValue con = JS_NewObject(ctx);
  for (const char* level : {"log", "info", "warn", "error"}) {
    JSValue lvlVal = JS_NewString(ctx, level);
    JSValue data[2] = {funcData[0], lvlVal};
    JS_DefinePropertyValueStr(
        ctx, con, level,
        JS_NewCFunctionData(ctx, consoleMethodFn, 0, 0, 2, data),
        kQuickJsEnumerableWritableConfigurable);
    JS_FreeValue(ctx, lvlVal);
  }
  JS_DefinePropertyValueStr(ctx, global, "console", JS_DupValue(ctx, con),
                            kQuickJsEnumerableWritableConfigurable);
  JS_FreeValue(ctx, global);
  return con;
}

inline JSValue lazyWorkspaceGetter(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                                   JSValue* funcData) {
  JSValue global = JS_GetGlobalObject(ctx);
  deleteGlobalProp(ctx, global, "workspace");
  JSValue ws = JS_NewObject(ctx);
  for (const char* method :
       {"readText", "readBytes", "writeBytes", "write", "read", "stat", "list", "root", "mkdir",
        "remove", "delete", "copy", "move", "exists"}) {
    std::string op = std::string("workspace.") + method;
    JS_DefinePropertyValueStr(
        ctx, ws, method, makeDirectBridge(ctx, funcData[0], op.c_str(), -1),
        kQuickJsEnumerableWritableConfigurable);
  }
  JS_DefinePropertyValueStr(ctx, global, "workspace", JS_DupValue(ctx, ws),
                            kQuickJsEnumerableWritableConfigurable);
  JS_FreeValue(ctx, global);
  return ws;
}

inline JSValue lazyStreamGetter(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                                JSValue* funcData) {
  JSValue global = JS_GetGlobalObject(ctx);
  deleteGlobalProp(ctx, global, "stream");
  JSValue sData[1] = {funcData[0]};
  JSValue stream = JS_NewCFunctionData(ctx, streamFn, 1, 0, 1, sData);
  JS_DefinePropertyValueStr(
      ctx, stream, "any", JS_NewCFunctionData(ctx, streamAnyFn, 0, 0, 1, sData),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, stream, "first",
      JS_NewCFunctionData(ctx, streamFirstFn, 1, 0, 1, sData),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, stream, "open",
      JS_NewCFunctionData(ctx, streamOpenFn, 1, 0, 1, sData),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "stream", JS_DupValue(ctx, stream),
                            kQuickJsEnumerableWritableConfigurable);
  JS_FreeValue(ctx, global);
  return stream;
}

inline JSValue lazyHelperNsGetter(JSContext* ctx, JSValueConst, int, JSValueConst*, int,
                                  JSValue* funcData) {
  // funcData: [hookBox, nsStr]
  JSValue global = JS_GetGlobalObject(ctx);
  const char* ns = JS_ToCString(ctx, funcData[1]);
  if (!ns) {
    JS_FreeValue(ctx, global);
    return JS_EXCEPTION;
  }
  deleteGlobalProp(ctx, global, ns);

  JSValue target = JS_NewObject(ctx);
  if (std::strcmp(ns, "crypto") == 0) {
    JSValue sData[1] = {funcData[0]};
    JS_DefinePropertyValueStr(
        ctx, target, "randomUUID",
        JS_NewCFunctionData(ctx, cryptoRandomUuidFn, 0, 0, 1, sData),
        kQuickJsEnumerableWritableConfigurable);
    JS_DefinePropertyValueStr(
        ctx, target, "getRandomValues",
        JS_NewCFunctionData(ctx, cryptoGetRandomValuesFn, 1, 0, 1, sData),
        kQuickJsEnumerableWritableConfigurable);
#if defined(__APPLE__)
    JS_DefinePropertyValueStr(ctx, target, "digest",
                              JS_NewCFunction(ctx, cryptoDigestFn, "digest", 2),
                              kQuickJsEnumerableWritableConfigurable);
    JS_DefinePropertyValueStr(ctx, target, "hmac",
                              JS_NewCFunction(ctx, cryptoHmacFn, "hmac", 3),
                              kQuickJsEnumerableWritableConfigurable);
#endif
  }
  JSValue trapData[2] = {funcData[0], funcData[1]};
  JSValue handler = JS_NewObject(ctx);
  JS_DefinePropertyValueStr(
      ctx, handler, "get",
      JS_NewCFunctionData(ctx, helperProxyGet, 3, 0, 2, trapData),
      kQuickJsEnumerableWritableConfigurable);
  JSValue proxyCtor = JS_GetPropertyStr(ctx, global, "Proxy");
  JSValue pArgs[2] = {target, handler};
  JSValue proxy = JS_CallConstructor(ctx, proxyCtor, 2, pArgs);
  JS_FreeValue(ctx, proxyCtor);
  JS_FreeValue(ctx, target);
  JS_FreeValue(ctx, handler);

  JS_DefinePropertyValueStr(ctx, global, ns, JS_DupValue(ctx, proxy),
                            kQuickJsEnumerableWritableConfigurable);
  JS_FreeCString(ctx, ns);
  JS_FreeValue(ctx, global);
  return proxy;
}

inline void install(JSContext* ctx, const BridgeHooks& hooks) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  JSValue global = JS_GetGlobalObject(ctx);

  // Register only the single lightweight HookBox class eagerly.
  JSClassID hookBoxClassId = 0;
  JS_NewClassID(rt, &hookBoxClassId);
  static const JSClassDef kHookBoxClass = {"SandboxHookBox", hookBoxFinalizer, nullptr, nullptr,
                                           nullptr};
  JS_NewClass(rt, hookBoxClassId, &kHookBoxClass);
  JSValue hookBox = JS_NewObjectClass(ctx, static_cast<int>(hookBoxClassId));
  auto hooksOwner = std::make_unique<HookBox>(HookBox{hooks});
  JS_SetOpaque(hookBox, hooksOwner.release());

  // Cheap single-function direct bridge bindings
  JS_DefinePropertyValueStr(ctx, global, "output",
                            makeDirectBridge(ctx, hookBox, "output", 2),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "emit",
                            makeDirectBridge(ctx, hookBox, "emit", 2),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "__callTool",
                            makeDirectBridge(ctx, hookBox, "tool", 2),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, global, "__nativeCapabilityDispatch",
      makeDirectBridge(ctx, hookBox, "capabilityModule", -1),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "__nativeWasmDispatch",
                            makeDirectBridge(ctx, hookBox, "wasmModule", -1),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "__nativeHostDispatch",
                            makeDirectBridge(ctx, hookBox, "hostModule", -1),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "getSecret",
                            makeDirectBridge(ctx, hookBox, "secret", 1),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "sleep",
                            makeDirectBridge(ctx, hookBox, "sleep", 1),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "progress",
                            makeDirectBridge(ctx, hookBox, "progress", 2),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, global, "assetToSandbox",
      makeDirectBridge(ctx, hookBox, "assetToSandbox", -1),
      kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, global, "sandboxToAsset",
      makeDirectBridge(ctx, hookBox, "sandboxToAsset", -1),
      kQuickJsEnumerableWritableConfigurable);
  {
    JSValue fData[1] = {hookBox};
    JS_DefinePropertyValueStr(ctx, global, "fetch",
                              JS_NewCFunctionData(ctx, fetchFn, 1, 0, 1, fData),
                              kQuickJsEnumerableWritableConfigurable);
  }
  JS_DefinePropertyValueStr(ctx, global, "toBase64",
                            JS_NewCFunction(ctx, toBase64Fn, "toBase64", 1),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "fromBase64",
                            JS_NewCFunction(ctx, fromBase64Fn, "fromBase64", 1),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "toHex",
                            JS_NewCFunction(ctx, toHexFn, "toHex", 1),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(ctx, global, "fromHex",
                            JS_NewCFunction(ctx, fromHexFn, "fromHex", 1),
                            kQuickJsEnumerableWritableConfigurable);
  JS_DefinePropertyValueStr(
      ctx, global, "createCanvas",
      JS_NewCFunction(ctx, createCanvasFn, "createCanvas", 2),
      kQuickJsEnumerableWritableConfigurable);

  // The private array retains the original getter identities without exposing
  // them to guest mutation. QuickJS traces the function-data cycle.
  QuickJsValueOwner originals(ctx, JS_NewArray(ctx));
  constexpr std::array<const char*, 7> lazyNames = {"TextEncoder",     "TextDecoder",     "URL",
                                                    "URLSearchParams", "structuredClone", "DOMException",
                                                    "parallelMap"};
  for (size_t kind = 0; kind < lazyNames.size(); ++kind) {
    JSValue data[1] = {originals.get()};
    JSValue getter =
        JS_NewCFunctionData2(ctx, lazyStaticGetter, lazyNames[kind], 0, static_cast<int>(kind), 1, data);
    JS_SetPropertyUint32(ctx, originals.get(), static_cast<uint32_t>(kind), JS_DupValue(ctx, getter));
    defineLazyGetter(ctx, global, lazyNames[kind], getter);
  }

  {
    JSValue hData[1] = {hookBox};
    defineLazyGetter(ctx, global, "console",
                     JS_NewCFunctionData(ctx, lazyConsoleGetter, 0, 0, 1, hData));
    defineLazyGetter(ctx, global, "workspace",
                     JS_NewCFunctionData(ctx, lazyWorkspaceGetter, 0, 0, 1, hData));
    defineLazyGetter(ctx, global, "stream",
                     JS_NewCFunctionData(ctx, lazyStreamGetter, 0, 0, 1, hData));
  }
  for (const char* ns : {"format", "crypto", "image", "canvas", "audio", "video", "media"}) {
    JSValue nsStr = JS_NewString(ctx, ns);
    JSValue data[2] = {hookBox, nsStr};
    defineLazyGetter(ctx, global, ns,
                     JS_NewCFunctionData(ctx, lazyHelperNsGetter, 0, 0, 2, data));
    JS_FreeValue(ctx, nsStr);
  }

  JS_DefinePropertyValueStr(ctx, global, "__runDone", JS_FALSE,
                            kQuickJsEnumerableWritableConfigurable);

  JS_FreeValue(ctx, hookBox);
  JS_FreeValue(ctx, global);
}

inline void hardenGlobals(JSContext* ctx) {
  JSValue global = JS_GetGlobalObject(ctx);
  for (const char* forbidden : {"eval", "Function", "Buffer", "process", "env", "Headers",
                                "Request", "Response", "performance"}) {
    JSAtom atom = JS_NewAtom(ctx, forbidden);
    JS_DeleteProperty(ctx, global, atom, 0);
    JS_FreeAtom(ctx, atom);
  }
  JS_FreeValue(ctx, global);
}

}  // namespace gr::host::builtins_native
