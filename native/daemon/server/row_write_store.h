#pragma once

#include "store_common.h"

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

// The C++ row writes of the daemon (daemon.md 7.6, guest removal step A3):
// threads.create, threads.update, threads.remove, messages.create,
// workflows.create, workflows.remove, entities.upsert, entities.update,
// entities.remove, projects.update and projects.remove. Each checks its input
// and the session's scope (5.4) and writes the rows that the chat module, the
// row write module and the project service of the Node server write.
namespace nodetool::daemon::server {

// One accepted write. A value.
struct RowWriteRequest {
    std::string method;  // of the wire: "threads.remove", "projects.update"
    std::string userId;
    // The row input, with `scope` for a limited session.
    std::string input;
    // The payload limit of the session (4.2). A row write whose answer is
    // larger is refused with too_large before its commit.
    std::uint64_t maxReplyBytes = wire::Limits{}.maxPayloadBytes;
};

// What the write ended with. A value, built on the store's thread and read on the IO thread.
struct RowWriteOutcome {
    std::optional<wire::WireError> error;
    // The JSON result of the response. Empty: `{}`.
    std::string result;
    // The response payload: the row a write answers. Empty: no payload.
    std::string payload;
    // The events of a project write. The daemon stamps the writer. A row write
    // of rows.write.v1 has none here: rowWriteEvents makes them from `payload`.
    std::vector<wire::ChangeEvent> events;
    // Why a project file was not written or removed. The commit stands.
    std::string fileFailure;
};

namespace rowwrites {

// The method of the daemon's own write that makes the owner's Personal project
// when it is missing (Project.ensurePersonal). The daemon runs it before the
// first project list of an owner, as projects.list of the server does. No
// client can send it: no method rule names it.
inline constexpr std::string_view kEnsurePersonal = "\x01personal";

// True for a method this store runs.
bool serves(std::string_view method) noexcept;
// Runs one write on the write connection `db` of `database`. The thread that owns `db`.
RowWriteOutcome run(sqlite3* db, const std::filesystem::path& database, const RowWriteRequest& request);

} // namespace rowwrites

// Thread-safe. `submit` hands the write to the one store::Worker, which owns
// the write connection. The daemon's write scheduler releases one write at a
// time (D12), so the store never writes while another store writes.
class RowWriteStore {
public:
    static Result<std::unique_ptr<RowWriteStore>> open(const std::filesystem::path& database);
    RowWriteStore(std::filesystem::path database, std::unique_ptr<store::Worker> worker);
    RowWriteStore(const RowWriteStore&) = delete;
    RowWriteStore& operator=(const RowWriteStore&) = delete;
    ~RowWriteStore() = default;

    // Runs the write on the store's thread. `done` runs there, once.
    void submit(RowWriteRequest request, std::function<void(RowWriteOutcome)> done);
    // Ends the thread. Complete: it is joined and the connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    const std::filesystem::path m_database;
    // Owned here. The worker owns its thread and the write connection.
    std::unique_ptr<store::Worker> m_worker;
};

} // namespace nodetool::daemon::server
