#pragma once

#include "file_batch.h"
#include "store_common.h"

#include "nodetool/core/folder_roots.h"
#include "nodetool/core/lane.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/messages.h"

#include <nlohmann/json.hpp>

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// Guarded SQL escape hatch (sql.v1, daemon-generic-store.md section 3.8 and T8).
// Provides read-lane sql.query execution and write-lane sql.exec, sql.batch,
// and leased interactive sql.tx.* transactions with sqlite3_set_authorizer
// enforcement and synchronized sqlite3_interrupt cancellation.
namespace nodetool::daemon::server {

// Result of one SQL operation. Immutable value built on a worker thread and
// consumed on the IO thread.
struct SqlOutcome {
    std::optional<wire::WireError> error;
    nlohmann::json result = nlohmann::json::object();
    std::string payload;
    // True when SQLite automatically rolled back an interactive transaction
    // (sqlite3_get_autocommit() != 0 after a statement error).
    bool transactionClosed = false;
    // True when the operation observed lease cancellation before or during execution.
    bool cancelled = false;
    // True when sql.tx.commit won the synchronized commit point and committed (N5).
    bool committed = false;
};

namespace sqlstore {

// Procedure name used on ReadStore for read-lane sql.query.
inline constexpr std::string_view kReadQueryProcedure = "sql.query";
// Procedure name used on ReadStore for read-lane mutations.find (mutations.v1, NEW1).
inline constexpr std::string_view kMutationsFindProcedure = "mutations.find";

// Validates a database selector ("main" or "vectors", defaulting to "main").
// Rejects "vectors" with Unsupported when no vector DB is configured.
std::optional<wire::WireError> validateDatabaseSelector(const nlohmann::json& params, bool vectorsConfigured = false);

// Validates a savepoint identifier: ^[A-Za-z_][A-Za-z0-9_]*$ (max 128 chars).
bool isValidSavepointName(std::string_view name) noexcept;

// Runs a read-only sql.query on a ReadStore SQLite connection (which already
// has PRAGMA query_only = ON). Installs the sql.v1 authorizer around prepare/step.
// Safe on the thread that owns `db`.
SqlOutcome runReadQuery(sqlite3* db, const nlohmann::json& params, std::uint64_t maxReplyBytes);

// Guarded mutations.v1 operations (NEW1). Internal daemon kinds starting with "__"
// are rejected; prune never deletes internal markers or pending file-batch markers.
SqlOutcome runMutationsFind(sqlite3* db, const nlohmann::json& params);
SqlOutcome runMutationsWrite(sqlite3* db, const std::filesystem::path& database, std::string_view method,
                             const nlohmann::json& params);

} // namespace sqlstore

// Thread-safe SQL write store owning one dedicated write store::Worker and
// synchronized lease cancellation state for interactive transactions.
// The IO thread calls submit* and cancelLease; the worker thread owns the
// sqlite3* connection and is the only thread that prepares/steps statements.
class SqlStore {
public:
    struct LeaseControl;

    static Result<std::unique_ptr<SqlStore>> open(const std::filesystem::path& database,
                                                  std::shared_ptr<FolderRoots> roots = nullptr,
                                                  filebatch::StagedRegistry stagedRegistry = {},
                                                  std::shared_ptr<filebatch::Hooks> fileHooks = nullptr,
                                                  const char* vfsName = nullptr,
                                                  bool createIfMissing = false,
                                                  bool enableSqliteVec = false);
    SqlStore(std::filesystem::path database, std::unique_ptr<store::Worker> worker, std::shared_ptr<LeaseControl> control,
             std::shared_ptr<FolderRoots> roots = nullptr,
             filebatch::StagedRegistry stagedRegistry = {},
             std::shared_ptr<filebatch::Hooks> fileHooks = nullptr);
    SqlStore(const SqlStore&) = delete;
    SqlStore& operator=(const SqlStore&) = delete;
    ~SqlStore();

    // Standalone sql.exec in one BEGIN IMMEDIATE transaction.
    void execStandalone(nlohmann::json params, std::uint64_t maxReplyBytes, std::function<void(SqlOutcome)> done);

    // Standalone sql.batch in one BEGIN IMMEDIATE transaction (with optional staged files).
    void batch(nlohmann::json params, std::vector<filebatch::FileOp> files, std::string userId,
               std::uint64_t maxReplyBytes, std::function<void(SqlOutcome)> done);

    // Interactive transaction lifecycle (synchronized with `generation`).
    void beginTx(std::uint64_t generation, std::function<void(SqlOutcome)> done);
    void queryInTx(std::uint64_t generation, nlohmann::json params, std::uint64_t maxReplyBytes, std::function<void(SqlOutcome)> done);
    void execInTx(std::uint64_t generation, nlohmann::json params, std::uint64_t maxReplyBytes, std::function<void(SqlOutcome)> done);
    void savepointInTx(std::uint64_t generation, std::string action, std::string name, std::function<void(SqlOutcome)> done);
    void commitTx(std::uint64_t generation, std::vector<filebatch::FileOp> files, std::string userId,
                  std::function<void(SqlOutcome)> done);
    void rollbackTx(std::uint64_t generation, std::function<void(SqlOutcome)> done);

    // Guarded mutations.v1 operations (NEW1), standalone or inside an active sql.tx lease.
    void mutationsStandalone(std::string method, nlohmann::json params, std::function<void(SqlOutcome)> done);
    void mutationsInTx(std::uint64_t generation, std::string method, nlohmann::json params,
                       std::function<void(SqlOutcome)> done);

    // Cancels `generation`: marks it cancelled under LeaseControl::mutex,
    // invokes sqlite3_interrupt if `generation` is currently executing a
    // statement (never interrupting a later generation), then posts a cleanup
    // rollback job on the worker and invokes `onCleanedUp` once autocommit is
    // restored.
    void cancelLease(std::uint64_t generation, std::function<void()> onCleanedUp);

    // Stops the worker thread and closes its SQLite connection.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

private:
    const std::filesystem::path m_database;
    // Shared with the daemon for project folder root checks on file-bearing commits.
    std::shared_ptr<FolderRoots> m_roots;
    // Thread-safe staging registry callbacks backed by GapStore weak_ptr.
    filebatch::StagedRegistry m_stagedRegistry;
    // Shared with the daemon for durability trace & fault hooks.
    std::shared_ptr<filebatch::Hooks> m_fileHooks;
    // Shared with the worker thread to synchronize sqlite3_interrupt and
    // connection teardown without raw pointer races.
    std::shared_ptr<LeaseControl> m_control;
    // Owned here. The worker owns its thread and the SQLite write connection.
    std::unique_ptr<store::Worker> m_worker;
};

} // namespace nodetool::daemon::server
