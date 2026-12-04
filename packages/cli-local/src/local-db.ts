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
  migrateSqliteDb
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
let exitHookRegistered = false;

function registerExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("beforeExit", () => {
    void closeLocalDb();
  });
}

function handleUnexpectedLocalWriterLockLoss(reason: string): void {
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
  void closePromise.finally(() => {
    if (!process.env["VITEST"]) {
      process.exit(1);
    }
  });
}

function openLocalSqliteDb(): Promise<void> {
  dbOpenReady ??= (async () => {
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
    }

    let dbInitialized = false;
    const isLockLost = (): boolean =>
      acquiredLock !== null &&
      (acquiredLock.isLost ||
        (typeof acquiredLock.isAliveSync === "function" && !acquiredLock.isAliveSync()));
    const assertLockHealthyAsync = async (stage: string): Promise<void> => {
      if (isLockLost()) {
        throw new Error(`Writer lock lost ${stage}`);
      }
      if (acquiredLock !== null && typeof acquiredLock.verifyAlive === "function") {
        const alive = await acquiredLock.verifyAlive();
        if (!alive) {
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
        const runner = new MigrationRunner(new SQLiteMigrationAdapter(getRawDb()));
        await runner.migrate();
      } else {
        // initDb applies only the baseline schema. Migrate first, or a command
        // that writes an asset fails on a column added later.
        await migrateSqliteDb(effectiveDbPath);
        await assertLockHealthyAsync("before opening database");
        initDb(effectiveDbPath);
        dbInitialized = true;
        await assertLockHealthyAsync("while opening database");
      }
      heldWriterLock = acquiredLock;
      localDbOpened = true;
      if (acquiredLock) {
        registerExitCleanup();
      }
    } catch (err) {
      if (dbInitialized) {
        await closeDb().catch(() => undefined);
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
