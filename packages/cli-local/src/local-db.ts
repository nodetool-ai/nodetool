/**
 * Local single-user DB bootstrap for CLI commands that run in-process rather
 * than against a running server. Mirrors the `setupDb` in nodetool.ts (secrets
 * commands) without pulling in the heavy deploy stack.
 */

import { join } from "node:path";
import { closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";
import { initMasterKey, isKeychainBackendMissing } from "@nodetool-ai/security";
import { getDefaultDbPath } from "@nodetool-ai/config";
import {
  WRITER_LOCK_FILE,
  WriterLockBusyError,
  acquireWriterLock,
  probeLiveServerInstance,
  resolveCanonicalDbLocation,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";

/** Local single-user id used across the TS stack. */
export const LOCAL_USER_ID = "1";

export interface SetupLocalDbOptions {
  /** Whether to also unlock the local secret store (default `true`). */
  unlockSecrets?: boolean;
  /** Skip probing `server.instance.json` when the caller has already done so. */
  skipServerProbe?: boolean;
}

let dbOpenReady: Promise<void> | null = null;
let ready: Promise<void> | null = null;
let heldWriterLock: WriterLockHandle | null = null;
let exitHookRegistered = false;

function writerLockTimeoutMs(): number {
  const raw = Number.parseInt(
    process.env["NODETOOL_WRITER_LOCK_TIMEOUT_MS"] ?? "",
    10
  );
  return Number.isFinite(raw) && raw >= 0 ? raw : 15_000;
}

function registerExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("beforeExit", () => {
    void closeLocalDb();
  });
}

function handleUnexpectedLocalWriterLockLoss(reason: string): void {
  heldWriterLock = null;
  dbOpenReady = null;
  ready = null;
  process.stderr.write(
    `SQLite writer.lock lost unexpectedly (${reason}) — closing database.\n`
  );
  void closeDb()
    .catch(() => undefined)
    .finally(() => {
      if (!process.env["VITEST"]) {
        process.exit(1);
      }
    });
}

function openLocalSqliteDb(skipServerProbe = false): Promise<void> {
  dbOpenReady ??= (async () => {
    const rawDbPath = getDefaultDbPath();
    const isSpecialSqlite =
      rawDbPath === ":memory:" || rawDbPath.startsWith("file:");

    let acquiredLock: WriterLockHandle | null = null;
    let effectiveDbPath = rawDbPath;

    if (!isSpecialSqlite) {
      const location = await resolveCanonicalDbLocation(rawDbPath);
      effectiveDbPath = location.dbPath;
      if (!skipServerProbe) {
        const owningServer = await probeLiveServerInstance(
          location.dbDir,
          location.dbPath
        );
        if (owningServer) {
          throw new WriterLockBusyError(
            join(location.dbDir, WRITER_LOCK_FILE),
            `live server already owns this database at ${owningServer.baseUrl}`
          );
        }
      }
      acquiredLock = await acquireWriterLock(location.dbDir, {
        instanceId: `cli-local:${process.pid}`,
        timeoutMs: writerLockTimeoutMs(),
        onLost: handleUnexpectedLocalWriterLockLoss
      });
    }

    try {
      if (acquiredLock?.isLost) {
        throw new Error("Writer lock lost before opening database");
      }
      // initDb applies only the baseline schema. Migrate first, or a command
      // that writes an asset fails on a column added later.
      await migrateSqliteDb(effectiveDbPath);
      if (acquiredLock?.isLost) {
        throw new Error("Writer lock lost before opening database");
      }
      initDb(effectiveDbPath);
      if (acquiredLock?.isLost) {
        throw new Error("Writer lock lost while opening database");
      }
      heldWriterLock = acquiredLock;
      if (acquiredLock) {
        registerExitCleanup();
      }
    } catch (err) {
      if (acquiredLock) {
        await closeDb().catch(() => undefined);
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
    return openLocalSqliteDb(options.skipServerProbe);
  }
  ready ??= (async () => {
    await openLocalSqliteDb(options.skipServerProbe);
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
  heldWriterLock = null;
  dbOpenReady = null;
  ready = null;
  await closeDb().catch(() => undefined);
  if (lock) {
    await lock.release().catch(() => undefined);
  }
}

/** Migrate a standalone command database before unlocking its local credentials. */
export async function setupCliDb(): Promise<void> {
  await setupLocalDb();
}
