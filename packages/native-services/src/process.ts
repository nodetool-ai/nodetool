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
import { rm } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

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
 * Create a streaming UTF-8 line pump. Omit `maxLineBytes` for lossless NDJSON
 * stdout streams; set `maxLineBytes` to cap single-line diagnostic memory.
 */
export function createLinePump(
  onLine: (line: string) => void,
  maxLineBytes?: number
): LinePump {
  if (maxLineBytes === undefined) {
    const decoder = new StringDecoder("utf8");
    let buffered = "";
    return {
      push(chunk: Buffer | Uint8Array): void {
        const searchStart = buffered.length;
        const buf = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        buffered += decoder.write(buf);
        let idx = buffered.indexOf("\n", searchStart);
        while (idx !== -1) {
          const line = buffered.slice(0, idx).replace(/\r$/, "");
          buffered = buffered.slice(idx + 1);
          onLine(line);
          idx = buffered.indexOf("\n");
        }
      },
      flush(): void {
        buffered += decoder.end();
        if (buffered.length > 0) {
          onLine(buffered.replace(/\r$/, ""));
          buffered = "";
        }
      }
    };
  }

  if (!Number.isInteger(maxLineBytes) || maxLineBytes < 0) {
    throw new RangeError("maxLineBytes must be a non-negative integer");
  }
  const limit = maxLineBytes;
  const lineChunks: Buffer[] = [];
  let lineBytes = 0;
  let truncated = false;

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
export type TerminationReason = "none" | "abort" | "timeout" | "cancel" | "callback_error";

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
  /** Lossless streaming stdout line callback (preserves NDJSON messages of any length). */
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
  /** True when lingering inherited stdio pipes were destroyed after the post-`'exit'` cap. */
  readonly pipeCloseTimedOut: boolean;
  /** Error thrown by `onStdoutLine` or `onStderrLine` when `terminationReason === "callback_error"`. */
  readonly callbackError?: Error;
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
    return {
      pid: undefined,
      spawned: false,
      result: Promise.reject(spawnErrorFromError(options.binary, err)),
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
  let callbackError: Error | undefined;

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
      ? createLinePump((line: string): void => {
          if (callbackError !== undefined) {
            return;
          }
          try {
            options.onStdoutLine?.(line);
          } catch (error) {
            callbackError = error instanceof Error ? error : new Error(String(error));
            initiateShutdown("callback_error");
          }
        })
      : null;

    const stderrPump = options.onStderrLine
      ? createLinePump((line: string): void => {
          if (callbackError !== undefined) {
            return;
          }
          try {
            options.onStderrLine?.(line);
          } catch (error) {
            callbackError = error instanceof Error ? error : new Error(String(error));
            initiateShutdown("callback_error");
          }
        }, maxStderrLineBytes)
      : null;

    const finishResolve = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupAll();
      if (callbackError === undefined) {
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
        pipeCloseTimedOut
      };
      if (callbackError !== undefined) {
        resolvePromise({ ...baseResult, callbackError });
        return;
      }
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
  /** When true, suppress errors if removal still fails after all retries (default false). */
  readonly bestEffort?: boolean;
  /** Injectable removal implementation for deterministic testing. */
  readonly rmFn?: (
    target: string,
    opts: { readonly recursive: boolean; readonly force: boolean }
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
    const timer = setTimeout(resolveSleep, ms);
    timer.unref();
  });
}

/**
 * Recursively remove a temporary directory, retrying transient Windows and
 * antivirus file-lock errors (`EPERM`, `EBUSY`, `EACCES`, `ENOTEMPTY`) with
 * bounded exponential backoff.
 */
export async function cleanupDirectoryWithRetry(
  dirPath: string,
  options: CleanupDirectoryOptions = {}
): Promise<void> {
  const maxAttempts = options.maxAttempts ?? 6;
  const initialDelayMs = options.initialDelayMs ?? 50;
  const maxDelayMs = options.maxDelayMs ?? 1_000;
  const backoffFactor = options.backoffFactor ?? 2;
  const bestEffort = options.bestEffort === true;
  const rmFn =
    options.rmFn ??
    ((target: string, opts: { readonly recursive: boolean; readonly force: boolean }): Promise<void> =>
      rm(target, opts));
  const sleepFn = options.sleepFn ?? defaultSleep;

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError("maxAttempts must be an integer >= 1");
  }
  validateNonNegativeFinite(initialDelayMs, "initialDelayMs");
  validateNonNegativeFinite(maxDelayMs, "maxDelayMs");
  if (!Number.isFinite(backoffFactor) || backoffFactor < 1) {
    throw new RangeError("backoffFactor must be a finite number >= 1");
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await rmFn(dirPath, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = error instanceof Error && hasErrnoCode(error) ? error.code : undefined;
      if (code === "ENOENT") {
        return;
      }
      const retryable = code !== undefined && TRANSIENT_CLEANUP_CODES.has(code);
      if (!retryable || attempt >= maxAttempts) {
        if (bestEffort) {
          return;
        }
        throw error;
      }
      const rawDelay = initialDelayMs * backoffFactor ** (attempt - 1);
      const delayMs = Math.min(maxDelayMs, rawDelay);
      await sleepFn(delayMs);
    }
  }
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
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "XDG_RUNTIME_DIR",
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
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
  "NUMBER_OF_PROCESSORS",
  "OS",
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

/** Environment variable allowlist for `nodetool-daemon` cold starts. */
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
  "NODETOOL_SCHEDULER_PATH",
  "NODETOOL_GRAPH_RUNNER_PATH",
  "NODETOOL_GUEST_BUNDLE",
  "NODETOOL_NODE",
  "NT_SIDECAR_SCRIPT",
  "NT_BUNDLED_BACKEND_DIR",
  "NODETOOL_FFMPEG_PATH",
  "NODETOOL_LOG_LEVEL"
]);

/** Environment variable allowlist for one-shot services (`nodetool-graph-runner`, `nodetool-realtime`). */
export const ONE_SHOT_SERVICE_ENV_KEYS: readonly string[] = Object.freeze([
  ...SHARED_OS_ENV_KEYS,
  "DISPLAY",
  "WAYLAND_DISPLAY",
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
  platform: NodeJS.Platform
): ChildProcessEnv {
  const caseInsensitive = platform === "win32";
  const allowSet = new Set<string>();
  for (const key of allowedKeys) {
    allowSet.add(caseInsensitive ? key.toLowerCase() : key);
  }
  if (allowExtraKeys !== undefined) {
    for (const key of allowExtraKeys) {
      if (!isSidecarCredentialEnvKey(key)) {
        allowSet.add(caseInsensitive ? key.toLowerCase() : key);
      }
    }
  }
  const entries = new Map<string, string>();
  const canonicalKeys = new Map<string, string>();
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined || isSidecarCredentialEnvKey(key)) {
      continue;
    }
    const lookup = caseInsensitive ? key.toLowerCase() : key;
    if (!allowSet.has(lookup)) {
      continue;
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
  platform: NodeJS.Platform
): void {
  if (overrides === undefined) {
    return;
  }
  const caseInsensitive = platform === "win32";
  for (const [key, value] of Object.entries(overrides)) {
    if (isSidecarCredentialEnvKey(key)) {
      continue;
    }
    setEnvEntry(target, key, value, caseInsensitive);
  }
}

/** Options for `buildDaemonColdStartEnv`. */
export interface DaemonColdStartEnvOptions {
  /** Parent environment to filter (defaults to `process.env`). */
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  /** Target platform for case-sensitivity handling (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Additional non-sidecar env var names to copy from `baseEnv`. */
  readonly allowExtraKeys?: readonly string[];
  /** Explicit validated overrides applied after filtering (`NODETOOL_SIDECAR_*` always blocked). */
  readonly overrides?: Readonly<Record<string, string | undefined>>;
}

/**
 * Construct a parent-filtered environment for cold-starting `nodetool-daemon`.
 * Preserves OS essentials, user/runtime paths, and `SECRETS_MASTER_KEY`, while
 * excluding arbitrary parent secrets and all `NODETOOL_SIDECAR_*` variables.
 */
export function buildDaemonColdStartEnv(
  options: DaemonColdStartEnvOptions = {}
): ChildProcessEnv {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.baseEnv ?? process.env;
  const env = selectAllowedEnv(
    baseEnv,
    DAEMON_COLD_START_ENV_KEYS,
    options.allowExtraKeys,
    platform
  );
  applySafeOverrides(env, options.overrides, platform);
  return env;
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
  /** Explicit Node.js runtime path passed via `NODETOOL_NODE`. */
  readonly nodeBinary?: string;
}

/**
 * Construct a narrow parent-filtered environment for one-shot native services
 * (`nodetool-graph-runner`, `nodetool-realtime`). Excludes `SECRETS_MASTER_KEY`,
 * ambient provider keys, and inherited `NODETOOL_SIDECAR_*` variables unless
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
    platform
  );
  applySafeOverrides(env, options.overrides, platform);
  if (options.nodeBinary !== undefined && options.nodeBinary.trim().length > 0) {
    setEnvEntry(env, "NODETOOL_NODE", options.nodeBinary.trim(), caseInsensitive);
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
  /** Explicit validated `NODETOOL_DAEMON_PATH` to pass when daemon mode is active. */
  readonly daemonPath?: string;
  /** Explicit Node.js runtime path passed via `NODETOOL_NODE`. */
  readonly nodeBinary?: string;
  /** Additional non-sidecar env var names to copy from `baseEnv`. */
  readonly allowExtraKeys?: readonly string[];
  /** Explicit validated overrides applied after filtering (`NODETOOL_SIDECAR_*` always blocked). */
  readonly overrides?: Readonly<Record<string, string | undefined>>;
}

/**
 * Construct a parent-filtered environment for child processes that talk to
 * `nodetool-daemon`. Excludes all `NODETOOL_SIDECAR_*` credentials and
 * arbitrary parent secrets, and clears `NODETOOL_DAEMON_PATH` whenever daemon
 * mode is disabled (`disableDaemon`, `NODETOOL_DAEMON=0`, or `DATABASE_URL`).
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
  const env = selectAllowedEnv(baseEnv, CHILD_TO_DAEMON_ENV_KEYS, extraKeys, platform);
  applySafeOverrides(env, options.overrides, platform);

  if (options.nodeBinary !== undefined && options.nodeBinary.trim().length > 0) {
    setEnvEntry(env, "NODETOOL_NODE", options.nodeBinary.trim(), caseInsensitive);
  }

  const hasDatabaseUrl = Boolean(baseEnv["DATABASE_URL"]?.trim());
  const daemonDisabled =
    options.disableDaemon === true ||
    baseEnv["NODETOOL_DAEMON"] === "0" ||
    hasDatabaseUrl;

  if (daemonDisabled) {
    setEnvEntry(env, "NODETOOL_DAEMON", "0", caseInsensitive);
    setEnvEntry(env, "NODETOOL_DAEMON_PATH", undefined, caseInsensitive);
  } else if (options.daemonPath !== undefined && options.daemonPath.trim().length > 0) {
    setEnvEntry(env, "NODETOOL_DAEMON_PATH", options.daemonPath.trim(), caseInsensitive);
  }

  return env;
}
