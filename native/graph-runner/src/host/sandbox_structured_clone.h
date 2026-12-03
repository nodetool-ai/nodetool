// Native C++ HTML structuredClone (and DOMException) for QuickJS contexts.
// Replaces native/graph-runner/guest/env/structured-clone.mjs with zero JS parsing.
#pragma once

#include "host/sandbox_text_encoding.h"
#include <quickjs.h>
#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace gr::host::structured_clone_native {

// Thread affinity: owning QuickJS context thread only.
struct CloneState {
  JSContext* ctx;
  std::unordered_map<void*, QuickJsValueOwner> seen;
  size_t depth = 0;
  explicit CloneState(JSContext* c) : ctx(c) {}
  void record(JSValueConst src, JSValueConst dst) {
    QuickJsValueOwner owned(ctx, JS_DupValue(ctx, dst));
    seen.emplace(JS_VALUE_GET_PTR(src), std::move(owned));
  }
};

inline JSValue throwDataCloneError(JSContext* ctx, const std::string& msg) {
  QuickJsValueOwner global(ctx, JS_GetGlobalObject(ctx));
  QuickJsValueOwner ctor(ctx, JS_GetPropertyStr(ctx, global.get(), "DOMException"));
  if (JS_IsException(ctor.get())) {
    return JS_EXCEPTION;
  }
  QuickJsValueOwner message(ctx, JS_NewStringLen(ctx, msg.data(), msg.size()));
  if (JS_IsException(message.get())) {
    return JS_EXCEPTION;
  }
  QuickJsValueOwner name(ctx, JS_NewString(ctx, "DataCloneError"));
  if (JS_IsException(name.get())) {
    return JS_EXCEPTION;
  }
  if (JS_IsFunction(ctx, ctor.get())) {
    JSValue args[2] = {message.get(), name.get()};
    QuickJsValueOwner error(ctx, JS_CallConstructor(ctx, ctor.get(), 2, args));
    if (JS_IsException(error.get())) {
      return JS_EXCEPTION;
    }
    return JS_Throw(ctx, error.release());
  }
  QuickJsValueOwner error(ctx, JS_NewError(ctx));
  if (JS_IsException(error.get())) {
    return JS_EXCEPTION;
  }
  if (JS_DefinePropertyValueStr(ctx, error.get(), "name", name.release(),
                                kQuickJsWritableConfigurable) < 0) {
    return JS_EXCEPTION;
  }
  if (JS_DefinePropertyValueStr(ctx, error.get(), "message", message.release(),
                                kQuickJsWritableConfigurable) < 0) {
    return JS_EXCEPTION;
  }
  return JS_Throw(ctx, error.release());
}

inline std::string objectTag(JSContext* ctx, JSValueConst val) {
  QuickJsValueOwner result(ctx, JS_ToObjectString(ctx, val));
  if (JS_IsException(result.get())) {
    return {};
  }
  const auto freeString = [ctx](const char* value) { JS_FreeCString(ctx, value); };
  size_t length = 0;
  std::unique_ptr<const char, decltype(freeString)> text(JS_ToCStringLen(ctx, &length, result.get()),
                                                         freeString);
  if (!text) {
    return {};
  }
  if (length > 9 && std::strncmp(text.get(), "[object ", 8) == 0 && text.get()[length - 1] == ']') {
    return std::string(text.get() + 8, length - 9);
  }
  return {};
}

inline int isInstanceOfGlobal(JSContext* ctx, JSValueConst val, const char* ctorName) {
  QuickJsValueOwner global(ctx, JS_GetGlobalObject(ctx));
  QuickJsValueOwner ctor(ctx, JS_GetPropertyStr(ctx, global.get(), ctorName));
  if (JS_IsException(ctor.get())) {
    return -1;
  }
  if (!JS_IsFunction(ctx, ctor.get())) {
    return 0;
  }
  return JS_IsInstanceOf(ctx, val, ctor.get());
}

inline JSValue globalConstructor(JSContext* ctx, const char* name) {
  QuickJsValueOwner global(ctx, JS_GetGlobalObject(ctx));
  return JS_GetPropertyStr(ctx, global.get(), name);
}

inline JSValue construct(JSContext* ctx, const char* name, int argc, JSValueConst* argv) {
  QuickJsValueOwner ctor(ctx, globalConstructor(ctx, name));
  if (JS_IsException(ctor.get())) {
    return JS_EXCEPTION;
  }
  return JS_CallConstructor(ctx, ctor.get(), argc, argv);
}

inline JSValue prototypeMethod(JSContext* ctx, const char* name, const char* method) {
  QuickJsValueOwner ctor(ctx, globalConstructor(ctx, name));
  if (JS_IsException(ctor.get())) {
    return JS_EXCEPTION;
  }
  QuickJsValueOwner proto(ctx, JS_GetPropertyStr(ctx, ctor.get(), "prototype"));
  if (JS_IsException(proto.get())) {
    return JS_EXCEPTION;
  }
  return JS_GetPropertyStr(ctx, proto.get(), method);
}

// Thread affinity: owning context thread only. Owns the enumeration and its atoms.
struct CloneProperties {
  explicit CloneProperties(JSContext* context) : ctx(context) {}
  CloneProperties(const CloneProperties&) = delete;
  CloneProperties& operator=(const CloneProperties&) = delete;
  CloneProperties(CloneProperties&&) = delete;
  CloneProperties& operator=(CloneProperties&&) = delete;
  JSContext* ctx;
  JSPropertyEnum* props = nullptr;
  uint32_t count = 0;
  ~CloneProperties() { JS_FreePropertyEnum(ctx, props, count); }
};

// Thread affinity: owning context thread only.
struct CloneAtom {
  CloneAtom(JSContext* context, JSAtom key) : ctx(context), atom(key) {}
  CloneAtom(const CloneAtom&) = delete;
  CloneAtom& operator=(const CloneAtom&) = delete;
  CloneAtom(CloneAtom&&) = delete;
  CloneAtom& operator=(CloneAtom&&) = delete;
  JSContext* ctx;
  JSAtom atom;
  ~CloneAtom() { JS_FreeAtom(ctx, atom); }
};

inline bool isUncloneableTag(std::string_view tag) {
  return tag == "Promise" || tag == "WeakMap" || tag == "WeakSet" || tag == "WeakRef" ||
         tag == "FinalizationRegistry" || tag == "SharedArrayBuffer" || tag == "Generator" ||
         tag == "AsyncGenerator";
}

inline JSValue cloneValue(JSContext* ctx, JSValueConst val, CloneState& state) {
  if (JS_IsException(val) || JS_HasException(ctx)) {
    return JS_EXCEPTION;
  }
  if (JS_IsSymbol(val) || JS_IsFunction(ctx, val)) {
    return throwDataCloneError(ctx, "Value could not be cloned.");
  }
  if (!JS_IsObject(val)) {
    return JS_DupValue(ctx, val);
  }
  if (auto it = state.seen.find(JS_VALUE_GET_PTR(val)); it != state.seen.end()) {
    return JS_DupValue(ctx, it->second.get());
  }
  if (state.depth >= 256) {
    return JS_ThrowRangeError(ctx, "structuredClone nesting depth limit exceeded");
  }
  // Thread affinity: owning context thread only.
  struct DepthGuard {
    explicit DepthGuard(size_t& value) : depth(value) {}
    DepthGuard(const DepthGuard&) = delete;
    DepthGuard& operator=(const DepthGuard&) = delete;
    DepthGuard(DepthGuard&&) = delete;
    DepthGuard& operator=(DepthGuard&&) = delete;
    size_t& depth;
    ~DepthGuard() { --depth; }
  } depthGuard{state.depth};
  ++state.depth;
  const auto tag = objectTag(ctx, val);
  if (JS_HasException(ctx)) {
    return JS_EXCEPTION;
  }
  bool uncloneable = isUncloneableTag(tag);
  for (const char* name :
       {"Promise", "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry", "SharedArrayBuffer"}) {
    const int instance = isInstanceOfGlobal(ctx, val, name);
    if (instance < 0) {
      return JS_EXCEPTION;
    }
    uncloneable = uncloneable || instance > 0;
  }
  if (uncloneable) {
    return throwDataCloneError(ctx, "Value could not be cloned.");
  }
  if (JS_IsArrayBuffer(val)) {
    size_t size = 0;
    const auto* data = JS_GetArrayBuffer(ctx, &size, val);
    if (JS_HasException(ctx)) {
      QuickJsValueOwner error(ctx, JS_GetException(ctx));
      return throwDataCloneError(ctx, "ArrayBuffer is detached.");
    }
    QuickJsValueOwner out(ctx, JS_NewArrayBufferCopy(ctx, data, size));
    if (JS_IsException(out.get())) {
      return JS_EXCEPTION;
    }
    state.record(val, out.get());
    return out.release();
  }
  const int typed = JS_GetTypedArrayType(val);
  if (typed >= 0 || JS_IsDataView(val)) {
    size_t offset = 0, bytes = 0, elementSize = 1;
    QuickJsValueOwner buffer(ctx, typed >= 0 ? JS_GetTypedArrayBuffer(ctx, val, &offset, &bytes, &elementSize)
                                             : JS_GetPropertyStr(ctx, val, "buffer"));
    if (JS_IsException(buffer.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner byteOffset(ctx, typed >= 0 ? JS_NewInt64(ctx, static_cast<int64_t>(offset))
                                                 : JS_GetPropertyStr(ctx, val, "byteOffset"));
    if (JS_IsException(byteOffset.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner length(ctx, typed >= 0 ? JS_NewInt64(ctx, static_cast<int64_t>(bytes / elementSize))
                                             : JS_GetPropertyStr(ctx, val, "byteLength"));
    if (JS_IsException(length.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner cloned(ctx, cloneValue(ctx, buffer.get(), state));
    if (JS_IsException(cloned.get())) {
      return JS_EXCEPTION;
    }
    JSValue args[3] = {cloned.get(), byteOffset.get(), length.get()};
    QuickJsValueOwner out(ctx, typed >= 0
                                   ? JS_NewTypedArray(ctx, 3, args, static_cast<JSTypedArrayEnum>(typed))
                                   : construct(ctx, "DataView", 3, args));
    if (JS_IsException(out.get())) {
      return JS_EXCEPTION;
    }
    state.record(val, out.get());
    return out.release();
  }
  if (tag == "Boolean" || tag == "Number" || tag == "String" || tag == "BigInt") {
    QuickJsValueOwner valueOf(ctx, prototypeMethod(ctx, tag.c_str(), "valueOf"));
    if (JS_IsException(valueOf.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner primitive(ctx, JS_Call(ctx, valueOf.get(), val, 0, nullptr));
    if (JS_IsException(primitive.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner ctor(ctx, globalConstructor(ctx, "Object"));
    if (JS_IsException(ctor.get())) {
      return JS_EXCEPTION;
    }
    JSValue arg = primitive.get();
    QuickJsValueOwner out(ctx, JS_Call(ctx, ctor.get(), JS_UNDEFINED, 1, &arg));
    if (JS_IsException(out.get())) {
      return JS_EXCEPTION;
    }
    state.record(val, out.get());
    return out.release();
  }
  if (tag == "Date") {
    QuickJsValueOwner getTime(ctx, prototypeMethod(ctx, "Date", "getTime"));
    if (JS_IsException(getTime.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner time(ctx, JS_Call(ctx, getTime.get(), val, 0, nullptr));
    if (JS_IsException(time.get())) {
      return JS_EXCEPTION;
    }
    JSValue arg = time.get();
    QuickJsValueOwner out(ctx, construct(ctx, "Date", 1, &arg));
    if (JS_IsException(out.get())) {
      return JS_EXCEPTION;
    }
    state.record(val, out.get());
    return out.release();
  }
  if (JS_IsRegExp(val)) {
    QuickJsValueOwner source(ctx, JS_GetPropertyStr(ctx, val, "source"));
    if (JS_IsException(source.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner flags(ctx, JS_GetPropertyStr(ctx, val, "flags"));
    if (JS_IsException(flags.get())) {
      return JS_EXCEPTION;
    }
    JSValue args[2] = {source.get(), flags.get()};
    QuickJsValueOwner out(ctx, construct(ctx, "RegExp", 2, args));
    if (JS_IsException(out.get())) {
      return JS_EXCEPTION;
    }
    state.record(val, out.get());
    return out.release();
  }
  if (JS_IsMap(val) || JS_IsSet(val)) {
    const bool map = JS_IsMap(val);
    const char* name = map ? "Map" : "Set";
    QuickJsValueOwner entries(ctx, prototypeMethod(ctx, name, map ? "entries" : "values"));
    if (JS_IsException(entries.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner append(ctx, prototypeMethod(ctx, name, map ? "set" : "add"));
    if (JS_IsException(append.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner out(ctx, construct(ctx, name, 0, nullptr));
    if (JS_IsException(out.get())) {
      return JS_EXCEPTION;
    }
    state.record(val, out.get());
    QuickJsValueOwner iter(ctx, JS_Call(ctx, entries.get(), val, 0, nullptr));
    if (JS_IsException(iter.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner next(ctx, JS_GetPropertyStr(ctx, iter.get(), "next"));
    if (JS_IsException(next.get())) {
      return JS_EXCEPTION;
    }
    for (;;) {
      QuickJsValueOwner step(ctx, JS_Call(ctx, next.get(), iter.get(), 0, nullptr));
      if (JS_IsException(step.get())) {
        return JS_EXCEPTION;
      }
      QuickJsValueOwner done(ctx, JS_GetPropertyStr(ctx, step.get(), "done"));
      if (JS_IsException(done.get())) {
        return JS_EXCEPTION;
      }
      if (JS_ToBool(ctx, done.get()) > 0) {
        break;
      }
      QuickJsValueOwner item(ctx, JS_GetPropertyStr(ctx, step.get(), "value"));
      if (JS_IsException(item.get())) {
        return JS_EXCEPTION;
      }
      QuickJsValueOwner key(ctx,
                            map ? JS_GetPropertyUint32(ctx, item.get(), 0) : JS_DupValue(ctx, item.get()));
      if (JS_IsException(key.get())) {
        return JS_EXCEPTION;
      }
      QuickJsValueOwner value(ctx, map ? JS_GetPropertyUint32(ctx, item.get(), 1) : JS_UNDEFINED);
      if (JS_IsException(value.get())) {
        return JS_EXCEPTION;
      }
      QuickJsValueOwner clonedKey(ctx, cloneValue(ctx, key.get(), state));
      if (JS_IsException(clonedKey.get())) {
        return JS_EXCEPTION;
      }
      QuickJsValueOwner clonedValue(ctx, map ? cloneValue(ctx, value.get(), state) : JS_UNDEFINED);
      if (JS_IsException(clonedValue.get())) {
        return JS_EXCEPTION;
      }
      JSValue args[2] = {clonedKey.get(), clonedValue.get()};
      QuickJsValueOwner result(ctx, JS_Call(ctx, append.get(), out.get(), map ? 2 : 1, args));
      if (JS_IsException(result.get())) {
        return JS_EXCEPTION;
      }
    }
    return out.release();
  }
  const int errorInstance = JS_IsError(val) ? 1 : isInstanceOfGlobal(ctx, val, "Error");
  if (errorInstance < 0) {
    return JS_EXCEPTION;
  }
  if (errorInstance) {
    QuickJsValueOwner name(ctx, JS_GetPropertyStr(ctx, val, "name"));
    if (JS_IsException(name.get())) {
      return JS_EXCEPTION;
    }
    std::string errorName = "Error";
    if (JS_IsString(name.get())) {
      const auto freeString = [ctx](const char* text) { JS_FreeCString(ctx, text); };
      std::unique_ptr<const char, decltype(freeString)> text(JS_ToCString(ctx, name.get()), freeString);
      if (!text) {
        return JS_EXCEPTION;
      }
      const std::string_view n(text.get());
      if (n == "EvalError" || n == "RangeError" || n == "ReferenceError" || n == "SyntaxError" ||
          n == "TypeError" || n == "URIError") {
        errorName = n;
      }
    }
    QuickJsValueOwner ctor(ctx, globalConstructor(ctx, errorName.c_str()));
    if (JS_IsException(ctor.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner proto(ctx, JS_GetPropertyStr(ctx, ctor.get(), "prototype"));
    if (JS_IsException(proto.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner out(ctx, JS_NewObjectProto(ctx, proto.get()));
    if (JS_IsException(out.get())) {
      return JS_EXCEPTION;
    }
    state.record(val, out.get());
    CloneAtom message{ctx, JS_NewAtom(ctx, "message")};
    if (message.atom == JS_ATOM_NULL) {
      return JS_EXCEPTION;
    }
    JSPropertyDescriptor desc{};
    const int ownMessage = JS_GetOwnProperty(ctx, &desc, val, message.atom);
    if (ownMessage < 0) {
      return JS_EXCEPTION;
    }
    if (ownMessage) {
      QuickJsValueOwner value(ctx, desc.value), getter(ctx, desc.getter), setter(ctx, desc.setter);
      if (!(static_cast<unsigned>(desc.flags) & kQuickJsGetSet)) {
        QuickJsValueOwner text(ctx, JS_ToString(ctx, value.get()));
        if (JS_IsException(text.get())) {
          return JS_EXCEPTION;
        }
        if (JS_DefinePropertyValue(ctx, out.get(), message.atom, text.release(),
                                   kQuickJsWritableConfigurable) < 0) {
          return JS_EXCEPTION;
        }
      }
    }
    QuickJsValueOwner stack(ctx, JS_GetPropertyStr(ctx, val, "stack"));
    if (JS_IsException(stack.get())) {
      return JS_EXCEPTION;
    }
    if (JS_IsString(stack.get()) && JS_DefinePropertyValueStr(ctx, out.get(), "stack", stack.release(),
                                                              kQuickJsWritableConfigurable) < 0) {
      return JS_EXCEPTION;
    }
    CloneAtom cause{ctx, JS_NewAtom(ctx, "cause")};
    if (cause.atom == JS_ATOM_NULL) {
      return JS_EXCEPTION;
    }
    const int ownCause = JS_GetOwnProperty(ctx, nullptr, val, cause.atom);
    if (ownCause < 0) {
      return JS_EXCEPTION;
    }
    if (ownCause) {
      QuickJsValueOwner value(ctx, JS_GetProperty(ctx, val, cause.atom));
      if (JS_IsException(value.get())) {
        return JS_EXCEPTION;
      }
      QuickJsValueOwner cloned(ctx, cloneValue(ctx, value.get(), state));
      if (JS_IsException(cloned.get())) {
        return JS_EXCEPTION;
      }
      if (JS_DefinePropertyValue(ctx, out.get(), cause.atom, cloned.release(),
                                 kQuickJsWritableConfigurable) < 0) {
        return JS_EXCEPTION;
      }
    }
    return out.release();
  }
  QuickJsValueOwner out(ctx, JS_IsArray(val) ? JS_NewArray(ctx) : JS_NewObject(ctx));
  if (JS_IsException(out.get())) {
    return JS_EXCEPTION;
  }
  if (JS_IsArray(val)) {
    int64_t length = 0;
    if (JS_GetLength(ctx, val, &length) < 0) {
      return JS_EXCEPTION;
    }
    if (JS_SetPropertyStr(ctx, out.get(), "length", JS_NewInt64(ctx, length)) < 0) {
      return JS_EXCEPTION;
    }
  }
  state.record(val, out.get());
  CloneProperties props{ctx};
  if (JS_GetOwnPropertyNames(ctx, &props.props, &props.count, val, kQuickJsEnumerableStrings) <
      0) {
    return JS_EXCEPTION;
  }
  for (uint32_t i = 0; i < props.count; ++i) {
    QuickJsValueOwner value(ctx, JS_GetProperty(ctx, val, props.props[i].atom));
    if (JS_IsException(value.get())) {
      return JS_EXCEPTION;
    }
    QuickJsValueOwner cloned(ctx, cloneValue(ctx, value.get(), state));
    if (JS_IsException(cloned.get())) {
      return JS_EXCEPTION;
    }
    if (JS_DefinePropertyValue(ctx, out.get(), props.props[i].atom, cloned.release(), kQuickJsEnumerableWritableConfigurable) < 0) {
      return JS_EXCEPTION;
    }
  }
  return out.release();
}

inline JSValue structuredCloneFn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  try {
    if (argc < 1) {
      return JS_ThrowTypeError(ctx, "The value argument must be specified");
    }
    std::vector<QuickJsValueOwner> transfers;
    std::unordered_set<void*> seenTransfers;
    if (argc >= 2 && !JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
      QuickJsValueOwner transfer(ctx, JS_GetPropertyStr(ctx, argv[1], "transfer"));
      if (JS_IsException(transfer.get())) {
        return JS_EXCEPTION;
      }
      if (!JS_IsUndefined(transfer.get()) && !JS_IsNull(transfer.get())) {
        QuickJsValueOwner arrayCtor(ctx, globalConstructor(ctx, "Array"));
        if (JS_IsException(arrayCtor.get())) {
          return JS_EXCEPTION;
        }
        QuickJsValueOwner from(ctx, JS_GetPropertyStr(ctx, arrayCtor.get(), "from"));
        if (JS_IsException(from.get())) {
          return JS_EXCEPTION;
        }
        JSValue arg = transfer.get();
        QuickJsValueOwner array(ctx, JS_Call(ctx, from.get(), arrayCtor.get(), 1, &arg));
        if (JS_IsException(array.get())) {
          return JS_EXCEPTION;
        }
        int64_t length = 0;
        if (JS_GetLength(ctx, array.get(), &length) < 0) {
          return JS_EXCEPTION;
        }
        for (int64_t i = 0; i < length; ++i) {
          QuickJsValueOwner item(ctx, JS_GetPropertyUint32(ctx, array.get(), static_cast<uint32_t>(i)));
          if (JS_IsException(item.get())) {
            return JS_EXCEPTION;
          }
          if (!JS_IsArrayBuffer(item.get()) || !seenTransfers.insert(JS_VALUE_GET_PTR(item.get())).second) {
            return throwDataCloneError(ctx, "Value not transferable");
          }
          size_t bytes = 0;
          JS_GetArrayBuffer(ctx, &bytes, item.get());
          if (JS_HasException(ctx)) {
            QuickJsValueOwner error(ctx, JS_GetException(ctx));
            return throwDataCloneError(ctx, "Value not transferable");
          }
          transfers.push_back(std::move(item));
        }
      }
    }
    CloneState state(ctx);
    QuickJsValueOwner result(ctx, cloneValue(ctx, argv[0], state));
    if (JS_IsException(result.get())) {
      return JS_EXCEPTION;
    }
    for (const auto& buffer : transfers) {
      JS_DetachArrayBuffer(ctx, buffer.get());
    }
    return result.release();
  } catch (const std::bad_alloc&) {
    return JS_ThrowOutOfMemory(ctx);
  }
}

inline JSValue domExceptionCtor(JSContext* ctx, JSValueConst newTarget, int argc,
                                JSValueConst* argv) {
  if (JS_IsUndefined(newTarget)) {
    return JS_ThrowTypeError(ctx, "DOMException constructor requires 'new'");
  }
  QuickJsValueOwner proto(ctx, JS_GetPropertyStr(ctx, newTarget, "prototype"));
  if (JS_IsException(proto.get())) {
    return JS_EXCEPTION;
  }
  QuickJsValueOwner object(ctx, JS_NewObjectProto(ctx, proto.get()));
  if (JS_IsException(object.get())) {
    return JS_EXCEPTION;
  }
  QuickJsValueOwner message(ctx, argc >= 1 && !JS_IsUndefined(argv[0]) ? JS_ToString(ctx, argv[0])
                                                                       : JS_NewString(ctx, ""));
  if (JS_IsException(message.get())) {
    return JS_EXCEPTION;
  }
  QuickJsValueOwner name(ctx, argc >= 2 && !JS_IsUndefined(argv[1]) ? JS_ToString(ctx, argv[1])
                                                                    : JS_NewString(ctx, "Error"));
  if (JS_IsException(name.get())) {
    return JS_EXCEPTION;
  }
  if (JS_DefinePropertyValueStr(ctx, object.get(), "message", message.release(),
                                kQuickJsWritableConfigurable) < 0) {
    return JS_EXCEPTION;
  }
  if (JS_DefinePropertyValueStr(ctx, object.get(), "name", name.release(),
                                kQuickJsWritableConfigurable) < 0) {
    return JS_EXCEPTION;
  }
  return object.release();
}

inline void install(JSContext* ctx, bool publishClone = true, bool publishDom = true) {
  JSValue global = JS_GetGlobalObject(ctx);

  // Install DOMException (inheriting from Error.prototype) if absent.
  JSValue existingDom = publishDom ? JS_GetPropertyStr(ctx, global, "DOMException") : JS_NULL;
  if (JS_IsUndefined(existingDom)) {
    JSValue errCtor = JS_GetPropertyStr(ctx, global, "Error");
    JSValue errProto = JS_GetPropertyStr(ctx, errCtor, "prototype");
    JSValue domProto = JS_NewObjectProto(ctx, errProto);
    JS_DefinePropertyValueStr(ctx, domProto, "name",
                              JS_NewString(ctx, "DOMException"),
                              kQuickJsWritableConfigurable);
    JSValue domCtor =
        JS_NewCFunction2(ctx, domExceptionCtor, "DOMException", 0, JS_CFUNC_constructor, 0);
    JS_SetConstructor(ctx, domCtor, domProto);
    JS_DefinePropertyValueStr(ctx, global, "DOMException", domCtor,
                              kQuickJsWritableConfigurable);
    JS_FreeValue(ctx, domProto);
    JS_FreeValue(ctx, errProto);
    JS_FreeValue(ctx, errCtor);
  }
  JS_FreeValue(ctx, existingDom);

  if (publishClone) {
    JS_DefinePropertyValueStr(ctx, global, "structuredClone",
                              JS_NewCFunction(ctx, structuredCloneFn, "structuredClone", 1),
                              kQuickJsWritableConfigurable);
  }
  JS_FreeValue(ctx, global);
}

}  // namespace gr::host::structured_clone_native
