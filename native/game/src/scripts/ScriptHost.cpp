#include "ScriptHost.h"
#include "LuauBackend.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>
#include <string>
#include <string_view>
#include <variant>

namespace nodetool::game {
namespace {

void appendEscapedJsonString(std::string &out, std::string_view text) {
  out.push_back('"');
  for (const char ch : text) {
    const auto u = static_cast<unsigned char>(ch);
    switch (ch) {
    case '"':
      out.append("\\\"");
      break;
    case '\\':
      out.append("\\\\");
      break;
    case '\b':
      out.append("\\b");
      break;
    case '\f':
      out.append("\\f");
      break;
    case '\n':
      out.append("\\n");
      break;
    case '\r':
      out.append("\\r");
      break;
    case '\t':
      out.append("\\t");
      break;
    default:
      if (u < 0x20U) {
        char buf[8];
        std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(u));
        out.append(buf);
      } else {
        out.push_back(ch);
      }
      break;
    }
  }
  out.push_back('"');
}

std::string buildFallbackDiagnosticJson(const ScriptCall &call, std::string_view message) {
  std::string out;
  out.reserve(160 + call.entityId.size() + call.behaviorId.size() + call.sourceDigest.size() +
              message.size());
  out.append("{\"behaviorId\":");
  appendEscapedJsonString(out, call.behaviorId);
  out.append(",\"entityId\":");
  appendEscapedJsonString(out, call.entityId);
  out.append(",\"message\":");
  appendEscapedJsonString(out, message);
  out.append(",\"sourceDigest\":");
  appendEscapedJsonString(out, call.sourceDigest);
  out.append(",\"tick\":");
  out.append(std::to_string(call.tick));
  out.push_back('}');
  return out;
}

Error attachFallbackDetails(Error err, const ScriptCall &call) {
  if (!err.hasDetails()) {
    err.details = schema::OpaqueJson{buildFallbackDiagnosticJson(call, err.what())};
  }
  return err;
}

} // namespace

// --- ScriptWorld ---

ScriptWorld::ScriptWorld(std::span<const RuntimeEntity> entities) {
  if (entities.size() > 100000) {
    throw Error("SCRIPT_LIMIT", "World entity budget exceeded");
  }
  typedEntities_.reserve(entities.size());
  for (const auto &entity : entities) {
    const std::string &id = std::visit(
        [](const auto &value) -> const std::string & { return value.authored.id; }, entity);
    if (!id.empty()) {
      typedEntities_.emplace(id, &entity);
    }
  }
}

const RuntimeEntity *ScriptWorld::findTyped(const std::string &id) const {
  const auto found = typedEntities_.find(id);
  return found == typedEntities_.end() ? nullptr : found->second;
}

// --- ScriptHost::TickBudgetScope ---

ScriptHost::TickBudgetScope::TickBudgetScope(ScriptHost &host, std::uint64_t maxInterrupts) noexcept
    : host_(&host) {
  host_->tickBudgetActive_ = true;
  host_->tickInterruptsUsed_ = 0;
  host_->tickInterruptLimit_ = std::max<std::uint64_t>(1, maxInterrupts);
  host_->watchdogTriggered_ = false;
}

ScriptHost::TickBudgetScope::~TickBudgetScope() noexcept {
  if (host_) {
    host_->tickBudgetActive_ = false;
    host_->tickInterruptsUsed_ = 0;
    host_->tickInterruptLimit_ = 0;
  }
}

std::uint64_t ScriptHost::TickBudgetScope::consumedInterrupts() const noexcept {
  return host_ ? host_->tickInterruptsUsed_ : 0;
}

std::uint64_t ScriptHost::TickBudgetScope::remainingInterrupts() const noexcept {
  if (!host_ || !host_->tickBudgetActive_) {
    return std::numeric_limits<std::uint64_t>::max();
  }
  return host_->tickInterruptsUsed_ >= host_->tickInterruptLimit_
             ? 0
             : (host_->tickInterruptLimit_ - host_->tickInterruptsUsed_);
}

void ScriptHost::TickBudgetScope::checkBudget() const {
  if (host_ && host_->tickBudgetActive_ &&
      host_->tickInterruptsUsed_ >= host_->tickInterruptLimit_) {
    throw Error("SCRIPT_LIMIT", "Total script phase budget exceeded");
  }
}

// --- ScriptHost ---

std::uint64_t ScriptHost::interruptBudgetForMs(double maxTickMs) noexcept {
  return scriptInterruptBudgetForMs(maxTickMs);
}

ScriptHost::ScriptHost() = default;
ScriptHost::~ScriptHost() = default;
ScriptHost::ScriptHost(ScriptHost &&) noexcept = default;
ScriptHost &ScriptHost::operator=(ScriptHost &&) noexcept = default;

IScriptBackend &ScriptHost::resolveBackend(ScriptLanguage language, const std::string &scriptId) {
  switch (language) {
  case ScriptLanguage::Js:
    throw Error("SCRIPT_ERROR",
                "Legacy JavaScript script '" + scriptId +
                    "' is no longer executed by native-cpp-1; migrate script source to Luau and "
                    "set language: \"luau\".",
                scriptId);
  case ScriptLanguage::Luau:
    if (!luauBackend_) {
      luauBackend_ = makeLuauBackend();
      if (luauCodeGenOverride_.has_value()) {
        luauBackend_->setCodeGenEnabled(*luauCodeGenOverride_);
      }
    }
    return *luauBackend_;
  }
  throw Error("SCRIPT_ERROR", "Unsupported script language", scriptId);
}

ScriptResult ScriptHost::invokeTyped(const ScriptCall &call, const ScriptWorld &world,
                                     double exactMaxTickMs) {
  watchdogTriggered_ = false;
  lastCallInterrupts_ = 0;

  if (tickBudgetActive_ && tickInterruptsUsed_ >= tickInterruptLimit_) {
    throw Error("SCRIPT_LIMIT", "Total script phase budget exceeded");
  }

  const std::string scriptId =
      !call.scriptId.empty() ? call.scriptId
                             : (!call.behaviorId.empty() ? call.behaviorId : std::string("script"));

  const double effectiveMaxTickMs =
      (std::isfinite(exactMaxTickMs) && exactMaxTickMs > 0.0)
          ? std::clamp(exactMaxTickMs, 0.001, 100.0)
          : static_cast<double>(std::clamp(call.limits.maxTickMs, 1, 100));

  const std::uint64_t tickRemaining = tickBudgetActive_
                                          ? (tickInterruptLimit_ - tickInterruptsUsed_)
                                          : std::numeric_limits<std::uint64_t>::max();

  std::uint64_t callInterrupts = 0;
  bool watchdogHit = false;
  try {
    const auto language = parseScriptLanguage(call.language);
    if (!language.has_value()) {
      throw Error("SCRIPT_ERROR", "Unsupported script language: " + call.language, scriptId);
    }
    IScriptBackend &backend = resolveBackend(*language, scriptId);
    try {
      auto result = backend.invokeTyped(call, world, effectiveMaxTickMs, tickRemaining,
                                        callInterrupts, watchdogHit);
      lastCallInterrupts_ = callInterrupts;
      if (tickBudgetActive_) {
        tickInterruptsUsed_ += callInterrupts;
      }
      return result;
    } catch (...) {
      lastCallInterrupts_ = callInterrupts;
      watchdogTriggered_ = watchdogHit;
      if (tickBudgetActive_) {
        tickInterruptsUsed_ += callInterrupts;
      }
      throw;
    }
  } catch (const Error &error) {
    throw attachFallbackDetails(error, call);
  } catch (const std::exception &error) {
    throw Error("SCRIPT_ERROR", error.what(), call.behaviorId.empty() ? "script" : call.behaviorId);
  }
}

ValidatedProgram ScriptHost::validateSource(const std::string &source, const std::string &scriptId,
                                            ScriptLanguage language) {
  watchdogTriggered_ = false;
  IScriptBackend &backend = resolveBackend(language, scriptId);
  bool watchdogHit = false;
  try {
    return backend.validateSource(source, scriptId, watchdogHit);
  } catch (...) {
    watchdogTriggered_ = watchdogHit;
    throw;
  }
}

ValidatedProgram ScriptHost::validateSource(const std::string &source, const std::string &scriptId,
                                            schema::NativeGameScriptLanguage language) {
  return validateSource(source, scriptId, scriptLanguageFromSchema(language));
}

std::uint64_t ScriptHost::luauHotPathJsonParses() const noexcept {
  return luauBackend_ ? luauBackend_->hotPathStats().jsonParses : 0;
}

std::uint64_t ScriptHost::luauHotPathJsonStringifies() const noexcept {
  return luauBackend_ ? luauBackend_->hotPathStats().jsonStringifies : 0;
}

void ScriptHost::resetLuauHotPathStats() noexcept {
  if (luauBackend_) {
    luauBackend_->resetHotPathStats();
  }
}

void ScriptHost::setLuauCodeGenEnabled(bool enabled) {
  luauCodeGenOverride_ = enabled;
  if (luauBackend_) {
    luauBackend_->setCodeGenEnabled(enabled);
  }
}

bool ScriptHost::luauCodeGenEnabled() const noexcept {
  if (luauBackend_) {
    return luauBackend_->codeGenEnabled();
  }
  if (luauCodeGenOverride_.has_value()) {
    return *luauCodeGenOverride_ && luauCodeGenSupported();
  }
  return defaultLuauCodeGenEnabled();
}

std::string_view ScriptHost::luauExecutionMode() const noexcept {
  if (luauBackend_) {
    return luauBackend_->executionMode();
  }
  return luauCodeGenEnabled() ? "codegen" : "interp";
}

std::uint64_t ScriptHost::luauCodeGenCompiledFunctions() const noexcept {
  return luauBackend_ ? luauBackend_->codeGenCompiledFunctions() : 0;
}

std::uint64_t ScriptHost::luauCodeGenCodeBytes() const noexcept {
  return luauBackend_ ? luauBackend_->codeGenCodeBytes() : 0;
}

std::uint64_t ScriptHost::luauCodeGenExecutedCalls() const noexcept {
  return luauBackend_ ? luauBackend_->codeGenExecutedCalls() : 0;
}

} // namespace nodetool::game
