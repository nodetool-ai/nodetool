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
  type WriterLockHandle,
  type WriterLockLossControl
} from "@nodetool-ai/config/writer-lock";

/** Local single-user id used across the TS stack. */
export const LOCAL_USER_ID = "1";

export interface SetupLocalDbOptions {
  /** Whether to also unlock the local secret store (default `true`). */
  unlockSecrets?: boolean;
  /** Optional RPC timeout for `writer.lock` helper pings (in ms). */
  rpcTimeoutMs?: number;
  /**
   * Optional callback invoked AFTER SQLite closes and a lost lock helper has
   * been forcefully terminated (`SIGKILL` + confirmed exit, `A1R5-6`).
   * Defaults to `process.exit(code)` outside Vitest.
   */
  onUnexpectedLockLossExit?: (code: number) => void;
}

let dbOpenReady: Promise<void> | null = null;
let ready: Promise<void> | null = null;
let heldWriterLock: WriterLockHandle | null = null;
let lostWriterLockControl: WriterLockLossControl | null = null;
let localDbOpened = false;
let localWriterLockLost = false;
let activeMigrationAbort: AbortController | null = null;
let activeMigrationConn: CloseableSqliteHandle | null = null;
let exitHookRegistered = false;
let activeOnUnexpectedLockLossExit: ((code: number) => void) | null = null;
let activeTeardownPromise: Promise<void> | null = null;

function isEsrchError(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === "ESRCH";
}

function registerExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("beforeExit", () => {
    void closeLocalDb().catch(() => undefined);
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

/**
 * Shared single-writer teardown across `onLost` and `closeLocalDb()` (`A1R6-4`).
 *
 * Always closes SQLite first, then terminates/releases the `writer.lock` helper.
 * Never swallows non-`ESRCH` helper termination errors (e.g. `EPERM`) and keeps
 * the helper handle retained until confirmed exit so callers cannot exit early
 * while a stopped/unterminated helper still holds `writer.lock`.
 */
async function teardownLocalDb(options: {
  readonly reason: string;
  readonly forceTerminate: boolean;
  readonly control?: WriterLockLossControl;
}): Promise<void> {
  abortActiveLocalMigration(options.reason);
  if (options.control) {
    lostWriterLockControl = options.control;
  }

  if (activeTeardownPromise) {
    if (options.forceTerminate) {
      const ctrl = options.control ?? lostWriterLockControl;
      if (ctrl && typeof ctrl.terminateLostHelper === "function") {
        void ctrl.terminateLostHelper().catch(() => undefined);
      }
    }
    await activeTeardownPromise;
    if (!localDbOpened && !heldWriterLock && !lostWriterLockControl) {
      return;
    }
  }

  const run = (async () => {
    const shouldCloseDb = localDbOpened;
    localDbOpened = false;
    dbOpenReady = null;
    ready = null;

    if (shouldCloseDb) {
      await closeDb().catch(() => undefined);
    }

    const control = lostWriterLockControl;
    const lock = heldWriterLock;
    if (options.forceTerminate || control !== null) {
      try {
        if (control && typeof control.terminateLostHelper === "function") {
          await control.terminateLostHelper();
        } else if (lock && typeof lock.terminateLostHelper === "function") {
          await lock.terminateLostHelper();
        } else if (lock) {
          await lock.release();
        }
      } catch (err) {
        if (!isEsrchError(err)) {
          throw err;
        }
      }
      if (lostWriterLockControl === control) {
        lostWriterLockControl = null;
      }
      if (heldWriterLock === lock) {
        heldWriterLock = null;
      }
    } else if (lock) {
      try {
        await lock.release();
      } catch (err) {
        if (!isEsrchError(err)) {
          throw err;
        }
      }
      if (heldWriterLock === lock) {
        heldWriterLock = null;
      }
    }
  })();

  const tracked = run.finally(() => {
    if (activeTeardownPromise === tracked) {
      activeTeardownPromise = null;
    }
  });
  activeTeardownPromise = tracked;
  return tracked;
}

async function handleUnexpectedLocalWriterLockLoss(
  reason: string,
  control?: WriterLockLossControl
): Promise<void> {
  localWriterLockLost = true;
  // Abort any in-flight migration and close its SQLite handle synchronously
  // even while `localDbOpened` is still `false` (`A1R4-3`).
  abortActiveLocalMigration(reason);
  if (control) {
    lostWriterLockControl = control;
  }
  const onExit = activeOnUnexpectedLockLossExit;
  process.stderr.write(
    `SQLite writer.lock lost unexpectedly (${reason}) — closing database.\n`
  );
  // A1R5-6, A1R6-4: Share ONE teardown promise across `onLost` and
  // `closeLocalDb()`, forcefully terminating any still-live/stopped helper
  // AFTER SQLite closes and permitting command exit ONLY after confirmed
  // helper exit (`ESRCH` or `exit`/`close` observed).
  await teardownLocalDb({
    reason,
    forceTerminate: true,
    ...(control ? { control } : {})
  });
  if (activeOnUnexpectedLockLossExit === onExit) {
    activeOnUnexpectedLockLossExit = null;
  }
  if (onExit) {
    onExit(1);
  } else if (!process.env["VITEST"]) {
    process.exit(1);
  }
}

function openLocalSqliteDb(options: SetupLocalDbOptions = {}): Promise<void> {
  if (options.onUnexpectedLockLossExit !== undefined) {
    activeOnUnexpectedLockLossExit = options.onUnexpectedLockLossExit;
  }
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
        ...(options.rpcTimeoutMs !== undefined
          ? { rpcTimeoutMs: options.rpcTimeoutMs }
          : {}),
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
    const assertLockHealthySync = (stage: string): void => {
      if (isLockLost()) {
        throw new Error(`Writer lock lost ${stage}`);
      }
    };
    const assertLockHealthyAsync = async (stage: string): Promise<void> => {
      assertLockHealthySync(stage);
      if (acquiredLock !== null && typeof acquiredLock.verifyAlive === "function") {
        const alive = await acquiredLock.verifyAlive();
        if (!alive) {
          localWriterLockLost = true;
          throw new Error(`Writer lock lost ${stage}`);
        }
      }
      assertLockHealthySync(stage);
    };
    try {
      await assertLockHealthyAsync("before opening database");
      assertLockHealthySync("before opening database");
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
        // Synchronous ownership check IMMEDIATELY before retained `initDb` with
        // zero awaits in between (`A1R5-1`).
        assertLockHealthySync("before opening database");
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
      if (activeTeardownPromise) {
        await activeTeardownPromise.catch(() => undefined);
      } else {
        if (dbInitialized || localDbOpened) {
          localDbOpened = false;
          await closeDb().catch(() => undefined);
        }
        if (acquiredLock) {
          try {
            await acquiredLock.release();
            if (heldWriterLock === acquiredLock) {
              heldWriterLock = null;
            }
          } catch (releaseErr) {
            if (isEsrchError(releaseErr) && heldWriterLock === acquiredLock) {
              heldWriterLock = null;
            }
          }
        }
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
    return openLocalSqliteDb(options);
  }
  ready ??= (async () => {
    await openLocalSqliteDb(options);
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
 * Shares teardown state with `onLost` and propagates non-`ESRCH` helper
 * termination errors (`A1R6-4`).
 */
export async function closeLocalDb(): Promise<void> {
  await teardownLocalDb({
    reason: "local database closed",
    forceTerminate: localWriterLockLost || lostWriterLockControl !== null
  });
  activeOnUnexpectedLockLossExit = null;
}

/** Migrate a standalone command database before unlocking its local credentials. */
export async function setupCliDb(): Promise<void> {
  await setupLocalDb();
}
