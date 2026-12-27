import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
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
import {
  resolveSidecarNode,
  type ResolvedSidecarNode,
  type ResolveSidecarNodeOptions
} from "@nodetool-ai/native-services/locator";
import type { CleanupFailureTarget } from "@nodetool-ai/native-services/process";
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
  /** Directory granted for node SQLite files via `--sqlite-dir`. */
  readonly sqliteDir?: string;
  /** Model database filename inside `sqliteDir` via `--models-db` (requires `sqliteDir`). */
  readonly modelsDb?: string;
  /** Provider sidecar URL passed via `--sidecar-url`. */
  readonly sidecarUrl?: string;
  /** Provider sidecar bearer token passed via `NODETOOL_SIDECAR_TOKEN` env (never argv). */
  readonly sidecarToken?: string;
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
  /** Maximum time to wait for stdio pipes to close after child exit (default 2000 ms). */
  readonly pipeCloseGraceMs?: number;
  /** Callback invoked for each parsed `ProcessingMessage` line on stdout. */
  readonly onMessage?: (message: GraphRunnerMessage) => void;
  /** Callback invoked for each diagnostic line on stderr. */
  readonly onStderrLine?: (line: string) => void;
  /** Maximum stderr bytes retained in `result.stderr` (default 64 KiB, keeping the tail). */
  readonly maxStderrBytes?: number;
  /**
   * Maximum byte length of a single stdout NDJSON record (default 16 MiB).
   * Exceeding this limit records a `protocol_error`, terminates the child,
   * and discards remaining bytes while draining stdout.
   */
  readonly maxLineBytes?: number;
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
  /** Terminate the running child process gracefully (`SIGTERM`, then `SIGKILL`). */
  cancel(graceMs?: number): Promise<void>;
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

const DEFAULT_KILL_GRACE_MS = 3_000;
const DEFAULT_PIPE_CLOSE_GRACE_MS = 2_000;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
const DEFAULT_MAX_STDOUT_LINE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_SIMPLE_STDOUT_BYTES = 256 * 1024;
const MAX_TIMEOUT_MS = 2_147_483_647;
const DEFAULT_CLEANUP_MAX_ATTEMPTS = 5;
const DEFAULT_CLEANUP_BASE_DELAY_MS = 25;
const RETRYABLE_CLEANUP_ERROR_CODES = new Set<string>(["EPERM", "EBUSY", "EACCES"]);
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
  if (options.gpu === false) {
    args.push("--no-gpu");
  }
  if (options.gpuReadbackIntermediate) {
    args.push("--gpu-readback-intermediate");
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
  readonly locatorOptions: ResolveNativeRuntimeServiceOptions;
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
  const locatorOptions: ResolveNativeRuntimeServiceOptions = {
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

function createUtf8TailBuffer(maxBytes: number): {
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

function normalizeTimeoutMs(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return undefined;
  }
  return Math.min(timeoutMs, MAX_TIMEOUT_MS);
}

function normalizePipeCloseGraceMs(pipeCloseGraceMs: number | undefined): number {
  if (pipeCloseGraceMs === undefined) {
    return DEFAULT_PIPE_CLOSE_GRACE_MS;
  }
  if (!Number.isFinite(pipeCloseGraceMs) || pipeCloseGraceMs < 0) {
    throw new GraphRunnerError(
      "invalid_options",
      "pipeCloseGraceMs must be a finite non-negative number"
    );
  }
  return Math.min(pipeCloseGraceMs, MAX_TIMEOUT_MS);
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

function defaultCleanupSleep(ms: number): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    // Keep retry timers referenced until cleanup finishes or retries exhaust so
    // short-lived CLI processes do not exit while staged files remain on disk.
    setTimeout(resolvePromise, ms);
  });
}

interface RemoveWithRetryOutcome {
  readonly ok: boolean;
  readonly code: string | undefined;
  readonly attempts: number;
}

interface CleanupTempDirOutcome {
  readonly ok: boolean;
  readonly code: string | undefined;
  readonly attempts: number;
  readonly priorityFilesRemaining: number;
}

interface ValidatedPriorityFile {
  readonly targetPath: string;
  readonly parentSegments: readonly string[];
}

function parseRelativePrioritySegments(entry: string): readonly string[] {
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
  return segments;
}

function resolveContainedPriorityFile(dir: string, entry: string): ValidatedPriorityFile {
  const segments = parseRelativePrioritySegments(entry);
  const resolvedDir = resolve(dir);
  const resolvedTarget = resolve(resolvedDir, ...segments);
  const rel = relative(resolvedDir, resolvedTarget);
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
  return {
    targetPath: join(dir, ...segments),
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
  dir: string,
  parentSegments: readonly string[]
): Promise<void> {
  try {
    const dirStat = await lstat(pathForLstat(dir));
    if (dirStat.isSymbolicLink()) {
      throw new GraphRunnerError(
        "invalid_options",
        "Staging directory must not be a symbolic link"
      );
    }
    if (!dirStat.isDirectory()) {
      throw new GraphRunnerError(
        "invalid_options",
        "Staging path must be a directory"
      );
    }
  } catch (error) {
    if (error instanceof GraphRunnerError) {
      throw error;
    }
    const code = sanitizeErrnoCode(getErrnoCode(error));
    if (code === "ENOENT") {
      return;
    }
    throw new GraphRunnerError(
      "invalid_options",
      `Unable to verify staging directory${code ? ` (${code})` : ""}`
    );
  }

  let current = dir;
  for (const segment of parentSegments) {
    current = join(current, segment);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink()) {
        throw new GraphRunnerError(
          "invalid_options",
          "priorityFiles entries must not traverse symbolic link parent directories"
        );
      }
      if (!stat.isDirectory()) {
        throw new GraphRunnerError(
          "invalid_options",
          "priorityFiles parent path component inside staging directory is not a directory"
        );
      }
    } catch (error) {
      if (error instanceof GraphRunnerError) {
        throw error;
      }
      const code = sanitizeErrnoCode(getErrnoCode(error));
      if (code === "ENOENT") {
        return;
      }
      throw new GraphRunnerError(
        "invalid_options",
        `Unable to verify priorityFiles parent directory${code ? ` (${code})` : ""}`
      );
    }
  }
}

async function removeWithRetry(
  target: string,
  remove: (path: string) => Promise<void>,
  sleep: (ms: number) => Promise<void>,
  maxAttempts: number,
  baseDelayMs: number
): Promise<RemoveWithRetryOutcome> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await remove(target);
      return { ok: true, code: undefined, attempts: attempt };
    } catch (error) {
      if (error instanceof GraphRunnerError) {
        throw error;
      }
      const rawCode = getErrnoCode(error);
      if (rawCode === "ENOENT") {
        return { ok: true, code: undefined, attempts: attempt };
      }
      const code = sanitizeErrnoCode(rawCode);
      if (
        attempt >= maxAttempts ||
        code === undefined ||
        !RETRYABLE_CLEANUP_ERROR_CODES.has(code)
      ) {
        return { ok: false, code, attempts: attempt };
      }
      const delayMs = Math.min(baseDelayMs * 2 ** (attempt - 1), MAX_TIMEOUT_MS);
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }
  return { ok: false, code: undefined, attempts: maxAttempts };
}

async function cleanupTempDirDetailed(
  dir: string,
  options: CleanupTempDirOptions = {}
): Promise<CleanupTempDirOutcome> {
  const maxAttempts = Math.max(
    1,
    Math.floor(options.maxAttempts ?? DEFAULT_CLEANUP_MAX_ATTEMPTS)
  );
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_CLEANUP_BASE_DELAY_MS);
  const removeDir =
    options.remove ??
    ((target: string): Promise<void> => rm(target, { recursive: true, force: true }));
  const removeFile =
    options.removeFile ??
    options.remove ??
    ((target: string): Promise<void> => rm(target, { force: true }));
  const sleep = options.sleep ?? defaultCleanupSleep;

  const validatedPriorityFiles: ValidatedPriorityFile[] = [];
  if (options.priorityFiles !== undefined && options.priorityFiles.length > 0) {
    if (typeof dir !== "string" || dir.trim().length === 0) {
      throw new GraphRunnerError(
        "invalid_options",
        "Staging directory path must be non-empty"
      );
    }
    for (const filePath of options.priorityFiles) {
      validatedPriorityFiles.push(resolveContainedPriorityFile(dir, filePath));
    }
    for (const entry of validatedPriorityFiles) {
      await assertNoSymlinkParents(dir, entry.parentSegments);
    }
  }

  let priorityFilesFailed = 0;
  let firstPriorityCode: string | undefined;
  for (const entry of validatedPriorityFiles) {
    const safeRemoveFile = async (target: string): Promise<void> => {
      await assertNoSymlinkParents(dir, entry.parentSegments);
      await removeFile(target);
    };
    const fileResult = await removeWithRetry(
      entry.targetPath,
      safeRemoveFile,
      sleep,
      maxAttempts,
      baseDelayMs
    );
    if (!fileResult.ok) {
      priorityFilesFailed += 1;
      firstPriorityCode ??= fileResult.code;
    }
  }

  const dirResult = await removeWithRetry(dir, removeDir, sleep, maxAttempts, baseDelayMs);
  if (dirResult.ok) {
    return {
      ok: true,
      code: undefined,
      attempts: dirResult.attempts,
      priorityFilesRemaining: 0
    };
  }
  return {
    ok: false,
    code: dirResult.code ?? firstPriorityCode,
    attempts: dirResult.attempts,
    priorityFilesRemaining: priorityFilesFailed
  };
}

/**
 * Remove a temporary directory, retrying transient filesystem lock errors
 * (`EPERM`, `EBUSY`, `EACCES`) with bounded exponential backoff.
 */
export async function cleanupTempDir(
  dir: string,
  options: CleanupTempDirOptions = {}
): Promise<boolean> {
  const outcome = await cleanupTempDirDetailed(dir, options);
  return outcome.ok;
}

function createRedactedCleanupError(
  outcome: CleanupTempDirOutcome,
  hadStagedSecrets: boolean,
  details?: Pick<GraphRunnerErrorDetails, "exitCode" | "signal" | "stderr">
): GraphRunnerError {
  const safeCode = sanitizeErrnoCode(outcome.code);
  const codePart = safeCode !== undefined ? ` (${safeCode})` : "";
  const failedTargets: CleanupFailureTarget[] =
    outcome.priorityFilesRemaining > 0
      ? ["priority_file", "staging_dir"]
      : ["staging_dir"];
  const targetDesc =
    hadStagedSecrets && outcome.priorityFilesRemaining > 0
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

function destroyChildStdio(child: ChildProcess): void {
  if (child.stdout && !child.stdout.destroyed) {
    child.stdout.destroy();
  }
  if (child.stderr && !child.stderr.destroyed) {
    child.stderr.destroy();
  }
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
  maxLineBytes: number,
  onOverflow?: (limitBytes: number) => void
): {
  push(chunk: Buffer): void;
  flush(): void;
} {
  const limit = Math.max(0, maxLineBytes);
  const lineChunks: Buffer[] = [];
  let lineBytes = 0;
  let truncated = false;

  const emitLine = (): void => {
    if (truncated && onOverflow !== undefined) {
      lineChunks.length = 0;
      lineBytes = 0;
      truncated = false;
      return;
    }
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
          if (onOverflow !== undefined) {
            let effectiveEnd = segEnd;
            if (nl !== -1 && chunk[segEnd - 1] === 0x0d) {
              effectiveEnd = segEnd - 1;
            }
            const segLen = effectiveEnd - offset;
            if (lineBytes + segLen > limit) {
              lineChunks.length = 0;
              lineBytes = 0;
              truncated = true;
              onOverflow(limit);
            } else if (segLen > 0) {
              lineChunks.push(Buffer.from(chunk.subarray(offset, effectiveEnd)));
              lineBytes += segLen;
            }
          } else {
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
  const safeGraceMs = Number.isFinite(graceMs)
    ? Math.min(Math.max(0, graceMs), MAX_TIMEOUT_MS)
    : DEFAULT_KILL_GRACE_MS;
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore if child exited before SIGKILL fired.
      }
    }
  }, safeGraceMs);
  timer.unref();
  return timer;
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
  const maxStderrBytes = normalizeByteLimit(
    options.maxStderrBytes,
    DEFAULT_MAX_STDERR_BYTES,
    "maxStderrBytes"
  );
  const maxLineBytes = normalizePositiveByteLimit(
    options.maxLineBytes,
    DEFAULT_MAX_STDOUT_LINE_BYTES,
    "maxLineBytes"
  );
  const pipeCloseGraceMs = normalizePipeCloseGraceMs(options.pipeCloseGraceMs);
  const effectiveTimeoutMs = normalizeTimeoutMs(options.timeoutMs);
  const retainMessages = options.retainMessages !== false;
  if (options.cleanupOptions?.priorityFiles !== undefined) {
    for (const entry of options.cleanupOptions.priorityFiles) {
      parseRelativePrioritySegments(entry);
    }
  }
  const { baseEnv, locatorEnv, locatorOptions } = deriveEffectiveRuntimeEnvs(options);
  const { binary, guestBundle } = requireResolvedRuntime({
    binary: options.binary,
    guestBundle: options.guestBundle,
    locatorOptions
  });
  const sidecarNode = resolveGraphRunnerSidecarNode(locatorEnv);
  if (sidecarNode.status === "invalid") {
    throw new GraphRunnerError("invalid_options", sidecarNode.detail);
  }
  if (
    sidecarNode.status === "unavailable" &&
    sidecarNode.reason === "electron_without_run_as_node"
  ) {
    throw new GraphRunnerError("invalid_options", sidecarNode.detail);
  }

  let tempDir: string | null = null;
  let effectiveGraphPath = options.graphPath ?? "";
  let effectiveSecretsPath = options.secretsPath;
  let stagedSecretsRelativePath: string | null = null;
  const hadStagedSecrets = options.secrets !== undefined;

  const removeStagedTempDir = async (): Promise<CleanupTempDirOutcome | null> => {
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
      return {
        ok: false,
        code: sanitizeErrnoCode(getErrnoCode(unexpectedError)),
        attempts: 1,
        priorityFilesRemaining: secretFile !== null ? 1 : 0
      };
    }
  };

  let args: string[];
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
        await writeFile(effectiveGraphPath, graphJson, "utf8");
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
      }
    }
    args = buildGraphRunnerRunArgs({
      ...options,
      graphPath: effectiveGraphPath,
      guestBundle,
      secretsPath: effectiveSecretsPath
    });
  } catch (error) {
    const cleanupOutcome = await removeStagedTempDir();
    if (cleanupOutcome !== null && !cleanupOutcome.ok) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets);
      throw attachCleanupFailureToPrimaryError(error, cleanupError);
    }
    throw error;
  }

  if (options.signal?.aborted) {
    const primary = new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
    const cleanupOutcome = await removeStagedTempDir();
    if (cleanupOutcome !== null && !cleanupOutcome.ok) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets);
      throw attachCleanupFailureToGraphRunnerError(primary, cleanupError);
    }
    throw primary;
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

  const childEnv: NodeJS.ProcessEnv = { ...baseEnv };
  if (sidecarNode.status === "found") {
    childEnv.NODETOOL_NODE = sidecarNode.executable;
    if (sidecarNode.requiresRunAsNode) {
      childEnv.ELECTRON_RUN_AS_NODE = "1";
    }
  } else {
    delete childEnv.NODETOOL_NODE;
  }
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

  let child: ChildProcess;
  try {
    child = spawn(binary, args, {
      cwd: options.cwd,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
  } catch (error) {
    const errno = error as NodeJS.ErrnoException;
    const missing = errno.code === "ENOENT" || errno.code === "EACCES";
    const primary = new GraphRunnerError(
      missing ? "binary_not_found" : "spawn_failed",
      `Failed to spawn ${binary}: ${errno.message}`,
      { cause: error }
    );
    const cleanupOutcome = await removeStagedTempDir();
    if (cleanupOutcome !== null && !cleanupOutcome.ok) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets);
      throw attachCleanupFailureToGraphRunnerError(primary, cleanupError);
    }
    throw primary;
  }

  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const summaryAccumulator = createMessageSummaryAccumulator(retainMessages);
  const stderrBuffer = createUtf8TailBuffer(maxStderrBytes);
  let settled = false;
  let abortedBySignal = false;
  let cancelledByCaller = false;
  let timedOut = false;
  let hasCallbackError = false;
  let callbackError: unknown = undefined;
  let lineOverflowed = false;
  let lineOverflowMessage: string | null = null;
  let killTimer: NodeJS.Timeout | undefined;
  let timeoutTimer: NodeJS.Timeout | undefined;
  let pipeCloseTimer: NodeJS.Timeout | undefined;
  let stdoutClosed = child.stdout === null;
  let stderrClosed = child.stderr === null;
  let finalizeFromCancel: (() => void) | undefined;

  const stopChild = (graceMs: number): void => {
    if (killTimer === undefined) {
      killTimer = terminateChild(child, graceMs);
    }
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
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (pipeCloseTimer !== undefined) {
        clearTimeout(pipeCloseTimer);
        pipeCloseTimer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      const settleWithCleanupError = (cleanupError: GraphRunnerError): void => {
        if (outcome instanceof GraphRunnerError) {
          rejectPromise(attachCleanupFailureToGraphRunnerError(outcome, cleanupError));
          return;
        }
        if (outcome.status === "failed") {
          resolvePromise({
            ...outcome,
            error: outcome.error
              ? `${outcome.error}; ${cleanupError.message}`
              : cleanupError.message,
            cleanupError
          });
          return;
        }
        rejectPromise(cleanupError);
      };

      void removeStagedTempDir()
        .then((cleanupOutcome) => {
          if (cleanupOutcome !== null && !cleanupOutcome.ok) {
            const cleanupError = createRedactedCleanupError(
              cleanupOutcome,
              hadStagedSecrets,
              {
                exitCode: outcome.exitCode,
                signal: outcome.signal,
                stderr: outcome.stderr
              }
            );
            settleWithCleanupError(cleanupError);
            return;
          }
          if (outcome instanceof GraphRunnerError) {
            rejectPromise(outcome);
          } else {
            resolvePromise(outcome);
          }
        })
        .catch((unexpectedError: unknown) => {
          const safeCode = sanitizeErrnoCode(getErrnoCode(unexpectedError));
          const codePart = safeCode !== undefined ? ` (${safeCode})` : "";
          const failedTargets: CleanupFailureTarget[] = hadStagedSecrets
            ? ["priority_file", "staging_dir"]
            : ["staging_dir"];
          const cleanupError = new GraphRunnerError(
            "cleanup_failed",
            hadStagedSecrets
              ? `Failed to remove staged secrets and temporary staging directory${codePart}`
              : `Failed to remove temporary staging directory${codePart}`,
            {
              exitCode: outcome.exitCode,
              signal: outcome.signal,
              stderr: outcome.stderr,
              cleanupDetails: {
                code: safeCode,
                attempts: 1,
                failedTargets
              }
            }
          );
          settleWithCleanupError(cleanupError);
        });
    };

    const stdoutPump = createLinePump(
      (line) => {
        if (lineOverflowed) {
          return;
        }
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
            stopChild(killGraceMs);
          }
        }
      },
      maxLineBytes,
      (limit) => {
        if (!lineOverflowed && !hasCallbackError && !timedOut && !abortedBySignal) {
          lineOverflowed = true;
          lineOverflowMessage = `nodetool-graph-runner stdout line exceeded maxLineBytes (${limit} bytes)`;
          stopChild(killGraceMs);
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
              stopChild(killGraceMs);
            }
          }
        }, maxStderrLineBytes)
      : null;

    const finalize = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) {
        return;
      }
      if (!lineOverflowed && !hasCallbackError) {
        stdoutPump.flush();
      }
      if (!hasCallbackError) {
        stderrPump?.flush();
      }
      const stderr = stderrBuffer.toString();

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
      if (lineOverflowed) {
        finish(
          new GraphRunnerError(
            "protocol_error",
            lineOverflowMessage ??
              `nodetool-graph-runner stdout line exceeded maxLineBytes (${maxLineBytes} bytes)`,
            { exitCode, signal, stderr }
          )
        );
        return;
      }
      if (timedOut) {
        finish(
          new GraphRunnerError(
            "timeout",
            `nodetool-graph-runner timed out after ${effectiveTimeoutMs} ms`,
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
        error: summary.error,
        messages: summary.messages,
        stderr,
        binary,
        guestBundle
      });
    };

    finalizeFromCancel = (): void => {
      destroyChildStdio(child);
      finalize(child.exitCode, child.signalCode);
    };

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      abortedBySignal = true;
      if (child.exitCode !== null || child.signalCode !== null) {
        destroyChildStdio(child);
        finalize(child.exitCode, child.signalCode);
        return;
      }
      stopChild(killGraceMs);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (effectiveTimeoutMs !== undefined) {
      timeoutTimer = setTimeout(() => {
        if (settled) {
          return;
        }
        timedOut = true;
        stopChild(killGraceMs);
      }, effectiveTimeoutMs);
      timeoutTimer.unref();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (!settled && !lineOverflowed) {
        stdoutPump.push(chunk);
      }
    });
    child.stdout?.once("close", () => {
      stdoutClosed = true;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (!settled) {
        stderrBuffer.push(chunk);
        if (stderrPump !== null && !hasCallbackError) {
          stderrPump.push(chunk);
        }
      }
    });
    child.stderr?.once("close", () => {
      stderrClosed = true;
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

    child.once("exit", (exitCode, signal) => {
      if (settled) {
        return;
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (!stdoutClosed || !stderrClosed) {
        pipeCloseTimer = setTimeout(() => {
          pipeCloseTimer = undefined;
          destroyChildStdio(child);
          finalize(exitCode, signal);
        }, pipeCloseGraceMs);
      }
    });

    child.once("close", (exitCode, signal) => {
      finalize(exitCode, signal);
    });
  });

  const cancel = async (graceMs: number = killGraceMs): Promise<void> => {
    if (!settled) {
      if (child.exitCode === null && child.signalCode === null) {
        cancelledByCaller = true;
        stopChild(graceMs);
      } else if (pipeCloseTimer !== undefined) {
        cancelledByCaller = true;
        finalizeFromCancel?.();
      }
    }
    await result.catch(() => {
      // Wait for process exit and cleanup without rethrowing from cancel().
    });
  };

  return {
    pid: child.pid,
    binary,
    guestBundle,
    args,
    result,
    cancel
  };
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
    readonly pipeCloseGraceMs?: number;
    readonly maxStdoutBytes?: number;
    readonly maxStderrBytes?: number;
    readonly onStderrLine?: (line: string) => void;
  }
): Promise<SimpleCommandResult> {
  if (options.signal?.aborted) {
    return Promise.reject(
      new GraphRunnerError("cancelled", "Graph runner command was cancelled")
    );
  }
  let maxStdoutBytes: number;
  let maxStderrBytes: number;
  let pipeCloseGraceMs: number;
  try {
    maxStdoutBytes = normalizeByteLimit(
      options.maxStdoutBytes,
      DEFAULT_MAX_SIMPLE_STDOUT_BYTES,
      "maxStdoutBytes"
    );
    maxStderrBytes = normalizeByteLimit(
      options.maxStderrBytes,
      DEFAULT_MAX_STDERR_BYTES,
      "maxStderrBytes"
    );
    pipeCloseGraceMs = normalizePipeCloseGraceMs(options.pipeCloseGraceMs);
  } catch (error) {
    return Promise.reject(error);
  }
  const effectiveTimeoutMs = normalizeTimeoutMs(options.timeoutMs);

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
    const stdoutBuffer = createUtf8TailBuffer(maxStdoutBytes);
    const stderrBuffer = createUtf8TailBuffer(maxStderrBytes);
    let settled = false;
    let aborted = false;
    let timedOut = false;
    let hasCallbackError = false;
    let callbackError: unknown = undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let pipeCloseTimer: NodeJS.Timeout | undefined;
    let stdoutClosed = child.stdout === null;
    let stderrClosed = child.stderr === null;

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
      if (pipeCloseTimer !== undefined) {
        clearTimeout(pipeCloseTimer);
        pipeCloseTimer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      if (outcome instanceof GraphRunnerError) {
        rejectPromise(outcome);
      } else {
        resolvePromise(outcome);
      }
    };

    const maxStderrLineBytes = maxStderrBytes > 0 ? maxStderrBytes : DEFAULT_MAX_STDERR_BYTES;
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
        }, maxStderrLineBytes)
      : null;

    const finalize = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) {
        return;
      }
      if (!hasCallbackError) {
        stderrPump?.flush();
      }
      const stdout = stdoutBuffer.toString();
      const stderr = stderrBuffer.toString();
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
            `nodetool-graph-runner timed out after ${effectiveTimeoutMs} ms`,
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
      finish({ stdout, stderr, exitCode, signal });
    };

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      aborted = true;
      if (child.exitCode !== null || child.signalCode !== null) {
        destroyChildStdio(child);
        finalize(child.exitCode, child.signalCode);
        return;
      }
      stopChild();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (effectiveTimeoutMs !== undefined) {
      timeoutTimer = setTimeout(() => {
        if (settled) {
          return;
        }
        timedOut = true;
        stopChild();
      }, effectiveTimeoutMs);
      timeoutTimer.unref();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (!settled) {
        stdoutBuffer.push(chunk);
      }
    });
    child.stdout?.once("close", () => {
      stdoutClosed = true;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (!settled) {
        stderrBuffer.push(chunk);
        if (stderrPump !== null && !hasCallbackError) {
          stderrPump.push(chunk);
        }
      }
    });
    child.stderr?.once("close", () => {
      stderrClosed = true;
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
    child.once("exit", (exitCode, signal) => {
      if (settled) {
        return;
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (!stdoutClosed || !stderrClosed) {
        pipeCloseTimer = setTimeout(() => {
          pipeCloseTimer = undefined;
          destroyChildStdio(child);
          finalize(exitCode, signal);
        }, pipeCloseGraceMs);
      }
    });
    child.once("close", (exitCode, signal) => {
      finalize(exitCode, signal);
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
