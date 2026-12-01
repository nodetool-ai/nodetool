#include "QuickJsBackend.h"
#include "EmbeddedCommands.h"
#include "NativeGameJsonCodec.h"
#include "ScriptHost.h"
#include "ScriptLimits.h"
#include "document/Schema.h"
extern "C" {
#include <quickjs.h>
void JS_ResetInterruptCounter(JSContext *ctx);
}
#include <algorithm>
#include <charconv>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace nodetool::game {
namespace {

constexpr std::size_t MAX_INPUT_BYTES = kMaxScriptInputBytes;
constexpr std::size_t MAX_SOURCE_BYTES = kMaxScriptSourceBytes;
constexpr std::size_t MAX_WORLD_ENTITY_BYTES = kMaxWorldEntityBytes;
constexpr std::size_t MAX_SAVE_DATA_BYTES = kMaxSaveDataBytes;
constexpr std::size_t MAX_SAVE_DATA_KEYS = kMaxSaveDataKeys;
constexpr std::size_t MAX_SAVE_DATA_DEPTH = kMaxSaveDataDepth;
constexpr std::size_t MAX_JSON_DEPTH = kMaxScriptJsonDepth;
constexpr std::size_t MAX_REALMS = kMaxScriptRealms;
constexpr std::size_t GUEST_MEMORY_BYTES = kScriptGuestMemoryBytes;
constexpr double MAX_SAFE_INTEGER = kScriptMaxSafeInteger;

constexpr std::string_view kQuickJsCompilerVersion = "quickjs-2025-09-13";
constexpr std::string_view kQuickJsCompileOptions = "expr-strict-check+arrow-factory";
constexpr std::string_view kQuickJsGuestAbi = "nodetool-game-js-abi-v1";

ScriptCacheKey makeQuickJsCacheKey(std::string_view source) {
  return ScriptCacheKey::make(source, ScriptLanguage::Js, kQuickJsCompilerVersion,
                              kQuickJsCompileOptions, kQuickJsGuestAbi);
}

struct RuntimeDeleter {
  void operator()(JSRuntime *value) const noexcept { JS_FreeRuntime(value); }
};
struct ContextDeleter {
  void operator()(JSContext *value) const noexcept { JS_FreeContext(value); }
};

class Value {
public:
  Value(JSContext *context, JSValue value) noexcept : context_(context), value_(value) {}
  ~Value() {
    if (context_) {
      JS_FreeValue(context_, value_);
    }
  }
  Value(const Value &) = delete;
  Value &operator=(const Value &) = delete;
  Value(Value &&other) noexcept : context_(other.context_), value_(other.value_) {
    other.context_ = nullptr;
    other.value_ = JS_UNDEFINED;
  }
  Value &operator=(Value &&other) noexcept {
    if (this != &other) {
      if (context_) {
        JS_FreeValue(context_, value_);
      }
      context_ = other.context_;
      value_ = other.value_;
      other.context_ = nullptr;
      other.value_ = JS_UNDEFINED;
    }
    return *this;
  }

  JSValueConst get() const noexcept { return value_; }
  JSValue release() noexcept {
    JSValue out = value_;
    context_ = nullptr;
    value_ = JS_UNDEFINED;
    return out;
  }

private:
  JSContext *context_;
  JSValue value_;
};

class PropertyEnumGuard {
public:
  PropertyEnumGuard(JSContext *ctx, JSPropertyEnum *tab, uint32_t len) noexcept
      : ctx_(ctx), tab_(tab), len_(len) {}
  ~PropertyEnumGuard() {
    if (tab_) {
      JS_FreePropertyEnum(ctx_, tab_, len_);
    }
  }
  PropertyEnumGuard(const PropertyEnumGuard &) = delete;
  PropertyEnumGuard &operator=(const PropertyEnumGuard &) = delete;

  JSPropertyEnum *data() const noexcept { return tab_; }
  uint32_t size() const noexcept { return len_; }

private:
  JSContext *ctx_;
  JSPropertyEnum *tab_;
  uint32_t len_;
};

class CStringGuard {
public:
  CStringGuard(JSContext *ctx, const char *ptr, std::size_t len) noexcept
      : ctx_(ctx), ptr_(ptr), len_(len) {}
  ~CStringGuard() {
    if (ptr_) {
      JS_FreeCString(ctx_, ptr_);
    }
  }
  CStringGuard(const CStringGuard &) = delete;
  CStringGuard &operator=(const CStringGuard &) = delete;

  explicit operator bool() const noexcept { return ptr_ != nullptr; }
  std::string_view view() const noexcept {
    return ptr_ ? std::string_view(ptr_, len_) : std::string_view{};
  }

private:
  JSContext *ctx_;
  const char *ptr_;
  std::size_t len_;
};

class OpaqueScopeGuard {
public:
  OpaqueScopeGuard(JSContext *ctx, void *opaque) noexcept : ctx_(ctx) {
    JS_SetContextOpaque(ctx_, opaque);
  }
  ~OpaqueScopeGuard() {
    if (ctx_) {
      JS_SetContextOpaque(ctx_, nullptr);
    }
  }
  OpaqueScopeGuard(const OpaqueScopeGuard &) = delete;
  OpaqueScopeGuard &operator=(const OpaqueScopeGuard &) = delete;

private:
  JSContext *ctx_;
};

// Cached JSAtom keys initialized once per Realm (JSContext) and freed before JS_FreeContext.
#define SCRIPT_HOST_ATOMS(X)                                                                       \
  X(a)                                                                                             \
  X(actions)                                                                                       \
  X(align)                                                                                         \
  X(alphaCutoff)                                                                                   \
  X(alphaMode)                                                                                     \
  X(amount)                                                                                        \
  X(angle)                                                                                         \
  X(angularVelocity)                                                                               \
  X(animation)                                                                                     \
  X(animationTick)                                                                                 \
  X(animator)                                                                                      \
  X(animator3d)                                                                                    \
  X(assetId)                                                                                       \
  X(assetIds)                                                                                      \
  X(at)                                                                                            \
  X(b)                                                                                             \
  X(behavior)                                                                                      \
  X(behaviorId)                                                                                    \
  X(behaviors)                                                                                     \
  X(blend)                                                                                         \
  X(body)                                                                                          \
  X(body2d)                                                                                        \
  X(bursts)                                                                                        \
  X(bus)                                                                                           \
  X(camera)                                                                                        \
  X(camera2d)                                                                                      \
  X(camera3d)                                                                                      \
  X(cameraRelative)                                                                                \
  X(castShadow)                                                                                    \
  X(category)                                                                                      \
  X(character)                                                                                     \
  X(clip)                                                                                          \
  X(clips)                                                                                         \
  X(collectible)                                                                                   \
  X(collider)                                                                                      \
  X(collider2d)                                                                                    \
  X(color)                                                                                         \
  X(colorOverLifetime)                                                                             \
  X(contacts)                                                                                      \
  X(count)                                                                                         \
  X(cycles)                                                                                        \
  X(data)                                                                                          \
  X(decal3d)                                                                                       \
  X(decay)                                                                                         \
  X(destroy)                                                                                       \
  X(dimension)                                                                                     \
  X(direction)                                                                                     \
  X(distance)                                                                                      \
  X(down)                                                                                          \
  X(drag)                                                                                          \
  X(duration)                                                                                      \
  X(emissive)                                                                                      \
  X(emitter)                                                                                       \
  X(emitters)                                                                                      \
  X(entity)                                                                                        \
  X(entityId)                                                                                      \
  X(events)                                                                                        \
  X(every)                                                                                         \
  X(faceMotion)                                                                                    \
  X(falloff)                                                                                       \
  X(far)                                                                                           \
  X(flipX)                                                                                         \
  X(forward)                                                                                       \
  X(fov)                                                                                           \
  X(fraction)                                                                                      \
  X(frame)                                                                                         \
  X(frames)                                                                                        \
  X(fromSurface)                                                                                   \
  X(gameplay)                                                                                      \
  X(gravity)                                                                                       \
  X(gravityScale)                                                                                  \
  X(grounded)                                                                                      \
  X(halfExtents)                                                                                   \
  X(halfHeight)                                                                                    \
  X(health)                                                                                        \
  X(height)                                                                                        \
  X(hit)                                                                                           \
  X(hooks)                                                                                         \
  X(id)                                                                                            \
  X(impulse)                                                                                       \
  X(indices)                                                                                       \
  X(initialClip)                                                                                   \
  X(input)                                                                                         \
  X(intensity)                                                                                     \
  X(interval)                                                                                      \
  X(jump)                                                                                          \
  X(jumpSpeed)                                                                                     \
  X(kind)                                                                                          \
  X(lateUpdate)                                                                                    \
  X(layer)                                                                                         \
  X(left)                                                                                          \
  X(length)                                                                                        \
  X(lifecycle)                                                                                     \
  X(lifetime)                                                                                      \
  X(lifetimeTicks)                                                                                 \
  X(light2d)                                                                                       \
  X(light3d)                                                                                       \
  X(limits)                                                                                        \
  X(loaded)                                                                                        \
  X(look)                                                                                          \
  X(loop)                                                                                          \
  X(mask)                                                                                          \
  X(mass)                                                                                          \
  X(material)                                                                                      \
  X(max)                                                                                           \
  X(maxCommands)                                                                                   \
  X(maxDistance)                                                                                   \
  X(maxParticles)                                                                                  \
  X(maxSlopeDegrees)                                                                               \
  X(maxStateBytes)                                                                                 \
  X(maxTickMs)                                                                                     \
  X(maxTimers)                                                                                     \
  X(metalness)                                                                                     \
  X(min)                                                                                           \
  X(move)                                                                                          \
  X(music)                                                                                         \
  X(name)                                                                                          \
  X(near)                                                                                          \
  X(normal)                                                                                        \
  X(normalX)                                                                                       \
  X(normalY)                                                                                       \
  X(offset)                                                                                        \
  X(oneWay)                                                                                        \
  X(opacity)                                                                                       \
  X(opacityOverLifetime)                                                                           \
  X(origin)                                                                                        \
  X(ownerId)                                                                                       \
  X(parentId)                                                                                      \
  X(particles)                                                                                     \
  X(phase)                                                                                         \
  X(pitch)                                                                                         \
  X(playOnStart)                                                                                   \
  X(playbackRate)                                                                                  \
  X(position)                                                                                      \
  X(prefabId)                                                                                      \
  X(prefabOverrides)                                                                               \
  X(projection)                                                                                    \
  X(props)                                                                                         \
  X(queryId)                                                                                       \
  X(queryResults)                                                                                  \
  X(radius)                                                                                        \
  X(range)                                                                                         \
  X(rate)                                                                                          \
  X(receiveShadow)                                                                                 \
  X(receiverId)                                                                                    \
  X(render)                                                                                        \
  X(renderOrder)                                                                                   \
  X(right)                                                                                         \
  X(rngState)                                                                                      \
  X(rotation)                                                                                      \
  X(roughness)                                                                                     \
  X(runtimeAge)                                                                                    \
  X(scale)                                                                                         \
  X(scaleX)                                                                                        \
  X(scaleY)                                                                                        \
  X(sceneEnter)                                                                                    \
  X(sceneId)                                                                                       \
  X(scope)                                                                                         \
  X(scoreValue)                                                                                    \
  X(scriptId)                                                                                      \
  X(sensor)                                                                                        \
  X(shadowBias)                                                                                    \
  X(shadowNormalBias)                                                                              \
  X(shape)                                                                                         \
  X(size)                                                                                          \
  X(sizeOverLifetime)                                                                              \
  X(slot)                                                                                          \
  X(softness)                                                                                      \
  X(solid)                                                                                         \
  X(space)                                                                                         \
  X(spawnTick)                                                                                     \
  X(speed)                                                                                         \
  X(speedScale)                                                                                    \
  X(sprite)                                                                                        \
  X(start)                                                                                         \
  X(started)                                                                                       \
  X(state)                                                                                         \
  X(stepHeight)                                                                                    \
  X(t)                                                                                             \
  X(target)                                                                                        \
  X(text)                                                                                          \
  X(tick)                                                                                          \
  X(ticksPerFrame)                                                                                 \
  X(tilemap)                                                                                       \
  X(tiles)                                                                                         \
  X(time)                                                                                          \
  X(timers)                                                                                        \
  X(tint)                                                                                          \
  X(toJSON)                                                                                        \
  X(touching)                                                                                      \
  X(transform)                                                                                     \
  X(type)                                                                                          \
  X(unlit)                                                                                         \
  X(up)                                                                                            \
  X(validateOnly)                                                                                  \
  X(value)                                                                                         \
  X(velocity)                                                                                      \
  X(vertices)                                                                                      \
  X(visible)                                                                                       \
  X(visual)                                                                                        \
  X(visualOverride)                                                                                \
  X(voiceId)                                                                                       \
  X(volume)                                                                                        \
  X(width)                                                                                         \
  X(x)                                                                                             \
  X(y)                                                                                             \
  X(yaw)                                                                                           \
  X(z)                                                                                             \
  X(zoom)

struct AtomCache {
#define DECLARE_ATOM(name) JSAtom name = JS_ATOM_NULL;
  SCRIPT_HOST_ATOMS(DECLARE_ATOM)
#undef DECLARE_ATOM

  void init(JSContext *ctx) noexcept {
#define INIT_ATOM(name) name = JS_NewAtom(ctx, #name);
    SCRIPT_HOST_ATOMS(INIT_ATOM)
#undef INIT_ATOM
  }
  void free(JSContext *ctx) noexcept {
#define FREE_ATOM(name)                                                                            \
  if ((name) != JS_ATOM_NULL) {                                                                    \
    JS_FreeAtom(ctx, (name));                                                                      \
    (name) = JS_ATOM_NULL;                                                                         \
  }
    SCRIPT_HOST_ATOMS(FREE_ATOM)
#undef FREE_ATOM
  }
};

struct Budget {
  std::uint64_t interrupts = 0;
  std::uint64_t maxInterrupts = 1;
  std::uint64_t tickRemainingInterrupts = std::numeric_limits<std::uint64_t>::max();
  std::chrono::steady_clock::time_point watchdogDeadline{};
  bool exceeded = false;
  bool tickExceeded = false;
  bool watchdogExceeded = false;
  bool cancelled = false;
};

int interrupt(JSRuntime *, void *opaque) noexcept {
  auto &budget = *static_cast<Budget *>(opaque);
  try {
    checkCancellation();
  } catch (...) {
    budget.cancelled = true;
    return 1;
  }
  ++budget.interrupts;
  if (budget.interrupts == 1) {
    budget.watchdogDeadline = std::chrono::steady_clock::now() +
                              std::chrono::milliseconds(ScriptHost::kWatchdogTimeoutMs);
  }
  if (budget.interrupts >= budget.maxInterrupts) {
    budget.exceeded = true;
    return 1;
  }
  if (budget.interrupts >= budget.tickRemainingInterrupts) {
    budget.tickExceeded = true;
    return 1;
  }
  if ((budget.interrupts & 15U) == 0U &&
      std::chrono::steady_clock::now() >= budget.watchdogDeadline) {
    budget.watchdogExceeded = true;
    return 1;
  }
  return 0;
}

// Distinguishes a guest exception, after which only its realm is discarded, from runtime faults.
struct GuestError : Error {
  explicit GuestError(Error err) : Error(std::move(err)) {}
};

Error withDetails(Error err, std::string details) {
  err.details = schema::OpaqueJson{std::move(details)};
  return err;
}

struct CallContext {
  const ScriptWorld *world = nullptr;
  const AtomCache *atoms = nullptr;
  bool is2D = false;
  std::string scriptId;
  std::size_t maxCommands = 128;
  std::vector<ScriptCommandVariant> commands;
  std::vector<std::string> logs;
  std::optional<Error> commandError;
  bool commandErrorIsGuest = true;
};

std::string stringOf(JSContext *context, JSValueConst value) {
  std::size_t length = 0;
  const char *text = JS_ToCStringLen(context, &length, value);
  if (!text) {
    return "JavaScript exception (message unavailable)";
  }
  if (length > MAX_INPUT_BYTES) {
    JS_FreeCString(context, text);
    throw Error("SCRIPT_LIMIT", "Script serialized output exceeds byte budget");
  }
  std::string result(text, length);
  JS_FreeCString(context, text);
  return result;
}

bool isValidIdentifier(std::string_view text) noexcept {
  if (text.empty() || text.size() > 128) {
    return false;
  }
  const auto isAlnum = [](unsigned char c) noexcept {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
  };
  if (!isAlnum(static_cast<unsigned char>(text[0]))) {
    return false;
  }
  for (std::size_t i = 1; i < text.size(); ++i) {
    const auto c = static_cast<unsigned char>(text[i]);
    if (!isAlnum(c) && c != ':' && c != '_' && c != '-') {
      return false;
    }
  }
  return true;
}

bool isValidSaveSlotString(std::string_view text) noexcept {
  if (text.empty() || text.size() > 32) {
    return false;
  }
  for (const char ch : text) {
    const auto c = static_cast<unsigned char>(ch);
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' ||
          c == '-')) {
      return false;
    }
  }
  return true;
}

std::size_t utf16Length(std::string_view text) noexcept {
  std::size_t length = 0;
  for (const char ch : text) {
    const auto c = static_cast<unsigned char>(ch);
    if ((c & 0xc0U) != 0x80U) {
      length += c >= 0xf0U ? 2U : 1U;
    }
  }
  return length;
}

bool isPlainObject(JSContext *ctx, JSValueConst val) noexcept {
  return JS_IsObject(val) && JS_IsArray(ctx, val) == 0 && !JS_IsFunction(ctx, val);
}

// --- Direct JSValue construction helpers ---

inline bool defineProp(JSContext *ctx, JSValueConst obj, JSAtom atom, JSValue val,
                       bool frozen) noexcept {
  if (JS_IsException(val)) {
    return false;
  }
  const int flags = frozen ? JS_PROP_ENUMERABLE : JS_PROP_C_W_E;
  return JS_DefinePropertyValue(ctx, obj, atom, val, flags) >= 0;
}

inline bool definePropStr(JSContext *ctx, JSValueConst obj, const char *key, JSValue val,
                          bool frozen) noexcept {
  if (JS_IsException(val)) {
    return false;
  }
  const int flags = frozen ? JS_PROP_ENUMERABLE : JS_PROP_C_W_E;
  return JS_DefinePropertyValueStr(ctx, obj, key, val, flags) >= 0;
}

inline bool defineElem(JSContext *ctx, JSValueConst arr, uint32_t idx, JSValue val,
                       bool frozen) noexcept {
  if (JS_IsException(val)) {
    return false;
  }
  const int flags = frozen ? JS_PROP_ENUMERABLE : JS_PROP_C_W_E;
  return JS_DefinePropertyValueUint32(ctx, arr, idx, val, flags) >= 0;
}

inline bool freezeObject(JSContext *ctx, JSValueConst obj) noexcept {
  return JS_PreventExtensions(ctx, obj) >= 0;
}

inline bool freezeArray(JSContext *ctx, const AtomCache &atoms, JSValueConst arr) noexcept {
  Value lenVal(ctx, JS_GetProperty(ctx, arr, atoms.length));
  int64_t count = 0;
  if (JS_IsException(lenVal.get()) || JS_ToInt64(ctx, &count, lenVal.get()) < 0) {
    return false;
  }
  if (JS_PreventExtensions(ctx, arr) < 0) {
    return false;
  }
  if (JS_DefineProperty(ctx, arr, atoms.length, JS_UNDEFINED, JS_UNDEFINED, JS_UNDEFINED,
                        JS_PROP_THROW | JS_PROP_HAS_CONFIGURABLE | JS_PROP_HAS_WRITABLE) < 0) {
    return false;
  }
  for (int64_t i = 0; i < count; ++i) {
    const JSAtom idxAtom = JS_NewAtomUInt32(ctx, static_cast<uint32_t>(i));
    const int rc =
        JS_DefineProperty(ctx, arr, idxAtom, JS_UNDEFINED, JS_UNDEFINED, JS_UNDEFINED,
                          JS_PROP_THROW | JS_PROP_HAS_CONFIGURABLE | JS_PROP_HAS_WRITABLE);
    JS_FreeAtom(ctx, idxAtom);
    if (rc < 0) {
      return false;
    }
  }
  return true;
}

bool deepFreezeValue(JSContext *ctx, JSValueConst val, int depth = 0) noexcept {
  if (!JS_IsObject(val) || depth > 128) {
    return true;
  }
  if (JS_PreventExtensions(ctx, val) < 0) {
    return false;
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_SYMBOL_MASK) < 0) {
    return false;
  }
  PropertyEnumGuard guard(ctx, tab, len);
  for (uint32_t i = 0; i < len; ++i) {
    const JSAtom atom = tab[i].atom;
    JSPropertyDescriptor desc{};
    const int res = JS_GetOwnProperty(ctx, &desc, val, atom);
    if (res < 0) {
      return false;
    }
    if (res > 0) {
      const auto flags = static_cast<unsigned int>(desc.flags);
      unsigned int descFlags = static_cast<unsigned int>(JS_PROP_THROW) |
                               static_cast<unsigned int>(JS_PROP_HAS_CONFIGURABLE);
      if ((flags & static_cast<unsigned int>(JS_PROP_GETSET)) == 0U &&
          (flags & static_cast<unsigned int>(JS_PROP_WRITABLE)) != 0U) {
        descFlags |= static_cast<unsigned int>(JS_PROP_HAS_WRITABLE);
      }
      const bool isDataObj =
          (flags & static_cast<unsigned int>(JS_PROP_GETSET)) == 0U && JS_IsObject(desc.value);
      JSValue child = isDataObj ? JS_DupValue(ctx, desc.value) : JS_UNDEFINED;
      JS_FreeValue(ctx, desc.value);
      JS_FreeValue(ctx, desc.getter);
      JS_FreeValue(ctx, desc.setter);
      if (JS_DefineProperty(ctx, val, atom, JS_UNDEFINED, JS_UNDEFINED, JS_UNDEFINED,
                            static_cast<int>(descFlags)) < 0) {
        JS_FreeValue(ctx, child);
        return false;
      }
      if (isDataObj) {
        const bool ok = deepFreezeValue(ctx, child, depth + 1);
        JS_FreeValue(ctx, child);
        if (!ok) {
          return false;
        }
      }
    }
  }
  return true;
}

JSValue makeString(JSContext *ctx, std::string_view text) noexcept {
  return JS_NewStringLen(ctx, text.data(), text.size());
}

JSValue parseOpaqueToJS(JSContext *ctx, const AtomCache &atoms, const schema::OpaqueJson &oj,
                        bool freeze) noexcept {
  if (oj.raw.empty() || oj.raw == "null") {
    return JS_NULL;
  }
  if (oj.raw == "{}") {
    JSValue obj = JS_NewObject(ctx);
    if (JS_IsException(obj)) {
      return obj;
    }
    if (freeze && !freezeObject(ctx, obj)) {
      JS_FreeValue(ctx, obj);
      return JS_EXCEPTION;
    }
    return obj;
  }
  if (oj.raw == "[]") {
    JSValue arr = JS_NewArray(ctx);
    if (JS_IsException(arr)) {
      return arr;
    }
    if (freeze && !freezeArray(ctx, atoms, arr)) {
      JS_FreeValue(ctx, arr);
      return JS_EXCEPTION;
    }
    return arr;
  }
  if (oj.raw == "true") {
    return JS_TRUE;
  }
  if (oj.raw == "false") {
    return JS_FALSE;
  }
  JSValue parsed = JS_ParseJSON(ctx, oj.raw.data(), oj.raw.size(), "opaque.json");
  if (JS_IsException(parsed)) {
    return parsed;
  }
  if (freeze && !deepFreezeValue(ctx, parsed)) {
    JS_FreeValue(ctx, parsed);
    return JS_EXCEPTION;
  }
  return parsed;
}

JSValue makeVec3(JSContext *ctx, const AtomCache &atoms, const std::array<double, 3> &v,
                 bool frozen) noexcept {
  Value arr(ctx, JS_NewArray(ctx));
  if (JS_IsException(arr.get())) {
    return arr.release();
  }
  if (!defineElem(ctx, arr.get(), 0, JS_NewFloat64(ctx, v[0]), frozen) ||
      !defineElem(ctx, arr.get(), 1, JS_NewFloat64(ctx, v[1]), frozen) ||
      !defineElem(ctx, arr.get(), 2, JS_NewFloat64(ctx, v[2]), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeArray(ctx, atoms, arr.get())) {
    return JS_EXCEPTION;
  }
  return arr.release();
}

JSValue makeQuat(JSContext *ctx, const AtomCache &atoms, const std::array<double, 4> &v,
                 bool frozen) noexcept {
  Value arr(ctx, JS_NewArray(ctx));
  if (JS_IsException(arr.get())) {
    return arr.release();
  }
  if (!defineElem(ctx, arr.get(), 0, JS_NewFloat64(ctx, v[0]), frozen) ||
      !defineElem(ctx, arr.get(), 1, JS_NewFloat64(ctx, v[1]), frozen) ||
      !defineElem(ctx, arr.get(), 2, JS_NewFloat64(ctx, v[2]), frozen) ||
      !defineElem(ctx, arr.get(), 3, JS_NewFloat64(ctx, v[3]), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeArray(ctx, atoms, arr.get())) {
    return JS_EXCEPTION;
  }
  return arr.release();
}

JSValue makeVec2(JSContext *ctx, const AtomCache &atoms, const schema::NativeGame2dVector &v,
                 bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!v.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.x, JS_NewFloat64(ctx, v.x), frozen)) {
    return JS_EXCEPTION;
  }
  if (!v.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.y, JS_NewFloat64(ctx, v.y), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue makeOpaqueMap(JSContext *ctx, const AtomCache &atoms,
                      const std::map<std::string, schema::OpaqueJson> &m, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  for (const auto &[k, v] : m) {
    if (!definePropStr(ctx, obj.get(), k.c_str(), parseOpaqueToJS(ctx, atoms, v, frozen), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue makeStringArray(JSContext *ctx, const AtomCache &atoms, const std::vector<std::string> &vec,
                        bool frozen) {
  Value arr(ctx, JS_NewArray(ctx));
  if (JS_IsException(arr.get())) {
    return arr.release();
  }
  for (std::size_t i = 0; i < vec.size(); ++i) {
    if (!defineElem(ctx, arr.get(), static_cast<uint32_t>(i), makeString(ctx, vec[i]), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (frozen && !freezeArray(ctx, atoms, arr.get())) {
    return JS_EXCEPTION;
  }
  return arr.release();
}

// --- Direct RuntimeEntity -> frozen JSValue marshaling (world.get) ---

JSValue marshalTransform3D(JSContext *ctx, const AtomCache &atoms,
                           const schema::NativeGameTransform &t, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!t.omittedFields_.test(0) && !defineProp(ctx, obj.get(), atoms.position,
                                               makeVec3(ctx, atoms, t.position, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(1) && !defineProp(ctx, obj.get(), atoms.rotation,
                                               makeQuat(ctx, atoms, t.rotation, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.scale, makeVec3(ctx, atoms, t.scale, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalBehavior(JSContext *ctx, const AtomCache &atoms, const schema::NativeGameBehavior &b,
                        bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!b.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.id, makeString(ctx, b.id), frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.scriptId, makeString(ctx, b.scriptId), frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.props, makeOpaqueMap(ctx, atoms, b.props, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.maxCommands, JS_NewInt64(ctx, b.maxCommands), frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(4) &&
      !defineProp(ctx, obj.get(), atoms.maxTickMs, JS_NewFloat64(ctx, b.maxTickMs), frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(5) &&
      !defineProp(ctx, obj.get(), atoms.maxStateBytes, JS_NewInt64(ctx, b.maxStateBytes), frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(6) &&
      !defineProp(ctx, obj.get(), atoms.maxTimers, JS_NewInt64(ctx, b.maxTimers), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalBehaviors(JSContext *ctx, const AtomCache &atoms,
                         const std::vector<schema::NativeGameBehavior> &vec, bool frozen) {
  Value arr(ctx, JS_NewArray(ctx));
  if (JS_IsException(arr.get())) {
    return arr.release();
  }
  for (std::size_t i = 0; i < vec.size(); ++i) {
    if (!defineElem(ctx, arr.get(), static_cast<uint32_t>(i),
                    marshalBehavior(ctx, atoms, vec[i], frozen), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (frozen && !freezeArray(ctx, atoms, arr.get())) {
    return JS_EXCEPTION;
  }
  return arr.release();
}

JSValue marshalGameplay(JSContext *ctx, const AtomCache &atoms, const schema::NativeGameGameplay &g,
                        bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!g.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.health, JS_NewFloat64(ctx, g.health), frozen)) {
    return JS_EXCEPTION;
  }
  if (!g.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.scoreValue, JS_NewFloat64(ctx, g.scoreValue), frozen)) {
    return JS_EXCEPTION;
  }
  if (!g.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.collectible, JS_NewBool(ctx, g.collectible), frozen)) {
    return JS_EXCEPTION;
  }
  if (g.lifetimeTicks.has_value() && !defineProp(ctx, obj.get(), atoms.lifetimeTicks,
                                                 JS_NewInt64(ctx, *g.lifetimeTicks), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalPrefabOverride3D(JSContext *ctx, const AtomCache &atoms,
                                const schema::NativeGamePrefabOverride &p, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!p.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.entityId, makeString(ctx, p.entityId), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.name.has_value() &&
      !defineProp(ctx, obj.get(), atoms.name, makeString(ctx, *p.name), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.transform.has_value() &&
      !defineProp(ctx, obj.get(), atoms.transform,
                  marshalTransform3D(ctx, atoms, *p.transform, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.props.has_value() && !defineProp(ctx, obj.get(), atoms.props,
                                         makeOpaqueMap(ctx, atoms, *p.props, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.behaviors.has_value() &&
      !defineProp(ctx, obj.get(), atoms.behaviors,
                  marshalBehaviors(ctx, atoms, *p.behaviors, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.assetIds.has_value() &&
      !defineProp(ctx, obj.get(), atoms.assetIds, makeStringArray(ctx, atoms, *p.assetIds, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalBody3D(JSContext *ctx, const AtomCache &atoms, const schema::NativeGameBody &b,
                      bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!b.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.type, makeString(ctx, schema::toJsonString(b.type)),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.mass, JS_NewFloat64(ctx, b.mass), frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(2) && !defineProp(ctx, obj.get(), atoms.velocity,
                                               makeVec3(ctx, atoms, b.velocity, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalCollider3D(JSContext *ctx, const AtomCache &atoms,
                          const schema::NativeGameCollider &c, bool frozen) {
  if (const auto *opt0 = std::get_if<schema::NativeGameColliderOption0>(&c)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!opt0->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.shape, makeString(ctx, schema::toJsonString(opt0->shape)),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt0->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.halfExtents,
                    makeVec3(ctx, atoms, opt0->halfExtents, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt0->omittedFields_.test(2) &&
        !defineProp(ctx, obj.get(), atoms.radius, JS_NewFloat64(ctx, opt0->radius), frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt0->omittedFields_.test(3) &&
        !defineProp(ctx, obj.get(), atoms.halfHeight, JS_NewFloat64(ctx, opt0->halfHeight),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt0->omittedFields_.test(4) &&
        !defineProp(ctx, obj.get(), atoms.sensor, JS_NewBool(ctx, opt0->sensor), frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt0->omittedFields_.test(5) &&
        !defineProp(ctx, obj.get(), atoms.layer, JS_NewInt64(ctx, opt0->layer), frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt0->omittedFields_.test(6) &&
        !defineProp(ctx, obj.get(), atoms.mask, JS_NewInt64(ctx, opt0->mask), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  if (const auto *opt1 = std::get_if<schema::NativeGameColliderOption1>(&c)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!opt1->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.shape, makeString(ctx, opt1->shape), frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt1->omittedFields_.test(1)) {
      Value verts(ctx, JS_NewArray(ctx));
      if (JS_IsException(verts.get())) {
        return verts.release();
      }
      for (std::size_t i = 0; i < opt1->vertices.size(); ++i) {
        if (!defineElem(ctx, verts.get(), static_cast<uint32_t>(i),
                        makeVec3(ctx, atoms, opt1->vertices[i], frozen), frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (frozen && !freezeArray(ctx, atoms, verts.get())) {
        return JS_EXCEPTION;
      }
      if (!defineProp(ctx, obj.get(), atoms.vertices, verts.release(), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (!opt1->omittedFields_.test(2)) {
      Value inds(ctx, JS_NewArray(ctx));
      if (JS_IsException(inds.get())) {
        return inds.release();
      }
      for (std::size_t i = 0; i < opt1->indices.size(); ++i) {
        if (!defineElem(ctx, inds.get(), static_cast<uint32_t>(i),
                        JS_NewInt64(ctx, opt1->indices[i]), frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (frozen && !freezeArray(ctx, atoms, inds.get())) {
        return JS_EXCEPTION;
      }
      if (!defineProp(ctx, obj.get(), atoms.indices, inds.release(), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (!opt1->omittedFields_.test(3) &&
        !defineProp(ctx, obj.get(), atoms.sensor, JS_NewBool(ctx, opt1->sensor), frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt1->omittedFields_.test(4) &&
        !defineProp(ctx, obj.get(), atoms.layer, JS_NewInt64(ctx, opt1->layer), frozen)) {
      return JS_EXCEPTION;
    }
    if (!opt1->omittedFields_.test(5) &&
        !defineProp(ctx, obj.get(), atoms.mask, JS_NewInt64(ctx, opt1->mask), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  return parseOpaqueToJS(ctx, atoms, std::get<schema::OpaqueJson>(c), frozen);
}

JSValue marshalCharacter3D(JSContext *ctx, const AtomCache &atoms,
                           const schema::NativeGameCharacter &ch, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!ch.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.speed, JS_NewFloat64(ctx, ch.speed), frozen)) {
    return JS_EXCEPTION;
  }
  if (!ch.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.jumpSpeed, JS_NewFloat64(ctx, ch.jumpSpeed), frozen)) {
    return JS_EXCEPTION;
  }
  if (!ch.omittedFields_.test(2) && !defineProp(ctx, obj.get(), atoms.maxSlopeDegrees,
                                                JS_NewFloat64(ctx, ch.maxSlopeDegrees), frozen)) {
    return JS_EXCEPTION;
  }
  if (!ch.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.stepHeight, JS_NewFloat64(ctx, ch.stepHeight), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalMaterial3D(JSContext *ctx, const AtomCache &atoms,
                          const schema::NativeGameMaterial3D &m, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!m.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.color, makeString(ctx, m.color), frozen)) {
    return JS_EXCEPTION;
  }
  if (!m.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.metalness, JS_NewFloat64(ctx, m.metalness), frozen)) {
    return JS_EXCEPTION;
  }
  if (!m.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.roughness, JS_NewFloat64(ctx, m.roughness), frozen)) {
    return JS_EXCEPTION;
  }
  if (!m.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.opacity, JS_NewFloat64(ctx, m.opacity), frozen)) {
    return JS_EXCEPTION;
  }
  if (m.emissive.has_value() &&
      !defineProp(ctx, obj.get(), atoms.emissive, makeString(ctx, *m.emissive), frozen)) {
    return JS_EXCEPTION;
  }
  if (!m.omittedFields_.test(4) &&
      !defineProp(ctx, obj.get(), atoms.alphaMode,
                  makeString(ctx, schema::toJsonString(m.alphaMode)), frozen)) {
    return JS_EXCEPTION;
  }
  if (!m.omittedFields_.test(5) &&
      !defineProp(ctx, obj.get(), atoms.alphaCutoff, JS_NewFloat64(ctx, m.alphaCutoff), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalVisual3D(JSContext *ctx, const AtomCache &atoms, const schema::NativeGameVisual &v,
                        bool frozen) {
  if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&v)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!prim->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, prim->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!prim->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.shape, makeString(ctx, schema::toJsonString(prim->shape)),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (!prim->omittedFields_.test(2) &&
        !defineProp(ctx, obj.get(), atoms.color, makeQuat(ctx, atoms, prim->color, frozen),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (!prim->omittedFields_.test(3) &&
        !defineProp(ctx, obj.get(), atoms.size, makeVec3(ctx, atoms, prim->size, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (prim->material.has_value() &&
        !defineProp(ctx, obj.get(), atoms.material,
                    marshalMaterial3D(ctx, atoms, *prim->material, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (prim->castShadow.has_value() &&
        !defineProp(ctx, obj.get(), atoms.castShadow, JS_NewBool(ctx, *prim->castShadow), frozen)) {
      return JS_EXCEPTION;
    }
    if (prim->receiveShadow.has_value() &&
        !defineProp(ctx, obj.get(), atoms.receiveShadow, JS_NewBool(ctx, *prim->receiveShadow),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  if (const auto *mod = std::get_if<schema::NativeGameVisualModel>(&v)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!mod->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, mod->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!mod->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.assetId, makeString(ctx, mod->assetId), frozen)) {
      return JS_EXCEPTION;
    }
    if (mod->cameraRelative.has_value() &&
        !defineProp(ctx, obj.get(), atoms.cameraRelative, JS_NewBool(ctx, *mod->cameraRelative),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (mod->castShadow.has_value() &&
        !defineProp(ctx, obj.get(), atoms.castShadow, JS_NewBool(ctx, *mod->castShadow), frozen)) {
      return JS_EXCEPTION;
    }
    if (mod->receiveShadow.has_value() &&
        !defineProp(ctx, obj.get(), atoms.receiveShadow, JS_NewBool(ctx, *mod->receiveShadow),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  return parseOpaqueToJS(ctx, atoms, std::get<schema::OpaqueJson>(v), frozen);
}

JSValue marshalCamera3D(JSContext *ctx, const AtomCache &atoms,
                        const schema::NativeGameCamera3D &cam, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!cam.omittedFields_.test(0)) {
    Value proj(ctx, JS_NewObject(ctx));
    if (JS_IsException(proj.get())) {
      return proj.release();
    }
    const auto &p = cam.projection;
    if (!p.omittedFields_.test(0) &&
        !defineProp(ctx, proj.get(), atoms.kind, makeString(ctx, p.kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!p.omittedFields_.test(1) &&
        !defineProp(ctx, proj.get(), atoms.fov, JS_NewFloat64(ctx, p.fov), frozen)) {
      return JS_EXCEPTION;
    }
    if (!p.omittedFields_.test(2) &&
        !defineProp(ctx, proj.get(), atoms.near, JS_NewFloat64(ctx, p.near), frozen)) {
      return JS_EXCEPTION;
    }
    if (!p.omittedFields_.test(3) &&
        !defineProp(ctx, proj.get(), atoms.far, JS_NewFloat64(ctx, p.far), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, proj.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.projection, proj.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (!cam.omittedFields_.test(1)) {
    Value beh(ctx, JS_NewObject(ctx));
    if (JS_IsException(beh.get())) {
      return beh.release();
    }
    if (!cam.behavior.omittedFields_.test(0) &&
        !defineProp(ctx, beh.get(), atoms.kind, makeString(ctx, cam.behavior.kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, beh.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.behavior, beh.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalAnimator3D(JSContext *ctx, const AtomCache &atoms,
                          const schema::NativeGameAnimator3D &a, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!a.omittedFields_.test(0)) {
    Value clips(ctx, JS_NewObject(ctx));
    if (JS_IsException(clips.get())) {
      return clips.release();
    }
    for (const auto &[k, v] : a.clips) {
      if (!definePropStr(ctx, clips.get(), k.c_str(), makeString(ctx, v), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (frozen && !freezeObject(ctx, clips.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.clips, clips.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (!a.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.initialClip, makeString(ctx, a.initialClip), frozen)) {
    return JS_EXCEPTION;
  }
  if (!a.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.playbackRate, JS_NewFloat64(ctx, a.playbackRate), frozen)) {
    return JS_EXCEPTION;
  }
  if (!a.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.loop, JS_NewBool(ctx, a.loop), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalLight3D(JSContext *ctx, const AtomCache &atoms, const schema::NativeGameLight3D &l,
                       bool frozen) {
  if (const auto *dir = std::get_if<schema::NativeGameLight3DDirectional>(&l)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!dir->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, dir->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!dir->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.color, makeString(ctx, dir->color), frozen)) {
      return JS_EXCEPTION;
    }
    if (!dir->omittedFields_.test(2) &&
        !defineProp(ctx, obj.get(), atoms.intensity, JS_NewFloat64(ctx, dir->intensity), frozen)) {
      return JS_EXCEPTION;
    }
    if (!dir->omittedFields_.test(3) &&
        !defineProp(ctx, obj.get(), atoms.castShadow, JS_NewBool(ctx, dir->castShadow), frozen)) {
      return JS_EXCEPTION;
    }
    if (dir->shadowBias.has_value() && !defineProp(ctx, obj.get(), atoms.shadowBias,
                                                   JS_NewFloat64(ctx, *dir->shadowBias), frozen)) {
      return JS_EXCEPTION;
    }
    if (dir->shadowNormalBias.has_value() &&
        !defineProp(ctx, obj.get(), atoms.shadowNormalBias,
                    JS_NewFloat64(ctx, *dir->shadowNormalBias), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(&l)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!pt->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, pt->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!pt->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.color, makeString(ctx, pt->color), frozen)) {
      return JS_EXCEPTION;
    }
    if (!pt->omittedFields_.test(2) &&
        !defineProp(ctx, obj.get(), atoms.intensity, JS_NewFloat64(ctx, pt->intensity), frozen)) {
      return JS_EXCEPTION;
    }
    if (!pt->omittedFields_.test(3) &&
        !defineProp(ctx, obj.get(), atoms.range, JS_NewFloat64(ctx, pt->range), frozen)) {
      return JS_EXCEPTION;
    }
    if (!pt->omittedFields_.test(4) &&
        !defineProp(ctx, obj.get(), atoms.decay, JS_NewFloat64(ctx, pt->decay), frozen)) {
      return JS_EXCEPTION;
    }
    if (pt->castShadow.has_value() &&
        !defineProp(ctx, obj.get(), atoms.castShadow, JS_NewBool(ctx, *pt->castShadow), frozen)) {
      return JS_EXCEPTION;
    }
    if (pt->shadowBias.has_value() && !defineProp(ctx, obj.get(), atoms.shadowBias,
                                                  JS_NewFloat64(ctx, *pt->shadowBias), frozen)) {
      return JS_EXCEPTION;
    }
    if (pt->shadowNormalBias.has_value() &&
        !defineProp(ctx, obj.get(), atoms.shadowNormalBias,
                    JS_NewFloat64(ctx, *pt->shadowNormalBias), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  return parseOpaqueToJS(ctx, atoms, std::get<schema::OpaqueJson>(l), frozen);
}

JSValue marshalDecal3D(JSContext *ctx, const AtomCache &atoms, const schema::NativeGameDecal3D &d,
                       bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!d.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.assetId, makeString(ctx, d.assetId), frozen)) {
    return JS_EXCEPTION;
  }
  if (!d.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.receiverId, makeString(ctx, d.receiverId), frozen)) {
    return JS_EXCEPTION;
  }
  if (!d.omittedFields_.test(2)) {
    Value sz(ctx, JS_NewObject(ctx));
    if (JS_IsException(sz.get())) {
      return sz.release();
    }
    if (!d.size.omittedFields_.test(0) &&
        !defineProp(ctx, sz.get(), atoms.x, JS_NewFloat64(ctx, d.size.x), frozen)) {
      return JS_EXCEPTION;
    }
    if (!d.size.omittedFields_.test(1) &&
        !defineProp(ctx, sz.get(), atoms.y, JS_NewFloat64(ctx, d.size.y), frozen)) {
      return JS_EXCEPTION;
    }
    if (!d.size.omittedFields_.test(2) &&
        !defineProp(ctx, sz.get(), atoms.z, JS_NewFloat64(ctx, d.size.z), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, sz.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.size, sz.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (!d.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.opacity, JS_NewFloat64(ctx, d.opacity), frozen)) {
    return JS_EXCEPTION;
  }
  if (!d.omittedFields_.test(4) &&
      !defineProp(ctx, obj.get(), atoms.renderOrder, JS_NewInt64(ctx, d.renderOrder), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

template <typename RangeVariant, typename RangeOpt>
JSValue marshalParticleRange(JSContext *ctx, const AtomCache &atoms, const RangeVariant &rv,
                             bool frozen) {
  if (const auto *d = std::get_if<double>(&rv)) {
    return JS_NewFloat64(ctx, *d);
  }
  if (const auto *r = std::get_if<RangeOpt>(&rv)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!r->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.min, JS_NewFloat64(ctx, r->min), frozen)) {
      return JS_EXCEPTION;
    }
    if (!r->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.max, JS_NewFloat64(ctx, r->max), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  return parseOpaqueToJS(ctx, atoms, std::get<schema::OpaqueJson>(rv), frozen);
}

JSValue marshalParticleShape(JSContext *ctx, const AtomCache &atoms,
                             const schema::NativeGameParticleEmitterShape &s, bool frozen) {
  if (const auto *pt = std::get_if<schema::NativeGameParticleEmitterShapePoint>(&s)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!pt->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, pt->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  if (const auto *sp = std::get_if<schema::NativeGameParticleEmitterShapeSphere>(&s)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!sp->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, sp->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!sp->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.radius, JS_NewFloat64(ctx, sp->radius), frozen)) {
      return JS_EXCEPTION;
    }
    if (!sp->omittedFields_.test(2) &&
        !defineProp(ctx, obj.get(), atoms.fromSurface, JS_NewBool(ctx, sp->fromSurface), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  if (const auto *cone = std::get_if<schema::NativeGameParticleEmitterShapeCone>(&s)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!cone->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, cone->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!cone->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.angle, JS_NewFloat64(ctx, cone->angle), frozen)) {
      return JS_EXCEPTION;
    }
    if (!cone->omittedFields_.test(2) &&
        !defineProp(ctx, obj.get(), atoms.radius, JS_NewFloat64(ctx, cone->radius), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  if (const auto *box = std::get_if<schema::NativeGameParticleEmitterShapeBox>(&s)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!box->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, box->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!box->omittedFields_.test(1)) {
      Value sz(ctx, JS_NewObject(ctx));
      if (JS_IsException(sz.get())) {
        return sz.release();
      }
      if (!box->size.omittedFields_.test(0) &&
          !defineProp(ctx, sz.get(), atoms.x, JS_NewFloat64(ctx, box->size.x), frozen)) {
        return JS_EXCEPTION;
      }
      if (!box->size.omittedFields_.test(1) &&
          !defineProp(ctx, sz.get(), atoms.y, JS_NewFloat64(ctx, box->size.y), frozen)) {
        return JS_EXCEPTION;
      }
      if (!box->size.omittedFields_.test(2) &&
          !defineProp(ctx, sz.get(), atoms.z, JS_NewFloat64(ctx, box->size.z), frozen)) {
        return JS_EXCEPTION;
      }
      if (frozen && !freezeObject(ctx, sz.get())) {
        return JS_EXCEPTION;
      }
      if (!defineProp(ctx, obj.get(), atoms.size, sz.release(), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  return parseOpaqueToJS(ctx, atoms, std::get<schema::OpaqueJson>(s), frozen);
}

JSValue marshalParticleRender(JSContext *ctx, const AtomCache &atoms,
                              const schema::NativeGameParticleRender &r, bool frozen) {
  if (const auto *bb = std::get_if<schema::NativeGameParticleRenderBillboard>(&r)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!bb->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, bb->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  if (const auto *st = std::get_if<schema::NativeGameParticleRenderStretched>(&r)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!st->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, st->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!st->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.length, JS_NewFloat64(ctx, st->length), frozen)) {
      return JS_EXCEPTION;
    }
    if (!st->omittedFields_.test(2) &&
        !defineProp(ctx, obj.get(), atoms.speedScale, JS_NewFloat64(ctx, st->speedScale), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  if (const auto *ms = std::get_if<schema::NativeGameParticleRenderMesh>(&r)) {
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!ms->omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.kind, makeString(ctx, ms->kind), frozen)) {
      return JS_EXCEPTION;
    }
    if (!ms->omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.shape, makeString(ctx, ms->shape), frozen)) {
      return JS_EXCEPTION;
    }
    if (!ms->omittedFields_.test(2) &&
        !defineProp(ctx, obj.get(), atoms.align, makeString(ctx, ms->align), frozen)) {
      return JS_EXCEPTION;
    }
    if (frozen && !freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }
  return parseOpaqueToJS(ctx, atoms, std::get<schema::OpaqueJson>(r), frozen);
}

JSValue marshalParticles3D(JSContext *ctx, const AtomCache &atoms,
                           const schema::NativeGameParticles &p, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!p.omittedFields_.test(0)) {
    Value emitters(ctx, JS_NewArray(ctx));
    if (JS_IsException(emitters.get())) {
      return emitters.release();
    }
    for (std::size_t i = 0; i < p.emitters.size(); ++i) {
      const auto &e = p.emitters[i];
      Value eo(ctx, JS_NewObject(ctx));
      if (JS_IsException(eo.get())) {
        return eo.release();
      }
      if (!e.omittedFields_.test(0) &&
          !defineProp(ctx, eo.get(), atoms.id, makeString(ctx, e.id), frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(1) &&
          !defineProp(ctx, eo.get(), atoms.playOnStart, JS_NewBool(ctx, e.playOnStart), frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(2) &&
          !defineProp(ctx, eo.get(), atoms.duration, JS_NewFloat64(ctx, e.duration), frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(3) &&
          !defineProp(ctx, eo.get(), atoms.loop, JS_NewBool(ctx, e.loop), frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(4) &&
          !defineProp(ctx, eo.get(), atoms.rate, JS_NewFloat64(ctx, e.rate), frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(5)) {
        Value bursts(ctx, JS_NewArray(ctx));
        if (JS_IsException(bursts.get())) {
          return bursts.release();
        }
        for (std::size_t bi = 0; bi < e.bursts.size(); ++bi) {
          const auto &b = e.bursts[bi];
          Value bo(ctx, JS_NewObject(ctx));
          if (JS_IsException(bo.get())) {
            return bo.release();
          }
          if (!b.omittedFields_.test(0) &&
              !defineProp(ctx, bo.get(), atoms.time, JS_NewFloat64(ctx, b.time), frozen)) {
            return JS_EXCEPTION;
          }
          if (!b.omittedFields_.test(1) &&
              !defineProp(ctx, bo.get(), atoms.count, JS_NewInt64(ctx, b.count), frozen)) {
            return JS_EXCEPTION;
          }
          if (!b.omittedFields_.test(2) &&
              !defineProp(ctx, bo.get(), atoms.cycles, JS_NewInt64(ctx, b.cycles), frozen)) {
            return JS_EXCEPTION;
          }
          if (!b.omittedFields_.test(3) &&
              !defineProp(ctx, bo.get(), atoms.interval, JS_NewFloat64(ctx, b.interval), frozen)) {
            return JS_EXCEPTION;
          }
          if (frozen && !freezeObject(ctx, bo.get())) {
            return JS_EXCEPTION;
          }
          if (!defineElem(ctx, bursts.get(), static_cast<uint32_t>(bi), bo.release(), frozen)) {
            return JS_EXCEPTION;
          }
        }
        if (frozen && !freezeArray(ctx, atoms, bursts.get())) {
          return JS_EXCEPTION;
        }
        if (!defineProp(ctx, eo.get(), atoms.bursts, bursts.release(), frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (!e.omittedFields_.test(6) && !defineProp(ctx, eo.get(), atoms.maxParticles,
                                                   JS_NewInt64(ctx, e.maxParticles), frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(7) &&
          !defineProp(ctx, eo.get(), atoms.shape, marshalParticleShape(ctx, atoms, e.shape, frozen),
                      frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(8) &&
          !defineProp(ctx, eo.get(), atoms.space, makeString(ctx, schema::toJsonString(e.space)),
                      frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(9) &&
          !defineProp(ctx, eo.get(), atoms.lifetime,
                      marshalParticleRange<schema::NativeGameParticleEmitterLifetime,
                                           schema::NativeGameParticleEmitterLifetimeOption1>(
                          ctx, atoms, e.lifetime, frozen),
                      frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(10) &&
          !defineProp(ctx, eo.get(), atoms.speed,
                      marshalParticleRange<schema::NativeGameParticleEmitterSpeed,
                                           schema::NativeGameParticleEmitterSpeedOption1>(
                          ctx, atoms, e.speed, frozen),
                      frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(11) &&
          !defineProp(ctx, eo.get(), atoms.size,
                      marshalParticleRange<schema::NativeGameParticleEmitterSize,
                                           schema::NativeGameParticleEmitterSizeOption1>(
                          ctx, atoms, e.size, frozen),
                      frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(12) &&
          !defineProp(ctx, eo.get(), atoms.rotation,
                      marshalParticleRange<schema::NativeGameParticleEmitterRotation,
                                           schema::NativeGameParticleEmitterRotationOption1>(
                          ctx, atoms, e.rotation, frozen),
                      frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(13) &&
          !defineProp(ctx, eo.get(), atoms.angularVelocity,
                      marshalParticleRange<schema::NativeGameParticleEmitterRotation,
                                           schema::NativeGameParticleEmitterRotationOption1>(
                          ctx, atoms, e.angularVelocity, frozen),
                      frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(14) &&
          !defineProp(ctx, eo.get(), atoms.color, makeString(ctx, e.color), frozen)) {
        return JS_EXCEPTION;
      }
      if (!e.omittedFields_.test(15) &&
          !defineProp(ctx, eo.get(), atoms.opacity, JS_NewFloat64(ctx, e.opacity), frozen)) {
        return JS_EXCEPTION;
      }
      if (e.sizeOverLifetime.has_value()) {
        Value arr(ctx, JS_NewArray(ctx));
        if (JS_IsException(arr.get())) {
          return arr.release();
        }
        for (std::size_t k = 0; k < e.sizeOverLifetime->size(); ++k) {
          const auto &item = (*e.sizeOverLifetime)[k];
          Value io(ctx, JS_NewObject(ctx));
          if (JS_IsException(io.get())) {
            return io.release();
          }
          if (!item.omittedFields_.test(0) &&
              !defineProp(ctx, io.get(), atoms.t, JS_NewFloat64(ctx, item.t), frozen)) {
            return JS_EXCEPTION;
          }
          if (!item.omittedFields_.test(1) &&
              !defineProp(ctx, io.get(), atoms.value, JS_NewFloat64(ctx, item.value), frozen)) {
            return JS_EXCEPTION;
          }
          if (frozen && !freezeObject(ctx, io.get())) {
            return JS_EXCEPTION;
          }
          if (!defineElem(ctx, arr.get(), static_cast<uint32_t>(k), io.release(), frozen)) {
            return JS_EXCEPTION;
          }
        }
        if (frozen && !freezeArray(ctx, atoms, arr.get())) {
          return JS_EXCEPTION;
        }
        if (!defineProp(ctx, eo.get(), atoms.sizeOverLifetime, arr.release(), frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (e.opacityOverLifetime.has_value()) {
        Value arr(ctx, JS_NewArray(ctx));
        if (JS_IsException(arr.get())) {
          return arr.release();
        }
        for (std::size_t k = 0; k < e.opacityOverLifetime->size(); ++k) {
          const auto &item = (*e.opacityOverLifetime)[k];
          Value io(ctx, JS_NewObject(ctx));
          if (JS_IsException(io.get())) {
            return io.release();
          }
          if (!item.omittedFields_.test(0) &&
              !defineProp(ctx, io.get(), atoms.t, JS_NewFloat64(ctx, item.t), frozen)) {
            return JS_EXCEPTION;
          }
          if (!item.omittedFields_.test(1) &&
              !defineProp(ctx, io.get(), atoms.value, JS_NewFloat64(ctx, item.value), frozen)) {
            return JS_EXCEPTION;
          }
          if (frozen && !freezeObject(ctx, io.get())) {
            return JS_EXCEPTION;
          }
          if (!defineElem(ctx, arr.get(), static_cast<uint32_t>(k), io.release(), frozen)) {
            return JS_EXCEPTION;
          }
        }
        if (frozen && !freezeArray(ctx, atoms, arr.get())) {
          return JS_EXCEPTION;
        }
        if (!defineProp(ctx, eo.get(), atoms.opacityOverLifetime, arr.release(), frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (e.colorOverLifetime.has_value()) {
        Value arr(ctx, JS_NewArray(ctx));
        if (JS_IsException(arr.get())) {
          return arr.release();
        }
        for (std::size_t k = 0; k < e.colorOverLifetime->size(); ++k) {
          const auto &item = (*e.colorOverLifetime)[k];
          Value io(ctx, JS_NewObject(ctx));
          if (JS_IsException(io.get())) {
            return io.release();
          }
          if (!item.omittedFields_.test(0) &&
              !defineProp(ctx, io.get(), atoms.t, JS_NewFloat64(ctx, item.t), frozen)) {
            return JS_EXCEPTION;
          }
          if (!item.omittedFields_.test(1) &&
              !defineProp(ctx, io.get(), atoms.color, makeString(ctx, item.color), frozen)) {
            return JS_EXCEPTION;
          }
          if (frozen && !freezeObject(ctx, io.get())) {
            return JS_EXCEPTION;
          }
          if (!defineElem(ctx, arr.get(), static_cast<uint32_t>(k), io.release(), frozen)) {
            return JS_EXCEPTION;
          }
        }
        if (frozen && !freezeArray(ctx, atoms, arr.get())) {
          return JS_EXCEPTION;
        }
        if (!defineProp(ctx, eo.get(), atoms.colorOverLifetime, arr.release(), frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (!e.omittedFields_.test(16)) {
        Value g(ctx, JS_NewObject(ctx));
        if (JS_IsException(g.get())) {
          return g.release();
        }
        if (!e.gravity.omittedFields_.test(0) &&
            !defineProp(ctx, g.get(), atoms.x, JS_NewFloat64(ctx, e.gravity.x), frozen)) {
          return JS_EXCEPTION;
        }
        if (!e.gravity.omittedFields_.test(1) &&
            !defineProp(ctx, g.get(), atoms.y, JS_NewFloat64(ctx, e.gravity.y), frozen)) {
          return JS_EXCEPTION;
        }
        if (!e.gravity.omittedFields_.test(2) &&
            !defineProp(ctx, g.get(), atoms.z, JS_NewFloat64(ctx, e.gravity.z), frozen)) {
          return JS_EXCEPTION;
        }
        if (frozen && !freezeObject(ctx, g.get())) {
          return JS_EXCEPTION;
        }
        if (!defineProp(ctx, eo.get(), atoms.gravity, g.release(), frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (!e.omittedFields_.test(17) &&
          !defineProp(ctx, eo.get(), atoms.drag, JS_NewFloat64(ctx, e.drag), frozen)) {
        return JS_EXCEPTION;
      }
      if (e.blend.has_value() &&
          !defineProp(ctx, eo.get(), atoms.blend, makeString(ctx, schema::toJsonString(*e.blend)),
                      frozen)) {
        return JS_EXCEPTION;
      }
      if (e.unlit.has_value() &&
          !defineProp(ctx, eo.get(), atoms.unlit, JS_NewBool(ctx, *e.unlit), frozen)) {
        return JS_EXCEPTION;
      }
      if (e.render.has_value() &&
          !defineProp(ctx, eo.get(), atoms.render,
                      marshalParticleRender(ctx, atoms, *e.render, frozen), frozen)) {
        return JS_EXCEPTION;
      }
      if (e.softness.has_value() &&
          !defineProp(ctx, eo.get(), atoms.softness, JS_NewFloat64(ctx, *e.softness), frozen)) {
        return JS_EXCEPTION;
      }
      if (frozen && !freezeObject(ctx, eo.get())) {
        return JS_EXCEPTION;
      }
      if (!defineElem(ctx, emitters.get(), static_cast<uint32_t>(i), eo.release(), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (frozen && !freezeArray(ctx, atoms, emitters.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.emitters, emitters.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalTransform2D(JSContext *ctx, const AtomCache &atoms,
                           const schema::NativeGame2dTransform &t, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!t.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.x, JS_NewFloat64(ctx, t.x), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.y, JS_NewFloat64(ctx, t.y), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.rotation, JS_NewFloat64(ctx, t.rotation), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.scaleX, JS_NewFloat64(ctx, t.scaleX), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(4) &&
      !defineProp(ctx, obj.get(), atoms.scaleY, JS_NewFloat64(ctx, t.scaleY), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalVel2D(JSContext *ctx, const AtomCache &atoms,
                     const schema::NativeGame2dEntityBody2dVelocity &v, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!v.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.x, JS_NewFloat64(ctx, v.x), frozen)) {
    return JS_EXCEPTION;
  }
  if (!v.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.y, JS_NewFloat64(ctx, v.y), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalSpriteFrame2D(JSContext *ctx, const AtomCache &atoms,
                             const schema::NativeGame2dEntitySpriteFrame &f, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!f.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.x, JS_NewInt64(ctx, f.x), frozen)) {
    return JS_EXCEPTION;
  }
  if (!f.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.y, JS_NewInt64(ctx, f.y), frozen)) {
    return JS_EXCEPTION;
  }
  if (!f.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.width, JS_NewInt64(ctx, f.width), frozen)) {
    return JS_EXCEPTION;
  }
  if (!f.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.height, JS_NewInt64(ctx, f.height), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalPrefabOverride2D(JSContext *ctx, const AtomCache &atoms,
                                const schema::NativeGame2dPrefabOverride &p, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!p.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.entityId, makeString(ctx, p.entityId), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.name.has_value() &&
      !defineProp(ctx, obj.get(), atoms.name, makeString(ctx, *p.name), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.transform.has_value() &&
      !defineProp(ctx, obj.get(), atoms.transform,
                  marshalTransform2D(ctx, atoms, *p.transform, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.props.has_value() && !defineProp(ctx, obj.get(), atoms.props,
                                         makeOpaqueMap(ctx, atoms, *p.props, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.behaviors.has_value() &&
      !defineProp(ctx, obj.get(), atoms.behaviors,
                  marshalBehaviors(ctx, atoms, *p.behaviors, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (p.assetIds.has_value() &&
      !defineProp(ctx, obj.get(), atoms.assetIds, makeStringArray(ctx, atoms, *p.assetIds, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalBody2D(JSContext *ctx, const AtomCache &atoms,
                      const schema::NativeGame2dEntityBody2d &b, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!b.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.type, makeString(ctx, schema::toJsonString(b.type)),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (!b.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.velocity, marshalVel2D(ctx, atoms, b.velocity, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (b.gravityScale.has_value() && !defineProp(ctx, obj.get(), atoms.gravityScale,
                                                JS_NewFloat64(ctx, *b.gravityScale), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalCollider2D(JSContext *ctx, const AtomCache &atoms,
                          const schema::NativeGame2dEntityCollider2d &c, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!c.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.width, JS_NewFloat64(ctx, c.width), frozen)) {
    return JS_EXCEPTION;
  }
  if (!c.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.height, JS_NewFloat64(ctx, c.height), frozen)) {
    return JS_EXCEPTION;
  }
  if (!c.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.sensor, JS_NewBool(ctx, c.sensor), frozen)) {
    return JS_EXCEPTION;
  }
  if (!c.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.category, JS_NewInt64(ctx, c.category), frozen)) {
    return JS_EXCEPTION;
  }
  if (!c.omittedFields_.test(4) &&
      !defineProp(ctx, obj.get(), atoms.mask, JS_NewInt64(ctx, c.mask), frozen)) {
    return JS_EXCEPTION;
  }
  if (c.oneWay.has_value() &&
      !defineProp(ctx, obj.get(), atoms.oneWay, JS_NewBool(ctx, *c.oneWay), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalSprite2D(JSContext *ctx, const AtomCache &atoms,
                        const schema::NativeGame2dEntitySprite &s, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!s.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.assetId, makeString(ctx, s.assetId), frozen)) {
    return JS_EXCEPTION;
  }
  if (!s.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.width, JS_NewFloat64(ctx, s.width), frozen)) {
    return JS_EXCEPTION;
  }
  if (!s.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.height, JS_NewFloat64(ctx, s.height), frozen)) {
    return JS_EXCEPTION;
  }
  if (!s.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.layer, JS_NewInt64(ctx, s.layer), frozen)) {
    return JS_EXCEPTION;
  }
  if (s.frame.has_value() &&
      !defineProp(ctx, obj.get(), atoms.frame, marshalSpriteFrame2D(ctx, atoms, *s.frame, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (s.tint.has_value() &&
      !defineProp(ctx, obj.get(), atoms.tint, makeString(ctx, *s.tint), frozen)) {
    return JS_EXCEPTION;
  }
  if (s.opacity.has_value() &&
      !defineProp(ctx, obj.get(), atoms.opacity, JS_NewFloat64(ctx, *s.opacity), frozen)) {
    return JS_EXCEPTION;
  }
  if (s.blend.has_value() && !defineProp(ctx, obj.get(), atoms.blend,
                                         makeString(ctx, schema::toJsonString(*s.blend)), frozen)) {
    return JS_EXCEPTION;
  }
  if (s.unlit.has_value() &&
      !defineProp(ctx, obj.get(), atoms.unlit, JS_NewBool(ctx, *s.unlit), frozen)) {
    return JS_EXCEPTION;
  }
  if (s.flipX.has_value() &&
      !defineProp(ctx, obj.get(), atoms.flipX, JS_NewBool(ctx, *s.flipX), frozen)) {
    return JS_EXCEPTION;
  }
  if (s.faceMotion.has_value() &&
      !defineProp(ctx, obj.get(), atoms.faceMotion,
                  makeString(ctx, schema::toJsonString(*s.faceMotion)), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalAnimator2D(JSContext *ctx, const AtomCache &atoms,
                          const schema::NativeGame2dEntityAnimator &a, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!a.omittedFields_.test(0)) {
    Value frames(ctx, JS_NewArray(ctx));
    if (JS_IsException(frames.get())) {
      return frames.release();
    }
    for (std::size_t i = 0; i < a.frames.size(); ++i) {
      if (!defineElem(ctx, frames.get(), static_cast<uint32_t>(i),
                      marshalSpriteFrame2D(ctx, atoms, a.frames[i], frozen), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (frozen && !freezeArray(ctx, atoms, frames.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.frames, frames.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (!a.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.ticksPerFrame, JS_NewInt64(ctx, a.ticksPerFrame), frozen)) {
    return JS_EXCEPTION;
  }
  if (!a.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.loop, JS_NewBool(ctx, a.loop), frozen)) {
    return JS_EXCEPTION;
  }
  if (a.clips.has_value()) {
    Value clips(ctx, JS_NewObject(ctx));
    if (JS_IsException(clips.get())) {
      return clips.release();
    }
    for (const auto &[k, cv] : *a.clips) {
      Value co(ctx, JS_NewObject(ctx));
      if (JS_IsException(co.get())) {
        return co.release();
      }
      if (!cv.omittedFields_.test(0)) {
        Value cf(ctx, JS_NewArray(ctx));
        if (JS_IsException(cf.get())) {
          return cf.release();
        }
        for (std::size_t i = 0; i < cv.frames.size(); ++i) {
          if (!defineElem(ctx, cf.get(), static_cast<uint32_t>(i),
                          marshalSpriteFrame2D(ctx, atoms, cv.frames[i], frozen), frozen)) {
            return JS_EXCEPTION;
          }
        }
        if (frozen && !freezeArray(ctx, atoms, cf.get())) {
          return JS_EXCEPTION;
        }
        if (!defineProp(ctx, co.get(), atoms.frames, cf.release(), frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (!cv.omittedFields_.test(1) && !defineProp(ctx, co.get(), atoms.ticksPerFrame,
                                                    JS_NewInt64(ctx, cv.ticksPerFrame), frozen)) {
        return JS_EXCEPTION;
      }
      if (!cv.omittedFields_.test(2) &&
          !defineProp(ctx, co.get(), atoms.loop, JS_NewBool(ctx, cv.loop), frozen)) {
        return JS_EXCEPTION;
      }
      if (frozen && !freezeObject(ctx, co.get())) {
        return JS_EXCEPTION;
      }
      if (!definePropStr(ctx, clips.get(), k.c_str(), co.release(), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (frozen && !freezeObject(ctx, clips.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.clips, clips.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalTilemap2D(JSContext *ctx, const AtomCache &atoms,
                         const schema::NativeGame2dEntityTilemap &tm, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!tm.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.assetId, makeString(ctx, tm.assetId), frozen)) {
    return JS_EXCEPTION;
  }
  if (!tm.omittedFields_.test(1)) {
    Value tiles(ctx, JS_NewArray(ctx));
    if (JS_IsException(tiles.get())) {
      return tiles.release();
    }
    for (std::size_t i = 0; i < tm.tiles.size(); ++i) {
      const auto &t = tm.tiles[i];
      Value to(ctx, JS_NewObject(ctx));
      if (JS_IsException(to.get())) {
        return to.release();
      }
      if (!t.omittedFields_.test(0) &&
          !defineProp(ctx, to.get(), atoms.x, JS_NewFloat64(ctx, t.x), frozen)) {
        return JS_EXCEPTION;
      }
      if (!t.omittedFields_.test(1) &&
          !defineProp(ctx, to.get(), atoms.y, JS_NewFloat64(ctx, t.y), frozen)) {
        return JS_EXCEPTION;
      }
      if (!t.omittedFields_.test(2) &&
          !defineProp(ctx, to.get(), atoms.width, JS_NewFloat64(ctx, t.width), frozen)) {
        return JS_EXCEPTION;
      }
      if (!t.omittedFields_.test(3) &&
          !defineProp(ctx, to.get(), atoms.height, JS_NewFloat64(ctx, t.height), frozen)) {
        return JS_EXCEPTION;
      }
      if (t.frame.has_value() &&
          !defineProp(ctx, to.get(), atoms.frame,
                      marshalSpriteFrame2D(ctx, atoms, *t.frame, frozen), frozen)) {
        return JS_EXCEPTION;
      }
      if (t.solid.has_value() &&
          !defineProp(ctx, to.get(), atoms.solid, JS_NewBool(ctx, *t.solid), frozen)) {
        return JS_EXCEPTION;
      }
      if (t.oneWay.has_value() &&
          !defineProp(ctx, to.get(), atoms.oneWay, JS_NewBool(ctx, *t.oneWay), frozen)) {
        return JS_EXCEPTION;
      }
      if (frozen && !freezeObject(ctx, to.get())) {
        return JS_EXCEPTION;
      }
      if (!defineElem(ctx, tiles.get(), static_cast<uint32_t>(i), to.release(), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (frozen && !freezeArray(ctx, atoms, tiles.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.tiles, tiles.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (!tm.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.layer, JS_NewInt64(ctx, tm.layer), frozen)) {
    return JS_EXCEPTION;
  }
  if (tm.solid.has_value() &&
      !defineProp(ctx, obj.get(), atoms.solid, JS_NewBool(ctx, *tm.solid), frozen)) {
    return JS_EXCEPTION;
  }
  if (tm.category.has_value() &&
      !defineProp(ctx, obj.get(), atoms.category, JS_NewInt64(ctx, *tm.category), frozen)) {
    return JS_EXCEPTION;
  }
  if (tm.mask.has_value() &&
      !defineProp(ctx, obj.get(), atoms.mask, JS_NewInt64(ctx, *tm.mask), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalCamera2D(JSContext *ctx, const AtomCache &atoms,
                        const schema::NativeGame2dEntityCamera2d &c, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!c.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.zoom, JS_NewFloat64(ctx, c.zoom), frozen)) {
    return JS_EXCEPTION;
  }
  if (!c.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.width, JS_NewFloat64(ctx, c.width), frozen)) {
    return JS_EXCEPTION;
  }
  if (!c.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.height, JS_NewFloat64(ctx, c.height), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalLight2D(JSContext *ctx, const AtomCache &atoms,
                       const schema::NativeGame2dEntityLight2d &l, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!l.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.color, makeString(ctx, l.color), frozen)) {
    return JS_EXCEPTION;
  }
  if (!l.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.intensity, JS_NewFloat64(ctx, l.intensity), frozen)) {
    return JS_EXCEPTION;
  }
  if (!l.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.radius, JS_NewFloat64(ctx, l.radius), frozen)) {
    return JS_EXCEPTION;
  }
  if (!l.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.falloff, JS_NewFloat64(ctx, l.falloff), frozen)) {
    return JS_EXCEPTION;
  }
  if (l.offset.has_value() && !defineProp(ctx, obj.get(), atoms.offset,
                                          marshalVel2D(ctx, atoms, *l.offset, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalTouching2D(JSContext *ctx, const AtomCache &atoms,
                          const schema::NativeFrameEntity2DTouching &t, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!t.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.up, JS_NewBool(ctx, t.up), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.down, JS_NewBool(ctx, t.down), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(2) &&
      !defineProp(ctx, obj.get(), atoms.left, JS_NewBool(ctx, t.left), frozen)) {
    return JS_EXCEPTION;
  }
  if (!t.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.right, JS_NewBool(ctx, t.right), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

JSValue marshalVisualOverride2D(JSContext *ctx, const AtomCache &atoms,
                                const schema::NativeGame2dVisualOverride &v, bool frozen) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (v.frame.has_value() &&
      !defineProp(ctx, obj.get(), atoms.frame, marshalSpriteFrame2D(ctx, atoms, *v.frame, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (v.tint.has_value() &&
      !defineProp(ctx, obj.get(), atoms.tint, makeString(ctx, *v.tint), frozen)) {
    return JS_EXCEPTION;
  }
  if (v.opacity.has_value() &&
      !defineProp(ctx, obj.get(), atoms.opacity, JS_NewFloat64(ctx, *v.opacity), frozen)) {
    return JS_EXCEPTION;
  }
  if (v.flipX.has_value() &&
      !defineProp(ctx, obj.get(), atoms.flipX, JS_NewBool(ctx, *v.flipX), frozen)) {
    return JS_EXCEPTION;
  }
  if (v.rotation.has_value() &&
      !defineProp(ctx, obj.get(), atoms.rotation, JS_NewFloat64(ctx, *v.rotation), frozen)) {
    return JS_EXCEPTION;
  }
  if (v.scaleX.has_value() &&
      !defineProp(ctx, obj.get(), atoms.scaleX, JS_NewFloat64(ctx, *v.scaleX), frozen)) {
    return JS_EXCEPTION;
  }
  if (v.scaleY.has_value() &&
      !defineProp(ctx, obj.get(), atoms.scaleY, JS_NewFloat64(ctx, *v.scaleY), frozen)) {
    return JS_EXCEPTION;
  }
  if (frozen && !freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

std::size_t estimateRuntimeEntityBytes(const RuntimeEntity &entity) {
  std::size_t bytes = 256;
  if (const auto *e3d = std::get_if<RuntimeEntity3D>(&entity)) {
    const auto &a = e3d->authored;
    bytes += a.id.size() + a.name.size();
    for (const auto &[k, v] : a.props) {
      bytes += k.size() + v.raw.size() + 8;
    }
    bytes += a.assetIds.size() * 32 + a.behaviors.size() * 128 + a.prefabOverrides.size() * 128;
    if (a.collider.has_value()) {
      if (const auto *mesh = std::get_if<schema::NativeGameColliderOption1>(&*a.collider)) {
        bytes += mesh->vertices.size() * 24 + mesh->indices.size() * 8;
      }
    }
  } else {
    const auto &e2d = std::get<RuntimeEntity2D>(entity);
    const auto &a = e2d.authored;
    bytes += a.id.size() + a.name.size();
    for (const auto &[k, v] : a.props) {
      bytes += k.size() + v.raw.size() + 8;
    }
    bytes += a.assetIds.size() * 32 + a.behaviors.size() * 128 + a.prefabOverrides.size() * 128;
    if (a.tilemap.has_value()) {
      bytes += a.tilemap->tiles.size() * 64;
    }
  }
  return bytes;
}

JSValue marshalRuntimeEntityFrozen(JSContext *ctx, const AtomCache &atoms,
                                   const RuntimeEntity &entity) {
  constexpr bool frozen = true;
  if (const auto *e3d = std::get_if<RuntimeEntity3D>(&entity)) {
    const auto &a = e3d->authored;
    Value obj(ctx, JS_NewObject(ctx));
    if (JS_IsException(obj.get())) {
      return obj.release();
    }
    if (!a.omittedFields_.test(0) &&
        !defineProp(ctx, obj.get(), atoms.id, makeString(ctx, a.id), frozen)) {
      return JS_EXCEPTION;
    }
    if (!a.omittedFields_.test(1) &&
        !defineProp(ctx, obj.get(), atoms.name, makeString(ctx, a.name), frozen)) {
      return JS_EXCEPTION;
    }
    if (a.parentId.has_value() &&
        !defineProp(ctx, obj.get(), atoms.parentId, makeString(ctx, *a.parentId), frozen)) {
      return JS_EXCEPTION;
    }
    if (a.prefabId.has_value() &&
        !defineProp(ctx, obj.get(), atoms.prefabId, makeString(ctx, *a.prefabId), frozen)) {
      return JS_EXCEPTION;
    }
    if (!a.omittedFields_.test(2)) {
      Value overrides(ctx, JS_NewArray(ctx));
      if (JS_IsException(overrides.get())) {
        return overrides.release();
      }
      for (std::size_t i = 0; i < a.prefabOverrides.size(); ++i) {
        if (!defineElem(ctx, overrides.get(), static_cast<uint32_t>(i),
                        marshalPrefabOverride3D(ctx, atoms, a.prefabOverrides[i], frozen),
                        frozen)) {
          return JS_EXCEPTION;
        }
      }
      if (!freezeArray(ctx, atoms, overrides.get())) {
        return JS_EXCEPTION;
      }
      if (!defineProp(ctx, obj.get(), atoms.prefabOverrides, overrides.release(), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (a.body.has_value() && !defineProp(ctx, obj.get(), atoms.body,
                                          marshalBody3D(ctx, atoms, *a.body, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (a.collider.has_value() &&
        !defineProp(ctx, obj.get(), atoms.collider,
                    marshalCollider3D(ctx, atoms, *a.collider, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (a.character.has_value() &&
        !defineProp(ctx, obj.get(), atoms.character,
                    marshalCharacter3D(ctx, atoms, *a.character, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (a.gameplay.has_value() &&
        !defineProp(ctx, obj.get(), atoms.gameplay,
                    marshalGameplay(ctx, atoms, *a.gameplay, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (a.visual.has_value() &&
        !defineProp(ctx, obj.get(), atoms.visual, marshalVisual3D(ctx, atoms, *a.visual, frozen),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (a.camera3d.has_value() &&
        !defineProp(ctx, obj.get(), atoms.camera3d,
                    marshalCamera3D(ctx, atoms, *a.camera3d, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (a.animator3d.has_value() &&
        !defineProp(ctx, obj.get(), atoms.animator3d,
                    marshalAnimator3D(ctx, atoms, *a.animator3d, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (a.light3d.has_value() &&
        !defineProp(ctx, obj.get(), atoms.light3d, marshalLight3D(ctx, atoms, *a.light3d, frozen),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (a.decal3d.has_value() &&
        !defineProp(ctx, obj.get(), atoms.decal3d, marshalDecal3D(ctx, atoms, *a.decal3d, frozen),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (a.particles.has_value() &&
        !defineProp(ctx, obj.get(), atoms.particles,
                    marshalParticles3D(ctx, atoms, *a.particles, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (!a.omittedFields_.test(3) &&
        !defineProp(ctx, obj.get(), atoms.transform,
                    marshalTransform3D(ctx, atoms, a.transform, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (!a.omittedFields_.test(4) &&
        !defineProp(ctx, obj.get(), atoms.props, makeOpaqueMap(ctx, atoms, a.props, frozen),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (!a.omittedFields_.test(5) &&
        !defineProp(ctx, obj.get(), atoms.assetIds, makeStringArray(ctx, atoms, a.assetIds, frozen),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (!a.omittedFields_.test(6) &&
        !defineProp(ctx, obj.get(), atoms.behaviors,
                    marshalBehaviors(ctx, atoms, a.behaviors, frozen), frozen)) {
      return JS_EXCEPTION;
    }
    if (e3d->spawnTick != 0 &&
        !defineProp(ctx, obj.get(), atoms.spawnTick,
                    JS_NewInt64(ctx, static_cast<int64_t>(e3d->spawnTick)), frozen)) {
      return JS_EXCEPTION;
    }
    if (e3d->runtimeAge != 0 &&
        !defineProp(ctx, obj.get(), atoms.runtimeAge,
                    JS_NewInt64(ctx, static_cast<int64_t>(e3d->runtimeAge)), frozen)) {
      return JS_EXCEPTION;
    }
    if (e3d->velocity.has_value() &&
        !defineProp(ctx, obj.get(), atoms.velocity, makeVec3(ctx, atoms, *e3d->velocity, frozen),
                    frozen)) {
      return JS_EXCEPTION;
    }
    if (e3d->grounded.has_value() &&
        !defineProp(ctx, obj.get(), atoms.grounded, JS_NewBool(ctx, *e3d->grounded), frozen)) {
      return JS_EXCEPTION;
    }
    if (e3d->visualOverride.has_value()) {
      Value vo(ctx, JS_NewObject(ctx));
      if (JS_IsException(vo.get())) {
        return vo.release();
      }
      if (!e3d->visualOverride->omittedFields_.test(0) &&
          !defineProp(ctx, vo.get(), atoms.rotation,
                      makeQuat(ctx, atoms, e3d->visualOverride->rotation, frozen), frozen)) {
        return JS_EXCEPTION;
      }
      if (!freezeObject(ctx, vo.get())) {
        return JS_EXCEPTION;
      }
      if (!defineProp(ctx, obj.get(), atoms.visualOverride, vo.release(), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (!freezeObject(ctx, obj.get())) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }

  const auto &e2d = std::get<RuntimeEntity2D>(entity);
  const auto &a = e2d.authored;
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }
  if (!a.omittedFields_.test(0) &&
      !defineProp(ctx, obj.get(), atoms.id, makeString(ctx, a.id), frozen)) {
    return JS_EXCEPTION;
  }
  if (!a.omittedFields_.test(1) &&
      !defineProp(ctx, obj.get(), atoms.name, makeString(ctx, a.name), frozen)) {
    return JS_EXCEPTION;
  }
  if (a.parentId.has_value() &&
      !defineProp(ctx, obj.get(), atoms.parentId, makeString(ctx, *a.parentId), frozen)) {
    return JS_EXCEPTION;
  }
  if (a.prefabId.has_value() &&
      !defineProp(ctx, obj.get(), atoms.prefabId, makeString(ctx, *a.prefabId), frozen)) {
    return JS_EXCEPTION;
  }
  if (!a.omittedFields_.test(2)) {
    Value overrides(ctx, JS_NewArray(ctx));
    if (JS_IsException(overrides.get())) {
      return overrides.release();
    }
    for (std::size_t i = 0; i < a.prefabOverrides.size(); ++i) {
      if (!defineElem(ctx, overrides.get(), static_cast<uint32_t>(i),
                      marshalPrefabOverride2D(ctx, atoms, a.prefabOverrides[i], frozen), frozen)) {
        return JS_EXCEPTION;
      }
    }
    if (!freezeArray(ctx, atoms, overrides.get())) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.prefabOverrides, overrides.release(), frozen)) {
      return JS_EXCEPTION;
    }
  }
  if (!a.omittedFields_.test(3) &&
      !defineProp(ctx, obj.get(), atoms.transform,
                  marshalTransform2D(ctx, atoms, a.transform, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (a.body2d.has_value() && !defineProp(ctx, obj.get(), atoms.body2d,
                                          marshalBody2D(ctx, atoms, *a.body2d, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (a.collider2d.has_value() &&
      !defineProp(ctx, obj.get(), atoms.collider2d,
                  marshalCollider2D(ctx, atoms, *a.collider2d, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (a.sprite.has_value() && !defineProp(ctx, obj.get(), atoms.sprite,
                                          marshalSprite2D(ctx, atoms, *a.sprite, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (a.animator.has_value() &&
      !defineProp(ctx, obj.get(), atoms.animator,
                  marshalAnimator2D(ctx, atoms, *a.animator, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (a.tilemap.has_value() &&
      !defineProp(ctx, obj.get(), atoms.tilemap, marshalTilemap2D(ctx, atoms, *a.tilemap, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (a.camera2d.has_value() &&
      !defineProp(ctx, obj.get(), atoms.camera2d, marshalCamera2D(ctx, atoms, *a.camera2d, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (a.light2d.has_value() &&
      !defineProp(ctx, obj.get(), atoms.light2d, marshalLight2D(ctx, atoms, *a.light2d, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (a.gameplay.has_value() &&
      !defineProp(ctx, obj.get(), atoms.gameplay, marshalGameplay(ctx, atoms, *a.gameplay, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (!a.omittedFields_.test(4) &&
      !defineProp(ctx, obj.get(), atoms.props, makeOpaqueMap(ctx, atoms, a.props, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (!a.omittedFields_.test(5) &&
      !defineProp(ctx, obj.get(), atoms.assetIds, makeStringArray(ctx, atoms, a.assetIds, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (!a.omittedFields_.test(6) &&
      !defineProp(ctx, obj.get(), atoms.behaviors,
                  marshalBehaviors(ctx, atoms, a.behaviors, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (e2d.spawnTick != 0 &&
      !defineProp(ctx, obj.get(), atoms.spawnTick,
                  JS_NewInt64(ctx, static_cast<int64_t>(e2d.spawnTick)), frozen)) {
    return JS_EXCEPTION;
  }
  if (e2d.runtimeAge != 0 &&
      !defineProp(ctx, obj.get(), atoms.runtimeAge,
                  JS_NewInt64(ctx, static_cast<int64_t>(e2d.runtimeAge)), frozen)) {
    return JS_EXCEPTION;
  }
  if (e2d.velocity.has_value() &&
      !defineProp(ctx, obj.get(), atoms.velocity, makeVec2(ctx, atoms, *e2d.velocity, frozen),
                  frozen)) {
    return JS_EXCEPTION;
  }
  if (e2d.touching.has_value() &&
      !defineProp(ctx, obj.get(), atoms.touching,
                  marshalTouching2D(ctx, atoms, *e2d.touching, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (e2d.visualOverride.has_value() &&
      !defineProp(ctx, obj.get(), atoms.visualOverride,
                  marshalVisualOverride2D(ctx, atoms, *e2d.visualOverride, frozen), frozen)) {
    return JS_EXCEPTION;
  }
  if (e2d.animation.has_value() &&
      !defineProp(ctx, obj.get(), atoms.animation, makeString(ctx, *e2d.animation), frozen)) {
    return JS_EXCEPTION;
  }
  if (e2d.animationTick.has_value() &&
      !defineProp(ctx, obj.get(), atoms.animationTick,
                  JS_NewInt64(ctx, static_cast<int64_t>(*e2d.animationTick)), frozen)) {
    return JS_EXCEPTION;
  }
  if (!freezeObject(ctx, obj.get())) {
    return JS_EXCEPTION;
  }
  return obj.release();
}

// --- Direct ScriptCall -> JSValue marshaling ---

std::size_t estimateInputBytes(const ScriptCall &call) {
  std::size_t bytes = 512 + call.dimension.size() + call.entityId.size() + call.behaviorId.size() +
                      call.scriptId.size() + call.sourceDigest.size() + call.state.raw.size();
  for (const auto &[k, v] : call.props) {
    bytes += k.size() + v.raw.size() + 8;
  }
  for (const auto &ev : call.events) {
    bytes += ev.raw.size() + 4;
  }
  bytes += call.queryResults.size() * 128;
  bytes += call.lifecycle.contacts.size() * 128;
  bytes += call.timers.size() * 64;
  for (const auto &[k, v] : call.input.extras) {
    bytes += k.size() + v.raw.size() + 8;
  }
  for (const auto &l : call.input.loaded) {
    bytes += l.scope.size() + l.slot.size() + l.data.raw.size() + 32;
  }
  bytes += call.input.actions.size() * 32;
  return bytes;
}

JSValue marshalScriptCall(JSContext *ctx, const AtomCache &atoms, const ScriptCall &call,
                          bool validateOnly, double effectiveMaxTickMs) {
  Value obj(ctx, JS_NewObject(ctx));
  if (JS_IsException(obj.get())) {
    return obj.release();
  }

  if (validateOnly) {
    if (!defineProp(ctx, obj.get(), atoms.validateOnly, JS_TRUE, false)) {
      return JS_EXCEPTION;
    }
    return obj.release();
  }

  if (!defineProp(ctx, obj.get(), atoms.dimension, makeString(ctx, call.dimension), false) ||
      !defineProp(ctx, obj.get(), atoms.entityId, makeString(ctx, call.entityId), false) ||
      !defineProp(ctx, obj.get(), atoms.behaviorId, makeString(ctx, call.behaviorId), false) ||
      !defineProp(ctx, obj.get(), atoms.tick, JS_NewInt64(ctx, static_cast<int64_t>(call.tick)),
                  false) ||
      !defineProp(ctx, obj.get(), atoms.rngState,
                  JS_NewInt64(ctx, static_cast<int64_t>(call.rngState)), false)) {
    return JS_EXCEPTION;
  }
  if (!call.scriptId.empty() &&
      !defineProp(ctx, obj.get(), atoms.scriptId, makeString(ctx, call.scriptId), false)) {
    return JS_EXCEPTION;
  }

  // camera
  {
    Value cam(ctx, JS_NewObject(ctx));
    if (JS_IsException(cam.get())) {
      return cam.release();
    }
    if (call.camera.valid) {
      if (!defineProp(ctx, cam.get(), atoms.position,
                      makeVec3(ctx, atoms, call.camera.position, false), false) ||
          !defineProp(ctx, cam.get(), atoms.target, makeVec3(ctx, atoms, call.camera.target, false),
                      false) ||
          !defineProp(ctx, cam.get(), atoms.up, makeVec3(ctx, atoms, call.camera.up, false),
                      false) ||
          !defineProp(ctx, cam.get(), atoms.forward,
                      makeVec3(ctx, atoms, call.camera.forward, false), false) ||
          !defineProp(ctx, cam.get(), atoms.fov, JS_NewFloat64(ctx, call.camera.fov), false) ||
          !defineProp(ctx, cam.get(), atoms.near, JS_NewFloat64(ctx, call.camera.near), false) ||
          !defineProp(ctx, cam.get(), atoms.far, JS_NewFloat64(ctx, call.camera.far), false) ||
          !defineProp(ctx, cam.get(), atoms.yaw, JS_NewFloat64(ctx, call.camera.yaw), false) ||
          !defineProp(ctx, cam.get(), atoms.pitch, JS_NewFloat64(ctx, call.camera.pitch), false)) {
        return JS_EXCEPTION;
      }
    }
    if (!defineProp(ctx, obj.get(), atoms.camera, cam.release(), false)) {
      return JS_EXCEPTION;
    }
  }

  // state (fast path for empty object)
  {
    JSValue stateVal = call.state.isEmptyObject() ? JS_NewObject(ctx)
                                                  : parseOpaqueToJS(ctx, atoms, call.state, false);
    if (!defineProp(ctx, obj.get(), atoms.state, stateVal, false)) {
      return JS_EXCEPTION;
    }
  }

  // props
  if (!defineProp(ctx, obj.get(), atoms.props, makeOpaqueMap(ctx, atoms, call.props, false),
                  false)) {
    return JS_EXCEPTION;
  }

  // events
  {
    Value arr(ctx, JS_NewArray(ctx));
    if (JS_IsException(arr.get())) {
      return arr.release();
    }
    for (std::size_t i = 0; i < call.events.size(); ++i) {
      if (!defineElem(ctx, arr.get(), static_cast<uint32_t>(i),
                      parseOpaqueToJS(ctx, atoms, call.events[i], false), false)) {
        return JS_EXCEPTION;
      }
    }
    if (!defineProp(ctx, obj.get(), atoms.events, arr.release(), false)) {
      return JS_EXCEPTION;
    }
  }

  // queryResults
  {
    Value arr(ctx, JS_NewArray(ctx));
    if (JS_IsException(arr.get())) {
      return arr.release();
    }
    for (std::size_t i = 0; i < call.queryResults.size(); ++i) {
      const auto &qr = call.queryResults[i];
      Value q(ctx, JS_NewObject(ctx));
      if (JS_IsException(q.get())) {
        return q.release();
      }
      if (!defineProp(ctx, q.get(), atoms.queryId, makeString(ctx, qr.queryId), false) ||
          !defineProp(ctx, q.get(), atoms.hit, JS_NewBool(ctx, qr.hit), false)) {
        return JS_EXCEPTION;
      }
      if (!qr.ownerId.empty() &&
          !defineProp(ctx, q.get(), atoms.ownerId, makeString(ctx, qr.ownerId), false)) {
        return JS_EXCEPTION;
      }
      if (qr.entityId.has_value() &&
          !defineProp(ctx, q.get(), atoms.entityId, makeString(ctx, *qr.entityId), false)) {
        return JS_EXCEPTION;
      }
      if (qr.fraction.has_value() &&
          !defineProp(ctx, q.get(), atoms.fraction, JS_NewFloat64(ctx, *qr.fraction), false)) {
        return JS_EXCEPTION;
      }
      if (qr.distance.has_value() &&
          !defineProp(ctx, q.get(), atoms.distance, JS_NewFloat64(ctx, *qr.distance), false)) {
        return JS_EXCEPTION;
      }
      if (qr.position.has_value()) {
        JSValue posVal = JS_UNDEFINED;
        if (const auto *p3 = std::get_if<Vec3>(&*qr.position)) {
          posVal = makeVec3(ctx, atoms, *p3, false);
        } else {
          posVal = makeVec2(ctx, atoms, std::get<schema::NativeGame2dVector>(*qr.position), false);
        }
        if (!defineProp(ctx, q.get(), atoms.position, posVal, false)) {
          return JS_EXCEPTION;
        }
      }
      if (qr.normal.has_value()) {
        JSValue normVal = JS_UNDEFINED;
        if (const auto *n3 = std::get_if<Vec3>(&*qr.normal)) {
          normVal = makeVec3(ctx, atoms, *n3, false);
        } else {
          normVal = makeVec2(ctx, atoms, std::get<schema::NativeGame2dVector>(*qr.normal), false);
        }
        if (!defineProp(ctx, q.get(), atoms.normal, normVal, false)) {
          return JS_EXCEPTION;
        }
      }
      if (!defineElem(ctx, arr.get(), static_cast<uint32_t>(i), q.release(), false)) {
        return JS_EXCEPTION;
      }
    }
    if (!defineProp(ctx, obj.get(), atoms.queryResults, arr.release(), false)) {
      return JS_EXCEPTION;
    }
  }

  // lifecycle
  {
    Value life(ctx, JS_NewObject(ctx));
    if (JS_IsException(life.get())) {
      return life.release();
    }
    if (call.lifecycle.destroy) {
      if (!defineProp(ctx, life.get(), atoms.destroy, JS_TRUE, false)) {
        return JS_EXCEPTION;
      }
    } else if (call.lifecycle.lateUpdate) {
      if (!defineProp(ctx, life.get(), atoms.lateUpdate, JS_TRUE, false)) {
        return JS_EXCEPTION;
      }
    } else {
      if (call.lifecycle.start && !defineProp(ctx, life.get(), atoms.start, JS_TRUE, false)) {
        return JS_EXCEPTION;
      }
      if (call.lifecycle.started && !defineProp(ctx, life.get(), atoms.started, JS_TRUE, false)) {
        return JS_EXCEPTION;
      }
      if (call.lifecycle.sceneEnter &&
          !defineProp(ctx, life.get(), atoms.sceneEnter, JS_TRUE, false)) {
        return JS_EXCEPTION;
      }
      Value contacts(ctx, JS_NewArray(ctx));
      if (JS_IsException(contacts.get())) {
        return contacts.release();
      }
      for (std::size_t i = 0; i < call.lifecycle.contacts.size(); ++i) {
        const auto &c = call.lifecycle.contacts[i];
        Value co(ctx, JS_NewObject(ctx));
        if (JS_IsException(co.get())) {
          return co.release();
        }
        if (!defineProp(ctx, co.get(), atoms.kind, makeString(ctx, c.kind), false) ||
            !defineProp(ctx, co.get(), atoms.a, makeString(ctx, c.a), false) ||
            !defineProp(ctx, co.get(), atoms.b, makeString(ctx, c.b), false) ||
            !defineProp(ctx, co.get(), atoms.sensor, JS_NewBool(ctx, c.sensor), false)) {
          return JS_EXCEPTION;
        }
        if (!c.phase.empty() &&
            !defineProp(ctx, co.get(), atoms.phase, makeString(ctx, c.phase), false)) {
          return JS_EXCEPTION;
        }
        if (c.normalX.has_value() &&
            !defineProp(ctx, co.get(), atoms.normalX, JS_NewFloat64(ctx, *c.normalX), false)) {
          return JS_EXCEPTION;
        }
        if (c.normalY.has_value() &&
            !defineProp(ctx, co.get(), atoms.normalY, JS_NewFloat64(ctx, *c.normalY), false)) {
          return JS_EXCEPTION;
        }
        if (c.normal.has_value() && !defineProp(ctx, co.get(), atoms.normal,
                                                makeVec3(ctx, atoms, *c.normal, false), false)) {
          return JS_EXCEPTION;
        }
        if (!defineElem(ctx, contacts.get(), static_cast<uint32_t>(i), co.release(), false)) {
          return JS_EXCEPTION;
        }
      }
      if (!defineProp(ctx, life.get(), atoms.contacts, contacts.release(), false)) {
        return JS_EXCEPTION;
      }
    }
    if (!defineProp(ctx, obj.get(), atoms.lifecycle, life.release(), false)) {
      return JS_EXCEPTION;
    }
  }

  // timers
  {
    Value timers(ctx, JS_NewArray(ctx));
    if (JS_IsException(timers.get())) {
      return timers.release();
    }
    for (std::size_t i = 0; i < call.timers.size(); ++i) {
      const auto &t = call.timers[i];
      Value to(ctx, JS_NewObject(ctx));
      if (JS_IsException(to.get())) {
        return to.release();
      }
      if (!defineProp(ctx, to.get(), atoms.name, makeString(ctx, t.name), false) ||
          !defineProp(ctx, to.get(), atoms.at, JS_NewInt64(ctx, static_cast<int64_t>(t.at)),
                      false)) {
        return JS_EXCEPTION;
      }
      if (t.every.has_value() &&
          !defineProp(ctx, to.get(), atoms.every, JS_NewInt64(ctx, static_cast<int64_t>(*t.every)),
                      false)) {
        return JS_EXCEPTION;
      }
      if (!defineElem(ctx, timers.get(), static_cast<uint32_t>(i), to.release(), false)) {
        return JS_EXCEPTION;
      }
    }
    if (!defineProp(ctx, obj.get(), atoms.timers, timers.release(), false)) {
      return JS_EXCEPTION;
    }
  }

  // input (TickInput)
  {
    Value in(ctx, JS_NewObject(ctx));
    if (JS_IsException(in.get())) {
      return in.release();
    }
    for (const auto &[k, v] : call.input.extras) {
      if (!definePropStr(ctx, in.get(), k.c_str(), parseOpaqueToJS(ctx, atoms, v, false), false)) {
        return JS_EXCEPTION;
      }
    }
    if (call.input.move.has_value()) {
      JSValue moveVal = JS_UNDEFINED;
      if (const auto *v3 = std::get_if<Vec3>(&*call.input.move)) {
        moveVal = makeVec3(ctx, atoms, *v3, false);
      } else {
        moveVal =
            makeVec2(ctx, atoms, std::get<schema::NativeGame2dVector>(*call.input.move), false);
      }
      if (!defineProp(ctx, in.get(), atoms.move, moveVal, false)) {
        return JS_EXCEPTION;
      }
    }
    if (call.input.jump && !defineProp(ctx, in.get(), atoms.jump, JS_TRUE, false)) {
      return JS_EXCEPTION;
    }
    if (call.input.look.has_value() &&
        !defineProp(ctx, in.get(), atoms.look, makeVec2(ctx, atoms, *call.input.look, false),
                    false)) {
      return JS_EXCEPTION;
    }
    if (!call.input.actions.empty()) {
      Value acts(ctx, JS_NewObject(ctx));
      if (JS_IsException(acts.get())) {
        return acts.release();
      }
      for (const auto &[k, v] : call.input.actions) {
        if (!definePropStr(ctx, acts.get(), k.c_str(), JS_NewBool(ctx, v), false)) {
          return JS_EXCEPTION;
        }
      }
      if (!defineProp(ctx, in.get(), atoms.actions, acts.release(), false)) {
        return JS_EXCEPTION;
      }
    }
    if (!call.input.loaded.empty()) {
      Value loaded(ctx, JS_NewArray(ctx));
      if (JS_IsException(loaded.get())) {
        return loaded.release();
      }
      for (std::size_t i = 0; i < call.input.loaded.size(); ++i) {
        const auto &e = call.input.loaded[i];
        Value eo(ctx, JS_NewObject(ctx));
        if (JS_IsException(eo.get())) {
          return eo.release();
        }
        if (!defineProp(ctx, eo.get(), atoms.scope, makeString(ctx, e.scope), false) ||
            !defineProp(ctx, eo.get(), atoms.slot, makeString(ctx, e.slot), false) ||
            !defineProp(ctx, eo.get(), atoms.data, parseOpaqueToJS(ctx, atoms, e.data, false),
                        false)) {
          return JS_EXCEPTION;
        }
        if (!defineElem(ctx, loaded.get(), static_cast<uint32_t>(i), eo.release(), false)) {
          return JS_EXCEPTION;
        }
      }
      if (!defineProp(ctx, in.get(), atoms.loaded, loaded.release(), false)) {
        return JS_EXCEPTION;
      }
    }
    if (!defineProp(ctx, obj.get(), atoms.input, in.release(), false)) {
      return JS_EXCEPTION;
    }
  }

  // limits
  {
    Value lim(ctx, JS_NewObject(ctx));
    if (JS_IsException(lim.get())) {
      return lim.release();
    }
    if (!defineProp(ctx, lim.get(), atoms.maxCommands, JS_NewInt32(ctx, call.limits.maxCommands),
                    false) ||
        !defineProp(ctx, lim.get(), atoms.maxTickMs, JS_NewFloat64(ctx, effectiveMaxTickMs),
                    false) ||
        !defineProp(ctx, lim.get(), atoms.maxStateBytes,
                    JS_NewInt32(ctx, call.limits.maxStateBytes), false) ||
        !defineProp(ctx, lim.get(), atoms.maxTimers, JS_NewInt32(ctx, call.limits.maxTimers),
                    false)) {
      return JS_EXCEPTION;
    }
    if (!defineProp(ctx, obj.get(), atoms.limits, lim.release(), false)) {
      return JS_EXCEPTION;
    }
  }

  return obj.release();
}

// --- Direct C++ JSON serialization & validation from JSValue ---

struct JsonSerializeOpts {
  std::size_t maxBytes = 65536;
  std::size_t maxDepth = MAX_JSON_DEPTH;
  bool strictState = false;
  bool enforceSaveRules = false;
  std::size_t saveKeyCount = 0;
  std::string scriptId;
};

struct JsExceptionSignal : std::exception {
  const char *what() const noexcept override { return "QuickJS exception"; }
};

void appendJsonString(std::string &out, std::string_view text, const JsonSerializeOpts &opts) {
  out.push_back('"');
  for (const char ch : text) {
    const auto c = static_cast<unsigned char>(ch);
    switch (c) {
    case '"':
      out += "\\\"";
      break;
    case '\\':
      out += "\\\\";
      break;
    case '\b':
      out += "\\b";
      break;
    case '\f':
      out += "\\f";
      break;
    case '\n':
      out += "\\n";
      break;
    case '\r':
      out += "\\r";
      break;
    case '\t':
      out += "\\t";
      break;
    default:
      if (c < 0x20U) {
        static constexpr char kHex[] = "0123456789abcdef";
        const auto uc = static_cast<unsigned int>(c);
        out += "\\u00";
        out.push_back(kHex[(uc >> 4U) & 0x0fU]);
        out.push_back(kHex[uc & 0x0fU]);
      } else {
        out.push_back(ch);
      }
      break;
    }
    if (out.size() > opts.maxBytes) {
      if (opts.enforceSaveRules) {
        throw Error("resource_limit", "JSON save data must be an object of at most 16384 bytes");
      }
      throw GuestError{Error("SCRIPT_LIMIT", "Script state exceeds byte budget", opts.scriptId)};
    }
  }
  out.push_back('"');
  if (out.size() > opts.maxBytes) {
    if (opts.enforceSaveRules) {
      throw Error("resource_limit", "JSON save data must be an object of at most 16384 bytes");
    }
    throw GuestError{Error("SCRIPT_LIMIT", "Script state exceeds byte budget", opts.scriptId)};
  }
}

void serializeJsValueImpl(JSContext *ctx, const AtomCache &atoms, JSValueConst val,
                          std::string &out, JsonSerializeOpts &opts, std::size_t depth,
                          std::vector<void *> &ancestors) {
  if (JS_IsNull(val)) {
    out += "null";
  } else if (JS_IsBool(val)) {
    out += JS_ToBool(ctx, val) ? "true" : "false";
  } else if (JS_IsNumber(val)) {
    if (JS_VALUE_GET_TAG(val) == JS_TAG_INT) {
      char buf[16];
      const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), JS_VALUE_GET_INT(val));
      if (ec == std::errc{}) {
        out.append(buf, static_cast<std::size_t>(ptr - buf));
      }
    } else {
      double d = 0.0;
      if (JS_ToFloat64(ctx, &d, val) < 0) {
        throw JsExceptionSignal{};
      }
      if (!std::isfinite(d)) {
        if (opts.strictState) {
          throw GuestError{
              Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
        }
        throw Error("validation_error", "Number must be finite");
      }
      std::size_t len = 0;
      const char *numStr = JS_ToCStringLen(ctx, &len, val);
      if (!numStr) {
        throw JsExceptionSignal{};
      }
      CStringGuard guard(ctx, numStr, len);
      out.append(guard.view());
    }
  } else if (JS_IsString(val)) {
    std::size_t len = 0;
    const char *str = JS_ToCStringLen(ctx, &len, val);
    if (!str) {
      throw JsExceptionSignal{};
    }
    CStringGuard guard(ctx, str, len);
    appendJsonString(out, guard.view(), opts);
  } else if (JS_IsUndefined(val) || JS_IsFunction(ctx, val) || JS_IsSymbol(val) ||
             JS_IsBigInt(ctx, val)) {
    if (opts.strictState) {
      throw GuestError{Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
    }
    throw Error("validation_error", "Value must be JSON serializable");
  } else if (JS_IsObject(val)) {
    if (depth >= opts.maxDepth) {
      if (opts.enforceSaveRules) {
        throw Error("resource_limit", "JSON save depth exceeds 16");
      }
      throw Error("validation_error", "JSON nesting exceeds 128 levels");
    }
    void *ptr = JS_VALUE_GET_PTR(val);
    if (std::find(ancestors.begin(), ancestors.end(), ptr) != ancestors.end()) {
      throw GuestError{Error("SCRIPT_ERROR", "Circular structure in JSON value", opts.scriptId)};
    }
    ancestors.push_back(ptr);
    struct PopGuard {
      std::vector<void *> &stack;
      explicit PopGuard(std::vector<void *> &s) noexcept : stack(s) {}
      ~PopGuard() { stack.pop_back(); }
      PopGuard(const PopGuard &) = delete;
      PopGuard &operator=(const PopGuard &) = delete;
      PopGuard(PopGuard &&) = delete;
      PopGuard &operator=(PopGuard &&) = delete;
    } popGuard(ancestors);

    // Honor custom toJSON() on objects (matching JSON.stringify).
    if (JS_IsArray(ctx, val) == 0) {
      Value toJsonFn(ctx, JS_GetProperty(ctx, val, atoms.toJSON));
      if (JS_IsException(toJsonFn.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsFunction(ctx, toJsonFn.get())) {
        Value converted(ctx, JS_Call(ctx, toJsonFn.get(), val, 0, nullptr));
        if (JS_IsException(converted.get())) {
          throw JsExceptionSignal{};
        }
        serializeJsValueImpl(ctx, atoms, converted.get(), out, opts, depth + 1, ancestors);
        return;
      }
    }

    const int isArr = JS_IsArray(ctx, val);
    if (isArr < 0) {
      throw JsExceptionSignal{};
    }
    if (isArr == 1) {
      Value lenVal(ctx, JS_GetProperty(ctx, val, atoms.length));
      if (JS_IsException(lenVal.get())) {
        throw JsExceptionSignal{};
      }
      int64_t arrLen = 0;
      if (JS_ToInt64(ctx, &arrLen, lenVal.get()) < 0 || arrLen < 0) {
        throw JsExceptionSignal{};
      }
      out.push_back('[');
      for (int64_t i = 0; i < arrLen; ++i) {
        if (i > 0) {
          out.push_back(',');
        }
        Value elem(ctx, JS_GetPropertyUint32(ctx, val, static_cast<uint32_t>(i)));
        if (JS_IsException(elem.get())) {
          throw JsExceptionSignal{};
        }
        serializeJsValueImpl(ctx, atoms, elem.get(), out, opts, depth + 1, ancestors);
      }
      out.push_back(']');
    } else {
      JSPropertyEnum *tab = nullptr;
      uint32_t propLen = 0;
      if (JS_GetOwnPropertyNames(ctx, &tab, &propLen, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) <
          0) {
        throw JsExceptionSignal{};
      }
      PropertyEnumGuard guard(ctx, tab, propLen);
      out.push_back('{');
      bool first = true;
      for (uint32_t i = 0; i < propLen; ++i) {
        Value propVal(ctx, JS_GetProperty(ctx, val, tab[i].atom));
        if (JS_IsException(propVal.get())) {
          throw JsExceptionSignal{};
        }
        if (!opts.strictState && JS_IsUndefined(propVal.get())) {
          continue;
        }
        std::size_t keyLen = 0;
        const char *keyStr = JS_AtomToCStringLen(ctx, &keyLen, tab[i].atom);
        if (!keyStr) {
          throw JsExceptionSignal{};
        }
        CStringGuard keyGuard(ctx, keyStr, keyLen);
        const std::string_view keyView = keyGuard.view();
        if (opts.enforceSaveRules) {
          if (++opts.saveKeyCount > MAX_SAVE_DATA_KEYS || keyView == "__proto__" ||
              keyView == "constructor" || keyView == "prototype") {
            throw Error("resource_limit", "JSON save contains forbidden keys or exceeds 256 keys");
          }
        }
        if (!first) {
          out.push_back(',');
        }
        first = false;
        appendJsonString(out, keyView, opts);
        out.push_back(':');
        serializeJsValueImpl(ctx, atoms, propVal.get(), out, opts, depth + 1, ancestors);
      }
      out.push_back('}');
    }
  } else {
    if (opts.strictState) {
      throw GuestError{Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
    }
    throw Error("validation_error", "Unsupported JS value");
  }

  if (out.size() > opts.maxBytes) {
    if (opts.enforceSaveRules) {
      throw Error("resource_limit", "JSON save data must be an object of at most 16384 bytes");
    }
    throw GuestError{Error("SCRIPT_LIMIT", "Script state exceeds byte budget", opts.scriptId)};
  }
}

std::string serializeStrictState(JSContext *ctx, const AtomCache &atoms, JSValueConst val,
                                 std::size_t maxStateBytes, const std::string &scriptId) {
  // Ultra-fast path for unmodified empty plain object {} (e.g. scripts that omit state).
  if (isPlainObject(ctx, val)) {
    Value toJsonFn(ctx, JS_GetProperty(ctx, val, atoms.toJSON));
    if (JS_IsException(toJsonFn.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(toJsonFn.get())) {
      JSPropertyEnum *tab = nullptr;
      uint32_t propLen = 0;
      if (JS_GetOwnPropertyNames(ctx, &tab, &propLen, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) <
          0) {
        throw JsExceptionSignal{};
      }
      PropertyEnumGuard guard(ctx, tab, propLen);
      if (propLen == 0) {
        if (maxStateBytes < 2) {
          throw GuestError{Error("SCRIPT_LIMIT", "Script state exceeds byte budget", scriptId)};
        }
        return "{}";
      }
    }
  }
  std::string out;
  out.reserve(128);
  JsonSerializeOpts opts;
  opts.maxBytes = maxStateBytes;
  opts.maxDepth = MAX_JSON_DEPTH;
  opts.strictState = true;
  opts.scriptId = scriptId;
  std::vector<void *> ancestors;
  ancestors.reserve(8);
  serializeJsValueImpl(ctx, atoms, val, out, opts, 0, ancestors);
  return out;
}

// --- Direct JSValue -> typed ScriptCommandVariant decoding & validation ---

[[noreturn]] void invalidCmd(const char *message) { throw Error("validation_error", message); }

std::string readString(JSContext *ctx, JSValueConst val) {
  if (!JS_IsString(val)) {
    invalidCmd("Expected string");
  }
  std::size_t len = 0;
  const char *ptr = JS_ToCStringLen(ctx, &len, val);
  if (!ptr) {
    throw JsExceptionSignal{};
  }
  CStringGuard guard(ctx, ptr, len);
  return std::string(guard.view());
}

std::string readId(JSContext *ctx, JSValueConst val) {
  auto s = readString(ctx, val);
  if (!isValidIdentifier(s)) {
    invalidCmd("String does not match pattern");
  }
  return s;
}

double readFiniteDouble(JSContext *ctx, JSValueConst val) {
  if (!JS_IsNumber(val)) {
    invalidCmd("Expected number");
  }
  double d = 0.0;
  if (JS_ToFloat64(ctx, &d, val) < 0) {
    throw JsExceptionSignal{};
  }
  if (!std::isfinite(d)) {
    invalidCmd("Number must be finite");
  }
  return d;
}

double readBoundedDouble(JSContext *ctx, JSValueConst val, double minVal, bool minExcl,
                         double maxVal) {
  const double d = readFiniteDouble(ctx, val);
  if (minExcl ? (d <= minVal) : (d < minVal)) {
    invalidCmd(minExcl ? "Number must exceed exclusive minimum" : "Number below minimum");
  }
  if (d > maxVal) {
    invalidCmd("Number above maximum");
  }
  return d;
}

int64_t readBoundedInt(JSContext *ctx, JSValueConst val, int64_t minVal, int64_t maxVal) {
  const double d = readFiniteDouble(ctx, val);
  if (std::floor(d) != d) {
    invalidCmd("Expected integer");
  }
  if (d < static_cast<double>(minVal)) {
    invalidCmd("Number below minimum");
  }
  if (d > static_cast<double>(maxVal)) {
    invalidCmd("Number above maximum");
  }
  return static_cast<int64_t>(d);
}

bool readBool(JSContext *ctx, JSValueConst val) {
  if (!JS_IsBool(val)) {
    invalidCmd("Expected boolean");
  }
  return JS_ToBool(ctx, val) != 0;
}

std::array<double, 3> readVec3(JSContext *ctx, const AtomCache &atoms, JSValueConst val) {
  if (JS_IsArray(ctx, val) != 1) {
    invalidCmd("Expected array");
  }
  Value lenVal(ctx, JS_GetProperty(ctx, val, atoms.length));
  if (JS_IsException(lenVal.get())) {
    throw JsExceptionSignal{};
  }
  int64_t len = 0;
  if (JS_ToInt64(ctx, &len, lenVal.get()) < 0) {
    throw JsExceptionSignal{};
  }
  if (len != 3) {
    invalidCmd(len < 3 ? "Array too short" : "Array too long");
  }
  std::array<double, 3> out{};
  for (uint32_t i = 0; i < 3; ++i) {
    Value elem(ctx, JS_GetPropertyUint32(ctx, val, i));
    if (JS_IsException(elem.get())) {
      throw JsExceptionSignal{};
    }
    out[i] = readFiniteDouble(ctx, elem.get());
  }
  return out;
}

std::array<double, 4> readQuat(JSContext *ctx, const AtomCache &atoms, JSValueConst val) {
  if (JS_IsArray(ctx, val) != 1) {
    invalidCmd("Expected array");
  }
  Value lenVal(ctx, JS_GetProperty(ctx, val, atoms.length));
  if (JS_IsException(lenVal.get())) {
    throw JsExceptionSignal{};
  }
  int64_t len = 0;
  if (JS_ToInt64(ctx, &len, lenVal.get()) < 0) {
    throw JsExceptionSignal{};
  }
  if (len != 4) {
    invalidCmd(len < 4 ? "Array too short" : "Array too long");
  }
  std::array<double, 4> out{};
  for (uint32_t i = 0; i < 4; ++i) {
    Value elem(ctx, JS_GetPropertyUint32(ctx, val, i));
    if (JS_IsException(elem.get())) {
      throw JsExceptionSignal{};
    }
    out[i] = readFiniteDouble(ctx, elem.get());
  }
  return out;
}

schema::NativeGame2dVector readVec2(JSContext *ctx, const AtomCache &atoms, JSValueConst val) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGame2dVector out;
  out.omittedFields_.reset();
  bool hasX = false;
  bool hasY = false;
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    if (tab[i].atom == atoms.x) {
      out.x = readFiniteDouble(ctx, pv.get());
      hasX = true;
    } else if (tab[i].atom == atoms.y) {
      out.y = readFiniteDouble(ctx, pv.get());
      hasY = true;
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  if (!hasX || !hasY) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGame2dEntitySpriteFrame readSpriteFrame2D(JSContext *ctx, const AtomCache &atoms,
                                                        JSValueConst val) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGame2dEntitySpriteFrame out;
  out.omittedFields_.reset();
  bool hasX = false, hasY = false, hasW = false, hasH = false;
  const auto maxSafe = static_cast<int64_t>(MAX_SAFE_INTEGER);
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    if (tab[i].atom == atoms.x) {
      out.x = readBoundedInt(ctx, pv.get(), 0, maxSafe);
      hasX = true;
    } else if (tab[i].atom == atoms.y) {
      out.y = readBoundedInt(ctx, pv.get(), 0, maxSafe);
      hasY = true;
    } else if (tab[i].atom == atoms.width) {
      out.width = readBoundedInt(ctx, pv.get(), 1, maxSafe);
      hasW = true;
    } else if (tab[i].atom == atoms.height) {
      out.height = readBoundedInt(ctx, pv.get(), 1, maxSafe);
      hasH = true;
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  if (!hasX || !hasY || !hasW || !hasH) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGame2dVisualOverride readVisualOverride2D(JSContext *ctx, const AtomCache &atoms,
                                                        JSValueConst val) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGame2dVisualOverride out;
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.frame) {
      out.frame = readSpriteFrame2D(ctx, atoms, pv.get());
    } else if (a == atoms.tint) {
      out.tint = readString(ctx, pv.get());
    } else if (a == atoms.opacity) {
      out.opacity = readBoundedDouble(ctx, pv.get(), 0.0, false, 1.0);
    } else if (a == atoms.flipX) {
      out.flipX = readBool(ctx, pv.get());
    } else if (a == atoms.rotation) {
      out.rotation = readFiniteDouble(ctx, pv.get());
    } else if (a == atoms.scaleX) {
      out.scaleX =
          readBoundedDouble(ctx, pv.get(), 0.0, true, std::numeric_limits<double>::infinity());
    } else if (a == atoms.scaleY) {
      out.scaleY =
          readBoundedDouble(ctx, pv.get(), 0.0, true, std::numeric_limits<double>::infinity());
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  return out;
}

schema::OpaqueJson readOpaqueValue(JSContext *ctx, const AtomCache &atoms, JSValueConst val,
                                   const std::string &scriptId) {
  std::string raw;
  JsonSerializeOpts opts;
  opts.maxBytes = MAX_INPUT_BYTES;
  opts.maxDepth = MAX_JSON_DEPTH;
  opts.strictState = false;
  opts.scriptId = scriptId;
  std::vector<void *> ancestors;
  serializeJsValueImpl(ctx, atoms, val, raw, opts, 0, ancestors);
  return schema::OpaqueJson{std::move(raw)};
}

std::map<std::string, schema::OpaqueJson> readPropsMap(JSContext *ctx, const AtomCache &atoms,
                                                       JSValueConst val,
                                                       const std::string &scriptId) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  std::map<std::string, schema::OpaqueJson> out;
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    std::size_t keyLen = 0;
    const char *keyStr = JS_AtomToCStringLen(ctx, &keyLen, tab[i].atom);
    if (!keyStr) {
      throw JsExceptionSignal{};
    }
    CStringGuard keyGuard(ctx, keyStr, keyLen);
    if (utf16Length(keyGuard.view()) > 128) {
      invalidCmd("String too long");
    }
    out.emplace(std::string(keyGuard.view()), readOpaqueValue(ctx, atoms, pv.get(), scriptId));
  }
  return out;
}

std::map<std::string, schema::OpaqueJson> readValidatedSaveData(JSContext *ctx,
                                                                const AtomCache &atoms,
                                                                JSValueConst val,
                                                                const std::string &scriptId) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  std::map<std::string, schema::OpaqueJson> out;
  JsonSerializeOpts opts;
  opts.maxBytes = MAX_SAVE_DATA_BYTES;
  opts.maxDepth = MAX_SAVE_DATA_DEPTH;
  opts.strictState = false;
  opts.enforceSaveRules = true;
  opts.scriptId = scriptId;
  std::vector<void *> ancestors;
  ancestors.push_back(JS_VALUE_GET_PTR(val));

  // Track exact total JSON byte size for the top-level object `{...}`.
  std::size_t totalBytes = 2; // {}
  bool first = true;
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    std::size_t keyLen = 0;
    const char *keyStr = JS_AtomToCStringLen(ctx, &keyLen, tab[i].atom);
    if (!keyStr) {
      throw JsExceptionSignal{};
    }
    CStringGuard keyGuard(ctx, keyStr, keyLen);
    const std::string_view keyView = keyGuard.view();
    if (++opts.saveKeyCount > MAX_SAVE_DATA_KEYS || keyView == "__proto__" ||
        keyView == "constructor" || keyView == "prototype") {
      throw Error("resource_limit", "JSON save contains forbidden keys or exceeds 256 keys");
    }
    std::string escapedKey;
    appendJsonString(escapedKey, keyView, opts);
    std::string serializedVal;
    serializeJsValueImpl(ctx, atoms, pv.get(), serializedVal, opts, 1, ancestors);
    totalBytes += (first ? 0U : 1U) + escapedKey.size() + 1U + serializedVal.size();
    first = false;
    if (totalBytes > MAX_SAVE_DATA_BYTES) {
      throw Error("resource_limit", "JSON save data must be an object of at most 16384 bytes");
    }
    out.emplace(std::string(keyView), schema::OpaqueJson{std::move(serializedVal)});
  }
  return out;
}

schema::NativeSaveScope readSaveScope(JSContext *ctx, JSValueConst val) {
  const auto s = readString(ctx, val);
  if (s == "progress") {
    return schema::NativeSaveScope::Progress;
  }
  if (s == "settings") {
    return schema::NativeSaveScope::Settings;
  }
  invalidCmd("Unexpected enumeration value");
}

schema::NativeGameGameplay readGameplay(JSContext *ctx, const AtomCache &atoms, JSValueConst val) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGameGameplay out;
  out.omittedFields_.reset();
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.health) {
      out.health = readBoundedDouble(ctx, pv.get(), 0.0, false, 1000000.0);
    } else if (a == atoms.scoreValue) {
      out.scoreValue = readBoundedDouble(ctx, pv.get(), -1000000.0, false, 1000000.0);
    } else if (a == atoms.collectible) {
      out.collectible = readBool(ctx, pv.get());
    } else if (a == atoms.lifetimeTicks) {
      out.lifetimeTicks = readBoundedInt(ctx, pv.get(), 1, 1000000);
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  return out;
}

schema::NativeGameTransform readTransform3D(JSContext *ctx, const AtomCache &atoms,
                                            JSValueConst val) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGameTransform out;
  out.omittedFields_.reset();
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.position) {
      out.position = readVec3(ctx, atoms, pv.get());
    } else if (a == atoms.rotation) {
      out.rotation = readQuat(ctx, atoms, pv.get());
    } else if (a == atoms.scale) {
      out.scale = readVec3(ctx, atoms, pv.get());
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  return out;
}

schema::NativeGame2dTransform readTransform2D(JSContext *ctx, const AtomCache &atoms,
                                              JSValueConst val) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGame2dTransform out;
  out.omittedFields_.reset();
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.x) {
      out.x = readFiniteDouble(ctx, pv.get());
    } else if (a == atoms.y) {
      out.y = readFiniteDouble(ctx, pv.get());
    } else if (a == atoms.rotation) {
      out.rotation = readFiniteDouble(ctx, pv.get());
    } else if (a == atoms.scaleX) {
      out.scaleX =
          readBoundedDouble(ctx, pv.get(), 0.0, true, std::numeric_limits<double>::infinity());
    } else if (a == atoms.scaleY) {
      out.scaleY =
          readBoundedDouble(ctx, pv.get(), 0.0, true, std::numeric_limits<double>::infinity());
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  return out;
}

schema::NativeGameBehavior readBehavior(JSContext *ctx, const AtomCache &atoms, JSValueConst val,
                                        const std::string &scriptId) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGameBehavior out;
  out.omittedFields_.reset();
  bool hasId = false;
  bool hasScriptId = false;
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.id) {
      out.id = readId(ctx, pv.get());
      hasId = true;
    } else if (a == atoms.scriptId) {
      out.scriptId = readId(ctx, pv.get());
      hasScriptId = true;
    } else if (a == atoms.props) {
      out.props = readPropsMap(ctx, atoms, pv.get(), scriptId);
    } else if (a == atoms.maxCommands) {
      out.maxCommands = readBoundedInt(ctx, pv.get(), 1, 1024);
    } else if (a == atoms.maxTickMs) {
      out.maxTickMs = readBoundedDouble(ctx, pv.get(), 0.0, true, 20.0);
    } else if (a == atoms.maxStateBytes) {
      out.maxStateBytes = readBoundedInt(ctx, pv.get(), 1, 1048576);
    } else if (a == atoms.maxTimers) {
      out.maxTimers = readBoundedInt(ctx, pv.get(), 0, 128);
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  if (!hasId || !hasScriptId) {
    invalidCmd("Required field missing");
  }
  return out;
}

std::vector<schema::NativeGameBehavior> readBehaviors(JSContext *ctx, const AtomCache &atoms,
                                                      JSValueConst val,
                                                      const std::string &scriptId) {
  if (JS_IsArray(ctx, val) != 1) {
    invalidCmd("Expected array");
  }
  Value lenVal(ctx, JS_GetProperty(ctx, val, atoms.length));
  if (JS_IsException(lenVal.get())) {
    throw JsExceptionSignal{};
  }
  int64_t len = 0;
  if (JS_ToInt64(ctx, &len, lenVal.get()) < 0) {
    throw JsExceptionSignal{};
  }
  if (len < 0 || len > 128) {
    invalidCmd("Array too long");
  }
  std::vector<schema::NativeGameBehavior> out;
  out.reserve(static_cast<std::size_t>(len));
  for (int64_t i = 0; i < len; ++i) {
    Value elem(ctx, JS_GetPropertyUint32(ctx, val, static_cast<uint32_t>(i)));
    if (JS_IsException(elem.get())) {
      throw JsExceptionSignal{};
    }
    out.push_back(readBehavior(ctx, atoms, elem.get(), scriptId));
  }
  return out;
}

std::vector<std::string> readIdArray(JSContext *ctx, const AtomCache &atoms, JSValueConst val,
                                     int64_t maxItems) {
  if (JS_IsArray(ctx, val) != 1) {
    invalidCmd("Expected array");
  }
  Value lenVal(ctx, JS_GetProperty(ctx, val, atoms.length));
  if (JS_IsException(lenVal.get())) {
    throw JsExceptionSignal{};
  }
  int64_t len = 0;
  if (JS_ToInt64(ctx, &len, lenVal.get()) < 0) {
    throw JsExceptionSignal{};
  }
  if (len < 0 || len > maxItems) {
    invalidCmd("Array too long");
  }
  std::vector<std::string> out;
  out.reserve(static_cast<std::size_t>(len));
  for (int64_t i = 0; i < len; ++i) {
    Value elem(ctx, JS_GetPropertyUint32(ctx, val, static_cast<uint32_t>(i)));
    if (JS_IsException(elem.get())) {
      throw JsExceptionSignal{};
    }
    out.push_back(readId(ctx, elem.get()));
  }
  return out;
}

schema::NativeGameBody readBody3D(JSContext *ctx, const AtomCache &atoms, JSValueConst val) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGameBody out;
  out.omittedFields_.reset();
  bool hasType = false;
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.type) {
      const auto parsed = schema::fromJsonString_NativeGameBodyType(readString(ctx, pv.get()));
      if (!parsed.has_value()) {
        invalidCmd("Unexpected enumeration value");
      }
      out.type = *parsed;
      hasType = true;
    } else if (a == atoms.mass) {
      out.mass = readBoundedDouble(ctx, pv.get(), 0.0, true, 1000000.0);
    } else if (a == atoms.velocity) {
      out.velocity = readVec3(ctx, atoms, pv.get());
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  if (!hasType) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGameCharacter readCharacter3D(JSContext *ctx, const AtomCache &atoms,
                                            JSValueConst val) {
  if (!isPlainObject(ctx, val)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, val, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);
  schema::NativeGameCharacter out;
  out.omittedFields_.reset();
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, val, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.speed) {
      out.speed = readBoundedDouble(ctx, pv.get(), 0.0, false, 1000.0);
    } else if (a == atoms.jumpSpeed) {
      out.jumpSpeed = readBoundedDouble(ctx, pv.get(), 0.0, false, 1000.0);
    } else if (a == atoms.maxSlopeDegrees) {
      out.maxSlopeDegrees = readBoundedDouble(ctx, pv.get(), 0.0, false, 89.0);
    } else if (a == atoms.stepHeight) {
      out.stepHeight = readBoundedDouble(ctx, pv.get(), 0.0, false, 10.0);
    } else {
      invalidCmd("Value is forbidden");
    }
  }
  return out;
}

const Json &spawnCommandSchema(bool is2D) {
  static const Json schema3d = [] {
    const Json root = Json::parse(EmbeddedCommandsSchema);
    for (const auto &branch : root.at("oneOf")) {
      if (branch.contains("properties") && branch.at("properties").contains("kind") &&
          branch.at("properties").at("kind").value("const", "") == "spawn") {
        Json single = branch;
        if (root.contains("$defs")) {
          single["$defs"] = root.at("$defs");
        }
        return single;
      }
    }
    return root;
  }();
  static const Json schema2d = [] {
    const Json root = Json::parse(EmbeddedCommands2DSchema);
    for (const auto &branch : root.at("oneOf")) {
      if (branch.contains("properties") && branch.at("properties").contains("kind") &&
          branch.at("properties").at("kind").value("const", "") == "spawn") {
        Json single = branch;
        if (root.contains("$defs")) {
          single["$defs"] = root.at("$defs");
        }
        return single;
      }
    }
    return root;
  }();
  return is2D ? schema2d : schema3d;
}

ScriptCommandVariant decodeSpawnFallback(JSContext *ctx, JSValueConst cmdVal, bool is2D) {
  Value jsonStr(ctx, JS_JSONStringify(ctx, cmdVal, JS_UNDEFINED, JS_UNDEFINED));
  if (JS_IsException(jsonStr.get())) {
    throw JsExceptionSignal{};
  }
  if (!JS_IsString(jsonStr.get())) {
    invalidCmd("Expected object");
  }
  std::size_t len = 0;
  const char *text = JS_ToCStringLen(ctx, &len, jsonStr.get());
  if (!text) {
    throw JsExceptionSignal{};
  }
  CStringGuard guard(ctx, text, len);
  Json parsed = Json::parse(guard.view());
  Json normalized = normalizeSchema(spawnCommandSchema(is2D), std::move(parsed));
  if (is2D) {
    return ScriptCommandVariant{schema::fromJson_NativeGame2dScriptCommand(normalized)};
  }
  return ScriptCommandVariant{schema::fromJson_NativeGameScriptCommand(normalized)};
}

ScriptCommandVariant decodeSpawn3D(JSContext *ctx, const AtomCache &atoms, JSValueConst cmdVal,
                                   JSValueConst entityVal, const std::string &scriptId) {
  if (!isPlainObject(ctx, entityVal)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, entityVal, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) <
      0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);

  // Check if any complex/unknown key is present; if so, delegate cleanly to single-branch schema
  // normalizer.
  for (uint32_t i = 0; i < len; ++i) {
    const JSAtom a = tab[i].atom;
    if (a != atoms.id && a != atoms.name && a != atoms.parentId && a != atoms.prefabId &&
        a != atoms.transform && a != atoms.gameplay && a != atoms.body && a != atoms.character &&
        a != atoms.props && a != atoms.assetIds && a != atoms.behaviors) {
      return decodeSpawnFallback(ctx, cmdVal, false);
    }
  }

  schema::NativeGameScriptCommandSpawn cmd;
  cmd.kind = "spawn";
  cmd.omittedFields_.reset();
  cmd.entity.omittedFields_.reset();
  cmd.entity.transform.omittedFields_.reset();
  bool hasId = false;
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, entityVal, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.id) {
      cmd.entity.id = readId(ctx, pv.get());
      hasId = true;
    } else if (a == atoms.name) {
      auto s = readString(ctx, pv.get());
      if (utf16Length(s) > 256) {
        invalidCmd("String too long");
      }
      cmd.entity.name = std::move(s);
    } else if (a == atoms.parentId) {
      cmd.entity.parentId = readId(ctx, pv.get());
    } else if (a == atoms.prefabId) {
      cmd.entity.prefabId = readId(ctx, pv.get());
    } else if (a == atoms.transform) {
      cmd.entity.transform = readTransform3D(ctx, atoms, pv.get());
    } else if (a == atoms.gameplay) {
      cmd.entity.gameplay = readGameplay(ctx, atoms, pv.get());
    } else if (a == atoms.body) {
      cmd.entity.body = readBody3D(ctx, atoms, pv.get());
    } else if (a == atoms.character) {
      cmd.entity.character = readCharacter3D(ctx, atoms, pv.get());
    } else if (a == atoms.props) {
      cmd.entity.props = readPropsMap(ctx, atoms, pv.get(), scriptId);
    } else if (a == atoms.assetIds) {
      cmd.entity.assetIds = readIdArray(ctx, atoms, pv.get(), 128);
    } else if (a == atoms.behaviors) {
      cmd.entity.behaviors = readBehaviors(ctx, atoms, pv.get(), scriptId);
    }
  }
  if (!hasId) {
    invalidCmd("Required field missing");
  }
  return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
}

ScriptCommandVariant decodeSpawn2D(JSContext *ctx, const AtomCache &atoms, JSValueConst cmdVal,
                                   JSValueConst entityVal, const std::string &scriptId) {
  if (!isPlainObject(ctx, entityVal)) {
    invalidCmd("Expected object");
  }
  JSPropertyEnum *tab = nullptr;
  uint32_t len = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &len, entityVal, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) <
      0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, len);

  for (uint32_t i = 0; i < len; ++i) {
    const JSAtom a = tab[i].atom;
    if (a != atoms.id && a != atoms.name && a != atoms.parentId && a != atoms.prefabId &&
        a != atoms.transform && a != atoms.gameplay && a != atoms.props && a != atoms.assetIds &&
        a != atoms.behaviors) {
      return decodeSpawnFallback(ctx, cmdVal, true);
    }
  }

  schema::NativeGame2dScriptCommandSpawn cmd;
  cmd.kind = "spawn";
  cmd.omittedFields_.reset();
  cmd.entity.omittedFields_.reset();
  cmd.entity.transform.omittedFields_.reset();
  bool hasId = false;
  for (uint32_t i = 0; i < len; ++i) {
    Value pv(ctx, JS_GetProperty(ctx, entityVal, tab[i].atom));
    if (JS_IsException(pv.get())) {
      throw JsExceptionSignal{};
    }
    if (JS_IsUndefined(pv.get())) {
      continue;
    }
    const JSAtom a = tab[i].atom;
    if (a == atoms.id) {
      cmd.entity.id = readId(ctx, pv.get());
      hasId = true;
    } else if (a == atoms.name) {
      auto s = readString(ctx, pv.get());
      if (utf16Length(s) > 256) {
        invalidCmd("String too long");
      }
      cmd.entity.name = std::move(s);
    } else if (a == atoms.parentId) {
      cmd.entity.parentId = readId(ctx, pv.get());
    } else if (a == atoms.prefabId) {
      cmd.entity.prefabId = readId(ctx, pv.get());
    } else if (a == atoms.transform) {
      cmd.entity.transform = readTransform2D(ctx, atoms, pv.get());
    } else if (a == atoms.gameplay) {
      cmd.entity.gameplay = readGameplay(ctx, atoms, pv.get());
    } else if (a == atoms.props) {
      cmd.entity.props = readPropsMap(ctx, atoms, pv.get(), scriptId);
    } else if (a == atoms.assetIds) {
      cmd.entity.assetIds = readIdArray(ctx, atoms, pv.get(), 128);
    } else if (a == atoms.behaviors) {
      cmd.entity.behaviors = readBehaviors(ctx, atoms, pv.get(), scriptId);
    }
  }
  if (!hasId) {
    invalidCmd("Required field missing");
  }
  return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
}

template <typename Cmd> ScriptCommandVariant wrapCmd(Cmd &&cmd, bool is2D) {
  if (is2D) {
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::forward<Cmd>(cmd)}};
  }
  return ScriptCommandVariant{schema::NativeGameScriptCommand{std::forward<Cmd>(cmd)}};
}

ScriptCommandVariant decodeCommand(JSContext *ctx, const AtomCache &atoms, JSValueConst cmdVal,
                                   bool is2D, const std::string &scriptId) {
  if (!isPlainObject(ctx, cmdVal)) {
    invalidCmd("Expected object");
  }
  Value kindVal(ctx, JS_GetProperty(ctx, cmdVal, atoms.kind));
  if (JS_IsException(kindVal.get())) {
    throw JsExceptionSignal{};
  }
  if (!JS_IsString(kindVal.get())) {
    invalidCmd("Command kind must be a string");
  }
  std::size_t kindLen = 0;
  const char *kindPtr = JS_ToCStringLen(ctx, &kindLen, kindVal.get());
  if (!kindPtr) {
    throw JsExceptionSignal{};
  }
  CStringGuard kindGuard(ctx, kindPtr, kindLen);
  const std::string_view kind = kindGuard.view();

  JSPropertyEnum *tab = nullptr;
  uint32_t propLen = 0;
  if (JS_GetOwnPropertyNames(ctx, &tab, &propLen, cmdVal, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) <
      0) {
    throw JsExceptionSignal{};
  }
  PropertyEnumGuard guard(ctx, tab, propLen);

  // --- Shared commands (identical in 3D and 2D) ---

  if (kind == "score") {
    schema::NativeGameScriptCommandScore cmd;
    cmd.kind = "score";
    cmd.omittedFields_.reset();
    bool hasAmount = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.amount) {
        cmd.amount = readBoundedDouble(ctx, pv.get(), -1000000.0, false, 1000000.0);
        hasAmount = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasAmount) {
      invalidCmd("Required field missing");
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "despawn") {
    schema::NativeGameScriptCommandDespawn cmd;
    cmd.kind = "despawn";
    cmd.omittedFields_.reset();
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "health") {
    schema::NativeGameScriptCommandHealth cmd;
    cmd.kind = "health";
    cmd.omittedFields_.reset();
    bool hasAmount = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.amount) {
        cmd.amount = readBoundedDouble(ctx, pv.get(), -1000000.0, false, 1000000.0);
        hasAmount = true;
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasAmount) {
      invalidCmd("Required field missing");
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "emit") {
    schema::NativeGameScriptCommandEmit cmd;
    cmd.kind = "emit";
    cmd.omittedFields_.reset();
    bool hasName = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.name) {
        cmd.name = readId(ctx, pv.get());
        hasName = true;
      } else if (a == atoms.data) {
        cmd.data = readOpaqueValue(ctx, atoms, pv.get(), scriptId);
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasName) {
      invalidCmd("Required field missing");
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "transition") {
    schema::NativeGameScriptCommandTransition cmd;
    cmd.kind = "transition";
    cmd.omittedFields_.reset();
    bool hasSceneId = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.sceneId) {
        cmd.sceneId = readId(ctx, pv.get());
        hasSceneId = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasSceneId) {
      invalidCmd("Required field missing");
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "stopAudio") {
    schema::NativeGameScriptCommandStopAudio cmd;
    cmd.kind = "stopAudio";
    cmd.omittedFields_.reset();
    bool hasVoiceId = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.voiceId) {
        cmd.voiceId = readId(ctx, pv.get());
        hasVoiceId = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasVoiceId) {
      invalidCmd("Required field missing");
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "save") {
    schema::NativeSaveCommand cmd;
    cmd.kind = "save";
    cmd.scope = schema::NativeSaveScope::Progress;
    cmd.omittedFields_.reset();
    bool hasSlot = false;
    Value dataVal(ctx, JS_UNDEFINED);
    bool hasData = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.scope) {
        cmd.scope = readSaveScope(ctx, pv.get());
      } else if (a == atoms.slot) {
        auto s = readString(ctx, pv.get());
        if (!isValidSaveSlotString(s)) {
          invalidCmd("String does not match pattern");
        }
        cmd.slot = std::move(s);
        hasSlot = true;
      } else if (a == atoms.data) {
        if (!isPlainObject(ctx, pv.get())) {
          invalidCmd("Expected object");
        }
        dataVal = std::move(pv);
        hasData = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasSlot || !hasData) {
      invalidCmd("Required field missing");
    }
    // Validate save data after structural command checks so extra keys report SCRIPT_ERROR
    // while save data size/depth/key violations report resource_limit.
    cmd.data = readValidatedSaveData(ctx, atoms, dataVal.get(), scriptId);
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "load") {
    schema::NativeLoadCommand cmd;
    cmd.kind = "load";
    cmd.scope = schema::NativeSaveScope::Progress;
    cmd.omittedFields_.reset();
    bool hasSlot = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.scope) {
        cmd.scope = readSaveScope(ctx, pv.get());
      } else if (a == atoms.slot) {
        auto s = readString(ctx, pv.get());
        if (!isValidSaveSlotString(s)) {
          invalidCmd("String does not match pattern");
        }
        cmd.slot = std::move(s);
        hasSlot = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasSlot) {
      invalidCmd("Required field missing");
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  // --- Dimension-specific commands ---

  if (!is2D) {
    if (kind == "query") {
      schema::NativeGameScriptCommandQuery cmd;
      cmd.kind = "query";
      cmd.omittedFields_.reset();
      bool hasQ = false, hasO = false, hasD = false, hasM = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.queryId) {
          cmd.queryId = readId(ctx, pv.get());
          hasQ = true;
        } else if (a == atoms.origin) {
          cmd.origin = readVec3(ctx, atoms, pv.get());
          hasO = true;
        } else if (a == atoms.direction) {
          cmd.direction = readVec3(ctx, atoms, pv.get());
          hasD = true;
        } else if (a == atoms.maxDistance) {
          cmd.maxDistance = readBoundedDouble(ctx, pv.get(), 0.0, true, 1000000.0);
          hasM = true;
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasQ || !hasO || !hasD || !hasM) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "setPosition") {
      schema::NativeGameScriptCommandSetPosition cmd;
      cmd.kind = "setPosition";
      cmd.omittedFields_.reset();
      bool hasPos = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.position) {
          cmd.position = readVec3(ctx, atoms, pv.get());
          hasPos = true;
        } else if (a == atoms.entityId) {
          cmd.entityId = readId(ctx, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasPos) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "setVelocity") {
      schema::NativeGameScriptCommandSetVelocity cmd;
      cmd.kind = "setVelocity";
      cmd.omittedFields_.reset();
      bool hasVel = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.velocity) {
          cmd.velocity = readVec3(ctx, atoms, pv.get());
          hasVel = true;
        } else if (a == atoms.entityId) {
          cmd.entityId = readId(ctx, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasVel) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "applyImpulse") {
      schema::NativeGameScriptCommandApplyImpulse cmd;
      cmd.kind = "applyImpulse";
      cmd.omittedFields_.reset();
      bool hasImp = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.impulse) {
          cmd.impulse = readVec3(ctx, atoms, pv.get());
          hasImp = true;
        } else if (a == atoms.entityId) {
          cmd.entityId = readId(ctx, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasImp) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "move") {
      schema::NativeGameScriptCommandMove cmd;
      cmd.kind = "move";
      cmd.omittedFields_.reset();
      bool hasDir = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.direction) {
          cmd.direction = readVec3(ctx, atoms, pv.get());
          hasDir = true;
        } else if (a == atoms.entityId) {
          cmd.entityId = readId(ctx, pv.get());
        } else if (a == atoms.jump) {
          cmd.jump = readBool(ctx, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasDir) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "audio") {
      schema::NativeGameScriptCommandAudio cmd;
      cmd.kind = "audio";
      cmd.omittedFields_.reset();
      bool hasAsset = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.id) {
          cmd.id = readId(ctx, pv.get());
        } else if (a == atoms.assetId) {
          cmd.assetId = readId(ctx, pv.get());
          hasAsset = true;
        } else if (a == atoms.entityId) {
          cmd.entityId = readId(ctx, pv.get());
        } else if (a == atoms.volume) {
          cmd.volume = readBoundedDouble(ctx, pv.get(), 0.0, false, 1.0);
        } else if (a == atoms.loop) {
          cmd.loop = readBool(ctx, pv.get());
        } else if (a == atoms.bus) {
          cmd.bus = readId(ctx, pv.get());
        } else if (a == atoms.music) {
          cmd.music = readBool(ctx, pv.get());
        } else if (a == atoms.position) {
          cmd.position = readVec3(ctx, atoms, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasAsset) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "particles") {
      schema::NativeGameScriptCommandParticles cmd;
      cmd.kind = "particles";
      cmd.omittedFields_.reset();
      bool hasCount = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.count) {
          cmd.count = readBoundedInt(ctx, pv.get(), 1, 4096);
          hasCount = true;
        } else if (a == atoms.entityId) {
          cmd.entityId = readId(ctx, pv.get());
        } else if (a == atoms.position) {
          cmd.position = readVec3(ctx, atoms, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasCount) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "ui") {
      schema::NativeGameScriptCommandUi cmd;
      cmd.kind = "ui";
      cmd.omittedFields_.reset();
      bool hasId = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.id) {
          auto s = readString(ctx, pv.get());
          const auto u16 = utf16Length(s);
          if (u16 < 1 || u16 > 64) {
            invalidCmd(u16 < 1 ? "String too short" : "String too long");
          }
          cmd.id = std::move(s);
          hasId = true;
        } else if (a == atoms.text) {
          auto s = readString(ctx, pv.get());
          if (utf16Length(s) > 256) {
            invalidCmd("String too long");
          }
          cmd.text = std::move(s);
        } else if (a == atoms.value) {
          cmd.value = readBoundedDouble(ctx, pv.get(), 0.0, false, 1000000000.0);
        } else if (a == atoms.max) {
          cmd.max = readBoundedDouble(ctx, pv.get(), 0.0, true, 1000000000.0);
        } else if (a == atoms.visible) {
          cmd.visible = readBool(ctx, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasId) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "emitParticles") {
      schema::NativeGameScriptCommandEmitParticles cmd;
      cmd.kind = "emitParticles";
      cmd.omittedFields_.reset();
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.emitter) {
          auto s = readString(ctx, pv.get());
          const auto u16 = utf16Length(s);
          if (u16 < 1 || u16 > 64) {
            invalidCmd(u16 < 1 ? "String too short" : "String too long");
          }
          cmd.emitter = std::move(s);
        } else if (a == atoms.count) {
          cmd.count = readBoundedInt(ctx, pv.get(), 1, 1024);
        } else if (a == atoms.entityId) {
          cmd.entityId = readId(ctx, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "setVisual") {
      schema::NativeGameScriptCommandSetVisual cmd;
      cmd.kind = "setVisual";
      cmd.omittedFields_.reset();
      bool hasRot = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.rotation) {
          cmd.rotation = readQuat(ctx, atoms, pv.get());
          hasRot = true;
        } else if (a == atoms.entityId) {
          cmd.entityId = readId(ctx, pv.get());
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasRot) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "spawn") {
      Value entityVal(ctx, JS_UNDEFINED);
      bool hasEntity = false;
      for (uint32_t i = 0; i < propLen; ++i) {
        const JSAtom a = tab[i].atom;
        if (a == atoms.kind) {
          continue;
        }
        Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
        if (JS_IsException(pv.get())) {
          throw JsExceptionSignal{};
        }
        if (JS_IsUndefined(pv.get())) {
          continue;
        }
        if (a == atoms.entity) {
          entityVal = std::move(pv);
          hasEntity = true;
        } else {
          invalidCmd("Value is forbidden");
        }
      }
      if (!hasEntity) {
        invalidCmd("Required field missing");
      }
      return decodeSpawn3D(ctx, atoms, cmdVal, entityVal.get(), scriptId);
    }

    invalidCmd("Value does not match schema alternatives");
  }

  // --- 2D-specific commands ---
  if (kind == "setPosition") {
    schema::NativeGame2dScriptCommandSetPosition cmd;
    cmd.kind = "setPosition";
    cmd.omittedFields_.reset();
    bool hasPos = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.position) {
        cmd.position = readVec2(ctx, atoms, pv.get());
        hasPos = true;
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasPos) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "setVelocity") {
    schema::NativeGame2dScriptCommandSetVelocity cmd;
    cmd.kind = "setVelocity";
    cmd.omittedFields_.reset();
    bool hasVel = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.velocity) {
        cmd.velocity = readVec2(ctx, atoms, pv.get());
        hasVel = true;
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasVel) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "move") {
    schema::NativeGame2dScriptCommandMove cmd;
    cmd.kind = "move";
    cmd.omittedFields_.reset();
    bool hasDir = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.direction) {
        cmd.direction = readVec2(ctx, atoms, pv.get());
        hasDir = true;
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasDir) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "query") {
    schema::NativeGame2dScriptCommandQuery cmd;
    cmd.kind = "query";
    cmd.omittedFields_.reset();
    bool hasQ = false, hasO = false, hasD = false, hasM = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.queryId) {
        cmd.queryId = readId(ctx, pv.get());
        hasQ = true;
      } else if (a == atoms.origin) {
        cmd.origin = readVec2(ctx, atoms, pv.get());
        hasO = true;
      } else if (a == atoms.direction) {
        cmd.direction = readVec2(ctx, atoms, pv.get());
        hasD = true;
      } else if (a == atoms.maxDistance) {
        cmd.maxDistance = readBoundedDouble(ctx, pv.get(), 0.0, true, 1000000.0);
        hasM = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasQ || !hasO || !hasD || !hasM) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "playAnimation") {
    schema::NativeGame2dScriptCommandPlayAnimation cmd;
    cmd.kind = "playAnimation";
    cmd.omittedFields_.reset();
    bool hasClip = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.clip) {
        cmd.clip = readId(ctx, pv.get());
        hasClip = true;
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasClip) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "setVisual") {
    schema::NativeGame2dScriptCommandSetVisual cmd;
    cmd.kind = "setVisual";
    cmd.omittedFields_.reset();
    bool hasVisual = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.visual) {
        cmd.visual = readVisualOverride2D(ctx, atoms, pv.get());
        hasVisual = true;
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasVisual) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "audio") {
    schema::NativeGame2dScriptCommandAudio cmd;
    cmd.kind = "audio";
    cmd.omittedFields_.reset();
    bool hasAsset = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.id) {
        cmd.id = readId(ctx, pv.get());
      } else if (a == atoms.assetId) {
        cmd.assetId = readId(ctx, pv.get());
        hasAsset = true;
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else if (a == atoms.volume) {
        cmd.volume = readBoundedDouble(ctx, pv.get(), 0.0, false, 1.0);
      } else if (a == atoms.loop) {
        cmd.loop = readBool(ctx, pv.get());
      } else if (a == atoms.bus) {
        cmd.bus = readId(ctx, pv.get());
      } else if (a == atoms.music) {
        cmd.music = readBool(ctx, pv.get());
      } else if (a == atoms.position) {
        cmd.position = readVec2(ctx, atoms, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasAsset) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "particles") {
    schema::NativeGame2dScriptCommandParticles cmd;
    cmd.kind = "particles";
    cmd.omittedFields_.reset();
    bool hasCount = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.count) {
        cmd.count = readBoundedInt(ctx, pv.get(), 1, 4096);
        hasCount = true;
      } else if (a == atoms.entityId) {
        cmd.entityId = readId(ctx, pv.get());
      } else if (a == atoms.position) {
        cmd.position = readVec2(ctx, atoms, pv.get());
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasCount) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "spawn") {
    Value entityVal(ctx, JS_UNDEFINED);
    bool hasEntity = false;
    for (uint32_t i = 0; i < propLen; ++i) {
      const JSAtom a = tab[i].atom;
      if (a == atoms.kind) {
        continue;
      }
      Value pv(ctx, JS_GetProperty(ctx, cmdVal, a));
      if (JS_IsException(pv.get())) {
        throw JsExceptionSignal{};
      }
      if (JS_IsUndefined(pv.get())) {
        continue;
      }
      if (a == atoms.entity) {
        entityVal = std::move(pv);
        hasEntity = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    }
    if (!hasEntity) {
      invalidCmd("Required field missing");
    }
    return decodeSpawn2D(ctx, atoms, cmdVal, entityVal.get(), scriptId);
  }

  invalidCmd("Value does not match schema alternatives");
}

// --- Native C callbacks installed in each Realm ---

JSValue nativeWorldGet(JSContext *context, JSValueConst, int argc, JSValueConst *argv) noexcept {
  try {
    if (argc != 1 || !JS_IsString(argv[0])) {
      return JS_ThrowTypeError(context, "world.get requires an entity ID");
    }
    const auto *cc = static_cast<const CallContext *>(JS_GetContextOpaque(context));
    if (!cc || !cc->world || !cc->atoms) {
      return JS_NULL;
    }
    std::size_t len = 0;
    const char *text = JS_ToCStringLen(context, &len, argv[0]);
    if (!text) {
      return JS_EXCEPTION;
    }
    std::string id(text, len);
    JS_FreeCString(context, text);
    const RuntimeEntity *typed = cc->world->findTyped(id);
    if (!typed) {
      return JS_NULL;
    }
    if (estimateRuntimeEntityBytes(*typed) > MAX_WORLD_ENTITY_BYTES) {
      return JS_ThrowRangeError(context, "World entity exceeds query budget");
    }
    return marshalRuntimeEntityFrozen(context, *cc->atoms, *typed);
  } catch (...) {
    return JS_ThrowInternalError(context, "World query failed");
  }
}

JSValue nativeCommand(JSContext *context, JSValueConst, int argc, JSValueConst *argv) noexcept {
  try {
    auto *cc = static_cast<CallContext *>(JS_GetContextOpaque(context));
    if (!cc || !cc->atoms) {
      return JS_ThrowInternalError(context, "Script host is idle");
    }
    if (cc->commands.size() >= cc->maxCommands) {
      return JS_ThrowRangeError(context, "Command budget exceeded");
    }
    if (argc < 1) {
      cc->commandError =
          Error("SCRIPT_ERROR", "Invalid script command: Expected object", cc->scriptId);
      cc->commandErrorIsGuest = true;
      return JS_ThrowTypeError(context, "Invalid script command: Expected object");
    }
    cc->commands.push_back(decodeCommand(context, *cc->atoms, argv[0], cc->is2D, cc->scriptId));
    return JS_UNDEFINED;
  } catch (const JsExceptionSignal &) {
    return JS_EXCEPTION;
  } catch (const GuestError &failure) {
    try {
      if (auto *cc = static_cast<CallContext *>(JS_GetContextOpaque(context))) {
        cc->commandError = static_cast<const Error &>(failure);
        cc->commandErrorIsGuest = true;
      }
      return JS_ThrowTypeError(context, "%s", failure.what());
    } catch (...) {
      return JS_ThrowInternalError(context, "Command decoding failed");
    }
  } catch (const Error &err) {
    try {
      if (auto *cc = static_cast<CallContext *>(JS_GetContextOpaque(context))) {
        if (err.code == "resource_limit") {
          cc->commandError = err;
          cc->commandErrorIsGuest = false;
        } else {
          cc->commandError = Error(
              "SCRIPT_ERROR", std::string("Invalid script command: ") + err.what(), cc->scriptId);
          cc->commandErrorIsGuest = true;
        }
      }
      return JS_ThrowTypeError(context, "%s", err.what());
    } catch (...) {
      return JS_ThrowInternalError(context, "Command decoding failed");
    }
  } catch (...) {
    return JS_ThrowInternalError(context, "Command decoding failed");
  }
}

JSValue nativeLog(JSContext *context, JSValueConst, int argc, JSValueConst *argv) noexcept {
  try {
    auto *cc = static_cast<CallContext *>(JS_GetContextOpaque(context));
    if (!cc) {
      return JS_ThrowInternalError(context, "Script host is idle");
    }
    if (cc->logs.size() >= 64) {
      return JS_ThrowRangeError(context, "Log budget exceeded");
    }
    Value arr(context, JS_NewArray(context));
    if (JS_IsException(arr.get())) {
      return JS_EXCEPTION;
    }
    for (int i = 0; i < argc; ++i) {
      if (JS_DefinePropertyValueUint32(context, arr.get(), static_cast<uint32_t>(i),
                                       JS_DupValue(context, argv[i]), JS_PROP_C_W_E) < 0) {
        return JS_EXCEPTION;
      }
    }
    Value jsonVal(context, JS_JSONStringify(context, arr.get(), JS_UNDEFINED, JS_UNDEFINED));
    if (JS_IsException(jsonVal.get())) {
      return JS_EXCEPTION;
    }
    std::size_t len = 0;
    const char *text = JS_ToCStringLen(context, &len, jsonVal.get());
    if (!text) {
      return JS_EXCEPTION;
    }
    CStringGuard guard(context, text, len);
    if (len > 4096) {
      return JS_ThrowRangeError(context, "Log byte budget exceeded");
    }
    cc->logs.emplace_back(guard.view());
    return JS_UNDEFINED;
  } catch (...) {
    return JS_ThrowInternalError(context, "Log failed");
  }
}

// Installed once in each realm. Builtins are captured before guest code runs, then every
// object reachable from the global object is frozen so no call can leave hidden state behind.
const char *const HARNESS = R"JS(
'use strict';
(() => {
 const freeze = Object.freeze;
 const {defineProperty, getOwnPropertyDescriptor, getPrototypeOf} = Object, ownKeys = Reflect.ownKeys;
 const worldGet = __nativeWorldGet; delete globalThis.__nativeWorldGet;
 const nativeCommand = __nativeCommand; delete globalThis.__nativeCommand;
 const nativeLog = __nativeLog; delete globalThis.__nativeLog;
 let call = null, currentHook = 'source';
 const active = () => { if (!call) throw Error('Script host is idle'); return call; };
 defineProperty(globalThis,'__nativeHook',{get:()=>currentHook,configurable:false});
 const random = () => { const c = active(); c.rng = (Math.imul(1664525,c.rng)+1013904223)>>>0; return c.rng/4294967296; };
 defineProperty(Math,'random',{value:random,writable:false,configurable:false});
 globalThis.Date = undefined; globalThis.Promise = undefined; globalThis.WeakRef = undefined; globalThis.FinalizationRegistry = undefined;
 globalThis.eval = undefined; globalThis.Function = undefined;
 const command = c => { active(); nativeCommand(c); };
 globalThis.command = command;
 const log = (...values) => { active(); nativeLog(...values); };
 globalThis.log = log;
 const schedule = (ticks,name,repeat) => {
   const a = active();
   if(!Number.isSafeInteger(ticks)||ticks<1||ticks>1000000||typeof name!=='string'||name.length>128) throw Error('Invalid timer');
   if(!a.timers) a.timers = [];
   else a.timers = a.timers.filter(t=>t.name!==name);
   if(a.timers.length>=a.maxTimers) throw Error('Timer budget exceeded');
   a.timers.push(repeat ? {name,at:a.tick+ticks,every:ticks} : {name,at:a.tick+ticks});
 };
 globalThis.after=(ticks,name)=>schedule(ticks,name,false); globalThis.every=(ticks,name)=>schedule(ticks,name,true);
 globalThis.cancelTimer=name=>{const a = active(); if(a.timers) a.timers=a.timers.filter(t=>t.name!==name);};
 const world = freeze({get:id=>{active(); return worldGet(id);},query:q=>{active(); nativeCommand({...q,kind:'query'});}});
 // Frozen prototypes would block `instance.name = v` (the override mistake). These accessors
 // assign an own property on the instance and keep the prototype itself read-only.
 const overridable = (proto, names) => { for (const k of names) { const d = getOwnPropertyDescriptor(proto,k); if (!d || !('value' in d)) continue; const v = d.value;
   defineProperty(proto,k,{get(){return v;},set(next){ if(this===proto) throw TypeError('Cannot assign to read only property '+String(k)); defineProperty(this,k,{value:next,writable:true,enumerable:true,configurable:true}); },enumerable:d.enumerable,configurable:false}); } };
 overridable(Object.prototype, ownKeys(Object.prototype).filter(k=>k!=='__proto__'));
 overridable(getPrototypeOf(()=>{}), ['constructor','toString']);
 for (const E of [Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError, AggregateError]) overridable(E.prototype, ['constructor','name','message','toString']);
 const reached = new Set();
 const visit = o => { if (o===null || (typeof o!=='object' && typeof o!=='function') || reached.has(o)) return; reached.add(o); visit(getPrototypeOf(o));
   for (const k of ownKeys(o)) { const d = getOwnPropertyDescriptor(o,k); if ('value' in d) visit(d.value); else { visit(d.get); visit(d.set); } } };
 visit(globalThis); visit(world);
 for (const o of reached) freeze(o);
 return (input, factory) => {
   if (input.validateOnly) {
     call = {tick:0, rng:1, maxTimers:32, timers:null, hooks:null};
     currentHook = 'source';
     try {
       const behavior = factory();
       if(!behavior || (typeof behavior!=='object'&&typeof behavior!=='function')) throw Error('Behavior must be a function or lifecycle object');
       const isCallable = typeof behavior === 'function';
       const desc = {isCallable};
       for(const name of ['onStart','onSceneEnter','onTriggerEnter','onTriggerExit','onContact','onEvent','onFixedUpdate','onUpdate','onLateUpdate','onDestroy']) {
         const fn = behavior[name];
         if(fn!==undefined && typeof fn!=='function') throw Error('Hook '+name+' must be a function');
         desc[name] = !isCallable && typeof fn === 'function';
       }
       return desc;
     } finally { call = null; }
   }
   const tick = input.tick;
   const limits = input.limits || {};
   const life = input.lifecycle || {};
   const events = input.events || [];
   const inTimers = input.timers;
   const timers = inTimers && inTimers.length ? inTimers.map(t => ({name:t.name,at:t.at,every:t.every})) : null;
   call = {tick, rng:(input.rngState === undefined ? 1 : input.rngState) >>> 0,
     maxTimers:Math.min(limits.maxTimers || 32,128), timers, hooks:null};
   currentHook = 'source';
   const c = call;
   input.world = world; input.random = random; input.command = command; input.log = log;
   const arg = input;
   try {
     const behavior = factory();
     if(!behavior || (typeof behavior!=='object'&&typeof behavior!=='function')) throw Error('Behavior must be a function or lifecycle object');
     const accept = result => {
       if(result && typeof result.then==='function') throw Error('Async behavior results are unsupported');
       if(result!==undefined) {
         if(result===null || typeof result!=='object') throw Error('Behavior result must be an object');
         if('state' in result) arg.state=result.state;
         if(result.commands!==undefined) {
           if(!Array.isArray(result.commands)) throw Error('commands must be an array');
           for(const x of result.commands) nativeCommand(x);
         }
       }
     };
     const hook = name => {
       const fn=behavior[name];
       if(fn!==undefined) {
         if(typeof fn!=='function') throw Error('Hook '+name+' must be a function');
         if(!c.hooks) c.hooks = [name]; else c.hooks.push(name);
         currentHook=name;
         accept(fn.call(behavior,arg));
       }
     };
     for(const name of ['onStart','onSceneEnter','onTriggerEnter','onTriggerExit','onContact','onEvent','onFixedUpdate','onUpdate','onLateUpdate','onDestroy']) {
       if(behavior[name]!==undefined && typeof behavior[name]!=='function') throw Error('Hook '+name+' must be a function');
     }
     if(typeof behavior==='function') {
       if(!life.destroy && !life.lateUpdate) { currentHook='update'; accept(behavior(arg)); }
     } else if(life.destroy) {
       hook('onDestroy');
     } else if(life.lateUpdate) {
       hook('onLateUpdate');
     } else {
       if(life.start || (life.started === undefined && tick === 0)) hook('onStart');
       if(life.sceneEnter) hook('onSceneEnter');
       const contacts = life.contacts;
       if(contacts && contacts.length) {
         for(const contact of contacts) {
           arg.contact=contact;
           if(contact.sensor && contact.phase==='enter') hook('onTriggerEnter');
           else if(contact.sensor && contact.phase==='exit') hook('onTriggerExit');
           else hook('onContact');
         }
       }
       if(events.length) {
         for(const event of events) { arg.event=event; hook('onEvent'); }
       }
       if(c.timers && c.timers.length) {
         const due=c.timers.filter(t=>t.at<=tick).sort((a,b)=>a.at-b.at || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
         if(due.length) {
           c.timers=c.timers.filter(t=>t.at>tick);
           for(const t of due) { if(t.every) c.timers.push({name:t.name,at:tick+t.every,every:t.every}); hook(t.name); }
         }
       }
       hook('onFixedUpdate'); hook('onUpdate');
     }
     if(c.timers && c.timers.length>c.maxTimers) throw Error('Timer budget exceeded');
     return {state:arg.state, rngState:c.rng, timers:c.timers, hooks:c.hooks};
   } finally { call = null; }
 };
})()
)JS";

struct QuickJsEngine {
  struct Realm {
    JSContext *context = nullptr;
    JSValue run = JS_UNDEFINED;
    JSValue factory = JS_UNDEFINED;
    AtomCache atoms;
  };
  std::unique_ptr<JSRuntime, RuntimeDeleter> runtime;
  std::unordered_map<ScriptCacheKey, Realm, ScriptCacheKeyHash> realms;
  Budget budget;
  std::size_t baselineBytes = 0;

  QuickJsEngine() : runtime(JS_NewRuntime()) {
    if (!runtime) {
      throw Error("SCRIPT_LIMIT", "Cannot allocate script runtime");
    }
    JS_SetMaxStackSize(runtime.get(), std::size_t{256} * 1024);
    JS_SetInterruptHandler(runtime.get(), interrupt, &budget);
  }
  ~QuickJsEngine() { clear(); }
  QuickJsEngine(const QuickJsEngine &) = delete;
  QuickJsEngine &operator=(const QuickJsEngine &) = delete;

  static void release(Realm &realm) noexcept {
    if (realm.context) {
      realm.atoms.free(realm.context);
      JS_FreeValue(realm.context, realm.run);
      JS_FreeValue(realm.context, realm.factory);
      JS_FreeContext(realm.context);
      realm.context = nullptr;
      realm.run = JS_UNDEFINED;
      realm.factory = JS_UNDEFINED;
    }
  }
  void clear() noexcept {
    for (auto &[key, realm] : realms) {
      (void)key;
      release(realm);
    }
    realms.clear();
  }
  void discard(const ScriptCacheKey &key) noexcept {
    const auto found = realms.find(key);
    if (found != realms.end()) {
      release(found->second);
      realms.erase(found);
    }
  }
  void measureBaseline() noexcept {
    JSMemoryUsage usage{};
    JS_ComputeMemoryUsage(runtime.get(), &usage);
    baselineBytes = static_cast<std::size_t>(usage.malloc_size);
  }
};

std::string buildDiagnosticJson(const std::string &hook, const std::string &scriptId,
                                double maxTickMs, const ScriptCall &call,
                                const std::string &message) {
  Json diagnostic{
      {"hook", hook},
      {"scriptId", scriptId},
      {"maxTickMs", maxTickMs},
      {"entityId", call.entityId},
      {"behaviorId", call.behaviorId},
      {"sourceDigest", call.sourceDigest},
      {"tick", call.tick},
      {"message", message},
  };
  return diagnostic.dump();
}

ScriptResult executeTyped(QuickJsEngine &engine, const ScriptCacheKey &cacheKey,
                          const ScriptCall &call, bool validateOnly, const ScriptWorld *world,
                          double effectiveMaxTickMs, std::uint64_t tickRemainingInterrupts,
                          std::uint64_t &outInterrupts, bool &outWatchdogTriggered,
                          ValidatedProgram *outProgram) {
  outInterrupts = 0;
  outWatchdogTriggered = false;

  const std::string &source = call.source;
  const std::string scriptId =
      !call.scriptId.empty() ? call.scriptId
                             : (!call.behaviorId.empty() ? call.behaviorId : std::string("script"));
  if (source.empty() || source.size() > MAX_SOURCE_BYTES) {
    throw Error("SCRIPT_LIMIT", "Script source is empty or exceeds source budget", scriptId);
  }
  if (!validateOnly) {
    if (call.dimension != "2d" && call.dimension != "3d") {
      throw GuestError{Error("SCRIPT_ERROR", "Unsupported script dimension", scriptId)};
    }
    if (estimateInputBytes(call) > MAX_INPUT_BYTES) {
      throw Error("SCRIPT_LIMIT", "Script input exceeds byte budget", scriptId);
    }
  }

  const std::uint64_t maxInterrupts = scriptInterruptBudgetForMs(effectiveMaxTickMs);
  auto &budget = engine.budget;
  budget = Budget{};
  // Realm creation compiles HARNESS + factory without running guest code; bound it generously
  // and never charge one-time realm compilation against the deterministic per-tick guest budget.
  budget.maxInterrupts = std::max(maxInterrupts, scriptInterruptBudgetForMs(100.0));
  budget.tickRemainingInterrupts = std::numeric_limits<std::uint64_t>::max();

  JSRuntime *runtime = engine.runtime.get();
  JS_UpdateStackTop(runtime);
  JS_SetMemoryLimit(runtime, engine.baselineBytes + GUEST_MEMORY_BYTES);

  auto reportJsException = [&](JSContext *ctx, const CallContext *cc) -> void {
    if (cc && cc->commandError.has_value()) {
      // Clear pending JS exception before rethrowing the exact native command error.
      Value ignored(ctx, JS_GetException(ctx));
      Error err = *cc->commandError;
      if (cc->commandErrorIsGuest) {
        if (!err.hasDetails()) {
          Value global(ctx, JS_GetGlobalObject(ctx));
          Value hook(ctx, JS_GetPropertyStr(ctx, global.get(), "__nativeHook"));
          const std::string hookName =
              JS_IsUndefined(hook.get()) ? std::string("source") : stringOf(ctx, hook.get());
          err.details = schema::OpaqueJson{
              buildDiagnosticJson(hookName, scriptId, effectiveMaxTickMs, call, err.what())};
        }
        throw GuestError{std::move(err)};
      }
      throw Error(std::move(err));
    }

    // Exception getters and string conversion remain interruptible guest execution.
    Value exception(ctx, JS_GetException(ctx));
    std::string message = stringOf(ctx, exception.get());
    Value stack(ctx, JS_GetPropertyStr(ctx, exception.get(), "stack"));
    if (!JS_IsUndefined(stack.get())) {
      message += "\n" + stringOf(ctx, stack.get());
    }
    Value global(ctx, JS_GetGlobalObject(ctx));
    Value hook(ctx, JS_GetPropertyStr(ctx, global.get(), "__nativeHook"));
    const std::string hookName =
        JS_IsUndefined(hook.get()) ? std::string("source") : stringOf(ctx, hook.get());

    outInterrupts = budget.interrupts;
    if (budget.cancelled) {
      throw Error("CANCELLED", "Script cancelled", scriptId);
    }
    if (budget.watchdogExceeded) {
      outWatchdogTriggered = true;
      throw withDetails(Error("SCRIPT_LIMIT", "Script outer watchdog timeout exceeded", scriptId),
                        buildDiagnosticJson(hookName, scriptId, effectiveMaxTickMs, call,
                                            "Script outer watchdog timeout exceeded"));
    }
    if (budget.tickExceeded) {
      throw Error("SCRIPT_LIMIT", "Total script phase budget exceeded");
    }
    auto failure =
        withDetails(Error(budget.exceeded ? "SCRIPT_LIMIT" : "SCRIPT_ERROR", message, scriptId),
                    buildDiagnosticJson(hookName, scriptId, effectiveMaxTickMs, call, message));
    if (budget.exceeded) {
      throw Error(std::move(failure));
    }
    throw GuestError{std::move(failure)};
  };

  auto check = [&](JSContext *ctx, JSValue value, const CallContext *cc = nullptr) -> JSValue {
    if (!JS_IsException(value)) {
      return value;
    }
    reportJsException(ctx, cc);
    return JS_UNDEFINED; // unreachable
  };

  auto found = engine.realms.find(cacheKey);
  if (found == engine.realms.end()) {
    if (engine.realms.size() >= MAX_REALMS) {
      engine.clear();
      engine.measureBaseline();
      JS_SetMemoryLimit(runtime, engine.baselineBytes + GUEST_MEMORY_BYTES);
    }
    std::unique_ptr<JSContext, ContextDeleter> created(JS_NewContext(runtime));
    if (!created) {
      throw Error("SCRIPT_LIMIT", "Cannot allocate script realm", scriptId);
    }
    JSContext *ctx = created.get();
    {
      Value global(ctx, JS_GetGlobalObject(ctx));
      JS_DefinePropertyValueStr(ctx, global.get(), "__nativeWorldGet",
                                JS_NewCFunction(ctx, nativeWorldGet, "worldGet", 1),
                                JS_PROP_CONFIGURABLE);
      JS_DefinePropertyValueStr(ctx, global.get(), "__nativeCommand",
                                JS_NewCFunction(ctx, nativeCommand, "nativeCommand", 1),
                                JS_PROP_CONFIGURABLE);
      JS_DefinePropertyValueStr(ctx, global.get(), "__nativeLog",
                                JS_NewCFunction(ctx, nativeLog, "nativeLog", 0),
                                JS_PROP_CONFIGURABLE);
    }
    const std::string_view harness(HARNESS);
    Value run(ctx, check(ctx, JS_Eval(ctx, harness.data(), harness.size(), "native-script-host.js",
                                      JS_EVAL_TYPE_GLOBAL)));
    const std::string filename = scriptId + ".js";
    // Validate that source is strictly a single JS expression before wrapping so
    // unbalanced delimiters or comma/statement injections cannot break out of the factory.
    const unsigned int compileOnlyStrictFlags =
        static_cast<unsigned int>(JS_EVAL_TYPE_GLOBAL) |
        static_cast<unsigned int>(JS_EVAL_FLAG_COMPILE_ONLY) |
        static_cast<unsigned int>(JS_EVAL_FLAG_STRICT);
    const std::string parenCheck = "(\n" + source + "\n)";
    JS_ResetInterruptCounter(ctx);
    Value compiledParen(
        ctx, check(ctx, JS_Eval(ctx, parenCheck.data(), parenCheck.size(), filename.c_str(),
                                static_cast<int>(compileOnlyStrictFlags))));
    const std::string ternaryCheck = "(0 ? (\n" + source + "\n) : 0)";
    JS_ResetInterruptCounter(ctx);
    Value compiledTernary(
        ctx, check(ctx, JS_Eval(ctx, ternaryCheck.data(), ternaryCheck.size(), filename.c_str(),
                                static_cast<int>(compileOnlyStrictFlags))));
    // Expression semantics follow the TS game runtime: function or lifecycle object.
    // An arrow factory has no `arguments` binding and no `.prototype`; freezing it
    // prevents any property writes on the factory across calls while keeping sloppy-mode
    // no-op semantics on frozen intrinsics.
    const std::string expression = "(() => (\n" + source + "\n))";
    JS_ResetInterruptCounter(ctx);
    Value factory(ctx, check(ctx, JS_Eval(ctx, expression.data(), expression.size(),
                                          filename.c_str(), JS_EVAL_TYPE_GLOBAL)));
    {
      Value global(ctx, JS_GetGlobalObject(ctx));
      Value objectCtor(ctx, check(ctx, JS_GetPropertyStr(ctx, global.get(), "Object")));
      Value freezeFn(ctx, check(ctx, JS_GetPropertyStr(ctx, objectCtor.get(), "freeze")));
      JSValue target = factory.get();
      Value frozenFactory(ctx,
                          check(ctx, JS_Call(ctx, freezeFn.get(), objectCtor.get(), 1, &target)));
      Value proto(ctx, check(ctx, JS_GetPropertyStr(ctx, factory.get(), "prototype")));
      if (JS_IsObject(proto.get())) {
        JSValue protoArg = proto.get();
        Value frozenProto(ctx,
                          check(ctx, JS_Call(ctx, freezeFn.get(), objectCtor.get(), 1, &protoArg)));
      }
    }

    QuickJsEngine::Realm realm;
    realm.run = run.release();
    realm.factory = factory.release();
    realm.atoms.init(ctx);
    realm.context = created.release();
    found = engine.realms.emplace(cacheKey, std::move(realm)).first;
    engine.measureBaseline();
    JS_SetMemoryLimit(runtime, engine.baselineBytes + GUEST_MEMORY_BYTES);
  }

  const auto &realm = found->second;
  JSContext *context = realm.context;
  const AtomCache &atoms = realm.atoms;

  // Apply the exact per-behavior and remaining per-tick op-count budgets right before guest
  // execution and reset QuickJS's interrupt_counter so cold realm creation, warm replay,
  // and restored snapshots observe identical interrupt counts.
  budget.interrupts = 0;
  budget.maxInterrupts = maxInterrupts;
  budget.tickRemainingInterrupts = tickRemainingInterrupts;
  budget.exceeded = false;
  budget.tickExceeded = false;
  budget.watchdogExceeded = false;

  CallContext callCtx;
  callCtx.world = world;
  callCtx.atoms = &atoms;
  callCtx.is2D = call.dimension == "2d";
  callCtx.scriptId = scriptId;
  callCtx.maxCommands = static_cast<std::size_t>(std::clamp(call.limits.maxCommands, 1, 1024));

  ScriptResult result;
  {
    OpaqueScopeGuard opaqueGuard(context, &callCtx);

    Value inputVal(context,
                   check(context,
                         marshalScriptCall(context, atoms, call, validateOnly, effectiveMaxTickMs),
                         &callCtx));
    JSValue args[2] = {inputVal.get(), realm.factory};
    JS_ResetInterruptCounter(context);
    Value retVal(context,
                 check(context, JS_Call(context, realm.run, JS_UNDEFINED, 2, args), &callCtx));

    // Even if guest JS caught a native command error in try/catch, fail cleanly.
    if (callCtx.commandError.has_value()) {
      Error err = std::move(*callCtx.commandError);
      if (callCtx.commandErrorIsGuest) {
        err.details = schema::OpaqueJson{
            buildDiagnosticJson("command", scriptId, effectiveMaxTickMs, call, err.what())};
        throw GuestError{std::move(err)};
      }
      throw Error(std::move(err));
    }

    if (validateOnly && outProgram != nullptr) {
      ValidatedProgram program;
      program.language = ScriptLanguage::Js;
      auto readFlag = [&](const char *propName) -> bool {
        Value flagVal(context,
                      check(context, JS_GetPropertyStr(context, retVal.get(), propName), &callCtx));
        return JS_ToBool(context, flagVal.get()) > 0;
      };
      program.isCallable = readFlag("isCallable");
      program.hasOnStart = readFlag("onStart");
      program.hasOnSceneEnter = readFlag("onSceneEnter");
      program.hasOnTriggerEnter = readFlag("onTriggerEnter");
      program.hasOnTriggerExit = readFlag("onTriggerExit");
      program.hasOnContact = readFlag("onContact");
      program.hasOnEvent = readFlag("onEvent");
      program.hasOnFixedUpdate = readFlag("onFixedUpdate");
      program.hasOnUpdate = readFlag("onUpdate");
      program.hasOnLateUpdate = readFlag("onLateUpdate");
      program.hasOnDestroy = readFlag("onDestroy");
      *outProgram = program;
    } else if (!validateOnly) {
      const auto stateBudget =
          static_cast<std::size_t>(std::clamp(call.limits.maxStateBytes, 1, 1048576));

      // Read state directly from JSValue and validate/serialize in one pass.
      Value stateVal(context,
                     check(context, JS_GetProperty(context, retVal.get(), atoms.state), &callCtx));
      try {
        result.state = schema::OpaqueJson{
            serializeStrictState(context, atoms, stateVal.get(), stateBudget, scriptId)};
      } catch (const JsExceptionSignal &) {
        reportJsException(context, &callCtx);
      }

      // Read rngState directly.
      Value rngVal(context,
                   check(context, JS_GetProperty(context, retVal.get(), atoms.rngState), &callCtx));
      int64_t rngInt = 0;
      if (JS_IsNumber(rngVal.get()) && JS_ToInt64(context, &rngInt, rngVal.get()) == 0) {
        result.rngState = static_cast<std::uint32_t>(rngInt);
      } else {
        result.rngState = call.rngState;
      }

      // Read timers directly.
      Value timersVal(
          context, check(context, JS_GetProperty(context, retVal.get(), atoms.timers), &callCtx));
      if (JS_IsArray(context, timersVal.get()) == 1) {
        Value lenVal(context, check(context, JS_GetProperty(context, timersVal.get(), atoms.length),
                                    &callCtx));
        int64_t tLen = 0;
        if (JS_ToInt64(context, &tLen, lenVal.get()) == 0 && tLen > 0) {
          result.timers.reserve(static_cast<std::size_t>(tLen));
          for (int64_t i = 0; i < tLen; ++i) {
            Value item(context, check(context,
                                      JS_GetPropertyUint32(context, timersVal.get(),
                                                           static_cast<uint32_t>(i)),
                                      &callCtx));
            TimerEntry entry;
            Value nameVal(
                context, check(context, JS_GetProperty(context, item.get(), atoms.name), &callCtx));
            if (JS_IsString(nameVal.get())) {
              std::size_t nLen = 0;
              const char *nPtr = JS_ToCStringLen(context, &nLen, nameVal.get());
              if (nPtr) {
                entry.name.assign(nPtr, nLen);
                JS_FreeCString(context, nPtr);
              }
            }
            Value atVal(context,
                        check(context, JS_GetProperty(context, item.get(), atoms.at), &callCtx));
            int64_t atInt = 0;
            if (JS_IsNumber(atVal.get()) && JS_ToInt64(context, &atInt, atVal.get()) == 0 &&
                atInt >= 0) {
              entry.at = static_cast<std::uint64_t>(atInt);
            }
            Value everyVal(context, check(context, JS_GetProperty(context, item.get(), atoms.every),
                                          &callCtx));
            int64_t everyInt = 0;
            if (JS_IsNumber(everyVal.get()) &&
                JS_ToInt64(context, &everyInt, everyVal.get()) == 0 && everyInt >= 0) {
              entry.every = static_cast<std::uint64_t>(everyInt);
            }
            result.timers.push_back(std::move(entry));
          }
        }
      }

      // Read hooks directly.
      Value hooksVal(context,
                     check(context, JS_GetProperty(context, retVal.get(), atoms.hooks), &callCtx));
      if (JS_IsArray(context, hooksVal.get()) == 1) {
        Value lenVal(context, check(context, JS_GetProperty(context, hooksVal.get(), atoms.length),
                                    &callCtx));
        int64_t hLen = 0;
        if (JS_ToInt64(context, &hLen, lenVal.get()) == 0 && hLen > 0) {
          result.hooks.reserve(static_cast<std::size_t>(hLen));
          for (int64_t i = 0; i < hLen; ++i) {
            Value item(context, check(context,
                                      JS_GetPropertyUint32(context, hooksVal.get(),
                                                           static_cast<uint32_t>(i)),
                                      &callCtx));
            if (JS_IsString(item.get())) {
              std::size_t sLen = 0;
              const char *sPtr = JS_ToCStringLen(context, &sLen, item.get());
              if (sPtr) {
                result.hooks.emplace_back(sPtr, sLen);
                JS_FreeCString(context, sPtr);
              }
            }
          }
        }
      }

      result.commands = std::move(callCtx.commands);
      result.logs = std::move(callCtx.logs);
    }
  }

  outInterrupts = budget.interrupts;
  if (JS_IsJobPending(runtime)) {
    throw Error("SCRIPT_ERROR", "Queued promise work is unsupported", scriptId);
  }
  if (budget.watchdogExceeded) {
    outWatchdogTriggered = true;
    throw Error("SCRIPT_LIMIT", "Script outer watchdog timeout exceeded", scriptId);
  }
  if (budget.tickExceeded) {
    throw Error("SCRIPT_LIMIT", "Total script phase budget exceeded");
  }
  if (budget.exceeded) {
    throw Error("SCRIPT_LIMIT", "Script call budget exceeded", scriptId);
  }
  return result;
}

class QuickJsBackend final : public IScriptBackend {
public:
  ValidatedProgram validateSource(const std::string &source, const std::string &scriptId,
                                  bool &outWatchdogTriggered) override {
    outWatchdogTriggered = false;
    ScriptCall call;
    call.source = source;
    call.scriptId = scriptId;
    call.language = "js";
    call.limits.maxTickMs = 100;
    const ScriptCacheKey cacheKey = makeQuickJsCacheKey(source);
    std::uint64_t callInterrupts = 0;
    bool watchdogHit = false;
    ValidatedProgram program;
    if (!engine_) {
      engine_ = std::make_unique<QuickJsEngine>();
    }
    try {
      (void)executeTyped(*engine_, cacheKey, call, true, nullptr, 100.0,
                         std::numeric_limits<std::uint64_t>::max(), callInterrupts, watchdogHit,
                         &program);
      return program;
    } catch (const GuestError &) {
      engine_->discard(cacheKey);
      engine_->measureBaseline();
      throw;
    } catch (...) {
      outWatchdogTriggered = watchdogHit;
      engine_.reset();
      throw;
    }
  }

  ScriptResult invokeTyped(const ScriptCall &call, const ScriptWorld &world,
                           double effectiveMaxTickMs, std::uint64_t tickRemainingInterrupts,
                           std::uint64_t &outInterrupts, bool &outWatchdogTriggered) override {
    outInterrupts = 0;
    outWatchdogTriggered = false;
    const ScriptCacheKey cacheKey = makeQuickJsCacheKey(call.source);
    if (!engine_) {
      engine_ = std::make_unique<QuickJsEngine>();
    }
    try {
      return executeTyped(*engine_, cacheKey, call, false, &world, effectiveMaxTickMs,
                          tickRemainingInterrupts, outInterrupts, outWatchdogTriggered, nullptr);
    } catch (const GuestError &) {
      engine_->discard(cacheKey);
      engine_->measureBaseline();
      throw;
    } catch (...) {
      engine_.reset();
      throw;
    }
  }

  void clear() noexcept override { engine_.reset(); }

private:
  std::unique_ptr<QuickJsEngine> engine_;
};

} // namespace

std::unique_ptr<IScriptBackend> makeQuickJsBackend() { return std::make_unique<QuickJsBackend>(); }

} // namespace nodetool::game
