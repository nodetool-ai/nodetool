/**
 * Abortable SQLite startup migration helper (`A1R2-8`, `A1R3-1`, `A1R3-2`, `A1R3-17`).
 *
 * Tracks the migration SQLite connection from the moment it opens and guards
 * every `SQLiteMigrationAdapter` operation with an `AbortSignal` plus live
 * `writer.lock` verification (sync + async helper PING) so losing `writer.lock`
 * mid-migration (including while waiting inside the migration-lock retry loop
 * or right after a helper `SIGKILL` before `exit` fires) cancels immediately
 * and closes the SQLite connection before discovery teardown proceeds.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { WriterLockHandle } from "@nodetool-ai/config/writer-lock";
import {
  MigrationRunner,
  SQLiteMigrationAdapter,
  openSqliteFile,
  type MigrationDef,
  type SqlParams
} from "@nodetool-ai/models";

export interface CloseableSqliteHandle {
  readonly open: boolean;
  close(): void;
}

export type StartupMigrationLockHandle = Pick<
  WriterLockHandle,
  "isLost" | "isAliveSync" | "verifyAlive"
> & {
  ping?: () => Promise<boolean>;
};

export interface StartupSqliteMigrationOptions {
  /** Aborted immediately if `writer.lock` is lost or shutdown begins. */
  readonly signal: AbortSignal;
  /** Optional `writer.lock` handle verified before each migration step. */
  readonly lockHandle?: StartupMigrationLockHandle | null;
  /** Optional synchronous lock-health assertion invoked before each step. */
  readonly assertLockAlive?: () => void;
  /** Optional async lock-health probe (returns `false` when lock is lost). */
  readonly verifyLockAlive?: () => Promise<boolean>;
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

async function pingLockHandle(handle: StartupMigrationLockHandle): Promise<boolean> {
  if (typeof handle.ping === "function") {
    return handle.ping();
  }
  if (typeof handle.verifyAlive === "function") {
    return handle.verifyAlive();
  }
  return !handle.isLost && (typeof handle.isAliveSync !== "function" || handle.isAliveSync());
}

export interface AbortableSQLiteMigrationAdapterOptions {
  readonly signal: AbortSignal;
  readonly lockHandle?: StartupMigrationLockHandle | null;
  readonly assertLockAlive?: () => void;
  readonly verifyLockAlive?: () => Promise<boolean>;
}

/**
 * Real `SQLiteMigrationAdapter` subclass so `adapter instanceof SQLiteMigrationAdapter`
 * stays `true` (required by baseline migration `20261001_000000`) while
 * enforcing abort and live `writer.lock` checks before every step.
 */
export class AbortableSQLiteMigrationAdapter extends SQLiteMigrationAdapter {
  private readonly signal: AbortSignal;
  private readonly lockHandle: StartupMigrationLockHandle | null;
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
  }

  private closeDatabaseBestEffort(): void {
    const raw = super.rawDatabase;
    if (raw.open) {
      try {
        raw.close();
      } catch {
        // ignore if already closed
      }
    }
  }

  private assertStateOpenSync(): void {
    if (this.signal.aborted || !super.rawDatabase.open) {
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

  private assertAliveSync(): void {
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
    this.assertStateOpenSync();
  }

  override get rawDatabase(): SQLiteMigrationAdapter["rawDatabase"] {
    this.assertAliveSync();
    return super.rawDatabase;
  }

  override async execute(sql: string, params?: SqlParams): Promise<void> {
    await this.assertAliveAsync();
    return super.execute(sql, params);
  }

  override async fetchone(
    sql: string,
    params?: SqlParams
  ): ReturnType<SQLiteMigrationAdapter["fetchone"]> {
    await this.assertAliveAsync();
    return super.fetchone(sql, params);
  }

  override async fetchall(
    sql: string,
    params?: SqlParams
  ): ReturnType<SQLiteMigrationAdapter["fetchall"]> {
    await this.assertAliveAsync();
    return super.fetchall(sql, params);
  }

  override async commit(): Promise<void> {
    await this.assertAliveAsync();
    return super.commit();
  }

  override async rollback(): Promise<void> {
    if (this.signal.aborted || !super.rawDatabase.open) return;
    return super.rollback();
  }

  override async getColumns(tableName: string): Promise<string[]> {
    await this.assertAliveAsync();
    return super.getColumns(tableName);
  }
}

/**
 * Apply pending SQLite migrations on a tracked, abortable connection.
 */
export async function runStartupSqliteMigration(
  dbPath: string,
  options: StartupSqliteMigrationOptions
): Promise<string[]> {
  const {
    signal,
    lockHandle = null,
    assertLockAlive,
    verifyLockAlive,
    migrations,
    onOpenConnection
  } = options;

  const ensureLockAlive = async (): Promise<void> => {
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
    if (lockHandle !== null && !(await pingLockHandle(lockHandle))) {
      throw abortError(signal, "Writer lock lost before startup migration");
    }
    if (verifyLockAlive && !(await verifyLockAlive())) {
      throw abortError(signal, "Writer lock lost before startup migration");
    }
    if (signal.aborted) {
      throw abortError(signal);
    }
  };

  await ensureLockAlive();

  const dir = dirname(dbPath);
  if (dir && dir !== ".") {
    mkdirSync(dir, { recursive: true });
  }

  const sqlite = openSqliteFile(dbPath);
  onOpenConnection?.(sqlite);

  let onAbortListener: (() => void) | null = null;
  try {
    await ensureLockAlive();
    // Configure busy_timeout BEFORE switching journal_mode = WAL so a brief
    // reader on a rollback-mode DB cannot cause an immediate SQLITE_BUSY (A1R3-17).
    sqlite.pragma("busy_timeout = 30000");
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = NORMAL");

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
