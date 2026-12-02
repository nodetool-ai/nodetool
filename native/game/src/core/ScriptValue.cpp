#include "core/ScriptValue.h"
#include "core/Error.h"
#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <utility>

namespace nodetool::game {
namespace {

constexpr double kMaxSafeIntegerDouble = 9007199254740991.0;

int canonicalTypeRank(const ScriptValue &v) noexcept {
  // Matches nlohmann::json::value_t ordering used in compareJsonCanonical:
  // null < object < array < string < boolean < number_integer < number_float.
  if (v.isNull()) {
    return 0;
  }
  if (v.isObject()) {
    return 1;
  }
  if (v.isArray()) {
    return 2;
  }
  if (v.isString()) {
    return 3;
  }
  if (v.isBool()) {
    return 4;
  }
  if (v.isInt()) {
    return 5;
  }
  return 6;
}

class JsonToScriptValueParser {
public:
  JsonToScriptValueParser(std::string_view input, std::size_t maxDepth) noexcept
      : input_(input), maxDepth_(maxDepth) {}

  ScriptValue parseRoot() {
    skipWs();
    ScriptValue result = parseValue(0);
    skipWs();
    if (pos_ != input_.size()) {
      throw Error("SCRIPT_ERROR", "Trailing characters in JSON value");
    }
    return result;
  }

private:
  std::string_view input_;
  std::size_t pos_ = 0;
  std::size_t maxDepth_ = 128;

  void skipWs() noexcept {
    while (pos_ < input_.size()) {
      const char ch = input_[pos_];
      if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
        ++pos_;
      } else {
        break;
      }
    }
  }

  static void appendUtf8(std::string &out, std::uint32_t cp) {
    if (cp <= 0x7FU) {
      out.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7FFU) {
      out.push_back(static_cast<char>(0xC0U | (cp >> 6U)));
      out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    } else if (cp <= 0xFFFFU) {
      out.push_back(static_cast<char>(0xE0U | (cp >> 12U)));
      out.push_back(static_cast<char>(0x80U | ((cp >> 6U) & 0x3FU)));
      out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    } else {
      out.push_back(static_cast<char>(0xF0U | (cp >> 18U)));
      out.push_back(static_cast<char>(0x80U | ((cp >> 12U) & 0x3FU)));
      out.push_back(static_cast<char>(0x80U | ((cp >> 6U) & 0x3FU)));
      out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    }
  }

  std::uint16_t parseHex4() {
    if (pos_ + 4 > input_.size()) {
      throw Error("SCRIPT_ERROR", "Incomplete unicode escape in JSON string");
    }
    std::uint16_t value = 0;
    for (int i = 0; i < 4; ++i) {
      const char ch = input_[pos_++];
      value = static_cast<std::uint16_t>(value << 4U);
      if (ch >= '0' && ch <= '9') {
        value = static_cast<std::uint16_t>(value | static_cast<std::uint16_t>(ch - '0'));
      } else if (ch >= 'a' && ch <= 'f') {
        value = static_cast<std::uint16_t>(value | static_cast<std::uint16_t>(ch - 'a' + 10));
      } else if (ch >= 'A' && ch <= 'F') {
        value = static_cast<std::uint16_t>(value | static_cast<std::uint16_t>(ch - 'A' + 10));
      } else {
        throw Error("SCRIPT_ERROR", "Invalid hex digit in JSON unicode escape");
      }
    }
    return value;
  }

  std::string parseStringRaw() {
    if (pos_ >= input_.size() || input_[pos_] != '"') {
      throw Error("SCRIPT_ERROR", "Expected '\"' at start of JSON string");
    }
    ++pos_;
    std::string out;
    while (pos_ < input_.size()) {
      const char ch = input_[pos_++];
      if (ch == '"') {
        if (!ScriptValue::isValidUtf8(out)) {
          throw Error("SCRIPT_ERROR", "Invalid UTF-8 in JSON string");
        }
        return out;
      }
      const auto u = static_cast<unsigned char>(ch);
      if (u < 0x20U) {
        throw Error("SCRIPT_ERROR", "Unescaped control character in JSON string");
      }
      if (ch == '\\') {
        if (pos_ >= input_.size()) {
          throw Error("SCRIPT_ERROR", "Unterminated escape in JSON string");
        }
        const char esc = input_[pos_++];
        switch (esc) {
        case '"':
          out.push_back('"');
          break;
        case '\\':
          out.push_back('\\');
          break;
        case '/':
          out.push_back('/');
          break;
        case 'b':
          out.push_back('\b');
          break;
        case 'f':
          out.push_back('\f');
          break;
        case 'n':
          out.push_back('\n');
          break;
        case 'r':
          out.push_back('\r');
          break;
        case 't':
          out.push_back('\t');
          break;
        case 'u': {
          const std::uint16_t hi = parseHex4();
          if (hi >= 0xD800U && hi <= 0xDBFFU) {
            if (pos_ + 2 > input_.size() || input_[pos_] != '\\' || input_[pos_ + 1] != 'u') {
              throw Error("SCRIPT_ERROR", "Unpaired high surrogate in JSON string");
            }
            pos_ += 2;
            const std::uint16_t lo = parseHex4();
            if (lo < 0xDC00U || lo > 0xDFFFU) {
              throw Error("SCRIPT_ERROR", "Invalid low surrogate in JSON string");
            }
            const std::uint32_t cp = 0x10000U + ((static_cast<std::uint32_t>(hi - 0xD800U) << 10U) |
                                                 static_cast<std::uint32_t>(lo - 0xDC00U));
            appendUtf8(out, cp);
          } else if (hi >= 0xDC00U && hi <= 0xDFFFU) {
            throw Error("SCRIPT_ERROR", "Unexpected low surrogate in JSON string");
          } else {
            appendUtf8(out, hi);
          }
          break;
        }
        default:
          throw Error("SCRIPT_ERROR", "Invalid escape sequence in JSON string");
        }
      } else {
        out.push_back(ch);
      }
    }
    throw Error("SCRIPT_ERROR", "Unterminated JSON string");
  }

  ScriptValue parseNumber() {
    const std::size_t start = pos_;
    if (pos_ < input_.size() && input_[pos_] == '-') {
      ++pos_;
    }
    if (pos_ >= input_.size()) {
      throw Error("SCRIPT_ERROR", "Invalid JSON number");
    }
    if (input_[pos_] == '0') {
      ++pos_;
    } else if (input_[pos_] >= '1' && input_[pos_] <= '9') {
      while (pos_ < input_.size() && input_[pos_] >= '0' && input_[pos_] <= '9') {
        ++pos_;
      }
    } else {
      throw Error("SCRIPT_ERROR", "Invalid JSON number");
    }
    bool isFloat = false;
    if (pos_ < input_.size() && input_[pos_] == '.') {
      isFloat = true;
      ++pos_;
      if (pos_ >= input_.size() || input_[pos_] < '0' || input_[pos_] > '9') {
        throw Error("SCRIPT_ERROR", "Invalid JSON number fraction");
      }
      while (pos_ < input_.size() && input_[pos_] >= '0' && input_[pos_] <= '9') {
        ++pos_;
      }
    }
    if (pos_ < input_.size() && (input_[pos_] == 'e' || input_[pos_] == 'E')) {
      isFloat = true;
      ++pos_;
      if (pos_ < input_.size() && (input_[pos_] == '+' || input_[pos_] == '-')) {
        ++pos_;
      }
      if (pos_ >= input_.size() || input_[pos_] < '0' || input_[pos_] > '9') {
        throw Error("SCRIPT_ERROR", "Invalid JSON number exponent");
      }
      while (pos_ < input_.size() && input_[pos_] >= '0' && input_[pos_] <= '9') {
        ++pos_;
      }
    }
    const std::string_view token = input_.substr(start, pos_ - start);
    if (!isFloat) {
      if (token == "-0") {
        return ScriptValue{std::int64_t{0}};
      }
      std::int64_t intVal = 0;
      const auto [ptr, ec] = std::from_chars(token.data(), token.data() + token.size(), intVal);
      if (ec == std::errc{} && ptr == token.data() + token.size()) {
        return ScriptValue{intVal};
      }
    }
    const std::string tokenStr(token);
    char *endPtr = nullptr;
    const double value = std::strtod(tokenStr.c_str(), &endPtr);
    if (!endPtr || static_cast<std::size_t>(endPtr - tokenStr.c_str()) != tokenStr.size() ||
        !std::isfinite(value)) {
      throw Error("SCRIPT_ERROR", "JSON number out of finite range");
    }
    return ScriptValue::fromNumber(value);
  }

  ScriptValue parseValue(std::size_t depth) {
    if (depth > maxDepth_) {
      throw Error("SCRIPT_ERROR", "JSON nesting exceeds maximum depth");
    }
    skipWs();
    if (pos_ >= input_.size()) {
      throw Error("SCRIPT_ERROR", "Unexpected end of JSON input");
    }
    const char ch = input_[pos_];
    if (ch == 'n') {
      if (input_.substr(pos_, 4) != "null") {
        throw Error("SCRIPT_ERROR", "Invalid JSON literal");
      }
      pos_ += 4;
      return ScriptValue{};
    }
    if (ch == 't') {
      if (input_.substr(pos_, 4) != "true") {
        throw Error("SCRIPT_ERROR", "Invalid JSON literal");
      }
      pos_ += 4;
      return ScriptValue{true};
    }
    if (ch == 'f') {
      if (input_.substr(pos_, 5) != "false") {
        throw Error("SCRIPT_ERROR", "Invalid JSON literal");
      }
      pos_ += 5;
      return ScriptValue{false};
    }
    if (ch == '"') {
      return ScriptValue{parseStringRaw()};
    }
    if (ch == '[') {
      if (depth >= maxDepth_) {
        throw Error("SCRIPT_ERROR", "JSON nesting exceeds maximum depth");
      }
      ++pos_;
      ScriptArray arr;
      skipWs();
      if (pos_ < input_.size() && input_[pos_] == ']') {
        ++pos_;
        return ScriptValue{std::move(arr)};
      }
      for (;;) {
        arr.push_back(parseValue(depth + 1));
        skipWs();
        if (pos_ >= input_.size()) {
          throw Error("SCRIPT_ERROR", "Unterminated JSON array");
        }
        if (input_[pos_] == ']') {
          ++pos_;
          break;
        }
        if (input_[pos_] != ',') {
          throw Error("SCRIPT_ERROR", "Expected ',' or ']' in JSON array");
        }
        ++pos_;
      }
      return ScriptValue{std::move(arr)};
    }
    if (ch == '{') {
      if (depth >= maxDepth_) {
        throw Error("SCRIPT_ERROR", "JSON nesting exceeds maximum depth");
      }
      ++pos_;
      ScriptObject obj;
      skipWs();
      if (pos_ < input_.size() && input_[pos_] == '}') {
        ++pos_;
        return ScriptValue{std::move(obj)};
      }
      for (;;) {
        skipWs();
        std::string key = parseStringRaw();
        skipWs();
        if (pos_ >= input_.size() || input_[pos_] != ':') {
          throw Error("SCRIPT_ERROR", "Expected ':' after JSON object key");
        }
        ++pos_;
        obj.insert_or_assign(std::move(key), parseValue(depth + 1));
        skipWs();
        if (pos_ >= input_.size()) {
          throw Error("SCRIPT_ERROR", "Unterminated JSON object");
        }
        if (input_[pos_] == '}') {
          ++pos_;
          break;
        }
        if (input_[pos_] != ',') {
          throw Error("SCRIPT_ERROR", "Expected ',' or '}' in JSON object");
        }
        ++pos_;
      }
      return ScriptValue{std::move(obj)};
    }
    if (ch == '-' || (ch >= '0' && ch <= '9')) {
      return parseNumber();
    }
    throw Error("SCRIPT_ERROR", "Unexpected token in JSON input");
  }
};

void appendValueToJson(const ScriptValue &value, std::string &out, std::size_t maxBytes) {
  auto checkLimit = [&]() {
    if (maxBytes > 0 && out.size() > maxBytes) {
      throw Error("SCRIPT_LIMIT", "Script state exceeds byte budget");
    }
  };

  if (value.isNull()) {
    out.append("null");
    checkLimit();
    return;
  }
  if (const auto *b = std::get_if<bool>(&value.data)) {
    out.append(*b ? "true" : "false");
    checkLimit();
    return;
  }
  if (const auto *i = std::get_if<std::int64_t>(&value.data)) {
    ScriptValue::appendEncodedInt64(out, *i);
    checkLimit();
    return;
  }
  if (const auto *d = std::get_if<double>(&value.data)) {
    if (!std::isfinite(*d)) {
      throw Error("SCRIPT_ERROR", "Number must be finite");
    }
    ScriptValue::appendEncodedDouble(out, *d);
    checkLimit();
    return;
  }
  if (const auto *s = std::get_if<std::string>(&value.data)) {
    if (!ScriptValue::isValidUtf8(*s)) {
      throw Error("SCRIPT_ERROR", "State strings must be valid UTF-8");
    }
    ScriptValue::appendEncodedString(out, *s);
    checkLimit();
    return;
  }
  if (const auto *arr = std::get_if<ScriptArray>(&value.data)) {
    out.push_back('[');
    checkLimit();
    for (std::size_t i = 0; i < arr->size(); ++i) {
      if (i > 0) {
        out.push_back(',');
        checkLimit();
      }
      appendValueToJson((*arr)[i], out, maxBytes);
    }
    out.push_back(']');
    checkLimit();
    return;
  }
  const auto &obj = std::get<ScriptObject>(value.data);
  out.push_back('{');
  checkLimit();
  bool first = true;
  for (const auto &[k, v] : obj) {
    if (!first) {
      out.push_back(',');
      checkLimit();
    }
    first = false;
    if (!ScriptValue::isValidUtf8(k)) {
      throw Error("SCRIPT_ERROR", "State strings must be valid UTF-8");
    }
    ScriptValue::appendEncodedString(out, k);
    out.push_back(':');
    checkLimit();
    appendValueToJson(v, out, maxBytes);
  }
  out.push_back('}');
  checkLimit();
}

std::size_t encodedJsonSizeImpl(const ScriptValue &value, std::size_t limit,
                                std::size_t &acc) noexcept {
  auto add = [&](std::size_t n) noexcept -> bool {
    if (limit > 0 && (n > limit || acc > limit - n)) {
      acc = limit + 1;
      return false;
    }
    acc += n;
    return true;
  };

  if (value.isNull()) {
    add(4);
    return acc;
  }
  if (const auto *b = std::get_if<bool>(&value.data)) {
    add(*b ? 4U : 5U);
    return acc;
  }
  if (const auto *i = std::get_if<std::int64_t>(&value.data)) {
    add(ScriptValue::encodedInt64JsonSize(*i));
    return acc;
  }
  if (const auto *d = std::get_if<double>(&value.data)) {
    add(ScriptValue::encodedDoubleJsonSize(*d));
    return acc;
  }
  if (const auto *s = std::get_if<std::string>(&value.data)) {
    add(ScriptValue::encodedStringJsonSize(*s));
    return acc;
  }
  if (const auto *arr = std::get_if<ScriptArray>(&value.data)) {
    if (!add(2)) {
      return acc;
    }
    for (std::size_t i = 0; i < arr->size(); ++i) {
      if (i > 0 && !add(1)) {
        return acc;
      }
      encodedJsonSizeImpl((*arr)[i], limit, acc);
      if (limit > 0 && acc > limit) {
        return acc;
      }
    }
    return acc;
  }
  const auto &obj = std::get<ScriptObject>(value.data);
  if (!add(2)) {
    return acc;
  }
  bool first = true;
  for (const auto &[k, v] : obj) {
    if (!first && !add(1)) {
      return acc;
    }
    first = false;
    if (!add(ScriptValue::encodedStringJsonSize(k) + 1U)) {
      return acc;
    }
    encodedJsonSizeImpl(v, limit, acc);
    if (limit > 0 && acc > limit) {
      return acc;
    }
  }
  return acc;
}

} // namespace

ScriptValue::ScriptValue() noexcept : data(std::monostate{}) {}
ScriptValue::ScriptValue(std::nullptr_t) noexcept : data(std::monostate{}) {}
ScriptValue::ScriptValue(bool value) noexcept : data(value) {}
ScriptValue::ScriptValue(std::int64_t value) noexcept : data(value) {}
ScriptValue::ScriptValue(double value) noexcept : data(value == 0.0 ? 0.0 : value) {}
ScriptValue::ScriptValue(std::string value) noexcept : data(std::move(value)) {}
ScriptValue::ScriptValue(ScriptArray value) noexcept : data(std::move(value)) {}
ScriptValue::ScriptValue(ScriptObject value) noexcept : data(std::move(value)) {}

ScriptValue::ScriptValue(const ScriptValue &) = default;
ScriptValue::ScriptValue(ScriptValue &&) noexcept = default;
ScriptValue &ScriptValue::operator=(const ScriptValue &) = default;
ScriptValue &ScriptValue::operator=(ScriptValue &&) noexcept = default;
ScriptValue::~ScriptValue() = default;

bool ScriptValue::isEmptyObject() const noexcept {
  const auto *obj = std::get_if<ScriptObject>(&data);
  return obj != nullptr && obj->empty();
}

bool ScriptValue::isEmptyArray() const noexcept {
  const auto *arr = std::get_if<ScriptArray>(&data);
  return arr != nullptr && arr->empty();
}

double ScriptValue::asDouble() const noexcept {
  if (const auto *i = std::get_if<std::int64_t>(&data)) {
    return static_cast<double>(*i);
  }
  if (const auto *d = std::get_if<double>(&data)) {
    return *d;
  }
  return 0.0;
}

ScriptValue ScriptValue::fromNumber(double value) {
  if (!std::isfinite(value)) {
    throw Error("SCRIPT_ERROR", "Number must be finite");
  }
  if (value == 0.0) {
    return ScriptValue{std::int64_t{0}};
  }
  if (std::trunc(value) == value && std::abs(value) <= kMaxSafeIntegerDouble) {
    return ScriptValue{static_cast<std::int64_t>(value)};
  }
  return ScriptValue{value};
}

ScriptValuePtr ScriptValue::emptyObjectPtr() noexcept {
  static const ScriptValuePtr kEmptyObject = std::make_shared<const ScriptValue>(ScriptObject{});
  return kEmptyObject;
}

ScriptValuePtr ScriptValue::emptyArrayPtr() noexcept {
  static const ScriptValuePtr kEmptyArray = std::make_shared<const ScriptValue>(ScriptArray{});
  return kEmptyArray;
}

ScriptValuePtr ScriptValue::nullPtr() noexcept {
  static const ScriptValuePtr kNull = std::make_shared<const ScriptValue>();
  return kNull;
}

bool ScriptValue::isValidUtf8(std::string_view text) noexcept {
  std::size_t i = 0;
  const std::size_t n = text.size();
  while (i < n) {
    const auto c0 = static_cast<unsigned char>(text[i]);
    if (c0 < 0x80U) {
      ++i;
      continue;
    }
    if (c0 >= 0xC2U && c0 <= 0xDFU) {
      if (i + 1 >= n) {
        return false;
      }
      const auto c1 = static_cast<unsigned char>(text[i + 1]);
      if ((c1 & 0xC0U) != 0x80U) {
        return false;
      }
      i += 2;
      continue;
    }
    if (c0 >= 0xE0U && c0 <= 0xEFU) {
      if (i + 2 >= n) {
        return false;
      }
      const auto c1 = static_cast<unsigned char>(text[i + 1]);
      const auto c2 = static_cast<unsigned char>(text[i + 2]);
      if ((c1 & 0xC0U) != 0x80U || (c2 & 0xC0U) != 0x80U) {
        return false;
      }
      if (c0 == 0xE0U && c1 < 0xA0U) {
        return false;
      }
      if (c0 == 0xEDU && c1 >= 0xA0U) {
        return false;
      }
      i += 3;
      continue;
    }
    if (c0 >= 0xF0U && c0 <= 0xF4U) {
      if (i + 3 >= n) {
        return false;
      }
      const auto c1 = static_cast<unsigned char>(text[i + 1]);
      const auto c2 = static_cast<unsigned char>(text[i + 2]);
      const auto c3 = static_cast<unsigned char>(text[i + 3]);
      if ((c1 & 0xC0U) != 0x80U || (c2 & 0xC0U) != 0x80U || (c3 & 0xC0U) != 0x80U) {
        return false;
      }
      if (c0 == 0xF0U && c1 < 0x90U) {
        return false;
      }
      if (c0 == 0xF4U && c1 > 0x8FU) {
        return false;
      }
      i += 4;
      continue;
    }
    return false;
  }
  return true;
}

std::size_t ScriptValue::encodedStringJsonSize(std::string_view text) noexcept {
  std::size_t size = 2; // surrounding quotes
  for (const char ch : text) {
    const auto c = static_cast<unsigned char>(ch);
    switch (c) {
    case '"':
    case '\\':
    case '\b':
    case '\f':
    case '\n':
    case '\r':
    case '\t':
      size += 2;
      break;
    default:
      size += (c < 0x20U) ? 6U : 1U;
      break;
    }
  }
  return size;
}

std::size_t ScriptValue::encodedInt64JsonSize(std::int64_t value) noexcept {
  char buf[32];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    return static_cast<std::size_t>(ptr - buf);
  }
  return 0;
}

std::size_t ScriptValue::encodedDoubleJsonSize(double value) noexcept {
  if (!std::isfinite(value)) {
    return 0;
  }
  if (value == 0.0) {
    return 1;
  }
  if (std::trunc(value) == value && std::abs(value) <= kMaxSafeIntegerDouble) {
    return encodedInt64JsonSize(static_cast<std::int64_t>(value));
  }
  char buf[64];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    return static_cast<std::size_t>(ptr - buf);
  }
  const int n = std::snprintf(buf, sizeof(buf), "%.17g", value);
  return n > 0 ? static_cast<std::size_t>(n) : 0;
}

void ScriptValue::appendEncodedString(std::string &out, std::string_view text) {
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
  }
  out.push_back('"');
}

void ScriptValue::appendEncodedInt64(std::string &out, std::int64_t value) {
  char buf[32];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    out.append(buf, static_cast<std::size_t>(ptr - buf));
  }
}

void ScriptValue::appendEncodedDouble(std::string &out, double value) {
  if (value == 0.0) {
    out.push_back('0');
    return;
  }
  if (std::trunc(value) == value && std::abs(value) <= kMaxSafeIntegerDouble) {
    appendEncodedInt64(out, static_cast<std::int64_t>(value));
    return;
  }
  char buf[64];
  const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), value);
  if (ec == std::errc{}) {
    out.append(buf, static_cast<std::size_t>(ptr - buf));
    return;
  }
  const int n = std::snprintf(buf, sizeof(buf), "%.17g", value);
  if (n > 0) {
    out.append(buf, static_cast<std::size_t>(n));
  }
}

ScriptValuePtr ScriptValue::fromJsonString(std::string_view raw, std::size_t maxDepth) {
  if (raw.empty() || raw == "null") {
    return nullPtr();
  }
  if (raw == "{}") {
    return emptyObjectPtr();
  }
  if (raw == "[]") {
    return emptyArrayPtr();
  }
  JsonToScriptValueParser parser(raw, maxDepth);
  return std::make_shared<const ScriptValue>(parser.parseRoot());
}

std::string ScriptValue::toJsonString(std::size_t maxBytes) const {
  if (isEmptyObject()) {
    if (maxBytes > 0 && maxBytes < 2) {
      throw Error("SCRIPT_LIMIT", "Script state exceeds byte budget");
    }
    return "{}";
  }
  if (isEmptyArray()) {
    if (maxBytes > 0 && maxBytes < 2) {
      throw Error("SCRIPT_LIMIT", "Script state exceeds byte budget");
    }
    return "[]";
  }
  if (isNull()) {
    if (maxBytes > 0 && maxBytes < 4) {
      throw Error("SCRIPT_LIMIT", "Script state exceeds byte budget");
    }
    return "null";
  }
  std::string out;
  out.reserve(64);
  appendValueToJson(*this, out, maxBytes);
  return out;
}

std::size_t ScriptValue::encodedJsonSize(std::size_t limit) const noexcept {
  std::size_t acc = 0;
  return encodedJsonSizeImpl(*this, limit, acc);
}

int ScriptValue::compareCanonical(const ScriptValue &a, const ScriptValue &b) noexcept {
  if (a.isNumber() && b.isNumber()) {
    const double da = a.asDouble();
    const double db = b.asDouble();
    if (da < db) {
      return -1;
    }
    if (da > db) {
      return 1;
    }
    if (a.isInt() != b.isInt()) {
      return a.isInt() ? -1 : 1;
    }
    return 0;
  }
  const int ra = canonicalTypeRank(a);
  const int rb = canonicalTypeRank(b);
  if (ra != rb) {
    return ra < rb ? -1 : 1;
  }
  if (a.isNull()) {
    return 0;
  }
  if (a.isBool()) {
    const bool ba = std::get<bool>(a.data);
    const bool bb = std::get<bool>(b.data);
    return ba == bb ? 0 : (ba ? 1 : -1);
  }
  if (a.isString()) {
    const auto &sa = std::get<std::string>(a.data);
    const auto &sb = std::get<std::string>(b.data);
    if (sa < sb) {
      return -1;
    }
    if (sa > sb) {
      return 1;
    }
    return 0;
  }
  if (a.isArray()) {
    const auto &aa = std::get<ScriptArray>(a.data);
    const auto &ab = std::get<ScriptArray>(b.data);
    const std::size_t n = std::min(aa.size(), ab.size());
    for (std::size_t i = 0; i < n; ++i) {
      if (const int cmp = compareCanonical(aa[i], ab[i]); cmp != 0) {
        return cmp;
      }
    }
    if (aa.size() < ab.size()) {
      return -1;
    }
    if (aa.size() > ab.size()) {
      return 1;
    }
    return 0;
  }
  const auto &oa = std::get<ScriptObject>(a.data);
  const auto &ob = std::get<ScriptObject>(b.data);
  auto ia = oa.begin();
  auto ib = ob.begin();
  while (ia != oa.end() && ib != ob.end()) {
    if (ia->first < ib->first) {
      return -1;
    }
    if (ia->first > ib->first) {
      return 1;
    }
    if (const int cmp = compareCanonical(ia->second, ib->second); cmp != 0) {
      return cmp;
    }
    ++ia;
    ++ib;
  }
  if (ia == oa.end() && ib == ob.end()) {
    return 0;
  }
  return ia == oa.end() ? -1 : 1;
}

bool ScriptValue::operator==(const ScriptValue &other) const noexcept { return data == other.data; }

} // namespace nodetool::game
