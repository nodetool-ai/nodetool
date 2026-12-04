/**
 * Abortable SQLite startup migration helper (`A1R2-8`, `A1R3-1`, `A1R3-2`,
 * `A1R3-17`, `A1R4-2`, `A1R4-3`).
 *
 * Delegates to the shared ownership-guarded `AbortableSQLiteMigrationAdapter`
 * and `runGuardedSqliteMigration` in `@nodetool-ai/models` so both the server
 * and `cli-local` enforce identical abort and live `writer.lock` verification.
 */
import type { WriterLockHandle } from "@nodetool-ai/config/writer-lock";
import {
  AbortableSQLiteMigrationAdapter,
  runGuardedSqliteMigration,
  type AbortableSQLiteMigrationAdapterOptions,
  type CloseableSqliteHandle,
  type GuardedSqliteMigrationOptions
} from "@nodetool-ai/models";

export { AbortableSQLiteMigrationAdapter };
export type { AbortableSQLiteMigrationAdapterOptions, CloseableSqliteHandle };

export type StartupMigrationLockHandle = Pick<
  WriterLockHandle,
  "isLost" | "isAliveSync" | "verifyAlive"
> & {
  ping?: () => Promise<boolean>;
};

export interface StartupSqliteMigrationOptions
  extends Omit<GuardedSqliteMigrationOptions, "lockHandle"> {
  /** Optional `writer.lock` handle verified before each migration step. */
  readonly lockHandle?: StartupMigrationLockHandle | null;
}

/**
 * Apply pending SQLite migrations on a tracked, abortable, ownership-guarded
 * connection.
 */
export function runStartupSqliteMigration(
  dbPath: string,
  options: StartupSqliteMigrationOptions
): Promise<string[]> {
  return runGuardedSqliteMigration(dbPath, options);
}
