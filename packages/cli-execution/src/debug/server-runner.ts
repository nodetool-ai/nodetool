/**
 * Headless ("server") debug surface: runs a workflow through
 * `@nodetool-ai/execution`'s `ExecutionSession` exactly as
 * `nodetool workflows run` does, but captures the full processing-message
 * stream and the OpenTelemetry trace instead of just the final outputs.
 *
 * This is integration code — it pulls in the node registries, runtime context,
 * and Python bridge — so it is exercised end-to-end rather than unit-tested.
 */
import { rm } from "node:fs/promises";
import { getDefaultAssetsPath } from "@nodetool-ai/config";
import { getSecret, Workflow } from "@nodetool-ai/models";
import {
  ExecutionSession,
  isExecutionPreflightError
} from "@nodetool-ai/execution";
import type { ProcessingMessage } from "@nodetool-ai/protocol";
import { ProcessingContext } from "@nodetool-ai/runtime";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { summarizeInterventions } from "@nodetool-ai/execution/debug";
import { createGraphNodeTypeResolver } from "@nodetool-ai/node-sdk";
import { buildFullRegistry } from "../node-registry.js";
import { checkoutPackageAssetsDir } from "@nodetool-ai/cli-common/package-assets";
import {
  createSupervisorHandle,
  recordSupervisorCost,
  streamInterventionLines,
  type SupervisorRunConfig
} from "../supervisor.js";
import { isRecord } from "@nodetool-ai/cli-common/predicates";
import { collectExecutionSummary } from "./collector.js";
import {
  getTraceFileSize,
  readTraceSummary,
  type ReadTraceSummaryOptions
} from "./trace.js";
import type { DebugGraph, ServerRunReport } from "./types.js";

/** An output_update carrying a streamed audio chunk's samples. */
const isAudioChunkOutputUpdate = (message: ProcessingMessage): boolean => {
  if (message.type !== "output_update") return false;
  const value = (message as { value?: unknown }).value;
  return (
    isRecord(value) &&
    value.type === "chunk" &&
    value.content_type === "audio"
  );
};

export interface ServerRunInput {
  graph: DebugGraph;
  workflowId: string | null;
  params: Record<string, unknown>;
  /** Absolute path telemetry was told to write spans to; read back for trace summary. */
  tracePath?: string | null;
  /** Byte offset in `tracePath` before this run started; defaults to current EOF. */
  traceStartOffset?: number;
  /** Per-run bundle path to copy this run's trace slice into. */
  traceOutputPath?: string | null;
  timeoutMs?: number;
  /** Supervise this run (`--supervise` and its bounds). */
  supervisor?: SupervisorRunConfig;
  /** Sink for the inline `⛨` lines. Defaults to stderr. */
  onInterventionLine?: (line: string) => void;
  context?: ProcessingContext;
}

export interface ServerRunOutcome {
  report: ServerRunReport;
  /** The full message stream, for writing the raw bundle artifact. */
  rawMessages: ProcessingMessage[];
}

/**
 * The project a server run of this workflow uses: the stored workflow's
 * project, else the user's Personal project, where uploads land. Without it
 * project-scoped capabilities such as `get_asset` reject every asset. The run
 * reads and writes that project's folder.
 */
async function resolveRunProjectId(workflowId: string | null): Promise<string> {
  const workflow = workflowId ? await Workflow.find("1", workflowId) : null;
  if (workflow) return workflow.project_id;
  const { ensurePersonalProject } = await import("@nodetool-ai/execution/service");
  return (await ensurePersonalProject("1")).id;
}

export async function runOnServer(
  input: ServerRunInput
): Promise<ServerRunOutcome> {
  const { graph, workflowId, params } = input;
  const startedAt = Date.now();

  // The server points in-process runs at the shipped `package://` assets the
  // same way, so a shipped example's default inputs load here too.
  if (!process.env["NODETOOL_PACKAGE_ASSETS_DIR"]) {
    const packageAssets = checkoutPackageAssetsDir();
    if (packageAssets) process.env["NODETOOL_PACKAGE_ASSETS_DIR"] = packageAssets;
  }

  const registry = await buildFullRegistry();
  const jobId = `debug-${Date.now()}`;

  // Match a server run's folder so file/workspace nodes land in the same
  // place a real run would. An unreachable folder stops the run here.
  const { resolveProjectWorkspace } = await import("@nodetool-ai/execution/service");
  const projectId = await resolveRunProjectId(workflowId);
  const folder = await resolveProjectWorkspace(projectId, "1");
  if (!folder.ok) throw new Error(folder.reason);
  const workspace = folder.workspace;

  const contextInit = {
    jobId,
    workflowId,
    userId: "1",
    projectId,
    secretResolver: getSecret,
    storage: new FileStorageAdapter(getDefaultAssetsPath()),
    workspace,
    // The debug bundle crosses a JSON boundary. Store generated media so raw
    // RGBA frames and image collections remain encoded, compact references.
    assetOutputMode: "storage_url" as const
  };
  const context = input.context ? input.context.copy({ jobId, workflowId, workspace }) : new ProcessingContext(contextInit);

  // ExecutionSession owns editor-only-node pruning (Comment/Group/Reroute —
  // the web editor prunes them at serialize time; without this every
  // commented example would die with "Unknown node type"), graph hydration,
  // Python-bridge connection, and executor resolution (registry → Python
  // bridge → throw) — the three steps this surface used to hand-roll.
  // `limits.runTimeoutMs` replaces the old `withTimeout` race: instead of
  // resolving a synthetic result while abandoning a still-running kernel, the
  // facade calls `session.cancel("timeout")`, which actually tears the run
  // down, and `session.result` only settles once that teardown completes.
  // Supervision plumbs through the facade — the one integration point every
  // surface shares (docs/workflow-supervisor-design.md §7).
  const supervisor = input.supervisor
    ? await createSupervisorHandle({ config: input.supervisor, context })
    : null;

  const sessionOptions: Parameters<typeof ExecutionSession.create>[0] = {
    graph,
    registry,
    // Registry alone hydrates node flags but not `propertyTypes`, and
    // correlation analysis reads list-ness only from that map — so every
    // `list[...]` handle read as non-list here and a stream arriving on one
    // collapsed to empty scope, keeping the last value. `Directed Film to
    // Timeline` animated one shot of N under `debug` and all N under
    // `workflows run`, which is backwards for a harness whose whole job is
    // to reproduce a run. Same resolver `workflows run` and the websocket
    // runner already pass.
    resolveNodeType: createGraphNodeTypeResolver(registry).resolveNodeType,
    jobId,
    workflowId,
    params,
    context,
    limits: { runTimeoutMs: input.timeoutMs }
  };
  // Capture is retention, so it stays off unless a supervised run needs the
  // stream to print its `⛨` lines as they happen.
  if (supervisor) {
    sessionOptions.supervisor = supervisor.handle;
    sessionOptions.captureMessages = true;
  }
  // A live host relays everything emitted on the run's context. That is a
  // superset of RunResult.messages: a node can emit on its own, and an Agent
  // node's tool calls (what a mini app's Agent Activity widget shows) only
  // ever travel that way. The realtime-audio firehose stays out, as it does
  // from the runner's own retention.
  const relayed: ProcessingMessage[] = [];
  const detachRelay = context.addMessageListener((message) => {
    if (!isAudioChunkOutputUpdate(message)) relayed.push(message);
  });

  const traceStartOffset =
    input.traceStartOffset ??
    (input.tracePath ? await getTraceFileSize(input.tracePath) : 0);

  // A run this runtime cannot honour (unknown model, unregistered provider,
  // missing credential) is refused by `create()` before the kernel starts.
  // The harness's job is to report why a run did not happen, so the refusal
  // becomes a failed report rather than a thrown stack.
  let session: ExecutionSession;
  try {
    session = await ExecutionSession.create(sessionOptions);
  } catch (err) {
    detachRelay();
    if (!isExecutionPreflightError(err)) throw err;
    supervisor?.handle.close();
    if (input.traceOutputPath) {
      await rm(input.traceOutputPath, { force: true });
    }
    const summary = collectExecutionSummary([]);
    summary.status = "failed";
    summary.error = err.message;
    return {
      report: {
        surface: "server",
        ok: false,
        status: "failed",
        error: err.message,
        durationMs: Date.now() - startedAt,
        summary,
        trace: null
      },
      rawMessages: []
    };
  }

  const interventionLines = supervisor
    ? streamInterventionLines(
        session.messages,
        input.onInterventionLine ?? ((line) => console.error(line))
      )
    : Promise.resolve();

  // `session.result` never rejects — kernel failures (including an unknown
  // node type surfaced during executor resolution) resolve as `status:
  // "failed"` instead of throwing, so no try/catch is needed here.
  const result = await session.result;
  await interventionLines;
  supervisor?.handle.close();
  const timedOut = session.cancelReason === "timeout";

  detachRelay();
  const messages = relayed.length > 0 ? relayed : (result.messages ?? []);
  const summary = collectExecutionSummary(messages);
  // The runner's RunResult status is authoritative; fall back to the message
  // stream's view if it's missing.
  summary.status = result.status ?? summary.status;
  const error =
    result.error ??
    (timedOut
      ? `Debug server run exceeded timeout (${input.timeoutMs}ms)`
      : undefined);
  if (error && !summary.error) summary.error = error;

  // Spans are written eagerly via SimpleSpanProcessor, but the underlying
  // WriteStream flushes async — give it a beat before reading the file back.
  let trace = null;
  if (input.tracePath) {
    await new Promise((r) => setTimeout(r, 250));
    const traceReadOptions: ReadTraceSummaryOptions = {
      fromOffset: traceStartOffset
    };
    if (input.traceOutputPath) {
      traceReadOptions.copyTo = input.traceOutputPath;
    }
    trace = await readTraceSummary(input.tracePath, traceReadOptions);
  }

  const interventions = result.interventions ?? [];
  if (supervisor && interventions.length > 0) {
    await recordSupervisorCost({
      interventions,
      jobId,
      workflowId,
      userId: "1",
      providerId: supervisor.providerId,
      model: supervisor.model
    });
  }

  const report: ServerRunReport = {
    surface: "server",
    ok: result.status === "completed",
    status: result.status ?? summary.status,
    error: error ?? summary.error,
    durationMs: Date.now() - startedAt,
    summary,
    trace
  };
  if (result.missingRuntime) {
    report.missingRuntime = result.missingRuntime;
  }
  if (result.missingPack) {
    report.missingPack = result.missingPack;
  }
  if (supervisor) {
    report.supervised = {
      provider: supervisor.providerId,
      model: supervisor.model,
      summary: summarizeInterventions(interventions)
    };
  }

  return { report, rawMessages: messages };
}
