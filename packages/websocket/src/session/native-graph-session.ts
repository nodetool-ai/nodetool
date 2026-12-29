/**
 * Interactive local execution session backed by `nodetool-graph-runner`.
 *
 * Routes eligible desktop and local-web workflow runs to the native C++ graph
 * runner over NDJSON stdout + `--control-stdin`, while falling back cleanly to
 * the TypeScript `WorkflowRunner` (`ExecutionSession`) whenever the runner is
 * disabled, unavailable, or `run --check-only` reports `can_run: false`.
 */

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  createLogger,
  getDbDir,
  getDefaultAssetsPath,
  getDefaultDbPath,
  getNodetoolDataDir,
  getPostgresDatabaseUrl,
  isSharedServer
} from "@nodetool-ai/config";
import {
  assertPreflight,
  attachRunCostLedger,
  nodeTypeLookup,
  settleRegisteredRunTrace,
  type RunCostLedgerHandle
} from "@nodetool-ai/execution";
import { isDaemonDb } from "@nodetool-ai/models";
import {
  checkCanRunGraph,
  collectSensitiveValues,
  GraphRunnerError,
  isGraphRunnerAvailable,
  redactSensitiveText,
  resolveGraphRunnerRuntime,
  sanitizeDiagnosticMessage,
  startGraphRun,
  type CheckCanRunGraphOptions,
  type CheckCanRunGraphResult,
  type GraphRunnerLocatorOptions,
  type GraphRunnerMessage,
  type GraphRunnerOutputControl,
  type GraphRunnerProcess,
  type GraphRunnerRunOptions,
  type GraphRunnerRuntimePaths,
  type GraphRunnerTriggerEvent,
  type GraphRunnerValidationIssue
} from "@nodetool-ai/native-runtime";
import type {
  HydratedGraphData,
  ProcessingMessage
} from "@nodetool-ai/protocol";
import type { ProcessingContext, Workspace } from "@nodetool-ai/runtime";
import type { UpdateNodePropertiesResult } from "../job-run-registry.js";
import { isRecord, isString } from "../lib/wire-values.js";
import { resolveSessionModelInterfaces } from "./model-interfaces.js";

const log = createLogger("nodetool.websocket.native-graph-session");

const CAN_RUN_CACHE_MAX_ENTRIES = 256;
const CAN_RUN_CACHE_TTL_MS = 60_000;
const CAN_RUN_NEGATIVE_CACHE_TTL_MS = 10_000;
const CAN_RUN_CHECK_TIMEOUT_MS = 15_000;
const MAX_CONCURRENT_CAN_RUN_PROBES = 8;

const RELAY_HIGH_WATER = 256;
const RELAY_LOW_WATER = 128;
const RELAY_MAX_QUEUED_MESSAGES = 1024;

const TERMINAL_JOB_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "error"
]);

const WORKSPACE_NODE_PREFIXES = [
  "nodetool.workspace.",
  "nodetool.os.",
  "nodetool.fs.",
  "nodetool.file.",
  "lib.os.",
  "lib.fs.",
  "lib.file.",
  "nodetool.document.",
  "nodetool.script.",
  "nodetool.code.",
  "nodetool.game.",
  "nodetool.blender."
] as const;

const WORKSPACE_NODE_EXACT = new Set([
  "nodetool.input.FilePathInput",
  "nodetool.input.FolderPathInput",
  "nodetool.input.DocumentFileInput",
  "nodetool.triggers.FileWatchTrigger"
]);

const WORKSPACE_LEAF_PATTERN =
  /^(?:Save|Write|Read|Append|Delete|Remove|Copy|Move|List|Watch)[A-Z]|(?:File|Folder|Directory|Workspace)(?:$|[A-Z])/;

export { redactSensitiveText };

export interface ActiveJobRunResult {
  status: "completed" | "failed" | "cancelled";
  error?: string;
  outputs?: Record<string, unknown[]>;
  errorCode?: string;
  validationIssues?: GraphRunnerValidationIssue[];
  missingPack?: Record<string, unknown>;
}

/**
 * Minimal session contract shared by `ExecutionSession` (TS kernel) and
 * `NativeGraphSession` (`nodetool-graph-runner`).
 */
export interface ActiveJobSession {
  readonly result: Promise<ActiveJobRunResult>;
  cancel(reason?: string): void;
  pushInput(
    inputName: string,
    value: unknown,
    sourceHandle?: string
  ): Promise<void>;
  finishInputStream(inputName: string, sourceHandle?: string): void;
  updateNodeProperties(
    nodeId: string,
    properties: Record<string, unknown>
  ): UpdateNodePropertiesResult;
  /** Optional backpressure notification from the WebSocket relay drain loop. */
  onMessageDrained?(drainedCount?: number): void;
}

export interface NativeGraphRunnerAdapter {
  resolveRuntime(
    options?: GraphRunnerLocatorOptions
  ): GraphRunnerRuntimePaths;
  isAvailable(options?: GraphRunnerLocatorOptions): boolean;
  checkCanRun(
    options: CheckCanRunGraphOptions
  ): Promise<CheckCanRunGraphResult>;
  startRun(options: GraphRunnerRunOptions): Promise<GraphRunnerProcess>;
}

const DEFAULT_ADAPTER: NativeGraphRunnerAdapter = {
  resolveRuntime: (options) => resolveGraphRunnerRuntime(options),
  isAvailable: (options) => isGraphRunnerAvailable(options),
  checkCanRun: (options) => checkCanRunGraph(options),
  startRun: (options) => startGraphRun(options)
};

export interface NativeGraphEligibilityInput {
  readonly graph: HydratedGraphData;
  readonly context: ProcessingContext;
  readonly workspace: Workspace | null;
  readonly supervise?: boolean;
  readonly appSession?: unknown | null;
  readonly hasUiToolCallbacks?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly locatorOptions?: GraphRunnerLocatorOptions;
  readonly adapter?: NativeGraphRunnerAdapter;
}

export type NativeGraphEligibilityResult =
  | {
      readonly eligible: true;
      readonly runtimePaths: {
        readonly binary: string;
        readonly guestBundle: string;
      };
    }
  | {
      readonly eligible: false;
      readonly reason: string;
    };

export interface TryCreateNativeGraphSessionOptions {
  readonly graph: HydratedGraphData;
  readonly context: ProcessingContext;
  readonly workspace: Workspace | null;
  readonly userId: string;
  readonly jobId: string;
  readonly workflowId: string | null;
  readonly projectId: string | null;
  readonly params: Record<string, unknown>;
  readonly triggerEvent?: GraphRunnerTriggerEvent | null;
  readonly supervise?: boolean;
  readonly appSession?: unknown | null;
  readonly hasUiToolCallbacks?: boolean;
  readonly signal?: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
  readonly locatorOptions?: GraphRunnerLocatorOptions;
  readonly adapter?: NativeGraphRunnerAdapter;
}

interface CanRunCacheEntry {
  readonly result: CheckCanRunGraphResult;
  readonly expiresAt: number;
}

interface InFlightCanRunEntry {
  readonly controller: AbortController;
  readonly promise: Promise<CheckCanRunGraphResult>;
  waiters: number;
}

const canRunCache = new Map<string, CanRunCacheEntry>();
const inFlightCanRun = new Map<string, InFlightCanRunEntry>();
let activeProbeSlots = 0;
const probeSlotWaiters: Array<() => void> = [];

/** Clear the in-process `can-run` capability cache (intended for tests). */
export function clearNativeCanRunCache(): void {
  canRunCache.clear();
  for (const entry of inFlightCanRun.values()) {
    entry.controller.abort();
  }
  inFlightCanRun.clear();
  activeProbeSlots = 0;
  probeSlotWaiters.length = 0;
}

/** Return true when both `nodetool-graph-runner` and its guest bundle are discoverable. */
export function isNativeGraphRunnerAvailable(
  options?: GraphRunnerLocatorOptions
): boolean {
  return isGraphRunnerAvailable(options);
}

function createAbortError(message = "Job startup cancelled"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      void promise.catch(() => {});
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

async function acquireProbeSlot(signal?: AbortSignal): Promise<() => void> {
  assertNotAborted(signal);
  if (activeProbeSlots < MAX_CONCURRENT_CAN_RUN_PROBES) {
    activeProbeSlots += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeProbeSlots = Math.max(0, activeProbeSlots - 1);
      const next = probeSlotWaiters.shift();
      next?.();
    };
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const wake = (): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      activeProbeSlots += 1;
      resolve();
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      const idx = probeSlotWaiters.indexOf(wake);
      if (idx >= 0) {
        probeSlotWaiters.splice(idx, 1);
      }
      reject(createAbortError());
    };
    probeSlotWaiters.push(wake);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeProbeSlots = Math.max(0, activeProbeSlots - 1);
    const next = probeSlotWaiters.shift();
    next?.();
  };
}

/**
 * Shared provider configuration and model-selection preflight invoked before
 * either the native graph-runner or the TypeScript `ExecutionSession` starts.
 */
export async function runExecutionPreflight(
  graph: { nodes?: unknown; edges?: unknown },
  options: {
    readonly context: ProcessingContext;
    readonly params?: Record<string, unknown>;
    readonly signal?: AbortSignal;
  }
): Promise<void> {
  assertNotAborted(options.signal);
  const providerConfiguration = options.context.hasProviderResolver
    ? () => []
    : undefined;
  await raceWithAbort(
    assertPreflight(graph, {
      params: options.params,
      providerConfiguration,
      resolveSecret: (key) => options.context.getSecret(key)
    }),
    options.signal
  );
  assertNotAborted(options.signal);
}

function graphUsesUiToolCallbacks(graph: HydratedGraphData): boolean {
  for (const node of graph.nodes) {
    if (typeof node.type === "string" && node.type.startsWith("ui_")) {
      return true;
    }
    const props = isRecord(node.properties) ? node.properties : null;
    if (!props) continue;
    const tools = props["tools"];
    if (Array.isArray(tools)) {
      for (const tool of tools) {
        if (typeof tool === "string" && tool.startsWith("ui_")) {
          return true;
        }
        if (
          isRecord(tool) &&
          typeof tool["name"] === "string" &&
          tool["name"].startsWith("ui_")
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function isExternalInputNode(
  node: HydratedGraphData["nodes"][number]
): boolean {
  return (
    typeof node.type === "string" &&
    (node.type.startsWith("nodetool.input.") || node.type === "test.Input")
  );
}

/**
 * Match `WorkflowRunner._dispatchInputs`: external input nodes with
 * `is_streaming_output === true` (e.g. `nodetool.input.RealtimeAudioInput`)
 * keep their outgoing data edges open for `pushInput()` / `finishInputStream()`.
 * Also reject nodes explicitly marked `is_streaming_input === true`.
 */
function graphHasExternalStreamingInputNodes(
  graph: HydratedGraphData
): boolean {
  const nodesWithIncomingEdges = new Set<string>();
  for (const edge of graph.edges) {
    if (typeof edge.target === "string" && edge.target.length > 0) {
      nodesWithIncomingEdges.add(edge.target);
    }
  }
  for (const node of graph.nodes) {
    if (node.is_streaming_input === true) {
      return true;
    }
    if (
      isExternalInputNode(node) &&
      !nodesWithIncomingEdges.has(node.id) &&
      node.is_streaming_output === true
    ) {
      return true;
    }
  }
  return false;
}

/**
 * True when any node in `graph` reads or writes workspace/filesystem paths.
 * When the WebSocket host passed `workspace: null` (explicitly no workspace),
 * such graphs must stay on the TypeScript runner so file operations fail with
 * "no workspace configured" rather than silently using the native CLI's
 * default workspace directory.
 */
function graphUsesWorkspace(graph: HydratedGraphData): boolean {
  for (const node of graph.nodes) {
    const type = typeof node.type === "string" ? node.type : "";
    if (!type) continue;
    if (WORKSPACE_NODE_EXACT.has(type)) {
      return true;
    }
    for (const prefix of WORKSPACE_NODE_PREFIXES) {
      if (type.startsWith(prefix)) {
        return true;
      }
    }
    const dot = type.lastIndexOf(".");
    const leaf = dot >= 0 ? type.slice(dot + 1) : type;
    if (WORKSPACE_LEAF_PATTERN.test(leaf)) {
      return true;
    }
  }
  return false;
}

function isPostgresConfigured(env: NodeJS.ProcessEnv): boolean {
  if (env === process.env) {
    return Boolean(getPostgresDatabaseUrl());
  }
  const raw = env["DATABASE_URL"]?.trim() ?? "";
  return /^postgres(?:ql)?:\/\//i.test(raw);
}

/**
 * Evaluate static eligibility before invoking `nodetool-graph-runner run --check-only`.
 */
export function evaluateNativeGraphEligibility(
  input: NativeGraphEligibilityInput
): NativeGraphEligibilityResult {
  const env = input.env ?? process.env;
  const rawOverride = env["NODETOOL_NATIVE_GRAPH_RUNNER"]?.trim().toLowerCase();
  if (rawOverride === "0" || rawOverride === "false") {
    return { eligible: false, reason: "disabled_by_env" };
  }
  const forcedOn = rawOverride === "1" || rawOverride === "true";
  if (!forcedOn) {
    if (
      isSharedServer(env) ||
      env["ENFORCE_AUTH"]?.trim().toLowerCase() === "true"
    ) {
      return { eligible: false, reason: "shared_server" };
    }
    if (isPostgresConfigured(env)) {
      return { eligible: false, reason: "postgres_server" };
    }
    if (input.appSession != null) {
      return { eligible: false, reason: "app_session" };
    }
  }

  const adapter = input.adapter ?? DEFAULT_ADAPTER;
  const locatorOptions: GraphRunnerLocatorOptions = {
    ...input.locatorOptions,
    locatorOptions: {
      ...input.locatorOptions?.locatorOptions,
      env: input.locatorOptions?.locatorOptions?.env ?? env
    }
  };
  const runtimePaths = adapter.resolveRuntime(locatorOptions);
  if (runtimePaths.binary === null || runtimePaths.guestBundle === null) {
    return { eligible: false, reason: "runner_unavailable" };
  }

  if (input.supervise === true) {
    return { eligible: false, reason: "supervisor_requested" };
  }
  if (input.context.hasProviderResolver) {
    return { eligible: false, reason: "custom_provider_resolver" };
  }
  if (input.workspace !== null && input.workspace.localDir === null) {
    return { eligible: false, reason: "virtual_workspace" };
  }
  if (input.workspace === null && graphUsesWorkspace(input.graph)) {
    return { eligible: false, reason: "no_workspace" };
  }
  if (
    input.hasUiToolCallbacks === true ||
    graphUsesUiToolCallbacks(input.graph)
  ) {
    return { eligible: false, reason: "ui_tool_callbacks" };
  }
  if (graphHasExternalStreamingInputNodes(input.graph)) {
    return { eligible: false, reason: "streaming_input_node" };
  }

  return {
    eligible: true,
    runtimePaths: {
      binary: runtimePaths.binary,
      guestBundle: runtimePaths.guestBundle
    }
  };
}

interface ResolvedPythonWorkerConfig {
  readonly pythonWorkerUrl?: string;
  readonly pythonWorkerToken?: string;
  readonly pythonWorkerCmd?: string;
}

async function readFirstSetting(
  context: ProcessingContext,
  keys: readonly string[],
  signal?: AbortSignal
): Promise<string | undefined> {
  if (typeof context.getSetting !== "function") return undefined;
  for (const key of keys) {
    assertNotAborted(signal);
    try {
      const value = await raceWithAbort(context.getSetting(key), signal);
      assertNotAborted(signal);
      const trimmed = typeof value === "string" ? value.trim() : "";
      if (trimmed.length > 0) {
        return trimmed;
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw err;
      }
      // Best-effort setting lookup; fall through to next candidate key.
    }
  }
  return undefined;
}

async function readFirstSecret(
  context: ProcessingContext,
  keys: readonly string[],
  signal?: AbortSignal
): Promise<string | undefined> {
  for (const key of keys) {
    assertNotAborted(signal);
    try {
      const value = await raceWithAbort(context.getSecret(key), signal);
      assertNotAborted(signal);
      const trimmed = typeof value === "string" ? value.trim() : "";
      if (trimmed.length > 0) {
        return trimmed;
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw err;
      }
      // Best-effort secret lookup; fall through to next candidate key.
    }
  }
  return undefined;
}

async function resolvePythonWorkerConfig(
  context: ProcessingContext,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<ResolvedPythonWorkerConfig> {
  assertNotAborted(signal);
  const envUrl =
    env["NODETOOL_PYTHON_WORKER_URL"]?.trim() ||
    env["NODETOOL_WORKER_URL"]?.trim() ||
    undefined;
  const envToken =
    env["NODETOOL_PYTHON_WORKER_TOKEN"]?.trim() ||
    env["NODETOOL_WORKER_TOKEN"]?.trim() ||
    undefined;
  const envCmd = env["NODETOOL_PYTHON_BRIDGE_CMD"]?.trim() || undefined;

  const pythonWorkerUrl =
    envUrl ??
    (await readFirstSetting(
      context,
      ["NODETOOL_PYTHON_WORKER_URL", "python_worker_url"],
      signal
    ));
  const pythonWorkerToken =
    envToken ??
    (await readFirstSecret(
      context,
      ["NODETOOL_PYTHON_WORKER_TOKEN", "python_worker_token"],
      signal
    )) ??
    (await readFirstSetting(
      context,
      ["NODETOOL_PYTHON_WORKER_TOKEN", "python_worker_token"],
      signal
    ));
  const pythonWorkerCmd =
    envCmd ??
    (!isSharedServer(env)
      ? await readFirstSetting(
          context,
          ["NODETOOL_PYTHON_BRIDGE_CMD", "python_worker_cmd"],
          signal
        )
      : undefined);

  return {
    ...(pythonWorkerUrl !== undefined && { pythonWorkerUrl }),
    ...(pythonWorkerToken !== undefined && { pythonWorkerToken }),
    ...(pythonWorkerCmd !== undefined && { pythonWorkerCmd })
  };
}

async function collectUserSecretsForNativeRun(
  context: ProcessingContext,
  userId: string,
  signal?: AbortSignal
): Promise<Record<string, string> | undefined> {
  assertNotAborted(signal);
  const listSecretKeys = resolveSessionModelInterfaces(userId).listSecretKeys;
  if (!listSecretKeys) {
    return undefined;
  }
  let keys: string[];
  try {
    keys = await raceWithAbort(listSecretKeys({ userId }), signal);
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      throw err;
    }
    // DB-free or test contexts without a secret table run without staged secrets.
    return undefined;
  }
  assertNotAborted(signal);
  if (!Array.isArray(keys) || keys.length === 0) {
    return undefined;
  }
  const secrets: Record<string, string> = {};
  for (const key of keys) {
    assertNotAborted(signal);
    if (typeof key !== "string" || key.length === 0) continue;
    try {
      const value = await raceWithAbort(context.getSecret(key), signal);
      assertNotAborted(signal);
      if (typeof value === "string" && value.length > 0) {
        secrets[key] = value;
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw err;
      }
      // Skip individual unreadable secret keys instead of failing the run.
    }
  }
  assertNotAborted(signal);
  return Object.keys(secrets).length > 0 ? secrets : undefined;
}

interface ResolvedNativeGrants {
  readonly dataDir?: string;
  readonly noDaemon?: boolean;
  readonly sqliteDir?: string;
  readonly workspaceDir?: string;
  readonly assetDir?: string;
  readonly allowHttp: boolean;
  readonly media: boolean;
  readonly pythonWorkerUrl?: string;
  readonly pythonWorkerToken?: string;
  readonly pythonWorkerCmd?: string;
}

async function resolveNativeRunnerGrants(
  context: ProcessingContext,
  workspace: Workspace | null,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<ResolvedNativeGrants> {
  assertNotAborted(signal);
  const useDaemon = isDaemonDb() && env["NODETOOL_DAEMON"] !== "0";
  let dataDir: string | undefined;
  let noDaemon: boolean | undefined;
  let sqliteDir: string | undefined;

  if (useDaemon) {
    dataDir = getDbDir(env);
  } else {
    noDaemon = true;
    try {
      const dbPath = getDefaultDbPath(env);
      if (dbPath && dbPath !== ":memory:") {
        const candidateSqliteDir = join(getNodetoolDataDir(env), "sqlite");
        if (existsSync(candidateSqliteDir)) {
          sqliteDir = candidateSqliteDir;
        }
      }
    } catch {
      // Ignore path lookup errors when falling back to in-memory sqlite.
    }
  }

  let assetDir: string | undefined;
  try {
    assetDir = getDefaultAssetsPath();
  } catch {
    assetDir = undefined;
  }

  const pyWorker = await resolvePythonWorkerConfig(context, env, signal);
  assertNotAborted(signal);

  const grants: {
    dataDir?: string;
    noDaemon?: boolean;
    sqliteDir?: string;
    workspaceDir?: string;
    assetDir?: string;
    allowHttp: boolean;
    media: boolean;
    pythonWorkerUrl?: string;
    pythonWorkerToken?: string;
    pythonWorkerCmd?: string;
  } = {
    allowHttp: true,
    media: true,
    ...pyWorker
  };
  if (dataDir !== undefined) grants.dataDir = dataDir;
  if (noDaemon !== undefined) grants.noDaemon = noDaemon;
  if (sqliteDir !== undefined) grants.sqliteDir = sqliteDir;
  if (workspace?.localDir) grants.workspaceDir = workspace.localDir;
  if (assetDir !== undefined) grants.assetDir = assetDir;
  return grants;
}

function fileIdentityToken(filePath: string): string | null {
  try {
    const st = statSync(filePath);
    return `${st.size}:${st.mtimeMs}:${st.ino}`;
  } catch {
    return null;
  }
}

function buildCanRunCacheKey(
  binary: string,
  guestBundle: string,
  graph: HydratedGraphData,
  grants: ResolvedNativeGrants,
  env: NodeJS.ProcessEnv
): string {
  const nodeTypes = [
    ...new Set(
      graph.nodes
        .map((n) => (typeof n.type === "string" ? n.type : ""))
        .filter((t) => t.length > 0)
    )
  ].sort();
  return JSON.stringify({
    binary,
    binaryId: fileIdentityToken(binary),
    guestBundle,
    guestBundleId: fileIdentityToken(guestBundle),
    nodeTypes,
    dataDir: grants.dataDir ?? null,
    noDaemon: grants.noDaemon ?? false,
    daemonEnv: env["NODETOOL_DAEMON"] ?? null,
    sqliteDir: grants.sqliteDir ?? null,
    workspaceDir: grants.workspaceDir ?? null,
    assetDir: grants.assetDir ?? null,
    allowHttp: grants.allowHttp,
    media: grants.media,
    sidecarUrl: env["NODETOOL_SIDECAR_URL"]?.trim() || null,
    hasSidecarToken: Boolean(env["NODETOOL_SIDECAR_TOKEN"]?.trim()),
    fakeProviders: env["NODETOOL_FAKE_PROVIDERS"]?.trim() || null,
    pythonWorkerUrl: grants.pythonWorkerUrl ?? null,
    pythonWorkerCmd: grants.pythonWorkerCmd ?? null,
    hasPythonToken: Boolean(grants.pythonWorkerToken)
  });
}

function readCachedCanRun(key: string): CheckCanRunGraphResult | null {
  const entry = canRunCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    canRunCache.delete(key);
    return null;
  }
  return entry.result;
}

function writeCachedCanRun(key: string, result: CheckCanRunGraphResult): void {
  if (canRunCache.size >= CAN_RUN_CACHE_MAX_ENTRIES) {
    const oldest = canRunCache.keys().next().value;
    if (oldest !== undefined) {
      canRunCache.delete(oldest);
    }
  }
  const ttlMs = result.canRun
    ? CAN_RUN_CACHE_TTL_MS
    : CAN_RUN_NEGATIVE_CACHE_TTL_MS;
  canRunCache.set(key, {
    result,
    expiresAt: Date.now() + ttlMs
  });
}

async function probeCanRunDeduplicated(
  cacheKey: string,
  signal: AbortSignal | undefined,
  runProbe: (probeSignal: AbortSignal) => Promise<CheckCanRunGraphResult>
): Promise<CheckCanRunGraphResult> {
  const cached = readCachedCanRun(cacheKey);
  if (cached !== null) {
    return cached;
  }
  assertNotAborted(signal);

  let entry = inFlightCanRun.get(cacheKey);
  if (!entry) {
    const controller = new AbortController();
    const promise = (async (): Promise<CheckCanRunGraphResult> => {
      const releaseSlot = await acquireProbeSlot(controller.signal);
      try {
        const res = await runProbe(controller.signal);
        writeCachedCanRun(cacheKey, res);
        return res;
      } finally {
        releaseSlot();
      }
    })().finally(() => {
      if (inFlightCanRun.get(cacheKey)?.promise === promise) {
        inFlightCanRun.delete(cacheKey);
      }
    });
    // Avoid unhandled rejection if all waiters abort before the probe settles.
    void promise.catch(() => {});
    entry = {
      controller,
      promise,
      waiters: 0
    };
    inFlightCanRun.set(cacheKey, entry);
  }

  entry.waiters += 1;
  let decremented = false;
  const releaseWaiter = (cancelled: boolean): void => {
    if (decremented) return;
    decremented = true;
    entry.waiters = Math.max(0, entry.waiters - 1);
    if (cancelled && entry.waiters === 0) {
      entry.controller.abort();
    }
  };

  if (!signal) {
    try {
      return await entry.promise;
    } finally {
      releaseWaiter(false);
    }
  }

  if (signal.aborted) {
    releaseWaiter(true);
    throw createAbortError();
  }

  return new Promise<CheckCanRunGraphResult>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      releaseWaiter(true);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    entry.promise.then(
      (res) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        releaseWaiter(false);
        resolve(res);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        releaseWaiter(false);
        reject(err);
      }
    );
  });
}

function buildNodeInfoMap(
  graph: HydratedGraphData
): Map<string, { name: string; type: string }> {
  const map = new Map<string, { name: string; type: string }>();
  for (const node of graph.nodes) {
    if (typeof node.id !== "string" || node.id.length === 0) continue;
    const name =
      typeof node.name === "string" && node.name.length > 0
        ? node.name
        : node.id;
    const type = typeof node.type === "string" ? node.type : "";
    map.set(node.id, { name, type });
  }
  return map;
}

function isReplaceableProgressMessage(
  msg: ProcessingMessage
): msg is Extract<ProcessingMessage, { type: "node_progress" }> {
  return (
    msg.type === "node_progress" &&
    typeof msg.node_id === "string" &&
    msg.node_id.length > 0 &&
    (msg.chunk === undefined || msg.chunk === "")
  );
}

/**
 * Bounded relay buffer bridging native child stdout to `ProcessingContext`.
 * Pauses child stdout above the high-water mark, coalesces replaceable numeric
 * `node_progress` frames per node while queued, and resumes once the WebSocket
 * relay loop drains below the low-water mark.
 */
class NativeMessageRelay {
  private readonly context: ProcessingContext;
  private readonly queue: ProcessingMessage[] = [];
  private readonly progressIndexByNode = new Map<string, number>();
  private outputControl: GraphRunnerOutputControl | null = null;
  private inContextCount = 0;
  private paused = false;
  private closed = false;

  constructor(context: ProcessingContext) {
    this.context = context;
  }

  attachOutputControl(control: GraphRunnerOutputControl): void {
    this.outputControl = control;
  }

  enqueue(msg: ProcessingMessage, control?: GraphRunnerOutputControl): void {
    if (control) {
      this.outputControl = control;
    }
    if (this.closed) {
      this.context.postMessage(msg);
      return;
    }
    if (
      typeof this.context.hasMessages === "function" &&
      !this.context.hasMessages()
    ) {
      this.inContextCount = 0;
    }

    if (this.queue.length === 0 && this.inContextCount < RELAY_HIGH_WATER) {
      this.inContextCount += 1;
      this.context.postMessage(msg);
      if (this.inContextCount >= RELAY_HIGH_WATER) {
        this.pauseChildOutput();
      }
      return;
    }

    if (isReplaceableProgressMessage(msg)) {
      const nodeId = String(msg.node_id);
      const existingIdx = this.progressIndexByNode.get(nodeId);
      if (existingIdx !== undefined && existingIdx < this.queue.length) {
        this.queue[existingIdx] = msg;
        return;
      }
      this.progressIndexByNode.set(nodeId, this.queue.length);
      this.queue.push(msg);
    } else {
      if (this.queue.length >= RELAY_MAX_QUEUED_MESSAGES) {
        // Evict the oldest replaceable progress frame first if at hard cap.
        const progressIdx = this.queue.findIndex((item) =>
          isReplaceableProgressMessage(item)
        );
        if (progressIdx >= 0) {
          this.queue.splice(progressIdx, 1);
          this.rebuildProgressIndex();
        }
      }
      this.queue.push(msg);
    }

    if (this.inContextCount + this.queue.length >= RELAY_HIGH_WATER) {
      this.pauseChildOutput();
    }
  }

  onDrained(drainedCount = 1): void {
    const count = Math.max(1, drainedCount);
    this.inContextCount = Math.max(0, this.inContextCount - count);
    if (
      typeof this.context.hasMessages === "function" &&
      !this.context.hasMessages()
    ) {
      this.inContextCount = 0;
    }

    while (this.queue.length > 0 && this.inContextCount < RELAY_HIGH_WATER) {
      const next = this.queue.shift();
      if (!next) break;
      this.inContextCount += 1;
      this.context.postMessage(next);
    }
    this.rebuildProgressIndex();

    if (
      this.paused &&
      this.inContextCount + this.queue.length <= RELAY_LOW_WATER
    ) {
      this.resumeChildOutput();
    }
  }

  flushAndResume(): void {
    this.closed = true;
    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      this.inContextCount += 1;
      this.context.postMessage(next);
    }
    this.progressIndexByNode.clear();
    this.resumeChildOutput();
  }

  private rebuildProgressIndex(): void {
    this.progressIndexByNode.clear();
    for (let i = 0; i < this.queue.length; i += 1) {
      const item = this.queue[i];
      if (item && isReplaceableProgressMessage(item)) {
        this.progressIndexByNode.set(String(item.node_id), i);
      }
    }
  }

  private pauseChildOutput(): void {
    if (!this.paused && this.outputControl) {
      this.paused = true;
      this.outputControl.pauseOutput();
    }
  }

  private resumeChildOutput(): void {
    if (this.paused && this.outputControl) {
      this.paused = false;
      this.outputControl.resumeOutput();
    }
  }
}

function normalizeRunnerMessage(
  raw: GraphRunnerMessage,
  opts: {
    jobId: string;
    workflowId: string | null;
    nodeInfoById: Map<string, { name: string; type: string }>;
    sensitiveValues: readonly string[];
  }
): ProcessingMessage | null {
  // Validate child-reported job_id before delivery so unexpected foreign job
  // identities cannot pollute the WebSocket delivery registry.
  const rawJobId = raw["job_id"];
  if (
    typeof rawJobId === "string" &&
    rawJobId.length > 0 &&
    rawJobId !== opts.jobId &&
    rawJobId !== "job"
  ) {
    log.warn("Dropping native runner message with unexpected job_id", {
      expectedJobId: opts.jobId,
      receivedJobId: redactSensitiveText(rawJobId, opts.sensitiveValues),
      type: raw.type
    });
    return null;
  }

  if (
    raw.type === "job_update" &&
    typeof raw["status"] === "string" &&
    TERMINAL_JOB_STATUSES.has(raw["status"])
  ) {
    // Terminal job_update is emitted once by streamJobMessages after all
    // node/output frames drain and executePromise settles with final outputs
    // and captured terminal metadata (validation_issues, error_code, etc.).
    return null;
  }

  const msg = sanitizeDiagnosticMessage(
    raw as Record<string, unknown>,
    opts.sensitiveValues
  );
  // Stamp authoritative WebSocket job and workflow identities unconditionally
  // so inline runs (`workflowId === null`) never leak the CLI's default `"wf"`.
  msg["job_id"] = opts.jobId;
  msg["workflow_id"] = opts.workflowId;

  const nodeId = isString(msg["node_id"]) ? msg["node_id"] : "";
  const nodeInfo = nodeId ? opts.nodeInfoById.get(nodeId) : undefined;

  if (msg["type"] === "node_update") {
    if (!isString(msg["node_name"]) || msg["node_name"].length === 0) {
      msg["node_name"] = nodeInfo?.name ?? (nodeId || "node");
    }
    if (!isString(msg["node_type"])) {
      msg["node_type"] = nodeInfo?.type ?? "";
    }
  } else if (msg["type"] === "output_update") {
    if (!isString(msg["node_name"]) || msg["node_name"].length === 0) {
      msg["node_name"] = nodeInfo?.name ?? (nodeId || "output");
    }
    if (!isString(msg["output_name"]) || msg["output_name"].length === 0) {
      msg["output_name"] = "output";
    }
    if (!isString(msg["output_type"]) || msg["output_type"].length === 0) {
      msg["output_type"] = "any";
    }
    if (!isRecord(msg["metadata"])) {
      msg["metadata"] = {};
    }
  } else if (msg["type"] === "generation_complete") {
    if (!isString(msg["node_name"]) || msg["node_name"].length === 0) {
      msg["node_name"] = nodeInfo?.name ?? (nodeId || "node");
    }
    if (!isString(msg["node_type"])) {
      msg["node_type"] = nodeInfo?.type ?? "";
    }
    if (!isRecord(msg["outputs"])) {
      msg["outputs"] = {};
    }
  }

  return msg as ProcessingMessage;
}

/**
 * Interactive workflow execution session backed by `nodetool-graph-runner`.
 */
export class NativeGraphSession implements ActiveJobSession {
  readonly jobId: string;
  readonly workflowId: string | null;
  readonly result: Promise<ActiveJobRunResult>;

  private readonly handle: GraphRunnerProcess;
  private readonly relay: NativeMessageRelay;
  private readonly knownNodeIds: ReadonlySet<string>;
  private _cancelReason: string | null = null;

  constructor(init: {
    jobId: string;
    workflowId: string | null;
    handle: GraphRunnerProcess;
    context: ProcessingContext;
    sensitiveValues: readonly string[];
    relay: NativeMessageRelay;
    knownNodeIds: ReadonlySet<string>;
    detachLedger: RunCostLedgerHandle | null;
  }) {
    this.jobId = init.jobId;
    this.workflowId = init.workflowId;
    this.handle = init.handle;
    this.relay = init.relay;
    this.knownNodeIds = init.knownNodeIds;
    this.relay.attachOutputControl({
      pauseOutput: () => init.handle.pauseOutput?.(),
      resumeOutput: () => init.handle.resumeOutput?.()
    });

    const settleTrace = async (
      status: "completed" | "failed" | "cancelled",
      error?: string | null
    ): Promise<void> => {
      try {
        await settleRegisteredRunTrace(
          init.context,
          status,
          error,
          undefined,
          { kind: "workflow", sourceId: init.jobId }
        );
      } catch (traceErr) {
        log.warn("settleRegisteredRunTrace threw", {
          jobId: this.jobId,
          error: redactSensitiveText(
            traceErr instanceof Error ? traceErr.message : String(traceErr),
            init.sensitiveValues
          )
        });
      }
    };

    const cleanupScratch = async (): Promise<void> => {
      try {
        await init.context.workspace?.cleanupScratch?.();
      } catch (err) {
        log.warn("Workspace scratch cleanup failed", {
          jobId: this.jobId,
          error: redactSensitiveText(
            err instanceof Error ? err.message : String(err),
            init.sensitiveValues
          )
        });
      }
      try {
        await init.context.cleanupHostScratch();
      } catch (err) {
        log.warn("Host scratch cleanup failed", {
          jobId: this.jobId,
          error: redactSensitiveText(
            err instanceof Error ? err.message : String(err),
            init.sensitiveValues
          )
        });
      }
    };

    const settleLedger = async (): Promise<void> => {
      if (!init.detachLedger) return;
      try {
        await init.detachLedger.settled();
      } catch (err) {
        log.warn("Cost ledger settlement failed", {
          jobId: this.jobId,
          error: redactSensitiveText(
            err instanceof Error ? err.message : String(err),
            init.sensitiveValues
          )
        });
      } finally {
        init.detachLedger();
      }
    };

    this.result = init.handle.result
      .then(
        async (res): Promise<ActiveJobRunResult> => {
          this.relay.flushAndResume();
          const error =
            res.error !== null && res.error.length > 0
              ? redactSensitiveText(res.error, init.sensitiveValues)
              : undefined;
          const validationIssues = res.validationIssues?.map((issue) => ({
            ...issue,
            message: redactSensitiveText(issue.message, init.sensitiveValues)
          }));
          const errorCode =
            typeof res.errorCode === "string" && res.errorCode.length > 0
              ? res.errorCode
              : undefined;
          const missingPack = res.missingPack ?? undefined;
          await settleTrace(res.status, error);
          return {
            status: res.status,
            ...(error !== undefined && { error }),
            ...(errorCode !== undefined && { errorCode }),
            ...(validationIssues !== undefined &&
              validationIssues.length > 0 && { validationIssues }),
            ...(missingPack !== undefined && { missingPack }),
            outputs: res.outputs
          };
        },
        async (err: unknown): Promise<ActiveJobRunResult> => {
          this.relay.flushAndResume();
          if (err instanceof GraphRunnerError && err.code === "cancelled") {
            await settleTrace("cancelled", null);
            return { status: "cancelled" };
          }
          const rawMessage =
            err instanceof Error ? err.message : String(err);
          const message = redactSensitiveText(rawMessage, init.sensitiveValues);
          await settleTrace("failed", message);
          return {
            status: "failed",
            error: message
          };
        }
      )
      .finally(async () => {
        this.relay.flushAndResume();
        await settleLedger();
        await cleanupScratch();
      });
  }

  get cancelReason(): string | null {
    return this._cancelReason;
  }

  cancel(reason?: string): void {
    this._cancelReason = reason ?? this._cancelReason ?? "cancelled";
    this.relay.flushAndResume();
    void this.handle.cancel();
  }

  async pushInput(): Promise<void> {
    log.warn("pushInput called on NativeGraphSession (unsupported)", {
      jobId: this.jobId
    });
  }

  finishInputStream(): void {
    log.warn("finishInputStream called on NativeGraphSession (unsupported)", {
      jobId: this.jobId
    });
  }

  updateNodeProperties(
    nodeId: string,
    properties: Record<string, unknown>
  ): UpdateNodePropertiesResult {
    if (!this.knownNodeIds.has(nodeId)) {
      return { applied: false, queued: false };
    }
    const queued = this.handle.updateNodeProperties(nodeId, properties);
    // Native --control-stdin does not yet emit request-correlated application
    // acknowledgements, so distinguish queued from synchronously applied.
    return { applied: false, queued };
  }

  onMessageDrained(drainedCount = 1): void {
    this.relay.onDrained(drainedCount);
  }
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof GraphRunnerError && err.code === "cancelled") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

/**
 * Attempt to start a native `nodetool-graph-runner` session for an interactive
 * local workflow run. Returns `null` when the run should fall back to the
 * TypeScript `ExecutionSession`.
 */
export async function tryCreateNativeGraphSession(
  options: TryCreateNativeGraphSessionOptions
): Promise<NativeGraphSession | null> {
  const env = options.env ?? process.env;
  const adapter = options.adapter ?? DEFAULT_ADAPTER;
  const eligibility = evaluateNativeGraphEligibility({
    graph: options.graph,
    context: options.context,
    workspace: options.workspace,
    supervise: options.supervise,
    appSession: options.appSession,
    hasUiToolCallbacks: options.hasUiToolCallbacks,
    env,
    locatorOptions: options.locatorOptions,
    adapter
  });
  if (!eligibility.eligible) {
    return null;
  }

  assertNotAborted(options.signal);

  const grants = await resolveNativeRunnerGrants(
    options.context,
    options.workspace,
    env,
    options.signal
  );
  assertNotAborted(options.signal);

  const baseSensitiveValues = collectSensitiveValues(
    {
      pythonWorkerToken: grants.pythonWorkerToken,
      extraValues:
        typeof options.context.getResolvedSecretValues === "function"
          ? options.context.getResolvedSecretValues()
          : undefined
    },
    env
  );

  const cacheKey = buildCanRunCacheKey(
    eligibility.runtimePaths.binary,
    eligibility.runtimePaths.guestBundle,
    options.graph,
    grants,
    env
  );

  let canRunResult: CheckCanRunGraphResult;
  try {
    canRunResult = await probeCanRunDeduplicated(
      cacheKey,
      options.signal,
      (probeSignal) =>
        adapter.checkCanRun({
          binary: eligibility.runtimePaths.binary,
          guestBundle: eligibility.runtimePaths.guestBundle,
          locatorOptions: {
            ...options.locatorOptions?.locatorOptions,
            env: options.locatorOptions?.locatorOptions?.env ?? env
          },
          graph: { nodes: options.graph.nodes, edges: options.graph.edges },
          userId: options.userId,
          ...grants,
          env,
          signal: probeSignal,
          timeoutMs: CAN_RUN_CHECK_TIMEOUT_MS,
          onCleanupError: (cleanupErr) => {
            log.warn("Native graph-runner probe staged cleanup failed", {
              jobId: options.jobId,
              error: redactSensitiveText(
                cleanupErr.message,
                baseSensitiveValues
              )
            });
          }
        })
    );
  } catch (err) {
    if (options.signal?.aborted || isAbortError(err)) {
      throw err;
    }
    log.warn("Native graph-runner check-only failed; falling back to TS runner", {
      jobId: options.jobId,
      error: redactSensitiveText(
        err instanceof Error ? err.message : String(err),
        baseSensitiveValues
      )
    });
    return null;
  }

  if (!canRunResult.canRun) {
    log.debug("Graph ineligible for native graph-runner; falling back to TS runner", {
      jobId: options.jobId,
      reason: redactSensitiveText(canRunResult.reason, baseSensitiveValues)
    });
    return null;
  }

  assertNotAborted(options.signal);

  const secrets = await collectUserSecretsForNativeRun(
    options.context,
    options.userId,
    options.signal
  );
  assertNotAborted(options.signal);

  const sensitiveValues = collectSensitiveValues(
    {
      secrets,
      pythonWorkerToken: grants.pythonWorkerToken,
      extraValues:
        typeof options.context.getResolvedSecretValues === "function"
          ? options.context.getResolvedSecretValues()
          : undefined
    },
    env
  );
  const nodeInfoById = buildNodeInfoMap(options.graph);
  const knownNodeIds = new Set<string>(nodeInfoById.keys());
  const relay = new NativeMessageRelay(options.context);

  const detachLedger: RunCostLedgerHandle | null =
    typeof options.context.addMessageListener === "function"
      ? attachRunCostLedger(options.context, {
          userId: options.userId,
          appRunContext: options.context.appRunContext ?? undefined,
          workflowId: options.workflowId,
          projectId: options.projectId ?? null,
          documentId: null,
          nodeType: nodeTypeLookup(options.graph.nodes),
          resolveSecret: (key) => options.context.getSecret(key)
        })
      : null;

  const cleanupStartupLedger = async (): Promise<void> => {
    if (!detachLedger) return;
    try {
      await detachLedger.settled();
    } finally {
      detachLedger();
    }
  };

  const runOptions: {
    binary: string;
    guestBundle: string;
    locatorOptions: GraphRunnerLocatorOptions["locatorOptions"];
    graph: Record<string, unknown>;
    secrets?: Record<string, string>;
    params: Record<string, unknown>;
    triggerEvent?: GraphRunnerTriggerEvent;
    jobId: string;
    workflowId?: string;
    projectId?: string;
    userId: string;
    dataDir?: string;
    noDaemon?: boolean;
    sqliteDir?: string;
    workspaceDir?: string;
    assetDir?: string;
    allowHttp: boolean;
    media: boolean;
    pythonWorkerUrl?: string;
    pythonWorkerToken?: string;
    pythonWorkerCmd?: string;
    jobSummary: boolean;
    controlStdin: boolean;
    exitOnStdinClose: boolean;
    strictProtocol: boolean;
    retainMessages: boolean;
    signal?: AbortSignal;
    env: NodeJS.ProcessEnv;
    onMessage: (
      rawMsg: GraphRunnerMessage,
      control?: GraphRunnerOutputControl
    ) => void;
    onStderrLine: (line: string) => void;
    onCleanupError: (error: Error) => void;
  } = {
    binary: eligibility.runtimePaths.binary,
    guestBundle: eligibility.runtimePaths.guestBundle,
    locatorOptions: {
      ...options.locatorOptions?.locatorOptions,
      env: options.locatorOptions?.locatorOptions?.env ?? env
    },
    graph: { nodes: options.graph.nodes, edges: options.graph.edges },
    params: options.params,
    jobId: options.jobId,
    userId: options.userId,
    ...grants,
    jobSummary: true,
    controlStdin: true,
    exitOnStdinClose: true,
    strictProtocol: true,
    retainMessages: false,
    env,
    onMessage: (rawMsg, control) => {
      const normalized = normalizeRunnerMessage(rawMsg, {
        jobId: options.jobId,
        workflowId: options.workflowId,
        nodeInfoById,
        sensitiveValues
      });
      if (normalized !== null) {
        relay.enqueue(normalized, control);
      }
    },
    onStderrLine: (line) => {
      const redacted = redactSensitiveText(line, sensitiveValues);
      if (redacted.trim().length > 0) {
        log.debug("nodetool-graph-runner stderr", {
          jobId: options.jobId,
          line: redacted
        });
      }
    },
    onCleanupError: (cleanupErr) => {
      log.warn("Native graph-runner staged cleanup failed", {
        jobId: options.jobId,
        error: redactSensitiveText(cleanupErr.message, sensitiveValues)
      });
    }
  };
  if (secrets !== undefined) runOptions.secrets = secrets;
  if (options.triggerEvent) runOptions.triggerEvent = options.triggerEvent;
  if (options.workflowId) runOptions.workflowId = options.workflowId;
  if (options.projectId) runOptions.projectId = options.projectId;
  if (options.signal) runOptions.signal = options.signal;

  if (options.signal?.aborted) {
    await cleanupStartupLedger();
    throw createAbortError();
  }

  let handle: GraphRunnerProcess;
  try {
    handle = await adapter.startRun(runOptions);
  } catch (err) {
    await cleanupStartupLedger();
    if (options.signal?.aborted || isAbortError(err)) {
      throw err;
    }
    log.warn("Failed to start native graph-runner; falling back to TS runner", {
      jobId: options.jobId,
      error: redactSensitiveText(
        err instanceof Error ? err.message : String(err),
        sensitiveValues
      )
    });
    return null;
  }

  if (options.signal?.aborted) {
    relay.flushAndResume();
    void handle.cancel();
    await cleanupStartupLedger();
    throw createAbortError();
  }

  log.info("Routing interactive workflow run to native graph-runner", {
    jobId: options.jobId,
    workflowId: options.workflowId
  });

  return new NativeGraphSession({
    jobId: options.jobId,
    workflowId: options.workflowId,
    handle,
    context: options.context,
    sensitiveValues,
    relay,
    knownNodeIds,
    detachLedger
  });
}
