/**
 * Explicit local/no-daemon SQLite folder-lock boundary (D5).
 *
 * Cross-process `.locks/` files are needed ONLY when running against a local
 * on-disk SQLite database WITHOUT `nodetool-daemon` (for example, an explicit
 * `NODETOOL_DAEMON=0` run).
 *
 * - PostgreSQL / Cloud deployments (`getDbType() !== "sqlite"`) never load
 *   `folder-lock-file.ts` and never touch `.locks/` on disk.
 * - `:memory:` and URI SQLite databases never touch `.locks/` on disk.
 * - Local daemon mode (`resolveAssetBackend(userId).kind === "daemon"`) lets
 *   `nodetool-daemon` own `savefiles::FolderLock`, so Node never touches
 *   `.locks/` files on disk unless a test installed an explicit directory
 *   override via `setLocalSqliteLockDirectory` / `setProjectFolderLockDirectory`.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { getDbType, getRawDb } from "@nodetool-ai/models/documents";
import { getInstalledAssetBackendResolver } from "./backend/resolver-state.js";

/**
 * Shared key keeping `setProjectFolderLockDirectory` (in `folder-lock-file.ts`)
 * and `setLocalSqliteLockDirectory` synchronized without requiring a relative
 * import inside `folder-lock-file.ts` (which child test holders load directly
 * under `--experimental-strip-types`).
 */
const LOCK_DIRECTORY_OVERRIDE_SYMBOL = Symbol.for(
  "nodetool.assetServices.localSqliteLockDirectory"
);
const LOCK_LOCALITY_OVERRIDE_SYMBOL = Symbol.for(
  "nodetool.assetServices.localSqliteLockLocality"
);

/** The single owner ID eligible for cross-process local SQLite `.locks/` files. */
const LOCAL_SQLITE_LOCK_OWNER_ID = "1";

type GlobalWithLockOverride = typeof globalThis & {
  [LOCK_DIRECTORY_OVERRIDE_SYMBOL]?: string | null;
  [LOCK_LOCALITY_OVERRIDE_SYMBOL]?: boolean | null;
};

function getLockDirectoryOverride(): string | null | undefined {
  // SAFETY: globalThis supports symbol-keyed properties; reading our
  // Symbol.for override slot yields string | null | undefined.
  return (globalThis as GlobalWithLockOverride)[LOCK_DIRECTORY_OVERRIDE_SYMBOL];
}

function getLockLocalityOverride(): boolean | null | undefined {
  // SAFETY: globalThis supports symbol-keyed properties; reading our
  // Symbol.for override slot yields boolean | null | undefined.
  return (globalThis as GlobalWithLockOverride)[LOCK_LOCALITY_OVERRIDE_SYMBOL];
}

/**
 * Inform the local SQLite lock gate whether the current host deployment is a
 * single-user local installation (`true`), a multi-tenant / shared server
 * (`false`), or unset (`null` / `undefined` to fall back to environment checks).
 *
 * Multi-tenant SQLite servers NEVER create local `.locks/` files on disk (TS-4).
 */
export function setLocalSqliteLockLocality(
  eligible: boolean | null | undefined
): void {
  // SAFETY: globalThis supports symbol-keyed properties; GlobalWithLockOverride
  // only adds our module-private Symbol.for override slots.
  const target = globalThis as GlobalWithLockOverride;
  if (eligible === undefined || eligible === null) {
    delete target[LOCK_LOCALITY_OVERRIDE_SYMBOL];
  } else {
    target[LOCK_LOCALITY_OVERRIDE_SYMBOL] = eligible;
  }
}

function isMultiTenantEnvironment(): boolean {
  if (process.env["NODETOOL_ENV"] === "production") {
    return true;
  }
  if (process.env["ENFORCE_AUTH"] === "true") {
    return true;
  }
  if (process.env["SUPABASE_URL"] && process.env["SUPABASE_KEY"]) {
    return true;
  }
  if (process.env["OIDC_ISSUER"] && process.env["OIDC_CLIENT_ID"]) {
    return true;
  }
  return false;
}

/**
 * Set an explicit directory for local SQLite folder locks (for tests/hosts),
 * `null` to keep locks strictly in-process, or `undefined` to restore automatic
 * local/no-daemon detection.
 */
export function setLocalSqliteLockDirectory(
  directory: string | null | undefined
): void {
  // SAFETY: globalThis supports symbol-keyed properties; GlobalWithLockOverride
  // only adds our module-private Symbol.for override slot.
  const target = globalThis as GlobalWithLockOverride;
  if (directory === undefined) {
    delete target[LOCK_DIRECTORY_OVERRIDE_SYMBOL];
  } else {
    target[LOCK_DIRECTORY_OVERRIDE_SYMBOL] = directory;
  }
}

function isDaemonBackendActiveForUser(userId?: string): boolean {
  const resolver = getInstalledAssetBackendResolver();
  if (!resolver) {
    return false;
  }
  try {
    return resolver(userId ?? "1").kind === "daemon";
  } catch {
    return false;
  }
}

/**
 * Whether cross-process local SQLite lock files are active for `userId`.
 * Returns `false` on PostgreSQL, `:memory:` SQLite, daemon mode, multi-tenant
 * deployments, and any non-owner `userId !== "1"`.
 */
export function isLocalSqliteLockEnabled(userId?: string): boolean {
  const override = getLockDirectoryOverride();
  if (override !== undefined) {
    return override !== null;
  }
  if (userId !== undefined && userId !== LOCAL_SQLITE_LOCK_OWNER_ID) {
    return false;
  }
  const locality = getLockLocalityOverride();
  if (locality === false) {
    return false;
  }
  if (locality === undefined && isMultiTenantEnvironment()) {
    return false;
  }
  if (isDaemonBackendActiveForUser(userId)) {
    return false;
  }
  let file: string | null;
  try {
    if (getDbType() !== "sqlite") {
      return false;
    }
    file = getRawDb().location();
  } catch {
    return false;
  }
  return Boolean(file && file !== ":memory:" && !file.startsWith("file:"));
}

/**
 * Run `task` under the local/no-daemon SQLite project folder lock file when
 * applicable. On PostgreSQL, `:memory:` SQLite, and daemon mode, runs `task`
 * directly without loading `folder-lock-file.ts` or touching disk.
 */
export async function withLocalSqliteFolderLock<T>(
  userId: string,
  projectId: string,
  task: () => Promise<T>
): Promise<T> {
  if (!isLocalSqliteLockEnabled(userId)) {
    return task();
  }
  const {
    acquireFolderLockFile,
    projectFolderLockDirectory,
    projectFolderLockPath
  } = await import("./folder-lock-file.js");
  const directory = await projectFolderLockDirectory();
  if (directory === null) {
    return task();
  }
  const held = await acquireFolderLockFile(
    projectFolderLockPath(directory, userId, projectId)
  );
  try {
    return await task();
  } finally {
    await held.release();
  }
}

const namedQueues = new Map<string, Promise<unknown>>();

/**
 * Serialize `task` by `name` within this process and — ONLY in local/no-daemon
 * on-disk SQLite mode — across processes via a lock file in `<database>.locks/`.
 * On PostgreSQL, `:memory:` SQLite, and daemon mode, serializes in-process
 * without loading `folder-lock-file.ts` or touching disk.
 */
export function withLocalSqliteNamedLock<T>(
  name: string,
  task: () => Promise<T>,
  userId?: string
): Promise<T> {
  const previous = namedQueues.get(name) ?? Promise.resolve();
  const locked = async (): Promise<T> => {
    if (!isLocalSqliteLockEnabled(userId)) {
      return task();
    }
    const { acquireFolderLockFile, projectFolderLockDirectory } = await import(
      "./folder-lock-file.js"
    );
    const directory = await projectFolderLockDirectory();
    if (directory === null) {
      return task();
    }
    const file = createHash("sha256").update(name).digest("hex").slice(0, 40);
    const held = await acquireFolderLockFile(
      join(directory, `named-${file}.lock`)
    );
    try {
      return await task();
    } finally {
      await held.release();
    }
  };
  const next = previous.then(locked, locked);
  const settled = next.catch(() => undefined);
  namedQueues.set(name, settled);
  void settled.then(() => {
    if (namedQueues.get(name) === settled) {
      namedQueues.delete(name);
    }
  });
  return next;
}
