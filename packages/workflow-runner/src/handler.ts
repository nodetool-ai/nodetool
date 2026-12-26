/**
 * createWorkflowHandler — a (Request) => Response handler that runs a workflow
 * and streams messages as Server-Sent Events.
 *
 * Works on Vercel (Node + Edge), Cloudflare Workers, Bun, Deno — anywhere
 * Web standard `Request`/`Response`/`ReadableStream` are available.
 *
 * Request body (JSON):
 *   {
 *     "graph":       { "nodes": [...], "edges": [...] },
 *     "params":      { ... },         // optional, keyed by input-node name
 *     "workflow_id": "...",            // optional
 *     "job_id":      "..."             // optional
 *   }
 *
 * Response: text/event-stream
 *   data: { ...ProcessingMessage }
 *   ...
 *   event: result
 *   data: { ...RunResult }
 *
 * Note: request parse/validation errors are returned as JSON (4xx). Once
 * the SSE Response is created, workflow failures are reported as an SSE
 * `error` event (HTTP 200).
 */

import type { Platform, ProcessingMessage } from "@nodetool-ai/protocol";
import type { RunResult } from "@nodetool-ai/kernel";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import { ProcessingContext } from "@nodetool-ai/runtime/context";
import { runWorkflow, type GraphData, type RunWorkflowOptions } from "./run.js";

export interface CreateWorkflowHandlerOptions {
  /** NodeRegistry pre-populated with the nodes available in this deployment. */
  registry: NodeRegistry;

  /**
   * Optional per-request context factory. Receives the incoming Request so
   * the caller can wire env-specific bindings (R2/S3 client, secrets, etc.).
   * Returning `void` falls back to a minimal in-memory context.
   */
  createContext?: (
    req: Request
  ) =>
    | ProcessingContext
    | Promise<ProcessingContext>
    | void
    | Promise<void>;

  /**
   * Optional hook to transform / authorize the parsed request body before
   * execution. Throw to abort with a 4xx; return a body to use it.
   */
  beforeRun?: (
    body: WorkflowRequestBody,
    req: Request
  ) => WorkflowRequestBody | Promise<WorkflowRequestBody>;

  /**
   * Deployment platform this handler serves. When set, the runner rejects
   * graphs containing nodes that do not declare support for this platform.
   * The registry passed in should normally have been filtered with
   * `registry.forPlatform(platform)` for matching bundle / runtime semantics.
   */
  platform?: Platform;
}

export interface WorkflowRequestBody {
  graph: GraphData;
  /** The run's params, exactly as `runWorkflow` takes them. */
  params?: RunWorkflowOptions["params"];
  workflow_id?: string;
  job_id?: string;
}

export function createWorkflowHandler(
  opts: CreateWorkflowHandlerOptions
): (req: Request) => Promise<Response> {
  return async function handle(req: Request): Promise<Response> {
    if (req.method !== "POST") {
      return jsonError(405, "method_not_allowed");
    }

    let body: WorkflowRequestBody;
    try {
      // SAFETY: an untrusted HTTP body. Nothing is read from it before the
      // object/`graph` check below, and the graph itself is validated against
      // the node registry by `runWorkflow`, which rejects an unknown node type.
      body = (await req.json()) as WorkflowRequestBody;
    } catch {
      return jsonError(400, "invalid_json");
    }

    if (!isObjectBody(body) || body.graph == null) {
      return jsonError(400, "missing_graph");
    }

    if (!isValidGraph(body.graph)) {
      return jsonError(400, "invalid_graph");
    }

    try {
      if (opts.beforeRun) body = await opts.beforeRun(body, req);
    } catch {
      return jsonError(400, "before_run_failed");
    }

    if (!isObjectBody(body) || !isValidGraph(body.graph)) {
      return jsonError(400, "invalid_graph");
    }

    const context = (await opts.createContext?.(req)) ?? undefined;
    const streamAbort = new AbortController();
    const reqSignal: AbortSignal | undefined = req.signal;
    const onReqAbort = (): void => {
      streamAbort.abort(reqSignal?.reason);
    };
    if (reqSignal?.aborted) {
      streamAbort.abort(reqSignal.reason);
    } else {
      reqSignal?.addEventListener("abort", onReqAbort, { once: true });
    }

    const runOpts: RunWorkflowOptions = {
      graph: body.graph,
      registry: opts.registry,
      params: body.params,
      workflowId: body.workflow_id,
      jobId: body.job_id,
      context: context instanceof ProcessingContext ? context : undefined,
      signal: streamAbort.signal,
      platform: opts.platform
    };

    let cancelled = false;
    let genDone = false;
    let gen: ReturnType<typeof runWorkflow> | null = null;
    let closePromise: Promise<void> | null = null;

    const cleanupSignal = (): void => {
      reqSignal?.removeEventListener("abort", onReqAbort);
    };

    const closeGenerator = (): Promise<void> => {
      if (!closePromise) {
        streamAbort.abort();
        closePromise = (async (): Promise<void> => {
          try {
            // SAFETY: early cancellation discards the generator return value.
            await gen?.return(undefined as never);
          } catch {
            // Best-effort cleanup on client disconnect or stream error.
          }
        })();
      }
      return closePromise;
    };

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const enc = new TextEncoder();
        const write = (chunk: string): boolean => {
          if (cancelled) return false;
          try {
            controller.enqueue(enc.encode(chunk));
            return true;
          } catch {
            cancelled = true;
            return false;
          }
        };
        try {
          if (cancelled) return;
          gen = runWorkflow(runOpts);
          while (!cancelled) {
            const { value, done } = await gen.next();
            if (done) {
              genDone = true;
              if (!cancelled) {
                write(formatSse("result", value));
              }
              break;
            }
            if (cancelled) break;
            if (!write(formatSse(null, value))) {
              break;
            }
          }
        } catch {
          if (!cancelled) {
            write(
              formatSse("error", {
                message: "Workflow execution failed"
              })
            );
          }
        } finally {
          if (!genDone) {
            await closeGenerator();
          }
          cleanupSignal();
          if (!cancelled) {
            try {
              controller.close();
            } catch {
              // Controller already closed or errored.
            }
          }
        }
      },
      async cancel() {
        cancelled = true;
        cleanupSignal();
        await closeGenerator();
      }
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
        connection: "keep-alive"
      }
    });
  };
}

/** Whether a decoded JSON value arrived as a plain (non-array) object. */
function isObjectBody<T>(body: T): body is T & object {
  return typeof body === "object" && body !== null && !Array.isArray(body);
}

function isString<T>(value: T): value is T & string {
  return typeof value === "string";
}

function isNonEmptyString<T>(value: T): value is T & string {
  return typeof value === "string" && value.length > 0;
}

function isValidGraph(graph: GraphData): boolean {
  if (!isObjectBody(graph)) {
    return false;
  }
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return false;
  }
  const nodesValid = graph.nodes.every(
    (node) =>
      isObjectBody(node) &&
      isNonEmptyString(node.id) &&
      isNonEmptyString(node.type)
  );
  if (!nodesValid) {
    return false;
  }
  return graph.edges.every(
    (edge) =>
      isObjectBody(edge) &&
      isString(edge.source) &&
      isString(edge.sourceHandle) &&
      isString(edge.target) &&
      isString(edge.targetHandle)
  );
}

/** Everything this handler streams: run messages, the final result, an error. */
type SseData = ProcessingMessage | RunResult | { message: string };

function formatSse(event: string | null, data: SseData): string {
  const payload = JSON.stringify(data);
  const prefix = event ? `event: ${event}\n` : "";
  return `${prefix}data: ${payload}\n\n`;
}

const ERROR_MESSAGES = new Map<string, string>([
  ["method_not_allowed", "POST required"],
  ["invalid_json", "Body must be valid JSON"],
  ["missing_graph", "Body must include a `graph`"],
  [
    "invalid_graph",
    "Body `graph` must be an object with valid `nodes` and `edges` arrays"
  ],
  ["before_run_failed", "beforeRun hook failed"]
]);

function jsonError(status: number, code: string): Response {
  return new Response(
    JSON.stringify({
      error: code,
      message: ERROR_MESSAGES.get(code) ?? "Request failed"
    }),
    {
      status,
      headers: { "content-type": "application/json" }
    }
  );
}

export type { ProcessingMessage };
