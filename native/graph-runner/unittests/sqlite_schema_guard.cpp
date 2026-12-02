// Unit tests for Decision D4: shared SQLite database schema version guard
// (include/nodetool/sqlite_schema_guard.h, src/host/sqlite_schema_guard.cpp,
// and enforcement in src/host/sqlite.cpp).
#include "host/capabilities.h"
#include "js/engine.h"
#include "nodetool/sqlite_schema_guard.h"

#include <sqlite3.h>

#include <chrono>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <fstream>
#include <functional>
#include <memory>
#include <string>
#include <system_error>
#include <vector>

namespace {

namespace fs = std::filesystem;
namespace js = gr::js;

struct TestContext {
  int checks = 0;
  int failures = 0;
  uint64_t nextDir = 1;

  void check(bool cond, const char* file, int line, const char* expr) {
    ++checks;
    if (!cond) {
      ++failures;
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", file, line, expr);
    }
  }
};

#define CHECK(ctx, cond) (ctx).check(static_cast<bool>(cond), __FILE__, __LINE__, #cond)

struct TempDir {
  fs::path path;

  explicit TempDir(TestContext& ctx) {
    const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
    path = fs::temp_directory_path() /
           ("gr-schema-guard-" + std::to_string(stamp) + "-" + std::to_string(ctx.nextDir++));
    std::error_code ec;
    fs::remove_all(path, ec);
    fs::create_directories(path);
  }
  ~TempDir() {
    std::error_code ec;
    fs::remove_all(path, ec);
  }
  TempDir(const TempDir&) = delete;
  TempDir& operator=(const TempDir&) = delete;
};

struct SqliteCloser {
  void operator()(sqlite3* db) const noexcept {
    if (db != nullptr) sqlite3_close_v2(db);
  }
};
using SqliteDbPtr = std::unique_ptr<sqlite3, SqliteCloser>;

bool execSql(const fs::path& dbPath, const std::string& sql) {
  sqlite3* raw = nullptr;
  constexpr int kOpenFlags = static_cast<int>(static_cast<unsigned>(SQLITE_OPEN_READWRITE) |
                                              static_cast<unsigned>(SQLITE_OPEN_CREATE));
  if (sqlite3_open_v2(dbPath.c_str(), &raw, kOpenFlags, nullptr) != SQLITE_OK) {
    SqliteDbPtr db(raw);
    return false;
  }
  SqliteDbPtr db(raw);
  char* err = nullptr;
  const int rc = sqlite3_exec(db.get(), sql.c_str(), nullptr, nullptr, &err);
  if (err != nullptr) sqlite3_free(err);
  return rc == SQLITE_OK;
}

std::string createMigrationsTableSql() {
  return "CREATE TABLE _nodetool_migrations ("
         "version TEXT PRIMARY KEY,"
         "name TEXT NOT NULL,"
         "checksum TEXT NOT NULL,"
         "applied_at TEXT NOT NULL,"
         "execution_time_ms INTEGER NOT NULL,"
         "baselined INTEGER DEFAULT 0"
         ");";
}

std::string insertMigrationSql(const std::string& version, const std::string& name) {
  return "INSERT INTO _nodetool_migrations (version, name, checksum, applied_at, execution_time_ms, baselined) "
         "VALUES ('" +
         version + "', '" + name + "', 'abc', '2026-12-02T00:00:00Z', 1, 0);";
}

// Engine with __host.sqlite installed the way the kernel installs it.
struct SqliteGuest {
  std::unique_ptr<js::Engine> e = js::createQuickJsEngine();

  explicit SqliteGuest(const gr::HostOptions& options) {
    js::Value host = e->object();
    for (const auto& capability : gr::host::capabilities()) {
      js::Value object = e->object();
      capability.install(*e, object, options);
      e->set(host, capability.name, object);
    }
    e->set(e->global(), "__host", host);
  }

  std::string evalString(const std::string& script) {
    return e->toString(e->evaluateScript("(() => {\n" + script + "\n})()", "test.js"));
  }
};

void allowsFreshNonexistentAndEmptyDatabases(TestContext& ctx) {
  TempDir dir(ctx);
  gr::SqliteSchemaGuard guard;
  guard.expectedVersion = "20261206_000002";

  // Nonexistent file -> Fresh.
  const fs::path missing = dir.path / "nodetool.sqlite3";
  const auto r1 = gr::checkSqliteSchemaVersion(missing.string(), guard);
  CHECK(ctx, r1.ok());
  CHECK(ctx, r1.status == gr::SqliteSchemaStatus::Fresh);
  CHECK(ctx, r1.code.empty());
  CHECK(ctx, r1.expectedVersion == "20261206_000002");
  CHECK(ctx, !fs::exists(missing));

  // Existing 0-byte empty file -> Fresh.
  const fs::path emptyFile = dir.path / "empty.sqlite3";
  {
    std::ofstream out(emptyFile, std::ios::binary);
  }
  const auto r2 = gr::checkSqliteSchemaVersion(emptyFile.string(), guard);
  CHECK(ctx, r2.ok());
  CHECK(ctx, r2.status == gr::SqliteSchemaStatus::Fresh);

  // Valid SQLite database with no user tables (only PRAGMA journal_mode = WAL) -> Fresh.
  const fs::path noTables = dir.path / "notables.sqlite3";
  CHECK(ctx, execSql(noTables, "PRAGMA journal_mode = WAL;"));
  const auto r3 = gr::checkSqliteSchemaVersion(noTables.string(), guard);
  CHECK(ctx, r3.ok());
  CHECK(ctx, r3.status == gr::SqliteSchemaStatus::Fresh);
}

void matchesLatestAppliedMigrationVersion(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path dbPath = dir.path / "nodetool.sqlite3";
  CHECK(ctx, execSql(dbPath,
                     "PRAGMA journal_mode = WAL;" + createMigrationsTableSql() +
                         insertMigrationSql("20261001_000000", "initial") +
                         insertMigrationSql("20261206_000001", "penultimate") +
                         insertMigrationSql("20261206_000002", "latest") +
                         "CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY);"));

  gr::SqliteSchemaGuard guard;
  guard.expectedVersion = "20261206_000002";
  const auto res = gr::checkSqliteSchemaVersion(dbPath.string(), guard);
  CHECK(ctx, res.ok());
  CHECK(ctx, res.status == gr::SqliteSchemaStatus::Match);
  CHECK(ctx, res.actualVersion == "20261206_000002");
  CHECK(ctx, res.expectedVersion == "20261206_000002");
  CHECK(ctx, res.code.empty());
  CHECK(ctx, res.message.empty());
}

void refusesOlderNewerAndEmptyMigrationVersions(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path dbPath = dir.path / "nodetool.sqlite3";
  CHECK(ctx, execSql(dbPath,
                     createMigrationsTableSql() +
                         insertMigrationSql("20261001_000000", "initial") +
                         insertMigrationSql("20261205_000001", "older")));

  // Native host expects newer version than DB -> VersionMismatch.
  {
    gr::SqliteSchemaGuard guard;
    guard.expectedVersion = "20261206_000002";
    const auto res = gr::checkSqliteSchemaVersion(dbPath.string(), guard);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::VersionMismatch);
    CHECK(ctx, res.code == "schema_version_mismatch");
    CHECK(ctx, res.actualVersion == "20261205_000001");
    CHECK(ctx, res.expectedVersion == "20261206_000002");
    CHECK(ctx, res.message.find("20261205_000001") != std::string::npos);
    CHECK(ctx, res.message.find("20261206_000002") != std::string::npos);
  }

  // Native host expects older version than DB -> VersionMismatch.
  {
    gr::SqliteSchemaGuard guard;
    guard.expectedVersion = "20261101_000000";
    const auto res = gr::checkSqliteSchemaVersion(dbPath.string(), guard);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::VersionMismatch);
    CHECK(ctx, res.code == "schema_version_mismatch");
    CHECK(ctx, res.actualVersion == "20261205_000001");
  }

  // Tracking table exists with zero rows -> VersionMismatch.
  const fs::path emptyTracking = dir.path / "empty-tracking.sqlite3";
  CHECK(ctx, execSql(emptyTracking, createMigrationsTableSql()));
  {
    gr::SqliteSchemaGuard guard;
    guard.expectedVersion = "20261206_000002";
    const auto res = gr::checkSqliteSchemaVersion(emptyTracking.string(), guard);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::VersionMismatch);
    CHECK(ctx, res.code == "schema_version_mismatch");
    CHECK(ctx, res.actualVersion.empty());
  }
}

void refusesUntrackedExistingTablesAndSupportsCustomTrackingTable(TestContext& ctx) {
  TempDir dir(ctx);

  // Legacy DB with application tables but no _nodetool_migrations -> UntrackedSchema.
  const fs::path legacyDb = dir.path / "legacy.sqlite3";
  CHECK(ctx, execSql(legacyDb, "CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY);"));
  {
    gr::SqliteSchemaGuard guard;
    guard.expectedVersion = "20261206_000002";
    const auto res = gr::checkSqliteSchemaVersion(legacyDb.string(), guard);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::UntrackedSchema);
    CHECK(ctx, res.code == "untracked_schema");
    CHECK(ctx, res.message.find("nodetool_assets") != std::string::npos);
  }

  // Lean core DB tracked in _nodetool_core_migrations: refused under default
  // _nodetool_migrations, matched when trackingTable is configured.
  const fs::path coreDb = dir.path / "core.sqlite3";
  CHECK(ctx, execSql(coreDb,
                     "CREATE TABLE _nodetool_core_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);"
                     "INSERT INTO _nodetool_core_migrations VALUES ('20261128_000001', '2026-12-02T00:00:00Z');"));
  {
    gr::SqliteSchemaGuard defaultGuard;
    defaultGuard.expectedVersion = "20261128_000001";
    const auto res = gr::checkSqliteSchemaVersion(coreDb.string(), defaultGuard);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::UntrackedSchema);
  }
  {
    gr::SqliteSchemaGuard coreGuard;
    coreGuard.expectedVersion = "20261128_000001";
    coreGuard.trackingTable = "_nodetool_core_migrations";
    const auto res = gr::checkSqliteSchemaVersion(coreDb.string(), coreGuard);
    CHECK(ctx, res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::Match);
    CHECK(ctx, res.actualVersion == "20261128_000001");
  }
}

void handlesCorruptFilesAndInvalidConfigs(TestContext& ctx) {
  TempDir dir(ctx);

  // Non-SQLite file -> Error (sqlite_open_error).
  const fs::path corrupt = dir.path / "corrupt.sqlite3";
  {
    std::ofstream out(corrupt, std::ios::binary);
    out << "this is definitely not a sqlite database header at all!";
  }
  {
    gr::SqliteSchemaGuard guard;
    guard.expectedVersion = "20261206_000002";
    const auto res = gr::checkSqliteSchemaVersion(corrupt.string(), guard);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::Error);
    CHECK(ctx, res.code == "sqlite_open_error");
  }

  // Directory path -> Error (sqlite_open_error).
  {
    gr::SqliteSchemaGuard guard;
    guard.expectedVersion = "20261206_000002";
    const auto res = gr::checkSqliteSchemaVersion(dir.path.string(), guard);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::Error);
    CHECK(ctx, res.code == "sqlite_open_error");
  }

  // Invalid guard configurations -> Error (invalid_guard_config).
  {
    gr::SqliteSchemaGuard emptyExpected;
    const auto res = gr::checkSqliteSchemaVersion((dir.path / "x.sqlite3").string(), emptyExpected);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::Error);
    CHECK(ctx, res.code == "invalid_guard_config");
  }
  {
    gr::SqliteSchemaGuard badTable;
    badTable.expectedVersion = "20261206_000002";
    badTable.trackingTable = "_nodetool_migrations; DROP TABLE x";
    const auto res = gr::checkSqliteSchemaVersion((dir.path / "x.sqlite3").string(), badTable);
    CHECK(ctx, !res.ok());
    CHECK(ctx, res.status == gr::SqliteSchemaStatus::Error);
    CHECK(ctx, res.code == "invalid_guard_config");
  }
}

void enforcesGuardInSqliteHostCapability(TestContext& ctx) {
  TempDir dir(ctx);
  const fs::path sharedDb = dir.path / "nodetool.sqlite3";
  const fs::path matchingDb = dir.path / "matching.sqlite3";
  const fs::path siblingDb = dir.path / "other.sqlite3";

  // Seed sharedDb at an older version and matchingDb at the expected version.
  CHECK(ctx, execSql(sharedDb,
                     createMigrationsTableSql() +
                         insertMigrationSql("20261205_000001", "older")));
  CHECK(ctx, execSql(matchingDb,
                     createMigrationsTableSql() +
                         insertMigrationSql("20261206_000002", "expected")));
  CHECK(ctx, execSql(siblingDb, "CREATE TABLE notes (id INTEGER PRIMARY KEY);"));

  // Guard scoped to "nodetool.sqlite3" specifically.
  {
    gr::HostOptions opts;
    opts.sqliteDirectory = dir.path.string();
    opts.sqliteSchemaGuard.expectedVersion = "20261206_000002";
    opts.sqliteSchemaGuard.databaseFilename = "nodetool.sqlite3";

    SqliteGuest guest(opts);

    // 1. In-memory DB is never blocked.
    CHECK(ctx, guest.evalString(R"JS(
      const mem = __host.sqlite.open(":memory:", false, false, 5000);
      __host.sqlite.exec(mem, "CREATE TABLE t (x INT)");
      __host.sqlite.close(mem);
      return "ok";
    )JS") == "ok");

    // 2. Sibling file with a different basename opens normally.
    CHECK(ctx, guest.evalString(R"JS(
      const other = __host.sqlite.open("other.sqlite3", false, true, 5000);
      __host.sqlite.close(other);
      return "ok";
    )JS") == "ok");

    // 3. Mismatched nodetool.sqlite3 is refused with SQLITE_SCHEMA + schema_version_mismatch.
    const std::string err = guest.evalString(R"JS(
      let msg = "";
      try {
        __host.sqlite.open("nodetool.sqlite3", false, true, 5000);
      } catch (e) {
        msg = e.message;
      }
      return msg;
    )JS");
    CHECK(ctx, err.rfind("SQLITE_SCHEMA:", 0) == 0);
    CHECK(ctx, err.find("schema_version_mismatch") != std::string::npos);
    CHECK(ctx, err.find("20261205_000001") != std::string::npos);
    CHECK(ctx, err.find("20261206_000002") != std::string::npos);
  }

  // Guard applied to all file-backed DBs in sqliteDirectory (databaseFilename empty).
  {
    gr::HostOptions opts;
    opts.sqliteDirectory = dir.path.string();
    opts.sqliteSchemaGuard.expectedVersion = "20261206_000002";

    SqliteGuest guest(opts);

    // Matching DB opens cleanly.
    CHECK(ctx, guest.evalString(R"JS(
      const db = __host.sqlite.open("matching.sqlite3", false, true, 5000);
      __host.sqlite.close(db);
      return "ok";
    )JS") == "ok");

    // Fresh DB (does not exist yet) opens cleanly.
    CHECK(ctx, guest.evalString(R"JS(
      const db = __host.sqlite.open("fresh.sqlite3", false, false, 5000);
      __host.sqlite.close(db);
      return "ok";
    )JS") == "ok");

    // Untracked existing DB is refused.
    const std::string untrackedErr = guest.evalString(R"JS(
      let msg = "";
      try {
        __host.sqlite.open("other.sqlite3", false, true, 5000);
      } catch (e) {
        msg = e.message;
      }
      return msg;
    )JS");
    CHECK(ctx, untrackedErr.rfind("SQLITE_SCHEMA:", 0) == 0);
    CHECK(ctx, untrackedErr.find("untracked_schema") != std::string::npos);
  }
}

}  // namespace

int main() {
  try {
    TestContext ctx;
    const std::vector<std::pair<const char*, std::function<void(TestContext&)>>> tests = {
        {"allowsFreshNonexistentAndEmptyDatabases", allowsFreshNonexistentAndEmptyDatabases},
        {"matchesLatestAppliedMigrationVersion", matchesLatestAppliedMigrationVersion},
        {"refusesOlderNewerAndEmptyMigrationVersions", refusesOlderNewerAndEmptyMigrationVersions},
        {"refusesUntrackedExistingTablesAndSupportsCustomTrackingTable",
         refusesUntrackedExistingTablesAndSupportsCustomTrackingTable},
        {"handlesCorruptFilesAndInvalidConfigs", handlesCorruptFilesAndInvalidConfigs},
        {"enforcesGuardInSqliteHostCapability", enforcesGuardInSqliteHostCapability},
    };
    for (const auto& [name, fn] : tests) {
      const int before = ctx.failures;
      fn(ctx);
      std::fprintf(stderr, "%s %s\n", ctx.failures == before ? "PASS" : "FAIL", name);
    }
    std::fprintf(stderr, "%d checks, %d failed\n", ctx.checks, ctx.failures);
    return ctx.failures == 0 ? 0 : 1;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "Unhandled exception: %s\n", e.what());
    return 1;
  } catch (...) {
    std::fprintf(stderr, "Unhandled unknown exception\n");
    return 1;
  }
}
