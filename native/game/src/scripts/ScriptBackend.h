#pragma once
#include "core/RuntimeTypes.h"
#include "scripts/ScriptLimits.h"
#include <cstdint>
#include <string>
#include <string_view>

namespace nodetool::game {

class ScriptWorld;

struct ScriptHotPathStats {
  std::uint64_t jsonParses = 0;
  std::uint64_t jsonStringifies = 0;
};

/**
 * Internal language-backend interface owned by ScriptHost.
 * Thread affinity: exclusive ownership via ScriptHost; may move sequentially between threads.
 */
class IScriptBackend {
public:
  virtual ~IScriptBackend() = default;

  virtual ValidatedProgram validateSource(const std::string &source, const std::string &scriptId,
                                          bool &outWatchdogTriggered) = 0;

  virtual ScriptResult invokeTyped(const ScriptCall &call, const ScriptWorld &world,
                                   double effectiveMaxTickMs, std::uint64_t tickRemainingInterrupts,
                                   std::uint64_t &outInterrupts, bool &outWatchdogTriggered) = 0;

  virtual ScriptHotPathStats hotPathStats() const noexcept { return {}; }
  virtual void resetHotPathStats() noexcept {}

  virtual void setCodeGenEnabled(bool) noexcept {}
  virtual bool codeGenEnabled() const noexcept { return false; }
  virtual std::string_view executionMode() const noexcept { return "interp"; }
  virtual std::uint64_t codeGenCompiledFunctions() const noexcept { return 0; }
  virtual std::uint64_t codeGenCodeBytes() const noexcept { return 0; }
  virtual std::uint64_t codeGenExecutedCalls() const noexcept { return 0; }

  virtual void clear() noexcept = 0;
};

} // namespace nodetool::game
