/**
 * Cross-process single-writer OS advisory lock (`<dbDir>/writer.lock`).
 *
 * Uses kernel `flock(LOCK_EX | LOCK_NB)` on POSIX (interoperable with C++
 * `native/documents/src/writer_lock.cpp`) and `FileStream.Lock` / Win32
 * byte-range locking on Windows. Because the lock is held by a dedicated
 * child process blocked on its stdin pipe, any crash or `SIGKILL` of the
 * parent immediately closes the pipe and lets the OS release the lock.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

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

function resolveAllowedLockFileName(lockFileName?: string): string {
  const resolved = lockFileName ?? WRITER_LOCK_FILE;
  if (!ALLOWED_LOCK_FILE_NAMES.has(resolved)) {
    throw new Error(
      `Unsupported lockFileName "${resolved}". Allowed lock filenames: ${[...ALLOWED_LOCK_FILE_NAMES].join(", ")}.`
    );
  }
  return resolved;
}

export class ReservedDbPathError extends Error {
  readonly dbPath: string;
  readonly controlFile: string;

  constructor(dbPath: string, controlFile: string) {
    super(
      `SQLite database path "${dbPath}" collides with reserved control file "${controlFile}". Choose a different DB_PATH.`
    );
    this.name = "ReservedDbPathError";
    this.dbPath = dbPath;
    this.controlFile = controlFile;
  }
}

export type SqliteTarget =
  | { readonly transient: true; readonly sqlitePath: string }
  | { readonly transient: false; readonly rawDiskPath: string };

const ALLOWED_DISK_URI_MODES = new Set(["rw", "rwc"]);
const ALLOWED_DISK_URI_CACHES = new Set(["shared", "private"]);

/**
 * Classify a SQLite database target as either genuinely transient (`""`,
 * `":memory:"`, `file::memory:...`, or `file:...mode=memory...`) or
 * disk-backed, resolving disk-backed `file:` URIs to their local filesystem
 * path using SQLite URI rules and rejecting unsupported URI spellings.
 */
export function classifySqliteTarget(rawDbPath: string): SqliteTarget {
  if (rawDbPath === "" || rawDbPath === ":memory:") {
    return { transient: true, sqlitePath: rawDbPath };
  }

  if (/^file:/i.test(rawDbPath)) {
    const afterScheme = rawDbPath.slice("file:".length);
    const hashIdx = afterScheme.indexOf("#");
    const withoutHash = hashIdx === -1 ? afterScheme : afterScheme.slice(0, hashIdx);
    const queryIdx = withoutHash.indexOf("?");
    const pathSegment = queryIdx === -1 ? withoutHash : withoutHash.slice(0, queryIdx);
    const queryString = queryIdx === -1 ? "" : withoutHash.slice(queryIdx + 1);
    const params = new URLSearchParams(queryString);
    const mode = params.get("mode")?.toLowerCase();

    if (mode === "memory" || pathSegment === ":memory:" || pathSegment === "") {
      return { transient: true, sqlitePath: ":memory:" };
    }

    for (const [key, value] of params.entries()) {
      const normalizedKey = key.toLowerCase();
      const normalizedValue = value.toLowerCase();
      if (normalizedKey === "mode" && ALLOWED_DISK_URI_MODES.has(normalizedValue)) {
        continue;
      }
      if (normalizedKey === "cache" && ALLOWED_DISK_URI_CACHES.has(normalizedValue)) {
        continue;
      }
      throw new Error(
        `Unsupported SQLite file: URI query parameter "${key}=${value}" in "${rawDbPath}".`
      );
    }

    let rawPath: string;
    if (pathSegment.startsWith("//")) {
      const afterSlashes = pathSegment.slice(2);
      const slashIdx = afterSlashes.indexOf("/");
      const authority = slashIdx === -1 ? afterSlashes : afterSlashes.slice(0, slashIdx);
      if (authority !== "" && authority.toLowerCase() !== "localhost") {
        throw new Error(
          `Unsupported SQLite file: URI authority "${authority}" in "${rawDbPath}".`
        );
      }
      rawPath = slashIdx === -1 ? "" : afterSlashes.slice(slashIdx);
      if (/^\/[a-zA-Z]:\//.test(rawPath)) {
        rawPath = rawPath.slice(1);
      }
    } else {
      rawPath = pathSegment;
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      throw new Error(`Malformed percent-encoding in SQLite file: URI "${rawDbPath}".`);
    }

    if (decodedPath === "" || decodedPath === ":memory:") {
      return { transient: true, sqlitePath: ":memory:" };
    }

    return { transient: false, rawDiskPath: resolve(decodedPath) };
  }

  return { transient: false, rawDiskPath: resolve(rawDbPath) };
}

/**
 * Reject collisions between a canonical SQLite database path and reserved
 * lock/discovery files (`writer.lock`, `server.instance.lock`,
 * `server.instance.json`), including symlinks in `dbDir` pointing to the DB.
 */
export async function assertNotReservedDbControlFile(
  canonicalDbPath: string,
  dbDir: string = dirname(canonicalDbPath)
): Promise<void> {
  const fileName = basename(canonicalDbPath);
  if (RESERVED_DB_CONTROL_FILES.has(fileName.toLowerCase())) {
    throw new ReservedDbPathError(canonicalDbPath, fileName);
  }
  for (const controlFile of RESERVED_DB_CONTROL_FILES) {
    const controlPath = join(dbDir, controlFile);
    if (!existsSync(controlPath)) continue;
    const canonicalControlPath = await realpath(controlPath).catch(() => null);
    if (canonicalControlPath !== null && canonicalControlPath === canonicalDbPath) {
      throw new ReservedDbPathError(canonicalDbPath, controlFile);
    }
  }
}

/**
 * Windows byte-range lock sentinel outside the UTF-8 holder metadata region
 * (offset 1 GiB = 0x40000000, length 1 byte) so contending processes can read
 * holder metadata from offset 0 without hitting ERROR_LOCK_VIOLATION.
 * Must match `native/datastore/src/writer_lock.cpp`.
 */
export const WRITER_LOCK_WIN_OFFSET = 0x40000000;
export const WRITER_LOCK_WIN_LENGTH = 1;

export interface WriterLockMetadata {
  readonly pid?: number;
  readonly instanceId?: string;
  readonly appName?: string;
  readonly acquiredAt?: string;
}

export function parseWriterLockHolder(
  raw?: string | null
): WriterLockMetadata | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const decoded: unknown = JSON.parse(trimmed);
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
      return undefined;
    }
    const obj = decoded as Record<string, unknown>;
    const pid =
      typeof obj["pid"] === "number" && Number.isInteger(obj["pid"]) && obj["pid"] > 0
        ? obj["pid"]
        : undefined;
    const instanceId =
      typeof obj["instanceId"] === "string" && obj["instanceId"].trim().length > 0
        ? obj["instanceId"].trim()
        : undefined;
    const appName =
      typeof obj["appName"] === "string" && obj["appName"].trim().length > 0
        ? obj["appName"].trim()
        : undefined;
    const acquiredAt =
      typeof obj["acquiredAt"] === "string" && obj["acquiredAt"].trim().length > 0
        ? obj["acquiredAt"].trim()
        : undefined;
    if (pid === undefined && instanceId === undefined && appName === undefined && acquiredAt === undefined) {
      return undefined;
    }
    return {
      ...(pid !== undefined ? { pid } : {}),
      ...(instanceId !== undefined ? { instanceId } : {}),
      ...(appName !== undefined ? { appName } : {}),
      ...(acquiredAt !== undefined ? { acquiredAt } : {})
    };
  } catch {
    return undefined;
  }
}

export function readWriterLockHolder(lockPath: string): WriterLockMetadata | undefined {
  const inProcess = inProcessLocks.get(lockPath);
  if (inProcess) return inProcess;
  try {
    return parseWriterLockHolder(readFileSync(lockPath, "utf8"));
  } catch {
    return undefined;
  }
}

function formatWriterLockBusyMessage(holder?: WriterLockMetadata): string {
  if (holder?.appName && holder?.pid) {
    return `Database is already open in another app (${holder.appName}, PID ${holder.pid}). Close the other app and try again.`;
  }
  if (holder?.pid) {
    return `Database is already open in another app (PID ${holder.pid}). Close the other app and try again.`;
  }
  return "Database is already open in another app. Close the other app and try again.";
}

export class WriterLockBusyError extends Error {
  readonly lockPath: string;
  readonly holder?: WriterLockMetadata;

  constructor(lockPath: string, holder?: WriterLockMetadata | string | null) {
    const resolvedHolder =
      holder === null
        ? undefined
        : typeof holder === "string"
          ? parseWriterLockHolder(holder)
          : (holder ?? readWriterLockHolder(lockPath));
    super(formatWriterLockBusyMessage(resolvedHolder));
    this.name = "WriterLockBusyError";
    this.lockPath = lockPath;
    this.holder = resolvedHolder;
  }
}

export interface WriterLockHandle {
  readonly lockPath: string;
  readonly dbDir: string;
  readonly helperPid?: number;
  readonly isLost: boolean;
  release(): Promise<void>;
}

export interface TryAcquireWriterLockOptions {
  instanceId?: string;
  appName?: string;
  /** Lock filename inside `dbDir` (defaults to `writer.lock`). */
  lockFileName?: string;
  /** Invoked if the lock helper exits unexpectedly before `release()` is called. */
  onLost?: (reason: string) => void;
}

export interface AcquireWriterLockOptions extends TryAcquireWriterLockOptions {
  /** Maximum time to wait for an existing writer to drain and release, in ms. */
  timeoutMs?: number;
  /** Delay between non-blocking lock attempts, in ms. */
  pollMs?: number;
}

export interface CanonicalDbLocation {
  readonly dbDir: string;
  readonly dbPath: string;
}

/**
 * Resolve the canonical realpath of a SQLite database file and its containing
 * directory, creating the parent directory if it does not yet exist.
 */
export async function resolveCanonicalDbLocation(
  rawDbPath: string
): Promise<CanonicalDbLocation> {
  const absolute = resolve(rawDbPath);
  const rawName = basename(absolute);
  if (RESERVED_DB_CONTROL_FILES.has(rawName.toLowerCase())) {
    throw new ReservedDbPathError(absolute, rawName);
  }
  if (existsSync(absolute)) {
    const canonicalDbPath = await realpath(absolute);
    const dbDir = dirname(canonicalDbPath);
    await assertNotReservedDbControlFile(canonicalDbPath, dbDir);
    return { dbDir, dbPath: canonicalDbPath };
  }
  const parent = dirname(absolute);
  await mkdir(parent, { recursive: true });
  const canonicalDir = await realpath(parent);
  const canonicalDbPath = join(canonicalDir, rawName);
  await assertNotReservedDbControlFile(canonicalDbPath, canonicalDir);
  return {
    dbDir: canonicalDir,
    dbPath: canonicalDbPath
  };
}

const inProcessLocks = new Map<string, WriterLockMetadata>();

export interface SpawnSpec {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  detached?: boolean;
}

const PERL_LOCK_SCRIPT = `
use strict;
use warnings;
use Fcntl qw(:DEFAULT :flock);
$SIG{INT} = 'IGNORE';
$SIG{TERM} = 'IGNORE';
$SIG{HUP} = 'IGNORE';
my ($path, $meta) = @ARGV;
sysopen(my $fh, $path, O_RDWR | O_CREAT, 0600) or die "open: $!";
if (!flock($fh, LOCK_EX | LOCK_NB)) {
  local $/;
  my $holder = <$fh>;
  $holder = "" unless defined $holder;
  $holder =~ s/[\\r\\n]+/ /g;
  select((select(STDOUT), $| = 1)[0]);
  print STDOUT "BUSY\\t$holder\\n";
  close($fh);
  exit 0;
}
truncate($fh, 0);
sysseek($fh, 0, 0);
syswrite($fh, $meta);
select((select(STDOUT), $| = 1)[0]);
print STDOUT "LOCKED\\n";
my $eof = <STDIN>;
truncate($fh, 0);
flock($fh, LOCK_UN);
close($fh);
exit 0;
`;

const PYTHON_LOCK_SCRIPT = `
import fcntl, os, signal, sys
for _sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(_sig, signal.SIG_IGN)
path, meta = sys.argv[1], sys.argv[2]
fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
acquired = False
try:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        acquired = True
    except BlockingIOError:
        os.lseek(fd, 0, os.SEEK_SET)
        holder = os.read(fd, 4096).decode("utf-8", "replace").replace("\\r", " ").replace("\\n", " ").strip()
        sys.stdout.write(f"BUSY\\t{holder}\\n")
        sys.stdout.flush()
        sys.exit(0)
    os.ftruncate(fd, 0)
    os.lseek(fd, 0, os.SEEK_SET)
    os.write(fd, meta.encode("utf-8"))
    os.fsync(fd)
    sys.stdout.write("LOCKED\\n")
    sys.stdout.flush()
    sys.stdin.read()
finally:
    if acquired:
        try:
            os.ftruncate(fd, 0)
        except OSError:
            pass
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
    os.close(fd)
`;

const WINDOWS_POWERSHELL_SCRIPT = `
$LockPath = $env:NODETOOL_WRITER_LOCK_PATH
$Meta = $env:NODETOOL_WRITER_LOCK_META
$LockOffset = [Int64]0x40000000
$LockLength = [Int64]1
$fs = $null
$acquired = $false
try {
  $fs = [System.IO.File]::Open(
    $LockPath,
    [System.IO.FileMode]::OpenOrCreate,
    [System.IO.FileAccess]::ReadWrite,
    [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
  )
  try {
    $fs.Lock($LockOffset, $LockLength)
    $acquired = $true
  } catch {
    $holder = ""
    try {
      $null = $fs.Seek(0, [System.IO.SeekOrigin]::Begin)
      $buf = New-Object byte[] 4096
      $read = $fs.Read($buf, 0, $buf.Length)
      if ($read -gt 0) {
        $holder = ([System.Text.Encoding]::UTF8.GetString($buf, 0, $read) -replace '[\\r\\n]+', ' ').Trim()
      }
    } catch {}
    [Console]::Out.WriteLine("BUSY\`t$holder")
    [Console]::Out.Flush()
    exit 0
  }
  $fs.SetLength(0)
  $null = $fs.Seek(0, [System.IO.SeekOrigin]::Begin)
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Meta)
  $fs.Write($bytes, 0, $bytes.Length)
  $fs.Flush()
  [Console]::Out.WriteLine("LOCKED")
  [Console]::Out.Flush()
  $null = [Console]::In.ReadToEnd()
} finally {
  if ($acquired -and $fs -ne $null) {
    try { $fs.SetLength(0) } catch {}
    try { $fs.Unlock($LockOffset, $LockLength) } catch {}
  }
  if ($fs -ne $null) { $fs.Dispose() }
}
`;

export function buildPythonLockSpawnSpec(
  lockPath: string,
  metadata: string
): SpawnSpec {
  return {
    command: "python3",
    args: ["-c", PYTHON_LOCK_SCRIPT, lockPath, metadata],
    detached: true
  };
}

export function buildWindowsLockSpawnSpec(
  lockPath: string,
  metadata: string
): SpawnSpec {
  const encodedCommand = Buffer.from(WINDOWS_POWERSHELL_SCRIPT, "utf16le").toString(
    "base64"
  );
  return {
    command: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand],
    env: {
      ...process.env,
      NODETOOL_WRITER_LOCK_PATH: lockPath,
      NODETOOL_WRITER_LOCK_META: metadata
    }
  };
}

function candidateLockHelpers(lockPath: string, metadata: string): SpawnSpec[] {
  if (process.platform === "win32") {
    return [buildWindowsLockSpawnSpec(lockPath, metadata)];
  }
  const candidates: SpawnSpec[] = [];
  if (existsSync("/usr/bin/perl")) {
    candidates.push({
      command: "/usr/bin/perl",
      args: ["-e", PERL_LOCK_SCRIPT, lockPath, metadata],
      detached: true
    });
  } else {
    candidates.push({
      command: "perl",
      args: ["-e", PERL_LOCK_SCRIPT, lockPath, metadata],
      detached: true
    });
  }
  candidates.push(buildPythonLockSpawnSpec(lockPath, metadata));
  candidates.push({
    command: "flock",
    args: [
      "-n",
      lockPath,
      "sh",
      "-c",
      'trap "" INT TERM HUP; printf "%s" "$2" > "$1"; printf "LOCKED\\n"; cat >/dev/null; : > "$1"',
      "_",
      lockPath,
      metadata
    ],
    detached: true
  });
  return candidates;
}

type AttemptResult =
  | { status: "locked"; child: ChildProcess }
  | { status: "busy"; holder?: string }
  | { status: "unavailable"; error: Error };

function unrefChildStreams(child: ChildProcess): void {
  (child.stdin as { unref?: () => void } | null)?.unref?.();
  (child.stdout as { unref?: () => void } | null)?.unref?.();
  (child.stderr as { unref?: () => void } | null)?.unref?.();
}

function attemptHelper(spec: SpawnSpec): Promise<AttemptResult> {
  return new Promise((resolveAttempt) => {
    let settled = false;
    const finish = (result: AttemptResult) => {
      if (settled) return;
      settled = true;
      resolveAttempt(result);
    };

    const child = spawn(spec.command, spec.args, {
      stdio: ["pipe", "pipe", "pipe"],
      ...(spec.env !== undefined ? { env: spec.env } : {}),
      ...(spec.detached !== undefined ? { detached: spec.detached } : {})
    });

    let stdout = "";
    let stderr = "";

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      const newline = stdout.indexOf("\n");
      if (newline === -1) return;
      const line = stdout.slice(0, newline).trimEnd();
      if (line === "LOCKED") {
        // Keep the child alive while parent runs without pinning an idle exit.
        child.unref();
        unrefChildStreams(child);
        finish({ status: "locked", child });
      } else if (line.startsWith("BUSY")) {
        const holder = line.slice("BUSY".length).trim() || undefined;
        child.stdin?.end();
        finish({ status: "busy", holder });
      }
    });

    child.once("error", (err) => {
      finish({ status: "unavailable", error: err });
    });

    child.once("exit", (code) => {
      // `flock -n` exits with code 1 when the lock is already held.
      if (spec.command === "flock" && code === 1 && stdout.length === 0) {
        finish({ status: "busy" });
        return;
      }
      finish({
        status: "unavailable",
        error: new Error(
          `writer.lock helper (${spec.command}) exited (${code}): ${stderr.trim() || stdout.trim()}`
        )
      });
    });
  });
}

function buildLockMetadata(
  instanceId?: string,
  appName?: string
): { serialized: string; metadata: WriterLockMetadata } {
  const metadata: WriterLockMetadata = {
    pid: process.pid,
    instanceId: instanceId ?? "",
    ...(appName ? { appName } : {}),
    acquiredAt: new Date().toISOString()
  };
  return {
    serialized: `${JSON.stringify(metadata)}\n`,
    metadata
  };
}

async function releaseChild(child: ChildProcess, lockPath: string): Promise<void> {
  try {
    if (child.exitCode === null && child.signalCode === null) {
      child.ref();
      await new Promise<void>((resolveExit) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolveExit();
        };
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          finish();
        }, 2_000);
        child.once("exit", finish);
        try {
          child.stdin?.end();
        } catch {
          try {
            child.kill("SIGTERM");
          } catch {
            finish();
          }
        }
      });
    }
  } finally {
    inProcessLocks.delete(lockPath);
  }
}

export type TryAcquireDetailedResult =
  | { status: "locked"; handle: WriterLockHandle }
  | { status: "busy"; lockPath: string; holder: WriterLockMetadata | null };

function normalizeTryAcquireOptions(
  instanceIdOrOptions?: string | TryAcquireWriterLockOptions,
  onLost?: (reason: string) => void
): TryAcquireWriterLockOptions {
  if (typeof instanceIdOrOptions === "object" && instanceIdOrOptions !== null) {
    return instanceIdOrOptions;
  }
  return {
    ...(instanceIdOrOptions !== undefined ? { instanceId: instanceIdOrOptions } : {}),
    ...(onLost !== undefined ? { onLost } : {})
  };
}

/**
 * Attempt once (non-blocking) to acquire `<dbDir>/<lockFileName>` (default
 * `writer.lock`), returning the lock handle or the captured incumbent holder
 * metadata directly so callers do not need a racy second file read.
 */
export async function tryAcquireWriterLockDetailed(
  dbDir: string,
  options: TryAcquireWriterLockOptions = {}
): Promise<TryAcquireDetailedResult> {
  const lockFileName = resolveAllowedLockFileName(options.lockFileName);
  await mkdir(dbDir, { recursive: true });
  const canonicalDir = await realpath(dbDir);
  const lockPath = join(canonicalDir, lockFileName);

  const existingInProcess = inProcessLocks.get(lockPath);
  if (existingInProcess) {
    return { status: "busy", lockPath, holder: existingInProcess };
  }

  const { serialized, metadata } = buildLockMetadata(
    options.instanceId,
    options.appName
  );
  inProcessLocks.set(lockPath, metadata);

  let lastError: Error | null = null;
  for (const spec of candidateLockHelpers(lockPath, serialized)) {
    const attempt = await attemptHelper(spec);
    if (attempt.status === "locked") {
      let released = false;
      let lost = false;
      const handleUnexpectedExit = (
        code: number | null,
        signal: NodeJS.Signals | null
      ) => {
        if (released || lost) return;
        lost = true;
        inProcessLocks.delete(lockPath);
        const detail = signal
          ? `signal ${signal}`
          : `code ${code ?? "unknown"}`;
        options.onLost?.(`${lockFileName} helper exited unexpectedly (${detail})`);
      };
      attempt.child.once("exit", handleUnexpectedExit);
      if (attempt.child.exitCode !== null || attempt.child.signalCode !== null) {
        handleUnexpectedExit(attempt.child.exitCode, attempt.child.signalCode);
      }
      return {
        status: "locked",
        handle: {
          lockPath,
          dbDir: canonicalDir,
          helperPid: attempt.child.pid,
          get isLost() {
            return lost;
          },
          async release() {
            if (released) return;
            released = true;
            await releaseChild(attempt.child, lockPath);
          }
        }
      };
    }
    if (attempt.status === "busy") {
      inProcessLocks.delete(lockPath);
      return {
        status: "busy",
        lockPath,
        holder: parseWriterLockHolder(attempt.holder) ?? null
      };
    }
    lastError = attempt.error;
  }

  inProcessLocks.delete(lockPath);
  throw lastError ?? new Error(`No OS advisory lock helper available for ${lockPath}`);
}

/**
 * Attempt once (non-blocking) to acquire `<dbDir>/writer.lock`.
 * Returns `null` when another writer currently holds the lock.
 */
export async function tryAcquireWriterLock(
  dbDir: string,
  options?: TryAcquireWriterLockOptions
): Promise<WriterLockHandle | null>;
export async function tryAcquireWriterLock(
  dbDir: string,
  instanceId?: string,
  onLost?: (reason: string) => void
): Promise<WriterLockHandle | null>;
export async function tryAcquireWriterLock(
  dbDir: string,
  instanceIdOrOptions?: string | TryAcquireWriterLockOptions,
  onLost?: (reason: string) => void
): Promise<WriterLockHandle | null> {
  const options = normalizeTryAcquireOptions(instanceIdOrOptions, onLost);
  const result = await tryAcquireWriterLockDetailed(dbDir, options);
  return result.status === "locked" ? result.handle : null;
}

/**
 * Acquire `<dbDir>/writer.lock`, retrying with a bounded timeout while an
 * offline writer drains and releases it.
 */
export async function acquireWriterLock(
  dbDir: string,
  options: AcquireWriterLockOptions = {}
): Promise<WriterLockHandle> {
  const lockFileName = resolveAllowedLockFileName(options.lockFileName);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const pollMs = options.pollMs ?? 50;
  await mkdir(dbDir, { recursive: true });
  const canonicalDir = await realpath(dbDir);
  const lockPath = join(canonicalDir, lockFileName);
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const attempt = await tryAcquireWriterLockDetailed(canonicalDir, options);
    if (attempt.status === "locked") return attempt.handle;
    if (Date.now() >= deadline) {
      throw new WriterLockBusyError(lockPath, attempt.holder);
    }
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
  }
}
