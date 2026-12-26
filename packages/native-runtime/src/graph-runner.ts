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
  buildDaemonColdStartEnv,
  buildOneShotServiceEnv,
  clampTimeoutMs,
  cleanupDirectoryWithRetry,
  DEFAULT_KILL_GRACE_MS,
  DEFAULT_MAX_LINE_BYTES,
  DEFAULT_POST_EXIT_CLOSE_GRACE_MS,
  MAX_TIMEOUT_MS,
  OneShotProcessError,
  runOneShotProcess,
  startOneShotProcess,
  type CleanupDirectoryResult,
  type CleanupFailureTarget,
  type OneShotProcessHandle,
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

const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
const DEFAULT_MAX_SIMPLE_STDOUT_BYTES = 256 * 1024;
const DEFAULT_CLEANUP_MAX_ATTEMPTS = 5;
const DEFAULT_CLEANUP_BASE_DELAY_MS = 25;
const GRAPH_RUNNER_EXTRA_ENV_KEYS: readonly string[] = Object.freeze([
  "BLENDER_PATH",
  "YT_DLP_PATH",
  "NODETOOL_TIMELINE_BIN",
  "TESSDATA_PREFIX",
  "NODETOOL_PACKAGE_ASSETS_DIR"
]);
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
  options: GraphRunnerRunOptions,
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

/**
 * Start a `nodetool-graph-runner run` subprocess with live NDJSON streaming
 * and cooperative cancellation via `@nodetool-ai/native-services/process`.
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
  const maxLineBytes = normalizePositiveByteLimit(
    options.maxLineBytes,
    DEFAULT_MAX_LINE_BYTES,
    "maxLineBytes"
  );
  const pipeCloseGraceMs = normalizePipeCloseGraceMs(options.pipeCloseGraceMs);
  const effectiveTimeoutMs = clampTimeoutMs(options.timeoutMs);
  const killGraceMs = sanitizeKillGraceMs(options.killGraceMs);
  const retainMessages = options.retainMessages !== false;
  if (options.cleanupOptions?.priorityFiles !== undefined) {
    for (const entry of options.cleanupOptions.priorityFiles) {
      validatePriorityFileEntry(entry);
    }
  }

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
    // Build an immutable daemon cold-start env threaded directly into
    // DaemonClient.connect({ env }) without mutating process.env, pass explicit
    // daemonPath ONLY for validated overrides / verified co-located binaries,
    // honor connect_only with start: false, and share the exact resolved absolute
    // dataDir with both parent and child.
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

  let tempDir: string | null = null;
  let effectiveGraphPath = options.graphPath ?? "";
  let effectiveSecretsPath = options.secretsPath;
  let stagedSecretsRelativePath: string | null = null;
  const hadStagedSecrets = options.secrets !== undefined;

  const removeStagedTempDir = async (): Promise<CleanupDirectoryResult | null> => {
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
      const safeCode = sanitizeErrnoCode(getErrnoCode(unexpectedError));
      return {
        removed: false,
        failedTargets:
          secretFile !== null ? ["priority_file", "staging_dir"] : ["staging_dir"],
        attempts: 1,
        ...(safeCode !== undefined ? { code: safeCode } : undefined)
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
      dataDir:
        daemonPlan.mode === "disabled"
          ? undefined
          : (daemonPlan.dataDir ?? options.dataDir),
      noDaemon: daemonPlan.mode === "disabled",
      noDaemonStart: daemonPlan.mode === "connect_only",
      graphPath: effectiveGraphPath,
      guestBundle,
      secretsPath: effectiveSecretsPath
    });
  } catch (error) {
    const cleanupOutcome = await removeStagedTempDir();
    if (cleanupOutcome !== null && !cleanupOutcome.removed) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets);
      throw attachCleanupFailureToPrimaryError(error, cleanupError);
    }
    throw error;
  }

  if (options.signal?.aborted) {
    const primary = new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
    const cleanupOutcome = await removeStagedTempDir();
    if (cleanupOutcome !== null && !cleanupOutcome.removed) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets);
      throw attachCleanupFailureToGraphRunnerError(primary, cleanupError);
    }
    throw primary;
  }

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

  const summaryAccumulator = createMessageSummaryAccumulator(retainMessages);
  let hasCallbackError = false;
  let rawCallbackError: unknown = undefined;

  let proc: OneShotProcessHandle;
  try {
    proc = startOneShotProcess({
      binary,
      args,
      cwd: options.cwd,
      env: childEnv,
      stdin: "ignore",
      timeoutMs: effectiveTimeoutMs,
      signal: options.signal,
      killGraceMs,
      postExitCloseGraceMs: pipeCloseGraceMs,
      maxStdoutBytes: 0,
      maxStderrBytes,
      maxLineBytes,
      maxStderrLineBytes: maxStderrBytes > 0 ? maxStderrBytes : DEFAULT_MAX_STDERR_BYTES,
      onStdoutLine: (line: string): void => {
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
            rawCallbackError = err;
            throw new Error(formatUnknownError(err));
          }
        }
      },
      onStderrLine: options.onStderrLine
        ? (line: string): void => {
            if (options.onStderrLine && !hasCallbackError) {
              try {
                options.onStderrLine(line);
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
    const primary = mapSpawnError(binary, error);
    const cleanupOutcome = await removeStagedTempDir();
    if (cleanupOutcome !== null && !cleanupOutcome.removed) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets);
      throw attachCleanupFailureToGraphRunnerError(primary, cleanupError);
    }
    throw primary;
  }

  // Await `proc.result` immediately before async staging cleanup so synchronous
  // `spawn()` failures never leave a rejected promise unobserved across I/O (F7 / SOL-7).
  if (!proc.spawned) {
    let primaryError: GraphRunnerError;
    try {
      await proc.result;
      primaryError = new GraphRunnerError("cancelled", "Graph runner execution was cancelled");
    } catch (error) {
      primaryError = mapSpawnError(binary, error);
    }
    const cleanupOutcome = await removeStagedTempDir();
    if (cleanupOutcome !== null && !cleanupOutcome.removed) {
      const cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets);
      throw attachCleanupFailureToGraphRunnerError(primaryError, cleanupError);
    }
    throw primaryError;
  }

  const result: Promise<GraphRunnerRunResult> = (async (): Promise<GraphRunnerRunResult> => {
    let outcome: GraphRunnerRunResult | undefined;
    let primaryError: GraphRunnerError | undefined;
    let details: Pick<GraphRunnerErrorDetails, "exitCode" | "signal" | "stderr"> | undefined;
    try {
      let procResult: OneShotProcessResult;
      try {
        procResult = await proc.result;
      } catch (error) {
        throw mapSpawnError(binary, error);
      }

      details = {
        exitCode: procResult.exitCode,
        signal: procResult.signal,
        stderr: procResult.stderr
      };

      if (hasCallbackError || procResult.terminationReason === "callback_error") {
        const cause = hasCallbackError ? rawCallbackError : procResult.callbackError;
        const message = formatUnknownError(cause);
        throw new GraphRunnerError("protocol_error", `Stream callback failed: ${message}`, {
          ...details,
          cause
        });
      }
      if (procResult.lineOverflowed || procResult.terminationReason === "line_overflow") {
        const detail =
          procResult.protocolError?.message ??
          `stdout line exceeded maxLineBytes (${maxLineBytes} bytes)`;
        throw new GraphRunnerError(
          "protocol_error",
          `nodetool-graph-runner ${detail}`,
          { ...details, cause: procResult.protocolError }
        );
      }
      if (procResult.terminationReason === "timeout") {
        throw new GraphRunnerError(
          "timeout",
          `nodetool-graph-runner timed out after ${effectiveTimeoutMs} ms`,
          details
        );
      }
      if (procResult.terminationReason === "abort") {
        throw new GraphRunnerError("cancelled", "Graph runner execution was cancelled", details);
      }
      if (procResult.exitCode === 2 && procResult.terminationReason !== "cancel") {
        const detail = procResult.stderr.trim();
        throw new GraphRunnerError(
          "usage_error",
          detail
            ? `nodetool-graph-runner usage error: ${detail}`
            : "nodetool-graph-runner exited with usage error (status 2)",
          details
        );
      }

      const summary = summaryAccumulator.finish(
        procResult.stderr,
        procResult.exitCode,
        procResult.signal,
        procResult.terminationReason === "cancel"
      );
      outcome = {
        status: summary.status,
        exitCode: procResult.exitCode,
        signal: procResult.signal,
        outputs: summary.outputs,
        error: summary.error,
        messages: summary.messages,
        stderr: procResult.stderr,
        binary,
        guestBundle
      };
    } catch (error) {
      primaryError = error instanceof GraphRunnerError ? error : mapSpawnError(binary, error);
    }

    let cleanupError: GraphRunnerError | undefined;
    try {
      const cleanupOutcome = await removeStagedTempDir();
      if (cleanupOutcome !== null && !cleanupOutcome.removed) {
        cleanupError = createRedactedCleanupError(cleanupOutcome, hadStagedSecrets, details);
      }
    } catch (unexpectedError: unknown) {
      const safeCode = sanitizeErrnoCode(getErrnoCode(unexpectedError));
      const codePart = safeCode !== undefined ? ` (${safeCode})` : "";
      const failedTargets: readonly CleanupFailureTarget[] = hadStagedSecrets
        ? ["priority_file", "staging_dir"]
        : ["staging_dir"];
      cleanupError = new GraphRunnerError(
        "cleanup_failed",
        hadStagedSecrets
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

    if (primaryError !== undefined) {
      throw cleanupError !== undefined
        ? attachCleanupFailureToGraphRunnerError(primaryError, cleanupError)
        : primaryError;
    }
    if (outcome === undefined) {
      throw cleanupError ?? new GraphRunnerError("spawn_failed", "Graph runner produced no outcome");
    }
    if (cleanupError !== undefined) {
      if (outcome.status === "failed") {
        return {
          ...outcome,
          error: outcome.error
            ? `${outcome.error}; ${cleanupError.message}`
            : cleanupError.message,
          cleanupError
        };
      }
      throw cleanupError;
    }
    return outcome;
  })();

  const cancel = async (graceMs: number = killGraceMs): Promise<void> => {
    await proc.cancel(sanitizeKillGraceMs(graceMs));
    await result.catch(() => {
      // Wait for process exit and cleanup without rethrowing from cancel().
    });
  };

  return {
    pid: proc.pid,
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
    readonly onStderrLine?: (line: string) => void;
  }
): Promise<SimpleCommandResult> {
  if (options.signal?.aborted) {
    throw new GraphRunnerError("cancelled", "Graph runner command was cancelled");
  }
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
                options.onStderrLine(line);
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
    throw mapSpawnError(binary, error);
  }

  if (hasCallbackError || procResult.terminationReason === "callback_error") {
    const cause = hasCallbackError ? rawCallbackError : procResult.callbackError;
    const message = formatUnknownError(cause);
    throw new GraphRunnerError("protocol_error", `Stream callback failed: ${message}`, {
      exitCode: procResult.exitCode,
      signal: procResult.signal,
      stderr: procResult.stderr,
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
        stderr: procResult.stderr
      }
    );
  }
  if (procResult.terminationReason === "abort") {
    throw new GraphRunnerError("cancelled", "Graph runner command was cancelled", {
      exitCode: procResult.exitCode,
      signal: procResult.signal,
      stderr: procResult.stderr
    });
  }
  return {
    stdout: procResult.stdout,
    stderr: procResult.stderr,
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
