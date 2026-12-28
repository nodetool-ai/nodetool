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
  /** Bearer token for the Python worker passed via `--python-worker-token` (never logged or leaked in errors). */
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
  readonly onMessage?: (message: GraphRunnerMessage) => void;
  /** Callback invoked for each diagnostic line on stderr. */
  readonly onStderrLine?: (line: string) => void;
  /** Maximum stderr bytes retained in `result.stderr` (default 64 KiB, keeping the tail). */
  readonly maxStderrBytes?: number;
  /** Retain parsed stdout messages in `result.messages` (default `true`). */
  readonly retainMessages?: boolean;
}

export interface GraphRunnerRunResult {
  readonly status: GraphRunnerJobStatus;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly outputs: Record<string, unknown[]>;
  readonly error: string | null;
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
const MAX_CONTROL_STDIN_BUFFER_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
const TERMINAL_JOB_STATUSES = new Set<GraphRunnerJobStatus>([
  "completed",
  "failed",
  "cancelled"
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTerminalJobStatus(value: unknown): value is GraphRunnerJobStatus {
  return typeof value === "string" && TERMINAL_JOB_STATUSES.has(value as GraphRunnerJobStatus);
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

function collectSensitiveValues(options: {
  readonly pythonWorkerToken?: string;
  readonly sidecarToken?: string;
  readonly secrets?: Readonly<Record<string, string>>;
}): string[] {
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
  return [...unique].sort((a, b) => b.length - a.length);
}

function redactSecrets(text: string, secrets: readonly string[]): string {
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

function redactTokenInArgs(args: readonly string[], secrets: readonly string[]): string[] {
  if (secrets.length === 0) {
    return [...args];
  }
  const redacted: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--python-worker-token" && i + 1 < args.length) {
      redacted.push(arg, "[REDACTED]");
      i += 1;
      continue;
    }
    redacted.push(redactSecrets(arg, secrets));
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
  const pythonWorkerToken = validateOptionalNonEmptyString(
    options.pythonWorkerToken,
    "pythonWorkerToken"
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
    args.push("--params", JSON.stringify(options.params));
  }
  if (options.triggerEvent !== undefined) {
    args.push("--trigger-event", JSON.stringify(options.triggerEvent));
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
  if (pythonWorkerToken !== undefined) {
    args.push("--python-worker-token", pythonWorkerToken);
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

/** Parse one stdout line from `nodetool-graph-runner run`, or null for non-message lines. */
export function parseGraphRunnerLine(line: string): GraphRunnerMessage | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed) && typeof parsed["type"] === "string" && parsed["type"].length > 0) {
      return parsed as GraphRunnerMessage;
    }
    return null;
  } catch {
    // Non-JSON diagnostic text on stdout is ignored so structured messages still parse.
    return null;
  }
}

export interface ParsedGraphRunnerOutput {
  readonly status: GraphRunnerJobStatus;
  readonly outputs: Record<string, unknown[]>;
  readonly error: string | null;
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

function createMessageSummaryAccumulator(retainMessages: boolean): {
  push(msg: GraphRunnerMessage): void;
  finish(
    stderr: string,
    exitCode: number | null,
    signal: NodeJS.Signals | null,
    cancelled: boolean
  ): ParsedGraphRunnerOutput;
} {
  const messages: GraphRunnerMessage[] = [];
  let terminalStatus: GraphRunnerJobStatus | null = null;
  let terminalError: string | null = null;
  let fallbackError: string | null = null;
  let outputs: Record<string, unknown[]> = {};

  return {
    push(msg: GraphRunnerMessage): void {
      if (retainMessages) {
        messages.push(msg);
      }
      if (msg.type === "job_update") {
        if (isTerminalJobStatus(msg["status"])) {
          terminalStatus = msg["status"];
          if (typeof msg["error"] === "string" && msg["error"].length > 0) {
            terminalError = msg["error"];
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
      cancelled: boolean
    ): ParsedGraphRunnerOutput {
      let status: GraphRunnerJobStatus;
      if (cancelled) {
        status = "cancelled";
      } else if (terminalStatus !== null) {
        status = terminalStatus;
      } else if (exitCode === 0 && signal === null) {
        status = "completed";
      } else {
        status = "failed";
      }

      let error: string | null = terminalError ?? fallbackError;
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

      return { status, outputs, error, messages };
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
  const messages: GraphRunnerMessage[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const parsed = parseGraphRunnerLine(rawLine);
    if (parsed !== null) {
      messages.push(parsed);
    }
  }
  return summarizeGraphRunnerMessages(messages, stderr, exitCode, signal, cancelled);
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
  maxLineBytes?: number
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
  let truncated = false;

  const emitLine = (): void => {
    let combined =
      lineChunks.length === 0
        ? Buffer.alloc(0)
        : lineChunks.length === 1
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
    push(chunk: Buffer): void {
      let offset = 0;
      while (offset < chunk.length) {
        const nl = chunk.indexOf(0x0a, offset);
        const segEnd = nl === -1 ? chunk.length : nl;
        if (!truncated && segEnd > offset) {
          const segLen = segEnd - offset;
          const remaining = limit - lineBytes;
          if (remaining > 0) {
            const take = Math.min(segLen, remaining);
            lineChunks.push(Buffer.from(chunk.subarray(offset, offset + take)));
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
  let effectiveGraphPath = options.graphPath ?? "";
  let effectiveSecretsPath = options.secretsPath;

  const cleanup = async (): Promise<void> => {
    if (tempDir === null) {
      return;
    }
    const dir = tempDir;
    tempDir = null;
    await rm(dir, { recursive: true, force: true }).catch(() => {
      // Best-effort temporary directory cleanup on exit/failure.
    });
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
            : JSON.stringify(options.graph);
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
    Pick<GraphRunnerCliOptions, "dataDir" | "noDaemon" | "modelsDb" | "sidecarToken">,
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
  const retainMessages = options.retainMessages !== false;
  const { baseEnv, locatorEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const { binary, guestBundle } = requireResolvedRuntime({
    binary: options.binary,
    guestBundle: options.guestBundle,
    locatorOptions
  });

  const staged = await stageRunInputs(options);
  let args: string[];
  try {
    args = buildGraphRunnerRunArgs({
      ...options,
      graphPath: staged.graphPath,
      guestBundle,
      secretsPath: staged.secretsPath
    });
  } catch (error) {
    await staged.cleanup();
    throw error;
  }

  if (options.signal?.aborted) {
    await staged.cleanup();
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
  const sensitiveValues = collectSensitiveValues(options);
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
    await staged.cleanup();
    const errno = error as NodeJS.ErrnoException;
    const missing = errno.code === "ENOENT" || errno.code === "EACCES";
    throw new GraphRunnerError(
      missing ? "binary_not_found" : "spawn_failed",
      `Failed to spawn ${binary}: ${redactSecrets(errno.message, sensitiveValues)}`,
      { cause: error }
    );
  }

  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const summaryAccumulator = createMessageSummaryAccumulator(retainMessages);
  const stderrBuffer = createStderrTailBuffer(maxStderrBytes);
  let settled = false;
  let stdinBroken = false;
  let abortedBySignal = false;
  let cancelledByCaller = false;
  let timedOut = false;
  let hasCallbackError = false;
  let callbackError: unknown = undefined;
  let cancelGraceTimer: NodeJS.Timeout | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  let timeoutTimer: NodeJS.Timeout | undefined;

  if (child.stdin) {
    child.stdin.on("error", () => {
      stdinBroken = true;
    });
    child.stdin.on("close", () => {
      stdinBroken = true;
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
    if (stdin.writableNeedDrain && stdin.writableLength >= MAX_CONTROL_STDIN_BUFFER_BYTES) {
      return false;
    }
    try {
      stdin.write(line, "utf8", (err) => {
        if (err) {
          stdinBroken = true;
        }
      });
      return true;
    } catch {
      stdinBroken = true;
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
      payload = `${JSON.stringify({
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

  const stopChild = (graceMs: number, preferCooperativeCancel: boolean = false): void => {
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

  const result = new Promise<GraphRunnerRunResult>((resolvePromise, rejectPromise) => {
    const finish = (outcome: GraphRunnerRunResult | GraphRunnerError): void => {
      if (settled) {
        return;
      }
      settled = true;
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
          rejectPromise(outcome);
        } else {
          resolvePromise(outcome);
        }
      });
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

    const stdoutPump = createLinePump((line) => {
      const parsed = parseGraphRunnerLine(line);
      if (parsed === null) {
        return;
      }
      summaryAccumulator.push(parsed);
      if (options.onMessage && !hasCallbackError) {
        try {
          options.onMessage(parsed);
        } catch (err) {
          hasCallbackError = true;
          callbackError = err;
          stopChild(killGraceMs, false);
        }
      }
    });

    const maxStderrLineBytes = maxStderrBytes > 0 ? maxStderrBytes : DEFAULT_MAX_STDERR_BYTES;
    const stderrPump = options.onStderrLine
      ? createLinePump((line) => {
          if (options.onStderrLine && !hasCallbackError) {
            try {
              options.onStderrLine(redactSecrets(line, sensitiveValues));
            } catch (err) {
              hasCallbackError = true;
              callbackError = err;
              stopChild(killGraceMs, false);
            }
          }
        }, maxStderrLineBytes)
      : null;

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutPump.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuffer.push(chunk);
      if (stderrPump !== null && !hasCallbackError) {
        stderrPump.push(chunk);
      }
    });

    child.once("error", (error: NodeJS.ErrnoException) => {
      const missing = error.code === "ENOENT" || error.code === "EACCES";
      finish(
        new GraphRunnerError(
          missing ? "binary_not_found" : "spawn_failed",
          `Failed to start ${binary}: ${redactSecrets(error.message, sensitiveValues)}`,
          { cause: error }
        )
      );
    });

    child.once("close", (exitCode, signal) => {
      stdoutPump.flush();
      if (!hasCallbackError) {
        stderrPump?.flush();
      }
      const stderr = redactSecrets(stderrBuffer.toString(), sensitiveValues);

      if (hasCallbackError) {
        const message = redactSecrets(formatUnknownError(callbackError), sensitiveValues);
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
        cancelledByCaller
      );
      finish({
        status: summary.status,
        exitCode,
        signal,
        outputs: summary.outputs,
        error: summary.error !== null ? redactSecrets(summary.error, sensitiveValues) : null,
        messages: summary.messages,
        stderr,
        binary,
        guestBundle
      });
    });
  });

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
  const { baseEnv, locatorEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const { binary, guestBundle } = requireResolvedRuntime({
    binary: options.binary,
    guestBundle: options.guestBundle,
    locatorOptions
  });

  const staged = await stageRunInputs(options);
  const sensitiveValues = collectSensitiveValues(options);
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
    const res = await runSimpleCommand(binary, args, {
      cwd: options.cwd,
      env: childEnv,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      killGraceMs: options.killGraceMs,
      onStderrLine: options.onStderrLine
        ? (line) => options.onStderrLine?.(redactSecrets(line, sensitiveValues))
        : undefined
    }).catch((error: unknown) => {
      if (error instanceof GraphRunnerError) {
        throw new GraphRunnerError(
          error.code,
          redactSecrets(error.message, sensitiveValues),
          {
            exitCode: error.exitCode,
            signal: error.signal,
            stderr: error.stderr !== undefined ? redactSecrets(error.stderr, sensitiveValues) : undefined,
            cause: error.cause
          }
        );
      }
      throw error;
    });

    const stderr = redactSecrets(res.stderr, sensitiveValues);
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
      reason: redactSecrets(rawReason, sensitiveValues)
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
    readonly onStderrLine?: (line: string) => void;
  }
): Promise<SimpleCommandResult> {
  if (options.signal?.aborted) {
    return Promise.reject(
      new GraphRunnerError("cancelled", "Graph runner command was cancelled")
    );
  }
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
          `Failed to spawn ${binary}: ${errno.message}`,
          { cause: error }
        )
      );
      return;
    }

    const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let settled = false;
    let aborted = false;
    let timedOut = false;
    let hasCallbackError = false;
    let callbackError: unknown = undefined;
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
        }, DEFAULT_MAX_STDERR_BYTES)
      : null;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutChunks.push(stdoutDecoder.write(chunk));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrChunks.push(stderrDecoder.write(chunk));
      if (stderrPump !== null && !hasCallbackError) {
        stderrPump.push(chunk);
      }
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      const missing = error.code === "ENOENT" || error.code === "EACCES";
      finish(
        new GraphRunnerError(
          missing ? "binary_not_found" : "spawn_failed",
          `Failed to start ${binary}: ${error.message}`,
          { cause: error }
        )
      );
    });
    child.once("close", (exitCode, signal) => {
      if (!hasCallbackError) {
        stderrPump?.flush();
      }
      const stdoutTail = stdoutDecoder.end();
      if (stdoutTail.length > 0) {
        stdoutChunks.push(stdoutTail);
      }
      const stderrTail = stderrDecoder.end();
      if (stderrTail.length > 0) {
        stderrChunks.push(stderrTail);
      }
      const stderr = stderrChunks.join("");
      if (hasCallbackError) {
        const message = formatUnknownError(callbackError);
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
      finish({ stdout: stdoutChunks.join(""), stderr, exitCode, signal });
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
