/**
 * Local single-user DB bootstrap for CLI commands that run in-process rather
 * than against a running server. Mirrors the `setupDb` in nodetool.ts (secrets
 * commands) without pulling in the heavy deploy stack.
 */

import {
  MigrationRunner,
  SQLiteMigrationAdapter,
  closeDb,
  getRawDb,
  initDb,
  runGuardedSqliteMigration,
  type CloseableSqliteHandle
} from "@nodetool-ai/models";
import { initMasterKey, isKeychainBackendMissing } from "@nodetool-ai/security";
import { getDefaultDbPath } from "@nodetool-ai/config";
import {
  WriterLockBusyError,
  classifySqliteTarget,
  resolveCanonicalDbLocation,
  tryAcquireWriterLockDetailed,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";

/** Local single-user id used across the TS stack. */
export const LOCAL_USER_ID = "1";

export interface SetupLocalDbOptions {
  /** Whether to also unlock the local secret store (default `true`). */
  unlockSecrets?: boolean;
}

let dbOpenReady: Promise<void> | null = null;
let ready: Promise<void> | null = null;
let heldWriterLock: WriterLockHandle | null = null;
let localDbOpened = false;
let localWriterLockLost = false;
let activeMigrationAbort: AbortController | null = null;
let activeMigrationConn: CloseableSqliteHandle | null = null;
let exitHookRegistered = false;

function registerExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("beforeExit", () => {
    void closeLocalDb();
  });
}

function abortActiveLocalMigration(reason: string): void {
  const controller = activeMigrationAbort;
  activeMigrationAbort = null;
  if (controller && !controller.signal.aborted) {
    controller.abort(new Error(`Writer lock lost during local migration: ${reason}`));
  }
  const conn = activeMigrationConn;
  activeMigrationConn = null;
  if (conn && conn.open) {
    try {
      conn.close();
    } catch {
      // ignore if already closed
    }
  }
}

function handleUnexpectedLocalWriterLockLoss(reason: string): Promise<void> {
  localWriterLockLost = true;
  // Abort any in-flight migration and close its SQLite handle synchronously
  // even while `localDbOpened` is still `false` (`A1R4-3`).
  abortActiveLocalMigration(reason);
  const shouldCloseDb = localDbOpened;
  heldWriterLock = null;
  localDbOpened = false;
  dbOpenReady = null;
  ready = null;
  process.stderr.write(
    `SQLite writer.lock lost unexpectedly (${reason}) — closing database.\n`
  );
  const closePromise = shouldCloseDb
    ? closeDb().catch(() => undefined)
    : Promise.resolve();
  return closePromise.finally(() => {
    if (!process.env["VITEST"]) {
      process.exit(1);
    }
  });
}

function openLocalSqliteDb(): Promise<void> {
  dbOpenReady ??= (async () => {
    localWriterLockLost = false;
    const rawDbPath = getDefaultDbPath();
    const targetSpec = classifySqliteTarget(rawDbPath);

    let acquiredLock: WriterLockHandle | null = null;
    let effectiveDbPath = targetSpec.transient ? targetSpec.sqlitePath : targetSpec.rawDiskPath;

    if (!targetSpec.transient) {
      const location = await resolveCanonicalDbLocation(targetSpec.rawDiskPath);
      effectiveDbPath = location.dbPath;
      const lockAttempt = await tryAcquireWriterLockDetailed(location.dbDir, {
        instanceId: `cli-local:${process.pid}`,
        appName: "nodetool-cli",
        onLost: handleUnexpectedLocalWriterLockLoss
      });
      if (lockAttempt.status === "busy") {
        throw new WriterLockBusyError(lockAttempt.lockPath, lockAttempt.holder);
      }
      acquiredLock = lockAttempt.handle;
      heldWriterLock = acquiredLock;
    }

    let dbInitialized = false;
    const isLockLost = (): boolean =>
      localWriterLockLost ||
      (acquiredLock !== null &&
        (acquiredLock.isLost ||
          (typeof acquiredLock.isAliveSync === "function" && !acquiredLock.isAliveSync())));
    const assertLockHealthyAsync = async (stage: string): Promise<void> => {
      if (isLockLost()) {
        throw new Error(`Writer lock lost ${stage}`);
      }
      if (acquiredLock !== null && typeof acquiredLock.verifyAlive === "function") {
        const alive = await acquiredLock.verifyAlive();
        if (!alive) {
          localWriterLockLost = true;
          throw new Error(`Writer lock lost ${stage}`);
        }
      }
      if (isLockLost()) {
        throw new Error(`Writer lock lost ${stage}`);
      }
    };
    try {
      await assertLockHealthyAsync("before opening database");
      if (targetSpec.transient) {
        // For transient (`:memory:` or `""`) SQLite targets, open the retained
        // connection first and run migrations directly on it so post-baseline
        // migrations are NOT discarded when a temporary migration handle closes.
        initDb(effectiveDbPath);
        dbInitialized = true;
        localDbOpened = true;
        const runner = new MigrationRunner(new SQLiteMigrationAdapter(getRawDb()));
        await runner.migrate();
      } else {
        // initDb applies only the baseline schema. Run guarded migrations first
        // so losing writer.lock mid-migration aborts and closes the handle
        // immediately (`A1R4-3`).
        const migrationAbort = new AbortController();
        activeMigrationAbort = migrationAbort;
        try {
          await runGuardedSqliteMigration(effectiveDbPath, {
            signal: migrationAbort.signal,
            lockHandle: acquiredLock,
            assertLockAlive: () => {
              if (isLockLost()) {
                throw new Error("Writer lock lost during local migration");
              }
            },
            onOpenConnection: (conn) => {
              activeMigrationConn = conn;
            }
          });
        } finally {
          if (activeMigrationAbort === migrationAbort) {
            activeMigrationAbort = null;
          }
          activeMigrationConn = null;
        }
        await assertLockHealthyAsync("before opening database");
        initDb(effectiveDbPath);
        dbInitialized = true;
        localDbOpened = true;
        await assertLockHealthyAsync("while opening database");
      }
      heldWriterLock = acquiredLock;
      if (acquiredLock) {
        registerExitCleanup();
      }
    } catch (err) {
      abortActiveLocalMigration("local database open failed");
      if (dbInitialized) {
        localDbOpened = false;
        await closeDb().catch(() => undefined);
      }
      if (heldWriterLock === acquiredLock) {
        heldWriterLock = null;
      }
      if (acquiredLock) {
        await acquiredLock.release().catch(() => undefined);
      }
      throw err;
    }
  })().catch((err) => {
    dbOpenReady = null;
    throw err;
  });
  return dbOpenReady;
}

async function unlockLocalSecrets(): Promise<void> {
  try {
    await initMasterKey();
  } catch (err) {
    // A missing keychain module matters only when a stored secret is read.
    if (err instanceof Error && isKeychainBackendMissing(err)) return;
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `Could not unlock the secret store: ${msg}\n` +
        `Tip: set SECRETS_MASTER_KEY or grant keychain access.\n`
    );
  }
}

/**
 * Initialize the local SQLite DB under `<dbDir>/writer.lock` and best-effort
 * unlock the secret store (needed for any provider that resolves API keys, e.g.
 * embeddings). If the store can't be unlocked it warns to stderr and still
 * resolves — a command that then needs a secret fails at that later point, so
 * the DB stays usable for commands that don't. Idempotent.
 */
export function setupLocalDb(options: SetupLocalDbOptions = {}): Promise<void> {
  if (options.unlockSecrets === false) {
    return openLocalSqliteDb();
  }
  ready ??= (async () => {
    await openLocalSqliteDb();
    await unlockLocalSecrets();
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

/**
 * Close the local SQLite database and release the held `writer.lock` in the
 * required order (close SQLite first while locked, then release `writer.lock`).
 */
export async function closeLocalDb(): Promise<void> {
  abortActiveLocalMigration("local database closed");
  const lock = heldWriterLock;
  const shouldCloseDb = localDbOpened;
  heldWriterLock = null;
  localDbOpened = false;
  dbOpenReady = null;
  ready = null;
  if (shouldCloseDb) {
    await closeDb().catch(() => undefined);
  }
  if (lock) {
    await lock.release().catch(() => undefined);
  }
}

/** Migrate a standalone command database before unlocking its local credentials. */
export async function setupCliDb(): Promise<void> {
  await setupLocalDb();
}
