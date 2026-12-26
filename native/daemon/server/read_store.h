#pragma once

#include "descriptor_registry.h"
#include "store_common.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/messages.h"

#include <chrono>
#include <cstddef>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

// The C++ reads of the daemon (daemon-native-store.md, "Reads, lifecycle and
// folders"; daemon.md 7.2, 11.1): documents.load, the get, getMany and list of
// each row kind, versions.list and workspaces.folders, straight from SQLite.
// Every row is the daemon owner's (D2) and inside the `scope` input (5.4).
namespace nodetool::daemon::server {

// One read: a procedure name of the read catalogue ("assets.get",
// "documents.load", "versions.list", ...) and its JSON input. A value.
struct ReadRequest {
    std::string userId;
    std::string procedure;
    std::string input;
    std::uint64_t maxReplyBytes = wire::Limits{}.maxPayloadBytes;
    // Optional row kind for rows.list nextCursor computation on read workers.
    std::string kind;
};

// What a read ended with: the JSON body, or a wire error. A value, built on a
// read thread and read on the IO thread.
struct ReadOutcome {
    std::optional<wire::WireError> error;
    std::string body;
    std::string contentType;
    // Optional JSON header result (used by sql.query, documents.load, rows.list).
    std::string resultJson;
};

namespace reads {
// Runs one read on `db`. Any thread that owns `db`.
ReadOutcome run(sqlite3* db, const ReadRequest& request, const DescriptorRegistry* registry = nullptr);
// The document as documents.load answers it, with no scope check. Null: the owner has no such document.
store::Json document(sqlite3* db, const std::string& userId, std::string_view kind, const std::string& id);
} // namespace reads

// Thread-safe: `m_state->mutex` guards the shared job queue and shutdown state.
// `submit` enqueues a read into the shared pool queue so slow reads cannot
// head-of-line block fast reads on another thread. Each worker thread owns one
// read-only SQLite connection and closes it before exiting.
class ReadStore {
public:
    // Default read-pool size: clamp(hardware_concurrency() / 2, 4, 8).
    [[nodiscard]] static std::size_t defaultConcurrency() noexcept;
    static Result<std::unique_ptr<ReadStore>> open(const std::filesystem::path& database, std::size_t threads = 0,
                                                   std::shared_ptr<const DescriptorRegistry> registry = nullptr,
                                                   bool enableSqliteVec = false);
    ~ReadStore();
    ReadStore(const ReadStore&) = delete;
    ReadStore& operator=(const ReadStore&) = delete;

    // Whether the store serves `procedure`.
    static bool serves(std::string_view procedure);
    // Number of read worker threads available for concurrent read-lane work.
    [[nodiscard]] std::size_t concurrency() const noexcept { return m_concurrency; }
    // Runs the read on a read thread. `done` runs there, once.
    void submit(ReadRequest request, std::function<void(ReadOutcome)> done);
    // Ends the read threads. Complete: each is joined and its connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    // Test hook invoked on the worker thread immediately before reads::run().
    void setBeforeRunHookForTest(std::function<void(const ReadRequest&)> hook);
    // Test helper that injects std::system_error when starting worker `failAtWorker`.
    static Result<std::unique_ptr<ReadStore>> openWithInjectedWorkerFailureForTest(
        const std::filesystem::path& database, std::size_t threads, std::size_t failAtWorker,
        std::shared_ptr<const DescriptorRegistry> registry = nullptr, bool enableSqliteVec = false);
#endif

private:
    struct State;
    static Result<std::unique_ptr<ReadStore>> openImpl(const std::filesystem::path& database, std::size_t threads,
                                                       std::shared_ptr<const DescriptorRegistry> registry,
                                                       bool enableSqliteVec,
                                                       std::optional<std::size_t> failAtWorkerForTest);

public:
    // For open() only: no other code can name State.
    ReadStore(std::shared_ptr<State> state, std::vector<std::jthread> threads, std::size_t concurrency);

private:
    // Shared with the worker threads, which hold it until they exit.
    std::shared_ptr<State> m_state;
    // Joined in shutdown(). After TimedOut the daemon ends the process and never destroys it.
    std::vector<std::jthread> m_threads;
    std::size_t m_concurrency = 0;
};

} // namespace nodetool::daemon::server
