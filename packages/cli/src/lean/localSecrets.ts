import { randomBytes } from "node:crypto";
import { existsSync, renameSync, rmSync } from "node:fs";
import { open, readFile, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { getDefaultDbPath } from "@nodetool-ai/config";
import {
  WriterLockBusyError,
  classifySqliteTarget,
  resolveCanonicalDbLocation,
  tryAcquireWriterLockDetailed,
  type CanonicalDbLocation,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";
import { createSqliteRepository } from "@nodetool-ai/database-sqlite";

type Repository = ReturnType<typeof createSqliteRepository>;

/**
 * The local secret store is the application database that every run reads
 * (`nodetool node run`, `nodetool chat`, the desktop app): DB_PATH, DATABASE_URL,
 * or `nodetool.sqlite3` in the NodeTool data directory.
 */
export function localSecretStorePath(env: NodeJS.ProcessEnv): string {
  const target = classifySqliteTarget(getDefaultDbPath(env));
  return target.transient ? target.sqlitePath : target.rawDiskPath;
}

/**
 * Databases that releases before this store was shared kept local secrets in:
 * `nodetool.db` in NODETOOL_DATA_DIR, which defaulted to `./nodetool-data`
 * relative to the working directory. Without NODETOOL_DATA_DIR the home
 * directory's `nodetool-data` is checked too, because most commands ran there.
 */
export function legacySecretStorePaths(env: NodeJS.ProcessEnv): string[] {
  const directories = [resolve(env.NODETOOL_DATA_DIR ?? "./nodetool-data")];
  if (!env.NODETOOL_DATA_DIR) { directories.push(join(env.HOME || env.USERPROFILE || homedir(), "nodetool-data")); }
  const target = localSecretStorePath(env);
  return [...new Set(directories.map(directory => join(directory, "nodetool.db")))].filter(path => path !== target);
}

const markerSchema = z.object({ migrated_users: z.array(z.string()) });

function markerPath(legacyPath: string): string {
  return `${legacyPath}.secrets-migrated.json`;
}

async function migratedUsers(legacyPath: string): Promise<string[]> {
  try {
    const marker = markerSchema.safeParse(JSON.parse(await readFile(markerPath(legacyPath), "utf8")));
    return marker.success ? marker.data.migrated_users : [];
  } catch {
    // No marker yet: this legacy database has not been migrated.
    return [];
  }
}

const SECRET_STORE_LOCK_LOST_BRAND = Symbol.for(
  "@nodetool-ai/cli/SecretStoreLockLostError"
);

export class SecretStoreLockLostError extends Error {
  readonly [SECRET_STORE_LOCK_LOST_BRAND] = true;

  constructor(message: string) {
    super(message);
    this.name = "SecretStoreLockLostError";
  }

  static [Symbol.hasInstance](instance: unknown): boolean {
    return (
      typeof instance === "object" &&
      instance !== null &&
      SECRET_STORE_LOCK_LOST_BRAND in instance
    );
  }
}

function isLockLostError(err: unknown): boolean {
  return err instanceof SecretStoreLockLostError;
}

interface MarkerCommitGuard {
  readonly signal?: AbortSignal;
  readonly assertHealthy?: (stage: string) => void;
  readonly assertHealthyAsync?: (stage: string) => Promise<void>;
  readonly beforeCommit?: () => Promise<void> | void;
}

function assertMarkerCommitSync(
  stage: string,
  guard?: MarkerCommitGuard
): void {
  if (guard?.signal?.aborted) {
    const reason = guard.signal.reason;
    if (reason instanceof SecretStoreLockLostError) {
      throw reason;
    }
    throw new SecretStoreLockLostError(
      reason instanceof Error
        ? reason.message
        : `Writer lock lost ${stage}`
    );
  }
  guard?.assertHealthy?.(stage);
}

async function assertMarkerCommitAsync(
  stage: string,
  guard?: MarkerCommitGuard
): Promise<void> {
  assertMarkerCommitSync(stage, guard);
  if (guard?.assertHealthyAsync) {
    await guard.assertHealthyAsync(stage);
  }
  assertMarkerCommitSync(stage, guard);
}

async function writeMarkerAtomically(
  destinationPath: string,
  users: readonly string[],
  guard?: MarkerCommitGuard
): Promise<void> {
  await assertMarkerCommitAsync("before writing migration marker", guard);
  const payload = `${JSON.stringify({ migrated_users: [...users] }, null, 2)}\n`;
  const tempPath = `${destinationPath}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  let created = false;
  const cleanupTempSync = (): void => {
    if (!created) return;
    created = false;
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // ignore best-effort temp cleanup errors
    }
  };
  const onAbort = (): void => {
    cleanupTempSync();
  };
  guard?.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const handle = await open(tempPath, "wx", 0o600);
    created = true;
    try {
      assertMarkerCommitSync("while writing migration marker", guard);
      await handle.writeFile(payload, "utf8");
      assertMarkerCommitSync("while syncing migration marker", guard);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (guard?.beforeCommit) {
      await guard.beforeCommit();
    }
    await assertMarkerCommitAsync("before committing migration marker", guard);
    // Final synchronous ownership check IMMEDIATELY before atomic renameSync
    // with zero awaits in between so lock loss aborts pending marker commits
    // cleanly (`A1R5-8`).
    assertMarkerCommitSync("before committing migration marker", guard);
    renameSync(tempPath, destinationPath);
    created = false;
  } finally {
    guard?.signal?.removeEventListener("abort", onAbort);
    if (created) {
      created = false;
      await rm(tempPath, { force: true }).catch(() => undefined);
    }
  }
}

export interface SecretMigration {
  readonly from: string;
  readonly copied: readonly string[];
}

export interface MigrateLegacySecretsOptions {
  /**
   * Whether to write the durable `<legacyPath>.secrets-migrated.json` marker.
   * Must be `false` when migrating into a transient (`:memory:`) destination
   * so a subsequent persistent run still migrates the legacy store.
   */
  readonly persistMarker?: boolean;
  /**
   * Additional user IDs discovered from an alias-side `.secrets-migrated.json`
   * marker beside a legacy symlink path so they are honored and merged into
   * the canonical marker (`A1R3-10`).
   */
  readonly extraMigratedUsers?: readonly string[];
  /** Abort signal fired synchronously when writer.lock ownership is lost (`A1R5-8`). */
  readonly signal?: AbortSignal;
  /** Invoked at key checkpoints to abort if writer.lock ownership was lost. */
  readonly assertHealthy?: (stage: string) => void;
  /** Async liveness check (e.g. helper PING) invoked before/after I/O steps. */
  readonly assertHealthyAsync?: (stage: string) => Promise<void>;
  /** Optional hook invoked immediately before atomic marker rename (for deterministic testing). */
  readonly beforeMarkerCommit?: () => Promise<void> | void;
  /** Tracks the currently open legacy repository so lock loss can close it immediately. */
  readonly onOpenLegacy?: (repository: Repository | null) => void;
}

/**
 * Copy one user's secrets from a legacy database into the shared store, once.
 * Encrypted values are copied as they are: both stores encrypt with
 * SECRETS_MASTER_KEY and the user id, so no master key is needed here. A key
 * the shared store already holds keeps its current value. A marker next to the
 * legacy database records the user, so a secret deleted later is not copied back.
 * The legacy database is left in place.
 */
export async function migrateLegacySecrets(
  target: Repository,
  legacyPath: string,
  userId: string,
  options: MigrateLegacySecretsOptions = {}
): Promise<SecretMigration | null> {
  const markerGuard: MarkerCommitGuard = {
    signal: options.signal,
    assertHealthy: options.assertHealthy,
    assertHealthyAsync: options.assertHealthyAsync,
    beforeCommit: options.beforeMarkerCommit
  };
  const checkHealthy = async (stage: string): Promise<void> => {
    await assertMarkerCommitAsync(stage, markerGuard);
  };
  if (!existsSync(legacyPath)) { return null; }
  const canonicalDone = await migratedUsers(legacyPath);
  const done = [...new Set([...canonicalDone, ...(options.extraMigratedUsers ?? [])])];
  if (done.includes(userId)) {
    if (options.persistMarker !== false && done.length > canonicalDone.length) {
      await checkHealthy("before writing merged migration marker");
      try {
        await writeMarkerAtomically(markerPath(legacyPath), done, markerGuard);
      } catch (err) {
        if (isLockLostError(err) || options.signal?.aborted) {
          throw err;
        }
        // Read-only legacy directory: ignore best-effort marker merge.
      }
    }
    return null;
  }
  await checkHealthy("before opening legacy secret store");
  assertMarkerCommitSync("before opening legacy secret store", markerGuard);
  const legacy = createSqliteRepository(legacyPath, {
    beforeDriverOp: () =>
      assertMarkerCommitSync("before legacy secret store operation", markerGuard)
  });
  options.onOpenLegacy?.(legacy);
  const copied: string[] = [];
  try {
    await checkHealthy("while opening legacy secret store");
    const present = new Set((await target.list("secrets", userId)).map(row => String(row.key)));
    await checkHealthy("while reading target secret store");
    for (const row of await legacy.list("secrets", userId)) {
      await checkHealthy("while migrating legacy secrets");
      const key = String(row.key);
      if (present.has(key)) { continue; }
      await target.put("secrets", userId, { key, description: row.description ?? "", encrypted_value: row.encrypted_value });
      present.add(key);
      copied.push(key);
    }
  } finally {
    options.onOpenLegacy?.(null);
    try { legacy.close(); } catch { /* ignore if already closed on lock loss */ }
  }
  if (options.persistMarker !== false) {
    await checkHealthy("before writing migration marker");
    try {
      await writeMarkerAtomically(markerPath(legacyPath), [...done, userId], markerGuard);
    } catch (err) {
      if (isLockLostError(err) || options.signal?.aborted) {
        throw err;
      }
      // A read-only legacy directory: the next run copies nothing new, because
      // every legacy key is now present in the shared store.
    }
  }
  return { from: legacyPath, copied };
}

export interface LocalSecretStoreOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly userId: string;
  /** Called once for each legacy database that contributed secrets. */
  readonly onMigrated?: (migration: SecretMigration, target: string) => void;
  /** Optional hook invoked immediately before atomic marker rename (for deterministic testing). */
  readonly beforeMarkerCommit?: () => Promise<void> | void;
}

function createLockGuardedRepository(
  repository: Repository,
  assertHealthy: (stage: string) => Promise<void>,
  assertHealthySync: (stage: string) => void
): Repository {
  return {
    async list(kind, userId) {
      await assertHealthy("before listing secrets");
      assertHealthySync("before listing secrets");
      const result = await repository.list(kind, userId);
      await assertHealthy("while listing secrets");
      return result;
    },
    async get(kind, userId, id) {
      await assertHealthy("before reading secret");
      assertHealthySync("before reading secret");
      const result = await repository.get(kind, userId, id);
      await assertHealthy("while reading secret");
      return result;
    },
    async put(kind, userId, document) {
      await assertHealthy("before writing secret");
      assertHealthySync("before writing secret");
      const result = await repository.put(kind, userId, document);
      await assertHealthy("while writing secret");
      return result;
    },
    async delete(kind, userId, id) {
      await assertHealthy("before deleting secret");
      assertHealthySync("before deleting secret");
      const result = await repository.delete(kind, userId, id);
      await assertHealthy("while deleting secret");
      return result;
    },
    close() {
      repository.close();
    }
  };
}

/**
 * Open the shared store for one operation, after migrating legacy secrets.
 * `create: false` answers null instead of creating a store that holds nothing.
 */
export async function withLocalSecretStore<T>(options: LocalSecretStoreOptions & { create: true }, operate: (repository: Repository) => Promise<T>): Promise<T>;
export async function withLocalSecretStore<T>(options: LocalSecretStoreOptions & { create: false }, operate: (repository: Repository) => Promise<T>): Promise<T | null>;
export async function withLocalSecretStore<T>(options: LocalSecretStoreOptions & { create: boolean }, operate: (repository: Repository) => Promise<T>): Promise<T | null> {
  const rawTarget = getDefaultDbPath(options.env);
  const targetSpec = classifySqliteTarget(rawTarget);
  const target = targetSpec.transient ? targetSpec.sqlitePath : targetSpec.rawDiskPath;
  const legacy = legacySecretStorePaths(options.env).filter(path => existsSync(path));
  if (!options.create && !targetSpec.transient && !existsSync(target) && legacy.length === 0) { return null; }

  let targetLocation: CanonicalDbLocation | null = null;
  let effectiveTarget = target;
  if (!targetSpec.transient) {
    targetLocation = await resolveCanonicalDbLocation(targetSpec.rawDiskPath);
    effectiveTarget = targetLocation.dbPath;
  }

  const pendingLegacy: Array<{
    readonly rawPath: string;
    readonly canonicalDbPath: string;
    readonly canonicalDir: string;
    readonly aliasMarkerPath: string | null;
    readonly aliasDir: string | null;
  }> = [];
  const markersToSync: Array<{
    readonly rawPath: string;
    readonly canonicalDbPath: string;
    readonly canonicalDir: string;
    readonly aliasMarkerPath: string | null;
    readonly aliasDir: string | null;
  }> = [];
  for (const legacyPath of legacy) {
    const legacyLocation = await resolveCanonicalDbLocation(legacyPath);
    if (targetLocation && legacyLocation.dbPath === targetLocation.dbPath) { continue; }
    const hasAliasPath = legacyPath !== legacyLocation.dbPath;
    const aliasMarker = hasAliasPath ? markerPath(legacyPath) : null;
    const aliasMarkerExists = aliasMarker !== null && existsSync(aliasMarker);
    const aliasDir = hasAliasPath
      ? await realpath(dirname(legacyPath)).catch(() => dirname(legacyPath))
      : null;

    const canonicalDone = await migratedUsers(legacyLocation.dbPath);
    const aliasDone = aliasMarkerExists ? await migratedUsers(legacyPath) : [];
    const mergedDone = [...new Set([...canonicalDone, ...aliasDone])];
    if (mergedDone.includes(options.userId)) {
      const canonicalNeedsSync = mergedDone.length > canonicalDone.length;
      const aliasNeedsSync = aliasMarkerExists && mergedDone.length > aliasDone.length;
      if (!targetSpec.transient && (canonicalNeedsSync || aliasNeedsSync)) {
        markersToSync.push({
          rawPath: legacyPath,
          canonicalDbPath: legacyLocation.dbPath,
          canonicalDir: legacyLocation.dbDir,
          aliasMarkerPath: aliasMarkerExists ? aliasMarker : null,
          aliasDir: aliasMarkerExists ? aliasDir : null
        });
      }
      continue;
    }
    pendingLegacy.push({
      rawPath: legacyPath,
      canonicalDbPath: legacyLocation.dbPath,
      canonicalDir: legacyLocation.dbDir,
      aliasMarkerPath: aliasMarkerExists ? aliasMarker : null,
      aliasDir: aliasMarkerExists ? aliasDir : null
    });
  }

  // Include EVERY marker destination directory (canonical + alias-side) in the
  // sorted multi-directory lock set so concurrent marker syncs serialize
  // cleanly without deadlocks or lost writes (`A1R4-9`).
  const lockDirs = new Set<string>();
  if (targetLocation) { lockDirs.add(targetLocation.dbDir); }
  for (const item of pendingLegacy) {
    lockDirs.add(item.canonicalDir);
    if (item.aliasDir) { lockDirs.add(item.aliasDir); }
  }
  for (const marker of markersToSync) {
    lockDirs.add(marker.canonicalDir);
    if (marker.aliasDir) { lockDirs.add(marker.aliasDir); }
  }
  // Deterministic sorted order prevents cross-directory lock deadlocks.
  const sortedLockDirs = [...lockDirs].sort();

  const acquiredLocks: WriterLockHandle[] = [];
  const lockLossController = new AbortController();
  let lockLostReason: string | null = null;
  let repository: Repository | null = null;
  let repositoryClosed = false;
  let activeLegacyRepo: Repository | null = null;
  let rejectOnLockLoss: ((err: Error) => void) | null = null;
  const lockLostPromise = new Promise<never>((_resolve, reject) => {
    rejectOnLockLoss = reject;
  });
  lockLostPromise.catch(() => undefined);

  const closeOpenRepositoriesImmediately = (): void => {
    if (activeLegacyRepo) {
      const legacyRepo = activeLegacyRepo;
      activeLegacyRepo = null;
      try { legacyRepo.close(); } catch { /* ignore */ }
    }
    if (repository && !repositoryClosed) {
      repositoryClosed = true;
      try { repository.close(); } catch { /* ignore */ }
    }
  };

  const makeLockLostError = (stage: string): SecretStoreLockLostError =>
    new SecretStoreLockLostError(
      lockLostReason
        ? `Writer lock lost ${stage}: ${lockLostReason}`
        : `Writer lock lost ${stage}`
    );

  const assertLockHealthy = (stage: string): void => {
    const anyLost = acquiredLocks.some(
      lock => lock.isLost || (typeof lock.isAliveSync === "function" && !lock.isAliveSync())
    );
    if (lockLostReason !== null || lockLossController.signal.aborted || anyLost) {
      if (!lockLossController.signal.aborted) {
        lockLossController.abort(makeLockLostError(stage));
      }
      closeOpenRepositoriesImmediately();
      throw makeLockLostError(stage);
    }
  };

  const assertLockHealthyAsync = async (stage: string): Promise<void> => {
    assertLockHealthy(stage);
    for (const lock of acquiredLocks) {
      if (typeof lock.verifyAlive === "function") {
        const alive = await lock.verifyAlive();
        if (!alive) {
          if (lockLostReason === null) {
            lockLostReason = `${lock.lockPath} helper is no longer alive`;
          }
          if (!lockLossController.signal.aborted) {
            lockLossController.abort(makeLockLostError(stage));
          }
          closeOpenRepositoriesImmediately();
          throw makeLockLostError(stage);
        }
      }
    }
    assertLockHealthy(stage);
  };

  const onLockLost = (reason: string): void => {
    if (lockLostReason !== null) { return; }
    lockLostReason = reason;
    const err = makeLockLostError("during secret store operation");
    if (!lockLossController.signal.aborted) {
      lockLossController.abort(err);
    }
    closeOpenRepositoriesImmediately();
    rejectOnLockLoss?.(err);
  };

  const markerGuard: MarkerCommitGuard = {
    signal: lockLossController.signal,
    assertHealthy: assertLockHealthy,
    assertHealthyAsync: assertLockHealthyAsync,
    beforeCommit: options.beforeMarkerCommit
  };

  const awaitWithLockGuard = async <R>(stage: string, work: () => Promise<R>): Promise<R> => {
    await assertLockHealthyAsync(`before ${stage}`);
    const result = await Promise.race([work(), lockLostPromise]);
    await assertLockHealthyAsync(`during ${stage}`);
    return result;
  };

  try {
    for (const dir of sortedLockDirs) {
      assertLockHealthy("while acquiring writer locks");
      const lockAttempt = await tryAcquireWriterLockDetailed(dir, {
        instanceId: `cli-secrets:${process.pid}`,
        appName: "nodetool-cli",
        onLost: onLockLost
      });
      if (lockAttempt.status === "busy") {
        throw new WriterLockBusyError(lockAttempt.lockPath, lockAttempt.holder);
      }
      acquiredLocks.push(lockAttempt.handle);
    }

    await assertLockHealthyAsync("before opening database");
    assertLockHealthy("before opening database");
    repository = createSqliteRepository(effectiveTarget, {
      beforeDriverOp: () => assertLockHealthy("before SQLite operation")
    });
    await assertLockHealthyAsync("while opening database");

    const guardedRepository = createLockGuardedRepository(
      repository,
      assertLockHealthyAsync,
      assertLockHealthy
    );
    for (const marker of markersToSync) {
      await assertLockHealthyAsync("before merging alias migration marker");
      // Re-read BOTH markers UNDER the multi-directory lock, merge all
      // `migrated_users`, and write each marker via unique temp + atomic rename (A1R4-9, A1R5-8).
      const latestCanonical = await migratedUsers(marker.canonicalDbPath);
      const latestAlias =
        marker.aliasMarkerPath !== null && existsSync(marker.aliasMarkerPath)
          ? await migratedUsers(marker.rawPath)
          : [];
      const combined = [...new Set([...latestCanonical, ...latestAlias])];
      try {
        await writeMarkerAtomically(markerPath(marker.canonicalDbPath), combined, markerGuard);
      } catch (err) {
        if (isLockLostError(err) || lockLossController.signal.aborted || lockLostReason !== null) {
          throw err;
        }
        // Read-only canonical legacy directory: ignore best-effort marker merge.
      }
      if (
        marker.aliasMarkerPath !== null &&
        marker.aliasMarkerPath !== markerPath(marker.canonicalDbPath) &&
        existsSync(marker.aliasMarkerPath)
      ) {
        try {
          await writeMarkerAtomically(marker.aliasMarkerPath, combined, markerGuard);
        } catch (err) {
          if (isLockLostError(err) || lockLossController.signal.aborted || lockLostReason !== null) {
            throw err;
          }
          // Read-only alias directory: ignore best-effort marker merge.
        }
      }
    }
    for (const item of pendingLegacy) {
      // Re-read alias marker UNDER the multi-directory lock before migrating (A1R4-9).
      const latestAliasUnderLock =
        item.aliasMarkerPath !== null && existsSync(item.aliasMarkerPath)
          ? await migratedUsers(item.rawPath)
          : [];
      const migration = await awaitWithLockGuard(
        "migrating legacy secrets",
        () =>
          migrateLegacySecrets(guardedRepository, item.canonicalDbPath, options.userId, {
            persistMarker: !targetSpec.transient,
            extraMigratedUsers: latestAliasUnderLock,
            signal: lockLossController.signal,
            assertHealthy: assertLockHealthy,
            assertHealthyAsync: assertLockHealthyAsync,
            beforeMarkerCommit: options.beforeMarkerCommit,
            onOpenLegacy: (repo) => { activeLegacyRepo = repo; }
          })
      );
      if (
        !targetSpec.transient &&
        item.aliasMarkerPath !== null &&
        item.aliasMarkerPath !== markerPath(item.canonicalDbPath) &&
        existsSync(item.aliasMarkerPath)
      ) {
        await assertLockHealthyAsync("before updating alias migration marker");
        const latestCanonical = await migratedUsers(item.canonicalDbPath);
        const latestAlias = await migratedUsers(item.rawPath);
        const combined = [...new Set([...latestCanonical, ...latestAlias])];
        try {
          await writeMarkerAtomically(item.aliasMarkerPath, combined, markerGuard);
        } catch (err) {
          if (isLockLostError(err) || lockLossController.signal.aborted || lockLostReason !== null) {
            throw err;
          }
          // Read-only alias directory: ignore best-effort marker sync.
        }
      }
      if (migration && migration.copied.length > 0) {
        options.onMigrated?.({ from: item.rawPath, copied: migration.copied }, target);
      }
    }

    const result = await awaitWithLockGuard("secret store operation", () =>
      operate(guardedRepository)
    );
    await assertLockHealthyAsync("after secret store operation");
    return result;
  } finally {
    closeOpenRepositoriesImmediately();
    for (let i = acquiredLocks.length - 1; i >= 0; i--) {
      await acquiredLocks[i]!.release().catch(() => undefined);
    }
  }
}
