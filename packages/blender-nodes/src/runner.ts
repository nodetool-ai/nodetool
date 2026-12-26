/**
 * The runner interface and its local implementation (D6).
 *
 * The runner works on logical files and nothing else. No scratch directory,
 * no argv, and no path crosses the interface, so the local and worker
 * implementations differ only in where the bytes go.
 */

import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  IS_NODE,
  createLogger,
  importHidden,
  safeProcessEnv
} from "@nodetool-ai/config";
import { runHostBinary } from "@nodetool-ai/runtime";
import type {
  BlenderExecutorOptions,
  BlenderExecutorResult,
  BlenderWorkerJob,
  PythonBridge,
  PythonBridgeOptions
} from "@nodetool-ai/runtime";

import {
  resolveBlenderBinary,
  scrubbedBlenderEnv
} from "./blender-binary.js";
import { EMBEDDED_BLENDER_OPS } from "./embedded-ops.js";
import {
  blenderResultSchema,
  jobFileNameSchema,
  type BlenderJob,
  type BlenderResultStats
} from "./job.js";

const log = createLogger("nodetool.blender-nodes.runner");

export interface SpanLike {
  setAttribute(key: string, value: string | number | boolean): void;
}

type SpanAttributes = Record<string, string | number | boolean | undefined>;

interface NodeRuntimeHelpers {
  createPythonBridge?: (options?: PythonBridgeOptions) => PythonBridge;
  executeBlender?: (
    bridge: PythonBridge,
    job: BlenderWorkerJob,
    inputs: Record<string, Uint8Array>,
    options: BlenderExecutorOptions
  ) => Promise<BlenderExecutorResult>;
  withSpan?: <T>(
    name: string,
    attributes: SpanAttributes,
    fn: (span: SpanLike | null) => Promise<T>
  ) => Promise<T>;
}

let nodeRuntimePromise: Promise<NodeRuntimeHelpers | null> | null = null;

function loadNodeRuntime(): Promise<NodeRuntimeHelpers | null> {
  if (!IS_NODE) return Promise.resolve(null);
  if (nodeRuntimePromise === null) {
    nodeRuntimePromise = importHidden<NodeRuntimeHelpers>(
      "@nodetool-ai/runtime"
    ).catch(() => null);
  }
  return nodeRuntimePromise;
}

/**
 * Wrap `fn` in an OTel span on Node.js when telemetry is available; pass
 * through with `null` span in non-Node runtimes (QuickJS guest).
 */
export async function withOptionalSpan<T>(
  name: string,
  attributes: SpanAttributes,
  fn: (span: SpanLike | null) => Promise<T>
): Promise<T> {
  const rt = await loadNodeRuntime();
  if (rt?.withSpan) {
    return rt.withSpan(name, attributes, fn);
  }
  return fn(null);
}

/** Per-output byte cap, overridable per call. */
export const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
/** Cap on the sum of all outputs, overridable per call. */
export const MAX_TOTAL_OUTPUT_BYTES = 1024 * 1024 * 1024;
/** Ceiling on declared outputs. */
export const MAX_OUTPUT_COUNT = 32;

/** Last bytes of stderr carried on a `bad_result`. */
const STDERR_TAIL_BYTES = 4 * 1024;

/** Exit code `run_job.py` uses for "the script raised" (D5). */
const PYTHON_EXIT_CODE = 64;

export type BlenderJobErrorCode =
  | "import_failed"
  | "no_geometry"
  | "no_camera"
  | "unsupported_format"
  | "render_failed"
  | "export_failed"
  | "bake_failed"
  | "bad_job"
  | "bad_result"
  | "missing_output"
  | "output_too_large"
  | "timeout"
  /** `NODETOOL_WORKER_URL` names a worker that does not run Blender. */
  | "worker_unavailable";

export class BlenderJobError extends Error {
  readonly code: BlenderJobErrorCode;
  constructor(
    code: BlenderJobErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "BlenderJobError";
    this.code = code;
  }
}

export interface BlenderRunOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  onProgress?: (frame: number, total: number) => void;
  /** Per-output byte cap. Default MAX_OUTPUT_BYTES (512 MiB). */
  maxOutputBytes?: number;
  /** Cap on the sum of all outputs. Default MAX_TOTAL_OUTPUT_BYTES (1 GiB). */
  maxTotalOutputBytes?: number;
  /**
   * Ceiling on declared outputs. Default {@link MAX_OUTPUT_COUNT}. Raised only
   * by the 3D bake, whose PNG sequence is one declared output per frame; the
   * byte caps above still bound what that costs.
   */
  maxOutputCount?: number;
  /**
   * Parent directory for the per-run scratch directory. `runBlenderJob`
   * derives this from `context.workspace.scratchDir()` (D6 step 1), so the
   * run stages through the workspace seam instead of a bare temp path. The
   * constructor option below is only a test override.
   */
  scratchParent?: string;
}

export interface BlenderRunResult {
  /** Keyed by `job.outputs` name. Only declared outputs are ever read. */
  outputs: Record<string, Uint8Array>;
  stats: BlenderResultStats;
  /** Blender's exit code. Present on local runs. */
  exitCode?: number;
  /**
   * How long the run waited for the `render` concurrency slot, in
   * milliseconds. The local runner copies it from `runHostBinary`; fakes
   * leave it unset.
   */
  queuedMs?: number;
}

export interface BlenderRunner {
  readonly kind: "local" | "worker";
  run(
    job: BlenderJob,
    inputs: Record<string, Uint8Array>,
    options: BlenderRunOptions
  ): Promise<BlenderRunResult>;
}

export interface LocalBlenderRunnerOptions {
  /**
   * Parent directory for the per-run scratch directory. Test-only override:
   * production always arrives through `BlenderRunOptions.scratchParent`,
   * which `runBlenderJob` derives from `context.workspace.scratchDir()`.
   */
  scratchParent?: string;
  /** Already resolved executable for this user-scoped run. */
  binaryPath?: string;
}

export interface WorkerBlenderRunnerOptions {
  /**
   * An already-managed worker bridge. The caller retains ownership and must
   * close it. When omitted, each run creates and closes a bridge configured
   * from `workerUrl` / `workerToken` or `NODETOOL_WORKER_URL` and
   * `NODETOOL_WORKER_TOKEN`.
   */
  bridge?: PythonBridge;
  /** WebSocket URL of the remote worker. Overrides `NODETOOL_WORKER_URL`. */
  workerUrl?: string;
  /**
   * Shared-secret bearer token for the remote worker. Overrides
   * `NODETOOL_WORKER_TOKEN` when present (including `null` or `""` to clear
   * a host token on an isolated context).
   */
  workerToken?: string | null;
}

let workerBridgeFactoryForTesting:
  | ((options?: PythonBridgeOptions) => PythonBridge)
  | null = null;

/** Test seam for D7 selection without opening a real worker socket. */
export function __setWorkerBlenderBridgeFactoryForTesting(
  factory: ((options?: PythonBridgeOptions) => PythonBridge) | null
): void {
  workerBridgeFactoryForTesting = factory;
}

/**
 * Directory holding the vendored `run_job.py` op script, which differs by
 * deployment and is checked rather than assumed (same shape as
 * `bundledFontsDir` in `@nodetool-ai/timeline`):
 *
 * - a checkout or an npm install resolves `packages/blender-nodes/blender_ops/`,
 *   one level above this module's `dist/` output;
 * - the packaged backend is one flat `server.mjs`, so `import.meta.url` is the
 *   bundle root and `bundle-backend.mjs` stages the directory beside it as
 *   `_blender_ops/`.
 *
 * Throws naming the expected entry point when neither exists, so a missing
 * stage fails here with the fix instead of inside Blender's stderr tail.
 */
export function resolveOpScriptDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, "..", "blender_ops"),
    path.join(here, "_blender_ops")
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, "run_job.py"))) return dir;
  }
  throw new BlenderJobError(
    "bad_result",
    `Blender op scripts not found. Tried ${candidates.join(" and ")}. ` +
      `In dev, check packages/blender-nodes/blender_ops/ exists; in the ` +
      `packaged app, check bundle-backend.mjs staged _blender_ops/.`
  );
}

/** Ensure every input and output filename stays a bare non-reserved file name. */
function validateJobFileNames(job: BlenderJob): void {
  if (!jobFileNameSchema.safeParse(job.inputs.model).success) {
    throw new BlenderJobError(
      "bad_job",
      `Invalid Blender input file name "${job.inputs.model}".`
    );
  }
  for (const [name, file] of Object.entries(job.outputs)) {
    if (!jobFileNameSchema.safeParse(file).success) {
      throw new BlenderJobError(
        "bad_job",
        `Invalid Blender output file name "${file}" for output "${name}".`
      );
    }
  }
}

function stderrTail(stderr: string): string {
  return Buffer.from(stderr, "utf8").subarray(-STDERR_TAIL_BYTES).toString("utf8");
}

/** Blender prints `Fra:<n>` lines on stderr during animation renders. */
function parseProgressFrame(line: string): number | null {
  const match = /^Fra:(\d+)\b/.exec(line.trim());
  return match ? Number(match[1]) : null;
}

function progressCounts(job: BlenderJob, frame: number, total = frame): [number, number] {
  if (job.job.op === "render_animation") {
    const { frame_start, frame_end } = job.job.params;
    if (
      Number.isInteger(frame_start) &&
      Number.isInteger(frame_end) &&
      frame_end >= frame_start
    ) {
      return [frame - frame_start + 1, frame_end - frame_start + 1];
    }
  }
  return [frame, total];
}

export class LocalBlenderRunner implements BlenderRunner {
  readonly kind = "local" as const;
  private readonly scratchParent: string | undefined;
  private readonly binaryPath: string | undefined;

  constructor(options: LocalBlenderRunnerOptions = {}) {
    this.scratchParent = options.scratchParent;
    this.binaryPath = options.binaryPath;
  }

  async run(
    job: BlenderJob,
    inputs: Record<string, Uint8Array>,
    options: BlenderRunOptions
  ): Promise<BlenderRunResult> {
    // The wall clock this run started on: a `.crash.txt` older than this
    // belongs to an earlier run (or the user's own interactive Blender on
    // a shared `$TMPDIR`) and must not be attached to this run's failure.
    const runStartMs = Date.now();
    // Refuse before resolving a binary: without a scratch parent there is
    // no seam to stage through, and no tmpdir fallback exists.
    const parent = options.scratchParent ?? this.scratchParent;
    if (parent === undefined) {
      throw new BlenderJobError(
        "bad_job",
        `LocalBlenderRunner has no scratch directory: pass scratchParent ` +
          `in BlenderRunOptions (runBlenderJob derives it from ` +
          `context.workspace.scratchDir()).`
      );
    }
    validateJobFileNames(job);
    const binary = await resolveBlenderBinary({
      configuredPath: this.binaryPath
    });
    const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    const maxTotalOutputBytes =
      options.maxTotalOutputBytes ?? MAX_TOTAL_OUTPUT_BYTES;

    // Step 1: own a scratch directory under the workspace seam; write each
    // input under its declared bare file name, then `job.json`. Only the
    // per-run directory the runner creates is deleted in step 6 — never the
    // parent, which on a local workspace is the workspace itself.
    const cwd = await mkdtemp(path.join(parent, "nodetool-blender-"));
    try {
      for (const [name, bytes] of Object.entries(inputs)) {
        const file = declaredInputFile(job, name);
        if (file === undefined) {
          throw new BlenderJobError(
            "bad_job",
            `Input "${name}" is not declared in job.inputs.`
          );
        }
        await writeFile(path.join(cwd, file), bytes);
      }
      await writeFile(path.join(cwd, "job.json"), JSON.stringify(job));

      // The user's add-ons and startup scripts never load: the BLENDER_USER_*
      // dirs point at an empty directory the runner owns.
      const userDir = path.join(cwd, "blender-user");
      await mkdir(path.join(userDir, "config"), { recursive: true });
      await mkdir(path.join(userDir, "scripts"), { recursive: true });
      await mkdir(path.join(userDir, "extensions"), { recursive: true });
      const env = scrubbedBlenderEnv();
      env["BLENDER_USER_CONFIG"] = path.join(userDir, "config");
      env["BLENDER_USER_SCRIPTS"] = path.join(userDir, "scripts");
      env["BLENDER_USER_EXTENSIONS"] = path.join(userDir, "extensions");
      // Blender's Python byte-compiles the op scripts where it finds them,
      // which for a source checkout is the tree itself. Two runs at once then
      // disagree about what blender_ops holds.
      env["PYTHONDONTWRITEBYTECODE"] = "1";

      const runJobScript = IS_NODE
        ? path.join(resolveOpScriptDir(), "run_job.py")
        : await stageEmbeddedOpScripts(cwd);

      // Step 2: spawn through the bounded host binary runner.
      const argv = [
        "-b",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code",
        String(PYTHON_EXIT_CODE),
        "--python",
        runJobScript,
        "--",
        "job.json"
      ];
      const onProgress = options.onProgress;
      let result: Awaited<ReturnType<typeof runHostBinary>>;
      try {
        result = await runHostBinary(binary.path, argv, {
          cwd,
          timeoutMs: options.timeoutMs,
          signal: options.signal,
          concurrencyClass: "render",
          env,
          onStderrLine:
            onProgress === undefined
              ? undefined
              : (line: string) => {
                  const frame = parseProgressFrame(line);
                  if (frame !== null) onProgress(...progressCounts(job, frame));
                }
        });
      } catch (err) {
        // Cancellation rejects with the abort reason: pass it through
        // unwrapped so the node rejects with the abort reason.
        if (options.signal?.aborted) throw err;
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("timed out after")) {
          throw new BlenderJobError(
            "timeout",
            `Blender render timed out after ${options.timeoutMs}ms. ` +
              `Lower the samples, use EEVEE, or raise the timeout.`
          );
        }
        throw new BlenderJobError(
          "bad_result",
          `Blender run failed before producing a result: ${message}`
        );
      }

      if (isTimeout(result)) {
        throw new BlenderJobError(
          "timeout",
          `Blender render timed out after ${options.timeoutMs}ms. ` +
            `Lower the samples, use EEVEE, or raise the timeout.`
        );
      }

      // Step 3: read `result.json`. A missing or unparsable file is
      // `bad_result` carrying the last 4 KiB of stderr (plus the `.crash.txt`
      // Blender leaves on a segfault, when present).
      const parsed = await readResult(cwd, result.stderr, runStartMs);

      // Step 4: the op's own failure.
      if (!parsed.ok) {
        throw new BlenderJobError(parsed.error.code, parsed.error.message);
      }

      // Step 5: read only the outputs `job.outputs` declared. A name in
      // `produced` the job did not declare is ignored at warn; a path inside
      // `result.json` is never opened — the result carries no paths at all.
      const declared = Object.entries(job.outputs);
      const produced = new Set(parsed.produced);
      for (const name of parsed.produced) {
        if (!(name in job.outputs)) {
          log.warn(`Blender produced undeclared output "${name}"; ignoring.`);
        }
      }
      // Stat every declared output without following symlinks before reading
      // any byte, so symlinks and byte caps throw before a file enters memory.
      let total = 0;
      const nonRegularOutputs: Array<[string, string]> = [];
      for (const [name, file] of declared) {
        if (!produced.has(name)) {
          throw new BlenderJobError(
            "missing_output",
            `Blender did not produce declared output "${name}" (file "${file}").`
          );
        }
        let entry: Awaited<ReturnType<typeof lstat>>;
        try {
          entry = await lstat(path.join(cwd, file));
        } catch {
          throw new BlenderJobError(
            "missing_output",
            `Blender did not produce declared output "${name}": file "${file}" is missing.`
          );
        }
        if (entry.isSymbolicLink()) {
          throw new BlenderJobError(
            "bad_result",
            `Output "${name}" (file "${file}") is a symbolic link and cannot be read.`
          );
        }
        const size = entry.size;
        if (size > maxOutputBytes) {
          throw new BlenderJobError(
            "output_too_large",
            `Output "${name}" is ${size} bytes, above the ${maxOutputBytes}-byte per-output cap.`
          );
        }
        total += size;
        if (total > maxTotalOutputBytes) {
          throw new BlenderJobError(
            "output_too_large",
            `Outputs total ${total} bytes, above the ${maxTotalOutputBytes}-byte total cap (reached at "${name}").`
          );
        }
        if (!entry.isFile()) {
          nonRegularOutputs.push([name, file]);
        }
      }
      if (nonRegularOutputs.length > 0) {
        const [name, file] = nonRegularOutputs[0]!;
        throw new BlenderJobError(
          "bad_result",
          `Output "${name}" (file "${file}") is not a regular file.`
        );
      }
      const outputs: Record<string, Uint8Array> = {};
      for (const [name, file] of declared) {
        outputs[name] = new Uint8Array(
          await readFile(path.join(cwd, file))
        );
      }
      return {
        outputs,
        stats: parsed.stats,
        exitCode: result.exitCode,
        queuedMs: result.queuedMs
      };
    } finally {
      // Step 6: the scratch directory goes away on every path — abort,
      // timeout, and the cap errors included.
      await rm(cwd, { recursive: true, force: true });
    }
  }
}

/**
 * Worker implementation of the runner contract (Stage 4b, D6).
 *
 * The worker image carries Blender but not the NodeTool ops. Every run sends
 * the complete ops tree as extra blobs, keyed by paths relative to
 * `blender_ops/`, so its scripts match the NodeTool release that issued the
 * job. Workflow inputs remain the only entries in `job.inputs`.
 */
export class WorkerBlenderRunner implements BlenderRunner {
  readonly kind = "worker" as const;
  private readonly bridge: PythonBridge | undefined;
  private readonly workerUrl: string | undefined;
  private readonly workerToken: string | undefined;
  private readonly hasWorkerToken: boolean;

  constructor(options: WorkerBlenderRunnerOptions = {}) {
    this.bridge = options.bridge;
    this.workerUrl = options.workerUrl;
    this.hasWorkerToken = "workerToken" in options;
    this.workerToken = options.workerToken ?? undefined;
  }

  /** Connect and check the worker status without retaining an owned socket. */
  async assertAvailable(
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<void> {
    await withOptionalSpan(
      "blender.worker.status",
      { "rpc.system": "websocket", "rpc.method": "worker.status" },
      () =>
        this.withBridge(async (bridge) => {
          if (!bridge.supportsBlender()) {
            throw workerUnavailable();
          }
        }, options.signal, options.timeoutMs)
    );
  }

  async run(
    job: BlenderJob,
    inputs: Record<string, Uint8Array>,
    options: BlenderRunOptions
  ): Promise<BlenderRunResult> {
    validateJobFileNames(job);
    const runStartedAt = Date.now();
    const extraBlobs = await readBlenderOpBlobs();
    try {
      return await this.withBridge(async (bridge) => {
        if (!bridge.supportsBlender()) {
          throw workerUnavailable();
        }
        const rt = await loadNodeRuntime();
        if (!rt?.executeBlender) {
          throw workerUnavailable();
        }
        const remainingTimeoutMs = Math.max(
          1,
          options.timeoutMs - (Date.now() - runStartedAt)
        );
        const result = await rt.executeBlender(bridge, job, inputs, {
          timeoutMs: remainingTimeoutMs,
          signal: options.signal,
          onProgress: options.onProgress
            ? (frame, total) => options.onProgress?.(...progressCounts(job, frame, total))
            : undefined,
          maxOutputBytes: options.maxOutputBytes ?? MAX_OUTPUT_BYTES,
          maxTotalOutputBytes:
            options.maxTotalOutputBytes ?? MAX_TOTAL_OUTPUT_BYTES,
          extraBlobs
        });
        return { outputs: result.outputs, stats: result.stats };
      }, options.signal, Math.max(1, options.timeoutMs - (Date.now() - runStartedAt)));
    } catch (err) {
      if (err instanceof Error && isBlenderExecutorError(err)) {
        throw workerErrorToJobError(err);
      }
      throw err;
    }
  }

  private async withBridge<T>(
    operation: (bridge: PythonBridge) => Promise<T>,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<T> {
    const bridge =
      this.bridge ??
      (workerBridgeFactoryForTesting
        ? workerBridgeFactoryForTesting(
            buildWorkerBridgeOptions({
              workerUrl: this.workerUrl,
              workerToken: this.workerToken,
              hasWorkerToken: this.hasWorkerToken
            })
          )
        : await createConfiguredWorkerBridge({
            workerUrl: this.workerUrl,
            workerToken: this.workerToken,
            hasWorkerToken: this.hasWorkerToken
          }));
    const ownsBridge = this.bridge === undefined;
    try {
      if (signal?.aborted) {
        throw signal.reason ?? new Error("Operation aborted.");
      }
      await waitForAbort(bridge.ensureConnected(), signal, timeoutMs);
      return await operation(bridge);
    } finally {
      if (ownsBridge) bridge.close();
    }
  }
}

/** Wait for a bridge connection without leaving a cancelled run pending. */
async function waitForAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  timeoutMs?: number
): Promise<T> {
  if (signal === undefined && timeoutMs === undefined) return promise;
  if (signal?.aborted) throw signal.reason ?? new Error("Operation aborted.");

  let abortHandler: (() => void) | undefined;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const aborted =
    signal === undefined
      ? null
      : new Promise<never>((_, reject) => {
          abortHandler = () =>
            reject(signal.reason ?? new Error("Operation aborted."));
          signal.addEventListener("abort", abortHandler, { once: true });
        });
  const timedOut =
    timeoutMs === undefined
      ? null
      : new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(
              new BlenderJobError(
                "timeout",
                `Blender worker connection timed out after ${timeoutMs}ms.`
              )
            );
          }, Math.max(1, timeoutMs));
  });
  try {
    const racers = [promise];
    if (aborted !== null) racers.push(aborted);
    if (timedOut !== null) racers.push(timedOut);
    return await Promise.race(racers);
  } finally {
    if (abortHandler && signal) signal.removeEventListener("abort", abortHandler);
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
  }
}

async function stageEmbeddedOpScripts(cwd: string): Promise<string> {
  const opsRoot = path.join(cwd, "blender_ops");
  await mkdir(path.join(opsRoot, "ops"), { recursive: true });
  for (const [relPath, content] of Object.entries(EMBEDDED_BLENDER_OPS)) {
    await writeFile(path.join(opsRoot, relPath), content, "utf8");
  }
  return path.join(opsRoot, "run_job.py");
}

interface ResolvedWorkerBridgeConfig {
  workerUrl?: string;
  workerToken?: string;
  hasWorkerToken: boolean;
}

function buildWorkerBridgeOptions(
  config: ResolvedWorkerBridgeConfig
): PythonBridgeOptions {
  const wsUrl = (
    config.workerUrl !== undefined
      ? config.workerUrl
      : safeProcessEnv()["NODETOOL_WORKER_URL"]
  )?.trim();
  const bridgeOptions: PythonBridgeOptions = {};
  if (wsUrl) {
    bridgeOptions.wsUrl = wsUrl;
  }
  if (config.hasWorkerToken) {
    // Explicit token (including empty string to clear a host token on an
    // isolated context) overrides `process.env.NODETOOL_WORKER_TOKEN`.
    bridgeOptions.workerToken = config.workerToken ?? "";
  }
  return bridgeOptions;
}

async function createConfiguredWorkerBridge(
  config: ResolvedWorkerBridgeConfig
): Promise<PythonBridge> {
  const bridgeOptions = buildWorkerBridgeOptions(config);
  if (!bridgeOptions.wsUrl) {
    throw new BlenderJobError(
      "bad_job",
      "WorkerBlenderRunner requires NODETOOL_WORKER_URL."
    );
  }
  const rt = await loadNodeRuntime();
  if (!rt?.createPythonBridge) {
    throw workerUnavailable();
  }
  return rt.createPythonBridge(bridgeOptions);
}

function workerUnavailable(): BlenderJobError {
  return new BlenderJobError(
    "worker_unavailable",
    "The NodeTool worker at NODETOOL_WORKER_URL does not report Blender as " +
      "enabled. Install Blender on the worker, or unset NODETOOL_WORKER_URL " +
      "to run Blender locally."
  );
}

function isBlenderExecutorError(
  error: Error
): error is Error & { code: string } {
  // SAFETY: BlenderExecutorError instances carry a string `code` property.
  const coded = error as Error & { code?: string };
  return (
    error.name === "BlenderExecutorError" &&
    Boolean(coded.code)
  );
}

function isBlenderJobErrorCode(code: string): code is BlenderJobErrorCode {
  switch (code) {
    case "import_failed":
    case "no_geometry":
    case "no_camera":
    case "unsupported_format":
    case "render_failed":
    case "export_failed":
    case "bake_failed":
    case "bad_job":
    case "bad_result":
    case "missing_output":
    case "output_too_large":
    case "timeout":
    case "worker_unavailable":
      return true;
    default:
      return false;
  }
}

function workerErrorToJobError(error: Error & { code: string }): BlenderJobError {
  if (isBlenderJobErrorCode(error.code)) {
    return new BlenderJobError(error.code, error.message);
  }
  return new BlenderJobError(
    "bad_result",
    `Blender worker returned unknown error code "${error.code}": ${error.message}`
  );
}

async function readBlenderOpBlobs(): Promise<Record<string, Uint8Array>> {
  const root = resolveOpScriptDir();
  const blobs: Record<string, Uint8Array> = {};
  await collectOpBlobs(root, root, blobs);
  return blobs;
}

/** Python's byte-cache directory, written beside the sources it compiles. */
const PYTHON_BYTECODE_DIR = "__pycache__";

async function collectOpBlobs(
  root: string,
  dir: string,
  blobs: Record<string, Uint8Array>
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // Bytecode a previous run left behind is not ours to ship: it is keyed
      // to one Python version, and the worker recompiles from the sources.
      if (entry.name === PYTHON_BYTECODE_DIR) continue;
      await collectOpBlobs(root, file, blobs);
      continue;
    }
    if (!entry.isFile()) continue;
    const relativePath = path.relative(root, file).split(path.sep).join("/");
    blobs[relativePath] = new Uint8Array(await readFile(file));
  }
}

/**
 * The file a job declares for a logical input name. `BlenderJob.inputs` names
 * exactly one input, so anything else is an undeclared input the caller
 * passed and the runner refuses.
 */
function declaredInputFile(job: BlenderJob, name: string): string | undefined {
  return name === "model" ? job.inputs.model : undefined;
}

function isTimeout(result: { exitCode: number; stderr: string }): boolean {
  return result.exitCode === 124 && result.stderr.includes("timed out after");
}

async function readResult(
  cwd: string,
  stderr: string,
  runStartMs: number
): Promise<
  | { ok: true; produced: string[]; stats: BlenderResultStats }
  | { ok: false; error: { code: BlenderJobErrorCode; message: string } }
> {
  const resultPath = path.join(cwd, "result.json");
  let raw: string;
  try {
    const info = await lstat(resultPath);
    if (!info.isFile()) {
      throw new Error("result.json is not a regular file");
    }
    raw = await readFile(resultPath, "utf8");
  } catch {
    throw new BlenderJobError(
      "bad_result",
      await badResultMessage(cwd, stderr, runStartMs)
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new BlenderJobError(
      "bad_result",
      await badResultMessage(cwd, stderr, runStartMs)
    );
  }
  const parsed = blenderResultSchema.safeParse(json);
  if (!parsed.success) {
    throw new BlenderJobError(
      "bad_result",
      await badResultMessage(cwd, stderr, runStartMs)
    );
  }
  const result = parsed.data;
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  return { ok: true, produced: result.produced, stats: result.stats };
}

async function badResultMessage(
  cwd: string,
  stderr: string,
  runStartMs: number
): Promise<string> {
  let message =
    `Blender finished without a parsable result.json. ` +
    `Stderr tail: ${stderrTail(stderr)}`;
  const crash = await readCrashLog(cwd, runStartMs);
  if (crash) message += ` Crash log: ${crash}`;
  return message;
}

/**
 * Contents of the `.crash.txt` Blender leaves on a segfault, when present.
 *
 * Blender writes `<name>.crash.txt` into its temp directory (`$TMPDIR`,
 * which the env allowlist forwards to the child), never into the run's
 * cwd — a run with no `.blend` file open leaves `blender.crash.txt` there.
 * Both places are checked, the temp directory first, since that is where
 * Blender really writes.
 *
 * Only a log written at or after `runStartMs` counts: the temp directory
 * is shared, so a `blender.crash.txt` from the user's own interactive
 * Blender — or from an earlier run on a shared server — would otherwise be
 * attached to every later `bad_result` for as long as it exists. The first
 * fresh log in sorted order wins.
 */
async function readCrashLog(
  cwd: string,
  runStartMs: number
): Promise<string | null> {
  const env = safeProcessEnv();
  const tmpdir =
    env["TMPDIR"] ?? env["TEMP"] ?? env["TMP"] ?? os.tmpdir();
  for (const dir of [tmpdir, cwd]) {
    if (dir === undefined || dir === "") continue;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    const crashFiles = entries
      .filter((name) => name.endsWith(".crash.txt"))
      .sort();
    for (const crashFile of crashFiles) {
      const file = path.join(dir, crashFile);
      let info: Awaited<ReturnType<typeof lstat>>;
      try {
        info = await lstat(file);
      } catch {
        continue;
      }
      if (!info.isFile() || info.mtimeMs < runStartMs) continue;
      try {
        const text = await readFile(file, "utf8");
        return Buffer.from(text, "utf8").subarray(0, STDERR_TAIL_BYTES).toString("utf8");
      } catch {
        continue;
      }
    }
  }
  return null;
}
