#include "LuauBackend.h"
#include "ScriptHost.h"
#include "ScriptLimits.h"
#include <Luau/Compiler.h>
#if defined(GAME_LUAU_HAS_CODEGEN) && GAME_LUAU_HAS_CODEGEN == 1
#include <Luau/CodeGen.h>
#endif
#include <algorithm>
#include <array>
#include <charconv>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <list>
#include <lua.h>
#include <lualib.h>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

static_assert(LUA_USE_LONGJMP == 0,
              "LuauBackend requires C++ exception unwinding (LUA_USE_LONGJMP=0)");

namespace nodetool::game {
namespace {

constexpr std::size_t kMaxInputBytes = kMaxScriptInputBytes;
constexpr std::size_t kMaxSourceBytes = kMaxScriptSourceBytes;
constexpr std::size_t kMaxJsonDepth = kMaxScriptJsonDepth;
constexpr std::size_t kMaxBytecodeEntries = kMaxScriptRealms;
constexpr std::size_t kMaxBytecodeCacheBytes = std::size_t{16} * 1024 * 1024;
constexpr std::size_t kGuestMemoryBytes = kScriptGuestMemoryBytes;
constexpr double kMaxSafeInteger = kScriptMaxSafeInteger;

// Luau fires lua_callbacks(L)->interrupt at every loop back-edge, call, return, and pattern step.
// Aggregating 2048 safepoints into 1 deterministic interrupt unit aligns with QuickJS's
// 10,000-bytecode-op interrupt cadence while remaining 100% deterministic across native & WASM.
constexpr std::uint64_t kLuauSafepointsPerInterrupt = 2048;

constexpr std::string_view kLuauCompileOptionsInterp = "opt2-dbg1-interp";
constexpr std::string_view kLuauCompileOptionsCodeGen = "opt2-dbg1-codegen";
constexpr std::string_view kLuauGuestAbi = "luau-abi-1";

// Unique lightuserdata sentinel representing JSON null in Luau guest code.
int kNullSentinelStorage = 0;
void *const kNullSentinel = &kNullSentinelStorage;

// Unique registry key for the weak-keyed table tagging empty tables as array (1) or object (2).
int kTableKindRegistryKey = 0;
constexpr int kTableKindUntagged = 0;
constexpr int kTableKindArray = 1;
constexpr int kTableKindObject = 2;

ScriptCacheKey makeLuauCacheKey(std::string_view source, bool codeGenActive) {
  return ScriptCacheKey::make(
      source, ScriptLanguage::Luau, GAME_LUAU_VERSION,
      codeGenActive ? kLuauCompileOptionsCodeGen : kLuauCompileOptionsInterp, kLuauGuestAbi);
}

// Distinguishes a guest exception (does not destroy base VM) from fatal/memory/limit faults.
struct GuestError : Error {
  explicit GuestError(Error err) : Error(std::move(err)) {}
};

Error withDetails(Error err, std::string details) {
  err.details = schema::OpaqueJson{std::move(details)};
  return err;
}

// --- Validation helpers ---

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

bool isValidUtf8(std::string_view text) noexcept {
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
        return false; // overlong
      }
      if (c0 == 0xEDU && c1 >= 0xA0U) {
        return false; // UTF-16 surrogate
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
        return false; // overlong
      }
      if (c0 == 0xF4U && c1 > 0x8FU) {
        return false; // > U+10FFFF
      }
      i += 4;
      continue;
    }
    return false;
  }
  return true;
}

void appendJsonStringUnchecked(std::string &out, std::string_view text) {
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

void appendFiniteDouble(std::string &out, double value) {
  if (value == 0.0) {
    out.push_back('0');
    return;
  }
  if (std::trunc(value) == value && std::abs(value) <= kMaxSafeInteger) {
    char buf[32];
    const auto [ptr, ec] = std::to_chars(buf, buf + sizeof(buf), static_cast<std::int64_t>(value));
    if (ec == std::errc{}) {
      out.append(buf, static_cast<std::size_t>(ptr - buf));
      return;
    }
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

std::string buildDiagnosticJson(std::string_view hook, std::string_view scriptId, double maxTickMs,
                                const ScriptCall &call, std::string_view message) {
  std::string out;
  out.reserve(192 + hook.size() + scriptId.size() + call.entityId.size() + call.behaviorId.size() +
              call.sourceDigest.size() + message.size());
  out.append("{\"behaviorId\":");
  appendJsonStringUnchecked(out, call.behaviorId);
  out.append(",\"entityId\":");
  appendJsonStringUnchecked(out, call.entityId);
  out.append(",\"hook\":");
  appendJsonStringUnchecked(out, hook);
  out.append(",\"maxTickMs\":");
  appendFiniteDouble(out, maxTickMs);
  out.append(",\"message\":");
  appendJsonStringUnchecked(out, message);
  out.append(",\"scriptId\":");
  appendJsonStringUnchecked(out, scriptId);
  out.append(",\"sourceDigest\":");
  appendJsonStringUnchecked(out, call.sourceDigest);
  out.append(",\"tick\":");
  out.append(std::to_string(call.tick));
  out.push_back('}');
  return out;
}

// --- Table kind tagging helpers (weak-keyed registry table, never mutates guest metatables) ---

void setTableKind(lua_State *L, int tableIdx, int kind) {
  const int absIdx = lua_absindex(L, tableIdx);
  lua_rawgetp(L, LUA_REGISTRYINDEX, &kTableKindRegistryKey);
  lua_pushvalue(L, absIdx);
  lua_pushinteger(L, kind);
  lua_rawset(L, -3);
  lua_pop(L, 1);
}

int getTableKind(lua_State *L, int tableIdx) {
  const int absIdx = lua_absindex(L, tableIdx);
  lua_rawgetp(L, LUA_REGISTRYINDEX, &kTableKindRegistryKey);
  lua_pushvalue(L, absIdx);
  lua_rawget(L, -2);
  const int kind = lua_isnumber(L, -1) ? lua_tointeger(L, -1) : kTableKindUntagged;
  lua_pop(L, 2);
  return kind;
}

// --- Self-contained RFC-8259 JSON parser (JSON -> Luau stack) ---

class JsonToLuaParser {
public:
  JsonToLuaParser(lua_State *L, std::string_view input, bool freeze) noexcept
      : L_(L), input_(input), freeze_(freeze) {}

  void parseRoot() {
    skipWs();
    parseValue(0);
    skipWs();
    if (pos_ != input_.size()) {
      throw Error("SCRIPT_ERROR", "Trailing characters in JSON value");
    }
  }

private:
  lua_State *L_;
  std::string_view input_;
  std::size_t pos_ = 0;
  bool freeze_ = false;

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
        if (!isValidUtf8(out)) {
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

  void parseNumber() {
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
    if (pos_ < input_.size() && input_[pos_] == '.') {
      ++pos_;
      if (pos_ >= input_.size() || input_[pos_] < '0' || input_[pos_] > '9') {
        throw Error("SCRIPT_ERROR", "Invalid JSON number fraction");
      }
      while (pos_ < input_.size() && input_[pos_] >= '0' && input_[pos_] <= '9') {
        ++pos_;
      }
    }
    if (pos_ < input_.size() && (input_[pos_] == 'e' || input_[pos_] == 'E')) {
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
    const std::string token(input_.substr(start, pos_ - start));
    char *endPtr = nullptr;
    const double value = std::strtod(token.c_str(), &endPtr);
    if (!endPtr || static_cast<std::size_t>(endPtr - token.c_str()) != token.size() ||
        !std::isfinite(value)) {
      throw Error("SCRIPT_ERROR", "JSON number out of finite range");
    }
    lua_pushnumber(L_, value == 0.0 ? 0.0 : value);
  }

  void parseValue(std::size_t depth) {
    if (depth > kMaxJsonDepth) {
      throw Error("SCRIPT_ERROR", "JSON nesting exceeds 128 levels");
    }
    if (!lua_checkstack(L_, 8)) {
      throw Error("SCRIPT_LIMIT", "Luau stack exhausted during JSON parse");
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
      lua_pushlightuserdata(L_, kNullSentinel);
      return;
    }
    if (ch == 't') {
      if (input_.substr(pos_, 4) != "true") {
        throw Error("SCRIPT_ERROR", "Invalid JSON literal");
      }
      pos_ += 4;
      lua_pushboolean(L_, 1);
      return;
    }
    if (ch == 'f') {
      if (input_.substr(pos_, 5) != "false") {
        throw Error("SCRIPT_ERROR", "Invalid JSON literal");
      }
      pos_ += 5;
      lua_pushboolean(L_, 0);
      return;
    }
    if (ch == '"') {
      const std::string s = parseStringRaw();
      lua_pushlstring(L_, s.data(), s.size());
      return;
    }
    if (ch == '[') {
      ++pos_;
      lua_newtable(L_);
      const int arrIdx = lua_gettop(L_);
      setTableKind(L_, arrIdx, kTableKindArray);
      skipWs();
      if (pos_ < input_.size() && input_[pos_] == ']') {
        ++pos_;
        if (freeze_) {
          lua_setreadonly(L_, arrIdx, 1);
        }
        return;
      }
      int index = 1;
      for (;;) {
        parseValue(depth + 1);
        lua_rawseti(L_, arrIdx, index++);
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
      if (freeze_) {
        lua_setreadonly(L_, arrIdx, 1);
      }
      return;
    }
    if (ch == '{') {
      ++pos_;
      lua_newtable(L_);
      const int objIdx = lua_gettop(L_);
      setTableKind(L_, objIdx, kTableKindObject);
      skipWs();
      if (pos_ < input_.size() && input_[pos_] == '}') {
        ++pos_;
        if (freeze_) {
          lua_setreadonly(L_, objIdx, 1);
        }
        return;
      }
      for (;;) {
        skipWs();
        const std::string key = parseStringRaw();
        skipWs();
        if (pos_ >= input_.size() || input_[pos_] != ':') {
          throw Error("SCRIPT_ERROR", "Expected ':' after JSON object key");
        }
        ++pos_;
        lua_pushlstring(L_, key.data(), key.size());
        parseValue(depth + 1);
        lua_rawset(L_, objIdx);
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
      if (freeze_) {
        lua_setreadonly(L_, objIdx, 1);
      }
      return;
    }
    if (ch == '-' || (ch >= '0' && ch <= '9')) {
      parseNumber();
      return;
    }
    throw Error("SCRIPT_ERROR", "Unexpected token in JSON input");
  }
};

void noteHotPathJsonParse(lua_State *L) noexcept;
void noteHotPathJsonStringify(lua_State *L) noexcept;

void pushOpaqueJsonToLua(lua_State *L, const schema::OpaqueJson &oj, bool freeze) {
  noteHotPathJsonParse(L);
  if (oj.raw.empty() || oj.raw == "null") {
    lua_pushlightuserdata(L, kNullSentinel);
    return;
  }
  if (oj.raw == "{}") {
    lua_newtable(L);
    setTableKind(L, -1, kTableKindObject);
    if (freeze) {
      lua_setreadonly(L, -1, 1);
    }
    return;
  }
  if (oj.raw == "[]") {
    lua_newtable(L);
    setTableKind(L, -1, kTableKindArray);
    if (freeze) {
      lua_setreadonly(L, -1, 1);
    }
    return;
  }
  if (oj.raw == "true") {
    lua_pushboolean(L, 1);
    return;
  }
  if (oj.raw == "false") {
    lua_pushboolean(L, 0);
    return;
  }
  JsonToLuaParser parser(L, oj.raw, freeze);
  parser.parseRoot();
}

// --- Direct ScriptValue <-> Luau stack marshaling (zero hot-path JSON) ---

void pushScriptValue(lua_State *L, const ScriptValue &val, bool freeze, std::size_t depth = 0) {
  if (depth > kMaxJsonDepth) {
    throw Error("SCRIPT_ERROR", "JSON nesting exceeds 128 levels");
  }
  if (!lua_checkstack(L, 8)) {
    throw Error("SCRIPT_LIMIT", "Luau stack exhausted during value push");
  }
  if (val.isNull()) {
    lua_pushlightuserdata(L, kNullSentinel);
    return;
  }
  if (const auto *b = std::get_if<bool>(&val.data)) {
    lua_pushboolean(L, *b ? 1 : 0);
    return;
  }
  if (const auto *i = std::get_if<std::int64_t>(&val.data)) {
    lua_pushnumber(L, static_cast<double>(*i));
    return;
  }
  if (const auto *d = std::get_if<double>(&val.data)) {
    lua_pushnumber(L, *d == 0.0 ? 0.0 : *d);
    return;
  }
  if (const auto *s = std::get_if<std::string>(&val.data)) {
    lua_pushlstring(L, s->data(), s->size());
    return;
  }
  if (const auto *arr = std::get_if<ScriptArray>(&val.data)) {
    lua_createtable(L, static_cast<int>(arr->size()), 0);
    const int arrIdx = lua_gettop(L);
    setTableKind(L, arrIdx, kTableKindArray);
    for (std::size_t idx = 0; idx < arr->size(); ++idx) {
      pushScriptValue(L, (*arr)[idx], freeze, depth + 1);
      lua_rawseti(L, arrIdx, static_cast<int>(idx + 1));
    }
    if (freeze) {
      lua_setreadonly(L, arrIdx, 1);
    }
    return;
  }
  const auto &obj = std::get<ScriptObject>(val.data);
  lua_createtable(L, 0, static_cast<int>(obj.size()));
  const int objIdx = lua_gettop(L);
  setTableKind(L, objIdx, kTableKindObject);
  for (const auto &[k, v] : obj) {
    lua_pushlstring(L, k.data(), k.size());
    pushScriptValue(L, v, freeze, depth + 1);
    lua_rawset(L, objIdx);
  }
  if (freeze) {
    lua_setreadonly(L, objIdx, 1);
  }
}

void pushScriptValueMap(lua_State *L, const std::map<std::string, ScriptValuePtr> &m, bool freeze) {
  lua_createtable(L, 0, static_cast<int>(m.size()));
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  for (const auto &[k, v] : m) {
    lua_pushlstring(L, k.data(), k.size());
    if (v) {
      pushScriptValue(L, *v, freeze, 0);
    } else {
      lua_pushlightuserdata(L, kNullSentinel);
    }
    lua_rawset(L, idx);
  }
  if (freeze) {
    lua_setreadonly(L, idx, 1);
  }
}

struct ReadValueOpts {
  std::size_t maxBytes = 65536;
  std::size_t maxDepth = kMaxJsonDepth;
  std::size_t encodedBytes = 0;
  bool strictState = false;
  bool allowNilAsNull = false;
  std::string scriptId;
};

void addReadEncodedBytes(ReadValueOpts &opts, std::size_t n) {
  if (n > opts.maxBytes || opts.encodedBytes > opts.maxBytes - n) {
    throw GuestError{Error("SCRIPT_LIMIT", "Script state exceeds byte budget", opts.scriptId)};
  }
  opts.encodedBytes += n;
}

ScriptValue readScriptValueImpl(lua_State *L, int idx, ReadValueOpts &opts, std::size_t depth,
                                std::vector<const void *> &ancestors) {
  const int absIdx = lua_absindex(L, idx);
  const int tp = lua_type(L, absIdx);
  if (tp == LUA_TNIL) {
    if (opts.allowNilAsNull) {
      addReadEncodedBytes(opts, 4);
      return ScriptValue{};
    }
    if (opts.strictState) {
      throw GuestError{Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
    }
    throw Error("validation_error", "Value must be JSON serializable");
  }
  if (tp == LUA_TLIGHTUSERDATA) {
    if (lua_tolightuserdata(L, absIdx) == kNullSentinel) {
      addReadEncodedBytes(opts, 4);
      return ScriptValue{};
    }
    if (opts.strictState) {
      throw GuestError{Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
    }
    throw Error("validation_error", "Value must be JSON serializable");
  }
  if (tp == LUA_TBOOLEAN) {
    const bool b = lua_toboolean(L, absIdx) != 0;
    addReadEncodedBytes(opts, b ? 4U : 5U);
    return ScriptValue{b};
  }
  if (tp == LUA_TNUMBER) {
    const double d = lua_tonumber(L, absIdx);
    if (!std::isfinite(d)) {
      if (opts.strictState) {
        throw GuestError{
            Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
      }
      throw Error("validation_error", "Number must be finite");
    }
    if (d == 0.0) {
      addReadEncodedBytes(opts, 1);
      return ScriptValue{std::int64_t{0}};
    }
    if (std::trunc(d) == d && std::abs(d) <= kMaxSafeInteger) {
      const auto iv = static_cast<std::int64_t>(d);
      addReadEncodedBytes(opts, ScriptValue::encodedInt64JsonSize(iv));
      return ScriptValue{iv};
    }
    addReadEncodedBytes(opts, ScriptValue::encodedDoubleJsonSize(d));
    return ScriptValue{d};
  }
  if (tp == LUA_TSTRING) {
    std::size_t len = 0;
    const char *ptr = lua_tolstring(L, absIdx, &len);
    const std::string_view sv(ptr ? ptr : "", len);
    if (!ScriptValue::isValidUtf8(sv)) {
      if (opts.strictState) {
        throw GuestError{Error("SCRIPT_ERROR", "State strings must be valid UTF-8", opts.scriptId)};
      }
      throw Error("validation_error", "String must be valid UTF-8");
    }
    addReadEncodedBytes(opts, ScriptValue::encodedStringJsonSize(sv));
    return ScriptValue{std::string(sv)};
  }
  if (tp == LUA_TTABLE) {
    if (depth >= opts.maxDepth) {
      throw Error("validation_error", "JSON nesting exceeds 128 levels");
    }
    const void *ptr = lua_topointer(L, absIdx);
    if (std::find(ancestors.begin(), ancestors.end(), ptr) != ancestors.end()) {
      throw GuestError{Error("SCRIPT_ERROR", "Circular structure in JSON value", opts.scriptId)};
    }
    ancestors.push_back(ptr);
    struct PopGuard {
      std::vector<const void *> &stack;
      explicit PopGuard(std::vector<const void *> &s) noexcept : stack(s) {}
      ~PopGuard() { stack.pop_back(); }
      PopGuard(const PopGuard &) = delete;
      PopGuard &operator=(const PopGuard &) = delete;
    } popGuard(ancestors);

    if (!lua_checkstack(L, 8)) {
      throw Error("SCRIPT_LIMIT", "Luau stack exhausted during serialization", opts.scriptId);
    }

    std::size_t intKeyCount = 0;
    std::int64_t maxIntKey = 0;
    std::vector<std::string> stringKeys;

    lua_pushnil(L);
    while (lua_next(L, absIdx) != 0) {
      const int keyType = lua_type(L, -2);
      if (keyType == LUA_TNUMBER) {
        const double k = lua_tonumber(L, -2);
        if (!std::isfinite(k) || std::floor(k) != k || k < 1.0 || k > 2147483647.0) {
          lua_pop(L, 2);
          if (opts.strictState) {
            throw GuestError{Error("SCRIPT_ERROR",
                                   "Table integer keys must be positive 1-based array indices",
                                   opts.scriptId)};
          }
          throw Error("validation_error", "Table integer keys must be positive array indices");
        }
        const auto ik = static_cast<std::int64_t>(k);
        ++intKeyCount;
        if (ik > maxIntKey) {
          maxIntKey = ik;
        }
      } else if (keyType == LUA_TSTRING) {
        std::size_t klen = 0;
        const char *kptr = lua_tolstring(L, -2, &klen);
        stringKeys.emplace_back(kptr ? kptr : "", klen);
      } else {
        lua_pop(L, 2);
        if (opts.strictState) {
          throw GuestError{Error(
              "SCRIPT_ERROR", "State table keys must be strings or array indices", opts.scriptId)};
        }
        throw Error("validation_error", "Table keys must be strings or positive integers");
      }
      lua_pop(L, 1);
    }

    if (intKeyCount > 0 && !stringKeys.empty()) {
      if (opts.strictState) {
        throw GuestError{Error(
            "SCRIPT_ERROR", "State table cannot mix array indices and string keys", opts.scriptId)};
      }
      throw Error("validation_error", "Table cannot mix array indices and string keys");
    }

    const int kindTag = getTableKind(L, absIdx);
    if (intKeyCount > 0) {
      if (kindTag == kTableKindObject) {
        if (opts.strictState) {
          throw GuestError{Error("SCRIPT_ERROR", "Object-tagged table cannot contain integer keys",
                                 opts.scriptId)};
        }
        throw Error("validation_error", "Object-tagged table cannot contain integer keys");
      }
      if (static_cast<std::size_t>(maxIntKey) != intKeyCount) {
        if (opts.strictState) {
          throw GuestError{
              Error("SCRIPT_ERROR", "Sparse array holes are not allowed in state", opts.scriptId)};
        }
        throw Error("validation_error", "Sparse array holes are not allowed");
      }
      addReadEncodedBytes(opts, 2);
      ScriptArray arr;
      arr.reserve(intKeyCount);
      for (int i = 1; i <= static_cast<int>(maxIntKey); ++i) {
        if (i > 1) {
          addReadEncodedBytes(opts, 1);
        }
        lua_rawgeti(L, absIdx, i);
        try {
          arr.push_back(readScriptValueImpl(L, -1, opts, depth + 1, ancestors));
        } catch (...) {
          lua_pop(L, 1);
          throw;
        }
        lua_pop(L, 1);
      }
      return ScriptValue{std::move(arr)};
    }
    if (!stringKeys.empty()) {
      if (kindTag == kTableKindArray) {
        if (opts.strictState) {
          throw GuestError{Error("SCRIPT_ERROR", "Array-tagged table cannot contain string keys",
                                 opts.scriptId)};
        }
        throw Error("validation_error", "Array-tagged table cannot contain string keys");
      }
      std::sort(stringKeys.begin(), stringKeys.end());
      addReadEncodedBytes(opts, 2);
      ScriptObject obj;
      bool first = true;
      for (const auto &key : stringKeys) {
        if (!ScriptValue::isValidUtf8(key)) {
          if (opts.strictState) {
            throw GuestError{
                Error("SCRIPT_ERROR", "State strings must be valid UTF-8", opts.scriptId)};
          }
          throw Error("validation_error", "String must be valid UTF-8");
        }
        addReadEncodedBytes(opts, (first ? 0U : 1U) + ScriptValue::encodedStringJsonSize(key) + 1U);
        first = false;
        lua_pushlstring(L, key.data(), key.size());
        lua_rawget(L, absIdx);
        try {
          obj.emplace_hint(obj.end(), key, readScriptValueImpl(L, -1, opts, depth + 1, ancestors));
        } catch (...) {
          lua_pop(L, 1);
          throw;
        }
        lua_pop(L, 1);
      }
      return ScriptValue{std::move(obj)};
    }
    addReadEncodedBytes(opts, 2);
    if (kindTag == kTableKindArray) {
      return ScriptValue{ScriptArray{}};
    }
    return ScriptValue{ScriptObject{}};
  }
  if (opts.strictState) {
    throw GuestError{Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
  }
  throw Error("validation_error", "Value must be JSON serializable");
}

ScriptValuePtr readStrictStateValue(lua_State *L, int idx, std::size_t maxStateBytes,
                                    const std::string &scriptId) {
  const int absIdx = lua_absindex(L, idx);
  if (lua_istable(L, absIdx)) {
    lua_pushnil(L);
    const bool hasAny = lua_next(L, absIdx) != 0;
    if (hasAny) {
      lua_pop(L, 2);
    } else {
      if (maxStateBytes < 2) {
        throw GuestError{Error("SCRIPT_LIMIT", "Script state exceeds byte budget", scriptId)};
      }
      return getTableKind(L, absIdx) == kTableKindArray ? ScriptValue::emptyArrayPtr()
                                                        : ScriptValue::emptyObjectPtr();
    }
  } else if (lua_type(L, absIdx) == LUA_TLIGHTUSERDATA &&
             lua_tolightuserdata(L, absIdx) == kNullSentinel) {
    if (maxStateBytes < 4) {
      throw GuestError{Error("SCRIPT_LIMIT", "Script state exceeds byte budget", scriptId)};
    }
    return ScriptValue::nullPtr();
  }
  ReadValueOpts opts;
  opts.maxBytes = maxStateBytes;
  opts.maxDepth = kMaxJsonDepth;
  opts.strictState = true;
  opts.scriptId = scriptId;
  std::vector<const void *> ancestors;
  ancestors.reserve(8);
  ScriptValue val = readScriptValueImpl(L, absIdx, opts, 0, ancestors);
  return std::make_shared<const ScriptValue>(std::move(val));
}

ScriptValuePtr readEmitDataValue(lua_State *L, int idx, const std::string &scriptId) {
  ReadValueOpts opts;
  opts.maxBytes = kMaxInputBytes;
  opts.maxDepth = kMaxJsonDepth;
  opts.strictState = false;
  opts.scriptId = scriptId;
  std::vector<const void *> ancestors;
  ancestors.reserve(8);
  ScriptValue val = readScriptValueImpl(L, idx, opts, 0, ancestors);
  if (val.isNull()) {
    return ScriptValue::nullPtr();
  }
  if (val.isEmptyObject()) {
    return ScriptValue::emptyObjectPtr();
  }
  if (val.isEmptyArray()) {
    return ScriptValue::emptyArrayPtr();
  }
  return std::make_shared<const ScriptValue>(std::move(val));
}

// --- Self-contained RFC-8259 JSON serializer (Luau stack -> canonical sorted-key JSON) ---

struct JsonSerializeOpts {
  std::size_t maxBytes = 65536;
  std::size_t maxDepth = kMaxJsonDepth;
  bool strictState = false;
  bool enforceSaveRules = false;
  bool allowNilAsNull = false;
  std::size_t saveKeyCount = 0;
  std::string scriptId;
};

void checkByteBudget(const std::string &out, const JsonSerializeOpts &opts) {
  if (out.size() > opts.maxBytes) {
    if (opts.enforceSaveRules) {
      throw Error("resource_limit", "JSON save data must be an object of at most 16384 bytes");
    }
    throw GuestError{Error("SCRIPT_LIMIT", "Script state exceeds byte budget", opts.scriptId)};
  }
}

void appendJsonStringChecked(std::string &out, std::string_view text,
                             const JsonSerializeOpts &opts) {
  if (!isValidUtf8(text)) {
    if (opts.strictState) {
      throw GuestError{Error("SCRIPT_ERROR", "State strings must be valid UTF-8", opts.scriptId)};
    }
    throw Error("validation_error", "String must be valid UTF-8");
  }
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
    checkByteBudget(out, opts);
  }
  out.push_back('"');
  checkByteBudget(out, opts);
}

void serializeLuaValueImpl(lua_State *L, int idx, std::string &out, JsonSerializeOpts &opts,
                           std::size_t depth, std::vector<const void *> &ancestors) {
  const int absIdx = lua_absindex(L, idx);
  const int tp = lua_type(L, absIdx);
  if (tp == LUA_TNIL) {
    if (opts.allowNilAsNull) {
      out += "null";
    } else if (opts.strictState) {
      throw GuestError{Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
    } else {
      throw Error("validation_error", "Value must be JSON serializable");
    }
  } else if (tp == LUA_TLIGHTUSERDATA) {
    if (lua_tolightuserdata(L, absIdx) == kNullSentinel) {
      out += "null";
    } else if (opts.strictState) {
      throw GuestError{Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
    } else {
      throw Error("validation_error", "Value must be JSON serializable");
    }
  } else if (tp == LUA_TBOOLEAN) {
    out += lua_toboolean(L, absIdx) ? "true" : "false";
  } else if (tp == LUA_TNUMBER) {
    const double d = lua_tonumber(L, absIdx);
    if (!std::isfinite(d)) {
      if (opts.strictState) {
        throw GuestError{
            Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
      }
      throw Error("validation_error", "Number must be finite");
    }
    appendFiniteDouble(out, d);
  } else if (tp == LUA_TSTRING) {
    std::size_t len = 0;
    const char *ptr = lua_tolstring(L, absIdx, &len);
    appendJsonStringChecked(out, std::string_view(ptr ? ptr : "", len), opts);
  } else if (tp == LUA_TTABLE) {
    if (depth >= opts.maxDepth) {
      if (opts.enforceSaveRules) {
        throw Error("resource_limit", "JSON save depth exceeds 16");
      }
      throw Error("validation_error", "JSON nesting exceeds 128 levels");
    }
    const void *ptr = lua_topointer(L, absIdx);
    if (std::find(ancestors.begin(), ancestors.end(), ptr) != ancestors.end()) {
      throw GuestError{Error("SCRIPT_ERROR", "Circular structure in JSON value", opts.scriptId)};
    }
    ancestors.push_back(ptr);
    struct PopGuard {
      std::vector<const void *> &stack;
      explicit PopGuard(std::vector<const void *> &s) noexcept : stack(s) {}
      ~PopGuard() { stack.pop_back(); }
      PopGuard(const PopGuard &) = delete;
      PopGuard &operator=(const PopGuard &) = delete;
    } popGuard(ancestors);

    if (!lua_checkstack(L, 8)) {
      throw Error("SCRIPT_LIMIT", "Luau stack exhausted during serialization", opts.scriptId);
    }

    std::size_t intKeyCount = 0;
    std::int64_t maxIntKey = 0;
    std::vector<std::string> stringKeys;

    lua_pushnil(L);
    while (lua_next(L, absIdx) != 0) {
      const int keyType = lua_type(L, -2);
      if (keyType == LUA_TNUMBER) {
        const double k = lua_tonumber(L, -2);
        if (!std::isfinite(k) || std::floor(k) != k || k < 1.0 || k > 2147483647.0) {
          lua_pop(L, 2);
          if (opts.strictState) {
            throw GuestError{Error("SCRIPT_ERROR",
                                   "Table integer keys must be positive 1-based array indices",
                                   opts.scriptId)};
          }
          throw Error("validation_error", "Table integer keys must be positive array indices");
        }
        const auto ik = static_cast<std::int64_t>(k);
        ++intKeyCount;
        if (ik > maxIntKey) {
          maxIntKey = ik;
        }
      } else if (keyType == LUA_TSTRING) {
        std::size_t klen = 0;
        const char *kptr = lua_tolstring(L, -2, &klen);
        stringKeys.emplace_back(kptr ? kptr : "", klen);
      } else {
        lua_pop(L, 2);
        if (opts.strictState) {
          throw GuestError{Error(
              "SCRIPT_ERROR", "State table keys must be strings or array indices", opts.scriptId)};
        }
        throw Error("validation_error", "Table keys must be strings or positive integers");
      }
      lua_pop(L, 1); // pop value, keep key for lua_next
    }

    if (intKeyCount > 0 && !stringKeys.empty()) {
      if (opts.strictState) {
        throw GuestError{Error(
            "SCRIPT_ERROR", "State table cannot mix array indices and string keys", opts.scriptId)};
      }
      throw Error("validation_error", "Table cannot mix array indices and string keys");
    }

    const int kindTag = getTableKind(L, absIdx);
    if (intKeyCount > 0) {
      if (kindTag == kTableKindObject) {
        if (opts.strictState) {
          throw GuestError{Error("SCRIPT_ERROR", "Object-tagged table cannot contain integer keys",
                                 opts.scriptId)};
        }
        throw Error("validation_error", "Object-tagged table cannot contain integer keys");
      }
      if (static_cast<std::size_t>(maxIntKey) != intKeyCount) {
        if (opts.strictState) {
          throw GuestError{
              Error("SCRIPT_ERROR", "Sparse array holes are not allowed in state", opts.scriptId)};
        }
        throw Error("validation_error", "Sparse array holes are not allowed");
      }
      out.push_back('[');
      for (int i = 1; i <= static_cast<int>(maxIntKey); ++i) {
        if (i > 1) {
          out.push_back(',');
        }
        lua_rawgeti(L, absIdx, i);
        serializeLuaValueImpl(L, -1, out, opts, depth + 1, ancestors);
        lua_pop(L, 1);
      }
      out.push_back(']');
    } else if (!stringKeys.empty()) {
      if (kindTag == kTableKindArray) {
        if (opts.strictState) {
          throw GuestError{Error("SCRIPT_ERROR", "Array-tagged table cannot contain string keys",
                                 opts.scriptId)};
        }
        throw Error("validation_error", "Array-tagged table cannot contain string keys");
      }
      std::sort(stringKeys.begin(), stringKeys.end());
      out.push_back('{');
      bool first = true;
      for (const auto &key : stringKeys) {
        if (opts.enforceSaveRules) {
          if (++opts.saveKeyCount > kMaxSaveDataKeys || key == "__proto__" ||
              key == "constructor" || key == "prototype") {
            throw Error("resource_limit", "JSON save contains forbidden keys or exceeds 256 keys");
          }
        }
        if (!first) {
          out.push_back(',');
        }
        first = false;
        appendJsonStringChecked(out, key, opts);
        out.push_back(':');
        lua_pushlstring(L, key.data(), key.size());
        lua_rawget(L, absIdx);
        serializeLuaValueImpl(L, -1, out, opts, depth + 1, ancestors);
        lua_pop(L, 1);
      }
      out.push_back('}');
    } else {
      if (kindTag == kTableKindArray) {
        out += "[]";
      } else {
        out += "{}";
      }
    }
  } else {
    if (opts.strictState) {
      throw GuestError{Error("SCRIPT_ERROR", "State must contain only JSON values", opts.scriptId)};
    }
    throw Error("validation_error", "Value must be JSON serializable");
  }
  checkByteBudget(out, opts);
}

// --- Budget, Memory & Call Context ---

struct LuauMemoryBudget {
  std::size_t used = 0;
  std::size_t limit = std::numeric_limits<std::size_t>::max();
  bool oomHit = false;
};

void *boundedLuauAlloc(void *ud, void *ptr, std::size_t osize, std::size_t nsize) noexcept {
  auto *budget = static_cast<LuauMemoryBudget *>(ud);
  const std::size_t prev = ptr ? osize : 0;
  if (nsize == 0) {
    if (ptr) {
      budget->used -= prev;
      std::free(ptr);
    }
    return nullptr;
  }
  if (nsize > prev) {
    const std::size_t delta = nsize - prev;
    if (budget->used >= budget->limit || delta > budget->limit - budget->used) {
      budget->oomHit = true;
      return nullptr;
    }
  }
  void *next = std::realloc(ptr, nsize);
  if (!next) {
    budget->oomHit = true;
    return nullptr;
  }
  budget->used = budget->used - prev + nsize;
  return next;
}

struct Budget {
  bool active = false;
  std::uint64_t safepoints = 0;
  std::uint64_t interrupts = 0;
  std::uint64_t maxInterrupts = 1;
  std::uint64_t tickRemainingInterrupts = std::numeric_limits<std::uint64_t>::max();
  std::chrono::steady_clock::time_point watchdogDeadline{};
  bool exceeded = false;
  bool tickExceeded = false;
  bool watchdogExceeded = false;
  bool cancelled = false;
  bool nativeExecutedInCall = false;
};

void luauInterruptCallback(lua_State *L, int gc) {
  if (gc >= 0) {
    // Never raise a Lua error mid-GC cycle; GC notifications are non-throwable.
    return;
  }
  auto *budget = static_cast<Budget *>(lua_callbacks(L)->userdata);
  if (!budget || !budget->active) {
    return;
  }
#if defined(GAME_LUAU_HAS_CODEGEN) && GAME_LUAU_HAS_CODEGEN == 1
  if (!budget->nativeExecutedInCall && lua_incustomexecution(L, 0) != 0) {
    budget->nativeExecutedInCall = true;
  }
#endif
  if (budget->cancelled) {
    luaL_error(L, "CANCELLED: Script cancelled");
  }
  if (budget->watchdogExceeded) {
    luaL_error(L, "SCRIPT_LIMIT: Script outer watchdog timeout exceeded");
  }
  if (budget->tickExceeded) {
    luaL_error(L, "SCRIPT_LIMIT: Total script phase budget exceeded");
  }
  if (budget->exceeded) {
    luaL_error(L, "SCRIPT_LIMIT: Script call budget exceeded");
  }

  ++budget->safepoints;
  if (budget->safepoints < kLuauSafepointsPerInterrupt) {
    return;
  }
  budget->safepoints = 0;

  try {
    checkCancellation();
  } catch (...) {
    budget->cancelled = true;
    luaL_error(L, "CANCELLED: Script cancelled");
  }

  ++budget->interrupts;
  if (budget->interrupts == 1) {
    budget->watchdogDeadline = std::chrono::steady_clock::now() +
                               std::chrono::milliseconds(ScriptHost::kWatchdogTimeoutMs);
  }
  if (budget->interrupts >= budget->maxInterrupts) {
    budget->exceeded = true;
    luaL_error(L, "SCRIPT_LIMIT: Script call budget exceeded");
  }
  if (budget->interrupts >= budget->tickRemainingInterrupts) {
    budget->tickExceeded = true;
    luaL_error(L, "SCRIPT_LIMIT: Total script phase budget exceeded");
  }
  if ((budget->interrupts & 15U) == 0U &&
      std::chrono::steady_clock::now() >= budget->watchdogDeadline) {
    budget->watchdogExceeded = true;
    luaL_error(L, "SCRIPT_LIMIT: Script outer watchdog timeout exceeded");
  }
}

struct CallContext {
  const ScriptWorld *world = nullptr;
  ScriptHotPathStats *hotPathStats = nullptr;
  bool is2D = false;
  bool validateOnly = false;
  bool populateOpaqueState = true;
  std::uint64_t tick = 0;
  std::uint32_t rng = 1;
  std::string scriptId;
  std::string currentHook = "source";
  std::size_t maxCommands = 128;
  std::size_t maxTimers = 32;
  std::vector<ScriptCommandVariant> commands;
  std::vector<std::pair<std::size_t, ScriptValuePtr>> emitDataValues;
  std::vector<std::string> logs;
  std::vector<TimerEntry> timers;
  std::vector<std::string> hooks;
  std::optional<Error> commandError;
  bool commandErrorIsGuest = true;
};

void noteHotPathJsonParse(lua_State *L) noexcept {
  if (auto *cc = static_cast<CallContext *>(lua_getthreaddata(L))) {
    if (cc->hotPathStats) {
      ++cc->hotPathStats->jsonParses;
    }
  }
}

void noteHotPathJsonStringify(lua_State *L) noexcept {
  if (auto *cc = static_cast<CallContext *>(lua_getthreaddata(L))) {
    if (cc->hotPathStats) {
      ++cc->hotPathStats->jsonStringifies;
    }
  }
}

// --- Stack push helpers for marshaling ---

void setFieldString(lua_State *L, int tblIdx, const char *key, std::string_view value) {
  const int absIdx = lua_absindex(L, tblIdx);
  lua_pushlstring(L, value.data(), value.size());
  lua_rawsetfield(L, absIdx, key);
}

void setFieldNumber(lua_State *L, int tblIdx, const char *key, double value) {
  const int absIdx = lua_absindex(L, tblIdx);
  lua_pushnumber(L, value == 0.0 ? 0.0 : value);
  lua_rawsetfield(L, absIdx, key);
}

void setFieldInt64(lua_State *L, int tblIdx, const char *key, std::int64_t value) {
  const int absIdx = lua_absindex(L, tblIdx);
  lua_pushnumber(L, static_cast<double>(value));
  lua_rawsetfield(L, absIdx, key);
}

void setFieldBool(lua_State *L, int tblIdx, const char *key, bool value) {
  const int absIdx = lua_absindex(L, tblIdx);
  lua_pushboolean(L, value ? 1 : 0);
  lua_rawsetfield(L, absIdx, key);
}

void pushVec3(lua_State *L, const std::array<double, 3> &v, bool frozen) {
  lua_createtable(L, 3, 0);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindArray);
  lua_pushnumber(L, v[0]);
  lua_rawseti(L, idx, 1);
  lua_pushnumber(L, v[1]);
  lua_rawseti(L, idx, 2);
  lua_pushnumber(L, v[2]);
  lua_rawseti(L, idx, 3);
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushQuat(lua_State *L, const std::array<double, 4> &v, bool frozen) {
  lua_createtable(L, 4, 0);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindArray);
  lua_pushnumber(L, v[0]);
  lua_rawseti(L, idx, 1);
  lua_pushnumber(L, v[1]);
  lua_rawseti(L, idx, 2);
  lua_pushnumber(L, v[2]);
  lua_rawseti(L, idx, 3);
  lua_pushnumber(L, v[3]);
  lua_rawseti(L, idx, 4);
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushVec2(lua_State *L, const schema::NativeGame2dVector &v, bool frozen) {
  lua_createtable(L, 0, 2);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!v.omittedFields_.test(0)) {
    setFieldNumber(L, idx, "x", v.x);
  }
  if (!v.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "y", v.y);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushOpaqueMap(lua_State *L, const std::map<std::string, schema::OpaqueJson> &m, bool frozen) {
  lua_createtable(L, 0, static_cast<int>(m.size()));
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  for (const auto &[k, v] : m) {
    lua_pushlstring(L, k.data(), k.size());
    pushOpaqueJsonToLua(L, v, frozen);
    lua_rawset(L, idx);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushStringArray(lua_State *L, const std::vector<std::string> &vec, bool frozen) {
  lua_createtable(L, static_cast<int>(vec.size()), 0);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindArray);
  for (std::size_t i = 0; i < vec.size(); ++i) {
    lua_pushlstring(L, vec[i].data(), vec[i].size());
    lua_rawseti(L, idx, static_cast<int>(i + 1));
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

// --- Deep-frozen RuntimeEntity -> Luau table marshaling (world.get) ---

void pushTransform3D(lua_State *L, const schema::NativeGameTransform &t, bool frozen) {
  lua_createtable(L, 0, 3);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!t.omittedFields_.test(0)) {
    pushVec3(L, t.position, frozen);
    lua_rawsetfield(L, idx, "position");
  }
  if (!t.omittedFields_.test(1)) {
    pushQuat(L, t.rotation, frozen);
    lua_rawsetfield(L, idx, "rotation");
  }
  if (!t.omittedFields_.test(2)) {
    pushVec3(L, t.scale, frozen);
    lua_rawsetfield(L, idx, "scale");
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushBehavior(lua_State *L, const schema::NativeGameBehavior &b, bool frozen) {
  lua_createtable(L, 0, 7);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!b.omittedFields_.test(0)) {
    setFieldString(L, idx, "id", b.id);
  }
  if (!b.omittedFields_.test(1)) {
    setFieldString(L, idx, "scriptId", b.scriptId);
  }
  if (!b.omittedFields_.test(2)) {
    pushOpaqueMap(L, b.props, frozen);
    lua_rawsetfield(L, idx, "props");
  }
  if (!b.omittedFields_.test(3)) {
    setFieldInt64(L, idx, "maxCommands", b.maxCommands);
  }
  if (!b.omittedFields_.test(4)) {
    setFieldNumber(L, idx, "maxTickMs", b.maxTickMs);
  }
  if (!b.omittedFields_.test(5)) {
    setFieldInt64(L, idx, "maxStateBytes", b.maxStateBytes);
  }
  if (!b.omittedFields_.test(6)) {
    setFieldInt64(L, idx, "maxTimers", b.maxTimers);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushBehaviors(lua_State *L, const std::vector<schema::NativeGameBehavior> &vec, bool frozen) {
  lua_createtable(L, static_cast<int>(vec.size()), 0);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindArray);
  for (std::size_t i = 0; i < vec.size(); ++i) {
    pushBehavior(L, vec[i], frozen);
    lua_rawseti(L, idx, static_cast<int>(i + 1));
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushGameplay(lua_State *L, const schema::NativeGameGameplay &g, bool frozen) {
  lua_createtable(L, 0, 4);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!g.omittedFields_.test(0)) {
    setFieldNumber(L, idx, "health", g.health);
  }
  if (!g.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "scoreValue", g.scoreValue);
  }
  if (!g.omittedFields_.test(2)) {
    setFieldBool(L, idx, "collectible", g.collectible);
  }
  if (g.lifetimeTicks.has_value()) {
    setFieldInt64(L, idx, "lifetimeTicks", *g.lifetimeTicks);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushPrefabOverride3D(lua_State *L, const schema::NativeGamePrefabOverride &p, bool frozen) {
  lua_createtable(L, 0, 6);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!p.omittedFields_.test(0)) {
    setFieldString(L, idx, "entityId", p.entityId);
  }
  if (p.name.has_value()) {
    setFieldString(L, idx, "name", *p.name);
  }
  if (p.transform.has_value()) {
    pushTransform3D(L, *p.transform, frozen);
    lua_rawsetfield(L, idx, "transform");
  }
  if (p.props.has_value()) {
    pushOpaqueMap(L, *p.props, frozen);
    lua_rawsetfield(L, idx, "props");
  }
  if (p.behaviors.has_value()) {
    pushBehaviors(L, *p.behaviors, frozen);
    lua_rawsetfield(L, idx, "behaviors");
  }
  if (p.assetIds.has_value()) {
    pushStringArray(L, *p.assetIds, frozen);
    lua_rawsetfield(L, idx, "assetIds");
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushBody3D(lua_State *L, const schema::NativeGameBody &b, bool frozen) {
  lua_createtable(L, 0, 3);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!b.omittedFields_.test(0)) {
    setFieldString(L, idx, "type", schema::toJsonString(b.type));
  }
  if (!b.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "mass", b.mass);
  }
  if (!b.omittedFields_.test(2)) {
    pushVec3(L, b.velocity, frozen);
    lua_rawsetfield(L, idx, "velocity");
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushCollider3D(lua_State *L, const schema::NativeGameCollider &c, bool frozen) {
  if (const auto *opt0 = std::get_if<schema::NativeGameColliderOption0>(&c)) {
    lua_createtable(L, 0, 7);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!opt0->omittedFields_.test(0)) {
      setFieldString(L, idx, "shape", schema::toJsonString(opt0->shape));
    }
    if (!opt0->omittedFields_.test(1)) {
      pushVec3(L, opt0->halfExtents, frozen);
      lua_rawsetfield(L, idx, "halfExtents");
    }
    if (!opt0->omittedFields_.test(2)) {
      setFieldNumber(L, idx, "radius", opt0->radius);
    }
    if (!opt0->omittedFields_.test(3)) {
      setFieldNumber(L, idx, "halfHeight", opt0->halfHeight);
    }
    if (!opt0->omittedFields_.test(4)) {
      setFieldBool(L, idx, "sensor", opt0->sensor);
    }
    if (!opt0->omittedFields_.test(5)) {
      setFieldInt64(L, idx, "layer", opt0->layer);
    }
    if (!opt0->omittedFields_.test(6)) {
      setFieldInt64(L, idx, "mask", opt0->mask);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *opt1 = std::get_if<schema::NativeGameColliderOption1>(&c)) {
    lua_createtable(L, 0, 6);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!opt1->omittedFields_.test(0)) {
      setFieldString(L, idx, "shape", opt1->shape);
    }
    if (!opt1->omittedFields_.test(1)) {
      lua_createtable(L, static_cast<int>(opt1->vertices.size()), 0);
      const int vIdx = lua_gettop(L);
      setTableKind(L, vIdx, kTableKindArray);
      for (std::size_t i = 0; i < opt1->vertices.size(); ++i) {
        pushVec3(L, opt1->vertices[i], frozen);
        lua_rawseti(L, vIdx, static_cast<int>(i + 1));
      }
      if (frozen) {
        lua_setreadonly(L, vIdx, 1);
      }
      lua_rawsetfield(L, idx, "vertices");
    }
    if (!opt1->omittedFields_.test(2)) {
      lua_createtable(L, static_cast<int>(opt1->indices.size()), 0);
      const int iIdx = lua_gettop(L);
      setTableKind(L, iIdx, kTableKindArray);
      for (std::size_t i = 0; i < opt1->indices.size(); ++i) {
        lua_pushnumber(L, static_cast<double>(opt1->indices[i]));
        lua_rawseti(L, iIdx, static_cast<int>(i + 1));
      }
      if (frozen) {
        lua_setreadonly(L, iIdx, 1);
      }
      lua_rawsetfield(L, idx, "indices");
    }
    if (!opt1->omittedFields_.test(3)) {
      setFieldBool(L, idx, "sensor", opt1->sensor);
    }
    if (!opt1->omittedFields_.test(4)) {
      setFieldInt64(L, idx, "layer", opt1->layer);
    }
    if (!opt1->omittedFields_.test(5)) {
      setFieldInt64(L, idx, "mask", opt1->mask);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *opt2 = std::get_if<schema::NativeGameColliderOption2>(&c)) {
    lua_createtable(L, 0, 5);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!opt2->omittedFields_.test(schema::NativeGameColliderOption2::kOmitted_shape)) {
      setFieldString(L, idx, "shape", opt2->shape);
    }
    if (!opt2->omittedFields_.test(schema::NativeGameColliderOption2::kOmitted_shapes)) {
      lua_createtable(L, static_cast<int>(opt2->shapes.size()), 0);
      const int sArrIdx = lua_gettop(L);
      setTableKind(L, sArrIdx, kTableKindArray);
      for (std::size_t i = 0; i < opt2->shapes.size(); ++i) {
        const auto &sub = opt2->shapes[i];
        lua_createtable(L, 0, 6);
        const int sIdx = lua_gettop(L);
        setTableKind(L, sIdx, kTableKindObject);
        if (!sub.omittedFields_.test(schema::NativeGameColliderSubShape::kOmitted_shape)) {
          setFieldString(L, sIdx, "shape", schema::toJsonString(sub.shape));
        }
        if (!sub.omittedFields_.test(schema::NativeGameColliderSubShape::kOmitted_position)) {
          pushVec3(L, sub.position, frozen);
          lua_rawsetfield(L, sIdx, "position");
        }
        if (!sub.omittedFields_.test(schema::NativeGameColliderSubShape::kOmitted_rotation)) {
          pushQuat(L, sub.rotation, frozen);
          lua_rawsetfield(L, sIdx, "rotation");
        }
        if (!sub.omittedFields_.test(schema::NativeGameColliderSubShape::kOmitted_halfExtents)) {
          pushVec3(L, sub.halfExtents, frozen);
          lua_rawsetfield(L, sIdx, "halfExtents");
        }
        if (!sub.omittedFields_.test(schema::NativeGameColliderSubShape::kOmitted_radius)) {
          setFieldNumber(L, sIdx, "radius", sub.radius);
        }
        if (!sub.omittedFields_.test(schema::NativeGameColliderSubShape::kOmitted_halfHeight)) {
          setFieldNumber(L, sIdx, "halfHeight", sub.halfHeight);
        }
        if (frozen) {
          lua_setreadonly(L, sIdx, 1);
        }
        lua_rawseti(L, sArrIdx, static_cast<int>(i + 1));
      }
      if (frozen) {
        lua_setreadonly(L, sArrIdx, 1);
      }
      lua_rawsetfield(L, idx, "shapes");
    }
    if (!opt2->omittedFields_.test(schema::NativeGameColliderOption2::kOmitted_sensor)) {
      setFieldBool(L, idx, "sensor", opt2->sensor);
    }
    if (!opt2->omittedFields_.test(schema::NativeGameColliderOption2::kOmitted_layer)) {
      setFieldInt64(L, idx, "layer", opt2->layer);
    }
    if (!opt2->omittedFields_.test(schema::NativeGameColliderOption2::kOmitted_mask)) {
      setFieldInt64(L, idx, "mask", opt2->mask);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *opaque = std::get_if<schema::OpaqueJson>(&c)) {
    pushOpaqueJsonToLua(L, *opaque, frozen);
    return;
  }
  lua_pushnil(L);
}

void pushCharacter3D(lua_State *L, const schema::NativeGameCharacter &ch, bool frozen) {
  lua_createtable(L, 0, 4);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!ch.omittedFields_.test(0)) {
    setFieldNumber(L, idx, "speed", ch.speed);
  }
  if (!ch.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "jumpSpeed", ch.jumpSpeed);
  }
  if (!ch.omittedFields_.test(2)) {
    setFieldNumber(L, idx, "maxSlopeDegrees", ch.maxSlopeDegrees);
  }
  if (!ch.omittedFields_.test(3)) {
    setFieldNumber(L, idx, "stepHeight", ch.stepHeight);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushMaterial3D(lua_State *L, const schema::NativeGameMaterial3D &m, bool frozen) {
  lua_createtable(L, 0, 7);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!m.omittedFields_.test(0)) {
    setFieldString(L, idx, "color", m.color);
  }
  if (!m.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "metalness", m.metalness);
  }
  if (!m.omittedFields_.test(2)) {
    setFieldNumber(L, idx, "roughness", m.roughness);
  }
  if (!m.omittedFields_.test(3)) {
    setFieldNumber(L, idx, "opacity", m.opacity);
  }
  if (m.emissive.has_value()) {
    setFieldString(L, idx, "emissive", *m.emissive);
  }
  if (!m.omittedFields_.test(4)) {
    setFieldString(L, idx, "alphaMode", schema::toJsonString(m.alphaMode));
  }
  if (!m.omittedFields_.test(5)) {
    setFieldNumber(L, idx, "alphaCutoff", m.alphaCutoff);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushVisual3D(lua_State *L, const schema::NativeGameVisual &v, bool frozen) {
  if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&v)) {
    lua_createtable(L, 0, 7);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!prim->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", prim->kind);
    }
    if (!prim->omittedFields_.test(1)) {
      setFieldString(L, idx, "shape", schema::toJsonString(prim->shape));
    }
    if (!prim->omittedFields_.test(2)) {
      pushQuat(L, prim->color, frozen);
      lua_rawsetfield(L, idx, "color");
    }
    if (!prim->omittedFields_.test(3)) {
      pushVec3(L, prim->size, frozen);
      lua_rawsetfield(L, idx, "size");
    }
    if (prim->material.has_value()) {
      pushMaterial3D(L, *prim->material, frozen);
      lua_rawsetfield(L, idx, "material");
    }
    if (prim->castShadow.has_value()) {
      setFieldBool(L, idx, "castShadow", *prim->castShadow);
    }
    if (prim->receiveShadow.has_value()) {
      setFieldBool(L, idx, "receiveShadow", *prim->receiveShadow);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *mod = std::get_if<schema::NativeGameVisualModel>(&v)) {
    lua_createtable(L, 0, 5);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!mod->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", mod->kind);
    }
    if (!mod->omittedFields_.test(1)) {
      setFieldString(L, idx, "assetId", mod->assetId);
    }
    if (mod->cameraRelative.has_value()) {
      setFieldBool(L, idx, "cameraRelative", *mod->cameraRelative);
    }
    if (mod->castShadow.has_value()) {
      setFieldBool(L, idx, "castShadow", *mod->castShadow);
    }
    if (mod->receiveShadow.has_value()) {
      setFieldBool(L, idx, "receiveShadow", *mod->receiveShadow);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  pushOpaqueJsonToLua(L, std::get<schema::OpaqueJson>(v), frozen);
}

void pushCamera3D(lua_State *L, const schema::NativeGameCamera3D &cam, bool frozen) {
  lua_createtable(L, 0, 2);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!cam.omittedFields_.test(0)) {
    lua_createtable(L, 0, 4);
    const int pIdx = lua_gettop(L);
    setTableKind(L, pIdx, kTableKindObject);
    const auto &p = cam.projection;
    if (!p.omittedFields_.test(0)) {
      setFieldString(L, pIdx, "kind", p.kind);
    }
    if (!p.omittedFields_.test(1)) {
      setFieldNumber(L, pIdx, "fov", p.fov);
    }
    if (!p.omittedFields_.test(2)) {
      setFieldNumber(L, pIdx, "near", p.near);
    }
    if (!p.omittedFields_.test(3)) {
      setFieldNumber(L, pIdx, "far", p.far);
    }
    if (frozen) {
      lua_setreadonly(L, pIdx, 1);
    }
    lua_rawsetfield(L, idx, "projection");
  }
  if (!cam.omittedFields_.test(1)) {
    lua_createtable(L, 0, 1);
    const int bIdx = lua_gettop(L);
    setTableKind(L, bIdx, kTableKindObject);
    if (!cam.behavior.omittedFields_.test(0)) {
      setFieldString(L, bIdx, "kind", cam.behavior.kind);
    }
    if (frozen) {
      lua_setreadonly(L, bIdx, 1);
    }
    lua_rawsetfield(L, idx, "behavior");
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushAnimator3D(lua_State *L, const schema::NativeGameAnimator3D &a, bool frozen) {
  lua_createtable(L, 0, 4);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!a.omittedFields_.test(0)) {
    lua_createtable(L, 0, static_cast<int>(a.clips.size()));
    const int cIdx = lua_gettop(L);
    setTableKind(L, cIdx, kTableKindObject);
    for (const auto &[k, v] : a.clips) {
      lua_pushlstring(L, k.data(), k.size());
      lua_pushlstring(L, v.data(), v.size());
      lua_rawset(L, cIdx);
    }
    if (frozen) {
      lua_setreadonly(L, cIdx, 1);
    }
    lua_rawsetfield(L, idx, "clips");
  }
  if (!a.omittedFields_.test(1)) {
    setFieldString(L, idx, "initialClip", a.initialClip);
  }
  if (!a.omittedFields_.test(2)) {
    setFieldNumber(L, idx, "playbackRate", a.playbackRate);
  }
  if (!a.omittedFields_.test(3)) {
    setFieldBool(L, idx, "loop", a.loop);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushLight3D(lua_State *L, const schema::NativeGameLight3D &l, bool frozen) {
  if (const auto *dir = std::get_if<schema::NativeGameLight3DDirectional>(&l)) {
    lua_createtable(L, 0, 6);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!dir->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", dir->kind);
    }
    if (!dir->omittedFields_.test(1)) {
      setFieldString(L, idx, "color", dir->color);
    }
    if (!dir->omittedFields_.test(2)) {
      setFieldNumber(L, idx, "intensity", dir->intensity);
    }
    if (!dir->omittedFields_.test(3)) {
      setFieldBool(L, idx, "castShadow", dir->castShadow);
    }
    if (dir->shadowBias.has_value()) {
      setFieldNumber(L, idx, "shadowBias", *dir->shadowBias);
    }
    if (dir->shadowNormalBias.has_value()) {
      setFieldNumber(L, idx, "shadowNormalBias", *dir->shadowNormalBias);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(&l)) {
    lua_createtable(L, 0, 8);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!pt->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", pt->kind);
    }
    if (!pt->omittedFields_.test(1)) {
      setFieldString(L, idx, "color", pt->color);
    }
    if (!pt->omittedFields_.test(2)) {
      setFieldNumber(L, idx, "intensity", pt->intensity);
    }
    if (!pt->omittedFields_.test(3)) {
      setFieldNumber(L, idx, "range", pt->range);
    }
    if (!pt->omittedFields_.test(4)) {
      setFieldNumber(L, idx, "decay", pt->decay);
    }
    if (pt->castShadow.has_value()) {
      setFieldBool(L, idx, "castShadow", *pt->castShadow);
    }
    if (pt->shadowBias.has_value()) {
      setFieldNumber(L, idx, "shadowBias", *pt->shadowBias);
    }
    if (pt->shadowNormalBias.has_value()) {
      setFieldNumber(L, idx, "shadowNormalBias", *pt->shadowNormalBias);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  pushOpaqueJsonToLua(L, std::get<schema::OpaqueJson>(l), frozen);
}

void pushDecal3D(lua_State *L, const schema::NativeGameDecal3D &d, bool frozen) {
  lua_createtable(L, 0, 5);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!d.omittedFields_.test(0)) {
    setFieldString(L, idx, "assetId", d.assetId);
  }
  if (!d.omittedFields_.test(1)) {
    setFieldString(L, idx, "receiverId", d.receiverId);
  }
  if (!d.omittedFields_.test(2)) {
    lua_createtable(L, 0, 3);
    const int szIdx = lua_gettop(L);
    setTableKind(L, szIdx, kTableKindObject);
    if (!d.size.omittedFields_.test(0)) {
      setFieldNumber(L, szIdx, "x", d.size.x);
    }
    if (!d.size.omittedFields_.test(1)) {
      setFieldNumber(L, szIdx, "y", d.size.y);
    }
    if (!d.size.omittedFields_.test(2)) {
      setFieldNumber(L, szIdx, "z", d.size.z);
    }
    if (frozen) {
      lua_setreadonly(L, szIdx, 1);
    }
    lua_rawsetfield(L, idx, "size");
  }
  if (!d.omittedFields_.test(3)) {
    setFieldNumber(L, idx, "opacity", d.opacity);
  }
  if (!d.omittedFields_.test(4)) {
    setFieldInt64(L, idx, "renderOrder", d.renderOrder);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

template <typename RangeVariant, typename RangeOpt>
void pushParticleRange(lua_State *L, const RangeVariant &rv, bool frozen) {
  if (const auto *d = std::get_if<double>(&rv)) {
    lua_pushnumber(L, *d);
    return;
  }
  if (const auto *r = std::get_if<RangeOpt>(&rv)) {
    lua_createtable(L, 0, 2);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!r->omittedFields_.test(0)) {
      setFieldNumber(L, idx, "min", r->min);
    }
    if (!r->omittedFields_.test(1)) {
      setFieldNumber(L, idx, "max", r->max);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  pushOpaqueJsonToLua(L, std::get<schema::OpaqueJson>(rv), frozen);
}

void pushParticleShape(lua_State *L, const schema::NativeGameParticleEmitterShape &s, bool frozen) {
  if (const auto *pt = std::get_if<schema::NativeGameParticleEmitterShapePoint>(&s)) {
    lua_createtable(L, 0, 1);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!pt->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", pt->kind);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *sp = std::get_if<schema::NativeGameParticleEmitterShapeSphere>(&s)) {
    lua_createtable(L, 0, 3);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!sp->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", sp->kind);
    }
    if (!sp->omittedFields_.test(1)) {
      setFieldNumber(L, idx, "radius", sp->radius);
    }
    if (!sp->omittedFields_.test(2)) {
      setFieldBool(L, idx, "fromSurface", sp->fromSurface);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *cone = std::get_if<schema::NativeGameParticleEmitterShapeCone>(&s)) {
    lua_createtable(L, 0, 3);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!cone->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", cone->kind);
    }
    if (!cone->omittedFields_.test(1)) {
      setFieldNumber(L, idx, "angle", cone->angle);
    }
    if (!cone->omittedFields_.test(2)) {
      setFieldNumber(L, idx, "radius", cone->radius);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *box = std::get_if<schema::NativeGameParticleEmitterShapeBox>(&s)) {
    lua_createtable(L, 0, 2);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!box->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", box->kind);
    }
    if (!box->omittedFields_.test(1)) {
      lua_createtable(L, 0, 3);
      const int szIdx = lua_gettop(L);
      setTableKind(L, szIdx, kTableKindObject);
      if (!box->size.omittedFields_.test(0)) {
        setFieldNumber(L, szIdx, "x", box->size.x);
      }
      if (!box->size.omittedFields_.test(1)) {
        setFieldNumber(L, szIdx, "y", box->size.y);
      }
      if (!box->size.omittedFields_.test(2)) {
        setFieldNumber(L, szIdx, "z", box->size.z);
      }
      if (frozen) {
        lua_setreadonly(L, szIdx, 1);
      }
      lua_rawsetfield(L, idx, "size");
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  pushOpaqueJsonToLua(L, std::get<schema::OpaqueJson>(s), frozen);
}

void pushParticleRender(lua_State *L, const schema::NativeGameParticleRender &r, bool frozen) {
  if (const auto *bb = std::get_if<schema::NativeGameParticleRenderBillboard>(&r)) {
    lua_createtable(L, 0, 1);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!bb->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", bb->kind);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *st = std::get_if<schema::NativeGameParticleRenderStretched>(&r)) {
    lua_createtable(L, 0, 3);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!st->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", st->kind);
    }
    if (!st->omittedFields_.test(1)) {
      setFieldNumber(L, idx, "length", st->length);
    }
    if (!st->omittedFields_.test(2)) {
      setFieldNumber(L, idx, "speedScale", st->speedScale);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  if (const auto *ms = std::get_if<schema::NativeGameParticleRenderMesh>(&r)) {
    lua_createtable(L, 0, 3);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!ms->omittedFields_.test(0)) {
      setFieldString(L, idx, "kind", ms->kind);
    }
    if (!ms->omittedFields_.test(1)) {
      setFieldString(L, idx, "shape", ms->shape);
    }
    if (!ms->omittedFields_.test(2)) {
      setFieldString(L, idx, "align", ms->align);
    }
    if (frozen) {
      lua_setreadonly(L, idx, 1);
    }
    return;
  }
  pushOpaqueJsonToLua(L, std::get<schema::OpaqueJson>(r), frozen);
}

void pushParticles3D(lua_State *L, const schema::NativeGameParticles &p, bool frozen) {
  lua_createtable(L, 0, 1);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!p.omittedFields_.test(0)) {
    lua_createtable(L, static_cast<int>(p.emitters.size()), 0);
    const int emIdx = lua_gettop(L);
    setTableKind(L, emIdx, kTableKindArray);
    for (std::size_t i = 0; i < p.emitters.size(); ++i) {
      const auto &e = p.emitters[i];
      lua_createtable(L, 0, 24);
      const int eoIdx = lua_gettop(L);
      setTableKind(L, eoIdx, kTableKindObject);
      if (!e.omittedFields_.test(0)) {
        setFieldString(L, eoIdx, "id", e.id);
      }
      if (!e.omittedFields_.test(1)) {
        setFieldBool(L, eoIdx, "playOnStart", e.playOnStart);
      }
      if (!e.omittedFields_.test(2)) {
        setFieldNumber(L, eoIdx, "duration", e.duration);
      }
      if (!e.omittedFields_.test(3)) {
        setFieldBool(L, eoIdx, "loop", e.loop);
      }
      if (!e.omittedFields_.test(4)) {
        setFieldNumber(L, eoIdx, "rate", e.rate);
      }
      if (!e.omittedFields_.test(5)) {
        lua_createtable(L, static_cast<int>(e.bursts.size()), 0);
        const int bArrIdx = lua_gettop(L);
        setTableKind(L, bArrIdx, kTableKindArray);
        for (std::size_t bi = 0; bi < e.bursts.size(); ++bi) {
          const auto &b = e.bursts[bi];
          lua_createtable(L, 0, 4);
          const int boIdx = lua_gettop(L);
          setTableKind(L, boIdx, kTableKindObject);
          if (!b.omittedFields_.test(0)) {
            setFieldNumber(L, boIdx, "time", b.time);
          }
          if (!b.omittedFields_.test(1)) {
            setFieldInt64(L, boIdx, "count", b.count);
          }
          if (!b.omittedFields_.test(2)) {
            setFieldInt64(L, boIdx, "cycles", b.cycles);
          }
          if (!b.omittedFields_.test(3)) {
            setFieldNumber(L, boIdx, "interval", b.interval);
          }
          if (frozen) {
            lua_setreadonly(L, boIdx, 1);
          }
          lua_rawseti(L, bArrIdx, static_cast<int>(bi + 1));
        }
        if (frozen) {
          lua_setreadonly(L, bArrIdx, 1);
        }
        lua_rawsetfield(L, eoIdx, "bursts");
      }
      if (!e.omittedFields_.test(6)) {
        setFieldInt64(L, eoIdx, "maxParticles", e.maxParticles);
      }
      if (!e.omittedFields_.test(7)) {
        pushParticleShape(L, e.shape, frozen);
        lua_rawsetfield(L, eoIdx, "shape");
      }
      if (!e.omittedFields_.test(8)) {
        setFieldString(L, eoIdx, "space", schema::toJsonString(e.space));
      }
      if (!e.omittedFields_.test(9)) {
        pushParticleRange<schema::NativeGameParticleEmitterLifetime,
                          schema::NativeGameParticleEmitterLifetimeOption1>(L, e.lifetime, frozen);
        lua_rawsetfield(L, eoIdx, "lifetime");
      }
      if (!e.omittedFields_.test(10)) {
        pushParticleRange<schema::NativeGameParticleEmitterSpeed,
                          schema::NativeGameParticleEmitterSpeedOption1>(L, e.speed, frozen);
        lua_rawsetfield(L, eoIdx, "speed");
      }
      if (!e.omittedFields_.test(11)) {
        pushParticleRange<schema::NativeGameParticleEmitterSize,
                          schema::NativeGameParticleEmitterSizeOption1>(L, e.size, frozen);
        lua_rawsetfield(L, eoIdx, "size");
      }
      if (!e.omittedFields_.test(12)) {
        pushParticleRange<schema::NativeGameParticleEmitterRotation,
                          schema::NativeGameParticleEmitterRotationOption1>(L, e.rotation, frozen);
        lua_rawsetfield(L, eoIdx, "rotation");
      }
      if (!e.omittedFields_.test(13)) {
        pushParticleRange<schema::NativeGameParticleEmitterRotation,
                          schema::NativeGameParticleEmitterRotationOption1>(L, e.angularVelocity,
                                                                            frozen);
        lua_rawsetfield(L, eoIdx, "angularVelocity");
      }
      if (!e.omittedFields_.test(14)) {
        setFieldString(L, eoIdx, "color", e.color);
      }
      if (!e.omittedFields_.test(15)) {
        setFieldNumber(L, eoIdx, "opacity", e.opacity);
      }
      if (e.sizeOverLifetime.has_value()) {
        lua_createtable(L, static_cast<int>(e.sizeOverLifetime->size()), 0);
        const int arrIdx = lua_gettop(L);
        setTableKind(L, arrIdx, kTableKindArray);
        for (std::size_t k = 0; k < e.sizeOverLifetime->size(); ++k) {
          const auto &item = (*e.sizeOverLifetime)[k];
          lua_createtable(L, 0, 2);
          const int ioIdx = lua_gettop(L);
          setTableKind(L, ioIdx, kTableKindObject);
          if (!item.omittedFields_.test(0)) {
            setFieldNumber(L, ioIdx, "t", item.t);
          }
          if (!item.omittedFields_.test(1)) {
            setFieldNumber(L, ioIdx, "value", item.value);
          }
          if (frozen) {
            lua_setreadonly(L, ioIdx, 1);
          }
          lua_rawseti(L, arrIdx, static_cast<int>(k + 1));
        }
        if (frozen) {
          lua_setreadonly(L, arrIdx, 1);
        }
        lua_rawsetfield(L, eoIdx, "sizeOverLifetime");
      }
      if (e.opacityOverLifetime.has_value()) {
        lua_createtable(L, static_cast<int>(e.opacityOverLifetime->size()), 0);
        const int arrIdx = lua_gettop(L);
        setTableKind(L, arrIdx, kTableKindArray);
        for (std::size_t k = 0; k < e.opacityOverLifetime->size(); ++k) {
          const auto &item = (*e.opacityOverLifetime)[k];
          lua_createtable(L, 0, 2);
          const int ioIdx = lua_gettop(L);
          setTableKind(L, ioIdx, kTableKindObject);
          if (!item.omittedFields_.test(0)) {
            setFieldNumber(L, ioIdx, "t", item.t);
          }
          if (!item.omittedFields_.test(1)) {
            setFieldNumber(L, ioIdx, "value", item.value);
          }
          if (frozen) {
            lua_setreadonly(L, ioIdx, 1);
          }
          lua_rawseti(L, arrIdx, static_cast<int>(k + 1));
        }
        if (frozen) {
          lua_setreadonly(L, arrIdx, 1);
        }
        lua_rawsetfield(L, eoIdx, "opacityOverLifetime");
      }
      if (e.colorOverLifetime.has_value()) {
        lua_createtable(L, static_cast<int>(e.colorOverLifetime->size()), 0);
        const int arrIdx = lua_gettop(L);
        setTableKind(L, arrIdx, kTableKindArray);
        for (std::size_t k = 0; k < e.colorOverLifetime->size(); ++k) {
          const auto &item = (*e.colorOverLifetime)[k];
          lua_createtable(L, 0, 2);
          const int ioIdx = lua_gettop(L);
          setTableKind(L, ioIdx, kTableKindObject);
          if (!item.omittedFields_.test(0)) {
            setFieldNumber(L, ioIdx, "t", item.t);
          }
          if (!item.omittedFields_.test(1)) {
            setFieldString(L, ioIdx, "color", item.color);
          }
          if (frozen) {
            lua_setreadonly(L, ioIdx, 1);
          }
          lua_rawseti(L, arrIdx, static_cast<int>(k + 1));
        }
        if (frozen) {
          lua_setreadonly(L, arrIdx, 1);
        }
        lua_rawsetfield(L, eoIdx, "colorOverLifetime");
      }
      if (!e.omittedFields_.test(16)) {
        lua_createtable(L, 0, 3);
        const int gIdx = lua_gettop(L);
        setTableKind(L, gIdx, kTableKindObject);
        if (!e.gravity.omittedFields_.test(0)) {
          setFieldNumber(L, gIdx, "x", e.gravity.x);
        }
        if (!e.gravity.omittedFields_.test(1)) {
          setFieldNumber(L, gIdx, "y", e.gravity.y);
        }
        if (!e.gravity.omittedFields_.test(2)) {
          setFieldNumber(L, gIdx, "z", e.gravity.z);
        }
        if (frozen) {
          lua_setreadonly(L, gIdx, 1);
        }
        lua_rawsetfield(L, eoIdx, "gravity");
      }
      if (!e.omittedFields_.test(17)) {
        setFieldNumber(L, eoIdx, "drag", e.drag);
      }
      if (e.blend.has_value()) {
        setFieldString(L, eoIdx, "blend", schema::toJsonString(*e.blend));
      }
      if (e.unlit.has_value()) {
        setFieldBool(L, eoIdx, "unlit", *e.unlit);
      }
      if (e.render.has_value()) {
        pushParticleRender(L, *e.render, frozen);
        lua_rawsetfield(L, eoIdx, "render");
      }
      if (e.softness.has_value()) {
        setFieldNumber(L, eoIdx, "softness", *e.softness);
      }
      if (frozen) {
        lua_setreadonly(L, eoIdx, 1);
      }
      lua_rawseti(L, emIdx, static_cast<int>(i + 1));
    }
    if (frozen) {
      lua_setreadonly(L, emIdx, 1);
    }
    lua_rawsetfield(L, idx, "emitters");
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushTransform2D(lua_State *L, const schema::NativeGame2dTransform &t, bool frozen) {
  lua_createtable(L, 0, 5);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!t.omittedFields_.test(0)) {
    setFieldNumber(L, idx, "x", t.x);
  }
  if (!t.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "y", t.y);
  }
  if (!t.omittedFields_.test(2)) {
    setFieldNumber(L, idx, "rotation", t.rotation);
  }
  if (!t.omittedFields_.test(3)) {
    setFieldNumber(L, idx, "scaleX", t.scaleX);
  }
  if (!t.omittedFields_.test(4)) {
    setFieldNumber(L, idx, "scaleY", t.scaleY);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushVel2D(lua_State *L, const schema::NativeGame2dEntityBody2dVelocity &v, bool frozen) {
  lua_createtable(L, 0, 2);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!v.omittedFields_.test(0)) {
    setFieldNumber(L, idx, "x", v.x);
  }
  if (!v.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "y", v.y);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushSpriteFrame2D(lua_State *L, const schema::NativeGame2dEntitySpriteFrame &f, bool frozen) {
  lua_createtable(L, 0, 4);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!f.omittedFields_.test(0)) {
    setFieldInt64(L, idx, "x", f.x);
  }
  if (!f.omittedFields_.test(1)) {
    setFieldInt64(L, idx, "y", f.y);
  }
  if (!f.omittedFields_.test(2)) {
    setFieldInt64(L, idx, "width", f.width);
  }
  if (!f.omittedFields_.test(3)) {
    setFieldInt64(L, idx, "height", f.height);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushPrefabOverride2D(lua_State *L, const schema::NativeGame2dPrefabOverride &p, bool frozen) {
  lua_createtable(L, 0, 6);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!p.omittedFields_.test(0)) {
    setFieldString(L, idx, "entityId", p.entityId);
  }
  if (p.name.has_value()) {
    setFieldString(L, idx, "name", *p.name);
  }
  if (p.transform.has_value()) {
    pushTransform2D(L, *p.transform, frozen);
    lua_rawsetfield(L, idx, "transform");
  }
  if (p.props.has_value()) {
    pushOpaqueMap(L, *p.props, frozen);
    lua_rawsetfield(L, idx, "props");
  }
  if (p.behaviors.has_value()) {
    pushBehaviors(L, *p.behaviors, frozen);
    lua_rawsetfield(L, idx, "behaviors");
  }
  if (p.assetIds.has_value()) {
    pushStringArray(L, *p.assetIds, frozen);
    lua_rawsetfield(L, idx, "assetIds");
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushBody2D(lua_State *L, const schema::NativeGame2dEntityBody2d &b, bool frozen) {
  lua_createtable(L, 0, 3);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!b.omittedFields_.test(0)) {
    setFieldString(L, idx, "type", schema::toJsonString(b.type));
  }
  if (!b.omittedFields_.test(1)) {
    pushVel2D(L, b.velocity, frozen);
    lua_rawsetfield(L, idx, "velocity");
  }
  if (b.gravityScale.has_value()) {
    setFieldNumber(L, idx, "gravityScale", *b.gravityScale);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushCollider2D(lua_State *L, const schema::NativeGame2dEntityCollider2d &c, bool frozen) {
  lua_createtable(L, 0, 6);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!c.omittedFields_.test(0)) {
    setFieldNumber(L, idx, "width", c.width);
  }
  if (!c.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "height", c.height);
  }
  if (!c.omittedFields_.test(2)) {
    setFieldBool(L, idx, "sensor", c.sensor);
  }
  if (!c.omittedFields_.test(3)) {
    setFieldInt64(L, idx, "category", c.category);
  }
  if (!c.omittedFields_.test(4)) {
    setFieldInt64(L, idx, "mask", c.mask);
  }
  if (c.oneWay.has_value()) {
    setFieldBool(L, idx, "oneWay", *c.oneWay);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushSprite2D(lua_State *L, const schema::NativeGame2dEntitySprite &s, bool frozen) {
  lua_createtable(L, 0, 11);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!s.omittedFields_.test(0)) {
    setFieldString(L, idx, "assetId", s.assetId);
  }
  if (!s.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "width", s.width);
  }
  if (!s.omittedFields_.test(2)) {
    setFieldNumber(L, idx, "height", s.height);
  }
  if (!s.omittedFields_.test(3)) {
    setFieldInt64(L, idx, "layer", s.layer);
  }
  if (s.frame.has_value()) {
    pushSpriteFrame2D(L, *s.frame, frozen);
    lua_rawsetfield(L, idx, "frame");
  }
  if (s.tint.has_value()) {
    setFieldString(L, idx, "tint", *s.tint);
  }
  if (s.opacity.has_value()) {
    setFieldNumber(L, idx, "opacity", *s.opacity);
  }
  if (s.blend.has_value()) {
    setFieldString(L, idx, "blend", schema::toJsonString(*s.blend));
  }
  if (s.unlit.has_value()) {
    setFieldBool(L, idx, "unlit", *s.unlit);
  }
  if (s.flipX.has_value()) {
    setFieldBool(L, idx, "flipX", *s.flipX);
  }
  if (s.faceMotion.has_value()) {
    setFieldString(L, idx, "faceMotion", schema::toJsonString(*s.faceMotion));
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushAnimator2D(lua_State *L, const schema::NativeGame2dEntityAnimator &a, bool frozen) {
  lua_createtable(L, 0, 4);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!a.omittedFields_.test(0)) {
    lua_createtable(L, static_cast<int>(a.frames.size()), 0);
    const int fIdx = lua_gettop(L);
    setTableKind(L, fIdx, kTableKindArray);
    for (std::size_t i = 0; i < a.frames.size(); ++i) {
      pushSpriteFrame2D(L, a.frames[i], frozen);
      lua_rawseti(L, fIdx, static_cast<int>(i + 1));
    }
    if (frozen) {
      lua_setreadonly(L, fIdx, 1);
    }
    lua_rawsetfield(L, idx, "frames");
  }
  if (!a.omittedFields_.test(1)) {
    setFieldInt64(L, idx, "ticksPerFrame", a.ticksPerFrame);
  }
  if (!a.omittedFields_.test(2)) {
    setFieldBool(L, idx, "loop", a.loop);
  }
  if (a.clips.has_value()) {
    lua_createtable(L, 0, static_cast<int>(a.clips->size()));
    const int clipsIdx = lua_gettop(L);
    setTableKind(L, clipsIdx, kTableKindObject);
    for (const auto &[k, cv] : *a.clips) {
      lua_pushlstring(L, k.data(), k.size());
      lua_createtable(L, 0, 3);
      const int coIdx = lua_gettop(L);
      setTableKind(L, coIdx, kTableKindObject);
      if (!cv.omittedFields_.test(0)) {
        lua_createtable(L, static_cast<int>(cv.frames.size()), 0);
        const int cfIdx = lua_gettop(L);
        setTableKind(L, cfIdx, kTableKindArray);
        for (std::size_t i = 0; i < cv.frames.size(); ++i) {
          pushSpriteFrame2D(L, cv.frames[i], frozen);
          lua_rawseti(L, cfIdx, static_cast<int>(i + 1));
        }
        if (frozen) {
          lua_setreadonly(L, cfIdx, 1);
        }
        lua_rawsetfield(L, coIdx, "frames");
      }
      if (!cv.omittedFields_.test(1)) {
        setFieldInt64(L, coIdx, "ticksPerFrame", cv.ticksPerFrame);
      }
      if (!cv.omittedFields_.test(2)) {
        setFieldBool(L, coIdx, "loop", cv.loop);
      }
      if (frozen) {
        lua_setreadonly(L, coIdx, 1);
      }
      lua_rawset(L, clipsIdx);
    }
    if (frozen) {
      lua_setreadonly(L, clipsIdx, 1);
    }
    lua_rawsetfield(L, idx, "clips");
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushTilemap2D(lua_State *L, const schema::NativeGame2dEntityTilemap &tm, bool frozen) {
  lua_createtable(L, 0, 6);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!tm.omittedFields_.test(0)) {
    setFieldString(L, idx, "assetId", tm.assetId);
  }
  if (!tm.omittedFields_.test(1)) {
    lua_createtable(L, static_cast<int>(tm.tiles.size()), 0);
    const int tilesIdx = lua_gettop(L);
    setTableKind(L, tilesIdx, kTableKindArray);
    for (std::size_t i = 0; i < tm.tiles.size(); ++i) {
      const auto &t = tm.tiles[i];
      lua_createtable(L, 0, 7);
      const int toIdx = lua_gettop(L);
      setTableKind(L, toIdx, kTableKindObject);
      if (!t.omittedFields_.test(0)) {
        setFieldNumber(L, toIdx, "x", t.x);
      }
      if (!t.omittedFields_.test(1)) {
        setFieldNumber(L, toIdx, "y", t.y);
      }
      if (!t.omittedFields_.test(2)) {
        setFieldNumber(L, toIdx, "width", t.width);
      }
      if (!t.omittedFields_.test(3)) {
        setFieldNumber(L, toIdx, "height", t.height);
      }
      if (t.frame.has_value()) {
        pushSpriteFrame2D(L, *t.frame, frozen);
        lua_rawsetfield(L, toIdx, "frame");
      }
      if (t.solid.has_value()) {
        setFieldBool(L, toIdx, "solid", *t.solid);
      }
      if (t.oneWay.has_value()) {
        setFieldBool(L, toIdx, "oneWay", *t.oneWay);
      }
      if (frozen) {
        lua_setreadonly(L, toIdx, 1);
      }
      lua_rawseti(L, tilesIdx, static_cast<int>(i + 1));
    }
    if (frozen) {
      lua_setreadonly(L, tilesIdx, 1);
    }
    lua_rawsetfield(L, idx, "tiles");
  }
  if (!tm.omittedFields_.test(2)) {
    setFieldInt64(L, idx, "layer", tm.layer);
  }
  if (tm.solid.has_value()) {
    setFieldBool(L, idx, "solid", *tm.solid);
  }
  if (tm.category.has_value()) {
    setFieldInt64(L, idx, "category", *tm.category);
  }
  if (tm.mask.has_value()) {
    setFieldInt64(L, idx, "mask", *tm.mask);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushCamera2D(lua_State *L, const schema::NativeGame2dEntityCamera2d &c, bool frozen) {
  lua_createtable(L, 0, 3);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!c.omittedFields_.test(0)) {
    setFieldNumber(L, idx, "zoom", c.zoom);
  }
  if (!c.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "width", c.width);
  }
  if (!c.omittedFields_.test(2)) {
    setFieldNumber(L, idx, "height", c.height);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushLight2D(lua_State *L, const schema::NativeGame2dEntityLight2d &l, bool frozen) {
  lua_createtable(L, 0, 5);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!l.omittedFields_.test(0)) {
    setFieldString(L, idx, "color", l.color);
  }
  if (!l.omittedFields_.test(1)) {
    setFieldNumber(L, idx, "intensity", l.intensity);
  }
  if (!l.omittedFields_.test(2)) {
    setFieldNumber(L, idx, "radius", l.radius);
  }
  if (!l.omittedFields_.test(3)) {
    setFieldNumber(L, idx, "falloff", l.falloff);
  }
  if (l.offset.has_value()) {
    pushVel2D(L, *l.offset, frozen);
    lua_rawsetfield(L, idx, "offset");
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushTouching2D(lua_State *L, const schema::NativeFrameEntity2DTouching &t, bool frozen) {
  lua_createtable(L, 0, 4);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!t.omittedFields_.test(0)) {
    setFieldBool(L, idx, "up", t.up);
  }
  if (!t.omittedFields_.test(1)) {
    setFieldBool(L, idx, "down", t.down);
  }
  if (!t.omittedFields_.test(2)) {
    setFieldBool(L, idx, "left", t.left);
  }
  if (!t.omittedFields_.test(3)) {
    setFieldBool(L, idx, "right", t.right);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
}

void pushVisualOverride2D(lua_State *L, const schema::NativeGame2dVisualOverride &v, bool frozen) {
  lua_createtable(L, 0, 7);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (v.frame.has_value()) {
    pushSpriteFrame2D(L, *v.frame, frozen);
    lua_rawsetfield(L, idx, "frame");
  }
  if (v.tint.has_value()) {
    setFieldString(L, idx, "tint", *v.tint);
  }
  if (v.opacity.has_value()) {
    setFieldNumber(L, idx, "opacity", *v.opacity);
  }
  if (v.flipX.has_value()) {
    setFieldBool(L, idx, "flipX", *v.flipX);
  }
  if (v.rotation.has_value()) {
    setFieldNumber(L, idx, "rotation", *v.rotation);
  }
  if (v.scaleX.has_value()) {
    setFieldNumber(L, idx, "scaleX", *v.scaleX);
  }
  if (v.scaleY.has_value()) {
    setFieldNumber(L, idx, "scaleY", *v.scaleY);
  }
  if (frozen) {
    lua_setreadonly(L, idx, 1);
  }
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
      } else if (const auto *compound =
                     std::get_if<schema::NativeGameColliderOption2>(&*a.collider)) {
        bytes += 64 + compound->shapes.size() * 192;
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

void pushRuntimeEntityFrozen(lua_State *L, const RuntimeEntity &entity) {
  constexpr bool frozen = true;
  if (const auto *e3d = std::get_if<RuntimeEntity3D>(&entity)) {
    const auto &a = e3d->authored;
    lua_createtable(L, 0, 24);
    const int idx = lua_gettop(L);
    setTableKind(L, idx, kTableKindObject);
    if (!a.omittedFields_.test(0)) {
      setFieldString(L, idx, "id", a.id);
    }
    if (!a.omittedFields_.test(1)) {
      setFieldString(L, idx, "name", a.name);
    }
    if (a.parentId.has_value()) {
      setFieldString(L, idx, "parentId", *a.parentId);
    }
    if (a.prefabId.has_value()) {
      setFieldString(L, idx, "prefabId", *a.prefabId);
    }
    if (!a.omittedFields_.test(2)) {
      lua_createtable(L, static_cast<int>(a.prefabOverrides.size()), 0);
      const int poIdx = lua_gettop(L);
      setTableKind(L, poIdx, kTableKindArray);
      for (std::size_t i = 0; i < a.prefabOverrides.size(); ++i) {
        pushPrefabOverride3D(L, a.prefabOverrides[i], frozen);
        lua_rawseti(L, poIdx, static_cast<int>(i + 1));
      }
      lua_setreadonly(L, poIdx, 1);
      lua_rawsetfield(L, idx, "prefabOverrides");
    }
    if (a.body.has_value()) {
      pushBody3D(L, *a.body, frozen);
      lua_rawsetfield(L, idx, "body");
    }
    if (a.collider.has_value()) {
      pushCollider3D(L, *a.collider, frozen);
      lua_rawsetfield(L, idx, "collider");
    }
    if (a.character.has_value()) {
      pushCharacter3D(L, *a.character, frozen);
      lua_rawsetfield(L, idx, "character");
    }
    if (a.gameplay.has_value()) {
      pushGameplay(L, *a.gameplay, frozen);
      lua_rawsetfield(L, idx, "gameplay");
    }
    if (a.visual.has_value()) {
      pushVisual3D(L, *a.visual, frozen);
      lua_rawsetfield(L, idx, "visual");
    }
    if (a.camera3d.has_value()) {
      pushCamera3D(L, *a.camera3d, frozen);
      lua_rawsetfield(L, idx, "camera3d");
    }
    if (a.animator3d.has_value()) {
      pushAnimator3D(L, *a.animator3d, frozen);
      lua_rawsetfield(L, idx, "animator3d");
    }
    if (a.light3d.has_value()) {
      pushLight3D(L, *a.light3d, frozen);
      lua_rawsetfield(L, idx, "light3d");
    }
    if (a.decal3d.has_value()) {
      pushDecal3D(L, *a.decal3d, frozen);
      lua_rawsetfield(L, idx, "decal3d");
    }
    if (a.particles.has_value()) {
      pushParticles3D(L, *a.particles, frozen);
      lua_rawsetfield(L, idx, "particles");
    }
    if (!a.omittedFields_.test(3)) {
      pushTransform3D(L, a.transform, frozen);
      lua_rawsetfield(L, idx, "transform");
    }
    if (!a.omittedFields_.test(4)) {
      pushOpaqueMap(L, a.props, frozen);
      lua_rawsetfield(L, idx, "props");
    }
    if (!a.omittedFields_.test(5)) {
      pushStringArray(L, a.assetIds, frozen);
      lua_rawsetfield(L, idx, "assetIds");
    }
    if (!a.omittedFields_.test(6)) {
      pushBehaviors(L, a.behaviors, frozen);
      lua_rawsetfield(L, idx, "behaviors");
    }
    if (e3d->spawnTick != 0) {
      setFieldInt64(L, idx, "spawnTick", static_cast<std::int64_t>(e3d->spawnTick));
    }
    if (e3d->runtimeAge != 0) {
      setFieldInt64(L, idx, "runtimeAge", static_cast<std::int64_t>(e3d->runtimeAge));
    }
    if (e3d->velocity.has_value()) {
      pushVec3(L, *e3d->velocity, frozen);
      lua_rawsetfield(L, idx, "velocity");
    }
    if (e3d->angularVelocity.has_value()) {
      pushVec3(L, *e3d->angularVelocity, frozen);
      lua_rawsetfield(L, idx, "angularVelocity");
    }
    if (e3d->grounded.has_value()) {
      setFieldBool(L, idx, "grounded", *e3d->grounded);
    }
    if (e3d->ownerPlayerId != kNoPlayerId) {
      setFieldInt64(L, idx, "ownerPlayerId", static_cast<std::int64_t>(e3d->ownerPlayerId));
    }
    if (e3d->visualOverride.has_value()) {
      lua_createtable(L, 0, 1);
      const int voIdx = lua_gettop(L);
      setTableKind(L, voIdx, kTableKindObject);
      if (!e3d->visualOverride->omittedFields_.test(0)) {
        pushQuat(L, e3d->visualOverride->rotation, frozen);
        lua_rawsetfield(L, voIdx, "rotation");
      }
      lua_setreadonly(L, voIdx, 1);
      lua_rawsetfield(L, idx, "visualOverride");
    }
    lua_setreadonly(L, idx, 1);
    return;
  }

  const auto &e2d = std::get<RuntimeEntity2D>(entity);
  const auto &a = e2d.authored;
  lua_createtable(L, 0, 24);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  if (!a.omittedFields_.test(0)) {
    setFieldString(L, idx, "id", a.id);
  }
  if (!a.omittedFields_.test(1)) {
    setFieldString(L, idx, "name", a.name);
  }
  if (a.parentId.has_value()) {
    setFieldString(L, idx, "parentId", *a.parentId);
  }
  if (a.prefabId.has_value()) {
    setFieldString(L, idx, "prefabId", *a.prefabId);
  }
  if (!a.omittedFields_.test(2)) {
    lua_createtable(L, static_cast<int>(a.prefabOverrides.size()), 0);
    const int poIdx = lua_gettop(L);
    setTableKind(L, poIdx, kTableKindArray);
    for (std::size_t i = 0; i < a.prefabOverrides.size(); ++i) {
      pushPrefabOverride2D(L, a.prefabOverrides[i], frozen);
      lua_rawseti(L, poIdx, static_cast<int>(i + 1));
    }
    lua_setreadonly(L, poIdx, 1);
    lua_rawsetfield(L, idx, "prefabOverrides");
  }
  if (!a.omittedFields_.test(3)) {
    pushTransform2D(L, a.transform, frozen);
    lua_rawsetfield(L, idx, "transform");
  }
  if (a.body2d.has_value()) {
    pushBody2D(L, *a.body2d, frozen);
    lua_rawsetfield(L, idx, "body2d");
  }
  if (a.collider2d.has_value()) {
    pushCollider2D(L, *a.collider2d, frozen);
    lua_rawsetfield(L, idx, "collider2d");
  }
  if (a.sprite.has_value()) {
    pushSprite2D(L, *a.sprite, frozen);
    lua_rawsetfield(L, idx, "sprite");
  }
  if (a.animator.has_value()) {
    pushAnimator2D(L, *a.animator, frozen);
    lua_rawsetfield(L, idx, "animator");
  }
  if (a.tilemap.has_value()) {
    pushTilemap2D(L, *a.tilemap, frozen);
    lua_rawsetfield(L, idx, "tilemap");
  }
  if (a.camera2d.has_value()) {
    pushCamera2D(L, *a.camera2d, frozen);
    lua_rawsetfield(L, idx, "camera2d");
  }
  if (a.light2d.has_value()) {
    pushLight2D(L, *a.light2d, frozen);
    lua_rawsetfield(L, idx, "light2d");
  }
  if (a.gameplay.has_value()) {
    pushGameplay(L, *a.gameplay, frozen);
    lua_rawsetfield(L, idx, "gameplay");
  }
  if (!a.omittedFields_.test(4)) {
    pushOpaqueMap(L, a.props, frozen);
    lua_rawsetfield(L, idx, "props");
  }
  if (!a.omittedFields_.test(5)) {
    pushStringArray(L, a.assetIds, frozen);
    lua_rawsetfield(L, idx, "assetIds");
  }
  if (!a.omittedFields_.test(6)) {
    pushBehaviors(L, a.behaviors, frozen);
    lua_rawsetfield(L, idx, "behaviors");
  }
  if (e2d.spawnTick != 0) {
    setFieldInt64(L, idx, "spawnTick", static_cast<std::int64_t>(e2d.spawnTick));
  }
  if (e2d.runtimeAge != 0) {
    setFieldInt64(L, idx, "runtimeAge", static_cast<std::int64_t>(e2d.runtimeAge));
  }
  if (e2d.velocity.has_value()) {
    pushVec2(L, *e2d.velocity, frozen);
    lua_rawsetfield(L, idx, "velocity");
  }
  if (e2d.touching.has_value()) {
    pushTouching2D(L, *e2d.touching, frozen);
    lua_rawsetfield(L, idx, "touching");
  }
  if (e2d.visualOverride.has_value()) {
    pushVisualOverride2D(L, *e2d.visualOverride, frozen);
    lua_rawsetfield(L, idx, "visualOverride");
  }
  if (e2d.animation.has_value()) {
    setFieldString(L, idx, "animation", *e2d.animation);
  }
  if (e2d.animationTick.has_value()) {
    setFieldInt64(L, idx, "animationTick", static_cast<std::int64_t>(*e2d.animationTick));
  }
  if (e2d.ownerPlayerId != kNoPlayerId) {
    setFieldInt64(L, idx, "ownerPlayerId", static_cast<std::int64_t>(e2d.ownerPlayerId));
  }
  lua_setreadonly(L, idx, 1);
}

// --- Direct Luau stack -> typed ScriptCommandVariant decoding & validation ---

[[noreturn]] void invalidCmd(const char *message) { throw Error("validation_error", message); }

std::string readString(lua_State *L, int idx) {
  const int absIdx = lua_absindex(L, idx);
  if (lua_type(L, absIdx) != LUA_TSTRING) {
    invalidCmd("Expected string");
  }
  std::size_t len = 0;
  const char *ptr = lua_tolstring(L, absIdx, &len);
  std::string out(ptr ? ptr : "", len);
  if (!isValidUtf8(out)) {
    invalidCmd("String must be valid UTF-8");
  }
  return out;
}

std::string readId(lua_State *L, int idx) {
  auto s = readString(L, idx);
  if (!isValidIdentifier(s)) {
    invalidCmd("String does not match pattern");
  }
  return s;
}

double readFiniteDouble(lua_State *L, int idx) {
  const int absIdx = lua_absindex(L, idx);
  if (lua_type(L, absIdx) != LUA_TNUMBER) {
    invalidCmd("Expected number");
  }
  const double d = lua_tonumber(L, absIdx);
  if (!std::isfinite(d)) {
    invalidCmd("Number must be finite");
  }
  return d == 0.0 ? 0.0 : d;
}

double readBoundedDouble(lua_State *L, int idx, double minVal, bool minExcl, double maxVal) {
  const double d = readFiniteDouble(L, idx);
  if (minExcl ? (d <= minVal) : (d < minVal)) {
    invalidCmd(minExcl ? "Number must exceed exclusive minimum" : "Number below minimum");
  }
  if (d > maxVal) {
    invalidCmd("Number above maximum");
  }
  return d;
}

std::int64_t readBoundedInt(lua_State *L, int idx, std::int64_t minVal, std::int64_t maxVal) {
  const double d = readFiniteDouble(L, idx);
  if (std::floor(d) != d) {
    invalidCmd("Expected integer");
  }
  if (d < static_cast<double>(minVal)) {
    invalidCmd("Number below minimum");
  }
  if (d > static_cast<double>(maxVal)) {
    invalidCmd("Number above maximum");
  }
  return static_cast<std::int64_t>(d);
}

bool readBool(lua_State *L, int idx) {
  const int absIdx = lua_absindex(L, idx);
  if (lua_type(L, absIdx) != LUA_TBOOLEAN) {
    invalidCmd("Expected boolean");
  }
  return lua_toboolean(L, absIdx) != 0;
}

// Ensures table is an object table (not array-tagged, no integer keys).
void requireObjectTable(lua_State *L, int idx) {
  const int absIdx = lua_absindex(L, idx);
  if (!lua_istable(L, absIdx)) {
    invalidCmd("Expected object");
  }
  if (getTableKind(L, absIdx) == kTableKindArray) {
    invalidCmd("Expected object");
  }
  lua_pushnil(L);
  while (lua_next(L, absIdx) != 0) {
    if (lua_type(L, -2) != LUA_TSTRING) {
      lua_pop(L, 2);
      invalidCmd("Expected object");
    }
    lua_pop(L, 1);
  }
}

// Ensures table is a dense 1-based array (not object-tagged, only dense integer keys 1..N) and
// returns its length N.
std::size_t requireArrayTableLength(lua_State *L, int idx) {
  const int absIdx = lua_absindex(L, idx);
  if (!lua_istable(L, absIdx)) {
    invalidCmd("Expected array");
  }
  if (getTableKind(L, absIdx) == kTableKindObject) {
    invalidCmd("Expected array");
  }
  std::size_t count = 0;
  std::int64_t maxIdx = 0;
  lua_pushnil(L);
  while (lua_next(L, absIdx) != 0) {
    if (lua_type(L, -2) != LUA_TNUMBER) {
      lua_pop(L, 2);
      invalidCmd("Expected array");
    }
    const double k = lua_tonumber(L, -2);
    if (!std::isfinite(k) || std::floor(k) != k || k < 1.0 || k > 2147483647.0) {
      lua_pop(L, 2);
      invalidCmd("Expected array");
    }
    ++count;
    if (static_cast<std::int64_t>(k) > maxIdx) {
      maxIdx = static_cast<std::int64_t>(k);
    }
    lua_pop(L, 1);
  }
  if (static_cast<std::size_t>(maxIdx) != count) {
    invalidCmd("Sparse array holes are forbidden");
  }
  return count;
}

template <typename Fn> void forEachObjectField(lua_State *L, int idx, Fn &&fn) {
  const int absIdx = lua_absindex(L, idx);
  requireObjectTable(L, absIdx);
  lua_pushnil(L);
  while (lua_next(L, absIdx) != 0) {
    std::size_t klen = 0;
    const char *kptr = lua_tolstring(L, -2, &klen);
    const std::string_view key(kptr ? kptr : "", klen);
    const int valIdx = lua_gettop(L);
    try {
      fn(key, valIdx);
    } catch (...) {
      lua_pop(L, 2);
      throw;
    }
    lua_pop(L, 1);
  }
}

// 3D vectors accept 1-based 3-number arrays {x, y, z} AND optional Luau vector on write side.
std::array<double, 3> readVec3(lua_State *L, int idx, bool allowLuauVector = true) {
  const int absIdx = lua_absindex(L, idx);
  if (allowLuauVector && lua_isvector(L, absIdx)) {
    const auto *v = lua_tovector(L, absIdx);
    if (!v) {
      invalidCmd("Expected 3D vector");
    }
    const double x = static_cast<double>(v[0]);
    const double y = static_cast<double>(v[1]);
    const double z = static_cast<double>(v[2]);
    if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z)) {
      invalidCmd("Number must be finite");
    }
    return {x == 0.0 ? 0.0 : x, y == 0.0 ? 0.0 : y, z == 0.0 ? 0.0 : z};
  }
  const std::size_t len = requireArrayTableLength(L, absIdx);
  if (len != 3) {
    invalidCmd(len < 3 ? "Array too short" : "Array too long");
  }
  std::array<double, 3> out{};
  for (int i = 0; i < 3; ++i) {
    lua_rawgeti(L, absIdx, i + 1);
    try {
      out[static_cast<std::size_t>(i)] = readFiniteDouble(L, -1);
    } catch (...) {
      lua_pop(L, 1);
      throw;
    }
    lua_pop(L, 1);
  }
  return out;
}

// Quaternions and 4-component colors MUST be 4-element arrays {x, y, z, w}, never 3-float vector.
std::array<double, 4> readQuat(lua_State *L, int idx) {
  const int absIdx = lua_absindex(L, idx);
  const std::size_t len = requireArrayTableLength(L, absIdx);
  if (len != 4) {
    invalidCmd(len < 4 ? "Array too short" : "Array too long");
  }
  std::array<double, 4> out{};
  for (int i = 0; i < 4; ++i) {
    lua_rawgeti(L, absIdx, i + 1);
    try {
      out[static_cast<std::size_t>(i)] = readFiniteDouble(L, -1);
    } catch (...) {
      lua_pop(L, 1);
      throw;
    }
    lua_pop(L, 1);
  }
  return out;
}

schema::NativeGame2dVector readVec2(lua_State *L, int idx) {
  schema::NativeGame2dVector out;
  out.omittedFields_.reset();
  bool hasX = false;
  bool hasY = false;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "x") {
      out.x = readFiniteDouble(L, valIdx);
      hasX = true;
    } else if (key == "y") {
      out.y = readFiniteDouble(L, valIdx);
      hasY = true;
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasX || !hasY) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGame2dEntityBody2dVelocity readVel2D(lua_State *L, int idx) {
  schema::NativeGame2dEntityBody2dVelocity out;
  out.omittedFields_.reset();
  bool hasX = false;
  bool hasY = false;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "x") {
      out.x = readFiniteDouble(L, valIdx);
      hasX = true;
    } else if (key == "y") {
      out.y = readFiniteDouble(L, valIdx);
      hasY = true;
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasX || !hasY) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGame2dEntitySpriteFrame readSpriteFrame2D(lua_State *L, int idx) {
  schema::NativeGame2dEntitySpriteFrame out;
  out.omittedFields_.reset();
  bool hasX = false;
  bool hasY = false;
  bool hasW = false;
  bool hasH = false;
  const auto maxSafe = static_cast<std::int64_t>(kMaxSafeInteger);
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "x") {
      out.x = readBoundedInt(L, valIdx, 0, maxSafe);
      hasX = true;
    } else if (key == "y") {
      out.y = readBoundedInt(L, valIdx, 0, maxSafe);
      hasY = true;
    } else if (key == "width") {
      out.width = readBoundedInt(L, valIdx, 1, maxSafe);
      hasW = true;
    } else if (key == "height") {
      out.height = readBoundedInt(L, valIdx, 1, maxSafe);
      hasH = true;
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasX || !hasY || !hasW || !hasH) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGame2dVisualOverride readVisualOverride2D(lua_State *L, int idx) {
  schema::NativeGame2dVisualOverride out;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "frame") {
      out.frame = readSpriteFrame2D(L, valIdx);
    } else if (key == "tint") {
      out.tint = readString(L, valIdx);
    } else if (key == "opacity") {
      out.opacity = readBoundedDouble(L, valIdx, 0.0, false, 1.0);
    } else if (key == "flipX") {
      out.flipX = readBool(L, valIdx);
    } else if (key == "rotation") {
      out.rotation = readFiniteDouble(L, valIdx);
    } else if (key == "scaleX") {
      out.scaleX = readBoundedDouble(L, valIdx, 0.0, true, std::numeric_limits<double>::infinity());
    } else if (key == "scaleY") {
      out.scaleY = readBoundedDouble(L, valIdx, 0.0, true, std::numeric_limits<double>::infinity());
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  return out;
}

schema::OpaqueJson readOpaqueValue(lua_State *L, int idx, const std::string &scriptId) {
  noteHotPathJsonStringify(L);
  std::string raw;
  JsonSerializeOpts opts;
  opts.maxBytes = kMaxInputBytes;
  opts.maxDepth = kMaxJsonDepth;
  opts.strictState = false;
  opts.scriptId = scriptId;
  std::vector<const void *> ancestors;
  serializeLuaValueImpl(L, idx, raw, opts, 0, ancestors);
  return schema::OpaqueJson{std::move(raw)};
}

std::map<std::string, schema::OpaqueJson> readPropsMap(lua_State *L, int idx,
                                                       const std::string &scriptId) {
  std::map<std::string, schema::OpaqueJson> out;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (utf16Length(key) > 128) {
      invalidCmd("String too long");
    }
    out.emplace(std::string(key), readOpaqueValue(L, valIdx, scriptId));
  });
  return out;
}

std::map<std::string, schema::OpaqueJson> readValidatedSaveData(lua_State *L, int idx,
                                                                const std::string &scriptId) {
  const int absIdx = lua_absindex(L, idx);
  requireObjectTable(L, absIdx);
  std::vector<std::string> keys;
  lua_pushnil(L);
  while (lua_next(L, absIdx) != 0) {
    std::size_t klen = 0;
    const char *kptr = lua_tolstring(L, -2, &klen);
    keys.emplace_back(kptr ? kptr : "", klen);
    lua_pop(L, 1);
  }
  std::sort(keys.begin(), keys.end());

  std::map<std::string, schema::OpaqueJson> out;
  JsonSerializeOpts opts;
  opts.maxBytes = kMaxSaveDataBytes;
  opts.maxDepth = kMaxSaveDataDepth;
  opts.strictState = false;
  opts.enforceSaveRules = true;
  opts.scriptId = scriptId;
  std::vector<const void *> ancestors;
  ancestors.push_back(lua_topointer(L, absIdx));

  std::size_t totalBytes = 2; // {}
  bool first = true;
  for (const auto &key : keys) {
    if (++opts.saveKeyCount > kMaxSaveDataKeys || key == "__proto__" || key == "constructor" ||
        key == "prototype") {
      throw Error("resource_limit", "JSON save contains forbidden keys or exceeds 256 keys");
    }
    std::string escapedKey;
    appendJsonStringChecked(escapedKey, key, opts);
    lua_pushlstring(L, key.data(), key.size());
    lua_rawget(L, absIdx);
    std::string serializedVal;
    try {
      serializeLuaValueImpl(L, -1, serializedVal, opts, 1, ancestors);
    } catch (...) {
      lua_pop(L, 1);
      throw;
    }
    lua_pop(L, 1);
    totalBytes += (first ? 0U : 1U) + escapedKey.size() + 1U + serializedVal.size();
    first = false;
    if (totalBytes > kMaxSaveDataBytes) {
      throw Error("resource_limit", "JSON save data must be an object of at most 16384 bytes");
    }
    out.emplace(key, schema::OpaqueJson{std::move(serializedVal)});
  }
  return out;
}

schema::NativeSaveScope readSaveScope(lua_State *L, int idx) {
  const auto s = readString(L, idx);
  if (s == "progress") {
    return schema::NativeSaveScope::Progress;
  }
  if (s == "settings") {
    return schema::NativeSaveScope::Settings;
  }
  invalidCmd("Unexpected enumeration value");
}

schema::NativeGameGameplay readGameplay(lua_State *L, int idx) {
  schema::NativeGameGameplay out;
  out.omittedFields_.reset();
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "health") {
      out.health = readBoundedDouble(L, valIdx, 0.0, false, 1000000.0);
    } else if (key == "scoreValue") {
      out.scoreValue = readBoundedDouble(L, valIdx, -1000000.0, false, 1000000.0);
    } else if (key == "collectible") {
      out.collectible = readBool(L, valIdx);
    } else if (key == "lifetimeTicks") {
      out.lifetimeTicks = readBoundedInt(L, valIdx, 1, 1000000);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  return out;
}

schema::NativeGameTransform readTransform3D(lua_State *L, int idx) {
  schema::NativeGameTransform out;
  out.omittedFields_.reset();
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "position") {
      out.position = readVec3(L, valIdx, true);
    } else if (key == "rotation") {
      out.rotation = readQuat(L, valIdx);
    } else if (key == "scale") {
      out.scale = readVec3(L, valIdx, true);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  return out;
}

schema::NativeGame2dTransform readTransform2D(lua_State *L, int idx) {
  schema::NativeGame2dTransform out;
  out.omittedFields_.reset();
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "x") {
      out.x = readFiniteDouble(L, valIdx);
    } else if (key == "y") {
      out.y = readFiniteDouble(L, valIdx);
    } else if (key == "rotation") {
      out.rotation = readFiniteDouble(L, valIdx);
    } else if (key == "scaleX") {
      out.scaleX = readBoundedDouble(L, valIdx, 0.0, true, std::numeric_limits<double>::infinity());
    } else if (key == "scaleY") {
      out.scaleY = readBoundedDouble(L, valIdx, 0.0, true, std::numeric_limits<double>::infinity());
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  return out;
}

schema::NativeGameBehavior readBehavior(lua_State *L, int idx, const std::string &scriptId) {
  schema::NativeGameBehavior out;
  out.omittedFields_.reset();
  bool hasId = false;
  bool hasScriptId = false;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "id") {
      out.id = readId(L, valIdx);
      hasId = true;
    } else if (key == "scriptId") {
      out.scriptId = readId(L, valIdx);
      hasScriptId = true;
    } else if (key == "props") {
      out.props = readPropsMap(L, valIdx, scriptId);
    } else if (key == "maxCommands") {
      out.maxCommands = readBoundedInt(L, valIdx, 1, 1024);
    } else if (key == "maxTickMs") {
      out.maxTickMs = readBoundedDouble(L, valIdx, 0.0, true, 20.0);
    } else if (key == "maxStateBytes") {
      out.maxStateBytes = readBoundedInt(L, valIdx, 1, 1048576);
    } else if (key == "maxTimers") {
      out.maxTimers = readBoundedInt(L, valIdx, 0, 128);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasId || !hasScriptId) {
    invalidCmd("Required field missing");
  }
  return out;
}

std::vector<schema::NativeGameBehavior> readBehaviors(lua_State *L, int idx,
                                                      const std::string &scriptId) {
  const int absIdx = lua_absindex(L, idx);
  const std::size_t len = requireArrayTableLength(L, absIdx);
  if (len > 128) {
    invalidCmd("Array too long");
  }
  std::vector<schema::NativeGameBehavior> out;
  out.reserve(len);
  for (std::size_t i = 0; i < len; ++i) {
    lua_rawgeti(L, absIdx, static_cast<int>(i + 1));
    try {
      out.push_back(readBehavior(L, -1, scriptId));
    } catch (...) {
      lua_pop(L, 1);
      throw;
    }
    lua_pop(L, 1);
  }
  return out;
}

std::vector<std::string> readIdArray(lua_State *L, int idx, std::size_t maxItems) {
  const int absIdx = lua_absindex(L, idx);
  const std::size_t len = requireArrayTableLength(L, absIdx);
  if (len > maxItems) {
    invalidCmd("Array too long");
  }
  std::vector<std::string> out;
  out.reserve(len);
  for (std::size_t i = 0; i < len; ++i) {
    lua_rawgeti(L, absIdx, static_cast<int>(i + 1));
    try {
      out.push_back(readId(L, -1));
    } catch (...) {
      lua_pop(L, 1);
      throw;
    }
    lua_pop(L, 1);
  }
  return out;
}

schema::NativeGameBody readBody3D(lua_State *L, int idx) {
  schema::NativeGameBody out;
  out.omittedFields_.reset();
  bool hasType = false;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "type") {
      const auto parsed = schema::fromJsonString_NativeGameBodyType(readString(L, valIdx));
      if (!parsed.has_value()) {
        invalidCmd("Unexpected enumeration value");
      }
      out.type = *parsed;
      hasType = true;
    } else if (key == "mass") {
      out.mass = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
    } else if (key == "velocity") {
      out.velocity = readVec3(L, valIdx, true);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasType) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGameCharacter readCharacter3D(lua_State *L, int idx) {
  schema::NativeGameCharacter out;
  out.omittedFields_.reset();
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "speed") {
      out.speed = readBoundedDouble(L, valIdx, 0.0, false, 1000.0);
    } else if (key == "jumpSpeed") {
      out.jumpSpeed = readBoundedDouble(L, valIdx, 0.0, false, 1000.0);
    } else if (key == "maxSlopeDegrees") {
      out.maxSlopeDegrees = readBoundedDouble(L, valIdx, 0.0, false, 89.0);
    } else if (key == "stepHeight") {
      out.stepHeight = readBoundedDouble(L, valIdx, 0.0, false, 10.0);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  return out;
}

schema::NativeGameCollider readCollider3D(lua_State *L, int idx) {
  const int absIdx = lua_absindex(L, idx);
  requireObjectTable(L, absIdx);
  lua_rawgetfield(L, absIdx, "shape");
  std::string shape;
  try {
    shape = readString(L, -1);
  } catch (...) {
    lua_pop(L, 1);
    throw;
  }
  lua_pop(L, 1);

  if (shape == "mesh") {
    schema::NativeGameColliderOption1 out;
    out.omittedFields_.reset();
    out.shape = "mesh";
    bool hasVerts = false;
    bool hasIndices = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "shape") {
        return;
      }
      if (key == "vertices") {
        const std::size_t n = requireArrayTableLength(L, valIdx);
        out.vertices.reserve(n);
        for (std::size_t i = 0; i < n; ++i) {
          lua_rawgeti(L, valIdx, static_cast<int>(i + 1));
          try {
            out.vertices.push_back(readVec3(L, -1, true));
          } catch (...) {
            lua_pop(L, 1);
            throw;
          }
          lua_pop(L, 1);
        }
        hasVerts = true;
      } else if (key == "indices") {
        const std::size_t n = requireArrayTableLength(L, valIdx);
        out.indices.reserve(n);
        for (std::size_t i = 0; i < n; ++i) {
          lua_rawgeti(L, valIdx, static_cast<int>(i + 1));
          try {
            out.indices.push_back(
                readBoundedInt(L, -1, 0, static_cast<std::int64_t>(kMaxSafeInteger)));
          } catch (...) {
            lua_pop(L, 1);
            throw;
          }
          lua_pop(L, 1);
        }
        hasIndices = true;
      } else if (key == "sensor") {
        out.sensor = readBool(L, valIdx);
      } else if (key == "layer") {
        out.layer = readBoundedInt(L, valIdx, 0, 31);
      } else if (key == "mask") {
        out.mask = readBoundedInt(L, valIdx, 0, 4294967295LL);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasVerts || !hasIndices) {
      invalidCmd("Required field missing");
    }
    return schema::NativeGameCollider{std::move(out)};
  }

  const auto shapeEnum = schema::fromJsonString_NativeGameColliderOption0Shape(shape);
  if (!shapeEnum.has_value()) {
    invalidCmd("Unexpected enumeration value");
  }
  schema::NativeGameColliderOption0 out;
  out.omittedFields_.reset();
  out.shape = *shapeEnum;
  forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
    if (key == "shape") {
      return;
    }
    if (key == "halfExtents") {
      out.halfExtents = readVec3(L, valIdx, true);
    } else if (key == "radius") {
      out.radius = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
    } else if (key == "halfHeight") {
      out.halfHeight = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
    } else if (key == "sensor") {
      out.sensor = readBool(L, valIdx);
    } else if (key == "layer") {
      out.layer = readBoundedInt(L, valIdx, 0, 31);
    } else if (key == "mask") {
      out.mask = readBoundedInt(L, valIdx, 0, 4294967295LL);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  return schema::NativeGameCollider{std::move(out)};
}

schema::NativeGameMaterial3D readMaterial3D(lua_State *L, int idx) {
  schema::NativeGameMaterial3D out;
  out.omittedFields_.reset();
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "color") {
      out.color = readString(L, valIdx);
    } else if (key == "metalness") {
      out.metalness = readBoundedDouble(L, valIdx, 0.0, false, 1.0);
    } else if (key == "roughness") {
      out.roughness = readBoundedDouble(L, valIdx, 0.0, false, 1.0);
    } else if (key == "opacity") {
      out.opacity = readBoundedDouble(L, valIdx, 0.0, false, 1.0);
    } else if (key == "emissive") {
      out.emissive = readString(L, valIdx);
    } else if (key == "alphaMode") {
      const auto parsed =
          schema::fromJsonString_NativeGameMaterial3DAlphaMode(readString(L, valIdx));
      if (!parsed.has_value()) {
        invalidCmd("Unexpected enumeration value");
      }
      out.alphaMode = *parsed;
    } else if (key == "alphaCutoff") {
      out.alphaCutoff = readBoundedDouble(L, valIdx, 0.0, false, 1.0);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  return out;
}

schema::NativeGameVisual readVisual3D(lua_State *L, int idx) {
  const int absIdx = lua_absindex(L, idx);
  requireObjectTable(L, absIdx);
  lua_rawgetfield(L, absIdx, "kind");
  std::string kind;
  try {
    kind = readString(L, -1);
  } catch (...) {
    lua_pop(L, 1);
    throw;
  }
  lua_pop(L, 1);

  if (kind == "primitive") {
    schema::NativeGameVisualPrimitive out;
    out.omittedFields_.reset();
    out.kind = "primitive";
    bool hasShape = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "shape") {
        const auto parsed =
            schema::fromJsonString_NativeGameVisualPrimitiveShape(readString(L, valIdx));
        if (!parsed.has_value()) {
          invalidCmd("Unexpected enumeration value");
        }
        out.shape = *parsed;
        hasShape = true;
      } else if (key == "color") {
        out.color = readQuat(L, valIdx);
      } else if (key == "size") {
        out.size = readVec3(L, valIdx, true);
      } else if (key == "material") {
        out.material = readMaterial3D(L, valIdx);
      } else if (key == "castShadow") {
        out.castShadow = readBool(L, valIdx);
      } else if (key == "receiveShadow") {
        out.receiveShadow = readBool(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasShape) {
      invalidCmd("Required field missing");
    }
    return schema::NativeGameVisual{std::move(out)};
  }
  if (kind == "model") {
    schema::NativeGameVisualModel out;
    out.omittedFields_.reset();
    out.kind = "model";
    bool hasAssetId = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "assetId") {
        out.assetId = readId(L, valIdx);
        hasAssetId = true;
      } else if (key == "cameraRelative") {
        out.cameraRelative = readBool(L, valIdx);
      } else if (key == "castShadow") {
        out.castShadow = readBool(L, valIdx);
      } else if (key == "receiveShadow") {
        out.receiveShadow = readBool(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasAssetId) {
      invalidCmd("Required field missing");
    }
    return schema::NativeGameVisual{std::move(out)};
  }
  invalidCmd("Unexpected visual kind");
}

schema::NativeGame2dEntityBody2d readBody2D(lua_State *L, int idx) {
  schema::NativeGame2dEntityBody2d out;
  out.omittedFields_.reset();
  bool hasType = false;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "type") {
      const auto parsed =
          schema::fromJsonString_NativeGame2dEntityBody2dType(readString(L, valIdx));
      if (!parsed.has_value()) {
        invalidCmd("Unexpected enumeration value");
      }
      out.type = *parsed;
      hasType = true;
    } else if (key == "velocity") {
      out.velocity = readVel2D(L, valIdx);
    } else if (key == "gravityScale") {
      out.gravityScale = readBoundedDouble(L, valIdx, -100.0, false, 100.0);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasType) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGame2dEntityCollider2d readCollider2D(lua_State *L, int idx) {
  schema::NativeGame2dEntityCollider2d out;
  out.omittedFields_.reset();
  bool hasW = false;
  bool hasH = false;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "width") {
      out.width = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
      hasW = true;
    } else if (key == "height") {
      out.height = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
      hasH = true;
    } else if (key == "sensor") {
      out.sensor = readBool(L, valIdx);
    } else if (key == "category") {
      out.category = readBoundedInt(L, valIdx, 0, 4294967295LL);
    } else if (key == "mask") {
      out.mask = readBoundedInt(L, valIdx, 0, 4294967295LL);
    } else if (key == "oneWay") {
      out.oneWay = readBool(L, valIdx);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasW || !hasH) {
    invalidCmd("Required field missing");
  }
  return out;
}

schema::NativeGame2dEntitySprite readSprite2D(lua_State *L, int idx) {
  schema::NativeGame2dEntitySprite out;
  out.omittedFields_.reset();
  bool hasAsset = false;
  bool hasW = false;
  bool hasH = false;
  forEachObjectField(L, idx, [&](std::string_view key, int valIdx) {
    if (key == "assetId") {
      out.assetId = readId(L, valIdx);
      hasAsset = true;
    } else if (key == "width") {
      out.width = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
      hasW = true;
    } else if (key == "height") {
      out.height = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
      hasH = true;
    } else if (key == "layer") {
      out.layer = readBoundedInt(L, valIdx, -10000, 10000);
    } else if (key == "frame") {
      out.frame = readSpriteFrame2D(L, valIdx);
    } else if (key == "tint") {
      out.tint = readString(L, valIdx);
    } else if (key == "opacity") {
      out.opacity = readBoundedDouble(L, valIdx, 0.0, false, 1.0);
    } else if (key == "blend") {
      const auto parsed =
          schema::fromJsonString_NativeGame2dEntitySpriteBlend(readString(L, valIdx));
      if (!parsed.has_value()) {
        invalidCmd("Unexpected enumeration value");
      }
      out.blend = *parsed;
    } else if (key == "unlit") {
      out.unlit = readBool(L, valIdx);
    } else if (key == "flipX") {
      out.flipX = readBool(L, valIdx);
    } else if (key == "faceMotion") {
      const auto parsed =
          schema::fromJsonString_NativeGame2dEntitySpriteFaceMotion(readString(L, valIdx));
      if (!parsed.has_value()) {
        invalidCmd("Unexpected enumeration value");
      }
      out.faceMotion = *parsed;
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasAsset || !hasW || !hasH) {
    invalidCmd("Required field missing");
  }
  return out;
}

ScriptCommandVariant decodeSpawn3D(lua_State *L, int entityIdx, const std::string &scriptId) {
  schema::NativeGameScriptCommandSpawn cmd;
  cmd.kind = "spawn";
  cmd.omittedFields_.reset();
  cmd.entity.omittedFields_.reset();
  cmd.entity.transform.omittedFields_.reset();
  bool hasId = false;
  forEachObjectField(L, entityIdx, [&](std::string_view key, int valIdx) {
    if (key == "id") {
      cmd.entity.id = readId(L, valIdx);
      hasId = true;
    } else if (key == "name") {
      auto s = readString(L, valIdx);
      if (utf16Length(s) > 256) {
        invalidCmd("String too long");
      }
      cmd.entity.name = std::move(s);
    } else if (key == "parentId") {
      cmd.entity.parentId = readId(L, valIdx);
    } else if (key == "prefabId") {
      cmd.entity.prefabId = readId(L, valIdx);
    } else if (key == "transform") {
      cmd.entity.transform = readTransform3D(L, valIdx);
    } else if (key == "gameplay") {
      cmd.entity.gameplay = readGameplay(L, valIdx);
    } else if (key == "body") {
      cmd.entity.body = readBody3D(L, valIdx);
    } else if (key == "collider") {
      cmd.entity.collider = readCollider3D(L, valIdx);
    } else if (key == "character") {
      cmd.entity.character = readCharacter3D(L, valIdx);
    } else if (key == "visual") {
      cmd.entity.visual = readVisual3D(L, valIdx);
    } else if (key == "props") {
      cmd.entity.props = readPropsMap(L, valIdx, scriptId);
    } else if (key == "assetIds") {
      cmd.entity.assetIds = readIdArray(L, valIdx, 128);
    } else if (key == "behaviors") {
      cmd.entity.behaviors = readBehaviors(L, valIdx, scriptId);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
  if (!hasId) {
    invalidCmd("Required field missing");
  }
  return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
}

ScriptCommandVariant decodeSpawn2D(lua_State *L, int entityIdx, const std::string &scriptId) {
  schema::NativeGame2dScriptCommandSpawn cmd;
  cmd.kind = "spawn";
  cmd.omittedFields_.reset();
  cmd.entity.omittedFields_.reset();
  cmd.entity.transform.omittedFields_.reset();
  bool hasId = false;
  forEachObjectField(L, entityIdx, [&](std::string_view key, int valIdx) {
    if (key == "id") {
      cmd.entity.id = readId(L, valIdx);
      hasId = true;
    } else if (key == "name") {
      auto s = readString(L, valIdx);
      if (utf16Length(s) > 256) {
        invalidCmd("String too long");
      }
      cmd.entity.name = std::move(s);
    } else if (key == "parentId") {
      cmd.entity.parentId = readId(L, valIdx);
    } else if (key == "prefabId") {
      cmd.entity.prefabId = readId(L, valIdx);
    } else if (key == "transform") {
      cmd.entity.transform = readTransform2D(L, valIdx);
    } else if (key == "body2d") {
      cmd.entity.body2d = readBody2D(L, valIdx);
    } else if (key == "collider2d") {
      cmd.entity.collider2d = readCollider2D(L, valIdx);
    } else if (key == "sprite") {
      cmd.entity.sprite = readSprite2D(L, valIdx);
    } else if (key == "gameplay") {
      cmd.entity.gameplay = readGameplay(L, valIdx);
    } else if (key == "props") {
      cmd.entity.props = readPropsMap(L, valIdx, scriptId);
    } else if (key == "assetIds") {
      cmd.entity.assetIds = readIdArray(L, valIdx, 128);
    } else if (key == "behaviors") {
      cmd.entity.behaviors = readBehaviors(L, valIdx, scriptId);
    } else {
      invalidCmd("Value is forbidden");
    }
  });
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

ScriptCommandVariant decodeCommand(lua_State *L, int cmdIdx, bool is2D, const std::string &scriptId,
                                   std::optional<std::string_view> forcedKind = std::nullopt,
                                   bool populateOpaque = true,
                                   ScriptValuePtr *outEmitData = nullptr) {
  const int absIdx = lua_absindex(L, cmdIdx);
  requireObjectTable(L, absIdx);

  std::string kindStr;
  if (forcedKind.has_value()) {
    kindStr.assign(*forcedKind);
  } else {
    lua_rawgetfield(L, absIdx, "kind");
    if (lua_type(L, -1) != LUA_TSTRING) {
      lua_pop(L, 1);
      invalidCmd("Command kind must be a string");
    }
    std::size_t klen = 0;
    const char *kptr = lua_tolstring(L, -1, &klen);
    kindStr.assign(kptr ? kptr : "", klen);
    lua_pop(L, 1);
  }
  const std::string_view kind(kindStr);

  // --- Shared commands (identical in 3D and 2D) ---

  if (kind == "score") {
    schema::NativeGameScriptCommandScore cmd;
    cmd.kind = "score";
    cmd.omittedFields_.reset();
    bool hasAmount = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "amount") {
        cmd.amount = readBoundedDouble(L, valIdx, -1000000.0, false, 1000000.0);
        hasAmount = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasAmount) {
      invalidCmd("Required field missing");
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "despawn") {
    schema::NativeGameScriptCommandDespawn cmd;
    cmd.kind = "despawn";
    cmd.omittedFields_.reset();
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "health") {
    schema::NativeGameScriptCommandHealth cmd;
    cmd.kind = "health";
    cmd.omittedFields_.reset();
    bool hasAmount = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "amount") {
        cmd.amount = readBoundedDouble(L, valIdx, -1000000.0, false, 1000000.0);
        hasAmount = true;
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "name") {
        cmd.name = readId(L, valIdx);
        hasName = true;
      } else if (key == "data") {
        ScriptValuePtr dataVal = readEmitDataValue(L, valIdx, scriptId);
        if (populateOpaque) {
          noteHotPathJsonStringify(L);
          cmd.data = schema::OpaqueJson{dataVal->toJsonString()};
        }
        if (outEmitData) {
          *outEmitData = std::move(dataVal);
        }
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "sceneId") {
        cmd.sceneId = readId(L, valIdx);
        hasSceneId = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "voiceId") {
        cmd.voiceId = readId(L, valIdx);
        hasVoiceId = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    bool hasData = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "scope") {
        cmd.scope = readSaveScope(L, valIdx);
      } else if (key == "slot") {
        auto s = readString(L, valIdx);
        if (!isValidSaveSlotString(s)) {
          invalidCmd("String does not match pattern");
        }
        cmd.slot = std::move(s);
        hasSlot = true;
      } else if (key == "data") {
        requireObjectTable(L, valIdx);
        hasData = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasSlot || !hasData) {
      invalidCmd("Required field missing");
    }
    lua_rawgetfield(L, absIdx, "data");
    try {
      cmd.data = readValidatedSaveData(L, -1, scriptId);
    } catch (...) {
      lua_pop(L, 1);
      throw;
    }
    lua_pop(L, 1);
    return wrapCmd(std::move(cmd), is2D);
  }

  if (kind == "load") {
    schema::NativeLoadCommand cmd;
    cmd.kind = "load";
    cmd.scope = schema::NativeSaveScope::Progress;
    cmd.omittedFields_.reset();
    bool hasSlot = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "scope") {
        cmd.scope = readSaveScope(L, valIdx);
      } else if (key == "slot") {
        auto s = readString(L, valIdx);
        if (!isValidSaveSlotString(s)) {
          invalidCmd("String does not match pattern");
        }
        cmd.slot = std::move(s);
        hasSlot = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasSlot) {
      invalidCmd("Required field missing");
    }
    return wrapCmd(std::move(cmd), is2D);
  }

  // --- 3D-specific commands ---
  if (!is2D) {
    if (kind == "query") {
      schema::NativeGameScriptCommandQuery cmd;
      cmd.kind = "query";
      cmd.omittedFields_.reset();
      bool hasQ = false;
      bool hasO = false;
      bool hasD = false;
      bool hasM = false;
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "queryId") {
          cmd.queryId = readId(L, valIdx);
          hasQ = true;
        } else if (key == "origin") {
          cmd.origin = readVec3(L, valIdx, true);
          hasO = true;
        } else if (key == "direction") {
          cmd.direction = readVec3(L, valIdx, true);
          hasD = true;
        } else if (key == "maxDistance") {
          cmd.maxDistance = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
          hasM = true;
        } else {
          invalidCmd("Value is forbidden");
        }
      });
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
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "position") {
          cmd.position = readVec3(L, valIdx, true);
          hasPos = true;
        } else if (key == "entityId") {
          cmd.entityId = readId(L, valIdx);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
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
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "velocity") {
          cmd.velocity = readVec3(L, valIdx, true);
          hasVel = true;
        } else if (key == "entityId") {
          cmd.entityId = readId(L, valIdx);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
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
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "impulse") {
          cmd.impulse = readVec3(L, valIdx, true);
          hasImp = true;
        } else if (key == "entityId") {
          cmd.entityId = readId(L, valIdx);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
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
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "direction") {
          cmd.direction = readVec3(L, valIdx, true);
          hasDir = true;
        } else if (key == "entityId") {
          cmd.entityId = readId(L, valIdx);
        } else if (key == "jump") {
          cmd.jump = readBool(L, valIdx);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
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
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "id") {
          cmd.id = readId(L, valIdx);
        } else if (key == "assetId") {
          cmd.assetId = readId(L, valIdx);
          hasAsset = true;
        } else if (key == "entityId") {
          cmd.entityId = readId(L, valIdx);
        } else if (key == "volume") {
          cmd.volume = readBoundedDouble(L, valIdx, 0.0, false, 1.0);
        } else if (key == "loop") {
          cmd.loop = readBool(L, valIdx);
        } else if (key == "bus") {
          cmd.bus = readId(L, valIdx);
        } else if (key == "music") {
          cmd.music = readBool(L, valIdx);
        } else if (key == "position") {
          cmd.position = readVec3(L, valIdx, true);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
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
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "count") {
          cmd.count = readBoundedInt(L, valIdx, 1, 4096);
          hasCount = true;
        } else if (key == "entityId") {
          cmd.entityId = readId(L, valIdx);
        } else if (key == "position") {
          cmd.position = readVec3(L, valIdx, true);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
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
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "id") {
          auto s = readString(L, valIdx);
          const auto u16 = utf16Length(s);
          if (u16 < 1 || u16 > 64) {
            invalidCmd(u16 < 1 ? "String too short" : "String too long");
          }
          cmd.id = std::move(s);
          hasId = true;
        } else if (key == "text") {
          auto s = readString(L, valIdx);
          if (utf16Length(s) > 256) {
            invalidCmd("String too long");
          }
          cmd.text = std::move(s);
        } else if (key == "value") {
          cmd.value = readBoundedDouble(L, valIdx, 0.0, false, 1000000000.0);
        } else if (key == "max") {
          cmd.max = readBoundedDouble(L, valIdx, 0.0, true, 1000000000.0);
        } else if (key == "visible") {
          cmd.visible = readBool(L, valIdx);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
      if (!hasId) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "emitParticles") {
      schema::NativeGameScriptCommandEmitParticles cmd;
      cmd.kind = "emitParticles";
      cmd.omittedFields_.reset();
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "emitter") {
          auto s = readString(L, valIdx);
          const auto u16 = utf16Length(s);
          if (u16 < 1 || u16 > 64) {
            invalidCmd(u16 < 1 ? "String too short" : "String too long");
          }
          cmd.emitter = std::move(s);
        } else if (key == "count") {
          cmd.count = readBoundedInt(L, valIdx, 1, 1024);
        } else if (key == "entityId") {
          cmd.entityId = readId(L, valIdx);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "setVisual") {
      schema::NativeGameScriptCommandSetVisual cmd;
      cmd.kind = "setVisual";
      cmd.omittedFields_.reset();
      bool hasRot = false;
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "rotation") {
          cmd.rotation = readQuat(L, valIdx);
          hasRot = true;
        } else if (key == "entityId") {
          cmd.entityId = readId(L, valIdx);
        } else {
          invalidCmd("Value is forbidden");
        }
      });
      if (!hasRot) {
        invalidCmd("Required field missing");
      }
      return ScriptCommandVariant{schema::NativeGameScriptCommand{std::move(cmd)}};
    }

    if (kind == "spawn") {
      bool hasEntity = false;
      forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
        if (key == "kind") {
          return;
        }
        if (key == "entity") {
          requireObjectTable(L, valIdx);
          hasEntity = true;
        } else {
          invalidCmd("Value is forbidden");
        }
      });
      if (!hasEntity) {
        invalidCmd("Required field missing");
      }
      lua_rawgetfield(L, absIdx, "entity");
      try {
        auto res = decodeSpawn3D(L, -1, scriptId);
        lua_pop(L, 1);
        return res;
      } catch (...) {
        lua_pop(L, 1);
        throw;
      }
    }

    invalidCmd("Value does not match schema alternatives");
  }

  // --- 2D-specific commands ---

  if (kind == "setPosition") {
    schema::NativeGame2dScriptCommandSetPosition cmd;
    cmd.kind = "setPosition";
    cmd.omittedFields_.reset();
    bool hasPos = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "position") {
        cmd.position = readVec2(L, valIdx);
        hasPos = true;
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "velocity") {
        cmd.velocity = readVec2(L, valIdx);
        hasVel = true;
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "direction") {
        cmd.direction = readVec2(L, valIdx);
        hasDir = true;
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasDir) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "query") {
    schema::NativeGame2dScriptCommandQuery cmd;
    cmd.kind = "query";
    cmd.omittedFields_.reset();
    bool hasQ = false;
    bool hasO = false;
    bool hasD = false;
    bool hasM = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "queryId") {
        cmd.queryId = readId(L, valIdx);
        hasQ = true;
      } else if (key == "origin") {
        cmd.origin = readVec2(L, valIdx);
        hasO = true;
      } else if (key == "direction") {
        cmd.direction = readVec2(L, valIdx);
        hasD = true;
      } else if (key == "maxDistance") {
        cmd.maxDistance = readBoundedDouble(L, valIdx, 0.0, true, 1000000.0);
        hasM = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "clip") {
        cmd.clip = readId(L, valIdx);
        hasClip = true;
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "visual") {
        cmd.visual = readVisualOverride2D(L, valIdx);
        hasVisual = true;
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "id") {
        cmd.id = readId(L, valIdx);
      } else if (key == "assetId") {
        cmd.assetId = readId(L, valIdx);
        hasAsset = true;
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else if (key == "volume") {
        cmd.volume = readBoundedDouble(L, valIdx, 0.0, false, 1.0);
      } else if (key == "loop") {
        cmd.loop = readBool(L, valIdx);
      } else if (key == "bus") {
        cmd.bus = readId(L, valIdx);
      } else if (key == "music") {
        cmd.music = readBool(L, valIdx);
      } else if (key == "position") {
        cmd.position = readVec2(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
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
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "count") {
        cmd.count = readBoundedInt(L, valIdx, 1, 4096);
        hasCount = true;
      } else if (key == "entityId") {
        cmd.entityId = readId(L, valIdx);
      } else if (key == "position") {
        cmd.position = readVec2(L, valIdx);
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasCount) {
      invalidCmd("Required field missing");
    }
    return ScriptCommandVariant{schema::NativeGame2dScriptCommand{std::move(cmd)}};
  }

  if (kind == "spawn") {
    bool hasEntity = false;
    forEachObjectField(L, absIdx, [&](std::string_view key, int valIdx) {
      if (key == "kind") {
        return;
      }
      if (key == "entity") {
        requireObjectTable(L, valIdx);
        hasEntity = true;
      } else {
        invalidCmd("Value is forbidden");
      }
    });
    if (!hasEntity) {
      invalidCmd("Required field missing");
    }
    lua_rawgetfield(L, absIdx, "entity");
    try {
      auto res = decodeSpawn2D(L, -1, scriptId);
      lua_pop(L, 1);
      return res;
    } catch (...) {
      lua_pop(L, 1);
      throw;
    }
  }

  invalidCmd("Value does not match schema alternatives");
}

// --- Native Luau C callbacks ---

CallContext *activeCallContext(lua_State *L) {
  auto *cc = static_cast<CallContext *>(lua_getthreaddata(L));
  if (!cc) {
    luaL_error(L, "Script host is idle");
  }
  return cc;
}

int forbidGlobalWrite(lua_State *L) {
  luaL_error(L, "SCRIPT_ERROR: undeclared global write forbidden");
}

int nativeMathRandom(lua_State *L) {
  auto *cc = activeCallContext(L);
  const int nargs = lua_gettop(L);
  if (nargs > 2) {
    luaL_error(L, "wrong number of arguments to 'math.random'");
  }
  cc->rng = static_cast<std::uint32_t>(1664525U * cc->rng + 1013904223U);
  const double u = static_cast<double>(cc->rng) / 4294967296.0;
  if (nargs == 0) {
    lua_pushnumber(L, u);
    return 1;
  }
  if (nargs == 1) {
    const double n = luaL_checknumber(L, 1);
    if (!std::isfinite(n) || std::floor(n) != n || n < 1.0 || n > kMaxSafeInteger) {
      luaL_error(L, "invalid argument #1 to 'math.random' (positive integer expected)");
    }
    lua_pushnumber(L, std::floor(u * n) + 1.0);
    return 1;
  }
  const double m = luaL_checknumber(L, 1);
  const double n = luaL_checknumber(L, 2);
  if (!std::isfinite(m) || std::floor(m) != m || !std::isfinite(n) || std::floor(n) != n || m > n ||
      (n - m) > kMaxSafeInteger) {
    luaL_error(L, "invalid interval to 'math.random'");
  }
  lua_pushnumber(L, std::floor(u * (n - m + 1.0)) + m);
  return 1;
}

int nativeArray(lua_State *L) {
  const int nargs = lua_gettop(L);
  if (nargs == 0 || lua_isnil(L, 1)) {
    lua_newtable(L);
    setTableKind(L, -1, kTableKindArray);
    return 1;
  }
  luaL_checktype(L, 1, LUA_TTABLE);
  lua_pushvalue(L, 1);
  setTableKind(L, -1, kTableKindArray);
  return 1;
}

int nativeObject(lua_State *L) {
  const int nargs = lua_gettop(L);
  if (nargs == 0 || lua_isnil(L, 1)) {
    lua_newtable(L);
    setTableKind(L, -1, kTableKindObject);
    return 1;
  }
  luaL_checktype(L, 1, LUA_TTABLE);
  lua_pushvalue(L, 1);
  setTableKind(L, -1, kTableKindObject);
  return 1;
}

int nativeSortedKeys(lua_State *L) {
  luaL_checktype(L, 1, LUA_TTABLE);
  std::vector<double> numKeys;
  std::vector<std::string> strKeys;
  lua_pushnil(L);
  while (lua_next(L, 1) != 0) {
    const int ktype = lua_type(L, -2);
    if (ktype == LUA_TSTRING) {
      std::size_t len = 0;
      const char *ptr = lua_tolstring(L, -2, &len);
      strKeys.emplace_back(ptr ? ptr : "", len);
    } else if (ktype == LUA_TNUMBER) {
      const double d = lua_tonumber(L, -2);
      if (std::isfinite(d)) {
        numKeys.push_back(d == 0.0 ? 0.0 : d);
      }
    }
    lua_pop(L, 1);
  }
  std::sort(numKeys.begin(), numKeys.end());
  std::sort(strKeys.begin(), strKeys.end());
  lua_createtable(L, static_cast<int>(numKeys.size() + strKeys.size()), 0);
  const int outIdx = lua_gettop(L);
  setTableKind(L, outIdx, kTableKindArray);
  int pos = 1;
  for (const double d : numKeys) {
    lua_pushnumber(L, d);
    lua_rawseti(L, outIdx, pos++);
  }
  for (const auto &s : strKeys) {
    lua_pushlstring(L, s.data(), s.size());
    lua_rawseti(L, outIdx, pos++);
  }
  return 1;
}

int nativeWorldGet(lua_State *L) {
  auto *cc = activeCallContext(L);
  if (lua_gettop(L) != 1 || lua_type(L, 1) != LUA_TSTRING) {
    luaL_error(L, "world.get requires an entity ID");
  }
  if (!cc->world) {
    lua_pushnil(L);
    return 1;
  }
  std::size_t len = 0;
  const char *ptr = lua_tolstring(L, 1, &len);
  const std::string id(ptr ? ptr : "", len);
  const RuntimeEntity *typed = cc->world->findTyped(id);
  if (!typed) {
    lua_pushnil(L);
    return 1;
  }
  if (estimateRuntimeEntityBytes(*typed) > kMaxWorldEntityBytes) {
    luaL_error(L, "World entity exceeds query budget");
  }
  std::string errMsg;
  try {
    pushRuntimeEntityFrozen(L, *typed);
    return 1;
  } catch (const std::exception &e) {
    errMsg = e.what();
  }
  luaL_error(L, "World query failed: %s", errMsg.c_str());
}

void pushDecodedCommand(lua_State *L, CallContext &cc, int cmdIdx,
                        std::optional<std::string_view> forcedKind) {
  if (cc.commands.size() >= cc.maxCommands) {
    cc.commandError = Error("SCRIPT_ERROR", "Command budget exceeded", cc.scriptId);
    cc.commandErrorIsGuest = true;
    luaL_error(L, "Command budget exceeded");
  }
  std::string errMsg;
  try {
    ScriptValuePtr emitData;
    auto decoded = decodeCommand(L, cmdIdx, cc.is2D, cc.scriptId, forcedKind,
                                 cc.populateOpaqueState, &emitData);
    const std::size_t cmdIndex = cc.commands.size();
    cc.commands.push_back(std::move(decoded));
    if (emitData) {
      cc.emitDataValues.emplace_back(cmdIndex, std::move(emitData));
    }
    return;
  } catch (const GuestError &failure) {
    cc.commandError = static_cast<const Error &>(failure);
    cc.commandErrorIsGuest = true;
    errMsg = failure.what();
  } catch (const Error &err) {
    if (err.code == "resource_limit") {
      cc.commandError = err;
      cc.commandErrorIsGuest = false;
    } else {
      cc.commandError =
          Error("SCRIPT_ERROR", std::string("Invalid script command: ") + err.what(), cc.scriptId);
      cc.commandErrorIsGuest = true;
    }
    errMsg = err.what();
  } catch (const std::exception &err) {
    cc.commandError = Error("SCRIPT_ERROR", err.what(), cc.scriptId);
    cc.commandErrorIsGuest = true;
    errMsg = err.what();
  }
  luaL_error(L, "%s", errMsg.c_str());
}

int nativeCommand(lua_State *L) {
  auto *cc = activeCallContext(L);
  if (lua_gettop(L) < 1) {
    cc->commandError =
        Error("SCRIPT_ERROR", "Invalid script command: Expected object", cc->scriptId);
    cc->commandErrorIsGuest = true;
    luaL_error(L, "Invalid script command: Expected object");
  }
  pushDecodedCommand(L, *cc, 1, std::nullopt);
  return 0;
}

int nativeWorldQuery(lua_State *L) {
  auto *cc = activeCallContext(L);
  if (lua_gettop(L) < 1) {
    cc->commandError =
        Error("SCRIPT_ERROR", "Invalid script command: Expected object", cc->scriptId);
    cc->commandErrorIsGuest = true;
    luaL_error(L, "Invalid script command: Expected object");
  }
  pushDecodedCommand(L, *cc, 1, std::string_view("query"));
  return 0;
}

int nativeLog(lua_State *L) {
  auto *cc = activeCallContext(L);
  if (cc->logs.size() >= 64) {
    luaL_error(L, "Log budget exceeded");
  }
  const int nargs = lua_gettop(L);
  std::string out;
  out.reserve(64);
  out.push_back('[');
  JsonSerializeOpts opts;
  opts.maxBytes = 4096;
  opts.maxDepth = kMaxJsonDepth;
  opts.strictState = false;
  opts.allowNilAsNull = true;
  opts.scriptId = cc->scriptId;
  std::vector<const void *> ancestors;
  std::string errMsg;
  try {
    for (int i = 1; i <= nargs; ++i) {
      if (i > 1) {
        out.push_back(',');
      }
      serializeLuaValueImpl(L, i, out, opts, 0, ancestors);
      if (out.size() > 4096) {
        errMsg = "Log byte budget exceeded";
        break;
      }
    }
    if (errMsg.empty()) {
      out.push_back(']');
      if (out.size() > 4096) {
        errMsg = "Log byte budget exceeded";
      } else {
        cc->logs.push_back(std::move(out));
        return 0;
      }
    }
  } catch (const Error &e) {
    errMsg = (e.code == "SCRIPT_LIMIT") ? "Log byte budget exceeded" : e.what();
  } catch (const std::exception &e) {
    errMsg = e.what();
  }
  luaL_error(L, "%s", errMsg.c_str());
}

void scheduleTimer(lua_State *L, bool repeat) {
  auto *cc = activeCallContext(L);
  if (lua_gettop(L) < 2 || lua_type(L, 1) != LUA_TNUMBER || lua_type(L, 2) != LUA_TSTRING) {
    luaL_error(L, "Invalid timer");
  }
  const double ticks = lua_tonumber(L, 1);
  if (!std::isfinite(ticks) || std::floor(ticks) != ticks || ticks < 1.0 || ticks > 1000000.0) {
    luaL_error(L, "Invalid timer");
  }
  std::size_t nameLen = 0;
  const char *namePtr = lua_tolstring(L, 2, &nameLen);
  const std::string name(namePtr ? namePtr : "", nameLen);
  if (!isValidUtf8(name) || utf16Length(name) > 128) {
    luaL_error(L, "Invalid timer");
  }
  cc->timers.erase(std::remove_if(cc->timers.begin(), cc->timers.end(),
                                  [&](const TimerEntry &entry) { return entry.name == name; }),
                   cc->timers.end());
  if (cc->timers.size() >= cc->maxTimers) {
    luaL_error(L, "Timer budget exceeded");
  }
  const auto delta = static_cast<std::uint64_t>(ticks);
  TimerEntry entry;
  entry.name = name;
  entry.at = cc->tick + delta;
  if (repeat) {
    entry.every = delta;
  }
  cc->timers.push_back(std::move(entry));
}

int nativeAfter(lua_State *L) {
  scheduleTimer(L, false);
  return 0;
}

int nativeEvery(lua_State *L) {
  scheduleTimer(L, true);
  return 0;
}

int nativeCancelTimer(lua_State *L) {
  auto *cc = activeCallContext(L);
  if (lua_gettop(L) >= 1 && lua_type(L, 1) == LUA_TSTRING) {
    std::size_t len = 0;
    const char *ptr = lua_tolstring(L, 1, &len);
    const std::string_view name(ptr ? ptr : "", len);
    cc->timers.erase(std::remove_if(cc->timers.begin(), cc->timers.end(),
                                    [&](const TimerEntry &entry) { return entry.name == name; }),
                     cc->timers.end());
  }
  return 0;
}

// --- Input byte estimation & ctx marshaling ---

std::size_t estimateInputBytes(const ScriptCall &call) {
  std::size_t bytes = 512 + call.dimension.size() + call.entityId.size() + call.behaviorId.size() +
                      call.scriptId.size() + call.sourceDigest.size();
  if (call.stateValue) {
    bytes += call.stateValue->encodedJsonSize(kMaxInputBytes + 1);
  } else {
    bytes += call.state.raw.size();
  }
  if (call.hasPropValues || !call.propValues.empty()) {
    for (const auto &[k, v] : call.propValues) {
      bytes += k.size() + (v ? v->encodedJsonSize(kMaxInputBytes + 1) : 4U) + 8;
    }
  } else {
    for (const auto &[k, v] : call.props) {
      bytes += k.size() + v.raw.size() + 8;
    }
  }
  if (call.hasEventValues || !call.eventValues.empty()) {
    for (const auto &ev : call.eventValues) {
      bytes += (ev ? ev->encodedJsonSize(kMaxInputBytes + 1) : 4U) + 4;
    }
  } else {
    for (const auto &ev : call.events) {
      bytes += ev.raw.size() + 4;
    }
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

void pushContact(lua_State *L, const ContactEvent &c) {
  lua_createtable(L, 0, 8);
  const int idx = lua_gettop(L);
  setTableKind(L, idx, kTableKindObject);
  setFieldString(L, idx, "kind", c.kind);
  setFieldString(L, idx, "a", c.a);
  setFieldString(L, idx, "b", c.b);
  setFieldBool(L, idx, "sensor", c.sensor);
  if (!c.phase.empty()) {
    setFieldString(L, idx, "phase", c.phase);
  }
  if (c.normalX.has_value()) {
    setFieldNumber(L, idx, "normalX", *c.normalX);
  }
  if (c.normalY.has_value()) {
    setFieldNumber(L, idx, "normalY", *c.normalY);
  }
  if (c.normal.has_value()) {
    pushVec3(L, *c.normal, false);
    lua_rawsetfield(L, idx, "normal");
  }
}

void pushCtxTable(lua_State *L, const ScriptCall &call, double effectiveMaxTickMs) {
  lua_createtable(L, 0, 20);
  const int ctxIdx = lua_gettop(L);
  setTableKind(L, ctxIdx, kTableKindObject);

  setFieldString(L, ctxIdx, "dimension", call.dimension);
  setFieldString(L, ctxIdx, "entityId", call.entityId);
  setFieldString(L, ctxIdx, "behaviorId", call.behaviorId);
  setFieldNumber(L, ctxIdx, "tick", static_cast<double>(call.tick));
  setFieldNumber(L, ctxIdx, "rngState", static_cast<double>(call.rngState));
  if (!call.scriptId.empty()) {
    setFieldString(L, ctxIdx, "scriptId", call.scriptId);
  }

  // camera
  {
    lua_createtable(L, 0, call.camera.valid ? 9 : 0);
    const int camIdx = lua_gettop(L);
    setTableKind(L, camIdx, kTableKindObject);
    if (call.camera.valid) {
      pushVec3(L, call.camera.position, false);
      lua_rawsetfield(L, camIdx, "position");
      pushVec3(L, call.camera.target, false);
      lua_rawsetfield(L, camIdx, "target");
      pushVec3(L, call.camera.up, false);
      lua_rawsetfield(L, camIdx, "up");
      pushVec3(L, call.camera.forward, false);
      lua_rawsetfield(L, camIdx, "forward");
      setFieldNumber(L, camIdx, "fov", call.camera.fov);
      setFieldNumber(L, camIdx, "near", call.camera.near);
      setFieldNumber(L, camIdx, "far", call.camera.far);
      setFieldNumber(L, camIdx, "yaw", call.camera.yaw);
      setFieldNumber(L, camIdx, "pitch", call.camera.pitch);
    }
    lua_rawsetfield(L, ctxIdx, "camera");
  }

  // state (direct ScriptValue path -> zero JSON parses)
  if (call.stateValue) {
    pushScriptValue(L, *call.stateValue, false);
  } else if (call.state.isEmptyObject()) {
    lua_newtable(L);
    setTableKind(L, -1, kTableKindObject);
  } else {
    pushOpaqueJsonToLua(L, call.state, false);
  }
  lua_rawsetfield(L, ctxIdx, "state");

  // props (detached mutable copies; direct ScriptValue path -> zero JSON parses)
  if (call.hasPropValues || !call.propValues.empty()) {
    pushScriptValueMap(L, call.propValues, false);
  } else {
    pushOpaqueMap(L, call.props, false);
  }
  lua_rawsetfield(L, ctxIdx, "props");

  // events (1-based array of detached mutable copies; direct ScriptValue path -> zero JSON parses)
  if (call.hasEventValues || !call.eventValues.empty()) {
    lua_createtable(L, static_cast<int>(call.eventValues.size()), 0);
    const int evIdx = lua_gettop(L);
    setTableKind(L, evIdx, kTableKindArray);
    for (std::size_t i = 0; i < call.eventValues.size(); ++i) {
      if (call.eventValues[i]) {
        pushScriptValue(L, *call.eventValues[i], false);
      } else {
        lua_pushlightuserdata(L, kNullSentinel);
      }
      lua_rawseti(L, evIdx, static_cast<int>(i + 1));
    }
    lua_rawsetfield(L, ctxIdx, "events");
  } else {
    lua_createtable(L, static_cast<int>(call.events.size()), 0);
    const int evIdx = lua_gettop(L);
    setTableKind(L, evIdx, kTableKindArray);
    for (std::size_t i = 0; i < call.events.size(); ++i) {
      pushOpaqueJsonToLua(L, call.events[i], false);
      lua_rawseti(L, evIdx, static_cast<int>(i + 1));
    }
    lua_rawsetfield(L, ctxIdx, "events");
  }

  // queryResults (1-based array)
  {
    lua_createtable(L, static_cast<int>(call.queryResults.size()), 0);
    const int qrArrIdx = lua_gettop(L);
    setTableKind(L, qrArrIdx, kTableKindArray);
    for (std::size_t i = 0; i < call.queryResults.size(); ++i) {
      const auto &qr = call.queryResults[i];
      lua_createtable(L, 0, 8);
      const int qIdx = lua_gettop(L);
      setTableKind(L, qIdx, kTableKindObject);
      setFieldString(L, qIdx, "queryId", qr.queryId);
      setFieldBool(L, qIdx, "hit", qr.hit);
      if (!qr.ownerId.empty()) {
        setFieldString(L, qIdx, "ownerId", qr.ownerId);
      }
      if (qr.entityId.has_value()) {
        setFieldString(L, qIdx, "entityId", *qr.entityId);
      }
      if (qr.fraction.has_value()) {
        setFieldNumber(L, qIdx, "fraction", *qr.fraction);
      }
      if (qr.distance.has_value()) {
        setFieldNumber(L, qIdx, "distance", *qr.distance);
      }
      if (qr.position.has_value()) {
        if (const auto *p3 = std::get_if<Vec3>(&*qr.position)) {
          pushVec3(L, *p3, false);
        } else {
          pushVec2(L, std::get<schema::NativeGame2dVector>(*qr.position), false);
        }
        lua_rawsetfield(L, qIdx, "position");
      }
      if (qr.normal.has_value()) {
        if (const auto *n3 = std::get_if<Vec3>(&*qr.normal)) {
          pushVec3(L, *n3, false);
        } else {
          pushVec2(L, std::get<schema::NativeGame2dVector>(*qr.normal), false);
        }
        lua_rawsetfield(L, qIdx, "normal");
      }
      lua_rawseti(L, qrArrIdx, static_cast<int>(i + 1));
    }
    lua_rawsetfield(L, ctxIdx, "queryResults");
  }

  // input (TickInput)
  {
    lua_createtable(L, 0, 6);
    const int inIdx = lua_gettop(L);
    setTableKind(L, inIdx, kTableKindObject);
    for (const auto &[k, v] : call.input.extras) {
      lua_pushlstring(L, k.data(), k.size());
      pushOpaqueJsonToLua(L, v, false);
      lua_rawset(L, inIdx);
    }
    if (call.input.move.has_value()) {
      if (const auto *v3 = std::get_if<Vec3>(&*call.input.move)) {
        pushVec3(L, *v3, false);
      } else {
        pushVec2(L, std::get<schema::NativeGame2dVector>(*call.input.move), false);
      }
      lua_rawsetfield(L, inIdx, "move");
    }
    if (call.input.jump) {
      setFieldBool(L, inIdx, "jump", true);
    }
    if (call.input.look.has_value()) {
      pushVec2(L, *call.input.look, false);
      lua_rawsetfield(L, inIdx, "look");
    }
    if (!call.input.actions.empty()) {
      lua_createtable(L, 0, static_cast<int>(call.input.actions.size()));
      const int actIdx = lua_gettop(L);
      setTableKind(L, actIdx, kTableKindObject);
      for (const auto &[k, v] : call.input.actions) {
        lua_pushlstring(L, k.data(), k.size());
        lua_pushboolean(L, v ? 1 : 0);
        lua_rawset(L, actIdx);
      }
      lua_rawsetfield(L, inIdx, "actions");
    }
    if (!call.input.loaded.empty()) {
      lua_createtable(L, static_cast<int>(call.input.loaded.size()), 0);
      const int ldIdx = lua_gettop(L);
      setTableKind(L, ldIdx, kTableKindArray);
      for (std::size_t i = 0; i < call.input.loaded.size(); ++i) {
        const auto &e = call.input.loaded[i];
        lua_createtable(L, 0, 3);
        const int eoIdx = lua_gettop(L);
        setTableKind(L, eoIdx, kTableKindObject);
        setFieldString(L, eoIdx, "scope", e.scope);
        setFieldString(L, eoIdx, "slot", e.slot);
        pushOpaqueJsonToLua(L, e.data, false);
        lua_rawsetfield(L, eoIdx, "data");
        lua_rawseti(L, ldIdx, static_cast<int>(i + 1));
      }
      lua_rawsetfield(L, inIdx, "loaded");
    }
    if (call.hasMultiplayerInput) {
      setFieldBool(L, inIdx, "jumpEdge", call.inputJumpEdge);
      if (!call.inputActionEdges.empty()) {
        lua_createtable(L, 0, static_cast<int>(call.inputActionEdges.size()));
        const int edgeIdx = lua_gettop(L);
        setTableKind(L, edgeIdx, kTableKindObject);
        for (const auto &[k, v] : call.inputActionEdges) {
          lua_pushlstring(L, k.data(), k.size());
          lua_pushboolean(L, v ? 1 : 0);
          lua_rawset(L, edgeIdx);
        }
        lua_rawsetfield(L, inIdx, "actionEdges");
      }
      if (!call.inputJustPressed.empty() && !call.input.extras.contains("justPressed")) {
        pushStringArray(L, call.inputJustPressed, false);
        lua_rawsetfield(L, inIdx, "justPressed");
      }
    }
    lua_rawsetfield(L, ctxIdx, "input");
  }

  // player (owning player metadata for multiplayer owned entities; zero hot-path JSON)
  if (call.ownerPlayerId != kNoPlayerId) {
    lua_createtable(L, 0, 4);
    const int pIdx = lua_gettop(L);
    setTableKind(L, pIdx, kTableKindObject);
    setFieldInt64(L, pIdx, "playerId", static_cast<std::int64_t>(call.ownerPlayerId));
    setFieldInt64(L, pIdx, "slot", static_cast<std::int64_t>(call.ownerSpawnSlot));
    setFieldString(L, pIdx, "entityId", call.entityId);
    if (!call.ownerTeam.empty()) {
      setFieldString(L, pIdx, "team", call.ownerTeam);
    }
    lua_rawsetfield(L, ctxIdx, "player");
  }

  // limits
  {
    lua_createtable(L, 0, 4);
    const int limIdx = lua_gettop(L);
    setTableKind(L, limIdx, kTableKindObject);
    setFieldInt64(L, limIdx, "maxCommands", call.limits.maxCommands);
    setFieldNumber(L, limIdx, "maxTickMs", effectiveMaxTickMs);
    setFieldInt64(L, limIdx, "maxStateBytes", call.limits.maxStateBytes);
    setFieldInt64(L, limIdx, "maxTimers", call.limits.maxTimers);
    lua_rawsetfield(L, ctxIdx, "limits");
  }

  // world (frozen)
  {
    lua_createtable(L, 0, 2);
    const int wIdx = lua_gettop(L);
    setTableKind(L, wIdx, kTableKindObject);
    lua_pushcfunction(L, &nativeWorldGet, "world.get");
    lua_rawsetfield(L, wIdx, "get");
    lua_pushcfunction(L, &nativeWorldQuery, "world.query");
    lua_rawsetfield(L, wIdx, "query");
    lua_setreadonly(L, wIdx, 1);
    lua_rawsetfield(L, ctxIdx, "world");
  }

  // helpers on ctx
  lua_pushcfunction(L, &nativeMathRandom, "random");
  lua_rawsetfield(L, ctxIdx, "random");
  lua_pushcfunction(L, &nativeCommand, "command");
  lua_rawsetfield(L, ctxIdx, "command");
  lua_pushcfunction(L, &nativeLog, "log");
  lua_rawsetfield(L, ctxIdx, "log");
  lua_pushlightuserdata(L, kNullSentinel);
  lua_rawsetfield(L, ctxIdx, "null");
  lua_pushcfunction(L, &nativeArray, "array");
  lua_rawsetfield(L, ctxIdx, "array");
  lua_pushcfunction(L, &nativeObject, "object");
  lua_rawsetfield(L, ctxIdx, "object");
  lua_pushcfunction(L, &nativeSortedKeys, "sortedKeys");
  lua_rawsetfield(L, ctxIdx, "sortedKeys");
}

// --- Bounded LRU Bytecode Cache ---

class BytecodeCache {
public:
  const std::string *find(const ScriptCacheKey &key) {
    const auto it = index_.find(key);
    if (it == index_.end()) {
      return nullptr;
    }
    lru_.splice(lru_.begin(), lru_, it->second);
    return &it->second->second;
  }

  void insert(const ScriptCacheKey &key, std::string bytecode) {
    if (bytecode.size() > kMaxBytecodeCacheBytes) {
      return;
    }
    const auto existing = index_.find(key);
    if (existing != index_.end()) {
      totalBytes_ -= existing->second->second.size();
      existing->second->second = std::move(bytecode);
      totalBytes_ += existing->second->second.size();
      lru_.splice(lru_.begin(), lru_, existing->second);
      return;
    }
    while (!lru_.empty() && (index_.size() >= kMaxBytecodeEntries ||
                             totalBytes_ + bytecode.size() > kMaxBytecodeCacheBytes)) {
      const auto &back = lru_.back();
      totalBytes_ -= back.second.size();
      index_.erase(back.first);
      lru_.pop_back();
    }
    totalBytes_ += bytecode.size();
    lru_.emplace_front(key, std::move(bytecode));
    index_.emplace(lru_.front().first, lru_.begin());
  }

  void clear() noexcept {
    index_.clear();
    lru_.clear();
    totalBytes_ = 0;
  }

private:
  using EntryList = std::list<std::pair<ScriptCacheKey, std::string>>;
  EntryList lru_;
  std::unordered_map<ScriptCacheKey, EntryList::iterator, ScriptCacheKeyHash> index_;
  std::size_t totalBytes_ = 0;
};

struct LuauCodeGenStats {
  std::uint64_t compiledFunctions = 0;
  std::uint64_t compiledCodeBytes = 0;
  std::uint64_t executedCalls = 0;
};

struct TemplateCacheKey {
  ScriptCacheKey cacheKey;
  std::string scriptId;
  std::size_t hashValue = 0;

  static TemplateCacheKey make(ScriptCacheKey key, std::string_view id) {
    TemplateCacheKey out;
    out.cacheKey = std::move(key);
    out.scriptId.assign(id);
    std::uint64_t h = static_cast<std::uint64_t>(out.cacheKey.hashValue);
    h ^= 0x9e3779b97f4a7c15ULL;
    for (const char ch : out.scriptId) {
      h ^= static_cast<std::uint64_t>(static_cast<unsigned char>(ch));
      h *= 1099511628211ULL;
    }
    out.hashValue = static_cast<std::size_t>(h);
    return out;
  }

  bool operator==(const TemplateCacheKey &other) const noexcept {
    return hashValue == other.hashValue && scriptId == other.scriptId && cacheKey == other.cacheKey;
  }
};

struct TemplateCacheKeyHash {
  std::size_t operator()(const TemplateCacheKey &key) const noexcept { return key.hashValue; }
};

struct TemplateEntry {
  int closureRef = LUA_NOREF;
  bool codeGenBound = false;
};

class TemplateCache {
public:
  const TemplateEntry *find(const TemplateCacheKey &key) {
    const auto it = index_.find(key);
    if (it == index_.end()) {
      return nullptr;
    }
    lru_.splice(lru_.begin(), lru_, it->second);
    return &it->second->second;
  }

  const TemplateEntry &insert(lua_State *L, const TemplateCacheKey &key, TemplateEntry entry) {
    const auto existing = index_.find(key);
    if (existing != index_.end()) {
      if (existing->second->second.closureRef != LUA_NOREF) {
        lua_unref(L, existing->second->second.closureRef);
      }
      existing->second->second = entry;
      lru_.splice(lru_.begin(), lru_, existing->second);
      return existing->second->second;
    }
    while (!lru_.empty() && index_.size() >= kMaxBytecodeEntries) {
      const auto &back = lru_.back();
      if (back.second.closureRef != LUA_NOREF) {
        lua_unref(L, back.second.closureRef);
      }
      index_.erase(back.first);
      lru_.pop_back();
    }
    lru_.emplace_front(key, entry);
    index_.emplace(lru_.front().first, lru_.begin());
    return lru_.front().second;
  }

  void clear(lua_State *L) noexcept {
    if (L) {
      for (const auto &entry : lru_) {
        if (entry.second.closureRef != LUA_NOREF) {
          lua_unref(L, entry.second.closureRef);
        }
      }
    }
    index_.clear();
    lru_.clear();
  }

private:
  using EntryList = std::list<std::pair<TemplateCacheKey, TemplateEntry>>;
  EntryList lru_;
  std::unordered_map<TemplateCacheKey, EntryList::iterator, TemplateCacheKeyHash> index_;
};

// --- Hardened Base Luau VM ---

struct LuauEngine {
  LuauMemoryBudget memBudget;
  Budget budget;
  lua_State *baseL = nullptr;
  std::size_t baselineBytes = 0;
  bool codeGenActive = false;
  std::uint64_t codeGenCodeBytes = 0;
  BytecodeCache bytecodeCache;
  TemplateCache templateCache;

  explicit LuauEngine(bool enableCodeGen) {
    memBudget.limit = std::numeric_limits<std::size_t>::max();
    baseL = lua_newstate(&boundedLuauAlloc, &memBudget);
    if (!baseL) {
      throw Error("SCRIPT_LIMIT", "Cannot allocate Luau script runtime");
    }

#if defined(GAME_LUAU_HAS_CODEGEN) && GAME_LUAU_HAS_CODEGEN == 1
    if (enableCodeGen && Luau::CodeGen::isSupported()) {
      Luau::CodeGen::create(baseL, kLuauCodeGenBlockSize, kMaxLuauCodeGenBytes, nullptr, nullptr);
      codeGenActive = Luau::CodeGen::isNativeExecutionEnabled(baseL);
    }
#else
    (void)enableCodeGen;
#endif

    luaL_openlibs(baseL);

    // Explicitly strip unsafe / non-deterministic globals before sandboxing.
    constexpr std::array<const char *, 17> kBlockedGlobals = {
        "io",         "os",       "package",        "require", "dofile",  "loadfile",
        "loadstring", "debug",    "collectgarbage", "gcinfo",  "getfenv", "setfenv",
        "coroutine",  "newproxy", "print",          "_G",      "buffer",
    };
    for (const char *name : kBlockedGlobals) {
      lua_pushnil(baseL);
      lua_setglobal(baseL, name);
    }

    // Replace math.random with deterministic LCG and remove math.randomseed.
    lua_getglobal(baseL, "math");
    if (lua_istable(baseL, -1)) {
      lua_pushnil(baseL);
      lua_setfield(baseL, -2, "randomseed");
      lua_pushcfunction(baseL, &nativeMathRandom, "math.random");
      lua_setfield(baseL, -2, "random");
    }
    lua_pop(baseL, 1);

    // Install approved host globals before locking base globals.
    lua_pushcfunction(baseL, &nativeCommand, "command");
    lua_setglobal(baseL, "command");
    lua_pushcfunction(baseL, &nativeLog, "log");
    lua_setglobal(baseL, "log");
    lua_pushcfunction(baseL, &nativeAfter, "after");
    lua_setglobal(baseL, "after");
    lua_pushcfunction(baseL, &nativeEvery, "every");
    lua_setglobal(baseL, "every");
    lua_pushcfunction(baseL, &nativeCancelTimer, "cancelTimer");
    lua_setglobal(baseL, "cancelTimer");
    lua_pushlightuserdata(baseL, kNullSentinel);
    lua_setglobal(baseL, "null");
    lua_pushcfunction(baseL, &nativeArray, "array");
    lua_setglobal(baseL, "array");
    lua_pushcfunction(baseL, &nativeObject, "object");
    lua_setglobal(baseL, "object");
    lua_pushcfunction(baseL, &nativeSortedKeys, "sortedKeys");
    lua_setglobal(baseL, "sortedKeys");

    // Weak-keyed table-kind registry table (for lossless empty [] vs {} tagging).
    lua_newtable(baseL);
    lua_newtable(baseL);
    lua_pushliteral(baseL, "k");
    lua_setfield(baseL, -2, "__mode");
    lua_setreadonly(baseL, -1, 1);
    lua_setmetatable(baseL, -2);
    lua_rawsetp(baseL, LUA_REGISTRYINDEX, &kTableKindRegistryKey);

    luaL_sandbox(baseL);

    lua_Callbacks *cb = lua_callbacks(baseL);
    cb->userdata = &budget;
    cb->interrupt = &luauInterruptCallback;

    lua_gc(baseL, LUA_GCCOLLECT, 0);
    baselineBytes = memBudget.used;
    memBudget.limit = baselineBytes + kGuestMemoryBytes;
  }

  ~LuauEngine() {
    if (baseL) {
      budget.active = false;
      memBudget.limit = std::numeric_limits<std::size_t>::max();
      templateCache.clear(baseL);
      lua_close(baseL);
      baseL = nullptr;
    }
  }

  LuauEngine(const LuauEngine &) = delete;
  LuauEngine &operator=(const LuauEngine &) = delete;
};

// Create an isolated child thread with a locked _ENV metatable guarding undeclared global writes.
lua_State *createIsolatedCallThread(lua_State *baseL) {
  lua_State *callL = lua_newthread(baseL);
  luaL_sandboxthread(callL);

  // Replace sandboxthread's metatable with a locked metatable forbidding global writes.
  lua_newtable(callL); // new _ENV
  lua_newtable(callL); // metatable
  lua_pushvalue(baseL, LUA_GLOBALSINDEX);
  lua_xmove(baseL, callL, 1);
  lua_setfield(callL, -2, "__index");
  lua_pushcfunction(callL, &forbidGlobalWrite, "forbidGlobalWrite");
  lua_setfield(callL, -2, "__newindex");
  lua_pushliteral(callL, "locked");
  lua_setfield(callL, -2, "__metatable");
  lua_setreadonly(callL, -1, 1);
  lua_setmetatable(callL, -2);
  lua_setreadonly(callL, -1, 1);
  lua_replace(callL, LUA_GLOBALSINDEX);
  lua_setsafeenv(callL, LUA_GLOBALSINDEX, 1);

  return callL;
}

std::string compileLuauSource(const std::string &source) {
  static constexpr const char *kDisabledBuiltins[] = {
      "math.random",    "buffer.readi8",   "buffer.readu8",   "buffer.writei8",  "buffer.writeu8",
      "buffer.readi16", "buffer.readu16",  "buffer.writei16", "buffer.writeu16", "buffer.readi32",
      "buffer.readu32", "buffer.writei32", "buffer.writeu32", "buffer.readf32",  "buffer.writef32",
      "buffer.readf64", "buffer.writef64", nullptr,
  };
  Luau::CompileOptions opts;
  opts.optimizationLevel = 2;
  opts.debugLevel = 1;
  opts.disabledBuiltins = kDisabledBuiltins;
  return Luau::compile(source, opts);
}

ScriptResult executeLuau(LuauEngine &engine, const ScriptCacheKey &cacheKey, const ScriptCall &call,
                         bool validateOnly, const ScriptWorld *world, double effectiveMaxTickMs,
                         std::uint64_t tickRemainingInterrupts, std::uint64_t &outInterrupts,
                         bool &outWatchdogTriggered, ValidatedProgram *outProgram,
                         ScriptHotPathStats *hotPathStats, LuauCodeGenStats *codeGenStats) {
  outInterrupts = 0;
  outWatchdogTriggered = false;

  const std::string &source = call.source;
  const std::string scriptId =
      !call.scriptId.empty() ? call.scriptId
                             : (!call.behaviorId.empty() ? call.behaviorId : std::string("script"));
  if (source.empty() || source.size() > kMaxSourceBytes) {
    throw Error("SCRIPT_LIMIT", "Script source is empty or exceeds source budget", scriptId);
  }
  if (!validateOnly) {
    if (call.dimension != "2d" && call.dimension != "3d") {
      throw GuestError{Error("SCRIPT_ERROR", "Unsupported script dimension", scriptId)};
    }
    if (estimateInputBytes(call) > kMaxInputBytes) {
      throw Error("SCRIPT_LIMIT", "Script input exceeds byte budget", scriptId);
    }
  }

  lua_State *baseL = engine.baseL;
  const int savedBaseTop = lua_gettop(baseL);

  // Reclaim dead child threads periodically so long runs never drift toward the 16 MiB guest cap.
  if (engine.memBudget.used > engine.baselineBytes + (kGuestMemoryBytes / 2)) {
    engine.budget.active = false;
    engine.memBudget.limit = std::numeric_limits<std::size_t>::max();
    lua_gc(baseL, LUA_GCCOLLECT, 0);
  }

  engine.memBudget.oomHit = false;
  engine.memBudget.limit = engine.baselineBytes + kGuestMemoryBytes;

  auto &budget = engine.budget;
  budget = Budget{};
  budget.maxInterrupts = scriptInterruptBudgetForMs(effectiveMaxTickMs);
  budget.tickRemainingInterrupts = tickRemainingInterrupts;

  // RAII guard ensures child thread is popped off baseL, budget disabled, and threaddata cleared.
  lua_State *callL = nullptr;
  struct CallThreadGuard {
    lua_State *baseL = nullptr;
    lua_State **callLPtr = nullptr;
    int savedTop = 0;
    Budget *budget = nullptr;
    ~CallThreadGuard() noexcept {
      if (budget) {
        budget->active = false;
      }
      if (callLPtr && *callLPtr) {
        lua_setthreaddata(*callLPtr, nullptr);
      }
      if (baseL) {
        lua_settop(baseL, savedTop);
      }
    }
  } threadGuard{baseL, &callL, savedBaseTop, &budget};

  CallContext callCtx;
  callCtx.world = world;
  callCtx.hotPathStats = hotPathStats;
  callCtx.is2D = call.dimension == "2d";
  callCtx.validateOnly = validateOnly;
  callCtx.populateOpaqueState = call.populateOpaqueState;
  callCtx.tick = call.tick;
  callCtx.rng = call.rngState;
  callCtx.scriptId = scriptId;
  callCtx.currentHook = "source";
  callCtx.maxCommands = static_cast<std::size_t>(std::clamp(call.limits.maxCommands, 1, 1024));
  // Honor maxTimers == 0 strictly (no JS falsy || 32 quirk).
  callCtx.maxTimers = static_cast<std::size_t>(std::clamp(call.limits.maxTimers, 0, 128));
  callCtx.timers = call.timers;

  auto reportFailure = [&](int status, std::string rawMessage) -> void {
    outInterrupts = budget.interrupts;
    if (budget.cancelled) {
      throw Error("CANCELLED", "Script cancelled", scriptId);
    }
    if (budget.watchdogExceeded) {
      outWatchdogTriggered = true;
      throw withDetails(Error("SCRIPT_LIMIT", "Script outer watchdog timeout exceeded", scriptId),
                        buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call,
                                            "Script outer watchdog timeout exceeded"));
    }
    if (budget.tickExceeded) {
      throw Error("SCRIPT_LIMIT", "Total script phase budget exceeded");
    }
    if (budget.exceeded) {
      throw withDetails(Error("SCRIPT_LIMIT", "Script call budget exceeded", scriptId),
                        buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call,
                                            "Script call budget exceeded"));
    }
    if (status == LUA_ERRMEM || engine.memBudget.oomHit) {
      throw withDetails(Error("SCRIPT_LIMIT", "Script memory limit exceeded", scriptId),
                        buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call,
                                            "Script memory limit exceeded"));
    }
    if (callCtx.commandError.has_value()) {
      Error err = std::move(*callCtx.commandError);
      if (callCtx.commandErrorIsGuest) {
        if (!err.hasDetails()) {
          err.details = schema::OpaqueJson{buildDiagnosticJson(
              callCtx.currentHook, scriptId, effectiveMaxTickMs, call, err.what())};
        }
        throw GuestError{std::move(err)};
      }
      throw Error(std::move(err));
    }
    if (status == LUA_YIELD) {
      throw GuestError{
          withDetails(Error("SCRIPT_ERROR", "Yielding is unsupported in game scripts", scriptId),
                      buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call,
                                          "Yielding is unsupported in game scripts"))};
    }
    if (rawMessage.empty()) {
      rawMessage = "Luau script error";
    }
    throw GuestError{withDetails(
        Error("SCRIPT_ERROR", rawMessage, scriptId),
        buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call, rawMessage))};
  };

  auto checkPostPcall = [&](int status) {
    budget.active = false;
    outInterrupts = budget.interrupts;

    if (status != LUA_OK) {
      std::string msg;
      if (lua_gettop(callL) > 0) {
        std::size_t len = 0;
        const char *ptr = lua_tolstring(callL, -1, &len);
        if (ptr) {
          msg.assign(ptr, std::min<std::size_t>(len, 4096));
        }
        lua_pop(callL, 1);
      }
      reportFailure(status, std::move(msg));
    }

    // Even if guest wrapped an error/limit inside pcall(), host limits and command errors still
    // win.
    if (budget.cancelled || budget.watchdogExceeded || budget.tickExceeded || budget.exceeded ||
        engine.memBudget.oomHit || callCtx.commandError.has_value()) {
      reportFailure(LUA_ERRRUN, "");
    }
  };

  // Look up (or compile, load, and CodeGen-compile) the template module closure on baseL.
  const std::string chunkName = "=" + scriptId + ".luau";
  const TemplateCacheKey tplKey = TemplateCacheKey::make(cacheKey, scriptId);
  const TemplateEntry *cachedTemplate = engine.templateCache.find(tplKey);
  bool uncachedClosureOnBase = false;
  if (!cachedTemplate) {
    const std::string *cachedBytecode = engine.bytecodeCache.find(cacheKey);
    std::string freshlyCompiled;
    const std::string *bytecodePtr = cachedBytecode;
    if (!bytecodePtr) {
      freshlyCompiled = compileLuauSource(source);
      bytecodePtr = &freshlyCompiled;
    }

    if (!lua_checkstack(baseL, 4)) {
      throw Error("SCRIPT_LIMIT", "Luau stack exhausted during script load", scriptId);
    }
    const int loadRc =
        luau_load(baseL, chunkName.c_str(), bytecodePtr->data(), bytecodePtr->size(), 0);
    if (loadRc != LUA_OK) {
      std::string msg;
      if (lua_gettop(baseL) > savedBaseTop) {
        std::size_t len = 0;
        const char *ptr = lua_tolstring(baseL, -1, &len);
        if (ptr) {
          msg.assign(ptr, std::min<std::size_t>(len, 4096));
        }
        lua_pop(baseL, 1);
      }
      if (engine.memBudget.oomHit) {
        reportFailure(LUA_ERRMEM, "Script memory limit exceeded");
      }
      throw GuestError{withDetails(Error("SCRIPT_ERROR", "Luau compile error: " + msg, scriptId),
                                   buildDiagnosticJson("source", scriptId, effectiveMaxTickMs, call,
                                                       "Luau compile error: " + msg))};
    }

    // Insert bytecode into trusted cache ONLY after luau_load succeeded cleanly.
    if (!cachedBytecode) {
      engine.bytecodeCache.insert(cacheKey, std::move(freshlyCompiled));
    }

    bool codeGenBound = false;
#if defined(GAME_LUAU_HAS_CODEGEN) && GAME_LUAU_HAS_CODEGEN == 1
    if (engine.codeGenActive && engine.codeGenCodeBytes < kMaxLuauCodeGenBytes) {
      Luau::CodeGen::CompilationOptions cgOptions;
      cgOptions.flags = Luau::CodeGen::CodeGen_ColdFunctions;
      Luau::CodeGen::CompilationStats cgStats{};
      const Luau::CodeGen::CompilationResult cgResult =
          Luau::CodeGen::compile(baseL, -1, cgOptions, &cgStats);
      if (cgResult.result == Luau::CodeGen::CodeGenCompilationResult::Success &&
          cgStats.functionsBound > 0) {
        codeGenBound = true;
        const std::uint64_t addedBytes = static_cast<std::uint64_t>(cgStats.nativeCodeSizeBytes) +
                                         static_cast<std::uint64_t>(cgStats.nativeDataSizeBytes);
        engine.codeGenCodeBytes += addedBytes;
        if (codeGenStats) {
          codeGenStats->compiledFunctions += static_cast<std::uint64_t>(cgStats.functionsCompiled);
          codeGenStats->compiledCodeBytes = engine.codeGenCodeBytes;
        }
      }
    }
#endif

    // Cache template closure in registry when ample guest memory headroom exists; otherwise move
    // directly into callL to avoid risking an unprotected registry growth OOM.
    if (engine.memBudget.used < engine.baselineBytes + (kGuestMemoryBytes / 2)) {
      const int ref = lua_ref(baseL, -1);
      lua_pop(baseL, 1);
      cachedTemplate =
          &engine.templateCache.insert(baseL, tplKey, TemplateEntry{ref, codeGenBound});
    } else {
      uncachedClosureOnBase = true;
    }
  }

  callL = createIsolatedCallThread(baseL);
  lua_setthreaddata(callL, &callCtx);

  if (uncachedClosureOnBase) {
    // baseL stack: [..., closure, callL]. Move closure to callL and remove original slot.
    lua_pushvalue(baseL, -2);
    lua_xmove(baseL, callL, 1);
    lua_remove(baseL, -2);
  } else {
    lua_getref(callL, cachedTemplate->closureRef);
  }
  // Clone template closure with callL's isolated read-only _ENV while sharing its compiled Proto*.
  lua_clonefunction(callL, -1);
  lua_remove(callL, -2);

  // Execute the module chunk fresh to obtain the behavior function or lifecycle table.
  budget.active = true;
  const int chunkRc = lua_pcall(callL, 0, 1, 0);
  checkPostPcall(chunkRc);

  const int behaviorIdx = lua_gettop(callL);
  const bool isCallable = lua_isfunction(callL, behaviorIdx);
  const bool isTable = lua_istable(callL, behaviorIdx);
  if (!isCallable && !isTable) {
    throw GuestError{withDetails(
        Error("SCRIPT_ERROR", "Behavior must be a function or lifecycle object", scriptId),
        buildDiagnosticJson("source", scriptId, effectiveMaxTickMs, call,
                            "Behavior must be a function or lifecycle object"))};
  }

  // Validate all 10 known lifecycle hook types on both validateSource and invokeTyped.
  ValidatedProgram program;
  program.language = ScriptLanguage::Luau;
  program.isCallable = isCallable;
  if (isTable) {
    auto checkHook = [&](const char *hookName) -> bool {
      lua_rawgetfield(callL, behaviorIdx, hookName);
      const int tp = lua_type(callL, -1);
      lua_pop(callL, 1);
      if (tp != LUA_TNIL && tp != LUA_TFUNCTION) {
        const std::string msg = std::string("Hook ") + hookName + " must be a function";
        throw GuestError{
            withDetails(Error("SCRIPT_ERROR", msg, scriptId),
                        buildDiagnosticJson("source", scriptId, effectiveMaxTickMs, call, msg))};
      }
      return tp == LUA_TFUNCTION;
    };
    program.hasOnStart = checkHook("onStart");
    program.hasOnSceneEnter = checkHook("onSceneEnter");
    program.hasOnTriggerEnter = checkHook("onTriggerEnter");
    program.hasOnTriggerExit = checkHook("onTriggerExit");
    program.hasOnContact = checkHook("onContact");
    program.hasOnEvent = checkHook("onEvent");
    program.hasOnFixedUpdate = checkHook("onFixedUpdate");
    program.hasOnUpdate = checkHook("onUpdate");
    program.hasOnLateUpdate = checkHook("onLateUpdate");
    program.hasOnDestroy = checkHook("onDestroy");
    (void)checkHook("onPlayerJoin");
    (void)checkHook("onPlayerLeave");
    (void)checkHook("onPlayerResume");
  }

  if (validateOnly) {
    if (outProgram) {
      *outProgram = program;
    }
    return ScriptResult{};
  }

  // Build ctx table on stack.
  pushCtxTable(callL, call, effectiveMaxTickMs);
  const int ctxIdx = lua_gettop(callL);

  auto acceptResult = [&](int retIdx) {
    const int tp = lua_type(callL, retIdx);
    if (tp == LUA_TNIL) {
      return;
    }
    if (tp != LUA_TTABLE) {
      const std::string msg = "Behavior result must be an object";
      throw GuestError{withDetails(
          Error("SCRIPT_ERROR", msg, scriptId),
          buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call, msg))};
    }
    // Distinguish omitting state (ret.state == nil -> keep mutated ctx.state)
    // vs returning state = ctx.null (or any scalar/table -> replace ctx.state).
    lua_rawgetfield(callL, retIdx, "state");
    if (!lua_isnil(callL, -1)) {
      lua_rawsetfield(callL, ctxIdx, "state");
    } else {
      lua_pop(callL, 1);
    }

    lua_rawgetfield(callL, retIdx, "commands");
    if (!lua_isnil(callL, -1)) {
      const int cmdsIdx = lua_gettop(callL);
      std::size_t cmdLen = 0;
      try {
        cmdLen = requireArrayTableLength(callL, cmdsIdx);
      } catch (const Error &) {
        lua_pop(callL, 1);
        const std::string msg = "commands must be an array";
        throw GuestError{withDetails(
            Error("SCRIPT_ERROR", msg, scriptId),
            buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call, msg))};
      }
      for (std::size_t i = 0; i < cmdLen; ++i) {
        if (callCtx.commands.size() >= callCtx.maxCommands) {
          lua_pop(callL, 1);
          const std::string msg = "Command budget exceeded";
          throw GuestError{withDetails(
              Error("SCRIPT_ERROR", msg, scriptId),
              buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call, msg))};
        }
        lua_rawgeti(callL, cmdsIdx, static_cast<int>(i + 1));
        try {
          ScriptValuePtr emitData;
          auto decoded = decodeCommand(callL, -1, callCtx.is2D, scriptId, std::nullopt,
                                       callCtx.populateOpaqueState, &emitData);
          const std::size_t cmdIndex = callCtx.commands.size();
          callCtx.commands.push_back(std::move(decoded));
          if (emitData) {
            callCtx.emitDataValues.emplace_back(cmdIndex, std::move(emitData));
          }
        } catch (const GuestError &) {
          lua_pop(callL, 2);
          throw;
        } catch (const Error &err) {
          lua_pop(callL, 2);
          if (err.code == "resource_limit") {
            throw Error(err);
          }
          const std::string msg = std::string("Invalid script command: ") + err.what();
          throw GuestError{withDetails(
              Error("SCRIPT_ERROR", msg, scriptId),
              buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call, msg))};
        }
        lua_pop(callL, 1);
      }
      lua_pop(callL, 1);
    } else {
      lua_pop(callL, 1);
    }
  };

  auto invokeHook = [&](const std::string &hookName) {
    lua_pushlstring(callL, hookName.data(), hookName.size());
    lua_rawget(callL, behaviorIdx);
    const int tp = lua_type(callL, -1);
    if (tp == LUA_TNIL) {
      lua_pop(callL, 1);
      return;
    }
    if (tp != LUA_TFUNCTION) {
      lua_pop(callL, 1);
      const std::string msg = "Hook " + hookName + " must be a function";
      throw GuestError{
          withDetails(Error("SCRIPT_ERROR", msg, scriptId),
                      buildDiagnosticJson(hookName, scriptId, effectiveMaxTickMs, call, msg))};
    }
    callCtx.hooks.push_back(hookName);
    callCtx.currentHook = hookName;
    lua_pushvalue(callL, ctxIdx);
    budget.active = true;
    const int rc = lua_pcall(callL, 1, 1, 0);
    checkPostPcall(rc);
    acceptResult(lua_gettop(callL));
    lua_pop(callL, 1);
  };

  // --- Exact lifecycle & timer ordering matching QuickJsBackend ---
  if (isCallable) {
    if (!call.lifecycle.destroy && !call.lifecycle.lateUpdate) {
      callCtx.currentHook = "update";
      lua_pushvalue(callL, behaviorIdx);
      lua_pushvalue(callL, ctxIdx);
      budget.active = true;
      const int rc = lua_pcall(callL, 1, 1, 0);
      checkPostPcall(rc);
      acceptResult(lua_gettop(callL));
      lua_pop(callL, 1);
    }
  } else if (call.lifecycle.destroy) {
    invokeHook("onDestroy");
  } else if (call.lifecycle.lateUpdate) {
    invokeHook("onLateUpdate");
  } else {
    if (call.lifecycle.start || (!call.lifecycle.started && call.tick == 0)) {
      invokeHook("onStart");
    }
    if (call.lifecycle.sceneEnter) {
      invokeHook("onSceneEnter");
    }
    if (!call.lifecycle.playerEvents.empty()) {
      for (const auto &pev : call.lifecycle.playerEvents) {
        lua_createtable(callL, 0, 5);
        const int pevIdx = lua_gettop(callL);
        setTableKind(callL, pevIdx, kTableKindObject);
        setFieldInt64(callL, pevIdx, "playerId", static_cast<std::int64_t>(pev.playerId));
        setFieldInt64(callL, pevIdx, "slot", static_cast<std::int64_t>(pev.spawnSlot));
        setFieldString(callL, pevIdx, "entityId", pev.controlledEntityId);
        if (!pev.team.empty()) {
          setFieldString(callL, pevIdx, "team", pev.team);
        }
        const char *kindName = "playerJoin";
        const char *hookName = "onPlayerJoin";
        if (pev.kind == PlayerLifecycleEventKind::Leave) {
          kindName = "playerLeave";
          hookName = "onPlayerLeave";
        } else if (pev.kind == PlayerLifecycleEventKind::Resume) {
          kindName = "playerResume";
          hookName = "onPlayerResume";
        }
        setFieldString(callL, pevIdx, "kind", kindName);
        lua_pushvalue(callL, pevIdx);
        lua_rawsetfield(callL, ctxIdx, "player");
        lua_rawsetfield(callL, ctxIdx, "event");
        invokeHook(hookName);
      }
      lua_pushnil(callL);
      lua_rawsetfield(callL, ctxIdx, "event");
      if (call.ownerPlayerId != kNoPlayerId) {
        lua_createtable(callL, 0, 4);
        const int pIdx = lua_gettop(callL);
        setTableKind(callL, pIdx, kTableKindObject);
        setFieldInt64(callL, pIdx, "playerId", static_cast<std::int64_t>(call.ownerPlayerId));
        setFieldInt64(callL, pIdx, "slot", static_cast<std::int64_t>(call.ownerSpawnSlot));
        setFieldString(callL, pIdx, "entityId", call.entityId);
        if (!call.ownerTeam.empty()) {
          setFieldString(callL, pIdx, "team", call.ownerTeam);
        }
        lua_rawsetfield(callL, ctxIdx, "player");
      } else {
        lua_pushnil(callL);
        lua_rawsetfield(callL, ctxIdx, "player");
      }
    }
    for (const auto &contact : call.lifecycle.contacts) {
      pushContact(callL, contact);
      lua_rawsetfield(callL, ctxIdx, "contact");
      if (contact.sensor && contact.phase == "enter") {
        invokeHook("onTriggerEnter");
      } else if (contact.sensor && contact.phase == "exit") {
        invokeHook("onTriggerExit");
      } else {
        invokeHook("onContact");
      }
    }
    if (call.hasEventValues || !call.eventValues.empty()) {
      for (const auto &ev : call.eventValues) {
        if (ev) {
          pushScriptValue(callL, *ev, false);
        } else {
          lua_pushlightuserdata(callL, kNullSentinel);
        }
        lua_rawsetfield(callL, ctxIdx, "event");
        invokeHook("onEvent");
      }
    } else {
      for (const auto &ev : call.events) {
        pushOpaqueJsonToLua(callL, ev, false);
        lua_rawsetfield(callL, ctxIdx, "event");
        invokeHook("onEvent");
      }
    }
    if (!callCtx.timers.empty()) {
      std::vector<TimerEntry> due;
      std::vector<TimerEntry> remaining;
      for (const auto &t : callCtx.timers) {
        if (t.at <= call.tick) {
          due.push_back(t);
        } else {
          remaining.push_back(t);
        }
      }
      if (!due.empty()) {
        std::sort(due.begin(), due.end(), [](const TimerEntry &a, const TimerEntry &b) {
          if (a.at != b.at) {
            return a.at < b.at;
          }
          return a.name < b.name;
        });
        callCtx.timers = std::move(remaining);
        for (const auto &t : due) {
          if (t.every.has_value()) {
            TimerEntry rescheduled;
            rescheduled.name = t.name;
            rescheduled.at = call.tick + *t.every;
            rescheduled.every = t.every;
            callCtx.timers.push_back(std::move(rescheduled));
          }
          invokeHook(t.name);
        }
      }
    }
    invokeHook("onFixedUpdate");
    invokeHook("onUpdate");
  }

  if (callCtx.timers.size() > callCtx.maxTimers) {
    const std::string msg = "Timer budget exceeded";
    throw GuestError{withDetails(
        Error("SCRIPT_ERROR", msg, scriptId),
        buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call, msg))};
  }

  // Extract final ctx.state directly into ScriptValuePtr using raw Luau APIs (no metamethods,
  // zero hot-path JSON stringification when call.populateOpaqueState is false).
  const auto stateBudget =
      static_cast<std::size_t>(std::clamp(call.limits.maxStateBytes, 1, 1048576));
  ScriptResult result;
  lua_rawgetfield(callL, ctxIdx, "state");
  try {
    result.stateValue = readStrictStateValue(callL, -1, stateBudget, scriptId);
    if (call.populateOpaqueState) {
      noteHotPathJsonStringify(callL);
      result.state = schema::OpaqueJson{result.stateValue->toJsonString()};
    }
  } catch (const GuestError &err) {
    lua_pop(callL, 1);
    Error copy = static_cast<const Error &>(err);
    if (!copy.hasDetails()) {
      copy.details = schema::OpaqueJson{buildDiagnosticJson(callCtx.currentHook, scriptId,
                                                            effectiveMaxTickMs, call, copy.what())};
    }
    throw GuestError{std::move(copy)};
  } catch (const Error &err) {
    lua_pop(callL, 1);
    Error copy(err.code == "validation_error" ? "SCRIPT_ERROR" : err.code, err.what(), scriptId);
    copy.details = schema::OpaqueJson{
        buildDiagnosticJson(callCtx.currentHook, scriptId, effectiveMaxTickMs, call, copy.what())};
    throw GuestError{std::move(copy)};
  }
  lua_pop(callL, 1);

  result.rngState = callCtx.rng;
  result.timers = std::move(callCtx.timers);
  result.hooks = std::move(callCtx.hooks);
  result.commands = std::move(callCtx.commands);
  result.emitDataValues = std::move(callCtx.emitDataValues);
  result.logs = std::move(callCtx.logs);

  outInterrupts = budget.interrupts;
  if (!validateOnly && codeGenStats && budget.nativeExecutedInCall) {
    ++codeGenStats->executedCalls;
  }
  return result;
}

class LuauBackend final : public IScriptBackend {
public:
  LuauBackend() : codeGenEnabled_(defaultLuauCodeGenEnabled()) {}

  ValidatedProgram validateSource(const std::string &source, const std::string &scriptId,
                                  bool &outWatchdogTriggered) override {
    outWatchdogTriggered = false;
    ScriptCall call;
    call.source = source;
    call.scriptId = scriptId;
    call.language = "luau";
    call.limits.maxTickMs = 100;
    std::uint64_t callInterrupts = 0;
    bool watchdogHit = false;
    ValidatedProgram program;
    if (!engine_) {
      engine_ = std::make_unique<LuauEngine>(codeGenEnabled_);
    }
    const ScriptCacheKey cacheKey = makeLuauCacheKey(source, engine_->codeGenActive);
    try {
      (void)executeLuau(*engine_, cacheKey, call, true, nullptr, 100.0,
                        std::numeric_limits<std::uint64_t>::max(), callInterrupts, watchdogHit,
                        &program, nullptr, &codeGenStats_);
      return program;
    } catch (const GuestError &) {
      throw;
    } catch (const Error &) {
      outWatchdogTriggered = watchdogHit;
      engine_.reset();
      codeGenStats_.compiledCodeBytes = 0;
      throw;
    } catch (...) {
      outWatchdogTriggered = watchdogHit;
      const bool oom = engine_ && engine_->memBudget.oomHit;
      engine_.reset();
      codeGenStats_.compiledCodeBytes = 0;
      if (oom) {
        throw Error("SCRIPT_LIMIT", "Script memory limit exceeded", scriptId);
      }
      throw Error("SCRIPT_ERROR", "Luau VM internal error", scriptId);
    }
  }

  ScriptResult invokeTyped(const ScriptCall &call, const ScriptWorld &world,
                           double effectiveMaxTickMs, std::uint64_t tickRemainingInterrupts,
                           std::uint64_t &outInterrupts, bool &outWatchdogTriggered) override {
    outInterrupts = 0;
    outWatchdogTriggered = false;
    const std::string scriptId =
        !call.scriptId.empty()
            ? call.scriptId
            : (!call.behaviorId.empty() ? call.behaviorId : std::string("script"));
    if (!engine_) {
      engine_ = std::make_unique<LuauEngine>(codeGenEnabled_);
    }
    const ScriptCacheKey cacheKey = makeLuauCacheKey(call.source, engine_->codeGenActive);
    try {
      return executeLuau(*engine_, cacheKey, call, false, &world, effectiveMaxTickMs,
                         tickRemainingInterrupts, outInterrupts, outWatchdogTriggered, nullptr,
                         &hotPathStats_, &codeGenStats_);
    } catch (const GuestError &) {
      throw;
    } catch (const Error &) {
      engine_.reset();
      codeGenStats_.compiledCodeBytes = 0;
      throw;
    } catch (...) {
      const bool oom = engine_ && engine_->memBudget.oomHit;
      engine_.reset();
      codeGenStats_.compiledCodeBytes = 0;
      if (oom) {
        throw Error("SCRIPT_LIMIT", "Script memory limit exceeded", scriptId);
      }
      throw Error("SCRIPT_ERROR", "Luau VM internal error", scriptId);
    }
  }

  ScriptHotPathStats hotPathStats() const noexcept override { return hotPathStats_; }
  void resetHotPathStats() noexcept override { hotPathStats_ = {}; }

  void setCodeGenEnabled(bool enabled) noexcept override {
    const bool effective = enabled && luauCodeGenSupported();
    if (effective != codeGenEnabled_) {
      codeGenEnabled_ = effective;
      engine_.reset();
      codeGenStats_.compiledCodeBytes = 0;
    }
  }

  bool codeGenEnabled() const noexcept override {
    return engine_ ? engine_->codeGenActive : codeGenEnabled_;
  }

  std::string_view executionMode() const noexcept override {
    return codeGenEnabled() ? "codegen" : "interp";
  }

  std::uint64_t codeGenCompiledFunctions() const noexcept override {
    return codeGenStats_.compiledFunctions;
  }

  std::uint64_t codeGenCodeBytes() const noexcept override {
    return engine_ ? engine_->codeGenCodeBytes : 0;
  }

  std::uint64_t codeGenExecutedCalls() const noexcept override {
    return codeGenStats_.executedCalls;
  }

  void clear() noexcept override {
    engine_.reset();
    codeGenStats_ = {};
  }

private:
  bool codeGenEnabled_ = false;
  std::unique_ptr<LuauEngine> engine_;
  ScriptHotPathStats hotPathStats_;
  LuauCodeGenStats codeGenStats_;
};

} // namespace

bool luauCodeGenSupported() noexcept {
#if defined(GAME_LUAU_HAS_CODEGEN) && GAME_LUAU_HAS_CODEGEN == 1
  return Luau::CodeGen::isSupported();
#else
  return false;
#endif
}

bool defaultLuauCodeGenEnabled() noexcept {
  if (!luauCodeGenSupported()) {
    return false;
  }
  if (const char *env = std::getenv("NODETOOL_LUAU_CODEGEN")) {
    const std::string_view val(env);
    if (val == "0" || val == "false" || val == "off" || val == "OFF" || val == "FALSE") {
      return false;
    }
  }
  return true;
}

std::unique_ptr<IScriptBackend> makeLuauBackend() { return std::make_unique<LuauBackend>(); }

} // namespace nodetool::game
