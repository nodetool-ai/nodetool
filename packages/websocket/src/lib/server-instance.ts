/**
 * `server.instance.json`: the file a native app on this machine reads to prove
 * that the server it talks to uses the same SQLite database folder. A loopback
 * address proves nothing, because it can be a tunnel or a container.
 *
 * The secret in the file never goes over the wire. `/ready` and `/trpc/...`
 * answer a nonce with an HMAC instead (routes/health.ts, server.ts).
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { mkdir, open, readdir, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import {
  createLogger,
  getDefaultDbPath,
  getNodetoolDataDir,
  loadAssetStorageConfig
} from "@nodetool-ai/config";
import {
  ReservedDbPathError,
  SERVER_INSTANCE_FILE,
  SERVER_INSTANCE_LOCK_FILE,
  WriterLockRpcTimeoutError,
  classifySqliteTarget,
  discoveryAttemptTempPrefix,
  resolveCanonicalDbLocation,
  tryAcquireWriterLockDetailed,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";
import { migrations } from "@nodetool-ai/models";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { getInstanceId } from "./instance-id.js";
import { isObjectLike } from "./wire-values.js";

const log = createLogger("nodetool.websocket.server-instance");

export { SERVER_INSTANCE_FILE, SERVER_INSTANCE_LOCK_FILE };

/** 64 hex characters. Its UTF-8 bytes are the HMAC key. */
const newSecret = (): string => randomBytes(32).toString("hex");

export interface ServerInstanceMetadata {
  /** Loopback base URL the server bound to (e.g. `http://127.0.0.1:7777`). */
  baseUrl?: string;
  /** Bound TCP port. */
  port?: number;
  /**
   * Canonical realpath of the opened SQLite database file, or `null` when
   * the server does not own a SQLite file (e.g. PostgreSQL mode).
   */
  dbPath?: string | null;
  /** Stable identifier of this server instance. */
  instanceId?: string;
}

export interface ServerInstance {
  /** Canonical path of the folder that holds `server.instance.json` (dirname of canonical DB path). */
  readonly dataDir: string;
  /** Canonical realpath of the SQLite database file, or null when unspecified. */
  readonly dbPath: string | null;
  /** Loopback base URL, or null when unspecified. */
  readonly baseUrl: string | null;
  /** Bound TCP port, or null when unspecified. */
  readonly port: number | null;
  /** Stable server instance ID, or null when unspecified. */
  readonly instanceId: string | null;
  /** HMAC-SHA256 of the nonce alone, as `ServerIdentity` expects, in hex. */
  instanceProof(nonce: string): string;
  /**
   * HMAC-SHA256 of `<nonce>\n<dataDir>` in hex. The key is the 32 raw bytes of
   * HMAC-SHA256(secret, "folder-v1").
   */
  folderProof(nonce: string): string;
  /** Delete the file, unless another server has replaced it. */
  remove(): void;
}

function hmac(key: string | Buffer, message: string): Buffer {
  return createHmac("sha256", key).update(message, "utf8").digest();
}

/** The secret of the instance file at `file`, or null. */
function storedSecret(file: string): string | null {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  const secret = isObjectLike(parsed) ? parsed["secret"] : null;
  return typeof secret === "string" ? secret : null;
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function replaceFile(
  from: string,
  to: string,
  canCommit?: () => boolean
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    if (canCommit && !canCommit()) {
      return false;
    }
    try {
      await rename(from, to);
      return true;
    } catch (error) {
      // Windows refuses to replace a file that a reader holds open.
      const code = (error as NodeJS.ErrnoException).code;
      if (
        process.platform !== "win32" ||
        attempt === 10 ||
        (code !== "EPERM" && code !== "EACCES")
      ) {
        throw error;
      }
      await delay(10 * (attempt + 1));
    }
  }
}

interface PreparedServerInstance {
  readonly dataDir: string;
  readonly canonicalDbPath: string | null;
  readonly file: string;
  readonly secret: string;
  readonly payloadJson: string;
  readonly instance: ServerInstance;
}

async function prepareServerInstance(
  folder: string,
  metadata: ServerInstanceMetadata = {},
  removeOverride?: () => void
): Promise<PreparedServerInstance> {
  const canonicalDbPath =
    typeof metadata.dbPath === "string"
      ? (await resolveCanonicalDbLocation(metadata.dbPath)).dbPath
      : null;

  await mkdir(folder, { recursive: true });
  const dataDir = await realpath(folder);
  const file = join(dataDir, SERVER_INSTANCE_FILE);
  const secret = newSecret();
  const schemaVersion = migrations
    .map((migration) => migration.version)
    .sort()
    .at(-1);

  const payload: Record<string, unknown> = {
    secret,
    schema_version: schemaVersion
  };
  if (metadata.baseUrl !== undefined) payload["baseUrl"] = metadata.baseUrl;
  if (metadata.port !== undefined) payload["port"] = metadata.port;
  if (canonicalDbPath !== null) payload["dbPath"] = canonicalDbPath;
  if (metadata.instanceId !== undefined) payload["instanceId"] = metadata.instanceId;

  const folderKey = hmac(secret, "folder-v1");
  const instance: ServerInstance = {
    dataDir,
    dbPath: canonicalDbPath,
    baseUrl: metadata.baseUrl ?? null,
    port: metadata.port ?? null,
    instanceId: metadata.instanceId ?? null,
    instanceProof: (nonce) => hmac(secret, nonce).toString("hex"),
    folderProof: (nonce) =>
      hmac(folderKey, `${nonce}\n${dataDir}`).toString("hex"),
    remove:
      removeOverride ??
      (() => {
        try {
          const stored = storedSecret(file);
          if (stored !== null && sameSecret(stored, secret)) unlinkSync(file);
        } catch {
          // Already gone or unreadable: a file nobody answers for proves nothing.
        }
      })
  };

  return {
    dataDir,
    canonicalDbPath,
    file,
    secret,
    payloadJson: JSON.stringify(payload),
    instance
  };
}

interface WriteServerInstanceInternalOptions {
  readonly canCommit?: () => boolean;
  readonly beforeRename?: () => Promise<void> | void;
}

async function writeServerInstanceInternal(
  folder: string,
  metadata: ServerInstanceMetadata = {},
  options: WriteServerInstanceInternalOptions = {}
): Promise<ServerInstance | null> {
  const prepared = await prepareServerInstance(folder, metadata);

  const temporary = `${prepared.file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(prepared.payloadJson);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (options.beforeRename) {
      await options.beforeRename();
    }
    if (options.canCommit && !options.canCommit()) {
      return null;
    }
    const committed = await replaceFile(temporary, prepared.file, options.canCommit);
    if (!committed) {
      return null;
    }
  } finally {
    await rm(temporary, { force: true });
  }

  return prepared.instance;
}

/**
 * Write a new instance file into `folder`, in place of one that a crashed or
 * older server left. Only the user can read it.
 */
export async function writeServerInstance(
  folder: string,
  metadata: ServerInstanceMetadata = {}
): Promise<ServerInstance> {
  const instance = await writeServerInstanceInternal(folder, metadata);
  if (!instance) {
    throw new Error("Failed to commit server.instance.json");
  }
  return instance;
}

export interface StartServerInstanceOptions extends ServerInstanceMetadata {
  enforceAuth: boolean;
}

export interface ServerInstanceLocation {
  readonly dataDir: string;
  readonly canonicalDbPath: string | null;
}

/**
 * Whether local `server.instance.json` discovery publication is enabled for
 * this process: non-production mode with the local file storage backend.
 * Kept separate from `externalAssetsAvailable()` so PostgreSQL local dev
 * servers still publish discovery (`FD-4`, `A1R8-13`) while external local-file
 * asset paths remain restricted to single-user local SQLite (`TS-2`).
 */
function localFileDiscoveryAvailable(): boolean {
  if (process.env["NODETOOL_ENV"] === "production") return false;
  if (loadAssetStorageConfig().kind !== "file") return false;
  return getAssetAdapter() instanceof FileStorageAdapter;
}

/**
 * Resolve the canonical folder where `server.instance.json` and its ownership
 * lock live, or `null` when discovery publication is disabled (auth enforced
 * or non-file storage).
 */
export async function resolveServerInstanceLocation(
  options: StartServerInstanceOptions
): Promise<ServerInstanceLocation | null> {
  if (options.enforceAuth || !localFileDiscoveryAvailable()) return null;
  if (options.dbPath === null) {
    const folder = getNodetoolDataDir();
    await mkdir(folder, { recursive: true });
    return { dataDir: await realpath(folder), canonicalDbPath: null };
  }
  const rawDbPath = options.dbPath ?? getDefaultDbPath();
  const targetSpec = classifySqliteTarget(rawDbPath);
  if (targetSpec.transient) {
    const folder = getNodetoolDataDir();
    await mkdir(folder, { recursive: true });
    return { dataDir: await realpath(folder), canonicalDbPath: null };
  }
  const location = await resolveCanonicalDbLocation(targetSpec.rawDiskPath);
  return { dataDir: location.dbDir, canonicalDbPath: location.dbPath };
}

/**
 * The instance of a server in local mode with file storage, or null for any
 * other server. Written into `dirname(canonicalDbPath)` so `DB_PATH` overrides
 * place `server.instance.json` beside the actual SQLite database.
 */
export async function startServerInstance(
  options: StartServerInstanceOptions
): Promise<ServerInstance | null> {
  try {
    const location = await resolveServerInstanceLocation(options);
    if (!location) return null;
    const instanceId = options.instanceId ?? getInstanceId() ?? randomUUID();
    return await writeServerInstance(location.dataDir, {
      baseUrl: options.baseUrl,
      port: options.port,
      dbPath: location.canonicalDbPath,
      instanceId
    });
  } catch (error) {
    if (error instanceof ReservedDbPathError) {
      throw error;
    }
    log.warn("Could not write the server instance file", {
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

export interface ServerDiscoveryController {
  /** Currently published `ServerInstance`, or `null` if not published or closed. */
  readonly current: ServerInstance | null;
  /** True only when this controller acquired exclusive ownership and published `server.instance.json`. */
  readonly published: boolean;
  /** Number of timed-out or failed discovery cleanups still pending retry (`A1R5-9`). */
  readonly pendingCleanupCount: number;
  /** Synchronously mark teardown so no new or in-flight publish can take effect. */
  beginShutdown(): void;
  /**
   * Acquire exclusive discovery ownership (`server.instance.lock`) in the
   * target folder and write `server.instance.json`. Serialized with `close()`.
   */
  publish(
    options: StartServerInstanceOptions,
    canPublish?: () => boolean
  ): Promise<ServerInstance | null>;
  /** Synchronously unlink `server.instance.json` on process exit, only if published by us. */
  removeSync(): void;
  /**
   * Retry any pending timed-out/failed discovery cleanups (orphan temp files
   * and stale `server.instance.json` entries owned by this controller, `A1R5-9`).
   */
  flushPendingCleanups(): Promise<void>;
  /**
   * Unlink `server.instance.json` (only if published by us) and release
   * `server.instance.lock`. Serialized with `publish()`.
   */
  close(): Promise<void>;
}

export interface ServerDiscoveryControllerOptions {
  /** Optional hook invoked immediately before atomic rename (for deterministic testing). */
  readonly beforeRename?: () => Promise<void> | void;
  /** Timeout per attempt when reacquiring `server.instance.lock` for timed-out discovery cleanup (ms). */
  readonly reconcileLockTimeoutMs?: number;
  /** Background retry delay while pending timed-out discovery cleanups remain contended (ms). */
  readonly reconcileRetryIntervalMs?: number;
}

/**
 * Serialized, exclusively-owned `server.instance.json` lifecycle controller.
 *
 * Acquires `<dataDir>/server.instance.lock` independently of SQLite
 * `writer.lock` so non-SQLite (PostgreSQL) local servers sharing a data
 * directory never overwrite or remove an incumbent server's discovery file,
 * and serializes publish against shutdown so late startup cannot write after
 * teardown begins.
 */
function isRpcTimeoutError(err: unknown): boolean {
  if (err instanceof WriterLockRpcTimeoutError) return true;
  return (
    typeof err === "object" &&
    err !== null &&
    "timedOut" in err &&
    (err as { timedOut?: unknown }).timedOut === true
  );
}

/**
 * Reconcile a timed-out `PUBLISH_DISCOVERY` or `REMOVE_DISCOVERY` RPC after
 * the timed-out helper has exited (`A1R4-8`):
 * 1. Reacquire `server.instance.lock` so cleanup is serialized with successors.
 * 2. Delete ONLY this timed-out attempt's orphan temp file(s), if still present.
 * 3. If `server.instance.json` holds this timed-out attempt's `secret`, remove
 *    it atomically under the reacquired discovery lock.
 */
async function acquireReconcileDiscoveryLock(
  dataDir: string,
  instanceId: string,
  timeoutMs = 2_000,
  pollMs = 25
): Promise<WriterLockHandle | null> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const attempt = await tryAcquireWriterLockDetailed(dataDir, {
      lockFileName: SERVER_INSTANCE_LOCK_FILE,
      instanceId,
      appName: "nodetool-server"
    });
    if (attempt.status === "locked") {
      return attempt.handle;
    }
    if (Date.now() >= deadline) {
      return null;
    }
    await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
  }
}

interface PendingDiscoveryCleanup {
  readonly dataDir: string;
  readonly secret: string;
  readonly attemptId?: string;
  readonly instanceId: string;
}

type ReconcileDiscoveryResult =
  | { readonly status: "done"; readonly releaseError?: Error }
  | { readonly status: "contended"; readonly releaseError?: Error }
  | { readonly status: "error"; readonly error: Error; readonly releaseError?: Error };

function isEnoentError(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function isEsrchError(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === "ESRCH";
}

async function reconcileTimedOutDiscovery(
  params: PendingDiscoveryCleanup,
  lockTimeoutMs = 2_000,
  releaseLockHandle?: (lock: WriterLockHandle) => Promise<void>
): Promise<ReconcileDiscoveryResult> {
  const { dataDir } = params;
  let reconcileLock: WriterLockHandle | null = null;
  let primaryResult: ReconcileDiscoveryResult = { status: "done" };
  try {
    reconcileLock = await acquireReconcileDiscoveryLock(
      dataDir,
      params.instanceId,
      lockTimeoutMs
    );
    if (!reconcileLock) {
      log.warn("Timed out reacquiring server.instance.lock for discovery reconciliation — keeping cleanup pending", {
        dataDir
      });
      primaryResult = { status: "contended" };
    } else {
      if (params.attemptId) {
        const prefix = discoveryAttemptTempPrefix(params.attemptId);
        let entries: string[];
        try {
          entries = await readdir(dataDir);
        } catch (err) {
          if (!isEnoentError(err)) {
            throw err;
          }
          entries = [];
        }
        for (const entry of entries) {
          if (entry.startsWith(prefix)) {
            try {
              await rm(join(dataDir, entry));
            } catch (err) {
              if (!isEnoentError(err)) {
                throw err;
              }
            }
          }
        }
      }

      await reconcileLock.removeDiscovery(params.secret);
      primaryResult = { status: "done" };
    }
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    log.warn("Could not reconcile timed-out server.instance.json operation — keeping cleanup pending", {
      dataDir,
      error: error.message
    });
    primaryResult = { status: "error", error };
  }

  if (reconcileLock) {
    try {
      if (releaseLockHandle) {
        await releaseLockHandle(reconcileLock);
      } else {
        await reconcileLock.release();
      }
    } catch (releaseErr) {
      if (!isEsrchError(releaseErr)) {
        const error =
          releaseErr instanceof Error ? releaseErr : new Error(String(releaseErr));
        log.warn("Failed to release reconciliation server.instance.lock handle — retaining handle for retry", {
          dataDir,
          error: error.message
        });
        return { ...primaryResult, releaseError: error };
      }
    }
  }
  return primaryResult;
}

export function createServerDiscoveryController(
  controllerOptions: ServerDiscoveryControllerOptions = {}
): ServerDiscoveryController {
  const reconcileLockTimeoutMs = controllerOptions.reconcileLockTimeoutMs ?? 2_000;
  const reconcileRetryIntervalMs = controllerOptions.reconcileRetryIntervalMs ?? 500;
  let currentInstance: ServerInstance | null = null;
  let currentSecret: string | null = null;
  let currentDataDir: string | null = null;
  let currentInstanceId: string | null = null;
  let discoveryLock: WriterLockHandle | null = null;
  // Retained publication/reconciliation lock handles whose release failed
  // (e.g. `EPERM`) so retries release them BEFORE reacquiring (`A1R7-2`).
  const retainedLocks = new Set<WriterLockHandle>();
  let publishedDiscovery = false;
  let discoveryLockLost = false;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();
  const pendingCleanups: PendingDiscoveryCleanup[] = [];
  let retryTimer: NodeJS.Timeout | null = null;

  const releaseLockOrRetain = async (lock: WriterLockHandle): Promise<void> => {
    retainedLocks.add(lock);
    try {
      await lock.release();
    } catch (err) {
      if (!isEsrchError(err)) {
        throw err;
      }
    }
    retainedLocks.delete(lock);
    if (discoveryLock === lock) {
      discoveryLock = null;
    }
  };

  const releaseAllRetainedLocks = async (): Promise<void> => {
    let firstError: Error | null = null;
    for (const lock of [...retainedLocks]) {
      try {
        await releaseLockOrRetain(lock);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (firstError === null) {
          firstError = error;
        }
      }
    }
    if (firstError !== null) {
      throw firstError;
    }
  };

  const clearRetryTimer = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const enqueuePendingCleanup = (entry: PendingDiscoveryCleanup): void => {
    const duplicate = pendingCleanups.some(
      (existing) =>
        existing.dataDir === entry.dataDir &&
        existing.secret === entry.secret &&
        existing.attemptId === entry.attemptId
    );
    if (!duplicate) {
      pendingCleanups.push(entry);
    }
  };

  const schedulePendingRetry = (): void => {
    if (retryTimer || (pendingCleanups.length === 0 && retainedLocks.size === 0)) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (pendingCleanups.length === 0 && retainedLocks.size === 0) return;
      const retryRun = async (): Promise<void> => {
        await drainPendingCleanups({ propagateError: false });
      };
      const next = queue.then(retryRun, retryRun);
      queue = next.catch(() => undefined);
    }, reconcileRetryIntervalMs);
    retryTimer.unref?.();
  };

  const drainPendingCleanups = async (options: {
    propagateError: boolean;
    scheduleRetry?: boolean;
  }): Promise<void> => {
    clearRetryTimer();
    // Always retry releasing any retained lock handles BEFORE reacquiring
    // `server.instance.lock`, so cleanup never contends with its own helper (`A1R7-2`).
    if (retainedLocks.size > 0) {
      try {
        await releaseAllRetainedLocks();
      } catch (releaseErr) {
        if (options.scheduleRetry !== false && !closed) {
          schedulePendingRetry();
        }
        if (options.propagateError) {
          throw releaseErr;
        }
        return;
      }
    }
    if (pendingCleanups.length === 0) return;
    const remaining: PendingDiscoveryCleanup[] = [];
    let firstError: Error | null = null;
    for (const entry of pendingCleanups.splice(0, pendingCleanups.length)) {
      if (retainedLocks.size > 0) {
        remaining.push(entry);
        continue;
      }
      const result = await reconcileTimedOutDiscovery(
        entry,
        reconcileLockTimeoutMs,
        releaseLockOrRetain
      );
      if (result.status !== "done") {
        remaining.push(entry);
        if (result.status === "error" && firstError === null) {
          firstError = result.error;
        }
      }
      if (result.releaseError && firstError === null) {
        firstError = result.releaseError;
      }
    }
    if (remaining.length > 0 || retainedLocks.size > 0) {
      pendingCleanups.push(...remaining);
      if (options.scheduleRetry !== false && !closed) {
        schedulePendingRetry();
      }
    }
    if (options.propagateError && firstError !== null) {
      throw firstError;
    }
  };

  const shouldAbort = (canPublish?: () => boolean): boolean =>
    closed || (canPublish !== undefined && !canPublish());

  return {
    get current() {
      return currentInstance;
    },
    get published() {
      return publishedDiscovery;
    },
    get pendingCleanupCount() {
      return pendingCleanups.length;
    },
    beginShutdown() {
      closed = true;
    },
    publish(
      options: StartServerInstanceOptions,
      canPublish?: () => boolean
    ): Promise<ServerInstance | null> {
      const run = async (): Promise<ServerInstance | null> => {
        if (retainedLocks.size > 0 || pendingCleanups.length > 0) {
          await drainPendingCleanups({ propagateError: false });
        }
        if (retainedLocks.size > 0) {
          log.warn(
            "Skipping server.instance.json publication — a previous discovery lock handle has not yet released"
          );
          return null;
        }
        if (shouldAbort(canPublish)) return null;
        if (
          publishedDiscovery ||
          (discoveryLock !== null && !discoveryLock.isLost && !discoveryLockLost)
        ) {
          throw new Error(
            "ServerDiscoveryController already owns a live publication. Call close() before publishing again."
          );
        }

        let acquiredLock: WriterLockHandle | null = null;
        let attemptLost = false;
        let propagatedReleaseError: unknown = null;
        const isLockAlive = (lock: WriterLockHandle | null): boolean =>
          lock !== null &&
          !lock.isLost &&
          (typeof lock.isAliveSync !== "function" || lock.isAliveSync());
        const isOwnershipValid = (): boolean =>
          !closed &&
          !attemptLost &&
          !discoveryLockLost &&
          isLockAlive(acquiredLock) &&
          (canPublish === undefined || canPublish());
        const releaseOrScheduleAndThrow = async (
          lock: WriterLockHandle,
          priorError?: unknown
        ): Promise<void> => {
          try {
            await releaseLockOrRetain(lock);
          } catch (releaseErr) {
            if (!closed) {
              schedulePendingRetry();
            }
            if (priorError !== undefined) {
              const priorMsg =
                priorError instanceof Error ? priorError.message : String(priorError);
              const relMsg =
                releaseErr instanceof Error ? releaseErr.message : String(releaseErr);
              propagatedReleaseError = new AggregateError(
                [priorError, releaseErr],
                `${priorMsg}; additionally failed to release server.instance.lock: ${relMsg}`
              );
            } else {
              propagatedReleaseError = releaseErr;
            }
            throw propagatedReleaseError;
          }
        };

        try {
          const location = await resolveServerInstanceLocation(options);
          if (!location || shouldAbort(canPublish)) return null;

          discoveryLockLost = false;
          const instanceId = options.instanceId ?? getInstanceId() ?? randomUUID();
          const handleDiscoveryLockLost = (reason: string): void => {
            attemptLost = true;
            if (acquiredLock === null || discoveryLock === acquiredLock) {
              discoveryLockLost = true;
              currentInstance = null;
              currentSecret = null;
              currentDataDir = null;
              currentInstanceId = null;
              publishedDiscovery = false;
              if (discoveryLock !== null) {
                retainedLocks.add(discoveryLock);
              }
            }
            log.warn(
              "Discovery server.instance.lock lost unexpectedly — relinquishing discovery ownership",
              { dataDir: location.dataDir, reason }
            );
          };

          const lockAttempt = await tryAcquireWriterLockDetailed(location.dataDir, {
            lockFileName: SERVER_INSTANCE_LOCK_FILE,
            instanceId,
            appName: "nodetool-server",
            onLost: handleDiscoveryLockLost
          });
          if (lockAttempt.status === "busy") {
            log.warn(
              "Skipping server.instance.json publication — another local server owns discovery",
              {
                dataDir: location.dataDir,
                holderPid: lockAttempt.holder?.pid,
                holderInstanceId: lockAttempt.holder?.instanceId
              }
            );
            return null;
          }

          acquiredLock = lockAttempt.handle;
          if (!isOwnershipValid()) {
            const lockToRelease = acquiredLock;
            acquiredLock = null;
            await releaseOrScheduleAndThrow(lockToRelease);
            return null;
          }

          discoveryLock = acquiredLock;
          const lockForInstance = acquiredLock;
          let preparedSecret = "";
          const prepared = await prepareServerInstance(
            location.dataDir,
            {
              baseUrl: options.baseUrl,
              port: options.port,
              dbPath: location.canonicalDbPath,
              instanceId
            },
            () => {
              if (
                !attemptLost &&
                !discoveryLockLost &&
                isLockAlive(lockForInstance) &&
                preparedSecret.length > 0
              ) {
                lockForInstance.removeDiscoveryNoWait(preparedSecret);
              }
            }
          );
          preparedSecret = prepared.secret;

          if (controllerOptions.beforeRename) {
            await controllerOptions.beforeRename();
          }
          if (!isOwnershipValid()) {
            const lockToRelease = acquiredLock;
            acquiredLock = null;
            await releaseOrScheduleAndThrow(lockToRelease);
            return null;
          }

          // Execute atomic temp-file write + rename INSIDE the OS lock-holding
          // helper process so a dead helper can never perform a late rename.
          const attemptId = randomBytes(16).toString("hex");
          try {
            await acquiredLock.publishDiscovery(prepared.payloadJson, { attemptId });
          } catch (publishErr) {
            if (isRpcTimeoutError(publishErr)) {
              // A1R4-8, A1R5-9, A1R7-2, A1R8-7: Enqueue pending cleanup, release the
              // timed-out helper FIRST (retaining its handle, scheduling retry, and
              // propagating combined error if release fails), and only reconcile after
              // confirmed release!
              enqueuePendingCleanup({
                dataDir: location.dataDir,
                secret: prepared.secret,
                attemptId,
                instanceId
              });
              const lockToRelease = acquiredLock;
              acquiredLock = null;
              await releaseOrScheduleAndThrow(lockToRelease, publishErr);
              await drainPendingCleanups({ propagateError: false });
              return null;
            }
            if (!isOwnershipValid()) {
              const lockToRelease = acquiredLock;
              acquiredLock = null;
              await releaseOrScheduleAndThrow(lockToRelease, publishErr);
              return null;
            }
            throw publishErr;
          }

          if (!isOwnershipValid()) {
            const stillOwnsLock =
              !attemptLost && !discoveryLockLost && isLockAlive(acquiredLock);
            let needsPendingCleanup = false;
            let nonTimeoutRemoveError: Error | null = null;
            if (stillOwnsLock) {
              try {
                await acquiredLock.removeDiscovery(prepared.secret);
              } catch (removeErr) {
                needsPendingCleanup = true;
                if (!isRpcTimeoutError(removeErr)) {
                  nonTimeoutRemoveError =
                    removeErr instanceof Error ? removeErr : new Error(String(removeErr));
                }
              }
            }
            if (needsPendingCleanup) {
              enqueuePendingCleanup({
                dataDir: location.dataDir,
                secret: prepared.secret,
                attemptId,
                instanceId
              });
            }
            const lockToRelease = acquiredLock;
            acquiredLock = null;
            await releaseOrScheduleAndThrow(
              lockToRelease,
              nonTimeoutRemoveError ?? undefined
            );
            if (needsPendingCleanup) {
              await drainPendingCleanups({ propagateError: false });
            }
            if (nonTimeoutRemoveError !== null && pendingCleanups.length > 0) {
              throw nonTimeoutRemoveError;
            }
            return null;
          }

          currentInstance = prepared.instance;
          currentSecret = prepared.secret;
          currentDataDir = location.dataDir;
          currentInstanceId = instanceId;
          publishedDiscovery = true;
          return prepared.instance;
        } catch (error) {
          if (propagatedReleaseError !== null && error === propagatedReleaseError) {
            throw error;
          }
          if (acquiredLock) {
            const lockToRelease = acquiredLock;
            acquiredLock = null;
            // A1R8-7: Propagate release errors (preserving the original error)
            // and schedule a retry timer whenever a failed publish retains an
            // unreleased discovery lock handle.
            await releaseOrScheduleAndThrow(lockToRelease, error);
          }
          if (error instanceof ReservedDbPathError) {
            throw error;
          }
          log.warn("Could not write the server instance file", {
            error: error instanceof Error ? error.message : String(error)
          });
          return null;
        }
      };

      const next = queue.then(run, run);
      queue = next.then(() => undefined, () => undefined);
      return next;
    },
    removeSync() {
      closed = true;
      const lock = discoveryLock;
      const secret = currentSecret;
      const canRemove =
        publishedDiscovery &&
        !discoveryLockLost &&
        secret !== null &&
        lock !== null &&
        !lock.isLost &&
        (typeof lock.isAliveSync !== "function" || lock.isAliveSync());
      currentInstance = null;
      currentSecret = null;
      currentDataDir = null;
      currentInstanceId = null;
      publishedDiscovery = false;
      if (canRemove && lock && secret !== null) {
        lock.removeDiscoveryNoWait(secret);
      }
    },
    flushPendingCleanups(): Promise<void> {
      const run = async (): Promise<void> => {
        await drainPendingCleanups({ propagateError: true });
      };
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    },
    close(): Promise<void> {
      closed = true;
      const run = async (): Promise<void> => {
        clearRetryTimer();
        const lock = discoveryLock;
        const secret = currentSecret;
        const dataDir = currentDataDir;
        const instanceId = currentInstanceId ?? randomUUID();
        const canRemove =
          publishedDiscovery &&
          !discoveryLockLost &&
          secret !== null &&
          lock !== null &&
          !lock.isLost &&
          (typeof lock.isAliveSync !== "function" || lock.isAliveSync());
        currentInstance = null;
        currentSecret = null;
        currentDataDir = null;
        currentInstanceId = null;
        publishedDiscovery = false;
        let removeTimedOut = false;
        let removeError: Error | null = null;
        if (canRemove && lock && secret !== null) {
          try {
            await lock.removeDiscovery(secret);
          } catch (removeErr) {
            if (isRpcTimeoutError(removeErr)) {
              removeTimedOut = true;
            } else {
              removeError =
                removeErr instanceof Error ? removeErr : new Error(String(removeErr));
            }
          }
        }
        if ((removeTimedOut || removeError !== null) && dataDir !== null && secret !== null) {
          enqueuePendingCleanup({
            dataDir,
            secret,
            instanceId
          });
        }
        // Retain `discoveryLock` in controller state until release succeeds or
        // reports `ESRCH`, and propagate release errors instead of forgetting
        // the handle (`A1R7-2`).
        if (lock) {
          retainedLocks.add(lock);
        }
        let releaseError: Error | null = null;
        if (retainedLocks.size > 0) {
          try {
            await releaseAllRetainedLocks();
          } catch (err) {
            releaseError = err instanceof Error ? err : new Error(String(err));
          }
        }
        if (releaseError !== null) {
          throw releaseError;
        }
        if (removeError !== null) {
          // Propagate non-ENOENT removal errors cleanly to the caller/teardown
          // coordinator while keeping the entry pending for retry without
          // spawning an unreferenced retry timer during close (`A1R5-9`, `A1R6-10`).
          throw removeError;
        }
        await drainPendingCleanups({ propagateError: true, scheduleRetry: false });
        if (retainedLocks.size > 0) {
          throw new Error(
            `Discovery lock release remained pending after close (${retainedLocks.size} retained)`
          );
        }
        if (pendingCleanups.length > 0) {
          throw new Error(
            `Discovery cleanup remained pending after close (${pendingCleanups.length} contended)`
          );
        }
      };
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    }
  };
}
