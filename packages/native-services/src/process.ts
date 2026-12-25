/**
 * Shared Node-only one-shot process primitives and parent-applied environment
 * allowlist builders for NodeTool's native services.
 *
 * Guarantees:
 * - Clamped 32-bit positive timeouts (`<= 2^31 - 1` ms), preserving disabled timeout semantics.
 * - Byte-capped UTF-8 tail buffers dropping orphaned leading continuation bytes.
 * - Streaming stdout/stderr line pumps without truncating NDJSON stdout messages.
 * - First termination reason tracking (`abort` / `timeout` / `cancel` / `callback_error`).
 * - Cooperative shutdown (stdin close + grace) before `SIGTERM` -> `SIGKILL` / Windows kill.
 * - Bounded post-`'exit'` pipe-close cap (~2 s) before destroying lingering inherited streams.
 * - Temporary directory cleanup with bounded backoff retries on transient `EPERM`/`EBUSY`/`EACCES`.
 * - Parent-applied per-service environment allowlists keeping `SECRETS_MASTER_KEY` for daemon
 *   cold starts while excluding `NODETOOL_SIDECAR_*` credentials from daemon, scheduler, and
 *   unrelated children.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { lstat, rm } from "node:fs/promises";
import {
  isAbsolute,
  join,
  posix as posixPath,
  relative,
  resolve,
  win32 as win32Path
} from "node:path";

/** Maximum signed 32-bit Node.js timer delay (`2^31 - 1` ms, ~24.8 days). */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/** Default grace window after cooperative stdin close before sending `SIGTERM` / Windows kill. */
export const DEFAULT_COOPERATIVE_GRACE_MS = 1_000;

/** Default grace window between `SIGTERM` and `SIGKILL` on POSIX hosts. */
export const DEFAULT_KILL_GRACE_MS = 3_000;

/** Default post-`'exit'` cap waiting for `'close'` before destroying lingering stdio pipes. */
export const DEFAULT_POST_EXIT_CLOSE_GRACE_MS = 2_000;

/** Default maximum stdout bytes retained in the diagnostic tail buffer (1 MiB). */
export const DEFAULT_MAX_STDOUT_BYTES = 1024 * 1024;

/** Default maximum stderr bytes retained in the diagnostic tail buffer (256 KiB). */
export const DEFAULT_MAX_STDERR_BYTES = 256 * 1024;

/** Default maximum UTF-8 bytes allowed for one streamed NDJSON stdout line (16 MiB). */
export const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024;

/** Default maximum bytes retained per streamed stderr diagnostic line (64 KiB). */
export const DEFAULT_MAX_STDERR_LINE_BYTES = 64 * 1024;

function isStringChunk(chunk: Buffer | Uint8Array | string): chunk is string {
  return typeof chunk === "string";
}

function hasErrnoCode(error: Error): error is NodeJS.ErrnoException {
  return "code" in error && typeof error.code === "string";
}
/**
 * Validate and clamp a timeout in milliseconds to Node's signed 32-bit timer
 * ceiling (`2^31 - 1`). Non-positive, `NaN`, `Infinity`, and `undefined`
 * values disable the timeout and return `undefined`.
 */
export function clampTimeoutMs(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return undefined;
  }
  return Math.min(timeoutMs, MAX_TIMEOUT_MS);
}

/**
 * Byte-capped UTF-8 tail buffer that retains at most `maxBytes` trailing bytes
 * and drops orphaned leading UTF-8 continuation bytes on decode.
 */
export class BoundedUtf8Buffer {
  readonly maxBytes: number;
  private readonly chunks: Buffer[] = [];
  private totalBytes = 0;
  private overflowed = false;

  constructor(maxBytes: number) {
    if (!Number.isInteger(maxBytes) || maxBytes < 0) {
      throw new RangeError("maxBytes must be a non-negative integer");
    }
    this.maxBytes = maxBytes;
  }

  /** Number of raw bytes currently buffered (always `<= maxBytes`). */
  get byteLength(): number {
    return this.totalBytes;
  }

  /** True when earlier bytes were evicted to stay within `maxBytes`. */
  get truncated(): boolean {
    return this.overflowed;
  }

  /** Append bytes or a UTF-8 string, evicting oldest bytes above `maxBytes`. */
  push(chunk: Buffer | Uint8Array | string): void {
    const buf = isStringChunk(chunk)
      ? Buffer.from(chunk, "utf8")
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (buf.length === 0) {
      return;
    }
    if (this.maxBytes === 0) {
      this.overflowed = true;
      return;
    }
    if (buf.length >= this.maxBytes) {
      if (buf.length > this.maxBytes || this.totalBytes > 0) {
        this.overflowed = true;
      }
      this.chunks.length = 0;
      this.chunks.push(Buffer.from(buf.subarray(buf.length - this.maxBytes)));
      this.totalBytes = this.maxBytes;
      return;
    }
    // Copy caller-owned buffers so reused stream buffers cannot mutate stored slices.
    this.chunks.push(Buffer.from(buf));
    this.totalBytes += buf.length;
    if (this.totalBytes > this.maxBytes) {
      this.overflowed = true;
    }
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      const overflow = this.totalBytes - this.maxBytes;
      const first = this.chunks[0];
      if (!first) {
        break;
      }
      if (first.length <= overflow) {
        this.chunks.shift();
        this.totalBytes -= first.length;
      } else {
        this.chunks[0] = first.subarray(overflow);
        this.totalBytes -= overflow;
      }
    }
  }

  /** Return the buffered bytes with orphaned leading UTF-8 continuation bytes stripped. */
  toBuffer(): Buffer {
    if (this.chunks.length === 0) {
      return Buffer.alloc(0);
    }
    const combined =
      this.chunks.length === 1 && this.chunks[0] !== undefined
        ? this.chunks[0]
        : Buffer.concat(this.chunks, this.totalBytes);
    let start = 0;
    // Skip orphaned UTF-8 continuation bytes (10xxxxxx) left after tail truncation.
    while (start < combined.length && ((combined[start] ?? 0) & 0xc0) === 0x80) {
      start += 1;
    }
    return start === 0 ? combined : combined.subarray(start);
  }

  /** Decode the retained tail to a UTF-8 string without leading replacement artifacts. */
  toString(): string {
    return this.toBuffer().toString("utf8");
  }

  /** Reset buffered bytes and truncation state. */
  clear(): void {
    this.chunks.length = 0;
    this.totalBytes = 0;
    this.overflowed = false;
  }
}

/** Streaming line pump splitting UTF-8 byte chunks on `\n` (stripping trailing `\r`). */
export interface LinePump {
  push(chunk: Buffer | Uint8Array): void;
  flush(): void;
  /** True once a single line exceeded `maxLineBytes`. */
  readonly overflowed: boolean;
}

/** Configuration options for `createLinePump`. */
export interface LinePumpOptions {
  /** Maximum UTF-8 bytes permitted for one line (default `DEFAULT_MAX_LINE_BYTES` = 16 MiB). */
  readonly maxLineBytes?: number;
  /**
   * Overflow policy when one line exceeds `maxLineBytes`:
   * - `"error"` (default): drop buffered bytes immediately, mark `overflowed`, invoke `onOverflow`,
   *   and discard all remaining bytes while draining.
   * - `"truncate"`: trim overflowing lines at `maxLineBytes` on a clean UTF-8 boundary and emit them.
   */
  readonly overflowMode?: "error" | "truncate";
  /** Callback invoked once on single-line overflow in `"error"` mode. */
  readonly onOverflow?: (maxLineBytes: number, observedBytes: number) => void;
}

function isNumberInput(
  value: number | LinePumpOptions | undefined
): value is number {
  return typeof value === "number";
}

function trimTrailingIncompleteUtf8(buf: Buffer): Buffer {
  if (buf.length === 0) {
    return buf;
  }
  let idx = buf.length - 1;
  let continuations = 0;
  while (idx >= 0 && continuations < 3 && ((buf[idx] ?? 0) & 0xc0) === 0x80) {
    idx -= 1;
    continuations += 1;
  }
  if (idx < 0) {
    return buf;
  }
  const lead = buf[idx] ?? 0;
  let expected = 1;
  if ((lead & 0xe0) === 0xc0) {
    expected = 2;
  } else if ((lead & 0xf0) === 0xe0) {
    expected = 3;
  } else if ((lead & 0xf8) === 0xf0) {
    expected = 4;
  }
  if (expected > 1 && continuations + 1 < expected) {
    return buf.subarray(0, idx);
  }
  return buf;
}

/**
 * Create a bounded streaming UTF-8 line pump (`F14` / `SOL-11`).
 *
 * Defaults to `"error"` mode with `maxLineBytes = 16 MiB`: on single-line
 * overflow, buffered bytes are dropped immediately, `onOverflow` runs once,
 * and remaining bytes are discarded while draining. Pass a numeric cap without
 * `onOverflow` (or `{ overflowMode: "truncate", maxLineBytes }`) for
 * diagnostic line truncation.
 */
export function createLinePump(
  onLine: (line: string) => void,
  optionsOrMaxLineBytes?: number | LinePumpOptions,
  onOverflowArg?: (maxLineBytes: number, observedBytes: number) => void
): LinePump {
  let limit: number;
  let overflowMode: "error" | "truncate";
  let onOverflow: ((maxLineBytes: number, observedBytes: number) => void) | undefined;

  if (isNumberInput(optionsOrMaxLineBytes)) {
    limit = optionsOrMaxLineBytes;
    onOverflow = onOverflowArg;
    overflowMode = onOverflowArg !== undefined ? "error" : "truncate";
  } else if (optionsOrMaxLineBytes !== undefined) {
    limit = optionsOrMaxLineBytes.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    onOverflow = optionsOrMaxLineBytes.onOverflow ?? onOverflowArg;
    overflowMode = optionsOrMaxLineBytes.overflowMode ?? "error";
  } else {
    limit = DEFAULT_MAX_LINE_BYTES;
    onOverflow = onOverflowArg;
    overflowMode = "error";
  }

  if (overflowMode === "error") {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError("maxLineBytes must be a positive integer");
    }
    const lineChunks: Buffer[] = [];
    let lineBytes = 0;
    let hasOverflowed = false;

    const emitBufferedLine = (): void => {
      let combined =
        lineChunks.length === 0
          ? Buffer.alloc(0)
          : lineChunks.length === 1 && lineChunks[0] !== undefined
            ? lineChunks[0]
            : Buffer.concat(lineChunks, lineBytes);
      lineChunks.length = 0;
      lineBytes = 0;
      if (combined.length > 0 && combined[combined.length - 1] === 0x0d) {
        combined = combined.subarray(0, combined.length - 1);
      }
      onLine(combined.toString("utf8"));
    };

    return {
      get overflowed(): boolean {
        return hasOverflowed;
      },
      push(chunk: Buffer | Uint8Array): void {
        if (hasOverflowed) {
          return;
        }
        const buf = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        let offset = 0;
        while (offset < buf.length) {
          const nl = buf.indexOf(0x0a, offset);
          const rawEnd = nl === -1 ? buf.length : nl;
          const segEnd =
            nl !== -1 && rawEnd > offset && buf[rawEnd - 1] === 0x0d ? rawEnd - 1 : rawEnd;
          const segLen = segEnd - offset;
          // Account for a trailing '\r' that arrived as the final byte of the previous chunk
          // right before '\n' arrived at the start of this chunk.
          const trailingCrOnly =
            nl !== -1 &&
            segLen === 0 &&
            lineBytes === limit + 1 &&
            lineChunks.length > 0 &&
            lineChunks[lineChunks.length - 1]?.[
              (lineChunks[lineChunks.length - 1]?.length ?? 1) - 1
            ] === 0x0d;
          if (!trailingCrOnly && lineBytes + segLen > limit) {
            const singleTrailingCr =
              nl === -1 &&
              lineBytes + segLen === limit + 1 &&
              segLen > 0 &&
              buf[segEnd - 1] === 0x0d;
            if (!singleTrailingCr) {
              const observed = lineBytes + segLen;
              lineChunks.length = 0;
              lineBytes = 0;
              hasOverflowed = true;
              onOverflow?.(limit, observed);
              return;
            }
          }
          if (segLen > 0) {
            lineChunks.push(Buffer.from(buf.subarray(offset, segEnd)));
            lineBytes += segLen;
          }
          if (nl !== -1) {
            emitBufferedLine();
            if (hasOverflowed) {
              return;
            }
            offset = nl + 1;
          } else {
            break;
          }
        }
      },
      flush(): void {
        if (hasOverflowed) {
          return;
        }
        if (lineBytes > 0) {
          if (lineBytes > limit) {
            const observed = lineBytes;
            lineChunks.length = 0;
            lineBytes = 0;
            hasOverflowed = true;
            onOverflow?.(limit, observed);
            return;
          }
          emitBufferedLine();
        }
      }
    };
  }

  if (!Number.isInteger(limit) || limit < 0) {
    throw new RangeError("maxLineBytes must be a non-negative integer");
  }
  const lineChunks: Buffer[] = [];
  let lineBytes = 0;
  let truncated = false;
  let everTruncated = false;

  const emitLine = (): void => {
    let combined =
      lineChunks.length === 0
        ? Buffer.alloc(0)
        : lineChunks.length === 1 && lineChunks[0] !== undefined
          ? lineChunks[0]
          : Buffer.concat(lineChunks, lineBytes);
    const wasTruncated = truncated;
    lineChunks.length = 0;
    lineBytes = 0;
    truncated = false;
    if (!wasTruncated && combined.length > 0 && combined[combined.length - 1] === 0x0d) {
      combined = combined.subarray(0, combined.length - 1);
    } else if (wasTruncated) {
      combined = trimTrailingIncompleteUtf8(combined);
    }
    onLine(combined.toString("utf8"));
  };

  return {
    get overflowed(): boolean {
      return everTruncated;
    },
    push(chunk: Buffer | Uint8Array): void {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      let offset = 0;
      while (offset < buf.length) {
        const nl = buf.indexOf(0x0a, offset);
        const segEnd = nl === -1 ? buf.length : nl;
        if (!truncated && segEnd > offset) {
          const segLen = segEnd - offset;
          const remaining = limit - lineBytes;
          if (remaining > 0) {
            const take = Math.min(segLen, remaining);
            lineChunks.push(Buffer.from(buf.subarray(offset, offset + take)));
            lineBytes += take;
          }
          if (segLen > remaining) {
            truncated = true;
            everTruncated = true;
          }
        }
        if (nl !== -1) {
          emitLine();
          offset = nl + 1;
        } else {
          break;
        }
      }
    },
    flush(): void {
      if (lineBytes > 0 || truncated) {
        emitLine();
      }
    }
  };
}

/** Error code on `OneShotProcessError` when spawning a process fails. */
export type OneShotProcessErrorCode = "binary_not_found" | "spawn_failed";

/** Error thrown when `startOneShotProcess` / `runOneShotProcess` cannot spawn the binary. */
export class OneShotProcessError extends Error {
  readonly code: OneShotProcessErrorCode;
  readonly binary: string;
  readonly errnoCode: string | undefined;

  constructor(
    code: OneShotProcessErrorCode,
    binary: string,
    message: string,
    details?: { readonly errnoCode?: string; readonly cause?: Error }
  ) {
    super(message, details?.cause !== undefined ? { cause: details.cause } : undefined);
    this.name = "OneShotProcessError";
    this.code = code;
    this.binary = binary;
    this.errnoCode = details?.errnoCode;
  }
}

/** First recorded reason that triggered process termination. */
export type TerminationReason =
  | "none"
  | "abort"
  | "timeout"
  | "cancel"
  | "callback_error"
  | "line_overflow";

/** Options for `startOneShotProcess` and `runOneShotProcess`. */
export interface OneShotProcessOptions {
  /** Executable path to spawn. */
  readonly binary: string;
  /** Command-line arguments passed directly to `spawn` (no shell). */
  readonly args: readonly string[];
  /** Working directory for the child process. */
  readonly cwd?: string;
  /** Environment block for the child process (defaults to `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Stdin mode (`"pipe"` automatically enabled when `stdinData`, `keepStdinOpen`, or `cooperativeShutdown` is set). */
  readonly stdin?: "ignore" | "pipe";
  /** Optional payload written to child stdin after spawn. */
  readonly stdinData?: string | Uint8Array;
  /** Keep stdin open until process exit or shutdown. */
  readonly keepStdinOpen?: boolean;
  /** Maximum runtime in ms, clamped to `2^31 - 1` (non-positive/non-finite disables). */
  readonly timeoutMs?: number;
  /** Cancellation signal; pre-launch aborts avoid spawning altogether. */
  readonly signal?: AbortSignal;
  /** Close stdin and wait `cooperativeGraceMs` before `SIGTERM` / Windows kill. */
  readonly cooperativeShutdown?: boolean;
  /** Optional control hook invoked before waiting `cooperativeGraceMs`. */
  readonly onCooperativeShutdown?: (child: ChildProcess) => void;
  /** Grace window in ms after cooperative stdin close before escalating (default 1000 ms). */
  readonly cooperativeGraceMs?: number;
  /** Grace window in ms between `SIGTERM` and `SIGKILL` on POSIX (default 3000 ms). */
  readonly killGraceMs?: number;
  /** Max wait in ms after `'exit'` for `'close'` before destroying lingering pipes (default 2000 ms). */
  readonly postExitCloseGraceMs?: number;
  /** Maximum stdout tail bytes retained in `result.stdout` (default 1 MiB). */
  readonly maxStdoutBytes?: number;
  /** Maximum stderr tail bytes retained in `result.stderr` (default 256 KiB). */
  readonly maxStderrBytes?: number;
  /** Maximum UTF-8 bytes allowed for one streamed stdout line in `onStdoutLine` (default 16 MiB). */
  readonly maxLineBytes?: number;
  /** Bounded streaming stdout line callback (terminates child with `line_overflow` if a line exceeds `maxLineBytes`). */
  readonly onStdoutLine?: (line: string) => void;
  /** Bounded streaming stderr diagnostic line callback. */
  readonly onStderrLine?: (line: string) => void;
  /** Per-line byte cap for `onStderrLine` (defaults to `maxStderrBytes` or 64 KiB). */
  readonly maxStderrLineBytes?: number;
  /** Hide console window on Windows (defaults to `true`). */
  readonly windowsHide?: boolean;
}

/** Outcome of one `runOneShotProcess` / `startOneShotProcess` invocation. */
export interface OneShotProcessResult {
  /** False when `signal` was already aborted before spawning. */
  readonly spawned: boolean;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  /** First termination trigger recorded (`"none"` for normal exit). */
  readonly terminationReason: TerminationReason;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly cancelled: boolean;
  /** True when a streamed stdout line exceeded `maxLineBytes` and triggered termination. */
  readonly lineOverflowed: boolean;
  /** True when lingering inherited stdio pipes were destroyed after the post-`'exit'` cap. */
  readonly pipeCloseTimedOut: boolean;
  /** Error thrown by `onStdoutLine` or `onStderrLine` when `terminationReason === "callback_error"`. */
  readonly callbackError?: Error;
  /** Protocol error recorded when `lineOverflowed` is true. */
  readonly protocolError?: Error;
}

/** Running handle returned by `startOneShotProcess`. */
export interface OneShotProcessHandle {
  readonly pid: number | undefined;
  readonly spawned: boolean;
  readonly result: Promise<OneShotProcessResult>;
  /** Trigger cooperative-then-forced shutdown and await process settlement. */
  cancel(graceMs?: number): Promise<void>;
}

function validateNonNegativeFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
  return value;
}

function spawnErrorFromError(binary: string, err: Error): OneShotProcessError {
  const code = hasErrnoCode(err) ? err.code : undefined;
  const missing = code === "ENOENT" || code === "EACCES";
  return new OneShotProcessError(
    missing ? "binary_not_found" : "spawn_failed",
    binary,
    `Failed to spawn ${binary}: ${err.message}`,
    { errnoCode: code, cause: err }
  );
}

/**
 * Start a one-shot child process with clamped deadline, abort handling,
 * streaming line callbacks, bounded diagnostic tails, cooperative shutdown,
 * and a post-`'exit'` pipe-close cap so inherited grandchildren cannot hang
 * settlement.
 */
export function startOneShotProcess(options: OneShotProcessOptions): OneShotProcessHandle {
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  if (!Number.isInteger(maxLineBytes) || maxLineBytes < 1) {
    throw new RangeError("maxLineBytes must be a positive integer");
  }
  const cooperativeGraceMs = validateNonNegativeFinite(
    options.cooperativeGraceMs ?? DEFAULT_COOPERATIVE_GRACE_MS,
    "cooperativeGraceMs"
  );
  const killGraceMs = validateNonNegativeFinite(
    options.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
    "killGraceMs"
  );
  const postExitCloseGraceMs = validateNonNegativeFinite(
    options.postExitCloseGraceMs ?? DEFAULT_POST_EXIT_CLOSE_GRACE_MS,
    "postExitCloseGraceMs"
  );
  const stdoutBuffer = new BoundedUtf8Buffer(maxStdoutBytes);
  const stderrBuffer = new BoundedUtf8Buffer(maxStderrBytes);
  const maxStderrLineBytes =
    options.maxStderrLineBytes ??
    (maxStderrBytes > 0 ? maxStderrBytes : DEFAULT_MAX_STDERR_LINE_BYTES);
  const clampedTimeoutMs = clampTimeoutMs(options.timeoutMs);

  if (options.signal?.aborted) {
    const abortedResult: OneShotProcessResult = {
      spawned: false,
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      terminationReason: "abort",
      timedOut: false,
      aborted: true,
      cancelled: false,
      lineOverflowed: false,
      pipeCloseTimedOut: false
    };
    return {
      pid: undefined,
      spawned: false,
      result: Promise.resolve(abortedResult),
      cancel: async (): Promise<void> => {
        // Pre-launch abort never spawned a child.
      }
    };
  }

  const needsStdinPipe =
    options.stdin === "pipe" ||
    options.stdinData !== undefined ||
    options.keepStdinOpen === true ||
    options.cooperativeShutdown === true;

  let child: ChildProcess;
  try {
    child = spawn(options.binary, [...options.args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: [needsStdinPipe ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: options.windowsHide ?? true
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const rejected = Promise.reject(spawnErrorFromError(options.binary, err));
    // Attach an inert rejection observer so callers performing async cleanup
    // before awaiting `handle.result` never trigger a premature `unhandledRejection` (F7 / SOL-7).
    // `rejected` itself stays rejected and rethrows when awaited.
    void rejected.catch(() => undefined);
    return {
      pid: undefined,
      spawned: false,
      result: rejected,
      cancel: async (): Promise<void> => {
        // Spawn failed synchronously; nothing running to cancel.
      }
    };
  }

  child.stdin?.on("error", () => {
    // Ignore EPIPE when the child closes stdin or exits early.
  });

  if (options.stdinData !== undefined && child.stdin) {
    child.stdin.write(options.stdinData);
    if (!options.keepStdinOpen && !options.cooperativeShutdown) {
      child.stdin.end();
    }
  }

  let settled = false;
  let childExited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let terminationReason: TerminationReason = "none";
  let shutdownStarted = false;
  let pipeCloseTimedOut = false;
  let lineOverflowed = false;
  let callbackError: Error | undefined;
  let protocolError: Error | undefined;

  let timeoutTimer: NodeJS.Timeout | undefined;
  let cooperativeTimer: NodeJS.Timeout | undefined;
  let sigkillTimer: NodeJS.Timeout | undefined;
  let postExitTimer: NodeJS.Timeout | undefined;

  const clearTimer = (timer: NodeJS.Timeout | undefined): undefined => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    return undefined;
  };

  const clearLifecycleTimers = (): void => {
    timeoutTimer = clearTimer(timeoutTimer);
    cooperativeTimer = clearTimer(cooperativeTimer);
    sigkillTimer = clearTimer(sigkillTimer);
  };

  const recordTerminationReason = (reason: Exclude<TerminationReason, "none">): void => {
    if (terminationReason === "none") {
      terminationReason = reason;
    }
  };

  const closeStdinQuietly = (): boolean => {
    if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
      try {
        child.stdin.end();
        return true;
      } catch {
        // Ignore if stdin closed concurrently.
      }
    }
    return false;
  };

  const initiateShutdown = (
    reason: Exclude<TerminationReason, "none">,
    killGraceOverrideMs?: number
  ): void => {
    if ((reason === "abort" || reason === "timeout") && (childExited || settled)) {
      return;
    }
    recordTerminationReason(reason);
    if (shutdownStarted || childExited || settled) {
      return;
    }
    shutdownStarted = true;
    timeoutTimer = clearTimer(timeoutTimer);

    const effectiveKillGraceMs =
      killGraceOverrideMs !== undefined
        ? validateNonNegativeFinite(killGraceOverrideMs, "graceMs")
        : killGraceMs;

    const sendForcedKill = (): void => {
      cooperativeTimer = clearTimer(cooperativeTimer);
      if (childExited || child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      if (process.platform === "win32") {
        try {
          child.kill();
        } catch {
          // Child already exited before TerminateProcess ran.
        }
        return;
      }
      try {
        child.kill("SIGTERM");
      } catch {
        // Child already exited between the status check and SIGTERM.
        return;
      }
      sigkillTimer = setTimeout(() => {
        sigkillTimer = undefined;
        if (!childExited && child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Child exited right before SIGKILL fired.
          }
        }
      }, effectiveKillGraceMs);
      sigkillTimer.unref();
    };

    if (options.cooperativeShutdown) {
      if (options.onCooperativeShutdown) {
        try {
          options.onCooperativeShutdown(child);
        } catch {
          // Proceed with stdin close and signal escalation if the hook fails.
        }
      }
      const closedStdin = closeStdinQuietly();
      if (
        !childExited &&
        (closedStdin || options.onCooperativeShutdown !== undefined) &&
        cooperativeGraceMs > 0
      ) {
        cooperativeTimer = setTimeout(sendForcedKill, cooperativeGraceMs);
        cooperativeTimer.unref();
        return;
      }
    } else {
      closeStdinQuietly();
    }
    sendForcedKill();
  };

  const result = new Promise<OneShotProcessResult>((resolvePromise, rejectPromise) => {
    const cleanupAll = (): void => {
      clearLifecycleTimers();
      postExitTimer = clearTimer(postExitTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = (): void => {
      initiateShutdown("abort");
    };

    const stdoutPump = options.onStdoutLine
      ? createLinePump(
          (line: string): void => {
            if (callbackError !== undefined || lineOverflowed) {
              return;
            }
            try {
              options.onStdoutLine?.(line);
            } catch (error) {
              callbackError = error instanceof Error ? error : new Error(String(error));
              initiateShutdown("callback_error");
            }
          },
          {
            maxLineBytes,
            overflowMode: "error",
            onOverflow: (limit) => {
              if (!lineOverflowed) {
                lineOverflowed = true;
                protocolError = new Error(
                  `stdout line exceeded maxLineBytes (${limit} bytes)`
                );
                initiateShutdown("line_overflow");
              }
            }
          }
        )
      : null;

    const stderrPump = options.onStderrLine
      ? createLinePump(
          (line: string): void => {
            if (callbackError !== undefined) {
              return;
            }
            try {
              options.onStderrLine?.(line);
            } catch (error) {
              callbackError = error instanceof Error ? error : new Error(String(error));
              initiateShutdown("callback_error");
            }
          },
          {
            maxLineBytes: maxStderrLineBytes,
            overflowMode: "truncate"
          }
        )
      : null;

    const finishResolve = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupAll();
      if (callbackError === undefined && !lineOverflowed) {
        stdoutPump?.flush();
      }
      if (callbackError === undefined) {
        stderrPump?.flush();
      }
      const baseResult: OneShotProcessResult = {
        spawned: true,
        exitCode,
        signal: exitSignal,
        stdout: stdoutBuffer.toString(),
        stderr: stderrBuffer.toString(),
        stdoutTruncated: stdoutBuffer.truncated,
        stderrTruncated: stderrBuffer.truncated,
        terminationReason,
        timedOut: terminationReason === "timeout",
        aborted: terminationReason === "abort",
        cancelled: terminationReason === "cancel",
        lineOverflowed,
        pipeCloseTimedOut,
        ...(callbackError !== undefined ? { callbackError } : undefined),
        ...(protocolError !== undefined ? { protocolError } : undefined)
      };
      resolvePromise(baseResult);
    };

    const finishReject = (error: OneShotProcessError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupAll();
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      rejectPromise(error);
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (clampedTimeoutMs !== undefined) {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = undefined;
        initiateShutdown("timeout");
      }, clampedTimeoutMs);
      timeoutTimer.unref();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (lineOverflowed) {
        // Keep draining the pipe while discarding remaining bytes after overflow.
        return;
      }
      stdoutBuffer.push(chunk);
      if (stdoutPump !== null && callbackError === undefined) {
        stdoutPump.push(chunk);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuffer.push(chunk);
      if (stderrPump !== null && callbackError === undefined) {
        stderrPump.push(chunk);
      }
    });

    child.once("error", (error: Error) => {
      if (child.pid === undefined || !shutdownStarted) {
        finishReject(spawnErrorFromError(options.binary, error));
      }
    });

    child.once("exit", (code, sig) => {
      childExited = true;
      exitCode = code;
      exitSignal = sig;
      clearLifecycleTimers();
      child.stdin?.destroy();
      if (!settled && postExitTimer === undefined) {
        postExitTimer = setTimeout(() => {
          postExitTimer = undefined;
          if (settled) {
            return;
          }
          pipeCloseTimedOut = true;
          child.stdout?.destroy();
          child.stderr?.destroy();
          finishResolve();
        }, postExitCloseGraceMs);
        postExitTimer.unref();
      }
    });

    child.once("close", (code, sig) => {
      if (!childExited) {
        childExited = true;
        exitCode = code;
        exitSignal = sig;
      }
      finishResolve();
    });
  });

  // Attach an inert rejection observer on the handle's promise so async setup or
  // cleanup before `await handle.result` cannot emit a premature `unhandledRejection`.
  void result.catch(() => undefined);

  const cancel = async (graceMs?: number): Promise<void> => {
    if (!settled && !childExited) {
      initiateShutdown("cancel", graceMs);
    }
    await result.catch(() => {
      // Await full exit and stream cleanup without rethrowing from cancel().
    });
  };

  return {
    pid: child.pid,
    spawned: true,
    result,
    cancel
  };
}

/** Run a one-shot child process to completion and return its structured result. */
export async function runOneShotProcess(
  options: OneShotProcessOptions
): Promise<OneShotProcessResult> {
  const handle = startOneShotProcess(options);
  return handle.result;
}

/** Approved sanitized target classifications exposed on cleanup failures (`ASTRA2-11`). */
export type CleanupFailureTarget = "priority_file" | "staging_dir";

/** Redacted error produced when temporary directory or staged-secret cleanup exhausts retries. */
export class CleanupDirectoryError extends Error {
  readonly code: string | undefined;
  readonly attempts: number;
  readonly failedTargets: readonly CleanupFailureTarget[];

  constructor(
    message: string,
    details: {
      readonly code?: string;
      readonly attempts: number;
      readonly failedTargets: readonly CleanupFailureTarget[];
    }
  ) {
    super(message);
    this.name = "CleanupDirectoryError";
    this.code = details.code;
    this.attempts = details.attempts;
    this.failedTargets = Object.freeze([...details.failedTargets]);
  }
}

/** Structured outcome returned by `cleanupDirectoryWithRetry`. */
export interface CleanupDirectoryResult {
  /** True when the directory (and all staged priority files) were removed or already absent. */
  readonly removed: boolean;
  /** Approved target classifications that could not be removed (never raw paths or filenames). */
  readonly failedTargets: readonly CleanupFailureTarget[];
  /** Number of directory removal attempts performed. */
  readonly attempts: number;
  /** Sanitized errno code observed on failure, if available. */
  readonly code?: string;
  /** Redacted cleanup error when removal failed (never exposes raw paths, filenames, or raw causes). */
  readonly error?: CleanupDirectoryError;
}

/** Options for `cleanupDirectoryWithRetry`. */
export interface CleanupDirectoryOptions {
  /** Total attempts including the initial try (default 6). */
  readonly maxAttempts?: number;
  /** Initial backoff delay in milliseconds (default 50 ms). */
  readonly initialDelayMs?: number;
  /** Maximum backoff delay in milliseconds (default 1000 ms). */
  readonly maxDelayMs?: number;
  /** Exponential backoff multiplier (default 2). */
  readonly backoffFactor?: number;
  /**
   * Relative file paths strictly contained inside `dirPath` (for example `secrets.json`
   * or `nested/token.json`) explicitly unlinked before recursive directory deletion
   * (`F11` / `SOL-8` / `ASTRA2-10`). Absolute paths, drive-relative paths, NUL bytes,
   * `.`/`..` traversal segments, and symlinked staging/parent directories are rejected.
   */
  readonly priorityFiles?: readonly string[];
  /**
   * Throw a redacted `CleanupDirectoryError` when removal fails after retries (default `false`;
   * callers receive `{ removed: false, failedTargets, attempts, code, error }` by default).
   */
  readonly throwOnFailure?: boolean;
  /** Suppress throwing even when `throwOnFailure` is set (default `false`). */
  readonly bestEffort?: boolean;
  /** Injectable directory removal implementation for deterministic testing. */
  readonly rmFn?: (
    target: string,
    opts: { readonly recursive: boolean; readonly force: boolean }
  ) => Promise<void>;
  /** Injectable file removal implementation for `priorityFiles` testing. */
  readonly rmFileFn?: (
    target: string,
    opts: { readonly force: boolean }
  ) => Promise<void>;
  /** Injectable async sleep implementation for deterministic testing. */
  readonly sleepFn?: (ms: number) => Promise<void>;
}

const TRANSIENT_CLEANUP_CODES: ReadonlySet<string> = new Set([
  "EPERM",
  "EBUSY",
  "EACCES",
  "ENOTEMPTY"
]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    // Keep cleanup retry timers referenced until cleanup finishes or retries
    // exhaust so short-lived CLI processes cannot exit before retry removal runs (F10 / ASTRA-7).
    setTimeout(resolveSleep, ms);
  });
}

function sanitizeErrnoCode(code: string | undefined): string | undefined {
  if (code === undefined) {
    return undefined;
  }
  return /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined;
}

interface ValidatedPriorityFile {
  readonly targetPath: string;
  readonly parentSegments: readonly string[];
}

function parseRelativePrioritySegments(entry: string): readonly string[] {
  if (entry.trim().length === 0) {
    throw new RangeError(
      "priorityFiles entries must be non-empty relative paths inside the staging directory"
    );
  }
  if (entry.includes("\0")) {
    throw new RangeError("priorityFiles entries must not contain NUL bytes");
  }
  if (
    posixPath.isAbsolute(entry) ||
    win32Path.isAbsolute(entry) ||
    /^[a-zA-Z]:/.test(entry)
  ) {
    throw new RangeError(
      "priorityFiles entries must be relative paths inside the staging directory"
    );
  }
  const segments = entry.split(/[\\/]/);
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new RangeError(
        "priorityFiles entries must not contain empty, '.', or '..' path segments"
      );
    }
  }
  return segments;
}

function resolveContainedPriorityFile(dirPath: string, entry: string): ValidatedPriorityFile {
  const segments = parseRelativePrioritySegments(entry);
  const resolvedDir = resolve(dirPath);
  const resolvedTarget = resolve(resolvedDir, ...segments);
  const rel = relative(resolvedDir, resolvedTarget);
  if (
    rel.length === 0 ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    isAbsolute(rel)
  ) {
    throw new RangeError("priorityFiles entry escapes the staging directory");
  }
  return {
    targetPath: join(dirPath, ...segments),
    parentSegments: segments.slice(0, -1)
  };
}

function pathForLstat(dirPath: string): string {
  if (/^[a-zA-Z]:[\\/]+$/.test(dirPath)) {
    return dirPath;
  }
  let end = dirPath.length;
  while (end > 0 && (dirPath[end - 1] === "/" || dirPath[end - 1] === "\\")) {
    end -= 1;
  }
  return end > 0 ? dirPath.slice(0, end) : dirPath;
}

async function assertNoSymlinkParents(
  dirPath: string,
  parentSegments: readonly string[]
): Promise<void> {
  try {
    const dirStat = await lstat(pathForLstat(dirPath));
    if (dirStat.isSymbolicLink()) {
      throw new RangeError("Staging directory must not be a symbolic link");
    }
    if (!dirStat.isDirectory()) {
      throw new RangeError("Staging path must be a directory");
    }
  } catch (error) {
    if (error instanceof RangeError) {
      throw error;
    }
    const rawCode = error instanceof Error && hasErrnoCode(error) ? error.code : undefined;
    if (rawCode === "ENOENT") {
      return;
    }
    const safeCode = sanitizeErrnoCode(rawCode);
    throw new RangeError(
      `Unable to verify staging directory${safeCode !== undefined ? ` (${safeCode})` : ""}`
    );
  }

  let current = dirPath;
  for (const segment of parentSegments) {
    current = join(current, segment);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink()) {
        throw new RangeError(
          "priorityFiles entries must not traverse symbolic link parent directories"
        );
      }
      if (!stat.isDirectory()) {
        throw new RangeError(
          "priorityFiles parent path component inside staging directory is not a directory"
        );
      }
    } catch (error) {
      if (error instanceof RangeError) {
        throw error;
      }
      const rawCode = error instanceof Error && hasErrnoCode(error) ? error.code : undefined;
      if (rawCode === "ENOENT") {
        return;
      }
      const safeCode = sanitizeErrnoCode(rawCode);
      throw new RangeError(
        `Unable to verify priorityFiles parent directory${safeCode !== undefined ? ` (${safeCode})` : ""}`
      );
    }
  }
}

async function removeTargetWithRetry(
  target: string,
  removeFn: (path: string) => Promise<void>,
  sleepFn: (ms: number) => Promise<void>,
  maxAttempts: number,
  initialDelayMs: number,
  maxDelayMs: number,
  backoffFactor: number
): Promise<{
  readonly removed: boolean;
  readonly attempts: number;
  readonly code?: string;
}> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await removeFn(target);
      return { removed: true, attempts: attempt };
    } catch (error) {
      if (error instanceof RangeError) {
        throw error;
      }
      const rawCode = error instanceof Error && hasErrnoCode(error) ? error.code : undefined;
      if (rawCode === "ENOENT") {
        return { removed: true, attempts: attempt };
      }
      const safeCode = sanitizeErrnoCode(rawCode);
      const retryable = safeCode !== undefined && TRANSIENT_CLEANUP_CODES.has(safeCode);
      if (!retryable || attempt >= maxAttempts) {
        return {
          removed: false,
          attempts: attempt,
          ...(safeCode !== undefined ? { code: safeCode } : undefined)
        };
      }
      const rawDelay = initialDelayMs * backoffFactor ** (attempt - 1);
      const delayMs = Math.min(maxDelayMs, rawDelay);
      if (delayMs > 0) {
        await sleepFn(delayMs);
      }
    }
  }
  return { removed: false, attempts: maxAttempts };
}

/**
 * Remove staged priority files and recursively delete a temporary directory,
 * retrying transient file-lock errors (`EPERM`, `EBUSY`, `EACCES`, `ENOTEMPTY`)
 * with referenced retry timers and bounded exponential backoff (`F10`, `F11`,
 * `ASTRA2-10`, `ASTRA2-11`).
 *
 * Returns structured `{ removed, failedTargets, attempts, code, error }` by default
 * and throws a redacted `CleanupDirectoryError` when `throwOnFailure: true`.
 */
export async function cleanupDirectoryWithRetry(
  dirPath: string,
  options: CleanupDirectoryOptions = {}
): Promise<CleanupDirectoryResult> {
  const maxAttempts = options.maxAttempts ?? 6;
  const initialDelayMs = options.initialDelayMs ?? 50;
  const maxDelayMs = options.maxDelayMs ?? 1_000;
  const backoffFactor = options.backoffFactor ?? 2;
  const shouldThrow = options.throwOnFailure === true && options.bestEffort !== true;
  const rmFn =
    options.rmFn ??
    ((target: string, opts: { readonly recursive: boolean; readonly force: boolean }): Promise<void> =>
      rm(target, opts));
  const rmFileFn =
    options.rmFileFn ??
    (options.rmFn !== undefined
      ? (target: string, opts: { readonly force: boolean }): Promise<void> =>
          rmFn(target, { recursive: false, force: opts.force })
      : (target: string, opts: { readonly force: boolean }): Promise<void> =>
          rm(target, opts));
  const sleepFn = options.sleepFn ?? defaultSleep;

  if (dirPath.trim().length === 0 || dirPath.includes("\0")) {
    throw new RangeError("Staging directory path must be non-empty without NUL bytes");
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError("maxAttempts must be an integer >= 1");
  }
  validateNonNegativeFinite(initialDelayMs, "initialDelayMs");
  validateNonNegativeFinite(maxDelayMs, "maxDelayMs");
  if (!Number.isFinite(backoffFactor) || backoffFactor < 1) {
    throw new RangeError("backoffFactor must be a finite number >= 1");
  }

  const validatedPriorityFiles: ValidatedPriorityFile[] = [];
  if (options.priorityFiles !== undefined && options.priorityFiles.length > 0) {
    for (const rawFile of options.priorityFiles) {
      validatedPriorityFiles.push(resolveContainedPriorityFile(dirPath, rawFile));
    }
    for (const entry of validatedPriorityFiles) {
      await assertNoSymlinkParents(dirPath, entry.parentSegments);
    }
  }

  let priorityFileFailed = false;
  let firstPriorityCode: string | undefined;

  for (const entry of validatedPriorityFiles) {
    const safeRemoveFile = async (target: string): Promise<void> => {
      await assertNoSymlinkParents(dirPath, entry.parentSegments);
      await rmFileFn(target, { force: true });
    };
    const outcome = await removeTargetWithRetry(
      entry.targetPath,
      safeRemoveFile,
      sleepFn,
      maxAttempts,
      initialDelayMs,
      maxDelayMs,
      backoffFactor
    );
    if (!outcome.removed) {
      priorityFileFailed = true;
      if (firstPriorityCode === undefined) {
        firstPriorityCode = outcome.code;
      }
    }
  }

  const dirOutcome = await removeTargetWithRetry(
    dirPath,
    (target) => rmFn(target, { recursive: true, force: true }),
    sleepFn,
    maxAttempts,
    initialDelayMs,
    maxDelayMs,
    backoffFactor
  );

  if (dirOutcome.removed) {
    return {
      removed: true,
      failedTargets: [],
      attempts: dirOutcome.attempts
    };
  }

  const failedTargets: CleanupFailureTarget[] = priorityFileFailed
    ? ["priority_file", "staging_dir"]
    : ["staging_dir"];
  const effectiveCode = dirOutcome.code ?? firstPriorityCode;
  const codeSuffix = effectiveCode !== undefined ? ` (${effectiveCode})` : "";
  const targetDescription = priorityFileFailed
    ? "priority file(s) and temporary staging directory"
    : "temporary staging directory";
  const cleanupError = new CleanupDirectoryError(
    `Failed to remove ${targetDescription} after ${dirOutcome.attempts} attempt(s)${codeSuffix}`,
    {
      ...(effectiveCode !== undefined ? { code: effectiveCode } : undefined),
      attempts: dirOutcome.attempts,
      failedTargets
    }
  );

  if (shouldThrow) {
    throw cleanupError;
  }

  return {
    removed: false,
    failedTargets,
    attempts: dirOutcome.attempts,
    ...(effectiveCode !== undefined ? { code: effectiveCode } : undefined),
    error: cleanupError
  };
}

const SHARED_OS_ENV_KEYS: readonly string[] = Object.freeze([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "XDG_RUNTIME_DIR",
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
  "NO_COLOR",
  "__CF_USER_TEXT_ENCODING",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "ComSpec",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "COMMONPROGRAMFILES",
  "COMMONPROGRAMFILES(X86)",
  "ALLUSERSPROFILE",
  "PUBLIC",
  "NUMBER_OF_PROCESSORS",
  "OS",
  "COMPUTERNAME",
  "USERNAME",
  "USERDOMAIN",
  "USERDOMAIN_ROAMINGPROFILE",
  "PROCESSOR_ARCHITECTURE",
  "HOMEDRIVE",
  "HOMEPATH",
  "SYSTEMDRIVE"
]);

/** The exact 12 variables forwarded by `native/daemon/client/src/launch_win.cpp` on WMI fallback. */
export const WINDOWS_DAEMON_WMI_ENV_KEYS: readonly string[] = Object.freeze([
  "PATH",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "SECRETS_MASTER_KEY",
  "PROJECTS_DIR",
  "VECTORSTORE_DB_PATH",
  "NODETOOL_DISABLE_TRIGGERS",
  "NODETOOL_WORKSPACES_DIR",
  "NODETOOL_SCHEDULER_PATH",
  "NODETOOL_GRAPH_RUNNER_PATH",
  "NODETOOL_GUEST_BUNDLE"
]);

/**
 * Runtime executable and asset path override variables that MUST hold validated
 * absolute paths before being forwarded into child environments (`F16` / `ASTRA-10`).
 */
export const DAEMON_ABSOLUTE_PATH_ENV_KEYS: readonly string[] = Object.freeze([
  "NODETOOL_SCHEDULER_PATH",
  "NODETOOL_GRAPH_RUNNER_PATH",
  "NODETOOL_GRAPH_RUNNER",
  "NODETOOL_GUEST_BUNDLE",
  "NODETOOL_DAEMON_PATH",
  "NODETOOL_NODE",
  "NT_SIDECAR_SCRIPT",
  "NT_BUNDLED_BACKEND_DIR",
  "NODETOOL_FFMPEG_PATH"
]);

/** Canonical uppercase set of runtime path override keys requiring absolute-path validation. */
export const DAEMON_ABSOLUTE_PATH_ENV_KEY_SET: ReadonlySet<string> = new Set(
  DAEMON_ABSOLUTE_PATH_ENV_KEYS.map((key) => key.toUpperCase())
);

/** Production environment variable allowlist for `nodetool-daemon` cold starts (`F16`). */
export const DAEMON_COLD_START_ENV_KEYS: readonly string[] = Object.freeze([
  ...SHARED_OS_ENV_KEYS,
  "SECRETS_MASTER_KEY",
  "NODETOOL_DATA_DIR",
  "NODETOOL_WORKSPACES_DIR",
  "PROJECTS_DIR",
  "VECTORSTORE_DB_PATH",
  "ASSET_FOLDER",
  "STORAGE_PATH",
  "NODETOOL_DISABLE_TRIGGERS",
  "NODETOOL_LOG_LEVEL",
  "ELECTRON_RUN_AS_NODE",
  ...DAEMON_ABSOLUTE_PATH_ENV_KEYS
]);

/** Canonical uppercase set of production daemon cold-start allowlist keys. */
export const DAEMON_COLD_START_ENV_KEY_SET: ReadonlySet<string> = new Set(
  DAEMON_COLD_START_ENV_KEYS.map((key) => key.toUpperCase())
);

/** Production environment variable prefixes allowed on `nodetool-daemon` cold starts. */
export const DAEMON_COLD_START_ENV_PREFIXES: readonly string[] = Object.freeze(["LC_"]);

/**
 * Development, dynamic loader, sanitizer, and test-hook variables gated strictly
 * behind `allowDevLoaderEnv: true` (default `false` in production, `F16` / `ASTRA-10`).
 */
export const DAEMON_DEV_LOADER_ENV_KEYS: readonly string[] = Object.freeze([
  "LD_LIBRARY_PATH",
  "DYLD_LIBRARY_PATH",
  "DYLD_FALLBACK_LIBRARY_PATH",
  "ASAN_OPTIONS",
  "UBSAN_OPTIONS",
  "LSAN_OPTIONS",
  "TSAN_OPTIONS",
  "MSAN_OPTIONS",
  "ASAN_SYMBOLIZER_PATH",
  "LLVM_SYMBOLIZER_PATH",
  "NODETOOL_DAEMON_CRASH_RECOVERY_MARKER"
]);

/** Canonical uppercase set of dev/loader/sanitizer keys gated by `allowDevLoaderEnv`. */
export const DAEMON_DEV_LOADER_ENV_KEY_SET: ReadonlySet<string> = new Set(
  DAEMON_DEV_LOADER_ENV_KEYS.map((key) => key.toUpperCase())
);

/** Development and test prefixes gated strictly behind `allowDevLoaderEnv: true`. */
export const DAEMON_DEV_LOADER_ENV_PREFIXES: readonly string[] = Object.freeze([
  "NODETOOL_DAEMON_TEST_"
]);

/** Environment variable allowlist for one-shot services (`nodetool-graph-runner`, `nodetool-realtime`). */
export const ONE_SHOT_SERVICE_ENV_KEYS: readonly string[] = Object.freeze([
  ...SHARED_OS_ENV_KEYS,
  "VK_ICD_FILENAMES",
  "VK_DRIVER_FILES",
  "MESA_GL_VERSION_OVERRIDE",
  "LIBGL_ALWAYS_SOFTWARE",
  "WGPU_BACKEND",
  "WGPU_POWER_PREF",
  "RUST_LOG",
  "NODETOOL_DATA_DIR",
  "NODETOOL_WORKSPACES_DIR",
  "ASSET_FOLDER",
  "STORAGE_PATH",
  "NODETOOL_DAEMON",
  "NODETOOL_DAEMON_NO_START",
  "NODETOOL_DAEMON_PATH",
  "NODETOOL_GRAPH_RUNNER_PATH",
  "NODETOOL_GUEST_BUNDLE",
  "NODETOOL_NODE",
  "NT_SIDECAR_SCRIPT",
  "NT_BUNDLED_BACKEND_DIR",
  "NODETOOL_FFMPEG_PATH",
  "NODETOOL_LOG_LEVEL"
]);

/** Environment variable allowlist for child processes that connect to `nodetool-daemon`. */
export const CHILD_TO_DAEMON_ENV_KEYS: readonly string[] = Object.freeze([
  ...SHARED_OS_ENV_KEYS,
  "NODETOOL_DATA_DIR",
  "NODETOOL_DAEMON",
  "NODETOOL_DAEMON_NO_START",
  "NODETOOL_DAEMON_PATH",
  "NODETOOL_WORKSPACES_DIR",
  "PROJECTS_DIR",
  "VECTORSTORE_DB_PATH",
  "ASSET_FOLDER",
  "STORAGE_PATH",
  "NODETOOL_DISABLE_TRIGGERS",
  "NODETOOL_SCHEDULER_PATH",
  "NODETOOL_GRAPH_RUNNER_PATH",
  "NODETOOL_GUEST_BUNDLE",
  "NODETOOL_NODE",
  "NT_SIDECAR_SCRIPT",
  "NT_BUNDLED_BACKEND_DIR",
  "NODETOOL_FFMPEG_PATH",
  "NODETOOL_LOG_LEVEL"
]);

/** Filtered child process environment map produced by the env allowlist builders. */
export type ChildProcessEnv = Record<string, string>;

/** Return true when `key` is a `NODETOOL_SIDECAR_*` credential or endpoint variable. */
export function isSidecarCredentialEnvKey(key: string): boolean {
  return key.toUpperCase().startsWith("NODETOOL_SIDECAR_");
}

/** Return true when `key` is a dev/loader/sanitizer/test variable gated by `allowDevLoaderEnv`. */
export function isDevLoaderEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (DAEMON_DEV_LOADER_ENV_KEY_SET.has(upper)) {
    return true;
  }
  return DAEMON_DEV_LOADER_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/** Return true when `key` is a runtime executable or asset path override requiring absolute-path validation. */
export function isDaemonAbsolutePathEnvKey(key: string): boolean {
  return DAEMON_ABSOLUTE_PATH_ENV_KEY_SET.has(key.toUpperCase());
}

/**
 * Return true when `value` is a validated absolute filesystem path for
 * `platform` with no NUL bytes and no leading or trailing whitespace
 * (rejecting relative paths, bare command names, and whitespace-padded values;
 * `ASTRA2-18`).
 */
export function isValidAbsoluteEnvPath(
  value: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (value.length === 0 || value !== value.trim() || value.includes("\0")) {
    return false;
  }
  if (platform === "win32") {
    return (
      win32Path.isAbsolute(value) &&
      (/^[a-zA-Z]:[\\/]/.test(value) || /^\\\\[^\\]+[\\/][^\\]+/.test(value))
    );
  }
  return posixPath.isAbsolute(value);
}

function setEnvEntry(
  target: ChildProcessEnv,
  key: string,
  value: string | undefined,
  caseInsensitive: boolean
): void {
  if (caseInsensitive) {
    const lower = key.toLowerCase();
    for (const existing of Object.keys(target)) {
      if (existing.toLowerCase() === lower) {
        delete target[existing];
      }
    }
  } else {
    delete target[key];
  }
  if (value !== undefined) {
    target[key] = value;
  }
}

function selectAllowedEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  allowedKeys: readonly string[],
  allowExtraKeys: readonly string[] | undefined,
  platform: NodeJS.Platform,
  options: {
    readonly allowedPrefixes?: readonly string[];
    readonly allowDevLoaderEnv?: boolean;
    readonly validateAbsolutePaths?: boolean;
  } = {}
): ChildProcessEnv {
  const caseInsensitive = platform === "win32";
  const allowDevLoader = options.allowDevLoaderEnv === true;
  const validatePaths = options.validateAbsolutePaths !== false;
  const prefixes = options.allowedPrefixes ?? [];
  const allowSet = new Set<string>();
  for (const key of allowedKeys) {
    allowSet.add(caseInsensitive ? key.toLowerCase() : key);
  }
  if (allowExtraKeys !== undefined) {
    for (const key of allowExtraKeys) {
      if (isSidecarCredentialEnvKey(key)) {
        continue;
      }
      if (!allowDevLoader && isDevLoaderEnvKey(key)) {
        continue;
      }
      allowSet.add(caseInsensitive ? key.toLowerCase() : key);
    }
  }
  const entries = new Map<string, string>();
  const canonicalKeys = new Map<string, string>();
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined || isSidecarCredentialEnvKey(key)) {
      continue;
    }
    if (!allowDevLoader && isDevLoaderEnvKey(key)) {
      continue;
    }
    const lookup = caseInsensitive ? key.toLowerCase() : key;
    const matchedPrefix = prefixes.some((prefix) =>
      caseInsensitive
        ? lookup.startsWith(prefix.toLowerCase())
        : key.startsWith(prefix)
    );
    if (!allowSet.has(lookup) && !matchedPrefix) {
      continue;
    }
    if (validatePaths && isDaemonAbsolutePathEnvKey(key)) {
      if (!isValidAbsoluteEnvPath(value, platform)) {
        continue;
      }
    }
    if (caseInsensitive) {
      const previousKey = canonicalKeys.get(lookup);
      if (previousKey !== undefined) {
        entries.delete(previousKey);
      }
      canonicalKeys.set(lookup, key);
    }
    entries.set(key, value);
  }
  return Object.fromEntries(entries);
}

function applySafeOverrides(
  target: ChildProcessEnv,
  overrides: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform,
  options: {
    readonly allowDevLoaderEnv?: boolean;
    readonly validateAbsolutePaths?: boolean;
  } = {}
): void {
  if (overrides === undefined) {
    return;
  }
  const caseInsensitive = platform === "win32";
  const allowDevLoader = options.allowDevLoaderEnv === true;
  const validatePaths = options.validateAbsolutePaths !== false;
  for (const [key, value] of Object.entries(overrides)) {
    if (isSidecarCredentialEnvKey(key)) {
      continue;
    }
    if (!allowDevLoader && isDevLoaderEnvKey(key)) {
      continue;
    }
    if (validatePaths && isDaemonAbsolutePathEnvKey(key)) {
      if (value === undefined || !isValidAbsoluteEnvPath(value, platform)) {
        setEnvEntry(target, key, undefined, caseInsensitive);
        continue;
      }
      setEnvEntry(target, key, value, caseInsensitive);
      continue;
    }
    setEnvEntry(target, key, value, caseInsensitive);
  }
}

/** Options for `buildDaemonColdStartEnv`. */
export interface DaemonColdStartEnvOptions {
  /** Parent environment to filter (defaults to `process.env`). */
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  /** Target platform for case-sensitivity and path validation (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /**
   * Permit dev/loader/sanitizer/test variables (`LD_LIBRARY_PATH`, `DYLD_*`,
   * `ASAN_OPTIONS`, `UBSAN_OPTIONS`, `LSAN_OPTIONS`, `TSAN_OPTIONS`,
   * `NODETOOL_DAEMON_TEST_*`, `NODETOOL_DAEMON_CRASH_RECOVERY_MARKER`).
   * Defaults to `false` in production (`F16` / `ASTRA-10`).
   */
  readonly allowDevLoaderEnv?: boolean;
  /** Additional non-sidecar env var names to copy from `baseEnv`. */
  readonly allowExtraKeys?: readonly string[];
  /** Explicit validated overrides applied after filtering (`NODETOOL_SIDECAR_*` always blocked). */
  readonly overrides?: Readonly<Record<string, string | undefined>>;
}

/**
 * Construct the canonical parent-filtered environment for cold-starting
 * `nodetool-daemon` (`F16` / `D3`).
 *
 * Preserves OS/user/locale essentials, `SECRETS_MASTER_KEY`,
 * `NODETOOL_DISABLE_TRIGGERS`, and validated absolute runtime path overrides
 * (`NODETOOL_SCHEDULER_PATH`, `NODETOOL_GRAPH_RUNNER_PATH`,
 * `NODETOOL_GUEST_BUNDLE`, etc., rejecting relative/bare paths). Strips all
 * `NODETOOL_SIDECAR_*` (case-insensitive) and unrelated provider API keys, and
 * gates dev/loader/sanitizer/test variables behind `allowDevLoaderEnv: true`.
 */
export function buildDaemonColdStartEnv(
  options: DaemonColdStartEnvOptions = {}
): ChildProcessEnv {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.baseEnv ?? process.env;
  const allowDevLoader = options.allowDevLoaderEnv === true;
  const allowedKeys = allowDevLoader
    ? [...DAEMON_COLD_START_ENV_KEYS, ...DAEMON_DEV_LOADER_ENV_KEYS]
    : DAEMON_COLD_START_ENV_KEYS;
  const allowedPrefixes = allowDevLoader
    ? [...DAEMON_COLD_START_ENV_PREFIXES, ...DAEMON_DEV_LOADER_ENV_PREFIXES]
    : DAEMON_COLD_START_ENV_PREFIXES;
  const env = selectAllowedEnv(
    baseEnv,
    allowedKeys,
    options.allowExtraKeys,
    platform,
    {
      allowedPrefixes,
      allowDevLoaderEnv: allowDevLoader,
      validateAbsolutePaths: true
    }
  );
  applySafeOverrides(env, options.overrides, platform, {
    allowDevLoaderEnv: allowDevLoader,
    validateAbsolutePaths: true
  });
  return env;
}

function readCaseInsensitiveEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  key: string
): string | undefined {
  const lower = key.toLowerCase();
  let matched: string | undefined;
  for (const [entryKey, entryValue] of Object.entries(env)) {
    if (entryKey.toLowerCase() === lower) {
      matched = entryValue;
    }
  }
  return matched;
}

/**
 * Construct the canonical 12-variable `NAME=value` environment list for the
 * Windows WMI daemon cold-start fallback path (`WINDOWS_DAEMON_WMI_ENV_KEYS`).
 *
 * Applies the exact same `DAEMON_ABSOLUTE_PATH_ENV_KEYS` validation as
 * `buildDaemonColdStartEnv()` (including rejecting leading/trailing whitespace,
 * relative paths, bare command names, and NUL bytes) so direct Windows
 * launches and WMI fallback launches never diverge (`ASTRA2-18`).
 */
export function buildWindowsDaemonWmiEnv(
  baseEnv: Readonly<Record<string, string | undefined>> = process.env
): readonly string[] {
  const entries: string[] = [];
  for (const key of WINDOWS_DAEMON_WMI_ENV_KEYS) {
    const value = readCaseInsensitiveEnvValue(baseEnv, key);
    if (value === undefined || value.length === 0) {
      continue;
    }
    if (isDaemonAbsolutePathEnvKey(key) && !isValidAbsoluteEnvPath(value, "win32")) {
      continue;
    }
    entries.push(`${key}=${value}`);
  }
  return entries;
}

/** Options for `buildOneShotServiceEnv`. */
export interface OneShotServiceEnvOptions {
  /** Parent environment to filter (defaults to `process.env`). */
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  /** Target platform for case-sensitivity handling (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Additional non-sidecar env var names to copy from `baseEnv`. */
  readonly allowExtraKeys?: readonly string[];
  /** Explicit validated overrides applied after filtering (`NODETOOL_SIDECAR_*` ignored here). */
  readonly overrides?: Readonly<Record<string, string | undefined>>;
  /** Explicitly granted provider sidecar bearer token for this job only. */
  readonly sidecarToken?: string;
  /** Explicitly granted provider sidecar URL for this job only. */
  readonly sidecarUrl?: string;
  /** Explicit validated absolute Node.js runtime path passed via `NODETOOL_NODE`. */
  readonly nodeBinary?: string;
}

/**
 * Construct a narrow parent-filtered environment for one-shot native services
 * (`nodetool-graph-runner`, `nodetool-realtime`). Excludes `SECRETS_MASTER_KEY`,
 * `NODETOOL_DISABLE_TRIGGERS`, `NODETOOL_SCHEDULER_PATH`, ambient provider keys,
 * dev/loader variables, and inherited `NODETOOL_SIDECAR_*` variables unless
 * explicitly granted for this job via `sidecarToken` / `sidecarUrl`.
 */
export function buildOneShotServiceEnv(
  options: OneShotServiceEnvOptions = {}
): ChildProcessEnv {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.baseEnv ?? process.env;
  const caseInsensitive = platform === "win32";
  const env = selectAllowedEnv(
    baseEnv,
    ONE_SHOT_SERVICE_ENV_KEYS,
    options.allowExtraKeys,
    platform,
    {
      allowedPrefixes: DAEMON_COLD_START_ENV_PREFIXES,
      allowDevLoaderEnv: false,
      validateAbsolutePaths: true
    }
  );
  applySafeOverrides(env, options.overrides, platform, {
    allowDevLoaderEnv: false,
    validateAbsolutePaths: true
  });
  if (
    options.nodeBinary !== undefined &&
    isValidAbsoluteEnvPath(options.nodeBinary, platform)
  ) {
    setEnvEntry(env, "NODETOOL_NODE", options.nodeBinary, caseInsensitive);
  }
  if (options.sidecarToken !== undefined && options.sidecarToken.length > 0) {
    setEnvEntry(env, "NODETOOL_SIDECAR_TOKEN", options.sidecarToken, caseInsensitive);
  }
  if (options.sidecarUrl !== undefined && options.sidecarUrl.length > 0) {
    setEnvEntry(env, "NODETOOL_SIDECAR_URL", options.sidecarUrl, caseInsensitive);
  }
  return env;
}

/** Options for `buildChildToDaemonEnv`. */
export interface ChildToDaemonEnvOptions {
  /** Parent environment to filter (defaults to `process.env`). */
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  /** Target platform for case-sensitivity handling (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Explicitly disable local daemon mode and clear inherited `NODETOOL_DAEMON_PATH`. */
  readonly disableDaemon?: boolean;
  /** Allow `SECRETS_MASTER_KEY` when this child is authorized to cold-start the daemon (default `false`). */
  readonly includeMasterKey?: boolean;
  /** Explicit validated absolute `NODETOOL_DAEMON_PATH` to pass when daemon mode is active. */
  readonly daemonPath?: string;
  /** Explicit validated absolute Node.js runtime path passed via `NODETOOL_NODE`. */
  readonly nodeBinary?: string;
  /** Additional non-sidecar env var names to copy from `baseEnv`. */
  readonly allowExtraKeys?: readonly string[];
  /** Explicit validated overrides applied after filtering (`NODETOOL_SIDECAR_*` always blocked). */
  readonly overrides?: Readonly<Record<string, string | undefined>>;
}

/**
 * Construct a parent-filtered environment for child processes that talk to
 * `nodetool-daemon`. Excludes all `NODETOOL_SIDECAR_*` credentials, dev/loader
 * variables, and arbitrary parent secrets, validates runtime path overrides as
 * absolute, and clears `NODETOOL_DAEMON_PATH` whenever daemon mode is disabled
 * (`disableDaemon`, `NODETOOL_DAEMON=0`, or `DATABASE_URL`).
 */
export function buildChildToDaemonEnv(
  options: ChildToDaemonEnvOptions = {}
): ChildProcessEnv {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.baseEnv ?? process.env;
  const caseInsensitive = platform === "win32";
  const extraKeys = options.includeMasterKey
    ? [...(options.allowExtraKeys ?? []), "SECRETS_MASTER_KEY"]
    : options.allowExtraKeys;
  const env = selectAllowedEnv(baseEnv, CHILD_TO_DAEMON_ENV_KEYS, extraKeys, platform, {
    allowedPrefixes: DAEMON_COLD_START_ENV_PREFIXES,
    allowDevLoaderEnv: false,
    validateAbsolutePaths: true
  });
  applySafeOverrides(env, options.overrides, platform, {
    allowDevLoaderEnv: false,
    validateAbsolutePaths: true
  });

  if (
    options.nodeBinary !== undefined &&
    isValidAbsoluteEnvPath(options.nodeBinary, platform)
  ) {
    setEnvEntry(env, "NODETOOL_NODE", options.nodeBinary, caseInsensitive);
  }

  const hasDatabaseUrl = Boolean(baseEnv["DATABASE_URL"]?.trim());
  const daemonDisabled =
    options.disableDaemon === true ||
    baseEnv["NODETOOL_DAEMON"] === "0" ||
    hasDatabaseUrl;

  if (daemonDisabled) {
    setEnvEntry(env, "NODETOOL_DAEMON", "0", caseInsensitive);
    setEnvEntry(env, "NODETOOL_DAEMON_PATH", undefined, caseInsensitive);
  } else if (
    options.daemonPath !== undefined &&
    isValidAbsoluteEnvPath(options.daemonPath, platform)
  ) {
    setEnvEntry(env, "NODETOOL_DAEMON_PATH", options.daemonPath, caseInsensitive);
  }

  return env;
}
