// QuickJS-ng backend for the gr::js::Engine interface.
#include "host/sandbox_text_encoding.h"
#include "js/engine.h"
#include "js/quickjs_flags.h"
#include "js/quickjs_interop.h"
#include "js/thread_owner.h"

#include <quickjs.h>

#include <atomic>
#include <cstdlib>
#include <cstring>
#include <unordered_set>

#if defined(__APPLE__)
#include <malloc/malloc.h>
#else
#include <malloc.h>
#endif

// The link guard of src/js/thread_owner.h: this build's mode, and the
// symbol both modes define, so objects of both modes cannot share a binary.
extern "C" {
int GR_THREAD_CHECK_MODE_SYMBOL = GR_THREAD_CHECKS;
int gr_thread_check_mode_defined = GR_THREAD_CHECKS;
}

namespace gr::js {
namespace {

size_t usableSize(const void* ptr) {
  if (!ptr) return 0;
#if defined(__APPLE__)
  return malloc_size(ptr);
#elif defined(_WIN32)
  return _msize(const_cast<void*>(ptr));
#else
  return malloc_usable_size(const_cast<void*>(ptr));
#endif
}

// The bytes the runtime holds from the system allocator. QuickJS keeps the
// same count but exposes it only through a walk of the whole heap.
// Thread affinity: the engine's owner thread allocates; heapBytes() may read
// from any thread, so the count is atomic.
struct HeapCounter {
  std::atomic<size_t> bytes{0};
};

void* countedCalloc(void* opaque, size_t count, size_t size) {
  void* ptr = std::calloc(count, size);  // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): QuickJS allocator hook
  static_cast<HeapCounter*>(opaque)->bytes.fetch_add(usableSize(ptr), std::memory_order_relaxed);
  return ptr;
}
void* countedMalloc(void* opaque, size_t size) {
  void* ptr = std::malloc(size);  // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): QuickJS allocator hook
  static_cast<HeapCounter*>(opaque)->bytes.fetch_add(usableSize(ptr), std::memory_order_relaxed);
  return ptr;
}
void countedFree(void* opaque, void* ptr) {
  static_cast<HeapCounter*>(opaque)->bytes.fetch_sub(usableSize(ptr), std::memory_order_relaxed);
  std::free(ptr);  // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): QuickJS allocator hook
}
void* countedRealloc(void* opaque, void* ptr, size_t size) {
  auto* counter = static_cast<HeapCounter*>(opaque);
  const size_t before = usableSize(ptr);
  void* moved = std::realloc(ptr, size);  // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): QuickJS allocator hook
  // A failed realloc leaves `ptr` allocated. realloc(ptr, 0) may free it.
  if (moved || size == 0) {
    counter->bytes.fetch_sub(before, std::memory_order_relaxed);
    counter->bytes.fetch_add(usableSize(moved), std::memory_order_relaxed);
  }
  return moved;
}
const JSMallocFunctions kCountedMalloc = {countedCalloc, countedMalloc, countedFree, countedRealloc, usableSize};

// The engine's worker thread owns every value (invariant I5). The owner
// reference exists only in builds with thread checks.
struct QjsValue final : Value::Impl {
  QjsValue(JSContext* c, JSValue val, [[maybe_unused]] const ThreadOwner& o)
      : ctx(c), v(val)
#if GR_THREAD_CHECKS
      , owner(&o)
#endif
  {}
  ~QjsValue() override {
    checkOwner();
    JS_FreeValue(ctx, v);
  }
  void checkOwner() const {
#if GR_THREAD_CHECKS
    owner->check("a JavaScript value");
#endif
  }
  JSContext* ctx;
  JSValue v;
#if GR_THREAD_CHECKS
  const ThreadOwner* owner;
#endif
};

// Owns the std::function behind one host function. Freed by the class
// finalizer when the JavaScript function object is collected.
struct HostFunctionBox {
  HostFunction fn;
};

class QuickJsEngine final : public Engine {
public:
  QuickJsEngine() {
    rt_ = JS_NewRuntime2(&kCountedMalloc, &heap_);
    JS_SetMaxStackSize(rt_, kJsStackBytes);
    JS_SetMemoryLimit(rt_, kJsHeapBytes);
    ctx_ = JS_NewContext(rt_);
    JS_SetContextOpaque(ctx_, this);
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue global = JS_GetGlobalObject(ctx_);
    JSValue ctor = JS_GetPropertyStr(ctx_, global, "ArrayBuffer");
    JSValue prototype = JS_GetPropertyStr(ctx_, ctor, "prototype");
    for (const char* name : {"transfer", "transferToFixedLength", "transferToImmutable"}) {
      JSValue original = JS_GetPropertyStr(ctx_, prototype, name);
      if (JS_IsFunction(ctx_, original)) {
        JSValue guarded = JS_NewCFunctionData(ctx_,
          [](JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv, int, JSValueConst* data) -> JSValue {
            auto* engine = static_cast<QuickJsEngine*>(JS_GetContextOpaque(ctx));
            if (JS_IsObject(self) && engine->externalBuffers_.contains(JS_VALUE_GET_PTR(self)))
              return JS_ThrowTypeError(ctx, "Cannot transfer native WebAssembly memory");
            return JS_Call(ctx, data[0], self, argc, argv);
          }, 0, 0, 1, &original);
        JS_SetPropertyStr(ctx_, prototype, name, guarded);
      }
      JS_FreeValue(ctx_, original);
    }
    JS_FreeValue(ctx_, prototype);
    JS_FreeValue(ctx_, ctor);
    JS_DefinePropertyValueStr(
        ctx_, global, "__nodetoolUtf8ByteLength",
        JS_NewCFunction(ctx_, host::text_encoding::utf8ByteLength, "__nodetoolUtf8ByteLength", 1),
        kQuickJsWritableConfigurable);
    JS_FreeValue(ctx_, global);
    host::text_encoding::install(ctx_);
    JS_NewClassID(rt_, &boxClass_);
    JSClassDef def{};
    def.class_name = "HostFunctionBox";
    def.finalizer = [](JSRuntime* rt, JSValue obj) {
      auto* engine = static_cast<QuickJsEngine*>(JS_GetRuntimeOpaque(rt));
      // native-rules #2: naked delete in a QuickJS finalizer, no smart pointer
      delete static_cast<HostFunctionBox*>(JS_GetOpaque(obj, engine->boxClass_));
    };
    JS_NewClassID(rt_, &nativeClass_);
    JSClassDef native{};
    native.class_name = "NativeResource";
    native.finalizer = [](JSRuntime* rt, JSValue obj) {
      auto* engine = static_cast<QuickJsEngine*>(JS_GetRuntimeOpaque(rt));
      // native-rules #2: naked delete in a QuickJS finalizer, no smart pointer
      delete static_cast<std::shared_ptr<NativePayload>*>(JS_GetOpaque(obj, engine->nativeClass_));
    };
    JS_NewClass(rt_, nativeClass_, &native);
    JS_SetRuntimeOpaque(rt_, this);
    JS_NewClass(rt_, boxClass_, &def);
    JS_SetInterruptHandler(
        rt_,
        [](JSContext*, void* opaque) -> int {
          auto* engine = static_cast<QuickJsEngine*>(opaque);
          return engine->interrupt_ && engine->interrupt_() ? 1 : 0;
        },
        this);
  }

  ~QuickJsEngine() override {
    own();
    releaseRunResources();
    releaseContextResources();
    for (auto buffer : externalBufferRoots_) JS_FreeValue(ctx_, buffer);
    externalBufferRoots_.clear();
    JS_FreeValue(ctx_, lastException_);
    JS_FreeContext(ctx_);
    JS_FreeRuntime(rt_);
  }

  Value wrap(JSValue v) {
    own();
    return Value(std::make_shared<QjsValue>(ctx_, v, owner_));
  }
  static JSValue raw(const Value& v) {
    auto* value = static_cast<QjsValue*>(v.impl().get());
    value->checkOwner();
    return value->v;
  }

  // Converts a pending exception into a JsError carrying its message.
  [[noreturn]] void throwPending() {
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue exc = JS_GetException(ctx_);
    std::string message;
    if (JS_IsObject(exc)) {
      JSValue m = JS_GetPropertyStr(ctx_, exc, "message");
      if (JS_IsString(m)) message = cString(m);
      JS_FreeValue(ctx_, m);
    }
    if (message.empty()) message = cString(exc);
    // The engine keeps the latest surfaced exception, so a host function can
    // rethrow it as is (trampoline).
    JS_FreeValue(ctx_, lastException_);
    lastException_ = exc;
    throw JsError(message, ++lastExceptionId_);
  }

  // Throws an Error with the whole message and an optional name.
  JSValue throwHostError(std::string_view message, const std::string& name) {
    JSValue error = JS_NewError(ctx_);
    if (JS_IsException(error)) return error;
    JS_DefinePropertyValueStr(
        ctx_, error, "message",
        JS_NewStringLen(ctx_, message.data(), message.size()),
        kQuickJsWritableConfigurable);
    if (!name.empty()) {
      JS_DefinePropertyValueStr(ctx_, error, "name",
                                JS_NewStringLen(ctx_, name.data(), name.size()),
                                kQuickJsWritableConfigurable);
    }
    return JS_Throw(ctx_, error);
  }

  JSValue check(JSValue v) {
    if (JS_IsException(v)) throwPending();
    return v;
  }

  std::string cString(JSValue v) {
    size_t len = 0;
    // native-rules #6: raw C string freed by hand with JS_FreeCString
    const char* s = JS_ToCStringLen(ctx_, &len, v);
    if (!s) {
      JS_FreeValue(ctx_, JS_GetException(ctx_));
      return {};
    }
    std::string out(s, len);
    JS_FreeCString(ctx_, s);
    return out;
  }

  Value evaluateScript(std::string_view source,
                       const std::string& filename) override {
    own();
    std::string src(source);  // QuickJS requires a terminating NUL.
    return wrap(check(JS_Eval(ctx_, src.c_str(), src.size(), filename.c_str(),
                              JS_EVAL_TYPE_GLOBAL)));
  }

  std::vector<uint8_t> compileScript(std::string_view source,
                                     const std::string& filename) override {
    own();
    std::string src(source);
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue fn = check(JS_Eval(ctx_, src.c_str(), src.size(), filename.c_str(),
                               JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_COMPILE_ONLY));
    size_t size = 0;
    // native-rules #6: raw QuickJS buffer freed by hand with js_free
    uint8_t* buf = JS_WriteObject(ctx_, &size, fn, JS_WRITE_OBJ_BYTECODE | JS_WRITE_OBJ_STRIP_SOURCE);
    JS_FreeValue(ctx_, fn);
    if (!buf) throwPending();
    std::vector<uint8_t> out(buf, buf + size);
    js_free(ctx_, buf);
    return out;
  }

  Value evaluateModule(std::string_view source,
                       const std::string& filename) override {
    own();
    std::string src(source);
    return wrap(check(JS_Eval(ctx_, src.c_str(), src.size(), filename.c_str(),
                              kQuickJsModule)));
  }

  std::vector<uint8_t> compileModule(std::string_view source,
                                     const std::string& filename) override {
    own();
    std::string src(source);
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue m = check(JS_Eval(ctx_, src.c_str(), src.size(), filename.c_str(),
                              kQuickJsCompileModule));
    size_t size = 0;
    // native-rules #6: raw QuickJS buffer freed by hand with js_free
    uint8_t* buf = JS_WriteObject(ctx_, &size, m, JS_WRITE_OBJ_BYTECODE | JS_WRITE_OBJ_STRIP_SOURCE);
    JS_FreeValue(ctx_, m);
    if (!buf) throwPending();
    std::vector<uint8_t> out(buf, buf + size);
    js_free(ctx_, buf);
    return out;
  }

  Value evaluateBytecode(std::span<const uint8_t> bytecode) override {
    own();
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue fn = check(JS_ReadObject(ctx_, bytecode.data(), bytecode.size(),
                                     JS_READ_OBJ_BYTECODE));
    // Module bytecode links (it has no imports to resolve) and evaluates to
    // the promise of its evaluation.
    if (JS_IsModule(fn) && JS_ResolveModule(ctx_, fn) < 0) {
      JS_FreeValue(ctx_, fn);
      throwPending();
    }
    return wrap(check(JS_EvalFunction(ctx_, fn)));
  }

  Value global() override { own(); return wrap(JS_GetGlobalObject(ctx_)); }
  Value undefined() override { own(); return wrap(JS_UNDEFINED); }
  Value null() override { own(); return wrap(JS_NULL); }
  Value boolean(bool b) override { own(); return wrap(JS_NewBool(ctx_, b)); }
  Value number(double d) override { own(); return wrap(JS_NewFloat64(ctx_, d)); }
  Value string(std::string_view s) override {
    own();
    return wrap(check(JS_NewStringLen(ctx_, s.data(), s.size())));
  }
  Value object() override { own(); return wrap(check(JS_NewObject(ctx_))); }
  Value array(size_t length = 0) override {
    own();
    JSValue arr = check(JS_NewArray(ctx_));
    if (length > 0 && JS_SetPropertyStr(ctx_, arr, "length", JS_NewInt64(ctx_, int64_t(length))) < 0) {
      JS_FreeValue(ctx_, arr);
      throwPending();
    }
    return wrap(arr);
  }

  Value nativeObject(std::shared_ptr<NativePayload> payload) override {
    own();
    auto value = check(JS_NewObjectClass(ctx_, nativeClass_));
    // native-rules #2: naked new, ownership handed to a JS object finalizer
    JS_SetOpaque(value, new std::shared_ptr<NativePayload>(std::move(payload)));
    return wrap(value);
  }
  std::shared_ptr<NativePayload> nativePayload(const Value& value) override {
    own();
    auto* qvalue = dynamic_cast<QjsValue*>(value.impl().get());
    if (!qvalue || qvalue->ctx != ctx_) return nullptr;
    auto* payload = static_cast<std::shared_ptr<NativePayload>*>(JS_GetOpaque(raw(value), nativeClass_));
    return payload ? *payload : nullptr;
  }

  static JSValue trampoline(JSContext* ctx, JSValueConst, int argc,
                            JSValueConst* argv, int, JSValueConst* data) {
    auto* engine = static_cast<QuickJsEngine*>(JS_GetContextOpaque(ctx));
    auto* box =
        static_cast<HostFunctionBox*>(JS_GetOpaque(data[0], engine->boxClass_));
    std::vector<Value> args;
    args.reserve(argc);
    for (int i = 0; i < argc; ++i) {
      args.push_back(engine->wrap(JS_DupValue(ctx, argv[i])));
    }
    const uint64_t exceptionsBefore = engine->lastExceptionId_;
    // An interrupt raised by a nested call stays uncatchable, whatever error
    // the host function turned it into.
    auto interruptedInCall = [&] {
      return engine->lastExceptionId_ != exceptionsBefore && JS_IsUncatchableError(engine->lastException_);
    };
    try {
      Value result = box->fn(*engine, args);
      return result.empty() ? JS_UNDEFINED : JS_DupValue(ctx, raw(result));
    } catch (const JsError& e) {
      if ((e.exceptionId() != 0 && e.exceptionId() == engine->lastExceptionId_) || interruptedInCall()) {
        return JS_Throw(ctx, JS_DupValue(ctx, engine->lastException_));
      }
      return engine->throwHostError(e.what(), e.name());
    } catch (const std::exception& e) {
      if (interruptedInCall()) return JS_Throw(ctx, JS_DupValue(ctx, engine->lastException_));
      // JS_ThrowInternalError is not catchable from script in QuickJS-ng.
      return engine->throwHostError(e.what(), {});
    }
  }

  Value function(const std::string& name, unsigned arity,
                 HostFunction fn) override {
    own();
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue box = check(JS_NewObjectClass(ctx_, boxClass_));
    // native-rules #2: naked new, ownership handed to a JS object finalizer
    JS_SetOpaque(box, new HostFunctionBox{std::move(fn)});
    JSValue f = JS_NewCFunctionData(ctx_, &trampoline, int(arity), 0, 1, &box);
    JS_FreeValue(ctx_, box);
    check(f);
    JS_DefinePropertyValueStr(ctx_, f, "name", JS_NewString(ctx_, name.c_str()),
                              kQuickJsConfigurable);
    return wrap(f);
  }

  Value externalArrayBuffer(uint8_t* data, size_t size, std::shared_ptr<NativePayload> owner) override {
    own();
    if (externalBufferRoots_.size() >= 4096) throw JsError("Native buffer view limit exceeded");
    JSValue value = JS_UNDEFINED;
    if (!data || size == 0) {
      // QuickJS discards the custom realloc/free callback for null/empty buffers.
      // No native pointer is exposed, so let `owner` release normally.
      static constexpr uint8_t kEmpty = 0;
      value = check(JS_NewArrayBufferCopy(ctx_, &kEmpty, 0));
    } else {
      auto retained = std::make_unique<std::shared_ptr<NativePayload>>(std::move(owner));
      value = JS_NewArrayBuffer(ctx_, data, size, 0,
        [](JSRuntime*, void* opaque, void*, size_t newSize) -> void* {
          if (newSize == 0) {
            std::unique_ptr<std::shared_ptr<NativePayload>> owned(
                static_cast<std::shared_ptr<NativePayload>*>(opaque));
          }
          return nullptr;
        },
        retained.get(), false);
      check(value);
      retained.release();
    }
    externalBuffers_.insert(JS_VALUE_GET_PTR(value));
    externalBufferRoots_.push_back(JS_DupValue(ctx_, value));
    return wrap(value);
  }
  void detachArrayBuffer(const Value& buffer) override {
    own();
    JS_DetachArrayBuffer(ctx_, raw(buffer));
    // A detached buffer needs no root: drop it so the cap counts live buffers.
    void* ptr = JS_VALUE_GET_PTR(raw(buffer));
    if (externalBuffers_.erase(ptr) == 0) return;
    for (auto it = externalBufferRoots_.begin(); it != externalBufferRoots_.end(); ++it) {
      if (JS_VALUE_GET_PTR(*it) == ptr) {
        JSValue root = *it;
        externalBufferRoots_.erase(it);
        JS_FreeValue(ctx_, root);
        break;
      }
    }
  }
  Value adoptBytes(std::unique_ptr<AdoptedBytes> bytes) override {
    own();
    uint8_t* rawData = bytes ? bytes->data() : nullptr;
    const size_t rawSize = bytes ? bytes->size() : 0;
    JSValue buffer = JS_UNDEFINED;
    if (!rawData || rawSize == 0) {
      // QuickJS discards the custom realloc/free callback when buf == nullptr
      // (or empty), so create an empty buffer and let `bytes` destruct normally.
      static constexpr uint8_t kEmpty = 0;
      buffer = check(JS_NewArrayBufferCopy(ctx_, &kEmpty, 0));
    } else {
      // On failure the buffer was never made, and `bytes` still owns the data.
      buffer = check(JS_NewArrayBuffer(ctx_, rawData, rawSize, 0, &adoptedRealloc, bytes.get(), false));
      // The buffer owns it from here on: adoptedRealloc destroys it when the
      // buffer is finalized or detached, also if the array below fails.
      (void)bytes.release();
      adoptedData_.insert(rawData);
    }
    JSValueConst argv[] = {buffer};
    JSValue array = JS_NewTypedArray(ctx_, 1, argv, JS_TYPED_ARRAY_UINT8);
    JS_FreeValue(ctx_, buffer);
    return wrap(check(array));
  }
  Value bytes(const uint8_t* data, size_t size) override {
    own();
    return wrap(check(JS_NewUint8ArrayCopy(ctx_, data, size)));
  }
  bool isBytes(const Value& v) override {
    own();
    return JS_IsArrayBuffer(raw(v)) || JS_GetTypedArrayType(raw(v)) >= 0;
  }
  size_t byteLength(const Value& v) override {
    own();
    size_t size=0;
    if(JS_IsArrayBuffer(raw(v))) { JS_GetArrayBuffer(ctx_,&size,raw(v)); return size; }
    size_t offset=0, perElement=0;
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    auto buffer=check(JS_GetTypedArrayBuffer(ctx_,raw(v),&offset,&size,&perElement));
    JS_FreeValue(ctx_,buffer);
    return size;
  }
  bool isDetached(const Value& v) override {
    own();
    // Both calls throw on a detached or out-of-bounds buffer and report it
    // by their return value. The exception is dropped here.
    auto failed = [this] {
      JS_FreeValue(ctx_, JS_GetException(ctx_));
      return true;
    };
    if (JS_IsArrayBuffer(raw(v))) {
      size_t size = 0;
      return !JS_GetArrayBuffer(ctx_, &size, raw(v)) && JS_HasException(ctx_) ? failed() : false;
    }
    if (JS_GetTypedArrayType(raw(v)) < 0) return false;
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue buffer = JS_GetTypedArrayBuffer(ctx_, raw(v), nullptr, nullptr, nullptr);
    if (JS_IsException(buffer)) return failed();
    JS_FreeValue(ctx_, buffer);
    return false;
  }
  std::vector<uint8_t> toBytes(const Value& v) override {
    const auto view = viewBytes(v);
    return std::vector<uint8_t>(view.begin(), view.end());
  }
  std::span<const uint8_t> viewBytes(const Value& v) override {
    own();
    size_t size = 0;
    if (JS_IsArrayBuffer(raw(v))) {
      uint8_t* data = JS_GetArrayBuffer(ctx_, &size, raw(v));
      if (!data && size > 0) throwPending();
      return data ? std::span<const uint8_t>(data, size) : std::span<const uint8_t>();
    }
    size_t offset = 0, perElement = 0;
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue buffer = check(
        JS_GetTypedArrayBuffer(ctx_, raw(v), &offset, &size, &perElement));
    size_t total = 0;
    uint8_t* data = JS_GetArrayBuffer(ctx_, &total, buffer);
    // The view keeps the buffer alive, so its data outlives this reference.
    JS_FreeValue(ctx_, buffer);
    // A detached buffer reports no data; its view is empty.
    if (!data || offset + size > total) return {};
    return {data + offset, size};
  }

  bool isUndefined(const Value& v) override { own(); return JS_IsUndefined(raw(v)); }
  bool isNull(const Value& v) override { own(); return JS_IsNull(raw(v)); }
  bool isBoolean(const Value& v) override { own(); return JS_IsBool(raw(v)); }
  bool isString(const Value& v) override { own(); return JS_IsString(raw(v)); }
  bool isNumber(const Value& v) override { own(); return JS_IsNumber(raw(v)); }
  bool isObject(const Value& v) override { own(); return JS_IsObject(raw(v)); }
  bool isArray(const Value& v) override { own(); return JS_IsArray(raw(v)); }
  bool isUint8OrBuffer(const Value& v) override {
    own();
    return JS_IsArrayBuffer(raw(v)) || JS_GetTypedArrayType(raw(v)) == JS_TYPED_ARRAY_UINT8;
  }
  bool isFunction(const Value& v) override {
    own();
    return JS_IsFunction(ctx_, raw(v));
  }
  const void* objectIdentity(const Value& v) override {
    own();
    return JS_IsObject(raw(v)) ? JS_VALUE_GET_PTR(raw(v)) : nullptr;
  }

  std::string toString(const Value& v) override {
    own();
    if (JS_IsString(raw(v))) return cString(raw(v));
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue s = check(JS_ToString(ctx_, raw(v)));
    std::string out = cString(s);
    JS_FreeValue(ctx_, s);
    return out;
  }
  double toNumber(const Value& v) override {
    own();
    double d = 0;
    if (JS_ToFloat64(ctx_, &d, raw(v)) < 0) throwPending();
    return d;
  }
  bool toBoolean(const Value& v) override {
    own();
    int r = JS_ToBool(ctx_, raw(v));
    if (r < 0) throwPending();
    return r != 0;
  }

  Value get(const Value& object, const std::string& name) override {
    own();
    return wrap(check(JS_GetPropertyStr(ctx_, raw(object), name.c_str())));
  }
  bool hasOwn(const Value& object, const std::string& name) override {
    own();
    if (!JS_IsObject(raw(object))) return false;
    JSAtom atom = JS_NewAtomLen(ctx_, name.data(), name.size());
    if (atom == JS_ATOM_NULL) throwPending();
    int r = JS_GetOwnProperty(ctx_, nullptr, raw(object), atom);
    JS_FreeAtom(ctx_, atom);
    if (r < 0) throwPending();
    return r != 0;
  }
  void set(const Value& object, const std::string& name,
           const Value& value) override {
    own();
    if (JS_SetPropertyStr(ctx_, raw(object), name.c_str(),
                          JS_DupValue(ctx_, raw(value))) < 0) {
      throwPending();
    }
  }
  void define(const Value& object, const std::string& name,
              const Value& value) override {
    own();
    if (JS_DefinePropertyValueStr(ctx_, raw(object), name.c_str(),
                                  JS_DupValue(ctx_, raw(value)),
                                  kQuickJsEnumerableWritableConfigurable) < 0) {
      throwPending();
    }
  }
  std::vector<std::string> ownKeys(const Value& object) override {
    own();
    if (!JS_IsObject(raw(object))) return {};
    JSPropertyEnum* props = nullptr;
    uint32_t count = 0;
    if (JS_GetOwnPropertyNames(ctx_, &props, &count, raw(object),
                               kQuickJsEnumerableStrings) < 0) {
      throwPending();
    }
    struct Guard {
      Guard(JSContext *context, JSPropertyEnum *properties, uint32_t length)
          : ctx(context), props(properties), count(length) {}
      Guard(const Guard &) = delete;
      Guard &operator=(const Guard &) = delete;
      JSContext* ctx;
      JSPropertyEnum* props;
      uint32_t count;
      ~Guard() { JS_FreePropertyEnum(ctx, props, count); }
    } guard{ctx_, props, count};
    std::vector<std::string> keys;
    keys.reserve(count);
    for (uint32_t i = 0; i < count; ++i) {
      // native-rules #6: raw C string freed by hand with JS_FreeCString
      const char* s = JS_AtomToCString(ctx_, props[i].atom);
      if (!s) throwPending();
      keys.emplace_back(s);
      JS_FreeCString(ctx_, s);
    }
    return keys;
  }
  size_t arrayLength(const Value& array) override {
    own();
    int64_t len = 0;
    if (JS_GetLength(ctx_, raw(array), &len) < 0) throwPending();
    return len > 0 ? size_t(len) : 0;
  }
  Value getIndex(const Value& array, size_t index) override {
    own();
    return wrap(check(JS_GetPropertyUint32(ctx_, raw(array), uint32_t(index))));
  }
  void setIndex(const Value& array, size_t index, const Value& value) override {
    own();
    if (JS_DefinePropertyValueUint32(
            ctx_, raw(array), uint32_t(index), JS_DupValue(ctx_, raw(value)),
            kQuickJsEnumerableWritableConfigurable) < 0) {
      throwPending();
    }
  }
  Value call(const Value& fn, const Value& thisValue,
             const std::vector<Value>& args) override {
    own();
    std::vector<JSValue> argv;
    argv.reserve(args.size());
    for (const auto& a : args) argv.push_back(raw(a));
    return wrap(check(JS_Call(ctx_, raw(fn), raw(thisValue), int(argv.size()),
                              argv.data())));
  }

  PromiseCapability newPromise() override {
    own();
    // native-rules #6: raw JSValue freed by hand with JS_FreeValue, not an RAII handle
    JSValue funcs[2] = {JS_UNDEFINED, JS_UNDEFINED};
    JSValue p = JS_NewPromiseCapability(ctx_, funcs);
    if (JS_IsException(p)) {
      JS_FreeValue(ctx_, funcs[0]);
      JS_FreeValue(ctx_, funcs[1]);
      throwPending();
    }
    return {wrap(p), wrap(funcs[0]), wrap(funcs[1])};
  }

  bool isPromise(const Value& v) override { own(); return JS_IsPromise(raw(v)); }

  bool hasPendingJobs() override {
    own();
    return JS_IsJobPending(rt_);
  }

  // JS_ExecutePendingJob runs one job per call, so the limit is exact.
  size_t drainJobs(size_t limit) override {
    own();
    size_t ran = 0;
    while (ran < limit) {
      JSContext* jobCtx = nullptr;
      int r = JS_ExecutePendingJob(rt_, &jobCtx);
      if (r == 0) break;
      ++ran;
      if (r < 0) {
        // A job threw outside any promise chain the kernel awaits.
        try {
          throwPending();
        } catch (const JsError& e) {
          std::fprintf(stderr, "[guest] uncaught job error: %s\n", e.what());
        }
      }
    }
    return ran;
  }

  void collectGarbage() override {
    own();
    JS_RunGC(rt_);
  }

  size_t heapBytes() const override { return heap_.bytes.load(std::memory_order_relaxed); }

  void setMemoryLimit(size_t bytes) override {
    own();
    JS_SetMemoryLimit(rt_, bytes);
  }

  void setInterruptHandler(std::function<bool()> handler) override {
    own();
    interrupt_ = std::move(handler);
  }

  JSContext* rawContext() {
    own();
    return ctx_;
  }
  JSValueConst rawValue(const Value& v) {
    own();
    return raw(v);
  }
  Value wrapOwned(JSValue v) {
    return wrap(v);
  }
  std::unique_ptr<AdoptedBytes> takeAdoptedBytes(JSValueConst v) {
    own();
    JSValue buf = JS_UNDEFINED;
    bool freeBuf = false;
    if (JS_IsArrayBuffer(v)) {
      buf = v;
    } else if (JS_GetTypedArrayType(v) == JS_TYPED_ARRAY_UINT8) {
      size_t offset = 0, byteLength = 0, bpe = 0;
      buf = JS_GetTypedArrayBuffer(ctx_, v, &offset, &byteLength, &bpe);
      if (JS_IsException(buf)) {
        JS_FreeValue(ctx_, JS_GetException(ctx_));
        return nullptr;
      }
      freeBuf = true;
      size_t total = 0;
      uint8_t* ptr = JS_GetArrayBuffer(ctx_, &total, buf);
      if (!ptr || offset != 0 || byteLength != total || total == 0) {
        if (JS_HasException(ctx_)) JS_FreeValue(ctx_, JS_GetException(ctx_));
        JS_FreeValue(ctx_, buf);
        return nullptr;
      }
    } else {
      return nullptr;
    }
    struct BufGuard {
      BufGuard(JSContext *context, JSValue value, bool owns)
          : ctx(context), val(value), owned(owns) {}
      BufGuard(const BufGuard &) = delete;
      BufGuard &operator=(const BufGuard &) = delete;
      JSContext* ctx;
      JSValue val;
      bool owned;
      ~BufGuard() { if (owned) JS_FreeValue(ctx, val); }
    } guard{ctx_, buf, freeBuf};

    if (JS_IsImmutableArrayBuffer(buf) != 0) return nullptr;
    size_t total = 0;
    uint8_t* data = JS_GetArrayBuffer(ctx_, &total, buf);
    if (!data || total == 0) {
      if (JS_HasException(ctx_)) JS_FreeValue(ctx_, JS_GetException(ctx_));
      return nullptr;
    }
    if (!adoptedData_.contains(data)) return nullptr;

    std::unique_ptr<AdoptedBytes> stolen;
    pendingTake_ = &stolen;
    JS_DetachArrayBuffer(ctx_, buf);
    pendingTake_ = nullptr;
    return stolen;
  }

private:
  // The realloc callback of adopted buffers. A size of 0 means the buffer
  // was finalized or detached: the bytes go with it. Another size is a
  // transfer to that length.
  static void* adoptedRealloc(JSRuntime* rt, void* opaque, void* ptr, size_t newSize) {
    auto* bytes = static_cast<AdoptedBytes*>(opaque);
    auto* engine = static_cast<QuickJsEngine*>(JS_GetRuntimeOpaque(rt));
    if (newSize == 0) {
      if (engine && ptr) engine->adoptedData_.erase(ptr);
      // Takes back the ownership adoptBytes handed to the buffer.
      std::unique_ptr<AdoptedBytes> owned(bytes);
      if (engine && engine->pendingTake_) {
        *engine->pendingTake_ = std::move(owned);
      }
      return nullptr;
    }
    uint8_t* next = bytes->resize(newSize);
    if (next && engine) {
      if (ptr) engine->adoptedData_.erase(ptr);
      engine->adoptedData_.insert(next);
    }
    return next;
  }
  // Every override checks first, before any QuickJS call, so a foreign
  // thread aborts before it can run guest code or touch the runtime.
  void own() const { owner_.check("js::Engine"); }
  [[no_unique_address]] ThreadOwner owner_;
  std::unordered_set<void*> externalBuffers_;
  std::unordered_set<const void*> adoptedData_;
  std::unique_ptr<AdoptedBytes>* pendingTake_ = nullptr;
  // native-rules #6: vector of raw JSValue, each freed by hand in the destructor
  std::vector<JSValue> externalBufferRoots_;
  std::function<bool()> interrupt_;
  // native-rules #6: raw JSRuntime freed by hand in the destructor, no custom deleter
  // Outlives rt_: members are destroyed after the destructor frees the runtime.
  HeapCounter heap_;
  JSRuntime* rt_ = nullptr;
  // The latest exception throwPending() surfaced, owned here.
  JSValue lastException_ = JS_UNDEFINED;
  uint64_t lastExceptionId_ = 0;
  // native-rules #6: raw JSContext freed by hand in the destructor, no custom deleter
  JSContext* ctx_ = nullptr;
  JSClassID boxClass_ = 0;
  JSClassID nativeClass_ = 0;
};

}  // namespace

std::unique_ptr<Engine> createQuickJsEngine() {
  return std::make_unique<QuickJsEngine>();
}

JSContext* quickJsContext(Engine& engine) {
  auto* qjs = dynamic_cast<QuickJsEngine*>(&engine);
  return qjs ? qjs->rawContext() : nullptr;
}

JSValueConst quickJsRawValue(Engine& engine, const Value& value) {
  auto* qjs = static_cast<QuickJsEngine*>(&engine);
  return qjs->rawValue(value);
}

Value quickJsWrapValue(Engine& engine, JSValue value) {
  auto* qjs = static_cast<QuickJsEngine*>(&engine);
  return qjs->wrapOwned(value);
}

std::unique_ptr<AdoptedBytes> quickJsTakeAdoptedBytes(Engine& engine, JSValueConst value) {
  auto* qjs = dynamic_cast<QuickJsEngine*>(&engine);
  return qjs ? qjs->takeAdoptedBytes(value) : nullptr;
}

void then(Engine& engine, const Value& promise,
          std::function<void(Engine&, const Value&)> onFulfilled,
          std::function<void(Engine&, const Value&)> onRejected) {
  Value thenFn = engine.get(promise, "then");
  Value ok = engine.function(
      "onFulfilled", 1,
      [f = std::move(onFulfilled)](Engine& e, const std::vector<Value>& args) {
        f(e, args.empty() ? e.undefined() : args[0]);
        return e.undefined();
      });
  Value err = engine.function(
      "onRejected", 1,
      [f = std::move(onRejected)](Engine& e, const std::vector<Value>& args) {
        f(e, args.empty() ? e.undefined() : args[0]);
        return e.undefined();
      });
  engine.call(thenFn, promise, {ok, err});
}

}  // namespace gr::js
