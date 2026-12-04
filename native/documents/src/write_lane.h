#pragma once

#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include <chrono>
#include <cstddef>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::documents::local {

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
// The lane thread owns WriterLock until the QuickJS ModuleRuntime (and its
// SQLite handle) is destroyed on shutdown.
// Thread-safe: m_state->mutex guards the queue, shutdown flag, and thread handoff.
// The lane thread alone touches the QuickJS ModuleRuntime and WriterLock::release().
class WriteLane {
public:
    // Requires a held WriterLock; returns Errc::Invalid if `lock` is not locked.
    static Result<std::unique_ptr<WriteLane>> open(WriteLaneOptions options, WriterLock lock);
    ~WriteLane();
    WriteLane(const WriteLane&) = delete;
    WriteLane& operator=(const WriteLane&) = delete;

    Op<Bytes> call(std::string procedure, std::string input, Priority priority);
    Op<WriteStats> started();
    bool holdsWriterLock() const noexcept;
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct State;
    explicit WriteLane(std::shared_ptr<State> state);

private:
    // Shared with the lane thread, which can outlive WriteLane after a timed-out shutdown.
    std::shared_ptr<State> m_state;
};

} // namespace nodetool::documents::local
