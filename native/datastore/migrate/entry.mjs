// The migrate-only bundle of nodetool-migrate (docs/plans/native-apps/daemon.md,
// section 8): the TypeScript MigrationRunner on the helper's SQLite, and
// nothing else. The helper sets globalThis.__host before this module runs:
//   __host.sqlite      the capability of graph-runner/src/host/sqlite.cpp
//   __host.migrate     {database, hostname(), randomHex(count), setTimer(fn, ms),
//                       log(level, text), acquireMigrateLock(),
//                       assertNotCancelled(strict), assertWriterLock(),
//                       isWriterLockLost()}
// The module's promise is the result: it resolves when the schema is current
// and globalThis.__migrated holds the count, and it rejects with the failure.
import { DatabaseSync } from "node:sqlite";
import { MigrationRunner } from "nodetool-migrate:runner";
import { SQLiteMigrationAdapter } from "nodetool-migrate:db-adapter";
import { MIGRATION_LOCK_TABLE, MIGRATION_TRACKING_TABLE } from "nodetool-migrate:state";
import { registerSqliteBaselineAliveGuard } from "nodetool-migrate:sqlite-baseline";
import { migrations as builtinMigrations } from "nodetool-migrate:versions";

const host = globalThis.__host.migrate;

const line = (level) => (...args) => host.log(level, args.map((arg) => String(arg)).join(" "));
globalThis.console = { log: line("info"), info: line("info"), debug: line("debug"), warn: line("warn"), error: line("error") };
globalThis.setTimeout = (callback, ms, ...args) => host.setTimer(() => callback(...args), Number(ms) > 0 ? Number(ms) : 0);

// Fast read-only check before acquiring migrate.lock or opening SQLite
// read-write: when the DB already exists in WAL mode, the lock row is clear,
// and every built-in migration is applied with no baselined alter migration
// pending repair, return 0 with zero WAL writes and zero SHA-256 hashing.
function tryReadOnlyFastPath() {
  host.assertNotCancelled(true);
  let ro;
  try {
    ro = new DatabaseSync(host.database, { readOnly: true, timeout: 30000 });
  } catch {
    return false;
  }
  try {
    const modeRow = ro.prepare("PRAGMA journal_mode").get();
    const mode = modeRow ? String(Object.values(modeRow)[0] ?? "").toLowerCase() : "";
    if (mode !== "wal") return false;

    const hasTracking = ro
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(MIGRATION_TRACKING_TABLE);
    if (!hasTracking) return false;

    const hasLock = ro
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(MIGRATION_LOCK_TABLE);
    if (!hasLock) return false;

    const lockRow = ro
      .prepare(`SELECT locked_at FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`)
      .get();
    if (!lockRow || lockRow.locked_at !== null) return false;

    const appliedRows = ro
      .prepare(`SELECT version, baselined FROM ${MIGRATION_TRACKING_TABLE}`)
      .all();
    const applied = new Map();
    for (const row of appliedRows) {
      applied.set(row.version, Boolean(row.baselined));
    }
    for (const def of builtinMigrations) {
      const baselined = applied.get(def.version);
      if (baselined === undefined) return false;
      if (baselined && def.modifiesTables.length > 0) return false;
    }
    host.assertNotCancelled(true);
    return true;
  } catch (err) {
    if (host.isWriterLockLost()) throw err;
    return false;
  } finally {
    try {
      if (ro.isOpen) ro.close();
    } catch {
      // ignore
    }
  }
}

// Called only while this helper holds `<dbDir>/migrate.lock` exclusively and
// its parent holds `<dbDir>/writer.lock`. Any set lock row was therefore left
// by a previous migrator that died abruptly (e.g. SIGKILL), so it is cleared
// before MigrationRunner.acquireLock().
function takeOverLockRow(sqlite) {
  const table = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(MIGRATION_LOCK_TABLE);
  if (!table) return;
  const row = sqlite.prepare(`SELECT locked_at FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`).get();
  if (!row || row.locked_at === null) return;
  host.assertNotCancelled(true);
  const cleared = sqlite
    .prepare(`UPDATE ${MIGRATION_LOCK_TABLE} SET locked_at = NULL, locked_by = NULL WHERE id = 1 AND locked_at IS NOT NULL`)
    .run();
  if (cleared.changes > 0) host.log("warn", "cleared the migration lock row of a migrator that died");
}

// SQLiteMigrationAdapter subclass wired to the helper's synchronous
// writer.lock re-verification and cooperative SIGTERM cancellation.
class HelperSQLiteMigrationAdapter extends SQLiteMigrationAdapter {
  #closeIfLockLost() {
    if (host.isWriterLockLost() && super.rawDatabase.isOpen) {
      try {
        super.rawDatabase.close();
      } catch {
        // ignore if already closed
      }
    }
  }

  #checkActive(strict) {
    try {
      host.assertNotCancelled(strict);
    } catch (err) {
      this.#closeIfLockLost();
      throw err;
    }
  }

  #checkWriterLockOnly() {
    try {
      host.assertWriterLock();
    } catch (err) {
      this.#closeIfLockLost();
      throw err;
    }
  }

  assertAliveSync() {
    this.#checkActive(false);
  }

  get rawDatabase() {
    this.#checkActive(false);
    return super.rawDatabase;
  }

  async beginTransaction() {
    this.#checkActive(true);
    return super.beginTransaction();
  }

  async execute(sql, params) {
    this.#checkActive(false);
    return super.execute(sql, params);
  }

  async executeCleanup(sql, params) {
    // Runs on graceful SIGTERM to release `_nodetool_migration_lock` ONLY while
    // the parent still actively holds `writer.lock`.
    this.#checkWriterLockOnly();
    await super.execute(sql, params);
    await super.commit();
  }

  async fetchone(sql, params) {
    this.#checkActive(false);
    return super.fetchone(sql, params);
  }

  async fetchall(sql, params) {
    this.#checkActive(false);
    return super.fetchall(sql, params);
  }

  async getColumns(tableName) {
    this.#checkActive(false);
    return super.getColumns(tableName);
  }

  async commit() {
    // Unthrottled writer.lock & cancellation check immediately before COMMIT.
    this.#checkActive(true);
    return super.commit();
  }

  async rollback() {
    if (!super.rawDatabase.isOpen) return;
    try {
      host.assertWriterLock();
    } catch {
      this.#closeIfLockLost();
      return;
    }
    return super.rollback();
  }
}

if (tryReadOnlyFastPath()) {
  globalThis.__migrated = 0;
} else {
  host.acquireMigrateLock();
  host.assertNotCancelled(true);
  // Configure busy_timeout BEFORE switching journal_mode = WAL so a brief
  // reader on a rollback-mode DB waits up to 30 s instead of failing immediately.
  const sqlite = new DatabaseSync(host.database, { timeout: 30000 });
  try {
    sqlite.exec("PRAGMA busy_timeout = 30000");
    host.assertNotCancelled(true);
    sqlite.exec("PRAGMA journal_mode = WAL");
    host.assertNotCancelled(true);
    sqlite.exec("PRAGMA synchronous = NORMAL");
    takeOverLockRow(sqlite);
    const adapter = new HelperSQLiteMigrationAdapter(sqlite);
    registerSqliteBaselineAliveGuard(sqlite, () => adapter.assertAliveSync());
    const applied = await new MigrationRunner(adapter).migrate();
    globalThis.__migrated = applied.length;
  } finally {
    registerSqliteBaselineAliveGuard(sqlite, null);
    if (sqlite.isOpen) {
      try {
        sqlite.close();
      } catch {
        // ignore if already closed on lock loss
      }
    }
  }
}
