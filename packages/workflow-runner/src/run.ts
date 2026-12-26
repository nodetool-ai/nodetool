/**
 * runWorkflow — execute a graph against a NodeRegistry and yield messages live.
 *
 * This is the portable core: no fs, no subprocess, no transport assumptions.
 * The caller supplies the graph, the registry, and (optionally) a context.
 * Everything platform-specific (storage backend, secret resolution, etc.)
 * is injected via the context.
 */

import {
  WorkflowRunner,
  MessageStream,
  type NodeValidator,
  type RunJobRequest,
  type RunResult
} from "@nodetool-ai/kernel";
import {
  hydrateGraphNodeFlags,
  type NodeRegistry
} from "@nodetool-ai/node-sdk";
// Narrow `/context` subpath (not the package root) so the browser bundle of
// this runner doesn't pull the provider / python-bridge barrel.
import {
  ProcessingContext,
  type CacheAdapter,
  type SandboxModuleCatalog,
  type StorageAdapter
} from "@nodetool-ai/runtime/context";
import type {
  Edge,
  NodeDescriptor,
  Platform,
  ProcessingMessage
} from "@nodetool-ai/protocol";

export type GraphData = {
  nodes: NodeDescriptor[];
  edges: Edge[];
};

export interface RunWorkflowOptions {
  graph: GraphData;
  registry: NodeRegistry;
  /** The run's params, exactly as the job request carries them. */
  params?: RunJobRequest["params"];
  /** Optional wake-up payload for a trigger-driven run. */
  triggerEvent?: RunJobRequest["trigger_event"];
  jobId?: string;
  workflowId?: string;

  /** Optional message stream buffer cap; defaults to MessageStream's bounded default. */
  messageBufferLimit?: number;

  /** Pre-built context. If omitted, a minimal one is created from the fields below. */
  context?: ProcessingContext;

  /** Optional context inputs (ignored when `context` is provided). */
  storage?: StorageAdapter | null;
  workspaceStorage?: StorageAdapter | null;
  cache?: CacheAdapter;
  environment?: Record<string, string>;
  secretResolver?: (
    key: string,
    userId: string
  ) => Promise<string | null | undefined> | string | null | undefined;

  /**
   * Catalog the run's Code nodes resolve their imports through. A host with no
   * process-wide catalog — every browser — passes one here or the imports
   * cannot be served.
   */
  sandboxModuleCatalog?: SandboxModuleCatalog | null;

  /** Abort the run when this signal fires. */
  signal?: AbortSignal;

  /**
   * Receives the live WorkflowRunner right after construction — lets the
   * caller push live property updates into running nodes
   * (`runner.updateNodeProperties`) or otherwise drive the run.
   */
  onRunner?: (runner: WorkflowRunner) => void;

  /**
   * Reject graphs whose nodes do not declare support for this deployment
   * platform. When set, the runner runs both property validation and
   * platform validation as a pre-flight; unsupported nodes cause the run
   * to fail before any actor is spawned.
   */
  platform?: Platform;
}

/**
 * Execute a workflow and stream ProcessingMessages as they are emitted.
 *
 * Yields each message live; the final `RunResult` is the generator's return value.
 *
 * ```ts
 * for await (const msg of runWorkflow(opts)) { ... }
 * ```
 */
/**
 * The context the run builds when the caller supplied none. The sandbox module
 * catalog is left out entirely when there is none, rather than set to
 * `undefined`.
 */
function contextInit(
  opts: RunWorkflowOptions,
  jobId: string
): ConstructorParameters<typeof ProcessingContext>[0] {
  const init: ConstructorParameters<typeof ProcessingContext>[0] = {
    jobId,
    workflowId: opts.workflowId ?? null,
    storage: opts.storage ?? null,
    workspaceStorage: opts.workspaceStorage ?? null,
    cache: opts.cache,
    environment: opts.environment,
    secretResolver: opts.secretResolver,
    // The caller streams via a message listener and never drains the pull
    // queue — retaining it would pin every streamed chunk.
    retainMessageQueue: false
  };
  if (opts.sandboxModuleCatalog !== undefined) {
    init.sandboxModuleCatalog = opts.sandboxModuleCatalog;
  }
  return init;
}

export async function* runWorkflow(
  opts: RunWorkflowOptions
): AsyncGenerator<ProcessingMessage, RunResult, void> {
  const jobId = opts.jobId ?? generateJobId();
  if (opts.signal?.aborted) {
    const message: ProcessingMessage = {
      type: "job_update",
      status: "cancelled",
      job_id: jobId,
      workflow_id: opts.workflowId ?? null
    };
    return { outputs: {}, messages: [message], status: "cancelled" };
  }

  const graph = hydrateGraphNodeFlags(opts.graph, opts.registry);

  const context =
    opts.context ?? new ProcessingContext(contextInit(opts, jobId));

  const runner = new WorkflowRunner(jobId, {
    resolveExecutor: (node) => opts.registry.resolve(node),
    executionContext: context,
    validateNode: composeValidators(
      opts.registry.createNodeValidator(),
      opts.platform
        ? opts.registry.createPlatformValidator(opts.platform)
        : null
    )
  });
  let finished = false;
  let cancelRequested = false;
  const cancelRun = (): void => {
    if (cancelRequested) {
      return;
    }
    cancelRequested = true;
    if (!finished) {
      runner.cancel();
    }
  };

  let messages: MessageStream | null = null;
  let runPromise: Promise<void> | null = null;
  let runError: unknown;
  let result: RunResult | null = null;

  opts.signal?.addEventListener("abort", cancelRun, { once: true });
  try {
    if (opts.signal?.aborted) {
      cancelRun();
    }
    opts.onRunner?.(runner);

    const stream = new MessageStream(context, opts.messageBufferLimit);
    messages = stream;

    const request: RunJobRequest = {
      job_id: jobId,
      workflow_id: opts.workflowId,
      params: opts.params
    };
    if (opts.triggerEvent != null) {
      request.trigger_event = opts.triggerEvent;
    }

    runPromise = runner
      .run(request, graph)
      .then((r) => {
        result = r;
      })
      .catch((err) => {
        runError = err;
      })
      .finally(() => {
        finished = true;
        stream.close();
      });

    for await (const message of stream) {
      yield message;
    }
    await runPromise;
  } finally {
    opts.signal?.removeEventListener("abort", cancelRun);
    cancelRun();
    await runPromise;
    messages?.close();
  }

  if (runError) throw runError;
  if (!result) {
    throw new Error("Workflow runner exited without a result");
  }
  return result;
}

function composeValidators(
  a: NodeValidator,
  b: NodeValidator | null
): NodeValidator {
  if (!b) return a;
  return (descriptor, connectedHandles) => {
    const aIssues = a(descriptor, connectedHandles) ?? [];
    const bIssues = b(descriptor, connectedHandles) ?? [];
    if (aIssues.length === 0) return bIssues;
    if (bIssues.length === 0) return aIssues;
    return [...aIssues, ...bIssues];
  };
}

function generateJobId(): string {
  const g = globalThis;
  if (g.crypto?.randomUUID) return g.crypto.randomUUID();
  return `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
