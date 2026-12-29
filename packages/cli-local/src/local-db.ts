/**
 * Local single-user DB bootstrap for CLI commands that run in-process rather
 * than against a running server. Mirrors the `setupDb` in nodetool.ts (secrets
 * commands) without pulling in the heavy deploy stack.
 */

import { randomBytes } from "node:crypto";
import {
  MigrationRunner,
  ModelObserver,
  SQLiteMigrationAdapter,
  closeDb,
  consumeCommittedDaemonTxEvent,
  enqueueDaemonTxEvent,
  getRawDb,
  initDaemonDb,
  initDb,
  isDaemonDb,
  modelChangeToDaemonWriteEvent,
  runGuardedSqliteMigration,
  type CloseableSqliteHandle,
  type DBModel,
  type ModelChangeEvent,
  type ModelChangeMeta
} from "@nodetool-ai/models";
import { initMasterKey, isKeychainBackendMissing } from "@nodetool-ai/security";
import { getDefaultDbPath } from "@nodetool-ai/config";
import {
  WriterLockBusyError,
  classifySqliteTarget,
  resolveCanonicalDbLocation,
  tryAcquireWriterLockDetailed,
  type TryAcquireWriterLockOptions,
  type WriterLockHandle,
  type WriterLockLossControl
} from "@nodetool-ai/config/writer-lock";
import {
  DaemonCapability,
  DaemonClient,
  hasDaemonBinaryOrThrow,
  type SqlBatchOptions,
  type SqlBatchResult,
  type SqlStatement,
  type WriteEvent
} from "@nodetool-ai/daemon-client";
import { shouldUseDaemonForLocalDb as shouldUseDaemonForLocalDbPolicy } from "@nodetool-ai/native-services/backend-selection";
import { hasErrnoCode, isCallable } from "./predicates.js";

/** Local single-user id used across the TS stack. */
export const LOCAL_USER_ID = "1";

export interface SetupLocalDbOptions {
  /** Whether to also unlock the local secret store (default `true`). */
  unlockSecrets?: boolean;
  /** Optional explicit path to the `nodetool-daemon` executable. */
  daemonPath?: string;
  /** Optional RPC timeout for `writer.lock` helper pings (in ms). */
  rpcTimeoutMs?: number;
  /**
   * Optional callback invoked AFTER SQLite closes and a lost lock helper has
   * been forcefully terminated (`SIGKILL` + confirmed exit, `A1R5-6`).
   * Defaults to `process.exit(code)` outside Vitest.
   */
  onUnexpectedLockLossExit?: (code: number) => void;
}

interface PendingLocalSetup {
  cancelled: boolean;
  cancelReason: string | null;
  cancellingTeardown: Promise<void> | null;
  readonly bodyDone: Promise<void>;
}

let dbOpenReady: Promise<void> | null = null;
let ready: Promise<void> | null = null;
let heldWriterLock: WriterLockHandle | null = null;
let lostWriterLockControl: WriterLockLossControl | null = null;
let activeDaemonClient: DaemonClient | null = null;
let activeDaemonModelFlushBridge: LocalDaemonModelFlushBridge | null = null;
let localDbOpened = false;
let localWriterLockLost = false;
let activeMigrationAbort: AbortController | null = null;
let activeMigrationConn: CloseableSqliteHandle | null = null;
let exitHookRegistered = false;
let activeOnUnexpectedLockLossExit: ((code: number) => void) | null = null;
let activeTeardownPromise: Promise<void> | null = null;
let pendingSetup: PendingLocalSetup | null = null;
let forceTerminateRequested = false;
let setupGeneration = 0;

export type LocalDaemonSqlBatchCallParams = {
  readonly statements: readonly SqlStatement[];
  readonly events: readonly WriteEvent[];
};

/** Minimal `DaemonClient` subset needed to publish `ModelObserver` `WriteEvent`s. */
export interface LocalDaemonEventFlushClient {
  sqlBatch?(
    statements: readonly SqlStatement[],
    options?: SqlBatchOptions
  ): Promise<SqlBatchResult>;
  call?(
    method: string,
    params?: LocalDaemonSqlBatchCallParams
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
}

export interface LocalDaemonModelFlushBridgeOptions {
  /** Only flush while `isDaemonDb()` is true. Defaults to `true`. */
  readonly requireDaemonDb?: boolean;
  /** Maximum publication attempts per batch before failing (default `3`). */
  readonly maxAttempts?: number;
  /** Base delay in ms between retry attempts (default `25`, `0` for immediate). */
  readonly retryDelayMs?: number;
  /** Optional error callback for async flush failures. */
  readonly onError?: (error: Error) => void;
}

export interface LocalDaemonModelFlushBridge {
  /** Unsubscribe from `ModelObserver` and cancel any pending flush. */
  stop(): void;
  /** Drain all currently queued and in-flight events immediately. */
  flush(): Promise<void>;
}

const DEFAULT_DAEMON_EVENT_MAX_ATTEMPTS = 3;
const DEFAULT_DAEMON_EVENT_RETRY_DELAY_MS = 25;

interface QueuedDaemonEventBatch {
  readonly mutationId: string;
  readonly events: readonly WriteEvent[];
  attempts: number;
}

async function publishWriteEventsToDaemon(
  client: LocalDaemonEventFlushClient,
  events: readonly WriteEvent[]
): Promise<void> {
  if (events.length === 0) {
    return;
  }
  if (client.sqlBatch) {
    await client.sqlBatch([], { events });
    return;
  }
  if (client.call) {
    await client.call("sql.batch", { statements: [], events: [...events] });
  }
}

/**
 * Subscribe to `ModelObserver` and forward local CLI/MCP model writes to
 * `nodetool-daemon`:
 * - Inside a daemon SQL transaction (`withTransaction`), queues the event onto
 *   the active transaction lease so `sql.tx.commit` publishes it atomically.
 * - Outside a transaction (or standalone writes), coalesces notifications in a
 *   microtask and publishes them via `sql.batch([], { events })`, skipping
 *   events already committed on `sql.tx.commit`.
 * - Failed batches stay at the head of the queue until publication succeeds or
 *   the bounded retry policy is exhausted, preserving FIFO order and surfacing
 *   terminal failures through `flush()` and error logging.
 */
export function startLocalDaemonModelFlushBridge(
  client: LocalDaemonEventFlushClient,
  options: LocalDaemonModelFlushBridgeOptions = {}
): LocalDaemonModelFlushBridge {
  const requireDaemon = options.requireDaemonDb ?? true;
  const maxAttempts = Math.max(
    1,
    Math.trunc(options.maxAttempts ?? DEFAULT_DAEMON_EVENT_MAX_ATTEMPTS)
  );
  const retryDelayMs = Math.max(
    0,
    options.retryDelayMs ?? DEFAULT_DAEMON_EVENT_RETRY_DELAY_MS
  );
  const onError =
    options.onError ??
    ((error: Error) => {
      process.stderr.write(
        `Failed to publish local daemon model events: ${error.message}\n`
      );
    });

  let stopped = false;
  let pendingEvents: WriteEvent[] = [];
  const queuedBatches: QueuedDaemonEventBatch[] = [];
  let scheduled = false;
  let drainPromise: Promise<void> | null = null;
  let lastError: Error | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeRetryWait: (() => void) | null = null;

  const sealPendingEvents = (): void => {
    if (pendingEvents.length === 0) {
      return;
    }
    queuedBatches.push({
      mutationId: randomBytes(16).toString("hex"),
      events: pendingEvents,
      attempts: 0
    });
    pendingEvents = [];
  };

  const waitRetryDelay = (ms: number): Promise<void> => {
    if (ms <= 0 || stopped) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (wakeRetryWait === finish) {
          wakeRetryWait = null;
        }
        resolve();
      };
      wakeRetryWait = finish;
      retryTimer = setTimeout(finish, ms);
      retryTimer.unref?.();
    });
  };

  const runDrainLoop = async (): Promise<void> => {
    while (!stopped) {
      sealPendingEvents();
      const batch = queuedBatches[0];
      if (!batch) {
        return;
      }
      batch.attempts += 1;
      try {
        await publishWriteEventsToDaemon(client, batch.events);
        queuedBatches.shift();
      } catch (rawError) {
        const error =
          rawError instanceof Error ? rawError : new Error(String(rawError));
        if (stopped) {
          lastError = error;
          onError(error);
          return;
        }
        if (batch.attempts < maxAttempts) {
          const delay = retryDelayMs * Math.pow(2, batch.attempts - 1);
          await waitRetryDelay(delay);
          continue;
        }
        queuedBatches.shift();
        lastError = error;
        onError(error);
        throw error;
      }
    }
  };

  const startDrain = (): Promise<void> => {
    scheduled = false;
    sealPendingEvents();
    if (drainPromise !== null) {
      return drainPromise;
    }
    if (stopped || queuedBatches.length === 0) {
      return Promise.resolve();
    }
    const run = runDrainLoop().finally(() => {
      if (drainPromise === run) {
        drainPromise = null;
      }
      if (
        !stopped &&
        (pendingEvents.length > 0 || queuedBatches.length > 0) &&
        !scheduled
      ) {
        scheduled = true;
        queueMicrotask(() => {
          void startDrain().catch(() => undefined);
        });
      }
    });
    drainPromise = run;
    return run;
  };

  const onModelChange = (
    instance: DBModel,
    event: ModelChangeEvent,
    meta?: ModelChangeMeta
  ): void => {
    if (stopped) {
      return;
    }
    if (requireDaemon && !isDaemonDb()) {
      return;
    }
    const writeEvent = modelChangeToDaemonWriteEvent(instance, event, meta);
    if (!writeEvent) {
      return;
    }
    if (enqueueDaemonTxEvent(writeEvent)) {
      return;
    }
    if (consumeCommittedDaemonTxEvent(writeEvent)) {
      return;
    }
    pendingEvents.push(writeEvent);
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => {
        void startDrain().catch(() => undefined);
      });
    }
  };

  ModelObserver.subscribe(onModelChange);

  return {
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      pendingEvents = [];
      queuedBatches.length = 0;
      scheduled = false;
      if (wakeRetryWait) {
        wakeRetryWait();
      }
      ModelObserver.unsubscribe(onModelChange);
    },
    async flush(): Promise<void> {
      let firstError: Error | null = lastError;
      lastError = null;
      while (!stopped) {
        sealPendingEvents();
        if (drainPromise === null && queuedBatches.length === 0) {
          break;
        }
        if (wakeRetryWait) {
          wakeRetryWait();
        }
        try {
          await startDrain();
        } catch (rawError) {
          const error =
            rawError instanceof Error ? rawError : new Error(String(rawError));
          if (firstError === null) {
            firstError = error;
          }
          if (lastError === error) {
            lastError = null;
          }
        }
      }
      if (lastError !== null) {
        if (firstError === null) {
          firstError = lastError;
        }
        lastError = null;
      }
      if (firstError !== null) {
        throw firstError;
      }
    }
  };
}

/** Active `DaemonClient` when `setupLocalDb()` connected to `nodetool-daemon`, else `null`. */
export function getActiveDaemonClient(): DaemonClient | null {
  return activeDaemonClient;
}

/** Active `ModelObserver` -> daemon `WriteEvent` flush bridge when using `nodetool-daemon`, else `null`. */
export function getActiveDaemonModelFlushBridge(): LocalDaemonModelFlushBridge | null {
  return activeDaemonModelFlushBridge;
}

/** Flush any queued daemon `WriteEvent`s emitted by local `DBModel` mutations. */
export async function flushLocalDaemonModelEvents(): Promise<void> {
  if (activeDaemonModelFlushBridge) {
    await activeDaemonModelFlushBridge.flush();
  }
}

/** Whether the active local database connection is backed by `nodetool-daemon`. */
export function isUsingDaemon(): boolean {
  return activeDaemonClient !== null;
}

function shouldUseDaemonForLocalDb(transient: boolean, daemonPath?: string): boolean {
  return shouldUseDaemonForLocalDbPolicy({
    sqliteTransient: transient,
    daemonEnv: process.env.NODETOOL_DAEMON,
    hasDaemonBinary: () => hasDaemonBinaryOrThrow(daemonPath)
  });
}

function isEsrchError(cause: unknown): boolean {
  return hasErrnoCode(cause) && cause.code === "ESRCH";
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
  if (conn && conn.isOpen) {
    try {
      conn.close();
    } catch {
      // ignore if already closed
    }
  }
}

/**
 * Shared single-writer teardown across `onLost`, failed `setupLocalDb()`, and
 * `closeLocalDb()` (`A1R6-4`, `A1R7-6`, `A1R7-8`).
 *
 * Cancels any in-flight `setupLocalDb()` and awaits its pending acquisition /
 * body exit so late-acquired locks are always captured and released before
 * teardown resolves. Always closes SQLite first, then terminates/releases the
 * `writer.lock` helper. Never swallows non-`ESRCH` helper termination errors
 * (e.g. `EPERM`) and keeps the helper handle retained until confirmed exit so
 * callers cannot exit early while a stopped/unterminated helper still holds
 * `writer.lock`.
 */
async function teardownLocalDb(options: {
  readonly reason: string;
  readonly forceTerminate: boolean;
  readonly control?: WriterLockLossControl;
  readonly fromSetupFailure?: boolean;
}): Promise<void> {
  setupGeneration += 1;
  abortActiveLocalMigration(options.reason);
  if (options.control) {
    lostWriterLockControl = options.control;
  }
  if (options.forceTerminate) {
    forceTerminateRequested = true;
  }
  const setupToCancel = !options.fromSetupFailure ? pendingSetup : null;
  if (setupToCancel) {
    setupToCancel.cancelled = true;
    setupToCancel.cancelReason = options.reason;
  }

  if (activeTeardownPromise) {
    if (setupToCancel && !setupToCancel.cancellingTeardown) {
      setupToCancel.cancellingTeardown = activeTeardownPromise;
    }
    await activeTeardownPromise;
    const hasPendingSetupToJoin = !options.fromSetupFailure && pendingSetup !== null;
    if (
      !localDbOpened &&
      !activeDaemonClient &&
      !activeDaemonModelFlushBridge &&
      !heldWriterLock &&
      !lostWriterLockControl &&
      !hasPendingSetupToJoin
    ) {
      return;
    }
  }

  const run = (async () => {
    if (!options.fromSetupFailure && pendingSetup) {
      const setupToJoin = pendingSetup;
      setupToJoin.cancelled = true;
      setupToJoin.cancelReason = options.reason;
      await setupToJoin.bodyDone;
    }

    dbOpenReady = null;
    ready = null;

    const flushBridge = activeDaemonModelFlushBridge;
    activeDaemonModelFlushBridge = null;
    let flushError: Error | null = null;
    if (flushBridge) {
      try {
        await flushBridge.flush();
      } catch (error) {
        flushError = error instanceof Error ? error : new Error(String(error));
      } finally {
        flushBridge.stop();
      }
    }

    if (localDbOpened) {
      // A1R8-1: Keep `localDbOpened = true` and block `writer.lock` helper
      // release if native `sqlite.close()` throws (e.g. a live iterator keeps
      // SQLite writable). Propagate the error so retries re-attempt closeDb().
      await closeDb();
      localDbOpened = false;
      activeDaemonClient = null;
    } else if (activeDaemonClient) {
      const clientToClose = activeDaemonClient;
      activeDaemonClient = null;
      await clientToClose.close().catch(() => undefined);
    }

    const control = lostWriterLockControl;
    const lock = heldWriterLock;
    const shouldForce =
      options.forceTerminate || forceTerminateRequested || control !== null;
    if (shouldForce) {
      try {
        if (control && isCallable(control.terminateLostHelper)) {
          await control.terminateLostHelper();
        } else if (lock && isCallable(lock.terminateLostHelper)) {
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
      forceTerminateRequested = false;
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
    activeOnUnexpectedLockLossExit = null;
    if (flushError !== null && !options.fromSetupFailure && !options.forceTerminate) {
      throw flushError;
    }
  })();

  const tracked = run.finally(() => {
    if (activeTeardownPromise === tracked) {
      activeTeardownPromise = null;
    }
  });
  activeTeardownPromise = tracked;
  if (setupToCancel) {
    setupToCancel.cancellingTeardown = tracked;
  } else if (!options.fromSetupFailure && pendingSetup) {
    pendingSetup.cancellingTeardown = tracked;
  }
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
  await teardownLocalDb(
    control ? { reason, forceTerminate: true, control } : { reason, forceTerminate: true }
  );
  if (onExit) {
    onExit(1);
  } else if (!process.env["VITEST"]) {
    process.exit(1);
  }
}

function openLocalSqliteDb(options: SetupLocalDbOptions = {}): Promise<void> {
  if (activeTeardownPromise !== null) {
    return Promise.reject(
      new Error("Local database is closing; wait for closeLocalDb() to finish before calling setupLocalDb().")
    );
  }
  // A1R8-2: Refuse to start a fresh setup (and acquire/overwrite `heldWriterLock`)
  // while an unreleased lock helper or unclosed SQLite handle remains retained
  // from a previous failed setup or failed teardown.
  if (
    dbOpenReady === null &&
    (heldWriterLock !== null ||
      lostWriterLockControl !== null ||
      activeDaemonClient !== null ||
      activeDaemonModelFlushBridge !== null ||
      localDbOpened ||
      pendingSetup !== null)
  ) {
    return Promise.reject(
      new Error(
        "Previous local database or writer.lock handle has not been cleanly released; wait for closeLocalDb() to succeed before calling setupLocalDb()."
      )
    );
  }
  if (dbOpenReady === null) {
    activeOnUnexpectedLockLossExit = options.onUnexpectedLockLossExit ?? null;
    const attempt: Promise<void> = (async () => {
      localWriterLockLost = false;
      let resolveBodyDone!: () => void;
      const bodyDone = new Promise<void>((res) => {
        resolveBodyDone = res;
      });
      const setup: PendingLocalSetup = {
        cancelled: false,
        cancelReason: null,
        cancellingTeardown: null,
        bodyDone
      };
      pendingSetup = setup;

      const assertNotCancelled = (stage: string): void => {
        if (setup.cancelled) {
          throw new Error(
            `Local database setup cancelled ${stage}: ${setup.cancelReason ?? "closed"}`
          );
        }
      };

      try {
        try {
          const rawDbPath = getDefaultDbPath();
          const targetSpec = classifySqliteTarget(rawDbPath);

          if (!targetSpec.transient && shouldUseDaemonForLocalDb(targetSpec.transient, options.daemonPath)) {
            const location = await resolveCanonicalDbLocation(targetSpec.rawDiskPath);
            assertNotCancelled("before connecting to nodetool-daemon");
            const connectOptions: Parameters<typeof DaemonClient.connect>[0] = {
              database: location.dbPath,
              identity: { kind: "trusted", name: "nodetool-cli" },
              want: [DaemonCapability.sql, DaemonCapability.rowsRead, DaemonCapability.secrets],
              unrefWhenIdle: true
            };
            if (options.daemonPath) {
              connectOptions.daemonPath = options.daemonPath;
            }
            const client = await DaemonClient.connect(connectOptions);
            if (setup.cancelled) {
              await client.close().catch(() => undefined);
              assertNotCancelled("after connecting to nodetool-daemon");
            }
            activeDaemonClient = client;
            initDaemonDb(client, { ownsClient: true });
            activeDaemonModelFlushBridge = startLocalDaemonModelFlushBridge(client, {
              onError: (error) => {
                process.stderr.write(
                  `Failed to publish local daemon model events: ${error.message}\n`
                );
              }
            });
            localDbOpened = true;
            registerExitCleanup();
            return;
          }

          let acquiredLock: WriterLockHandle | null = null;
          let effectiveDbPath = targetSpec.transient ? targetSpec.sqlitePath : targetSpec.rawDiskPath;

          if (!targetSpec.transient) {
            const location = await resolveCanonicalDbLocation(targetSpec.rawDiskPath);
            assertNotCancelled("before acquiring writer.lock");
            effectiveDbPath = location.dbPath;
            const lockOptions: TryAcquireWriterLockOptions = {
              instanceId: `cli-local:${process.pid}`,
              appName: "nodetool-cli",
              onLost: handleUnexpectedLocalWriterLockLoss
            };
            if (options.rpcTimeoutMs !== undefined) {
              lockOptions.rpcTimeoutMs = options.rpcTimeoutMs;
            }
            const lockAttempt = await tryAcquireWriterLockDetailed(location.dbDir, lockOptions);
            if (lockAttempt.status === "busy") {
              throw new WriterLockBusyError(lockAttempt.lockPath, lockAttempt.holder);
            }
            acquiredLock = lockAttempt.handle;
            heldWriterLock = acquiredLock;
            assertNotCancelled("after acquiring writer.lock");
          }

          const isLockLost = (): boolean =>
            localWriterLockLost ||
            (acquiredLock !== null &&
              (acquiredLock.isLost ||
                (isCallable(acquiredLock.isAliveSync) && !acquiredLock.isAliveSync())));
          const assertLockHealthySync = (stage: string): void => {
            assertNotCancelled(stage);
            if (isLockLost()) {
              throw new Error(`Writer lock lost ${stage}`);
            }
          };
          const assertLockHealthyAsync = async (stage: string): Promise<void> => {
            assertLockHealthySync(stage);
            if (acquiredLock !== null && isCallable(acquiredLock.verifyAlive)) {
              const alive = await acquiredLock.verifyAlive();
              if (!alive) {
                localWriterLockLost = true;
                throw new Error(`Writer lock lost ${stage}`);
              }
            }
            assertLockHealthySync(stage);
          };

          await assertLockHealthyAsync("before opening database");
          assertLockHealthySync("before opening database");
          if (targetSpec.transient) {
            // For transient (`:memory:` or `""`) SQLite targets, open the retained
            // connection first and run migrations directly on it so post-baseline
            // migrations are NOT discarded when a temporary migration handle closes.
            initDb(effectiveDbPath);
            localDbOpened = true;
            const runner = new MigrationRunner(new SQLiteMigrationAdapter(getRawDb()));
            await runner.migrate();
            assertNotCancelled("after migrating transient database");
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
                  if (setup.cancelled) {
                    throw new Error(
                      `Local database setup cancelled during migration: ${setup.cancelReason ?? "closed"}`
                    );
                  }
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
            // Synchronous ownership + cancellation check IMMEDIATELY before retained
            // `initDb` with zero awaits in between (`A1R5-1`, `A1R7-8`).
            assertLockHealthySync("before opening database");
            initDb(effectiveDbPath);
            localDbOpened = true;
            await assertLockHealthyAsync("while opening database");
            assertLockHealthySync("while opening database");
          }
          heldWriterLock = acquiredLock;
          if (acquiredLock) {
            registerExitCleanup();
          }
        } finally {
          if (pendingSetup === setup) {
            pendingSetup = null;
          }
          resolveBodyDone();
        }
      } catch (err) {
        if (setup.cancelled) {
          // A1R8-3: External teardown (`closeLocalDb` / `onLost`) already owns
          // closing SQLite and releasing `writer.lock` for this cancelled
          // attempt. Wait for that specific teardown without mutating any
          // successor setup that may start immediately after `closeLocalDb()`.
          if (setup.cancellingTeardown) {
            await setup.cancellingTeardown.catch(() => undefined);
          }
          throw err;
        }
        abortActiveLocalMigration("local database open failed");
        try {
          await teardownLocalDb({
            reason: "local database open failed",
            forceTerminate: localWriterLockLost || lostWriterLockControl !== null,
            fromSetupFailure: true
          });
        } catch (teardownErr) {
          const setupMsg = err instanceof Error ? err.message : String(err);
          const teardownMsg =
            teardownErr instanceof Error ? teardownErr.message : String(teardownErr);
          throw new AggregateError(
            [err, teardownErr],
            `${setupMsg}; additionally failed to release writer.lock: ${teardownMsg}`
          );
        }
        throw err;
      }
    })().catch((err) => {
      // A1R8-3: Clear `dbOpenReady` ONLY if it still equals this attempt.
      if (dbOpenReady === attempt) {
        dbOpenReady = null;
      }
      throw err;
    });
    dbOpenReady = attempt;
  } else if (options.onUnexpectedLockLossExit !== undefined) {
    activeOnUnexpectedLockLossExit = options.onUnexpectedLockLossExit;
  }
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
  if (ready === null) {
    const myGeneration = setupGeneration;
    const attempt: Promise<void> = (async () => {
      await openLocalSqliteDb(options);
      if (setupGeneration !== myGeneration || localWriterLockLost || !localDbOpened) {
        throw new Error(
          "Local database setup cancelled before unlocking secrets"
        );
      }
      if (activeDaemonClient !== null) {
        return;
      }
      await unlockLocalSecrets();
      // A1R8-10: Reject if `closeLocalDb()` or lock loss cancelled this setup
      // generation while `initMasterKey()` was in flight.
      if (setupGeneration !== myGeneration || localWriterLockLost || !localDbOpened) {
        throw new Error(
          "Local database setup cancelled while unlocking secrets"
        );
      }
    })().catch((err) => {
      // A1R8-3: Clear `ready` ONLY if it still equals this attempt.
      if (ready === attempt) {
        ready = null;
      }
      throw err;
    });
    ready = attempt;
  }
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
}

/** Migrate a standalone command database before unlocking its local credentials. */
export async function setupCliDb(): Promise<void> {
  await setupLocalDb();
}
