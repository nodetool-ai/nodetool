/**
 * SQLite-only database entry point (`@nodetool-ai/models/db-sqlite`).
 *
 * Exposes read-only and writable SQLite connection openers and the portable
 * query/transaction helpers without importing PostgreSQL drivers, PostgreSQL
 * schemas, or database migrations.
 */

import { DatabaseSync, type DatabaseSyncOptions } from "node:sqlite";
import type { Stats } from "node:fs";
import type { PlatformPath } from "node:path";
import {
  drizzle as drizzleSqlite,
  isSqliteBusyError,
  isSqliteUniqueError,
  sqlitePragmaSimple,
  type NodeSqliteDatabase
} from "@nodetool-ai/models-core/node-sqlite";
import * as schema from "./schema/index.js";
import { dbState } from "./db-runtime.js";

export { isSqliteBusyError, isSqliteUniqueError };

type NodeFsSync = {
  existsSync: (p: string) => boolean;
  lstatSync: (p: string) => Stats;
  readlinkSync: (p: string) => string;
  realpathSync: ((p: string) => string) & { native?: (p: string) => string };
};
type NodePathModule = PlatformPath & { win32: PlatformPath };

/** A loaded builtin module's namespace object. */
type ModuleNamespace = object;

function loadNodeBuiltinSync<T>(name: string): T | null {
  const proc = globalThis.process as
    | { getBuiltinModule?: (id: string) => ModuleNamespace | undefined }
    | undefined;
  if (typeof proc?.getBuiltinModule === "function") {
    return (proc.getBuiltinModule(name) as T | undefined) ?? null;
  }
  const req = (globalThis as { require?: (id: string) => ModuleNamespace }).require;
  if (typeof req === "function") {
    try {
      return req(name) as T;
    } catch {
      return null;
    }
  }
  return null;
}

const nodeFs = loadNodeBuiltinSync<NodeFsSync>("node:fs");
const nodePath = loadNodeBuiltinSync<NodePathModule>("node:path");

const MAX_SYMLINK_HOPS = 40;
const WINDOWS_DRIVE_RELATIVE_RE = /^[A-Za-z]:(?![\\/])/;

function isFsErrnoCode(err: unknown, ...codes: string[]): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && codes.includes(code);
}

function realpathNativeSync(targetPath: string): string {
  if (!nodeFs) {
    throw new Error("normalizeSqliteTargetPath() requires a Node runtime for disk-backed paths");
  }
  return typeof nodeFs.realpathSync.native === "function"
    ? nodeFs.realpathSync.native(targetPath)
    : nodeFs.realpathSync(targetPath);
}

function splitPathSegments(relativePart: string, isWin32: boolean): string[] {
  const raw = isWin32
    ? relativePart.split(/[\\/]+/)
    : relativePart.split(/\/+/);
  return raw.filter((segment) => segment.length > 0);
}

function hasTrailingSeparator(value: string, isWin32: boolean): boolean {
  const last = value.at(-1);
  return last === "/" || (isWin32 && last === "\\");
}

function createNotDirError(componentPath: string, originalPath: string): NodeJS.ErrnoException {
  const err = new Error(
    `ENOTDIR: not a directory, path traversal through "${componentPath}" while resolving "${originalPath}".`
  ) as NodeJS.ErrnoException;
  err.code = "ENOTDIR";
  return err;
}

export interface NormalizeSqlitePathDeps {
  readonly platform?: NodeJS.Platform;
  readonly pathApi?: Pick<
    PlatformPath,
    "dirname" | "isAbsolute" | "join" | "parse" | "resolve"
  >;
  readonly cwd?: () => string;
  readonly realpath?: (targetPath: string) => string;
  readonly lstat?: (
    targetPath: string
  ) => Pick<Stats, "isSymbolicLink"> & Partial<Pick<Stats, "isDirectory">>;
  readonly readlink?: (targetPath: string) => string;
}

/**
 * Compute canonical SQLite file identity in filesystem order without
 * pre-collapsing `symlink/..` lexically (`A1R6-7`), resolving Windows
 * drive-relative paths (`C:sub\ledger.db`) against that drive's cwd
 * (`A1R7-14`), propagating `ENOTDIR` on traversal through existing
 * non-directories (`A1R8-5`), and preserving transient `:memory:` and `""`
 * targets verbatim.
 */
export function normalizeSqliteTargetPath(
  dbPath: string,
  deps?: NormalizeSqlitePathDeps
): string {
  if (dbPath === ":memory:" || dbPath === "") {
    return dbPath;
  }

  const proc = (
    globalThis as {
      process?: { platform?: NodeJS.Platform; cwd?: () => string };
    }
  ).process;
  const platform = deps?.platform ?? proc?.platform;
  const isWin32 = platform === "win32";
  const pathApi = deps?.pathApi ?? (isWin32 ? nodePath?.win32 : nodePath);
  const getCwd =
    deps?.cwd ?? (typeof proc?.cwd === "function" ? () => proc.cwd!() : null);
  const realpathFn = deps?.realpath ?? (nodeFs ? realpathNativeSync : null);
  const lstatFn = deps?.lstat ?? nodeFs?.lstatSync;
  const readlinkFn = deps?.readlink ?? nodeFs?.readlinkSync;
  if (!pathApi || !getCwd || !realpathFn || !lstatFn || !readlinkFn) {
    // Inside QuickJS host guests (documents/reads modules), Node fs/path
    // builtins do not exist and the C++ host already canonicalizes the DB path.
    return dbPath;
  }

  try {
    return realpathFn(dbPath);
  } catch (err) {
    if (!isFsErrnoCode(err, "ENOENT")) {
      throw err;
    }
  }

  const resolveDriveBase = (drivePrefix: string): string => {
    const driveCwd = pathApi.resolve(`${drivePrefix}.`);
    try {
      return realpathFn(driveCwd);
    } catch {
      return driveCwd;
    }
  };

  let resolved: string;
  const queue: string[] = [];
  if (pathApi.isAbsolute(dbPath)) {
    const parsed = pathApi.parse(dbPath);
    if (isWin32 && (parsed.root === "\\" || parsed.root === "/")) {
      resolved = pathApi.parse(pathApi.resolve(dbPath)).root;
    } else {
      resolved = parsed.root;
    }
    queue.push(...splitPathSegments(dbPath.slice(parsed.root.length), isWin32));
  } else if (isWin32 && WINDOWS_DRIVE_RELATIVE_RE.test(dbPath)) {
    resolved = resolveDriveBase(dbPath.slice(0, 2));
    queue.push(...splitPathSegments(dbPath.slice(2), isWin32));
  } else {
    const cwd = getCwd();
    try {
      resolved = realpathFn(cwd);
    } catch {
      resolved = cwd;
    }
    queue.push(...splitPathSegments(dbPath, isWin32));
  }

  const trailingSep = hasTrailingSeparator(dbPath, isWin32);
  let hops = 0;
  while (queue.length > 0) {
    const segment = queue.shift()!;
    if (segment === "." || segment === "") continue;
    if (segment === "..") {
      resolved = pathApi.dirname(resolved);
      continue;
    }

    const next = pathApi.join(resolved, segment);
    let st: (Pick<Stats, "isSymbolicLink"> & Partial<Pick<Stats, "isDirectory">>) | null = null;
    try {
      st = lstatFn(next);
    } catch (err) {
      if (isFsErrnoCode(err, "ENOENT")) {
        resolved = next;
        continue;
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) {
        const loopErr = new Error(
          `Too many levels of symbolic links while resolving "${dbPath}".`
        ) as NodeJS.ErrnoException;
        loopErr.code = "ELOOP";
        throw loopErr;
      }
      const linkTarget = readlinkFn(next);
      if (pathApi.isAbsolute(linkTarget)) {
        const linkParsed = pathApi.parse(linkTarget);
        if (isWin32 && (linkParsed.root === "\\" || linkParsed.root === "/")) {
          resolved = pathApi.parse(resolved).root;
        } else {
          resolved = linkParsed.root;
        }
        queue.unshift(
          ...splitPathSegments(linkTarget.slice(linkParsed.root.length), isWin32)
        );
      } else if (isWin32 && WINDOWS_DRIVE_RELATIVE_RE.test(linkTarget)) {
        resolved = resolveDriveBase(linkTarget.slice(0, 2));
        queue.unshift(...splitPathSegments(linkTarget.slice(2), isWin32));
      } else {
        queue.unshift(...splitPathSegments(linkTarget, isWin32));
      }
      continue;
    }

    if (
      (queue.length > 0 || trailingSep) &&
      typeof st.isDirectory === "function" &&
      !st.isDirectory()
    ) {
      throw createNotDirError(next, dbPath);
    }

    try {
      resolved = realpathFn(next);
    } catch {
      resolved = next;
    }
  }

  return resolved;
}

export {
  allowLegacyProjectWritesForTests,
  closeDb,
  consumeCommittedDaemonTxEvent,
  executeRaw,
  executeRawQuery,
  executeRawWrite,
  forUpdate,
  getDatabase,
  getDb,
  getDbType,
  getPortableDb,
  getRawDb,
  heldNotifications,
  inTransaction,
  isDaemonDb,
  isHeldNotificationCommittedOnDaemon,
  modelChangeToDaemonWriteEvent,
  pingDb,
  portableDbOf,
  setTestDatabaseConnection,
  withHeldEffects,
  withSavepoint,
  withTransaction
} from "./db-runtime.js";
export type {
  DatabaseConnection,
  DbDialect,
  DbTransaction,
  HeldNotification,
  NodetoolDatabase,
  RawWriteResult,
  TransactionOptions
} from "./db-runtime.js";
export { getFolderLockOps } from "./document-file-sync.js";
export type { FolderLockHandle, FolderLockOps } from "./document-file-sync.js";

function openExistingSqlite(
  canonicalPath: string,
  timeout: number
): DatabaseSync {
  if (
    nodeFs &&
    canonicalPath !== ":memory:" &&
    canonicalPath !== "" &&
    !nodeFs.existsSync(canonicalPath)
  ) {
    throw new Error(`SQLite database file does not exist: ${canonicalPath}`);
  }
  return new DatabaseSync(canonicalPath, {
    timeout,
    // Forwarded to the QuickJS guest SQLite host where `node:fs` is absent.
    fileMustExist: true
  } as DatabaseSyncOptions);
}

/**
 * Open an existing SQLite file for reads only. Unlike `initDb` it creates no
 * file, sets no journal mode and applies no baseline, so the open writes
 * nothing. The connection runs under `query_only`.
 */
export function initReadOnlyDb(dbPath: string): NodeSqliteDatabase<typeof schema> {
  const canonicalPath = normalizeSqliteTargetPath(dbPath);
  if (dbState.pendingSqliteInit) {
    throw new Error(
      `A SQLite database ("${dbState.pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before opening "${dbPath}".`
    );
  }
  if (dbState.connection) {
    throw new Error("Call closeDb() before opening another connection.");
  }
  dbState.allowLegacyProjectWritesForTests = false;
  const sqlite = openExistingSqlite(canonicalPath, 5000);
  try {
    // A host that opened the file query_only refuses a second PRAGMA set.
    if (!sqlitePragmaSimple(sqlite, "query_only")) {
      sqlite.exec("PRAGMA query_only = ON");
    }
  } catch (error) {
    sqlite.close();
    throw error;
  }
  dbState.sqlite = sqlite;
  dbState.activeSqlitePath = canonicalPath;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };
  return db;
}

/**
 * Open a migrated SQLite database for writes, with no baseline and no
 * migration: the native Host's write instance, whose schema guard checked
 * the file at open.
 */
export function initWritableDb(dbPath: string): NodeSqliteDatabase<typeof schema> {
  const canonicalPath = normalizeSqliteTargetPath(dbPath);
  if (dbState.pendingSqliteInit) {
    throw new Error(
      `A SQLite database ("${dbState.pendingSqliteInit.targetPath}") is currently initializing. Call closeDb() before opening "${dbPath}".`
    );
  }
  if (dbState.connection) {
    throw new Error("Call closeDb() before opening another connection.");
  }
  dbState.allowLegacyProjectWritesForTests = false;
  const sqlite = openExistingSqlite(canonicalPath, 30000);
  try {
    sqlite.exec("PRAGMA journal_mode = WAL");
    sqlite.exec("PRAGMA synchronous = NORMAL");
  } catch (error) {
    sqlite.close();
    throw error;
  }
  dbState.sqlite = sqlite;
  dbState.activeSqlitePath = canonicalPath;
  const db = drizzleSqlite(sqlite, { schema });
  dbState.connection = { dialect: "sqlite", db, schema };
  return db;
}

/**
 * Open the SQLite file at `path` on a connection of its own, which answers
 * `SQLITE_BUSY` at once instead of waiting for a lock held elsewhere. For a
 * lock between processes that the operating system releases when its
 * holder exits (see `folder-lock-file.ts` in asset-services).
 */
export function openSqliteFile(path: string): DatabaseSync {
  return new DatabaseSync(path, { timeout: 0 });
}
