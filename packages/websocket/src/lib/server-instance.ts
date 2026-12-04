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
import {
  createLogger,
  getDefaultDbPath,
  getNodetoolDataDir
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
import { externalAssetsAvailable } from "./external-assets.js";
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
 * Resolve the canonical folder where `server.instance.json` and its ownership
 * lock live, or `null` when discovery publication is disabled (auth enforced
 * or non-file storage).
 */
export async function resolveServerInstanceLocation(
  options: StartServerInstanceOptions
): Promise<ServerInstanceLocation | null> {
  if (options.enforceAuth || !externalAssetsAvailable()) return null;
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
   * Unlink `server.instance.json` (only if published by us) and release
   * `server.instance.lock`. Serialized with `publish()`.
   */
  close(): Promise<void>;
}

export interface ServerDiscoveryControllerOptions {
  /** Optional hook invoked immediately before atomic rename (for deterministic testing). */
  readonly beforeRename?: () => Promise<void> | void;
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

async function reconcileTimedOutDiscovery(
  dataDir: string,
  params: {
    readonly secret: string;
    readonly attemptId?: string;
    readonly instanceId: string;
  }
): Promise<void> {
  let reconcileLock: WriterLockHandle | null = null;
  try {
    reconcileLock = await acquireReconcileDiscoveryLock(dataDir, params.instanceId);
    if (!reconcileLock) {
      log.warn("Timed out reacquiring server.instance.lock for discovery reconciliation", {
        dataDir
      });
      return;
    }

    if (params.attemptId) {
      const prefix = discoveryAttemptTempPrefix(params.attemptId);
      const entries = await readdir(dataDir).catch(() => [] as string[]);
      for (const entry of entries) {
        if (entry.startsWith(prefix)) {
          await rm(join(dataDir, entry), { force: true }).catch(() => undefined);
        }
      }
    }

    await reconcileLock.removeDiscovery(params.secret).catch(() => undefined);
  } catch (err) {
    log.warn("Could not reconcile timed-out server.instance.json operation", {
      dataDir,
      error: err instanceof Error ? err.message : String(err)
    });
  } finally {
    if (reconcileLock) {
      await reconcileLock.release().catch(() => undefined);
    }
  }
}

export function createServerDiscoveryController(
  controllerOptions: ServerDiscoveryControllerOptions = {}
): ServerDiscoveryController {
  let currentInstance: ServerInstance | null = null;
  let currentSecret: string | null = null;
  let currentDataDir: string | null = null;
  let currentInstanceId: string | null = null;
  let discoveryLock: WriterLockHandle | null = null;
  let publishedDiscovery = false;
  let discoveryLockLost = false;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();

  const shouldAbort = (canPublish?: () => boolean): boolean =>
    closed || (canPublish !== undefined && !canPublish());

  return {
    get current() {
      return currentInstance;
    },
    get published() {
      return publishedDiscovery;
    },
    beginShutdown() {
      closed = true;
    },
    publish(
      options: StartServerInstanceOptions,
      canPublish?: () => boolean
    ): Promise<ServerInstance | null> {
      const run = async (): Promise<ServerInstance | null> => {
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
              if (discoveryLock === acquiredLock) {
                discoveryLock = null;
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
            await acquiredLock.release().catch(() => undefined);
            acquiredLock = null;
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
            if (discoveryLock === acquiredLock) discoveryLock = null;
            await acquiredLock.release().catch(() => undefined);
            acquiredLock = null;
            return null;
          }

          // Execute atomic temp-file write + rename INSIDE the OS lock-holding
          // helper process so a dead helper can never perform a late rename.
          const attemptId = randomBytes(16).toString("hex");
          try {
            await acquiredLock.publishDiscovery(prepared.payloadJson, { attemptId });
          } catch (publishErr) {
            if (isRpcTimeoutError(publishErr)) {
              // A1R4-8: Await helper exit/retire FIRST so the timed-out helper
              // cannot rename later, then reconcile both orphan temp file and
              // target discovery file under a reacquired discovery lock.
              if (discoveryLock === acquiredLock) discoveryLock = null;
              await acquiredLock.release().catch(() => undefined);
              acquiredLock = null;
              await reconcileTimedOutDiscovery(location.dataDir, {
                secret: prepared.secret,
                attemptId,
                instanceId
              });
              return null;
            }
            if (!isOwnershipValid()) {
              if (discoveryLock === acquiredLock) discoveryLock = null;
              await acquiredLock.release().catch(() => undefined);
              acquiredLock = null;
              return null;
            }
            throw publishErr;
          }

          if (!isOwnershipValid()) {
            const stillOwnsLock =
              !attemptLost && !discoveryLockLost && isLockAlive(acquiredLock);
            let removeTimedOut = false;
            if (stillOwnsLock) {
              try {
                await acquiredLock.removeDiscovery(prepared.secret);
              } catch (removeErr) {
                removeTimedOut = isRpcTimeoutError(removeErr);
              }
            }
            if (discoveryLock === acquiredLock) discoveryLock = null;
            await acquiredLock.release().catch(() => undefined);
            acquiredLock = null;
            if (removeTimedOut) {
              await reconcileTimedOutDiscovery(location.dataDir, {
                secret: prepared.secret,
                attemptId,
                instanceId
              });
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
          if (acquiredLock) {
            if (discoveryLock === acquiredLock) discoveryLock = null;
            await acquiredLock.release().catch(() => undefined);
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
    close(): Promise<void> {
      closed = true;
      const run = async (): Promise<void> => {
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
        discoveryLock = null;
        let removeTimedOut = false;
        if (canRemove && lock && secret !== null) {
          try {
            await lock.removeDiscovery(secret);
          } catch (removeErr) {
            removeTimedOut = isRpcTimeoutError(removeErr);
          }
        }
        if (lock) {
          await lock.release().catch(() => undefined);
        }
        if (removeTimedOut && dataDir !== null && secret !== null) {
          await reconcileTimedOutDiscovery(dataDir, {
            secret,
            instanceId
          });
        }
      };
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    }
  };
}
