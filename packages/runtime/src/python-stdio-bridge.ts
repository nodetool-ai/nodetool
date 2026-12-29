/**
 * Python worker bridge using stdio transport.
 *
 * Communicates over stdin/stdout
 * with length-prefixed msgpack framing instead of WebSocket.
 * This eliminates WebSocket connection instability.
 *
 * Protocol: [4 bytes big-endian length][msgpack payload]
 * Readiness: "NODETOOL_STDIO_READY" on stderr
 * Logs: all Python output goes to stderr
 *
 * Transport-agnostic protocol logic lives in PythonBridgeBase; this subclass
 * supplies the stdio transport (subprocess spawn + length-prefixed framing).
 */

import {
  packBridgeMessage,
  unpackBridgeMessage
} from "./python-bridge-codec.js";
import { getNodeBuiltinSync } from "@nodetool-ai/config";

// Python bridge is fundamentally Node-only (subprocess + raw FDs).
// Lazy-load the builtins so the module *graph* loads off-Node;
// instantiating PythonStdioBridge there throws at construction.
const nodeCp = getNodeBuiltinSync<typeof import("node:child_process")>(
  "node:child_process"
);
const nodeFs = getNodeBuiltinSync<typeof import("node:fs")>("node:fs");
const nodeOs = getNodeBuiltinSync<typeof import("node:os")>("node:os");
const nodePath = getNodeBuiltinSync<typeof import("node:path")>("node:path");

function notOnNode(api: string): never {
  throw new Error(`${api} requires Node — PythonStdioBridge is Node-only`);
}
type ChildProcess = ReturnType<typeof import("node:child_process").spawn>;
const spawn = (
  ...args: Parameters<typeof import("node:child_process").spawn>
): ChildProcess =>
  nodeCp ? nodeCp.spawn(...args) : notOnNode("node:child_process.spawn");
const existsSync = (p: string): boolean =>
  nodeFs ? nodeFs.existsSync(p) : notOnNode("node:fs.existsSync");
const homedir = (): string =>
  nodeOs ? nodeOs.homedir() : notOnNode("node:os.homedir");
const basename = (p: string): string =>
  nodePath ? nodePath.basename(p) : notOnNode("node:path.basename");
const join = (...parts: string[]): string =>
  nodePath ? nodePath.join(...parts) : notOnNode("node:path.join");

import {
  createLogger,
  getByteLimitEnv,
  safeProcessEnv,
  safeProcessPlatform,
  runtimeLocations
} from "@nodetool-ai/config";
import { missingRuntimePackageError } from "@nodetool-ai/protocol";

import { PythonBridgeBase } from "./python-bridge-base.js";
import {
  encodeFrame,
  FrameDecoder,
  FrameSizeError
} from "./python-bridge-framing.js";

const log = createLogger("nodetool.runtime.python-stdio-bridge");
import type {
  PythonNodeMetadata,
  ExecuteResult,
  ExecuteInputBlobs,
  ProgressEvent,
  StreamCallback,
  PythonProviderInfo,
  PythonBridgeOptions,
  PythonWorkerLoadError,
  PythonWorkerStatus
} from "./python-bridge-types.js";

export type {
  PythonNodeMetadata,
  ExecuteResult,
  ExecuteInputBlobs,
  ProgressEvent,
  StreamCallback,
  PythonProviderInfo,
  PythonBridgeOptions,
  PythonWorkerLoadError,
  PythonWorkerStatus
};

type PythonLaunchCandidate = {
  command: string;
  argsPrefix?: string[];
  source: string;
};

const MAX_BRIDGE_FRAME_SIZE = getByteLimitEnv(
  "NODETOOL_BRIDGE_MAX_FRAME_SIZE",
  256 * 1024 * 1024
);
const PYTHON_BRIDGE_ALLOWED_IN_PRODUCTION =
  safeProcessEnv()["NODETOOL_ALLOW_PYTHON_BRIDGE_IN_PRODUCTION"] === "1";

function isProductionMode(): boolean {
  return safeProcessEnv()["NODETOOL_ENV"] === "production";
}

export class PythonStdioBridge extends PythonBridgeBase {
  private _process: ChildProcess | null = null;
  /** Monotonic transport generation to ignore late events from superseded processes. */
  private _transportGeneration = 0;
  /** Detaches listeners from the currently active child process. */
  private _detachCurrentProcess: (() => void) | null = null;
  /** Incremental length-prefixed frame decoder for stdout. */
  private _frameDecoder = new FrameDecoder({
    maxFrameSize: MAX_BRIDGE_FRAME_SIZE
  });
  /** Recent stderr lines from the worker for diagnostics. */
  private _recentStderr: string[] = [];

  constructor(options: PythonBridgeOptions = {}) {
    super(options);
  }

  // ── Connection guard ───────────────────────────────────────────────

  protected override _assertCanConnect(): void {
    if (isProductionMode() && !PYTHON_BRIDGE_ALLOWED_IN_PRODUCTION) {
      throw missingRuntimePackageError("Python worker", "python");
    }
  }

  // ── Transport: spawn & stdio setup ─────────────────────────────────

  protected override async _openTransport(): Promise<void> {
    const candidates = this._getPythonLaunchCandidates();
    let lastError: Error | null = null;
    const settingsEnv = await this._resolveSettingsEnv();

    for (const candidate of candidates) {
      try {
        await this._spawnCandidate(candidate, settingsEnv);
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }

    throw missingRuntimePackageError("Python worker", "python", lastError, {
      reason: lastError && !("code" in lastError && lastError.code === "ENOENT") ? "broken" : "missing"
    });
  }

  /**
   * Environment from the host's `workerEnv` hook (settings the worker reads
   * at start, such as NODETOOL_TORCH_DEVICE). A failing hook is logged and
   * ignored: the worker then starts with the inherited environment only.
   */
  private async _resolveSettingsEnv(): Promise<Record<string, string>> {
    if (!this._options.workerEnv) {
      return {};
    }
    try {
      return await this._options.workerEnv();
    } catch (error) {
      log.warn("Could not resolve worker environment from settings", {
        error: error instanceof Error ? error.message : String(error)
      });
      return {};
    }
  }

  private async _spawnCandidate(
    candidate: PythonLaunchCandidate,
    settingsEnv: Record<string, string> = {}
  ): Promise<void> {
    const args = [
      ...(candidate.argsPrefix ?? []),
      "-m",
      "nodetool.worker",
      "--stdio",
      ...(this._options.workerArgs ?? [])
    ];

    return new Promise<void>((resolve, reject) => {
      const proc = spawn(candidate.command, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          // Default before the spread so a user-set value still wins. Reduces
          // CUDA allocator fragmentation (the WDDM PCIe-spill on VAE decode);
          // only takes effect when set before torch initializes CUDA, which is
          // why it belongs here rather than in a node's process().
          PYTORCH_CUDA_ALLOC_CONF: "expandable_segments:True",
          // The options object is built before `spawn` runs, so a bare
          // `process.env` here would throw `ReferenceError` off-Node instead
          // of the `notOnNode("node:child_process.spawn")` this file goes out
          // of its way to raise.
          ...safeProcessEnv(),
          // Values saved in Settings win over the inherited environment, the
          // order provider settings resolve in (`getSecret`).
          ...settingsEnv,
          TQDM_DISABLE: "1",
          HF_HUB_DISABLE_PROGRESS_BARS: "1",
          TRANSFORMERS_VERBOSITY: "error"
        }
      });
      const gen = ++this._transportGeneration;
      this._process = proc;
      const isCurrent = (): boolean =>
        this._transportGeneration === gen && this._process === proc;

      let ready = false;
      let stderrOutput = "";
      let settled = false;
      const startupTimeoutMs = this._options.startupTimeoutMs ?? 20000;

      const detachListeners = (): void => {
        proc.stdout?.off("data", onStdoutData);
        proc.stderr?.off("data", onStderrData);
        proc.off("error", onProcError);
        proc.off("exit", onProcExit);
        proc.stdin?.off("error", onStdinError);
        // Keep a harmless error sink on the dying process's stdin so any late
        // EPIPE during shutdown never turns into an uncaught EventEmitter error.
        if (proc.stdin && proc.stdin.listenerCount("error") === 0) {
          proc.stdin.on("error", () => {});
        }
      };
      this._detachCurrentProcess = detachListeners;

      const startupTimer = setTimeout(() => {
        settleError(
          new Error(
            `Python worker did not become ready within ${startupTimeoutMs}ms.` +
              (stderrOutput.trim()
                ? ` Recent stderr: ${stderrOutput.trim()}`
                : "")
          )
        );
      }, startupTimeoutMs);

      const settleError = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        // Tear down this candidate so a timed-out or failed spawn doesn't leak:
        // its stdout handler would keep appending to the SHARED frame decoder
        // (desyncing the next candidate's frame stream) and the heavy worker
        // (mid torch/CUDA import) would stay alive forever.
        detachListeners();
        try {
          proc.kill();
        } catch {
          // already dead
        }
        if (isCurrent()) {
          this._transportGeneration += 1;
          this._process = null;
          this._detachCurrentProcess = null;
          this._connected = false;
          this._frameDecoder.reset();
        }
        reject(error);
      };

      const settleSuccess = () => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        resolve();
      };

      // Stdout is binary protocol data — accumulate and parse frames.
      const onStdoutData = (chunk: Buffer): void => {
        if (!isCurrent()) return;
        this._drainFrames(chunk);
      };

      // Stderr carries logs and the readiness signal.
      const onStderrData = (chunk: Buffer): void => {
        if (!isCurrent()) return;
        const text = chunk.toString();
        stderrOutput += text;
        this._rememberStderr(text);
        this.emit("stderr", text);

        if (!ready && text.includes("NODETOOL_STDIO_READY")) {
          ready = true;
          this._connected = true;
          settleSuccess();
        }
      };

      const onProcError = (err: Error): void => {
        if (!isCurrent()) return;
        if (!ready) settleError(err);
      };

      // stdin is a separate stream (EventEmitter) from the ChildProcess, so
      // proc.on("error") does NOT cover write failures. Without this listener a
      // broken-pipe write (EPIPE/ECONNRESET while the worker is exiting) emits
      // an unhandled 'error' that crashes the whole Node backend. Fail the
      // in-flight requests instead.
      const onStdinError = (err: Error): void => {
        if (!isCurrent()) return;
        this._connected = false;
        if (!ready) {
          settleError(err);
        } else {
          this._rejectAllPending(
            new Error(`Python worker stdin error: ${err.message}`)
          );
        }
      };

      const onProcExit = (code: number | null): void => {
        if (!isCurrent()) return;
        this._connected = false;
        this._process = null;
        this._detachCurrentProcess = null;

        if (!ready) {
          const detail = stderrOutput.trim();
          // The most common cause of this failure in shipped builds is that
          // the JS side was published ahead of the matching nodetool-core
          // Python wheel, so the older worker doesn't know `--stdio`. Give
          // users an actionable message instead of raw argparse output.
          if (/unrecognized arguments:.*--stdio/.test(detail)) {
            settleError(
              new Error(
                "The bundled Python environment is outdated and does not " +
                  "support the new stdio worker protocol. Please reinstall " +
                  "the Python environment from Settings → Packages " +
                  "(Reinstall environment) to update nodetool-core. " +
                  `Worker source: ${candidate.source} (${candidate.command}).`
              )
            );
            return;
          }
          settleError(
            new Error(
              detail ||
                `Python worker (${candidate.source}: ${candidate.command}) exited before startup with code ${code}`
            )
          );
          return;
        }

        this.emit("exit", code);
        const exitErr = new Error(`Python worker exited with code ${code}`);
        for (const [, req] of this._pending) {
          req.reject(exitErr);
        }
        this._pending.clear();
        for (const [, req] of this._pendingStream) {
          req.reject(exitErr);
        }
        this._pendingStream.clear();
      };

      proc.stdout!.on("data", onStdoutData);
      proc.stderr!.on("data", onStderrData);
      proc.on("error", onProcError);
      proc.stdin!.on("error", onStdinError);
      proc.on("exit", onProcExit);
    });
  }

  // ── Frame reader ───────────────────────────────────────────────────

  /** Extract complete length-prefixed frames from a stdout chunk. */
  private _drainFrames(chunk: Buffer): void {
    // Dispatch every valid frame as soon as `FrameDecoder.push` extracts it,
    // so frames preceding a corrupt one (a bad length prefix later in the
    // same chunk) still reach `_handleMessage` — only the protocol failure
    // itself is deferred to after dispatch.
    try {
      this._frameDecoder.push(chunk, (payload) => {
        try {
          const msg = unpackBridgeMessage(payload);
          this._handleMessage(msg);
        } catch (err) {
          throw new Error(`Failed to decode msgpack frame: ${err}`);
        }
      });
    } catch (err) {
      if (err instanceof FrameSizeError) {
        const stderrHint = this.getRecentStderrSummary(6);
        const desyncHint =
          "This usually means the Python worker wrote non-protocol data to stdout " +
          "(for example a library print/progress bar), desynchronizing the msgpack frame stream.";
        this._failProtocol(
          new Error(
            `${err.message}. ${desyncHint}` +
              (stderrHint ? ` Recent stderr: ${stderrHint}` : "")
          )
        );
        return;
      }
      this._failProtocol(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private _failProtocol(error: Error): void {
    log.error(error.message);
    this._rejectAllPending(error);
    this.close();
  }

  // ── Send ───────────────────────────────────────────────────────────

  protected override _send(msg: Record<string, unknown>): void {
    if (!this._process?.stdin || !this._connected) {
      throw new Error("Not connected to Python worker");
    }
    const payload = Buffer.from(packBridgeMessage(msg));
    if (payload.length > MAX_BRIDGE_FRAME_SIZE) {
      throw new Error(
        `Outgoing Python bridge frame exceeds max size (${payload.length} > ${MAX_BRIDGE_FRAME_SIZE})`
      );
    }
    // Writing to a broken pipe can throw synchronously (or emit 'error'); turn
    // it into a rejected request rather than an uncaught exception.
    try {
      this._process.stdin.write(encodeFrame(payload));
    } catch (err) {
      this._connected = false;
      throw new Error(
        `Failed to write to Python worker stdin: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  // ── Shutdown ───────────────────────────────────────────────────────

  override close(): void {
    // Advance transport generation and detach old process listeners first so
    // asynchronous exit/stdin events from the terminating worker can never
    // invalidate a subsequent connection attempt.
    this._transportGeneration += 1;
    this._detachCurrentProcess?.();
    this._detachCurrentProcess = null;
    if (this._pending.size > 0 || this._pendingStream.size > 0) {
      this._rejectAllPending(new Error("Python bridge closed"));
    }
    if (this._process) {
      // Close stdin — the Python side will exit cleanly.
      this._process.stdin?.end();
      this._process.kill();
      this._process = null;
    }
    this._connected = false;
    this._frameDecoder.reset();
  }

  /** Check if a Python interpreter can be found (without spawning). */
  hasPython(): boolean {
    if (isProductionMode() && !PYTHON_BRIDGE_ALLOWED_IN_PRODUCTION) {
      return false;
    }
    return this._getPythonLaunchCandidates().length > 0;
  }

  /**
   * For the stdio transport, availability means a local Python interpreter was
   * found (and the bridge is permitted to run in this environment). Delegates to
   * {@link hasPython}.
   */
  override isAvailable(): boolean {
    return this.hasPython();
  }

  getRecentStderrLines(limit = 12): string[] {
    return this._recentStderr.slice(-limit);
  }

  override getRecentStderrSummary(limit = 12): string | null {
    const lines = this.getRecentStderrLines(limit)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => line !== "NODETOOL_STDIO_READY");
    if (lines.length === 0) return null;
    return lines.join(" | ");
  }

  private _rememberStderr(text: string): void {
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      this._recentStderr.push(line);
    }
    if (this._recentStderr.length > 200) {
      this._recentStderr.splice(0, this._recentStderr.length - 200);
    }
  }

  // ── Python path detection ───────────────────────────────────────────

  private _getPythonLaunchCandidates(): PythonLaunchCandidate[] {
    const explicitPythonPath =
      this._options.pythonPath ?? safeProcessEnv().NODETOOL_PYTHON;
    if (explicitPythonPath) {
      return [{ command: explicitPythonPath, source: "NODETOOL_PYTHON" }];
    }

    const env = safeProcessEnv();
    const candidates: PythonLaunchCandidate[] = [];
    const condaPrefix = env.CONDA_PREFIX;
    if (condaPrefix && this._looksLikeNodeToolEnv(condaPrefix)) {
      const activeEnvPython =
        safeProcessPlatform() === "win32"
          ? join(condaPrefix, "python.exe")
          : join(condaPrefix, "bin", "python");
      if (existsSync(activeEnvPython)) {
        candidates.push({ command: activeEnvPython, source: "active CONDA_PREFIX" });
      }
    }

    const configuredEnv = runtimeLocations().condaEnv;
    const configuredPython = configuredEnv === null ? null : safeProcessPlatform() === "win32"
      ? join(configuredEnv, "python.exe") : join(configuredEnv, "bin", "python");
    if (configuredPython && existsSync(configuredPython)) {
      const candidate = { command: configuredPython, source: "configured NodeTool env" };
      if (env.NODETOOL_HOST === "source") { candidates.push(candidate); }
      else { candidates.unshift(candidate); }
    }
    candidates.push(...this._getManagedPythonPaths().map((command) => ({
      command,
      source: "NodeTool-managed env"
    })));
    const seen = new Set<string>();
    return candidates.filter((candidate) => {
      if (seen.has(candidate.command)) { return false; }
      seen.add(candidate.command);
      return true;
    });
  }

  private _looksLikeNodeToolEnv(envPath: string): boolean {
    const normalized = envPath.replaceAll("\\", "/").toLowerCase();
    const envName = basename(envPath).toLowerCase();
    return (
      envName === "nodetool" ||
      envName === "nodetool_env" ||
      envName === "conda_env" ||
      normalized.includes("/nodetool/conda_env")
    );
  }

  private _getManagedPythonPaths(): string[] {
    const home = homedir();
    const env = safeProcessEnv();
    if (safeProcessPlatform() === "win32") {
      return [
        env.ALLUSERSPROFILE
          ? join(env.ALLUSERSPROFILE, "nodetool", "conda_env", "python.exe")
          : join(
              env.APPDATA ?? join(home, "AppData", "Roaming"),
              "nodetool",
              "conda_env",
              "python.exe"
            ),
        join(home, "Miniconda3", "envs", "nodetool", "python.exe"),
        join(home, "miniconda3", "envs", "nodetool", "python.exe"),
        join(home, "Anaconda3", "envs", "nodetool", "python.exe"),
        join(home, "anaconda3", "envs", "nodetool", "python.exe"),
        String.raw`C:\ProgramData\nodetool\conda_env\python.exe`
      ].filter((c, i, a) => existsSync(c) && a.indexOf(c) === i);
    }
    if (safeProcessPlatform() === "darwin") {
      return [
        join(home, "nodetool_env", "bin", "python"),
        join(home, "miniconda3", "envs", "nodetool", "bin", "python"),
        join(home, "anaconda3", "envs", "nodetool", "bin", "python")
      ].filter((c, i, a) => existsSync(c) && a.indexOf(c) === i);
    }
    return [
      join(home, ".local", "share", "nodetool", "conda_env", "bin", "python"),
      "/opt/nodetool/conda_env/bin/python",
      join(home, "miniconda3", "envs", "nodetool", "bin", "python"),
      join(home, "anaconda3", "envs", "nodetool", "bin", "python")
    ].filter((c, i, a) => existsSync(c) && a.indexOf(c) === i);
  }
}
