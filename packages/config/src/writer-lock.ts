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
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  statSync,
  type Stats
} from "node:fs";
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

const MAX_SYMLINK_HOPS = 40;

function assertNoOuterWhitespace(rawDbPath: string): void {
  const trimmed = rawDbPath.trim();
  if (rawDbPath === trimmed) return;
  if (trimmed.length > 0) {
    const trimmedName = basename(resolve(trimmed));
    if (RESERVED_DB_CONTROL_FILES.has(trimmedName.toLowerCase())) {
      throw new ReservedDbPathError(rawDbPath, trimmedName);
    }
  }
  throw new Error(
    `SQLite database path "${rawDbPath}" must not have leading or trailing whitespace.`
  );
}

/**
 * Canonicalize the deepest existing ancestor of `targetPath` and re-attach any
 * remaining non-existent path segments, without requiring the final file to exist.
 */
async function canonicalizeExistingAncestor(targetPath: string): Promise<string> {
  const absolute = resolve(targetPath);
  const trailing: string[] = [];
  let cursor = absolute;

  while (true) {
    try {
      const canonical = await realpath(cursor);
      return trailing.length === 0 ? canonical : join(canonical, ...trailing.reverse());
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) {
        return trailing.length === 0 ? cursor : join(cursor, ...trailing.reverse());
      }
      trailing.push(basename(cursor));
      cursor = parent;
    }
  }
}

/**
 * Resolve a path that may be a symlink (including dangling or multi-hop symlinks)
 * to its canonical target path.
 */
async function resolvePathFollowingSymlinks(targetPath: string): Promise<string> {
  let current = resolve(targetPath);
  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop++) {
    let st: Stats;
    try {
      st = lstatSync(current);
    } catch {
      return canonicalizeExistingAncestor(current);
    }
    if (!st.isSymbolicLink()) {
      return (await realpath(current).catch(() => null)) ?? canonicalizeExistingAncestor(current);
    }
    const linkTarget = readlinkSync(current);
    current = resolve(dirname(current), linkTarget);
  }
  return canonicalizeExistingAncestor(current);
}

/**
 * Classify a SQLite database target as either transient (`""` or `":memory:"`)
 * or disk-backed. Rejects leading/trailing whitespace (which `better-sqlite3`
 * silently trims) and rejects `file:` URIs explicitly because `better-sqlite3`
 * does not open databases in SQLite URI mode.
 */
export function classifySqliteTarget(rawDbPath: string): SqliteTarget {
  if (rawDbPath === "" || rawDbPath === ":memory:") {
    return { transient: true, sqlitePath: rawDbPath };
  }

  assertNoOuterWhitespace(rawDbPath);

  if (/^file:/i.test(rawDbPath)) {
    const literalPath = resolve(rawDbPath);
    const upgradeHint = existsSync(literalPath)
      ? ` A literal file named "${rawDbPath}" already exists on disk — rename or move it to a plain filesystem path without the "file:" prefix and update DB_PATH.`
      : "";
    throw new Error(
      `Unsupported SQLite URI in DB_PATH ("${rawDbPath}"); pass a plain filesystem path or ":memory:".${upgradeHint}`
    );
  }

  return { transient: false, rawDiskPath: resolve(rawDbPath) };
}

function sameFileInode(a: Stats, b: Stats): boolean {
  if (process.platform === "win32" && (a.ino === 0 || b.ino === 0)) {
    return false;
  }
  return a.dev === b.dev && a.ino === b.ino;
}

/**
 * Reject collisions between a canonical SQLite database path and reserved
 * lock/discovery files (`writer.lock`, `server.instance.lock`,
 * `server.instance.json`), including hard links, symlinks, and dangling
 * symlinks in `dbDir`.
 */
export async function assertNotReservedDbControlFile(
  canonicalDbPath: string,
  dbDir: string = dirname(canonicalDbPath)
): Promise<void> {
  const fileName = basename(canonicalDbPath);
  if (RESERVED_DB_CONTROL_FILES.has(fileName.toLowerCase())) {
    throw new ReservedDbPathError(canonicalDbPath, fileName);
  }

  let dbStat: Stats | null = null;
  try {
    dbStat = statSync(canonicalDbPath);
  } catch {
    dbStat = null;
  }

  for (const controlFile of RESERVED_DB_CONTROL_FILES) {
    const controlPath = join(dbDir, controlFile);
    let controlLstat: Stats;
    try {
      controlLstat = lstatSync(controlPath);
    } catch {
      continue;
    }

    if (controlLstat.isSymbolicLink()) {
      const resolvedLinkTarget = await resolvePathFollowingSymlinks(controlPath);
      if (resolvedLinkTarget === canonicalDbPath) {
        throw new ReservedDbPathError(canonicalDbPath, controlFile);
      }
      if (ALLOWED_LOCK_FILE_NAMES.has(controlFile)) {
        throw new ReservedDbPathError(canonicalDbPath, controlFile);
      }
    }

    const canonicalControlPath = await realpath(controlPath).catch(() => null);
    if (canonicalControlPath !== null && canonicalControlPath === canonicalDbPath) {
      throw new ReservedDbPathError(canonicalDbPath, controlFile);
    }

    if (dbStat !== null) {
      let controlStat: Stats | null = null;
      try {
        controlStat = statSync(controlPath);
      } catch {
        controlStat = null;
      }
      if (controlStat !== null && sameFileInode(dbStat, controlStat)) {
        throw new ReservedDbPathError(canonicalDbPath, controlFile);
      }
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
  /** Synchronously check whether the OS lock-holding helper is still alive. */
  isAliveSync(): boolean;
  /** Round-trip a PING through the lock-holding helper to prove liveness. */
  verifyAlive(): Promise<boolean>;
  /**
   * Atomically write and rename `<dbDir>/server.instance.json` from inside the
   * lock-holding helper process (requires `server.instance.lock`).
   */
  publishDiscovery(payloadJson: string): Promise<void>;
  /**
   * Conditionally unlink `<dbDir>/server.instance.json` from inside the
   * lock-holding helper process only if its stored `secret` matches
   * `expectedSecret` (requires `server.instance.lock`).
   */
  removeDiscovery(expectedSecret: string): Promise<void>;
  /**
   * Best-effort fire-and-forget conditional removal over the helper pipe for
   * synchronous `process.on("exit")` handlers (requires `server.instance.lock`).
   */
  removeDiscoveryNoWait(expectedSecret: string): void;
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
  assertNoOuterWhitespace(rawDbPath);
  const absolute = resolve(rawDbPath);
  const rawName = basename(absolute);
  if (RESERVED_DB_CONTROL_FILES.has(rawName.toLowerCase())) {
    throw new ReservedDbPathError(absolute, rawName);
  }

  let rawLstat: Stats | null = null;
  try {
    rawLstat = lstatSync(absolute);
  } catch {
    rawLstat = null;
  }

  if (rawLstat !== null) {
    const resolvedTarget = rawLstat.isSymbolicLink()
      ? await resolvePathFollowingSymlinks(absolute)
      : await realpath(absolute);
    const dbDir = dirname(resolvedTarget);
    if (!existsSync(dbDir)) {
      await mkdir(dbDir, { recursive: true });
    }
    const canonicalDir = await realpath(dbDir);
    const canonicalDbPath = join(canonicalDir, basename(resolvedTarget));
    await assertNotReservedDbControlFile(canonicalDbPath, canonicalDir);
    return { dbDir: canonicalDir, dbPath: canonicalDbPath };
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
use IO::Handle;
use MIME::Base64 qw(decode_base64);
use JSON::PP ();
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
my $seq = 0;
while (my $line = <STDIN>) {
  $line =~ s/[\\r\\n]+$//;
  if ($line eq 'PING') {
    print STDOUT "PONG\\n";
  } elsif ($line =~ /^PUBLISH_DISCOVERY\\t([^\\t]+)\\t([^\\t]+)$/) {
    my ($path_b64, $payload_b64) = ($1, $2);
    my $target = decode_base64($path_b64);
    my $payload = decode_base64($payload_b64);
    $seq++;
    my $tmp = "$target.$$.$seq.tmp";
    my $ok = eval {
      sysopen(my $tfh, $tmp, O_WRONLY | O_CREAT | O_EXCL, 0600) or die "open tmp: $!";
      my $off = 0;
      my $len = length($payload);
      while ($off < $len) {
        my $w = syswrite($tfh, $payload, $len - $off, $off);
        die "write tmp: $!" unless defined $w;
        $off += $w;
      }
      $tfh->sync();
      close($tfh) or die "close tmp: $!";
      rename($tmp, $target) or die "rename: $!";
      1;
    };
    if (!$ok) {
      my $err = $@ || "publish failed";
      $err =~ s/[\\r\\n]+/ /g;
      unlink($tmp);
      print STDOUT "ERR\\t$err\\n";
    } else {
      print STDOUT "OK\\n";
    }
  } elsif ($line =~ /^REMOVE_DISCOVERY\\t([^\\t]+)\\t([0-9a-fA-F]+)$/) {
    my ($path_b64, $expected) = ($1, $2);
    my $target = decode_base64($path_b64);
    my $ok = eval {
      if (open(my $rfh, '<:raw', $target)) {
        local $/;
        my $raw = <$rfh>;
        close($rfh);
        if (defined $raw) {
          my $decoded = eval { JSON::PP::decode_json($raw) };
          if (ref($decoded) eq 'HASH' && defined($decoded->{secret}) && !ref($decoded->{secret}) && $decoded->{secret} eq $expected) {
            unlink($target);
          }
        }
      }
      1;
    };
    if (!$ok) {
      my $err = $@ || "remove failed";
      $err =~ s/[\\r\\n]+/ /g;
      print STDOUT "ERR\\t$err\\n";
    } else {
      print STDOUT "OK\\n";
    }
  } else {
    print STDOUT "ERR\\tunknown command\\n";
  }
}
truncate($fh, 0);
flock($fh, LOCK_UN);
close($fh);
exit 0;
`;

const PYTHON_LOCK_SCRIPT = `
import base64, fcntl, hmac, json, os, signal, sys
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
    seq = 0
    for raw_line in sys.stdin:
        line = raw_line.rstrip("\\r\\n")
        if line == "PING":
            sys.stdout.write("PONG\\n")
            sys.stdout.flush()
        elif line.startswith("PUBLISH_DISCOVERY\\t"):
            parts = line.split("\\t")
            if len(parts) != 3:
                sys.stdout.write("ERR\\tinvalid publish command\\n")
                sys.stdout.flush()
                continue
            target = os.fsdecode(base64.b64decode(parts[1]))
            payload = base64.b64decode(parts[2])
            seq += 1
            tmp = f"{target}.{os.getpid()}.{seq}.tmp"
            try:
                tfd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                try:
                    view = memoryview(payload)
                    written = 0
                    while written < len(payload):
                        written += os.write(tfd, view[written:])
                    os.fsync(tfd)
                finally:
                    os.close(tfd)
                os.replace(tmp, target)
                sys.stdout.write("OK\\n")
                sys.stdout.flush()
            except Exception as exc:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
                msg = str(exc).replace("\\r", " ").replace("\\n", " ")
                sys.stdout.write(f"ERR\\t{msg}\\n")
                sys.stdout.flush()
        elif line.startswith("REMOVE_DISCOVERY\\t"):
            parts = line.split("\\t")
            if len(parts) != 3:
                sys.stdout.write("ERR\\tinvalid remove command\\n")
                sys.stdout.flush()
                continue
            target = os.fsdecode(base64.b64decode(parts[1]))
            expected = parts[2]
            try:
                if os.path.exists(target):
                    with open(target, "rb") as rfh:
                        raw = rfh.read()
                    try:
                        decoded = json.loads(raw.decode("utf-8"))
                    except Exception:
                        decoded = None
                    if isinstance(decoded, dict) and isinstance(decoded.get("secret"), str) and hmac.compare_digest(decoded["secret"], expected):
                        os.unlink(target)
                sys.stdout.write("OK\\n")
                sys.stdout.flush()
            except Exception as exc:
                msg = str(exc).replace("\\r", " ").replace("\\n", " ")
                sys.stdout.write(f"ERR\\t{msg}\\n")
                sys.stdout.flush()
        else:
            sys.stdout.write("ERR\\tunknown command\\n")
            sys.stdout.flush()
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
  $seq = 0
  while (($line = [Console]::In.ReadLine()) -ne $null) {
    if ($line -eq "PING") {
      [Console]::Out.WriteLine("PONG")
      [Console]::Out.Flush()
    } elseif ($line.StartsWith("PUBLISH_DISCOVERY\`t")) {
      $parts = $line.Split("\`t")
      if ($parts.Length -ne 3) {
        [Console]::Out.WriteLine("ERR\`tinvalid publish command")
        [Console]::Out.Flush()
        continue
      }
      $target = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1]))
      $payload = [Convert]::FromBase64String($parts[2])
      $seq++
      $tmp = "$target.$PID.$seq.tmp"
      try {
        [System.IO.File]::WriteAllBytes($tmp, $payload)
        $moved = $false
        for ($attempt = 0; $attempt -le 10; $attempt++) {
          try {
            if ([System.IO.File]::Exists($target)) {
              [System.IO.File]::Replace($tmp, $target, $null)
            } else {
              [System.IO.File]::Move($tmp, $target)
            }
            $moved = $true
            break
          } catch {
            if ($attempt -eq 10) { throw }
            Start-Sleep -Milliseconds (10 * ($attempt + 1))
          }
        }
        [Console]::Out.WriteLine("OK")
        [Console]::Out.Flush()
      } catch {
        try { if ([System.IO.File]::Exists($tmp)) { [System.IO.File]::Delete($tmp) } } catch {}
        $msg = ($_.Exception.Message -replace '[\\r\\n]+', ' ')
        [Console]::Out.WriteLine("ERR\`t$msg")
        [Console]::Out.Flush()
      }
    } elseif ($line.StartsWith("REMOVE_DISCOVERY\`t")) {
      $parts = $line.Split("\`t")
      if ($parts.Length -ne 3) {
        [Console]::Out.WriteLine("ERR\`tinvalid remove command")
        [Console]::Out.Flush()
        continue
      }
      $target = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1]))
      $expected = $parts[2]
      try {
        if ([System.IO.File]::Exists($target)) {
          $raw = [System.IO.File]::ReadAllText($target, [System.Text.Encoding]::UTF8)
          $parsed = $null
          try { $parsed = $raw | ConvertFrom-Json } catch {}
          if ($parsed -ne $null -and $parsed.secret -is [string] -and $parsed.secret -ceq $expected) {
            [System.IO.File]::Delete($target)
          }
        }
        [Console]::Out.WriteLine("OK")
        [Console]::Out.Flush()
      } catch {
        $msg = ($_.Exception.Message -replace '[\\r\\n]+', ' ')
        [Console]::Out.WriteLine("ERR\`t$msg")
        [Console]::Out.Flush()
      }
    } else {
      [Console]::Out.WriteLine("ERR\`tunknown command")
      [Console]::Out.Flush()
    }
  }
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
      'trap "" INT TERM HUP; printf "%s" "$2" > "$1"; printf "LOCKED\\n"; while IFS= read -r cmd; do case "$cmd" in PING) printf "PONG\\n";; *) printf "ERR\\tunsupported\\n";; esac; done; : > "$1"',
      "_",
      lockPath,
      metadata
    ],
    detached: true
  });
  return candidates;
}

type AttemptResult =
  | { status: "locked"; child: ChildProcess; remainderStdout: string }
  | { status: "busy"; holder?: string }
  | { status: "unavailable"; error: Error };

function unrefChildStreams(child: ChildProcess): void {
  (child.stdin as { unref?: () => void } | null)?.unref?.();
  (child.stdout as { unref?: () => void } | null)?.unref?.();
  (child.stderr as { unref?: () => void } | null)?.unref?.();
}

function refChildStreams(child: ChildProcess): void {
  (child.stdin as { ref?: () => void } | null)?.ref?.();
  (child.stdout as { ref?: () => void } | null)?.ref?.();
  (child.stderr as { ref?: () => void } | null)?.ref?.();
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

    const onStderr = (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    };
    child.stderr?.on("data", onStderr);

    const onStdout = (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      const newline = stdout.indexOf("\n");
      if (newline === -1) return;
      const line = stdout.slice(0, newline).trimEnd();
      const remainderStdout = stdout.slice(newline + 1);
      if (line === "LOCKED") {
        child.stdout?.off("data", onStdout);
        child.stderr?.off("data", onStderr);
        // Keep the child alive while parent runs without pinning an idle exit.
        child.unref();
        unrefChildStreams(child);
        finish({ status: "locked", child, remainderStdout });
      } else if (line.startsWith("BUSY")) {
        const holder = line.slice("BUSY".length).trim() || undefined;
        child.stdin?.end();
        finish({ status: "busy", holder });
      }
    };
    child.stdout?.on("data", onStdout);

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
      const child = attempt.child;
      let released = false;
      let lost = false;
      let rpcBuffer = attempt.remainderStdout;
      let rpcQueue: Promise<void> = Promise.resolve();
      const pendingReplies: Array<{
        resolve: (line: string) => void;
        reject: (err: Error) => void;
      }> = [];

      const failPendingReplies = (reason: string): void => {
        const err = new Error(reason);
        while (pendingReplies.length > 0) {
          pendingReplies.shift()?.reject(err);
        }
      };

      const drainRpcLines = (): void => {
        while (pendingReplies.length > 0) {
          const newline = rpcBuffer.indexOf("\n");
          if (newline === -1) break;
          const line = rpcBuffer.slice(0, newline).trimEnd();
          rpcBuffer = rpcBuffer.slice(newline + 1);
          pendingReplies.shift()?.resolve(line);
        }
      };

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
        const reason = `${lockFileName} helper exited unexpectedly (${detail})`;
        failPendingReplies(reason);
        options.onLost?.(reason);
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        rpcBuffer += chunk.toString("utf8");
        drainRpcLines();
      });
      child.stdout?.once("end", () => {
        failPendingReplies(`${lockFileName} helper stdout closed`);
      });
      child.stdin?.on("error", () => {
        handleUnexpectedExit(child.exitCode, child.signalCode);
      });
      child.once("exit", handleUnexpectedExit);
      if (child.exitCode !== null || child.signalCode !== null) {
        handleUnexpectedExit(child.exitCode, child.signalCode);
      }

      const isAliveSync = (): boolean => {
        if (released || lost || child.exitCode !== null || child.signalCode !== null) {
          return false;
        }
        if (child.pid !== undefined) {
          try {
            process.kill(child.pid, 0);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ESRCH") {
              handleUnexpectedExit(null, null);
              return false;
            }
          }
        }
        return true;
      };

      const sendRpc = (commandLine: string, timeoutMs = 5_000): Promise<string> => {
        const run = (): Promise<string> =>
          new Promise<string>((resolveReply, rejectReply) => {
            if (!isAliveSync() || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
              rejectReply(new Error(`${lockFileName} helper is no longer alive`));
              return;
            }
            let settled = false;
            child.ref();
            refChildStreams(child);
            const cleanupRef = () => {
              if (!released && child.exitCode === null && child.signalCode === null) {
                child.unref();
                unrefChildStreams(child);
              }
            };
            const timer = setTimeout(() => {
              if (settled) return;
              settled = true;
              const idx = pendingReplies.indexOf(entry);
              if (idx !== -1) pendingReplies.splice(idx, 1);
              cleanupRef();
              rejectReply(new Error(`${lockFileName} helper timed out handling command`));
            }, timeoutMs);
            const entry = {
              resolve: (line: string) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                cleanupRef();
                resolveReply(line);
              },
              reject: (err: Error) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                cleanupRef();
                rejectReply(err);
              }
            };
            pendingReplies.push(entry);
            drainRpcLines();
            if (settled) return;
            try {
              child.stdin.write(`${commandLine}\n`, (writeErr) => {
                if (writeErr) {
                  handleUnexpectedExit(child.exitCode, child.signalCode);
                  entry.reject(
                    new Error(`${lockFileName} helper write failed: ${writeErr.message}`)
                  );
                }
              });
            } catch (err) {
              handleUnexpectedExit(child.exitCode, child.signalCode);
              entry.reject(err instanceof Error ? err : new Error(String(err)));
            }
          });

        const next = rpcQueue.then(run, run);
        rpcQueue = next.then(() => undefined, () => undefined);
        return next;
      };

      const assertDiscoveryHandle = (): string => {
        if (lockFileName !== SERVER_INSTANCE_LOCK_FILE) {
          throw new Error(
            `Discovery helper commands require ${SERVER_INSTANCE_LOCK_FILE}, got ${lockFileName}`
          );
        }
        return join(canonicalDir, SERVER_INSTANCE_FILE);
      };

      const assertValidHexSecret = (secret: string): void => {
        if (!/^[0-9a-fA-F]+$/.test(secret)) {
          throw new Error("Discovery secret must be a non-empty hexadecimal string");
        }
      };

      return {
        status: "locked",
        handle: {
          lockPath,
          dbDir: canonicalDir,
          helperPid: child.pid,
          get isLost() {
            return lost;
          },
          isAliveSync,
          async verifyAlive() {
            if (!isAliveSync()) return false;
            try {
              const reply = await sendRpc("PING");
              return reply === "PONG" && isAliveSync();
            } catch {
              return false;
            }
          },
          async publishDiscovery(payloadJson: string) {
            const targetPath = assertDiscoveryHandle();
            const pathB64 = Buffer.from(targetPath, "utf8").toString("base64");
            const payloadB64 = Buffer.from(payloadJson, "utf8").toString("base64");
            const reply = await sendRpc(`PUBLISH_DISCOVERY\t${pathB64}\t${payloadB64}`);
            if (reply !== "OK") {
              throw new Error(
                reply.startsWith("ERR\t")
                  ? `Discovery publish failed: ${reply.slice(4)}`
                  : `Unexpected discovery publish reply: ${reply}`
              );
            }
          },
          async removeDiscovery(expectedSecret: string) {
            const targetPath = assertDiscoveryHandle();
            assertValidHexSecret(expectedSecret);
            const pathB64 = Buffer.from(targetPath, "utf8").toString("base64");
            const reply = await sendRpc(`REMOVE_DISCOVERY\t${pathB64}\t${expectedSecret}`);
            if (reply !== "OK") {
              throw new Error(
                reply.startsWith("ERR\t")
                  ? `Discovery removal failed: ${reply.slice(4)}`
                  : `Unexpected discovery removal reply: ${reply}`
              );
            }
          },
          removeDiscoveryNoWait(expectedSecret: string) {
            const targetPath = assertDiscoveryHandle();
            assertValidHexSecret(expectedSecret);
            if (!isAliveSync() || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
              return;
            }
            const pathB64 = Buffer.from(targetPath, "utf8").toString("base64");
            try {
              child.stdin.write(`REMOVE_DISCOVERY\t${pathB64}\t${expectedSecret}\n`);
            } catch {
              // ignore best-effort write errors on exit
            }
          },
          async release() {
            if (released) return;
            released = true;
            failPendingReplies(`${lockFileName} handle released`);
            await releaseChild(child, lockPath);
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
