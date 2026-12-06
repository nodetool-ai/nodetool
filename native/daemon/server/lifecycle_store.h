#pragma once

#include "store_common.h"

#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/messages.h"

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The C++ lifecycle of documents (daemon-native-store.md, "Reads, lifecycle
// and folders"; daemon.md 7.1): documents.create and documents.remove of the
// five document kinds of the wire. Each checks the session's scope (5.4),
// writes or cascades in one transaction, deletes the document's reference
// sets (D1) and writes or removes the project file under the folder lock.
namespace nodetool::daemon::server {

// One accepted create or remove. A value.
struct LifecycleRequest {
    bool create = false;
    std::string userId;
    std::string kind;   // of the wire: "image_document", not "sketch"
    // create: the body with `id` and, for a limited session, `scope`. remove: `{id, scope?}`.
    std::string input;
};

// What the operation ended with. A value, built on the store's thread and read on the IO thread.
struct LifecycleOutcome {
    std::optional<wire::WireError> error;
    // create: the document as documents.load answers it. remove: empty.
    std::string payload;
    // The events of the commit. The daemon stamps the writer.
    std::vector<wire::ChangeEvent> events;
    // Why the project file was not written or removed. The commit stands.
    std::string fileFailure;
};

namespace lifecycle {
// Runs inside the transaction of a create once the row of `id` is written or
// found, before the commit. A store::Refusal it throws rolls the create back.
using BeforeCommit = std::function<void(sqlite3* db, const std::string& id)>;
// Runs one operation on the write connection `db` of `database`. The thread
// that owns `db`. workflows.create measures its answer in `beforeCommit` (4.2).
LifecycleOutcome run(sqlite3* db, const std::filesystem::path& database, const LifecycleRequest& request,
                     const BeforeCommit& beforeCommit = {});
// The id of the owner's Personal project. The row is made when it is missing (Project.ensurePersonal).
std::string ensurePersonal(sqlite3* db, const std::string& userId);
// The content of every run trace that names the row as a parent expires
// (eraseRunTraceParentForModelDeletion of the models). Inside the caller's transaction.
void eraseRunTraces(sqlite3* db, const std::string& parentKind, const std::string& id);
} // namespace lifecycle

// Thread-safe. `submit` hands the operation to the one store::Worker, which
// owns the write connection. The daemon's write scheduler releases one write
// at a time (D12), so the store never writes while the lane or the gap store writes.
class LifecycleStore {
public:
    static Result<std::unique_ptr<LifecycleStore>> open(const std::filesystem::path& database);
    LifecycleStore(std::filesystem::path database, std::unique_ptr<store::Worker> worker);
    LifecycleStore(const LifecycleStore&) = delete;
    LifecycleStore& operator=(const LifecycleStore&) = delete;
    ~LifecycleStore() = default;

    // Runs the operation on the store's thread. `done` runs there, once.
    void submit(LifecycleRequest request, std::function<void(LifecycleOutcome)> done);
    // Ends the thread. Complete: it is joined and the connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    const std::filesystem::path m_database;
    // Owned here. The worker owns its thread and the write connection.
    std::unique_ptr<store::Worker> m_worker;
};

} // namespace nodetool::daemon::server
