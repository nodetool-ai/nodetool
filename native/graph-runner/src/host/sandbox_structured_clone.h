// Native C++ HTML structuredClone (and DOMException) for QuickJS contexts.
// Replaces native/graph-runner/guest/env/structured-clone.mjs with zero JS parsing.
#pragma once

#include <quickjs.h>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace gr::host::structured_clone_native {

struct CloneState {
  JSContext* ctx = nullptr;
  std::unordered_map<void*, JSValue> seen;

  explicit CloneState(JSContext* c) : ctx(c) {}
  ~CloneState() {
    for (auto& [_, val] : seen) JS_FreeValue(ctx, val);
  }
  CloneState(const CloneState&) = delete;
  CloneState& operator=(const CloneState&) = delete;

  void record(JSValueConst src, JSValueConst dst) {
    seen.emplace(JS_VALUE_GET_PTR(src), JS_DupValue(ctx, dst));
  }
};

inline JSValue throwDataCloneError(JSContext* ctx, const std::string& msg) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue domEx = JS_GetPropertyStr(ctx, global, "DOMException");
  JS_FreeValue(ctx, global);
  if (JS_IsFunction(ctx, domEx)) {
    JSValue args[2] = {
        JS_NewStringLen(ctx, msg.data(), msg.size()),
        JS_NewString(ctx, "DataCloneError"),
    };
    JSValue err = JS_CallConstructor(ctx, domEx, 2, args);
    JS_FreeValue(ctx, args[0]);
    JS_FreeValue(ctx, args[1]);
    JS_FreeValue(ctx, domEx);
    if (!JS_IsException(err)) return JS_Throw(ctx, err);
    return JS_EXCEPTION;
  }
  JS_FreeValue(ctx, domEx);
  JSValue err = JS_NewError(ctx);
  JS_DefinePropertyValueStr(ctx, err, "name", JS_NewString(ctx, "DataCloneError"),
                            JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
  JS_DefinePropertyValueStr(ctx, err, "message", JS_NewStringLen(ctx, msg.data(), msg.size()),
                            JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
  return JS_Throw(ctx, err);
}

inline std::string objectTag(JSContext* ctx, JSValueConst val) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue objCtor = JS_GetPropertyStr(ctx, global, "Object");
  JSValue objProto = JS_GetPropertyStr(ctx, objCtor, "prototype");
  JSValue toStr = JS_GetPropertyStr(ctx, objProto, "toString");
  JSValue res = JS_Call(ctx, toStr, val, 0, nullptr);
  JS_FreeValue(ctx, toStr);
  JS_FreeValue(ctx, objProto);
  JS_FreeValue(ctx, objCtor);
  JS_FreeValue(ctx, global);
  if (JS_IsException(res)) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return {};
  }
  size_t len = 0;
  const char* s = JS_ToCStringLen(ctx, &len, res);
  std::string tag;
  if (s && len > 9 && std::strncmp(s, "[object ", 8) == 0 && s[len - 1] == ']') {
    tag.assign(s + 8, len - 9);
  }
  if (s) JS_FreeCString(ctx, s);
  JS_FreeValue(ctx, res);
  return tag;
}

inline bool isInstanceOfGlobal(JSContext* ctx, JSValueConst val, const char* ctorName) {
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue ctor = JS_GetPropertyStr(ctx, global, ctorName);
  JS_FreeValue(ctx, global);
  if (!JS_IsFunction(ctx, ctor)) {
    JS_FreeValue(ctx, ctor);
    return false;
  }
  const int r = JS_IsInstanceOf(ctx, val, ctor);
  JS_FreeValue(ctx, ctor);
  if (r < 0) {
    JS_FreeValue(ctx, JS_GetException(ctx));
    return false;
  }
  return r > 0;
}

inline bool isTypedArrayTag(std::string_view tag) {
  return tag == "Int8Array" || tag == "Uint8Array" || tag == "Uint8ClampedArray" ||
         tag == "Int16Array" || tag == "Uint16Array" || tag == "Int32Array" ||
         tag == "Uint32Array" || tag == "Float16Array" || tag == "Float32Array" ||
         tag == "Float64Array" || tag == "BigInt64Array" || tag == "BigUint64Array";
}

inline bool isUncloneableTag(std::string_view tag) {
  return tag == "Promise" || tag == "WeakMap" || tag == "WeakSet" || tag == "WeakRef" ||
         tag == "FinalizationRegistry" || tag == "SharedArrayBuffer" || tag == "Generator" ||
         tag == "AsyncGenerator";
}

inline JSValue cloneValue(JSContext* ctx, JSValueConst val, CloneState& state) {
  if (JS_IsSymbol(val) || JS_IsFunction(ctx, val)) {
    return throwDataCloneError(ctx, "Value could not be cloned.");
  }
  if (!JS_IsObject(val)) {
    return JS_DupValue(ctx, val);
  }

  void* ptr = JS_VALUE_GET_PTR(val);
  if (auto it = state.seen.find(ptr); it != state.seen.end()) {
    return JS_DupValue(ctx, it->second);
  }

  const std::string tag = objectTag(ctx, val);
  if (isUncloneableTag(tag) || isInstanceOfGlobal(ctx, val, "Promise") ||
      isInstanceOfGlobal(ctx, val, "WeakMap") || isInstanceOfGlobal(ctx, val, "WeakSet") ||
      isInstanceOfGlobal(ctx, val, "WeakRef") ||
      isInstanceOfGlobal(ctx, val, "FinalizationRegistry") ||
      isInstanceOfGlobal(ctx, val, "SharedArrayBuffer")) {
    return throwDataCloneError(ctx, "#<" + (tag.empty() ? std::string("Object") : tag) +
                                        "> could not be cloned.");
  }

  JSValue global = JS_GetGlobalObject(ctx);

  // Boxed primitives: Boolean, Number, String, BigInt.
  if (tag == "Boolean" || tag == "Number" || tag == "String" || tag == "BigInt") {
    JSValue ctor = JS_GetPropertyStr(ctx, global, tag.c_str());
    JSValue proto = JS_GetPropertyStr(ctx, ctor, "prototype");
    JSValue valueOf = JS_GetPropertyStr(ctx, proto, "valueOf");
    JSValue prim = JS_Call(ctx, valueOf, val, 0, nullptr);
    JS_FreeValue(ctx, valueOf);
    JS_FreeValue(ctx, proto);
    JS_FreeValue(ctx, ctor);
    if (JS_IsException(prim)) {
      JS_FreeValue(ctx, global);
      return JS_EXCEPTION;
    }
    JSValue objCtor = JS_GetPropertyStr(ctx, global, "Object");
    JSValue boxed = JS_Call(ctx, objCtor, JS_UNDEFINED, 1, &prim);
    JS_FreeValue(ctx, objCtor);
    JS_FreeValue(ctx, prim);
    JS_FreeValue(ctx, global);
    if (JS_IsException(boxed)) return JS_EXCEPTION;
    state.record(val, boxed);
    return boxed;
  }

  if (tag == "Date") {
    JSValue dateCtor = JS_GetPropertyStr(ctx, global, "Date");
    JSValue dateProto = JS_GetPropertyStr(ctx, dateCtor, "prototype");
    JSValue getTime = JS_GetPropertyStr(ctx, dateProto, "getTime");
    JSValue ts = JS_Call(ctx, getTime, val, 0, nullptr);
    JS_FreeValue(ctx, getTime);
    JS_FreeValue(ctx, dateProto);
    if (JS_IsException(ts)) {
      JS_FreeValue(ctx, dateCtor);
      JS_FreeValue(ctx, global);
      return JS_EXCEPTION;
    }
    JSValue out = JS_CallConstructor(ctx, dateCtor, 1, &ts);
    JS_FreeValue(ctx, ts);
    JS_FreeValue(ctx, dateCtor);
    JS_FreeValue(ctx, global);
    if (JS_IsException(out)) return JS_EXCEPTION;
    state.record(val, out);
    return out;
  }

  if (tag == "RegExp") {
    JSValue src = JS_GetPropertyStr(ctx, val, "source");
    JSValue flags = JS_GetPropertyStr(ctx, val, "flags");
    JSValue reCtor = JS_GetPropertyStr(ctx, global, "RegExp");
    JSValue args[2] = {src, flags};
    JSValue out = JS_CallConstructor(ctx, reCtor, 2, args);
    JS_FreeValue(ctx, src);
    JS_FreeValue(ctx, flags);
    JS_FreeValue(ctx, reCtor);
    JS_FreeValue(ctx, global);
    if (JS_IsException(out)) return JS_EXCEPTION;
    state.record(val, out);
    return out;
  }

  if (tag == "ArrayBuffer") {
    JS_FreeValue(ctx, global);
    size_t size = 0;
    uint8_t* data = JS_GetArrayBuffer(ctx, &size, val);
    if (!data && size == 0) {
      // Distinguish detached ArrayBuffer vs empty 0-byte ArrayBuffer.
      JSValue det = JS_GetPropertyStr(ctx, val, "detached");
      const bool isDetached = JS_ToBool(ctx, det) > 0;
      JS_FreeValue(ctx, det);
      if (isDetached) {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return throwDataCloneError(ctx, "ArrayBuffer is detached.");
      }
      if (JS_HasException(ctx)) JS_FreeValue(ctx, JS_GetException(ctx));
    }
    JSValue out = JS_NewArrayBufferCopy(ctx, data, size);
    if (JS_IsException(out)) return JS_EXCEPTION;
    state.record(val, out);
    return out;
  }

  // TypedArrays and DataView.
  if (tag == "DataView" || isTypedArrayTag(tag)) {
    JSValue buf = JS_GetPropertyStr(ctx, val, "buffer");
    JSValue byteOffset = JS_GetPropertyStr(ctx, val, "byteOffset");
    JSValue lenVal = JS_GetPropertyStr(ctx, val, tag == "DataView" ? "byteLength" : "length");
    JSValue clonedBuf = cloneValue(ctx, buf, state);
    JS_FreeValue(ctx, buf);
    if (JS_IsException(clonedBuf)) {
      JS_FreeValue(ctx, byteOffset);
      JS_FreeValue(ctx, lenVal);
      JS_FreeValue(ctx, global);
      return JS_EXCEPTION;
    }
    JSValue ctor = JS_GetPropertyStr(ctx, global, tag.c_str());
    JS_FreeValue(ctx, global);
    JSValue args[3] = {clonedBuf, byteOffset, lenVal};
    JSValue out = JS_CallConstructor(ctx, ctor, 3, args);
    JS_FreeValue(ctx, ctor);
    JS_FreeValue(ctx, clonedBuf);
    JS_FreeValue(ctx, byteOffset);
    JS_FreeValue(ctx, lenVal);
    if (JS_IsException(out)) return JS_EXCEPTION;
    state.record(val, out);
    return out;
  }

  if (tag == "Map") {
    JSValue mapCtor = JS_GetPropertyStr(ctx, global, "Map");
    JSValue mapProto = JS_GetPropertyStr(ctx, mapCtor, "prototype");
    JSValue entriesFn = JS_GetPropertyStr(ctx, mapProto, "entries");
    JSValue setFn = JS_GetPropertyStr(ctx, mapProto, "set");
    JSValue out = JS_CallConstructor(ctx, mapCtor, 0, nullptr);
    JS_FreeValue(ctx, mapCtor);
    JS_FreeValue(ctx, mapProto);
    JS_FreeValue(ctx, global);
    if (JS_IsException(out)) {
      JS_FreeValue(ctx, entriesFn);
      JS_FreeValue(ctx, setFn);
      return JS_EXCEPTION;
    }
    state.record(val, out);

    JSValue iter = JS_Call(ctx, entriesFn, val, 0, nullptr);
    JS_FreeValue(ctx, entriesFn);
    if (JS_IsException(iter)) {
      JS_FreeValue(ctx, setFn);
      JS_FreeValue(ctx, out);
      return JS_EXCEPTION;
    }
    JSValue nextFn = JS_GetPropertyStr(ctx, iter, "next");
    for (;;) {
      JSValue step = JS_Call(ctx, nextFn, iter, 0, nullptr);
      if (JS_IsException(step)) {
        JS_FreeValue(ctx, nextFn);
        JS_FreeValue(ctx, iter);
        JS_FreeValue(ctx, setFn);
        JS_FreeValue(ctx, out);
        return JS_EXCEPTION;
      }
      JSValue doneVal = JS_GetPropertyStr(ctx, step, "done");
      const bool done = JS_ToBool(ctx, doneVal) > 0;
      JS_FreeValue(ctx, doneVal);
      if (done) {
        JS_FreeValue(ctx, step);
        break;
      }
      JSValue pair = JS_GetPropertyStr(ctx, step, "value");
      JS_FreeValue(ctx, step);
      JSValue k = JS_GetPropertyUint32(ctx, pair, 0);
      JSValue v = JS_GetPropertyUint32(ctx, pair, 1);
      JS_FreeValue(ctx, pair);
      JSValue ck = cloneValue(ctx, k, state);
      JS_FreeValue(ctx, k);
      if (JS_IsException(ck)) {
        JS_FreeValue(ctx, v);
        JS_FreeValue(ctx, nextFn);
        JS_FreeValue(ctx, iter);
        JS_FreeValue(ctx, setFn);
        JS_FreeValue(ctx, out);
        return JS_EXCEPTION;
      }
      JSValue cv = cloneValue(ctx, v, state);
      JS_FreeValue(ctx, v);
      if (JS_IsException(cv)) {
        JS_FreeValue(ctx, ck);
        JS_FreeValue(ctx, nextFn);
        JS_FreeValue(ctx, iter);
        JS_FreeValue(ctx, setFn);
        JS_FreeValue(ctx, out);
        return JS_EXCEPTION;
      }
      JSValue args[2] = {ck, cv};
      JSValue setRes = JS_Call(ctx, setFn, out, 2, args);
      JS_FreeValue(ctx, ck);
      JS_FreeValue(ctx, cv);
      if (JS_IsException(setRes)) {
        JS_FreeValue(ctx, nextFn);
        JS_FreeValue(ctx, iter);
        JS_FreeValue(ctx, setFn);
        JS_FreeValue(ctx, out);
        return JS_EXCEPTION;
      }
      JS_FreeValue(ctx, setRes);
    }
    JS_FreeValue(ctx, nextFn);
    JS_FreeValue(ctx, iter);
    JS_FreeValue(ctx, setFn);
    return out;
  }

  if (tag == "Set") {
    JSValue setCtor = JS_GetPropertyStr(ctx, global, "Set");
    JSValue setProto = JS_GetPropertyStr(ctx, setCtor, "prototype");
    JSValue valuesFn = JS_GetPropertyStr(ctx, setProto, "values");
    JSValue addFn = JS_GetPropertyStr(ctx, setProto, "add");
    JSValue out = JS_CallConstructor(ctx, setCtor, 0, nullptr);
    JS_FreeValue(ctx, setCtor);
    JS_FreeValue(ctx, setProto);
    JS_FreeValue(ctx, global);
    if (JS_IsException(out)) {
      JS_FreeValue(ctx, valuesFn);
      JS_FreeValue(ctx, addFn);
      return JS_EXCEPTION;
    }
    state.record(val, out);

    JSValue iter = JS_Call(ctx, valuesFn, val, 0, nullptr);
    JS_FreeValue(ctx, valuesFn);
    if (JS_IsException(iter)) {
      JS_FreeValue(ctx, addFn);
      JS_FreeValue(ctx, out);
      return JS_EXCEPTION;
    }
    JSValue nextFn = JS_GetPropertyStr(ctx, iter, "next");
    for (;;) {
      JSValue step = JS_Call(ctx, nextFn, iter, 0, nullptr);
      if (JS_IsException(step)) {
        JS_FreeValue(ctx, nextFn);
        JS_FreeValue(ctx, iter);
        JS_FreeValue(ctx, addFn);
        JS_FreeValue(ctx, out);
        return JS_EXCEPTION;
      }
      JSValue doneVal = JS_GetPropertyStr(ctx, step, "done");
      const bool done = JS_ToBool(ctx, doneVal) > 0;
      JS_FreeValue(ctx, doneVal);
      if (done) {
        JS_FreeValue(ctx, step);
        break;
      }
      JSValue item = JS_GetPropertyStr(ctx, step, "value");
      JS_FreeValue(ctx, step);
      JSValue ci = cloneValue(ctx, item, state);
      JS_FreeValue(ctx, item);
      if (JS_IsException(ci)) {
        JS_FreeValue(ctx, nextFn);
        JS_FreeValue(ctx, iter);
        JS_FreeValue(ctx, addFn);
        JS_FreeValue(ctx, out);
        return JS_EXCEPTION;
      }
      JSValue addRes = JS_Call(ctx, addFn, out, 1, &ci);
      JS_FreeValue(ctx, ci);
      if (JS_IsException(addRes)) {
        JS_FreeValue(ctx, nextFn);
        JS_FreeValue(ctx, iter);
        JS_FreeValue(ctx, addFn);
        JS_FreeValue(ctx, out);
        return JS_EXCEPTION;
      }
      JS_FreeValue(ctx, addRes);
    }
    JS_FreeValue(ctx, nextFn);
    JS_FreeValue(ctx, iter);
    JS_FreeValue(ctx, addFn);
    return out;
  }

  // Error objects
  if (JS_IsError(val) || isInstanceOfGlobal(ctx, val, "Error")) {
    JSValue nameVal = JS_GetPropertyStr(ctx, val, "name");
    const char* nameCStr = JS_IsString(nameVal) ? JS_ToCString(ctx, nameVal) : nullptr;
    std::string errName = "Error";
    if (nameCStr) {
      std::string_view sv(nameCStr);
      if (sv == "Error" || sv == "EvalError" || sv == "RangeError" || sv == "ReferenceError" ||
          sv == "SyntaxError" || sv == "TypeError" || sv == "URIError") {
        errName = std::string(sv);
      }
      JS_FreeCString(ctx, nameCStr);
    }
    JS_FreeValue(ctx, nameVal);

    JSValue errCtor = JS_GetPropertyStr(ctx, global, errName.c_str());
    JSValue errProto = JS_GetPropertyStr(ctx, errCtor, "prototype");
    JSValue out = JS_NewObjectProto(ctx, errProto);
    JS_FreeValue(ctx, errProto);
    JS_FreeValue(ctx, errCtor);
    JS_FreeValue(ctx, global);
    if (JS_IsException(out)) return JS_EXCEPTION;
    state.record(val, out);

    JSAtom msgAtom = JS_NewAtom(ctx, "message");
    JSPropertyDescriptor desc{};
    if (JS_GetOwnProperty(ctx, &desc, val, msgAtom) > 0) {
      if (!(desc.flags & JS_PROP_GETSET)) {
        const char* ms = JS_ToCString(ctx, desc.value);
        if (ms) {
          JS_DefinePropertyValue(ctx, out, msgAtom, JS_NewString(ctx, ms),
                                 JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
          JS_FreeCString(ctx, ms);
        }
      }
      JS_FreeValue(ctx, desc.value);
      JS_FreeValue(ctx, desc.getter);
      JS_FreeValue(ctx, desc.setter);
    }
    JS_FreeAtom(ctx, msgAtom);

    JSValue stackVal = JS_GetPropertyStr(ctx, val, "stack");
    if (JS_IsString(stackVal)) {
      JS_DefinePropertyValueStr(ctx, out, "stack", stackVal,
                                JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
    } else {
      JS_FreeValue(ctx, stackVal);
    }

    JSAtom causeAtom = JS_NewAtom(ctx, "cause");
    if (JS_GetOwnProperty(ctx, nullptr, val, causeAtom) > 0) {
      JSValue causeVal = JS_GetProperty(ctx, val, causeAtom);
      JSValue clonedCause = cloneValue(ctx, causeVal, state);
      JS_FreeValue(ctx, causeVal);
      if (JS_IsException(clonedCause)) {
        JS_FreeAtom(ctx, causeAtom);
        JS_FreeValue(ctx, out);
        return JS_EXCEPTION;
      }
      JS_DefinePropertyValue(ctx, out, causeAtom, clonedCause,
                             JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
    }
    JS_FreeAtom(ctx, causeAtom);
    return out;
  }

  JS_FreeValue(ctx, global);

  // Arrays (preserving holes + extra own enumerable properties) and plain objects.
  const bool isArr = JS_IsArray(val);
  JSValue out = JS_UNDEFINED;
  if (isArr) {
    out = JS_NewArray(ctx);
    int64_t len = 0;
    if (JS_GetLength(ctx, val, &len) == 0 && len > 0) {
      JS_SetPropertyStr(ctx, out, "length", JS_NewInt64(ctx, len));
    }
  } else {
    out = JS_NewObject(ctx);
  }
  if (JS_IsException(out)) return JS_EXCEPTION;
  state.record(val, out);

  JSPropertyEnum* props = nullptr;
  uint32_t count = 0;
  if (JS_GetOwnPropertyNames(ctx, &props, &count, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    JS_FreeValue(ctx, out);
    return JS_EXCEPTION;
  }
  for (uint32_t i = 0; i < count; ++i) {
    JSValue propVal = JS_GetProperty(ctx, val, props[i].atom);
    if (JS_IsException(propVal)) {
      for (uint32_t j = 0; j < count; ++j) JS_FreeAtom(ctx, props[j].atom);
      js_free(ctx, props);
      JS_FreeValue(ctx, out);
      return JS_EXCEPTION;
    }
    JSValue cloned = cloneValue(ctx, propVal, state);
    JS_FreeValue(ctx, propVal);
    if (JS_IsException(cloned)) {
      for (uint32_t j = 0; j < count; ++j) JS_FreeAtom(ctx, props[j].atom);
      js_free(ctx, props);
      JS_FreeValue(ctx, out);
      return JS_EXCEPTION;
    }
    if (JS_DefinePropertyValue(ctx, out, props[i].atom, cloned, JS_PROP_C_W_E) < 0) {
      for (uint32_t j = 0; j < count; ++j) JS_FreeAtom(ctx, props[j].atom);
      js_free(ctx, props);
      JS_FreeValue(ctx, out);
      return JS_EXCEPTION;
    }
  }
  for (uint32_t j = 0; j < count; ++j) JS_FreeAtom(ctx, props[j].atom);
  js_free(ctx, props);
  return out;
}

inline JSValue structuredCloneFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1) {
    return JS_ThrowTypeError(ctx, "The \"value\" argument must be specified");
  }

  std::vector<JSValue> transferList;
  auto freeTransfers = [&]() {
    for (auto& v : transferList) JS_FreeValue(ctx, v);
    transferList.clear();
  };

  if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
    JSValue transferProp = JS_GetPropertyStr(ctx, argv[1], "transfer");
    if (JS_IsException(transferProp)) return JS_EXCEPTION;
    if (!JS_IsUndefined(transferProp) && !JS_IsNull(transferProp)) {
      JSValue global = JS_GetGlobalObject(ctx);
      JSValue arrCtor = JS_GetPropertyStr(ctx, global, "Array");
      JSValue fromFn = JS_GetPropertyStr(ctx, arrCtor, "from");
      JSValue arr = JS_Call(ctx, fromFn, arrCtor, 1, &transferProp);
      JS_FreeValue(ctx, fromFn);
      JS_FreeValue(ctx, arrCtor);
      JS_FreeValue(ctx, global);
      JS_FreeValue(ctx, transferProp);
      if (JS_IsException(arr)) return JS_EXCEPTION;

      int64_t len = 0;
      JS_GetLength(ctx, arr, &len);
      std::unordered_set<void*> seenTransfers;
      for (int64_t i = 0; i < len; ++i) {
        JSValue item = JS_GetPropertyUint32(ctx, arr, static_cast<uint32_t>(i));
        if (objectTag(ctx, item) != "ArrayBuffer") {
          JS_FreeValue(ctx, item);
          JS_FreeValue(ctx, arr);
          freeTransfers();
          return throwDataCloneError(ctx, "Value not transferable");
        }
        JSValue det = JS_GetPropertyStr(ctx, item, "detached");
        const bool isDetached = JS_ToBool(ctx, det) > 0;
        JS_FreeValue(ctx, det);
        if (isDetached || !seenTransfers.insert(JS_VALUE_GET_PTR(item)).second) {
          JS_FreeValue(ctx, item);
          JS_FreeValue(ctx, arr);
          freeTransfers();
          return throwDataCloneError(ctx, "Value not transferable");
        }
        transferList.push_back(item);
      }
      JS_FreeValue(ctx, arr);
    } else {
      JS_FreeValue(ctx, transferProp);
    }
  }

  CloneState state(ctx);
  JSValue result = cloneValue(ctx, argv[0], state);
  if (JS_IsException(result)) {
    freeTransfers();
    return JS_EXCEPTION;
  }
  for (auto& buf : transferList) {
    JS_DetachArrayBuffer(ctx, buf);
  }
  freeTransfers();
  return result;
}

inline JSValue domExceptionCtor(JSContext* ctx, JSValueConst newTarget, int argc,
                                JSValueConst* argv) {
  if (JS_IsUndefined(newTarget)) {
    return JS_ThrowTypeError(ctx, "DOMException constructor requires 'new'");
  }
  JSValue proto = JS_GetPropertyStr(ctx, newTarget, "prototype");
  if (JS_IsException(proto)) return JS_EXCEPTION;
  JSValue obj = JS_NewObjectProto(ctx, proto);
  JS_FreeValue(ctx, proto);
  if (JS_IsException(obj)) return JS_EXCEPTION;

  JSValue msg = (argc >= 1 && !JS_IsUndefined(argv[0]))
                    ? JS_ToString(ctx, argv[0])
                    : JS_NewString(ctx, "");
  JSValue name = (argc >= 2 && !JS_IsUndefined(argv[1]))
                     ? JS_ToString(ctx, argv[1])
                     : JS_NewString(ctx, "Error");
  if (JS_IsException(msg) || JS_IsException(name)) {
    JS_FreeValue(ctx, msg);
    JS_FreeValue(ctx, name);
    JS_FreeValue(ctx, obj);
    return JS_EXCEPTION;
  }
  JS_DefinePropertyValueStr(ctx, obj, "message", msg, JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
  JS_DefinePropertyValueStr(ctx, obj, "name", name, JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
  return obj;
}

inline void install(JSContext* ctx) {
  JSValue global = JS_GetGlobalObject(ctx);

  // Install DOMException (inheriting from Error.prototype) if absent.
  JSValue existingDom = JS_GetPropertyStr(ctx, global, "DOMException");
  if (JS_IsUndefined(existingDom)) {
    JSValue errCtor = JS_GetPropertyStr(ctx, global, "Error");
    JSValue errProto = JS_GetPropertyStr(ctx, errCtor, "prototype");
    JSValue domProto = JS_NewObjectProto(ctx, errProto);
    JS_DefinePropertyValueStr(ctx, domProto, "name", JS_NewString(ctx, "DOMException"),
                              JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
    JSValue domCtor =
        JS_NewCFunction2(ctx, domExceptionCtor, "DOMException", 0, JS_CFUNC_constructor, 0);
    JS_SetConstructor(ctx, domCtor, domProto);
    JS_DefinePropertyValueStr(ctx, global, "DOMException", domCtor,
                              JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
    JS_FreeValue(ctx, domProto);
    JS_FreeValue(ctx, errProto);
    JS_FreeValue(ctx, errCtor);
  }
  JS_FreeValue(ctx, existingDom);

  JS_DefinePropertyValueStr(ctx, global, "structuredClone",
                            JS_NewCFunction(ctx, structuredCloneFn, "structuredClone", 1),
                            JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE);
  JS_FreeValue(ctx, global);
}

}  // namespace gr::host::structured_clone_native
