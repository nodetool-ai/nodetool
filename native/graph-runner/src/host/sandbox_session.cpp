// Cooperative nested QuickJS sessions. Each bridge call suspends on a promise;
// the workflow guest services it asynchronously before resuming this runtime.
// Values (including Uint8Array / ArrayBuffer binary payloads) cross directly
// between the outer js::Engine and the inner QuickJS context via SandboxValue,
// avoiding JSON.stringify / JSON.parse / base64 round-trips on the hot path.
#include "host/sandbox_session.h"
#include "host/sandbox_builtins.h"
#include "host/sandbox_structured_clone.h"
#include "host/sandbox_text_encoding.h"
#include "host/sandbox_url.h"
#include "js/quickjs_interop.h"
#include <quickjs.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <array>
#include <chrono>
#include <climits>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <variant>
#include <vector>
#if !defined(_WIN32)
#include <pthread.h>
#endif

namespace gr::host {
namespace {
using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;

constexpr size_t kMaxJsonDepth = 256;
constexpr size_t kMaxInitialContainerItems = 1024;
constexpr size_t kMaxBridgeBytes = size_t{10} * 1024 * 1024;
constexpr size_t kMaxGlobalsBytes = size_t{32} * 1024 * 1024;
constexpr std::string_view kBytesMarker = "__nodetool_sandbox_bytes__";

// RAII owner for an inner QuickJS JSValue.
class ScopedValue {
public:
  ScopedValue() = default;
  ScopedValue(JSContext* ctx, JSValue v) noexcept : ctx_(ctx), v_(v) {}
  ~ScopedValue() { reset(); }
  ScopedValue(const ScopedValue&) = delete;
  ScopedValue& operator=(const ScopedValue&) = delete;
  ScopedValue(ScopedValue&& other) noexcept : ctx_(other.ctx_), v_(other.v_) {
    other.ctx_ = nullptr;
    other.v_ = JS_UNDEFINED;
  }
  ScopedValue& operator=(ScopedValue&& other) noexcept {
    if (this != &other) {
      reset();
      ctx_ = other.ctx_;
      v_ = other.v_;
      other.ctx_ = nullptr;
      other.v_ = JS_UNDEFINED;
    }
    return *this;
  }
  void reset() noexcept {
    if (ctx_) {
      JS_FreeValue(ctx_, v_);
      ctx_ = nullptr;
      v_ = JS_UNDEFINED;
    }
  }
  JSValue get() const noexcept { return v_; }
  JSValue release() noexcept {
    JSValue out = v_;
    ctx_ = nullptr;
    v_ = JS_UNDEFINED;
    return out;
  }
private:
  JSContext* ctx_ = nullptr;
  JSValue v_ = JS_UNDEFINED;
};

// Zero-copy transfer of a C++ byte vector into an outer js::Engine Uint8Array.
class VectorAdoptedBytes final : public js::AdoptedBytes {
public:
  explicit VectorAdoptedBytes(std::vector<uint8_t> data) : data_(std::move(data)) {}
  uint8_t* data() override { return data_.data(); }
  size_t size() const override { return data_.size(); }
  uint8_t* resize(size_t newSize) noexcept override {
    try {
      data_.resize(newSize);
      return data_.data();
    } catch (...) {
      return nullptr;
    }
  }
private:
  std::vector<uint8_t> data_;
};

std::string text(JSContext* ctx, JSValueConst value) {
  // native-rules #6: raw C string freed by hand with JS_FreeCString
  const char* raw = JS_ToCString(ctx, value);
  if (!raw) throw std::runtime_error("Sandbox value cannot be serialized");
  std::string out(raw);
  JS_FreeCString(ctx, raw);
  return out;
}

std::string pendingException(JSContext* ctx) {
  ScopedValue ex(ctx, JS_GetException(ctx));
  return text(ctx, ex.get());
}

// The bytes of the current thread's stack below this frame, minus headroom
// for the C++ frames that the nested runtime's host calls add. Zero when the
// platform cannot tell.
size_t remainingStack() {
  constexpr size_t headroom = size_t{1024} * 1024;
  char here = 0;
  const auto sp = reinterpret_cast<uintptr_t>(&here);
  uintptr_t low = 0;
#if defined(__APPLE__)
  const auto self = pthread_self();
  low = reinterpret_cast<uintptr_t>(pthread_get_stackaddr_np(self)) - pthread_get_stacksize_np(self);
#elif defined(__linux__)
  pthread_attr_t attr;
  if (pthread_getattr_np(pthread_self(), &attr) != 0) return 0;
  void* addr = nullptr;
  size_t size = 0;
  pthread_attr_getstack(&attr, &addr, &size);
  pthread_attr_destroy(&attr);
  low = reinterpret_cast<uintptr_t>(addr);
#endif
  if (!low || sp <= low + headroom) return 0;
  return sp - low - headroom;
}

size_t clampLimit(double n, size_t lo, size_t hi) {
  if (!std::isfinite(n)) throw std::runtime_error("Sandbox limit must be finite");
  return size_t(std::clamp(n, double(lo), double(hi)));
}

size_t boundedJson(const Json& value, const char* key, size_t fallback, size_t lo, size_t hi) {
  if (!value.contains(key)) return fallback;
  return clampLimit(value.at(key).get<double>(), lo, hi);
}

size_t boundedEngine(js::Engine& en, const js::Value& obj, const char* key,
                     size_t fallback, size_t lo, size_t hi) {
  if (!en.isObject(obj) || !en.hasOwn(obj, key)) return fallback;
  auto v = en.get(obj, key);
  if (en.isUndefined(v) || en.isNull(v)) return fallback;
  return clampLimit(en.toNumber(v), lo, hi);
}

// Fast C++ base64 codec used only for legacy JSON API calls and canonical.sandbox
// `toGuestBytes` markers so the inner QuickJS context never runs JS base64 loops.
std::string encodeBase64(std::span<const uint8_t> bytes) {
  static constexpr char kTable[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.resize(((bytes.size() + 2) / 3) * 4);
  char* dst = out.data();
  size_t i = 0;
  for (; i + 2 < bytes.size(); i += 3) {
    const uint32_t v = (uint32_t(bytes[i]) << 16u) |
                       (uint32_t(bytes[i + 1]) << 8u) | uint32_t(bytes[i + 2]);
    *dst++ = kTable[(v >> 18u) & 63u];
    *dst++ = kTable[(v >> 12u) & 63u];
    *dst++ = kTable[(v >> 6u) & 63u];
    *dst++ = kTable[v & 63u];
  }
  if (i < bytes.size()) {
    const uint32_t v =
        (uint32_t(bytes[i]) << 16u) |
        (i + 1 < bytes.size() ? (uint32_t(bytes[i + 1]) << 8u) : 0);
    *dst++ = kTable[(v >> 18u) & 63u];
    *dst++ = kTable[(v >> 12u) & 63u];
    *dst++ = (i + 1 < bytes.size()) ? kTable[(v >> 6u) & 63u] : '=';
    *dst++ = '=';
  }
  return out;
}

std::vector<uint8_t> decodeBase64(std::string_view input) {
  static constexpr auto kDecode = [] {
    std::array<int8_t, 256> t{};
    t.fill(-1);
    for (int i = 0; i < 26; ++i) {
      t[size_t('A') + size_t(i)] = int8_t(i);
      t[size_t('a') + size_t(i)] = int8_t(i + 26);
    }
    for (int i = 0; i < 10; ++i)
      t[size_t('0') + size_t(i)] = int8_t(i + 52);
    t[size_t('+')] = 62;
    t[size_t('/')] = 63;
    t[size_t('-')] = 62;
    t[size_t('_')] = 63;
    return t;
  }();
  std::vector<uint8_t> out;
  out.reserve((input.size() / 4) * 3);
  uint32_t acc = 0;
  int bits = 0;
  for (const unsigned char ch : input) {
    if (ch == '=' || ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t') continue;
    const int8_t v = kDecode[ch];
    if (v < 0) throw std::runtime_error("Invalid base64 byte payload");
    acc = (acc << 6u) | uint32_t(v);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(uint8_t((acc >> static_cast<unsigned>(bits)) & 0xffu));
    }
  }
  return out;
}

// Structured value transported directly between outer js::Engine and inner JSContext.
struct SandboxValue {
  struct Bytes {
    std::vector<uint8_t> data;
  };
  struct Array {
    std::vector<SandboxValue> items;
  };
  struct Object {
    std::vector<std::pair<std::string, SandboxValue>> props;
  };
  using Storage = std::variant<
      std::monostate,
      std::nullptr_t,
      bool,
      double,
      std::string,
      Bytes,
      Array,
      Object>;

  Storage storage;

  SandboxValue() = default;
  SandboxValue(std::nullptr_t) : storage(nullptr) {}
  explicit SandboxValue(bool b) : storage(b) {}
  explicit SandboxValue(double d) : storage(d) {}
  explicit SandboxValue(std::string s) : storage(std::move(s)) {}
  explicit SandboxValue(Bytes b) : storage(std::move(b)) {}
  explicit SandboxValue(Array a) : storage(std::move(a)) {}
  explicit SandboxValue(Object o) : storage(std::move(o)) {}

  bool isUndefined() const noexcept { return std::holds_alternative<std::monostate>(storage); }
  bool isString() const noexcept { return std::holds_alternative<std::string>(storage); }
  bool isArray() const noexcept { return std::holds_alternative<Array>(storage); }
  bool isObject() const noexcept { return std::holds_alternative<Object>(storage); }
};

size_t estimatedSize(const SandboxValue& v) {
  return std::visit([](const auto& x) -> size_t {
    using T = std::decay_t<decltype(x)>;
    if constexpr (std::is_same_v<T, std::monostate> || std::is_same_v<T, std::nullptr_t> ||
                  std::is_same_v<T, bool>) {
      return 4;
    } else if constexpr (std::is_same_v<T, double>) {
      return 8;
    } else if constexpr (std::is_same_v<T, std::string>) {
      return x.size() + 2;
    } else if constexpr (std::is_same_v<T, SandboxValue::Bytes>) {
      return x.data.size();
    } else if constexpr (std::is_same_v<T, SandboxValue::Array>) {
      size_t total = 2;
      for (const auto& item : x.items) total += estimatedSize(item) + 1;
      return total;
    } else {
      size_t total = 2;
      for (const auto& [k, val] : x.props) total += k.size() + estimatedSize(val) + 4;
      return total;
    }
  }, v.storage);
}

// Legacy JSON depth guard (only needed for JSON-string API overloads).
bool withinJsonDepth(std::string_view encoded, size_t limit = kMaxJsonDepth) {
  size_t depth = 0;
  bool inString = false, escaped = false;
  for (const char c : encoded) {
    if (inString) {
      if (escaped) escaped = false;
      else if (c == '\\') escaped = true;
      else if (c == '"') inString = false;
    } else if (c == '"') {
      inString = true;
    } else if (c == '[' || c == '{') {
      if (++depth > limit) return false;
    } else if ((c == ']' || c == '}') && depth > 0) {
      --depth;
    }
  }
  return true;
}

Json parseBounded(const std::string& encoded, const char* what, size_t limit = kMaxJsonDepth) {
  if (!withinJsonDepth(encoded, limit))
    throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
  return Json::parse(encoded);
}

// Convert nlohmann::json -> SandboxValue, eagerly decoding base64 byte markers in C++.
SandboxValue fromJson(const Json& j, size_t depth, size_t maxDepth, size_t& budget, const char* what) {
  auto charge = [&](size_t n) {
    if (n > budget) throw std::runtime_error(std::string(what) + " size limit exceeded");
    budget -= n;
  };
  if (j.is_null()) { charge(4); return SandboxValue(nullptr); }
  if (j.is_boolean()) { charge(4); return SandboxValue(j.get<bool>()); }
  if (j.is_number()) {
    charge(8);
    const double d = j.get<double>();
    return std::isfinite(d) ? SandboxValue(d) : SandboxValue(nullptr);
  }
  if (j.is_string()) {
    const auto& s = j.get_ref<const std::string&>();
    charge(s.size() + 2);
    return SandboxValue(s);
  }
  if (j.is_array()) {
    if (depth + 1 > maxDepth)
      throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
    charge(2);
    SandboxValue::Array arr;
    arr.items.reserve(std::min({j.size(), budget, kMaxInitialContainerItems}));
    for (const auto& elem : j) {
      charge(1); // Match estimatedSize(), including empty binary elements.
      arr.items.push_back(fromJson(elem, depth + 1, maxDepth, budget, what));
    }
    return SandboxValue(std::move(arr));
  }
  if (j.is_object()) {
    if (j.size() == 1 && j.contains(kBytesMarker) && j.at(kBytesMarker).is_string()) {
      auto bytes = decodeBase64(j.at(kBytesMarker).get_ref<const std::string&>());
      charge(bytes.size());
      return SandboxValue(SandboxValue::Bytes{std::move(bytes)});
    }
    if (depth + 1 > maxDepth)
      throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
    charge(2);
    SandboxValue::Object obj;
    obj.props.reserve(
        std::min({j.size(), budget / 4, kMaxInitialContainerItems}));
    for (auto it = j.begin(); it != j.end(); ++it) {
      charge(it.key().size() + 4);
      obj.props.emplace_back(it.key(), fromJson(it.value(), depth + 1, maxDepth, budget, what));
    }
    return SandboxValue(std::move(obj));
  }
  return SandboxValue(nullptr);
}

// Convert SandboxValue -> nlohmann::json (only used by legacy JSON-string step() API).
Json toJson(const SandboxValue& v) {
  return std::visit([](const auto& x) -> Json {
    using T = std::decay_t<decltype(x)>;
    if constexpr (std::is_same_v<T, std::monostate> || std::is_same_v<T, std::nullptr_t>) {
      return Json(nullptr);
    } else if constexpr (std::is_same_v<T, double>) {
      return std::isfinite(x) ? Json(x) : Json(nullptr);
    } else if constexpr (std::is_same_v<T, bool> ||
                         std::is_same_v<T, std::string>) {
      return Json(x);
    } else if constexpr (std::is_same_v<T, SandboxValue::Bytes>) {
      return Json{{std::string(kBytesMarker), encodeBase64(x.data)}};
    } else if constexpr (std::is_same_v<T, SandboxValue::Array>) {
      Json arr = Json::array();
      for (const auto& item : x.items) arr.push_back(toJson(item));
      return arr;
    } else {
      Json obj = Json::object();
      for (const auto& [k, val] : x.props) obj[k] = toJson(val);
      return obj;
    }
  }, v.storage);
}

// Direct outer js::Engine -> SandboxValue (zero JSON, zero base64 for Uint8Array/ArrayBuffer).
SandboxValue fromEngineImpl(js::Engine& en, const js::Value& v, size_t depth,
                            size_t maxDepth, size_t& budget, const char* what,
                            std::vector<const void*>& ancestors) {
  auto charge = [&](size_t n) {
    if (n > budget) throw std::runtime_error(std::string(what) + " size limit exceeded");
    budget -= n;
  };
  if (en.isUndefined(v) || en.isFunction(v)) return SandboxValue{};
  if (en.isNull(v)) { charge(4); return SandboxValue(nullptr); }
  if (en.isBoolean(v)) { charge(4); return SandboxValue(en.toBoolean(v)); }
  if (en.isNumber(v)) {
    charge(8);
    const double d = en.toNumber(v);
    return std::isfinite(d) ? SandboxValue(d) : SandboxValue(nullptr);
  }
  if (en.isString(v)) {
    auto s = en.toString(v);
    charge(s.size() + 2);
    return SandboxValue(std::move(s));
  }
  if (en.isUint8OrBuffer(v)) {
    if (en.isDetached(v)) throw std::runtime_error("TypeError: Cannot transfer detached buffer");
    const auto span = en.viewBytes(v);
    charge(span.size());
    std::vector<uint8_t> copy(span.size());
    if (!span.empty()) std::memcpy(copy.data(), span.data(), span.size());
    return SandboxValue(SandboxValue::Bytes{std::move(copy)});
  }
  if (!en.isObject(v)) return SandboxValue(nullptr);

  const void* identity = en.objectIdentity(v);
  if (identity) {
    for (const void* active : ancestors) {
      if (active == identity) throw std::runtime_error("TypeError: Converting circular structure");
    }
  }
  struct AncestorGuard {
    AncestorGuard(std::vector<const void *> &ancestors, bool active)
        : list(ancestors), pushed(active) {}
    AncestorGuard(const AncestorGuard &) = delete;
    AncestorGuard &operator=(const AncestorGuard &) = delete;
    std::vector<const void*>& list;
    bool pushed;
    ~AncestorGuard() { if (pushed) list.pop_back(); }
  };

  if (en.isArray(v)) {
    if (depth + 1 > maxDepth)
      throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
    charge(2);
    if (identity) ancestors.push_back(identity);
    AncestorGuard guard{ancestors, identity != nullptr};
    const size_t len = en.arrayLength(v);
    SandboxValue::Array arr;
    // Each array element costs one byte in estimatedSize(), plus its payload.
    arr.items.reserve(std::min({len, budget, kMaxInitialContainerItems}));
    for (size_t i = 0; i < len; ++i) {
      charge(1);
      auto elem = en.getIndex(v, i);
      auto converted = fromEngineImpl(en, elem, depth + 1, maxDepth, budget, what, ancestors);
      if (converted.isUndefined()) {
        charge(4);
        arr.items.emplace_back(nullptr);
      } else {
        arr.items.push_back(std::move(converted));
      }
    }
    return SandboxValue(std::move(arr));
  }

  // Respect toJSON() (e.g. Date) before walking plain object properties.
  auto toJsonFn = en.get(v, "toJSON");
  if (en.isFunction(toJsonFn)) {
    if (depth + 1 > maxDepth)
      throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
    if (identity) ancestors.push_back(identity);
    AncestorGuard guard{ancestors, identity != nullptr};
    auto replaced = en.call(toJsonFn, v, {});
    return fromEngineImpl(en, replaced, depth + 1, maxDepth, budget, what, ancestors);
  }

  auto keys = en.ownKeys(v);
  if (keys.size() == 1 && keys[0] == kBytesMarker) {
    auto encoded = en.get(v, std::string(kBytesMarker));
    if (en.isString(encoded)) {
      auto bytes = decodeBase64(en.toString(encoded));
      charge(bytes.size());
      return SandboxValue(SandboxValue::Bytes{std::move(bytes)});
    }
  }

  if (depth + 1 > maxDepth)
    throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
  charge(2);
  if (identity) ancestors.push_back(identity);
  AncestorGuard guard{ancestors, identity != nullptr};
  SandboxValue::Object obj;
  obj.props.reserve(
      std::min({keys.size(), budget / 4, kMaxInitialContainerItems}));
  bool isMediaRef = false;
  for (const auto& k : keys) {
    if (k == "type") {
      auto tv = en.get(v, "type");
      isMediaRef = en.isString(tv);
      break;
    }
  }
  for (auto& key : keys) {
    auto prop = en.get(v, key);
    if (en.isUndefined(prop) || en.isFunction(prop)) continue;
    charge(key.size() + 4);
    if (isMediaRef && key == "data" && en.isUint8OrBuffer(prop)) {
      if (en.isDetached(prop)) throw std::runtime_error("TypeError: Cannot transfer detached buffer");
      const auto span = en.viewBytes(prop);
      std::string b64 = encodeBase64(span);
      charge(b64.size() + 2);
      obj.props.emplace_back(std::move(key), SandboxValue(std::move(b64)));
      continue;
    }
    auto converted = fromEngineImpl(en, prop, depth + 1, maxDepth, budget, what, ancestors);
    if (!converted.isUndefined()) {
      obj.props.emplace_back(std::move(key), std::move(converted));
    }
  }
  return SandboxValue(std::move(obj));
}

SandboxValue fromEngine(js::Engine& en, const js::Value& v, size_t maxDepth,
                        size_t maxBytes, const char* what) {
  std::vector<const void*> ancestors;
  ancestors.reserve(32);
  size_t budget = maxBytes;
  return fromEngineImpl(en, v, 0, maxDepth, budget, what, ancestors);
}

// Direct SandboxValue -> outer js::Engine (zero-copy adoptBytes for binary buffers).
js::Value toEngine(js::Engine& en, SandboxValue v) {
  return std::visit([&](auto&& x) -> js::Value {
    using T = std::decay_t<decltype(x)>;
    if constexpr (std::is_same_v<T, std::monostate>) {
      return en.undefined();
    } else if constexpr (std::is_same_v<T, std::nullptr_t>) {
      return en.null();
    } else if constexpr (std::is_same_v<T, bool>) {
      return en.boolean(x);
    } else if constexpr (std::is_same_v<T, double>) {
      return en.number(x);
    } else if constexpr (std::is_same_v<T, std::string>) {
      return en.string(x);
    } else if constexpr (std::is_same_v<T, SandboxValue::Bytes>) {
      if (x.data.empty()) {
        static constexpr uint8_t kEmpty = 0;
        return en.bytes(&kEmpty, 0);
      }
      return en.adoptBytes(std::make_unique<VectorAdoptedBytes>(std::move(x.data)));
    } else if constexpr (std::is_same_v<T, SandboxValue::Array>) {
      auto arr = en.array(x.items.size());
      for (size_t i = 0; i < x.items.size(); ++i) {
        en.setIndex(arr, i, toEngine(en, std::move(x.items[i])));
      }
      return arr;
    } else {
      auto obj = en.object();
      for (auto& [k, val] : x.props) {
        en.define(obj, k, toEngine(en, std::move(val)));
      }
      return obj;
    }
  }, std::move(v.storage));
}

// Direct inner QuickJS JSValue -> SandboxValue (zero JSON, zero base64).
SandboxValue fromInnerImpl(JSContext* ctx, JSValueConst v, size_t depth,
                           size_t maxDepth, size_t& budget, const char* what,
                           std::vector<const void*>& ancestors) {
  auto charge = [&](size_t n) {
    if (n > budget) throw std::runtime_error(std::string(what) + " size limit exceeded");
    budget -= n;
  };
  if (JS_IsUndefined(v) || JS_IsSymbol(v) || JS_IsFunction(ctx, v)) return SandboxValue{};
  if (JS_IsNull(v)) { charge(4); return SandboxValue(nullptr); }
  if (JS_IsBool(v)) { charge(4); return SandboxValue(JS_ToBool(ctx, v) != 0); }
  if (JS_IsNumber(v)) {
    charge(8);
    double d = 0;
    if (JS_ToFloat64(ctx, &d, v) < 0) throw std::runtime_error(pendingException(ctx));
    return std::isfinite(d) ? SandboxValue(d) : SandboxValue(nullptr);
  }
  if (JS_IsString(v)) {
    size_t len = 0;
    // native-rules #6: raw C string freed by hand with JS_FreeCString
    const char* raw = JS_ToCStringLen(ctx, &len, v);
    if (!raw) throw std::runtime_error(pendingException(ctx));
    std::string out(raw, len);
    JS_FreeCString(ctx, raw);
    charge(len + 2);
    return SandboxValue(std::move(out));
  }
  if (JS_IsArrayBuffer(v)) {
    size_t len = 0;
    uint8_t* data = JS_GetArrayBuffer(ctx, &len, v);
    if (!data && len > 0) throw std::runtime_error(pendingException(ctx));
    if (!data && JS_HasException(ctx)) throw std::runtime_error(pendingException(ctx));
    charge(len);
    std::vector<uint8_t> copy(len);
    if (len > 0 && data) std::memcpy(copy.data(), data, len);
    return SandboxValue(SandboxValue::Bytes{std::move(copy)});
  }
  if (JS_GetTypedArrayType(v) == JS_TYPED_ARRAY_UINT8) {
    size_t offset = 0, byteLength = 0, bpe = 0;
    ScopedValue buf(ctx, JS_GetTypedArrayBuffer(ctx, v, &offset, &byteLength, &bpe));
    if (JS_IsException(buf.get())) throw std::runtime_error(pendingException(ctx));
    size_t total = 0;
    uint8_t* data = JS_GetArrayBuffer(ctx, &total, buf.get());
    if (!data && byteLength > 0) throw std::runtime_error("TypeError: Cannot transfer detached buffer");
    if (offset + byteLength > total) throw std::runtime_error("TypeError: TypedArray view out of bounds");
    charge(byteLength);
    std::vector<uint8_t> copy(byteLength);
    if (byteLength > 0 && data) std::memcpy(copy.data(), data + offset, byteLength);
    return SandboxValue(SandboxValue::Bytes{std::move(copy)});
  }
  if (!JS_IsObject(v)) return SandboxValue(nullptr);

  const void* ptr = JS_VALUE_GET_PTR(v);
  for (const void* active : ancestors) {
    if (active == ptr) throw std::runtime_error("TypeError: Converting circular structure");
  }
  struct AncestorGuard {
    explicit AncestorGuard(std::vector<const void *> &ancestors)
        : list(ancestors) {}
    AncestorGuard(const AncestorGuard &) = delete;
    AncestorGuard &operator=(const AncestorGuard &) = delete;
    std::vector<const void*>& list;
    ~AncestorGuard() { list.pop_back(); }
  };

  if (JS_IsArray(v)) {
    if (depth + 1 > maxDepth)
      throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
    charge(2);
    ancestors.push_back(ptr);
    AncestorGuard guard{ancestors};
    int64_t len = 0;
    if (JS_GetLength(ctx, v, &len) < 0) throw std::runtime_error(pendingException(ctx));
    const size_t count = len > 0 ? size_t(len) : 0;
    SandboxValue::Array arr;
    arr.items.reserve(std::min({count, budget, kMaxInitialContainerItems}));
    for (size_t i = 0; i < count; ++i) {
      charge(1);
      ScopedValue elem(ctx, JS_GetPropertyUint32(ctx, v, uint32_t(i)));
      if (JS_IsException(elem.get())) throw std::runtime_error(pendingException(ctx));
      auto converted = fromInnerImpl(ctx, elem.get(), depth + 1, maxDepth, budget, what, ancestors);
      if (converted.isUndefined()) {
        charge(4);
        arr.items.emplace_back(nullptr);
      } else {
        arr.items.push_back(std::move(converted));
      }
    }
    return SandboxValue(std::move(arr));
  }

  // Respect toJSON() (e.g. Date) before walking plain object properties.
  ScopedValue toJsonFn(ctx, JS_GetPropertyStr(ctx, v, "toJSON"));
  if (JS_IsException(toJsonFn.get())) throw std::runtime_error(pendingException(ctx));
  if (JS_IsFunction(ctx, toJsonFn.get())) {
    if (depth + 1 > maxDepth)
      throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
    ancestors.push_back(ptr);
    AncestorGuard guard{ancestors};
    ScopedValue replaced(ctx, JS_Call(ctx, toJsonFn.get(), v, 0, nullptr));
    if (JS_IsException(replaced.get())) throw std::runtime_error(pendingException(ctx));
    return fromInnerImpl(ctx, replaced.get(), depth + 1, maxDepth, budget, what, ancestors);
  }

  if (depth + 1 > maxDepth)
    throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
  charge(2);
  ancestors.push_back(ptr);
  AncestorGuard guard{ancestors};

  JSPropertyEnum* props = nullptr;
  uint32_t propCount = 0;
  if (JS_GetOwnPropertyNames(ctx, &props, &propCount, v,
                             kQuickJsEnumerableStrings) < 0) {
    throw std::runtime_error(pendingException(ctx));
  }
  struct PropGuard {
    PropGuard(JSContext *context, JSPropertyEnum *properties, uint32_t length)
        : ctx(context), props(properties), count(length) {}
    PropGuard(const PropGuard &) = delete;
    PropGuard &operator=(const PropGuard &) = delete;
    JSContext* ctx;
    JSPropertyEnum* props;
    uint32_t count;
    ~PropGuard() { JS_FreePropertyEnum(ctx, props, count); }
  } propGuard{ctx, props, propCount};

  SandboxValue::Object obj;
  obj.props.reserve(
      std::min({size_t(propCount), budget / 4, kMaxInitialContainerItems}));
  for (uint32_t i = 0; i < propCount; ++i) {
    ScopedValue propVal(ctx, JS_GetProperty(ctx, v, props[i].atom));
    if (JS_IsException(propVal.get())) throw std::runtime_error(pendingException(ctx));
    if (JS_IsUndefined(propVal.get()) || JS_IsSymbol(propVal.get()) || JS_IsFunction(ctx, propVal.get())) {
      continue;
    }
    // native-rules #6: raw C string freed by hand with JS_FreeCString
    const char* rawKey = JS_AtomToCString(ctx, props[i].atom);
    if (!rawKey) throw std::runtime_error(pendingException(ctx));
    std::string key(rawKey);
    JS_FreeCString(ctx, rawKey);
    charge(key.size() + 4);
    auto converted = fromInnerImpl(ctx, propVal.get(), depth + 1, maxDepth, budget, what, ancestors);
    if (!converted.isUndefined()) {
      obj.props.emplace_back(std::move(key), std::move(converted));
    }
  }
  return SandboxValue(std::move(obj));
}

SandboxValue fromInner(JSContext* ctx, JSValueConst v, size_t maxDepth,
                       size_t maxBytes, const char* what) {
  std::vector<const void*> ancestors;
  ancestors.reserve(32);
  size_t budget = maxBytes;
  return fromInnerImpl(ctx, v, 0, maxDepth, budget, what, ancestors);
}

// Tracks external zero-copy ArrayBuffer bytes adopted into an inner sandbox runtime
// so Session::memoryLimitBytes applies to transferred buffers too (O5).
struct ExternalMemoryTracker {
  size_t used = 0;
  size_t limit = 0;
};

struct InnerAdoptedBox {
  std::unique_ptr<js::AdoptedBytes> bytes;
  ExternalMemoryTracker* tracker = nullptr;
  size_t charged = 0;
};

void* innerAdoptedRealloc(JSRuntime*, void* opaque, void*, size_t newSize) {
  auto* box = static_cast<InnerAdoptedBox*>(opaque);
  if (newSize == 0) {
    // Takes back the ownership adoptIntoInner handed to the ArrayBuffer.
    std::unique_ptr<InnerAdoptedBox> owned(box);
    if (owned->tracker) owned->tracker->used -= owned->charged;
    return nullptr;
  }
  if (box->tracker && (box->tracker->used - box->charged + newSize > box->tracker->limit)) {
    return nullptr;
  }
  uint8_t* next = box->bytes->resize(newSize);
  if (next && box->tracker) {
    box->tracker->used = box->tracker->used - box->charged + newSize;
    box->charged = newSize;
  }
  return next;
}

// Wraps an AdoptedBytes buffer into an inner QuickJS Uint8Array without copying (O5).
JSValue adoptIntoInner(JSContext* ctx, ExternalMemoryTracker* tracker,
                       std::unique_ptr<js::AdoptedBytes> bytes) {
  const size_t len = bytes ? bytes->size() : 0;
  uint8_t* rawData = bytes ? bytes->data() : nullptr;
  if (len == 0 || !rawData) {
    JSValue arr = JS_NewUint8ArrayCopy(ctx, nullptr, 0);
    if (JS_IsException(arr)) throw std::runtime_error(pendingException(ctx));
    return arr;
  }
  if (tracker && tracker->used + len > tracker->limit) {
    throw std::runtime_error("out of memory");
  }
  auto box = std::make_unique<InnerAdoptedBox>(InnerAdoptedBox{std::move(bytes), tracker, len});
  JSValue buf = JS_NewArrayBuffer(ctx, rawData, len, 0, &innerAdoptedRealloc, box.get(), false);
  if (JS_IsException(buf)) throw std::runtime_error(pendingException(ctx));
  // `buf` now owns `box`; innerAdoptedRealloc releases `box` and refunds `tracker->used`.
  auto *adopted = box.release();
  if (adopted->tracker)
    adopted->tracker->used += adopted->charged;
  ScopedValue bufGuard(ctx, buf);
  JSValueConst argv[] = {bufGuard.get()};
  JSValue arr = JS_NewTypedArray(ctx, 1, argv, JS_TYPED_ARRAY_UINT8);
  if (JS_IsException(arr)) throw std::runtime_error(pendingException(ctx));
  return arr;
}

// Direct SandboxValue -> inner QuickJS JSValue (zero-copy transfer for rvalue Bytes).
JSValue toInner(JSContext* ctx, SandboxValue v, ExternalMemoryTracker* tracker = nullptr) {
  return std::visit([ctx, tracker](auto&& x) -> JSValue {
    using T = std::decay_t<decltype(x)>;
    if constexpr (std::is_same_v<T, std::monostate>) {
      return JS_UNDEFINED;
    } else if constexpr (std::is_same_v<T, std::nullptr_t>) {
      return JS_NULL;
    } else if constexpr (std::is_same_v<T, bool>) {
      return JS_NewBool(ctx, x);
    } else if constexpr (std::is_same_v<T, double>) {
      return JS_NewFloat64(ctx, x);
    } else if constexpr (std::is_same_v<T, std::string>) {
      JSValue s = JS_NewStringLen(ctx, x.data(), x.size());
      if (JS_IsException(s)) throw std::runtime_error(pendingException(ctx));
      return s;
    } else if constexpr (std::is_same_v<T, SandboxValue::Bytes>) {
      if (tracker && !x.data.empty()) {
        return adoptIntoInner(ctx, tracker, std::make_unique<VectorAdoptedBytes>(std::move(x.data)));
      }
      // Fallback allocates from the inner runtime so JS_SetMemoryLimit applies.
      JSValue arr = JS_NewUint8ArrayCopy(ctx, x.data.data(), x.data.size());
      if (JS_IsException(arr)) throw std::runtime_error(pendingException(ctx));
      return arr;
    } else if constexpr (std::is_same_v<T, SandboxValue::Array>) {
      ScopedValue arr(ctx, JS_NewArray(ctx));
      if (JS_IsException(arr.get())) throw std::runtime_error(pendingException(ctx));
      for (size_t i = 0; i < x.items.size(); ++i) {
        JSValue elem = toInner(ctx, std::move(x.items[i]), tracker);
        if (JS_DefinePropertyValueUint32(
                ctx, arr.get(), uint32_t(i), elem,
                kQuickJsEnumerableWritableConfigurable) < 0) {
          throw std::runtime_error(pendingException(ctx));
        }
      }
      return arr.release();
    } else {
      ScopedValue obj(ctx, JS_NewObject(ctx));
      if (JS_IsException(obj.get())) throw std::runtime_error(pendingException(ctx));
      for (auto& [k, val] : x.props) {
        JSValue prop = toInner(ctx, std::move(val), tracker);
        if (JS_DefinePropertyValueStr(ctx, obj.get(), k.c_str(), prop,
                                      kQuickJsEnumerableWritableConfigurable) <
            0) {
          throw std::runtime_error(pendingException(ctx));
        }
      }
      return obj.release();
    }
  }, std::move(v.storage));
}

// Direct QuickJS -> QuickJS transcoder (O4): copies values straight between outer
// and inner JSContexts without building an intermediate SandboxValue tree or
// allocating std::shared_ptr<QjsValue> handles, caching translated property atoms.
struct DirectTranscodeContext {
  struct InnerAllocError final : std::runtime_error {
    using std::runtime_error::runtime_error;
  };
  struct CachedAtom {
    JSAtom dstAtom = JS_ATOM_NULL;
    size_t keyLen = 0;
  };
  struct CStringGuard {
    CStringGuard(JSContext *context, const char *text)
        : ctx(context), ptr(text) {}
    CStringGuard(const CStringGuard &) = delete;
    CStringGuard &operator=(const CStringGuard &) = delete;
    JSContext* ctx;
    const char* ptr;
    ~CStringGuard() { if (ptr) JS_FreeCString(ctx, ptr); }
  };
  struct PropGuard {
    PropGuard(JSContext *context, JSPropertyEnum *properties, uint32_t length)
        : ctx(context), props(properties), count(length) {}
    PropGuard(const PropGuard &) = delete;
    PropGuard &operator=(const PropGuard &) = delete;
    JSContext* ctx;
    JSPropertyEnum* props;
    uint32_t count;
    ~PropGuard() { JS_FreePropertyEnum(ctx, props, count); }
  };
  struct AncestorGuard {
    explicit AncestorGuard(std::vector<const void *> &ancestors)
        : list(ancestors) {}
    AncestorGuard(const AncestorGuard &) = delete;
    AncestorGuard &operator=(const AncestorGuard &) = delete;
    std::vector<const void*>& list;
    ~AncestorGuard() { list.pop_back(); }
  };

  JSContext* srcCtx;
  JSContext* dstCtx;
  bool outerToInner;
  size_t maxDepth;
  size_t initialBudget;
  size_t budget;
  const char* what;
  js::Engine* srcEngine = nullptr;
  ExternalMemoryTracker* dstTracker = nullptr;
  bool allowTransfer = false;
  std::vector<const void*> ancestors;
  JSAtom srcToJsonAtom = JS_ATOM_NULL;
  JSAtom srcBytesMarkerAtom = JS_ATOM_NULL;
  JSAtom srcTypeAtom = JS_ATOM_NULL;
  JSAtom srcDataAtom = JS_ATOM_NULL;
  std::unordered_map<JSAtom, CachedAtom> atomCache;

  DirectTranscodeContext(JSContext* src, JSContext* dst, bool o2i,
                         size_t maxD, size_t maxBytes, const char* w,
                         js::Engine* srcEn = nullptr,
                         ExternalMemoryTracker* tracker = nullptr,
                         bool transfer = false)
      : srcCtx(src),
        dstCtx(dst),
        outerToInner(o2i),
        maxDepth(maxD),
        initialBudget(maxBytes),
        budget(maxBytes),
        what(w),
        srcEngine(srcEn),
        dstTracker(tracker),
        allowTransfer(transfer) {
    ancestors.reserve(32);
    srcToJsonAtom = JS_NewAtom(srcCtx, "toJSON");
    if (outerToInner) {
      srcBytesMarkerAtom = JS_NewAtomLen(srcCtx, kBytesMarker.data(), kBytesMarker.size());
      srcTypeAtom = JS_NewAtom(srcCtx, "type");
      srcDataAtom = JS_NewAtom(srcCtx, "data");
    }
  }

  DirectTranscodeContext(const DirectTranscodeContext &) = delete;
  DirectTranscodeContext &operator=(const DirectTranscodeContext &) = delete;

  ~DirectTranscodeContext() {
    if (srcToJsonAtom != JS_ATOM_NULL) JS_FreeAtom(srcCtx, srcToJsonAtom);
    if (srcBytesMarkerAtom != JS_ATOM_NULL) JS_FreeAtom(srcCtx, srcBytesMarkerAtom);
    if (srcTypeAtom != JS_ATOM_NULL) JS_FreeAtom(srcCtx, srcTypeAtom);
    if (srcDataAtom != JS_ATOM_NULL) JS_FreeAtom(srcCtx, srcDataAtom);
    for (auto& [srcAtom, entry] : atomCache) {
      JS_FreeAtom(srcCtx, srcAtom);
      JS_FreeAtom(dstCtx, entry.dstAtom);
    }
  }

  size_t bytesUsed() const noexcept { return initialBudget - budget; }

  void charge(size_t n) {
    if (n > budget) throw std::runtime_error(std::string(what) + " size limit exceeded");
    budget -= n;
  }

  [[noreturn]] void throwDstError() {
    auto msg = pendingException(dstCtx);
    if (outerToInner) throw InnerAllocError(std::move(msg));
    throw std::runtime_error(std::move(msg));
  }

  CachedAtom translateAtom(JSAtom srcAtom) {
    if (const auto it = atomCache.find(srcAtom); it != atomCache.end()) {
      return it->second;
    }
    size_t klen = 0;
    const char* rawKey = JS_AtomToCStringLen(srcCtx, &klen, srcAtom);
    if (!rawKey) throw std::runtime_error(pendingException(srcCtx));
    CStringGuard guard{srcCtx, rawKey};
    JSAtom dstAtom = JS_NewAtomLen(dstCtx, rawKey, klen);
    if (dstAtom == JS_ATOM_NULL) throwDstError();
    JSAtom heldSrc = JS_DupAtom(srcCtx, srcAtom);
    CachedAtom entry{dstAtom, klen};
    atomCache.emplace(heldSrc, entry);
    return entry;
  }

  static bool isUint8OrBuffer(JSValueConst v) {
    return JS_IsArrayBuffer(v) || JS_GetTypedArrayType(v) == JS_TYPED_ARRAY_UINT8;
  }

  // Returns {dataPtr, length} for an ArrayBuffer or Uint8Array in srcCtx, holding any
  // backing buffer alive in `holder`. Throws on detached or out-of-bounds views.
  std::pair<const uint8_t*, size_t> viewSrcBytes(JSValueConst v, ScopedValue& holder) {
    if (JS_IsArrayBuffer(v)) {
      size_t len = 0;
      uint8_t* data = JS_GetArrayBuffer(srcCtx, &len, v);
      if (!data && JS_HasException(srcCtx)) {
        JS_FreeValue(srcCtx, JS_GetException(srcCtx));
        throw std::runtime_error("TypeError: Cannot transfer detached buffer");
      }
      if (!data && len > 0) throw std::runtime_error("TypeError: Cannot transfer detached buffer");
      return {data, len};
    }
    size_t offset = 0, byteLength = 0, bpe = 0;
    holder = ScopedValue(srcCtx, JS_GetTypedArrayBuffer(srcCtx, v, &offset, &byteLength, &bpe));
    if (JS_IsException(holder.get())) {
      JS_FreeValue(srcCtx, JS_GetException(srcCtx));
      throw std::runtime_error("TypeError: Cannot transfer detached buffer");
    }
    size_t total = 0;
    uint8_t* data = JS_GetArrayBuffer(srcCtx, &total, holder.get());
    if (!data && JS_HasException(srcCtx)) {
      JS_FreeValue(srcCtx, JS_GetException(srcCtx));
      throw std::runtime_error("TypeError: Cannot transfer detached buffer");
    }
    if (!data && byteLength > 0) throw std::runtime_error("TypeError: Cannot transfer detached buffer");
    if (offset + byteLength > total) throw std::runtime_error("TypeError: TypedArray view out of bounds");
    return {data ? data + offset : nullptr, byteLength};
  }

  JSValue transcode(JSValueConst v, size_t depth) {
    if (JS_IsUndefined(v) || JS_IsSymbol(v) || JS_IsFunction(srcCtx, v)) return JS_UNDEFINED;
    if (JS_IsNull(v)) { charge(4); return JS_NULL; }
    if (JS_IsBool(v)) { charge(4); return JS_NewBool(dstCtx, JS_ToBool(srcCtx, v) != 0); }
    if (JS_IsNumber(v)) {
      charge(8);
      if (JS_VALUE_GET_TAG(v) == JS_TAG_INT) {
        return JS_NewInt32(dstCtx, JS_VALUE_GET_INT(v));
      }
      double d = 0;
      if (JS_ToFloat64(srcCtx, &d, v) < 0) throw std::runtime_error(pendingException(srcCtx));
      return std::isfinite(d) ? JS_NewFloat64(dstCtx, d) : JS_NULL;
    }
    if (JS_IsString(v)) {
      size_t len = 0;
      const char* raw = JS_ToCStringLen(srcCtx, &len, v);
      if (!raw) throw std::runtime_error(pendingException(srcCtx));
      CStringGuard guard{srcCtx, raw};
      charge(len + 2);
      JSValue s = JS_NewStringLen(dstCtx, raw, len);
      if (JS_IsException(s)) throwDstError();
      return s;
    }
    if (isUint8OrBuffer(v)) {
      ScopedValue holder;
      const auto [ptr, len] = viewSrcBytes(v, holder);
      charge(len);
      if (outerToInner && allowTransfer && srcEngine && dstTracker && len > 0) {
        if (dstTracker->used + len > dstTracker->limit) {
          throw InnerAllocError("out of memory");
        }
        // Release `holder` before detaching so no extra reference keeps the buffer busy.
        holder.reset();
        if (auto stolen = js::quickJsTakeAdoptedBytes(*srcEngine, v)) {
          return adoptIntoInner(dstCtx, dstTracker, std::move(stolen));
        }
      }
      JSValue arr = JS_NewUint8ArrayCopy(dstCtx, ptr, len);
      if (JS_IsException(arr)) throwDstError();
      return arr;
    }
    if (!JS_IsObject(v)) return JS_NULL;

    const void* ptr = JS_VALUE_GET_PTR(v);
    for (const void* active : ancestors) {
      if (active == ptr) throw std::runtime_error("TypeError: Converting circular structure");
    }

    if (JS_IsArray(v)) {
      if (depth + 1 > maxDepth)
        throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
      charge(2);
      ancestors.push_back(ptr);
      AncestorGuard guard{ancestors};
      int64_t len = 0;
      if (JS_GetLength(srcCtx, v, &len) < 0) throw std::runtime_error(pendingException(srcCtx));
      const size_t count = len > 0 ? size_t(len) : 0;
      ScopedValue arr(dstCtx, JS_NewArray(dstCtx));
      if (JS_IsException(arr.get())) throwDstError();
      for (size_t i = 0; i < count; ++i) {
        charge(1);
        ScopedValue elem(srcCtx, JS_GetPropertyUint32(srcCtx, v, uint32_t(i)));
        if (JS_IsException(elem.get())) throw std::runtime_error(pendingException(srcCtx));
        JSValue dstElem = transcode(elem.get(), depth + 1);
        if (JS_IsUndefined(dstElem)) {
          charge(4);
          dstElem = JS_NULL;
        }
        if (JS_DefinePropertyValueUint32(
                dstCtx, arr.get(), uint32_t(i), dstElem,
                kQuickJsEnumerableWritableConfigurable) < 0) {
          throwDstError();
        }
      }
      return arr.release();
    }

    // Respect toJSON() (e.g. Date) before walking plain object properties.
    ScopedValue toJsonFn(srcCtx, JS_GetProperty(srcCtx, v, srcToJsonAtom));
    if (JS_IsException(toJsonFn.get())) throw std::runtime_error(pendingException(srcCtx));
    if (JS_IsFunction(srcCtx, toJsonFn.get())) {
      if (depth + 1 > maxDepth)
        throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
      ancestors.push_back(ptr);
      AncestorGuard guard{ancestors};
      ScopedValue replaced(srcCtx, JS_Call(srcCtx, toJsonFn.get(), v, 0, nullptr));
      if (JS_IsException(replaced.get())) throw std::runtime_error(pendingException(srcCtx));
      return transcode(replaced.get(), depth + 1);
    }

    JSPropertyEnum* props = nullptr;
    uint32_t propCount = 0;
    if (JS_GetOwnPropertyNames(srcCtx, &props, &propCount, v,
                               kQuickJsEnumerableStrings) < 0) {
      throw std::runtime_error(pendingException(srcCtx));
    }
    PropGuard propGuard{srcCtx, props, propCount};

    if (outerToInner && propCount == 1 && props[0].atom == srcBytesMarkerAtom) {
      ScopedValue encoded(srcCtx, JS_GetProperty(srcCtx, v, srcBytesMarkerAtom));
      if (JS_IsException(encoded.get())) throw std::runtime_error(pendingException(srcCtx));
      if (JS_IsString(encoded.get())) {
        size_t len = 0;
        const char* raw = JS_ToCStringLen(srcCtx, &len, encoded.get());
        if (!raw) throw std::runtime_error(pendingException(srcCtx));
        CStringGuard cguard{srcCtx, raw};
        auto bytes = decodeBase64(std::string_view(raw, len));
        charge(bytes.size());
        JSValue arr = JS_NewUint8ArrayCopy(dstCtx, bytes.data(), bytes.size());
        if (JS_IsException(arr)) throwDstError();
        return arr;
      }
    }

    if (depth + 1 > maxDepth)
      throw std::runtime_error(std::string(what) + " nesting depth limit exceeded");
    charge(2);
    ancestors.push_back(ptr);
    AncestorGuard guard{ancestors};

    bool isMediaRef = false;
    if (outerToInner) {
      for (uint32_t i = 0; i < propCount; ++i) {
        if (props[i].atom == srcTypeAtom) {
          ScopedValue tv(srcCtx, JS_GetProperty(srcCtx, v, srcTypeAtom));
          if (JS_IsException(tv.get())) throw std::runtime_error(pendingException(srcCtx));
          isMediaRef = JS_IsString(tv.get());
          break;
        }
      }
    }

    ScopedValue obj(dstCtx, JS_NewObject(dstCtx));
    if (JS_IsException(obj.get())) throwDstError();
    for (uint32_t i = 0; i < propCount; ++i) {
      const JSAtom srcAtom = props[i].atom;
      ScopedValue propVal(srcCtx, JS_GetProperty(srcCtx, v, srcAtom));
      if (JS_IsException(propVal.get())) throw std::runtime_error(pendingException(srcCtx));
      if (JS_IsUndefined(propVal.get()) || JS_IsSymbol(propVal.get()) || JS_IsFunction(srcCtx, propVal.get())) {
        continue;
      }
      const auto [dstAtom, keyLen] = translateAtom(srcAtom);
      charge(keyLen + 4);
      if (outerToInner && isMediaRef && srcAtom == srcDataAtom && isUint8OrBuffer(propVal.get())) {
        ScopedValue holder;
        const auto [bptr, blen] = viewSrcBytes(propVal.get(), holder);
        std::string b64 = encodeBase64(std::span<const uint8_t>(bptr, blen));
        charge(b64.size() + 2);
        JSValue s = JS_NewStringLen(dstCtx, b64.data(), b64.size());
        if (JS_IsException(s)) throwDstError();
        if (JS_DefinePropertyValue(dstCtx, obj.get(), dstAtom, s,
                                   kQuickJsEnumerableWritableConfigurable) <
            0) {
          throwDstError();
        }
        continue;
      }
      JSValue dstProp = transcode(propVal.get(), depth + 1);
      if (!JS_IsUndefined(dstProp)) {
        if (JS_DefinePropertyValue(dstCtx, obj.get(), dstAtom, dstProp,
                                   kQuickJsEnumerableWritableConfigurable) <
            0) {
          throwDstError();
        }
      }
    }
    return obj.release();
  }

  // Copies top-level properties of `outerGlobals` directly onto `innerGlobal`
  // (counting `outerGlobals` itself as depth 1, matching fromEngine(globals)).
  void installGlobals(JSValueConst outerGlobals, JSValueConst innerGlobal) {
    if (!JS_IsObject(outerGlobals) || JS_IsNull(outerGlobals) || JS_IsArray(outerGlobals)) return;
    const void* ptr = JS_VALUE_GET_PTR(outerGlobals);
    charge(2);
    ancestors.push_back(ptr);
    AncestorGuard guard{ancestors};

    JSPropertyEnum* props = nullptr;
    uint32_t propCount = 0;
    if (JS_GetOwnPropertyNames(srcCtx, &props, &propCount, outerGlobals,
                               kQuickJsEnumerableStrings) < 0) {
      throw std::runtime_error(pendingException(srcCtx));
    }
    PropGuard propGuard{srcCtx, props, propCount};

    const JSAtom skipNative = JS_NewAtom(srcCtx, "__nativeBridge");
    const JSAtom skipSync = JS_NewAtom(srcCtx, "__sync");
    const JSAtom skipOpen = JS_NewAtom(srcCtx, "__openStream");
    struct SkipGuard {
      SkipGuard(JSContext *context, JSAtom first, JSAtom second, JSAtom third)
          : ctx(context), a(first), b(second), c(third) {}
      SkipGuard(const SkipGuard &) = delete;
      SkipGuard &operator=(const SkipGuard &) = delete;
      JSContext* ctx;
      JSAtom a, b, c;
      ~SkipGuard() {
        JS_FreeAtom(ctx, a);
        JS_FreeAtom(ctx, b);
        JS_FreeAtom(ctx, c);
      }
    } skipGuard{srcCtx, skipNative, skipSync, skipOpen};

    for (uint32_t i = 0; i < propCount; ++i) {
      const JSAtom srcAtom = props[i].atom;
      if (srcAtom == skipNative || srcAtom == skipSync || srcAtom == skipOpen) continue;
      ScopedValue propVal(srcCtx, JS_GetProperty(srcCtx, outerGlobals, srcAtom));
      if (JS_IsException(propVal.get())) throw std::runtime_error(pendingException(srcCtx));
      if (JS_IsUndefined(propVal.get()) || JS_IsSymbol(propVal.get()) || JS_IsFunction(srcCtx, propVal.get())) {
        continue;
      }
      const auto [dstAtom, keyLen] = translateAtom(srcAtom);
      charge(keyLen + 4);
      JSValue dstVal = transcode(propVal.get(), 1);
      if (!JS_IsUndefined(dstVal)) {
        if (JS_DefinePropertyValue(dstCtx, innerGlobal, dstAtom, dstVal,
                                   kQuickJsEnumerableWritableConfigurable) <
            0) {
          throwDstError();
        }
      }
    }
  }
};

// Direct SandboxValue -> raw outer JSValue (avoids per-field std::shared_ptr<QjsValue>).
JSValue toOuterRaw(JSContext* outerCtx, js::Engine& en, SandboxValue v) {
  return std::visit([outerCtx, &en](auto&& x) -> JSValue {
    using T = std::decay_t<decltype(x)>;
    if constexpr (std::is_same_v<T, std::monostate>) {
      return JS_UNDEFINED;
    } else if constexpr (std::is_same_v<T, std::nullptr_t>) {
      return JS_NULL;
    } else if constexpr (std::is_same_v<T, bool>) {
      return JS_NewBool(outerCtx, x);
    } else if constexpr (std::is_same_v<T, double>) {
      return JS_NewFloat64(outerCtx, x);
    } else if constexpr (std::is_same_v<T, std::string>) {
      JSValue s = JS_NewStringLen(outerCtx, x.data(), x.size());
      if (JS_IsException(s)) throw std::runtime_error(pendingException(outerCtx));
      return s;
    } else if constexpr (std::is_same_v<T, SandboxValue::Bytes>) {
      if (x.data.empty()) {
        static constexpr uint8_t kEmpty = 0;
        JSValue arr = JS_NewUint8ArrayCopy(outerCtx, &kEmpty, 0);
        if (JS_IsException(arr)) throw std::runtime_error(pendingException(outerCtx));
        return arr;
      }
      auto wrapped = en.adoptBytes(std::make_unique<VectorAdoptedBytes>(std::move(x.data)));
      return JS_DupValue(outerCtx, js::quickJsRawValue(en, wrapped));
    } else if constexpr (std::is_same_v<T, SandboxValue::Array>) {
      ScopedValue arr(outerCtx, JS_NewArray(outerCtx));
      if (JS_IsException(arr.get())) throw std::runtime_error(pendingException(outerCtx));
      for (size_t i = 0; i < x.items.size(); ++i) {
        JSValue elem = toOuterRaw(outerCtx, en, std::move(x.items[i]));
        if (JS_DefinePropertyValueUint32(
                outerCtx, arr.get(), uint32_t(i), elem,
                kQuickJsEnumerableWritableConfigurable) < 0) {
          throw std::runtime_error(pendingException(outerCtx));
        }
      }
      return arr.release();
    } else {
      ScopedValue obj(outerCtx, JS_NewObject(outerCtx));
      if (JS_IsException(obj.get())) throw std::runtime_error(pendingException(outerCtx));
      for (auto& [k, val] : x.props) {
        JSValue prop = toOuterRaw(outerCtx, en, std::move(val));
        if (JS_DefinePropertyValueStr(outerCtx, obj.get(), k.c_str(), prop,
                                      kQuickJsEnumerableWritableConfigurable) <
            0) {
          throw std::runtime_error(pendingException(outerCtx));
        }
      }
      return obj.release();
    }
  }, std::move(v.storage));
}

unsigned idArg(js::Engine& en, const js::Value& v) {
  const double d = en.toNumber(v);
  if (!(d >= 0 && d <= double(UINT_MAX)) || d != std::floor(d))
    throw std::runtime_error("RangeError: sandbox: expected an integer id");
  return unsigned(d);
}

struct ModuleEntry {
  std::string specifier;
  std::string packName;
  std::string moduleId;
  std::string source;
  std::vector<std::pair<std::string, std::string>> graphFiles;
};

struct SessionOptions {
  std::string code;
  std::string bootstrap;
  std::vector<std::string> imports;
  std::vector<ModuleEntry> modules;
  SandboxValue::Object globals;
  size_t outputLimit = 100000;
  size_t timeoutMs = 30000;
  size_t memoryLimitBytes = size_t{64} * 1024 * 1024;
  size_t stackLimitBytes = size_t{512} * 1024;
};

SessionOptions optionsFromJson(const Json& options) {
  SessionOptions out;
  const auto limits = options.value("limits", Json::object());
  out.outputLimit = boundedJson(limits, "maxOutputSize", 100000, 1024,
                                size_t{10} * 1024 * 1024);
  out.timeoutMs = boundedJson(options, "timeoutMs", 30000, 1, 600000);
  out.memoryLimitBytes =
      boundedJson(limits, "memoryLimitBytes", size_t{64} * 1024 * 1024,
                  size_t{1024} * 1024, size_t{512} * 1024 * 1024);
  out.stackLimitBytes =
      boundedJson(limits, "stackLimitBytes", size_t{512} * 1024,
                  size_t{16} * 1024, size_t{8} * 1024 * 1024);
  out.code = options.at("code").get<std::string>();
  out.bootstrap = options.value("bootstrap", std::string());
  for (const auto& decl : options.value("imports", Json::array())) {
    out.imports.push_back(decl.get<std::string>());
  }
  for (const auto& mod : options.value("modules", Json::array())) {
    if (mod.at("kind") != "js") throw std::runtime_error("Only granted JavaScript modules may load");
    ModuleEntry entry;
    entry.specifier = mod.at("specifier").get<std::string>();
    entry.packName = mod.at("packName").get<std::string>();
    entry.moduleId = mod.at("moduleId").get<std::string>();
    entry.source = mod.at("source").get<std::string>();
    for (const auto& file : mod.at("graph")) {
      if (file.at("kind") != "js") throw std::runtime_error("Only granted JavaScript module files may load");
      entry.graphFiles.emplace_back(file.at("id").get<std::string>(), file.at("source").get<std::string>());
    }
    out.modules.push_back(std::move(entry));
  }
  if (options.contains("globals") && options.at("globals").is_object()) {
    size_t budget = kMaxGlobalsBytes;
    auto converted = fromJson(options.at("globals"), 0, kMaxJsonDepth, budget, "Sandbox globals");
    if (converted.isObject()) out.globals = std::move(std::get<SandboxValue::Object>(converted.storage));
  }
  return out;
}

SessionOptions optionsFromEngine(js::Engine& en, const js::Value& options, bool extractGlobals = true) {
  if (!en.isObject(options)) throw std::runtime_error("Sandbox options must be an object or JSON string");
  SessionOptions out;
  auto limits = en.hasOwn(options, "limits") ? en.get(options, "limits") : en.undefined();
  out.outputLimit = boundedEngine(en, limits, "maxOutputSize", 100000, 1024,
                                  size_t{10} * 1024 * 1024);
  out.timeoutMs = boundedEngine(en, options, "timeoutMs", 30000, 1, 600000);
  out.memoryLimitBytes =
      boundedEngine(en, limits, "memoryLimitBytes", size_t{64} * 1024 * 1024,
                    size_t{1024} * 1024, size_t{512} * 1024 * 1024);
  out.stackLimitBytes =
      boundedEngine(en, limits, "stackLimitBytes", size_t{512} * 1024,
                    size_t{16} * 1024, size_t{8} * 1024 * 1024);
  out.code = en.toString(en.get(options, "code"));
  if (en.hasOwn(options, "bootstrap")) {
    auto b = en.get(options, "bootstrap");
    if (!en.isUndefined(b) && !en.isNull(b)) out.bootstrap = en.toString(b);
  }
  if (en.hasOwn(options, "imports")) {
    auto imports = en.get(options, "imports");
    if (en.isArray(imports)) {
      const size_t n = en.arrayLength(imports);
      out.imports.reserve(n);
      for (size_t i = 0; i < n; ++i) out.imports.push_back(en.toString(en.getIndex(imports, i)));
    }
  }
  if (en.hasOwn(options, "modules")) {
    auto modules = en.get(options, "modules");
    if (en.isArray(modules)) {
      const size_t n = en.arrayLength(modules);
      out.modules.reserve(n);
      for (size_t i = 0; i < n; ++i) {
        auto mod = en.getIndex(modules, i);
        if (en.toString(en.get(mod, "kind")) != "js")
          throw std::runtime_error("Only granted JavaScript modules may load");
        ModuleEntry entry;
        entry.specifier = en.toString(en.get(mod, "specifier"));
        entry.packName = en.toString(en.get(mod, "packName"));
        entry.moduleId = en.toString(en.get(mod, "moduleId"));
        entry.source = en.toString(en.get(mod, "source"));
        auto graph = en.get(mod, "graph");
        if (en.isArray(graph)) {
          const size_t gn = en.arrayLength(graph);
          entry.graphFiles.reserve(gn);
          for (size_t j = 0; j < gn; ++j) {
            auto file = en.getIndex(graph, j);
            if (en.toString(en.get(file, "kind")) != "js")
              throw std::runtime_error("Only granted JavaScript module files may load");
            entry.graphFiles.emplace_back(en.toString(en.get(file, "id")),
                                          en.toString(en.get(file, "source")));
          }
        }
        out.modules.push_back(std::move(entry));
      }
    }
  }
  if (extractGlobals && en.hasOwn(options, "globals")) {
    auto globals = en.get(options, "globals");
    if (en.isObject(globals) && !en.isNull(globals)) {
      auto converted = fromEngine(en, globals, kMaxJsonDepth, kMaxGlobalsBytes, "Sandbox globals");
      if (converted.isObject()) out.globals = std::move(std::get<SandboxValue::Object>(converted.storage));
    }
  }
  return out;
}

struct BridgeEvent {
  unsigned token = 0;
  std::string operation;
  SandboxValue args;
};

struct Session {
  // Declared before runtimeOwner so JS_FreeRuntime finalizes every adopted buffer
  // while externalMemory is still alive.
  ExternalMemoryTracker externalMemory;
  std::unique_ptr<JSRuntime, decltype(&JS_FreeRuntime)> runtimeOwner{nullptr, JS_FreeRuntime};
  std::unique_ptr<JSContext, decltype(&JS_FreeContext)> contextOwner{nullptr, JS_FreeContext};
  JSRuntime* runtime = nullptr;
  JSContext* context = nullptr;
  std::function<bool()> cancelled;
  std::function<bool(const std::string&)> streamOpen;
  std::function<SandboxValue(const std::string&, SandboxValue)> synchronous;
  Clock::time_point deadline;
  // native-rules #6: raw JSValues freed by hand in the destructor
  std::map<unsigned, std::pair<JSValue, JSValue>> pending;
  std::deque<BridgeEvent> events;
  unsigned serial = 0;
  std::set<unsigned> inputWaits;
  Clock::time_point suspendedAt;
  size_t outputLimit = 0, outputBytes = 0;
  size_t stackLimit = 0;

  // Each entry runs at another depth of the outer stack. Measure from here
  // and give the runtime min(requested, remaining).
  void enter() {
    JS_UpdateStackTop(runtime);
    const auto remaining = remainingStack();
    JS_SetMaxStackSize(runtime, remaining ? std::min(stackLimit, remaining) : stackLimit);
  }

  size_t emitCalls = 0;
  std::string error;
  // native-rules #6: raw JSValue freed by hand in the destructor
  JSValue evaluation = JS_UNDEFINED;
  bool loaderLocked = false;
  std::map<std::string, std::string> moduleSources, moduleNames;
  std::map<std::string, SandboxValue> outputs;
  std::vector<std::pair<std::string, SandboxValue>> emitted;
  std::vector<SandboxValue> logs;

  static char* normalize(JSContext* ctx, const char* base, const char* requested, void* opaque) {
    auto& session = *static_cast<Session*>(opaque);
    try {
      if (session.loaderLocked) throw std::runtime_error("dynamic import() is not allowed in the sandbox");
      const std::string spec(requested), from(base);
      if (spec.starts_with("./") || spec.starts_with("../")) {
        const auto split = from.find('#');
        if (split == std::string::npos) {
          if (auto found = session.moduleNames.find(spec); found != session.moduleNames.end())
            return js_strdup(ctx, found->second.c_str());
          throw std::runtime_error("Relative module import has no granted pack");
        }
        std::vector<std::string> parts;
        const auto path = from.substr(split + 1);
        std::string joined = path.substr(0, path.rfind('/') == std::string::npos ? 0 : path.rfind('/') + 1) + spec;
        size_t cursor = 0;
        while (cursor <= joined.size()) {
          auto end = joined.find('/', cursor);
          if (end == std::string::npos) end = joined.size();
          auto part = joined.substr(cursor, end - cursor);
          if (part == "..") {
            if (parts.empty()) throw std::runtime_error("Module path escapes granted pack");
            parts.pop_back();
          } else if (!part.empty() && part != ".") {
            parts.push_back(part);
          }
          cursor = end + 1;
        }
        std::string target = from.substr(0, split + 1);
        for (size_t i = 0; i < parts.size(); ++i) {
          if (i) target += '/';
          target += parts[i];
        }
        if (!session.moduleSources.contains(target))
          throw std::runtime_error("Module is not granted: " + target);
        return js_strdup(ctx, target.c_str());
      }
      if (auto found = session.moduleNames.find(spec); found != session.moduleNames.end())
        return js_strdup(ctx, found->second.c_str());
      throw std::runtime_error("Module is not granted: " + spec);
    } catch (const std::exception& err) {
      JS_ThrowReferenceError(ctx, "%s", err.what());
      return nullptr;
    }
  }

  static JSModuleDef* load(JSContext* ctx, const char* name, void* opaque) {
    auto& session = *static_cast<Session*>(opaque);
    auto found = session.moduleSources.find(name);
    if (found == session.moduleSources.end()) {
      JS_ThrowReferenceError(ctx, "Module is not granted: %s", name);
      return nullptr;
    }
    auto value = JS_Eval(ctx, found->second.c_str(), found->second.size(), name,
                         kQuickJsCompileModule);
    if (JS_IsException(value)) return nullptr;
    auto* module = static_cast<JSModuleDef*>(JS_VALUE_GET_PTR(value));
    JS_FreeValue(ctx, value);
    return module;
  }

  static int interrupt(JSContext*, void* opaque) {
    const auto& session = *static_cast<Session*>(opaque);
    const auto now = Clock::now();
    const auto allowance = session.inputWaits.empty() ? Clock::duration::zero() : now - session.suspendedAt;
    return now >= session.deadline + allowance || allowance > std::chrono::minutes(30) ||
           (session.cancelled && session.cancelled());
  }

  static JSValue invokeBridgeSync(JSContext* ctx, const char* op, JSValueConst argsArray) {
    auto& session = *static_cast<Session*>(JS_GetContextOpaque(ctx));
    try {
      if (!session.synchronous || ++session.serial > 20000)
        throw std::runtime_error("Synchronous bridge is not granted");
      auto payload = fromInner(ctx, argsArray, kMaxJsonDepth, kMaxBridgeBytes, "Synchronous bridge payload");
      auto reply = session.synchronous(op, std::move(payload));
      return toInner(ctx, std::move(reply), &session.externalMemory);
    } catch (const std::exception& err) {
      return JS_ThrowInternalError(ctx, "%s", err.what());
    }
  }

  static JSValue invokeStreamOpen(JSContext* ctx, JSValueConst nameVal) {
    auto& session = *static_cast<Session*>(JS_GetContextOpaque(ctx));
    try {
      if (!JS_IsString(nameVal)) throw std::runtime_error("stream.open: name must be a string");
      if (!session.streamOpen)
        throw std::runtime_error("stream() requires streaming-input mode; this run has no input stream");
      return JS_NewBool(ctx, session.streamOpen(text(ctx, nameVal)));
    } catch (const std::exception& err) {
      return JS_ThrowInternalError(ctx, "%s", err.what());
    }
  }

  static JSValue invokeBridgeAsync(JSContext* ctx, const char* op, JSValueConst argsArray) {
    auto& session = *static_cast<Session*>(JS_GetContextOpaque(ctx));
    try {
      if (++session.serial > 20000)
        throw std::runtime_error("Sandbox bridge call limit exceeded");
      const std::string operation(op);
      // Convert before the promise exists, so a rejected payload leaves nothing pending.
      auto parsed = fromInner(ctx, argsArray, kMaxJsonDepth, kMaxBridgeBytes, "Sandbox bridge payload");
      JSValue functions[2] = {JS_UNDEFINED, JS_UNDEFINED};
      ScopedValue promise(ctx, JS_NewPromiseCapability(ctx, functions));
      ScopedValue resolveFn(ctx, functions[0]);
      ScopedValue rejectFn(ctx, functions[1]);
      if (JS_IsException(promise.get())) {
        return JS_EXCEPTION;
      }
      if (operation == "take") {
        if (session.inputWaits.empty()) session.suspendedAt = Clock::now();
        session.inputWaits.insert(session.serial);
      }
      session.events.push_back(BridgeEvent{session.serial, operation, std::move(parsed)});
      session.pending.emplace(session.serial, std::pair{resolveFn.release(), rejectFn.release()});
      return promise.release();
    } catch (const std::exception& err) {
      return JS_ThrowInternalError(ctx, "%s", err.what());
    }
  }

  struct BytecodeCache {
    std::mutex mutex;
    std::unordered_map<std::string, std::vector<uint8_t>> entries;
  };

  static BytecodeCache& bytecodeCache() {
    static BytecodeCache cache;
    return cache;
  }

  static std::vector<uint8_t> lookupCachedBytecode(const std::string& key) {
    auto& cache = bytecodeCache();
    std::lock_guard lock(cache.mutex);
    const auto it = cache.entries.find(key);
    return it == cache.entries.end() ? std::vector<uint8_t>{} : it->second;
  }

  static void storeCachedBytecode(const std::string& key, std::vector<uint8_t> bytes) {
    auto& cache = bytecodeCache();
    std::lock_guard lock(cache.mutex);
    if (cache.entries.size() >= 16) cache.entries.clear();
    cache.entries.emplace(key, std::move(bytes));
  }

  void evaluate(const std::string& code, const char* filename) {
    ScopedValue value(context, JS_Eval(context, code.c_str(), code.size(),
                                       filename, js::kQuickJsGlobal));
    if (JS_IsException(value.get())) error = pendingException(context);
  }

  void evaluateCached(const std::string& code, const char* filename) {
    if (code.empty()) return;
    std::string key(filename);
    key.push_back('\0');
    key.append(code);

    if (auto cached = lookupCachedBytecode(key); !cached.empty()) {
      ScopedValue fn(context,
                     JS_ReadObject(context, cached.data(), cached.size(),
                                   js::kQuickJsReadBytecode));
      if (JS_IsException(fn.get())) {
        error = pendingException(context);
        return;
      }
      ScopedValue value(context, JS_EvalFunction(context, fn.release()));
      if (JS_IsException(value.get())) error = pendingException(context);
      return;
    }

    ScopedValue fn(context, JS_Eval(context, code.c_str(), code.size(),
                                    filename, js::kQuickJsCompileGlobal));
    if (JS_IsException(fn.get())) {
      error = pendingException(context);
      return;
    }
    size_t bcSize = 0;
    uint8_t *bcBuf =
        JS_WriteObject(context, &bcSize, fn.get(), js::kQuickJsWriteBytecode);
    if (bcBuf) {
      std::vector<uint8_t> bytes(bcBuf, bcBuf + bcSize);
      js_free(context, bcBuf);
      storeCachedBytecode(key, std::move(bytes));
    } else {
      JS_FreeValue(context, JS_GetException(context));
    }
    ScopedValue value(context, JS_EvalFunction(context, fn.release()));
    if (JS_IsException(value.get())) error = pendingException(context);
  }

  Session(SessionOptions options,
          std::function<bool()> stop,
          std::function<bool(const std::string&)> isOpen,
          std::function<SandboxValue(const std::string&, SandboxValue)> syncBridge,
          JSContext* outerCtx = nullptr,
          JSValueConst outerGlobals = JS_UNDEFINED)
      : cancelled(std::move(stop)), streamOpen(std::move(isOpen)), synchronous(std::move(syncBridge)) {
    outputLimit = options.outputLimit;
    externalMemory.limit = options.memoryLimitBytes;
    deadline = Clock::now() + std::chrono::milliseconds(options.timeoutMs);
    runtimeOwner.reset(JS_NewRuntime());
    runtime = runtimeOwner.get();
    if (!runtime) throw std::runtime_error("Cannot allocate sandbox runtime");
    JS_SetMemoryLimit(runtime, options.memoryLimitBytes);
    stackLimit = options.stackLimitBytes;
    enter();
    JS_SetInterruptHandler(runtime, interrupt, this);
    contextOwner.reset(JS_NewContext(runtime));
    context = contextOwner.get();
    if (!context) throw std::runtime_error("Cannot allocate sandbox context");
    JS_SetContextOpaque(context, this);

    size_t sourceBytes = 0;
    for (auto& mod : options.modules) {
      const auto entry = mod.packName + "#" + mod.moduleId;
      moduleNames[mod.specifier] = entry;
      moduleSources[entry] = std::move(mod.source);
      for (auto& [fileId, fileSource] : mod.graphFiles) {
        moduleSources[mod.packName + "#" + fileId] = std::move(fileSource);
      }
    }
    for (const auto& [_, src] : moduleSources) sourceBytes += src.size();
    if (sourceBytes > size_t{16} * 1024 * 1024)
      throw std::runtime_error("Sandbox module source limit exceeded");
    JS_SetModuleLoaderFunc(runtime, normalize, load, this);

    // Install caller globals directly as native QuickJS values (no JSON parse, no JS revive).
    {
      ScopedValue global(context, JS_GetGlobalObject(context));
      if (outerCtx && !JS_IsUndefined(outerGlobals) && !JS_IsNull(outerGlobals)) {
        try {
          DirectTranscodeContext tc(outerCtx, context, /*o2i=*/true,
                                    kMaxJsonDepth, kMaxGlobalsBytes,
                                    "Sandbox globals");
          tc.installGlobals(outerGlobals, global.get());
        } catch (const DirectTranscodeContext::InnerAllocError& err) {
          error = err.what();
        }
      } else {
        try {
          for (auto& [key, val] : options.globals.props) {
            if (key == "__nativeBridge" || key == "__sync" || key == "__openStream") continue;
            JSValue innerVal = toInner(context, std::move(val), &externalMemory);
            if (JS_DefinePropertyValueStr(
                    context, global.get(), key.c_str(), innerVal,
                    kQuickJsEnumerableWritableConfigurable) < 0) {
              throw std::runtime_error(pendingException(context));
            }
          }
        } catch (const std::exception& err) {
          error = err.what();
        }
      }
    }
    if (!error.empty()) return;

    // 100% native C++ sandbox built-ins (heavy namespaces installed lazily on first access).
    const builtins_native::BridgeHooks hooks{
        invokeBridgeAsync,
        invokeBridgeSync,
        invokeStreamOpen,
    };
    builtins_native::install(context, hooks);

    if (!options.bootstrap.empty()) {
      evaluateCached(options.bootstrap, "sandbox-helpers.js");
      if (!error.empty()) return;
    }
    builtins_native::hardenGlobals(context);

    std::string source;
    for (const auto& declaration : options.imports) source += declaration + "\n";
    source += "globalThis.__task = (async()=>{" + options.code +
              "\n})().then(value=>{globalThis.__runValue=value;globalThis.__runDone=true;},error=>{globalThis.__runError=String(error);globalThis.__runDone=true;});";
    ScopedValue compiled(context,
                         JS_Eval(context, source.c_str(), source.size(),
                                 "code-node.mjs", kQuickJsCompileModule));
    if (!JS_IsException(compiled.get()) && JS_ResolveModule(context, compiled.get()) >= 0) {
      loaderLocked = true;
      ScopedValue evaluated(context, JS_EvalFunction(context, compiled.release()));
      evaluation = JS_DupValue(context, evaluated.get());
      if (JS_IsException(evaluated.get())) error = pendingException(context);
    } else {
      error = pendingException(context);
    }
  }

  ~Session() {
    if (context) JS_FreeValue(context, evaluation);
    for (auto& [_, pair] : pending) {
      JS_FreeValue(context, pair.first);
      JS_FreeValue(context, pair.second);
    }
  }

  static SandboxValue makeFailure(const std::string& message) {
    SandboxValue::Object res;
    res.props.emplace_back("success", SandboxValue(false));
    res.props.emplace_back("error", SandboxValue(message));
    SandboxValue::Object wrapper;
    wrapper.props.emplace_back("done", SandboxValue(true));
    wrapper.props.emplace_back("result", SandboxValue(std::move(res)));
    return SandboxValue(std::move(wrapper));
  }

  SandboxValue stepValue() {
    enter();
    JSContext* jobContext = nullptr;
    while (error.empty() && events.empty() && JS_IsJobPending(runtime)) {
      if (interrupt(context, this)) {
        error = "Sandbox cancelled or deadline exceeded";
        break;
      }
      if (JS_ExecutePendingJob(runtime, &jobContext) < 0) {
        error = pendingException(jobContext);
      }
    }
    if (error.empty() && JS_PromiseState(context, evaluation) == JS_PROMISE_REJECTED) {
      ScopedValue reason(context, JS_PromiseResult(context, evaluation));
      error = text(context, reason.get());
    }
    if (!error.empty()) return makeFailure(error);

    if (!events.empty()) {
      auto ev = std::move(events.front());
      events.pop_front();
      if (ev.operation == "output" || ev.operation == "emit") {
        if (!ev.args.isArray()) {
          error = "Output names must be nonempty strings";
          return stepValue();
        }
        auto& items = std::get<SandboxValue::Array>(ev.args.storage).items;
        if (items.size() != 2 || !items[0].isString() || std::get<std::string>(items[0].storage).empty()) {
          error = "Output names must be nonempty strings";
          return stepValue();
        }
        const auto& outName = std::get<std::string>(items[0].storage);
        outputBytes += estimatedSize(items[1]);
        if (outputBytes > outputLimit || ++emitCalls > 10000) {
          error = "Sandbox output size or emit limit exceeded";
          return stepValue();
        }
        if (ev.operation == "output") {
          // Move the payload into outputs; the outer dispatcher only acks output() and never reads args[1].
          outputs[outName] = std::move(items[1]);
          items[1] = SandboxValue(nullptr);
        } else {
          emitted.emplace_back(outName, items[1]);
        }
      }
      if (ev.operation == "log" && logs.size() < 1000 && ev.args.isArray()) {
        const auto& items = std::get<SandboxValue::Array>(ev.args.storage).items;
        if (items.size() > 1) logs.push_back(items[1]);
      }
      SandboxValue::Object eventObj;
      eventObj.props.emplace_back("token", SandboxValue(double(ev.token)));
      eventObj.props.emplace_back("operation", SandboxValue(std::move(ev.operation)));
      eventObj.props.emplace_back("args", std::move(ev.args));
      SandboxValue::Object wrapper;
      wrapper.props.emplace_back("done", SandboxValue(false));
      wrapper.props.emplace_back("event", SandboxValue(std::move(eventObj)));
      return SandboxValue(std::move(wrapper));
    }

    ScopedValue global(context, JS_GetGlobalObject(context));
    ScopedValue doneVal(context, JS_GetPropertyStr(context, global.get(), "__runDone"));
    const bool finished = JS_ToBool(context, doneVal.get()) != 0;
    if (!finished && !pending.empty()) {
      SandboxValue::Object wrapper;
      wrapper.props.emplace_back("done", SandboxValue(false));
      wrapper.props.emplace_back("waiting", SandboxValue(true));
      return SandboxValue(std::move(wrapper));
    }
    if (!finished) return makeFailure("Sandbox promise did not settle");

    ScopedValue failure(context, JS_GetPropertyStr(context, global.get(), "__runError"));
    if (!JS_IsUndefined(failure.get())) return makeFailure(text(context, failure.get()));

    SandboxValue::Object res;
    try {
      ScopedValue runVal(context, JS_GetPropertyStr(context, global.get(), "__runValue"));
      auto extractedResult = JS_IsUndefined(runVal.get())
          ? SandboxValue(nullptr)
          : fromInner(context, runVal.get(), kMaxJsonDepth, outputLimit, "Sandbox result");

      ScopedValue stateVal(context, JS_GetPropertyStr(context, global.get(), "state"));
      bool hasState = !JS_IsUndefined(stateVal.get());
      SandboxValue extractedState;
      if (hasState) {
        extractedState = fromInner(context, stateVal.get(), kMaxJsonDepth, outputLimit, "Sandbox result");
        if (extractedState.isUndefined()) hasState = false;
      }

      SandboxValue::Object outputsObj;
      outputsObj.props.reserve(outputs.size());
      for (auto& [k, v] : outputs) outputsObj.props.emplace_back(k, std::move(v));
      outputs.clear();

      SandboxValue::Array emittedArr;
      emittedArr.items.reserve(emitted.size());
      for (auto& [name, val] : emitted) {
        SandboxValue::Object entry;
        entry.props.emplace_back("name", SandboxValue(std::move(name)));
        entry.props.emplace_back("value", std::move(val));
        emittedArr.items.emplace_back(std::move(entry));
      }
      emitted.clear();

      SandboxValue::Array logsArr;
      logsArr.items = std::move(logs);

      res.props.emplace_back("success", SandboxValue(true));
      res.props.emplace_back("result", std::move(extractedResult));
      res.props.emplace_back("outputs", SandboxValue(std::move(outputsObj)));
      res.props.emplace_back("emitted", SandboxValue(std::move(emittedArr)));
      res.props.emplace_back("logs", SandboxValue(std::move(logsArr)));
      if (hasState) res.props.emplace_back("state", std::move(extractedState));
    } catch (const std::exception& err) {
      return makeFailure(err.what());
    }

    SandboxValue finalResult(std::move(res));
    if (estimatedSize(finalResult) > outputLimit) {
      return makeFailure("Sandbox output size limit exceeded");
    }
    SandboxValue::Object wrapper;
    wrapper.props.emplace_back("done", SandboxValue(true));
    wrapper.props.emplace_back("result", std::move(finalResult));
    return SandboxValue(std::move(wrapper));
  }

  static JSValue makeFailureDirect(JSContext* outerCtx, const std::string& message) {
    ScopedValue res(outerCtx, JS_NewObject(outerCtx));
    if (JS_IsException(res.get())) throw std::runtime_error(pendingException(outerCtx));
    JS_DefinePropertyValueStr(outerCtx, res.get(), "success",
                              JS_NewBool(outerCtx, false),
                              kQuickJsEnumerableWritableConfigurable);
    JS_DefinePropertyValueStr(
        outerCtx, res.get(), "error",
        JS_NewStringLen(outerCtx, message.data(), message.size()),
        kQuickJsEnumerableWritableConfigurable);
    ScopedValue wrapper(outerCtx, JS_NewObject(outerCtx));
    if (JS_IsException(wrapper.get())) throw std::runtime_error(pendingException(outerCtx));
    JS_DefinePropertyValueStr(outerCtx, wrapper.get(), "done",
                              JS_NewBool(outerCtx, true),
                              kQuickJsEnumerableWritableConfigurable);
    JS_DefinePropertyValueStr(outerCtx, wrapper.get(), "result", res.release(),
                              kQuickJsEnumerableWritableConfigurable);
    return wrapper.release();
  }

  // Direct inner QuickJS -> outer QuickJS step (O4): bypasses SandboxValue and per-field QjsValue.
  js::Value stepDirect(js::Engine& en, JSContext* outerCtx) {
    enter();
    JSContext* jobContext = nullptr;
    while (error.empty() && events.empty() && JS_IsJobPending(runtime)) {
      if (interrupt(context, this)) {
        error = "Sandbox cancelled or deadline exceeded";
        break;
      }
      if (JS_ExecutePendingJob(runtime, &jobContext) < 0) {
        error = pendingException(jobContext);
      }
    }
    if (error.empty() && JS_PromiseState(context, evaluation) == JS_PROMISE_REJECTED) {
      ScopedValue reason(context, JS_PromiseResult(context, evaluation));
      error = text(context, reason.get());
    }
    if (!error.empty()) return js::quickJsWrapValue(en, makeFailureDirect(outerCtx, error));

    if (!events.empty()) {
      auto ev = std::move(events.front());
      events.pop_front();
      if (ev.operation == "output" || ev.operation == "emit") {
        if (!ev.args.isArray()) {
          error = "Output names must be nonempty strings";
          return stepDirect(en, outerCtx);
        }
        auto& items = std::get<SandboxValue::Array>(ev.args.storage).items;
        if (items.size() != 2 || !items[0].isString() || std::get<std::string>(items[0].storage).empty()) {
          error = "Output names must be nonempty strings";
          return stepDirect(en, outerCtx);
        }
        const auto& outName = std::get<std::string>(items[0].storage);
        outputBytes += estimatedSize(items[1]);
        if (outputBytes > outputLimit || ++emitCalls > 10000) {
          error = "Sandbox output size or emit limit exceeded";
          return stepDirect(en, outerCtx);
        }
        if (ev.operation == "output") {
          outputs[outName] = std::move(items[1]);
          items[1] = SandboxValue(nullptr);
        } else {
          emitted.emplace_back(outName, items[1]);
        }
      }
      if (ev.operation == "log" && logs.size() < 1000 && ev.args.isArray()) {
        const auto& items = std::get<SandboxValue::Array>(ev.args.storage).items;
        if (items.size() > 1) logs.push_back(items[1]);
      }
      ScopedValue eventObj(outerCtx, JS_NewObject(outerCtx));
      if (JS_IsException(eventObj.get())) throw std::runtime_error(pendingException(outerCtx));
      JS_DefinePropertyValueStr(outerCtx, eventObj.get(), "token",
                                JS_NewUint32(outerCtx, ev.token),
                                kQuickJsEnumerableWritableConfigurable);
      JS_DefinePropertyValueStr(
          outerCtx, eventObj.get(), "operation",
          JS_NewStringLen(outerCtx, ev.operation.data(), ev.operation.size()),
          kQuickJsEnumerableWritableConfigurable);
      JS_DefinePropertyValueStr(outerCtx, eventObj.get(), "args",
                                toOuterRaw(outerCtx, en, std::move(ev.args)),
                                kQuickJsEnumerableWritableConfigurable);
      ScopedValue wrapper(outerCtx, JS_NewObject(outerCtx));
      if (JS_IsException(wrapper.get())) throw std::runtime_error(pendingException(outerCtx));
      JS_DefinePropertyValueStr(outerCtx, wrapper.get(), "done",
                                JS_NewBool(outerCtx, false),
                                kQuickJsEnumerableWritableConfigurable);
      JS_DefinePropertyValueStr(outerCtx, wrapper.get(), "event",
                                eventObj.release(),
                                kQuickJsEnumerableWritableConfigurable);
      return js::quickJsWrapValue(en, wrapper.release());
    }

    ScopedValue global(context, JS_GetGlobalObject(context));
    ScopedValue doneVal(context, JS_GetPropertyStr(context, global.get(), "__runDone"));
    const bool finished = JS_ToBool(context, doneVal.get()) != 0;
    if (!finished && !pending.empty()) {
      ScopedValue wrapper(outerCtx, JS_NewObject(outerCtx));
      if (JS_IsException(wrapper.get())) throw std::runtime_error(pendingException(outerCtx));
      JS_DefinePropertyValueStr(outerCtx, wrapper.get(), "done",
                                JS_NewBool(outerCtx, false),
                                kQuickJsEnumerableWritableConfigurable);
      JS_DefinePropertyValueStr(outerCtx, wrapper.get(), "waiting",
                                JS_NewBool(outerCtx, true),
                                kQuickJsEnumerableWritableConfigurable);
      return js::quickJsWrapValue(en, wrapper.release());
    }
    if (!finished) return js::quickJsWrapValue(en, makeFailureDirect(outerCtx, "Sandbox promise did not settle"));

    ScopedValue failure(context, JS_GetPropertyStr(context, global.get(), "__runError"));
    if (!JS_IsUndefined(failure.get())) {
      return js::quickJsWrapValue(en, makeFailureDirect(outerCtx, text(context, failure.get())));
    }

    // Track total estimated bytes across result, state, outputs, emitted, and logs
    // to enforce the exact same outputLimit invariant as stepValue().
    size_t totalBytes = 64; // fixed wrapper keys ("success", "result", "outputs", "emitted", "logs")
    ScopedValue res(outerCtx, JS_NewObject(outerCtx));
    if (JS_IsException(res.get())) throw std::runtime_error(pendingException(outerCtx));
    try {
      ScopedValue runVal(context, JS_GetPropertyStr(context, global.get(), "__runValue"));
      ScopedValue outerResult(outerCtx, JS_NULL);
      if (!JS_IsUndefined(runVal.get())) {
        DirectTranscodeContext tc(context, outerCtx, /*o2i=*/false,
                                  kMaxJsonDepth, outputLimit, "Sandbox result");
        JSValue converted = tc.transcode(runVal.get(), 0);
        if (JS_IsUndefined(converted)) {
          totalBytes += 4;
          outerResult = ScopedValue(outerCtx, JS_NULL);
        } else {
          totalBytes += tc.bytesUsed();
          outerResult = ScopedValue(outerCtx, converted);
        }
      } else {
        totalBytes += 4;
      }

      ScopedValue stateVal(context, JS_GetPropertyStr(context, global.get(), "state"));
      bool hasState = !JS_IsUndefined(stateVal.get());
      ScopedValue outerState(outerCtx, JS_UNDEFINED);
      if (hasState) {
        DirectTranscodeContext tc(context, outerCtx, /*o2i=*/false,
                                  kMaxJsonDepth, outputLimit, "Sandbox result");
        JSValue converted = tc.transcode(stateVal.get(), 0);
        if (JS_IsUndefined(converted)) {
          hasState = false;
        } else {
          totalBytes += 9 + tc.bytesUsed();
          outerState = ScopedValue(outerCtx, converted);
        }
      }

      ScopedValue outputsObj(outerCtx, JS_NewObject(outerCtx));
      if (JS_IsException(outputsObj.get())) throw std::runtime_error(pendingException(outerCtx));
      for (auto& [k, v] : outputs) {
        totalBytes += k.size() + estimatedSize(v) + 4;
        if (JS_DefinePropertyValueStr(outerCtx, outputsObj.get(), k.c_str(),
                                      toOuterRaw(outerCtx, en, std::move(v)),
                                      kQuickJsEnumerableWritableConfigurable) <
            0) {
          throw std::runtime_error(pendingException(outerCtx));
        }
      }
      outputs.clear();

      ScopedValue emittedArr(outerCtx, JS_NewArray(outerCtx));
      if (JS_IsException(emittedArr.get())) throw std::runtime_error(pendingException(outerCtx));
      for (size_t i = 0; i < emitted.size(); ++i) {
        auto& [name, val] = emitted[i];
        totalBytes += name.size() + estimatedSize(val) + 24;
        ScopedValue entry(outerCtx, JS_NewObject(outerCtx));
        if (JS_IsException(entry.get())) throw std::runtime_error(pendingException(outerCtx));
        JS_DefinePropertyValueStr(
            outerCtx, entry.get(), "name",
            JS_NewStringLen(outerCtx, name.data(), name.size()),
            kQuickJsEnumerableWritableConfigurable);
        JS_DefinePropertyValueStr(outerCtx, entry.get(), "value",
                                  toOuterRaw(outerCtx, en, std::move(val)),
                                  kQuickJsEnumerableWritableConfigurable);
        if (JS_DefinePropertyValueUint32(
                outerCtx, emittedArr.get(), uint32_t(i), entry.release(),
                kQuickJsEnumerableWritableConfigurable) < 0) {
          throw std::runtime_error(pendingException(outerCtx));
        }
      }
      emitted.clear();

      ScopedValue logsArr(outerCtx, JS_NewArray(outerCtx));
      if (JS_IsException(logsArr.get())) throw std::runtime_error(pendingException(outerCtx));
      for (size_t i = 0; i < logs.size(); ++i) {
        totalBytes += estimatedSize(logs[i]) + 1;
        if (JS_DefinePropertyValueUint32(
                outerCtx, logsArr.get(), uint32_t(i),
                toOuterRaw(outerCtx, en, std::move(logs[i])),
                kQuickJsEnumerableWritableConfigurable) < 0) {
          throw std::runtime_error(pendingException(outerCtx));
        }
      }
      logs.clear();

      if (totalBytes > outputLimit) {
        return js::quickJsWrapValue(en, makeFailureDirect(outerCtx, "Sandbox output size limit exceeded"));
      }

      JS_DefinePropertyValueStr(outerCtx, res.get(), "success",
                                JS_NewBool(outerCtx, true),
                                kQuickJsEnumerableWritableConfigurable);
      JS_DefinePropertyValueStr(outerCtx, res.get(), "result",
                                outerResult.release(),
                                kQuickJsEnumerableWritableConfigurable);
      JS_DefinePropertyValueStr(outerCtx, res.get(), "outputs",
                                outputsObj.release(),
                                kQuickJsEnumerableWritableConfigurable);
      JS_DefinePropertyValueStr(outerCtx, res.get(), "emitted",
                                emittedArr.release(),
                                kQuickJsEnumerableWritableConfigurable);
      JS_DefinePropertyValueStr(outerCtx, res.get(), "logs", logsArr.release(),
                                kQuickJsEnumerableWritableConfigurable);
      if (hasState) {
        JS_DefinePropertyValueStr(outerCtx, res.get(), "state",
                                  outerState.release(),
                                  kQuickJsEnumerableWritableConfigurable);
      }
    } catch (const std::exception& err) {
      return js::quickJsWrapValue(en, makeFailureDirect(outerCtx, err.what()));
    }

    ScopedValue wrapper(outerCtx, JS_NewObject(outerCtx));
    if (JS_IsException(wrapper.get())) throw std::runtime_error(pendingException(outerCtx));
    JS_DefinePropertyValueStr(outerCtx, wrapper.get(), "done",
                              JS_NewBool(outerCtx, true),
                              kQuickJsEnumerableWritableConfigurable);
    JS_DefinePropertyValueStr(outerCtx, wrapper.get(), "result", res.release(),
                              kQuickJsEnumerableWritableConfigurable);
    return js::quickJsWrapValue(en, wrapper.release());
  }

  void resumeDirect(unsigned token, js::Engine& en, JSContext* outerCtx,
                    JSValueConst outerVal, bool failed, bool transfer = false) {
    enter();
    const auto it = pending.find(token);
    if (it == pending.end()) throw std::runtime_error("Unknown sandbox bridge token");
    if (inputWaits.erase(token) && inputWaits.empty()) deadline += Clock::now() - suspendedAt;
    DirectTranscodeContext tc(outerCtx, context, /*o2i=*/true, kMaxJsonDepth,
                              kMaxBridgeBytes, "Sandbox response", &en,
                              &externalMemory, transfer);
    ScopedValue value(context, tc.transcode(outerVal, 0));
    JSValue arg = value.get();
    ScopedValue returned(context, JS_Call(context, failed ? it->second.second : it->second.first,
                                          JS_UNDEFINED, 1, &arg));
    JS_FreeValue(context, it->second.first);
    JS_FreeValue(context, it->second.second);
    pending.erase(it);
  }

  void resumeValue(unsigned token, SandboxValue result, bool failed) {
    enter();
    const auto it = pending.find(token);
    if (it == pending.end()) throw std::runtime_error("Unknown sandbox bridge token");
    if (inputWaits.erase(token) && inputWaits.empty()) deadline += Clock::now() - suspendedAt;
    if (estimatedSize(result) > kMaxBridgeBytes)
      throw std::runtime_error("Sandbox response size limit exceeded");
    ScopedValue value(context, toInner(context, std::move(result), &externalMemory));
    JSValue arg = value.get();
    ScopedValue returned(context, JS_Call(context, failed ? it->second.second : it->second.first,
                                          JS_UNDEFINED, 1, &arg));
    JS_FreeValue(context, it->second.first);
    JS_FreeValue(context, it->second.second);
    pending.erase(it);
  }
};
} // namespace

bool builtins_native::pollBytesInterrupt(JSContext* ctx) {
  auto* session = static_cast<Session*>(JS_GetContextOpaque(ctx));
  if (session && Session::interrupt(ctx, session)) {
    JS_ThrowInternalError(ctx, "interrupted");
    return false;
  }
  return true;
}

void installSandboxSessions(js::Engine& engine, const js::Value& object, std::function<bool()> cancelled) {
  // native-rules #1: state shared by several host functions (start/step/stepValue/resume/resumeValue/close)
  auto sessions = std::make_shared<std::map<unsigned, std::unique_ptr<Session>>>();
  auto next = std::make_shared<unsigned>(0);
  engine.addRunCleanup([weak = std::weak_ptr(sessions)] {
    if (auto active = weak.lock()) active->clear();
  });

  engine.set(object, "start", engine.function("start", 1, [sessions, next, cancelled](js::Engine& en, const std::vector<js::Value>& args) {
    if (args.empty() || sessions->size() >= 8) throw std::runtime_error("Sandbox session limit exceeded");
    const bool directMode = !en.isString(args[0]);
    std::function<bool(const std::string&)> open;
    if (args.size() > 1 && en.isFunction(args[1])) {
      auto callback = args[1];
      // native-rules #12: stored callback captures an Engine reference and runs later on the same worker thread
      open = [&en, callback](const std::string& name) {
        return en.toBoolean(en.call(callback, en.undefined(), {en.string(name)}));
      };
    }
    std::function<SandboxValue(const std::string&, SandboxValue)> syncFn;
    if (args.size() > 2 && en.isFunction(args[2])) {
      auto callback = args[2];
      if (directMode) {
        syncFn = [&en, callback](const std::string& name, SandboxValue payload) {
          auto out = en.call(callback, en.undefined(), {en.string(name), toEngine(en, std::move(payload))});
          return fromEngine(en, out, kMaxJsonDepth, kMaxBridgeBytes, "Synchronous bridge response");
        };
      } else {
        syncFn = [&en, callback](const std::string& name, SandboxValue payload) {
          auto encoded = en.toString(en.call(callback, en.undefined(),
                                             {en.string(name), en.string(toJson(payload).dump())}));
          size_t budget = kMaxBridgeBytes;
          return fromJson(parseBounded(encoded, "Synchronous bridge response"),
                          0, kMaxJsonDepth, budget, "Synchronous bridge response");
        };
      }
    }
    // The globals option sits one level inside the options object in legacy JSON mode.
    JSContext* outerCtx = directMode ? js::quickJsContext(en) : nullptr;
    SessionOptions parsed = directMode
        ? optionsFromEngine(en, args[0], /*extractGlobals=*/outerCtx == nullptr)
        : optionsFromJson(parseBounded(en.toString(args[0]), "Sandbox options", kMaxJsonDepth + 1));
    ScopedValue outerGlobals;
    if (outerCtx) {
      JSValueConst rawOpts = js::quickJsRawValue(en, args[0]);
      JSAtom globalsAtom = JS_NewAtom(outerCtx, "globals");
      const int hasG = JS_GetOwnProperty(outerCtx, nullptr, rawOpts, globalsAtom);
      if (hasG > 0) {
        outerGlobals = ScopedValue(outerCtx, JS_GetProperty(outerCtx, rawOpts, globalsAtom));
      }
      JS_FreeAtom(outerCtx, globalsAtom);
      if (hasG < 0 || JS_IsException(outerGlobals.get())) {
        throw std::runtime_error(pendingException(outerCtx));
      }
    }
    const auto id = ++*next;
    sessions->emplace(id, std::make_unique<Session>(
        std::move(parsed), cancelled, std::move(open), std::move(syncFn),
        outerCtx, outerGlobals.get()));
    return en.number(id);
  }));

  // Legacy JSON-string step() retained for C++ tests and external callers.
  engine.set(object, "step", engine.function("step", 1, [sessions](js::Engine& en, const std::vector<js::Value>& args) {
    const auto id = idArg(en, args.at(0));
    return en.string(toJson(sessions->at(id)->stepValue()).dump());
  }));

  // Direct zero-JSON / zero-base64 stepValue() returning native outer JS values.
  engine.set(object, "stepValue", engine.function("stepValue", 1, [sessions](js::Engine& en, const std::vector<js::Value>& args) {
    const auto id = idArg(en, args.at(0));
    if (JSContext* outerCtx = js::quickJsContext(en)) {
      return sessions->at(id)->stepDirect(en, outerCtx);
    }
    return toEngine(en, sessions->at(id)->stepValue());
  }));

  // Legacy JSON-string resume() retained for C++ tests and external callers.
  engine.set(object, "resume", engine.function("resume", 4, [sessions](js::Engine& en, const std::vector<js::Value>& args) {
    const auto id = idArg(en, args.at(0));
    const auto token = idArg(en, args.at(1));
    const auto encoded = en.toString(args.at(2));
    if (encoded.size() > kMaxBridgeBytes) throw std::runtime_error("Sandbox response size limit exceeded");
    auto parsed = parseBounded(encoded, "Sandbox resume result");
    size_t budget = kMaxBridgeBytes;
    auto value = fromJson(parsed, 0, kMaxJsonDepth, budget, "Sandbox resume result");
    sessions->at(id)->resumeValue(token, std::move(value), en.toBoolean(args.at(3)));
    return en.undefined();
  }));

  // Direct zero-JSON / zero-base64 resumeValue() accepting live outer JS values.
  engine.set(object, "resumeValue", engine.function("resumeValue", 4, [sessions](js::Engine& en, const std::vector<js::Value>& args) {
    const auto id = idArg(en, args.at(0));
    const auto token = idArg(en, args.at(1));
    const bool transfer = args.size() > 4 && en.toBoolean(args.at(4));
    if (JSContext* outerCtx = js::quickJsContext(en)) {
      sessions->at(id)->resumeDirect(token, en, outerCtx, js::quickJsRawValue(en, args.at(2)),
                                     en.toBoolean(args.at(3)), transfer);
      return en.undefined();
    }
    auto value = fromEngine(en, args.at(2), kMaxJsonDepth, kMaxBridgeBytes, "Sandbox resume result");
    sessions->at(id)->resumeValue(token, std::move(value), en.toBoolean(args.at(3)));
    return en.undefined();
  }));

  engine.set(object, "close", engine.function("close", 1, [sessions](js::Engine& en, const std::vector<js::Value>& args) {
    sessions->erase(idArg(en, args.at(0)));
    return en.undefined();
  }));
}
} // namespace gr::host
