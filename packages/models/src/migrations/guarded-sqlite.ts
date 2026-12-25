/**
 * Guarded, abortable SQLite migration runner and adapter (`A1R2-8`, `A1R3-1`,
 * `A1R3-2`, `A1R3-17`, `A1R4-2`, `A1R4-3`).
 *
 * Lives in `@nodetool-ai/models` with zero dependency on `@nodetool-ai/config`
 * so both the API server and `cli-local` share the exact same ownership-guarded
 * migration path while keeping `@nodetool-ai/models/migrations` guest-safe.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SQLiteMigrationAdapter, type SqlParams } from "./db-adapter.js";
import { MigrationRunner } from "./runner.js";
import { registerSqliteBaselineAliveGuard } from "./sqlite-baseline.js";
import type { MigrationDef } from "./versions.js";

export interface CloseableSqliteHandle {
  readonly isOpen: boolean;
  close(): void;
}

export interface GuardedMigrationLockHandle {
  readonly isLost: boolean;
  isAliveSync?: () => boolean;
  verifyAlive?: () => Promise<boolean>;
  ping?: () => Promise<boolean>;
}

export interface AbortableSQLiteMigrationAdapterOptions {
  /** Aborted immediately if `writer.lock` is lost or shutdown begins. */
  readonly signal: AbortSignal;
  /** Optional `writer.lock` handle verified before each migration step. */
  readonly lockHandle?: GuardedMigrationLockHandle | null;
  /** Optional synchronous lock-health assertion invoked before each step. */
  readonly assertLockAlive?: () => void;
  /** Optional async lock-health probe (returns `false` when lock is lost). */
  readonly verifyLockAlive?: () => Promise<boolean>;
}

export interface GuardedSqliteMigrationOptions
  extends AbortableSQLiteMigrationAdapterOptions {
  /** Optional custom migration list (primarily for deterministic testing). */
  readonly migrations?: MigrationDef[];
  /** Invoked with the open SQLite handle before running migrations and `null` on close. */
  readonly onOpenConnection?: (conn: CloseableSqliteHandle | null) => void;
}

function abortError(signal: AbortSignal, fallbackMessage?: string): Error {
  if (signal.reason instanceof Error) return signal.reason;
  if (typeof signal.reason === "string" && signal.reason.length > 0) {
    return new Error(signal.reason);
  }
  return new Error(fallbackMessage ?? "Writer lock lost during startup migration");
}

async function pingLockHandle(handle: GuardedMigrationLockHandle): Promise<boolean> {
  if (typeof handle.ping === "function") {
    return handle.ping();
  }
  if (typeof handle.verifyAlive === "function") {
    return handle.verifyAlive();
  }
  return !handle.isLost && (typeof handle.isAliveSync !== "function" || handle.isAliveSync());
}

/**
 * Real `SQLiteMigrationAdapter` subclass so `adapter instanceof SQLiteMigrationAdapter`
 * stays `true` (required by baseline & baseline-repair migrations) while
 * enforcing abort and live `writer.lock` checks — including a synchronous
 * `assertAliveSync()` immediately after every `await` right before touching
 * SQLite (`A1R4-2`).
 */
export class AbortableSQLiteMigrationAdapter extends SQLiteMigrationAdapter {
  private readonly signal: AbortSignal;
  private readonly lockHandle: GuardedMigrationLockHandle | null;
  private readonly assertLockAlive?: () => void;
  private readonly verifyLockAlive?: () => Promise<boolean>;

  constructor(
    db: ConstructorParameters<typeof SQLiteMigrationAdapter>[0],
    options: AbortableSQLiteMigrationAdapterOptions
  ) {
    super(db);
    this.signal = options.signal;
    this.lockHandle = options.lockHandle ?? null;
    this.assertLockAlive = options.assertLockAlive;
    this.verifyLockAlive = options.verifyLockAlive;
    registerSqliteBaselineAliveGuard(db, () => this.assertAliveSync());
  }

  private closeDatabaseBestEffort(): void {
    const raw = super.rawDatabase;
    if (raw.isOpen) {
      try {
        raw.close();
      } catch {
        // ignore if already closed
      }
    }
  }

  private assertStateOpenSync(): void {
    if (this.signal.aborted || !super.rawDatabase.isOpen) {
      this.closeDatabaseBestEffort();
      throw abortError(this.signal);
    }
    if (this.lockHandle !== null && this.lockHandle.isLost) {
      this.closeDatabaseBestEffort();
      throw abortError(this.signal, "Writer lock lost during startup migration");
    }
    if (this.assertLockAlive) {
      try {
        this.assertLockAlive();
      } catch (err) {
        this.closeDatabaseBestEffort();
        throw err;
      }
    }
  }

  override assertAliveSync(): void {
    this.assertStateOpenSync();
    if (
      this.lockHandle !== null &&
      typeof this.lockHandle.isAliveSync === "function" &&
      !this.lockHandle.isAliveSync()
    ) {
      this.closeDatabaseBestEffort();
      throw abortError(this.signal, "Writer lock lost during startup migration");
    }
  }

  private async assertAliveAsync(): Promise<void> {
    this.assertStateOpenSync();
    if (this.lockHandle !== null) {
      const alive = await pingLockHandle(this.lockHandle);
      if (!alive) {
        this.closeDatabaseBestEffort();
        throw abortError(this.signal, "Writer lock lost during startup migration");
      }
    }
    if (this.verifyLockAlive) {
      const alive = await this.verifyLockAlive();
      if (!alive) {
        this.closeDatabaseBestEffort();
        throw abortError(this.signal, "Writer lock lost during startup migration");
      }
    }
    // Check full synchronous ownership (`isAliveSync()` + `assertLockAlive()`)
    // IMMEDIATELY after the final `await` right before touching SQLite (A1R4-2).
    this.assertAliveSync();
  }

  override get rawDatabase(): SQLiteMigrationAdapter["rawDatabase"] {
    this.assertAliveSync();
    return super.rawDatabase;
  }

  override async execute(sql: string, params?: SqlParams): Promise<void> {
    await this.assertAliveAsync();
    this.assertAliveSync();
    return super.execute(sql, params);
  }

  override async fetchone(
    sql: string,
    params?: SqlParams
  ): ReturnType<SQLiteMigrationAdapter["fetchone"]> {
    await this.assertAliveAsync();
    this.assertAliveSync();
    return super.fetchone(sql, params);
  }

  override async fetchall(
    sql: string,
    params?: SqlParams
  ): ReturnType<SQLiteMigrationAdapter["fetchall"]> {
    await this.assertAliveAsync();
    this.assertAliveSync();
    return super.fetchall(sql, params);
  }

  override async beginTransaction(): Promise<void> {
    await this.assertAliveAsync();
    this.assertAliveSync();
    return super.beginTransaction();
  }

  override async withReadSnapshot<T>(fn: () => Promise<T>): Promise<T> {
    await this.assertAliveAsync();
    this.assertAliveSync();
    return super.withReadSnapshot(fn);
  }

  override async commit(): Promise<void> {
    await this.assertAliveAsync();
    this.assertAliveSync();
    return super.commit();
  }

  override async rollback(): Promise<void> {
    if (this.signal.aborted || !super.rawDatabase.isOpen) return;
    try {
      this.assertAliveSync();
    } catch {
      return;
    }
    return super.rollback();
  }

  override async getColumns(tableName: string): Promise<string[]> {
    await this.assertAliveAsync();
    this.assertAliveSync();
    return super.getColumns(tableName);
  }
}

/**
 * Apply pending SQLite migrations on a tracked, abortable, ownership-guarded
 * connection.
 */
export async function runGuardedSqliteMigration(
  dbPath: string,
  options: GuardedSqliteMigrationOptions
): Promise<string[]> {
  const {
    signal,
    lockHandle = null,
    assertLockAlive,
    verifyLockAlive,
    migrations,
    onOpenConnection
  } = options;

  const ensureLockAliveSync = (): void => {
    if (signal.aborted) {
      throw abortError(signal);
    }
    if (
      lockHandle !== null &&
      (lockHandle.isLost ||
        (typeof lockHandle.isAliveSync === "function" && !lockHandle.isAliveSync()))
    ) {
      throw abortError(signal, "Writer lock lost before startup migration");
    }
    assertLockAlive?.();
  };

  const ensureLockAlive = async (): Promise<void> => {
    ensureLockAliveSync();
    if (lockHandle !== null && !(await pingLockHandle(lockHandle))) {
      throw abortError(signal, "Writer lock lost before startup migration");
    }
    if (verifyLockAlive && !(await verifyLockAlive())) {
      throw abortError(signal, "Writer lock lost before startup migration");
    }
    // Check synchronous ownership immediately after the final await (A1R4-2).
    ensureLockAliveSync();
  };

  await ensureLockAlive();

  if (dbPath !== ":memory:" && dbPath !== "" && !dbPath.startsWith("file:")) {
    const dir = dirname(dbPath);
    if (dir && dir !== ".") {
      mkdirSync(dir, { recursive: true });
    }
  }

  // Synchronous check immediately before opening SQLite with zero awaits in between (`A1R5-1`).
  ensureLockAliveSync();
  const sqlite = new DatabaseSync(dbPath);
  onOpenConnection?.(sqlite);

  let onAbortListener: (() => void) | null = null;
  try {
    await ensureLockAlive();
    // Synchronous check immediately before pragmas with zero awaits in between (`A1R5-1`).
    ensureLockAliveSync();
    // Configure busy_timeout BEFORE switching journal_mode = WAL so a brief
    // reader on a rollback-mode DB cannot cause an immediate SQLITE_BUSY (A1R3-17).
    sqlite.exec("PRAGMA busy_timeout = 30000");
    ensureLockAliveSync();
    sqlite.exec("PRAGMA journal_mode = WAL");
    ensureLockAliveSync();
    sqlite.exec("PRAGMA synchronous = NORMAL");

    const adapter = new AbortableSQLiteMigrationAdapter(sqlite, {
      signal,
      lockHandle,
      assertLockAlive,
      verifyLockAlive
    });
    const runner = new MigrationRunner(adapter, migrations);

    const abortPromise = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) {
        reject(abortError(signal));
        return;
      }
      onAbortListener = (): void => {
        if (sqlite.isOpen) {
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
    registerSqliteBaselineAliveGuard(sqlite, null);
    if (onAbortListener) {
      signal.removeEventListener("abort", onAbortListener);
    }
    onOpenConnection?.(null);
    if (sqlite.isOpen) {
      try {
        sqlite.close();
      } catch {
        // ignore if already closed by abort handler
      }
    }
  }
}
