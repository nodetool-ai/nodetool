// The migrate-only bundle of nodetool-migrate (docs/plans/native-apps/daemon.md,
// section 8): the TypeScript MigrationRunner on the helper's SQLite, and
// nothing else. The helper sets globalThis.__host before this module runs:
//   __host.sqlite      the capability of graph-runner/src/host/sqlite.cpp
//   __host.migrate     {database, hostname(), randomHex(count), setTimer(fn, ms), log(level, text)}
// The module's promise is the result: it resolves when the schema is current
// and globalThis.__migrated holds the count, and it rejects with the failure.
import { DatabaseSync } from "node:sqlite";
import { MigrationRunner } from "nodetool-migrate:runner";
import { SQLiteMigrationAdapter } from "nodetool-migrate:db-adapter";
import { MIGRATION_LOCK_TABLE } from "nodetool-migrate:state";

const host = globalThis.__host.migrate;

const line = (level) => (...args) => host.log(level, args.map((arg) => String(arg)).join(" "));
globalThis.console = { log: line("info"), info: line("info"), debug: line("debug"), warn: line("warn"), error: line("error") };
globalThis.setTimeout = (callback, ms, ...args) => host.setTimer(() => callback(...args), Number(ms) > 0 ? Number(ms) : 0);

// The helper runs only while its parent holds writer.lock, and every process
// that migrates this folder holds that lock first. A lock row that is set was
// therefore left by a migrator that died, so it is cleared at once. The
// MigrationRunner alone would wait 30 s and call the row stale only after
// 300 s (runner.ts, acquireLock).
function takeOverLockRow(sqlite) {
  const table = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(MIGRATION_LOCK_TABLE);
  if (!table) return;
  const cleared = sqlite
    .prepare(`UPDATE ${MIGRATION_LOCK_TABLE} SET locked_at = NULL, locked_by = NULL WHERE id = 1 AND locked_at IS NOT NULL`)
    .run();
  if (cleared.changes > 0) host.log("warn", "cleared the migration lock row of a migrator that died");
}

// The connection settings of the server's migrateSqliteDb.
const sqlite = new DatabaseSync(host.database);
try {
  sqlite.exec("PRAGMA journal_mode = WAL");
  sqlite.exec("PRAGMA busy_timeout = 30000");
  sqlite.exec("PRAGMA synchronous = NORMAL");
  takeOverLockRow(sqlite);
  const applied = await new MigrationRunner(new SQLiteMigrationAdapter(sqlite)).migrate();
  globalThis.__migrated = applied.length;
} finally {
  sqlite.close();
}
