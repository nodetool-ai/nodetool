/**
 * Abortable SQLite startup migration helper (`A1R2-8`).
 *
 * Tracks the migration SQLite connection from the moment it opens and guards
 * every `MigrationDBAdapter` operation with an `AbortSignal` so losing
 * `writer.lock` mid-migration (including while waiting inside the migration-lock
 * retry loop) cancels immediately and closes the SQLite connection before
 * discovery teardown proceeds.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  MigrationRunner,
  SQLiteMigrationAdapter,
  openSqliteFile,
  type MigrationDBAdapter,
  type SqlParams
} from "@nodetool-ai/models";

export interface CloseableSqliteHandle {
  readonly open: boolean;
  close(): void;
}

export interface StartupSqliteMigrationOptions {
  /** Aborted immediately if `writer.lock` is lost or shutdown begins. */
  readonly signal: AbortSignal;
  /** Invoked with the open SQLite handle before running migrations and `null` on close. */
  readonly onOpenConnection?: (conn: CloseableSqliteHandle | null) => void;
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new Error(
    typeof signal.reason === "string" && signal.reason.length > 0
      ? signal.reason
      : "Writer lock lost during startup migration"
  );
}

function createAbortableAdapter(
  inner: SQLiteMigrationAdapter,
  signal: AbortSignal
): MigrationDBAdapter {
  const assertNotAborted = (): void => {
    if (signal.aborted || !inner.rawDatabase.open) {
      throw abortError(signal);
    }
  };
  return {
    get dbType() {
      return inner.dbType;
    },
    async execute(sql: string, params?: SqlParams) {
      assertNotAborted();
      return inner.execute(sql, params);
    },
    async fetchone(sql: string, params?: SqlParams) {
      assertNotAborted();
      return inner.fetchone(sql, params);
    },
    async fetchall(sql: string, params?: SqlParams) {
      assertNotAborted();
      return inner.fetchall(sql, params);
    },
    async commit() {
      assertNotAborted();
      return inner.commit();
    },
    async rollback() {
      if (signal.aborted || !inner.rawDatabase.open) return;
      return inner.rollback();
    },
    async tableExists(tableName: string) {
      assertNotAborted();
      return inner.tableExists(tableName);
    },
    async columnExists(tableName: string, columnName: string) {
      assertNotAborted();
      return inner.columnExists(tableName, columnName);
    },
    async getColumns(tableName: string) {
      assertNotAborted();
      return inner.getColumns(tableName);
    },
    async indexExists(indexName: string) {
      assertNotAborted();
      return inner.indexExists(indexName);
    },
    getRowcount() {
      return inner.getRowcount();
    }
  };
}

/**
 * Apply pending SQLite migrations on a tracked, abortable connection.
 */
export async function runStartupSqliteMigration(
  dbPath: string,
  options: StartupSqliteMigrationOptions
): Promise<string[]> {
  const { signal, onOpenConnection } = options;
  if (signal.aborted) {
    throw abortError(signal);
  }
  const dir = dirname(dbPath);
  if (dir && dir !== ".") {
    mkdirSync(dir, { recursive: true });
  }

  const sqlite = openSqliteFile(dbPath);
  onOpenConnection?.(sqlite);

  let onAbortListener: (() => void) | null = null;
  try {
    if (signal.aborted) {
      throw abortError(signal);
    }
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("busy_timeout = 30000");
    sqlite.pragma("synchronous = NORMAL");

    const adapter = createAbortableAdapter(new SQLiteMigrationAdapter(sqlite), signal);
    const runner = new MigrationRunner(adapter);

    const abortPromise = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) {
        reject(abortError(signal));
        return;
      }
      onAbortListener = (): void => {
        if (sqlite.open) {
          try {
            sqlite.close();
          } catch {
            // ignore
          }
        }
        reject(abortError(signal));
      };
      signal.addEventListener("abort", onAbortListener, { once: true });
    });

    const migrationWork = runner.migrate();
    // Prevent unhandled rejections if the runner wakes from its retry sleep
    // after `abortPromise` has already rejected the race.
    migrationWork.catch(() => undefined);

    return await Promise.race([migrationWork, abortPromise]);
  } finally {
    if (onAbortListener) {
      signal.removeEventListener("abort", onAbortListener);
    }
    onOpenConnection?.(null);
    if (sqlite.open) {
      try {
        sqlite.close();
      } catch {
        // ignore if already closed by abort handler
      }
    }
  }
}
