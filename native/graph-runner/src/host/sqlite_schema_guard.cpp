#include "host/sqlite_schema_guard_internal.h"

#include <cctype>
#include <filesystem>
#include <memory>
#include <string>
#include <system_error>

namespace gr {
namespace {

namespace fs = std::filesystem;

struct SqliteDbCloser {
  void operator()(sqlite3* db) const noexcept {
    if (db != nullptr) sqlite3_close_v2(db);
  }
};
using SqliteDbPtr = std::unique_ptr<sqlite3, SqliteDbCloser>;

struct SqliteStmtFinalizer {
  void operator()(sqlite3_stmt* stmt) const noexcept {
    if (stmt != nullptr) sqlite3_finalize(stmt);
  }
};
using SqliteStmtPtr = std::unique_ptr<sqlite3_stmt, SqliteStmtFinalizer>;

bool isValidIdentifier(const std::string& name) {
  if (name.empty()) return false;
  const unsigned char first = static_cast<unsigned char>(name.front());
  if (!(std::isalpha(first) || first == '_')) return false;
  for (size_t i = 1; i < name.size(); ++i) {
    const unsigned char c = static_cast<unsigned char>(name[i]);
    if (!(std::isalnum(c) || c == '_')) return false;
  }
  return true;
}

SqliteSchemaCheckResult makeError(SqliteSchemaStatus status,
                                  std::string code,
                                  const SqliteSchemaGuard& guard,
                                  std::string actualVersion,
                                  std::string message) {
  return SqliteSchemaCheckResult{
      status,
      std::move(code),
      guard.expectedVersion,
      std::move(actualVersion),
      std::move(message),
  };
}

std::string sqliteErrorMessage(sqlite3* db, int rc) {
  if (db != nullptr) {
    const char* msg = sqlite3_errmsg(db);
    if (msg != nullptr && msg[0] != '\0') return msg;
  }
  const char* fallback = sqlite3_errstr(rc);
  return fallback != nullptr ? fallback : "unknown SQLite error";
}

SqliteSchemaCheckResult validateGuard(const SqliteSchemaGuard& guard) {
  if (guard.expectedVersion.empty()) {
    return makeError(SqliteSchemaStatus::Error, "invalid_guard_config", guard, {},
                     "SqliteSchemaGuard requires a non-empty expectedVersion");
  }
  if (!isValidIdentifier(guard.trackingTable)) {
    return makeError(SqliteSchemaStatus::Error, "invalid_guard_config", guard, {},
                     "SqliteSchemaGuard trackingTable must be a valid SQLite identifier: '" +
                         guard.trackingTable + "'");
  }
  if (guard.busyTimeoutMs < 0) {
    return makeError(SqliteSchemaStatus::Error, "invalid_guard_config", guard, {},
                     "SqliteSchemaGuard busyTimeoutMs must be non-negative");
  }
  return SqliteSchemaCheckResult{SqliteSchemaStatus::Match, {}, guard.expectedVersion, {}, {}};
}

}  // namespace

namespace host {

bool shouldGuardSqlitePath(const std::string& resolvedPath,
                           const SqliteSchemaGuard& guard) {
  if (!guard.enabled()) return false;
  if (guard.databaseFilename.empty()) return true;
  return fs::path(resolvedPath).filename().string() == guard.databaseFilename;
}

SqliteSchemaCheckResult checkSqliteSchemaVersion(sqlite3* db,
                                                 const SqliteSchemaGuard& guard) {
  const SqliteSchemaCheckResult valid = validateGuard(guard);
  if (!valid.ok()) return valid;
  if (db == nullptr) {
    return makeError(SqliteSchemaStatus::Error, "sqlite_open_error", guard, {},
                     "SQLite database handle is null");
  }

  // Step 1: check whether the configured migration tracking table exists.
  // Preparing against sqlite_master also surfaces SQLITE_NOTADB / SQLITE_CORRUPT
  // for non-database or corrupted files.
  bool hasTrackingTable = false;
  {
    sqlite3_stmt* rawStmt = nullptr;
    const int rc = sqlite3_prepare_v2(
        db,
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
        -1, &rawStmt, nullptr);
    SqliteStmtPtr stmt(rawStmt);
    if (rc != SQLITE_OK) {
      const char* code = (rc == SQLITE_NOTADB || rc == SQLITE_CORRUPT || rc == SQLITE_CANTOPEN)
                             ? "sqlite_open_error"
                             : "sqlite_query_error";
      return makeError(SqliteSchemaStatus::Error, code, guard, {},
                       "Failed to inspect SQLite schema: " + sqliteErrorMessage(db, rc));
    }
    const int bindRc = sqlite3_bind_text(
        stmt.get(), 1, guard.trackingTable.data(),
        static_cast<int>(guard.trackingTable.size()), SQLITE_TRANSIENT);
    if (bindRc != SQLITE_OK) {
      return makeError(SqliteSchemaStatus::Error, "sqlite_query_error", guard, {},
                       "Failed to bind tracking table name: " + sqliteErrorMessage(db, bindRc));
    }
    const int stepRc = sqlite3_step(stmt.get());
    if (stepRc == SQLITE_ROW) {
      hasTrackingTable = true;
    } else if (stepRc != SQLITE_DONE) {
      const char* code = (stepRc == SQLITE_NOTADB || stepRc == SQLITE_CORRUPT)
                             ? "sqlite_open_error"
                             : "sqlite_query_error";
      return makeError(SqliteSchemaStatus::Error, code, guard, {},
                       "Failed to query sqlite_master: " + sqliteErrorMessage(db, stepRc));
    }
  }

  // Step 2: if tracking table exists, compare its latest version to expectedVersion.
  if (hasTrackingTable) {
    const std::string sql =
        "SELECT version FROM \"" + guard.trackingTable + "\" ORDER BY version DESC LIMIT 1";
    sqlite3_stmt* rawStmt = nullptr;
    const int rc = sqlite3_prepare_v2(db, sql.c_str(), -1, &rawStmt, nullptr);
    SqliteStmtPtr stmt(rawStmt);
    if (rc != SQLITE_OK) {
      return makeError(SqliteSchemaStatus::Error, "sqlite_query_error", guard, {},
                       "Failed to read schema version from '" + guard.trackingTable +
                           "': " + sqliteErrorMessage(db, rc));
    }
    const int stepRc = sqlite3_step(stmt.get());
    if (stepRc == SQLITE_ROW) {
      const unsigned char* text = sqlite3_column_text(stmt.get(), 0);
      const int bytes = sqlite3_column_bytes(stmt.get(), 0);
      const std::string actual =
          text != nullptr ? std::string(reinterpret_cast<const char*>(text), static_cast<size_t>(bytes))
                          : std::string();
      if (actual == guard.expectedVersion) {
        return SqliteSchemaCheckResult{
            SqliteSchemaStatus::Match, {}, guard.expectedVersion, actual, {}};
      }
      return makeError(
          SqliteSchemaStatus::VersionMismatch, "schema_version_mismatch", guard, actual,
          "Shared SQLite database schema version mismatch: database is at version '" + actual +
              "', expected '" + guard.expectedVersion + "'; refusing to open or migrate");
    }
    if (stepRc == SQLITE_DONE) {
      return makeError(
          SqliteSchemaStatus::VersionMismatch, "schema_version_mismatch", guard, {},
          "Shared SQLite database tracking table '" + guard.trackingTable +
              "' has no applied migrations; expected '" + guard.expectedVersion +
              "'; refusing to open or migrate");
    }
    return makeError(SqliteSchemaStatus::Error, "sqlite_query_error", guard, {},
                     "Failed to step schema version query: " + sqliteErrorMessage(db, stepRc));
  }

  // Step 3: tracking table is absent. Allow a fresh empty database (zero user
  // tables), but refuse any database that already contains user tables.
  {
    sqlite3_stmt* rawStmt = nullptr;
    const int rc = sqlite3_prepare_v2(
        db,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1",
        -1, &rawStmt, nullptr);
    SqliteStmtPtr stmt(rawStmt);
    if (rc != SQLITE_OK) {
      return makeError(SqliteSchemaStatus::Error, "sqlite_query_error", guard, {},
                       "Failed to inspect existing SQLite tables: " + sqliteErrorMessage(db, rc));
    }
    const int stepRc = sqlite3_step(stmt.get());
    if (stepRc == SQLITE_DONE) {
      return SqliteSchemaCheckResult{SqliteSchemaStatus::Fresh, {}, guard.expectedVersion, {}, {}};
    }
    if (stepRc == SQLITE_ROW) {
      const unsigned char* text = sqlite3_column_text(stmt.get(), 0);
      const int bytes = sqlite3_column_bytes(stmt.get(), 0);
      const std::string tableName =
          text != nullptr ? std::string(reinterpret_cast<const char*>(text), static_cast<size_t>(bytes))
                          : std::string();
      return makeError(
          SqliteSchemaStatus::UntrackedSchema, "untracked_schema", guard, {},
          "Shared SQLite database contains existing tables (including '" + tableName +
              "') without tracking table '" + guard.trackingTable +
              "'; refusing to open or migrate");
    }
    return makeError(SqliteSchemaStatus::Error, "sqlite_query_error", guard, {},
                     "Failed to step existing-table check: " + sqliteErrorMessage(db, stepRc));
  }
}

}  // namespace host

SqliteSchemaCheckResult checkSqliteSchemaVersion(const std::string& databasePath,
                                                 const SqliteSchemaGuard& guard) {
  const SqliteSchemaCheckResult valid = validateGuard(guard);
  if (!valid.ok()) return valid;
  if (databasePath.empty()) {
    return makeError(SqliteSchemaStatus::Error, "sqlite_open_error", guard, {},
                     "Database path must not be empty");
  }

  std::error_code ec;
  const fs::file_status st = fs::status(databasePath, ec);
  if (ec == std::errc::no_such_file_or_directory || st.type() == fs::file_type::not_found) {
    return SqliteSchemaCheckResult{SqliteSchemaStatus::Fresh, {}, guard.expectedVersion, {}, {}};
  }
  if (ec) {
    return makeError(SqliteSchemaStatus::Error, "sqlite_open_error", guard, {},
                     "Cannot stat SQLite database '" + databasePath + "': " + ec.message());
  }
  if (fs::is_directory(st)) {
    return makeError(SqliteSchemaStatus::Error, "sqlite_open_error", guard, {},
                     "SQLite database path is a directory: " + databasePath);
  }

  sqlite3* rawDb = nullptr;
  constexpr int kOpenFlags = static_cast<int>(static_cast<unsigned>(SQLITE_OPEN_READONLY) |
                                              static_cast<unsigned>(SQLITE_OPEN_NOMUTEX));
  const int openRc = sqlite3_open_v2(databasePath.c_str(), &rawDb, kOpenFlags, nullptr);
  SqliteDbPtr db(rawDb);
  if (openRc != SQLITE_OK) {
    return makeError(SqliteSchemaStatus::Error, "sqlite_open_error", guard, {},
                     "Cannot open SQLite database '" + databasePath +
                         "': " + sqliteErrorMessage(db.get(), openRc));
  }
  sqlite3_extended_result_codes(db.get(), 1);
  sqlite3_busy_timeout(db.get(), guard.busyTimeoutMs);
  return host::checkSqliteSchemaVersion(db.get(), guard);
}

}  // namespace gr
