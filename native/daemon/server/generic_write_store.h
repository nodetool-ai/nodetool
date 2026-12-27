#pragma once

#include "descriptor_registry.h"
#include "file_batch.h"
#include "store_common.h"

#include "nodetool/core/folder_roots.h"
#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/messages.h"

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The shared generic write worker of the v2 daemon (T2, T3, T13):
// serves `rows.write` (generic_write), `rows.put`/`rows.patch`/`rows.batch`
// (row_generic), and the internal `kEnsurePersonal` helper for `rows.list(project)`.
namespace nodetool::daemon::server {

// One accepted generic write. A value.
namespace genericwrite { struct PruneState; }

struct RowWriteRequest {
    std::string method;  // "rows.write", "rows.put", "rows.patch", "rows.batch", documents.* live ops, kEnsurePersonal, or kFlushDirtyJson
    std::string userId;
    std::string input;
    std::uint64_t maxReplyBytes = wire::Limits{}.maxPayloadBytes;
    std::string writerInstance;
    std::string binaryPayload = {};
};

// What the write ended with. A value, built on the store's worker and read on the IO thread.
struct RowWriteOutcome {
    std::optional<wire::WireError> error;
    // The JSON result of the response. Empty: `{}`.
    std::string result;
    // The response payload. Empty: no payload.
    std::string payload;
    // Events emitted by the write (e.g. Personal project creation or live document mutations).
    std::vector<wire::ChangeEvent> events;
    // Non-fatal file warning text if any.
    std::string fileFailure;
    // True when rows.write or live op replayed an already-committed mutationId (emits no new events).
    bool replayed = false;
    // Column-backed JSON document dirtied (file_hash = NULL) to schedule 500 ms debounced folder flush.
    std::optional<std::pair<std::string, std::string>> dirtyJsonDoc;
    // Column-backed JSON document flushed synchronously (e.g. checkpoint) to clear pending debounce entry.
    std::optional<std::pair<std::string, std::string>> flushedJsonDoc;
};

namespace genericstore {

// Internal daemon write that ensures the owner's Personal project row exists
// before the first `rows.list` of kind `project`. No client can send this directly.
inline constexpr std::string_view kEnsurePersonal = "\x01personal";
// Internal daemon write flushing one dirty column-backed JSON row under FolderLock.
inline constexpr std::string_view kFlushDirtyJson = "\x01flushdirty";
// Internal serialized snapshot read for file-authoritative live documents (CPP-56).
inline constexpr std::string_view kLiveSnapshotSerialized = "\x01livesnapshot";

// Runs `kEnsurePersonal` or `rowgeneric::write` directly on `db` (for tests or worker).
RowWriteOutcome run(sqlite3* db, const RowWriteRequest& request, const DescriptorRegistry* registry = nullptr);

} // namespace genericstore

// Thread-safe. `submit` hands the write to one store::Worker, which owns the
// write connection. The daemon's write scheduler releases one write at a time
// (D12), so this worker never writes concurrently with GapStore or SqlStore.
class GenericWriteStore {
public:
    static Result<std::unique_ptr<GenericWriteStore>> open(const std::filesystem::path& database,
                                                           std::shared_ptr<const DescriptorRegistry> registry = nullptr,
                                                           std::shared_ptr<FolderRoots> roots = nullptr,
                                                           filebatch::StagedRegistry stagedRegistry = {},
                                                           std::shared_ptr<filebatch::Hooks> fileHooks = nullptr,
                                                           const char* vfsName = nullptr);
    GenericWriteStore(std::filesystem::path database, std::unique_ptr<store::Worker> worker,
                      std::shared_ptr<const DescriptorRegistry> registry = nullptr,
                      std::shared_ptr<FolderRoots> roots = nullptr,
                      filebatch::StagedRegistry stagedRegistry = {},
                      std::shared_ptr<filebatch::Hooks> fileHooks = nullptr);
    GenericWriteStore(const GenericWriteStore&) = delete;
    GenericWriteStore& operator=(const GenericWriteStore&) = delete;
    ~GenericWriteStore() = default;

    // Runs the write on the store's thread. `done` runs there, once.
    void submit(RowWriteRequest request, std::function<void(RowWriteOutcome)> done);
    // Synchronously flushes all dirty column-backed JSON rows (`file_path IS NOT NULL AND file_hash IS NULL`)
    // on the worker thread under FolderLock before shutdown (Daemon::beginDrain).
    // Returns true if flush completed before `deadline`.
    bool flushAllDirtyJsonRows(std::chrono::steady_clock::time_point deadline, std::vector<std::string>* warnings = nullptr);
    // Ends the thread. Complete: it is joined and the connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    // Test hooks: pause after the next rows.write commit, or _exit(70) right after committing `mutationId`.
    void holdAfterCommit(std::uint32_t ms);
    void crashAfterCommit(std::string mutationId);
#endif

private:
    struct TestHooks;
    const std::filesystem::path m_database;
    std::shared_ptr<const DescriptorRegistry> m_registry;
    std::shared_ptr<FolderRoots> m_roots;
    filebatch::StagedRegistry m_stagedRegistry;
    std::shared_ptr<filebatch::Hooks> m_fileHooks;
    std::shared_ptr<TestHooks> m_testHooks;
    // Touched only on m_worker's single thread. Shared with worker closures so teardown is safe.
    std::shared_ptr<genericwrite::PruneState> m_pruneState;
    std::unique_ptr<store::Worker> m_worker;
};

} // namespace nodetool::daemon::server
