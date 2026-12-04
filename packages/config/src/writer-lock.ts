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
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export const WRITER_LOCK_FILE = "writer.lock";
export const SERVER_INSTANCE_FILE = "server.instance.json";
export const INSTANCE_NONCE_HEADER = "x-nodetool-instance-nonce";
export const INSTANCE_PROOF_HEADER = "x-nodetool-instance-proof";

const LOWER_HEX_64 = /^[0-9a-f]{64}$/;

export interface LiveServerInstance {
  readonly baseUrl: string;
  readonly dbPath: string | null;
  readonly instanceId: string | null;
}

function isLoopbackBaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

function constantTimeHexEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Probe an existing `server.instance.json` in `folder` by sending a fresh
 * nonce to its `/ready` endpoint and verifying the HMAC proof (and matching
 * `db_path` when `expectedDbPath` is provided). Returns live server metadata
 * if a live server answers, or `null` when missing/stale/unreachable.
 */
export async function probeLiveServerInstance(
  folder: string,
  expectedDbPath?: string
): Promise<LiveServerInstance | null> {
  let raw: string;
  try {
    raw = readFileSync(join(folder, SERVER_INSTANCE_FILE), "utf8");
  } catch {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    const decoded: unknown = JSON.parse(raw);
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
      return null;
    }
    parsed = decoded as Record<string, unknown>;
  } catch {
    return null;
  }

  const secret = typeof parsed["secret"] === "string" ? parsed["secret"] : "";
  if (!LOWER_HEX_64.test(secret)) return null;

  const rawBaseUrl =
    typeof parsed["baseUrl"] === "string"
      ? parsed["baseUrl"]
      : typeof parsed["port"] === "number" &&
          Number.isInteger(parsed["port"]) &&
          parsed["port"] > 0
        ? `http://127.0.0.1:${parsed["port"]}`
        : "";
  if (!rawBaseUrl || !isLoopbackBaseUrl(rawBaseUrl)) return null;

  const instanceDbPath =
    typeof parsed["dbPath"] === "string" ? parsed["dbPath"] : null;
  if (expectedDbPath && instanceDbPath && instanceDbPath !== expectedDbPath) {
    return null;
  }

  const nonce = randomBytes(16).toString("hex");
  const expectedProof = createHmac("sha256", secret)
    .update(nonce, "utf8")
    .digest("hex");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  try {
    const readyUrl = new URL("/ready", rawBaseUrl).toString();
    const res = await fetch(readyUrl, {
      method: "GET",
      headers: { [INSTANCE_NONCE_HEADER]: nonce },
      signal: controller.signal
    });
    if (!res.ok) return null;
    const actualProof = res.headers.get(INSTANCE_PROOF_HEADER)?.trim() ?? "";
    if (!actualProof || !constantTimeHexEqual(actualProof, expectedProof)) {
      return null;
    }

    const body = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const reportedDbPath =
      body && typeof body["db_path"] === "string" ? body["db_path"] : null;
    if (expectedDbPath && reportedDbPath && reportedDbPath !== expectedDbPath) {
      return null;
    }
    return {
      baseUrl: rawBaseUrl,
      dbPath: reportedDbPath ?? instanceDbPath,
      instanceId:
        typeof parsed["instanceId"] === "string" ? parsed["instanceId"] : null
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class WriterLockBusyError extends Error {
  readonly lockPath: string;
  readonly holder?: string;

  constructor(lockPath: string, holder?: string) {
    const detail = holder ? `: ${holder}` : "";
    super(`Database folder is locked by another writer (${lockPath})${detail}`);
    this.name = "WriterLockBusyError";
    this.lockPath = lockPath;
    this.holder = holder;
  }
}

export interface WriterLockHandle {
  readonly lockPath: string;
  readonly dbDir: string;
  readonly helperPid?: number;
  readonly isLost: boolean;
  release(): Promise<void>;
}

export interface AcquireWriterLockOptions {
  instanceId?: string;
  /** Maximum time to wait for an existing writer to drain and release, in ms. */
  timeoutMs?: number;
  /** Delay between non-blocking lock attempts, in ms. */
  pollMs?: number;
  /** Invoked if the lock helper exits unexpectedly before `release()` is called. */
  onLost?: (reason: string) => void;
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
  if (existsSync(absolute)) {
    const canonicalDbPath = await realpath(absolute);
    return { dbDir: dirname(canonicalDbPath), dbPath: canonicalDbPath };
  }
  const parent = dirname(absolute);
  await mkdir(parent, { recursive: true });
  const canonicalDir = await realpath(parent);
  return {
    dbDir: canonicalDir,
    dbPath: join(canonicalDir, basename(absolute))
  };
}

const inProcessLocks = new Set<string>();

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
try:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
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
$fs = $null
try {
  $fs = [System.IO.File]::Open(
    $LockPath,
    [System.IO.FileMode]::OpenOrCreate,
    [System.IO.FileAccess]::ReadWrite,
    [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
  )
  try {
    $fs.Lock(0, [Int64]::MaxValue)
  } catch {
    [Console]::Out.WriteLine("BUSY\`tlocked")
    [Console]::Out.Flush()
    exit 0
  }
  $fs.SetLength(0)
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Meta)
  $fs.Write($bytes, 0, $bytes.Length)
  $fs.Flush()
  [Console]::Out.WriteLine("LOCKED")
  [Console]::Out.Flush()
  $null = [Console]::In.ReadToEnd()
  try { $fs.SetLength(0) } catch {}
  try { $fs.Unlock(0, [Int64]::MaxValue) } catch {}
} finally {
  if ($fs -ne $null) { $fs.Dispose() }
}
`;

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
  candidates.push({
    command: "python3",
    args: ["-c", PYTHON_LOCK_SCRIPT, lockPath, metadata],
    detached: true
  });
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

function buildLockMetadata(instanceId?: string): string {
  return `${JSON.stringify({
    pid: process.pid,
    instanceId: instanceId ?? "",
    acquiredAt: new Date().toISOString()
  })}\n`;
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

/**
 * Attempt once (non-blocking) to acquire `<dbDir>/writer.lock`.
 * Returns `null` when another writer currently holds the lock.
 */
export async function tryAcquireWriterLock(
  dbDir: string,
  instanceId?: string,
  onLost?: (reason: string) => void
): Promise<WriterLockHandle | null> {
  await mkdir(dbDir, { recursive: true });
  const canonicalDir = await realpath(dbDir);
  const lockPath = join(canonicalDir, WRITER_LOCK_FILE);

  if (inProcessLocks.has(lockPath)) {
    return null;
  }
  inProcessLocks.add(lockPath);

  const metadata = buildLockMetadata(instanceId);
  let lastError: Error | null = null;
  for (const spec of candidateLockHelpers(lockPath, metadata)) {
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
        onLost?.(`writer.lock helper exited unexpectedly (${detail})`);
      };
      attempt.child.once("exit", handleUnexpectedExit);
      if (attempt.child.exitCode !== null || attempt.child.signalCode !== null) {
        handleUnexpectedExit(attempt.child.exitCode, attempt.child.signalCode);
      }
      return {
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
      };
    }
    if (attempt.status === "busy") {
      inProcessLocks.delete(lockPath);
      return null;
    }
    lastError = attempt.error;
  }

  inProcessLocks.delete(lockPath);
  throw lastError ?? new Error(`No OS advisory lock helper available for ${lockPath}`);
}

/**
 * Acquire `<dbDir>/writer.lock`, retrying with a bounded timeout while an
 * offline writer drains and releases it.
 */
export async function acquireWriterLock(
  dbDir: string,
  options: AcquireWriterLockOptions = {}
): Promise<WriterLockHandle> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const pollMs = options.pollMs ?? 50;
  await mkdir(dbDir, { recursive: true });
  const canonicalDir = await realpath(dbDir);
  const lockPath = join(canonicalDir, WRITER_LOCK_FILE);
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const held = await tryAcquireWriterLock(
      canonicalDir,
      options.instanceId,
      options.onLost
    );
    if (held) return held;
    if (Date.now() >= deadline) {
      throw new WriterLockBusyError(lockPath);
    }
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
  }
}
