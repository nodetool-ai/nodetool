import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  dirname,
  isAbsolute,
  join,
  posix as posixPath,
  relative,
  resolve,
  win32 as win32Path
} from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  ClientErrorCode,
  DaemonClient,
  DaemonError,
  resolveDaemonService,
  type ResolveDaemonServiceOptions
} from "@nodetool-ai/daemon-client";
import {
  resolveSidecarNode,
  type ResolvedSidecarNode,
  type ResolveSidecarNodeOptions
} from "@nodetool-ai/native-services/locator";
import {
  BoundedUtf8Buffer,
  buildDaemonColdStartEnv,
  buildOneShotServiceEnv,
  clampTimeoutMs,
  cleanupDirectoryWithRetry,
  createLinePump,
  DEFAULT_KILL_GRACE_MS,
  DEFAULT_MAX_LINE_BYTES,
  DEFAULT_POST_EXIT_CLOSE_GRACE_MS,
  MAX_TIMEOUT_MS,
  OneShotProcessError,
  runOneShotProcess,
  type CleanupDirectoryResult,
  type CleanupFailureTarget,
  type OneShotProcessResult
} from "@nodetool-ai/native-services/process";
import {
  applySyntheticPlatformManifest,
  graphRunnerGuestBundle,
  resolveGraphRunnerService,
  type NativeRuntimeBinaryOptions,
  type ResolvedService,
  type ResolveNativeRuntimeServiceOptions
} from "./locator.js";

export type { CleanupFailureTarget };

export type GraphRunnerErrorCode =
  | "binary_not_found"
  | "guest_bundle_not_found"
  | "invalid_options"
  | "usage_error"
  | "spawn_failed"
  | "cancelled"
  | "timeout"
  | "compile_failed"
  | "protocol_error"
  | "cleanup_failed";

/** Sanitized cleanup metadata exposed on `cleanup_failed` errors (`ASTRA2-11`). */
export interface GraphRunnerCleanupFailureDetails {
  readonly code: string | undefined;
  readonly attempts: number;
  readonly failedTargets: readonly CleanupFailureTarget[];
}

export interface GraphRunnerErrorDetails {
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stderr?: string;
  readonly cause?: unknown;
  readonly cleanupError?: GraphRunnerError;
  readonly cleanupDetails?: GraphRunnerCleanupFailureDetails;
}

/** Structured error thrown by the `nodetool-graph-runner` TypeScript client. */
export class GraphRunnerError extends Error {
  readonly code: GraphRunnerErrorCode;
  readonly exitCode: number | null | undefined;
  readonly signal: NodeJS.Signals | null | undefined;
  readonly stderr: string | undefined;
  readonly cleanupError: GraphRunnerError | undefined;
  readonly cleanupDetails: GraphRunnerCleanupFailureDetails | undefined;

  constructor(
    code: GraphRunnerErrorCode,
    message: string,
    details: GraphRunnerErrorDetails = {}
  ) {
    // Never retain raw causes on cleanup_failed errors (`ASTRA2-11`).
    const safeCause = code === "cleanup_failed" ? undefined : details.cause;
    super(message, safeCause !== undefined ? { cause: safeCause } : undefined);
    this.name = "GraphRunnerError";
    this.code = code;
    this.exitCode = details.exitCode;
    this.signal = details.signal;
    this.stderr = details.stderr;
    this.cleanupError = details.cleanupError;
    this.cleanupDetails =
      details.cleanupDetails !== undefined
        ? Object.freeze({
            code: details.cleanupDetails.code,
            attempts: details.cleanupDetails.attempts,
            failedTargets: Object.freeze([...details.cleanupDetails.failedTargets])
          })
        : undefined;
  }
}

export type GraphRunnerJobStatus = "completed" | "failed" | "cancelled";

export interface GraphRunnerValidationIssue {
  readonly node_id: string;
  readonly node_type?: string | null;
  readonly property: string;
  readonly message: string;
}

/** Immutable daemon execution mode resolved once for both parent and child (`ASTRA2-4`). */
export type GraphRunnerDaemonMode = "enabled" | "connect_only" | "disabled";

export interface JobUpdateMessage {
  readonly type: "job_update";
  readonly status: string;
  readonly job_id?: string | null;
  readonly workflow_id?: string | null;
  readonly message?: string | null;
  readonly result?: {
    readonly outputs?: Record<string, unknown[]>;
    readonly [key: string]: unknown;
  } | null;
  readonly error?: string | null;
  readonly error_code?: string | null;
  readonly validation_issues?: readonly GraphRunnerValidationIssue[] | null;
  readonly missing_pack?: Record<string, unknown> | null;
  readonly traceback?: string | null;
  readonly duration?: number | null;
  readonly [key: string]: unknown;
}

export interface NodeUpdateMessage {
  readonly type: "node_update";
  readonly node_id: string;
  readonly node_name?: string;
  readonly node_type?: string;
  readonly status: string;
  readonly error?: string | null;
  readonly result?: Record<string, unknown> | null;
  readonly properties?: Record<string, unknown> | null;
  readonly job_id?: string | null;
  readonly workflow_id?: string | null;
  readonly [key: string]: unknown;
}

export interface NodeProgressMessage {
  readonly type: "node_progress";
  readonly node_id: string;
  readonly progress: number;
  readonly total: number;
  readonly chunk?: string;
  readonly job_id?: string | null;
  readonly workflow_id?: string | null;
  readonly [key: string]: unknown;
}

export interface OutputUpdateMessage {
  readonly type: "output_update";
  readonly node_id: string;
  readonly node_name?: string;
  readonly output_name: string;
  readonly value: unknown;
  readonly output_type?: string;
  readonly metadata?: Record<string, unknown>;
  readonly disposition?: "append" | "replace";
  readonly done?: boolean;
  readonly job_id?: string | null;
  readonly workflow_id?: string | null;
  readonly [key: string]: unknown;
}

export interface EdgeUpdateMessage {
  readonly type: "edge_update";
  readonly edge_id: string;
  readonly status: string;
  readonly counter?: number | null;
  readonly job_id?: string | null;
  readonly workflow_id?: string | null;
  readonly [key: string]: unknown;
}

export interface GenerationCompleteMessage {
  readonly type: "generation_complete";
  readonly node_id: string;
  readonly node_name?: string;
  readonly node_type?: string;
  readonly outputs: Record<string, unknown>;
  readonly properties?: Record<string, unknown> | null;
  readonly index?: number;
  readonly job_id?: string | null;
  readonly workflow_id?: string | null;
  readonly [key: string]: unknown;
}

export interface GenericProcessingMessage {
  readonly type: string;
  readonly [key: string]: unknown;
}

/** One NDJSON `ProcessingMessage` line printed on stdout by `nodetool-graph-runner run`. */
export type GraphRunnerMessage =
  | JobUpdateMessage
  | NodeUpdateMessage
  | NodeProgressMessage
  | OutputUpdateMessage
  | EdgeUpdateMessage
  | GenerationCompleteMessage
  | GenericProcessingMessage;

export interface GraphRunnerTriggerEvent {
  readonly node_id: string;
  readonly [key: string]: unknown;
}

export interface GraphRunnerRuntimePaths {
  readonly binary: string | null;
  readonly guestBundle: string | null;
}

export interface GraphRunnerLocatorOptions {
  readonly binary?: string;
  readonly guestBundle?: string;
  readonly locatorOptions?: ResolveNativeRuntimeServiceOptions;
}

export interface GraphRunnerCliOptions {
  /** Input parameters serialized to `--params '<json>'`. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** Trigger wake-up payload serialized to `--trigger-event '<json>'`. */
  readonly triggerEvent?: GraphRunnerTriggerEvent;
  /** Job identifier passed via `--job-id`. */
  readonly jobId?: string;
  /** Workflow identifier passed via `--workflow-id`. */
  readonly workflowId?: string;
  /** Project identifier passed via `--project-id`. */
  readonly projectId?: string;
  /** Repeat count passed via `--repeat` (integer >= 1). */
  readonly repeat?: number;
  /**
   * Append the trailing `job_update` carrying `result.outputs` via `--job-summary`.
   * Defaults to `true` so `result.outputs` is populated automatically.
   */
  readonly jobSummary?: boolean;
  /** Daemon data directory passed via `--data-dir` (excludes `noDaemon` and `modelsDb`). */
  readonly dataDir?: string;
  /** User ID passed via `--user` (default `"1"` in the runner). */
  readonly userId?: string;
  /** Disable daemon mode via `--no-daemon`. */
  readonly noDaemon?: boolean;
  /** Require an already-running daemon without cold-starting one via `--no-daemon-start`. */
  readonly noDaemonStart?: boolean;
  /** Directory granted for node SQLite files via `--sqlite-dir`. */
  readonly sqliteDir?: string;
  /** Model database filename inside `sqliteDir` via `--models-db` (requires `sqliteDir`). */
  readonly modelsDb?: string;
  /** Provider sidecar URL passed via `--sidecar-url`. */
  readonly sidecarUrl?: string;
  /** Provider sidecar bearer token passed via `NODETOOL_SIDECAR_TOKEN` env (never argv). */
  readonly sidecarToken?: string;
  /** Remote Python worker WebSocket URL passed via `--python-worker-url`. */
  readonly pythonWorkerUrl?: string;
  /** Bearer token for the Python worker passed via `NODETOOL_PYTHON_WORKER_TOKEN` env (never argv, never logged). */
  readonly pythonWorkerToken?: string;
  /** Explicit local Python worker command passed via `--python-worker-cmd`. */
  readonly pythonWorkerCmd?: string;
  /** Workspace folder passed via `--workspace`. */
  readonly workspaceDir?: string;
  /** Extra readable root directories passed via repeatable `--read-root`. */
  readonly readRoots?: readonly string[];
  /** Asset directory passed via `--asset-dir`. */
  readonly assetDir?: string;
  /** Package media directory passed via `--package-assets`. */
  readonly packageAssetsDir?: string;
  /** Path to a JSON secrets file passed via `--secrets`. */
  readonly secretsPath?: string;
  /** Grant HTTP fetch capability via `--allow-http`. */
  readonly allowHttp?: boolean;
  /** Explicitly pass `--allow-media` (`true`) or `--no-media` (`false`). */
  readonly media?: boolean;
  /** Override allowed libav media encoders via repeatable `--media-encoder`. */
  readonly mediaEncoders?: readonly string[];
  /** Enable fake providers via `--fake-providers`. */
  readonly fakeProviders?: boolean;
  /** Host lane thread count (`0..256`, `0` runs inline) passed via `--host-threads`. */
  readonly hostThreads?: number;
  /** Disable GPU acceleration via `--no-gpu` when set to `false`. */
  readonly gpu?: boolean;
  /** Pass `--gpu-readback-intermediate`. */
  readonly gpuReadbackIntermediate?: boolean;
  /** Enable newline-delimited JSON control commands on stdin via `--control-stdin`. */
  readonly controlStdin?: boolean;
  /** Cancel and exit when stdin closes (EOF) via `--exit-on-stdin-close`. */
  readonly exitOnStdinClose?: boolean;
}

export interface GraphRunnerRunArgsInput extends GraphRunnerCliOptions {
  readonly graphPath: string;
  readonly guestBundle?: string;
}

export interface GraphRunnerOutputControl {
  pauseOutput(): void;
  resumeOutput(): void;
}

/**
 * Context passed to the trusted-parent daemon startup hook (`ensureDaemon`)
 * before spawning a stripped `nodetool-graph-runner` process in daemon mode.
 */
export interface GraphRunnerEnsureDaemonContext {
  /** Immutable daemon mode (`"enabled"` cold-starts if needed; `"connect_only"` uses `start: false`). */
  readonly mode: Exclude<GraphRunnerDaemonMode, "disabled">;
  /** Resolved absolute data directory whose daemon serves `<dataDir>/nodetool.sqlite3`, or null if unresolved. */
  readonly dataDir: string | null;
  /** Full path to `<dataDir>/nodetool.sqlite3`, or null if `dataDir` could not be resolved. */
  readonly dbPath: string | null;
  /**
   * Validated explicit or co-located `nodetool-daemon` executable path;
   * `undefined` when automatic discovery is delegated to `@nodetool-ai/daemon-client`.
   */
  readonly daemonPath: string | undefined;
  /**
   * Immutable parent-filtered daemon cold-start environment (`buildDaemonColdStartEnv`),
   * preserving `SECRETS_MASTER_KEY`, `NODETOOL_DISABLE_TRIGGERS`, and validated
   * absolute runtime overrides while excluding `NODETOOL_SIDECAR_*` and provider keys.
   * Threaded directly into `DaemonClient.connect({ env })` without mutating `process.env`.
   */
  readonly daemonEnv: Readonly<Record<string, string>>;
  /** Unified effective parent environment resolved for this invocation. */
  readonly sourceEnv: Readonly<NodeJS.ProcessEnv>;
  /** Cancellation signal from the caller. */
  readonly signal?: AbortSignal;
}

/** Trusted-parent hook responsible for establishing/cold-starting `nodetool-daemon` before a daemon-backed run. */
export type GraphRunnerEnsureDaemonFn = (
  context: GraphRunnerEnsureDaemonContext
) => Promise<void>;
export interface GraphRunnerRunOptions
  extends GraphRunnerLocatorOptions,
    GraphRunnerCliOptions {
  /** Workflow graph object or raw JSON string (staged in a temporary file for the run). */
  readonly graph?: Readonly<Record<string, unknown>> | string;
  /** Path to an existing workflow graph JSON file (mutually exclusive with `graph`). */
  readonly graphPath?: string;
  /**
   * Inline secret key-value map staged to a `0o600` temporary JSON file and deleted
   * on process exit (mutually exclusive with `secretsPath`).
   */
  readonly secrets?: Readonly<Record<string, string>>;
  /** Working directory for the spawned `nodetool-graph-runner` process. */
  readonly cwd?: string;
  /** Parent environment filtered through the one-shot allowlist (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Additional non-sidecar env var names to forward from `env` / `process.env`. */
  readonly allowEnvKeys?: readonly string[];
  /** Explicit job-scoped environment overrides applied after allowlist filtering (`NODETOOL_SIDECAR_*` ignored; use `sidecarToken`). */
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
  /**
   * Optional trusted-parent daemon startup hook invoked before spawning
   * `nodetool-graph-runner` in daemon mode (defaults to connecting via
   * `@nodetool-ai/daemon-client` with the immutable daemon cold-start environment).
   */
  readonly ensureDaemon?: GraphRunnerEnsureDaemonFn;
  /** Maximum runtime in milliseconds before terminating the runner with `timeout`. */
  readonly timeoutMs?: number;
  /** Cancellation signal; aborts reject with `GraphRunnerError("cancelled")`. */
  readonly signal?: AbortSignal;
  /** Grace period before escalating `SIGTERM` to `SIGKILL` (default 3000 ms). */
  readonly killGraceMs?: number;
  /** Maximum time to wait for stdio pipes to close after child exit (default 2000 ms). */
  readonly pipeCloseGraceMs?: number;
  /** Callback invoked for each parsed `ProcessingMessage` line on stdout. */
  readonly onMessage?: (
    message: GraphRunnerMessage,
    control?: GraphRunnerOutputControl
  ) => void;
  /** Callback invoked for each diagnostic line on stderr. */
  readonly onStderrLine?: (line: string) => void;
  /** Callback invoked when best-effort staged-file cleanup fails after retries. */
  readonly onCleanupError?: (error: Error) => void;
  /** Maximum stderr bytes retained in `result.stderr` (default 64 KiB, keeping the tail). */
  readonly maxStderrBytes?: number;
  /**
   * Maximum byte length of a single stdout NDJSON record (default 16 MiB).
   * Exceeding this limit records a `protocol_error`, terminates the child,
   * and discards remaining bytes while draining stdout.
   */
  readonly maxLineBytes?: number;
  /** Alias for `maxLineBytes` controlling the maximum bytes accepted for a single stdout NDJSON line. */
  readonly maxStdoutLineBytes?: number;
  /**
   * Require strict NDJSON protocol frames and an explicit terminal `job_update`
   * on stdout (recommended for interactive runs).
   */
  readonly strictProtocol?: boolean;
  /** Retain parsed stdout messages in `result.messages` (default `true`). */
  readonly retainMessages?: boolean;
  /** Options forwarded when removing temporary staged files and directory. */
  readonly cleanupOptions?: CleanupTempDirOptions;
}

export interface GraphRunnerRunResult {
  readonly status: GraphRunnerJobStatus;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly outputs: Record<string, unknown[]>;
  readonly error: string | null;
  readonly errorCode?: string | null;
  readonly validationIssues?: readonly GraphRunnerValidationIssue[];
  readonly missingPack?: Record<string, unknown> | null;
  readonly traceback?: string | null;
  readonly cleanupError?: GraphRunnerError;
  readonly messages: readonly GraphRunnerMessage[];
  readonly stderr: string;
  readonly binary: string;
  readonly guestBundle: string;
}

export interface GraphRunnerProcess {
  readonly pid: number | undefined;
  readonly binary: string;
  readonly guestBundle: string;
  readonly args: readonly string[];
  readonly result: Promise<GraphRunnerRunResult>;
  /**
   * Push live property updates to a running node over `--control-stdin`.
   * Returns `true` when queued to an open control pipe, `false` otherwise.
   */
  updateNodeProperties(
    nodeId: string,
    properties: Record<string, unknown>
  ): boolean;
  /**
   * Request cooperative cancellation over `--control-stdin` (`{"type":"cancel"}\n`).
   * Returns `true` when queued to an open control pipe, `false` otherwise.
   */
  sendCancel(): boolean;
  /** Pause reading NDJSON frames from child stdout (backpressure). */
  pauseOutput(): void;
  /** Resume reading NDJSON frames from child stdout. */
  resumeOutput(): void;
  /** Terminate the running child process gracefully (`{"type":"cancel"}` when controlStdin is on, then `SIGTERM` and `SIGKILL`). */
  cancel(graceMs?: number): Promise<void>;
}

/** Alias for {@link GraphRunnerProcess}. */
export type GraphRunnerRunHandle = GraphRunnerProcess;

export interface CheckCanRunGraphOptions
  extends GraphRunnerLocatorOptions,
    Omit<
      GraphRunnerCliOptions,
      | "params"
      | "triggerEvent"
      | "jobId"
      | "workflowId"
      | "repeat"
      | "jobSummary"
      | "controlStdin"
      | "exitOnStdinClose"
    > {
  /** Workflow graph object or raw JSON string (staged in a `0o600` temporary file for the check). */
  readonly graph?: Readonly<Record<string, unknown>> | string;
  /** Path to an existing workflow graph JSON file (mutually exclusive with `graph`). */
  readonly graphPath?: string;
  /**
   * Inline secret key-value map staged to a `0o600` temporary JSON file and deleted
   * on process exit (mutually exclusive with `secretsPath`).
   */
  readonly secrets?: Readonly<Record<string, string>>;
  /** Working directory for the spawned `nodetool-graph-runner` process. */
  readonly cwd?: string;
  /** Parent environment filtered through the one-shot allowlist (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Additional non-sidecar env var names to forward from `env` / `process.env`. */
  readonly allowEnvKeys?: readonly string[];
  /** Explicit job-scoped environment overrides applied after allowlist filtering. */
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
  /** Optional trusted-parent daemon startup hook invoked when daemon mode is active. */
  readonly ensureDaemon?: GraphRunnerEnsureDaemonFn;
  /** Maximum runtime in milliseconds before terminating the check with `timeout`. */
  readonly timeoutMs?: number;
  /** Cancellation signal; aborts reject with `GraphRunnerError("cancelled")`. */
  readonly signal?: AbortSignal;
  /** Grace period before escalating `SIGTERM` to `SIGKILL` (default 3000 ms). */
  readonly killGraceMs?: number;
  /** Maximum time to wait for stdio pipes to close after child exit (default 2000 ms). */
  readonly pipeCloseGraceMs?: number;
  /** Callback invoked for each diagnostic line on stderr. */
  readonly onStderrLine?: (line: string) => void;
  /** Callback invoked when best-effort staged-file cleanup fails after retries. */
  readonly onCleanupError?: (error: Error) => void;
  /** Options forwarded when removing temporary staged files and directory. */
  readonly cleanupOptions?: CleanupTempDirOptions;
  /** Maximum bytes accepted from stdout during `--check-only` (default 1 MiB). */
  readonly maxStdoutBytes?: number;
}

export interface CheckCanRunGraphResult {
  readonly canRun: boolean;
  readonly reason: string;
}

export interface CompileGuestBundleOptions extends GraphRunnerLocatorOptions {
  /** Source `guest.js` path (defaults to `graphRunnerGuestBundle()`). */
  readonly bundlePath?: string;
  /** Output compiled QuickJS bytecode path passed via `--out`. */
  readonly outPath: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowEnvKeys?: readonly string[];
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly killGraceMs?: number;
  readonly pipeCloseGraceMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly onStderrLine?: (line: string) => void;
}

export interface CompileGuestBundleResult {
  readonly binary: string;
  readonly bundlePath: string;
  readonly outPath: string;
  readonly stderr: string;
}

export interface BenchGraphRunnerLoadOptions extends GraphRunnerLocatorOptions {
  readonly gpu?: boolean;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowEnvKeys?: readonly string[];
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly killGraceMs?: number;
  readonly pipeCloseGraceMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly onStderrLine?: (line: string) => void;
}

export interface CleanupTempDirOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  /** Relative file paths strictly contained inside `dir` to remove explicitly before recursive directory removal. */
  readonly priorityFiles?: readonly string[];
  readonly remove?: (path: string) => Promise<void>;
  readonly removeFile?: (path: string) => Promise<void>;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface GraphRunnerBenchLoadResult {
  readonly residentBytes: number;
  readonly peakResidentBytes: number;
  readonly stderr: string;
  readonly binary: string;
  readonly guestBundle: string;
}

const DEFAULT_CONTROL_CANCEL_GRACE_MS = 500;
const MAX_CONTROL_STDIN_LINE_BYTES = 4 * 1024 * 1024;
const MAX_CONTROL_STDIN_BUFFER_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
const DEFAULT_MAX_SIMPLE_STDOUT_BYTES = 256 * 1024;
const DEFAULT_CHECK_ONLY_STDOUT_BYTES = 1 * 1024 * 1024;
const DEFAULT_CLEANUP_MAX_ATTEMPTS = 5;
const DEFAULT_CLEANUP_BASE_DELAY_MS = 25;
const GRAPH_RUNNER_EXTRA_ENV_KEYS: readonly string[] = Object.freeze([
  "BLENDER_PATH",
  "YT_DLP_PATH",
  "NODETOOL_TIMELINE_BIN",
  "TESSDATA_PREFIX",
  "NODETOOL_PACKAGE_ASSETS_DIR"
]);

const BYTES_TAG = "__bytes__";
const TYPED_TAG = "__typed__";
const BUFFER_TAG = "__buffer__";

type TypedArrayConstructor =
  | Int8ArrayConstructor
  | Uint8ClampedArrayConstructor
  | Int16ArrayConstructor
  | Uint16ArrayConstructor
  | Int32ArrayConstructor
  | Uint32ArrayConstructor
  | Float32ArrayConstructor
  | Float64ArrayConstructor
  | BigInt64ArrayConstructor
  | BigUint64ArrayConstructor;

const TYPED_ARRAY_CONSTRUCTORS: Readonly<Record<string, TypedArrayConstructor>> = {
  Int8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array
};

const DIAGNOSTIC_MESSAGE_KEYS = new Set([
  "error",
  "traceback",
  "message",
  "content",
  "error_detail",
  "validation_issues",
  "reason",
  "stderr",
  "details",
  "cause",
  "stack"
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapTerminalJobStatus(value: unknown): GraphRunnerJobStatus | null {
  if (value === "completed") {
    return "completed";
  }
  if (value === "failed" || value === "error") {
    return "failed";
  }
  if (value === "cancelled") {
    return "cancelled";
  }
  return null;
}

function validateOptionalNonEmptyString(value: unknown, optionName: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || !value.trim()) {
    throw new GraphRunnerError(
      "invalid_options",
      `${optionName} must be a non-empty string`
    );
  }
  return value.trim();
}

function encodeBytesBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function decodeBase64ToUint8Array(encoded: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(encoded, "base64");
  const buffer = new ArrayBuffer(buf.byteLength);
  const out = new Uint8Array(buffer);
  out.set(buf);
  return out;
}

function decodeTaggedBinaryValue(
  value: Record<string, unknown>
): Uint8Array | Buffer | ArrayBuffer | ArrayBufferView | null {
  const encoded = value[BYTES_TAG];
  if (typeof encoded !== "string") {
    return null;
  }
  const keys = Object.keys(value);
  if (keys.length === 1) {
    return decodeBase64ToUint8Array(encoded);
  }
  if (keys.length === 2 && value[BUFFER_TAG] === true) {
    return Buffer.from(encoded, "base64");
  }
  if (keys.length === 2 && typeof value[TYPED_TAG] === "string") {
    const typeName = value[TYPED_TAG];
    const bytes = decodeBase64ToUint8Array(encoded);
    const buffer = bytes.buffer;
    if (typeName === "ArrayBuffer") {
      return buffer;
    }
    if (typeName === "DataView") {
      return new DataView(buffer);
    }
    const Ctor = TYPED_ARRAY_CONSTRUCTORS[typeName];
    if (Ctor !== undefined && buffer.byteLength % Ctor.BYTES_PER_ELEMENT === 0) {
      return new Ctor(buffer);
    }
  }
  return null;
}

/**
 * Serialize a JS value to the native `nodetool-graph-runner` JSON wire format,
 * tagging `Uint8Array`, `Buffer`, `ArrayBuffer`, `DataView`, and typed arrays
 * with `{"__bytes__": "<base64>"}` matching `native/graph-runner/guest/values.mjs`.
 */
export function serializeGraphRunnerValue(value: unknown): string {
  return JSON.stringify(value, function replacer(this: Record<string, unknown>, key: string, current: unknown) {
    const raw = this[key];
    if (raw instanceof Uint8Array) {
      const encoded = encodeBytesBase64(raw);
      return Buffer.isBuffer(raw)
        ? { [BYTES_TAG]: encoded, [BUFFER_TAG]: true }
        : { [BYTES_TAG]: encoded };
    }
    if (raw instanceof ArrayBuffer) {
      return {
        [TYPED_TAG]: "ArrayBuffer",
        [BYTES_TAG]: encodeBytesBase64(new Uint8Array(raw))
      };
    }
    if (ArrayBuffer.isView(raw)) {
      const name = raw instanceof DataView ? "DataView" : raw.constructor?.name ?? "";
      if (name === "DataView" || TYPED_ARRAY_CONSTRUCTORS[name] !== undefined) {
        return {
          [TYPED_TAG]: name,
          [BYTES_TAG]: encodeBytesBase64(
            new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
          )
        };
      }
    }
    return current;
  });
}

/**
 * Parse JSON produced by `nodetool-graph-runner`, restoring tagged binary
 * values (`{"__bytes__": "<base64>"}`, `__buffer__`, `__typed__`) back into
 * `Uint8Array`, `Buffer`, `ArrayBuffer`, `DataView`, and typed arrays.
 */
export function deserializeGraphRunnerValue<T>(text: string): T {
  if (!text.includes(`"${BYTES_TAG}"`)) {
    return JSON.parse(text) as T;
  }
  return JSON.parse(text, (_key: string, current: unknown) => {
    if (isRecord(current) && typeof current[BYTES_TAG] === "string") {
      const decoded = decodeTaggedBinaryValue(current);
      if (decoded !== null) {
        return decoded;
      }
    }
    return current;
  }) as T;
}

export interface SensitiveValueSources {
  readonly pythonWorkerToken?: string;
  readonly sidecarToken?: string;
  readonly secrets?: Readonly<Record<string, string>>;
  readonly extraValues?: Iterable<string>;
}

/**
 * Collect credential strings from explicit options and the effective child
 * environment so diagnostic sanitizers redact every active token consistently.
 */
export function collectSensitiveValues(
  options: SensitiveValueSources,
  env?: NodeJS.ProcessEnv
): string[] {
  const unique = new Set<string>();
  const add = (value: string | undefined): void => {
    if (typeof value !== "string") {
      return;
    }
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
    if (value.length > 0 && value !== trimmed) {
      unique.add(value);
    }
  };
  add(options.pythonWorkerToken);
  add(options.sidecarToken);
  if (options.secrets) {
    for (const value of Object.values(options.secrets)) {
      add(value);
    }
  }
  if (options.extraValues) {
    for (const value of options.extraValues) {
      add(value);
    }
  }
  if (env) {
    add(env.NODETOOL_SIDECAR_TOKEN);
    add(env.NODETOOL_PYTHON_WORKER_TOKEN);
    add(env.NODETOOL_WORKER_TOKEN);
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

/** Replace every sensitive credential string in `text` with `[REDACTED]`. */
export function redactSensitiveText(text: string, secrets: readonly string[]): string {
  if (!text || secrets.length === 0) {
    return text;
  }
  let redacted = text;
  for (const secret of secrets) {
    if (secret.length > 0 && redacted.includes(secret)) {
      redacted = redacted.replaceAll(secret, "[REDACTED]");
    }
  }
  return redacted;
}

function redactDiagnosticNestedValue<T>(
  value: T,
  secrets: readonly string[],
  seen: WeakSet<object>
): T {
  if (typeof value === "string") {
    return redactSensitiveText(value, secrets) as T;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return value;
    }
    seen.add(value);
    return value.map((item) => redactDiagnosticNestedValue(item, secrets, seen)) as T;
  }
  if (isRecord(value)) {
    if (seen.has(value)) {
      return value;
    }
    seen.add(value);
    const copy: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      copy[key] = redactDiagnosticNestedValue(nested, secrets, seen);
    }
    return copy as T;
  }
  return value;
}

/**
 * Redact credentials across all diagnostic fields of a processing message
 * (including nested `error_detail` and `validation_issues`) without mutating
 * legitimate workflow data payloads (`result.outputs`, `output_update.value`,
 * `generation_complete.outputs`, `node_update.result`).
 */
export function sanitizeDiagnosticMessage<T extends Record<string, unknown>>(
  msg: T,
  secrets: readonly string[]
): T {
  const copy: Record<string, unknown> = { ...msg };
  if (secrets.length === 0) {
    return copy as T;
  }
  const seen = new WeakSet<object>();
  for (const [key, value] of Object.entries(copy)) {
    if (DIAGNOSTIC_MESSAGE_KEYS.has(key) && value !== null && value !== undefined) {
      copy[key] = redactDiagnosticNestedValue(value, secrets, seen);
    }
  }
  return copy as T;
}

function createStreamingSecretRedactor(
  secrets: readonly string[],
  onRedactedText: (text: string) => void
): {
  push(chunk: Buffer): void;
  flush(): void;
} {
  const decoder = new StringDecoder("utf8");
  const maxSecretLen = secrets.reduce((max, s) => Math.max(max, s.length), 0);
  if (maxSecretLen === 0) {
    return {
      push(chunk: Buffer): void {
        const text = decoder.write(chunk);
        if (text.length > 0) {
          onRedactedText(text);
        }
      },
      flush(): void {
        const tail = decoder.end();
        if (tail.length > 0) {
          onRedactedText(tail);
        }
      }
    };
  }
  const overlap = Math.max(0, maxSecretLen - 1);
  let pending = "";
  return {
    push(chunk: Buffer): void {
      pending += decoder.write(chunk);
      if (pending.length <= overlap) {
        return;
      }
      const redacted = redactSensitiveText(pending, secrets);
      if (redacted.length <= overlap) {
        pending = redacted;
        return;
      }
      const emitEnd = redacted.length - overlap;
      onRedactedText(redacted.slice(0, emitEnd));
      pending = redacted.slice(emitEnd);
    },
    flush(): void {
      pending += decoder.end();
      if (pending.length > 0) {
        onRedactedText(redactSensitiveText(pending, secrets));
        pending = "";
      }
    }
  };
}

function redactTokenInArgs(args: readonly string[], secrets: readonly string[]): string[] {
  const redacted: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (
      (arg === "--python-worker-token" || arg === "--sidecar-token") &&
      i + 1 < args.length
    ) {
      redacted.push(arg, "[REDACTED]");
      i += 1;
      continue;
    }
    redacted.push(redactSensitiveText(arg, secrets));
  }
  return redacted;
}

export interface GraphRunnerSidecarNodeEnv {
  readonly nodeExecutable: string | null;
  readonly requiresRunAsNode: boolean;
}

export type GraphRunnerSidecarNodeOptions = Pick<
  ResolveSidecarNodeOptions,
  | "explicitPath"
  | "invocationDir"
  | "bundledBackendDir"
  | "execPath"
  | "versions"
  | "platform"
  | "exists"
  | "isFile"
  | "isExecutable"
>;

/**
 * Resolve and validate the Node.js runtime passed via `NODETOOL_NODE` to
 * `nodetool-graph-runner` for launching `sidecar.mjs`. Routes every explicit
 * and inherited `NODETOOL_NODE` value through `resolveSidecarNode()`.
 */
export function resolveGraphRunnerSidecarNode(
  env: Readonly<Record<string, string | undefined>>,
  options?: GraphRunnerSidecarNodeOptions
): ResolvedSidecarNode {
  return resolveSidecarNode({
    explicitPath: options?.explicitPath,
    invocationDir: options?.invocationDir,
    env,
    bundledBackendDir: options?.bundledBackendDir,
    execPath: options?.execPath,
    versions: options?.versions,
    platform: options?.platform,
    exists: options?.exists,
    isFile: options?.isFile,
    isExecutable: options?.isExecutable
  });
}

/**
 * Resolve the validated `NODETOOL_NODE` executable passed to `nodetool-graph-runner`
 * so its provider sidecar stops falling back to ambient `PATH`. Routes all
 * explicit and inherited `NODETOOL_NODE` values through `resolveSidecarNode()`,
 * rejecting relative paths, non-executables, and Electron without
 * `ELECTRON_RUN_AS_NODE=1`.
 */
export function resolveGraphRunnerSidecarNodeEnv(
  env: Readonly<Record<string, string | undefined>>,
  options?: GraphRunnerSidecarNodeOptions
): GraphRunnerSidecarNodeEnv {
  const resolved = resolveGraphRunnerSidecarNode(env, options);
  if (resolved.status === "found") {
    return {
      nodeExecutable: resolved.executable,
      requiresRunAsNode: resolved.requiresRunAsNode
    };
  }
  return { nodeExecutable: null, requiresRunAsNode: false };
}

function hasRunnerEnvOverride(env: Readonly<Record<string, string | undefined>>): boolean {
  return Boolean(
    env["NODETOOL_GRAPH_RUNNER_PATH"]?.trim() || env["NODETOOL_GRAPH_RUNNER"]?.trim()
  );
}

function resolveGraphRunnerUnit(
  options: GraphRunnerLocatorOptions = {},
  explicitBundleOverride?: string
): ResolvedService {
  const locatorOptions = applySyntheticPlatformManifest(options.locatorOptions);
  const effectiveGuestBundle =
    explicitBundleOverride ?? options.guestBundle ?? locatorOptions?.guestBundle;
  return resolveGraphRunnerService(options.binary, {
    ...locatorOptions,
    guestBundle: effectiveGuestBundle,
    requireCompanionAssets: true,
    requireGuestAssets: true
  });
}

/**
 * Resolve `nodetool-graph-runner`, its QuickJS guest bundle, and sibling
 * `guest.assets/` directory as one strict compatibility unit via
 * `resolveGraphRunnerService({ requireGuestAssets: true })`.
 *
 * Treats every `invalid` result as terminal: never pairs a custom executable
 * without an adjacent guest with an unrelated installed npm guest. An
 * independent guest bundle is permitted only through an explicit validated
 * `guestBundle` or `NODETOOL_GUEST_BUNDLE` override.
 */
export function resolveGraphRunnerRuntime(
  options: GraphRunnerLocatorOptions = {}
): GraphRunnerRuntimePaths {
  const unit = resolveGraphRunnerUnit(options);
  if (unit.status === "found") {
    return {
      binary: unit.executable,
      guestBundle: unit.assets["guestBundle"] ?? null
    };
  }
  if (unit.status === "invalid") {
    if (unit.reason === "missing_asset") {
      if (unit.executable !== undefined) {
        return { binary: unit.executable, guestBundle: null };
      }
      const env = options.locatorOptions?.env ?? process.env;
      if (
        unit.source === "npm-package" &&
        !options.binary?.trim() &&
        !hasRunnerEnvOverride(env)
      ) {
        return {
          binary: null,
          guestBundle: graphRunnerGuestBundle(options.guestBundle, options.locatorOptions)
        };
      }
    }
    return { binary: null, guestBundle: null };
  }
  return { binary: null, guestBundle: null };
}

/** Return true when both `nodetool-graph-runner` and its guest bundle are discoverable. */
export function isGraphRunnerAvailable(
  options: GraphRunnerLocatorOptions = {}
): boolean {
  const resolved = resolveGraphRunnerRuntime(options);
  return resolved.binary !== null && resolved.guestBundle !== null;
}

function validateGraphRunnerCliOptions(options: GraphRunnerCliOptions): void {
  if (options.dataDir && options.modelsDb) {
    throw new GraphRunnerError(
      "invalid_options",
      "dataDir and modelsDb cannot be used together"
    );
  }
  if (options.dataDir && options.noDaemon) {
    throw new GraphRunnerError(
      "invalid_options",
      "dataDir and noDaemon cannot be used together"
    );
  }
  if (options.modelsDb && !options.sqliteDir) {
    throw new GraphRunnerError(
      "invalid_options",
      "modelsDb requires sqliteDir"
    );
  }
  if (
    options.hostThreads !== undefined &&
    (!Number.isInteger(options.hostThreads) ||
      options.hostThreads < 0 ||
      options.hostThreads > 256)
  ) {
    throw new GraphRunnerError(
      "invalid_options",
      "hostThreads must be an integer from 0 to 256"
    );
  }
  if (
    options.repeat !== undefined &&
    (!Number.isInteger(options.repeat) || options.repeat < 1)
  ) {
    throw new GraphRunnerError(
      "invalid_options",
      "repeat must be an integer >= 1"
    );
  }
  validateOptionalNonEmptyString(options.pythonWorkerUrl, "pythonWorkerUrl");
  // Validate pythonWorkerToken here; it is transported exclusively via
  // `NODETOOL_PYTHON_WORKER_TOKEN` env (never on process argv).
  validateOptionalNonEmptyString(options.pythonWorkerToken, "pythonWorkerToken");
  validateOptionalNonEmptyString(options.pythonWorkerCmd, "pythonWorkerCmd");
}

/**
 * Validate CLI invariants from `native/graph-runner/src/main.cpp` and build
 * the argv array for `nodetool-graph-runner run`.
 */
export function buildGraphRunnerRunArgs(options: GraphRunnerRunArgsInput): string[] {
  if (!options.graphPath.trim()) {
    throw new GraphRunnerError("invalid_options", "graphPath must be a non-empty path");
  }
  validateGraphRunnerCliOptions(options);
  const pythonWorkerUrl = validateOptionalNonEmptyString(
    options.pythonWorkerUrl,
    "pythonWorkerUrl"
  );
  const pythonWorkerCmd = validateOptionalNonEmptyString(
    options.pythonWorkerCmd,
    "pythonWorkerCmd"
  );

  const args: string[] = ["run"];
  if (options.guestBundle) {
    args.push("--bundle", options.guestBundle);
  }
  args.push("--graph", options.graphPath);
  if (options.params !== undefined) {
    args.push("--params", serializeGraphRunnerValue(options.params));
  }
  if (options.triggerEvent !== undefined) {
    args.push("--trigger-event", serializeGraphRunnerValue(options.triggerEvent));
  }
  if (options.jobId) {
    args.push("--job-id", options.jobId);
  }
  if (options.workflowId) {
    args.push("--workflow-id", options.workflowId);
  }
  if (options.projectId) {
    args.push("--project-id", options.projectId);
  }
  if (options.repeat !== undefined) {
    args.push("--repeat", String(options.repeat));
  }
  if (options.jobSummary !== false) {
    args.push("--job-summary");
  }
  if (options.dataDir) {
    args.push("--data-dir", options.dataDir);
  }
  if (options.userId) {
    args.push("--user", options.userId);
  }
  if (options.noDaemon) {
    args.push("--no-daemon");
  }
  if (options.noDaemonStart) {
    args.push("--no-daemon-start");
  }
  if (options.sqliteDir) {
    args.push("--sqlite-dir", options.sqliteDir);
  }
  if (options.modelsDb) {
    args.push("--models-db", options.modelsDb);
  }
  if (options.sidecarUrl) {
    args.push("--sidecar-url", options.sidecarUrl);
  }
  if (options.workspaceDir) {
    args.push("--workspace", options.workspaceDir);
  }
  if (options.readRoots) {
    for (const root of options.readRoots) {
      args.push("--read-root", root);
    }
  }
  if (options.assetDir) {
    args.push("--asset-dir", options.assetDir);
  }
  if (options.packageAssetsDir) {
    args.push("--package-assets", options.packageAssetsDir);
  }
  if (options.secretsPath) {
    args.push("--secrets", options.secretsPath);
  }
  if (options.allowHttp) {
    args.push("--allow-http");
  }
  if (options.media === true) {
    args.push("--allow-media");
  } else if (options.media === false) {
    args.push("--no-media");
  }
  if (options.mediaEncoders) {
    for (const encoder of options.mediaEncoders) {
      args.push("--media-encoder", encoder);
    }
  }
  if (options.fakeProviders) {
    args.push("--fake-providers");
  }
  if (options.hostThreads !== undefined) {
    args.push("--host-threads", String(options.hostThreads));
  }
  if (pythonWorkerUrl !== undefined) {
    args.push("--python-worker-url", pythonWorkerUrl);
  }
  if (pythonWorkerCmd !== undefined) {
    args.push("--python-worker-cmd", pythonWorkerCmd);
  }
  if (options.gpu === false) {
    args.push("--no-gpu");
  }
  if (options.gpuReadbackIntermediate) {
    args.push("--gpu-readback-intermediate");
  }
  if (options.exitOnStdinClose) {
    args.push("--exit-on-stdin-close");
  }
  if (options.controlStdin) {
    args.push("--control-stdin");
  }
  return args;
}

export type StrictLineParseResult =
  | { readonly kind: "empty" }
  | { readonly kind: "message"; readonly message: GraphRunnerMessage }
  | { readonly kind: "invalid"; readonly reason: string };

/**
 * Parse one stdout line strictly, distinguishing empty lines, valid
 * `ProcessingMessage` frames, and malformed/unexpected protocol lines.
 */
export function parseGraphRunnerLineStrict(line: string): StrictLineParseResult {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return { kind: "empty" };
  }
  if (!trimmed.startsWith("{")) {
    return {
      kind: "invalid",
      reason: `Unexpected non-JSON stdout line: ${trimmed.slice(0, 120)}`
    };
  }
  let parsed: unknown;
  try {
    parsed = deserializeGraphRunnerValue<Record<string, unknown>>(trimmed);
  } catch (error) {
    return {
      kind: "invalid",
      reason: `Malformed JSON protocol frame: ${error instanceof Error ? error.message : String(error)}`
    };
  }
  if (!isRecord(parsed) || typeof parsed["type"] !== "string" || parsed["type"].length === 0) {
    return {
      kind: "invalid",
      reason: "JSON protocol frame is missing a non-empty string 'type' field"
    };
  }
  return { kind: "message", message: parsed as GraphRunnerMessage };
}

/** Parse one stdout line from `nodetool-graph-runner run`, or null for non-message lines. */
export function parseGraphRunnerLine(line: string): GraphRunnerMessage | null {
  const parsed = parseGraphRunnerLineStrict(line);
  return parsed.kind === "message" ? parsed.message : null;
}

export interface ParsedGraphRunnerOutput {
  readonly status: GraphRunnerJobStatus;
  readonly outputs: Record<string, unknown[]>;
  readonly error: string | null;
  readonly errorCode?: string | null;
  readonly validationIssues?: readonly GraphRunnerValidationIssue[];
  readonly missingPack?: Record<string, unknown> | null;
  readonly traceback?: string | null;
  readonly messages: readonly GraphRunnerMessage[];
}

function normalizeOutputs(raw: unknown): Record<string, unknown[]> {
  if (!isRecord(raw)) {
    return {};
  }
  const out: Record<string, unknown[]> = {};
  for (const [key, value] of Object.entries(raw)) {
    out[key] = Array.isArray(value) ? [...value] : [value];
  }
  return out;
}

function extractValidationIssues(raw: unknown): GraphRunnerValidationIssue[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const issues: GraphRunnerValidationIssue[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const nodeId = entry["node_id"];
    const property = entry["property"];
    const message = entry["message"];
    if (
      typeof nodeId === "string" &&
      typeof property === "string" &&
      typeof message === "string"
    ) {
      const nodeType = entry["node_type"];
      issues.push({
        node_id: nodeId,
        ...(typeof nodeType === "string" || nodeType === null
          ? { node_type: nodeType }
          : undefined),
        property,
        message
      });
    }
  }
  return issues.length > 0 ? issues : undefined;
}

interface AccumulatorFinishOptions {
  readonly malformedJsonError?: string | null;
  readonly strictProtocol?: boolean;
}

function createMessageSummaryAccumulator(retainMessages: boolean): {
  push(msg: GraphRunnerMessage): void;
  finish(
    stderr: string,
    exitCode: number | null,
    signal: NodeJS.Signals | null,
    cancelled: boolean,
    options?: AccumulatorFinishOptions
  ): ParsedGraphRunnerOutput;
} {
  const messages: GraphRunnerMessage[] = [];
  let terminalStatus: GraphRunnerJobStatus | null = null;
  let terminalConflictError: string | null = null;
  let terminalError: string | null = null;
  let terminalErrorCode: string | null | undefined;
  let terminalValidationIssues: GraphRunnerValidationIssue[] | undefined;
  let terminalMissingPack: Record<string, unknown> | null | undefined;
  let terminalTraceback: string | null | undefined;
  let fallbackError: string | null = null;
  let outputs: Record<string, unknown[]> = {};

  return {
    push(msg: GraphRunnerMessage): void {
      if (retainMessages) {
        messages.push(msg);
      }
      if (msg.type === "job_update") {
        const mappedStatus = mapTerminalJobStatus(msg["status"]);
        if (mappedStatus !== null) {
          if (terminalStatus === null) {
            terminalStatus = mappedStatus;
          } else if (terminalStatus !== mappedStatus) {
            if (terminalStatus === "completed" && mappedStatus === "failed") {
              terminalStatus = "failed";
              terminalConflictError ??=
                "Conflicting terminal job_update statuses: completed followed by failed";
            } else if (terminalStatus === "completed" && mappedStatus === "cancelled") {
              terminalStatus = "cancelled";
            } else if (mappedStatus === "completed") {
              // Never downgrade a prior failed or cancelled outcome to completed.
              terminalConflictError ??= `Conflicting terminal job_update statuses: ${terminalStatus} followed by completed`;
            }
          }
          if (typeof msg["error"] === "string" && msg["error"].length > 0) {
            terminalError = msg["error"];
          }
          if (typeof msg["error_code"] === "string" && msg["error_code"].length > 0) {
            terminalErrorCode = msg["error_code"];
          }
          const parsedIssues = extractValidationIssues(msg["validation_issues"]);
          if (parsedIssues !== undefined) {
            terminalValidationIssues = parsedIssues;
          }
          if (isRecord(msg["missing_pack"])) {
            terminalMissingPack = { ...msg["missing_pack"] };
          }
          if (typeof msg["traceback"] === "string" && msg["traceback"].length > 0) {
            terminalTraceback = msg["traceback"];
          }
        }
        if (isRecord(msg["result"]) && isRecord(msg["result"]["outputs"])) {
          outputs = normalizeOutputs(msg["result"]["outputs"]);
        }
      } else if (msg.type === "error") {
        const errText =
          typeof msg["error"] === "string" && msg["error"].length > 0
            ? msg["error"]
            : typeof msg["message"] === "string" && msg["message"].length > 0
              ? msg["message"]
              : null;
        if (errText !== null) {
          fallbackError = errText;
        }
      } else if (
        msg.type === "node_update" &&
        msg["status"] === "error" &&
        typeof msg["error"] === "string" &&
        msg["error"].length > 0
      ) {
        fallbackError = msg["error"];
      }
    },
    finish(
      stderr: string,
      exitCode: number | null,
      signal: NodeJS.Signals | null,
      cancelled: boolean,
      finishOptions?: AccumulatorFinishOptions
    ): ParsedGraphRunnerOutput {
      const abnormalExit = exitCode !== 0 || signal !== null;
      const malformedJsonError = finishOptions?.malformedJsonError ?? null;
      let status: GraphRunnerJobStatus;
      let exitMismatchError: string | null = null;

      if (cancelled) {
        status = "cancelled";
      } else if (terminalStatus === "completed" && abnormalExit) {
        status = "failed";
        exitMismatchError =
          exitCode !== null
            ? `nodetool-graph-runner exited with status ${exitCode} after reporting completion`
            : `nodetool-graph-runner killed by signal ${String(signal)} after reporting completion`;
      } else if (terminalStatus !== null) {
        status = terminalStatus;
      } else if (malformedJsonError !== null) {
        status = "failed";
      } else if (finishOptions?.strictProtocol === true) {
        status = "failed";
        exitMismatchError =
          "nodetool-graph-runner exited without emitting a terminal job_update";
      } else if (!abnormalExit) {
        status = "completed";
      } else {
        status = "failed";
      }

      let error: string | null =
        terminalError ??
        exitMismatchError ??
        malformedJsonError ??
        terminalConflictError ??
        fallbackError;
      if (status === "failed" && error === null) {
        const trimmedStderr = stderr.trim();
        if (trimmedStderr.length > 0) {
          error = trimmedStderr.slice(0, 512);
        } else if (exitCode !== null) {
          error = `nodetool-graph-runner exited with status ${exitCode}`;
        } else if (signal !== null) {
          error = `nodetool-graph-runner killed by signal ${signal}`;
        } else {
          error = "nodetool-graph-runner exited abnormally";
        }
      }
      if (status === "completed") {
        error = null;
      }

      const result: ParsedGraphRunnerOutput = {
        status,
        outputs,
        error,
        messages,
        ...(terminalErrorCode !== undefined && { errorCode: terminalErrorCode }),
        ...(terminalValidationIssues !== undefined && {
          validationIssues: terminalValidationIssues
        }),
        ...(terminalMissingPack !== undefined && { missingPack: terminalMissingPack }),
        ...(terminalTraceback !== undefined && { traceback: terminalTraceback })
      };
      return result;
    }
  };
}

/**
 * Fold `nodetool-graph-runner run` messages, stderr, and exit metadata into a
 * structured result matching `native/daemon/scheduler/scheduler_service.cpp`.
 */
export function summarizeGraphRunnerMessages(
  messages: readonly GraphRunnerMessage[],
  stderr: string,
  exitCode: number | null,
  signal: NodeJS.Signals | null,
  cancelled: boolean = false
): ParsedGraphRunnerOutput {
  const accumulator = createMessageSummaryAccumulator(true);
  for (const msg of messages) {
    accumulator.push(msg);
  }
  return accumulator.finish(stderr, exitCode, signal, cancelled);
}

/** Parse full stdout/stderr text emitted by `nodetool-graph-runner run`. */
export function parseGraphRunnerOutput(
  stdout: string,
  stderr: string,
  exitCode: number | null,
  signal: NodeJS.Signals | null,
  cancelled: boolean = false
): ParsedGraphRunnerOutput {
  const accumulator = createMessageSummaryAccumulator(true);
  let malformedJsonError: string | null = null;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const parsed = parseGraphRunnerLineStrict(trimmed);
    if (parsed.kind === "message") {
      accumulator.push(parsed.message);
    } else if (parsed.kind === "invalid" && trimmed.startsWith("{")) {
      malformedJsonError ??= parsed.reason;
    }
  }
  return accumulator.finish(stderr, exitCode, signal, cancelled, {
    malformedJsonError
  });
}

interface EffectiveRuntimeEnvs {
  /** Unified immutable environment view shared across parent mode/dataDir/daemon and child env (`ASTRA2-4`). */
  readonly unifiedEnv: Readonly<NodeJS.ProcessEnv>;
  /** Isolated locator environment preserving explicit empty `locatorOptions.env` overrides for binary lookup. */
  readonly locatorEnv: Readonly<NodeJS.ProcessEnv>;
  readonly locatorOptions: ResolveNativeRuntimeServiceOptions;
}

function deriveEffectiveRuntimeEnvs(
  options: GraphRunnerLocatorOptions & { readonly env?: NodeJS.ProcessEnv }
): EffectiveRuntimeEnvs {
  const baseEnv: NodeJS.ProcessEnv = options.env ?? process.env;
  const unifiedEnv: Readonly<NodeJS.ProcessEnv> = Object.freeze(
    options.locatorOptions?.env !== undefined
      ? { ...baseEnv, ...options.locatorOptions.env }
      : { ...baseEnv }
  );
  const locatorEnv: Readonly<NodeJS.ProcessEnv> = Object.freeze(
    options.locatorOptions?.env !== undefined
      ? options.env !== undefined
        ? { ...options.env, ...options.locatorOptions.env }
        : { ...options.locatorOptions.env }
      : { ...baseEnv }
  );
  const locatorOptions: ResolveNativeRuntimeServiceOptions = {
    ...options.locatorOptions,
    env: locatorEnv
  };
  return { unifiedEnv, locatorEnv, locatorOptions };
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  if (typeof error === "string") {
    return error;
  }
  if (error === null) {
    return "null";
  }
  if (error === undefined) {
    return "undefined";
  }
  try {
    return String(error);
  } catch {
    try {
      const serialized = JSON.stringify(error);
      if (serialized !== undefined) {
        return serialized;
      }
    } catch {
      // Fall through to Object.prototype.toString.
    }
    try {
      return Object.prototype.toString.call(error);
    } catch {
      return "[unprintable error]";
    }
  }
}

function requireResolvedRuntime(
  options: GraphRunnerLocatorOptions,
  explicitBundleOverride?: string
): { binary: string; guestBundle: string } {
  const unit = resolveGraphRunnerUnit(options, explicitBundleOverride);
  if (unit.status === "found") {
    const guestBundle = unit.assets["guestBundle"];
    if (guestBundle !== undefined) {
      return { binary: unit.executable, guestBundle };
    }
    throw new GraphRunnerError(
      "guest_bundle_not_found",
      "nodetool-graph-runner guest bundle (guest.js or guest.bin) was not found. Install @nodetool-ai/native-runtime or set NODETOOL_GUEST_BUNDLE."
    );
  }
  if (unit.status === "invalid") {
    if (unit.executable !== undefined && unit.reason === "missing_asset") {
      throw new GraphRunnerError("guest_bundle_not_found", unit.detail);
    }
    if (
      unit.executable !== undefined &&
      unit.reason === "invalid_override" &&
      (unit.detail.includes("guestBundle") || unit.detail.includes("NODETOOL_GUEST_BUNDLE"))
    ) {
      throw new GraphRunnerError("guest_bundle_not_found", unit.detail);
    }
    throw new GraphRunnerError("binary_not_found", unit.detail);
  }
  throw new GraphRunnerError("binary_not_found", unit.detail);
}

function normalizePipeCloseGraceMs(pipeCloseGraceMs: number | undefined): number {
  if (pipeCloseGraceMs === undefined) {
    return DEFAULT_POST_EXIT_CLOSE_GRACE_MS;
  }
  if (!Number.isFinite(pipeCloseGraceMs) || pipeCloseGraceMs < 0) {
    throw new GraphRunnerError(
      "invalid_options",
      "pipeCloseGraceMs must be a finite non-negative number"
    );
  }
  return Math.min(pipeCloseGraceMs, MAX_TIMEOUT_MS);
}

function sanitizeKillGraceMs(graceMs: number | undefined): number {
  if (graceMs === undefined || !Number.isFinite(graceMs)) {
    return DEFAULT_KILL_GRACE_MS;
  }
  return Math.min(Math.max(0, graceMs), MAX_TIMEOUT_MS);
}

function normalizeByteLimit(
  value: number | undefined,
  fallback: number,
  name: string
): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 0) {
    throw new GraphRunnerError(
      "invalid_options",
      `${name} must be a non-negative integer`
    );
  }
  return resolved;
}

function normalizePositiveByteLimit(
  value: number | undefined,
  fallback: number,
  name: string
): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw new GraphRunnerError(
      "invalid_options",
      `${name} must be a positive integer`
    );
  }
  return resolved;
}

function getErrnoCode(error: unknown): string | undefined {
  if (isRecord(error) && typeof error["code"] === "string") {
    return error["code"];
  }
  return undefined;
}

function sanitizeErrnoCode(code: string | undefined): string | undefined {
  if (code === undefined) {
    return undefined;
  }
  return /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined;
}

function validatePriorityFileEntry(entry: string): void {
  if (typeof entry !== "string" || entry.trim().length === 0) {
    throw new GraphRunnerError(
      "invalid_options",
      "priorityFiles entries must be non-empty relative paths inside the staging directory"
    );
  }
  if (entry.includes("\0")) {
    throw new GraphRunnerError(
      "invalid_options",
      "priorityFiles entries must not contain NUL bytes"
    );
  }
  if (
    posixPath.isAbsolute(entry) ||
    win32Path.isAbsolute(entry) ||
    /^[a-zA-Z]:/.test(entry)
  ) {
    throw new GraphRunnerError(
      "invalid_options",
      "priorityFiles entries must be relative paths inside the staging directory"
    );
  }
  const segments = entry.split(/[\\/]/);
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new GraphRunnerError(
        "invalid_options",
        "priorityFiles entries must not contain empty, '.', or '..' path segments"
      );
    }
  }
  const probeRoot = resolve("staging-probe-root");
  const probeTarget = resolve(probeRoot, ...segments);
  const rel = relative(probeRoot, probeTarget);
  if (
    rel.length === 0 ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    isAbsolute(rel)
  ) {
    throw new GraphRunnerError(
      "invalid_options",
      "priorityFiles entry escapes the staging directory"
    );
  }
}

function mapSpawnError(binary: string, error: unknown): GraphRunnerError {
  if (error instanceof GraphRunnerError) {
    return error;
  }
  if (error instanceof OneShotProcessError) {
    return new GraphRunnerError(error.code, error.message, { cause: error });
  }
  const code = getErrnoCode(error);
  const missing = code === "ENOENT" || code === "EACCES";
  return new GraphRunnerError(
    missing ? "binary_not_found" : "spawn_failed",
    `Failed to spawn ${binary}: ${formatUnknownError(error)}`,
    { cause: error }
  );
}

async function cleanupTempDirDetailed(
  dir: string,
  options: CleanupTempDirOptions = {}
): Promise<CleanupDirectoryResult> {
  const maxAttempts = Math.max(
    1,
    Math.floor(options.maxAttempts ?? DEFAULT_CLEANUP_MAX_ATTEMPTS)
  );
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_CLEANUP_BASE_DELAY_MS);
  try {
    return await cleanupDirectoryWithRetry(dir, {
      maxAttempts,
      initialDelayMs: baseDelayMs,
      maxDelayMs: MAX_TIMEOUT_MS,
      backoffFactor: 2,
      priorityFiles: options.priorityFiles,
      throwOnFailure: false,
      rmFn: options.remove
        ? (target: string): Promise<void> => options.remove!(target)
        : undefined,
      rmFileFn: options.removeFile
        ? (target: string): Promise<void> => options.removeFile!(target)
        : options.remove
          ? (target: string): Promise<void> => options.remove!(target)
          : undefined,
      sleepFn: options.sleep
        ? async (ms: number): Promise<void> => {
            if (ms > 0) {
              await options.sleep!(ms);
            }
          }
        : undefined
    });
  } catch (error) {
    if (error instanceof RangeError) {
      throw new GraphRunnerError("invalid_options", error.message);
    }
    throw error;
  }
}

/**
 * Remove a temporary directory, retrying transient filesystem lock errors
 * (`EPERM`, `EBUSY`, `EACCES`, `ENOTEMPTY`) with referenced timers and
 * bounded exponential backoff (`F10`, `ASTRA2-10`, `ASTRA2-11`).
 */
export async function cleanupTempDir(
  dir: string,
  options: CleanupTempDirOptions = {}
): Promise<boolean> {
  const outcome = await cleanupTempDirDetailed(dir, options);
  return outcome.removed;
}

function createRedactedCleanupError(
  outcome: CleanupDirectoryResult,
  hadStagedSecrets: boolean,
  details?: Pick<GraphRunnerErrorDetails, "exitCode" | "signal" | "stderr">
): GraphRunnerError {
  const safeCode = sanitizeErrnoCode(outcome.code);
  const codePart = safeCode !== undefined ? ` (${safeCode})` : "";
  const failedTargets: readonly CleanupFailureTarget[] =
    outcome.failedTargets.length > 0 ? outcome.failedTargets : ["staging_dir"];
  const priorityFailed = failedTargets.includes("priority_file");
  const targetDesc =
    hadStagedSecrets && priorityFailed
      ? "staged secrets and temporary staging directory"
      : "temporary staging directory";
  return new GraphRunnerError(
    "cleanup_failed",
    `Failed to remove ${targetDesc} after ${outcome.attempts} attempt(s)${codePart}`,
    {
      exitCode: details?.exitCode,
      signal: details?.signal,
      stderr: details?.stderr,
      cleanupDetails: {
        code: safeCode,
        attempts: outcome.attempts,
        failedTargets
      }
    }
  );
}

function attachCleanupFailureToGraphRunnerError(
  primary: GraphRunnerError,
  cleanupError: GraphRunnerError
): GraphRunnerError {
  return new GraphRunnerError(
    primary.code,
    `${primary.message}; ${cleanupError.message}`,
    {
      exitCode: primary.exitCode,
      signal: primary.signal,
      stderr: primary.stderr,
      cause: primary.cause,
      cleanupError,
      cleanupDetails: cleanupError.cleanupDetails
    }
  );
}

function attachCleanupFailureToPrimaryError(
  primary: unknown,
  cleanupError: GraphRunnerError
): Error {
  if (primary instanceof GraphRunnerError) {
    return attachCleanupFailureToGraphRunnerError(primary, cleanupError);
  }
  if (primary instanceof Error) {
    primary.message = `${primary.message}; ${cleanupError.message}`;
    Object.assign(primary, { cleanupError });
    return primary;
  }
  return new GraphRunnerError(
    "cleanup_failed",
    `${formatUnknownError(primary)}; ${cleanupError.message}`,
    { cleanupError, cleanupDetails: cleanupError.cleanupDetails }
  );
}

function findColocatedDaemonCandidate(
  runnerBinary: string,
  options?: NativeRuntimeBinaryOptions
): string | null {
  const platform = options?.platform ?? process.platform;
  const pathOps =
    platform === "win32"
      ? win32Path
      : platform === process.platform
        ? { dirname, join }
        : posixPath;
  const exists = options?.exists ?? existsSync;
  const exe = platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
  const runnerDir = pathOps.dirname(runnerBinary);
  const adjacent = pathOps.join(runnerDir, exe);
  if (exists(adjacent)) {
    return adjacent;
  }
  if (platform === "darwin") {
    const helper = pathOps.join(pathOps.dirname(runnerDir), "Helpers", exe);
    if (exists(helper)) {
      return helper;
    }
  }
  return null;
}

function hasColocatedDaemonForRunner(
  runnerBinary: string,
  options?: NativeRuntimeBinaryOptions
): boolean {
  return findColocatedDaemonCandidate(runnerBinary, options) !== null;
}

function createDaemonResolutionError(
  resolved: Exclude<ResolvedService, { readonly status: "found" }>
): DaemonError {
  if (resolved.status === "invalid") {
    const details: Record<string, string> = {
      subject: "invalid_daemon_installation",
      service: resolved.service,
      source: resolved.source,
      reason: resolved.reason,
      detail: resolved.detail
    };
    if (resolved.executable !== undefined) {
      details["executable"] = resolved.executable;
    }
    return new DaemonError(
      ClientErrorCode.daemonNotFound,
      `invalid nodetool-daemon installation (${resolved.reason}): ${resolved.detail}`,
      details
    );
  }
  return new DaemonError(ClientErrorCode.daemonNotFound, resolved.detail, {
    subject: "daemon_unavailable",
    service: resolved.service,
    reason: resolved.reason
  });
}

function isDaemonNoStartEnabled(
  env: Readonly<Record<string, string | undefined>>
): boolean {
  const raw = env["NODETOOL_DAEMON_NO_START"]?.trim();
  return raw === "1" || raw === "true" || raw === "TRUE";
}

function resolveGraphRunnerDataDir(
  explicitDataDir: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string | undefined,
  platform: NodeJS.Platform = process.platform
): string | null {
  const baseCwd = cwd ?? process.cwd();
  const resolveAbsolute = (candidate: string): string =>
    platform === "win32"
      ? win32Path.resolve(baseCwd, candidate)
      : resolve(baseCwd, candidate);

  if (explicitDataDir !== undefined && explicitDataDir.trim().length > 0) {
    return resolveAbsolute(explicitDataDir.trim());
  }
  const fromEnv = env["NODETOOL_DATA_DIR"]?.trim();
  if (fromEnv) {
    return resolveAbsolute(fromEnv);
  }
  if (platform === "win32") {
    const appData = env["APPDATA"]?.trim();
    if (appData) {
      return win32Path.resolve(baseCwd, win32Path.join(appData, "nodetool"));
    }
    const home = env["USERPROFILE"]?.trim() || env["HOME"]?.trim();
    if (home) {
      return win32Path.resolve(baseCwd, win32Path.join(home, "AppData", "Roaming", "nodetool"));
    }
    return null;
  }
  const xdgDataHome = env["XDG_DATA_HOME"]?.trim();
  if (xdgDataHome) {
    return resolve(baseCwd, join(xdgDataHome, "nodetool"));
  }
  const home = env["HOME"]?.trim();
  if (home) {
    return resolve(baseCwd, join(home, ".local", "share", "nodetool"));
  }
  return null;
}

interface DaemonExecutionPlan {
  readonly mode: GraphRunnerDaemonMode;
  readonly dataDir: string | null;
  readonly dbPath: string | null;
}

function resolveDaemonExecutionPlan(
  options: {
    readonly dataDir?: string;
    readonly noDaemon?: boolean;
    readonly noDaemonStart?: boolean;
    readonly modelsDb?: string;
    readonly cwd?: string;
  },
  unifiedEnv: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform
): DaemonExecutionPlan {
  const explicitDataDir = options.dataDir?.trim();
  const useDaemon =
    Boolean(explicitDataDir) ||
    (!options.noDaemon &&
      !options.modelsDb &&
      unifiedEnv["NODETOOL_DAEMON"] !== "0");
  if (!useDaemon) {
    return { mode: "disabled", dataDir: null, dbPath: null };
  }
  const mode: Exclude<GraphRunnerDaemonMode, "disabled"> =
    options.noDaemonStart === true || isDaemonNoStartEnabled(unifiedEnv)
      ? "connect_only"
      : "enabled";
  const dataDir = resolveGraphRunnerDataDir(
    explicitDataDir,
    unifiedEnv,
    options.cwd,
    platform
  );
  const pathOps =
    platform === "win32"
      ? win32Path
      : platform === process.platform
        ? { join }
        : posixPath;
  const dbPath = dataDir !== null ? pathOps.join(dataDir, "nodetool.sqlite3") : null;
  return { mode, dataDir, dbPath };
}

function terminateChild(
  child: ChildProcess,
  graceMs: number
): NodeJS.Timeout | undefined {
  if (child.exitCode !== null || child.signalCode !== null) {
    return undefined;
  }
  if (process.platform === "win32") {
    try {
      child.kill();
    } catch {
      // Child already exited before TerminateProcess ran.
    }
    return undefined;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // Child already exited between the status check and kill().
    return undefined;
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore if child exited before SIGKILL fired.
      }
    }
  }, sanitizeKillGraceMs(graceMs));
  timer.unref();
  return timer;
}

function hasCustomDaemonLocatorOverrides(
  locatorOptions: ResolveNativeRuntimeServiceOptions | undefined
): boolean {
  if (locatorOptions === undefined) {
    return false;
  }
  return (
    locatorOptions.resolvePackageDir !== undefined ||
    locatorOptions.expectedVersion !== undefined ||
    locatorOptions.exists !== undefined ||
    locatorOptions.isFile !== undefined ||
    locatorOptions.isDirectory !== undefined ||
    locatorOptions.isExecutable !== undefined ||
    locatorOptions.readFile !== undefined ||
    locatorOptions.execPath !== undefined ||
    locatorOptions.platform !== undefined ||
    locatorOptions.arch !== undefined
  );
}

async function defaultEnsureDaemon(
  context: GraphRunnerEnsureDaemonContext
): Promise<void> {
  if (!context.dataDir || !context.dbPath) {
    throw new GraphRunnerError(
      "invalid_options",
      "Cannot determine default data directory for daemon mode; pass dataDir or noDaemon"
    );
  }
  if (context.signal?.aborted) {
    throw new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
  }
  const frozenEnv: Readonly<NodeJS.ProcessEnv> = Object.freeze({
    ...context.daemonEnv
  });
  const client = await DaemonClient.connect({
    dataDir: context.dataDir,
    database: context.dbPath,
    ...(context.daemonPath !== undefined ? { daemonPath: context.daemonPath } : undefined),
    env: frozenEnv,
    identity: { kind: "trusted", name: "nodetool-graph-runner" },
    start: context.mode === "enabled",
    unrefWhenIdle: true
  });
  try {
    await client.close();
  } catch {
    // Daemon is already serving; ignore teardown errors on the parent handshake socket.
  }
  if (context.signal?.aborted) {
    throw new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
  }
}

interface PreparedGraphRunnerRuntime {
  readonly binary: string;
  readonly guestBundle: string;
  readonly daemonPlan: DaemonExecutionPlan;
  readonly childEnv: Record<string, string>;
  readonly sensitiveValues: readonly string[];
}

async function prepareGraphRunnerRuntimeAndEnv(
  options: GraphRunnerLocatorOptions &
    Pick<
      GraphRunnerCliOptions,
      | "dataDir"
      | "noDaemon"
      | "noDaemonStart"
      | "modelsDb"
      | "sidecarToken"
      | "pythonWorkerToken"
    > & {
      readonly cwd?: string;
      readonly env?: NodeJS.ProcessEnv;
      readonly allowEnvKeys?: readonly string[];
      readonly extraEnv?: Readonly<Record<string, string | undefined>>;
      readonly ensureDaemon?: GraphRunnerEnsureDaemonFn;
      readonly signal?: AbortSignal;
      readonly secrets?: Readonly<Record<string, string>>;
    }
): Promise<PreparedGraphRunnerRuntime> {
  const { unifiedEnv, locatorEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const platform = locatorOptions.platform ?? process.platform;
  const { binary, guestBundle } = requireResolvedRuntime({
    binary: options.binary,
    guestBundle: options.guestBundle,
    locatorOptions
  });
  const sidecarNode = resolveGraphRunnerSidecarNode(unifiedEnv);
  if (sidecarNode.status === "invalid") {
    throw new GraphRunnerError("invalid_options", sidecarNode.detail);
  }
  if (
    sidecarNode.status === "unavailable" &&
    sidecarNode.reason === "electron_without_run_as_node"
  ) {
    throw new GraphRunnerError("invalid_options", sidecarNode.detail);
  }

  const hasCustomBinary = Boolean(options.binary?.trim());
  const hasCustomGuestBundle = Boolean(options.guestBundle?.trim());
  let defaultRunner: string | null = binary;
  let defaultGuestBundle: string | null = guestBundle;
  if (hasCustomBinary || hasCustomGuestBundle) {
    const defaultUnit = resolveGraphRunnerUnit({ locatorOptions });
    if (defaultUnit.status === "found") {
      defaultRunner = defaultUnit.executable;
      defaultGuestBundle = defaultUnit.assets["guestBundle"] ?? null;
    } else {
      defaultRunner = null;
      defaultGuestBundle = null;
    }
  }

  const envOverrides: Record<string, string | undefined> = {
    ...options.extraEnv
  };
  let nodeBinary: string | undefined;
  if (sidecarNode.status === "found") {
    nodeBinary = sidecarNode.executable;
    if (sidecarNode.requiresRunAsNode) {
      envOverrides["ELECTRON_RUN_AS_NODE"] = "1";
    }
  } else {
    envOverrides["NODETOOL_NODE"] = undefined;
  }
  const explicitGuestBundle = locatorEnv["NODETOOL_GUEST_BUNDLE"]?.trim();
  if (explicitGuestBundle) {
    envOverrides["NODETOOL_GUEST_BUNDLE"] = explicitGuestBundle;
  } else if (defaultGuestBundle !== null) {
    envOverrides["NODETOOL_GUEST_BUNDLE"] = defaultGuestBundle;
  } else if (options.locatorOptions?.env !== undefined) {
    envOverrides["NODETOOL_GUEST_BUNDLE"] = undefined;
  }

  const pythonWorkerToken = validateOptionalNonEmptyString(
    options.pythonWorkerToken,
    "pythonWorkerToken"
  );
  if (pythonWorkerToken !== undefined) {
    envOverrides["NODETOOL_PYTHON_WORKER_TOKEN"] = pythonWorkerToken;
  }

  // Resolve ONE immutable daemon execution mode and ONE absolute dataDir
  // before branching so parent and child can never disagree (`ASTRA2-4`).
  const daemonPlan = resolveDaemonExecutionPlan(options, unifiedEnv, platform);

  if (daemonPlan.mode !== "disabled") {
    const daemonResolveOpts: ResolveDaemonServiceOptions = {
      platform,
      arch: locatorOptions.arch,
      execPath: locatorOptions.execPath,
      env: unifiedEnv,
      resolvePackageDir: locatorOptions.resolvePackageDir,
      expectedVersion: locatorOptions.expectedVersion,
      requireCompanionAssets: true,
      exists: locatorOptions.exists,
      isFile: locatorOptions.isFile,
      isDirectory: locatorOptions.isDirectory,
      isExecutable: locatorOptions.isExecutable,
      readFile: locatorOptions.readFile
    };

    const rawExplicitDaemonPath = locatorEnv["NODETOOL_DAEMON_PATH"];
    const hasExplicitDaemonOverride =
      rawExplicitDaemonPath !== undefined && rawExplicitDaemonPath.length > 0;
    const colocatedDaemonCandidate = findColocatedDaemonCandidate(binary, locatorOptions);
    const colocatedDaemon = colocatedDaemonCandidate !== null;
    let daemonPathForParent: string | undefined;

    if (hasExplicitDaemonOverride) {
      // Strictly validate genuine explicit NODETOOL_DAEMON_PATH overrides (`ASTRA2-5`).
      const resolvedExplicit = resolveDaemonService(undefined, {
        ...daemonResolveOpts,
        env: locatorEnv
      });
      if (resolvedExplicit.status !== "found") {
        const daemonErr = createDaemonResolutionError(resolvedExplicit);
        throw new GraphRunnerError(
          "spawn_failed",
          `Failed to ensure nodetool-daemon before launching nodetool-graph-runner: ${daemonErr.message}`,
          { cause: daemonErr }
        );
      }
      daemonPathForParent = resolvedExplicit.executable;
      envOverrides["NODETOOL_DAEMON_PATH"] = resolvedExplicit.executable;
    } else {
      envOverrides["NODETOOL_DAEMON_PATH"] = undefined;
      if (colocatedDaemonCandidate !== null) {
        const resolvedColocated = resolveDaemonService(colocatedDaemonCandidate, {
          ...daemonResolveOpts,
          env: {}
        });
        if (resolvedColocated.status === "found") {
          daemonPathForParent = resolvedColocated.executable;
        } else if (
          options.ensureDaemon === undefined &&
          daemonPlan.mode === "enabled" &&
          resolvedColocated.status === "invalid"
        ) {
          const daemonErr = createDaemonResolutionError(resolvedColocated);
          throw new GraphRunnerError(
            "spawn_failed",
            `Failed to ensure nodetool-daemon before launching nodetool-graph-runner: ${daemonErr.message}`,
            { cause: daemonErr }
          );
        }
      } else if (
        options.ensureDaemon === undefined &&
        daemonPlan.mode === "enabled" &&
        hasCustomDaemonLocatorOverrides(options.locatorOptions)
      ) {
        // When custom locator overrides are supplied, evaluate strict
        // resolveDaemonService() (including manifest/expectedVersion checks)
        // without injecting any npm path into daemonPath (`ASTRA2-5`).
        const resolvedAuto = resolveDaemonService(undefined, daemonResolveOpts);
        if (resolvedAuto.status === "invalid") {
          const daemonErr = createDaemonResolutionError(resolvedAuto);
          throw new GraphRunnerError(
            "spawn_failed",
            `Failed to ensure nodetool-daemon before launching nodetool-graph-runner: ${daemonErr.message}`,
            { cause: daemonErr }
          );
        }
      }
    }

    const explicitRunnerPath = locatorEnv["NODETOOL_GRAPH_RUNNER_PATH"]?.trim();
    let daemonRunnerPath: string | undefined;
    if (explicitRunnerPath) {
      envOverrides["NODETOOL_GRAPH_RUNNER_PATH"] = explicitRunnerPath;
      daemonRunnerPath = explicitRunnerPath;
    } else if (
      !colocatedDaemon &&
      defaultRunner !== null &&
      !hasColocatedDaemonForRunner(defaultRunner, locatorOptions)
    ) {
      envOverrides["NODETOOL_GRAPH_RUNNER_PATH"] = defaultRunner;
      daemonRunnerPath = defaultRunner;
    } else if (options.locatorOptions?.env !== undefined) {
      envOverrides["NODETOOL_GRAPH_RUNNER_PATH"] = undefined;
    }

    // Trusted-parent daemon cold-start ownership (F5 / D2 / ASTRA2-3 / ASTRA2-4 / ASTRA2-5):
    const daemonColdStartOverrides: Record<string, string | undefined> = {
      NODETOOL_DAEMON_PATH: daemonPathForParent
    };
    if (daemonPlan.dataDir !== null) {
      daemonColdStartOverrides["NODETOOL_DATA_DIR"] = daemonPlan.dataDir;
    }
    if (daemonRunnerPath !== undefined) {
      daemonColdStartOverrides["NODETOOL_GRAPH_RUNNER_PATH"] = daemonRunnerPath;
    } else if (options.locatorOptions?.env !== undefined) {
      daemonColdStartOverrides["NODETOOL_GRAPH_RUNNER_PATH"] = undefined;
    }
    if (explicitGuestBundle) {
      daemonColdStartOverrides["NODETOOL_GUEST_BUNDLE"] = explicitGuestBundle;
    } else if (defaultGuestBundle !== null) {
      daemonColdStartOverrides["NODETOOL_GUEST_BUNDLE"] = defaultGuestBundle;
    } else if (options.locatorOptions?.env !== undefined) {
      daemonColdStartOverrides["NODETOOL_GUEST_BUNDLE"] = undefined;
    }
    if (nodeBinary !== undefined) {
      daemonColdStartOverrides["NODETOOL_NODE"] = nodeBinary;
    }
    if (sidecarNode.status === "found" && sidecarNode.requiresRunAsNode) {
      daemonColdStartOverrides["ELECTRON_RUN_AS_NODE"] = "1";
    }
    const allowDevLoaderEnv = unifiedEnv["NODETOOL_DAEMON_ALLOW_DEV_ENV"] === "1";
    if (allowDevLoaderEnv) {
      daemonColdStartOverrides["NODETOOL_DAEMON_ALLOW_DEV_ENV"] = "1";
    }
    const daemonEnv: Readonly<Record<string, string>> = Object.freeze(
      buildDaemonColdStartEnv({
        baseEnv: unifiedEnv,
        platform,
        allowDevLoaderEnv,
        overrides: daemonColdStartOverrides
      })
    );
    const ensureContext: GraphRunnerEnsureDaemonContext = {
      mode: daemonPlan.mode,
      dataDir: daemonPlan.dataDir,
      dbPath: daemonPlan.dbPath,
      daemonPath: daemonPathForParent,
      daemonEnv,
      sourceEnv: unifiedEnv,
      signal: options.signal
    };
    try {
      if (options.ensureDaemon !== undefined) {
        await options.ensureDaemon(ensureContext);
      } else {
        await defaultEnsureDaemon(ensureContext);
      }
    } catch (error) {
      if (options.signal?.aborted) {
        throw new GraphRunnerError("cancelled", "Graph runner execution was cancelled", {
          cause: error
        });
      }
      if (error instanceof GraphRunnerError) {
        throw error;
      }
      throw new GraphRunnerError(
        "spawn_failed",
        `Failed to ensure nodetool-daemon before launching nodetool-graph-runner: ${formatUnknownError(error)}`,
        { cause: error }
      );
    }
    if (options.signal?.aborted) {
      throw new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
    }
    envOverrides["NODETOOL_DAEMON"] = undefined;
    if (daemonPlan.dataDir !== null) {
      envOverrides["NODETOOL_DATA_DIR"] = daemonPlan.dataDir;
    }
  } else {
    envOverrides["NODETOOL_DAEMON"] = "0";
    envOverrides["NODETOOL_DAEMON_PATH"] = undefined;
  }
  // Always disable native cold-start for managed one-shot runners regardless of
  // branch or extraEnv overrides (`ASTRA2-4`).
  envOverrides["NODETOOL_DAEMON_NO_START"] = "1";

  const allowExtraKeys =
    options.allowEnvKeys !== undefined && options.allowEnvKeys.length > 0
      ? [...GRAPH_RUNNER_EXTRA_ENV_KEYS, ...options.allowEnvKeys]
      : GRAPH_RUNNER_EXTRA_ENV_KEYS;
  const childEnv = buildOneShotServiceEnv({
    baseEnv: unifiedEnv,
    platform,
    allowExtraKeys,
    overrides: envOverrides,
    nodeBinary,
    sidecarToken: options.sidecarToken
  });
  const sensitiveValues = collectSensitiveValues(options, {
    ...unifiedEnv,
    ...childEnv
  });
  return { binary, guestBundle, daemonPlan, childEnv, sensitiveValues };
}

interface StagedRunInputsDetailed {
  readonly graphPath: string;
  readonly secretsPath: string | undefined;
  readonly hadStagedSecrets: boolean;
  cleanupDetailed(): Promise<CleanupDirectoryResult | null>;
}

async function stageRunInputsDetailed(options: {
  readonly graph?: Readonly<Record<string, unknown>> | string;
  readonly graphPath?: string;
  readonly secrets?: Readonly<Record<string, string>>;
  readonly secretsPath?: string;
  readonly cleanupOptions?: CleanupTempDirOptions;
}): Promise<StagedRunInputsDetailed> {
  const hasInlineGraph = options.graph !== undefined;
  const hasGraphPath = options.graphPath !== undefined;
  if (hasInlineGraph === hasGraphPath) {
    throw new GraphRunnerError(
      "invalid_options",
      "Provide exactly one of graph or graphPath"
    );
  }
  if (options.secrets !== undefined && options.secretsPath !== undefined) {
    throw new GraphRunnerError(
      "invalid_options",
      "Provide at most one of secrets or secretsPath"
    );
  }
  if (options.cleanupOptions?.priorityFiles !== undefined) {
    for (const entry of options.cleanupOptions.priorityFiles) {
      validatePriorityFileEntry(entry);
    }
  }

  let tempDir: string | null = null;
  let cleanupInFlight: Promise<CleanupDirectoryResult | null> | null = null;
  let effectiveGraphPath = options.graphPath ?? "";
  let effectiveSecretsPath = options.secretsPath;
  let stagedSecretsRelativePath: string | null = null;
  const hadStagedSecrets = options.secrets !== undefined;

  const cleanupDetailed = async (): Promise<CleanupDirectoryResult | null> => {
    if (cleanupInFlight !== null) {
      return cleanupInFlight;
    }
    if (tempDir === null) {
      return null;
    }
    const dir = tempDir;
    const secretFile = stagedSecretsRelativePath;
    tempDir = null;
    stagedSecretsRelativePath = null;
    const existingPriority = options.cleanupOptions?.priorityFiles;
    const priorityFiles =
      secretFile !== null
        ? existingPriority !== undefined
          ? [secretFile, ...existingPriority.filter((entry) => entry !== secretFile)]
          : [secretFile]
        : existingPriority;

    cleanupInFlight = (async (): Promise<CleanupDirectoryResult> => {
      try {
        return await cleanupTempDirDetailed(dir, {
          ...options.cleanupOptions,
          priorityFiles
        });
      } catch (unexpectedError: unknown) {
        if (secretFile !== null) {
          await cleanupTempDirDetailed(dir, {
            ...options.cleanupOptions,
            priorityFiles: [secretFile]
          }).catch(() => undefined);
        }
        const safeCode = sanitizeErrnoCode(getErrnoCode(unexpectedError));
        return {
          removed: false,
          failedTargets:
            secretFile !== null ? ["priority_file", "staging_dir"] : ["staging_dir"],
          attempts: 1,
          ...(safeCode !== undefined ? { code: safeCode } : undefined)
        };
      }
    })();
    return cleanupInFlight;
  };

  try {
    if (hasInlineGraph || options.secrets !== undefined) {
      tempDir = await mkdtemp(join(tmpdir(), "nodetool-graph-runner-"));
      if (process.platform !== "win32") {
        await chmod(tempDir, 0o700);
      }
      if (hasInlineGraph) {
        effectiveGraphPath = join(tempDir, "graph.json");
        const graphJson =
          typeof options.graph === "string"
            ? options.graph
            : serializeGraphRunnerValue(options.graph);
        await writeFile(effectiveGraphPath, graphJson, {
          encoding: "utf8",
          mode: 0o600
        });
        if (process.platform !== "win32") {
          await chmod(effectiveGraphPath, 0o600);
        }
      }
      if (options.secrets !== undefined) {
        const secretsFileName = "secrets.json";
        effectiveSecretsPath = join(tempDir, secretsFileName);
        stagedSecretsRelativePath = secretsFileName;
        await writeFile(
          effectiveSecretsPath,
          JSON.stringify(options.secrets),
          { encoding: "utf8", mode: 0o600 }
        );
        if (process.platform !== "win32") {
          await chmod(effectiveSecretsPath, 0o600);
        }
      }
    }
  } catch (error) {
    const cleanupOutcome = await cleanupDetailed();
    if (cleanupOutcome !== null && !cleanupOutcome.removed) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets);
      throw attachCleanupFailureToPrimaryError(error, cleanupError);
    }
    throw error;
  }

  return {
    graphPath: effectiveGraphPath,
    secretsPath: effectiveSecretsPath,
    hadStagedSecrets,
    cleanupDetailed
  };
}

/**
 * Start a `nodetool-graph-runner run` subprocess with live NDJSON streaming,
 * optional `--control-stdin` live control, trusted-parent daemon cold-start,
 * and cooperative cancellation.
 */
export async function startGraphRun(
  options: GraphRunnerRunOptions
): Promise<GraphRunnerProcess> {
  if (options.signal?.aborted) {
    throw new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
  }
  const hasInlineGraph = options.graph !== undefined;
  const hasGraphPath = options.graphPath !== undefined;
  if (hasInlineGraph === hasGraphPath) {
    throw new GraphRunnerError(
      "invalid_options",
      "Provide exactly one of graph or graphPath"
    );
  }
  if (options.secrets !== undefined && options.secretsPath !== undefined) {
    throw new GraphRunnerError(
      "invalid_options",
      "Provide at most one of secrets or secretsPath"
    );
  }
  validateGraphRunnerCliOptions(options);
  const maxStderrBytes = normalizeByteLimit(
    options.maxStderrBytes,
    DEFAULT_MAX_STDERR_BYTES,
    "maxStderrBytes"
  );
  const explicitMaxLineBytes =
    options.maxLineBytes !== undefined
      ? normalizePositiveByteLimit(options.maxLineBytes, DEFAULT_MAX_LINE_BYTES, "maxLineBytes")
      : undefined;
  const explicitMaxStdoutLineBytes =
    options.maxStdoutLineBytes !== undefined
      ? normalizePositiveByteLimit(
          options.maxStdoutLineBytes,
          DEFAULT_MAX_LINE_BYTES,
          "maxStdoutLineBytes"
        )
      : undefined;
  const effectiveMaxLineBytes =
    explicitMaxLineBytes !== undefined && explicitMaxStdoutLineBytes !== undefined
      ? Math.min(explicitMaxLineBytes, explicitMaxStdoutLineBytes)
      : (explicitMaxLineBytes ?? explicitMaxStdoutLineBytes ?? DEFAULT_MAX_LINE_BYTES);
  const pipeCloseGraceMs = normalizePipeCloseGraceMs(options.pipeCloseGraceMs);
  const effectiveTimeoutMs = clampTimeoutMs(options.timeoutMs);
  const killGraceMs = sanitizeKillGraceMs(options.killGraceMs);
  const retainMessages = options.retainMessages !== false;
  const strictProtocol = options.strictProtocol === true;
  if (options.cleanupOptions?.priorityFiles !== undefined) {
    for (const entry of options.cleanupOptions.priorityFiles) {
      validatePriorityFileEntry(entry);
    }
  }

  const { binary, guestBundle, daemonPlan, childEnv, sensitiveValues } =
    await prepareGraphRunnerRuntimeAndEnv(options);

  const staged = await stageRunInputsDetailed({
    graph: options.graph,
    graphPath: options.graphPath,
    secrets: options.secrets,
    secretsPath: options.secretsPath,
    cleanupOptions: options.cleanupOptions
  });

  const cleanupAndAttach = async (primaryError: unknown): Promise<never> => {
    const cleanupOutcome = await staged.cleanupDetailed();
    if (cleanupOutcome !== null && !cleanupOutcome.removed) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, staged.hadStagedSecrets);
      options.onCleanupError?.(cleanupError);
      throw attachCleanupFailureToPrimaryError(primaryError, cleanupError);
    }
    throw primaryError;
  };

  let args: string[];
  try {
    args = buildGraphRunnerRunArgs({
      ...options,
      dataDir:
        daemonPlan.mode === "disabled"
          ? undefined
          : (daemonPlan.dataDir ?? options.dataDir),
      noDaemon: daemonPlan.mode === "disabled",
      noDaemonStart: daemonPlan.mode === "connect_only",
      graphPath: staged.graphPath,
      guestBundle,
      secretsPath: staged.secretsPath
    });
  } catch (error) {
    return cleanupAndAttach(error);
  }

  if (options.signal?.aborted) {
    return cleanupAndAttach(
      new GraphRunnerError("cancelled", "Graph runner execution was cancelled")
    );
  }

  const controlStdin = options.controlStdin === true;
  const keepStdinPipe = controlStdin || options.exitOnStdinClose === true;

  let child: ChildProcess;
  try {
    child = spawn(binary, args, {
      cwd: options.cwd,
      env: childEnv,
      stdio: [keepStdinPipe ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true
    });
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    const missing = errno.code === "ENOENT" || errno.code === "EACCES";
    const primary = new GraphRunnerError(
      missing ? "binary_not_found" : "spawn_failed",
      `Failed to spawn ${binary}: ${redactSensitiveText(formatUnknownError(error), sensitiveValues)}`,
      { cause: error }
    );
    return cleanupAndAttach(primary);
  }

  const summaryAccumulator = createMessageSummaryAccumulator(retainMessages);
  const stderrBuffer = new BoundedUtf8Buffer(maxStderrBytes);
  let spawned = false;
  let childExited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let settled = false;
  let stdinBroken = false;
  let abortedBySignal = false;
  let cancelledByCaller = false;
  let timedOut = false;
  let hasCallbackError = false;
  let callbackError: unknown = undefined;
  let protocolViolation: string | null = null;
  let malformedJsonError: string | null = null;
  let transportError: Error | null = null;
  let cancelGraceTimer: NodeJS.Timeout | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  let timeoutTimer: NodeJS.Timeout | undefined;
  let postExitTimer: NodeJS.Timeout | undefined;

  // Bounded, drain-aware FIFO queue for --control-stdin commands.
  const pendingControlWrites: Array<{ readonly line: string; readonly bytes: number }> = [];
  let queuedControlBytes = 0;
  let waitingForStdinDrain = false;

  const clearControlQueue = (): void => {
    pendingControlWrites.length = 0;
    queuedControlBytes = 0;
    waitingForStdinDrain = false;
  };

  const flushControlQueue = (): void => {
    waitingForStdinDrain = false;
    const stdin = child.stdin;
    if (
      settled ||
      stdinBroken ||
      !stdin ||
      stdin.destroyed ||
      stdin.writableEnded ||
      !stdin.writable
    ) {
      clearControlQueue();
      return;
    }
    while (pendingControlWrites.length > 0) {
      const next = pendingControlWrites.shift();
      if (!next) {
        break;
      }
      queuedControlBytes -= next.bytes;
      try {
        const ok = stdin.write(next.line, "utf8", (err) => {
          if (err) {
            stdinBroken = true;
            clearControlQueue();
          }
        });
        if (!ok) {
          waitingForStdinDrain = true;
          stdin.once("drain", flushControlQueue);
          return;
        }
      } catch {
        stdinBroken = true;
        clearControlQueue();
        return;
      }
    }
  };

  if (child.stdin) {
    child.stdin.on("error", () => {
      stdinBroken = true;
      clearControlQueue();
    });
    child.stdin.on("close", () => {
      stdinBroken = true;
      clearControlQueue();
    });
  }

  const writeControlLine = (line: string): boolean => {
    if (
      !controlStdin ||
      settled ||
      stdinBroken ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      return false;
    }
    const stdin = child.stdin;
    if (!stdin || stdin.destroyed || stdin.writableEnded || !stdin.writable) {
      return false;
    }
    const payloadBytes = Buffer.byteLength(line, "utf8");
    if (payloadBytes > MAX_CONTROL_STDIN_LINE_BYTES) {
      return false;
    }
    if (
      stdin.writableLength + queuedControlBytes + payloadBytes >
      MAX_CONTROL_STDIN_BUFFER_BYTES
    ) {
      return false;
    }
    if (waitingForStdinDrain || pendingControlWrites.length > 0) {
      pendingControlWrites.push({ line, bytes: payloadBytes });
      queuedControlBytes += payloadBytes;
      return true;
    }
    try {
      const ok = stdin.write(line, "utf8", (err) => {
        if (err) {
          stdinBroken = true;
          clearControlQueue();
        }
      });
      if (!ok) {
        waitingForStdinDrain = true;
        stdin.once("drain", flushControlQueue);
      }
      return true;
    } catch {
      stdinBroken = true;
      clearControlQueue();
      return false;
    }
  };

  const updateNodeProperties = (
    nodeId: string,
    properties: Record<string, unknown>
  ): boolean => {
    if (typeof nodeId !== "string" || nodeId.length === 0 || !isRecord(properties)) {
      return false;
    }
    let payload: string;
    try {
      payload = `${serializeGraphRunnerValue({
        type: "update_node_properties",
        node_id: nodeId,
        properties
      })}\n`;
    } catch {
      return false;
    }
    return writeControlLine(payload);
  };

  const sendCancel = (): boolean => writeControlLine('{"type":"cancel"}\n');

  const pauseOutput = (): void => {
    if (!settled && child.stdout && !child.stdout.destroyed) {
      child.stdout.pause();
    }
  };

  const resumeOutput = (): void => {
    if (child.stdout && !child.stdout.destroyed) {
      child.stdout.resume();
    }
  };

  const outputControl: GraphRunnerOutputControl = {
    pauseOutput,
    resumeOutput
  };

  const stopChild = (graceMs: number, preferCooperativeCancel: boolean = false): void => {
    // Ensure a paused stdout pipe cannot prevent process close after teardown starts.
    resumeOutput();
    if (killTimer !== undefined || childExited || settled) {
      return;
    }
    const effectiveGraceMs = sanitizeKillGraceMs(graceMs);
    if (preferCooperativeCancel && controlStdin && cancelGraceTimer === undefined && sendCancel()) {
      const cooperativeMs = Math.min(effectiveGraceMs, DEFAULT_CONTROL_CANCEL_GRACE_MS);
      if (cooperativeMs > 0) {
        cancelGraceTimer = setTimeout(() => {
          cancelGraceTimer = undefined;
          if (!settled && !childExited && killTimer === undefined) {
            killTimer = terminateChild(child, effectiveGraceMs);
          }
        }, cooperativeMs);
        cancelGraceTimer.unref();
        return;
      }
    }
    killTimer = terminateChild(child, effectiveGraceMs);
  };

  let startupSettled = false;
  let resolveStartup: (() => void) | undefined;
  let rejectStartup: ((error: GraphRunnerError) => void) | undefined;
  const startupPromise = new Promise<void>((resolveStart, rejectStart) => {
    resolveStartup = resolveStart;
    rejectStartup = rejectStart;
  });

  const settleStartupSuccess = (): void => {
    if (startupSettled) {
      return;
    }
    startupSettled = true;
    resolveStartup?.();
  };

  const settleStartupError = (error: GraphRunnerError): void => {
    if (startupSettled) {
      return;
    }
    startupSettled = true;
    rejectStartup?.(error);
  };

  const result = new Promise<GraphRunnerRunResult>((resolvePromise, rejectPromise) => {
    const clearLifecycleTimers = (): void => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (cancelGraceTimer !== undefined) {
        clearTimeout(cancelGraceTimer);
        cancelGraceTimer = undefined;
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const finish = (
      outcome: GraphRunnerRunResult | GraphRunnerError,
      details?: Pick<GraphRunnerErrorDetails, "exitCode" | "signal" | "stderr">
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearControlQueue();
      clearLifecycleTimers();
      if (postExitTimer !== undefined) {
        clearTimeout(postExitTimer);
        postExitTimer = undefined;
      }
      if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
        try {
          child.stdin.end();
        } catch {
          // Best-effort pipe close during child teardown.
        }
      }
      options.signal?.removeEventListener("abort", onAbort);

      void (async (): Promise<void> => {
        let cleanupError: GraphRunnerError | undefined;
        try {
          const cleanupOutcome = await staged.cleanupDetailed();
          if (cleanupOutcome !== null && !cleanupOutcome.removed) {
            cleanupError = createRedactedCleanupError(
              cleanupOutcome,
              staged.hadStagedSecrets,
              details
            );
          }
        } catch (unexpectedError: unknown) {
          const safeCode = sanitizeErrnoCode(getErrnoCode(unexpectedError));
          const codePart = safeCode !== undefined ? ` (${safeCode})` : "";
          const failedTargets: readonly CleanupFailureTarget[] = staged.hadStagedSecrets
            ? ["priority_file", "staging_dir"]
            : ["staging_dir"];
          cleanupError = new GraphRunnerError(
            "cleanup_failed",
            staged.hadStagedSecrets
              ? `Failed to remove staged secrets and temporary staging directory${codePart}`
              : `Failed to remove temporary staging directory${codePart}`,
            {
              exitCode: details?.exitCode,
              signal: details?.signal,
              stderr: details?.stderr,
              cleanupDetails: {
                code: safeCode,
                attempts: 1,
                failedTargets
              }
            }
          );
        }

        if (cleanupError !== undefined) {
          options.onCleanupError?.(cleanupError);
        }

        if (outcome instanceof GraphRunnerError) {
          const finalError =
            cleanupError !== undefined
              ? attachCleanupFailureToGraphRunnerError(outcome, cleanupError)
              : outcome;
          if (!startupSettled) {
            settleStartupError(finalError);
          }
          rejectPromise(finalError);
          return;
        }

        if (cleanupError !== undefined) {
          if (outcome.status === "failed") {
            if (!startupSettled) {
              settleStartupSuccess();
            }
            resolvePromise({
              ...outcome,
              error: outcome.error
                ? `${outcome.error}; ${cleanupError.message}`
                : cleanupError.message,
              cleanupError
            });
            return;
          }
          if (!startupSettled) {
            settleStartupError(cleanupError);
          }
          rejectPromise(cleanupError);
          return;
        }

        if (!startupSettled) {
          settleStartupSuccess();
        }
        resolvePromise(outcome);
      })();
    };

    const recordTransportFailure = (source: string, error: Error): void => {
      if (transportError === null) {
        const message = redactSensitiveText(formatUnknownError(error), sensitiveValues);
        transportError = new Error(`${source} error: ${message}`, { cause: error });
      }
      stopChild(killGraceMs, false);
    };

    const onAbort = (): void => {
      if (settled || childExited) {
        return;
      }
      abortedBySignal = true;
      stopChild(killGraceMs, true);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (effectiveTimeoutMs !== undefined) {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = undefined;
        if (settled || childExited) {
          return;
        }
        timedOut = true;
        stopChild(killGraceMs, false);
      }, effectiveTimeoutMs);
      timeoutTimer.unref();
    }

    const stdoutPump = createLinePump(
      (line) => {
        if (protocolViolation !== null) {
          return;
        }
        const parsed = parseGraphRunnerLineStrict(line);
        if (parsed.kind === "empty") {
          return;
        }
        if (parsed.kind === "invalid") {
          const redactedReason = redactSensitiveText(parsed.reason, sensitiveValues);
          if (strictProtocol) {
            protocolViolation = redactedReason;
            stopChild(killGraceMs, false);
            return;
          }
          if (line.trimStart().startsWith("{")) {
            malformedJsonError ??= redactedReason;
          }
          return;
        }
        const sanitizedMsg = sanitizeDiagnosticMessage(parsed.message, sensitiveValues);
        summaryAccumulator.push(sanitizedMsg);
        if (options.onMessage && !hasCallbackError) {
          try {
            options.onMessage(sanitizedMsg, outputControl);
          } catch (err) {
            hasCallbackError = true;
            callbackError = err;
            stopChild(killGraceMs, false);
          }
        }
      },
      {
        maxLineBytes: effectiveMaxLineBytes,
        overflowMode: "error",
        onOverflow: (limit) => {
          if (protocolViolation === null) {
            protocolViolation = `nodetool-graph-runner stdout line exceeded maxLineBytes (${limit} bytes)`;
            stopChild(killGraceMs, false);
          }
        }
      }
    );

    const maxStderrLineBytes = maxStderrBytes > 0 ? maxStderrBytes : DEFAULT_MAX_STDERR_BYTES;
    const stderrPump = options.onStderrLine
      ? createLinePump(
          (line) => {
            if (options.onStderrLine && !hasCallbackError) {
              try {
                options.onStderrLine(line);
              } catch (err) {
                hasCallbackError = true;
                callbackError = err;
                stopChild(killGraceMs, false);
              }
            }
          },
          {
            maxLineBytes: maxStderrLineBytes,
            overflowMode: "truncate"
          }
        )
      : null;

    // Redact credentials BEFORE tail-truncation and line-truncation so a secret
    // straddling a chunk or buffer boundary cannot leave a partial leak behind.
    const stderrRedactor = createStreamingSecretRedactor(sensitiveValues, (redactedText) => {
      const buf = Buffer.from(redactedText, "utf8");
      stderrBuffer.push(buf);
      if (stderrPump !== null && !hasCallbackError) {
        stderrPump.push(buf);
      }
    });

    const finalizeClosed = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) {
        return;
      }
      if (!hasCallbackError && !stdoutPump.overflowed) {
        stdoutPump.flush();
      }
      stderrRedactor.flush();
      if (!hasCallbackError) {
        stderrPump?.flush();
      }
      const stderr = redactSensitiveText(stderrBuffer.toString(), sensitiveValues);
      const details: Pick<GraphRunnerErrorDetails, "exitCode" | "signal" | "stderr"> = {
        exitCode: code,
        signal,
        stderr
      };

      if (hasCallbackError) {
        const message = redactSensitiveText(formatUnknownError(callbackError), sensitiveValues);
        finish(
          new GraphRunnerError("protocol_error", `Stream callback failed: ${message}`, {
            ...details,
            cause: callbackError
          }),
          details
        );
        return;
      }
      if (protocolViolation !== null) {
        finish(new GraphRunnerError("protocol_error", protocolViolation, details), details);
        return;
      }
      if (timedOut) {
        finish(
          new GraphRunnerError(
            "timeout",
            `nodetool-graph-runner timed out after ${effectiveTimeoutMs} ms`,
            details
          ),
          details
        );
        return;
      }
      if (abortedBySignal) {
        finish(
          new GraphRunnerError("cancelled", "Graph runner execution was cancelled", details),
          details
        );
        return;
      }
      if (transportError !== null) {
        finish(
          new GraphRunnerError("protocol_error", transportError.message, {
            ...details,
            cause: transportError
          }),
          details
        );
        return;
      }
      if (code === 2 && !cancelledByCaller) {
        const detail = stderr.trim();
        finish(
          new GraphRunnerError(
            "usage_error",
            detail
              ? `nodetool-graph-runner usage error: ${detail}`
              : "nodetool-graph-runner exited with usage error (status 2)",
            details
          ),
          details
        );
        return;
      }

      const summary = summaryAccumulator.finish(stderr, code, signal, cancelledByCaller, {
        malformedJsonError,
        strictProtocol
      });
      if (
        strictProtocol &&
        !cancelledByCaller &&
        summary.status === "failed" &&
        summary.error ===
          "nodetool-graph-runner exited without emitting a terminal job_update"
      ) {
        finish(new GraphRunnerError("protocol_error", summary.error, details), details);
        return;
      }
      const runResult: GraphRunnerRunResult = {
        status: summary.status,
        exitCode: code,
        signal,
        outputs: summary.outputs,
        error: summary.error !== null ? redactSensitiveText(summary.error, sensitiveValues) : null,
        ...(summary.errorCode !== undefined && { errorCode: summary.errorCode }),
        ...(summary.validationIssues !== undefined && {
          validationIssues: summary.validationIssues
        }),
        ...(summary.missingPack !== undefined && { missingPack: summary.missingPack }),
        ...(summary.traceback !== undefined && { traceback: summary.traceback }),
        messages: summary.messages,
        stderr,
        binary,
        guestBundle
      };
      finish(runResult, details);
    };

    child.once("spawn", () => {
      spawned = true;
      settleStartupSuccess();
    });

    if (child.stdout) {
      child.stdout.on("data", (chunk: Buffer) => {
        if (stdoutPump.overflowed) {
          // Keep draining the pipe while discarding remaining bytes after overflow.
          return;
        }
        stdoutPump.push(chunk);
      });
      child.stdout.on("error", (error: Error) => {
        recordTransportFailure("stdout stream", error);
        if (!child.stdout?.destroyed) {
          child.stdout?.destroy();
        }
      });
    }

    if (child.stderr) {
      child.stderr.on("data", (chunk: Buffer) => {
        stderrRedactor.push(chunk);
      });
      child.stderr.on("error", (error: Error) => {
        recordTransportFailure("stderr stream", error);
        if (!child.stderr?.destroyed) {
          child.stderr?.destroy();
        }
      });
    }

    child.on("error", (error: NodeJS.ErrnoException) => {
      if (!spawned) {
        const missing = error.code === "ENOENT" || error.code === "EACCES";
        finish(
          new GraphRunnerError(
            missing ? "binary_not_found" : "spawn_failed",
            `Failed to start ${binary}: ${redactSensitiveText(error.message, sensitiveValues)}`,
            { cause: error }
          )
        );
        return;
      }
      recordTransportFailure("child process", error);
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
          child.stdout?.destroy();
          child.stderr?.destroy();
          finalizeClosed(exitCode, exitSignal);
        }, pipeCloseGraceMs);
        postExitTimer.unref();
      }
    });

    child.once("close", (code, sig) => {
      if (!childExited) {
        childExited = true;
        exitCode = code;
        exitSignal = sig;
      }
      finalizeClosed(exitCode, exitSignal);
    });
  });

  // Attach an inert rejection observer on `result` so async startup awaits never
  // emit an unhandledRejection if startup fails.
  void result.catch(() => undefined);

  try {
    await startupPromise;
  } catch (startupError) {
    throw startupError;
  }

  const cancel = async (graceMs: number = killGraceMs): Promise<void> => {
    if (!settled && !childExited && child.exitCode === null && child.signalCode === null) {
      cancelledByCaller = true;
      stopChild(graceMs, true);
    }
    await result.catch(() => {
      // Wait for process exit and cleanup without rethrowing from cancel().
    });
  };

  return {
    pid: child.pid,
    binary,
    guestBundle,
    args: redactTokenInArgs(args, sensitiveValues),
    result,
    updateNodeProperties,
    sendCancel,
    pauseOutput,
    resumeOutput,
    cancel
  };
}

/**
 * Ask `nodetool-graph-runner run --check-only` whether the graph can execute
 * locally under the requested host grants.
 */
export async function checkCanRunGraph(
  options: CheckCanRunGraphOptions
): Promise<CheckCanRunGraphResult> {
  if (options.signal?.aborted) {
    throw new GraphRunnerError("cancelled", "Graph runner capability check was cancelled");
  }
  const hasInlineGraph = options.graph !== undefined;
  const hasGraphPath = options.graphPath !== undefined;
  if (hasInlineGraph === hasGraphPath) {
    throw new GraphRunnerError(
      "invalid_options",
      "Provide exactly one of graph or graphPath"
    );
  }
  if (options.secrets !== undefined && options.secretsPath !== undefined) {
    throw new GraphRunnerError(
      "invalid_options",
      "Provide at most one of secrets or secretsPath"
    );
  }
  validateGraphRunnerCliOptions(options);

  const { binary, guestBundle, daemonPlan, childEnv, sensitiveValues } =
    await prepareGraphRunnerRuntimeAndEnv(options);

  const staged = await stageRunInputsDetailed({
    graph: options.graph,
    graphPath: options.graphPath,
    secrets: options.secrets,
    secretsPath: options.secretsPath,
    cleanupOptions: options.cleanupOptions
  });
  try {
    const runArgs = buildGraphRunnerRunArgs({
      ...options,
      dataDir:
        daemonPlan.mode === "disabled"
          ? undefined
          : (daemonPlan.dataDir ?? options.dataDir),
      noDaemon: daemonPlan.mode === "disabled",
      noDaemonStart: daemonPlan.mode === "connect_only",
      graphPath: staged.graphPath,
      guestBundle,
      secretsPath: staged.secretsPath,
      jobSummary: false,
      controlStdin: false,
      exitOnStdinClose: false
    });
    const args = ["run", "--check-only", ...runArgs.slice(1)];
    const res = await runSimpleCommand(binary, args, {
      cwd: options.cwd,
      env: childEnv,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      killGraceMs: options.killGraceMs,
      pipeCloseGraceMs: options.pipeCloseGraceMs,
      maxStdoutBytes: options.maxStdoutBytes ?? DEFAULT_CHECK_ONLY_STDOUT_BYTES,
      maxStderrBytes: DEFAULT_MAX_STDERR_BYTES,
      failOnStdoutOverflow: true,
      sensitiveValues,
      onStderrLine: options.onStderrLine
    });

    const stderr = redactSensitiveText(res.stderr, sensitiveValues);
    if (res.exitCode === 2) {
      throw new GraphRunnerError(
        "usage_error",
        stderr.trim() || "nodetool-graph-runner --check-only exited with usage error (status 2)",
        { exitCode: res.exitCode, signal: res.signal, stderr }
      );
    }
    if (res.exitCode !== 0 || res.signal !== null) {
      throw new GraphRunnerError(
        "protocol_error",
        stderr.trim() ||
          `nodetool-graph-runner --check-only failed (exit=${String(res.exitCode)}, signal=${String(res.signal)})`,
        { exitCode: res.exitCode, signal: res.signal, stderr }
      );
    }
    const lines = res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("{"));
    const lastLine = lines.at(-1);
    if (lastLine === undefined) {
      throw new GraphRunnerError(
        "protocol_error",
        "nodetool-graph-runner --check-only produced no JSON output",
        { exitCode: res.exitCode, signal: res.signal, stderr }
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(lastLine);
    } catch (error) {
      throw new GraphRunnerError(
        "protocol_error",
        "nodetool-graph-runner --check-only produced invalid JSON",
        { exitCode: res.exitCode, signal: res.signal, stderr, cause: error }
      );
    }
    if (!isRecord(parsed) || typeof parsed["can_run"] !== "boolean") {
      throw new GraphRunnerError(
        "protocol_error",
        "nodetool-graph-runner --check-only output is missing boolean can_run field",
        { exitCode: res.exitCode, signal: res.signal, stderr }
      );
    }
    const rawReason = typeof parsed["reason"] === "string" ? parsed["reason"] : "";
    return {
      canRun: parsed["can_run"],
      reason: redactSensitiveText(rawReason, sensitiveValues)
    };
  } finally {
    const cleanupOutcome = await staged.cleanupDetailed();
    if (cleanupOutcome !== null && !cleanupOutcome.removed) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, staged.hadStagedSecrets);
      options.onCleanupError?.(cleanupError);
    }
  }
}

/** Execute a workflow graph with `nodetool-graph-runner run` and await its result. */
export async function runGraph(
  options: GraphRunnerRunOptions
): Promise<GraphRunnerRunResult> {
  const handle = await startGraphRun(options);
  return handle.result;
}

interface SimpleCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
}

async function runSimpleCommand(
  binary: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly killGraceMs?: number;
    readonly pipeCloseGraceMs?: number;
    readonly maxStdoutBytes?: number;
    readonly maxStderrBytes?: number;
    readonly failOnStdoutOverflow?: boolean;
    readonly sensitiveValues?: readonly string[];
    readonly onStderrLine?: (line: string) => void;
  }
): Promise<SimpleCommandResult> {
  if (options.signal?.aborted) {
    throw new GraphRunnerError("cancelled", "Graph runner command was cancelled");
  }
  const sensitiveValues = options.sensitiveValues ?? [];
  const maxStdoutBytes = normalizeByteLimit(
    options.maxStdoutBytes,
    DEFAULT_MAX_SIMPLE_STDOUT_BYTES,
    "maxStdoutBytes"
  );
  const maxStderrBytes = normalizeByteLimit(
    options.maxStderrBytes,
    DEFAULT_MAX_STDERR_BYTES,
    "maxStderrBytes"
  );
  const pipeCloseGraceMs = normalizePipeCloseGraceMs(options.pipeCloseGraceMs);
  const effectiveTimeoutMs = clampTimeoutMs(options.timeoutMs);
  const killGraceMs = sanitizeKillGraceMs(options.killGraceMs);

  let hasCallbackError = false;
  let rawCallbackError: unknown = undefined;

  let procResult: OneShotProcessResult;
  try {
    procResult = await runOneShotProcess({
      binary,
      args,
      cwd: options.cwd,
      env: options.env,
      stdin: "ignore",
      timeoutMs: effectiveTimeoutMs,
      signal: options.signal,
      killGraceMs,
      postExitCloseGraceMs: pipeCloseGraceMs,
      maxStdoutBytes,
      maxStderrBytes,
      maxStderrLineBytes: maxStderrBytes > 0 ? maxStderrBytes : DEFAULT_MAX_STDERR_BYTES,
      onStderrLine: options.onStderrLine
        ? (line: string): void => {
            if (options.onStderrLine && !hasCallbackError) {
              try {
                options.onStderrLine(redactSensitiveText(line, sensitiveValues));
              } catch (err) {
                hasCallbackError = true;
                rawCallbackError = err;
                throw new Error(formatUnknownError(err));
              }
            }
          }
        : undefined
    });
  } catch (error) {
    const mapped = mapSpawnError(binary, error);
    if (sensitiveValues.length > 0) {
      throw new GraphRunnerError(
        mapped.code,
        redactSensitiveText(mapped.message, sensitiveValues),
        {
          exitCode: mapped.exitCode,
          signal: mapped.signal,
          stderr:
            mapped.stderr !== undefined
              ? redactSensitiveText(mapped.stderr, sensitiveValues)
              : undefined,
          cause: mapped.cause
        }
      );
    }
    throw mapped;
  }

  const stderr = redactSensitiveText(procResult.stderr, sensitiveValues);
  if (hasCallbackError || procResult.terminationReason === "callback_error") {
    const cause = hasCallbackError ? rawCallbackError : procResult.callbackError;
    const message = redactSensitiveText(formatUnknownError(cause), sensitiveValues);
    throw new GraphRunnerError("protocol_error", `Stream callback failed: ${message}`, {
      exitCode: procResult.exitCode,
      signal: procResult.signal,
      stderr,
      cause
    });
  }
  if (procResult.terminationReason === "timeout") {
    throw new GraphRunnerError(
      "timeout",
      `nodetool-graph-runner timed out after ${effectiveTimeoutMs} ms`,
      {
        exitCode: procResult.exitCode,
        signal: procResult.signal,
        stderr
      }
    );
  }
  if (procResult.terminationReason === "abort") {
    throw new GraphRunnerError("cancelled", "Graph runner command was cancelled", {
      exitCode: procResult.exitCode,
      signal: procResult.signal,
      stderr
    });
  }
  if (options.failOnStdoutOverflow && procResult.stdoutTruncated) {
    throw new GraphRunnerError(
      "protocol_error",
      `nodetool-graph-runner command stdout exceeded limit (> ${maxStdoutBytes} bytes)`,
      {
        exitCode: procResult.exitCode,
        signal: procResult.signal,
        stderr
      }
    );
  }
  return {
    stdout: procResult.stdout,
    stderr,
    exitCode: procResult.exitCode,
    signal: procResult.signal
  };
}

function buildSimpleCommandEnv(
  unifiedEnv: Readonly<NodeJS.ProcessEnv>,
  guestBundle: string,
  allowEnvKeys: readonly string[] | undefined,
  extraEnv: Readonly<Record<string, string | undefined>> | undefined
): Record<string, string> {
  const allowExtraKeys =
    allowEnvKeys !== undefined && allowEnvKeys.length > 0
      ? [...GRAPH_RUNNER_EXTRA_ENV_KEYS, ...allowEnvKeys]
      : GRAPH_RUNNER_EXTRA_ENV_KEYS;
  return buildOneShotServiceEnv({
    baseEnv: unifiedEnv,
    allowExtraKeys,
    overrides: {
      ...extraEnv,
      NODETOOL_GUEST_BUNDLE: guestBundle,
      NODETOOL_DAEMON_NO_START: "1"
    }
  });
}

/** Compile a QuickJS `guest.js` bundle into `guest.bin` bytecode via `nodetool-graph-runner compile`. */
export async function compileGuestBundle(
  options: CompileGuestBundleOptions
): Promise<CompileGuestBundleResult> {
  if (!options.outPath.trim()) {
    throw new GraphRunnerError("invalid_options", "outPath must be a non-empty path");
  }
  const { unifiedEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const { binary, guestBundle } = requireResolvedRuntime(
    { binary: options.binary, guestBundle: options.guestBundle, locatorOptions },
    options.bundlePath
  );
  const res = await runSimpleCommand(
    binary,
    ["compile", "--bundle", guestBundle, "--out", options.outPath],
    {
      ...options,
      env: buildSimpleCommandEnv(unifiedEnv, guestBundle, options.allowEnvKeys, options.extraEnv)
    }
  );
  if (res.exitCode === 2) {
    throw new GraphRunnerError(
      "usage_error",
      res.stderr.trim() || "nodetool-graph-runner compile exited with usage error (status 2)",
      { exitCode: res.exitCode, signal: res.signal, stderr: res.stderr }
    );
  }
  if (res.exitCode !== 0 || res.signal !== null) {
    throw new GraphRunnerError(
      "compile_failed",
      res.stderr.trim() ||
        `nodetool-graph-runner compile failed (exit=${String(res.exitCode)}, signal=${String(res.signal)})`,
      { exitCode: res.exitCode, signal: res.signal, stderr: res.stderr }
    );
  }
  return {
    binary,
    bundlePath: guestBundle,
    outPath: options.outPath,
    stderr: res.stderr
  };
}

/** Measure bundle load memory via `nodetool-graph-runner run --bench-load`. */
export async function benchGraphRunnerLoad(
  options: BenchGraphRunnerLoadOptions = {}
): Promise<GraphRunnerBenchLoadResult> {
  const { unifiedEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const { binary, guestBundle } = requireResolvedRuntime({
    binary: options.binary,
    guestBundle: options.guestBundle,
    locatorOptions
  });
  const args = ["run", "--bench-load", "--bundle", guestBundle];
  if (options.gpu === false) {
    args.push("--no-gpu");
  }
  const res = await runSimpleCommand(binary, args, {
    ...options,
    env: buildSimpleCommandEnv(unifiedEnv, guestBundle, options.allowEnvKeys, options.extraEnv)
  });
  if (res.exitCode === 2) {
    throw new GraphRunnerError(
      "usage_error",
      res.stderr.trim() || "nodetool-graph-runner --bench-load exited with usage error (status 2)",
      { exitCode: res.exitCode, signal: res.signal, stderr: res.stderr }
    );
  }
  if (res.exitCode !== 0 || res.signal !== null) {
    throw new GraphRunnerError(
      "protocol_error",
      res.stderr.trim() ||
        `nodetool-graph-runner --bench-load failed (exit=${String(res.exitCode)}, signal=${String(res.signal)})`,
      { exitCode: res.exitCode, signal: res.signal, stderr: res.stderr }
    );
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"));
  const lastLine = lines.at(-1);
  if (lastLine === undefined) {
    throw new GraphRunnerError(
      "protocol_error",
      "nodetool-graph-runner --bench-load produced no JSON output",
      { exitCode: res.exitCode, signal: res.signal, stderr: res.stderr }
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(lastLine);
  } catch (error) {
    throw new GraphRunnerError(
      "protocol_error",
      "nodetool-graph-runner --bench-load produced invalid JSON",
      { exitCode: res.exitCode, signal: res.signal, stderr: res.stderr, cause: error }
    );
  }
  if (
    !isRecord(parsed) ||
    typeof parsed["resident_bytes"] !== "number" ||
    !Number.isFinite(parsed["resident_bytes"]) ||
    typeof parsed["peak_resident_bytes"] !== "number" ||
    !Number.isFinite(parsed["peak_resident_bytes"])
  ) {
    throw new GraphRunnerError(
      "protocol_error",
      "nodetool-graph-runner --bench-load output is missing numeric resident_bytes fields",
      { exitCode: res.exitCode, signal: res.signal, stderr: res.stderr }
    );
  }
  return {
    residentBytes: parsed["resident_bytes"],
    peakResidentBytes: parsed["peak_resident_bytes"],
    stderr: res.stderr,
    binary,
    guestBundle
  };
}
