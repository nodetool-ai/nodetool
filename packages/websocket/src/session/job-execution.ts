import { drainMergedStreamFrames } from "../lib/stream-frame-coalesce.js";
import { ROOT_CONTEXT, propagation, trace, isSpanContextValid } from "@opentelemetry/api";
import { collapseComfyGraph, exposeComfyInterface, missingPackDetailsOf, type JobUpdate } from "@nodetool-ai/protocol";
import { getRegisteredRunTrace } from "@nodetool-ai/models";
import {
  ensureRunTraceTelemetry,
  openAppRunTrace,
  registerWorkflowRunTrace,
  settleRegisteredRunTrace
} from "@nodetool-ai/execution";
import {
  trackExecutionFinished,
  trackExecutionStarted
} from "../backend-analytics.js";
import { syncCustomProviderRegistry } from "../custom-providers.js";
/**
 * Everything between "run_job arrived" and "terminal status persisted": the
 * admission gates, the concurrency queue, run start-up, the message stream,
 * reconnect, cancel, and terminal-status persistence.
 *
 * Extracted from `WebSocketClientSession` (T3 of
 * docs/websocket-runner-refactor-plan.md). It knows the connection only
 * through {@link ClientSession}; what the seam does not carry arrives as
 * {@link JobExecutionDeps}.
 */
import { randomUUID } from "node:crypto";
import { operationTarget, parseInputStateKey } from "@nodetool-ai/app-runtime";
import { ApiErrorCode } from "../error-codes.js";
import { captureError } from "@nodetool-ai/error-trace-services";
import { admitAndReserveSpend, releaseSpend } from "../credit-gate.js";
import { admitQuota, quotaNeedsForGraph } from "../quota-gate.js";
import { JobConcurrencyQueue } from "../job-queue.js";
import {
  isBoolean,
  isFiniteNumber,
  isFunctionValue,
  isNonEmptyString,
  isNumber,
  isObjectLike,
  isRecord,
  isString
} from "../lib/wire-values.js";
import { Graph, withExplicitNodeFlags } from "@nodetool-ai/kernel";
import {
  ExecutionSession,
  isExecutionPreflightError,
  isUnitBilledCapability,
  priceGeneration,
  toRawGraphInput
} from "@nodetool-ai/execution";
import {
  graphNodeTitle,
  persistableOutputs,
  withoutInlineAssetBytes
} from "@nodetool-ai/execution/service";
import { createRunSupervisor } from "../run-supervisor.js";
import {
  jobRunRegistry,
  type JobRunExecutionHooks,
  type JobRunSession
} from "../job-run-registry.js";
import {
  Application,
  AppRunError,
  claimAppRun,
  ensureDefaultAppInstance,
  executeRawWrite,
  findAppRunByInvocation,
  getAppInstance,
  getAppRun,
  getDbType,
  Asset,
  Job,
  listApplicationVersions,
  invocationIdInUse,
  releasedApplicationRelease,
  releasedApplicationVersion,
  reconcileAppRunCost,
  reserveInvocation,
  reserveAppRun,
  setAppRunInputs,
  settleAppRun,
  updateAppRunEstimate,
  settleInvocation,
  withTransaction,
  Workflow
} from "@nodetool-ai/models";
import { getInstanceId } from "../lib/instance-id.js";
import { requestRemoteJobCancel } from "../job-control.js";
import {
  estimateWorkflowCost,
  nodeExpectedQuantity,
  type WorkflowCostEstimateDetail
} from "@nodetool-ai/node-sdk/cost-estimate";
import { extractPricingParams } from "@nodetool-ai/node-sdk/pricing-params";
import { getModelUnitPrice } from "@nodetool-ai/model-pricing";
import type { ProcessingContext, Workspace } from "@nodetool-ai/runtime";
import { applicationReleaseResponse } from "@nodetool-ai/protocol/api-schemas/applications.js";
import { appRunSnapshot } from "@nodetool-ai/protocol/api-schemas/app-runs.js";
import type {
  GraphData,
  HydratedGraphData,
  NodeDescriptor,
  ProviderCost,
  SupervisorRunOptions
} from "@nodetool-ai/protocol";
import { confineRunRequest, isRunRefusal } from "../lib/app-session-scope.js";
import { releaseBlockedReason } from "../lib/app-deployment-service.js";
import { autoSaveAssets, primaryTextOutputName } from "./asset-autosave.js";
import { createRuntimeContext } from "./model-interfaces.js";
import { createAppRunFold } from "./app-run-fold.js";
import {
  runExecutionPreflight,
  tryCreateNativeGraphSession,
  type ActiveJobRunResult,
  type ActiveJobSession
} from "./native-graph-session.js";
import { formatSanitizedError, sanitizeLargeText } from "./sanitize.js";
import { createLogger } from "@nodetool-ai/config";
import type { ClientSession } from "./client-session.js";

const log = createLogger("nodetool.websocket.runner");

const TERMINAL_JOB_STATUSES = ["completed", "failed", "cancelled", "error"];

/**
 * Latest in-process execution ownership token per `(userId, jobId)`. When a
 * replacement execution reopens an existing `jobId`, updating this map
 * immediately supersedes the previous execution so its asynchronous teardown
 * cannot overwrite the replacement's DB row or active-job entry.
 */
const currentExecutionTokenByJobKey = new Map<string, string>();

function executionOwnerKey(userId: string, jobId: string): string {
  return `${userId}\u0000${jobId}`;
}

async function updateCancelledJobCostOnly(
  jobId: string,
  measuredCost: number
): Promise<void> {
  const now = new Date().toISOString();
  const isPostgres = getDbType() === "postgres";
  const sql = isPostgres
    ? "UPDATE nodetool_jobs SET cost = $1, updated_at = $2 WHERE id = $3 AND status = 'cancelled'"
    : "UPDATE nodetool_jobs SET cost = ?, updated_at = ? WHERE id = ? AND status = 'cancelled'";
  await executeRawWrite(sql, [measuredCost, now, jobId]);
}

export interface RunJobRequest {
  job_id?: string;
  traceparent?: string;
  workflow_id?: string;
  /** Optional saved-workflow ETag guard; fails fast before execution on mismatch. */
  workflow_etag?: string | null;
  /** Allow this run to start even if its workflow already has a run in flight. */
  concurrent?: boolean;
  user_id?: string;
  auth_token?: string;
  /** Human-readable run title; persisted as the job name. */
  job_name?: string;
  params?: Record<string, unknown>;
  graph?: {
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
  };
  explicit_types?: boolean;
  /** SDK opt-in: completed job updates are terminal only when they carry result.outputs. */
  require_terminal_result?: boolean;
  /** Optional SDK fast-path relaxations. Missing/invalid values use current defaults. */
  execution_options?: {
    persistence?: "job" | "session";
    event_detail?: "full" | "outputs" | "terminal";
    asset_persistence?: "auto" | "temporary";
  };
  /**
   * Supervise this run (docs/workflow-supervisor-design.md). Off unless the
   * client asks: supervision sends failure context to a model, so nothing else
   * on the request implies it.
   */
  supervise?: boolean;
  /** Supervisor configuration. Ignored unless `supervise` is true. */
  supervisor?: SupervisorRunOptions | null;
  /** Internal monotonic timestamp captured when runJob accepts the request. */
  _accepted_at_ms?: number;
  settings?: Record<string, unknown>;
  /**
   * The mini app this run belongs to, when one started it. Present only for
   * app runs: the server checks the app's spend budget before creating the job
   * and settles the ledger row when the run finishes.
   */
  application_id?: string | null;
  app_run_id?: string;
  instance_id?: string;
  /** Released version the run executes against; absent for a draft run. */
  application_version?: number | null;
  /**
   * The app operation this run implements. Recorded on the ledger row so
   * per-operation governance reports come from real runs rather than being
   * inferred from workflow ids. Optional — a client that omits it still runs,
   * its rows just carry no operation.
   */
  operation_id?: string | null;
  /** Project captured when the run was accepted. */
  project_id?: string | null;
  /** Wake-up payload for a trigger-driven or test-fired run. */
  trigger_event?: {
    node_id: string;
    payload: unknown;
    input_id: string;
  } | null;
}

export interface RunJobExecutionOptions {
  persistence: "job" | "session";
  eventDetail: "full" | "outputs" | "terminal";
  assetPersistence: "auto" | "temporary";
}

export const DEFAULT_RUN_JOB_EXECUTION_OPTIONS: Readonly<RunJobExecutionOptions> =
  Object.freeze({
    persistence: "job",
    eventDetail: "full",
    assetPersistence: "auto"
  });

export function resolveRunJobExecutionOptions(
  value: RunJobRequest["execution_options"],
  sdkDefaults = false
): RunJobExecutionOptions {
  return {
    persistence: value?.persistence === "session" ? "session" : "job",
    eventDetail:
      value?.event_detail === "outputs" || value?.event_detail === "terminal"
        ? value.event_detail
        : "full",
    assetPersistence:
      value?.asset_persistence === "temporary" ||
      (value?.asset_persistence == null && sdkDefaults)
        ? "temporary"
        : "auto"
  };
}

export interface ActiveJob {
  jobId: string;
  workflowId: string | null;
  /** Unique per-execution ownership token guarding DB persistence and active-map cleanup. */
  runToken?: string;
  context: ProcessingContext;
  session: ActiveJobSession;
  graph: HydratedGraphData;
  finished: boolean;
  status: "running" | "completed" | "failed" | "cancelled";
  error?: string;
  requireTerminalResult: boolean;
  executionOptions: RunJobExecutionOptions;
  timings: {
    acceptedAt: number;
    queueMs: number;
    graphLoadedMs: number;
    graphHydratedMs: number;
    preRunMs: number;
    persistenceMs: number;
    kernelStartedAt: number;
  };
  streamTask?: Promise<void>;
  /**
   * The detachable session this run's frames are stamped and buffered into,
   * so a client that drops mid-run can replay what it missed. Absent for runs
   * this connection never registered (a chat-triggered workflow run).
   */
  runSession?: JobRunSession;
  /** Running sum of node-level provider charges (e.g. kie credits) for this run. */
  providerCostTotal?: number;
  /**
   * Ledger-priced generation spend, per node id, for `prediction` messages the
   * cost ledger prices against the model catalogs (Replicate, Gemini, OpenAI,
   * MiniMax, ElevenLabs). Kept per node so a node that also reports its own
   * `provider_cost` — the provider's own number, which wins — is not counted
   * twice, whichever message arrives first.
   */
  predictionCostByNode?: Map<string, number>;
  /** Node ids that reported a charge of their own on a completed `node_update`. */
  selfReportedCostNodeIds?: Set<string>;
  /** Mini app this run belongs to, when one started it. Drives budget settlement. */
  applicationId?: string | null;
  appRunFold?: ReturnType<typeof createAppRunFold>;
  finishAppTrace?: (status: "completed" | "failed" | "cancelled", error?: string | null, costUsd?: number | null) => Promise<void>;
}

export function createRelayActivityWaiter(
  context: Pick<ProcessingContext, "addMessageListener" | "hasMessages">,
  executionSettled: Promise<void>,
  abortSignal?: AbortSignal
): () => Promise<void> {
  let pending = context.hasMessages();
  let resolveWaiter: (() => void) | null = null;
  let disposed = false;

  const notify = (): void => {
    pending = true;
    const resolve = resolveWaiter;
    resolveWaiter = null;
    resolve?.();
  };

  const removeMessageListener = context.addMessageListener(notify);
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    removeMessageListener();
    abortSignal?.removeEventListener("abort", onAbort);
  };
  const settle = (): void => {
    notify();
    dispose();
  };
  const onAbort = (): void => settle();
  if (abortSignal?.aborted) {
    settle();
  } else {
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  }
  void executionSettled.then(settle, settle);

  return async (): Promise<void> => {
    if (pending) {
      pending = false;
      return;
    }
    await new Promise<void>((resolve) => {
      resolveWaiter = resolve;
    });
    pending = false;
  };
}

export interface SdkExecutionCapacitySnapshot {
  inFlightJobs: number;
  maxConcurrentJobs: number;
  queuedJobs: number;
  workflowInFlightJobs: number;
  maxConcurrentRunsForWorkflow: number;
  likelyQueued: boolean;
}

/** A workflow graph as it arrives on the wire, before hydration. */
export type RawGraphData = {
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
};

/** The shape `crypto.randomUUID()` produces, on either side of the wire. */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** What {@link JobExecutionManager} needs from the host beyond {@link ClientSession}. */
export interface JobExecutionDeps {
  /** Host hook run against the hydrated graph before the kernel starts. */
  beforeRunJob?: (graph: {
    nodes: ReadonlyArray<NodeDescriptor>;
  }) => Promise<void>;
  /** The per-client concurrency cap, resolved from settings by the host. */
  getMaxConcurrentJobs: () => Promise<number>;
  /** The per-workflow cap for runs that opt into concurrency. */
  getMaxConcurrentRunsPerWorkflow: () => Promise<number>;
  /** Cap used when the settings read fails; `drainQueue` must not block on it. */
  defaultMaxConcurrentJobs: number;
  /** Per-workflow cap used when the settings read fails. */
  defaultMaxConcurrentRunsPerWorkflow: number;
  /**
   * Raw socket delivery, bypassing the run-session interception `send` does.
   * A run session delivers into it, so routing back through `send` would loop.
   */
  sendToSocket: (message: Record<string, unknown>) => Promise<void>;
  /** Whether the socket is still usable — a dropped one settles the run instead. */
  isSocketConnected: () => boolean;
  /** Provider/model this connection falls back to. */
  defaults: { provider: string; model: string };
}

interface StartingJobHandle {
  jobId: string;
  workflowId: string | null;
  appRunId?: string;
  persistence: RunJobExecutionOptions["persistence"];
  controller: AbortController;
  cancelled: boolean;
  cancelNotified: boolean;
}

const jobManagersByUser = new Map<string, Set<JobExecutionManager>>();

export class JobExecutionManager {
  constructor(
    private readonly session: ClientSession,
    private readonly deps: JobExecutionDeps
  ) {}

  /**
   * The runs in flight on this connection. Private since T8's D2: chat's runs
   * and the suites that stage one go through the methods below, so every
   * mutation of the connection's slot accounting happens in this file.
   */
  private activeJobs = new Map<string, ActiveJob>();
  /**
   * Runs that arrived while {@link MAX_CONCURRENT_JOBS} runs were already in
   * flight. They start automatically (FIFO) as active jobs finish.
   */
  jobQueue = new JobConcurrencyQueue<RunJobRequest>();
  private dequeuedJobs = new Set<string>();
  private startingJobs = new Map<symbol, string | null>();
  private startingJobHandles = new Map<string, StartingJobHandle>();
  // The key stays with this particular submission, even when a client reuses a job id.
  private readonly spendKeys = new WeakMap<RunJobRequest | ActiveJob, string>();
  /**
   * Normalized graph resolved from `req.workflow_id` before admission gates run,
   * so cost estimation and execution see the same graph without mutating `req.graph`.
   */
  private readonly resolvedGraphs = new WeakMap<
    RunJobRequest,
    {
      nodes: Array<Record<string, unknown>>;
      edges: Array<Record<string, unknown>>;
    }
  >();
  private queuePersistence = new Map<string, Promise<void>>();

  /** Track only connections with work outside the running-job registry. */
  private updateUserJobManagers(): void {
    const userId = this.session.userId;
    if (userId === null) return;
    let managers = jobManagersByUser.get(userId);
    if (
      this.startingJobs.size > 0 ||
      this.jobQueue.size > 0 ||
      [...this.activeJobs.values()].some((job) => !job.runSession)
    ) {
      if (!managers) {
        managers = new Set();
        jobManagersByUser.set(userId, managers);
      }
      managers.add(this);
    } else if (managers) {
      managers.delete(this);
      if (managers.size === 0) jobManagersByUser.delete(userId);
    }
  }

  private userJobManagers(): Iterable<JobExecutionManager> {
    const userId = this.session.userId;
    return (userId === null ? undefined : jobManagersByUser.get(userId)) ?? [this];
  }

  private reserveSlot(req: RunJobRequest): () => boolean {
    const reservation = Symbol();
    this.startingJobs.set(reservation, req.workflow_id ?? null);
    this.updateUserJobManagers();
    return () => {
      if (!this.startingJobs.delete(reservation)) return false;
      this.updateUserJobManagers();
      return true;
    };
  }

  /**
   * WS slot accounting, for leak accounting: after every run finishes both
   * must be back to zero. Read by the reliability harness's ws-server driver,
   * whose `cleanup-leaks` invariant can only assert what it can measure.
   */
  get slotCounters(): { activeJobs: number; startingJobs: number } {
    return {
      activeJobs: this.activeJobs.size,
      startingJobs: this.startingJobs.size
    };
  }

  /** Ids of the runs in flight on this connection. Read for diagnostics. */
  activeJobIds(): string[] {
    return [...this.activeJobs.keys()];
  }

  /**
   * Register a run against this connection's slots. A chat turn that starts a
   * workflow shares the connection's concurrency accounting, so its run is
   * registered here rather than in a map of chat's own.
   */
  registerJob(jobId: string, active: ActiveJob): void {
    this.activeJobs.set(jobId, active);
    this.updateUserJobManagers();
  }

  /** Drop a run without draining the queue — the caller's `finally` does that. */
  dropJob(jobId: string, expectedActive?: ActiveJob): void {
    if (
      expectedActive !== undefined &&
      this.activeJobs.get(jobId) !== expectedActive
    ) {
      return;
    }
    this.activeJobs.delete(jobId);
    this.updateUserJobManagers();
  }

  /** Drop a run and start whatever was queued behind it. */
  releaseJob(jobId: string, expectedActive?: ActiveJob): void {
    this.dropJob(jobId, expectedActive);
    this.drainQueue();
  }

  /** The run registered under `jobId`, if it is still in flight. */
  getActiveJob(jobId: string): ActiveJob | undefined {
    return this.activeJobs.get(jobId);
  }

  /** Whether a run is registered under `jobId`. */
  hasActiveJob(jobId: string): boolean {
    return this.activeJobs.has(jobId);
  }

  /**
   * Job ids of runs still executing on a previous connection's runner that
   * THIS connection reattached to via `reconnect_job`. Client commands for
   * them (`cancel_job`, `stop`, `stream_input`, `end_input_stream`,
   * `update_node_properties`) are forwarded to the executing runner through
   * the session's hooks.
   *
   * Ids, not session objects: holding the session would pin its frame buffer
   * for this connection's whole life, defeating the registry's retention
   * drop. Resolved through the registry at every use, so a dropped session
   * simply resolves to null and its memory goes with it.
   */
  private adoptedJobIds = new Set<string>();
  /**
   * This connection's identity as a job-run delivery target. Separate object
   * from the host's chat delivery target so a job session's `detach(target)`
   * can never be confused with a chat session's — both guard on identity.
   */
  readonly jobDeliveryTarget = {
    deliver: (message: Record<string, unknown>): Promise<void> =>
      this.deps.sendToSocket(message)
  };

  inferOutputType(value: unknown): string {
    if (value === null || value === undefined) return "any";
    if (isString(value)) return "str";
    if (isNumber(value)) return Number.isInteger(value) ? "int" : "float";
    if (isBoolean(value)) return "bool";
    if (Array.isArray(value)) return "list";
    if (isObjectLike(value)) return "dict";
    return "any";
  }

  private resolveOutputNodeForKey(
    active: ActiveJob,
    outputKey: string
  ): { id: string; name: string } | null {
    let fallback: { id: string; name: string } | null = null;
    for (const raw of active.graph.nodes) {
      const node = raw as {
        id?: unknown;
        name?: unknown;
        type?: unknown;
        properties?: unknown;
      };
      const id = isString(node.id) ? node.id : null;
      if (!id) continue;
      const name = isString(node.name) ? node.name : id;
      const type = isString(node.type) ? node.type : "";
      // The runner keys an Output node's values by its `name` property.
      const properties = isObjectLike(node.properties)
        ? (node.properties as Record<string, unknown>)
        : {};
      const outputName = isString(properties.name) ? properties.name.trim() : "";
      if (outputName && outputName === outputKey) return { id, name: outputName };
      if (name === outputKey || id === outputKey) return { id, name };
      if (type === "nodetool.output.Output" && !fallback)
        fallback = { id, name };
    }
    return fallback;
  }

  private async sendOutputUpdates(
    active: ActiveJob,
    outputs: Record<string, unknown[]>
  ): Promise<void> {
    for (const [outputKey, values] of Object.entries(outputs)) {
      const nodeRef = this.resolveOutputNodeForKey(active, outputKey) ?? {
        id: outputKey,
        name: outputKey
      };
      const seq = Array.isArray(values) ? values : [];
      for (const rawValue of seq) {
        const value = await active.context.normalizeOutputValue(rawValue);
        await this.session.send({
          type: "output_update",
          node_id: nodeRef.id,
          node_name: nodeRef.name,
          output_name: "output",
          value,
          output_type: this.inferOutputType(value),
          metadata: {},
          workflow_id: active.workflowId,
          job_id: active.jobId
        });
      }
    }
  }

  private async normalizeFinalOutputs(
    active: ActiveJob,
    outputs: Record<string, unknown[]>
  ): Promise<Record<string, unknown[]>> {
    const normalized: Record<string, unknown[]> = {};
    for (const [outputKey, values] of Object.entries(outputs)) {
      normalized[outputKey] = [];
      for (const value of Array.isArray(values) ? values : []) {
        normalized[outputKey].push(
          await active.context.normalizeOutputValue(value)
        );
      }
    }
    return normalized;
  }

  /**
   * The resilient session a frame's `job_id` belongs to: one this connection
   * started, or one it adopted via `reconnect_job`.
   */
  resolveJobSession(jobId: unknown): JobRunSession | null {
    if (!isNonEmptyString(jobId)) return null;
    const active = this.activeJobs.get(jobId);
    if (active?.runSession) return active.runSession;
    if (!this.adoptedJobIds.has(jobId)) return null;
    // No user means no connect(), so this session can own no registered run.
    // "Nothing running" is the honest answer; main looked the job up under a
    // hardcoded "1", which could return another user's run.
    const userId = this.session.userId;
    if (userId === null) return null;
    return jobRunRegistry.get(userId, jobId);
  }

  /**
   * Where a client command for `jobId` should act: this connection's own
   * ExecutionSession, or — for a run this client reconnected to — the hooks
   * of the session whose runner still owns it. Null when nothing is running.
   */
  resolveJobControl(
    jobId: string
  ): { hooks: JobRunExecutionHooks; workflowId: string | null } | null {
    const active = this.activeJobs.get(jobId);
    if (active) {
      const session = active.session;
      return {
        workflowId: active.workflowId,
        hooks: {
          cancel: () => session.cancel(),
          pushInput: (input, value, handle) =>
            session.pushInput(input, value, handle),
          finishInputStream: (input, handle) =>
            session.finishInputStream(input, handle),
          updateNodeProperties: (nodeId, properties) =>
            session.updateNodeProperties(nodeId, properties)
        }
      };
    }
    const lookupUserId = this.session.userId;
    if (lookupUserId === null) return null;
    const registered = jobRunRegistry.get(lookupUserId, jobId);
    if (registered && registered.status === "running") {
      return { hooks: registered.hooks, workflowId: registered.workflowId };
    }
    return null;
  }

  /**
   * Normalize a raw graph so that the kernel's NodeDescriptor contract is met.
   * The web-UI / Python serialisation stores node properties under `data`;
   * the kernel expects them under `properties`.
   */
  normalizeGraph(graph: RawGraphData): RawGraphData {
    const nodes = graph.nodes.map((n) => {
      if (n.properties === undefined && n.data !== undefined) {
        const { data, ...rest } = n;
        return { ...rest, properties: data };
      }
      return n;
    });
    const edges = graph.edges.map((edge) => {
      const rawEdgeType = edge.edge_type ?? edge.type;
      const edge_type = rawEdgeType === "control" ? "control" : "data";
      const { type, ...rest } = edge;
      return { ...rest, edge_type };
    });
    return { nodes, edges };
  }

  async hydrateGraph(graph: RawGraphData): Promise<HydratedGraphData> {
    // A Comfy workflow runs as one Comfy Cloud job, not node by node.
    const normalized = collapseComfyGraph(this.normalizeGraph(graph));
    if (!this.session.resolveNodeType) {
      // No registry resolver configured — behavior flags can only come from
      // the saved graph itself; absent ones are explicitly defaulted off.
      // `normalizeGraph` above moved a saved node's `data` to `properties`
      // and settled `edge_type`; what a saved record still lacks is the
      // declared string type of the four identity fields, so read them out
      // rather than assert them.
      const asGraphData: GraphData = {
        nodes: normalized.nodes.map((n) => ({
          ...n,
          id: String(n.id ?? ""),
          type: String(n.type ?? "")
        })),
        edges: normalized.edges.map((e) => ({
          ...e,
          source: String(e.source ?? ""),
          sourceHandle: String(e.sourceHandle ?? ""),
          target: String(e.target ?? ""),
          targetHandle: String(e.targetHandle ?? "")
        }))
      };
      return withExplicitNodeFlags(asGraphData);
    }

    const hydrated = await Graph.loadFromDict(normalized, {
      resolver: this.session.resolveNodeType
    });
    return {
      nodes: [...hydrated.nodes],
      edges: [...hydrated.edges]
    };
  }

  getRawGraph(req: RunJobRequest):
    | Promise<{
        nodes: Array<Record<string, unknown>>;
        edges: Array<Record<string, unknown>>;
      }>
    | {
        nodes: Array<Record<string, unknown>>;
        edges: Array<Record<string, unknown>>;
      } {
    if (req.graph) {
      return this.normalizeGraph(req.graph);
    }
    if (req.workflow_id) {
      const userId = this.session.requireUserId();
      const workflowId = req.workflow_id;
      return (async () => {
        const workflow = await Workflow.find(userId, workflowId);
        if (!workflow) throw new Error(`Workflow not found: ${workflowId}`);
        return this.normalizeGraph(
          workflow.graph as {
            nodes: Array<Record<string, unknown>>;
            edges: Array<Record<string, unknown>>;
          }
        );
      })();
    }
    throw new Error("workflow_id or graph is required");
  }

  private static createStartupAbortError(): Error {
    const err = new Error("Job startup cancelled");
    err.name = "AbortError";
    return err;
  }

  private static raceStartupWithSignal<T>(
    promise: Promise<T>,
    signal: AbortSignal,
    onLateResolve?: (value: T) => void
  ): Promise<T> {
    if (signal.aborted) {
      promise.then(
        (value) => onLateResolve?.(value),
        () => {}
      );
      return Promise.reject(JobExecutionManager.createStartupAbortError());
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        promise.then(
          (value) => onLateResolve?.(value),
          () => {}
        );
        reject(JobExecutionManager.createStartupAbortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (err: unknown) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          reject(err);
        }
      );
    });
  }

  private registerStartingHandle(req: RunJobRequest): StartingJobHandle {
    const jobId = req.job_id ?? randomUUID();
    req.job_id = jobId;
    const existing = this.startingJobHandles.get(jobId);
    if (existing) return existing;
    const persistence = resolveRunJobExecutionOptions(
      req.execution_options,
      req.require_terminal_result === true
    ).persistence;
    const handle: StartingJobHandle = {
      jobId,
      workflowId: req.workflow_id ?? null,
      ...(req.app_run_id !== undefined && { appRunId: req.app_run_id }),
      persistence,
      controller: new AbortController(),
      cancelled: false,
      cancelNotified: false
    };
    this.startingJobHandles.set(jobId, handle);
    return handle;
  }

  private async emitStartingCancellation(
    handle: StartingJobHandle,
    appRunId?: string
  ): Promise<void> {
    if (handle.cancelNotified) return;
    handle.cancelNotified = true;
    const userId = this.session.requireUserId();
    const resolvedAppRunId =
      appRunId ??
      handle.appRunId ??
      (await findAppRunByInvocation(userId, handle.jobId))?.id;
    if (resolvedAppRunId) {
      await settleAppRun(userId, resolvedAppRunId, { status: "cancelled" });
    }
    if (handle.persistence === "job") {
      try {
        await Job.markCancelledIfActive(handle.jobId, userId);
      } catch (err) {
        this.session.logError("cancel persistence failed", err);
      }
    }
    await this.session.send({
      type: "job_update",
      status: "cancelled",
      job_id: handle.jobId,
      workflow_id: handle.workflowId
    });
  }

  /**
   * Surface a clean terminal job_update when pre-run setup fails (typically
   * because the Python bridge could not start). Without this the error would
   * bubble up to handleCommand and be sent as a generic `invalid_command`
   * envelope, which the UI does not associate with the job — the workflow
   * appears to spin forever instead of failing.
   */
  async emitBeforeRunFailure(
    jobId: string,
    workflowId: string | null,
    err: unknown,
    persistJob: boolean
  ): Promise<void> {
    const userId = this.session.requireUserId();
    const startingHandle = jobId ? this.startingJobHandles.get(jobId) : undefined;
    let existingJob: Job | null = null;
    if (persistJob && jobId) {
      try {
        existingJob = (await Job.get(jobId)) as Job | null;
      } catch (readErr) {
        this.session.logError(
          "beforeRunJob failure status lookup failed",
          readErr
        );
      }
    }

    const emitCancelled = async (): Promise<void> => {
      if (startingHandle) {
        await this.emitStartingCancellation(startingHandle);
      } else {
        const appRun = await findAppRunByInvocation(userId, jobId);
        if (appRun) {
          await settleAppRun(userId, appRun.id, { status: "cancelled" });
        }
        await this.session.send({
          type: "job_update",
          status: "cancelled",
          job_id: jobId,
          workflow_id: workflowId
        });
      }
    };

    // Preserve a cancellation that already won the race.
    if (startingHandle?.cancelled || existingJob?.status === "cancelled") {
      await emitCancelled();
      return;
    }

    const errorMessage = err instanceof Error ? err.message : String(err);

    // Persist failure conditionally BEFORE settling appRun or emitting the
    // terminal job_update so a concurrent cancelJob() wins atomically via
    // saveIfActive() rather than being overwritten by a stale job snapshot.
    if (persistJob && jobId) {
      try {
        const job = existingJob ?? ((await Job.get(jobId)) as Job | null);
        if (job) {
          if (job.status === "cancelled") {
            await emitCancelled();
            return;
          }
          if (!TERMINAL_JOB_STATUSES.includes(job.status)) {
            job.markFailed(errorMessage);
            const saved =
              typeof job.saveIfActive === "function"
                ? await job.saveIfActive()
                : (await job.save(), true);
            if (!saved) {
              const reloadedStatus = (job as Job).status;
              if (
                reloadedStatus === "cancelled" ||
                startingHandle?.cancelled
              ) {
                await emitCancelled();
                return;
              }
              if (TERMINAL_JOB_STATUSES.includes(reloadedStatus)) {
                return;
              }
            }
          }
        }
      } catch (persistErr) {
        this.session.logError(
          "beforeRunJob failure persistence failed",
          persistErr
        );
      }
    }

    if (startingHandle?.cancelled) {
      await emitCancelled();
      return;
    }

    const missingPack = missingPackDetailsOf(err);
    const appRun = await findAppRunByInvocation(userId, jobId);
    if (appRun) {
      await settleAppRun(userId, appRun.id, {
        status: "failed",
        error: errorMessage
      });
    }
    this.session.logError("beforeRunJob failed", err);
    captureError(err, {
      source: "job",
      userId: this.session.userId,
      context: { job_id: jobId, workflow_id: workflowId ?? "" }
    });
    const update: JobUpdate = {
      type: "job_update",
      status: "failed",
      job_id: jobId,
      workflow_id: workflowId,
      error: errorMessage
    };
    if (missingPack) {
      update.missing_pack = missingPack;
      update.error_code = "missing_pack";
    }
    await this.session.send(update);
  }

  /** Count registered runs, startup reservations, and sessionless chat runs. */
  get inFlightJobCount(): number {
    const userId = this.session.userId;
    let count = userId === null ? 0 : jobRunRegistry.countRunning(userId);
    for (const manager of this.userJobManagers()) {
      count += manager.startingJobs.size;
      for (const job of manager.activeJobs.values()) {
        if (!job.runSession) count++;
      }
    }
    return count;
  }

  /** Count in-flight jobs for the workflow across the user's connections. */
  countActiveJobsForWorkflow(workflowId: string | null | undefined): number {
    if (!workflowId) return 0;
    const userId = this.session.userId;
    let count =
      userId === null ? 0 : jobRunRegistry.countRunningForWorkflow(userId, workflowId);
    for (const manager of this.userJobManagers()) {
      for (const startingWorkflow of manager.startingJobs.values()) {
        if (startingWorkflow === workflowId) count++;
      }
      for (const job of manager.activeJobs.values()) {
        if (!job.runSession && job.workflowId === workflowId && !job.finished) {
          count++;
        }
      }
    }
    return count;
  }

  /**
   * The per-workflow concurrency limit a given run is subject to: concurrency
   * opt-in runs share the configurable {@link getMaxConcurrentRunsPerWorkflow}
   * cap; everything else stays strictly sequential (one run per workflow) so
   * live node updates don't clobber the editor.
   */
  private perWorkflowLimitFor(req: { concurrent?: boolean }): Promise<number> {
    return req.concurrent
      ? this.deps.getMaxConcurrentRunsPerWorkflow()
      : Promise.resolve(1);
  }

  /**
   * Read-only view of the same admission counters used by runJob. This does
   * not reserve a slot or mutate the queue; lifecycle preflight can therefore
   * report likely queueing without changing current execution behavior.
   */
  async getSdkExecutionCapacitySnapshot(input: {
    workflowId: string;
    concurrent?: boolean;
  }): Promise<SdkExecutionCapacitySnapshot> {
    const [maxConcurrentJobs, maxConcurrentRunsForWorkflow] = await Promise.all(
      [
        this.deps.getMaxConcurrentJobs(),
        this.perWorkflowLimitFor({ concurrent: input.concurrent })
      ]
    );
    const inFlightJobs = this.inFlightJobCount;
    const workflowInFlightJobs = this.countActiveJobsForWorkflow(
      input.workflowId
    );
    return {
      inFlightJobs,
      maxConcurrentJobs,
      queuedJobs: this.jobQueue.size,
      workflowInFlightJobs,
      maxConcurrentRunsForWorkflow,
      likelyQueued:
        inFlightJobs >= maxConcurrentJobs ||
        workflowInFlightJobs >= maxConcurrentRunsForWorkflow
    };
  }

  /**
   * Best-effort pre-run cost estimate for a graph, in USD. Nodes the estimator
   * cannot price contribute nothing, so the figure is a floor — good enough to
   * stop a run that would obviously blow the budget, and never a reason to
   * refuse one it cannot price.
   */
  private estimateRunCost(req: RunJobRequest): number {
    try {
      const estimate = this.estimateGraphCost(req);
      if (!estimate) return 0;
      return Number.isFinite(estimate.total) ? estimate.total : 0;
    } catch (err) {
      this.session.logError("run cost estimate failed", err);
      return 0;
    }
  }

  /**
   * The graph estimate both gates read. One implementation so the budget gate,
   * the credit gate and the editor's cost panel price a run the same way —
   * including fan-out: a node asked for ten images is priced at ten, through
   * the same `nodeExpectedQuantity` the panel uses.
   */
  private estimateGraphCost(
    req: RunJobRequest
  ): WorkflowCostEstimateDetail | null {
    const nodes = req.graph?.nodes ?? this.resolvedGraphs.get(req)?.nodes;
    if (!nodes || !this.session.getNodeMetadata) return null;
    const priced = nodes.map((node) => ({
      id: String(node.id),
      type: String(node.type),
      data: (node.data ?? node.properties ?? {}) as Record<string, unknown>
    }));
    return estimateWorkflowCost({
      nodes: priced,
      getMetadata: (nodeType: string) =>
        this.session.getNodeMetadata?.(nodeType),
      // Prices the model picked on a generic node (e.g. a FAL or kie model on
      // nodetool.image.TextToImage), which node-type metadata alone cannot.
      // Same lookup the editor's cost preview uses.
      getModelPrice: getModelUnitPrice,
      // A per-second model bills the clip it is asked for, so the duration
      // and resolution the node states have to reach the price lookup.
      getParams: (node) => extractPricingParams(node.data),
      quantities: Object.fromEntries(
        priced.map((node): [string, number] => [
          node.id,
          nodeExpectedQuantity(node.data)
        ])
      )
    });
  }

  /**
   * The slice of a run that spends through NodeTool's managed provider —
   * the only spend the credit balance meters. BYOK nodes are excluded on
   * purpose: their cost rides the user's own keys.
   */
  private estimateNodetoolSpend(req: RunJobRequest) {
    try {
      const estimate = this.estimateGraphCost(req);
      if (!estimate) {
        return { usesNodetool: false, estimatedUsd: 0, models: [] };
      }
      const items = estimate.items.filter(
        (item) => item.provider === "nodetool"
      );
      const total = items.reduce(
        (sum, item) =>
          sum +
          (Number.isFinite(item.estimated_cost) ? item.estimated_cost : 0),
        0
      );
      const models = [
        ...new Set(
          items
            .map((item) => item.model)
            .filter((model): model is string => Boolean(model))
        )
      ];
      return { usesNodetool: items.length > 0, estimatedUsd: total, models };
    } catch (err) {
      this.session.logError("nodetool spend estimate failed", err);
      return { usesNodetool: false, estimatedUsd: 0, models: [] };
    }
  }

  /** Tell the client a run was refused, in the shape a failed job takes. */
  private refuseRun(
    req: RunJobRequest,
    jobId: string,
    code: ApiErrorCode,
    error: string
  ): false {
    this.session.sendDetached({
      type: "job_update",
      status: "failed",
      job_id: jobId,
      workflow_id: req.workflow_id ?? null,
      error,
      error_code: code
    });
    return false;
  }

  /**
   * The version number a stale client claimed, if the app really has it —
   * otherwise null, and the claim is unsupportable.
   *
   * Version history is per app and short (one row per publish), so listing it
   * is cheap; the ceiling exists only because the model helper takes a limit,
   * and it has to be high enough that an old claim is never truncated away by
   * the newest releases.
   */
  private async claimedApplicationVersion(
    applicationId: string,
    claimed: number | null | undefined,
    userId: string
  ): Promise<number | null> {
    if (claimed == null) return null;
    const versions = await listApplicationVersions(
      applicationId,
      10_000,
      userId
    );
    return versions.some((v) => v.version === claimed) ? claimed : null;
  }

  /**
   * Gate an app's run on its spend budget. Runs of a published app execute with
   * the creator's secrets, so this refuses before the job exists rather than
   * reporting an overspend afterwards. Returns false when the run was refused
   * (the client has already been told why).
   *
   * `application_id` arrives on the wire, so before any of that the app has to
   * be one this connection's user owns. Honouring the id as sent let a client
   * name a stranger's app and spend their budget — and pollute their release
   * telemetry, which is the same ledger.
   */
  private async admitApplicationRun(req: RunJobRequest): Promise<boolean> {
    if (req.app_run_id || this.session.appSession) {
      return this.admitDurableAppRun(req);
    }
    const applicationId = req.application_id;
    if (!applicationId) return true;
    const jobId = req.job_id ?? randomUUID();
    req.job_id = jobId;
    // The connection's authenticated user, not `req.user_id`: the request body
    // is the thing being authorized, so it cannot supply the identity that
    // authorizes it.
    const userId = this.session.requireUserId();
    // Authorization sits outside the try below, which swallows a ledger outage
    // on purpose. Metering fails open; ownership fails closed — a lookup this
    // never completed is not permission to bill the app it names.
    let owned = false;
    try {
      const application = await Application.findById(applicationId);
      owned = application?.user_id === userId;
    } catch (err) {
      this.session.logError("application ownership check failed", err);
    }
    if (!owned) {
      log.warn("Run refused: application not owned by this user", {
        applicationId,
        jobId,
        userId
      });
      // Applications are owned by one user and there is no path today that
      // serves someone else's app to run — `releasedApplicationDocument`
      // itself requires ownership — so refusing cannot break a legitimate
      // run, and it is the only answer that keeps the budget a hard stop.
      return this.refuseRun(
        req,
        jobId,
        ApiErrorCode.NOT_FOUND,
        "Application not found"
      );
    }

    try {
      const estimatedUsd = this.estimateRunCost(req);
      // The client says whether this is a release run or a draft run; the
      // server decides which release the ledger records. A number taken on
      // faith would let a run bill itself to a version it never executed, and
      // the ledger is also the release telemetry — so a claim is only honoured
      // below once the server has found that version in the app's history.
      const released =
        req.application_version == null
          ? null
          : await releasedApplicationVersion(applicationId, userId);
      if (req.application_version != null && !released) {
        // A release run of an app that has released nothing. The claim is
        // unsupportable rather than merely stale, and letting it through would
        // file the run in the telemetry ledger as a release that never shipped.
        return this.refuseRun(
          req,
          jobId,
          ApiErrorCode.INVALID_INPUT,
          "This app has no released version to run"
        );
      }
      // Which version the ledger row belongs to. The release is the default,
      // because that is what a current client runs.
      let version = released?.version ?? null;
      if (released && released.version !== req.application_version) {
        log.warn("Run claimed a version other than the released one", {
          applicationId,
          jobId,
          claimed: req.application_version,
          released: released.version
        });
        // A client that loaded the app before the newest release still holds
        // that older snapshot and is about to execute it. Filing the run under
        // the current release would credit v2's metrics and budget with a run
        // of v1, so the row follows what actually ran — but only once the
        // server has confirmed the claimed version is a real version of this
        // app. That check is what keeps the client from picking its own
        // attribution: it can name a version it once had, not one it invents.
        const claimed = await this.claimedApplicationVersion(
          applicationId,
          req.application_version,
          userId
        );
        if (!claimed) {
          return this.refuseRun(
            req,
            jobId,
            ApiErrorCode.INVALID_INPUT,
            `This app has no version ${req.application_version} to run`
          );
        }
        version = claimed;
        // The run proceeds, but the client is stale and has no other way to
        // learn it: nothing in a job's updates mentions releases.
        this.session.sendDetached({
          type: "notification",
          node_id: "",
          severity: "warning",
          workflow_id: req.workflow_id ?? null,
          content: `Running version ${claimed} of this app; version ${released.version} has since been released. Reload to get the latest.`
        });
      }
      // Reserving claims the run against the budget in the same transaction
      // that checks it, so concurrent runs of one app cannot each read a total
      // that excludes the others and all be admitted.
      // The ledger holds one row per (application, invocation), so two runs
      // racing on one id lose the insert rather than double-spend. The loser
      // is refused like any other rejected run instead of surfacing a driver
      // error to the visitor.
      let decision: Awaited<ReturnType<typeof reserveInvocation>>;
      try {
        decision = await reserveInvocation({
          applicationId,
          version,
          invocationId: jobId,
          operationId: req.operation_id ?? undefined,
          estimatedUsd,
          requireFiniteBudget: this.session.appSession !== null
        });
      } catch (error) {
        log.warn("Application run ledger rejected the reservation", {
          applicationId,
          jobId,
          error: String(error)
        });
        return this.refuseRun(
          req,
          jobId,
          ApiErrorCode.INVALID_INPUT,
          "This app run named a run id that is already in use"
        );
      }
      if (!decision.allowed) {
        log.warn("Run refused by application budget", {
          applicationId,
          jobId,
          reason: decision.reason
        });
        return this.refuseRun(
          req,
          jobId,
          ApiErrorCode.BUDGET_EXCEEDED,
          decision.reason
        );
      }
    } catch (err) {
      // A ledger that is unavailable must not take runs down with it; the
      // refusals above are the only paths that block, and they return rather
      // than throw so an outage can never swallow one.
      this.session.logError("application budget check failed", err);
    }
    return true;
  }

  private async admitDurableAppRun(req: RunJobRequest): Promise<boolean> {
    const userId = this.session.requireUserId();
    const jobId = req.job_id ?? randomUUID();
    req.job_id = jobId;
    let claimedRunId: string | null = null;
    try {
      if (this.session.appSession && req.application_id) {
        const release = await releasedApplicationRelease(
          req.application_id,
          userId
        );
        if (!release) {
          throw new Error("Application release not found");
        }
        const instance = await ensureDefaultAppInstance({
          userId,
          applicationId: req.application_id,
          sourceId: `public:${req.application_id}:${release.version}`,
          version: release.version,
          name: "Visitor runs",
          snapshot: appRunSnapshot.parse({
            document: release.document,
            workflow_graphs: Object.fromEntries(
              release.workflows.flatMap((item) =>
                item.graph ? [[item.workflowId, item.graph]] : []
              )
            ),
            script_documents: {}
          })
        });
        const decision = await reserveAppRun({
          userId,
          instanceId: instance.id,
          invocationId: jobId,
          operationId: req.operation_id ?? "",
          origin: "public",
          estimatedUsd: this.estimateRunCost(req),
          requireFiniteBudget: true
        });
        if (!decision.allowed) {
          return this.refuseRun(
            req,
            jobId,
            ApiErrorCode.BUDGET_EXCEEDED,
            decision.reason
          );
        }
        req.app_run_id = decision.run.id;
        req.instance_id = instance.id;
      }
      const run = req.app_run_id
        ? await getAppRun(userId, req.app_run_id)
        : null;
      const instance = req.instance_id
        ? await getAppInstance(userId, req.instance_id)
        : null;
      if (
        !run ||
        !instance ||
        run.instance_id !== instance.id ||
        run.invocation_id !== jobId
      ) {
        return this.refuseRun(
          req,
          jobId,
          ApiErrorCode.NOT_FOUND,
          "App run not found"
        );
      }
      if (run.status !== "running") {
        return this.refuseRun(
          req,
          jobId,
          ApiErrorCode.ALREADY_EXISTS,
          "App run has already finished"
        );
      }
      const operation = instance.snapshot.document.operations.find(
        (item) => item.id === run.operation_id
      );
      const target = operation && operationTarget(operation);
      if (
        !target ||
        target.kind !== "workflow" ||
        (req.operation_id && req.operation_id !== run.operation_id)
      ) {
        return this.refuseRun(
          req,
          jobId,
          ApiErrorCode.INVALID_INPUT,
          "Operation does not match this run"
        );
      }
      if (
        !target.workflowId ||
        (req.workflow_id && req.workflow_id !== target.workflowId)
      ) {
        return this.refuseRun(
          req,
          jobId,
          ApiErrorCode.INVALID_INPUT,
          "Workflow does not match this run"
        );
      }
      if (run.origin !== "public") {
        const frozen = run.snapshot?.workflow_graphs[target.workflowId];
        if (!frozen) {
          return this.refuseRun(
            req,
            jobId,
            ApiErrorCode.INVALID_INPUT,
            "Run has no frozen workflow"
          );
        }
        const overlays = new Map<string, Record<string, unknown>>();
        const inputs = instance.variables["__app_inputs"];
        for (const [key, value] of Object.entries(
          isRecord(inputs) ? inputs : {}
        )) {
          const binding = parseInputStateKey(key);
          if (!binding?.property || binding.operationId !== run.operation_id) {
            continue;
          }
          const properties = overlays.get(binding.nodeId) ?? {};
          properties[binding.property] = value;
          overlays.set(binding.nodeId, properties);
        }
        // A binding can name a Comfy graph's derived input node.
        const exposed = exposeComfyInterface(frozen);
        req.graph = {
          ...exposed,
          nodes: exposed.nodes.map((node) => {
            const overlay = overlays.get(node.id);
            if (!overlay) {
              return node;
            }
            const properties = isRecord(node.properties)
              ? node.properties
              : isRecord(node.data)
                ? node.data
                : {};
            return { ...node, properties: { ...properties, ...overlay } };
          })
        };
        await updateAppRunEstimate(userId, run.id, this.estimateRunCost(req));
      }
      if (!(await claimAppRun(userId, run.id, getInstanceId()))) {
        return this.refuseRun(
          req,
          jobId,
          ApiErrorCode.ALREADY_EXISTS,
          "App run execution already started"
        );
      }
      claimedRunId = run.id;
      await setAppRunInputs(userId, run.id, req.params ?? {});
      req.app_run_id = run.id;
      req.instance_id = instance.id;
      req.user_id = userId;
      req.workflow_id = target.workflowId;
      req.application_id = run.application_id;
      req.application_version = run.version;
      req.operation_id = run.operation_id;
      return true;
    } catch (error) {
      if (claimedRunId) {
        try {
          await settleAppRun(userId, claimedRunId, {
            status: "failed",
            actualUsd: 0,
            knownLlmUsd: 0,
            error:
              error instanceof Error
                ? error.message
                : "App run admission failed"
          });
        } catch (settlementError) {
          if (
            !(settlementError instanceof AppRunError) ||
            settlementError.code !== "not_found"
          ) {
            this.session.logError(
              "app run admission settlement failed",
              settlementError
            );
          }
        }
      }
      this.session.logError("app run admission failed", error);
      const code =
        error instanceof AppRunError && error.code === "budget_exceeded"
          ? ApiErrorCode.BUDGET_EXCEEDED
          : ApiErrorCode.INVALID_INPUT;
      return this.refuseRun(
        req,
        jobId,
        code,
        error instanceof Error ? error.message : "App run admission failed"
      );
    }
  }

  /**
   * Gate a run on the user's credit balance — but only the part of the run
   * that spends through NodeTool's managed provider. A graph with no
   * `nodetool` models passes untouched (BYOK stays unmetered); one with them
   * is refused when it names a model this server does not sell, or when the
   * balance is empty or can't cover the estimate. Estimates are floors, so an
   * empty balance refuses even a 0-estimate nodetool call. Fails open on gate
   * errors, like the application-budget gate above.
   */
  private async admitCreditRun(req: RunJobRequest): Promise<boolean> {
    const { usesNodetool, estimatedUsd, models } =
      this.estimateNodetoolSpend(req);
    if (!usesNodetool) return true;
    req.job_id ??= randomUUID();
    const key = `job:${randomUUID()}`;
    const decision = await admitAndReserveSpend(
      this.session.requireUserId(),
      estimatedUsd,
      models,
      key
    );
    if (!decision.allowed) {
      return this.refuseRun(
        req,
        req.job_id,
        decision.refusal === "model_not_allowed"
          ? ApiErrorCode.MODEL_NOT_AVAILABLE
          : ApiErrorCode.BUDGET_EXCEEDED,
        decision.reason
      );
    }
    if (estimatedUsd > 0) this.spendKeys.set(req, key);
    return true;
  }

  private async releaseEstimate(owner: RunJobRequest | ActiveJob): Promise<void> {
    const key = this.spendKeys.get(owner);
    if (!key) return;
    this.spendKeys.delete(owner);
    await releaseSpend(this.session.requireUserId(), key);
  }

  /**
   * Refuse a run that would spend from a token or media budget the user has
   * used up on this server's keys. Nodes on the user's own keys never count.
   */
  private async admitQuotaRun(req: RunJobRequest): Promise<boolean> {
    const nodes = req.graph?.nodes;
    const getMetadata = this.session.getNodeMetadata;
    if (!nodes || !getMetadata) return true;
    let needs;
    try {
      needs = quotaNeedsForGraph(
        nodes.map((node) => ({
          id: String(node.id),
          type: String(node.type),
          data: (node.data ?? {}) as Record<string, unknown>
        })),
        (nodeType) => getMetadata(nodeType),
        this.estimateGraphCost(req)?.items ?? []
      );
    } catch (err) {
      this.session.logError("quota needs failed", err);
      return true;
    }
    const decision = await admitQuota(this.session.requireUserId(), needs);
    if (decision.allowed) return true;
    req.job_id ??= randomUUID();
    return this.refuseRun(
      req,
      req.job_id,
      decision.kind === "permission"
        ? ApiErrorCode.FORBIDDEN
        : ApiErrorCode.BUDGET_EXCEEDED,
      decision.reason
    );
  }

  /**
   * Narrow a run started by a deployed app's visitor to the one run the
   * session allows, or refuse it.
   *
   * The connection authenticates as the app's owner, so `admitApplicationRun`
   * below would happily approve anything it names — ownership is what that
   * check tests, and a visitor's session passes it. This is the check that
   * actually confines them, and it runs first: what comes out is built from
   * the signed session and the release, not from the request.
   *
   * The run executes only the release version the signed session names. A
   * later publish invalidates the session for execution, so the visitor must
   * reload and mint a session for the new release rather than run its graphs.
   */
  private async confineAppSessionRun(
    req: RunJobRequest
  ): Promise<RunJobRequest | null> {
    const scope = this.session.appSession;
    if (!scope) return req;
    // The client names the run so it can follow its own frames, but the id it
    // names is also the ledger key a job command is authorized against. An id
    // that is already a job or already in a ledger would let a visitor file a
    // row under someone else's run and then command it, so a taken id — and a
    // shape that is not a generated id at all — is refused rather than
    // silently replaced with one the client would never recognize.
    const requested = req.job_id ?? "";
    const jobId = requested === "" ? randomUUID() : requested;
    const deny = (code: ApiErrorCode, error: string) => {
      this.refuseRun(req, jobId, code, error);
      return null;
    };

    if (requested !== "") {
      if (!UUID_PATTERN.test(requested)) {
        return deny(
          ApiErrorCode.INVALID_INPUT,
          "This app run named an invalid run id"
        );
      }
      if (
        (await Job.get(requested)) !== null ||
        (await invocationIdInUse(requested))
      ) {
        return deny(
          ApiErrorCode.INVALID_INPUT,
          "This app run named a run id that is already in use"
        );
      }
    }

    const release = await releasedApplicationRelease(
      scope.applicationId,
      this.session.requireUserId()
    );
    if (!release) {
      return deny(ApiErrorCode.NOT_FOUND, "This app is not available");
    }
    // A document that no longer parses and one a public link may not serve get
    // the same answer, so the visitor learns nothing about which it hit.
    const parsedRelease = applicationReleaseResponse.safeParse(release);
    if (!parsedRelease.success || releaseBlockedReason(parsedRelease.data)) {
      return deny(ApiErrorCode.NOT_FOUND, "This app is not available");
    }
    if (release.version !== scope.version) {
      return deny(
        ApiErrorCode.INVALID_INPUT,
        "This app has been updated. Reload the page before running it."
      );
    }
    const confined = confineRunRequest(req, scope, release);
    if (isRunRefusal(confined)) {
      return deny(ApiErrorCode.INVALID_INPUT, confined.refused);
    }
    confined.job_id = jobId;
    return confined;
  }

  /**
   * Resolve a saved workflow before admission gates run so:
   * - `workflow_etag` mismatches fail fast before any slot or spend reservation.
   * - `workflow_id`-only runs receive the same pre-run cost estimate as inline graphs.
   */
  private async prepareWorkflowForAdmission(
    req: RunJobRequest
  ): Promise<boolean> {
    if (!req.workflow_id) return true;
    const hasEtag =
      typeof req.workflow_etag === "string" && req.workflow_etag.length > 0;
    if (!hasEtag && req.graph) return true;

    const userId = this.session.requireUserId();
    const workflow = await Workflow.find(userId, req.workflow_id);
    if (!workflow) {
      if (hasEtag) {
        return this.refuseRun(
          req,
          req.job_id ?? "",
          ApiErrorCode.WORKFLOW_NOT_FOUND,
          `Workflow not found: ${req.workflow_id}`
        );
      }
      return true;
    }

    if (hasEtag) {
      const currentEtag = workflow.getEtag() ?? null;
      if (currentEtag !== req.workflow_etag) {
        return this.refuseRun(
          req,
          req.job_id ?? "",
          ApiErrorCode.ALREADY_EXISTS,
          `Workflow etag mismatch for ${req.workflow_id}: expected ${req.workflow_etag}, current ${currentEtag ?? "none"}`
        );
      }
    }

    if (!req.graph && workflow.graph) {
      this.resolvedGraphs.set(
        req,
        workflow.graph as {
          nodes: Array<Record<string, unknown>>;
          edges: Array<Record<string, unknown>>;
        }
      );
    }
    return true;
  }

  /**
   * Entry point for the "run_job" command. Starts the run immediately when the
   * client is under its concurrency cap, otherwise queues it (FIFO) and emits a
   * `queued` job update. Queued runs start automatically as active jobs finish.
   */
  async runJob(incoming: RunJobRequest): Promise<void> {
    const req = await this.confineAppSessionRun(incoming);
    if (!req) return;
    req._accepted_at_ms ??= performance.now();
    if (!(await this.prepareWorkflowForAdmission(req))) return;
    if (!(await this.admitApplicationRun(req))) return;
    let handedOff = false;
    try {
      if (!(await this.admitCreditRun(req)) || !(await this.admitQuotaRun(req))) {
        if (req.app_run_id) {
          await settleAppRun(this.session.requireUserId(), req.app_run_id, {
            status: "failed",
            error: "Run refused by spending limit"
          });
        }
        return;
      }
      const max = await this.deps.getMaxConcurrentJobs();
      const perWorkflowMax = await this.perWorkflowLimitFor(req);
      // Queue the run when over the global cap, or when this workflow already has
      // its per-workflow limit of runs in flight — 1 for normal runs, or the
      // configurable MAX_CONCURRENT_RUNS_PER_WORKFLOW for runs that opt into
      // concurrency. Reserve the slot synchronously (after the awaits above) so
      // two run_job commands can't both observe a free slot before either registers.
      if (
        this.inFlightJobCount >= max ||
        this.countActiveJobsForWorkflow(req.workflow_id) >= perWorkflowMax
      ) {
        handedOff = true;
        await this.enqueueJob(req);
        return;
      }
      handedOff = true;
      await this.startJob(req);
    } finally {
      if (!handedOff) await this.releaseEstimate(req);
    }
  }

  /** Queue a run that can't start yet, persist it, and notify the client. */
  private async enqueueJob(req: RunJobRequest): Promise<void> {
    const jobId = req.job_id ?? randomUUID();
    req.job_id = jobId;
    const position = this.jobQueue.enqueue(req);
    this.updateUserJobManagers();
    log.info("Job queued", { jobId, position });

    // A slot can free while the queued row is being written. Wait for the
    // write before promoting or cancelling it so statuses stay ordered.
    const persistence = this.persistQueuedJob(req, jobId);
    this.queuePersistence.set(jobId, persistence);
    await persistence;
    this.queuePersistence.delete(jobId);
    const currentPosition = this.jobQueue.positionOf(req, position);
    if (currentPosition > 0) {
      this.sendQueuePosition(jobId, req.workflow_id ?? null, currentPosition);
      this.drainLocalQueue();
    }
  }

  private async persistQueuedJob(
    req: RunJobRequest,
    jobId: string
  ): Promise<void> {
    if (
      resolveRunJobExecutionOptions(
        req.execution_options,
        req.require_terminal_result === true
      ).persistence !== "job"
    ) {
      return;
    }

    try {
      const existing = await Job.get(jobId);
      if (!existing) {
        await Job.create({
          id: jobId,
          workflow_id: req.workflow_id ?? "",
          user_id: this.session.requireUserId(),
          status: "queued",
          name: req.job_name ?? "",
          params: req.params ?? {},
          graph: req.graph ?? { nodes: [], edges: [] },
          project_id: (await this.resolveJobProject(req)) ?? "default"
        });
      }
    } catch (err) {
      this.session.logError("enqueue persistence failed", err);
    }
  }

  private async resolveJobProject(req: RunJobRequest): Promise<string | null> {
    // An inline graph may use workflow_id only as a correlation id.
    const workflow = req.workflow_id && !req.graph
      ? await Workflow.find(this.session.requireUserId(), req.workflow_id)
      : null;
    if (workflow && req.project_id != null && req.project_id !== workflow.project_id) {
      throw new Error("Workflow is owned by another project");
    }
    return workflow?.project_id ?? req.project_id ?? null;
  }

  /**
   * Start the next queued run (if any) after a job slot frees up, and refresh
   * the reported positions of the runs still waiting.
   */
  drainQueue(): void {
    for (const manager of this.userJobManagers()) {
      manager.drainLocalQueue();
    }
  }

  private drainLocalQueue(): void {
    if (this.jobQueue.size === 0 || !this.deps.isSocketConnected()) return;
    void (async () => {
      const max = await this.deps
        .getMaxConcurrentJobs()
        .catch(() => this.deps.defaultMaxConcurrentJobs);
      const perWorkflowMax = await this.deps
        .getMaxConcurrentRunsPerWorkflow()
        .catch(() => this.deps.defaultMaxConcurrentRunsPerWorkflow);
      // Fill free slots with the first queued run whose workflow is still under
      // its per-workflow limit (1 for normal runs, perWorkflowMax for opted-in
      // concurrent runs). startJob registers the job before it returns, so the
      // next iteration sees it as in-flight.
      let queueChanged = false;
      while (this.deps.isSocketConnected() && this.inFlightJobCount < max) {
        const candidate = this.jobQueue
          .positions()
          .find(
            (p) =>
              !this.queuePersistence.has(p.jobId) &&
              this.countActiveJobsForWorkflow(p.workflowId) <
              (p.concurrent ? perWorkflowMax : 1)
          );
        if (!candidate) {
          break;
        }
        const next = this.jobQueue.remove(candidate.jobId);
        if (!next) {
          break;
        }
        queueChanged = true;
        // Register the cancellable starting handle synchronously in the same
        // turn as queue removal so cancelJob never sees a lookup gap.
        const starting = this.registerStartingHandle(next);
        this.dequeuedJobs.add(starting.jobId);
        try {
          await this.startJob(next);
        } catch (err) {
          // Fallback if an unexpected error escaped startJob's terminal
          // failure handler: persist and notify once, preserving cancellation.
          await this.emitBeforeRunFailure(
            starting.jobId,
            next.workflow_id ?? null,
            err,
            starting.persistence === "job"
          );
        } finally {
          this.dequeuedJobs.delete(starting.jobId);
          if (this.startingJobHandles.get(starting.jobId) === starting) {
            this.startingJobHandles.delete(starting.jobId);
          }
        }
      }
      if (queueChanged) this.broadcastQueuePositions();
    })();
  }

  /** Push updated queue positions to every still-waiting run. */
  private broadcastQueuePositions(): void {
    for (const { jobId, workflowId, position } of this.jobQueue.positions()) {
      if (!this.queuePersistence.has(jobId)) {
        this.sendQueuePosition(jobId, workflowId, position);
      }
    }
  }

  private sendQueuePosition(jobId: string, workflowId: string | null, position: number): void {
    this.session.sendDetached({
      type: "job_update",
      status: "queued",
      job_id: jobId,
      workflow_id: workflowId,
      queue_position: position,
      message: `Queued (#${position})`
    });
  }

  private async startJob(req: RunJobRequest): Promise<void> {
    // The slot check and reservation happen in the same JavaScript turn.
    const starting = this.registerStartingHandle(req);
    const releaseSlot = this.reserveSlot(req);
    try {
      await this.startJobInner(req, releaseSlot, starting);
    } catch (error) {
      if (starting.cancelled) {
        await this.emitStartingCancellation(starting);
        return;
      }
      await this.emitBeforeRunFailure(
        starting.jobId,
        req.workflow_id ?? null,
        error,
        starting.persistence === "job"
      );
      return;
    } finally {
      if (this.startingJobHandles.get(starting.jobId) === starting) {
        this.startingJobHandles.delete(starting.jobId);
      }
      // Startup failures return the slot to every waiting connection.
      if (releaseSlot()) {
        this.drainQueue();
        await this.releaseEstimate(req);
      }
    }
  }

  private async startJobInner(
    req: RunJobRequest,
    releaseSlot: () => void,
    starting: StartingJobHandle
  ): Promise<void> {
    // The connection's authenticated user. The request's `user_id` is
    // client-written, so it cannot choose whose secrets, workflows, and
    // assets the run uses.
    const userId = this.session.requireUserId();
    const workflowId = req.workflow_id ?? null;
    const jobId = starting.jobId;
    const executionOptions = resolveRunJobExecutionOptions(
      req.execution_options,
      req.require_terminal_result === true
    );
    if (starting.cancelled) {
      await this.emitStartingCancellation(starting);
      return;
    }
    let projectId: string | null;
    try {
      projectId = await this.resolveJobProject(req);
    } catch (error) {
      await this.emitBeforeRunFailure(
        jobId,
        workflowId,
        error,
        executionOptions.persistence === "job"
      );
      return;
    }
    if (starting.cancelled) {
      await this.emitStartingCancellation(starting);
      return;
    }
    const acceptedAt = req._accepted_at_ms ?? performance.now();
    const preparationStartedAt = performance.now();
    let phaseStartedAt = preparationStartedAt;

    const rawGraph = await this.getRawGraph(req);
    if (starting.cancelled) {
      await this.emitStartingCancellation(starting);
      return;
    }
    const graphLoadedMs = performance.now() - phaseStartedAt;

    // Hydrate the graph (resolves node types from the registry)
    phaseStartedAt = performance.now();
    const graph = await this.hydrateGraph(rawGraph);
    if (starting.cancelled) {
      await this.emitStartingCancellation(starting);
      return;
    }
    const graphHydratedMs = performance.now() - phaseStartedAt;

    // The kernel keys terminal outputs by node.name. For SDK runs, align output
    // node names with their public interface names before execution so the
    // authoritative terminal snapshot addresses the same pins as output_update.
    if (req.require_terminal_result) {
      for (const node of graph.nodes) {
        if (!node.type.startsWith("nodetool.output.")) continue;
        const properties = node.properties as Record<string, unknown> | null;
        const publicName = properties?.name;
        if (isString(publicName) && publicName.trim().length > 0) {
          node.name = publicName;
        }
      }
    }

    phaseStartedAt = performance.now();
    // The provider registry is shared by the whole process. After a restart,
    // or on a replica this user has not listed models on, their custom
    // providers are not registered yet and preflight would refuse the run.
    if (JSON.stringify(graph.nodes).includes('"custom_')) {
      try {
        await syncCustomProviderRegistry(userId);
      } catch (err) {
        this.session.logError("custom provider sync failed", err);
      }
    }
    if (this.deps.beforeRunJob) {
      try {
        await JobExecutionManager.raceStartupWithSignal(
          this.deps.beforeRunJob(graph),
          starting.controller.signal
        );
      } catch (err) {
        if (starting.cancelled) {
          await this.emitStartingCancellation(starting);
          return;
        }
        await this.emitBeforeRunFailure(
          jobId,
          workflowId,
          err,
          executionOptions.persistence === "job"
        );
        return;
      }
    }
    if (starting.cancelled) {
      await this.emitStartingCancellation(starting);
      return;
    }
    const preRunMs = performance.now() - phaseStartedAt;

    // The project's folder is read once, here, and kept for the whole run. An
    // unreachable folder refuses the run instead of sending its files
    // somewhere else.
    let workspace: Workspace | null = null;
    if (this.session.workspaceResolver) {
      const folder = await JobExecutionManager.raceStartupWithSignal(
        this.session.workspaceResolver(projectId, userId),
        starting.controller.signal
      );
      if (starting.cancelled) {
        await this.emitStartingCancellation(starting);
        return;
      }
      if (!folder.ok) {
        await this.emitBeforeRunFailure(
          jobId,
          workflowId,
          new Error(folder.reason),
          executionOptions.persistence === "job"
        );
        return;
      }
      workspace = folder.workspace;
    }

    const appRun = req.app_run_id
      ? await getAppRun(userId, req.app_run_id)
      : null;
    const context = createRuntimeContext({
      jobId,
      workflowId,
      projectId,
      userId,
      ...(appRun && {
        appRunContext: {
          userId,
          appRunId: appRun.id,
          instanceId: appRun.instance_id,
          traceId: appRun.trace_id,
          origin: appRun.origin
        }
      }),
      workspace,
      assetOutputMode: this.session.mode === "text" ? "data_uri" : "temp_url",
      persistOutputAssets: executionOptions.assetPersistence === "auto"
    });
    // Expose executor/node-type resolution on the context so that
    // sub-workflow nodes (WorkflowNode) can create child runners.
    context.setResolveExecutor((node) => this.session.resolveExecutor(node));
    if (this.session.resolveNodeType) {
      const resolverObj = isFunctionValue(this.session.resolveNodeType)
        ? { resolveNodeType: this.session.resolveNodeType }
        : this.session.resolveNodeType;
      context.setResolveNodeType(
        (nodeType) =>
          resolverObj.resolveNodeType(nodeType) as Promise<{
            nodeType: string;
            propertyTypes?: Record<string, string>;
            outputs?: Record<string, string>;
            supportsDynamicInputs?: boolean;
            descriptorDefaults?: Record<string, unknown>;
          } | null>
      );
    }

    // Persistence runs BEFORE the session exists, because
    // `ExecutionSession.create()` starts the kernel: a job cancelled while it
    // sat in the queue must never execute, and the only way to guarantee that
    // is to check before anything can run. (The DB-only cancel path — tRPC
    // `jobs.cancel` — doesn't remove the job from `jobQueue`, so drainQueue
    // can still hand us a cancelled job.)
    phaseStartedAt = performance.now();
    // Which machine holds this run's session, for owner-aware reconnects and
    // cross-instance cancel. Null on a single-machine deployment.
    const runToken = randomUUID();
    const ownerKey = executionOwnerKey(userId, jobId);
    currentExecutionTokenByJobKey.set(ownerKey, runToken);
    const instanceId = getInstanceId();
    if (executionOptions.persistence === "job") {
      try {
        const existing = await Job.get(jobId);
        if (existing && existing.user_id !== userId) {
          if (currentExecutionTokenByJobKey.get(ownerKey) === runToken) {
            currentExecutionTokenByJobKey.delete(ownerKey);
          }
          // The client chose this job_id. Another user's row under it must
          // not be flipped to running or written with this run's results.
          this.session.sendDetached({
            type: "job_update",
            status: "failed",
            job_id: jobId,
            workflow_id: workflowId,
            error: "Job id already in use",
            error_code: ApiErrorCode.ALREADY_EXISTS
          });
          return;
        }
        if (existing) {
          if (existing.status === "cancelled") {
            if (currentExecutionTokenByJobKey.get(ownerKey) === runToken) {
              currentExecutionTokenByJobKey.delete(ownerKey);
            }
            if (appRun) {
              await settleAppRun(userId, appRun.id, { status: "cancelled" });
            }
            log.info("Skipping start of cancelled job", { jobId });
            this.session.sendDetached({
              type: "job_update",
              status: "cancelled",
              job_id: jobId,
              workflow_id: workflowId
            });
            return;
          }
          if (existing.status !== "queued") {
            if (currentExecutionTokenByJobKey.get(ownerKey) === runToken) {
              currentExecutionTokenByJobKey.delete(ownerKey);
            }
            log.info("Refusing duplicate job_id for non-queued job", {
              jobId,
              status: existing.status
            });
            this.session.sendDetached({
              type: "job_update",
              status: "failed",
              job_id: jobId,
              workflow_id: workflowId,
              error: `Job ${jobId} already exists with status ${existing.status}`,
              error_code: ApiErrorCode.ALREADY_EXISTS
            });
            return;
          }
          // Was persisted as "queued" while waiting for a slot — flip it to
          // running now that it's actually starting. The stamp goes on here
          // too: the queued row may have been written by another instance.
          existing.project_id = projectId ?? "default";
          existing.markRunning();
          existing.runner_instance = instanceId;
          existing.metadata_json = {
            ...(existing.metadata_json ?? {}),
            run_token: runToken
          };
          await existing.save();
        } else {
          await Job.create({
            id: jobId,
            workflow_id: workflowId ?? "",
            user_id: userId,
            status: "running",
            name: req.job_name ?? "",
            started_at: new Date().toISOString(),
            params: req.params ?? {},
            // The graph as submitted, not the hydrated one: hydration drops
            // editor-only nodes (groups, comments), and "Open as it was when
            // made" reopens this graph in the editor.
            graph: rawGraph,
            metadata_json: { run_token: runToken },
            project_id: projectId ?? "default",
            runner_instance: instanceId
          });
        }
      } catch (error) {
        this.session.logError("runJob persistence failed", error);
        // Persistence is best-effort in TS runtime mode.
      }
    }
    const persistenceMs = performance.now() - phaseStartedAt;

    // A5 (docs/RELIABILITY_TASKS.md Track A): the facade replaces the direct
    // `new WorkflowRunner` + later `runner.run()` pair — `graph` is already
    // hydrated/output-name-rewritten above, so this call re-hydrates it
    // (idempotent: `withExplicitNodeFlags`, used because this class has no
    // `NodeRegistry` of its own, passes every already-resolved field through
    // unchanged via `...node`) and starts the run immediately. `resolveExecutor`
    // is passed through as-is (not rebuilt from a registry+bridge) because
    // this class only ever holds the bootstrap-injected closure, never a
    // `NodeRegistry` instance.
    // Opt-in per request; a run that asked for no supervisor gets none, and a
    // supervisor that cannot be built leaves the run unsupervised rather than
    // failing it.
    const supervisor = await createRunSupervisor({
      supervise: req.supervise,
      supervisor: req.supervisor,
      context,
      defaultProvider: this.deps.defaults.provider,
      defaultModel: this.deps.defaults.model
    });

    const sessionOptions: Parameters<typeof ExecutionSession.create>[0] = {
      graph: toRawGraphInput(graph),
      resolveExecutor: (node) =>
        this.session.resolveExecutor(
          node as { id: string; type: string; [key: string]: unknown }
        ),
      bridgeFactory: async () => null,
      // This runner owns a long-lived shared bridge, so `bridgeFactory` hands
      // the session nothing to close. The run boundary still has to reach that
      // bridge — pass it explicitly.
      jobLifecycleBridge: this.session.pythonBridge ?? null,
      jobId,
      workflowId,
      signal: starting.controller.signal,
      context,
      params: req.params ?? {},
      projectId,
      triggerEvent: req.trigger_event ?? null,
      validateNode: this.session.validateNode,
      // Preflight runs once below before either native or TS execution starts.
      preflight: false
    };
    if (supervisor) {
      sessionOptions.supervisor = supervisor;
    }
    // A graph this runtime cannot honour (unknown model, unregistered
    // provider, missing credential) is refused before the kernel starts.
    // Route it through the same terminal `job_update` a failed pre-run hook
    // uses: a bare throw reaches handleCommand as a generic `invalid_command`
    // the UI never associates with the job, so the run appears to spin
    // forever instead of failing with the reason.
    let finishAppTrace: ActiveJob["finishAppTrace"];
    let workflowTraceRegistered = false;
    let workflowTraceOwnershipTransferred = false;
    const settleStartupWorkflowTrace = async (
      status: "failed" | "cancelled",
      error?: string | null
    ): Promise<void> => {
      if (!workflowTraceRegistered || workflowTraceOwnershipTransferred) {
        return;
      }
      workflowTraceOwnershipTransferred = true;
      try {
        await settleRegisteredRunTrace(context, status, error, undefined, {
          kind: "workflow",
          sourceId: jobId
        });
      } catch (traceErr) {
        log.warn("settleRegisteredRunTrace threw during startup cleanup", {
          jobId,
          error: traceErr instanceof Error ? traceErr.message : String(traceErr)
        });
      }
    };
    const clearStartupOwnerToken = (): void => {
      if (currentExecutionTokenByJobKey.get(ownerKey) === runToken) {
        currentExecutionTokenByJobKey.delete(ownerKey);
      }
    };

    try {
      await ensureRunTraceTelemetry();
      const incomingParent = req.traceparent ? trace.getSpanContext(propagation.extract(ROOT_CONTEXT, { traceparent: req.traceparent })) : undefined;
      const acceptedParent = incomingParent && isSpanContextValid(incomingParent) && !this.session.appSession && appRun && incomingParent.traceId === appRun.trace_id && await getRegisteredRunTrace(userId, incomingParent.traceId, appRun.id) ? incomingParent : undefined;
      finishAppTrace = appRun ? await openAppRunTrace(context, appRun, acceptedParent) : undefined;
      if (executionOptions.persistence === "job") {
        await registerWorkflowRunTrace(context, { jobId, workflowId: workflowId ?? null, inlineGraph: Boolean(req.graph), origin: this.session.appSession ? "public" : "ui" });
        workflowTraceRegistered = true;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      await settleStartupWorkflowTrace("failed", errorMessage);
      await finishAppTrace?.("failed", errorMessage);
      clearStartupOwnerToken();
      await this.emitBeforeRunFailure(jobId, workflowId, error, executionOptions.persistence === "job");
      return;
    }
    if (starting.cancelled) {
      await settleStartupWorkflowTrace("cancelled", null);
      await finishAppTrace?.("cancelled");
      clearStartupOwnerToken();
      await this.emitStartingCancellation(starting, appRun?.id);
      return;
    }
    let session: ActiveJobSession;
    try {
      // Shared provider & model-selection preflight runs before either backend
      // (native graph-runner or TypeScript ExecutionSession) can execute.
      await JobExecutionManager.raceStartupWithSignal(
        runExecutionPreflight(sessionOptions.graph, {
          context,
          params: req.params ?? {},
          signal: starting.controller.signal
        }),
        starting.controller.signal
      );

      const nativeSession = await JobExecutionManager.raceStartupWithSignal(
        tryCreateNativeGraphSession({
          graph,
          context,
          workspace,
          userId,
          jobId,
          workflowId,
          projectId,
          params: req.params ?? {},
          triggerEvent: req.trigger_event ?? null,
          supervise: req.supervise,
          appSession: this.session.appSession,
          signal: starting.controller.signal
        }),
        starting.controller.signal,
        (lateSession) => {
          lateSession?.cancel();
        }
      );
      if (nativeSession) {
        session = nativeSession;
      } else {
        session = await JobExecutionManager.raceStartupWithSignal(
          ExecutionSession.create(sessionOptions),
          starting.controller.signal,
          (lateSession) => {
            lateSession.cancel();
          }
        );
      }
      workflowTraceOwnershipTransferred = true;
    } catch (err) {
      if (starting.cancelled) {
        await settleStartupWorkflowTrace("cancelled", null);
        await finishAppTrace?.("cancelled");
        clearStartupOwnerToken();
        await this.emitStartingCancellation(starting, appRun?.id);
        return;
      }
      const errorMessage = err instanceof Error ? err.message : String(err);
      await settleStartupWorkflowTrace("failed", errorMessage);
      await finishAppTrace?.("failed", errorMessage);
      clearStartupOwnerToken();
      if (!isExecutionPreflightError(err)) throw err;
      await this.emitBeforeRunFailure(
        jobId,
        workflowId,
        err,
        executionOptions.persistence === "job"
      );
      return;
    }

    const active: ActiveJob = {
      jobId,
      workflowId,
      runToken,
      context,
      session,
      graph,
      finished: false,
      status: "running",
      requireTerminalResult: req.require_terminal_result === true,
      executionOptions,
      timings: {
        acceptedAt,
        queueMs: Math.max(0, preparationStartedAt - acceptedAt),
        graphLoadedMs,
        graphHydratedMs,
        preRunMs,
        persistenceMs,
        kernelStartedAt: performance.now()
      },
      applicationId: req.application_id ?? null,
      ...(appRun && { appRunFold: createAppRunFold(appRun) }),
      ...(finishAppTrace && { finishAppTrace })
    };
    trackExecutionStarted(active.applicationId ? "app" : "workflow");
    // Decouple the run from this socket: from here on every frame carrying
    // this job_id is stamped with `job_seq` and buffered, so a client that
    // drops mid-run can `reconnect_job` from a fresh connection and replay
    // the tail — including the terminal job_update.
    const runSession = jobRunRegistry.open(
      this.session.requireUserId(),
      jobId,
      workflowId,
      {
        cancel: () => session.cancel(),
        pushInput: (input, value, handle) =>
          session.pushInput(input, value, handle),
        finishInputStream: (input, handle) =>
          session.finishInputStream(input, handle),
        updateNodeProperties: (nodeId, properties) =>
          session.updateNodeProperties(nodeId, properties)
      }
    );
    runSession.attach(this.jobDeliveryTarget, runSession.lastSeq);
    active.runSession = runSession;
    this.activeJobs.set(jobId, active);
    // Transfer cancellation ownership atomically from startingJobHandles to
    // activeJobs/runSession in the same synchronous turn.
    const cancelledDuringCreate = starting.cancelled;
    if (this.startingJobHandles.get(jobId) === starting) {
      this.startingJobHandles.delete(jobId);
    }
    // Slot ownership transfers from startingJobs to the registry's running
    // count now that the job is registered. Released before the DB check
    // below so the reservation and the registry entry never both count.
    releaseSlot();
    if (cancelledDuringCreate) {
      active.status = "cancelled";
      runSession.cancel();
    }
    log.info("Job started", { jobId, workflowId });
    await this.settleRunAgainstLostConnection(
      runSession,
      jobId,
      executionOptions
    );

    // The run itself already started inside `ExecutionSession.create()`
    // above — `session.result` is the same never-rejecting terminal-result
    // promise `runner.run()` used to return.
    const executePromise = session.result;

    // `streamJobMessages` handles its own failures, but nothing awaits this
    // promise — attach a terminal handler so a bug there can never surface as
    // an unhandled rejection (which Node 22 turns into a process exit).
    const key = this.spendKeys.get(req);
    if (key) {
      this.spendKeys.delete(req);
      this.spendKeys.set(active, key);
    }
    active.streamTask = this.streamJobMessages(active, executePromise).catch(
      (error: unknown) => {
        this.session.logError("job stream task failed", error);
      }
    );
  }

  /**
   * A run whose start was mid-flight when `disconnect()` fired registers
   * AFTER that walk of `activeJobs`, so nothing detached it and nothing
   * armed its grace timer — it would execute unattended forever, delivering
   * into a dead target. Two fixes, both after registration:
   *   - no live socket: detach, which starts the detach-grace countdown;
   *   - the row already reads cancelled: `disconnect()`'s queue drain (or a
   *     DB-only cancel) settled it while this run was starting, so cancel
   *     the run rather than let it execute to completion under a row that
   *     says it never did.
   */
  private async settleRunAgainstLostConnection(
    runSession: JobRunSession,
    jobId: string,
    executionOptions: RunJobExecutionOptions
  ): Promise<void> {
    const socketGone = !this.deps.isSocketConnected();
    if (socketGone) {
      runSession.detach(this.jobDeliveryTarget);
    }
    if (executionOptions.persistence !== "job") return;
    try {
      const job = await Job.get(jobId);
      if (job?.status === "cancelled") {
        log.info("Job was cancelled while starting, cancelling the run", {
          jobId
        });
        runSession.cancel();
      }
    } catch (error) {
      this.session.logError("post-start cancellation check failed", error);
    }
  }

  async streamJobMessages(
    active: ActiveJob,
    executePromise: Promise<ActiveJobRunResult>
  ): Promise<void> {
    // The drain loop has awaited operations (Asset.paginate, normalizeOutputValue,
    // sendMessage) that can throw. Guarantee the job slot is released and the
    // queue drains no matter what — otherwise one throw permanently leaks a
    // MAX_CONCURRENT_JOBS slot and stalls every queued run.
    try {
      await this._streamJobMessagesInner(active, executePromise);
    } catch (error) {
      // Without this catch the rejection escaped entirely: the caller only
      // assigns `active.streamTask` and never awaits it, so Node's default
      // unhandledRejection behaviour terminated the process — and none of the
      // terminal bookkeeping below ran, leaving the DB row stuck at "running",
      // the client UI spinning, and the app ledger holding the estimate.
      const message = error instanceof Error ? error.message : String(error);
      this.session.logError("job message streaming failed", error);
      // The run is reported failed below, so stop the kernel too: otherwise
      // it keeps executing (and spending) with nobody reading its output,
      // and cancel_job can no longer reach it once the session finishes.
      active.session?.cancel();
      active.finished = true;
      active.status = "failed";
      active.error = message;
      try {
        await this.session.send({
          type: "job_update",
          status: "failed",
          job_id: active.jobId,
          workflow_id: active.workflowId,
          error: message
        });
      } catch (sendError) {
        this.session.logError("terminal job_update send failed", sendError);
      }
      await this.persistTerminalJobStatus(active);
      await this.settleApplicationInvocation(active);
    } finally {
      await this.releaseEstimate(active);
      // Terminal: the session stops buffering and starts its retention
      // window, so a client reconnecting shortly after still gets the tail
      // (and the outcome) before the persisted row becomes the only source.
      active.runSession?.finish(active.status);
      if (active.status !== "running") {
        trackExecutionFinished(
          active.applicationId ? "app" : "workflow",
          active.status,
          performance.now() - active.timings.acceptedAt,
          active.error
        );
      }
      const ownerUserId = active.runSession?.userId ?? this.session.userId;
      if (ownerUserId !== null && active.runToken !== undefined) {
        const ownerKey = executionOwnerKey(ownerUserId, active.jobId);
        if (currentExecutionTokenByJobKey.get(ownerKey) === active.runToken) {
          currentExecutionTokenByJobKey.delete(ownerKey);
        }
      }
      this.releaseJob(active.jobId, active);
    }
  }

  private isExecutionSuperseded(active: ActiveJob): boolean {
    const ownerUserId = active.runSession?.userId ?? this.session.userId;
    if (ownerUserId !== null && active.runToken !== undefined) {
      const currentToken = currentExecutionTokenByJobKey.get(
        executionOwnerKey(ownerUserId, active.jobId)
      );
      if (currentToken !== undefined && currentToken !== active.runToken) {
        return true;
      }
    }
    const currentActive = this.activeJobs.get(active.jobId);
    if (currentActive !== undefined && currentActive !== active) {
      return true;
    }
    if (active.runSession) {
      const registered = jobRunRegistry.get(
        active.runSession.userId,
        active.jobId
      );
      if (registered !== null && registered !== active.runSession) {
        return true;
      }
    }
    return false;
  }

  private ownsPersistedJobRow(active: ActiveJob, job: Job): boolean {
    if (this.isExecutionSuperseded(active)) {
      return false;
    }
    if (active.runToken !== undefined) {
      const persistedToken =
        isRecord(job.metadata_json) && isString(job.metadata_json.run_token)
          ? job.metadata_json.run_token
          : null;
      if (persistedToken !== null && persistedToken !== active.runToken) {
        return false;
      }
    }
    return true;
  }

  /**
   * Write the run's terminal status onto the persisted Job row. Skipped for
   * explicitly session-scoped runs, which own no row. Never throws —
   * persistence is best-effort and must not mask the run's own outcome.
   */
  private async persistTerminalJobStatus(
    active: ActiveJob,
    outputs?: Record<string, unknown>
  ): Promise<void> {
    if (
      (active.executionOptions?.persistence ??
        DEFAULT_RUN_JOB_EXECUTION_OPTIONS.persistence) !== "job"
    ) {
      return;
    }
    if (this.isExecutionSuperseded(active)) {
      log.info("Skipping terminal DB persistence for superseded execution", {
        jobId: active.jobId
      });
      return;
    }
    try {
      const measuredCost = this.runMeasuredCost(active);
      let shouldCaptureFailure = false;
      let failureUserId = "";
      await withTransaction(async () => {
        const job = (await Job.get(active.jobId)) as Job | null;
        if (!job) return;
        if (!this.ownsPersistedJobRow(active, job)) {
          log.info(
            "Skipping terminal DB persistence: job row owned by newer execution",
            { jobId: active.jobId }
          );
          return;
        }
        // A DB-only cancel (tRPC `jobs.cancel`) can finalize the row as cancelled
        // while the job is still executing in memory. Don't overwrite that with a
        // completed/failed status when the in-flight run finishes.
        if (job.status !== "cancelled") {
          if (active.status === "completed") {
            job.markCompleted();
            if (outputs !== undefined) {
              job.metadata_json = {
                ...(job.metadata_json ?? {}),
                ...(active.runToken !== undefined && {
                  run_token: active.runToken
                }),
                outputs: persistableOutputs(withoutInlineAssetBytes(outputs))
              };
            }
          } else if (active.status === "failed") {
            job.markFailed(active.error ?? "Unknown error");
            shouldCaptureFailure = true;
            failureUserId = job.user_id;
          } else if (active.status === "cancelled") {
            job.markCancelled();
          }
          job.cost = measuredCost;
          if (typeof job.saveIfActive === "function") {
            const saved = await job.saveIfActive();
            if (!saved) {
              shouldCaptureFailure = false;
              const reloadedStatus = (job as Job).status;
              if (
                reloadedStatus === "cancelled" &&
                measuredCost !== null &&
                this.ownsPersistedJobRow(active, job)
              ) {
                await updateCancelledJobCostOnly(active.jobId, measuredCost);
              }
            }
          } else {
            await job.save();
          }
        } else if (measuredCost !== null) {
          await updateCancelledJobCostOnly(active.jobId, measuredCost);
        }
      });
      if (shouldCaptureFailure) {
        // The run's error is a string by now. A stack built here would
        // point at this method, not at the failure, so none is sent.
        captureError(active.error ?? "Unknown error", {
          source: "job",
          userId: failureUserId,
          context: {
            job_id: active.jobId,
            workflow_id: active.workflowId ?? ""
          }
        });
      }
    } catch (error) {
      this.session.logError("job persistence (final status) failed", error);
    }
  }

  /**
   * Close the app's ledger row at what the run actually cost. Until this lands
   * the run keeps counting against the budget at its estimate, which is the
   * conservative direction: a crash cannot free spend it may have incurred.
   * The total is what anything measured: charges a node reported for itself
   * plus generation the cost ledger priced. An absent total still means
   * "nothing measured this run", not "this run was free" — passing null keeps
   * the estimate standing rather than handing the spend back. Never throws.
   */
  private async settleApplicationInvocation(active: ActiveJob): Promise<void> {
    await active.finishAppTrace?.(active.status === "failed" ? "failed" : active.status === "cancelled" ? "cancelled" : "completed", active.error, this.runMeasuredCost(active));
    const identity = active.context.appRunContext;
    if (identity) {
      try {
        const settlement: Parameters<typeof settleAppRun>[2] = {
          status:
            active.status === "failed"
              ? "failed"
              : active.status === "cancelled"
                ? "cancelled"
                : "completed",
          error: active.context.runTraceContext?.policy.contentSuppressed && active.error ? "Execution failed" : active.error ?? null,
          actualUsd: this.runMeasuredCost(active),
          outputs: active.appRunFold?.outputs() ?? {},
          documents: active.context.getAppRunDocuments(),
          contentSuppressed: active.context.runTraceContext?.policy.contentSuppressed,
          secretValues: [...active.context.getResolvedSecretValues()]
        };
        const llmCost = active.context.getAppRunLlmCost();
        if (llmCost !== null) {
          settlement.knownLlmUsd = llmCost;
        }
        await settleAppRun(identity.userId, identity.appRunId, settlement);
        await reconcileAppRunCost(identity.userId, identity.appRunId);
        return;
      } catch (error) {
        if (!(error instanceof AppRunError) || error.code !== "not_found") {
          this.session.logError("app run settlement failed", error);
        }
      }
      return;
    }
    if (!active.applicationId) return;
    try {
      await settleInvocation(
        active.applicationId,
        active.jobId,
        this.runMeasuredCost(active),
        active.status === "failed"
          ? "failed"
          : active.status === "cancelled"
            ? "cancelled"
            : "completed"
      );
    } catch (error) {
      this.session.logError("application invocation settlement failed", error);
    }
  }

  private async _streamJobMessagesInner(
    active: ActiveJob,
    executePromise: Promise<ActiveJobRunResult>
  ): Promise<void> {
    let terminalSeen = false;
    let terminalWithResultSeen = false;
    let outputUpdateSeen = false;
    let finalOutputs: Record<string, unknown[]> = {};
    let terminalErrorCode: string | undefined;
    let terminalValidationIssues: ActiveJobRunResult["validationIssues"];
    let terminalMissingPack: Record<string, unknown> | undefined;
    // Per-node arrival counter for `generation_complete.index` within this job.
    // The function is scoped to one job, so keying by node_id alone yields a
    // per-(job_id, node_id) monotonic index. DB-ordering reconciliation is a
    // later step (RFC Decision 8); this is the in-memory arrival order.
    const generationIndexByNode = new Map<string, number>();
    // Arrival positions already autosaved in THIS run, keyed `${nodeId} ${index}`.
    // A single generation_complete can persist several assets (a `list[image]`
    // output, or media + text), so dedupe by the event's arrival index — NOT by
    // a total asset count, which would under-save the next event (RFC D8).
    const autosavedSlots = new Set<string>();
    // Cross-run replay dedupe: the `generation_index` values already persisted
    // for a node by a PRIOR run. Warmed with ONE `Asset.paginate` on a node's
    // first generation_complete, then reused for every later variant — so an
    // N-variant run does one query per node, not one per variant (RFC D8).
    const persistedIndexByNode = new Map<string, Set<number>>();

    // The kernel opens every run with the same running update. Authoritative
    // SDK runs relay that one and avoid an otherwise duplicate WebSocket
    // frame. Legacy clients keep the eager acknowledgement.
    let runningSeen = false;
    if (!active.requireTerminalResult) {
      await this.session.send({
        type: "job_update",
        status: "running",
        job_id: active.jobId,
        workflow_id: active.workflowId
      });
      runningSeen = true;
    }
    // Guard the framing contract for authoritative runs: a terminal update
    // must never be the first job_update a client sees. The kernel emits
    // running before it can fail, but a run that dies before the kernel
    // starts — or a future reordering there — must not silently drop the
    // acknowledgement.
    const ensureRunningFrame = async (): Promise<void> => {
      if (runningSeen) return;
      runningSeen = true;
      await this.session.send({
        type: "job_update",
        status: "running",
        job_id: active.jobId,
        workflow_id: active.workflowId
      });
    };

    const executionSettled = executePromise
      .then((result) => {
        active.status = result.status;
        active.error = result.error;
        finalOutputs = result.outputs ?? {};
        terminalErrorCode = result.errorCode;
        terminalValidationIssues = result.validationIssues;
        terminalMissingPack = result.missingPack;
      })
      .catch((err) => {
        this.session.logError("job execution failed", err);
        active.status = "failed";
        active.error = formatSanitizedError(err);
      })
      .finally(() => {
        active.finished = true;
      });
    const waitForActivity = createRelayActivityWaiter(
      active.context,
      executionSettled
    );

    const graphNodes =
      (
        active.graph as {
          nodes?: Array<{ id?: unknown; type?: unknown }>;
        }
      ).nodes ?? [];
    const graphNodeMap = new Map<string, { id?: unknown; type?: unknown }>();
    for (const n of graphNodes) {
      if (isString(n.id)) {
        graphNodeMap.set(n.id, n);
      }
    }

    while (!active.finished || active.context.hasMessages()) {
      while (active.context.hasMessages()) {
        const msg = active.context.popMessage();
        if (!msg) break;
        const outbound: Record<string, unknown> = drainMergedStreamFrames(
          { ...msg },
          active.context
        );
        active.session?.onMessageDrained?.(1);
        outbound.job_id ??= active.jobId;
        outbound.workflow_id ??= active.workflowId;
        // Leave a nullish error untouched (the kernel stamps `error: null` on
        // every update) — only sanitize a real error value. Formatting null here
        // would ship the literal string "null" to clients.
        if (outbound.error != null) {
          outbound.error = formatSanitizedError(outbound.error);
        }
        if (outbound.type === "notification" && isString(outbound.content)) {
          outbound.content = sanitizeLargeText(outbound.content);
        }

        // Every message, not just node updates: a `prediction` is where
        // ledger-priced generation spend (Replicate, Gemini, OpenAI, …)
        // reports itself, and this is the path whose terminal status and app
        // settlement read the run's measured cost.
        this._handleNodeProviderCost(active, outbound);
        if (outbound.type === "node_update" && outbound.status === "error") {
          log.error("Node error", {
            jobId: active.jobId,
            nodeId: outbound.node_id,
            error: outbound.error
          });
        } else if (
          outbound.type === "job_update" &&
          outbound.status === "failed"
        ) {
          log.error("Job failed", {
            jobId: active.jobId,
            error: outbound.error
          });
        }

        // Skip messages for constant/input nodes — they produce trivial
        // outputs that don't need to be relayed to the frontend.
        if (
          outbound.type === "output_update" ||
          outbound.type === "node_update" ||
          outbound.type === "generation_complete"
        ) {
          const nodeId = String(outbound.node_id ?? "");
          const node = graphNodeMap.get(nodeId);
          const nodeType = isString(node?.type) ? node.type : "";

          // Skip constant and input nodes entirely
          if (
            nodeType.startsWith("nodetool.constant.") ||
            nodeType.startsWith("nodetool.input.")
          ) {
            continue;
          }

          const meta = this.session.getNodeMetadata?.(nodeType);

          // Stamp an arrival-order `index` on generation_complete, keyed per
          // (job_id, node_id) (the function is job-scoped, so node_id alone
          // suffices). job_id/workflow_id were already backfilled by the
          // outbound spread above.
          if (outbound.type === "generation_complete") {
            const arrivalIndex = generationIndexByNode.get(nodeId) ?? 0;
            outbound.index = arrivalIndex;
            generationIndexByNode.set(nodeId, arrivalIndex + 1);

            // Autosave one generation per generation_complete on the RAW outputs
            // (before the normalize at the bottom of this block strips inline
            // bytes), tagged { jobId, nodeId, index }. This is the autosave
            // cutover (RFC §7, D3): persistence is driven per generation event,
            // not by the terminal node_update{completed} — so an N-execution
            // run persists N distinct generations.
            //
            // Replay dedupe (D8) is keyed on the event's arrival `index`, NOT on
            // a total asset count: a single generation_complete can persist
            // several assets (a `list[image]` output, or media + a text asset),
            // so a count-vs-index gate would under-save the very first run. Two
            // guards, both keyed by (nodeId, index):
            //   - in-run: skip if this arrival slot was already saved this run;
            //   - cross-run: skip if an asset for (jobId, nodeId) already carries
            //     metadata.generation_index === arrivalIndex (a reconnect replay
            //     re-streams the same events with arrivalIndex back at 0..N-1).
            // Server-only (D9): this is the websocket runner; the browser never
            // reaches runJob, so no browser autosave is introduced here.
            if (
              active.executionOptions.assetPersistence === "auto" &&
              meta?.auto_save_asset &&
              outbound.outputs != null
            ) {
              const userId = this.session.requireUserId();
              const slotKey = `${nodeId} ${arrivalIndex}`;
              // Warm the cross-run replay set once per node (on its first
              // generation_complete), then reconcile every later variant
              // against the in-memory set — one DB read per node, not per slot.
              let persistedIndices = persistedIndexByNode.get(nodeId);
              if (persistedIndices === undefined) {
                persistedIndices = new Set<number>();
                // Best-effort like every other persistence on this path: a
                // DB-free run (session persistence in the reliability harness,
                // a misconfigured deployment) must degrade to skipping the
                // replay dedupe, not kill the drain loop and fail the job.
                try {
                  const [persisted] = await Asset.paginate(userId, {
                    jobId: active.jobId,
                    nodeId,
                    limit: 1000
                  });
                  for (const a of persisted) {
                    const gi = (
                      a.metadata as { generation_index?: unknown } | null
                    )?.generation_index;
                    if (isNumber(gi)) persistedIndices.add(gi);
                  }
                } catch (err) {
                  log.warn("generation replay-dedupe read failed", {
                    nodeId,
                    error: err instanceof Error ? err.message : String(err)
                  });
                }
                persistedIndexByNode.set(nodeId, persistedIndices);
              }

              if (
                !autosavedSlots.has(slotKey) &&
                !persistedIndices.has(arrivalIndex)
              ) {
                autosavedSlots.add(slotKey);
                try {
                  await autoSaveAssets(
                    outbound.outputs as Record<string, unknown>,
                    {
                      userId,
                      workflowId: active.workflowId,
                      projectId: active.context.projectId,
                      jobId: active.jobId,
                      nodeId,
                      nodeName:
                        graphNodeTitle(graphNodeMap.get(nodeId)) ??
                        (isString(outbound.node_name)
                          ? outbound.node_name
                          : undefined),
                      textOutputName: primaryTextOutputName(meta),
                      generationIndex: arrivalIndex,
                      properties:
                        (outbound.properties as Record<
                          string,
                          unknown
                        > | null) ?? undefined,
                      nodeType: isString(outbound.node_type)
                        ? outbound.node_type
                        : undefined
                    }
                  );
                } catch (err) {
                  log.warn("autoSaveAssets error", { error: String(err) });
                }
              }
            }
          }

          // Relay output_update for display-sink nodes (Output, Preview) and
          // for streaming or auto-saving generative nodes (FAL / Replicate /
          // Kie / …) so the client receives one event per yielded item — the
          // UI accumulates and renders each generation as it arrives. The
          // Preview node re-emits each chunk it receives on its own terminal
          // `output` handle; relaying those is what lets the preview stream
          // incrementally instead of collapsing to the final value.
          if (outbound.type === "output_update") {
            const isDisplaySink =
              nodeType.includes("Output") || nodeType.endsWith(".Preview");
            const isStreamingLeaf =
              Boolean(meta?.is_streaming_output) ||
              Boolean(meta?.auto_save_asset);
            if (!isDisplaySink && !isStreamingLeaf) continue;
            outputUpdateSeen = true;
          }

          const isNodeError =
            outbound.type === "node_update" && outbound.status === "error";
          if (
            !isNodeError &&
            (active.executionOptions.eventDetail === "terminal" ||
              (active.executionOptions.eventDetail === "outputs" &&
                (outbound.type === "node_update" ||
                  outbound.type === "generation_complete")))
          ) {
            continue;
          }

          // Materialize binary assets to temp URLs before sending over WebSocket
          if (outbound.type === "node_update" && outbound.result != null) {
            outbound.result = await active.context.normalizeOutputValue(
              outbound.result
            );
          }
          if (outbound.type === "output_update" && outbound.value != null) {
            outbound.value = await active.context.normalizeOutputValue(
              outbound.value
            );
          }
          // Normalize generation_complete.outputs the same way node_update.result
          // is treated (raw bytes → temp URLs) before sending over the wire.
          if (
            outbound.type === "generation_complete" &&
            outbound.outputs != null
          ) {
            outbound.outputs = await active.context.normalizeOutputValue(
              outbound.outputs
            );
          }
        }
        if (
          outbound.type === "edge_update" &&
          active.executionOptions.eventDetail !== "full"
        ) {
          continue;
        }
        const status =
          outbound.type === "job_update" ? String(outbound.status ?? "") : "";
        const suppressProvisionalCompletion =
          (Boolean(active.context.appRunContext) &&
            TERMINAL_JOB_STATUSES.includes(status)) ||
          (active.requireTerminalResult &&
            status === "completed" &&
            outbound.result === undefined);
        if (!suppressProvisionalCompletion) {
          if (outbound.type === "job_update") {
            if (status === "running") {
              runningSeen = true;
            } else if (TERMINAL_JOB_STATUSES.includes(status)) {
              if (active.context.appRunContext) {
                await executionSettled;
                await this.settleApplicationInvocation(active);
              }
              await ensureRunningFrame();
            }
          }
          active.appRunFold?.fold(outbound);
          await this.session.send(outbound);
        }
        if (outbound.type === "job_update" && !suppressProvisionalCompletion) {
          if (TERMINAL_JOB_STATUSES.includes(status)) {
            terminalSeen = true;
            if (outbound.result !== undefined) {
              terminalWithResultSeen = true;
            }
          }
        }
      }
      if (!active.finished) {
        await waitForActivity();
      }
    }

    // The authoritative terminal snapshot is consumed in every event-detail
    // mode. Keep it just as client-safe as streamed output_update values;
    // otherwise Outputs/Full can replace a working temp URL with raw media.
    if (Object.keys(finalOutputs).length > 0) {
      finalOutputs = await this.normalizeFinalOutputs(active, finalOutputs);
    }
    if (active.appRunFold) {
      for (const [key, values] of Object.entries(finalOutputs)) {
        const nodeId = this.resolveOutputNodeForKey(active, key)?.id ?? key;
        for (const [index, value] of values.entries()) {
          active.appRunFold.fold({
            type: "output_update",
            job_id: active.jobId,
            node_id: nodeId,
            value,
            disposition: index === 0 ? "replace" : "append",
            done: true
          });
        }
      }
    }

    if (
      active.executionOptions.eventDetail !== "terminal" &&
      !outputUpdateSeen &&
      Object.keys(finalOutputs).length > 0
    ) {
      await this.sendOutputUpdates(active, finalOutputs);
    }

    const relayCompletedAt = performance.now();
    if (active.context.appRunContext) {
      await this.settleApplicationInvocation(active);
    }

    if (
      !terminalSeen ||
      (!terminalWithResultSeen && Object.keys(finalOutputs).length > 0)
    ) {
      await ensureRunningFrame();
      const terminalUpdate: Record<string, unknown> = {
        type: "job_update",
        status: active.status,
        job_id: active.jobId,
        workflow_id: active.workflowId,
        error: active.error,
        result: { outputs: finalOutputs }
      };
      if (terminalValidationIssues && terminalValidationIssues.length > 0) {
        terminalUpdate.validation_issues = terminalValidationIssues;
      }
      if (terminalErrorCode) {
        terminalUpdate.error_code = terminalErrorCode;
      }
      if (terminalMissingPack) {
        terminalUpdate.missing_pack = terminalMissingPack;
      }
      await this.session.send(terminalUpdate);
    }

    const terminalDeliveredAt = performance.now();
    log.info("Job completed", {
      jobId: active.jobId,
      status: active.status,
      executionOptions: active.executionOptions,
      timings: {
        queueMs: active.timings.queueMs,
        graphLoadedMs: active.timings.graphLoadedMs,
        graphHydratedMs: active.timings.graphHydratedMs,
        preRunMs: active.timings.preRunMs,
        persistenceMs: active.timings.persistenceMs,
        executionAndRelayMs: Math.max(
          0,
          relayCompletedAt - active.timings.kernelStartedAt
        ),
        terminalDeliveryMs: Math.max(0, terminalDeliveredAt - relayCompletedAt),
        totalMs: Math.max(0, terminalDeliveredAt - active.timings.acceptedAt)
      }
    });

    await this.persistTerminalJobStatus(active, finalOutputs);
    await this.settleApplicationInvocation(active);
    // Slot release + queue drain happen in the streamJobMessages wrapper's
    // finally, so they run even if the drain loop above throws.
  }

  async reconnectJob(
    jobId: string,
    workflowId?: string,
    lastSeq = 0
  ): Promise<void> {
    // A resilient session is the authoritative answer: the run may be
    // executing on another connection's runner right now, or have finished
    // while this client was away — either way the seq-stamped buffer holds
    // exactly what was missed. Adopt it so this connection's `cancel_job` /
    // `stream_input` / `stop` reach the runner that owns the ExecutionSession.
    const registered = jobRunRegistry.get(this.session.requireUserId(), jobId);
    if (registered) {
      const { replay, incomplete } = registered.attach(
        this.jobDeliveryTarget,
        lastSeq
      );
      if (registered.status === "running") {
        this.adoptedJobIds.add(jobId);
      }
      // Header first, then the missed tail; live frames queue behind them on
      // the session's ordered delivery chain.
      await registered.deliverReplay(this.jobDeliveryTarget, [
        {
          type: "job_resumed",
          job_id: jobId,
          workflow_id: workflowId ?? registered.workflowId ?? null,
          status: registered.status,
          last_seq: registered.lastSeq,
          replay_count: replay.length,
          replay_incomplete: incomplete
        },
        ...replay
      ]);
      return;
    }

    const active = this.activeJobs.get(jobId);
    if (!active) {
      // No session and no in-memory job: the run ended long enough ago that
      // retention elapsed, or this process never had it. A row that already
      // reached a settled outcome is echoed verbatim — a completed run stays
      // completed, and the replay-unavailable note rides alongside as an
      // `error` string explaining only the missing events.
      //
      // Every other row status (queued, scheduled, running) is reported as
      // failed: nothing is left that could
      // ever send this client another frame, and reporting the row as-is
      // parks the UI in a state that never settles — a `queued` row from a
      // dead connection's drained queue reads as "running" with a live Stop
      // button forever.
      // Ownership rule as in the jobs router: another user's row is
      // indistinguishable from a missing one — it must be neither reported
      // nor settled below.
      const row = (await Job.get(jobId)) as Job | null;
      const job =
        row && row.user_id === this.session.requireUserId() ? row : null;
      const settled =
        job != null &&
        (job.status === "completed" ||
          job.status === "failed" ||
          job.status === "cancelled");
      const replayUnavailable =
        job != null && job.status !== "failed" && job.status !== "cancelled";
      // A non-settled row with no session and no in-memory job is a zombie:
      // nothing is left that could ever finish it. Persist the failure when
      // this instance owns the row (or nothing claims it), so the row stops
      // advertising an in-flight run — otherwise every reload rediscovers it,
      // reattaches, and re-reports the same loss forever. A row claimed by
      // another instance is left alone: on a multi-instance deployment this
      // connection may simply have been balanced away from a run that is
      // still executing.
      if (job && !settled) {
        const instanceId = getInstanceId();
        const ownedHere =
          !job.runner_instance ||
          !instanceId ||
          job.runner_instance === instanceId;
        if (ownedHere) {
          try {
            job.markFailed(
              "Run was lost after the execution connection went away."
            );
            await job.save();
          } catch (error) {
            this.session.logError("stale job row cleanup failed", error);
          }
        }
      }
      await this.session.send({
        type: "job_update",
        status: settled ? job.status : "failed",
        job_id: jobId,
        workflow_id: workflowId ?? job?.workflow_id ?? null,
        ...(job
          ? replayUnavailable
            ? {
                error:
                  "Job event replay is unavailable after the execution connection was lost."
              }
            : job.error
              ? { error: job.error }
              : {}
          : { error: `Job ${jobId} not found` })
      });
      return;
    }

    await this.session.send({
      type: "job_update",
      status: active.status,
      job_id: jobId,
      workflow_id: workflowId ?? active.workflowId
    });

    for (const status of Object.values(active.context.getNodeStatuses())) {
      await this.session.send({
        ...status,
        job_id: jobId,
        workflow_id: workflowId ?? active.workflowId
      });
    }
    for (const status of Object.values(active.context.getEdgeStatuses())) {
      await this.session.send({
        ...status,
        job_id: jobId,
        workflow_id: workflowId ?? active.workflowId
      });
    }
  }

  async cancelJob(
    jobId: string,
    workflowId?: string
  ): Promise<Record<string, unknown>> {
    if (!jobId) {
      return { error: "No job_id provided" };
    }

    // A run that's still queued has no ActiveJob yet — drop it from the queue
    // and tell the client it's cancelled before it ever starts.
    const queued = this.jobQueue.remove(jobId);
    if (queued) {
      this.updateUserJobManagers();
      await this.releaseEstimate(queued);
      await this.queuePersistence.get(jobId);
      if (queued.app_run_id) {
        await settleAppRun(this.session.requireUserId(), queued.app_run_id, {
          status: "cancelled"
        });
      }
      const cancelledWorkflowId = queued.workflow_id ?? workflowId ?? null;
      // Mark the persisted queued row cancelled so it leaves the queue in
      // jobs.list too (not just the in-memory queue).
      if (
        resolveRunJobExecutionOptions(
          queued.execution_options,
          queued.require_terminal_result === true
        ).persistence === "job"
      ) {
        try {
          await Job.markCancelledIfActive(jobId, this.session.requireUserId());
        } catch (err) {
          this.session.logError("cancel persistence failed", err);
        }
      }
      await this.session.send({
        type: "job_update",
        status: "cancelled",
        job_id: jobId,
        workflow_id: cancelledWorkflowId
      });
      this.broadcastQueuePositions();
      return {
        message: "Queued job cancelled",
        job_id: jobId,
        workflow_id: cancelledWorkflowId
      };
    }

    const starting = this.startingJobHandles.get(jobId);
    if (starting) {
      starting.cancelled = true;
      starting.controller.abort();
      await this.queuePersistence.get(jobId);
      const userId = this.session.requireUserId();
      const appRunId =
        starting.appRunId ??
        (await findAppRunByInvocation(userId, jobId))?.id;
      if (appRunId) {
        await settleAppRun(userId, appRunId, { status: "cancelled" });
      }
      if (starting.persistence === "job") {
        try {
          await Job.markCancelledIfActive(jobId, userId);
        } catch (err) {
          this.session.logError("cancel persistence failed", err);
        }
      }
      return {
        message: "Job cancellation requested",
        job_id: jobId,
        workflow_id: workflowId ?? starting.workflowId ?? ""
      };
    }

    const active = this.activeJobs.get(jobId);
    if (!active) {
      // Not ours, but possibly still running on the connection that started
      // it (this client reconnected after a drop). Cancel through the
      // session's hooks and persist the row here — the owning runner's own
      // terminal bookkeeping still runs, and its `job_update` reaches this
      // client over the session it just adopted.
      const registered = jobRunRegistry.get(
        this.session.requireUserId(),
        jobId
      );
      if (registered && registered.status === "running") {
        registered.cancel();
        try {
          await Job.markCancelledIfActive(jobId, this.session.requireUserId());
        } catch (err) {
          this.session.logError("cancel persistence failed", err);
        }
        return {
          message: "Job cancellation requested",
          job_id: jobId,
          workflow_id: workflowId ?? registered.workflowId ?? ""
        };
      }
      // Nothing local holds it. With more than one instance the run may be
      // executing on another machine: write the cancellation to its row, which
      // the owning instance's poller picks up.
      const remote = await requestRemoteJobCancel(
        this.session.requireUserId(),
        jobId
      );
      if (remote.cancelled) {
        return {
          message: "Job cancellation requested",
          job_id: jobId,
          workflow_id: workflowId ?? remote.workflowId ?? ""
        };
      }
      return {
        error: "Job not found or already completed",
        job_id: jobId,
        workflow_id: workflowId ?? ""
      };
    }

    if (active.session) {
      active.session.cancel();
    }
    active.status = "cancelled";

    // Persist the cancellation to the DB right away, mirroring the queued
    // branch and the tRPC jobs.cancel path. The runner's own cleanup can lag
    // (it drains in-flight messages before its .finally() persists), so
    // without this the persisted row stays "running" and jobs.list — which the
    // Queue panel reads from — keeps reporting the job as running even though
    // the toolbar Stop already fired.
    //
    // Deliberately NO eager `job_update cancelled` frame here: the kernel's
    // own terminal frame relays through the drain loop AFTER the node-level
    // terminal updates, and an out-of-band frame ahead of them tells the
    // client the job is over while nodes still read "running" — the exact
    // lifecycle violation the reliability harness's mid-run-cancel journeys
    // pin (`lifecycle.running-after-job-terminal`), and what left canvas
    // nodes stuck spinning after a Stop. The `cancel_job` RPC response is the
    // immediate acknowledgement; the ordered terminal arrives a beat later.
    if (
      (active.executionOptions?.persistence ??
        DEFAULT_RUN_JOB_EXECUTION_OPTIONS.persistence) === "job"
    ) {
      try {
        await Job.markCancelledIfActive(jobId, this.session.requireUserId());
      } catch (err) {
        this.session.logError("cancel persistence failed", err);
      }
    }
    const cancelledWorkflowId = workflowId ?? active.workflowId ?? null;

    // Do NOT set active.finished = true here. Let the runner's cancellation
    // propagate through executePromise's .finally() callback so that
    // streamJobMessages can drain remaining messages and persist job state.
    return {
      message: "Job cancellation requested",
      job_id: jobId,
      workflow_id: cancelledWorkflowId ?? ""
    };
  }

  /**
   * `stop` for one run. The run is cancelled here when this connection owns
   * it; otherwise it is executing on the connection that started it — this
   * client only reconnected to it — so it is cancelled through its registered
   * session, or, when nothing local holds it, through its row.
   */
  async stopJob(jobId: string): Promise<void> {
    const starting = this.startingJobHandles.get(jobId);
    if (starting) {
      starting.cancelled = true;
      starting.controller.abort();
      return;
    }
    const active = this.activeJobs.get(jobId);
    if (active) {
      active.session.cancel();
      active.status = "cancelled";
      return;
    }
    const registered = jobRunRegistry.get(this.session.requireUserId(), jobId);
    if (registered && registered.status === "running") {
      registered.cancel();
      return;
    }
    await requestRemoteJobCancel(this.session.requireUserId(), jobId);
  }

  getStatus(jobId?: string) {
    if (jobId) {
      const active = this.activeJobs.get(jobId);
      if (!active) {
        return { status: "not_found", job_id: jobId };
      }
      return {
        status: active.status,
        job_id: active.jobId,
        workflow_id: active.workflowId
      };
    }

    return {
      active_jobs: Array.from(this.activeJobs.values()).map((job) => ({
        job_id: job.jobId,
        workflow_id: job.workflowId,
        status: job.status
      }))
    };
  }

  /**
   * Accumulate provider cost from a completed node_update into the job total.
   *
   * The ledger row is *not* written here. `ExecutionSession` attaches
   * `attachRunCostLedger` to the same context, so every surface — this server,
   * the CLI, the debug harness — records the charge once, from one
   * implementation. Writing it again here would double-count every FAL and kie
   * generation.
   */
  _handleNodeProviderCost(
    active: ActiveJob,
    outbound: Record<string, unknown>
  ): void {
    if (outbound.type === "prediction") {
      this._handlePredictionCost(active, outbound);
      return;
    }
    if (
      outbound.type !== "node_update" ||
      outbound.status !== "completed" ||
      outbound.provider_cost == null
    ) {
      return;
    }
    const providerCost = outbound.provider_cost as ProviderCost;
    const amount = (providerCost as { amount?: unknown }).amount;
    if (isFiniteNumber(amount)) {
      (active.selfReportedCostNodeIds ??= new Set()).add(
        String(outbound.node_id ?? "")
      );
      active.providerCostTotal = (active.providerCostTotal ?? 0) + amount;
    } else {
      // A non-finite amount (NaN/Infinity from a buggy provider call) can't
      // be accumulated above, and JSON can't even represent it faithfully
      // (`JSON.stringify(NaN)` silently becomes `null`). Rather than ship a
      // `provider_cost` the wire contract calls a real number, drop it — the
      // rest of the `node_update` still reports normally.
      delete outbound.provider_cost;
    }
  }

  /**
   * Accumulate a completed unit-billed `prediction` into the run total, priced
   * the way the cost ledger prices it. Replicate, Gemini, OpenAI, MiniMax and
   * ElevenLabs generation reports no `provider_cost` of its own, so without
   * this a run on those providers settled as "nothing measured" and stayed
   * booked at its estimate.
   */
  private _handlePredictionCost(
    active: ActiveJob,
    outbound: Record<string, unknown>
  ): void {
    if (outbound.status !== "completed") return;
    const capability = isString(outbound.capability)
      ? outbound.capability
      : null;
    if (!isUnitBilledCapability(capability)) return;
    const provider = isString(outbound.provider) ? outbound.provider : "";
    const model = isString(outbound.model) ? outbound.model : "";
    if (!provider || !model) return;
    const priced = priceGeneration({
      // Pricing is a pure function of provider, model, quantity and params —
      // `priceGeneration` never reads `userId`, so this must not demand one.
      // `requireUserId()` here turned cost accounting into a throw on any
      // session that has not connected. The guard stays on the paths that do
      // key on identity: registry lookups and spend reservation.
      userId: this.session.userId ?? "",
      provider,
      model,
      capability,
      quantity: 1,
      params: isRecord(outbound.params) ? outbound.params : {}
    });
    if (!priced || !isFiniteNumber(priced.cost)) return;
    const nodeId = String(outbound.node_id ?? "");
    const byNode = (active.predictionCostByNode ??= new Map());
    byNode.set(nodeId, (byNode.get(nodeId) ?? 0) + priced.cost);
  }

  /**
   * What this run cost, as far as anything measured it: node-reported provider
   * charges plus ledger-priced generation on nodes that reported none. Null
   * when nothing measured — which keeps an app invocation standing at its
   * estimate rather than handing the spend back.
   */
  runMeasuredCost(active: ActiveJob): number | null {
    const selfReported = active.selfReportedCostNodeIds;
    let total = active.providerCostTotal ?? 0;
    let measured = active.providerCostTotal != null;
    for (const [nodeId, cost] of active.predictionCostByNode ?? []) {
      // The provider's own number wins over the catalog's estimate for the
      // same node — counting both would double-bill a FAL or kie generation.
      if (selfReported?.has(nodeId)) continue;
      total += cost;
      measured = true;
    }
    return measured && total > 0 ? total : null;
  }

  /**
   * Release everything this connection still holds on the job side: detach the
   * resilient runs (they keep executing and buffering), cancel the ones nobody
   * is left to receive, and mark the queued rows cancelled. Called from the
   * host's `disconnect`.
   */
  async cancelAll(): Promise<void> {
    // A run with a resilient session survives the socket: detach it (frames
    // keep buffering for replay, and `streamJobMessages` keeps draining on
    // this now-socketless runner) instead of cancelling. The session's
    // detach-grace timer bounds how long it may run unattended. A run without
    // one — a chat-triggered workflow, whose owning turn is cancelled anyway
    // — is cancelled as before: nobody is left to receive its output.
    for (const [jobId, job] of this.activeJobs) {
      if (job.runSession) {
        job.runSession.detach(this.jobDeliveryTarget);
        continue;
      }
      job.session?.cancel();
      this.activeJobs.delete(jobId);
    }
    for (const adoptedId of this.adoptedJobIds) {
      jobRunRegistry
        .get(this.session.requireUserId(), adoptedId)
        ?.detach(this.jobDeliveryTarget);
    }
    this.adoptedJobIds.clear();

    // Drain runs that were still queued (never started): the client is gone,
    // so they will never run. Mark their persisted rows cancelled instead of
    // leaving them as orphaned "scheduled" jobs in jobs.list.
    const cancelledQueue: RunJobRequest[] = [];
    for (
      let queued = this.jobQueue.dequeue();
      queued;
      queued = this.jobQueue.dequeue()
    ) {
      cancelledQueue.push(queued);
    }
    this.updateUserJobManagers();
    this.drainQueue();
    for (const queued of cancelledQueue) {
      const queuedId = queued.job_id;
      if (!queuedId) continue;
      await this.releaseEstimate(queued);
      await this.queuePersistence.get(queuedId);
      try {
        if (queued.app_run_id) {
          await settleAppRun(this.session.requireUserId(), queued.app_run_id, {
            status: "cancelled"
          });
        }
        await Job.markCancelledIfActive(
          queuedId,
          this.session.requireUserId()
        );
      } catch (err) {
        this.session.logError("disconnect queue cancellation failed", err);
      }
    }

    const startingIds = new Set<string>(this.dequeuedJobs);
    for (const handle of this.startingJobHandles.values()) {
      handle.cancelled = true;
      handle.controller.abort();
      startingIds.add(handle.jobId);
    }

    for (const dequeuedId of startingIds) {
      try {
        const run = await findAppRunByInvocation(
          this.session.requireUserId(),
          dequeuedId
        );
        if (run) {
          await settleAppRun(this.session.requireUserId(), run.id, {
            status: "cancelled"
          });
        }
        await Job.markCancelledIfActive(
          dequeuedId,
          this.session.requireUserId()
        );
      } catch (err) {
        this.session.logError(
          "disconnect dequeued-job cancellation failed",
          err
        );
      }
    }
  }
}
