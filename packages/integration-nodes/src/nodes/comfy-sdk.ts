/**
 * Pure, guest-safe ComfyUI workflow types, input/output helpers, and provider
 * bridge adapters shared by the `lib.comfy.*` nodes.
 *
 * All Node.js transports (`@comfyorg/sdk`, `executeComfy`, `uploadComfyFile`,
 * `comfyCloudFetch`, `WebsocketPythonBridge`) live in `ComfyProvider`
 * (`@nodetool-ai/runtime`), resolved via `context.getProvider("comfy")`.
 */

import {
  loadMediaRefBytes,
  type MediaRefValue,
  type ProcessingContext
} from "@nodetool-ai/runtime";
import type {
  ComfyGraphEdge,
  ComfyGraphNode
} from "@nodetool-ai/protocol";

/** A ComfyUI workflow in API ("prompt") format. */
export type ComfyPrompt = Record<
  string,
  { class_type: string; inputs: Record<string, unknown> }
>;

/** Media kind → default filename extension / mime for uploads. */
export const UPLOAD_DEFAULTS: Record<string, { ext: string; mime: string }> = {
  image: { ext: "png", mime: "image/png" },
  audio: { ext: "wav", mime: "audio/wav" },
  video: { ext: "mp4", mime: "video/mp4" }
};

/** A connected media ref looks like an object carrying uri/data/asset_id. */
export function isMediaRef(value: unknown): value is MediaRefValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    "uri" in v || "data" in v || "asset_id" in v || typeof v.type === "string"
  );
}

export function extFromUri(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  const clean = uri.split("?")[0].split("#")[0];
  const ext = clean.split(".").pop();
  return ext && ext.length <= 5 && /^[a-z0-9]+$/i.test(ext)
    ? ext.toLowerCase()
    : undefined;
}

/** Filename + content type to upload a connected media ref under. */
export function uploadNaming(
  nodeId: string,
  field: string,
  value: MediaRefValue
): { filename: string; contentType: string } {
  const fallback =
    UPLOAD_DEFAULTS[value.type ?? "image"] ?? UPLOAD_DEFAULTS.image;
  const ext = extFromUri(value.uri) ?? fallback.ext;
  return {
    filename: `nodetool_${nodeId}_${field}.${ext}`,
    contentType: fallback.mime
  };
}

/**
 * A lazy asset handle. The transport mints one; the runner writes it into the
 * prompt and the transport substitutes the real `core/ASSET` object at submit.
 * Opaque here on purpose — the runner never reads it.
 */
export type ComfyAssetHandle = object;

/** One file produced by one node of a finished job. */
export interface ComfyOutput {
  readonly nodeId: string;
  readonly name: string;
  readonly id: string;
  readonly type: "image" | "video" | "audio" | "text" | "file" | "latent";
  readonly contentType: string;
  readonly sizeBytes: number;
  toBytes(options?: { signal?: AbortSignal }): Promise<Uint8Array>;
}

/** Execution failure detail carried on a terminal `failed` job. */
export interface ComfyJobError {
  code: string;
  message: string;
  node_id?: string | null;
  class_type?: string | null;
  traceback?: string | null;
}

/** Typed live events, discriminated on `kind`. */
export type ComfyRunEvent =
  | {
      kind: "progress";
      value: number;
      message: string | null;
      nodesDone: number | null;
      nodesTotal: number | null;
      currentNode: string | null;
      step: number | null;
      steps: number | null;
    }
  | { kind: "preview"; nodeId: string; contentType: string; data: Uint8Array }
  | { kind: "outputReady"; output: ComfyOutput }
  | { kind: "statusChange"; status: string; queuePosition: number | null }
  | { kind: "log"; level: string; message: string };

/** A handle to one submitted job. */
export interface ComfyJob {
  readonly id: string;
  readonly status: string;
  readonly outputs: ComfyOutput[];
  readonly error: ComfyJobError | null;
  events(signal?: AbortSignal): AsyncGenerator<ComfyRunEvent, void, void>;
  /** Re-reads the job from the server; resolves to the same handle. */
  refresh(signal?: AbortSignal): Promise<this>;
  /** Requests cancellation; resolves to the same handle. */
  cancel(signal?: AbortSignal): Promise<this>;
}

/** The one thing that differs between Comfy API v2 surfaces. */
export interface ComfyTransport {
  submit(
    graph: ComfyPrompt,
    options: { signal: AbortSignal; apiKey?: string }
  ): Promise<ComfyJob>;
  assetFromBytes(
    bytes: Uint8Array,
    filename: string,
    contentType: string
  ): ComfyAssetHandle;
  /** Release any open connection if the transport is discarded before submit. */
  close?(): void;
}

/** Plain binary media input passed across the `"comfy"` provider boundary. */
export interface ComfyMediaInput {
  handle: string;
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}

/** One output artifact returned by the `"comfy"` provider. */
export interface ComfyExecutionOutput {
  slot: string;
  nodeId: string;
  name: string;
  id: string;
  kind: "image" | "audio" | "video" | "text" | "document";
  comfyType?: string;
  mimeType: string;
  bytes?: Uint8Array;
  text?: string;
  sizeBytes?: number;
}

export interface ComfyLogEntry {
  content: string;
  severity: "info" | "warning" | "error";
}

export interface ComfyNodeStatusUpdate {
  nodeId: string;
  status: string;
  error?: string;
  progress?: number;
  total?: number;
  previewBytes?: Uint8Array;
  previewContentType?: string;
}

export type ComfyProviderEvent =
  | { type: "log"; content: string; severity: "info" | "warning" | "error" }
  | { type: "progress"; nodeId?: string; progress: number; total: number }
  | {
      type: "node_status";
      nodeId: string;
      status: string;
      error?: string;
      previewBytes?: Uint8Array;
      previewContentType?: string;
    }
  | { type: "output"; output: ComfyExecutionOutput };

export interface ComfyExecutionResult {
  jobId?: string;
  status: string;
  outputs: ComfyExecutionOutput[];
  rawOutput: Record<string, unknown>;
  logs: ComfyLogEntry[];
  nodeUpdates?: ComfyNodeStatusUpdate[];
}

export interface ComfyWorkflowParams {
  endpoint: string;
  api?: "native" | "v2";
  prompt: ComfyPrompt;
  scalarInputs?: Record<string, unknown>;
  mediaInputs?: ComfyMediaInput[];
  timeoutSeconds?: number;
  signal?: AbortSignal;
  onEvent?: (event: ComfyProviderEvent) => void;
}

export interface ComfyCloudParams {
  apiKey?: string;
  prompt: ComfyPrompt;
  scalarInputs?: Record<string, unknown>;
  mediaInputs?: ComfyMediaInput[];
  timeoutSeconds?: number;
  previews?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: ComfyProviderEvent) => void;
}

export interface ComfyWorkerParams {
  workerUrl: string;
  workerToken?: string;
  prompt: ComfyPrompt;
  scalarInputs?: Record<string, unknown>;
  mediaInputs?: ComfyMediaInput[];
  timeoutSeconds?: number;
  previews?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: ComfyProviderEvent) => void;
}

export type ComfyGraphTarget =
  | { kind: "cloud"; apiKey: string }
  | { kind: "server"; url: string }
  | { kind: "worker"; url: string; token?: string };

export interface ComfyGraphParams {
  nodes: ComfyGraphNode[];
  edges: ComfyGraphEdge[];
  outputSlots?: string[];
  scalarInputs?: Record<string, unknown>;
  mediaInputs?: ComfyMediaInput[];
  target?: ComfyGraphTarget;
  secrets?: Record<string, string | null | undefined>;
  timeoutSeconds?: number;
  signal?: AbortSignal;
  onEvent?: (event: ComfyProviderEvent) => void;
}

export interface ComfyNodeProvider {
  runComfyWorkflow(params: ComfyWorkflowParams): Promise<ComfyExecutionResult>;
  runComfyOnCloud(params: ComfyCloudParams): Promise<ComfyExecutionResult>;
  runComfyOnWorker(params: ComfyWorkerParams): Promise<ComfyExecutionResult>;
  runComfyGraph(params: ComfyGraphParams): Promise<ComfyExecutionResult>;
}

/** Resolve the `"comfy"` provider from the processing context. */
export async function requireComfyProvider(
  context: ProcessingContext | undefined
): Promise<ComfyNodeProvider> {
  if (!context || typeof context.getProvider !== "function") {
    throw new Error(
      "ComfyUI nodes need a processing context with provider access."
    );
  }
  const provider = (await context.getProvider(
    "comfy"
  )) as Partial<ComfyNodeProvider>;
  if (
    typeof provider.runComfyWorkflow !== "function" ||
    typeof provider.runComfyOnCloud !== "function" ||
    typeof provider.runComfyOnWorker !== "function" ||
    typeof provider.runComfyGraph !== "function"
  ) {
    throw new Error(
      "The configured comfy provider does not support ComfyUI workflow operations."
    );
  }
  return provider as ComfyNodeProvider;
}

/**
 * Resolve dynamic node inputs (`"<comfyNodeId>:<field>"`) into plain scalar
 * values and binary `Uint8Array` media uploads suitable for the `"comfy"`
 * provider boundary.
 */
export async function collectComfyDynamicInputs(
  dynamicProps: Iterable<[string, unknown]>,
  context: ProcessingContext | undefined,
  options: { strictMedia?: boolean; validNodeIds?: ReadonlySet<string> } = {}
): Promise<{
  scalarInputs: Record<string, unknown>;
  mediaInputs: ComfyMediaInput[];
}> {
  const scalarInputs: Record<string, unknown> = {};
  const mediaInputs: ComfyMediaInput[] = [];

  for (const [handle, value] of dynamicProps) {
    if (value === undefined || value === null) continue;
    const sep = handle.indexOf(":");
    if (sep <= 0) continue;
    const comfyNodeId = handle.slice(0, sep);
    const field = handle.slice(sep + 1);
    if (options.validNodeIds && !options.validNodeIds.has(comfyNodeId)) {
      continue;
    }

    if (isMediaRef(value)) {
      const bytes = await loadMediaRefBytes(value, context);
      if (!bytes) {
        if (!options.strictMedia) continue;
        if (!value.uri && !value.asset_id && !value.data) continue;
        throw new Error(
          `Could not read the ${value.type ?? "media"} connected to ${handle}. ` +
            "Pick the file again or connect a different one."
        );
      }
      const { filename, contentType } = uploadNaming(comfyNodeId, field, value);
      mediaInputs.push({
        handle,
        bytes:
          bytes.constructor === Uint8Array
            ? bytes
            : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        filename,
        contentType
      });
    } else {
      scalarInputs[handle] = value;
    }
  }

  return { scalarInputs, mediaInputs };
}

/** Convert one provider output artifact into a node frame entry. */
export function executionOutputToFrame(
  output: ComfyExecutionOutput
): Record<string, unknown> {
  if (output.kind === "text") {
    const text =
      output.text ??
      (output.bytes ? new TextDecoder("utf-8").decode(output.bytes) : "");
    return { [output.slot]: text };
  }
  const bytes = output.bytes ?? new Uint8Array();
  return {
    [output.slot]: {
      type: output.kind,
      uri: "",
      data: Buffer.from(bytes).toString("base64"),
      mimeType: output.mimeType
    }
  };
}

/**
 * Bridge a `ComfyProvider` method call into an async generator.
 *
 * In-process runs receive live `onEvent` callbacks and yield each output frame
 * the moment it arrives. Bridged runs (where `onEvent` is stripped over RPC)
 * replay collected logs/node updates and yield every output from the returned
 * {@link ComfyExecutionResult}. Early generator exit cancels the run via a
 * linked `AbortController`.
 */
export async function* streamComfyProviderCall(options: {
  signal?: AbortSignal;
  invoke: (
    signal: AbortSignal,
    onEvent: (event: ComfyProviderEvent) => void
  ) => Promise<ComfyExecutionResult>;
  onLog?: (content: string, severity: "info" | "warning" | "error") => void;
  onProgress?: (nodeId: string | undefined, progress: number, total: number) => void;
  onNodeStatus?: (update: ComfyNodeStatusUpdate) => void;
  formatOutput?: (output: ComfyExecutionOutput) => Promise<Record<string, unknown>>;
}): AsyncGenerator<Record<string, unknown>> {
  const localController = new AbortController();
  const parentSignal = options.signal;
  const forwardAbort = (): void => {
    localController.abort(parentSignal?.reason);
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      forwardAbort();
    } else {
      parentSignal.addEventListener("abort", forwardAbort, { once: true });
    }
  }

  const outputQueue: ComfyExecutionOutput[] = [];
  const emittedIds = new Set<string>();
  let liveEventsSeen = false;
  let settled = false;
  let resultValue: ComfyExecutionResult | null = null;
  let resultError: unknown = null;
  let hasError = false;
  let notify: (() => void) | null = null;
  const wake = (): void => {
    const fn = notify;
    notify = null;
    fn?.();
  };

  const onEvent = (event: ComfyProviderEvent): void => {
    liveEventsSeen = true;
    switch (event.type) {
      case "log":
        options.onLog?.(event.content, event.severity);
        break;
      case "progress":
        options.onProgress?.(event.nodeId, event.progress, event.total);
        break;
      case "node_status":
        options.onNodeStatus?.({
          nodeId: event.nodeId,
          status: event.status,
          error: event.error,
          previewBytes: event.previewBytes,
          previewContentType: event.previewContentType
        });
        break;
      case "output":
        emittedIds.add(event.output.id);
        outputQueue.push(event.output);
        wake();
        break;
    }
  };

  const format =
    options.formatOutput ??
    (async (output: ComfyExecutionOutput) => executionOutputToFrame(output));

  const pending = options.invoke(localController.signal, onEvent).then(
    (res) => {
      resultValue = res;
      settled = true;
      wake();
    },
    (err) => {
      resultError = err;
      hasError = true;
      settled = true;
      wake();
    }
  );

  let finishedNormally = false;
  try {
    while (!settled || outputQueue.length > 0) {
      if (outputQueue.length === 0) {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
        continue;
      }
      const next = outputQueue.shift() as ComfyExecutionOutput;
      yield await format(next);
    }

    await pending;

    if (hasError) {
      throw resultError;
    }

    const res = resultValue as ComfyExecutionResult | null;
    if (!res) {
      return;
    }
    if (!liveEventsSeen) {
      for (const entry of res.logs ?? []) {
        options.onLog?.(entry.content, entry.severity);
      }
      for (const update of res.nodeUpdates ?? []) {
        if (
          typeof update.progress === "number" &&
          typeof update.total === "number"
        ) {
          options.onProgress?.(update.nodeId, update.progress, update.total);
        } else {
          options.onNodeStatus?.(update);
        }
      }
    }

    for (const output of res.outputs ?? []) {
      if (emittedIds.has(output.id)) continue;
      emittedIds.add(output.id);
      yield await format(output);
    }

    finishedNormally = true;
    yield { output: res.rawOutput ?? {} };
  } finally {
    parentSignal?.removeEventListener("abort", forwardAbort);
    if (!finishedNormally && !settled) {
      localController.abort();
    }
  }
}

/** Drop every trailing `/` without a regex that backtracks on long runs. */
export function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

export interface ComfyRunOptions {
  /** Cancels the submit, the event stream, and the output downloads. */
  signal: AbortSignal;
  /** Node id used to address `log_update` / `node_progress` messages. */
  nodeId: string;
  /** Node name shown on `log_update` messages. */
  nodeName: string;
  context?: ProcessingContext;
  /** Also sent as `extra_data.api_key_comfy_org` for partner (API) nodes. */
  apiKey?: string;
  /** Log preview frames as they arrive. */
  previews?: boolean;
}

const TERMINAL_STATUSES = new Set([
  "succeeded",
  "canceled",
  "failed",
  "expired"
]);

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

/**
 * Turn a Comfy SDK or API error into a message a workflow author can act on.
 * Uses structural property checks (`code`, `httpStatus`, `retryAfter`) so it
 * never imports `@comfyorg/sdk` in guest-reachable code.
 */
export function describeComfyError(err: unknown): Error {
  if (!(err instanceof Error)) {
    return new Error(String(err));
  }
  const typed = err as Error & {
    code?: unknown;
    httpStatus?: unknown;
    retryAfter?: unknown;
  };
  if (typeof typed.code !== "string" && typeof typed.httpStatus !== "number") {
    return err;
  }
  if (typed.code === "queue_full") {
    const retryAfter =
      typeof typed.retryAfter === "number" ? typed.retryAfter : null;
    const wait = retryAfter === null ? "" : ` Retry after ${retryAfter}s.`;
    return new Error(`Comfy queue is full: ${err.message}${wait}`);
  }
  if (typed.code === "workflow_format_ui") {
    return new Error(
      "ComfyUI workflow is in UI-export format. Save it with " +
        "Workflow → Export (API) and paste the API-format JSON instead."
    );
  }
  if (typed.code === "insufficient_credits" || typed.httpStatus === 402) {
    return new Error(`Comfy account has insufficient credits: ${err.message}`);
  }
  return err;
}

export function jobFailure(job: ComfyJob): Error {
  const error = job.error;
  if (!error) {
    return new Error(`Comfy job ${job.id} failed`);
  }
  const where = error.class_type
    ? ` in ${error.class_type} (#${error.node_id ?? "?"})`
    : error.node_id
      ? ` in node #${error.node_id}`
      : "";
  return new Error(
    `Comfy job ${job.id} failed${where}: ${error.message} [${error.code}]`
  );
}

/**
 * The media kind of an output. Comfy Cloud reports SaveVideo and SaveAudio
 * files with `type: "image"`, so a video or audio content type wins over it.
 */
export function outputKind(
  output: Pick<ComfyOutput, "type" | "contentType">
): string {
  const mime = (output.contentType ?? "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return output.type;
}

/** Map one finished output onto its dynamic slot name and frame value. */
export async function outputFrame(
  output: ComfyOutput,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const bytes = await output.toBytes({ signal });
  const type = outputKind(output);
  const slot = `${output.nodeId}:${type}`;
  if (type === "text") {
    return { [slot]: new TextDecoder("utf-8").decode(bytes) };
  }
  const kind =
    type === "image" || type === "audio" || type === "video"
      ? type
      : "document";
  return {
    [slot]: {
      type: kind,
      uri: "",
      data: Buffer.from(bytes).toString("base64"),
      mimeType: output.contentType
    }
  };
}

/**
 * Write run inputs into `graph`. A key `<comfyNodeId>:<field>` names the field,
 * and a media value is uploaded through `transport`.
 */
export async function applyComfyInputs(
  graph: ComfyPrompt,
  dynamicProps: Iterable<[string, unknown]>,
  transport: ComfyTransport,
  context: ProcessingContext | undefined
): Promise<void> {
  for (const [handle, value] of dynamicProps) {
    if (value === undefined || value === null) continue;
    const sep = handle.indexOf(":");
    if (sep <= 0) continue;
    const comfyNodeId = handle.slice(0, sep);
    const field = handle.slice(sep + 1);
    const target = graph[comfyNodeId];
    if (!target || typeof target.inputs !== "object" || target.inputs === null) {
      continue;
    }
    if (isMediaRef(value)) {
      const bytes = await loadMediaRefBytes(value, context);
      if (!bytes) {
        if (!value.uri && !value.asset_id && !value.data) continue;
        throw new Error(
          `Could not read the ${value.type ?? "media"} connected to ${handle}. ` +
            "Pick the file again or connect a different one."
        );
      }
      const { filename, contentType } = uploadNaming(comfyNodeId, field, value);
      target.inputs[field] = transport.assetFromBytes(
        bytes,
        filename,
        contentType
      );
    } else {
      target.inputs[field] = value;
    }
  }
}

/**
 * Submit `prompt` through `transport` and stream what it produces.
 */
export async function* runComfyWorkflow(
  transport: ComfyTransport,
  prompt: ComfyPrompt,
  dynamicProps: Iterable<[string, unknown]>,
  options: ComfyRunOptions
): AsyncGenerator<Record<string, unknown>> {
  const { signal, context, nodeId, nodeName } = options;
  const logLine = (
    content: string,
    severity: "info" | "warning" | "error" = "info"
  ): void => {
    context?.postMessage({
      type: "log_update",
      node_id: nodeId,
      node_name: nodeName,
      content,
      severity
    });
  };

  const graph = JSON.parse(JSON.stringify(prompt)) as ComfyPrompt;

  await applyComfyInputs(graph, dynamicProps, transport, context);

  logLine(`Submitting ComfyUI workflow (${Object.keys(graph).length} nodes)`);

  let job: ComfyJob;
  try {
    job = await transport.submit(graph, { signal, apiKey: options.apiKey });
  } catch (err) {
    throw describeComfyError(err);
  }

  logLine(`Comfy job ${job.id} submitted`);

  const onAbort = (): void => {
    void job.cancel().catch(() => {
      // Best-effort cancellation.
    });
  };
  if (signal.aborted) {
    onAbort();
  } else {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  let terminalStatus: string | null = null;
  let fileCount = 0;
  const emitted = new Set<string>();
  try {
    for await (const event of job.events(signal)) {
      switch (event.kind) {
        case "progress": {
          const [progress, total] =
            event.step !== null && event.steps !== null && event.steps > 0
              ? [event.step, event.steps]
              : event.nodesTotal !== null && event.nodesTotal > 0
                ? [event.value * event.nodesTotal, event.nodesTotal]
                : [event.value, 1];
          context?.postMessage({
            type: "node_progress",
            node_id: nodeId,
            progress,
            total
          });
          break;
        }
        case "log":
          logLine(
            event.message,
            event.level === "error"
              ? "error"
              : event.level === "warning"
                ? "warning"
                : "info"
          );
          break;
        case "statusChange":
          logLine(
            event.queuePosition === null
              ? `Status: ${event.status}`
              : `Status: ${event.status} (queue position ${event.queuePosition})`
          );
          if (TERMINAL_STATUSES.has(event.status)) {
            terminalStatus = event.status;
          }
          break;
        case "preview":
          if (options.previews) {
            logLine(
              `Preview from #${event.nodeId} (${event.data.length} bytes, ${event.contentType})`
            );
          }
          break;
        case "outputReady": {
          fileCount += 1;
          emitted.add(event.output.id);
          logLine(
            `Output from #${event.output.nodeId} (${event.output.name}, ${event.output.contentType})`
          );
          yield await outputFrame(event.output, signal);
          break;
        }
      }
    }
  } catch (err) {
    if (signal.aborted) {
      throw abortError(`Comfy job ${job.id} was canceled`);
    }
    throw describeComfyError(err);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }

  await job.refresh(signal);
  const status = TERMINAL_STATUSES.has(job.status)
    ? job.status
    : (terminalStatus ?? job.status);

  if (status === "canceled" || status === "canceling") {
    throw abortError(`Comfy job ${job.id} was canceled`);
  }
  if (status !== "succeeded") {
    const error =
      status === "failed"
        ? jobFailure(job)
        : new Error(`Comfy job ${job.id} ended ${status}`);
    logLine(error.message, "error");
    throw error;
  }

  for (const output of job.outputs) {
    if (emitted.has(output.id)) continue;
    fileCount += 1;
    yield await outputFrame(output, signal);
  }

  logLine(
    `Comfy job ${job.id} completed (${fileCount} file${fileCount === 1 ? "" : "s"})`
  );

  yield {
    output: {
      job_id: job.id,
      status,
      outputs: job.outputs.map((output) => ({
        node_id: output.nodeId,
        name: output.name,
        type: output.type,
        content_type: output.contentType,
        size_bytes: output.sizeBytes,
        asset_id: output.id
      }))
    }
  };
}

/** Sniff a media kind + mime from the leading bytes of a ComfyUI output blob. */
export function sniffMedia(bytes: Uint8Array): { kind: string; mime: string } {
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { kind: "image", mime: "image/png" };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { kind: "image", mime: "image/jpeg" };
  }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { kind: "image", mime: "image/gif" };
  }
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) {
    if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
      return { kind: "image", mime: "image/webp" };
    }
    if (b[8] === 0x57 && b[9] === 0x41 && b[10] === 0x56 && b[11] === 0x45) {
      return { kind: "audio", mime: "audio/wav" };
    }
    if (b[8] === 0x41 && b[9] === 0x56 && b[10] === 0x49 && b[11] === 0x20) {
      return { kind: "video", mime: "video/x-msvideo" };
    }
  }
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    return { kind: "video", mime: "video/mp4" };
  }
  if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) {
    return { kind: "audio", mime: "audio/ogg" };
  }
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    return { kind: "audio", mime: "audio/mpeg" };
  }
  return { kind: "image", mime: "image/png" };
}

/**
 * Turn a worker WebSocket URL into the HTTP origin its API v2 routes live on:
 * `ws:` becomes `http:`, `wss:` becomes `https:`, and path and query are dropped.
 */
export function workerHttpOrigin(workerUrl: string): string {
  const address = workerUrl.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(address)
    ? address
    : `ws://${address}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Worker URL is not a valid URL: ${workerUrl}`);
  }
  if (url.protocol === "ws:") url.protocol = "http:";
  else if (url.protocol === "wss:") url.protocol = "https:";
  return url.origin;
}
