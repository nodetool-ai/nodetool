/**
 * Interactive local execution session backed by `nodetool-graph-runner`.
 *
 * Routes eligible desktop and local-web workflow runs to the native C++ graph
 * runner over NDJSON stdout + `--control-stdin`, while falling back cleanly to
 * the TypeScript `WorkflowRunner` (`ExecutionSession`) whenever the runner is
 * disabled, unavailable, or `run --check-only` reports `can_run: false`.
 */

import { existsSync } from "node:fs";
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
import { settleRegisteredRunTrace } from "@nodetool-ai/execution";
import { isDaemonDb } from "@nodetool-ai/models";
import {
  checkCanRunGraph,
  GraphRunnerError,
  isGraphRunnerAvailable,
  resolveGraphRunnerRuntime,
  startGraphRun,
  type CheckCanRunGraphOptions,
  type CheckCanRunGraphResult,
  type GraphRunnerLocatorOptions,
  type GraphRunnerMessage,
  type GraphRunnerProcess,
  type GraphRunnerRunOptions,
  type GraphRunnerRuntimePaths,
  type GraphRunnerTriggerEvent
} from "@nodetool-ai/native-runtime";
import type {
  HydratedGraphData,
  ProcessingMessage
} from "@nodetool-ai/protocol";
import type { ProcessingContext, Workspace } from "@nodetool-ai/runtime";
import { isRecord, isString } from "../lib/wire-values.js";
import { resolveSessionModelInterfaces } from "./model-interfaces.js";

const log = createLogger("nodetool.websocket.native-graph-session");

const CAN_RUN_CACHE_MAX_ENTRIES = 256;
const CAN_RUN_CACHE_TTL_MS = 60_000;
const CAN_RUN_CHECK_TIMEOUT_MS = 15_000;
const TERMINAL_JOB_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "error"
]);

export interface ActiveJobRunResult {
  status: "completed" | "failed" | "cancelled";
  error?: string;
  outputs?: Record<string, unknown[]>;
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
  ): boolean;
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

const canRunCache = new Map<string, CanRunCacheEntry>();

/** Clear the in-process `can-run` capability cache (intended for tests). */
export function clearNativeCanRunCache(): void {
  canRunCache.clear();
}

/** Return true when both `nodetool-graph-runner` and its guest bundle are discoverable. */
export function isNativeGraphRunnerAvailable(
  options?: GraphRunnerLocatorOptions
): boolean {
  return isGraphRunnerAvailable(options);
}

function collectSensitiveValues(
  secrets: Readonly<Record<string, string>> | undefined,
  pythonWorkerToken: string | undefined
): string[] {
  const unique = new Set<string>();
  const add = (value: string | undefined): void => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length > 0) unique.add(trimmed);
    if (value.length > 0 && value !== trimmed) unique.add(value);
  };
  add(pythonWorkerToken);
  if (secrets) {
    for (const value of Object.values(secrets)) {
      add(value);
    }
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

export function redactSensitiveText(
  text: string,
  sensitiveValues: readonly string[]
): string {
  if (!text || sensitiveValues.length === 0) {
    return text;
  }
  let out = text;
  for (const secret of sensitiveValues) {
    if (secret.length > 0 && out.includes(secret)) {
      out = out.replaceAll(secret, "[REDACTED]");
    }
  }
  return out;
}

function redactMessageRecord(
  msg: Record<string, unknown>,
  sensitiveValues: readonly string[]
): Record<string, unknown> {
  if (sensitiveValues.length === 0) {
    return { ...msg };
  }
  const copy: Record<string, unknown> = { ...msg };
  for (const key of ["error", "traceback", "message", "content"] as const) {
    const val = copy[key];
    if (typeof val === "string" && val.length > 0) {
      copy[key] = redactSensitiveText(val, sensitiveValues);
    }
  }
  if (isRecord(copy["error_detail"])) {
    const detail = { ...copy["error_detail"] };
    if (typeof detail["message"] === "string") {
      detail["message"] = redactSensitiveText(
        detail["message"],
        sensitiveValues
      );
    }
    copy["error_detail"] = detail;
  }
  return copy;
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

function graphHasStreamingInputNodes(graph: HydratedGraphData): boolean {
  for (const node of graph.nodes) {
    if (node.is_streaming_input === true) {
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
  if (input.hasUiToolCallbacks === true || graphUsesUiToolCallbacks(input.graph)) {
    return { eligible: false, reason: "ui_tool_callbacks" };
  }
  if (graphHasStreamingInputNodes(input.graph)) {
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
  keys: readonly string[]
): Promise<string | undefined> {
  if (typeof context.getSetting !== "function") return undefined;
  for (const key of keys) {
    try {
      const value = await context.getSetting(key);
      const trimmed = typeof value === "string" ? value.trim() : "";
      if (trimmed.length > 0) {
        return trimmed;
      }
    } catch {
      // Best-effort setting lookup; fall through to next candidate key.
    }
  }
  return undefined;
}

async function readFirstSecret(
  context: ProcessingContext,
  keys: readonly string[]
): Promise<string | undefined> {
  for (const key of keys) {
    try {
      const value = await context.getSecret(key);
      const trimmed = typeof value === "string" ? value.trim() : "";
      if (trimmed.length > 0) {
        return trimmed;
      }
    } catch {
      // Best-effort secret lookup; fall through to next candidate key.
    }
  }
  return undefined;
}

async function resolvePythonWorkerConfig(
  context: ProcessingContext,
  env: NodeJS.ProcessEnv
): Promise<ResolvedPythonWorkerConfig> {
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
    (await readFirstSetting(context, [
      "NODETOOL_PYTHON_WORKER_URL",
      "python_worker_url"
    ]));
  const pythonWorkerToken =
    envToken ??
    (await readFirstSecret(context, [
      "NODETOOL_PYTHON_WORKER_TOKEN",
      "python_worker_token"
    ])) ??
    (await readFirstSetting(context, [
      "NODETOOL_PYTHON_WORKER_TOKEN",
      "python_worker_token"
    ]));
  const pythonWorkerCmd =
    envCmd ??
    (!isSharedServer(env)
      ? await readFirstSetting(context, [
          "NODETOOL_PYTHON_BRIDGE_CMD",
          "python_worker_cmd"
        ])
      : undefined);

  return {
    ...(pythonWorkerUrl !== undefined && { pythonWorkerUrl }),
    ...(pythonWorkerToken !== undefined && { pythonWorkerToken }),
    ...(pythonWorkerCmd !== undefined && { pythonWorkerCmd })
  };
}

async function collectUserSecretsForNativeRun(
  context: ProcessingContext,
  userId: string
): Promise<Record<string, string> | undefined> {
  const listSecretKeys = resolveSessionModelInterfaces(userId).listSecretKeys;
  if (!listSecretKeys) {
    return undefined;
  }
  let keys: string[];
  try {
    keys = await listSecretKeys({ userId });
  } catch {
    // DB-free or test contexts without a secret table run without staged secrets.
    return undefined;
  }
  if (!Array.isArray(keys) || keys.length === 0) {
    return undefined;
  }
  const secrets: Record<string, string> = {};
  for (const key of keys) {
    if (typeof key !== "string" || key.length === 0) continue;
    try {
      const value = await context.getSecret(key);
      if (typeof value === "string" && value.length > 0) {
        secrets[key] = value;
      }
    } catch {
      // Skip individual unreadable secret keys instead of failing the run.
    }
  }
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
  env: NodeJS.ProcessEnv
): Promise<ResolvedNativeGrants> {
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

  const pyWorker = await resolvePythonWorkerConfig(context, env);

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

function buildCanRunCacheKey(
  binary: string,
  guestBundle: string,
  graph: HydratedGraphData,
  grants: ResolvedNativeGrants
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
    guestBundle,
    nodeTypes,
    dataDir: grants.dataDir ?? null,
    noDaemon: grants.noDaemon ?? false,
    sqliteDir: grants.sqliteDir ?? null,
    workspaceDir: grants.workspaceDir ?? null,
    assetDir: grants.assetDir ?? null,
    allowHttp: grants.allowHttp,
    media: grants.media,
    hasPythonUrl: Boolean(grants.pythonWorkerUrl),
    hasPythonCmd: Boolean(grants.pythonWorkerCmd)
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
  canRunCache.set(key, {
    result,
    expiresAt: Date.now() + CAN_RUN_CACHE_TTL_MS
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

function normalizeRunnerMessage(
  raw: GraphRunnerMessage,
  opts: {
    jobId: string;
    workflowId: string | null;
    nodeInfoById: Map<string, { name: string; type: string }>;
    sensitiveValues: readonly string[];
  }
): ProcessingMessage | null {
  if (
    raw.type === "job_update" &&
    typeof raw["status"] === "string" &&
    TERMINAL_JOB_STATUSES.has(raw["status"])
  ) {
    // Terminal job_update is emitted once by streamJobMessages after all
    // node/output frames drain and executePromise settles with final outputs.
    return null;
  }

  const msg = redactMessageRecord(
    raw as Record<string, unknown>,
    opts.sensitiveValues
  );
  msg["job_id"] ??= opts.jobId;
  msg["workflow_id"] ??= opts.workflowId;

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
  private _cancelReason: string | null = null;

  constructor(init: {
    jobId: string;
    workflowId: string | null;
    handle: GraphRunnerProcess;
    context: ProcessingContext;
    sensitiveValues: readonly string[];
  }) {
    this.jobId = init.jobId;
    this.workflowId = init.workflowId;
    this.handle = init.handle;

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
        await init.context.cleanupHostScratch();
      } catch (err) {
        log.warn("Workspace scratch cleanup failed", {
          jobId: this.jobId,
          error: redactSensitiveText(
            err instanceof Error ? err.message : String(err),
            init.sensitiveValues
          )
        });
      }
    };

    this.result = init.handle.result
      .then(
        async (res): Promise<ActiveJobRunResult> => {
          const error =
            res.error !== null && res.error.length > 0
              ? redactSensitiveText(res.error, init.sensitiveValues)
              : undefined;
          await settleTrace(res.status, error);
          return {
            status: res.status,
            ...(error !== undefined && { error }),
            outputs: res.outputs
          };
        },
        async (err: unknown): Promise<ActiveJobRunResult> => {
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
      .finally(() => cleanupScratch());
  }

  get cancelReason(): string | null {
    return this._cancelReason;
  }

  cancel(reason?: string): void {
    this._cancelReason = reason ?? this._cancelReason ?? "cancelled";
    void this.handle.cancel();
  }

  async pushInput(): Promise<void> {
    // Graphs containing streaming input nodes route to ExecutionSession.
  }

  finishInputStream(): void {
    // Graphs containing streaming input nodes route to ExecutionSession.
  }

  updateNodeProperties(
    nodeId: string,
    properties: Record<string, unknown>
  ): boolean {
    return this.handle.updateNodeProperties(nodeId, properties);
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

  if (options.signal?.aborted) {
    const err = new Error("Job startup cancelled");
    err.name = "AbortError";
    throw err;
  }

  const grants = await resolveNativeRunnerGrants(
    options.context,
    options.workspace,
    env
  );
  const baseSensitiveValues = collectSensitiveValues(
    undefined,
    grants.pythonWorkerToken
  );

  const cacheKey = buildCanRunCacheKey(
    eligibility.runtimePaths.binary,
    eligibility.runtimePaths.guestBundle,
    options.graph,
    grants
  );

  let canRunResult = readCachedCanRun(cacheKey);
  if (canRunResult === null) {
    try {
      canRunResult = await adapter.checkCanRun({
        binary: eligibility.runtimePaths.binary,
        guestBundle: eligibility.runtimePaths.guestBundle,
        locatorOptions: {
          ...options.locatorOptions?.locatorOptions,
          env: options.locatorOptions?.locatorOptions?.env ?? env
        },
        graph: options.graph as unknown as Record<string, unknown>,
        userId: options.userId,
        ...grants,
        env,
        signal: options.signal,
        timeoutMs: CAN_RUN_CHECK_TIMEOUT_MS
      });
      writeCachedCanRun(cacheKey, canRunResult);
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
  }

  if (!canRunResult.canRun) {
    log.debug("Graph ineligible for native graph-runner; falling back to TS runner", {
      jobId: options.jobId,
      reason: redactSensitiveText(canRunResult.reason, baseSensitiveValues)
    });
    return null;
  }

  if (options.signal?.aborted) {
    const err = new Error("Job startup cancelled");
    err.name = "AbortError";
    throw err;
  }

  const secrets = await collectUserSecretsForNativeRun(
    options.context,
    options.userId
  );
  const sensitiveValues = collectSensitiveValues(
    secrets,
    grants.pythonWorkerToken
  );
  const nodeInfoById = buildNodeInfoMap(options.graph);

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
    retainMessages: boolean;
    env: NodeJS.ProcessEnv;
    onMessage: (rawMsg: GraphRunnerMessage) => void;
    onStderrLine: (line: string) => void;
  } = {
    binary: eligibility.runtimePaths.binary,
    guestBundle: eligibility.runtimePaths.guestBundle,
    locatorOptions: {
      ...options.locatorOptions?.locatorOptions,
      env: options.locatorOptions?.locatorOptions?.env ?? env
    },
    graph: options.graph as unknown as Record<string, unknown>,
    params: options.params,
    jobId: options.jobId,
    userId: options.userId,
    ...grants,
    jobSummary: true,
    controlStdin: true,
    exitOnStdinClose: true,
    retainMessages: false,
    env,
    onMessage: (rawMsg) => {
      const normalized = normalizeRunnerMessage(rawMsg, {
        jobId: options.jobId,
        workflowId: options.workflowId,
        nodeInfoById,
        sensitiveValues
      });
      if (normalized !== null) {
        options.context.postMessage(normalized);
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
    }
  };
  if (secrets !== undefined) runOptions.secrets = secrets;
  if (options.triggerEvent) runOptions.triggerEvent = options.triggerEvent;
  if (options.workflowId) runOptions.workflowId = options.workflowId;
  if (options.projectId) runOptions.projectId = options.projectId;

  let handle: GraphRunnerProcess;
  try {
    handle = await adapter.startRun(runOptions);
  } catch (err) {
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
    void handle.cancel();
    const err = new Error("Job startup cancelled");
    err.name = "AbortError";
    throw err;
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
    sensitiveValues
  });
}
