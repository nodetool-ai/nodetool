#pragma once

#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "write_lane.h"

#include <atomic>
#include <chrono>
#include <filesystem>
#include <memory>
#include <mutex>
#include <string>

namespace nodetool::documents::local::internal {

// Snapshot of the active backend taken under WriterOwner::m_mutex so callers
// invoke backend operations without holding the ownership mutex.
struct ActiveBackend {
    BackendMode mode = BackendMode::Refused;
    // Shared with in-flight calls and live-handoff callers (independent lifetimes).
    std::shared_ptr<WriteLane> writes;
    std::shared_ptr<Documents> server;
    Error refusal;
};

// Single-writer ownership and backend-routing seam for LocalDocuments.
// Enforces at most one SQLite writer per data folder:
//   - Server mode: delegates to nodetool::documents::server over loopback, never
//     acquiring writer.lock or opening SQLite for writes.
//   - Local mode: acquires `<dataDir>/writer.lock` before opening WriteLane, and
//     releases writer.lock only after WriteLane closes SQLite on shutdown/handoff.
//   - Refused mode: rejects writes with a structured Error without opening SQLite.
//
// Designed as the ownership transition seam for live Local <-> Server handoff:
// releaseActive(), switchToServer(), and switchToLocal() tear down the active
// backend before activating the replacement.
//
// Thread-safe: m_mutex guards m_mode, m_writes, m_server, m_refusal, m_grants,
// and m_shuttingDown. m_modeAtomic mirrors m_mode for lock-free noexcept queries.
// m_options, m_dataDir, and m_instanceId are immutable after construction.
class WriterOwner {
public:
    static Result<std::shared_ptr<WriterOwner>> open(LocalOptions options, DocumentGrants grants,
                                                     std::string instanceId);

    // Compatibility constructor for callers passing an already-opened WriteLane.
    static std::shared_ptr<WriterOwner> fromExisting(std::shared_ptr<WriteLane> writes, Error refusal,
                                                     DocumentGrants grants, std::string instanceId);

    WriterOwner(LocalOptions options, std::filesystem::path dataDir, std::string instanceId, DocumentGrants grants,
                BackendMode mode, std::shared_ptr<WriteLane> writes, std::shared_ptr<Documents> server, Error refusal);
    ~WriterOwner() = default;
    WriterOwner(const WriterOwner&) = delete;
    WriterOwner& operator=(const WriterOwner&) = delete;

    ActiveBackend snapshot() const;
    BackendMode mode() const noexcept { return m_modeAtomic.load(std::memory_order_acquire); }
    std::string_view backendName() const noexcept {
        return mode() == BackendMode::Server ? "server" : "local";
    }
    bool holdsWriterLock() const;
    const std::string& instanceId() const noexcept { return m_instanceId; }
    DocumentGrants grants() const;
    void setProject(std::string projectId);

    // Shuts down whichever backend is currently active (closing SQLite and releasing
    // writer.lock if Local) and transitions to Refused with `nextRefusal`.
    ShutdownStatus releaseActive(std::chrono::steady_clock::time_point deadline, Error nextRefusal);

    // Explicit ownership transitions (seam for live handoff).
    Result<void> switchToServer(std::string baseUrl, std::string expectedInstance,
                                std::chrono::steady_clock::time_point deadline);
    Result<void> switchToLocal(std::chrono::steady_clock::time_point deadline);

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    const LocalOptions m_options;
    const std::filesystem::path m_dataDir;
    const std::string m_instanceId;

    mutable std::mutex m_mutex;
    std::atomic<BackendMode> m_modeAtomic{BackendMode::Refused};
    BackendMode m_mode = BackendMode::Refused;  // guarded by m_mutex
    // Shared with snapshot() callers whose operations can outlive a backend switch.
    std::shared_ptr<WriteLane> m_writes;        // guarded by m_mutex
    std::shared_ptr<Documents> m_server;        // guarded by m_mutex
    Error m_refusal;                            // guarded by m_mutex
    DocumentGrants m_grants;                    // guarded by m_mutex
    bool m_shuttingDown = false;                // guarded by m_mutex
};

} // namespace nodetool::documents::local::internal
