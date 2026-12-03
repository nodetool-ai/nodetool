#pragma once
#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace nodetool::game {

struct ScriptValue;
using ScriptValuePtr = std::shared_ptr<const ScriptValue>;
using ScriptArray = std::vector<ScriptValue>;
using ScriptObject = std::map<std::string, ScriptValue, std::less<>>;

/**
 * Pure-C++ copy-on-write value tree representing JSON-compatible script state,
 * entity/behavior props, and event payloads without nlohmann::json dependencies.
 * Thread affinity: immutable once wrapped in ScriptValuePtr; safe to share via
 * O(1) refcount copy across live simulation state and rollback checkpoints.
 */
struct ScriptValue {
  using Storage = std::variant<std::monostate, bool, std::int64_t, double, std::string, ScriptArray,
                               ScriptObject>;

  Storage data;

  ScriptValue() noexcept;
  ScriptValue(std::nullptr_t) noexcept;
  explicit ScriptValue(bool value) noexcept;
  explicit ScriptValue(std::int64_t value) noexcept;
  explicit ScriptValue(double value) noexcept;
  explicit ScriptValue(std::string value) noexcept;
  explicit ScriptValue(ScriptArray value) noexcept;
  explicit ScriptValue(ScriptObject value) noexcept;

  ScriptValue(const ScriptValue &);
  ScriptValue(ScriptValue &&) noexcept;
  ScriptValue &operator=(const ScriptValue &);
  ScriptValue &operator=(ScriptValue &&) noexcept;
  ~ScriptValue();

  bool isNull() const noexcept { return std::holds_alternative<std::monostate>(data); }
  bool isBool() const noexcept { return std::holds_alternative<bool>(data); }
  bool isInt() const noexcept { return std::holds_alternative<std::int64_t>(data); }
  bool isDouble() const noexcept { return std::holds_alternative<double>(data); }
  bool isNumber() const noexcept { return isInt() || isDouble(); }
  bool isString() const noexcept { return std::holds_alternative<std::string>(data); }
  bool isArray() const noexcept { return std::holds_alternative<ScriptArray>(data); }
  bool isObject() const noexcept { return std::holds_alternative<ScriptObject>(data); }
  bool isEmptyObject() const noexcept;
  bool isEmptyArray() const noexcept;

  double asDouble() const noexcept;

  static ScriptValue fromNumber(double value);
  static ScriptValuePtr emptyObjectPtr() noexcept;
  static ScriptValuePtr emptyArrayPtr() noexcept;
  static ScriptValuePtr nullPtr() noexcept;

  static bool isValidUtf8(std::string_view text) noexcept;
  static std::size_t encodedStringJsonSize(std::string_view text) noexcept;
  static std::size_t encodedInt64JsonSize(std::int64_t value) noexcept;
  static std::size_t encodedDoubleJsonSize(double value) noexcept;
  static void appendEncodedString(std::string &out, std::string_view text);
  static void appendEncodedInt64(std::string &out, std::int64_t value);
  static void appendEncodedDouble(std::string &out, double value);

  static ScriptValuePtr fromJsonString(std::string_view raw, std::size_t maxDepth = 128);
  std::string toJsonString(std::size_t maxBytes = 0) const;
  std::size_t encodedJsonSize(std::size_t limit = 0) const noexcept;

  static int compareCanonical(const ScriptValue &a, const ScriptValue &b) noexcept;

  bool operator==(const ScriptValue &other) const noexcept;
};

} // namespace nodetool::game
