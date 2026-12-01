#pragma once
#include "NativeGameTypes.h"
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace nodetool::game {

// Deterministic script interrupt-handler op-count budget constants.
// QuickJS invokes the interrupt handler once every JS_INTERRUPT_COUNTER_INIT (10,000) VM ops.
inline constexpr std::uint64_t kScriptInterruptsPerMs = 20;
inline constexpr std::uint64_t kDefaultTickInterruptBudget = 200 * kScriptInterruptsPerMs;
inline constexpr std::int64_t kScriptWatchdogTimeoutMs = 5000;

inline constexpr std::size_t kMaxScriptInputBytes = std::size_t{2} * 1024 * 1024;
inline constexpr std::size_t kMaxScriptSourceBytes = std::size_t{1024} * 1024;
inline constexpr std::size_t kMaxWorldEntityBytes = std::size_t{1024} * 1024;
inline constexpr std::size_t kMaxSaveDataBytes = std::size_t{16} * 1024;
inline constexpr std::size_t kMaxSaveDataKeys = 256;
inline constexpr std::size_t kMaxSaveDataDepth = 16;
inline constexpr std::size_t kMaxScriptJsonDepth = 128;
inline constexpr std::size_t kMaxScriptRealms = 256;
inline constexpr std::size_t kScriptGuestMemoryBytes = std::size_t{16} * 1024 * 1024;
inline constexpr std::size_t kLuauCodeGenBlockSize = std::size_t{1} * 1024 * 1024;
inline constexpr std::size_t kMaxLuauCodeGenBytes = std::size_t{16} * 1024 * 1024;
inline constexpr double kScriptMaxSafeInteger = 9007199254740991.0;

inline std::uint64_t scriptInterruptBudgetForMs(double maxTickMs) noexcept {
  if (!std::isfinite(maxTickMs) || maxTickMs <= 0.0) {
    return kScriptInterruptsPerMs;
  }
  const double clamped = std::clamp(maxTickMs, 0.001, 100.0);
  const double scaled = std::ceil(clamped * static_cast<double>(kScriptInterruptsPerMs));
  return std::max<std::uint64_t>(1, static_cast<std::uint64_t>(scaled));
}

enum class ScriptLanguage : std::uint8_t {
  Js,
  Luau,
};

inline constexpr std::string_view scriptLanguageName(ScriptLanguage language) noexcept {
  switch (language) {
  case ScriptLanguage::Js:
    return "js";
  case ScriptLanguage::Luau:
    return "luau";
  }
  return "js";
}

inline std::optional<ScriptLanguage> parseScriptLanguage(std::string_view value) noexcept {
  if (value == "js") {
    return ScriptLanguage::Js;
  }
  if (value == "luau") {
    return ScriptLanguage::Luau;
  }
  return std::nullopt;
}

inline constexpr ScriptLanguage
scriptLanguageFromSchema(schema::NativeGameScriptLanguage language) noexcept {
  switch (language) {
  case schema::NativeGameScriptLanguage::Js:
    return ScriptLanguage::Js;
  case schema::NativeGameScriptLanguage::Luau:
    return ScriptLanguage::Luau;
  }
  return ScriptLanguage::Js;
}

struct ValidatedProgram {
  ScriptLanguage language = ScriptLanguage::Js;
  bool isCallable = false;
  bool hasOnStart = false;
  bool hasOnSceneEnter = false;
  bool hasOnTriggerEnter = false;
  bool hasOnTriggerExit = false;
  bool hasOnContact = false;
  bool hasOnEvent = false;
  bool hasOnFixedUpdate = false;
  bool hasOnUpdate = false;
  bool hasOnLateUpdate = false;
  bool hasOnDestroy = false;

  bool operator==(const ValidatedProgram &) const = default;
};

/**
 * Trusted internal compiled-program cache identity computed exclusively by the
 * script backend from source bytes, language, compiler version, compile options,
 * and guest ABI. Never keys on caller-supplied sourceDigest strings.
 */
struct ScriptCacheKey {
  ScriptLanguage language = ScriptLanguage::Js;
  std::string compilerVersion;
  std::string compileOptions;
  std::string guestAbi;
  std::string sourceBytes;
  std::size_t hashValue = 0;

  static ScriptCacheKey make(std::string_view sourceBytes, ScriptLanguage language,
                             std::string_view compilerVersion, std::string_view compileOptions,
                             std::string_view guestAbi) {
    ScriptCacheKey key;
    key.language = language;
    key.compilerVersion.assign(compilerVersion);
    key.compileOptions.assign(compileOptions);
    key.guestAbi.assign(guestAbi);
    key.sourceBytes.assign(sourceBytes);

    std::uint64_t h = 14695981039346656037ULL;
    auto mixByte = [&](std::uint8_t byte) noexcept {
      h ^= static_cast<std::uint64_t>(byte);
      h *= 1099511628211ULL;
    };
    auto mixField = [&](std::string_view field) noexcept {
      for (const char ch : field) {
        mixByte(static_cast<std::uint8_t>(ch));
      }
      mixByte(0xFFU);
    };
    mixByte(static_cast<std::uint8_t>(language));
    mixByte(0xFEU);
    mixField(compilerVersion);
    mixField(compileOptions);
    mixField(guestAbi);
    mixField(sourceBytes);
    key.hashValue = static_cast<std::size_t>(h);
    return key;
  }

  bool operator==(const ScriptCacheKey &other) const noexcept {
    return hashValue == other.hashValue && language == other.language &&
           compilerVersion == other.compilerVersion && compileOptions == other.compileOptions &&
           guestAbi == other.guestAbi && sourceBytes == other.sourceBytes;
  }
};

struct ScriptCacheKeyHash {
  std::size_t operator()(const ScriptCacheKey &key) const noexcept { return key.hashValue; }
};

} // namespace nodetool::game
