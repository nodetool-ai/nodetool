#pragma once
#include "plan.h"
#include "signal_history.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <span>
#include <string>
#include <unordered_map>

namespace nt::realtime {
enum class ControlDomain { render, audio };
struct ControlValue {
    std::array<double, 4> lanes{};
    unsigned width = 1;
};
struct TickContext {
    double seconds = 0;
    double beats = 0;
    double dt = 0;
    double beatsPerSecond = 2;
    std::uint64_t frame = 0;
    unsigned width = 1;
    unsigned height = 1;
};
struct ControlTickResult {
    bool accepted = false;
    std::uint64_t steps = 0;
    std::uint64_t skipped = 0;
    std::uint64_t operations = 0;
    std::uint64_t lateReads = 0;
    std::uint64_t staleReads = 0;
};

// The state of one stateful control operation (section 11.3, RT-F47). Owned
// by the session's ControlStateStore and shared across consecutive plans of
// one domain while the old plan waits for retirement. Only that domain's
// realtime thread mutates the live state. When an edit moves the operation
// between render and audio, a lock-free snapshot hands the state over to the
// new domain's block at the swap's effective stream frame (D7g) so only one
// thread steps it in any quantum. Destroyed on the prepare thread once the
// last plan and store entry referencing it are dropped.
class ControlStateBlock {
public:
    explicit ControlStateBlock(ControlDomain domain);
    ~ControlStateBlock();
    ControlStateBlock(const ControlStateBlock&) = delete;
    ControlStateBlock& operator=(const ControlStateBlock&) = delete;

    ControlDomain domain() const noexcept;

private:
    friend class ControlExecutor;
    friend class ControlStateStore;
    struct Impl;
    std::unique_ptr<Impl> m_impl;
};

// The session's stateful control store (section 11.3, RT-F47). Prepare thread
// only. A stateful control op links its existing block when its state key is
// equal: graph node, op id, stateVersion, sample rate and quantum. Same-domain
// swaps share the block; cross-domain swaps allocate a new block for the
// target domain and attach the previous domain's block for lock-free handover.
// `collect` removes blocks no plan names, after the prepare thread destroys
// the last plan that referenced them.
class ControlStateStore {
public:
    struct Acquired {
        std::shared_ptr<ControlStateBlock> block;
        std::shared_ptr<const ControlStateBlock> handoverFrom;
        bool created = true;
        bool handedOver = false;
    };

    Acquired acquire(const std::string& key, ControlDomain domain);
    // Removes entries that only the store references. Returns entries dropped.
    std::size_t collect();
    std::size_t size() const noexcept { return m_entries.size(); }

private:
    struct Entry {
        std::shared_ptr<ControlStateBlock> render;
        std::shared_ptr<ControlStateBlock> audio;
        ControlDomain lastDomain = ControlDomain::render;
    };
    std::unordered_map<std::string, Entry> m_entries;
};

struct ControlPrepareOptions {
    // Borrowed for the prepare() call. When set, stateful control ops link
    // state by key across swaps and domain hand-overs (section 11.3, RT-F47).
    ControlStateStore* states = nullptr;
};

// Prepared on the host thread, then exclusively owned by one render OR audio
// thread. No concurrent access. Vectors own all registers, instructions and
// state bindings until destruction after that thread stops. No borrowed plan
// data survives.
class ControlExecutor {
    struct Storage;
public:
    explicit ControlExecutor(std::unique_ptr<Storage> storage);
    ~ControlExecutor();
    ControlExecutor(const ControlExecutor&) = delete;
    ControlExecutor& operator=(const ControlExecutor&) = delete;
    ControlTickResult tick(const TickContext& context) noexcept;
    ControlTickResult tick(const TickContext& context,
                           const SignalHistoryBank* signals,
                           bool recordSignalStats = true,
                           bool autoCommitSignals = true) noexcept;
    // Owner thread: commits pending presentation signal-read cursors after a
    // live frame submission succeeds (when tick() was called with autoCommitSignals=false).
    void commitSignalReads() noexcept;
    // Owner thread (zero alloc, zero lock): updates a constant-producer register
    // from a live param table value before ticking (section 5.4, 11.1, AC8/SC6).
    bool setConstant(unsigned reg, const ControlValue& value) noexcept;
    bool setConstant(unsigned reg, std::span<const double> lanes) noexcept;
    // Owner thread (zero alloc): repositions the clock backward after a clock
    // correction or generation jump and anchors signal readers to avoid replaying
    // historical pulses or leaking stale future registers (AC6/SC5).
    void reposition(double seconds) noexcept;
    std::span<const ControlValue> registers() const noexcept;
    // Owner thread, before the first tick of a plan that takes over a running
    // stream: positions the executor's quantum clock at `streamFrame` (11.3).
    void continueAt(std::uint64_t streamFrame) noexcept;
    // Stateful control ops whose state came from an earlier plan (same domain
    // or cross-domain hand-over).
    std::size_t linkedStates() const noexcept;
    // Stateful control ops handed over from the other domain on this swap.
    std::size_t handedOverStates() const noexcept;
    void reset() noexcept;
    struct Prepared;
    static Prepared prepare(const Plan& plan, ControlDomain domain, ControlPrepareOptions options = {});
private:
    std::unique_ptr<Storage> storage_;
};
struct ControlExecutor::Prepared {
    std::unique_ptr<ControlExecutor> executor;
    std::optional<Diagnostic> error;
};
// Prepare-thread registry augmentation. Module/kernel entries are preserved.
void registerControlOperations(Registry& registry);
}
