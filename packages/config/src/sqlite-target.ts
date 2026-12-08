/**
 * Shared SQLite target validation and reserved control-file constants.
 *
 * Uses lazy Node builtin loading (`getNodeBuiltinSync`) so `@nodetool-ai/config`
 * and `@nodetool-ai/config/paths` remain guest/browser-bundle safe while
 * enforcing identical `DB_PATH` validation across every entry point.
 */
import { getNodeBuiltinSync } from "./node-import.js";
import { isCallable, isErrnoCode, isNonNullObject } from "./predicates.js";

type PathApi = {
  basename: (p: string) => string;
  dirname: (p: string) => string;
  isAbsolute: (p: string) => boolean;
  join: (...parts: string[]) => string;
  parse: (p: string) => { root: string };
  resolve: (...parts: string[]) => string;
  sep: string;
  win32?: PathApi;
};
type LstatResult = {
  isSymbolicLink: () => boolean;
  isDirectory?: () => boolean;
};
type RealpathFn = ((p: string) => string) & { native?: (p: string) => string };
type FsApi = {
  existsSync: (p: string) => boolean;
  lstatSync: (p: string) => LstatResult;
  readlinkSync: (p: string) => string;
  realpathSync: RealpathFn;
};

const pathLib = getNodeBuiltinSync<PathApi>("node:path");
const fsLib = getNodeBuiltinSync<FsApi>("node:fs");

const MAX_SYMLINK_HOPS = 40;
const WINDOWS_DRIVE_RELATIVE_RE = /^[A-Za-z]:(?![\\/])/;

export interface ClassifySqliteTargetDeps {
  readonly platform?: NodeJS.Platform;
  readonly pathApi?: Pick<PathApi, "basename" | "isAbsolute" | "resolve" | "sep">;
  readonly cwd?: () => string;
}

export interface ResolveSqlitePathDeps {
  readonly platform?: NodeJS.Platform;
  readonly pathApi?: Pick<PathApi, "dirname" | "isAbsolute" | "join" | "parse" | "resolve">;
  readonly cwd?: () => string;
  readonly realpath?: (targetPath: string) => string;
  readonly lstat?: (targetPath: string) => LstatResult;
  readonly readlink?: (targetPath: string) => string;
}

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

  static [Symbol.hasInstance]<T>(instance: T): boolean {
    return isNonNullObject(instance) && RESERVED_DB_PATH_ERROR_BRAND in instance;
  }
}

export type SqliteTarget =
  | { readonly transient: true; readonly sqlitePath: string }
  | { readonly transient: false; readonly rawDiskPath: string };

/** Length of `value` without its trailing separators. A loop, so the cost is linear. */
function lengthWithoutTrailingSeparators(value: string, isWin32: boolean): number {
  let end = value.length;
  while (end > 0 && (value[end - 1] === "/" || (isWin32 && value[end - 1] === "\\"))) {
    end--;
  }
  return end;
}

function fallbackBasename(value: string): string {
  const stripped = value.slice(0, lengthWithoutTrailingSeparators(value, true));
  const idx = Math.max(stripped.lastIndexOf("/"), stripped.lastIndexOf("\\"));
  return idx === -1 ? stripped : stripped.slice(idx + 1);
}

/** Reject embedded NUL bytes which truncate native POSIX/SQLite C strings. */
export function assertNoEmbeddedNul(rawDbPath: string): void {
  if (rawDbPath.includes("\0")) {
    throw new Error("SQLite database path must not contain embedded NUL bytes.");
  }
}

function hasParentSegment(
  value: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const segments =
    platform === "win32" ? value.split(/[\\/]/) : value.split("/");
  return segments.includes("..");
}

function splitPathSegments(value: string, isWin32: boolean): string[] {
  const parts = isWin32 ? value.split(/[\\/]+/) : value.split(/\/+/);
  return parts.filter((segment) => segment.length > 0);
}

function hasTrailingSeparator(value: string, isWin32: boolean): boolean {
  return lengthWithoutTrailingSeparators(value, isWin32) < value.length;
}

function createNotDirError(componentPath: string, originalPath: string): NodeJS.ErrnoException {
  return Object.assign(
    new Error(
      `ENOTDIR: not a directory, path traversal through "${componentPath}" while resolving "${originalPath}".`
    ),
    { code: "ENOTDIR" }
  );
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
export function classifySqliteTarget(
  rawDbPath: string,
  deps?: ClassifySqliteTargetDeps
): SqliteTarget {
  validateSqliteDbPath(rawDbPath);

  if (rawDbPath === "" || rawDbPath === ":memory:") {
    return { transient: true, sqlitePath: rawDbPath };
  }

  const platform = deps?.platform ?? process.platform;
  const isWin32 = platform === "win32";
  const resolvedPathApi =
    deps?.pathApi ?? (isWin32 && pathLib?.win32 ? pathLib.win32 : pathLib);
  if (!resolvedPathApi) {
    throw new Error(
      "classifySqliteTarget() requires a Node runtime for disk-backed paths"
    );
  }
  const getCwd = deps?.cwd ?? (() => process.cwd());

  if (hasParentSegment(rawDbPath, platform)) {
    if (isWin32 && WINDOWS_DRIVE_RELATIVE_RE.test(rawDbPath)) {
      const driveBase = resolvedPathApi.resolve(`${rawDbPath.slice(0, 2)}.`);
      const anchored = anchorRelativePathUncollapsed(
        driveBase,
        rawDbPath.slice(2),
        resolvedPathApi.sep,
        platform
      );
      return { transient: false, rawDiskPath: anchored };
    }
    const anchored = resolvedPathApi.isAbsolute(rawDbPath)
      ? rawDbPath
      : anchorRelativePathUncollapsed(
          getCwd(),
          rawDbPath,
          resolvedPathApi.sep,
          platform
        );
    return { transient: false, rawDiskPath: anchored };
  }
  if (isWin32 && WINDOWS_DRIVE_RELATIVE_RE.test(rawDbPath)) {
    const driveBase = resolvedPathApi.resolve(`${rawDbPath.slice(0, 2)}.`);
    return {
      transient: false,
      rawDiskPath: resolvedPathApi.resolve(driveBase, rawDbPath.slice(2))
    };
  }
  return { transient: false, rawDiskPath: resolvedPathApi.resolve(rawDbPath) };
}

/**
 * Resolve a path (existing, dangling, or non-existing) to its canonical target
 * in filesystem order:
 * - For existing targets, delegates to native `realpathSync.native` (propagating
 *   `ENOTDIR` instead of collapsing invalid traversal through regular files,
 *   `A1R8-5`).
 * - For dangling or non-existing targets, walks component-by-component from
 *   left to right, expanding symlinks as encountered BEFORE collapsing `..`,
 *   resolving Windows drive-relative paths (`C:sub\..\ledger.db`) and
 *   drive-relative symlink targets against that drive's cwd (`A1R8-8`), and
 *   rejecting `ENOTDIR` traversal through any existing non-directory BEFORE
 *   processing subsequent segments (`A1R8-5`).
 */
export function resolvePathFollowingSymlinks(
  targetPath: string,
  deps?: ResolveSqlitePathDeps
): string {
  const platform = deps?.platform ?? process.platform;
  const isWin32 = platform === "win32";
  const pathApi =
    deps?.pathApi ?? (isWin32 && pathLib?.win32 ? pathLib.win32 : pathLib);
  if (!pathApi) {
    throw new Error(
      "resolvePathFollowingSymlinks() requires a Node runtime for disk-backed paths"
    );
  }
  const getCwd = deps?.cwd ?? (() => process.cwd());
  const realpathFn =
    deps?.realpath ??
    (fsLib
      ? (p: string) =>
          isCallable(fsLib.realpathSync.native)
            ? fsLib.realpathSync.native(p)
            : fsLib.realpathSync(p)
      : null);
  const lstatFn = deps?.lstat ?? fsLib?.lstatSync ?? null;
  const readlinkFn = deps?.readlink ?? fsLib?.readlinkSync ?? null;
  if (!realpathFn || !lstatFn || !readlinkFn) {
    throw new Error(
      "resolvePathFollowingSymlinks() requires a Node runtime for disk-backed paths"
    );
  }

  try {
    return realpathFn(targetPath);
  } catch (err) {
    if (!isErrnoCode(err, "ENOENT")) {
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
  if (pathApi.isAbsolute(targetPath)) {
    const parsed = pathApi.parse(targetPath);
    if (isWin32 && (parsed.root === "\\" || parsed.root === "/")) {
      resolved = pathApi.parse(pathApi.resolve(targetPath)).root;
    } else {
      resolved = parsed.root;
    }
    queue.push(...splitPathSegments(targetPath.slice(parsed.root.length), isWin32));
  } else if (isWin32 && WINDOWS_DRIVE_RELATIVE_RE.test(targetPath)) {
    resolved = resolveDriveBase(targetPath.slice(0, 2));
    queue.push(...splitPathSegments(targetPath.slice(2), isWin32));
  } else {
    const cwd = getCwd();
    try {
      resolved = realpathFn(cwd);
    } catch {
      resolved = cwd;
    }
    queue.push(...splitPathSegments(targetPath, isWin32));
  }

  const trailingSep = hasTrailingSeparator(targetPath, isWin32);
  let hops = 0;
  while (queue.length > 0) {
    const segment = queue.shift()!;
    if (segment === "." || segment === "") continue;
    if (segment === "..") {
      resolved = pathApi.dirname(resolved);
      continue;
    }

    const next = pathApi.join(resolved, segment);
    let st: LstatResult | null = null;
    try {
      st = lstatFn(next);
    } catch (err) {
      if (isErrnoCode(err, "ENOENT")) {
        resolved = next;
        continue;
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) {
        throw Object.assign(
          new Error(`Too many levels of symbolic links while resolving "${targetPath}".`),
          { code: "ELOOP" }
        );
      }
      const linkTarget = readlinkFn(next);
      assertNoEmbeddedNul(linkTarget);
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
      isCallable(st.isDirectory) &&
      !st.isDirectory()
    ) {
      throw createNotDirError(next, targetPath);
    }

    try {
      resolved = realpathFn(next);
    } catch {
      resolved = next;
    }
  }

  return resolved;
}
