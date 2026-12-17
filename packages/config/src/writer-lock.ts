/**
 * Cross-process single-writer OS advisory lock (`<dbDir>/writer.lock`).
 *
 * Uses kernel `flock(LOCK_EX | LOCK_NB)` on POSIX (interoperable with C++
 * `native/documents/src/writer_lock.cpp`) and `FileStream.Lock` / Win32
 * byte-range locking on Windows. Because the lock is held by a dedicated
 * child process blocked on its stdin pipe, any crash or `SIGKILL` of the
 * parent immediately closes the pipe and lets the OS release the lock.
 */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
  type Stats
} from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join, win32 } from "node:path";
import { z } from "zod";
import { isErrnoCode, isNonNullObject, isString, isThenable } from "./predicates.js";
import {
  ALLOWED_LOCK_FILE_NAMES,
  RESERVED_DB_CONTROL_FILES,
  ReservedDbPathError,
  SERVER_INSTANCE_FILE,
  SERVER_INSTANCE_LOCK_FILE,
  WRITER_LOCK_FILE,
  assertNoEmbeddedNul,
  assertNoOuterWhitespace,
  classifySqliteTarget,
  resolvePathFollowingSymlinks,
  validateSqliteDbPath,
  type ClassifySqliteTargetDeps,
  type ResolveSqlitePathDeps,
  type SqliteTarget
} from "./sqlite-target.js";

export {
  ALLOWED_LOCK_FILE_NAMES,
  RESERVED_DB_CONTROL_FILES,
  ReservedDbPathError,
  SERVER_INSTANCE_FILE,
  SERVER_INSTANCE_LOCK_FILE,
  WRITER_LOCK_FILE,
  classifySqliteTarget,
  resolvePathFollowingSymlinks,
  validateSqliteDbPath,
  type ClassifySqliteTargetDeps,
  type ResolveSqlitePathDeps,
  type SqliteTarget
};

function resolveAllowedLockFileName(lockFileName?: string): string {
  const resolved = lockFileName ?? WRITER_LOCK_FILE;
  if (!ALLOWED_LOCK_FILE_NAMES.has(resolved)) {
    throw new Error(
      `Unsupported lockFileName "${resolved}". Allowed lock filenames: ${[...ALLOWED_LOCK_FILE_NAMES].join(", ")}.`
    );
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

  // Enumerate actual directory entries and case-fold against reserved control
  // filenames so a dangling symlink with mixed/upper casing (e.g.
  // `SERVER.INSTANCE.JSON`) on case-sensitive Linux/storage is still rejected
  // (`A1R4-15`).
  const candidateControlNames = new Set<string>(RESERVED_DB_CONTROL_FILES);
  try {
    for (const entry of readdirSync(dbDir)) {
      if (RESERVED_DB_CONTROL_FILES.has(entry.toLowerCase())) {
        candidateControlNames.add(entry);
      }
    }
  } catch (err) {
    // Only ignore ENOENT (confirmed missing directory); propagate EACCES/EPERM
    // and other errors so unlistable directories cannot bypass dangling-link
    // checks (`A1R5-14`).
    if (!isErrnoCode(err, "ENOENT")) {
      throw err;
    }
  }

  for (const controlFile of candidateControlNames) {
    const controlPath = join(dbDir, controlFile);
    let controlLstat: Stats;
    try {
      controlLstat = lstatSync(controlPath);
    } catch {
      continue;
    }

    // Reserved lock and discovery control files must NEVER be symlinks
    // (including dangling symlinks in any casing, A1R3-18 / A1R4-15).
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

/** {@link WriterLockMetadata} while it is being assembled field by field. */
type WriterLockMetadataDraft = { -readonly [K in keyof WriterLockMetadata]: WriterLockMetadata[K] };

/** A holder text field: kept trimmed when it carries content, dropped otherwise. */
const WriterLockHolderText = z.string().trim().min(1).optional().catch(undefined);

/**
 * The holder record a lock file carries. Each field is judged on its own: an
 * invalid field is dropped, and the rest of the record still counts.
 */
const WriterLockHolderRecord = z.object({
  pid: z
    .number()
    .refine((pid) => Number.isInteger(pid) && pid > 0)
    .optional()
    .catch(undefined),
  instanceId: WriterLockHolderText,
  appName: WriterLockHolderText,
  acquiredAt: WriterLockHolderText
});

function decodeJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

export function parseWriterLockHolder(
  raw?: string | null
): WriterLockMetadata | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const decoded = decodeJson(trimmed);
  if (!decoded.ok) return undefined;
  const parsed = WriterLockHolderRecord.safeParse(decoded.value);
  if (!parsed.success) return undefined;
  const { pid, instanceId, appName, acquiredAt } = parsed.data;
  if (pid === undefined && instanceId === undefined && appName === undefined && acquiredAt === undefined) {
    return undefined;
  }
  const holder: WriterLockMetadataDraft = {};
  if (pid !== undefined) holder.pid = pid;
  if (instanceId !== undefined) holder.instanceId = instanceId;
  if (appName !== undefined) holder.appName = appName;
  if (acquiredAt !== undefined) holder.acquiredAt = acquiredAt;
  return holder;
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
        : isString(holder)
          ? parseWriterLockHolder(holder)
          : (holder ?? readWriterLockHolder(lockPath));
    super(formatWriterLockBusyMessage(resolvedHolder));
    this.name = "WriterLockBusyError";
    this.lockPath = lockPath;
    this.holder = resolvedHolder;
  }
}

export class WriterLockRpcTimeoutError extends Error {
  readonly timedOut = true;
  readonly lockFileName: string;
  readonly requestId: number;

  constructor(lockFileName: string, requestId: number) {
    super(`${lockFileName} helper timed out handling command ${requestId}`);
    this.name = "WriterLockRpcTimeoutError";
    this.lockFileName = lockFileName;
    this.requestId = requestId;
  }
}

export interface PublishDiscoveryOptions {
  /**
   * Optional unique hex attempt identifier (`16..64` hex chars) embedded into
   * the helper's temporary filename prefix so timed-out publish reconciliation
   * can safely remove only this attempt's orphan temp file (`A1R4-8`).
   */
  readonly attemptId?: string;
}

/**
 * Temp filename prefix used by lock helpers when `publishDiscovery` is called
 * with an `attemptId` (`A1R4-8`).
 */
export function discoveryAttemptTempPrefix(attemptId: string): string {
  return `${SERVER_INSTANCE_FILE}.attempt-${attemptId}.`;
}

export interface WriterLockLossControl {
  /**
   * Forcefully terminate (`SIGKILL`) any still-live lock helper and await
   * confirmed process exit so stopped helpers (`SIGSTOP`) cannot continue
   * holding `writer.lock` past parent exit (`A1R5-6`).
   */
  terminateLostHelper(): Promise<void>;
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
  publishDiscovery(
    payloadJson: string,
    options?: PublishDiscoveryOptions
  ): Promise<void>;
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
  /**
   * Forcefully terminate (`SIGKILL`) a lost/unresponsive lock helper and wait
   * for confirmed exit (`A1R5-6`). Call only AFTER all writers have closed SQLite.
   */
  terminateLostHelper(): Promise<void>;
  release(): Promise<void>;
}

export interface TryAcquireWriterLockOptions {
  instanceId?: string;
  appName?: string;
  /** Lock filename inside `dbDir` (defaults to `writer.lock`). */
  lockFileName?: string;
  /** Timeout for helper RPC commands (`PING`, discovery publish/remove), in ms. */
  rpcTimeoutMs?: number;
  /**
   * Invoked if the lock helper exits unexpectedly or loses RPC liveness before
   * `release()` is called. May return a Promise: when a still-live helper is
   * being retired after an RPC timeout, the helper is terminated only AFTER
   * `onLost` resolves (or when `control.terminateLostHelper()` is explicitly
   * awaited after closing SQLite) so writers can finish closing SQLite while
   * `writer.lock` remains held (`A1R4-7`, `A1R5-6`).
   */
  onLost?: (reason: string, control?: WriterLockLossControl) => void | Promise<void>;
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

export const PERL_LOCK_SCRIPT = `
use strict;
use warnings;
use B ();
use Errno;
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
  my $errno = $! + 0;
  my $is_busy = $!{EAGAIN} || $!{EWOULDBLOCK};
  my $errmsg = "$!";
  select((select(STDOUT), $| = 1)[0]);
  if ($is_busy) {
    local $/;
    my $holder = <$fh>;
    $holder = "" unless defined $holder;
    $holder =~ s/[\\r\\n]+/ /g;
    print STDOUT "BUSY\\t$holder\\n";
    close($fh);
    exit 0;
  }
  $errmsg =~ s/[\\r\\n]+/ /g;
  print STDOUT "ERR\\t$errmsg\\n";
  close($fh);
  exit 1;
}
truncate($fh, 0);
sysseek($fh, 0, 0);
syswrite($fh, $meta);
select((select(STDOUT), $| = 1)[0]);
print STDOUT "LOCKED\\n";
my $seq = 0;
while (my $line = <STDIN>) {
  $line =~ s/[\\r\\n]+$//;
  my ($req_id, $cmd, $arg1, $arg2, $arg3) = split(/\\t/, $line, 5);
  if (!defined($req_id) || $req_id !~ /^[1-9][0-9]*$/ || !defined($cmd)) {
    print STDOUT "0\\tERR\\tinvalid request\\n";
    next;
  }
  if ($cmd eq 'PING' && !defined($arg1)) {
    print STDOUT "$req_id\\tPONG\\n";
  } elsif ($cmd eq 'PUBLISH_DISCOVERY' && defined($arg1) && defined($arg2) && $arg1 ne '' && $arg2 ne '' && (!defined($arg3) || $arg3 =~ /^[0-9a-fA-F]{16,64}$/)) {
    my $target = decode_base64($arg1);
    my $payload = decode_base64($arg2);
    $seq++;
    my $tmp;
    if (defined($arg3) && $arg3 ne '') {
      $tmp = "$target.attempt-$arg3.$$.$seq.tmp";
    } else {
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
      $tmp = "$target.$$.$seq.$rand_hex.tmp";
    }
    my $created = 0;
    my $ok = eval {
      die "target is a directory" if !-l $target && -d $target;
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
  } elsif ($cmd eq 'REMOVE_DISCOVERY' && defined($arg1) && defined($arg2) && !defined($arg3) && $arg1 ne '' && $arg2 =~ /^[0-9a-fA-F]+$/) {
    my $target = decode_base64($arg1);
    my $expected = $arg2;
    my $ok = eval {
      if (open(my $rfh, '<:raw', $target)) {
        local $/;
        my $raw = <$rfh>;
        close($rfh);
        if (defined $raw) {
          my $decoded = eval { JSON::PP->new->utf8->allow_bignum->decode($raw) };
          if (ref($decoded) eq 'HASH' && exists($decoded->{secret}) && defined($decoded->{secret}) && !ref($decoded->{secret})) {
            my $flags = B::svref_2object(\\$decoded->{secret})->FLAGS;
            if (($flags & B::SVf_POK) && !($flags & (B::SVf_IOK | B::SVf_NOK))) {
              my $a = $decoded->{secret};
              utf8::encode($a);
              my $b = $expected;
              utf8::encode($b);
              if (length($a) == length($b)) {
                my $diff = 0;
                for (my $i = 0; $i < length($a); $i++) {
                  $diff |= ord(substr($a, $i, 1)) ^ ord(substr($b, $i, 1));
                }
                if ($diff == 0) {
                  unlink($target) or ($!{ENOENT} or die "unlink: $!");
                }
              }
            }
          }
        }
      } else {
        die "open: $!" unless $!{ENOENT};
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
            if len(parts) not in (4, 5) or not parts[2] or not parts[3]:
                sys.stdout.write(f"{req_id}\\tERR\\tinvalid publish command\\n")
                sys.stdout.flush()
                continue
            attempt_id = parts[4] if len(parts) == 5 else ""
            if attempt_id and (len(attempt_id) < 16 or len(attempt_id) > 64 or any(c not in "0123456789abcdefABCDEF" for c in attempt_id)):
                sys.stdout.write(f"{req_id}\\tERR\\tinvalid attempt id\\n")
                sys.stdout.flush()
                continue
            target = os.fsdecode(base64.b64decode(parts[2]))
            payload = base64.b64decode(parts[3])
            seq += 1
            if attempt_id:
                tmp = f"{target}.attempt-{attempt_id}.{os.getpid()}.{seq}.tmp"
            else:
                rand_hex = os.urandom(16).hex()
                tmp = f"{target}.{os.getpid()}.{seq}.{rand_hex}.tmp"
            created = False
            try:
                if os.path.isdir(target) and not os.path.islink(target):
                    raise IsADirectoryError("target is a directory")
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
                try:
                    with open(target, "rb") as rfh:
                        raw = rfh.read()
                except FileNotFoundError:
                    raw = None
                if raw is not None:
                    try:
                        def _reject_json_constant(_c):
                            raise ValueError("invalid JSON constant")
                        decoded = json.loads(raw.decode("utf-8"), parse_constant=_reject_json_constant)
                    except Exception:
                        decoded = None
                    if isinstance(decoded, dict) and isinstance(decoded.get("secret"), str) and hmac.compare_digest(decoded["secret"].encode("utf-8"), expected.encode("utf-8")):
                        try:
                            os.unlink(target)
                        except FileNotFoundError:
                            pass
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
function Read-JsonWs($st) {
  while ($st.i -lt $st.n) {
    $c = [int]$st.s[$st.i]
    if ($c -eq 32 -or $c -eq 9 -or $c -eq 10 -or $c -eq 13) { $st.i++ } else { break }
  }
}
function Read-JsonString($st) {
  if ($st.i -ge $st.n -or [int]$st.s[$st.i] -ne 34) { throw "expected string" }
  $st.i++
  $sb = New-Object System.Text.StringBuilder
  while ($st.i -lt $st.n) {
    $ch = $st.s[$st.i]
    $code = [int]$ch
    $st.i++
    if ($code -eq 34) { return $sb.ToString() }
    if ($code -lt 32) { throw "unescaped control" }
    if ($code -eq 92) {
      if ($st.i -ge $st.n) { throw "unterminated escape" }
      $esc = [int]$st.s[$st.i]
      $st.i++
      if ($esc -eq 34) { $null = $sb.Append([char]34) }
      elseif ($esc -eq 92) { $null = $sb.Append([char]92) }
      elseif ($esc -eq 47) { $null = $sb.Append([char]47) }
      elseif ($esc -eq 98) { $null = $sb.Append([char]8) }
      elseif ($esc -eq 102) { $null = $sb.Append([char]12) }
      elseif ($esc -eq 110) { $null = $sb.Append([char]10) }
      elseif ($esc -eq 114) { $null = $sb.Append([char]13) }
      elseif ($esc -eq 116) { $null = $sb.Append([char]9) }
      elseif ($esc -eq 117) {
        if (($st.i + 4) -gt $st.n) { throw "short unicode escape" }
        $hex = $st.s.Substring($st.i, 4)
        for ($k = 0; $k -lt 4; $k++) {
          $hc = [int]$hex[$k]
          if (-not (($hc -ge 48 -and $hc -le 57) -or ($hc -ge 65 -and $hc -le 70) -or ($hc -ge 97 -and $hc -le 102))) { throw "bad unicode escape" }
        }
        $st.i += 4
        $null = $sb.Append([char][Convert]::ToInt32($hex, 16))
      } else {
        throw "invalid escape"
      }
    } else {
      $null = $sb.Append($ch)
    }
  }
  throw "unterminated string"
}
function Read-JsonNumber($st) {
  $start = $st.i
  if ($st.i -lt $st.n -and [int]$st.s[$st.i] -eq 45) { $st.i++ }
  if ($st.i -ge $st.n) { throw "bad number" }
  $c = [int]$st.s[$st.i]
  if ($c -eq 48) {
    $st.i++
    if ($st.i -lt $st.n) {
      $next = [int]$st.s[$st.i]
      if ($next -ge 48 -and $next -le 57) { throw "leading zero" }
    }
  } elseif ($c -ge 49 -and $c -le 57) {
    $st.i++
    while ($st.i -lt $st.n) {
      $d = [int]$st.s[$st.i]
      if ($d -ge 48 -and $d -le 57) { $st.i++ } else { break }
    }
  } else {
    throw "bad number"
  }
  if ($st.i -lt $st.n -and [int]$st.s[$st.i] -eq 46) {
    $st.i++
    $frac = 0
    while ($st.i -lt $st.n) {
      $d = [int]$st.s[$st.i]
      if ($d -ge 48 -and $d -le 57) { $st.i++; $frac++ } else { break }
    }
    if ($frac -eq 0) { throw "bad fraction" }
  }
  if ($st.i -lt $st.n -and ([int]$st.s[$st.i] -eq 101 -or [int]$st.s[$st.i] -eq 69)) {
    $st.i++
    if ($st.i -lt $st.n -and ([int]$st.s[$st.i] -eq 43 -or [int]$st.s[$st.i] -eq 45)) { $st.i++ }
    $exp = 0
    while ($st.i -lt $st.n) {
      $d = [int]$st.s[$st.i]
      if ($d -ge 48 -and $d -le 57) { $st.i++; $exp++ } else { break }
    }
    if ($exp -eq 0) { throw "bad exponent" }
  }
  if ($st.i -eq $start) { throw "empty number" }
}
function Read-JsonValue($st) {
  Read-JsonWs $st
  if ($st.i -ge $st.n) { throw "unexpected eof" }
  $c = [int]$st.s[$st.i]
  if ($c -eq 34) {
    $val = Read-JsonString $st
    return @{ kind = 'string'; value = $val }
  } elseif ($c -eq 123) {
    if ($st.d -ge 64) { throw "max depth" }
    $st.d++
    $st.i++
    Read-JsonWs $st
    if ($st.i -lt $st.n -and [int]$st.s[$st.i] -eq 125) {
      $st.i++
      $st.d--
      return @{ kind = 'object'; secret = $null }
    }
    $foundSecret = $null
    while ($true) {
      Read-JsonWs $st
      $key = Read-JsonString $st
      Read-JsonWs $st
      if ($st.i -ge $st.n -or [int]$st.s[$st.i] -ne 58) { throw "expected colon" }
      $st.i++
      $val = Read-JsonValue $st
      if ($st.d -eq 1 -and [string]::Equals($key, 'secret', [System.StringComparison]::Ordinal)) {
        if ($val.kind -eq 'string') { $foundSecret = $val.value } else { $foundSecret = $null }
      }
      Read-JsonWs $st
      if ($st.i -ge $st.n) { throw "unterminated object" }
      $sep = [int]$st.s[$st.i]
      if ($sep -eq 44) {
        $st.i++
        continue
      } elseif ($sep -eq 125) {
        $st.i++
        break
      } else {
        throw "expected comma or brace"
      }
    }
    $st.d--
    return @{ kind = 'object'; secret = $foundSecret }
  } elseif ($c -eq 91) {
    if ($st.d -ge 64) { throw "max depth" }
    $st.d++
    $st.i++
    Read-JsonWs $st
    if ($st.i -lt $st.n -and [int]$st.s[$st.i] -eq 93) {
      $st.i++
      $st.d--
      return @{ kind = 'array' }
    }
    while ($true) {
      $null = Read-JsonValue $st
      Read-JsonWs $st
      if ($st.i -ge $st.n) { throw "unterminated array" }
      $sep = [int]$st.s[$st.i]
      if ($sep -eq 44) {
        $st.i++
        continue
      } elseif ($sep -eq 93) {
        $st.i++
        break
      } else {
        throw "expected comma or bracket"
      }
    }
    $st.d--
    return @{ kind = 'array' }
  } elseif ($c -eq 116) {
    if (($st.i + 4) -gt $st.n -or [string]::CompareOrdinal($st.s, $st.i, 'true', 0, 4) -ne 0) { throw "bad literal" }
    $st.i += 4
    return @{ kind = 'bool' }
  } elseif ($c -eq 102) {
    if (($st.i + 5) -gt $st.n -or [string]::CompareOrdinal($st.s, $st.i, 'false', 0, 5) -ne 0) { throw "bad literal" }
    $st.i += 5
    return @{ kind = 'bool' }
  } elseif ($c -eq 110) {
    if (($st.i + 4) -gt $st.n -or [string]::CompareOrdinal($st.s, $st.i, 'null', 0, 4) -ne 0) { throw "bad literal" }
    $st.i += 4
    return @{ kind = 'null' }
  } elseif ($c -eq 45 -or ($c -ge 48 -and $c -le 57)) {
    Read-JsonNumber $st
    return @{ kind = 'number' }
  } else {
    throw "unexpected token"
  }
}
function Get-StrictJsonSecret([string]$text) {
  $st = @{ s = $text; i = 0; n = $text.Length; d = 0 }
  $root = Read-JsonValue $st
  Read-JsonWs $st
  if ($st.i -ne $st.n) { throw "trailing tokens" }
  if ($root.kind -eq 'object') { return $root.secret }
  return $null
}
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
      if (($parts.Length -ne 4 -and $parts.Length -ne 5) -or [string]::IsNullOrEmpty($parts[2]) -or [string]::IsNullOrEmpty($parts[3])) {
        [Console]::Out.WriteLine("$reqId\`tERR\`tinvalid publish command")
        [Console]::Out.Flush()
        continue
      }
      $attemptId = ""
      if ($parts.Length -eq 5) {
        $attemptId = $parts[4]
        if ($attemptId -notmatch '^[0-9a-fA-F]{16,64}$') {
          [Console]::Out.WriteLine("$reqId\`tERR\`tinvalid attempt id")
          [Console]::Out.Flush()
          continue
        }
      }
      $target = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[2]))
      $payload = [Convert]::FromBase64String($parts[3])
      $seq++
      if ($attemptId -ne "") {
        $tmp = "$target.attempt-$attemptId.$PID.$seq.tmp"
      } else {
        $randBytes = New-Object byte[] 16
        $rng.GetBytes($randBytes)
        $randHex = ([BitConverter]::ToString($randBytes) -replace '-', '').ToLowerInvariant()
        $tmp = "$target.$PID.$seq.$randHex.tmp"
      }
      $created = $false
      $tfs = $null
      try {
        if ([System.IO.Directory]::Exists($target)) {
          throw "target is a directory"
        }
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
        $raw = $null
        try {
          $raw = [System.IO.File]::ReadAllText($target, [System.Text.Encoding]::UTF8)
        } catch [System.IO.FileNotFoundException] {
          $raw = $null
        } catch [System.IO.DirectoryNotFoundException] {
          $raw = $null
        }
        if ($raw -ne $null) {
          $secretVal = $null
          try {
            if (([System.Management.Automation.PSTypeName]'System.Text.Json.JsonDocument').Type -ne $null) {
              $doc = [System.Text.Json.JsonDocument]::Parse($raw)
              try {
                if ($doc.RootElement.ValueKind -eq [System.Text.Json.JsonValueKind]::Object) {
                  foreach ($prop in $doc.RootElement.EnumerateObject()) {
                    if ($prop.NameEquals('secret')) {
                      if ($prop.Value.ValueKind -eq [System.Text.Json.JsonValueKind]::String) {
                        $secretVal = $prop.Value.GetString()
                      } else {
                        $secretVal = $null
                      }
                    }
                  }
                }
              } finally {
                $doc.Dispose()
              }
            } else {
              $secretVal = Get-StrictJsonSecret $raw
            }
          } catch {}
          if ($secretVal -ne $null) {
            $a = [System.Text.Encoding]::UTF8.GetBytes($secretVal)
            $b = [System.Text.Encoding]::UTF8.GetBytes($expected)
            if ($a.Length -eq $b.Length) {
              $diff = 0
              for ($i = 0; $i -lt $a.Length; $i++) {
                $diff = $diff -bor ($a[$i] -bxor $b[$i])
              }
              if ($diff -eq 0) {
                try {
                  [System.IO.File]::Delete($target)
                } catch [System.IO.FileNotFoundException] {
                } catch [System.IO.DirectoryNotFoundException] {
                }
              }
            }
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

/**
 * Node.js RPC loop executed in-place via `exec` inside the Linux `flock`
 * fallback so the EXACT SAME PID holds the locked fd 9 and processes RPC
 * commands (`A1R4-11`, `A1R4-12`).
 */
export const NODE_FLOCK_RPC_SCRIPT = `
const fs = require("node:fs");
const crypto = require("node:crypto");
const readline = require("node:readline");
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {});
}
const lockPath = process.argv[1];
const meta = process.argv[2] ?? "";
const lockFd = Number(process.env.NODETOOL_FLOCK_FD);
if (!Number.isInteger(lockFd) || lockFd < 3) {
  process.stderr.write("invalid or missing NODETOOL_FLOCK_FD\\n");
  process.exit(2);
}
let fdStat;
let pathStat;
try {
  fdStat = fs.fstatSync(lockFd, { bigint: true });
  pathStat = fs.statSync(lockPath, { bigint: true });
} catch (err) {
  process.stderr.write("failed to stat lock fd or path: " + (err && err.message ? err.message : String(err)) + "\\n");
  process.exit(2);
}
if (
  !fdStat.isFile() ||
  !pathStat.isFile() ||
  fdStat.dev !== pathStat.dev ||
  fdStat.ino !== pathStat.ino
) {
  process.stderr.write("inherited lock fd does not match lock file\\n");
  process.exit(2);
}
const writeLockMeta = (content) => {
  const buf = Buffer.from(content, "utf8");
  fs.ftruncateSync(lockFd, 0);
  let off = 0;
  while (off < buf.length) {
    off += fs.writeSync(lockFd, buf, off, buf.length - off, off);
  }
  fs.fsyncSync(lockFd);
};
writeLockMeta(meta);
process.stdout.write("LOCKED\\n");
let seq = 0;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const parts = line.split("\\t");
  if (parts.length < 2 || !/^[1-9][0-9]*$/.test(parts[0])) {
    process.stdout.write("0\\tERR\\tinvalid request\\n");
    return;
  }
  const reqId = parts[0];
  const cmd = parts[1];
  if (cmd === "PING" && parts.length === 2) {
    process.stdout.write(reqId + "\\tPONG\\n");
  } else if (cmd === "PUBLISH_DISCOVERY") {
    if ((parts.length !== 4 && parts.length !== 5) || !parts[2] || !parts[3]) {
      process.stdout.write(reqId + "\\tERR\\tinvalid publish command\\n");
      return;
    }
    const attemptId = parts.length === 5 ? parts[4] : "";
    if (attemptId && !/^[0-9a-fA-F]{16,64}$/.test(attemptId)) {
      process.stdout.write(reqId + "\\tERR\\tinvalid attempt id\\n");
      return;
    }
    const target = Buffer.from(parts[2], "base64").toString("utf8");
    const payload = Buffer.from(parts[3], "base64");
    if (!target) {
      process.stdout.write(reqId + "\\tERR\\tinvalid target path\\n");
      return;
    }
    seq += 1;
    const suffix = attemptId
      ? "attempt-" + attemptId + "." + process.pid + "." + seq
      : process.pid + "." + seq + "." + crypto.randomBytes(16).toString("hex");
    const tmp = target + "." + suffix + ".tmp";
    let created = false;
    try {
      let targetIsDir = false;
      try {
        targetIsDir = fs.lstatSync(target).isDirectory();
      } catch (err) {
        if (!err || err.code !== "ENOENT") throw err;
      }
      if (targetIsDir) {
        throw new Error("target is a directory");
      }
      const tfd = fs.openSync(
        tmp,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
        0o600
      );
      created = true;
      try {
        let off = 0;
        while (off < payload.length) {
          off += fs.writeSync(tfd, payload, off, payload.length - off);
        }
        fs.fsyncSync(tfd);
      } finally {
        fs.closeSync(tfd);
      }
      fs.renameSync(tmp, target);
      created = false;
      process.stdout.write(reqId + "\\tOK\\n");
    } catch (err) {
      if (created) {
        try { fs.unlinkSync(tmp); } catch {}
      }
      const msg = String(err && err.message ? err.message : err).replace(/[\\r\\n]+/g, " ");
      process.stdout.write(reqId + "\\tERR\\t" + msg + "\\n");
    }
  } else if (cmd === "REMOVE_DISCOVERY") {
    if (parts.length !== 4 || !parts[2] || !parts[3] || !/^[0-9a-fA-F]+$/.test(parts[3])) {
      process.stdout.write(reqId + "\\tERR\\tinvalid remove command\\n");
      return;
    }
    const target = Buffer.from(parts[2], "base64").toString("utf8");
    const expected = parts[3];
    if (!target) {
      process.stdout.write(reqId + "\\tERR\\tinvalid target path\\n");
      return;
    }
    try {
      let st = null;
      try {
        st = fs.lstatSync(target);
      } catch (err) {
        if (!err || err.code !== "ENOENT") throw err;
      }
      if (st && st.isFile()) {
        const raw = fs.readFileSync(target, "utf8");
        let decoded = null;
        try { decoded = JSON.parse(raw); } catch {}
        if (
          decoded !== null &&
          typeof decoded === "object" &&
          !Array.isArray(decoded) &&
          typeof decoded.secret === "string"
        ) {
          const a = Buffer.from(decoded.secret, "utf8");
          const b = Buffer.from(expected, "utf8");
          if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
            try {
              fs.unlinkSync(target);
            } catch (unlinkErr) {
              if (!unlinkErr || unlinkErr.code !== "ENOENT") throw unlinkErr;
            }
          }
        }
      }
      process.stdout.write(reqId + "\\tOK\\n");
    } catch (err) {
      const msg = String(err && err.message ? err.message : err).replace(/[\\r\\n]+/g, " ");
      process.stdout.write(reqId + "\\tERR\\t" + msg + "\\n");
    }
  } else {
    process.stdout.write(reqId + "\\tERR\\tunknown command\\n");
  }
});
rl.on("close", () => {
  try {
    fs.ftruncateSync(lockFd, 0);
  } catch {}
  process.exit(0);
});
`;

/**
 * POSIX shell bootstrap for the Linux `flock` fallback: opens the lock file on
 * fd 9, acquires a non-blocking `flock -n -E 75 9` on that fd (distinguishing
 * lock contention from real `flock` errors like `ENOLCK`/`EOPNOTSUPP`,
 * `A1R5-17`), and `exec`s Node in place so the single PID tracked by
 * `child.pid` directly holds the locked fd and runs the JSON-safe RPC loop
 * (`A1R4-11`, `A1R4-12`, `A1R5-7`).
 */
export const FLOCK_SH_LOCK_SCRIPT = `
trap "" INT TERM HUP
command -v flock >/dev/null 2>&1 || exit 127
umask 077
exec 9<>"$1" || exit 2
flock_err=$(flock -n -E 75 9 2>&1)
flock_rc=$?
if [ "$flock_rc" -ne 0 ]; then
  if [ "$flock_rc" -eq 75 ]; then
    holder=$(head -c 4096 "$1" 2>/dev/null | tr '\\r\\n' ' ')
    printf "BUSY\\t%s\\n" "$holder"
    exit 0
  fi
  case "$flock_err" in
    *"invalid option"*|*"unrecognized option"*|*"unknown option"*|*"Usage:"*|*"usage:"*)
      flock_err=$(flock -n 9 2>&1)
      flock_rc=$?
      if [ "$flock_rc" -ne 0 ]; then
        if [ "$flock_rc" -eq 1 ] && [ -z "$flock_err" ]; then
          holder=$(head -c 4096 "$1" 2>/dev/null | tr '\\r\\n' ' ')
          printf "BUSY\\t%s\\n" "$holder"
          exit 0
        fi
        err_line=$(printf "%s" "$flock_err" | tr '\\r\\n' ' ')
        printf "ERR\\t%s\\n" "\${err_line:-flock exited $flock_rc}"
        exit "$flock_rc"
      fi
      ;;
    *)
      err_line=$(printf "%s" "$flock_err" | tr '\\r\\n' ' ')
      printf "ERR\\t%s\\n" "\${err_line:-flock exited $flock_rc}"
      exit "$flock_rc"
      ;;
  esac
fi
NODETOOL_FLOCK_FD=9 exec "$2" -e "$3" "$1" "$4"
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
  metadata: string,
  nodeExecPath: string = process.execPath
): SpawnSpec {
  return {
    command: "sh",
    args: [
      "-c",
      FLOCK_SH_LOCK_SCRIPT,
      "_",
      lockPath,
      nodeExecPath,
      NODE_FLOCK_RPC_SCRIPT,
      metadata
    ],
    detached: true
  };
}

export function buildWindowsLockSpawnSpec(
  lockPath: string,
  metadata: string
): SpawnSpec {
  // Trim indentation and blank lines so the UTF-16LE base64 -EncodedCommand
  // stays well below Windows CreateProcessW's 32,767-character command line limit.
  const compactScript = WINDOWS_POWERSHELL_SCRIPT.split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .join("\n");
  const encodedCommand = Buffer.from(compactScript, "utf16le").toString(
    "base64"
  );
  return {
    command: win32.join(
      process.env.SystemRoot || process.env.WINDIR || "C:\\Windows",
      "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
    ),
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

export interface ProcessStateCheckDeps {
  readonly platform?: NodeJS.Platform;
  readonly currentPid?: number;
  readonly existsSync?: (path: string) => boolean;
  readonly readFileSync?: (path: string, encoding: BufferEncoding) => string;
  readonly spawnSync?: typeof spawnSync;
}

/**
 * Synchronously detect whether a POSIX helper PID has exited or become a zombie
 * (where `process.kill(pid, 0)` still succeeds until Node reaps it via `waitpid`).
 *
 * On Linux, distinguishes missing `/proc` (container without mounted procfs)
 * AND host procfs mounted into a private PID namespace (`/proc/self/stat` PID
 * !== `process.pid`, `A1R5-15`) from a missing `/proc/<pid>/stat` entry so
 * mismatched/unmounted procfs falls back cleanly to child handle + signal probe
 * + RPC `ping()` instead of misclassifying a live helper as dead (`A1R4-16`).
 */
export function isPosixProcessZombieOrGoneSync(
  pid: number,
  deps: ProcessStateCheckDeps = {}
): boolean {
  const platform = deps.platform ?? process.platform;
  if (platform === "win32") return false;
  const currentPid = deps.currentPid ?? process.pid;
  const checkExists = deps.existsSync ?? existsSync;
  const readTextFile = deps.readFileSync ?? readFileSync;
  const runSpawnSync = deps.spawnSync ?? spawnSync;

  if (platform === "linux") {
    const procAvailable = checkExists("/proc") && checkExists("/proc/self/stat");
    if (procAvailable) {
      let selfStatReadable = false;
      let selfPidMatches = false;
      try {
        const selfStat = readTextFile("/proc/self/stat", "utf8");
        selfStatReadable = true;
        const firstSpace = selfStat.indexOf(" ");
        const parsedSelfPid = Number(
          firstSpace === -1 ? selfStat.trim() : selfStat.slice(0, firstSpace)
        );
        selfPidMatches = Number.isInteger(parsedSelfPid) && parsedSelfPid === currentPid;
      } catch {
        selfStatReadable = false;
      }
      if (selfStatReadable && !selfPidMatches) {
        // Host `/proc` mounted in a private PID namespace: PIDs in `/proc` (and
        // `ps`, which reads `/proc`) do not correspond to our PID namespace.
        // Fall back to child handle + signal probe + RPC `ping()` (`A1R5-15`).
        return false;
      }
      if (selfPidMatches) {
        try {
          const stat = readTextFile(`/proc/${pid}/stat`, "utf8");
          const rparen = stat.lastIndexOf(")");
          if (rparen !== -1) {
            const state = stat.slice(rparen + 1).trimStart()[0];
            if (state === "Z" || state === "X" || state === "x") {
              return true;
            }
          }
          return false;
        } catch (err) {
          if (isErrnoCode(err, "ENOENT", "ESRCH") && checkExists("/proc/self/stat")) {
            return true;
          }
          // Otherwise fall back to `ps` below.
        }
      }
    }
  }
  const psPath = checkExists("/bin/ps") ? "/bin/ps" : "ps";
  const res = runSpawnSync(psPath, ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 1_000
  });
  if (res.error) return false;
  if (res.status !== 0) {
    if (platform === "linux") {
      // On Linux without procfs, `ps` itself exits non-zero. Verify `ps` can
      // inspect our own PID before concluding `pid` is gone.
      const selfRes = runSpawnSync(psPath, ["-o", "stat=", "-p", String(currentPid)], {
        encoding: "utf8",
        timeout: 1_000
      });
      if (
        selfRes.error ||
        selfRes.status !== 0 ||
        (selfRes.stdout ?? "").trim().length === 0
      ) {
        return false;
      }
    }
    return true;
  }
  const state = (res.stdout ?? "").trim();
  return state.length === 0 || state.startsWith("Z");
}

type AttemptResult =
  | { status: "locked"; child: ChildProcess; remainderStdout: string }
  | { status: "busy"; holder?: string }
  | { status: "unavailable"; error: Error };

/** One of a helper child's stdio pipes. */
type ChildStdio = ChildProcess["stdin"] | ChildProcess["stdout"];

/** A stdio pipe backed by a socket, which can stop pinning the event loop. */
function canUnref(stream: ChildStdio): stream is NonNullable<ChildStdio> & { unref(): void } {
  return stream !== null && "unref" in stream && typeof stream.unref === "function";
}

/** A stdio pipe backed by a socket, which can pin the event loop again. */
function canRef(stream: ChildStdio): stream is NonNullable<ChildStdio> & { ref(): void } {
  return stream !== null && "ref" in stream && typeof stream.ref === "function";
}

function unrefChildStreams(child: ChildProcess): void {
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    if (canUnref(stream)) stream.unref();
  }
}

function refChildStreams(child: ChildProcess): void {
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    if (canRef(stream)) stream.ref();
  }
}

function attemptHelper(spec: SpawnSpec): Promise<AttemptResult> {
  return new Promise((resolveAttempt) => {
    let settled = false;
    const finish = (result: AttemptResult) => {
      if (settled) return;
      settled = true;
      resolveAttempt(result);
    };

    const spawnOptions: SpawnOptions = { stdio: ["pipe", "pipe", "pipe"] };
    if (spec.env !== undefined) spawnOptions.env = spec.env;
    if (spec.detached !== undefined) spawnOptions.detached = spec.detached;
    const child = spawn(spec.command, spec.args, spawnOptions);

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
      } else if (line.startsWith("ERR\t")) {
        const detail = line.slice("ERR\t".length).trim() || "helper error";
        child.stdin?.end();
        finish({
          status: "unavailable",
          error: new Error(`writer.lock helper (${spec.command}) failed: ${detail}`)
        });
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

/** Lock metadata and the line written to the helper for it. */
interface SerializedLockMetadata {
  serialized: string;
  metadata: WriterLockMetadata;
}

function buildLockMetadata(
  instanceId?: string,
  appName?: string
): SerializedLockMetadata {
  // Assigned in field order, so the serialized line keeps its key order.
  const metadata: WriterLockMetadataDraft = {
    pid: process.pid,
    instanceId: instanceId ?? ""
  };
  if (appName) metadata.appName = appName;
  metadata.acquiredAt = new Date().toISOString();
  return {
    serialized: `${JSON.stringify(metadata)}\n`,
    metadata
  };
}

async function releaseChild(
  child: ChildProcess,
  lockPath: string,
  expectedMetadata?: WriterLockMetadata,
  options: { forceKill?: boolean } = {}
): Promise<void> {
  let confirmedExited = child.exitCode !== null || child.signalCode !== null;
  try {
    if (!confirmedExited) {
      child.ref();
      await new Promise<void>((resolveExit, rejectExit) => {
        let done = false;
        let escalateTimer: NodeJS.Timeout | null = null;
        let recheckInterval: NodeJS.Timeout | null = null;
        const cleanup = () => {
          if (escalateTimer) {
            clearTimeout(escalateTimer);
            escalateTimer = null;
          }
          if (recheckInterval) {
            clearInterval(recheckInterval);
            recheckInterval = null;
          }
          child.off("exit", finish);
          child.off("close", finish);
        };
        const finish = () => {
          if (done) return;
          done = true;
          confirmedExited = true;
          cleanup();
          resolveExit();
        };
        const fail = (cause: unknown) => {
          if (done) return;
          done = true;
          cleanup();
          rejectExit(cause instanceof Error ? cause : new Error(String(cause)));
        };
        const sendKill = (signal: NodeJS.Signals): boolean => {
          if (child.exitCode !== null || child.signalCode !== null) {
            finish();
            return false;
          }
          try {
            const ok = child.kill(signal);
            if (!ok && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
              try {
                process.kill(child.pid, signal);
              } catch (probeErr) {
                if (isErrnoCode(probeErr, "ESRCH")) {
                  finish();
                  return false;
                }
                fail(probeErr);
                return false;
              }
            }
            return true;
          } catch (err) {
            if (isErrnoCode(err, "ESRCH")) {
              finish();
              return false;
            }
            fail(err);
            return false;
          }
        };
        const killHard = () => {
          if (!sendKill("SIGKILL")) return;
          // NEVER resolve early while the helper is still alive (`A1R5-9`):
          // keep awaiting confirmed exit/close (or confirmed ESRCH).
          if (!recheckInterval) {
            recheckInterval = setInterval(() => {
              if (child.exitCode !== null || child.signalCode !== null) {
                finish();
                return;
              }
              if (child.pid !== undefined) {
                try {
                  process.kill(child.pid, 0);
                } catch (err) {
                  if (isErrnoCode(err, "ESRCH")) {
                    finish();
                    return;
                  }
                }
              }
              sendKill("SIGKILL");
            }, 100);
          }
        };
        child.once("exit", finish);
        child.once("close", finish);
        if (child.exitCode !== null || child.signalCode !== null) {
          finish();
          return;
        }
        try {
          child.stdin?.end();
        } catch {
          if (!options.forceKill) {
            if (!sendKill("SIGTERM")) return;
          }
        }
        if (options.forceKill) {
          killHard();
          return;
        }
        escalateTimer = setTimeout(killHard, 2_000);
      });
    }
  } finally {
    if (
      (confirmedExited || child.exitCode !== null || child.signalCode !== null) &&
      (expectedMetadata === undefined || inProcessLocks.get(lockPath) === expectedMetadata)
    ) {
      inProcessLocks.delete(lockPath);
    }
  }
}

export type TryAcquireDetailedResult =
  | { status: "locked"; handle: WriterLockHandle }
  | { status: "busy"; lockPath: string; holder: WriterLockMetadata | null };

function normalizeTryAcquireOptions(
  instanceIdOrOptions?: string | TryAcquireWriterLockOptions,
  onLost?: (reason: string, control?: WriterLockLossControl) => void | Promise<void>
): TryAcquireWriterLockOptions {
  if (isNonNullObject(instanceIdOrOptions)) {
    return instanceIdOrOptions;
  }
  const options: TryAcquireWriterLockOptions = {};
  if (instanceIdOrOptions !== undefined) options.instanceId = instanceIdOrOptions;
  if (onLost !== undefined) options.onLost = onLost;
  return options;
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
      let forceKillOnRelease = false;
      let releasePromise: Promise<void> | null = null;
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

      const terminateHelperProcess = (forceKill: boolean): Promise<void> => {
        if (releasePromise) {
          if (forceKill && child.exitCode === null && child.signalCode === null) {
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
          return releasePromise;
        }
        // Clear cached `releasePromise` on rejection so retries re-enter
        // `releaseChild()` and await confirmed child exit (`A1R6-5`).
        const pending: Promise<void> = releaseChild(child, lockPath, metadata, {
          forceKill: forceKill || forceKillOnRelease
        }).catch((err) => {
          if (releasePromise === pending) {
            releasePromise = null;
          }
          throw err;
        });
        releasePromise = pending;
        return pending;
      };

      const terminateLostHelper = async (): Promise<void> => {
        released = true;
        channelRetired = true;
        forceKillOnRelease = true;
        failPendingReplies(`${lockFileName} helper terminated after lock loss`);
        await terminateHelperProcess(true);
      };

      const markLost = (reason: string, terminateHelper = false): void => {
        channelRetired = true;
        if (terminateHelper) {
          forceKillOnRelease = true;
        }
        if (released || lost) {
          failPendingReplies(reason);
          if (child.exitCode !== null || child.signalCode !== null) {
            if (inProcessLocks.get(lockPath) === metadata) {
              inProcessLocks.delete(lockPath);
            }
          }
          return;
        }
        lost = true;
        failPendingReplies(reason);

        const helperAlreadyExited =
          child.exitCode !== null || child.signalCode !== null;
        if (helperAlreadyExited && inProcessLocks.get(lockPath) === metadata) {
          inProcessLocks.delete(lockPath);
        }

        // Notify the owner FIRST while a still-live helper continues holding
        // `writer.lock` so writers (parent DB + search indexer) finish closing
        // BEFORE the helper is terminated and the OS lock drops (`A1R4-7`, `A1R5-6`).
        let onLostResult: void | Promise<void>;
        try {
          onLostResult = options.onLost?.(reason, { terminateLostHelper });
        } catch {
          // Owner failed synchronously to close writers; keep live helper
          // holding the OS lock until explicit `release()` or process exit.
          return;
        }

        if (
          onLostResult !== undefined &&
          onLostResult !== null &&
          isThenable(onLostResult)
        ) {
          void Promise.resolve(onLostResult).then(
            () => {
              if (
                terminateHelper &&
                !helperAlreadyExited &&
                !released &&
                child.exitCode === null &&
                child.signalCode === null
              ) {
                void terminateHelperProcess(true).catch(() => undefined);
              }
            },
            () => {
              // Owner reported writer-teardown failure (e.g. EPERM stopping
              // indexer); do NOT drop the OS lock while a writer still holds
              // SQLite open (`A1R4-5`, `A1R4-7`).
            }
          );
        } else if (terminateHelper && !helperAlreadyExited) {
          queueMicrotask(() => {
            if (!released && child.exitCode === null && child.signalCode === null) {
              void terminateHelperProcess(true).catch(() => undefined);
            }
          });
        }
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
        if (inProcessLocks.get(lockPath) === metadata) {
          inProcessLocks.delete(lockPath);
        }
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
            if (isErrnoCode(err, "ESRCH")) {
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
              const timeoutErr = new WriterLockRpcTimeoutError(lockFileName, reqId);
              // Retire/invalidate the channel and treat lock ownership as lost
              // so a delayed reply can never satisfy a subsequent request (A1R3-14),
              // while keeping a still-live helper alive until `onLost` finishes
              // closing writers (A1R4-7).
              markLost(timeoutErr.message, true);
              rejectReply(timeoutErr);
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

      const assertValidAttemptId = (attemptId: string): void => {
        if (!/^[0-9a-fA-F]{16,64}$/.test(attemptId)) {
          throw new Error(
            "Discovery attemptId must be a 16-64 character hexadecimal string"
          );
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
          async publishDiscovery(
            payloadJson: string,
            publishOptions?: PublishDiscoveryOptions
          ) {
            const targetPath = assertDiscoveryHandle();
            const pathB64 = Buffer.from(targetPath, "utf8").toString("base64");
            const payloadB64 = Buffer.from(payloadJson, "utf8").toString("base64");
            const attemptId = publishOptions?.attemptId;
            if (attemptId !== undefined) {
              assertValidAttemptId(attemptId);
            }
            const cmd =
              attemptId !== undefined
                ? `PUBLISH_DISCOVERY\t${pathB64}\t${payloadB64}\t${attemptId}`
                : `PUBLISH_DISCOVERY\t${pathB64}\t${payloadB64}`;
            const reply = await sendRpc(cmd);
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
          terminateLostHelper,
          async release() {
            released = true;
            channelRetired = true;
            failPendingReplies(`${lockFileName} handle released`);
            await terminateHelperProcess(forceKillOnRelease);
          }
        }
      };
    }
    if (attempt.status === "busy") {
      if (inProcessLocks.get(lockPath) === metadata) {
        inProcessLocks.delete(lockPath);
      }
      return {
        status: "busy",
        lockPath,
        holder: parseWriterLockHolder(attempt.holder) ?? null
      };
    }
    lastError = attempt.error;
  }

  if (inProcessLocks.get(lockPath) === metadata) {
    inProcessLocks.delete(lockPath);
  }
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
  onLost?: (reason: string, control?: WriterLockLossControl) => void | Promise<void>
): Promise<WriterLockHandle | null>;
export async function tryAcquireWriterLock(
  dbDir: string,
  instanceIdOrOptions?: string | TryAcquireWriterLockOptions,
  onLost?: (reason: string, control?: WriterLockLossControl) => void | Promise<void>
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
