#pragma once

#include "descriptor_registry.h"
#include "store_common.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/messages.h"

#include <atomic>
#include <chrono>
#include <cstddef>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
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
};

// What a read ended with: the JSON body, or a wire error. A value, built on a
// read thread and read on the IO thread.
struct ReadOutcome {
    std::optional<wire::WireError> error;
    std::string body;
    std::string contentType;
    // Optional JSON header result (used by sql.query for {columns}).
    std::string resultJson;
};

namespace reads {
// Runs one read on `db`. Any thread that owns `db`.
ReadOutcome run(sqlite3* db, const ReadRequest& request, const DescriptorRegistry* registry = nullptr);
// The document as documents.load answers it, with no scope check. Null: the owner has no such document.
store::Json document(sqlite3* db, const std::string& userId, std::string_view kind, const std::string& id);
} // namespace reads

// Thread-safe. `submit` hands a read to one of the read threads, each a
// store::Worker with a read-only connection of its own. No read runs on the
// write lane or on the IO thread.
class ReadStore {
public:
    static Result<std::unique_ptr<ReadStore>> open(const std::filesystem::path& database, std::size_t threads = 2,
                                                   std::shared_ptr<const DescriptorRegistry> registry = nullptr,
                                                   bool enableSqliteVec = false);
    explicit ReadStore(std::vector<std::unique_ptr<store::Worker>> workers,
                       std::shared_ptr<const DescriptorRegistry> registry = nullptr);
    ReadStore(const ReadStore&) = delete;
    ReadStore& operator=(const ReadStore&) = delete;

    // Whether the store serves `procedure`.
    static bool serves(std::string_view procedure);
    // Number of read worker threads available for concurrent read-lane work.
    [[nodiscard]] std::size_t concurrency() const noexcept { return m_workers.size(); }
    // Runs the read on a read thread. `done` runs there, once.
    void submit(ReadRequest request, std::function<void(ReadOutcome)> done);
    // Ends the read threads. Complete: each is joined and its connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    // Owned here. Each worker owns its thread and its connection.
    std::vector<std::unique_ptr<store::Worker>> m_workers;
    // Immutable registry shared read-only with the daemon and write store.
    std::shared_ptr<const DescriptorRegistry> m_registry;
    std::atomic<std::size_t> m_next{0};
};

} // namespace nodetool::daemon::server
