// The endpoint rules of daemon.md 4.1, the TypeScript twin of
// native/daemon/wire/src/paths.cpp and transport_common.cpp. The endpoint is
// computed from the identity of the data folder and never read from a file.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, posix as posixPath, resolve, sep, win32 as win32Path } from "node:path";

import { ClientErrorCode, DaemonError, NOT_LISTENING } from "./errors.js";

/** The database file of a data folder, as the native apps name it. */
export const DATABASE_FILE_NAME = "nodetool.sqlite3";
export const ENDPOINT_FOLDER_NAME = "nodetool-daemon";
export const WRITER_LOCK_FILE_NAME = "writer.lock";
export const NAMED_PIPE_PREFIX = "\\\\.\\pipe\\nodetool-daemon-";
/** The longest socket path that fits sun_path with its terminating NUL. */
export const MAX_SOCKET_PATH_BYTES = process.platform === "darwin" ? 103 : 107;

/** st_dev and st_ino of a folder. */
export interface FolderIdentity {
  volume: bigint;
  file: bigint;
}

/** How a folder compares file names (4.1, "Same database"). */
export type CaseRule = "exact" | "fold";

/** Where the daemon of one data folder listens. Immutable. */
export interface Endpoint {
  /** The canonical data folder. */
  dbDir: string;
  /** dbDir / fileName. */
  database: string;
  fileName: string;
  identity: FolderIdentity;
  caseRule: CaseRule;
  /** <rt>/nodetool-daemon on POSIX, empty string on Windows. */
  socketDir: string;
  /** <rt>/nodetool-daemon/<key>.sock on POSIX, \\.\pipe\nodetool-daemon-<key> on Windows. */
  socket: string;
}

/** Injectable platform operations for deterministic cross-platform tests. */
export interface EndpointPlatformDeps {
  platform?: NodeJS.Platform;
  currentUserSid?: () => string;
  runtimeDir?: () => string;
  folderIdentity?: (dir: string) => Promise<FolderIdentity | null>;
  realpath?: (dir: string) => Promise<string>;
  mkdir?: (dir: string) => Promise<void>;
  /** When false, never creates the data folder; fails closed if it does not exist (default true). */
  createDir?: boolean;
  /** Optional environment snapshot for `XDG_RUNTIME_DIR` / `SystemRoot` lookup (`ASTRA2-3`). */
  env?: Readonly<NodeJS.ProcessEnv>;
}

/** The first 16 hex characters of SHA-256 over "<volume>\n<file>", with "<sid>\n" first when given. */
export function endpointKey(identity: FolderIdentity, windowsSid = ""): string {
  const text = `${windowsSid ? `${windowsSid}\n` : ""}${identity.volume.toString()}\n${identity.file.toString()}`;
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

/** Named pipe path for a Windows daemon endpoint (`\\.\pipe\nodetool-daemon-<key>`). */
export function pipeName(key: string): string {
  return `${NAMED_PIPE_PREFIX}${key}`;
}

/** Whether `path` uses the Windows named-pipe device namespace (`\\.\pipe\...`). */
export function isNamedPipePath(path: string): boolean {
  return /^\\\\\.\\pipe\\/i.test(path);
}

const WINDOWS_SID_PATTERN = /S-\d+(?:-\d+)+/i;

/** Parse a Windows user SID from `whoami /user /fo csv /nh` output. */
export function parseWindowsUserSid(output: string): string | null {
  const match = WINDOWS_SID_PATTERN.exec(output);
  return match ? match[0].toUpperCase() : null;
}

let cachedWindowsSid: string | null = null;

/**
 * Resolve a Windows System32 executable by absolute path so Unix tools in PATH
 * (such as Git Bash's `/usr/bin/whoami.exe`) cannot shadow the Windows binary.
 */
export function windowsSystem32Binary(
  name: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const root = (env.SystemRoot ?? env.WINDIR ?? "C:\\Windows").trim() || "C:\\Windows";
  return win32Path.join(root, "System32", name);
}

/** Injectable execution options for `currentUserSid` tests. */
export interface CurrentUserSidOptions {
  readonly execFile?: (file: string, args: readonly string[]) => string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Current Windows user SID (cached for the process lifetime). Returns `""` on POSIX. */
export function currentUserSid(platform: NodeJS.Platform = process.platform, options?: CurrentUserSidOptions): string {
  if (platform !== "win32") {
    return "";
  }
  const useCache = options === undefined;
  if (useCache && cachedWindowsSid !== null) {
    return cachedWindowsSid;
  }
  const whoami = windowsSystem32Binary("whoami.exe", options?.env);
  let output: string;
  try {
    output = options?.execFile
      ? options.execFile(whoami, ["/user", "/fo", "csv", "/nh"])
      : execFileSync(whoami, ["/user", "/fo", "csv", "/nh"], {
          encoding: "utf8",
          windowsHide: true
        });
  } catch (error) {
    throw new DaemonError(ClientErrorCode.offline, `cannot read the Windows user SID: ${(error as Error).message}`);
  }
  const sid = parseWindowsUserSid(output);
  if (sid === null) {
    throw new DaemonError(ClientErrorCode.offline, "whoami.exe did not return a Windows user SID");
  }
  if (useCache) {
    cachedWindowsSid = sid;
  }
  return sid;
}

/**
 * $XDG_RUNTIME_DIR on Linux (fallback /tmp/nodetool-<uid>), and
 * confstr(_CS_DARWIN_USER_TEMP_DIR) on macOS, which `getconf` prints. $TMPDIR
 * is not used, because a caller can change it and would then compute another
 * endpoint than the native apps.
 */
export function runtimeDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  if (process.platform === "darwin") {
    const text = execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim();
    if (!text) {
      throw new DaemonError(ClientErrorCode.unsupported, "getconf DARWIN_USER_TEMP_DIR printed nothing");
    }
    return text;
  }
  if (process.platform === "win32") {
    throw new DaemonError(ClientErrorCode.unsupported, "Windows uses a named pipe, not a runtime folder");
  }
  const xdg = env.XDG_RUNTIME_DIR;
  if (xdg) {
    return xdg;
  }
  return join("/tmp", `nodetool-${process.getuid?.() ?? 0}`);
}

/** <rt>/nodetool-daemon/<key>.sock. Refuses a path that does not fit sun_path. */
export function socketPath(runtime: string, key: string): string {
  const path = join(runtime, ENDPOINT_FOLDER_NAME, `${key}.sock`);
  if (Buffer.byteLength(path, "utf8") > MAX_SOCKET_PATH_BYTES) {
    throw new DaemonError(ClientErrorCode.validation, `socket path does not fit sun_path: ${path}`);
  }
  return path;
}

async function folderIdentity(dir: string): Promise<FolderIdentity | null> {
  try {
    const info = await stat(dir, { bigint: true });
    return info.isDirectory() ? { volume: info.dev, file: info.ino } : null;
  } catch {
    return null;
  }
}

function sameIdentity(a: FolderIdentity, b: FolderIdentity): boolean {
  return a.volume === b.volume && a.file === b.file;
}

function swapCase(text: string): string {
  return [...text].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join("");
}

/**
 * Fold on macOS when the volume ignores case, exact on Linux. Node has no
 * pathconf(_PC_CASE_SENSITIVE), so the probe looks up the folder under its
 * name with the case swapped and compares the identities. When the probe
 * would read another volume, the rule is exact: it never takes another file
 * for the database. `platform` and `lookup` are for tests.
 */
export async function caseRuleFor(
  dir: string,
  identity: FolderIdentity,
  platform: NodeJS.Platform = process.platform,
  lookup: (path: string) => Promise<FolderIdentity | null> = folderIdentity
): Promise<CaseRule> {
  if (platform === "win32") {
    return "fold";
  }
  if (platform !== "darwin") {
    return "exact";
  }
  const parts = dir.split(sep);
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const swapped = swapCase(parts[i]);
    if (swapped === parts[i]) {
      continue;
    }
    // The lookup of parts[i] runs in its parent folder, so the probe shows the
    // rule of the parent's volume. Above a mount point that is another volume.
    const parent = await lookup(parts.slice(0, i).join(sep) || sep);
    if (parent === null || parent.volume !== identity.volume) {
      return "exact";
    }
    const probe = await lookup([...parts.slice(0, i), swapped, ...parts.slice(i + 1)].join(sep));
    return probe !== null && sameIdentity(probe, identity) ? "fold" : "exact";
  }
  // No letter in the path to probe. The default macOS volume ignores case.
  return "fold";
}

/** Fold compares without Unicode case, as the volume does (4.1, Q9). */
export function sameFileName(a: string, b: string, rule: CaseRule): boolean {
  if (a === b) {
    return true;
  }
  return rule === "fold" && (a.toLowerCase() === b.toLowerCase() || a.toUpperCase() === b.toUpperCase());
}

/**
 * Computes the daemon endpoint for `dataDir`. Creates `dataDir` when missing
 * unless `deps.createDir === false`, in which case no directory is ever created
 * and a missing folder rejects with `no_daemon`.
 */
export async function endpointFor(
  dataDir: string,
  fileName = DATABASE_FILE_NAME,
  deps?: EndpointPlatformDeps
): Promise<Endpoint> {
  const platform = deps?.platform ?? process.platform;
  const pathOps = platform === "win32" ? win32Path : platform === process.platform ? { join, resolve } : posixPath;
  const absolute = pathOps.resolve(dataDir);
  const createDir = deps?.createDir !== false;
  if (createDir) {
    const ensureDir = deps?.mkdir ?? (async (dir: string): Promise<void> => {
      await mkdir(dir, { recursive: true });
    });
    try {
      await ensureDir(absolute);
    } catch (error) {
      throw new DaemonError(ClientErrorCode.validation, `the data folder ${absolute} cannot be created: ${(error as Error).message}`);
    }
  }
  const readIdentity = deps?.folderIdentity ?? folderIdentity;
  let identity: FolderIdentity | null;
  if (!createDir && deps?.folderIdentity === undefined) {
    try {
      const info = await stat(absolute, { bigint: true });
      if (!info.isDirectory()) {
        throw new DaemonError(ClientErrorCode.validation, `${absolute} is not a directory`);
      }
      identity = { volume: info.dev, file: info.ino };
    } catch (error) {
      if (error instanceof DaemonError) {
        throw error;
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        throw new DaemonError(
          ClientErrorCode.noDaemon,
          `no NodeTool daemon serves ${pathOps.join(absolute, fileName)}`,
          { subject: "missing_data_dir" },
          true
        );
      }
      if (code === "ENOTDIR") {
        throw new DaemonError(ClientErrorCode.validation, `${absolute} is not a directory`);
      }
      throw new DaemonError(ClientErrorCode.validation, `cannot inspect data folder ${absolute}: ${(error as Error).message}`);
    }
  } else {
    identity = await readIdentity(absolute);
    if (identity === null) {
      if (!createDir) {
        throw new DaemonError(
          ClientErrorCode.noDaemon,
          `no NodeTool daemon serves ${pathOps.join(absolute, fileName)}`,
          { subject: "missing_data_dir" },
          true
        );
      }
      throw new DaemonError(ClientErrorCode.validation, `${absolute} is not a directory`);
    }
  }
  let dbDir: string;
  try {
    dbDir = await (deps?.realpath ?? realpath)(absolute);
  } catch (error) {
    if (!createDir && (error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new DaemonError(
        ClientErrorCode.noDaemon,
        `no NodeTool daemon serves ${pathOps.join(absolute, fileName)}`,
        { subject: "missing_data_dir" },
        true
      );
    }
    throw error;
  }
  if (platform === "win32") {
    const sid = (
      deps?.currentUserSid ??
      ((): string => currentUserSid(platform, deps?.env !== undefined ? { env: deps.env } : undefined))
    )();
    if (!sid || !WINDOWS_SID_PATTERN.test(sid)) {
      throw new DaemonError(ClientErrorCode.validation, "invalid Windows user SID for named pipe endpoint");
    }
    return {
      dbDir,
      database: pathOps.join(dbDir, fileName),
      fileName,
      identity,
      caseRule: "fold",
      socketDir: "",
      socket: pipeName(endpointKey(identity, sid))
    };
  }
  const runtime = (deps?.runtimeDir ?? ((): string => runtimeDir(deps?.env)))();
  return {
    dbDir,
    database: pathOps.join(dbDir, fileName),
    fileName,
    identity,
    caseRule: await caseRuleFor(dbDir, identity, platform, readIdentity),
    socketDir: pathOps.join(runtime, ENDPOINT_FOLDER_NAME),
    socket: socketPath(runtime, endpointKey(identity))
  };
}

/** Whether `path` names the database of `endpoint`: one folder identity, equal file names. */
export async function namesDatabase(endpoint: Endpoint, path: string): Promise<boolean> {
  if (!path) {
    return false;
  }
  const absolute = resolve(path);
  const folder = await folderIdentity(dirname(absolute));
  return folder !== null && sameIdentity(folder, endpoint.identity) && sameFileName(basename(absolute), endpoint.fileName, endpoint.caseRule);
}

/**
 * <rt> is a real folder of this user with mode 0700, and no other user can
 * rename or replace a folder above it: each one up to the first folder of
 * root is a real folder of this user that only this user can write. Node has
 * no getpeereid or SO_PEERCRED, so these folders, and not the peer uid,
 * protect the socket path between the checks and the connect.
 */
export async function checkRuntimeDir(runtime: string): Promise<void> {
  const uid = process.getuid?.();
  let info;
  try {
    info = await lstat(runtime);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new DaemonError(NOT_LISTENING, `no runtime folder ${runtime}`);
    }
    throw new DaemonError(ClientErrorCode.offline, `cannot stat ${runtime}: ${(error as Error).message}`);
  }
  if (info.isSymbolicLink()) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${runtime} is a symlink`);
  }
  if (!info.isDirectory()) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${runtime} is not a folder`);
  }
  if (info.uid !== uid) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${runtime} has another owner`);
  }
  if ((info.mode & 0o777) !== 0o700) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${runtime} does not have mode 0700`);
  }
  for (let parent = dirname(runtime); ; parent = dirname(parent)) {
    let above;
    try {
      above = await lstat(parent);
    } catch (error) {
      throw new DaemonError(ClientErrorCode.endpointDir, `cannot stat ${parent}: ${(error as Error).message}`);
    }
    // A folder of root is a system folder: the walk ends there.
    if (above.uid === 0) {
      return;
    }
    if (above.isSymbolicLink() || !above.isDirectory()) {
      throw new DaemonError(ClientErrorCode.endpointDir, `${parent} is not a real folder`);
    }
    if (above.uid !== uid) {
      throw new DaemonError(ClientErrorCode.endpointDir, `${parent} has another owner`);
    }
    if ((above.mode & 0o022) !== 0) {
      throw new DaemonError(ClientErrorCode.endpointDir, `${parent} is writable by other users`);
    }
    if (dirname(parent) === parent) {
      return;
    }
  }
}

/**
 * <rt>/nodetool-daemon is a real folder of this user with mode 0700, in a
 * runtime folder that {@link checkRuntimeDir} accepts. A missing folder means
 * that no daemon listens.
 */
export async function checkEndpointDir(dir: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === "win32") {
    return;
  }
  await checkRuntimeDir(dirname(dir));
  let info;
  try {
    info = await lstat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new DaemonError(NOT_LISTENING, `no endpoint folder ${dir}`);
    }
    throw new DaemonError(ClientErrorCode.offline, `cannot stat ${dir}: ${(error as Error).message}`);
  }
  if (info.isSymbolicLink()) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${dir} is a symlink`);
  }
  if (!info.isDirectory()) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${dir} is not a folder`);
  }
  if (info.uid !== process.getuid?.()) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${dir} has another owner`);
  }
  if ((info.mode & 0o777) !== 0o700) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${dir} does not have mode 0700`);
  }
}

/**
 * The owner check of a POSIX Unix socket file. Node has no getpeereid or
 * SO_PEERCRED, so the client checks the owner of the socket file in place of
 * the peer uid. This holds only because {@link checkEndpointDir} accepted
 * every folder above the socket: no other user can swap a folder between the
 * checks and the connect.
 *
 * Windows named pipes are NEVER verified by pathname (which would risk a
 * second-open TOCTOU race): this function always fails closed on Windows or
 * named-pipe paths. Use `connectVerifiedWindowsPipe` to verify ownership on
 * the single connected handle before sending `hello`.
 */
export async function checkSocketOwner(
  socket: string,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  if (platform === "win32" || isNamedPipePath(socket)) {
    throw new DaemonError(
      ClientErrorCode.endpointDir,
      isNamedPipePath(socket)
        ? "Windows named pipe ownership must be verified on the connected handle before sending hello"
        : `${socket} is not a Windows named pipe`,
      { subject: "pipe_owner" }
    );
  }
  let info;
  try {
    info = await lstat(socket);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new DaemonError(NOT_LISTENING, `no daemon listens at ${socket}`);
    }
    throw new DaemonError(ClientErrorCode.offline, `cannot stat ${socket}: ${(error as Error).message}`);
  }
  if (!info.isSocket() || info.uid !== process.getuid?.()) {
    throw new DaemonError(ClientErrorCode.endpointDir, `${socket} is not a socket of this user`);
  }
}

/** The holder record of writer.lock, read without the lock (D2). */
export async function readLockHolder(dbDir: string): Promise<{ pid: number; instanceId: string }> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dbDir, WRITER_LOCK_FILE_NAME), "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      return {
        pid: Number.isSafeInteger(record.pid) ? (record.pid as number) : 0,
        instanceId: typeof record.instanceId === "string" ? record.instanceId : ""
      };
    }
  } catch {
    // No record or no JSON yet: the holder names no owner.
  }
  return { pid: 0, instanceId: "" };
}
