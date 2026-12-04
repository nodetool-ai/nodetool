#pragma once

#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <stop_token>
#include <string>
#include <vector>

namespace nodetool::documents::local {

// Outcome of WriteLane::drainAndShutdown().
enum class DrainStatus : std::uint8_t {
    Complete,   // All accepted jobs committed and settled (including phase-3), SQLite closed, writer.lock released.
    Cancelled,  // Stop requested while draining; escalated to abort, SQLite closed and writer.lock released if joined.
    TimedOut,   // Drain deadline expired; escalated to abort.
};

// Immutable after open.
struct WriteLaneOptions {
    std::vector<std::uint8_t> bytecode;
    std::string manifest;
    std::filesystem::path database;
    std::string userId;
    std::size_t heapBytes = std::size_t(512) << 20U;
    std::vector<std::filesystem::path> folders;
};

// The local Write lane: one thread that owns the write instance of the
// documents service module and runs one call at a time, in priority order.
// The module loads lazily on its first call.
// If a WriterLock is handed in at open(), the lane thread holds it until the
// QuickJS ModuleRuntime (and its SQLite handle) is destroyed on shutdown.
// Thread-safe: m_state->mutex guards the queue, shutdown/drain flags, and thread handoff.
// The lane thread alone touches the QuickJS ModuleRuntime and WriterLock::release().
class WriteLane {
public:
    static std::unique_ptr<WriteLane> open(WriteLaneOptions options, WriterLock lock = {});
    ~WriteLane();
    WriteLane(const WriteLane&) = delete;
    WriteLane& operator=(const WriteLane&) = delete;

    Op<Bytes> call(std::string procedure, std::string input, Priority priority);
    Op<WriteStats> started();
    bool holdsWriterLock() const noexcept;

    // Stops accepting new calls, finishes every already-queued and in-flight call
    // through SQLite commit and phase-3 settlement, closes SQLite, releases writer.lock,
    // and joins the lane thread. Escalates to hard abort on deadline or `stop`.
    DrainStatus drainAndShutdown(std::chrono::steady_clock::time_point deadline, std::stop_token stop = {});

    // Non-blocking escalation to hard abort (interrupts running JS/SQLite without joining).
    void requestAbort() noexcept;

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct State;
    explicit WriteLane(std::shared_ptr<State> state);

private:
    // Shared with the lane thread, which can outlive WriteLane after a timed-out shutdown.
    std::shared_ptr<State> m_state;
};

} // namespace nodetool::documents::local
