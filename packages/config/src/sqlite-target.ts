/**
 * Shared SQLite target validation and reserved control-file constants.
 *
 * Uses lazy Node builtin loading (`getNodeBuiltinSync`) so `@nodetool-ai/config`
 * and `@nodetool-ai/config/paths` remain guest/browser-bundle safe while
 * enforcing identical `DB_PATH` validation across every entry point.
 */
import { getNodeBuiltinSync } from "./node-import.js";

type PathApi = {
  basename: (p: string) => string;
  isAbsolute: (p: string) => boolean;
  resolve: (...parts: string[]) => string;
  sep: string;
};
type FsApi = {
  existsSync: (p: string) => boolean;
};

const pathLib = getNodeBuiltinSync<PathApi>("node:path");
const fsLib = getNodeBuiltinSync<FsApi>("node:fs");

export const WRITER_LOCK_FILE = "writer.lock";
export const SERVER_INSTANCE_FILE = "server.instance.json";
export const SERVER_INSTANCE_LOCK_FILE = "server.instance.lock";

export const ALLOWED_LOCK_FILE_NAMES: ReadonlySet<string> = new Set([
  WRITER_LOCK_FILE,
  SERVER_INSTANCE_LOCK_FILE
]);

export const RESERVED_DB_CONTROL_FILES: ReadonlySet<string> = new Set([
  WRITER_LOCK_FILE,
  SERVER_INSTANCE_FILE,
  SERVER_INSTANCE_LOCK_FILE
]);

const RESERVED_DB_PATH_ERROR_BRAND = Symbol.for(
  "@nodetool-ai/config/ReservedDbPathError"
);

export class ReservedDbPathError extends Error {
  readonly dbPath: string;
  readonly controlFile: string;
  readonly [RESERVED_DB_PATH_ERROR_BRAND] = true;

  constructor(dbPath: string, controlFile: string) {
    super(
      `SQLite database path "${dbPath}" collides with reserved control file "${controlFile}". Choose a different DB_PATH.`
    );
    this.name = "ReservedDbPathError";
    this.dbPath = dbPath;
    this.controlFile = controlFile;
  }

  static [Symbol.hasInstance](instance: unknown): boolean {
    return (
      typeof instance === "object" &&
      instance !== null &&
      RESERVED_DB_PATH_ERROR_BRAND in instance
    );
  }
}

export type SqliteTarget =
  | { readonly transient: true; readonly sqlitePath: string }
  | { readonly transient: false; readonly rawDiskPath: string };

function fallbackBasename(value: string): string {
  const stripped = value.replace(/[\\/]+$/, "");
  const idx = Math.max(stripped.lastIndexOf("/"), stripped.lastIndexOf("\\"));
  return idx === -1 ? stripped : stripped.slice(idx + 1);
}

/** Reject embedded NUL bytes which truncate native POSIX/SQLite C strings. */
export function assertNoEmbeddedNul(rawDbPath: string): void {
  if (rawDbPath.includes("\0")) {
    throw new Error("SQLite database path must not contain embedded NUL bytes.");
  }
}

function hasParentSegment(value: string): boolean {
  const segments =
    process.platform === "win32" ? value.split(/[\\/]/) : value.split("/");
  return segments.includes("..");
}

function anchorRelativePathUncollapsed(
  cwd: string,
  relativePath: string,
  sep: string,
  platform: NodeJS.Platform = process.platform
): string {
  const hasTrailingSep =
    platform === "win32"
      ? cwd.endsWith(sep) || cwd.endsWith("/") || cwd.endsWith("\\")
      : cwd.endsWith(sep) || cwd.endsWith("/");
  return hasTrailingSep ? `${cwd}${relativePath}` : `${cwd}${sep}${relativePath}`;
}

/**
 * Reject leading or trailing whitespace (which `better-sqlite3` silently trims
 * before opening the file), raising `ReservedDbPathError` when the trimmed
 * filename collides with a reserved lock/discovery control file.
 */
export function assertNoOuterWhitespace(rawDbPath: string): void {
  const trimmed = rawDbPath.trim();
  if (rawDbPath === trimmed) return;
  if (trimmed.length > 0) {
    const trimmedName = pathLib
      ? pathLib.basename(trimmed)
      : fallbackBasename(trimmed);
    if (RESERVED_DB_CONTROL_FILES.has(trimmedName.toLowerCase())) {
      throw new ReservedDbPathError(rawDbPath, trimmedName);
    }
  }
  throw new Error(
    `SQLite database path "${rawDbPath}" must not have leading or trailing whitespace.`
  );
}

/**
 * Validate a raw SQLite DB path before handing it to `better-sqlite3` or path
 * canonicalization. Allows transient targets (`""`, `":memory:"`), rejects
 * embedded NUL bytes, rejects outer whitespace, rejects `file:` URIs, and
 * rejects exact reserved control filenames (`writer.lock`,
 * `server.instance.json`, `server.instance.lock`).
 */
export function validateSqliteDbPath(rawDbPath: string): void {
  assertNoEmbeddedNul(rawDbPath);

  if (rawDbPath === "" || rawDbPath === ":memory:") {
    return;
  }

  assertNoOuterWhitespace(rawDbPath);

  if (/^file:/i.test(rawDbPath)) {
    const existsOnDisk =
      pathLib && fsLib ? fsLib.existsSync(pathLib.resolve(rawDbPath)) : false;
    const upgradeHint = existsOnDisk
      ? ` A literal file named "${rawDbPath}" already exists on disk — rename or move it to a plain filesystem path without the "file:" prefix and update DB_PATH.`
      : "";
    throw new Error(
      `Unsupported SQLite URI in DB_PATH ("${rawDbPath}"); pass a plain filesystem path or ":memory:".${upgradeHint}`
    );
  }

  const baseName = pathLib ? pathLib.basename(rawDbPath) : fallbackBasename(rawDbPath);
  if (RESERVED_DB_CONTROL_FILES.has(baseName.toLowerCase())) {
    throw new ReservedDbPathError(rawDbPath, baseName);
  }
}

/**
 * Classify a SQLite database target as either transient (`""` or `":memory:"`)
 * or disk-backed. Rejects embedded NUL bytes, leading/trailing whitespace
 * (which `better-sqlite3` silently trims), `file:` URIs, and reserved control
 * filenames. Preserves uncollapsed `..` segments (anchored to `cwd` when
 * relative) so downstream symlink resolution expands `symlink/..` in POSIX
 * order instead of collapsing `..` lexically first (`A1R4-6`).
 */
export function classifySqliteTarget(rawDbPath: string): SqliteTarget {
  validateSqliteDbPath(rawDbPath);

  if (rawDbPath === "" || rawDbPath === ":memory:") {
    return { transient: true, sqlitePath: rawDbPath };
  }

  if (!pathLib) {
    throw new Error(
      "classifySqliteTarget() requires a Node runtime for disk-backed paths"
    );
  }
  if (hasParentSegment(rawDbPath)) {
    const isAbs =
      pathLib.isAbsolute(rawDbPath) ||
      (process.platform === "win32" && /^[A-Za-z]:/.test(rawDbPath));
    const anchored = isAbs
      ? rawDbPath
      : anchorRelativePathUncollapsed(process.cwd(), rawDbPath, pathLib.sep);
    return { transient: false, rawDiskPath: anchored };
  }
  return { transient: false, rawDiskPath: pathLib.resolve(rawDbPath) };
}
