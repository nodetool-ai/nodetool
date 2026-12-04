/**
 * Cross-process single-writer OS advisory lock (`<dbDir>/writer.lock`).
 *
 * Uses kernel `flock(LOCK_EX | LOCK_NB)` on POSIX (interoperable with C++
 * `native/documents/src/writer_lock.cpp`) and `FileStream.Lock` / Win32
 * byte-range locking on Windows. Because the lock is held by a dedicated
 * child process blocked on its stdin pipe, any crash or `SIGKILL` of the
 * parent immediately closes the pipe and lets the OS release the lock.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  type Stats
} from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";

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

function assertNoEmbeddedNul(rawDbPath: string): void {
  if (rawDbPath.includes("\0")) {
    throw new Error("SQLite database path must not contain embedded NUL bytes.");
  }
}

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
 * Classify a SQLite database target as either transient (`""` or `":memory:"`)
 * or disk-backed. Rejects embedded NUL bytes, leading/trailing whitespace
 * (which `better-sqlite3` silently trims), and `file:` URIs explicitly because
 * `better-sqlite3` does not open databases in SQLite URI mode.
 */
export function classifySqliteTarget(rawDbPath: string): SqliteTarget {
  assertNoEmbeddedNul(rawDbPath);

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

function resolveAllowedLockFileName(lockFileName?: string): string {
  const resolved = lockFileName ?? WRITER_LOCK_FILE;
  if (!ALLOWED_LOCK_FILE_NAMES.has(resolved)) {
    throw new Error(
      `Unsupported lockFileName "${resolved}". Allowed lock filenames: ${[...ALLOWED_LOCK_FILE_NAMES].join(", ")}.`
    );
  }
  return resolved;
}

const MAX_SYMLINK_HOPS = 40;

function splitPathSegments(value: string): string[] {
  const parts = process.platform === "win32" ? value.split(/[\\/]/) : value.split("/");
  return parts.filter((segment) => segment.length > 0);
}

function isErrnoCode(err: unknown, ...codes: string[]): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && codes.includes(code);
}

/**
 * Resolve a path (existing, dangling, or non-existing) to its canonical target
 * in POSIX filesystem order:
 * - For existing targets, delegates to native `realpathSync`.
 * - For dangling or non-existing targets, walks component-by-component from
 *   left to right, expanding symlinks as encountered BEFORE collapsing `..` so
 *   `mount/../data.db` (where `mount -> /other/dir`) resolves to `/other/data.db`.
 */
function resolvePathFollowingSymlinks(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch (err) {
    if (!isErrnoCode(err, "ENOENT", "ENOTDIR")) {
      throw err;
    }
  }

  let resolved: string;
  const queue: string[] = [];
  if (isAbsolute(targetPath)) {
    const parsed = parse(targetPath);
    if (
      process.platform === "win32" &&
      (parsed.root === "\\" || parsed.root === "/")
    ) {
      resolved = parse(resolve(targetPath)).root;
    } else {
      resolved = parsed.root;
    }
    queue.push(...splitPathSegments(targetPath.slice(parsed.root.length)));
  } else {
    try {
      resolved = realpathSync(process.cwd());
    } catch {
      resolved = process.cwd();
    }
    queue.push(...splitPathSegments(targetPath));
  }

  let hops = 0;
  while (queue.length > 0) {
    const segment = queue.shift()!;
    if (segment === "." || segment === "") continue;
    if (segment === "..") {
      resolved = dirname(resolved);
      continue;
    }

    const next = join(resolved, segment);
    let st: Stats | null = null;
    try {
      st = lstatSync(next);
    } catch (err) {
      if (isErrnoCode(err, "ENOENT", "ENOTDIR")) {
        resolved = next;
        continue;
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) {
        const loopErr = new Error(
          `Too many levels of symbolic links while resolving "${targetPath}".`
        ) as NodeJS.ErrnoException;
        loopErr.code = "ELOOP";
        throw loopErr;
      }
      const linkTarget = readlinkSync(next);
      assertNoEmbeddedNul(linkTarget);
      if (isAbsolute(linkTarget)) {
        const linkParsed = parse(linkTarget);
        if (
          process.platform === "win32" &&
          (linkParsed.root === "\\" || linkParsed.root === "/")
        ) {
          resolved = parse(resolved).root;
        } else {
          resolved = linkParsed.root;
        }
        queue.unshift(...splitPathSegments(linkTarget.slice(linkParsed.root.length)));
      } else {
        queue.unshift(...splitPathSegments(linkTarget));
      }
      continue;
    }

    try {
      resolved = realpathSync(next);
    } catch {
      resolved = next;
    }
  }

  return resolved;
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
  assertNoEmbeddedNul(canonicalDbPath);
  assertNoOuterWhitespace(canonicalDbPath);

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

    // Reserved lock and discovery control files must NEVER be symlinks
    // (including dangling symlinks in any casing, A1R3-18).
    if (controlLstat.isSymbolicLink()) {
      throw new ReservedDbPathError(canonicalDbPath, controlFile);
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
  /** Synchronously check whether the OS lock-holding helper is still alive (detecting POSIX zombies). */
  isAliveSync(): boolean;
  /** Round-trip a tagged PING through the lock-holding helper to prove liveness. */
  verifyAlive(): Promise<boolean>;
  /** Alias for `verifyAlive()` — round-trips a tagged PING over the helper pipe. */
  ping(): Promise<boolean>;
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
  /** Timeout for helper RPC commands (`PING`, discovery publish/remove), in ms. */
  rpcTimeoutMs?: number;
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
  assertNoEmbeddedNul(rawDbPath);
  assertNoOuterWhitespace(rawDbPath);
  const rawName = basename(rawDbPath);
  if (RESERVED_DB_CONTROL_FILES.has(rawName.toLowerCase())) {
    throw new ReservedDbPathError(rawDbPath, rawName);
  }

  const resolvedTarget = resolvePathFollowingSymlinks(rawDbPath);
  assertNoEmbeddedNul(resolvedTarget);
  assertNoOuterWhitespace(resolvedTarget);

  const dbDir = dirname(resolvedTarget);
  if (!existsSync(dbDir)) {
    await mkdir(dbDir, { recursive: true });
  }
  const canonicalDir = await realpath(dbDir);
  const canonicalDbPath = join(canonicalDir, basename(resolvedTarget));
  assertNoEmbeddedNul(canonicalDbPath);
  assertNoOuterWhitespace(canonicalDbPath);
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
  my ($req_id, $cmd, $arg1, $arg2) = split(/\\t/, $line, 4);
  if (!defined($req_id) || $req_id !~ /^[1-9][0-9]*$/ || !defined($cmd)) {
    print STDOUT "0\\tERR\\tinvalid request\\n";
    next;
  }
  if ($cmd eq 'PING' && !defined($arg1)) {
    print STDOUT "$req_id\\tPONG\\n";
  } elsif ($cmd eq 'PUBLISH_DISCOVERY' && defined($arg1) && defined($arg2) && $arg1 ne '' && $arg2 ne '' && index($arg2, "\\t") == -1) {
    my $target = decode_base64($arg1);
    my $payload = decode_base64($arg2);
    $seq++;
    my $rand_hex = '';
    if (open(my $ufh, '<:raw', '/dev/urandom')) {
      my $rb = '';
      if (read($ufh, $rb, 16) == 16) {
        $rand_hex = unpack('H*', $rb);
      }
      close($ufh);
    }
    if ($rand_hex eq '') {
      $rand_hex = sprintf('%08x%08x%08x%08x', int(rand(0x100000000)), int(rand(0x100000000)), int(rand(0x100000000)), int(rand(0x100000000)));
    }
    my $tmp = "$target.$$.$seq.$rand_hex.tmp";
    my $created = 0;
    my $ok = eval {
      sysopen(my $tfh, $tmp, O_WRONLY | O_CREAT | O_EXCL, 0600) or die "open tmp: $!";
      $created = 1;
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
      $created = 0;
      1;
    };
    if (!$ok) {
      my $err = $@ || "publish failed";
      $err =~ s/[\\r\\n]+/ /g;
      unlink($tmp) if $created;
      print STDOUT "$req_id\\tERR\\t$err\\n";
    } else {
      print STDOUT "$req_id\\tOK\\n";
    }
  } elsif ($cmd eq 'REMOVE_DISCOVERY' && defined($arg1) && defined($arg2) && $arg1 ne '' && $arg2 =~ /^[0-9a-fA-F]+$/) {
    my $target = decode_base64($arg1);
    my $expected = $arg2;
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
      print STDOUT "$req_id\\tERR\\t$err\\n";
    } else {
      print STDOUT "$req_id\\tOK\\n";
    }
  } else {
    print STDOUT "$req_id\\tERR\\tunknown command\\n";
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
        parts = line.split("\\t")
        if len(parts) < 2 or not parts[0].isdigit() or int(parts[0]) <= 0:
            sys.stdout.write("0\\tERR\\tinvalid request\\n")
            sys.stdout.flush()
            continue
        req_id = parts[0]
        cmd = parts[1]
        if cmd == "PING" and len(parts) == 2:
            sys.stdout.write(f"{req_id}\\tPONG\\n")
            sys.stdout.flush()
        elif cmd == "PUBLISH_DISCOVERY":
            if len(parts) != 4 or not parts[2] or not parts[3]:
                sys.stdout.write(f"{req_id}\\tERR\\tinvalid publish command\\n")
                sys.stdout.flush()
                continue
            target = os.fsdecode(base64.b64decode(parts[2]))
            payload = base64.b64decode(parts[3])
            seq += 1
            rand_hex = os.urandom(16).hex()
            tmp = f"{target}.{os.getpid()}.{seq}.{rand_hex}.tmp"
            created = False
            try:
                tfd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                created = True
                try:
                    view = memoryview(payload)
                    written = 0
                    while written < len(payload):
                        written += os.write(tfd, view[written:])
                    os.fsync(tfd)
                finally:
                    os.close(tfd)
                os.replace(tmp, target)
                created = False
                sys.stdout.write(f"{req_id}\\tOK\\n")
                sys.stdout.flush()
            except Exception as exc:
                if created:
                    try:
                        os.unlink(tmp)
                    except OSError:
                        pass
                msg = str(exc).replace("\\r", " ").replace("\\n", " ")
                sys.stdout.write(f"{req_id}\\tERR\\t{msg}\\n")
                sys.stdout.flush()
        elif cmd == "REMOVE_DISCOVERY":
            if len(parts) != 4 or not parts[2] or not parts[3]:
                sys.stdout.write(f"{req_id}\\tERR\\tinvalid remove command\\n")
                sys.stdout.flush()
                continue
            target = os.fsdecode(base64.b64decode(parts[2]))
            expected = parts[3]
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
                sys.stdout.write(f"{req_id}\\tOK\\n")
                sys.stdout.flush()
            except Exception as exc:
                msg = str(exc).replace("\\r", " ").replace("\\n", " ")
                sys.stdout.write(f"{req_id}\\tERR\\t{msg}\\n")
                sys.stdout.flush()
        else:
            sys.stdout.write(f"{req_id}\\tERR\\tunknown command\\n")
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
$rng = $null
$acquired = $false
try {
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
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
    $parts = $line.Split("\`t")
    if ($parts.Length -lt 2 -or $parts[0] -notmatch '^[1-9][0-9]*$') {
      [Console]::Out.WriteLine("0\`tERR\`tinvalid request")
      [Console]::Out.Flush()
      continue
    }
    $reqId = $parts[0]
    $cmd = $parts[1]
    if ($cmd -eq "PING" -and $parts.Length -eq 2) {
      [Console]::Out.WriteLine("$reqId\`tPONG")
      [Console]::Out.Flush()
    } elseif ($cmd -eq "PUBLISH_DISCOVERY") {
      if ($parts.Length -ne 4 -or [string]::IsNullOrEmpty($parts[2]) -or [string]::IsNullOrEmpty($parts[3])) {
        [Console]::Out.WriteLine("$reqId\`tERR\`tinvalid publish command")
        [Console]::Out.Flush()
        continue
      }
      $target = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[2]))
      $payload = [Convert]::FromBase64String($parts[3])
      $seq++
      $randBytes = New-Object byte[] 16
      $rng.GetBytes($randBytes)
      $randHex = ([BitConverter]::ToString($randBytes) -replace '-', '').ToLowerInvariant()
      $tmp = "$target.$PID.$seq.$randHex.tmp"
      $created = $false
      $tfs = $null
      try {
        $tfs = [System.IO.File]::Open(
          $tmp,
          [System.IO.FileMode]::CreateNew,
          [System.IO.FileAccess]::Write,
          [System.IO.FileShare]::None
        )
        $created = $true
        $tfs.Write($payload, 0, $payload.Length)
        $tfs.Flush($true)
        $tfs.Dispose()
        $tfs = $null
        for ($attempt = 0; $attempt -le 10; $attempt++) {
          try {
            if ([System.IO.File]::Exists($target)) {
              [System.IO.File]::Replace($tmp, $target, [NullString]::Value)
            } else {
              [System.IO.File]::Move($tmp, $target)
            }
            $created = $false
            break
          } catch {
            if ($attempt -eq 10) { throw }
            Start-Sleep -Milliseconds (10 * ($attempt + 1))
          }
        }
        [Console]::Out.WriteLine("$reqId\`tOK")
        [Console]::Out.Flush()
      } catch {
        if ($tfs -ne $null) { try { $tfs.Dispose() } catch {} }
        if ($created) {
          try { if ([System.IO.File]::Exists($tmp)) { [System.IO.File]::Delete($tmp) } } catch {}
        }
        $msg = ($_.Exception.Message -replace '[\\r\\n]+', ' ')
        [Console]::Out.WriteLine("$reqId\`tERR\`t$msg")
        [Console]::Out.Flush()
      }
    } elseif ($cmd -eq "REMOVE_DISCOVERY") {
      if ($parts.Length -ne 4 -or [string]::IsNullOrEmpty($parts[2]) -or [string]::IsNullOrEmpty($parts[3])) {
        [Console]::Out.WriteLine("$reqId\`tERR\`tinvalid remove command")
        [Console]::Out.Flush()
        continue
      }
      $target = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[2]))
      $expected = $parts[3]
      try {
        if ([System.IO.File]::Exists($target)) {
          $raw = [System.IO.File]::ReadAllText($target, [System.Text.Encoding]::UTF8)
          $parsed = $null
          try { $parsed = $raw | ConvertFrom-Json } catch {}
          if ($parsed -ne $null -and $parsed.secret -is [string] -and $parsed.secret -ceq $expected) {
            [System.IO.File]::Delete($target)
          }
        }
        [Console]::Out.WriteLine("$reqId\`tOK")
        [Console]::Out.Flush()
      } catch {
        $msg = ($_.Exception.Message -replace '[\\r\\n]+', ' ')
        [Console]::Out.WriteLine("$reqId\`tERR\`t$msg")
        [Console]::Out.Flush()
      }
    } else {
      [Console]::Out.WriteLine("$reqId\`tERR\`tunknown command")
      [Console]::Out.Flush()
    }
  }
} finally {
  if ($acquired -and $fs -ne $null) {
    try { $fs.SetLength(0) } catch {}
    try { $fs.Unlock($LockOffset, $LockLength) } catch {}
  }
  if ($fs -ne $null) { $fs.Dispose() }
  if ($rng -ne $null) { $rng.Dispose() }
}
`;

export const FLOCK_SH_LOCK_SCRIPT = `
trap "" INT TERM HUP
printf "%s" "$2" > "$1"
printf "LOCKED\\n"
tab=$(printf "\\t")
cr=$(printf "\\r")
decode_b64() {
  if printf "%s" "$1" | base64 -d 2>/dev/null; then
    return 0
  fi
  printf "%s" "$1" | base64 -D 2>/dev/null
}
while IFS= read -r line; do
  line=\${line%"$cr"}
  req_id=\${line%%"$tab"*}
  case "$req_id" in
    ""|0*|*[!0-9]*)
      printf "0\\tERR\\tinvalid request\\n"
      continue
      ;;
  esac
  if [ "$req_id" = "$line" ]; then
    printf "0\\tERR\\tinvalid request\\n"
    continue
  fi
  rest=\${line#*"$tab"}
  cmd=\${rest%%"$tab"*}
  args=""
  if [ "$cmd" != "$rest" ]; then
    args=\${rest#*"$tab"}
  fi
  case "$cmd" in
    PING)
      if [ -n "$args" ]; then
        printf "%s\\tERR\\tinvalid ping command\\n" "$req_id"
      else
        printf "%s\\tPONG\\n" "$req_id"
      fi
      ;;
    PUBLISH_DISCOVERY)
      path_b64=\${args%%"$tab"*}
      payload_b64=\${args#*"$tab"}
      if [ "$path_b64" = "$args" ] || [ -z "$path_b64" ] || [ -z "$payload_b64" ]; then
        printf "%s\\tERR\\tinvalid publish command\\n" "$req_id"
        continue
      fi
      case "$payload_b64" in
        *"$tab"*)
          printf "%s\\tERR\\tinvalid publish command\\n" "$req_id"
          continue
          ;;
      esac
      target=$(decode_b64 "$path_b64")
      if [ -z "$target" ]; then
        printf "%s\\tERR\\tinvalid target path\\n" "$req_id"
        continue
      fi
      tmp=$(umask 077 && mktemp "\${target}.XXXXXX") || {
        printf "%s\\tERR\\tmktemp failed\\n" "$req_id"
        continue
      }
      if decode_b64 "$payload_b64" > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$target"; then
        printf "%s\\tOK\\n" "$req_id"
      else
        rm -f "$tmp"
        printf "%s\\tERR\\tpublish failed\\n" "$req_id"
      fi
      ;;
    REMOVE_DISCOVERY)
      path_b64=\${args%%"$tab"*}
      expected=\${args#*"$tab"}
      if [ "$path_b64" = "$args" ] || [ -z "$path_b64" ] || [ -z "$expected" ]; then
        printf "%s\\tERR\\tinvalid remove command\\n" "$req_id"
        continue
      fi
      case "$expected" in
        *[!0-9a-fA-F]*)
          printf "%s\\tERR\\tinvalid secret\\n" "$req_id"
          continue
          ;;
      esac
      target=$(decode_b64 "$path_b64")
      if [ -z "$target" ]; then
        printf "%s\\tERR\\tinvalid target path\\n" "$req_id"
        continue
      fi
      if [ -f "$target" ]; then
        stored=$(tr -d '\\r\\n' < "$target" | sed -n 's/.*"secret"[[:space:]]*:[[:space:]]*"\\([0-9a-fA-F]*\\)".*/\\1/p')
        if [ -n "$stored" ] && [ "$stored" = "$expected" ]; then
          if ! rm -f "$target"; then
            printf "%s\\tERR\\tremove failed\\n" "$req_id"
            continue
          fi
        fi
      fi
      printf "%s\\tOK\\n" "$req_id"
      ;;
    *)
      printf "%s\\tERR\\tunknown command\\n" "$req_id"
      ;;
  esac
done
: > "$1"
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

export function buildFlockLockSpawnSpec(
  lockPath: string,
  metadata: string
): SpawnSpec {
  return {
    command: "flock",
    args: ["-n", lockPath, "sh", "-c", FLOCK_SH_LOCK_SCRIPT, "_", lockPath, metadata],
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
  candidates.push(buildFlockLockSpawnSpec(lockPath, metadata));
  return candidates;
}

/**
 * Synchronously detect whether a POSIX helper PID has exited or become a zombie
 * (where `process.kill(pid, 0)` still succeeds until Node reaps it via `waitpid`).
 */
function isPosixProcessZombieOrGoneSync(pid: number): boolean {
  if (process.platform === "win32") return false;
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const rparen = stat.lastIndexOf(")");
      if (rparen !== -1) {
        const state = stat.slice(rparen + 1).trimStart()[0];
        if (state === "Z" || state === "X" || state === "x") {
          return true;
        }
      }
      return false;
    } catch (err) {
      return isErrnoCode(err, "ENOENT", "ESRCH");
    }
  }
  const psPath = existsSync("/bin/ps") ? "/bin/ps" : "ps";
  const res = spawnSync(psPath, ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 1_000
  });
  if (res.error) return false;
  if (res.status !== 0) return true;
  const state = (res.stdout ?? "").trim();
  return state.length === 0 || state.startsWith("Z");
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
      let channelRetired = false;
      let nextRpcId = 0;
      const defaultRpcTimeoutMs = options.rpcTimeoutMs ?? 5_000;
      let rpcBuffer = attempt.remainderStdout;
      let rpcQueue: Promise<void> = Promise.resolve();
      const pendingReplies = new Map<
        number,
        {
          resolve: (line: string) => void;
          reject: (err: Error) => void;
        }
      >();

      const failPendingReplies = (reason: string): void => {
        const err = new Error(reason);
        const entries = [...pendingReplies.values()];
        pendingReplies.clear();
        for (const entry of entries) {
          entry.reject(err);
        }
      };

      const markLost = (reason: string, terminateHelper = false): void => {
        channelRetired = true;
        if (released || lost) {
          failPendingReplies(reason);
          return;
        }
        lost = true;
        inProcessLocks.delete(lockPath);
        failPendingReplies(reason);
        if (terminateHelper && child.exitCode === null && child.signalCode === null) {
          try {
            child.stdin?.end();
          } catch {
            // ignore
          }
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
        options.onLost?.(reason);
      };

      const drainRpcLines = (): void => {
        while (true) {
          const newline = rpcBuffer.indexOf("\n");
          if (newline === -1) break;
          const line = rpcBuffer.slice(0, newline).trimEnd();
          rpcBuffer = rpcBuffer.slice(newline + 1);
          if (channelRetired) continue;
          const tabIdx = line.indexOf("\t");
          if (tabIdx === -1) {
            markLost(`${lockFileName} helper emitted untagged RPC reply: ${line}`, true);
            return;
          }
          const reqId = Number(line.slice(0, tabIdx));
          const body = line.slice(tabIdx + 1);
          if (!Number.isInteger(reqId) || reqId <= 0) {
            markLost(`${lockFileName} helper emitted invalid RPC id: ${line}`, true);
            return;
          }
          const waiter = pendingReplies.get(reqId);
          if (waiter) {
            pendingReplies.delete(reqId);
            waiter.resolve(body);
          }
        }
      };

      const handleUnexpectedExit = (
        code: number | null,
        signal: NodeJS.Signals | null
      ) => {
        const detail = signal
          ? `signal ${signal}`
          : `code ${code ?? "unknown"}`;
        markLost(`${lockFileName} helper exited unexpectedly (${detail})`, false);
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

      const isPipeAliveFast = (): boolean =>
        !released &&
        !lost &&
        !channelRetired &&
        child.exitCode === null &&
        child.signalCode === null &&
        Boolean(child.stdin) &&
        !child.stdin!.destroyed &&
        !child.stdin!.writableEnded &&
        Boolean(child.stdout) &&
        !child.stdout!.destroyed &&
        !child.stdout!.readableEnded;

      const isAliveSync = (): boolean => {
        if (!isPipeAliveFast()) {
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
          if (isPosixProcessZombieOrGoneSync(child.pid)) {
            handleUnexpectedExit(null, null);
            return false;
          }
        }
        return true;
      };

      const sendRpc = (
        commandLine: string,
        timeoutMs = defaultRpcTimeoutMs
      ): Promise<string> => {
        const run = (): Promise<string> =>
          new Promise<string>((resolveReply, rejectReply) => {
            if (!isPipeAliveFast() || !child.stdin) {
              rejectReply(new Error(`${lockFileName} helper is no longer alive`));
              return;
            }
            const reqId = (nextRpcId += 1);
            let settled = false;
            child.ref();
            refChildStreams(child);
            const cleanupRef = () => {
              if (!released && !lost && child.exitCode === null && child.signalCode === null) {
                child.unref();
                unrefChildStreams(child);
              }
            };
            const timer = setTimeout(() => {
              if (settled) return;
              settled = true;
              pendingReplies.delete(reqId);
              cleanupRef();
              const timeoutReason = `${lockFileName} helper timed out handling command ${reqId}`;
              // Retire/invalidate the channel and treat lock ownership as lost
              // so a delayed reply can never satisfy a subsequent request (A1R3-14).
              markLost(timeoutReason, true);
              rejectReply(new Error(timeoutReason));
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
            pendingReplies.set(reqId, entry);
            drainRpcLines();
            if (settled) return;
            try {
              child.stdin.write(`${reqId}\t${commandLine}\n`, (writeErr) => {
                if (writeErr) {
                  pendingReplies.delete(reqId);
                  handleUnexpectedExit(child.exitCode, child.signalCode);
                  entry.reject(
                    new Error(`${lockFileName} helper write failed: ${writeErr.message}`)
                  );
                }
              });
            } catch (err) {
              pendingReplies.delete(reqId);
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

      const verifyAlive = async (): Promise<boolean> => {
        if (!isPipeAliveFast()) {
          if (!released && !lost) {
            markLost(`${lockFileName} helper is no longer alive`, false);
          }
          return false;
        }
        try {
          const reply = await sendRpc("PING");
          if (reply === "PONG" && isPipeAliveFast()) {
            return true;
          }
          if (!released && !lost) {
            markLost(`${lockFileName} helper failed PING liveness check`, false);
          }
          return false;
        } catch (err) {
          if (!released && !lost) {
            markLost(
              err instanceof Error ? err.message : `${lockFileName} helper PING failed`,
              false
            );
          }
          return false;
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
          verifyAlive,
          ping: verifyAlive,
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
            if (
              channelRetired ||
              !isAliveSync() ||
              !child.stdin ||
              child.stdin.destroyed ||
              child.stdin.writableEnded
            ) {
              return;
            }
            const reqId = (nextRpcId += 1);
            const pathB64 = Buffer.from(targetPath, "utf8").toString("base64");
            try {
              child.stdin.write(`${reqId}\tREMOVE_DISCOVERY\t${pathB64}\t${expectedSecret}\n`);
            } catch {
              // ignore best-effort write errors on exit
            }
          },
          async release() {
            if (released) return;
            released = true;
            channelRetired = true;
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
