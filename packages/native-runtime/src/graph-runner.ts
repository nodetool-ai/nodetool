import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, posix as posixPath, win32 as win32Path } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  graphRunnerBinary,
  graphRunnerGuestBundle,
  type NativeRuntimeBinaryOptions
} from "./locator.js";

export type GraphRunnerErrorCode =
  | "binary_not_found"
  | "guest_bundle_not_found"
  | "invalid_options"
  | "usage_error"
  | "spawn_failed"
  | "cancelled"
  | "timeout"
  | "compile_failed"
  | "protocol_error";

export interface GraphRunnerErrorDetails {
  readonly exitCode?: number | null;
  readonly signal?: NodeJS.Signals | null;
  readonly stderr?: string;
  readonly cause?: unknown;
}

/** Structured error thrown by the `nodetool-graph-runner` TypeScript client. */
export class GraphRunnerError extends Error {
  readonly code: GraphRunnerErrorCode;
  readonly exitCode: number | null | undefined;
  readonly signal: NodeJS.Signals | null | undefined;
  readonly stderr: string | undefined;

  constructor(
    code: GraphRunnerErrorCode,
    message: string,
    details: GraphRunnerErrorDetails = {}
  ) {
    super(message, details.cause !== undefined ? { cause: details.cause } : undefined);
    this.name = "GraphRunnerError";
    this.code = code;
    this.exitCode = details.exitCode;
    this.signal = details.signal;
    this.stderr = details.stderr;
  }
}

export type GraphRunnerJobStatus = "completed" | "failed" | "cancelled";

export interface GraphRunnerValidationIssue {
  readonly node_id: string;
  readonly node_type?: string | null;
  readonly property: string;
  readonly message: string;
}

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
  readonly locatorOptions?: NativeRuntimeBinaryOptions;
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
  /** Environment override for the spawned process (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Maximum runtime in milliseconds before terminating the runner with `timeout`. */
  readonly timeoutMs?: number;
  /** Cancellation signal; aborts reject with `GraphRunnerError("cancelled")`. */
  readonly signal?: AbortSignal;
  /** Grace period before escalating `SIGTERM` to `SIGKILL` (default 3000 ms). */
  readonly killGraceMs?: number;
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
  /** Maximum bytes accepted for a single stdout NDJSON line (default 32 MiB). */
  readonly maxStdoutLineBytes?: number;
  /**
   * Require strict NDJSON protocol frames and an explicit terminal `job_update`
   * on stdout (recommended for interactive runs).
   */
  readonly strictProtocol?: boolean;
  /** Retain parsed stdout messages in `result.messages` (default `true`). */
  readonly retainMessages?: boolean;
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
  /** Environment override for the spawned process (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Maximum runtime in milliseconds before terminating the check with `timeout`. */
  readonly timeoutMs?: number;
  /** Cancellation signal; aborts reject with `GraphRunnerError("cancelled")`. */
  readonly signal?: AbortSignal;
  /** Grace period before escalating `SIGTERM` to `SIGKILL` (default 3000 ms). */
  readonly killGraceMs?: number;
  /** Callback invoked for each diagnostic line on stderr. */
  readonly onStderrLine?: (line: string) => void;
  /** Callback invoked when best-effort staged-file cleanup fails after retries. */
  readonly onCleanupError?: (error: Error) => void;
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
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly killGraceMs?: number;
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
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly killGraceMs?: number;
  readonly onStderrLine?: (line: string) => void;
}

export interface GraphRunnerBenchLoadResult {
  readonly residentBytes: number;
  readonly peakResidentBytes: number;
  readonly stderr: string;
  readonly binary: string;
  readonly guestBundle: string;
}

const DEFAULT_KILL_GRACE_MS = 3_000;
const DEFAULT_CONTROL_CANCEL_GRACE_MS = 500;
const MAX_CONTROL_STDIN_LINE_BYTES = 4 * 1024 * 1024;
const MAX_CONTROL_STDIN_BUFFER_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
const DEFAULT_MAX_STDOUT_LINE_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_SIMPLE_STDOUT_BYTES = 1 * 1024 * 1024;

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

/**
 * Resolve both `nodetool-graph-runner` and its QuickJS guest bundle using the
 * standard `@nodetool-ai/native-runtime` locator precedence.
 */
export function resolveGraphRunnerRuntime(
  options: GraphRunnerLocatorOptions = {}
): GraphRunnerRuntimePaths {
  const binary = graphRunnerBinary(options.binary, options.locatorOptions);
  const guestOptions: NativeRuntimeBinaryOptions =
    binary !== null
      ? { ...options.locatorOptions, runnerPath: binary }
      : { ...options.locatorOptions };
  const guestBundle = graphRunnerGuestBundle(options.guestBundle, guestOptions);
  return { binary, guestBundle };
}

/** Return true when both `nodetool-graph-runner` and its guest bundle are discoverable. */
export function isGraphRunnerAvailable(
  options: GraphRunnerLocatorOptions = {}
): boolean {
  const resolved = resolveGraphRunnerRuntime(options);
  return resolved.binary !== null && resolved.guestBundle !== null;
}

/**
 * Validate CLI invariants from `native/graph-runner/src/main.cpp` and build
 * the argv array for `nodetool-graph-runner run`.
 */
export function buildGraphRunnerRunArgs(options: GraphRunnerRunArgsInput): string[] {
  if (!options.graphPath.trim()) {
    throw new GraphRunnerError("invalid_options", "graphPath must be a non-empty path");
  }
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
  const pythonWorkerUrl = validateOptionalNonEmptyString(
    options.pythonWorkerUrl,
    "pythonWorkerUrl"
  );
  // Validate pythonWorkerToken here; it is transported exclusively via
  // `NODETOOL_PYTHON_WORKER_TOKEN` env (never on process argv).
  validateOptionalNonEmptyString(options.pythonWorkerToken, "pythonWorkerToken");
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
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly locatorEnv: NodeJS.ProcessEnv;
  readonly locatorOptions: NativeRuntimeBinaryOptions;
}

function deriveEffectiveRuntimeEnvs(
  options: GraphRunnerLocatorOptions & { readonly env?: NodeJS.ProcessEnv }
): EffectiveRuntimeEnvs {
  const baseEnv: NodeJS.ProcessEnv = options.env ?? process.env;
  const locatorEnv: NodeJS.ProcessEnv =
    options.locatorOptions?.env !== undefined
      ? options.env !== undefined
        ? { ...options.env, ...options.locatorOptions.env }
        : options.locatorOptions.env
      : baseEnv;
  const locatorOptions: NativeRuntimeBinaryOptions = {
    ...options.locatorOptions,
    env: locatorEnv
  };
  return { baseEnv, locatorEnv, locatorOptions };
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
  const resolved = resolveGraphRunnerRuntime({
    binary: options.binary,
    guestBundle: explicitBundleOverride ?? options.guestBundle,
    locatorOptions: options.locatorOptions
  });
  if (resolved.binary === null) {
    throw new GraphRunnerError(
      "binary_not_found",
      "nodetool-graph-runner executable was not found. Install @nodetool-ai/native-runtime or set NODETOOL_GRAPH_RUNNER_PATH."
    );
  }
  if (resolved.guestBundle === null) {
    throw new GraphRunnerError(
      "guest_bundle_not_found",
      "nodetool-graph-runner guest bundle (guest.js or guest.bin) was not found. Install @nodetool-ai/native-runtime or set NODETOOL_GUEST_BUNDLE."
    );
  }
  return { binary: resolved.binary, guestBundle: resolved.guestBundle };
}

function createStderrTailBuffer(maxBytes: number): {
  push(chunk: Buffer): void;
  toString(): string;
} {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  return {
    push(chunk: Buffer): void {
      if (maxBytes <= 0 || chunk.length === 0) {
        return;
      }
      if (chunk.length >= maxBytes) {
        chunks.length = 0;
        chunks.push(Buffer.from(chunk.subarray(chunk.length - maxBytes)));
        totalBytes = maxBytes;
        return;
      }
      chunks.push(Buffer.from(chunk));
      totalBytes += chunk.length;
      while (totalBytes > maxBytes && chunks.length > 0) {
        const overflow = totalBytes - maxBytes;
        const first = chunks[0];
        if (first.length <= overflow) {
          chunks.shift();
          totalBytes -= first.length;
        } else {
          chunks[0] = first.subarray(overflow);
          totalBytes -= overflow;
        }
      }
    },
    toString(): string {
      if (chunks.length === 0) {
        return "";
      }
      const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalBytes);
      let start = 0;
      // Skip orphaned UTF-8 continuation bytes after tail truncation.
      while (start < combined.length && (combined[start] & 0xc0) === 0x80) {
        start += 1;
      }
      return combined.subarray(start).toString("utf8");
    }
  };
}

function findPackageRootFor(entryPath: string, packageName: string): string | null {
  let dir = dirname(entryPath);
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown };
        if (parsed.name === packageName) {
          return dir;
        }
      } catch {
        // Keep walking if an intermediate directory has an unreadable package.json.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function resolvePackageDirFrom(fromPath: string | URL, packageName: string): string | null {
  const req = createRequire(fromPath);
  try {
    return dirname(req.resolve(`${packageName}/package.json`));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") {
      return null;
    }
  }
  try {
    return findPackageRootFor(req.resolve(packageName), packageName);
  } catch {
    return null;
  }
}

function resolveDaemonPlatformPackageDir(
  daemonPkgName: string,
  options?: NativeRuntimeBinaryOptions
): string | null {
  if (options?.resolvePackageDir) {
    return options.resolvePackageDir(daemonPkgName);
  }
  const daemonClientDir = resolvePackageDirFrom(import.meta.url, "@nodetool-ai/daemon-client");
  if (daemonClientDir !== null) {
    const nested = resolvePackageDirFrom(join(daemonClientDir, "package.json"), daemonPkgName);
    if (nested !== null) {
      return nested;
    }
  }
  return resolvePackageDirFrom(import.meta.url, daemonPkgName);
}

function hasColocatedDaemonForRunner(
  runnerBinary: string,
  options?: NativeRuntimeBinaryOptions
): boolean {
  const platform = options?.platform ?? process.platform;
  const pathOps =
    platform === "win32" ? win32Path : platform === process.platform ? { dirname, join } : posixPath;
  const exists = options?.exists ?? existsSync;
  const exe = platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
  const runnerDir = pathOps.dirname(runnerBinary);
  if (exists(pathOps.join(runnerDir, exe))) {
    return true;
  }
  if (platform === "darwin" && exists(pathOps.join(pathOps.dirname(runnerDir), "Helpers", exe))) {
    return true;
  }
  return false;
}

function discoverDaemonBinaryForGraphRunner(
  runnerBinary: string,
  env: NodeJS.ProcessEnv,
  options?: NativeRuntimeBinaryOptions
): string | null {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const pathOps =
    platform === "win32" ? win32Path : platform === process.platform ? { dirname, join } : posixPath;
  const exists = options?.exists ?? existsSync;
  const exe = platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";

  // Leave co-located app-bundled daemons to native discovery.cpp without an env override.
  if (hasColocatedDaemonForRunner(runnerBinary, options)) {
    return null;
  }

  const self = pathOps.dirname(options?.execPath ?? process.execPath);
  const besideSelf = pathOps.join(self, exe);
  if (exists(besideSelf)) {
    return besideSelf;
  }
  if (platform === "darwin") {
    const selfHelper = pathOps.join(pathOps.dirname(self), "Helpers", exe);
    if (exists(selfHelper)) {
      return selfHelper;
    }
  }

  const pkgDir = resolveDaemonPlatformPackageDir(`@nodetool-ai/daemon-${platform}-${arch}`, options);
  if (pkgDir !== null) {
    const inBin = pathOps.join(pkgDir, "bin", exe);
    if (exists(inBin)) {
      return inBin;
    }
    const atRoot = pathOps.join(pkgDir, exe);
    if (exists(atRoot)) {
      return atRoot;
    }
  }

  if (platform === "darwin") {
    const systemApp = pathOps.join("/Applications/Nodetool.app/Contents/Resources/daemon", exe);
    if (exists(systemApp)) {
      return systemApp;
    }
    if (env.HOME) {
      const userApp = pathOps.join(env.HOME, "Applications/Nodetool.app/Contents/Resources/daemon", exe);
      if (exists(userApp)) {
        return userApp;
      }
    }
  }
  return null;
}

function trimTrailingIncompleteUtf8(buf: Buffer): Buffer {
  if (buf.length === 0) {
    return buf;
  }
  let idx = buf.length - 1;
  let continuations = 0;
  while (idx >= 0 && continuations < 3 && (buf[idx] & 0xc0) === 0x80) {
    idx -= 1;
    continuations += 1;
  }
  if (idx < 0) {
    return buf;
  }
  const lead = buf[idx];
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

function createLinePump(
  onLine: (line: string) => void,
  maxLineBytes?: number,
  onOverflow?: (bytesSeen: number) => void
): {
  push(chunk: Buffer): void;
  flush(): void;
} {
  if (maxLineBytes === undefined) {
    const decoder = new StringDecoder("utf8");
    let buffered = "";
    return {
      push(chunk: Buffer): void {
        const searchStart = buffered.length;
        buffered += decoder.write(chunk);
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

  const limit = Math.max(0, maxLineBytes);
  const lineChunks: Buffer[] = [];
  let lineBytes = 0;
  let totalLineBytes = 0;
  let truncated = false;
  let overflowNotified = false;

  const emitLine = (): void => {
    const wasTruncated = truncated;
    const chunks = lineChunks.splice(0);
    const keptBytes = lineBytes;
    lineBytes = 0;
    totalLineBytes = 0;
    truncated = false;
    overflowNotified = false;
    if (wasTruncated && onOverflow !== undefined) {
      return;
    }
    let combined =
      chunks.length === 0
        ? Buffer.alloc(0)
        : chunks.length === 1
          ? chunks[0]
          : Buffer.concat(chunks, keptBytes);
    if (!wasTruncated && combined.length > 0 && combined[combined.length - 1] === 0x0d) {
      combined = combined.subarray(0, combined.length - 1);
    } else if (wasTruncated) {
      combined = trimTrailingIncompleteUtf8(combined);
    }
    onLine(combined.toString("utf8"));
  };

  return {
    push(chunk: Buffer): void {
      let offset = 0;
      while (offset < chunk.length) {
        const nl = chunk.indexOf(0x0a, offset);
        const segEnd = nl === -1 ? chunk.length : nl;
        if (segEnd > offset) {
          const segLen = segEnd - offset;
          totalLineBytes += segLen;
          if (!truncated) {
            const remaining = limit - lineBytes;
            if (remaining > 0) {
              const take = Math.min(segLen, remaining);
              lineChunks.push(Buffer.from(chunk.subarray(offset, offset + take)));
              lineBytes += take;
            }
            if (segLen > remaining) {
              truncated = true;
              if (onOverflow !== undefined && !overflowNotified) {
                overflowNotified = true;
                lineChunks.length = 0;
                lineBytes = 0;
                onOverflow(totalLineBytes);
              }
            }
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

function terminateChild(
  child: ChildProcess,
  graceMs: number
): NodeJS.Timeout | undefined {
  if (child.exitCode !== null || child.signalCode !== null) {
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
  }, Math.max(0, graceMs));
  timer.unref();
  return timer;
}

const TRANSIENT_CLEANUP_ERROR_CODES = new Set([
  "EBUSY",
  "ENOTEMPTY",
  "EPERM",
  "EMFILE",
  "ENFILE"
]);

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

interface StagedRunInputs {
  readonly graphPath: string;
  readonly secretsPath: string | undefined;
  cleanup(): Promise<void>;
}

async function stageRunInputs(options: {
  readonly graph?: Readonly<Record<string, unknown>> | string;
  readonly graphPath?: string;
  readonly secrets?: Readonly<Record<string, string>>;
  readonly secretsPath?: string;
  readonly sensitiveValues?: readonly string[];
  readonly onCleanupError?: (error: Error) => void;
}): Promise<StagedRunInputs> {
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

  let tempDir: string | null = null;
  let cleanupInFlight: Promise<void> | null = null;
  let effectiveGraphPath = options.graphPath ?? "";
  let effectiveSecretsPath = options.secretsPath;

  const cleanup = async (): Promise<void> => {
    if (tempDir === null) {
      return;
    }
    if (cleanupInFlight !== null) {
      return cleanupInFlight;
    }
    const dir = tempDir;
    cleanupInFlight = (async (): Promise<void> => {
      const retryDelays = [25, 75];
      let lastError: unknown = null;
      for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
        try {
          await rm(dir, { recursive: true, force: true });
          tempDir = null;
          return;
        } catch (error) {
          lastError = error;
          const code = (error as NodeJS.ErrnoException | null)?.code;
          const isTransient = code !== undefined && TRANSIENT_CLEANUP_ERROR_CODES.has(code);
          if (!isTransient || attempt === retryDelays.length) {
            break;
          }
          await delayMs(retryDelays[attempt]);
        }
      }
      if (lastError !== null) {
        const sanitized = redactSensitiveText(
          formatUnknownError(lastError),
          options.sensitiveValues ?? []
        );
        const reported = new Error(
          `Failed to clean up staged graph-runner directory ${dir}: ${sanitized}`,
          { cause: lastError }
        );
        options.onCleanupError?.(reported);
      }
    })().finally(() => {
      cleanupInFlight = null;
    });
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
        effectiveSecretsPath = join(tempDir, "secrets.json");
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
    await cleanup();
    throw error;
  }

  return {
    graphPath: effectiveGraphPath,
    secretsPath: effectiveSecretsPath,
    cleanup
  };
}

function buildRunnerChildEnv(
  options: GraphRunnerLocatorOptions &
    Pick<
      GraphRunnerCliOptions,
      "dataDir" | "noDaemon" | "modelsDb" | "sidecarToken" | "pythonWorkerToken"
    >,
  binary: string,
  guestBundle: string,
  baseEnv: NodeJS.ProcessEnv,
  locatorEnv: NodeJS.ProcessEnv,
  locatorOptions: NativeRuntimeBinaryOptions
): NodeJS.ProcessEnv {
  const hasCustomBinary = Boolean(options.binary?.trim());
  const hasCustomGuestBundle = Boolean(options.guestBundle?.trim());
  const defaultRunner = hasCustomBinary
    ? graphRunnerBinary(undefined, locatorOptions)
    : binary;
  const defaultGuestBundle =
    hasCustomBinary || hasCustomGuestBundle
      ? graphRunnerGuestBundle(
          undefined,
          defaultRunner !== null
            ? { ...locatorOptions, runnerPath: defaultRunner }
            : locatorOptions
        )
      : guestBundle;

  const childEnv: NodeJS.ProcessEnv = { ...baseEnv };
  const explicitGuestBundle = locatorEnv.NODETOOL_GUEST_BUNDLE?.trim();
  if (explicitGuestBundle) {
    childEnv.NODETOOL_GUEST_BUNDLE = explicitGuestBundle;
  } else if (defaultGuestBundle !== null) {
    childEnv.NODETOOL_GUEST_BUNDLE = defaultGuestBundle;
  } else if (options.locatorOptions?.env !== undefined) {
    delete childEnv.NODETOOL_GUEST_BUNDLE;
  }
  if (options.sidecarToken) {
    childEnv.NODETOOL_SIDECAR_TOKEN = options.sidecarToken;
  }
  const pythonWorkerToken = validateOptionalNonEmptyString(
    options.pythonWorkerToken,
    "pythonWorkerToken"
  );
  if (pythonWorkerToken !== undefined) {
    childEnv.NODETOOL_PYTHON_WORKER_TOKEN = pythonWorkerToken;
  }
  const useDaemon =
    Boolean(options.dataDir) ||
    (!options.noDaemon && !options.modelsDb && locatorEnv.NODETOOL_DAEMON !== "0");
  if (useDaemon) {
    const colocatedDaemon = hasColocatedDaemonForRunner(binary, locatorOptions);
    const explicitDaemonPath = locatorEnv.NODETOOL_DAEMON_PATH?.trim();
    if (explicitDaemonPath) {
      childEnv.NODETOOL_DAEMON_PATH = explicitDaemonPath;
    } else {
      if (options.locatorOptions?.env !== undefined) {
        delete childEnv.NODETOOL_DAEMON_PATH;
      }
      if (!colocatedDaemon) {
        const discoveredDaemon = discoverDaemonBinaryForGraphRunner(
          binary,
          locatorEnv,
          locatorOptions
        );
        if (discoveredDaemon !== null) {
          childEnv.NODETOOL_DAEMON_PATH = discoveredDaemon;
        }
      }
    }
    const explicitRunnerPath = locatorEnv.NODETOOL_GRAPH_RUNNER_PATH?.trim();
    if (explicitRunnerPath) {
      childEnv.NODETOOL_GRAPH_RUNNER_PATH = explicitRunnerPath;
    } else if (
      !colocatedDaemon &&
      defaultRunner !== null &&
      !hasColocatedDaemonForRunner(defaultRunner, locatorOptions)
    ) {
      childEnv.NODETOOL_GRAPH_RUNNER_PATH = defaultRunner;
    } else if (options.locatorOptions?.env !== undefined) {
      delete childEnv.NODETOOL_GRAPH_RUNNER_PATH;
    }
  }
  return childEnv;
}

/**
 * Start a `nodetool-graph-runner run` subprocess with live NDJSON streaming
 * and cooperative cancellation.
 */
export async function startGraphRun(
  options: GraphRunnerRunOptions
): Promise<GraphRunnerProcess> {
  if (options.signal?.aborted) {
    throw new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
  }
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
  if (!Number.isInteger(maxStderrBytes) || maxStderrBytes < 0) {
    throw new GraphRunnerError(
      "invalid_options",
      "maxStderrBytes must be a non-negative integer"
    );
  }
  const maxStdoutLineBytes =
    options.maxStdoutLineBytes ?? DEFAULT_MAX_STDOUT_LINE_BYTES;
  if (!Number.isInteger(maxStdoutLineBytes) || maxStdoutLineBytes <= 0) {
    throw new GraphRunnerError(
      "invalid_options",
      "maxStdoutLineBytes must be a positive integer"
    );
  }
  const retainMessages = options.retainMessages !== false;
  const strictProtocol = options.strictProtocol === true;
  const { baseEnv, locatorEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const { binary, guestBundle } = requireResolvedRuntime({
    binary: options.binary,
    guestBundle: options.guestBundle,
    locatorOptions
  });

  const preliminarySensitiveValues = collectSensitiveValues(options, baseEnv);
  const staged = await stageRunInputs({
    graph: options.graph,
    graphPath: options.graphPath,
    secrets: options.secrets,
    secretsPath: options.secretsPath,
    sensitiveValues: preliminarySensitiveValues,
    onCleanupError: options.onCleanupError
  });

  let cleanupOwnedByProcess = false;
  try {
    const args = buildGraphRunnerRunArgs({
      ...options,
      graphPath: staged.graphPath,
      guestBundle,
      secretsPath: staged.secretsPath
    });

    if (options.signal?.aborted) {
      throw new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
    }

    const childEnv = buildRunnerChildEnv(
      options,
      binary,
      guestBundle,
      baseEnv,
      locatorEnv,
      locatorOptions
    );
    const sensitiveValues = collectSensitiveValues(options, childEnv);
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
      throw new GraphRunnerError(
        missing ? "binary_not_found" : "spawn_failed",
        `Failed to spawn ${binary}: ${redactSensitiveText(errno.message, sensitiveValues)}`,
        { cause: error }
      );
    }

    const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const summaryAccumulator = createMessageSummaryAccumulator(retainMessages);
    const stderrBuffer = createStderrTailBuffer(maxStderrBytes);
    let spawned = false;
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
      if (stdin.writableLength + queuedControlBytes + payloadBytes > MAX_CONTROL_STDIN_BUFFER_BYTES) {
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
      if (killTimer !== undefined) {
        return;
      }
      if (preferCooperativeCancel && controlStdin && cancelGraceTimer === undefined && sendCancel()) {
        const cooperativeMs = Math.min(Math.max(0, graceMs), DEFAULT_CONTROL_CANCEL_GRACE_MS);
        if (cooperativeMs > 0) {
          cancelGraceTimer = setTimeout(() => {
            cancelGraceTimer = undefined;
            if (!settled && killTimer === undefined) {
              killTimer = terminateChild(child, graceMs);
            }
          }, cooperativeMs);
          cancelGraceTimer.unref();
          return;
        }
      }
      killTimer = terminateChild(child, graceMs);
    };

    let startupSettled = false;
    let resolveStartup: (() => void) | undefined;
    let rejectStartup: ((error: GraphRunnerError) => void) | undefined;
    const startupPromise = new Promise<void>((resolve, reject) => {
      resolveStartup = resolve;
      rejectStartup = reject;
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
      const finish = (outcome: GraphRunnerRunResult | GraphRunnerError): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearControlQueue();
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
        if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
          try {
            child.stdin.end();
          } catch {
            // Best-effort pipe close during child teardown.
          }
        }
        options.signal?.removeEventListener("abort", onAbort);
        void staged.cleanup().finally(() => {
          if (outcome instanceof GraphRunnerError) {
            if (!startupSettled) {
              settleStartupError(outcome);
            }
            rejectPromise(outcome);
          } else {
            if (!startupSettled) {
              settleStartupSuccess();
            }
            resolvePromise(outcome);
          }
        });
      };

      const recordTransportFailure = (source: string, error: Error): void => {
        if (transportError === null) {
          const message = redactSensitiveText(formatUnknownError(error), sensitiveValues);
          transportError = new Error(`${source} error: ${message}`, { cause: error });
        }
        stopChild(killGraceMs, false);
      };

      const onAbort = (): void => {
        if (settled) {
          return;
        }
        abortedBySignal = true;
        stopChild(killGraceMs, true);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (settled) {
            return;
          }
          timedOut = true;
          stopChild(killGraceMs, false);
        }, options.timeoutMs);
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
        maxStdoutLineBytes,
        (bytesSeen) => {
          if (protocolViolation === null) {
            protocolViolation = `nodetool-graph-runner stdout line exceeded maxStdoutLineBytes (${bytesSeen} > ${maxStdoutLineBytes})`;
            stopChild(killGraceMs, false);
          }
        }
      );

      const maxStderrLineBytes = maxStderrBytes > 0 ? maxStderrBytes : DEFAULT_MAX_STDERR_BYTES;
      const stderrPump = options.onStderrLine
        ? createLinePump((line) => {
            if (options.onStderrLine && !hasCallbackError) {
              try {
                options.onStderrLine(line);
              } catch (err) {
                hasCallbackError = true;
                callbackError = err;
                stopChild(killGraceMs, false);
              }
            }
          }, maxStderrLineBytes)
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

      child.once("spawn", () => {
        spawned = true;
        settleStartupSuccess();
      });

      if (child.stdout) {
        child.stdout.on("data", (chunk: Buffer) => {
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

      child.once("close", (exitCode, signal) => {
        stdoutPump.flush();
        stderrRedactor.flush();
        if (!hasCallbackError) {
          stderrPump?.flush();
        }
        const stderr = redactSensitiveText(stderrBuffer.toString(), sensitiveValues);

        if (hasCallbackError) {
          const message = redactSensitiveText(formatUnknownError(callbackError), sensitiveValues);
          finish(
            new GraphRunnerError("protocol_error", `Stream callback failed: ${message}`, {
              exitCode,
              signal,
              stderr,
              cause: callbackError
            })
          );
          return;
        }
        if (timedOut) {
          finish(
            new GraphRunnerError(
              "timeout",
              `nodetool-graph-runner timed out after ${options.timeoutMs} ms`,
              { exitCode, signal, stderr }
            )
          );
          return;
        }
        if (abortedBySignal) {
          finish(
            new GraphRunnerError("cancelled", "Graph runner execution was cancelled", {
              exitCode,
              signal,
              stderr
            })
          );
          return;
        }
        if (transportError !== null) {
          finish(
            new GraphRunnerError("protocol_error", transportError.message, {
              exitCode,
              signal,
              stderr,
              cause: transportError
            })
          );
          return;
        }
        if (protocolViolation !== null) {
          finish(
            new GraphRunnerError("protocol_error", protocolViolation, {
              exitCode,
              signal,
              stderr
            })
          );
          return;
        }
        if (exitCode === 2 && !cancelledByCaller) {
          const detail = stderr.trim();
          finish(
            new GraphRunnerError(
              "usage_error",
              detail
                ? `nodetool-graph-runner usage error: ${detail}`
                : "nodetool-graph-runner exited with usage error (status 2)",
              { exitCode, signal, stderr }
            )
          );
          return;
        }

        const summary = summaryAccumulator.finish(
          stderr,
          exitCode,
          signal,
          cancelledByCaller,
          { malformedJsonError, strictProtocol }
        );
        if (
          strictProtocol &&
          !cancelledByCaller &&
          summary.status === "failed" &&
          summary.error ===
            "nodetool-graph-runner exited without emitting a terminal job_update"
        ) {
          finish(
            new GraphRunnerError("protocol_error", summary.error, {
              exitCode,
              signal,
              stderr
            })
          );
          return;
        }
        const runResult: GraphRunnerRunResult = {
          status: summary.status,
          exitCode,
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
        finish(runResult);
      });
    });

    // Ownership of `staged.cleanup()` transfers to `result`/`finish` now.
    cleanupOwnedByProcess = true;

    try {
      await startupPromise;
    } catch (startupError) {
      // Suppress unhandled rejection on the discarded `result` promise.
      void result.catch(() => {});
      throw startupError;
    }

    const cancel = async (graceMs: number = killGraceMs): Promise<void> => {
      if (!settled && child.exitCode === null && child.signalCode === null) {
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
  } finally {
    if (!cleanupOwnedByProcess) {
      await staged.cleanup();
    }
  }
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
  const { baseEnv, locatorEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const { binary, guestBundle } = requireResolvedRuntime({
    binary: options.binary,
    guestBundle: options.guestBundle,
    locatorOptions
  });

  const preliminarySensitiveValues = collectSensitiveValues(options, baseEnv);
  const staged = await stageRunInputs({
    graph: options.graph,
    graphPath: options.graphPath,
    secrets: options.secrets,
    secretsPath: options.secretsPath,
    sensitiveValues: preliminarySensitiveValues,
    onCleanupError: options.onCleanupError
  });
  try {
    const runArgs = buildGraphRunnerRunArgs({
      ...options,
      graphPath: staged.graphPath,
      guestBundle,
      secretsPath: staged.secretsPath,
      jobSummary: false,
      controlStdin: false,
      exitOnStdinClose: false
    });
    const args = ["run", "--check-only", ...runArgs.slice(1)];
    const childEnv = buildRunnerChildEnv(
      options,
      binary,
      guestBundle,
      baseEnv,
      locatorEnv,
      locatorOptions
    );
    const sensitiveValues = collectSensitiveValues(options, childEnv);
    const res = await runSimpleCommand(binary, args, {
      cwd: options.cwd,
      env: childEnv,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      killGraceMs: options.killGraceMs,
      maxStdoutBytes: options.maxStdoutBytes ?? DEFAULT_MAX_SIMPLE_STDOUT_BYTES,
      maxStderrBytes: DEFAULT_MAX_STDERR_BYTES,
      sensitiveValues,
      onStderrLine: options.onStderrLine
    }).catch((error: unknown) => {
      if (error instanceof GraphRunnerError) {
        throw new GraphRunnerError(
          error.code,
          redactSensitiveText(error.message, sensitiveValues),
          {
            exitCode: error.exitCode,
            signal: error.signal,
            stderr:
              error.stderr !== undefined
                ? redactSensitiveText(error.stderr, sensitiveValues)
                : undefined,
            cause: error.cause
          }
        );
      }
      throw error;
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
    await staged.cleanup();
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

function runSimpleCommand(
  binary: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly killGraceMs?: number;
    readonly maxStdoutBytes?: number;
    readonly maxStderrBytes?: number;
    readonly sensitiveValues?: readonly string[];
    readonly onStderrLine?: (line: string) => void;
  }
): Promise<SimpleCommandResult> {
  if (options.signal?.aborted) {
    return Promise.reject(
      new GraphRunnerError("cancelled", "Graph runner command was cancelled")
    );
  }
  const sensitiveValues = options.sensitiveValues ?? [];
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_SIMPLE_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

  return new Promise<SimpleCommandResult>((resolvePromise, rejectPromise) => {
    let child: ChildProcess;
    try {
      child = spawn(binary, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
    } catch (error) {
      const errno = error as NodeJS.ErrnoException;
      const missing = errno.code === "ENOENT" || errno.code === "EACCES";
      rejectPromise(
        new GraphRunnerError(
          missing ? "binary_not_found" : "spawn_failed",
          `Failed to spawn ${binary}: ${redactSensitiveText(errno.message, sensitiveValues)}`,
          { cause: error }
        )
      );
      return;
    }

    const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stdoutOverflowError: string | null = null;
    const stderrBuffer = createStderrTailBuffer(maxStderrBytes);
    let spawned = false;
    let settled = false;
    let aborted = false;
    let timedOut = false;
    let hasCallbackError = false;
    let callbackError: unknown = undefined;
    let transportError: Error | null = null;
    let killTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;

    const stopChild = (): void => {
      if (killTimer === undefined) {
        killTimer = terminateChild(child, killGraceMs);
      }
    };

    const finish = (outcome: SimpleCommandResult | GraphRunnerError): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      if (outcome instanceof GraphRunnerError) {
        rejectPromise(outcome);
      } else {
        resolvePromise(outcome);
      }
    };

    const recordTransportFailure = (source: string, error: Error): void => {
      if (transportError === null) {
        const message = redactSensitiveText(formatUnknownError(error), sensitiveValues);
        transportError = new Error(`${source} error: ${message}`, { cause: error });
      }
      stopChild();
    };

    const onAbort = (): void => {
      aborted = true;
      stopChild();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        stopChild();
      }, options.timeoutMs);
      timeoutTimer.unref();
    }

    const stderrPump = options.onStderrLine
      ? createLinePump((line) => {
          if (options.onStderrLine && !hasCallbackError) {
            try {
              options.onStderrLine(line);
            } catch (err) {
              hasCallbackError = true;
              callbackError = err;
              stopChild();
            }
          }
        }, maxStderrBytes > 0 ? maxStderrBytes : DEFAULT_MAX_STDERR_BYTES)
      : null;

    const stderrRedactor = createStreamingSecretRedactor(sensitiveValues, (redactedText) => {
      const buf = Buffer.from(redactedText, "utf8");
      stderrBuffer.push(buf);
      if (stderrPump !== null && !hasCallbackError) {
        stderrPump.push(buf);
      }
    });

    child.once("spawn", () => {
      spawned = true;
    });

    if (child.stdout) {
      child.stdout.on("data", (chunk: Buffer) => {
        if (stdoutOverflowError !== null) {
          return;
        }
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxStdoutBytes) {
          stdoutOverflowError = `nodetool-graph-runner command stdout exceeded limit (${stdoutBytes} > ${maxStdoutBytes} bytes)`;
          stdoutChunks.length = 0;
          stopChild();
          return;
        }
        stdoutChunks.push(Buffer.from(chunk));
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

    child.once("close", (exitCode, signal) => {
      stderrRedactor.flush();
      if (!hasCallbackError) {
        stderrPump?.flush();
      }
      const stderr = redactSensitiveText(stderrBuffer.toString(), sensitiveValues);
      if (hasCallbackError) {
        const message = redactSensitiveText(formatUnknownError(callbackError), sensitiveValues);
        finish(
          new GraphRunnerError("protocol_error", `Stream callback failed: ${message}`, {
            exitCode,
            signal,
            stderr,
            cause: callbackError
          })
        );
        return;
      }
      if (timedOut) {
        finish(
          new GraphRunnerError(
            "timeout",
            `nodetool-graph-runner timed out after ${options.timeoutMs} ms`,
            { exitCode, signal, stderr }
          )
        );
        return;
      }
      if (aborted) {
        finish(
          new GraphRunnerError("cancelled", "Graph runner command was cancelled", {
            exitCode,
            signal,
            stderr
          })
        );
        return;
      }
      if (transportError !== null) {
        finish(
          new GraphRunnerError("protocol_error", transportError.message, {
            exitCode,
            signal,
            stderr,
            cause: transportError
          })
        );
        return;
      }
      if (stdoutOverflowError !== null) {
        finish(
          new GraphRunnerError("protocol_error", stdoutOverflowError, {
            exitCode,
            signal,
            stderr
          })
        );
        return;
      }
      const stdout =
        stdoutChunks.length === 0
          ? ""
          : Buffer.concat(stdoutChunks, stdoutBytes).toString("utf8");
      finish({ stdout, stderr, exitCode, signal });
    });
  });
}

/** Compile a QuickJS `guest.js` bundle into `guest.bin` bytecode via `nodetool-graph-runner compile`. */
export async function compileGuestBundle(
  options: CompileGuestBundleOptions
): Promise<CompileGuestBundleResult> {
  if (!options.outPath.trim()) {
    throw new GraphRunnerError("invalid_options", "outPath must be a non-empty path");
  }
  const { baseEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const { binary, guestBundle } = requireResolvedRuntime(
    { binary: options.binary, guestBundle: options.guestBundle, locatorOptions },
    options.bundlePath
  );
  const res = await runSimpleCommand(
    binary,
    ["compile", "--bundle", guestBundle, "--out", options.outPath],
    {
      ...options,
      env: { ...baseEnv, NODETOOL_GUEST_BUNDLE: guestBundle }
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
  const { baseEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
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
    env: { ...baseEnv, NODETOOL_GUEST_BUNDLE: guestBundle }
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
