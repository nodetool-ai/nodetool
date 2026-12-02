// Shared SQLite database schema version guard (Decision D4 in
// docs/plans/native-apps/host-interface.md).
//
// When a native host opens the local server's shared nodetool.sqlite3, it must
// refuse any existing database whose applied migration version differs from its
// own (or that has existing tables without migration tracking), so the native
// host never migrates a shared database behind the local server's back. A fresh
// nonexistent or empty database and a database at the expected version are
// allowed.
//
// Exposes no SQLite or JSON headers so embedders can inspect a database before
// configuring a GraphRunner.
#pragma once

#include <string>

namespace gr {

// Configuration for the shared SQLite schema version guard.
//
// Thread affinity: none. A plain value copied into HostOptions and read by
// checkSqliteSchemaVersion().
struct SqliteSchemaGuard {
  // Expected latest migration version in `trackingTable` (for example
  // "20261206_000002"). Empty disables the guard.
  std::string expectedVersion;
  // Migration tracking table to inspect. Matches MIGRATION_TRACKING_TABLE in
  // packages/models/src/migrations/state.ts.
  std::string trackingTable = "_nodetool_migrations";
  // Optional basename (for example "nodetool.sqlite3") to restrict the guard
  // inside HostOptions::sqliteDirectory to that database file. Empty guards
  // every file-backed database opened in sqliteDirectory.
  std::string databaseFilename;
  // SQLite busy timeout in milliseconds while inspecting the schema.
  int busyTimeoutMs = 5000;

  bool enabled() const noexcept { return !expectedVersion.empty(); }
};

enum class SqliteSchemaStatus {
  // Database file does not exist yet or contains no user tables.
  Fresh,
  // Tracking table exists and its latest applied version matches
  // SqliteSchemaGuard::expectedVersion.
  Match,
  // Tracking table exists, but its latest applied version differs from
  // expectedVersion (or the tracking table has no rows).
  VersionMismatch,
  // Existing user tables were found, but the tracking table does not exist
  // (for example, a legacy unversioned database or an unrelated SQLite file).
  UntrackedSchema,
  // Guard configuration is invalid, or the database could not be opened or
  // queried (for example, corrupt file, directory, or permission error).
  Error,
};

// Structured result of inspecting a SQLite database against a
// SqliteSchemaGuard.
//
// Thread affinity: none. A plain value.
struct SqliteSchemaCheckResult {
  SqliteSchemaStatus status = SqliteSchemaStatus::Error;
  // Machine-readable error token when !ok():
  // "schema_version_mismatch", "untracked_schema", "invalid_guard_config",
  // "sqlite_open_error", or "sqlite_query_error". Empty when ok().
  std::string code;
  // Expected version from the guard configuration.
  std::string expectedVersion;
  // Latest version found in the tracking table, if any.
  std::string actualVersion;
  // Human-readable diagnostic when !ok(). Empty when ok().
  std::string message;

  bool ok() const noexcept {
    return status == SqliteSchemaStatus::Fresh || status == SqliteSchemaStatus::Match;
  }
  explicit operator bool() const noexcept { return ok(); }
};

// Opens `databasePath` read-only (when it exists) and verifies its schema
// version against `guard` without creating or modifying the database.
SqliteSchemaCheckResult checkSqliteSchemaVersion(const std::string& databasePath,
                                                 const SqliteSchemaGuard& guard);

}  // namespace gr
