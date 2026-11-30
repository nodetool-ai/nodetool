#pragma once
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include <cstdint>
#include <memory>
#include <span>
#include <string>
#include <unordered_map>

namespace nodetool::game {

/**
 * Non-owning read-only entity lookup index passed into QuickJS world.get(id).
 * Thread affinity: simulation thread only; valid only while the backing entity span is immutable.
 */
class ScriptWorld {
public:
    explicit ScriptWorld(std::span<const RuntimeEntity> entities);
    const RuntimeEntity* findTyped(const std::string& id) const;

private:
    std::unordered_map<std::string, const RuntimeEntity*> typedEntities_;
};

/**
 * Bounded QuickJS invocations with direct JSValue marshaling and deterministic
 * interrupt-handler op-count budgets.
 * Persistent behavior state is explicit JSON. One runtime and one hardened realm
 * (with cached JSAtoms and precompiled factory) for each distinct source are reused
 * across calls. Each call invokes the factory fresh so closures never carry state
 * between calls.
 * Thread affinity: exclusive ownership required; may move sequentially between threads.
 */
class ScriptHost {
public:
    // Deterministic QuickJS interrupt-handler op-count budget constants.
    // QuickJS invokes the interrupt handler once every JS_INTERRUPT_COUNTER_INIT (10,000) VM ops.
    static constexpr std::uint64_t kInterruptsPerMs = 20;
    static constexpr std::uint64_t kDefaultTickInterruptBudget = 200 * kInterruptsPerMs;
    static constexpr std::int64_t kWatchdogTimeoutMs = 5000;

    static std::uint64_t interruptBudgetForMs(double maxTickMs) noexcept;

    /**
     * RAII scope that accumulates deterministic QuickJS interrupt counts across all
     * behavior invocations within a single simulation tick.
     * Thread affinity: simulation thread only; must not outlive the owning ScriptHost.
     */
    class TickBudgetScope {
    public:
        explicit TickBudgetScope(
            ScriptHost& host,
            std::uint64_t maxInterrupts = kDefaultTickInterruptBudget) noexcept;
        ~TickBudgetScope() noexcept;
        TickBudgetScope(const TickBudgetScope&) = delete;
        TickBudgetScope& operator=(const TickBudgetScope&) = delete;

        std::uint64_t consumedInterrupts() const noexcept;
        std::uint64_t remainingInterrupts() const noexcept;
        void checkBudget() const;

    private:
        ScriptHost* host_ = nullptr;
    };

    ScriptHost();
    ~ScriptHost();
    ScriptHost(ScriptHost&&) noexcept;
    ScriptHost& operator=(ScriptHost&&) noexcept;

    ScriptResult invokeTyped(
        const ScriptCall& call,
        const ScriptWorld& world,
        double exactMaxTickMs = -1.0);
    void validateSource(const std::string& source, const std::string& scriptId);

    std::uint64_t lastCallInterrupts() const noexcept { return lastCallInterrupts_; }
    bool watchdogTriggered() const noexcept { return watchdogTriggered_; }

    struct Engine;

private:
    friend class TickBudgetScope;

    std::unique_ptr<Engine> engine_;
    bool tickBudgetActive_ = false;
    std::uint64_t tickInterruptsUsed_ = 0;
    std::uint64_t tickInterruptLimit_ = 0;
    std::uint64_t lastCallInterrupts_ = 0;
    bool watchdogTriggered_ = false;
};

} // namespace nodetool::game
