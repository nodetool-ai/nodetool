#pragma once

#include "save_sql.h"

#include "nodetool/core/lane.h"
#include "nodetool/daemon/wire/errors.h"

#include <nlohmann/json.hpp>

#include <chrono>
#include <exception>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <initializer_list>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

// What the native read store and the native lifecycle store share
// (daemon-native-store.md, "Reads, lifecycle and folders"): the scope input,
// the Personal project rule, rows as JSON and the folder of a project. The
// SQLite handles are those of save_sql.h. Free functions and values with no
// state: each is safe on the thread that owns the connection it is given.
namespace nodetool::daemon::server::store {

using Json = nlohmann::json;
using savesql::Db;
using savesql::Row;
using savesql::Statement;

// An operation that ends with a wire error. A value.
struct Refusal : std::exception {
    explicit Refusal(wire::WireError refused) : error(std::move(refused)) {}
    [[nodiscard]] const char* what() const noexcept override { return error.message.c_str(); }
    wire::WireError error;
};
Refusal refuse(wire::ErrorCode code, std::string message, Json data = nullptr);
// Throws an Internal refusal when `statement` ended with an SQL error: a failed query is never a short answer.
void requireOk(sqlite3* db, const savesql::Statement& statement, std::string_view what);

// The `scope` input of an operation (daemon.md 5.4), as parseProjectScope of
// document-services reads it. No field: no limit. A value.
struct Scope {
    bool all = true;
    bool valid = true;
    std::vector<std::string> projects;

    static Scope of(const Json& input);
    bool names(const std::string& projectId) const;
    // By the id a read answers: a loose row is in its owner's Personal project.
    bool covers(const std::string& userId, const std::string& projectId) const;
};
// The refusal of a malformed scope.
Refusal invalidScope();

// A loose project id: empty, or "default".
bool isLoose(std::string_view projectId) noexcept;
// The project a read names for a row of `userId`: Personal for a loose row.
std::string answeredProject(const std::string& userId, const std::string& projectId);
// The SQL condition of projectScopeCondition of the models on `column`, with
// its values appended to `values`.
std::string projectCondition(const std::string& column, const std::string& userId, const std::string& projectId,
                             std::vector<std::string>& values);

std::string stringOf(const Json& object, std::string_view key);
// A 12-character prefix of a 32-hex id (isShortResourceId of the protocol).
bool isShortId(std::string_view id) noexcept;

// new Date().toISOString() of now, bounded ISO-8601 UTC timestamp parser, and a revision
// strictly later than `previous` both chronologically and lexicographically (N7).
std::string nowIso();
std::optional<std::int64_t> parseIsoMs(std::string_view text) noexcept;
// Returns nullopt if `previous` is not a valid bounded ISO-8601 timestamp or if advancing
// past it would overflow 9999-12-31T23:59:59.999Z (N7).
std::optional<std::string> tryNextIsoAfter(const std::string& previous);
std::string nextIsoAfter(const std::string& previous);

// Checked monotonic revision increment (CPP-130): returns nullopt when negative or INT64_MAX.
std::optional<std::int64_t> tryNextRevision(std::int64_t current) noexcept;

// Opens the database. Read-only connections also run under query_only.
// Optional `vfsName` selects a registered SQLite VFS (used by durability trace tests).
// When `createIfMissing` is true (read-write only), passes SQLITE_OPEN_CREATE.
// When `enableSqliteVec` is true, registers the statically linked sqlite-vec extension.
Db openDb(const std::filesystem::path& database, bool readOnly, std::string* error, const char* vfsName = nullptr,
          bool createIfMissing = false, bool enableSqliteVec = false);

// A row as the models answer it: the columns in `json` parsed from their
// text, the columns in `boolean` as true or false, every other column as stored.
Json rowJson(const Row& row, std::initializer_list<std::string_view> json, std::initializer_list<std::string_view> boolean = {});
Json cellJson(const savesql::Cell& cell);

// The row of `table` with this id that `userId` owns (D2): the full id, or an
// exact 12-character prefix with one match. Two matches are a refusal.
struct Found {
    std::optional<Row> row;
    std::optional<Refusal> refusal;
};
Found findOwned(sqlite3* db, const std::string& table, const std::string& userId, const std::string& id);
// Like findOwned, but applies `scope` to short 12-hex prefix queries before LIMIT 2 (CPP-134).
Found findOwnedScoped(sqlite3* db, const std::string& table, const std::string& userId, const std::string& id,
                      const Scope& scope);

// The table of a document kind of the wire ("image_document", or the lane's "sketch"). Empty: no such kind.
std::string_view documentTable(std::string_view kind) noexcept;

// The folder of a project of `userId`, from `projects` and `nodetool_workspaces`
// (D2: both rows are the owner's). Nullopt: no such project, or it has no
// folder on this disk. The path is absolute, a directory, and free of links
// (canonical), so a file placed under it stays inside it.
struct ProjectFolder {
    std::string projectId;
    std::filesystem::path folder;
};
std::optional<ProjectFolder> folderOf(sqlite3* db, const std::string& userId, const std::string& projectId);
// The folders of the owner's workspace rows that are on a disk (workspaces.folders, D13).
std::vector<std::string> workspaceFolders(sqlite3* db, const std::string& userId);
// Whether `path` is inside `folder` after symlinks and `..` segments are resolved.
// Rejects `..` final segments, symlink escapes (including dangling symlinks), and symlink loops.
bool insideFolder(const std::filesystem::path& folder, const std::filesystem::path& path);

// One thread with one SQLite connection and a queue of jobs. Thread-safe:
// `post`, `postWithDb` and `shutdown` hand work to the thread through a mutex-guarded queue.
// The thread, a std::jthread this object owns, is the only one that touches
// the connection, and it closes the connection before it ends.
class Worker {
public:
    using Job = std::function<void(sqlite3*)>;
    using DbJob = std::function<void(Db&)>;
    explicit Worker(Db db);
    ~Worker();
    Worker(const Worker&) = delete;
    Worker& operator=(const Worker&) = delete;

    // Runs `job` on the thread. After shutdown() began the job is dropped.
    void post(Job job);
    // Runs `job` on the thread with mutable access to the owned Db handle (e.g. for connection recovery).
    void postWithDb(DbJob job);
    // Ends the thread after the queued jobs. Complete: the thread is joined and the connection is closed.
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);

    struct State;

private:
    // Shared with the thread, which holds it until it has ended.
    std::shared_ptr<State> m_state;
    // Joined in shutdown(). After TimedOut the daemon ends the process and never destroys it.
    std::jthread m_thread;
};

} // namespace nodetool::daemon::server::store
