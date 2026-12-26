// The migrate-only bundle of nodetool-migrate (docs/plans/native-apps/daemon.md,
// section 8): the TypeScript MigrationRunner on the helper's SQLite, and
// nothing else. The helper sets globalThis.__host before this module runs:
//   __host.sqlite      the capability of graph-runner/src/host/sqlite.cpp
//   __host.migrate     {database, hostname(), pid(), randomHex(count),
//                       setTimer(fn, ms), log(level, text),
//                       acquireMigrateLock(), assertNotCancelled(strict),
//                       assertWriterLock(), isWriterLockLost()}
// The module's promise is the result: it resolves when the schema is current
// and globalThis.__migrated holds the count, and it rejects with the failure.
import { DatabaseSync } from "node:sqlite";
import { MigrationRunner } from "nodetool-migrate:runner";
import { SQLiteMigrationAdapter } from "nodetool-migrate:db-adapter";
import { MIGRATION_LOCK_TABLE, MIGRATION_TRACKING_TABLE } from "nodetool-migrate:state";
import { registerSqliteBaselineAliveGuard } from "nodetool-migrate:sqlite-baseline";
import { migrations as builtinMigrations } from "nodetool-migrate:versions";

const host = globalThis.__host.migrate;
const MIGRATE_LOCK_OWNER_PREFIX = "helper-migrate-lock";
// Structured owner ID emitted by MigrationRunner:
//   `<kind>:<pid>:<16+ lowercase hex nonce>:<hostname>`
// Default TypeScript runners always emit `ts-runner:<pid>:<nonce>:<hostname>`,
// so no hostname can spoof `helper-migrate-lock:`.
const MIGRATE_LOCK_OWNER_PATTERN = /^helper-migrate-lock:[0-9]+:[0-9a-f]{16,}:/;

const line = (level) => (...args) => host.log(level, args.map((arg) => String(arg)).join(" "));
globalThis.console = { log: line("info"), info: line("info"), debug: line("debug"), warn: line("warn"), error: line("error") };
globalThis.setTimeout = (callback, ms, ...args) => host.setTimer(() => callback(...args), Number(ms) > 0 ? Number(ms) : 0);

// Fast read-only check before acquiring migrate.lock or opening SQLite
// read-write: when the DB already exists in WAL mode, the lock row is clear,
// and every built-in migration is applied with no baselined alter migration
// pending repair, return 0 with zero WAL writes and zero SHA-256 hashing.
// Reads the lock row and applied tracking rows inside one BEGIN DEFERRED
// transaction and one UNION ALL statement so observations come from a single
// consistent snapshot.
function tryReadOnlyFastPath() {
  host.assertNotCancelled(true);
  let ro;
  try {
    ro = new DatabaseSync(host.database, { readOnly: true, timeout: 30000 });
  } catch {
    return false;
  }
  try {
    ro.exec("BEGIN DEFERRED");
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

    const rows = ro
      .prepare(`
        SELECT 0 AS row_kind, version, baselined, CAST(NULL AS TEXT) AS locked_at
        FROM ${MIGRATION_TRACKING_TABLE}
        UNION ALL
        SELECT 1 AS row_kind, '' AS version, 0 AS baselined, locked_at
        FROM ${MIGRATION_LOCK_TABLE}
        WHERE id = 1
      `)
      .all();

    let lockRowFound = false;
    let lockFree = false;
    const applied = new Map();
    for (const row of rows) {
      if (Number(row.row_kind) === 1) {
        lockRowFound = true;
        lockFree = row.locked_at === null;
      } else {
        applied.set(row.version, Boolean(row.baselined));
      }
    }
    if (!lockRowFound || !lockFree) return false;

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
      if (ro.isOpen && ro.isTransaction) ro.exec("ROLLBACK");
    } catch {
      // ignore
    }
    try {
      if (ro.isOpen) ro.close();
    } catch {
      // ignore
    }
  }
}

// Called only while this helper holds `<dbDir>/migrate.lock` exclusively and
// its parent holds `<dbDir>/writer.lock`. Only lock rows matching the
// structured `helper-migrate-lock:<pid>:<hex>:<host>` format belong to a prior
// `migrate.lock` holder whose termination is established by our exclusive OS
// lock; any other owner (e.g. a live TypeScript MigrationRunner stamped with
// `ts-runner:...`) is left intact so normal lock contention waiting applies.
function takeOverLockRow(sqlite) {
  host.assertNotCancelled(true);
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    const table = sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(MIGRATION_LOCK_TABLE);
    if (!table) {
      sqlite.exec("COMMIT");
      return;
    }
    const row = sqlite
      .prepare(`SELECT locked_at, locked_by FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`)
      .get();
    if (!row || row.locked_at === null) {
      sqlite.exec("COMMIT");
      return;
    }
    const lockedBy = typeof row.locked_by === "string" ? row.locked_by : "";
    if (!MIGRATE_LOCK_OWNER_PATTERN.test(lockedBy)) {
      sqlite.exec("COMMIT");
      host.log("warn", "migration lock row is held by a non-helper owner; waiting instead of clearing");
      return;
    }
    host.assertNotCancelled(true);
    const cleared = sqlite
      .prepare(
        `UPDATE ${MIGRATION_LOCK_TABLE}
         SET locked_at = NULL, locked_by = NULL
         WHERE id = 1 AND locked_at = ? AND locked_by = ?`
      )
      .run(row.locked_at, row.locked_by);
    sqlite.exec("COMMIT");
    if (cleared.changes > 0) {
      host.log("warn", "cleared the migration lock row of a terminated migrate.lock holder");
    }
  } catch (err) {
    if (sqlite.isOpen && sqlite.isTransaction) {
      try {
        sqlite.exec("ROLLBACK");
      } catch {
        // ignore
      }
    }
    throw err;
  }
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

  async withReadSnapshot(fn) {
    this.#checkActive(false);
    return super.withReadSnapshot(fn);
  }

  async execute(sql, params) {
    this.#checkActive(false);
    return super.execute(sql, params);
  }

  async executeCleanup(sql, params) {
    // Runs on graceful SIGTERM to release `_nodetool_migration_lock` ONLY while
    // the parent still actively holds `writer.lock`, inside a balanced
    // transaction frame so outer transaction depth is preserved.
    this.#checkWriterLockOnly();
    await super.beginTransaction();
    try {
      await super.execute(sql, params);
      this.#checkWriterLockOnly();
      await super.commit();
    } catch (err) {
      try {
        await super.rollback();
      } catch {
        // Preserve cleanup failure.
      }
      throw err;
    }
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
    const applied = await new MigrationRunner(adapter, undefined, {
      lockOwnerPrefix: MIGRATE_LOCK_OWNER_PREFIX,
      lockOwnerPid: host.pid()
    }).migrate();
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
