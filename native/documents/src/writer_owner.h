#pragma once

#include <nodetool/documents/local.h>
#include <nodetool/documents/writer_lock.h>

#include "write_lane.h"

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <string>
#include <string_view>

namespace nodetool::documents::local::internal {

// Snapshot of the active backend taken under WriterOwner::Core::stateMutex.
struct ActiveBackend {
    BackendMode mode = BackendMode::Refused;
    // Shared with in-flight calls and live-handoff callers (independent lifetimes).
    std::shared_ptr<WriteLane> writes;
    std::shared_ptr<Documents> server;
    Error refusal;
};

// Single-writer ownership, live Local <-> Server transition coordinator, and backend-routing
// seam for LocalDocuments.
//
// Enforces at most one SQLite writer per data folder:
//   - Server mode: delegates to nodetool::documents::server over loopback, never acquiring
//     writer.lock or opening SQLite for writes.
//   - Local mode: acquires `<dataDir>/writer.lock` before opening WriteLane, and releases
//     writer.lock only after WriteLane drains/closes SQLite on handoff or shutdown.
//   - Refused mode: rejects writes with a structured Error without opening SQLite.
//
// Live transitions (reprobe, automatic poll, reactive server-loss failover, switchToServer,
// switchToLocal) execute strictly sequentially on one dedicated coordinator thread owned by
// Core:
//   - Local -> Server: raises transition barrier (non-blocking deferred queue for new ops),
//     flushes and settles all accepted local saves through SQLite commit + phase-3 completion,
//     closes SQLite and releases writer.lock, opens loopback ServerDocuments, then drains the
//     barrier queue in FIFO order.
//   - Server -> Local: raises transition barrier, settles/stops in-flight server ops (moving
//     ambiguous mid-flight saves/loads to a priority replay queue with the exact same
//     mutationId), confirms server is down, acquires writer.lock with bounded stop-cancellable
//     retry (returning structured Errc::Busy if held), opens WriteLane, then replays ambiguous
//     ops before draining the barrier queue.
//
// Thread-safe: Core::stateMutex guards mutable mode, active backends, barrier/replay queues,
// command queue, grants, and shutdown flags. Core::shutdownMutex serializes shutdown().
// Core::modeAtomic and Core::epochAtomic allow lock-free noexcept queries.
// Destructor guarantees shutdown() completes so the coordinator thread and active backend are
// stopped and joined with no reference cycles.
class WriterOwner {
public:
    static Result<std::shared_ptr<WriterOwner>> open(LocalOptions options, DocumentGrants grants,
                                                     std::string instanceId);

    // Compatibility constructor for callers passing an already-opened WriteLane without a dataDir.
    static std::shared_ptr<WriterOwner> fromExisting(std::shared_ptr<WriteLane> writes, Error refusal,
                                                     DocumentGrants grants, std::string instanceId);

    struct Core;
    explicit WriterOwner(std::shared_ptr<Core> core);
    ~WriterOwner();
    WriterOwner(const WriterOwner&) = delete;
    WriterOwner& operator=(const WriterOwner&) = delete;

    // Document operations with live transition barrier gating and Server -> Local replay.
    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p);
    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input);
    Op<SaveResult> save(SaveRequest request);
    Op<void> remove(DocumentKind kind, std::string id);
    Op<Bytes> callWriteModule(std::string procedure, std::string input, Priority priority);
    Op<std::string> callServerTrpc(std::string procedure, std::string input, bool mutation);

    ActiveBackend snapshot() const;
    BackendMode mode() const noexcept;
    std::string_view backendName() const noexcept {
        return mode() == BackendMode::Server ? "server" : "local";
    }
    bool holdsWriterLock() const;
    std::uint64_t transitionEpoch() const noexcept;
    const std::string& instanceId() const noexcept;
    DocumentGrants grants() const;
    void setProject(std::string projectId);

    // Serialized probe + live ownership transition.
    Result<BackendMode> reprobe(std::chrono::steady_clock::time_point deadline);
    Result<BackendMode> reprobe();

    // Explicit ownership transitions routed through the serialized coordinator.
    Result<void> switchToServer(std::string baseUrl, std::string expectedInstance,
                                std::chrono::steady_clock::time_point deadline);
    Result<void> switchToLocal(std::chrono::steady_clock::time_point deadline);

    // Shuts down whichever backend is active and transitions to Refused with `nextRefusal`.
    ShutdownStatus releaseActive(std::chrono::steady_clock::time_point deadline, Error nextRefusal);

    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    // Internal test-only introspection & synchronization helpers (per-instance, no global state).
    bool isTransitioning() const;
    std::size_t barrierQueueSize() const;
    void setLocalJobHookForTesting(std::function<void(std::string_view procedure, std::stop_token abortStop)> hook);

private:
    // Shared with the coordinator thread and in-flight server continuations (independent lifetimes).
    std::shared_ptr<Core> m_core;
};

} // namespace nodetool::documents::local::internal
