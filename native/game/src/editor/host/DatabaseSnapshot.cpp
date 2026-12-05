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

} // namespace nodetool::game
