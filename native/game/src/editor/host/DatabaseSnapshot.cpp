#include "editor/host/DatabaseSnapshot.h"

#include <memory>
#include <sqlite3.h>
#include <string>

namespace nodetool::game {

namespace {

struct CloseDb {
  void operator()(sqlite3 *db) const { sqlite3_close_v2(db); }
};
using Db = std::unique_ptr<sqlite3, CloseDb>;

nodetool::Error sqliteError(const std::string &what, sqlite3 *db, int code) {
  const std::string detail = db != nullptr ? sqlite3_errmsg(db) : sqlite3_errstr(code);
  return nodetool::Error{nodetool::Errc::Internal, "cannot copy the database for a read-only open: " + what + ": " + detail, {}};
}

} // namespace

nodetool::Result<void> snapshotDatabase(const std::filesystem::path &source,
                                        const std::filesystem::path &destination) {
  sqlite3 *raw = nullptr;
  int rc = sqlite3_open_v2(source.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr);
  Db from(raw);
  if (rc != SQLITE_OK) {
    return sqliteError("open " + source.string(), from.get(), rc);
  }
  // The writer holds its transaction briefly: wait for it, do not fail.
  sqlite3_busy_timeout(from.get(), 5000);
  raw = nullptr;
  rc = sqlite3_open_v2(destination.string().c_str(), &raw, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nullptr);
  Db to(raw);
  if (rc != SQLITE_OK) {
    return sqliteError("create " + destination.string(), to.get(), rc);
  }
  sqlite3_backup *backup = sqlite3_backup_init(to.get(), "main", from.get(), "main");
  if (backup == nullptr) {
    return sqliteError("start the backup", to.get(), sqlite3_errcode(to.get()));
  }
  // One step copies every page in one read transaction, so a concurrent
  // commit cannot restart or tear the copy.
  rc = sqlite3_backup_step(backup, -1);
  const int finished = sqlite3_backup_finish(backup);
  if (rc != SQLITE_DONE) {
    return sqliteError("copy the pages", nullptr, rc);
  }
  if (finished != SQLITE_OK) {
    return sqliteError("finish the backup", to.get(), finished);
  }
  return {};
}

std::optional<std::filesystem::path> gameWorkspaceFolder(const std::filesystem::path &database,
                                                         const std::string &gameId) {
  std::error_code ec;
  if (database.empty() || gameId.empty() || !std::filesystem::is_regular_file(database, ec)) {
    return std::nullopt;
  }
  sqlite3 *raw = nullptr;
  const int rc = sqlite3_open_v2(database.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr);
  Db db(raw);
  if (rc != SQLITE_OK) {
    return std::nullopt;
  }
  sqlite3_busy_timeout(db.get(), 2000);
  static constexpr char kQuery[] =
      "SELECT w.path FROM games g JOIN nodetool_workspaces w ON w.id = g.workspace_id AND w.user_id = g.user_id "
      "WHERE g.id = ?1 OR (length(?1) = 12 AND substr(g.id, 1, 12) = ?1) LIMIT 2";
  sqlite3_stmt *statement = nullptr;
  if (sqlite3_prepare_v2(db.get(), kQuery, -1, &statement, nullptr) != SQLITE_OK) {
    return std::nullopt;
  }
  std::unique_ptr<sqlite3_stmt, int (*)(sqlite3_stmt *)> owned(statement, sqlite3_finalize);
  sqlite3_bind_text(statement, 1, gameId.c_str(), static_cast<int>(gameId.size()), SQLITE_TRANSIENT);
  std::optional<std::filesystem::path> folder;
  int rows = 0;
  while (sqlite3_step(statement) == SQLITE_ROW) {
    if (++rows > 1) {
      return std::nullopt;
    }
    const auto *text = sqlite3_column_text(statement, 0);
    if (text != nullptr) {
      folder = std::filesystem::path(reinterpret_cast<const char *>(text)); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite UTF-8 text
    }
  }
  if (!folder || !folder->is_absolute()) {
    return std::nullopt;
  }
  return folder;
}

std::unordered_map<std::string, std::filesystem::path>
workspaceFoldersById(const std::filesystem::path &database) {
  std::unordered_map<std::string, std::filesystem::path> out;
  std::error_code ec;
  if (database.empty() || !std::filesystem::is_regular_file(database, ec)) {
    return out;
  }
  sqlite3 *raw = nullptr;
  if (sqlite3_open_v2(database.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) != SQLITE_OK) {
    Db db(raw);
    return out;
  }
  Db db(raw);
  sqlite3_busy_timeout(db.get(), 2000);
  static constexpr char kQuery[] =
      "SELECT id, path FROM nodetool_workspaces WHERE id IS NOT NULL AND path IS NOT NULL AND path != ''";
  sqlite3_stmt *statement = nullptr;
  if (sqlite3_prepare_v2(db.get(), kQuery, -1, &statement, nullptr) != SQLITE_OK) {
    return out;
  }
  std::unique_ptr<sqlite3_stmt, int (*)(sqlite3_stmt *)> owned(statement, sqlite3_finalize);
  while (sqlite3_step(statement) == SQLITE_ROW) {
    const auto *idText = sqlite3_column_text(statement, 0);
    const auto *pathText = sqlite3_column_text(statement, 1);
    if (idText == nullptr || pathText == nullptr) {
      continue;
    }
    const std::string id(reinterpret_cast<const char *>(idText)); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite UTF-8 text
    std::filesystem::path folder(reinterpret_cast<const char *>(pathText)); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite UTF-8 text
    if (!id.empty() && folder.is_absolute()) {
      out.emplace(id, std::move(folder));
    }
  }
  return out;
}

} // namespace nodetool::game
