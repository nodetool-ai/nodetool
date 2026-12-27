import { validateGraph } from "@nodetool-ai/node-sdk";
import type { GenerationAdmission } from "../generation-lifecycle.js";
import { findMissingPacks } from "../missing-packs.js";
import type { MissingPackDetails } from "@nodetool-ai/protocol";
import {
  registerWorkflowRunTrace,
  settleRegisteredRunTrace
} from "./run-trace-lifecycle.js";
/**
 * Running a saved workflow, as a service every host can call in-process.
 *
 * This is what `POST /api/workflows/:id/run|debug` does minus Request/Response
 * parsing: find the workflow, refuse a graph whose model selections cannot be
 * honoured, create the job row, run it, finalize the row, and shape the payload
 * — plain `/run` or the debug report. The interactive path parks escalations in
 * the {@link debugSessions} registry and hands back the session event.
 *
 * The websocket package keeps the Fastify routes and calls this; the agent
 * tools call it directly, so `run_workflow` no longer needs a server listening
 * on localhost to run a workflow.
 */

import { createLogger } from "@nodetool-ai/config";
import { BoundedHandle, type RunResult } from "@nodetool-ai/kernel";
import { Asset, Job, Project, Workflow, getSecret } from "@nodetool-ai/models";
import {
  hydrateGraphNodeFlags,
  propertyTypesForMetadata,
  type NodeMetadata,
  type NodeRegistry
} from "@nodetool-ai/node-sdk";
import type { NodeDescriptor } from "@nodetool-ai/protocol";
import { COMFY_RUN_MODE, collapseComfyGraph, isPythonNodeType } from "@nodetool-ai/protocol";
import type {
  NodeExecutor,
  ProcessingContext,
  StorageAdapter,
  PythonJobLifecycle
} from "@nodetool-ai/runtime";
import { ExecutionSession } from "../session.js";
import { normalizeGraph, toRawGraphInput } from "../normalize-graph.js";
import {
  planPartialRun,
  previousGenerationFromAssets,
  unknownNodeIds,
  type PartialRunDeps,
  type PreviousGeneration,
  type ReusedNode
} from "../partial-run.js";
import type { RawGraphInput } from "../types.js";
import {
  collectPreflightIssues,
  formatPreflightDetail,
  unsetModelErrors,
  withRunParams,
  type RunModelCatalogs
} from "../preflight.js";
import { collectExecutionSummary } from "../debug/collector.js";
import { createJobProgressRecorder } from "./job-progress.js";
import type { ExecutionSummary } from "../debug/types.js";
import {
  buildRunVerdict,
  collectInterventionWarnings
} from "../debug/verdict.js";
import { rewriteOutputNames } from "../output-names.js";
import { registerActiveRun } from "./active-runs.js";
import {
  debugSessions,
  DebugSession,
  InteractiveEscalationHandle,
  INTERACTIVE_DECISION_TIMEOUT_MS,
  TooManyDebugSessionsError,
  type DebugSessionEvent
} from "./debug-sessions.js";
import {
  buildWorkspaceExecutionContext,
  resolveProjectWorkspace,
  type ProjectWorkspaceResolution
} from "./workflow-workspace.js";
import {
  isFunctionValue,
  isNumber,
  isRecord,
  isString
} from "../predicates.js";

// The preflight moved to `../preflight.ts` so `ExecutionSession` can run the
// same checks without importing the models database. Re-exported here because
// this module is where every host already reaches for them.
export {
  modelSelectionErrors,
  unconfiguredProviderErrors,
  formatPreflightDetail,
  ExecutionPreflightError
} from "../preflight.js";
export type {
  CredentialResolver,
  ExecutionPreflightIssue,
  RunModelCatalogs
} from "../preflight.js";

const log = createLogger("nodetool.execution.workflow-run");

type WorkflowRunResult = RunResult;

/**
 * Hydrate a saved graph for the kernel: registry-resolved execution flags,
 * plus each node's declared input types under `propertyTypes`.
 *
 * Flags-only hydration leaves `propertyTypes` unset, and the kernel reads
 * list-ness only from that map — so a genuine `list[...]` fan-in (several
 * upstreams wired into one input, exactly what the editor and the graph DSL
 * produce) was rejected by correlation analysis as "receives N edges but is
 * not a list type". The full-fat alternative (`Graph.loadFromDict` with a
 * resolver, the websocket runner's path) drops every node type this registry
 * cannot resolve, which a service run over a saved workflow must not do — an
 * unknown type has to fail loudly at executor resolution, not vanish. So:
 * flags hydration keeps every node, and the property-type map is stamped from
 * metadata per node where the registry can speak.
 */
function hydrateRunGraph(
  graph: Parameters<typeof hydrateGraphNodeFlags>[0],
  registry: NodeRegistry
): ReturnType<typeof hydrateGraphNodeFlags> {
  const hydrated = hydrateGraphNodeFlags(graph, registry);
  for (const node of hydrated.nodes) {
    const metadata = registry.resolveMetadata(node.type);
    if (!metadata) continue;
    node.propertyTypes = {
      ...propertyTypesForMetadata(metadata),
      ...(node.propertyTypes ?? {})
    };
  }
  // Resolver-style hydration stamps each node's `name` with the registry
  // title, which would outrank an Output node's public `name` *property* in
  // the kernel's collection key. Flags hydration does not stamp one, but the
  // rewrite makes the two paths agree and is what ExecutionSession applies.
  rewriteOutputNames(hydrated);
  return hydrated;
}

/**
 * What the host brings to a run: the node registry, and — for a host that also
 * owns a Python worker — how to resolve a Python node and how to wake the
 * bridge. A host with neither (the agent tools, a test) supplies just the
 * registry and gets registry-only resolution.
 */
export interface WorkflowRunEnvironment {
  registry: NodeRegistry;
  resolveExecutor?: (node: {
    id: string;
    type: string;
    [key: string]: unknown;
  }) => NodeExecutor;
  ensurePythonBridge?: () => Promise<void>;
  /** Host-owned shared worker. The session brackets the job without closing it. */
  pythonBridge?: PythonJobLifecycle;
  /**
   * Attach host-provided model interfaces (asset persistence, message
   * storage, …) to the run's ProcessingContext before execution. Without it
   * nodes that persist artifacts — every image Output — fail their run.
   */
  configureContext?: (context: ProcessingContext) => void;
  /**
   * The store `asset://<id>` inputs resolve through, and the temp store for
   * runtime-materialized refs. A host that brings neither runs with a context
   * that can write assets but not read them.
   */
  assetStorage?: StorageAdapter | null;
  storage?: StorageAdapter | null;
  /**
   * Save one generation of an auto-saving node (`auto_save_asset`) as assets,
   * as the editor's runs do. A later partial run reuses them in place of
   * running the node again. The run awaits every save before it settles the
   * job. Without it a saved-workflow run leaves no generations behind.
   */
  persistGeneration?: (generation: RunGeneration) => Promise<void>;
  /**
   * Checked before each provider call the run makes. A host whose entrance
   * admitted nothing up front (an MCP session) passes its credit and quota
   * check here.
   */
  admitGeneration?: GenerationAdmission;
}

/** One committed result of an auto-saving node in a saved-workflow run. */
export interface RunGeneration {
  userId: string;
  workflowId: string;
  /** The run's project. A saved output becomes a file in its folder. */
  projectId: string | null;
  jobId: string;
  nodeId: string;
  /** The node's title, or its type when it has none. */
  nodeName: string;
  nodeType: string;
  /** k-th generation of this node in this run. */
  index: number;
  /** The result dict, as `process()` returned it. */
  outputs: Record<string, unknown>;
  /** Scalar inputs the node ran with, when the actor reported them. */
  properties: Record<string, unknown> | null;
}

export interface RunWorkflowOptions {
  /**
   * The saved workflow to run. With {@link RunWorkflowOptions.graph} nothing
   * is looked up and this is only the label the job row and the cost ledger
   * carry, so a run that belongs to no workflow passes `""`.
   */
  workflowId: string;
  userId: string;
  /**
   * Run this graph instead of the one stored on `workflowId`.
   *
   * A caller that assembles a graph on the fly — `render_timeline` builds a
   * `nodetool.timeline.RenderTimeline` graph (D12,
   * docs/plans/motion-graphics.md) — gets the job row, the logs, the progress
   * messages and cancel without first saving a workflow nobody asked for.
   */
  graph?: RawGraphInput;
  /**
   * Name for the job row. A graph run has no workflow to name it, so without
   * this the job lists as an unlabelled row.
   */
  jobName?: string;
  /**
   * The run environment, or a lazy resolver for it. Pass the resolver form
   * when constructing the environment is expensive (registry bootstrap,
   * Python bridge): it is awaited only after the cheap not-found and
   * model-selection checks have passed.
   */
  environment: WorkflowRunEnvironment | (() => Promise<WorkflowRunEnvironment>);
  params?: Record<string, unknown>;
  /**
   * Run only these nodes and what they need upstream. Unrelated branches and
   * downstream nodes are not executed. Unknown ids are refused with a 400.
   */
  nodeIds?: string[];
  /**
   * With {@link RunWorkflowOptions.nodeIds}: feed an upstream generative node
   * (`auto_save_asset`) from its previous saved generation instead of running
   * it again. Defaults to true. Ignored for an inline graph run, which has no
   * saved generations.
   */
  reuseResults?: boolean;
  /** Return the full debug report (summary + verdict) instead of the run row. */
  debug?: boolean;
  /**
   * Detach the run: the call returns as soon as the job row exists, and the
   * run finishes on its own, writing its status and outputs onto the job.
   * The caller polls `get_job` (or `nodetool.jobs.wait`) for the result.
   */
  background?: boolean;
  /**
   * Bubble node failures up to the caller instead of resolving them here: the
   * call returns as soon as a node invocation escalates and the run stays
   * parked until a verdict arrives via {@link submitEscalationVerdict}.
   */
  interactive?: boolean;
  maxDecisions?: number;
  maxRetriesPerNode?: number;
  decisionTimeoutMs?: number;
  /**
   * Injected so a host that mocks workspace resolution (the websocket tests
   * do) keeps controlling it. Defaults to the folder of the run's project.
   */
  resolveWorkspace?: (
    projectId: string | null,
    userId: string
  ) => Promise<ProjectWorkspaceResolution>;
  catalogs?: RunModelCatalogs;
  /**
   * The project this run belongs to, when the caller knows one. Neither a
   * workflow row nor a job row carries a project today, so nothing here can
   * derive it — a caller that has the context (a project's agent thread, a
   * document's run) passes it, and every other caller leaves the ledger rows
   * with a null project rather than defaulting them into the loose bucket.
   */
  projectId?: string | null;
  /** The project document this run is producing, when the caller names one. */
  documentId?: string | null;
}

/**
 * A run's answer. `error` is a refusal the caller turns into its own transport
 * error (an HTTP status, a tool error object); anything genuinely exceptional
 * still throws.
 */
export type RunWorkflowOutcome =
  | { kind: "payload"; payload: Record<string, unknown> }
  | { kind: "error"; status: number; detail: string; missingPack?: MissingPackDetails };

/**
 * Server-side ceilings for the interactive bounds a caller may ask for. A
 * number nobody would type by hand — a decision timeout of a day, ten thousand
 * decisions — is clamped rather than honored.
 */
export const MAX_INTERACTIVE_DECISIONS = 100;
export const MAX_INTERACTIVE_RETRIES_PER_NODE = 20;
export const MAX_INTERACTIVE_DECISION_TIMEOUT_MS = 30 * 60_000;

/**
 * An interactive-run bound: an integer in `[min, max]`, or undefined.
 * Out-of-range highs clamp to `max`; anything that is not a sane integer (NaN,
 * Infinity, negatives, fractions) is undefined so the caller gets the default
 * instead of a bound that fails every decision instantly.
 */
export function boundedRunOption(
  value: number | undefined,
  min: number,
  max: number
): number | undefined {
  if (!isNumber(value) || !Number.isInteger(value) || value < min) {
    return undefined;
  }
  return Math.min(value, max);
}

/**
 * Mark a job failed and persist it, best effort. A row that already settled,
 * a cancel above all, keeps its status.
 */
async function markJobFailed(job: Job, message: string): Promise<void> {
  try {
    job.markFailed(message);
    await job.saveIfActive();
  } catch (saveError) {
    log.warn("failed to persist failed job status", {
      jobId: job.id,
      error: String(saveError)
    });
  }
}

/**
 * How much serialized output a job row will carry. Outputs are normally
 * asset refs and short strings; a run that emits a megabyte of text should
 * not turn every `get_job` into that megabyte, so past this the row records
 * the handle names instead and the caller reads the values from the assets.
 */
export const MAX_PERSISTED_OUTPUT_BYTES = 256_000;

/**
 * Drop inline bytes from an asset ref that already says where its bytes live.
 *
 * A media output travels as `{type, data: "<base64>", asset_id, uri}` — the
 * bytes and the handle, both. The job row wants only the handle: it is read
 * back by `get_job`, which hands it to an agent. Carrying the base64 pushed
 * every real media run past {@link MAX_PERSISTED_OUTPUT_BYTES}, so the row
 * recorded the omission marker instead of the asset the run produced, and a
 * caller that ran a render in the background could not find its video.
 *
 * A ref with no `asset_id` and no `uri` keeps its `data`: dropping that loses
 * the only copy.
 */
export function withoutInlineAssetBytes(
  outputs: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(outputs).map(([key, value]) => [
      key,
      stripInlineBytes(value)
    ])
  );
}

/** {@link withoutInlineAssetBytes}, one output value deep. */
function stripInlineBytes(value: unknown) {
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) {
      items.push(stripInlineBytes(item));
    }
    return items;
  }
  if (!isRecord(value)) return value;
  const record = { ...value };
  for (const [key, item] of Object.entries(record)) {
    record[key] = stripInlineBytes(item);
  }
  const hasHandle =
    (isString(record["asset_id"]) && record["asset_id"] !== "") ||
    (isString(record["uri"]) && record["uri"] !== "");
  if (hasHandle && isString(record["data"])) record["data"] = null;
  return record;
}

/** What the row holds instead of an outputs bag it cannot carry. */
export interface OmittedOutputs {
  omitted: true;
  reason: string;
  handles: string[];
}

/**
 * The outputs to store on the job row, or a marker naming the handles when
 * they are too big to keep. Pure so the size rule is pinned by a test.
 */
export function persistableOutputs(
  outputs: Record<string, unknown>
): Record<string, unknown> | OmittedOutputs {
  let size: number;
  try {
    size = JSON.stringify(outputs).length;
  } catch {
    // Circular or otherwise unserializable — the row cannot hold it either.
    size = Number.POSITIVE_INFINITY;
  }
  if (size <= MAX_PERSISTED_OUTPUT_BYTES) return outputs;
  const omitted: OmittedOutputs = {
    omitted: true,
    reason:
      `Outputs were ${Number.isFinite(size) ? `${size} bytes` : "not serializable"}, ` +
      `over the ${MAX_PERSISTED_OUTPUT_BYTES}-byte limit for a job row. ` +
      "Re-run the workflow with run_workflow to read them, or read the " +
      "assets the run produced.",
    handles: Object.keys(outputs)
  };
  return omitted;
}

/** How many log entries a job row keeps — the tail, which explains a failure. */
export const MAX_PERSISTED_LOG_ENTRIES = 200;

/** Per-entry ceiling, so one runaway line cannot fill the row. */
const MAX_LOG_CONTENT_CHARS = 2000;

/** One persisted log line, in the shape `get_job_logs` hands back. */
export interface PersistedJobLog extends Record<string, unknown> {
  severity: string;
  node_id: string | null;
  node_name: string | null;
  content: string;
}

/**
 * The run's log tail plus one line per node that failed.
 *
 * `job.logs` had no writer at all: every `get_job_logs` call answered
 * `total_logs: 0`, and `debug_workflow` reported an empty `logs` array, so the
 * one tool an agent reaches for after a background run went wrong could not
 * tell it anything. The messages are already folded for the debug payload;
 * this keeps the part that survives the run.
 */
export function persistableLogs(summary: ExecutionSummary): PersistedJobLog[] {
  const entries: PersistedJobLog[] = summary.logs.map((log) => ({
    severity: log.severity,
    node_id: log.nodeId,
    node_name: log.nodeName ?? null,
    content: log.content.slice(0, MAX_LOG_CONTENT_CHARS)
  }));
  for (const node of summary.nodes) {
    if (!node.error) continue;
    entries.push({
      severity: "error",
      node_id: node.nodeId,
      node_name: node.nodeName ?? null,
      content: `${node.nodeType ?? "node"} failed: ${node.error}`.slice(
        0,
        MAX_LOG_CONTENT_CHARS
      )
    });
  }
  return entries.slice(-MAX_PERSISTED_LOG_ENTRIES);
}

async function finalizeWorkflowRunJob(
  job: Job,
  result: WorkflowRunResult
): Promise<void> {
  if (result.status === "completed") {
    job.markCompleted();
  } else if (result.status === "cancelled") {
    job.markCancelled();
  } else {
    job.markFailed(result.error ?? "Workflow run failed");
  }
  // Without this a detached run had nowhere to leave its results: the job row
  // carried a status and nothing else, so `get_job` on a completed background
  // job answered "completed" and the caller could never read what it produced.
  job.metadata_json = {
    ...(job.metadata_json ?? {}),
    outputs: persistableOutputs(withoutInlineAssetBytes(result.outputs ?? {}))
  };
  job.logs = persistableLogs(collectExecutionSummary(result.messages));
  // Conditional: a run cancelled through `jobs.cancel` or `cancel_job` may
  // still finish on its own, and its outcome must not replace the cancel.
  await job.saveIfActive();
}

export function buildWorkflowRunPayload(
  jobId: string,
  workflowId: string,
  result: WorkflowRunResult,
  debug: boolean,
  extras: { background: boolean }
) {
  const packDetails: Pick<WorkflowRunResult, "missingPack"> = {};
  if (result.missingPack) {
    packDetails.missingPack = result.missingPack;
  }
  if (debug) {
    // The debug surface reports what actually happened — per-node status and
    // errors, logs, edges, LLM calls, outputs — plus the same verdict the CLI
    // harness computes.
    const summary = collectExecutionSummary(result.messages);
    const verdict = buildRunVerdict(summary, {
      ok: result.status === "completed",
      status: result.status,
      error: result.error ?? null
    });
    // Supervisor decisions are warnings, never issues — a rescued run still
    // completed — but without them a supervised run reads as "ran clean".
    const warnings = collectInterventionWarnings("Server", summary);
    return {
      ...packDetails,
      job_id: jobId,
      workflow_id: workflowId,
      status: result.status,
      outputs: result.outputs,
      error: result.error ?? null,
      summary,
      verdict:
        warnings.length > 0
          ? {
              ...verdict,
              headline: verdict.ok
                ? `${verdict.headline} (supervised)`
                : verdict.headline,
              warnings
            }
          : verdict
    };
  }

  return {
    ...packDetails,
    job_id: jobId,
    workflow_id: workflowId,
    status: result.status,
    outputs: result.outputs,
    error: result.error ?? null,
    message_count: result.messages.length,
    background: extras.background
  };
}

/** One escalated/running/done payload shape for every interactive response. */
/** A session whose run has not settled, as a poll answers it. */
export type RunningSessionPayload = {
  status: "running";
  session_id: string;
  job_id: string;
  workflow_id: string | null;
  /** What the run reports doing now, when it reports anything. */
  progress?: Record<string, unknown>;
};

export function debugSessionEventPayload(
  session: DebugSession,
  event: DebugSessionEvent
) {
  switch (event.kind) {
    case "done":
      return { ...event.report, session_id: session.id };
    case "escalated":
      return {
        status: "escalated",
        session_id: session.id,
        job_id: session.jobId,
        workflow_id: session.workflowId,
        escalation_id: event.escalationId,
        escalation: event.escalation,
        resolve:
          `POST /api/debug/sessions/${session.id}/verdict with ` +
          `{"escalation_id": "${event.escalationId}", "verdict": {"action": ...}} — ` +
          `allowed actions: ${event.escalation.allowedActions.join(", ")}. ` +
          "The run is parked on this node until a verdict arrives; an " +
          "unanswered escalation fails closed on the decision timeout."
      };
    case "running": {
      const progress = session.progress();
      const payload: RunningSessionPayload = {
        status: "running",
        session_id: session.id,
        job_id: session.jobId,
        workflow_id: session.workflowId
      };
      if (progress) payload.progress = progress;
      return payload;
    }
  }
}

/** What a run with `node_ids` executed, and what it reused instead. */
export interface PartialRunReport {
  node_ids: string[];
  /** Every node the run executed: the selection and what it needed upstream. */
  ran: string[];
  /** Upstream nodes fed from a previous generation instead of running. */
  reused: ReusedNode[];
}

/**
 * The node's previous generation from the assets its earlier runs saved, in
 * this workflow. A multi-selection (`selected_generations`) streams several
 * generations in the editor; one run cannot reproduce that, so the node runs.
 */
async function loadPreviousGeneration(
  userId: string,
  workflowId: string,
  node: NodeDescriptor,
  metadata: NodeMetadata
): Promise<PreviousGeneration | null> {
  const ui = node.ui_properties ?? {};
  const selected = ui["selected_generations"];
  if (Array.isArray(selected) && selected.length >= 2) return null;
  const pinned = ui["selected_generation"];
  const pinnedId = isString(pinned) && pinned !== "" ? pinned : undefined;
  const chosen = pinnedId
    ? await Asset.find(userId, pinnedId)
    : (await Asset.paginate(userId, { workflowId, nodeId: node.id, limit: 1 }))[0][0];
  if (!chosen || chosen.workflow_id !== workflowId || chosen.node_id !== node.id) {
    return null;
  }
  const rows = chosen.job_id
    ? await Asset.listByJobNode(userId, workflowId, node.id, chosen.job_id)
    : [chosen];
  return previousGenerationFromAssets(
    rows,
    metadata,
    chosen.id
  );
}

/** A run payload, with `partial_run` added when the run had `node_ids`. */
function withPartialRun(
  payload: Record<string, unknown>,
  partialRun: PartialRunReport | null
): Record<string, unknown> {
  if (partialRun) {
    payload["partial_run"] = partialRun;
  }
  return payload;
}

/**
 * Copy the plain objects and arrays of an output value, sharing everything
 * else (bytes, typed arrays, class instances). A host's save writes handles
 * (`asset_id`, `uri`) onto the media records it stores, and the original
 * records are still flowing to downstream nodes.
 */
function copyRecords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyRecords);
  if (!isRecord(value)) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, copyRecords(item)])
  );
}

/**
 * The title the editor gave a graph node (`ui_properties.title`), or
 * undefined when it has none. A saved output is named after it.
 */
export function graphNodeTitle(node: unknown): string | undefined {
  if (!isRecord(node) || !isRecord(node["ui_properties"])) return undefined;
  const title = node["ui_properties"]["title"];
  return isString(title) && title.trim() ? title.trim() : undefined;
}

interface GenerationSaves {
  /** Resolves once every save started so far has finished. */
  settle: () => Promise<void>;
}

/**
 * Hand each `generation_complete` of an auto-saving node to the host's
 * `persistGeneration`. A failed save is logged, never fails the run: the
 * outputs are still on the job.
 */
function saveGenerations(
  context: ProcessingContext,
  registry: NodeRegistry,
  persist: (generation: RunGeneration) => Promise<void>,
  run: {
    userId: string;
    workflowId: string;
    projectId: string | null;
    jobId: string;
  },
  titles: ReadonlyMap<string, string>
): GenerationSaves {
  const pending: Promise<void>[] = [];
  const indexByNode = new Map<string, number>();
  context.addMessageListener((msg) => {
    if (msg.type !== "generation_complete") return;
    if (!registry.getMetadata(msg.node_type)?.auto_save_asset) return;
    const index = indexByNode.get(msg.node_id) ?? 0;
    indexByNode.set(msg.node_id, index + 1);
    pending.push(
      persist({
        ...run,
        nodeId: msg.node_id,
        nodeName: titles.get(msg.node_id) ?? msg.node_name,
        nodeType: msg.node_type,
        index,
        outputs: Object.fromEntries(
          Object.entries(msg.outputs).map(([key, value]) => [
            key,
            copyRecords(value)
          ])
        ),
        properties: msg.properties ?? null
      }).catch((error: unknown) => {
        log.warn("generation save failed", {
          nodeId: msg.node_id,
          error: error instanceof Error ? error.message : String(error)
        });
      })
    );
  });
  return {
    settle: async () => {
      await Promise.all(pending);
    }
  };
}

/**
 * Run a saved workflow end to end. Everything the HTTP route did except read
 * the request and write the response.
 */
export async function runWorkflow(
  options: RunWorkflowOptions
): Promise<RunWorkflowOutcome> {
  const { userId } = options;
  let workflowId = options.workflowId;
  const params = options.params ?? {};
  const debug = options.debug === true;
  const interactive = options.interactive === true;

  // One normalization for every host: `data` → `properties`, editor-only nodes
  // (Comment/Group/Reroute) pruned, and edges typed from `edge_type` or the
  // legacy `type`.
  let runnableGraph: ReturnType<typeof normalizeGraph>;
  let workflowProjectId = options.projectId ?? null;
  if (options.graph) {
    runnableGraph = collapseComfyGraph(normalizeGraph(options.graph));
    if (workflowProjectId && workflowProjectId !== "default") {
      await Project.requireOwned(userId, workflowProjectId);
    }
  } else {
    const workflow = await Workflow.find(userId, workflowId);
    if (!workflow) {
      return { kind: "error", status: 404, detail: "Workflow not found" };
    }
    // The caller may have named it by its short id.
    workflowId = workflow.id;

    const runMode = workflow.run_mode ?? "workflow";
    if (runMode !== "workflow" && runMode !== COMFY_RUN_MODE) {
      return {
        kind: "error",
        status: 400,
        detail: `Workflow run mode "${runMode}" is not supported by the standalone backend`
      };
    }
    workflowProjectId = workflow.project_id;
    if (
      options.projectId !== undefined &&
      options.projectId !== null &&
      options.projectId !== workflow.project_id
    ) {
      return {
        kind: "error",
        status: 400,
        detail: "Workflow is owned by another project"
      };
    }
    // A Comfy workflow runs as one Comfy Cloud job, not node by node.
    runnableGraph = collapseComfyGraph(normalizeGraph(workflow.getGraph()));
  }

  const nodeIds =
    options.nodeIds && options.nodeIds.length > 0
      ? [...new Set(options.nodeIds)]
      : null;
  if (nodeIds) {
    const unknown = unknownNodeIds(runnableGraph, nodeIds);
    if (unknown.length > 0) {
      return {
        kind: "error",
        status: 400,
        detail: `Unknown node ids in node_ids: ${unknown.join(", ")}`
      };
    }
  }

  // Resolve the environment only after the cheap checks: a 404 on a missing
  // workflow or a 400 on a bad model selection must not depend on (or be
  // masked by) a cold runtime bootstrap. A partial run needs the registry
  // before the preflight, which must check only the nodes that will run.
  let resolvedEnvironment: WorkflowRunEnvironment | null = null;
  const resolveEnvironment = async (): Promise<WorkflowRunEnvironment> => {
    resolvedEnvironment ??= isFunctionValue(options.environment)
      ? await options.environment()
      : options.environment;
    return resolvedEnvironment;
  };

  let partialRun: PartialRunReport | null = null;
  if (nodeIds) {
    const { registry } = await resolveEnvironment();
    const reuse =
      options.reuseResults !== false && !options.graph && workflowId !== "";
    const deps: PartialRunDeps = {
      getMetadata: (nodeType) => registry.getMetadata(nodeType)
    };
    if (reuse) {
      deps.loadPreviousGeneration = (node, metadata) =>
        loadPreviousGeneration(userId, workflowId, node, metadata);
    }
    const plan = await planPartialRun(hydrateRunGraph(runnableGraph, registry), nodeIds, deps);
    if (plan.kind === "unknown_nodes") {
      return {
        kind: "error",
        status: 400,
        detail: `Unknown node ids in node_ids: ${plan.ids.join(", ")}`
      };
    }
    runnableGraph = plan.graph;
    partialRun = { node_ids: nodeIds, ran: plan.ran, reused: plan.reused };
  }

  // The same refusal `ExecutionSession` raises, one layer up: a provider that
  // would construct without its key fails mid-run today, after the upstream
  // half of the graph is paid for. Refuse here, before the job row exists,
  // and name the secret.
  const preflightIssues = await collectPreflightIssues(runnableGraph, {
    catalogs: options.catalogs,
    params,
    resolveSecret: (key) => getSecret(key, userId),
    userId
  });
  if (preflightIssues.length > 0) {
    return {
      kind: "error",
      status: 400,
      detail: formatPreflightDetail(preflightIssues)
    };
  }

  const environment = await resolveEnvironment();

  const registry = environment.registry;
  const missingPack = await findMissingPacks(runnableGraph, registry, { loadWorkflow: (id) => Workflow.find(userId, id) });
  if (missingPack) {
    return { kind: "error", status: 424, detail: "Workflow requires node packs that are not installed.", missingPack };
  }
  if (runnableGraph.nodes.some((node) => registry.availability(node.type) === "catalog")) {
    const report = validateGraph(runnableGraph, registry);
    return {
      kind: "error",
      status: 400,
      detail: report.issues.filter((issue) => issue.severity === "error").map((issue) => issue.message).join("\n")
    };
  }
  // The cheap preflight above ran before the registry existed. Unpicked models
  // need its metadata, and are refused here, still before the job row.
  const unsetModels = unsetModelErrors(withRunParams(runnableGraph, params), registry);
  if (unsetModels.length > 0) {
    return {
      kind: "error",
      status: 400,
      detail: formatPreflightDetail(
        unsetModels.map((message) => ({ kind: "unset_model", message }))
      )
    };
  }
  const hasPythonNode = runnableGraph.nodes.some((node) => {
    const nodeType = isString(node.type) ? node.type : "";
    const availability = registry.availability(nodeType);
    return nodeType !== "" && (
      availability === "python" || (availability === "unknown" && isPythonNodeType(nodeType))
    );
  });
  if (hasPythonNode && environment.ensurePythonBridge) {
    await environment.ensurePythonBridge();
  }

  // The run's folder is read once, here, and kept for the whole run: a run
  // started in one project keeps writing there whatever happens to the
  // workflow afterwards. An unreachable folder refuses the run before its job
  // row exists, and no other folder stands in for it.
  const folder = await (options.resolveWorkspace ?? resolveProjectWorkspace)(
    workflowProjectId,
    userId
  );
  if (!folder.ok) {
    return { kind: "error", status: 409, detail: folder.reason };
  }
  const workspace = folder.workspace;

  const job = (await Job.create({
    workflow_id: workflowId,
    user_id: userId,
    status: "running",
    name: options.jobName ?? "",
    params,
    graph: runnableGraph,
    project_id: workflowProjectId ?? "default"
  })) as Job;

  // Everything after the row exists must finalize it. Node-flag hydration and
  // the run itself can both throw (fs, registry) — a bare throw here stranded
  // the row at "running" forever.
  let execution: ExecutionSession;
  let executionContext: ProcessingContext | null = null;
  let interactiveHandle: InteractiveEscalationHandle | null = null;
  let supervisorHandle: BoundedHandle | null = null;
  let generationSaves: GenerationSaves | null = null;
  try {
    if (interactive) {
      // `BoundedHandle` keeps the same guarantees an LLM supervisor gets —
      // decision/retry caps, a per-decision timeout that fails closed, sticky
      // verdicts — just with a timeout sized for an agent's tool round trip.
      const maxDecisions = boundedRunOption(
        options.maxDecisions,
        1,
        MAX_INTERACTIVE_DECISIONS
      );
      const maxRetriesPerNode = boundedRunOption(
        options.maxRetriesPerNode,
        0,
        MAX_INTERACTIVE_RETRIES_PER_NODE
      );
      interactiveHandle = new InteractiveEscalationHandle();
      const bounds: ConstructorParameters<typeof BoundedHandle>[1] = {
        decisionTimeoutMs:
          boundedRunOption(
            options.decisionTimeoutMs,
            1,
            MAX_INTERACTIVE_DECISION_TIMEOUT_MS
          ) ?? INTERACTIVE_DECISION_TIMEOUT_MS
      };
      if (maxDecisions !== undefined) {
        bounds.maxDecisions = maxDecisions;
      }
      if (maxRetriesPerNode !== undefined) {
        bounds.maxRetriesPerNode = maxRetriesPerNode;
      }
      supervisorHandle = new BoundedHandle(interactiveHandle, bounds);
    }
    const resolveExecutor =
      environment.resolveExecutor ??
      ((node: { id: string; type: string; [key: string]: unknown }) =>
        registry.resolve(node));
    executionContext = buildWorkspaceExecutionContext({
      jobId: job.id,
      workflowId,
      projectId: workflowProjectId,
      userId,
      workspace,
      storage: environment.storage ?? null,
      assetStorage: environment.assetStorage ?? null,
      durableFalGenerations: true,
      admitGeneration: environment.admitGeneration
    });
    environment.configureContext?.(executionContext);
    if (environment.persistGeneration && !options.graph && workflowId) {
      generationSaves = saveGenerations(
        executionContext,
        registry,
        environment.persistGeneration,
        {
          userId,
          workflowId,
          projectId: executionContext.projectId,
          jobId: job.id
        },
        new Map(
          runnableGraph.nodes.flatMap((node): Array<[string, string]> => {
            const title = graphNodeTitle(node);
            return title ? [[node.id, title]] : [];
          })
        )
      );
    }
    await registerWorkflowRunTrace(executionContext, { jobId: job.id, workflowId: workflowId || null, inlineGraph: Boolean(options.graph) });
    executionContext.addMessageListener(
      createJobProgressRecorder({
        write: async (progress) => {
          await Job.recordProgressIfActive(job.id, { ...progress });
        }
      })
    );
    const sessionOptions: Parameters<typeof ExecutionSession.create>[0] = {
      graph: toRawGraphInput(hydrateRunGraph(runnableGraph, registry)),
      resolveExecutor: (node) => resolveExecutor({ ...node }),
      jobId: job.id,
      workflowId,
      params,
      context: executionContext,
      // Checked before the environment and job row are created above.
      preflight: false,
      projectId: workflowProjectId,
      documentId: options.documentId ?? null,
      jobLifecycleBridge: environment.pythonBridge ?? null
    };
    if (supervisorHandle) {
      sessionOptions.supervisor = supervisorHandle;
    }
    execution = await ExecutionSession.create(sessionOptions);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markJobFailed(job, message);
    if (executionContext) {
      await settleRegisteredRunTrace(executionContext, "failed", message, undefined, {
        kind: "workflow",
        sourceId: job.id
      }).catch(
        () => undefined
      );
    }
    supervisorHandle?.close();
    throw error instanceof Error ? error : new Error(message);
  }

  // Reachable by `jobs.cancel` and `cancel_job` until the run settles.
  const unregister = registerActiveRun(job.id, userId, () =>
    execution.cancel("cancelled")
  );
  execution.result.then(unregister, unregister);

  if (!interactive && (options.background ?? false)) {
    // Detached: the payload is the receipt, not the result. Awaiting the run
    // here made `background: true` a label on a blocking call — an agent that
    // started a two-minute render still had to sit through it, and its turn
    // was cancelled before the job it started could be reported.
    void (async () => {
      try {
        const result = await execution.result;
        await generationSaves?.settle();
        await finalizeWorkflowRunJob(job, result);
      } catch (error) {
        await markJobFailed(
          job,
          error instanceof Error ? error.message : String(error)
        );
      }
    })();
    const receipt = {
      job_id: job.id,
      // The jobs API keys every other answer on `id`; a receipt that spells
      // it only `job_id` sent callers to `get_job(undefined)`.
      id: job.id,
      workflow_id: workflowId,
      status: "running",
      background: true,
      poll: `Poll get_job with job_id "${job.id}" until it settles; its outputs are on the settled job.`
    };
    return { kind: "payload", payload: withPartialRun(receipt, partialRun) };
  }

  if (!interactive) {
    let result: WorkflowRunResult;
    try {
      result = await execution.result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await markJobFailed(job, message);
      throw error instanceof Error ? error : new Error(message);
    }

    await generationSaves?.settle();
    await finalizeWorkflowRunJob(job, result);
    return {
      kind: "payload",
      payload: withPartialRun(
        buildWorkflowRunPayload(job.id, workflowId, result, debug, {
          background: options.background ?? false
        }),
        partialRun
      )
    };
  }

  // Interactive: the run keeps going between round trips, so a failure
  // finalizes the job inside the run promise and becomes the final report.
  // The promise never rejects; the session depends on that.
  const runPromise = (async (): Promise<Record<string, unknown>> => {
    try {
      const result = await execution.result;
      await generationSaves?.settle();
      await finalizeWorkflowRunJob(job, result);
      return withPartialRun(
        buildWorkflowRunPayload(job.id, workflowId, result, debug, {
          background: false
        }),
        partialRun
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await markJobFailed(job, message);
      // Keep the payload shape of a failed run — the debug surface still gets
      // a summary and verdict — instead of a bare {status, error} object.
      const failed: WorkflowRunResult = {
        status: "failed",
        error: message,
        messages: [],
        outputs: {}
      };
      return withPartialRun(
        buildWorkflowRunPayload(job.id, workflowId, failed, debug, {
          background: false
        }),
        partialRun
      );
    } finally {
      supervisorHandle?.close();
    }
  })();

  let session: DebugSession;
  try {
    session = debugSessions.create({
      userId,
      workflowId,
      jobId: job.id,
      handle: interactiveHandle!,
      done: runPromise,
      cancel: () => execution.cancel()
    });
  } catch (error) {
    // The run is already going; without a session nobody can answer it, so
    // cancel it rather than leave an unreachable run behind.
    execution.cancel();
    if (error instanceof TooManyDebugSessionsError) {
      return { kind: "error", status: 429, detail: error.message };
    }
    throw error instanceof Error ? error : new Error(String(error));
  }
  const event = await session.waitForEvent();
  return {
    kind: "payload",
    payload: debugSessionEventPayload(session, event)
  };
}

/** Read a session's current state without waiting. */
export function peekDebugSession(
  sessionId: string,
  userId: string
): RunWorkflowOutcome {
  const session = debugSessions.get(sessionId, userId);
  if (!session) {
    return { kind: "error", status: 404, detail: "Debug session not found" };
  }
  return {
    kind: "payload",
    payload: debugSessionEventPayload(session, session.peek())
  };
}

/**
 * Answer the escalation a run is parked on, then wait for whatever comes next
 * — the following escalation, or the run's final report.
 */
export async function submitEscalationVerdict(
  sessionId: string,
  userId: string,
  escalationId: string,
  verdict: Parameters<DebugSession["submitVerdict"]>[1]
): Promise<RunWorkflowOutcome> {
  const session = debugSessions.get(sessionId, userId);
  if (!session) {
    return { kind: "error", status: 404, detail: "Debug session not found" };
  }
  const rejected = await session.submitVerdict(escalationId, verdict);
  if (rejected) {
    return { kind: "error", status: 400, detail: rejected.error };
  }
  const event = await session.waitForEvent();
  return {
    kind: "payload",
    payload: debugSessionEventPayload(session, event)
  };
}

/** Cancel a session's run and return its final report. */
export async function cancelDebugSession(
  sessionId: string,
  userId: string
): Promise<RunWorkflowOutcome> {
  const session = debugSessions.get(sessionId, userId);
  if (!session) {
    return { kind: "error", status: 404, detail: "Debug session not found" };
  }
  const report = await session.cancel();
  return { kind: "payload", payload: { ...report, session_id: session.id } };
}
