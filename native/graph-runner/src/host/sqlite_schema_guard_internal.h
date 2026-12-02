// Internal helpers for enforcing SqliteSchemaGuard on an open sqlite3 handle
// inside the `sqlite` host capability (src/host/sqlite.cpp).
#pragma once

#include "nodetool/sqlite_schema_guard.h"

#include <sqlite3.h>

#include <string>

namespace gr::host {

// Returns true when `guard` is enabled and applies to `resolvedPath`.
bool shouldGuardSqlitePath(const std::string& resolvedPath,
                           const SqliteSchemaGuard& guard);

// Inspects an already-open `db` with read-only SELECT queries against `guard`.
// Never modifies the database.
SqliteSchemaCheckResult checkSqliteSchemaVersion(sqlite3* db,
                                                 const SqliteSchemaGuard& guard);

}  // namespace gr::host
