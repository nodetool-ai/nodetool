#pragma once
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include "scripts/ScriptBackend.h"
#include "scripts/ScriptLimits.h"
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>

namespace nodetool::game {

/**
 * Non-owning read-only entity lookup index passed into script world.get(id).
 * Thread affinity: simulation thread only; valid only while the backing entity span is immutable.
 */
class ScriptWorld {
public:
  explicit ScriptWorld(std::span<const RuntimeEntity> entities);
  const RuntimeEntity *findTyped(const std::string &id) const;

private:
  std::unordered_map<std::string, const RuntimeEntity *> typedEntities_;
};

/**
 * Language-neutral bounded script execution host dispatching to isolated language backends
 * with deterministic interrupt-handler op-count budgets.
 * Thread affinity: exclusive ownership required; may move sequentially between threads.
 */
class ScriptHost {
public:
  static constexpr std::uint64_t kInterruptsPerMs = kScriptInterruptsPerMs;
  static constexpr std::uint64_t kDefaultTickInterruptBudget =
      nodetool::game::kDefaultTickInterruptBudget;
  static constexpr std::int64_t kWatchdogTimeoutMs = kScriptWatchdogTimeoutMs;

  static std::uint64_t interruptBudgetForMs(double maxTickMs) noexcept;

  /**
   * RAII scope that accumulates deterministic script interrupt counts across all
   * behavior invocations within a single simulation tick.
   * Thread affinity: simulation thread only; must not outlive the owning ScriptHost.
   */
  class TickBudgetScope {
  public:
    explicit TickBudgetScope(ScriptHost &host,
                             std::uint64_t maxInterrupts = kDefaultTickInterruptBudget) noexcept;
    ~TickBudgetScope() noexcept;
    TickBudgetScope(const TickBudgetScope &) = delete;
    TickBudgetScope &operator=(const TickBudgetScope &) = delete;

    std::uint64_t consumedInterrupts() const noexcept;
    std::uint64_t remainingInterrupts() const noexcept;
    void checkBudget() const;

  private:
    ScriptHost *host_ = nullptr;
  };

  ScriptHost();
  ~ScriptHost();
  ScriptHost(ScriptHost &&) noexcept;
  ScriptHost &operator=(ScriptHost &&) noexcept;

  ScriptResult invokeTyped(const ScriptCall &call, const ScriptWorld &world,
                           double exactMaxTickMs = -1.0);
  ValidatedProgram validateSource(const std::string &source, const std::string &scriptId,
                                  ScriptLanguage language = ScriptLanguage::Js);
  ValidatedProgram validateSource(const std::string &source, const std::string &scriptId,
                                  schema::NativeGameScriptLanguage language);

  std::uint64_t lastCallInterrupts() const noexcept { return lastCallInterrupts_; }
  bool watchdogTriggered() const noexcept { return watchdogTriggered_; }
  std::uint64_t luauHotPathJsonParses() const noexcept;
  std::uint64_t luauHotPathJsonStringifies() const noexcept;
  void resetLuauHotPathStats() noexcept;

  void setLuauCodeGenEnabled(bool enabled);
  bool luauCodeGenEnabled() const noexcept;
  std::string_view luauExecutionMode() const noexcept;
  std::uint64_t luauCodeGenCompiledFunctions() const noexcept;
  std::uint64_t luauCodeGenCodeBytes() const noexcept;
  std::uint64_t luauCodeGenExecutedCalls() const noexcept;

private:
  friend class TickBudgetScope;

  IScriptBackend &resolveBackend(ScriptLanguage language, const std::string &scriptId);

  std::unique_ptr<IScriptBackend> jsBackend_;
  std::unique_ptr<IScriptBackend> luauBackend_;
  std::optional<bool> luauCodeGenOverride_;
  bool tickBudgetActive_ = false;
  std::uint64_t tickInterruptsUsed_ = 0;
  std::uint64_t tickInterruptLimit_ = 0;
  std::uint64_t lastCallInterrupts_ = 0;
  bool watchdogTriggered_ = false;
};

} // namespace nodetool::game
