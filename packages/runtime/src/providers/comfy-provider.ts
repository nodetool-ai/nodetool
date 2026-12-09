/**
 * Unified ComfyUI execution provider (`"comfy"`).
 *
 * Owns all Node.js / pure-JS ComfyUI execution transports — native ComfyUI
 * HTTP/WebSocket (`/prompt` + `/ws`), Comfy API v2 (`@comfyorg/sdk`),
 * Comfy Cloud (`comfyCloudFetch`), and NodeTool ComfyUI workers
 * (`WebsocketPythonBridge` + worker v2 API) — behind plain-JSON + `Uint8Array`
 * methods so guest-sandboxed `lib.comfy.*` nodes can run identically in both
 * the full NodeTool server and the native QuickJS graph runner via the
 * sidecar provider bridge.
 */

import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import {
  Asset,
  AssetFactory,
  Comfy,
  ComfyError,
  Job,
  QueueFull,
  WorkflowFormatUi,
  type ComfyEvent as SdkComfyEvent,
  type Job as SdkJob
} from "@comfyorg/sdk";
import { ApiError, ComfyLow } from "@comfyorg/sdk/low";
import WebSocket from "ws";
import {
  buildComfyPrompt,
  comfyClassType,
  comfyOutputNames,
  isComfyNodeType,
  type ComfyGraph,
  type ComfyGraphEdge,
  type ComfyGraphNode,
  type ComfyObjectInfo
} from "@nodetool-ai/protocol";
import {
  executeComfy,
  uploadComfyFile,
  type ComfyExecutionHandle,
  type ComfyFileOutput,
  type ComfyNodeOutputs,
  type ComfyProgressEvent
} from "../comfy-executor.js";
import type {
  ComfyEvent,
  ComfyExecuteResult,
  PythonBridge
} from "../python-bridge-types.js";
import { WebsocketPythonBridge } from "../python-websocket-bridge.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { comfyCloudFetch } from "./comfy-fetch.js";
import type { Message, ProviderStreamItem } from "./types.js";

import { COMFY_PROVIDER_ID } from "./defaults.js";
export { COMFY_PROVIDER_ID } from "./defaults.js";

/** Comfy Cloud origin. The v2 job API and the v1 node catalog share it. */
export const COMFY_CLOUD_ORIGIN = "https://cloud.comfy.org";

/** A ComfyUI workflow in API ("prompt") format. */
export type ComfyPrompt = Record<
  string,
  { class_type: string; inputs: Record<string, unknown> }
>;

/**
 * A lazy asset handle. A transport mints one; the runner writes it into the
 * prompt and the transport substitutes the real upload/reference at submit.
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

/** A JSON frame of Comfy Cloud's account WebSocket. Only the fields read here. */
export interface ComfyLiveFrame {
  type?: string;
  data?: {
    prompt_id?: string;
    nodes?:
      | string[]
      | Record<
          string,
          {
            node_id?: string;
            display_node_id?: string;
            state?: string;
            value?: number;
            max?: number;
          }
        >;
  };
}

// Pin the SDK surface: these fail to compile if @comfyorg/sdk changes the
// shape of an event, an output, or a job in a way this module reads.
type AssertAssignable<T extends U, U> = T;
export type _ComfySdkSurfaceCheck = [
  AssertAssignable<SdkComfyEvent, ComfyRunEvent>,
  AssertAssignable<SdkJob, ComfyJob>
];

/** Plain binary media input attached to a `<comfyNodeId>:<field>` handle. */
export interface ComfyMediaInput {
  handle: string;
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}

/** One output artifact returned by a ComfyProvider execution. */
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

/** Diagnostic log line emitted during execution. */
export interface ComfyLogEntry {
  content: string;
  severity: "info" | "warning" | "error";
}

/** Per-node status/progress update emitted during graph execution. */
export interface ComfyNodeStatusUpdate {
  nodeId: string;
  status: string;
  error?: string;
  progress?: number;
  total?: number;
  previewBytes?: Uint8Array;
  previewContentType?: string;
}

/** Live event emitted to optional in-process listeners. */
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

/** Unified result returned by all four ComfyProvider methods. */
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

const QUEUE_RETRY_BUDGET_MS = 60_000;
const DEFAULT_RETRY_AFTER_S = 2;
const UI_FORMAT_KEYS = ["nodes", "links", "last_node_id"] as const;
const TERMINAL_STATUSES = new Set(["succeeded", "canceled", "failed", "expired"]);
const OBJECT_INFO_TTL_MS = 30 * 60 * 1000;
const SERVER_OBJECT_INFO_TTL_MS = 30 * 1000;

const objectInfoCache = new Map<
  string,
  { at: number; info: Promise<ComfyObjectInfo> }
>();

/** Drop every trailing `/` without a regex that backtracks on long runs. */
function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

/** Turn a user-supplied server address into an http(s) base URL. */
function normalizeComfyServerUrl(value: string): string {
  const trimmed = stripTrailingSlashes(value.trim());
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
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

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  const canceled = (): Error => abortError("Comfy submit was canceled");
  if (signal?.aborted) {
    return Promise.reject(canceled());
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(canceled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function normalizeV2BaseUrl(baseUrl: string): string {
  const raw = baseUrl.trim();
  let parsed: URL | undefined;
  try {
    parsed = new URL(raw);
  } catch {
    parsed = undefined;
  }
  const valid =
    parsed !== undefined &&
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    parsed.search === "" &&
    parsed.hash === "";
  if (!valid) {
    throw new TypeError(
      "Comfy base URL must be an http(s) URL with no query or fragment " +
        `(e.g. "http://127.0.0.1:8189"), got ${JSON.stringify(baseUrl)}`
    );
  }
  return stripTrailingSlashes(raw);
}

/** Turn an SDK error into a message a workflow author can act on. */
export function describeComfyError(err: unknown): Error {
  if (!(err instanceof ComfyError) && !(err instanceof ApiError)) {
    return err instanceof Error ? err : new Error(String(err));
  }
  if (err.code === "queue_full") {
    const retryAfter =
      err instanceof QueueFull || err instanceof ApiError
        ? err.retryAfter
        : null;
    const wait = retryAfter === null ? "" : ` Retry after ${retryAfter}s.`;
    return new Error(`Comfy queue is full: ${err.message}${wait}`);
  }
  if (err.code === "workflow_format_ui") {
    return new Error(
      "ComfyUI workflow is in UI-export format. Save it with " +
        "Workflow → Export (API) and paste the API-format JSON instead."
    );
  }
  if (err.code === "insufficient_credits" || err.httpStatus === 402) {
    return new Error(`Comfy account has insufficient credits: ${err.message}`);
  }
  return err;
}

function jobFailure(job: ComfyJob): Error {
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

function outputKind(output: Pick<ComfyOutput, "type" | "contentType">): string {
  const mime = (output.contentType ?? "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return output.type;
}

/** Sniff a media kind + mime from the leading bytes of a ComfyUI output blob. */
export function sniffComfyMedia(bytes: Uint8Array): { kind: string; mime: string } {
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
 * Comfy Cloud, authenticated with a `COMFY_API_KEY`.
 */
export function cloudTransport(apiKey: string): ComfyTransport {
  const client = new Comfy({ apiKey, fetch: comfyCloudFetch(apiKey) });
  return {
    async submit(graph, options) {
      const workflow = client.workflows.fromJson(graph);
      return client.submit(workflow, {
        signal: options.signal,
        apiKey: options.apiKey
      });
    },
    assetFromBytes: (bytes, filename, contentType) =>
      client.assets.fromBytes(bytes, { filename, contentType })
  };
}

async function materializeAssets(
  graph: ComfyPrompt,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const materialized: Record<string, unknown> = {};
  for (const [nodeId, node] of Object.entries(graph)) {
    const inputs = node === null ? undefined : node.inputs;
    if (typeof inputs !== "object" || inputs === null) {
      materialized[nodeId] = node;
      continue;
    }
    const substituted: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(inputs)) {
      substituted[field] =
        value instanceof Asset ? await value.asReference(signal) : value;
    }
    materialized[nodeId] = { ...node, inputs: substituted };
  }
  return materialized;
}

/**
 * Any Comfy API v2 surface at a caller-supplied base URL.
 */
export function v2Transport(
  baseUrl: string,
  apiKey?: string,
  options?: { fetch?: typeof fetch }
): ComfyTransport {
  const low = new ComfyLow(normalizeV2BaseUrl(baseUrl), apiKey, {
    fetch: options?.fetch
  });
  const assets = new AssetFactory(low);

  return {
    async submit(graph, submitOptions) {
      if (UI_FORMAT_KEYS.every((key) => key in graph)) {
        throw new WorkflowFormatUi(
          "workflow is in UI-export format (nodes/links/last_node_id); " +
            "submit the API-format graph instead",
          { code: "workflow_format_ui", httpStatus: 422 }
        );
      }
      const { signal } = submitOptions;
      const workflow = await materializeAssets(graph, signal);
      const idempotencyKey = randomUUID();
      const extraData = submitOptions.apiKey
        ? { api_key_comfy_org: submitOptions.apiKey }
        : undefined;
      const deadline = performance.now() + QUEUE_RETRY_BUDGET_MS;

      for (;;) {
        try {
          return new Job(
            low,
            await low.postJobs(workflow, {
              idempotencyKey,
              extraData,
              signal
            })
          );
        } catch (err) {
          if (!(err instanceof ApiError)) throw err;
          const retryAfterS =
            err.retryAfter ??
            (err.code === "queue_full" ? DEFAULT_RETRY_AFTER_S : null);
          const remainingMs = deadline - performance.now();
          if (err.httpStatus === 429 && retryAfterS !== null && remainingMs > 0) {
            await abortableSleep(Math.min(retryAfterS * 1000, remainingMs), signal);
            continue;
          }
          throw err;
        }
      }
    },
    assetFromBytes: (bytes, filename, contentType) =>
      assets.fromBytes(bytes, { filename, contentType })
  };
}

interface PendingUpload {
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}

const SERVER_KINDS = [
  ["images", "image"],
  ["audio", "audio"],
  ["video", "video"]
] as const;

function serverFileToOutput(
  nodeId: string,
  type: ComfyOutput["type"],
  file: ComfyFileOutput
): ComfyOutput {
  const bytes = new Uint8Array(Buffer.from(file.data, "base64"));
  return {
    nodeId,
    name: file.filename,
    id: `${nodeId}:${type}:${file.filename}`,
    type,
    contentType: file.mimeType,
    sizeBytes: bytes.byteLength,
    toBytes: async () => bytes
  };
}

/**
 * A job whose events arrive through callbacks. Subclasses push events, and
 * {@link events} drains them until the subclass calls {@link settle}.
 */
export abstract class QueuedComfyJob implements ComfyJob {
  readonly id = randomUUID();
  status = "queued";
  outputs: ComfyOutput[] = [];
  error: ComfyJobError | null = null;
  private readonly queue: ComfyRunEvent[] = [];
  private wake: () => void = () => {};
  private settled = false;

  protected push(event: ComfyRunEvent): void {
    this.queue.push(event);
    this.wake();
  }

  protected setStatus(status: string): void {
    if (this.status === status) return;
    this.status = status;
    this.push({ kind: "statusChange", status, queuePosition: null });
  }

  protected fail(message: string): void {
    this.error = { code: "comfy_server_error", message };
    this.setStatus("failed");
  }

  protected settle(): void {
    this.settled = true;
    this.wake();
  }

  protected progressEvent(
    currentNode: string | null,
    step: number | null,
    steps: number | null
  ): ComfyRunEvent {
    return {
      kind: "progress",
      value: step !== null && steps ? step / steps : 0,
      message: null,
      nodesDone: null,
      nodesTotal: null,
      currentNode,
      step,
      steps
    };
  }

  async *events(signal?: AbortSignal): AsyncGenerator<ComfyRunEvent, void, void> {
    const onAbort = (): void => this.wake();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        const event = this.queue.shift();
        if (event) {
          yield event;
          continue;
        }
        if (signal?.aborted) {
          throw abortError("Comfy job was canceled");
        }
        if (this.settled) return;
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async refresh(): Promise<this> {
    return this;
  }

  abstract cancel(): Promise<this>;
}

class ComfyServerJob extends QueuedComfyJob {
  private cancelRun: () => void = () => {};

  constructor(prompt: ComfyPrompt, url: string, timeoutMs: number) {
    super();
    const { result, cancel } = executeComfy(
      prompt,
      url,
      (event) => this.onProgress(event),
      timeoutMs,
      (nodeId, outputs) => this.onOutputs(nodeId, outputs)
    );
    this.cancelRun = cancel;
    void result
      .then((outcome) => {
        if (outcome.status === "completed") {
          this.setStatus("succeeded");
        } else if (this.status !== "canceled") {
          this.fail(outcome.error ?? "ComfyUI reported a failure");
        }
      })
      .catch((err: unknown) => {
        this.fail(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        this.settle();
      });
  }

  private onProgress(event: ComfyProgressEvent): void {
    if (event.type === "execution_start") {
      this.setStatus("running");
    } else if (event.type === "execution_interrupted") {
      this.setStatus("canceled");
    } else if (event.type === "executing" && event.node) {
      this.setStatus("running");
      this.push(this.progressEvent(event.node, null, null));
    } else if (
      event.type === "progress" &&
      typeof event.progress === "number" &&
      typeof event.total === "number" &&
      event.total > 0
    ) {
      this.push(
        this.progressEvent(event.node ?? null, event.progress, event.total)
      );
    }
  }

  private onOutputs(nodeId: string, outputs: ComfyNodeOutputs): void {
    for (const [group, type] of SERVER_KINDS) {
      for (const file of outputs[group] ?? []) {
        const output = serverFileToOutput(nodeId, type, file);
        this.outputs.push(output);
        this.push({ kind: "outputReady", output });
      }
    }
  }

  async cancel(): Promise<this> {
    this.cancelRun();
    this.status = "canceled";
    return this;
  }
}

/** A ComfyUI server at `url`, with no authentication. */
export function serverTransport(url: string, timeoutMs: number): ComfyTransport {
  const uploads = new WeakMap<object, PendingUpload>();
  return {
    async submit(graph) {
      for (const node of Object.values(graph)) {
        for (const [field, value] of Object.entries(node.inputs)) {
          const upload =
            typeof value === "object" && value !== null
              ? uploads.get(value)
              : undefined;
          if (upload) {
            node.inputs[field] = await uploadComfyFile(
              url,
              upload.bytes,
              upload.filename,
              upload.contentType
            );
          }
        }
      }
      return new ComfyServerJob(graph, url, timeoutMs);
    },
    assetFromBytes(bytes, filename, contentType) {
      const handle = {};
      uploads.set(handle, { bytes, filename, contentType });
      return handle;
    }
  };
}

/** Open a one-shot bridge. A closed run must never reconnect. */
export async function connectComfyWorker(
  url: string,
  token?: string
): Promise<PythonBridge> {
  const bridge = new WebsocketPythonBridge({
    wsUrl: url,
    workerToken: token,
    autoRestart: false
  });
  await bridge.connect();
  return bridge;
}

function requireComfy(bridge: PythonBridge, url: string): void {
  if (!bridge.supportsComfy()) {
    throw new Error(
      `The worker at ${url} does not front a ComfyUI server. Deploy the nodetool-worker-comfy image.`
    );
  }
}

/** The worker's node catalog, read over the bridge. */
export async function fetchComfyWorkerObjectInfo(
  url: string,
  token?: string
): Promise<Record<string, unknown>> {
  const bridge = await connectComfyWorker(url, token);
  try {
    requireComfy(bridge, url);
    return await bridge.comfyObjectInfo();
  } finally {
    bridge.close();
  }
}

function ownerOf(key: string, prompt: ComfyPrompt): string {
  return (
    Object.keys(prompt)
      .filter((id) => key === id || key.startsWith(`${id}_`))
      .sort((a, b) => b.length - a.length)[0] ?? key
  );
}

function blobOutput(
  key: string,
  bytes: Uint8Array,
  prompt: ComfyPrompt
): ComfyOutput {
  const { kind, mime } = sniffComfyMedia(bytes);
  const copy = new Uint8Array(bytes);
  return {
    nodeId: ownerOf(key, prompt),
    name: `${key}.${mime.split("/")[1]}`,
    id: key,
    type: kind as ComfyOutput["type"],
    contentType: mime,
    sizeBytes: copy.byteLength,
    toBytes: async () => copy
  };
}

class ComfyBridgeJob extends QueuedComfyJob {
  private readonly requestId = randomUUID();

  constructor(
    private readonly bridge: PythonBridge,
    prompt: ComfyPrompt,
    blobs: Record<string, Uint8Array>,
    timeoutSeconds: number
  ) {
    super();
    void bridge
      .comfyExecute(
        prompt,
        {
          blobs: Object.keys(blobs).length > 0 ? blobs : undefined,
          timeout: timeoutSeconds
        },
        (event) => this.onEvent(event),
        this.requestId
      )
      .then((result) => {
        if (result.status === "cancelled") {
          this.setStatus("canceled");
          return;
        }
        for (const [key, bytes] of Object.entries(result.blobs ?? {})) {
          if (!(bytes instanceof Uint8Array)) continue;
          const output = blobOutput(key, bytes, prompt);
          this.outputs.push(output);
          this.push({ kind: "outputReady", output });
        }
        this.setStatus("succeeded");
      })
      .catch((err: unknown) => {
        if (this.status !== "canceled") {
          this.fail(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        bridge.close();
        this.settle();
      });
  }

  private onEvent(event: ComfyEvent): void {
    if (event.event === "started") {
      this.setStatus("running");
    } else if (event.event === "executing" && event.node) {
      this.setStatus("running");
      this.push(this.progressEvent(event.node, null, null));
    } else if (
      event.event === "progress" &&
      typeof event.value === "number" &&
      typeof event.max === "number" &&
      event.max > 0
    ) {
      this.push(this.progressEvent(event.node ?? null, event.value, event.max));
    }
  }

  async cancel(): Promise<this> {
    this.status = "canceled";
    this.bridge.cancelComfyExecute(this.requestId);
    return this;
  }
}

/** Send a prompt over an open bridge. The job closes the bridge when it ends. */
export function bridgeTransport(
  bridge: PythonBridge,
  timeoutSeconds: number
): ComfyTransport {
  const uploads = new WeakMap<object, Uint8Array>();
  let submitted = false;
  return {
    async submit(graph) {
      const blobs: Record<string, Uint8Array> = {};
      for (const [nodeId, node] of Object.entries(graph)) {
        for (const [field, value] of Object.entries(node.inputs)) {
          const bytes =
            typeof value === "object" && value !== null
              ? uploads.get(value)
              : undefined;
          if (bytes) {
            const key = `${nodeId}_${field}`;
            blobs[key] = bytes;
            node.inputs[field] = `blob:${key}`;
          }
        }
      }
      submitted = true;
      return new ComfyBridgeJob(bridge, graph, blobs, timeoutSeconds);
    },
    assetFromBytes(bytes) {
      const handle = {};
      uploads.set(handle, bytes);
      return handle;
    },
    close() {
      if (!submitted) bridge.close();
    }
  };
}

/** The transport this worker supports, chosen from its reported status. */
export async function workerTransport(
  url: string,
  token: string | undefined,
  timeoutSeconds: number
): Promise<ComfyTransport> {
  const bridge = await connectComfyWorker(url, token);
  if (bridge.getComfyStatus()?.api_v2 === true) {
    bridge.close();
    return v2Transport(workerHttpOrigin(url), token);
  }
  try {
    requireComfy(bridge, url);
  } catch (err) {
    bridge.close();
    throw err;
  }
  return bridgeTransport(bridge, timeoutSeconds);
}

function cachedObjectInfo(
  key: string,
  ttlMs: number,
  load: () => Promise<ComfyObjectInfo>
): Promise<ComfyObjectInfo> {
  const cached = objectInfoCache.get(key);
  if (cached && Date.now() - cached.at < ttlMs) {
    return cached.info;
  }
  const info = load();
  objectInfoCache.set(key, { at: Date.now(), info });
  info.catch(() => {
    if (objectInfoCache.get(key)?.info === info) objectInfoCache.delete(key);
  });
  return info;
}

/** Comfy Cloud's node catalog (`GET /api/object_info`), cached per key. */
export function fetchComfyCloudObjectInfo(
  apiKey: string,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}
): Promise<ComfyObjectInfo> {
  const doFetch = options.fetchImpl ?? fetch;
  return cachedObjectInfo(`cloud:${apiKey}`, OBJECT_INFO_TTL_MS, async () => {
    const res = await doFetch(`${COMFY_CLOUD_ORIGIN}/api/object_info`, {
      headers: { "X-API-Key": apiKey, Accept: "application/json" },
      signal: options.signal
    });
    if (!res.ok) {
      throw new Error(
        `Comfy Cloud node catalog request failed: HTTP ${res.status}`
      );
    }
    return (await res.json()) as ComfyObjectInfo;
  });
}

/** A self-hosted ComfyUI's node catalog, cached briefly. */
export function fetchComfyServerObjectInfo(
  serverUrl: string,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}
): Promise<ComfyObjectInfo> {
  const url = normalizeComfyServerUrl(serverUrl);
  const doFetch = options.fetchImpl ?? fetch;
  return cachedObjectInfo(`server:${url}`, SERVER_OBJECT_INFO_TTL_MS, async () => {
    let res: Response;
    try {
      res = await doFetch(`${url}/object_info`, {
        headers: { Accept: "application/json" },
        signal: options.signal
      });
    } catch (err) {
      throw new Error(
        `Could not reach the ComfyUI server at ${url}. Start it or correct COMFY_SERVER_URL in Settings. (${err instanceof Error ? err.message : String(err)})`
      );
    }
    if (!res.ok) {
      const hint =
        res.status === 404
          ? " ComfyUI may still be starting, or this URL may not be a ComfyUI server."
          : "";
      throw new Error(
        `The ComfyUI server at ${url} returned HTTP ${res.status} for its node catalog.${hint}`
      );
    }
    return (await res.json()) as ComfyObjectInfo;
  });
}

/** Clear cached node catalogs (for tests). */
export function clearComfyProviderObjectInfoCache(): void {
  objectInfoCache.clear();
}

function sanitizeTargetUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    const path =
      parsed.pathname === "/" ? "" : stripTrailingSlashes(parsed.pathname);
    return `${parsed.origin}${path}`;
  } catch {
    return raw.split(/[?#]/, 1)[0];
  }
}

function describeTarget(target: ComfyGraphTarget): string {
  switch (target.kind) {
    case "cloud":
      return "Comfy Cloud";
    case "server":
      return `the ComfyUI server at ${sanitizeTargetUrl(target.url)}`;
    case "worker":
      return `the ComfyUI worker at ${sanitizeTargetUrl(target.url)}`;
  }
}

function applyScalarAndMediaToTransport(
  graph: ComfyPrompt,
  scalarInputs: Record<string, unknown> | undefined,
  mediaInputs: ComfyMediaInput[] | undefined,
  transport: ComfyTransport
): void {
  if (scalarInputs) {
    for (const [handle, value] of Object.entries(scalarInputs)) {
      if (value === undefined || value === null) continue;
      const sep = handle.indexOf(":");
      if (sep <= 0) continue;
      const node = graph[handle.slice(0, sep)];
      if (!node || typeof node.inputs !== "object" || node.inputs === null) {
        continue;
      }
      node.inputs[handle.slice(sep + 1)] = value;
    }
  }
  if (mediaInputs) {
    for (const media of mediaInputs) {
      const sep = media.handle.indexOf(":");
      if (sep <= 0) continue;
      const node = graph[media.handle.slice(0, sep)];
      if (!node || typeof node.inputs !== "object" || node.inputs === null) {
        continue;
      }
      node.inputs[media.handle.slice(sep + 1)] = transport.assetFromBytes(
        media.bytes,
        media.filename,
        media.contentType
      );
    }
  }
}

async function toExecutionOutput(
  output: ComfyOutput,
  signal: AbortSignal
): Promise<ComfyExecutionOutput> {
  const rawBytes = await output.toBytes({ signal });
  const bytes =
    rawBytes.constructor === Uint8Array
      ? rawBytes
      : new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const type = outputKind(output);
  const slot = `${output.nodeId}:${type}`;
  if (type === "text") {
    return {
      slot,
      nodeId: output.nodeId,
      name: output.name,
      id: output.id,
      kind: "text",
      comfyType: output.type,
      mimeType: output.contentType,
      text: Buffer.from(bytes).toString("utf-8"),
      sizeBytes: output.sizeBytes
    };
  }
  const kind =
    type === "image" || type === "audio" || type === "video"
      ? type
      : "document";
  return {
    slot,
    nodeId: output.nodeId,
    name: output.name,
    id: output.id,
    kind,
    comfyType: output.type,
    mimeType: output.contentType,
    bytes,
    sizeBytes: output.sizeBytes
  };
}

export class ComfyProvider extends BaseProvider {
  static override requiredSecrets(): string[] {
    return [];
  }

  private readonly defaultApiKey: string;
  private readonly defaultTarget: string;
  private readonly defaultServerUrl: string;
  private readonly defaultWorkerUrl: string;
  private readonly defaultWorkerToken: string;

  constructor(kwargs: Record<string, unknown> = {}) {
    super(COMFY_PROVIDER_ID);
    const str = (key: string): string => {
      const value = kwargs[key];
      return typeof value === "string" ? value.trim() : "";
    };
    this.defaultApiKey = str("COMFY_API_KEY");
    this.defaultTarget = str("COMFY_TARGET");
    this.defaultServerUrl = str("COMFY_SERVER_URL");
    this.defaultWorkerUrl = str("COMFY_WORKER_URL");
    this.defaultWorkerToken = str("COMFY_WORKER_TOKEN");
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [];
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("comfy does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("comfy does not support chat generation");
  }

  // ── Protected seams for unit testing ───────────────────────────────────────

  protected createCloudTransport(apiKey: string): ComfyTransport {
    return cloudTransport(apiKey);
  }

  protected createV2Transport(baseUrl: string, token?: string): ComfyTransport {
    return v2Transport(baseUrl, token);
  }

  protected createServerTransport(url: string, timeoutMs: number): ComfyTransport {
    return serverTransport(url, timeoutMs);
  }

  protected connectWorkerBridge(
    url: string,
    token?: string
  ): Promise<PythonBridge> {
    return connectComfyWorker(url, token);
  }

  protected async openWorkerTransport(
    url: string,
    token: string | undefined,
    timeoutSeconds: number
  ): Promise<ComfyTransport> {
    const bridge = await this.connectWorkerBridge(url, token);
    if (bridge.getComfyStatus()?.api_v2 === true) {
      bridge.close();
      return this.createV2Transport(workerHttpOrigin(url), token);
    }
    try {
      requireComfy(bridge, url);
    } catch (err) {
      bridge.close();
      throw err;
    }
    return bridgeTransport(bridge, timeoutSeconds);
  }

  protected loadCloudObjectInfo(
    apiKey: string,
    signal: AbortSignal
  ): Promise<ComfyObjectInfo> {
    return fetchComfyCloudObjectInfo(apiKey, { signal });
  }

  protected loadServerObjectInfo(
    url: string,
    signal: AbortSignal
  ): Promise<ComfyObjectInfo> {
    return fetchComfyServerObjectInfo(url, { signal });
  }

  protected loadWorkerObjectInfo(
    url: string,
    token: string | undefined
  ): Promise<ComfyObjectInfo> {
    return cachedObjectInfo(
      `worker:${url}`,
      SERVER_OBJECT_INFO_TTL_MS,
      async () =>
        (await fetchComfyWorkerObjectInfo(url, token)) as ComfyObjectInfo
    );
  }

  protected executeNativeComfy(
    prompt: ComfyPrompt,
    endpoint: string,
    onProgress: (event: ComfyProgressEvent) => void,
    timeoutMs: number,
    onNodeOutput: (nodeId: string, outputs: ComfyNodeOutputs) => void
  ): ComfyExecutionHandle {
    return executeComfy(prompt, endpoint, onProgress, timeoutMs, onNodeOutput);
  }

  protected uploadNativeComfyFile(
    endpoint: string,
    bytes: Uint8Array,
    filename: string,
    mimeType: string
  ): Promise<string> {
    return uploadComfyFile(endpoint, bytes, filename, mimeType);
  }

  protected openLiveFrames(
    apiKey: string,
    onFrame: (frame: ComfyLiveFrame) => void,
    onUnavailable: () => void
  ): () => void {
    const url = new URL("/ws", COMFY_CLOUD_ORIGIN);
    url.protocol = "wss:";
    url.searchParams.set("clientId", randomUUID());
    url.searchParams.set("token", apiKey);
    const socket = new WebSocket(url.toString());
    socket.on("message", (data, isBinary) => {
      if (isBinary) return;
      const text =
        typeof data === "string"
          ? data
          : Buffer.isBuffer(data)
            ? data.toString("utf8")
            : Array.isArray(data)
              ? Buffer.concat(data).toString("utf8")
              : Buffer.from(data).toString("utf8");
      try {
        onFrame(JSON.parse(text) as ComfyLiveFrame);
      } catch {
        // A malformed status frame costs one update, not the run.
      }
    });
    socket.on("error", () => {
      onUnavailable();
    });
    return () => {
      try {
        socket.close();
      } catch {
        // Ignore close errors.
      }
    };
  }

  // ── Public workflow execution methods ──────────────────────────────────────

  /**
   * Run a ComfyUI API-format workflow on a local/remote ComfyUI server using
   * either the native `/prompt` + `/ws` protocol or Comfy API v2.
   */
  async runComfyWorkflow(
    params: ComfyWorkflowParams
  ): Promise<ComfyExecutionResult> {
    const endpoint = params.endpoint?.trim();
    if (!endpoint) {
      throw new Error("ComfyUI endpoint is required");
    }
    if (
      !params.prompt ||
      typeof params.prompt !== "object" ||
      Array.isArray(params.prompt) ||
      Object.keys(params.prompt).length === 0
    ) {
      throw new Error(
        "ComfyUI workflow is required (API prompt format: { nodeId: { class_type, inputs } })"
      );
    }

    const timeoutSeconds = Math.max(1, params.timeoutSeconds ?? 600);
    if (params.api === "v2") {
      return this.runViaV2Transport(
        this.createV2Transport(normalizeComfyServerUrl(endpoint)),
        params.prompt,
        {
          scalarInputs: params.scalarInputs,
          mediaInputs: params.mediaInputs,
          timeoutSeconds,
          timeoutMessage: `ComfyUI workflow did not finish within ${timeoutSeconds}s`,
          signal: params.signal,
          onEvent: params.onEvent
        }
      );
    }

    const prompt = JSON.parse(JSON.stringify(params.prompt)) as ComfyPrompt;
    const logs: ComfyLogEntry[] = [];
    const outputs: ComfyExecutionOutput[] = [];
    const emitLog = (
      content: string,
      severity: "info" | "warning" | "error" = "info"
    ): void => {
      logs.push({ content, severity });
      params.onEvent?.({ type: "log", content, severity });
    };

    if (params.scalarInputs) {
      for (const [handle, value] of Object.entries(params.scalarInputs)) {
        if (value === undefined || value === null) continue;
        const sep = handle.indexOf(":");
        if (sep <= 0) continue;
        const node = prompt[handle.slice(0, sep)];
        if (!node || typeof node.inputs !== "object" || node.inputs === null) {
          continue;
        }
        node.inputs[handle.slice(sep + 1)] = value;
      }
    }

    if (params.mediaInputs) {
      for (const media of params.mediaInputs) {
        const sep = media.handle.indexOf(":");
        if (sep <= 0) continue;
        const node = prompt[media.handle.slice(0, sep)];
        if (!node || typeof node.inputs !== "object" || node.inputs === null) {
          continue;
        }
        const stored = await this.uploadNativeComfyFile(
          endpoint,
          media.bytes,
          media.filename,
          media.contentType
        );
        node.inputs[media.handle.slice(sep + 1)] = stored;
      }
    }

    const signal = params.signal;
    if (signal?.aborted) {
      const err = abortError("ComfyUI execution was canceled");
      emitLog(err.message, "error");
      throw err;
    }

    const nodeCount = Object.keys(prompt).length;
    emitLog(`Running ComfyUI workflow (${nodeCount} nodes) on ${endpoint}`);

    const onProgress = (event: ComfyProgressEvent): void => {
      switch (event.type) {
        case "execution_start":
          emitLog("Execution started");
          break;
        case "execution_cached":
          if (event.cached_nodes?.length) {
            emitLog(`Reused cache for ${event.cached_nodes.length} node(s)`);
          }
          break;
        case "executing":
          if (event.node) {
            const cls = prompt[event.node]?.class_type ?? event.node;
            emitLog(`Executing ${cls} (#${event.node})`);
          }
          break;
        case "progress":
          if (
            typeof event.progress === "number" &&
            typeof event.total === "number" &&
            event.total > 0
          ) {
            params.onEvent?.({
              type: "progress",
              nodeId: event.node ?? undefined,
              progress: event.progress,
              total: event.total
            });
          }
          break;
        case "execution_error":
          emitLog(`ComfyUI error: ${event.error ?? "unknown"}`, "error");
          break;
        default:
          break;
      }
    };

    const onNodeOutput = (cnId: string, outs: ComfyNodeOutputs): void => {
      const groups: Array<["image" | "audio" | "video", ComfyFileOutput[]]> = [
        ["image", outs.images ?? []],
        ["audio", outs.audio ?? []],
        ["video", outs.video ?? []]
      ];
      let emittedAny = false;
      for (const [kind, files] of groups) {
        for (const file of files) {
          const bytes = new Uint8Array(Buffer.from(file.data, "base64"));
          const item: ComfyExecutionOutput = {
            slot: `${cnId}:${kind}`,
            nodeId: cnId,
            name: file.filename,
            id: `${cnId}:${kind}:${file.filename}:${outputs.length}`,
            kind,
            comfyType: kind,
            mimeType: file.mimeType,
            bytes,
            sizeBytes: bytes.byteLength
          };
          outputs.push(item);
          params.onEvent?.({ type: "output", output: item });
          emittedAny = true;
        }
      }
      if (emittedAny) {
        emitLog(`Output from #${cnId}`);
      }
    };

    const { result, cancel } = this.executeNativeComfy(
      prompt,
      endpoint,
      onProgress,
      timeoutSeconds * 1000,
      onNodeOutput
    );

    let outcome: Awaited<typeof result>;
    if (signal) {
      let onAbort: (() => void) | undefined;
      try {
        outcome = await new Promise<Awaited<typeof result>>((resolve, reject) => {
          onAbort = (): void => {
            cancel();
            const err = abortError("ComfyUI execution was canceled");
            emitLog(err.message, "error");
            reject(err);
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
          result.then(resolve, reject);
        });
      } finally {
        if (onAbort) signal.removeEventListener("abort", onAbort);
        result.catch(() => {
          // Suppress late rejection after cancellation.
        });
      }
    } else {
      outcome = await result;
    }

    if (outcome.status !== "completed") {
      const msg = outcome.error ?? "ComfyUI execution failed";
      emitLog(msg, "error");
      throw new Error(msg);
    }

    emitLog(
      `ComfyUI workflow completed (${outputs.length} file${outputs.length === 1 ? "" : "s"})`
    );

    return {
      status: "completed",
      outputs,
      rawOutput: outcome.raw_output ?? {},
      logs
    };
  }

  /**
   * Run a ComfyUI API-format workflow on Comfy Cloud via Comfy API v2.
   */
  async runComfyOnCloud(
    params: ComfyCloudParams
  ): Promise<ComfyExecutionResult> {
    const apiKey = params.apiKey?.trim() || this.defaultApiKey;
    if (!apiKey) {
      throw new Error(
        "COMFY_API_KEY is required to run a workflow on Comfy Cloud. " +
          "Add it in Settings; get a key at https://platform.comfy.org."
      );
    }
    if (
      !params.prompt ||
      typeof params.prompt !== "object" ||
      Array.isArray(params.prompt) ||
      Object.keys(params.prompt).length === 0
    ) {
      throw new Error(
        "ComfyUI workflow is required (API prompt format: { nodeId: { class_type, inputs } })"
      );
    }

    const timeoutSeconds = Math.max(1, params.timeoutSeconds ?? 600);
    return this.runViaV2Transport(
      this.createCloudTransport(apiKey),
      params.prompt,
      {
        scalarInputs: params.scalarInputs,
        mediaInputs: params.mediaInputs,
        apiKey,
        previews: params.previews,
        timeoutSeconds,
        timeoutMessage: `Comfy Cloud job did not finish within ${timeoutSeconds}s`,
        signal: params.signal,
        onEvent: params.onEvent
      }
    );
  }

  /**
   * Run a ComfyUI API-format workflow on a NodeTool ComfyUI worker, using
   * API v2 when the worker advertises `comfy.api_v2` or the WebSocket bridge
   * `comfy.execute` call otherwise.
   */
  async runComfyOnWorker(
    params: ComfyWorkerParams
  ): Promise<ComfyExecutionResult> {
    const url = params.workerUrl?.trim() || this.defaultWorkerUrl;
    if (!url) {
      throw new Error("Worker URL is required");
    }
    if (
      !params.prompt ||
      typeof params.prompt !== "object" ||
      Array.isArray(params.prompt) ||
      Object.keys(params.prompt).length === 0
    ) {
      throw new Error(
        "ComfyUI workflow is required (API prompt format: { nodeId: { class_type, inputs } })"
      );
    }

    const token = params.workerToken?.trim() || this.defaultWorkerToken || undefined;
    const timeoutSeconds = Math.max(1, params.timeoutSeconds ?? 600);
    const bridge = await this.connectWorkerBridge(url, token);

    if (bridge.getComfyStatus()?.api_v2 === true) {
      bridge.close();
      return this.runViaV2Transport(
        this.createV2Transport(workerHttpOrigin(url), token),
        params.prompt,
        {
          scalarInputs: params.scalarInputs,
          mediaInputs: params.mediaInputs,
          previews: params.previews,
          timeoutSeconds,
          timeoutMessage: `ComfyUI workflow did not finish within ${timeoutSeconds}s`,
          signal: params.signal,
          onEvent: params.onEvent
        }
      );
    }

    const logs: ComfyLogEntry[] = [];
    const outputs: ComfyExecutionOutput[] = [];
    const emitLog = (
      content: string,
      severity: "info" | "warning" | "error" = "info"
    ): void => {
      logs.push({ content, severity });
      params.onEvent?.({ type: "log", content, severity });
    };

    const signal = params.signal;
    const canceledError = (): Error =>
      abortError("ComfyUI worker execution was canceled");

    let result: ComfyExecuteResult;
    try {
      if (signal?.aborted) {
        throw canceledError();
      }
      if (!bridge.supportsComfy()) {
        throw new Error(
          "The connected worker does not front a ComfyUI server " +
            "(worker.status.comfy.enabled is not set). Deploy the " +
            "nodetool-worker-comfy image."
        );
      }

      const prompt = JSON.parse(JSON.stringify(params.prompt)) as ComfyPrompt;
      const blobs: Record<string, Uint8Array> = {};

      if (params.scalarInputs) {
        for (const [handle, value] of Object.entries(params.scalarInputs)) {
          if (value === undefined || value === null) continue;
          const sep = handle.indexOf(":");
          if (sep <= 0) continue;
          const node = prompt[handle.slice(0, sep)];
          if (!node || typeof node.inputs !== "object" || node.inputs === null) {
            continue;
          }
          node.inputs[handle.slice(sep + 1)] = value;
        }
      }

      if (params.mediaInputs) {
        for (const media of params.mediaInputs) {
          const sep = media.handle.indexOf(":");
          if (sep <= 0) continue;
          const targetNodeId = media.handle.slice(0, sep);
          const field = media.handle.slice(sep + 1);
          const node = prompt[targetNodeId];
          if (!node || typeof node.inputs !== "object" || node.inputs === null) {
            continue;
          }
          const key = `${targetNodeId}_${field}`;
          blobs[key] = media.bytes;
          node.inputs[field] = `blob:${key}`;
        }
      }

      if (signal?.aborted) {
        throw canceledError();
      }

      const onBridgeEvent = (event: ComfyEvent): void => {
        switch (event.event) {
          case "started":
            emitLog("Execution started");
            break;
          case "cached":
            if (event.nodes?.length) {
              emitLog(`Reused cache for ${event.nodes.length} node(s)`);
            }
            break;
          case "executing":
            if (event.node) {
              const cls = prompt[event.node]?.class_type ?? event.node;
              emitLog(`Executing ${cls} (#${event.node})`);
            }
            break;
          case "progress":
            if (
              typeof event.value === "number" &&
              typeof event.max === "number" &&
              event.max > 0
            ) {
              params.onEvent?.({
                type: "progress",
                nodeId: event.node ?? undefined,
                progress: event.value,
                total: event.max
              });
            }
            break;
          default:
            break;
        }
      };

      const nodeCount = Object.keys(prompt).length;
      emitLog(`Running ComfyUI workflow (${nodeCount} nodes) on ${url}`);
      const requestId = randomUUID();
      const execPromise = bridge.comfyExecute(
        prompt,
        {
          blobs: Object.keys(blobs).length > 0 ? blobs : undefined,
          previews: params.previews ?? false,
          timeout: timeoutSeconds
        },
        onBridgeEvent,
        requestId
      );

      if (signal) {
        let onAbort: (() => void) | undefined;
        try {
          result = await new Promise<ComfyExecuteResult>((resolve, reject) => {
            onAbort = () => {
              bridge.cancelComfyExecute?.(requestId);
              reject(canceledError());
            };
            if (signal.aborted) {
              onAbort();
              return;
            }
            signal.addEventListener("abort", onAbort, { once: true });
            execPromise.then(resolve, reject);
          });
        } finally {
          if (onAbort) signal.removeEventListener("abort", onAbort);
          execPromise.catch(() => {
            // Suppress late rejection after cancellation.
          });
        }
      } else {
        result = await execPromise;
      }
    } finally {
      bridge.close();
    }

    const resultBlobs = result.blobs ?? {};
    for (const [key, rawBytes] of Object.entries(resultBlobs)) {
      if (!(rawBytes instanceof Uint8Array)) continue;
      const bytes =
        rawBytes.constructor === Uint8Array
          ? rawBytes
          : new Uint8Array(
              rawBytes.buffer,
              rawBytes.byteOffset,
              rawBytes.byteLength
            );
      const { kind, mime } = sniffComfyMedia(bytes);
      const item: ComfyExecutionOutput = {
        slot: key,
        nodeId: ownerOf(key, params.prompt),
        name: `${key}.${mime.split("/")[1] ?? "bin"}`,
        id: key,
        kind:
          kind === "image" || kind === "audio" || kind === "video"
            ? kind
            : "document",
        comfyType: kind,
        mimeType: mime,
        bytes,
        sizeBytes: bytes.byteLength
      };
      outputs.push(item);
      params.onEvent?.({ type: "output", output: item });
    }

    emitLog(
      `ComfyUI workflow completed (${outputs.length} file${outputs.length === 1 ? "" : "s"})`
    );

    return {
      jobId: result.prompt_id,
      status: "completed",
      outputs,
      rawOutput: result.outputs ?? {},
      logs
    };
  }

  /**
   * Compile and run a whole Comfy graph (`comfy.*` nodes + edges) on Comfy
   * Cloud, a self-hosted ComfyUI server, or a ComfyUI worker.
   */
  async runComfyGraph(
    params: ComfyGraphParams
  ): Promise<ComfyExecutionResult> {
    const target = this.resolveTarget(params.target, params.secrets);
    const where = describeTarget(target);
    const apiKey = target.kind === "cloud" ? target.apiKey : undefined;

    const graph: ComfyGraph = {
      nodes: (Array.isArray(params.nodes) ? params.nodes : []).filter((n) =>
        isComfyNodeType(n?.type)
      ),
      edges: Array.isArray(params.edges) ? params.edges : []
    };
    if (graph.nodes.length === 0) {
      throw new Error("The Comfy workflow has no ComfyUI nodes to run.");
    }

    const timeoutSeconds = Math.max(1, params.timeoutSeconds ?? 1800);
    const timeoutSignal = AbortSignal.timeout(timeoutSeconds * 1000);
    const signal = params.signal
      ? AbortSignal.any([params.signal, timeoutSignal])
      : timeoutSignal;

    const logs: ComfyLogEntry[] = [];
    const nodeUpdates: ComfyNodeStatusUpdate[] = [];
    const outputs: ComfyExecutionOutput[] = [];
    const emitLog = (
      content: string,
      severity: "info" | "warning" | "error" = "info"
    ): void => {
      logs.push({ content, severity });
      params.onEvent?.({ type: "log", content, severity });
    };

    const nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
    const lastStatus = new Map<string, string>();
    const emitNodeStatus = (
      nodeId: string,
      status: string,
      extra: {
        error?: string;
        previewBytes?: Uint8Array;
        previewContentType?: string;
      } = {}
    ): void => {
      if (!nodesById.has(nodeId)) return;
      const hasExtra =
        extra.error !== undefined || extra.previewBytes !== undefined;
      if (lastStatus.get(nodeId) === status && !hasExtra) return;
      lastStatus.set(nodeId, status);
      nodeUpdates.push({ nodeId, status, ...extra });
      params.onEvent?.({
        type: "node_status",
        nodeId,
        status,
        ...extra
      });
    };

    let info: ComfyObjectInfo;
    try {
      info =
        target.kind === "server"
          ? await this.loadServerObjectInfo(target.url, signal)
          : target.kind === "worker"
            ? await this.loadWorkerObjectInfo(target.url, target.token)
            : await this.loadCloudObjectInfo(target.apiKey, signal);
    } catch (err) {
      throw describeComfyError(err);
    }

    const unknown = graph.nodes
      .map((n) => comfyClassType(n.type))
      .filter((cls) => !(cls in info));
    if (unknown.length > 0) {
      throw new Error(
        `${where} does not have these node classes: ${[...new Set(unknown)].join(", ")}`
      );
    }

    for (const slot of Array.isArray(params.outputSlots)
      ? params.outputSlots
      : []) {
      const sep = slot.indexOf(":");
      const source = nodesById.get(slot.slice(0, sep));
      const entry = source ? info[comfyClassType(source.type)] : undefined;
      if (slot.slice(sep + 1) !== "output" || entry?.output_node !== true) {
        throw new Error(
          `A workflow Output reads ${slot}, which Comfy does not return. Connect the Output to a Save node.`
        );
      }
    }

    const prompt = buildComfyPrompt(graph, (cls) =>
      info[cls] ? comfyOutputNames(info[cls]) : undefined
    ) as ComfyPrompt;

    const transport =
      target.kind === "server"
        ? this.createServerTransport(target.url, timeoutSeconds * 1000)
        : target.kind === "worker"
          ? await this.openWorkerTransport(
              target.url,
              target.token,
              timeoutSeconds
            )
          : this.createCloudTransport(target.apiKey);

    try {
      applyScalarAndMediaToTransport(
        prompt,
        params.scalarInputs,
        params.mediaInputs,
        transport
      );
    } catch (err) {
      transport.close?.();
      throw err;
    }

    for (const node of graph.nodes) emitNodeStatus(node.id, "queued");
    emitLog(`Submitting Comfy workflow to ${where} (${graph.nodes.length} nodes)`);

    const done = new Set<string>();
    const finish = (nodeId: string | null): void => {
      if (!nodeId || done.has(nodeId)) return;
      done.add(nodeId);
      emitNodeStatus(nodeId, "completed");
    };

    let liveJobId: string | null = null;
    let liveSeen = false;
    const earlyFrames: ComfyLiveFrame[] = [];
    const lastNodeProgress = new Map<string, number>();
    const applyLiveFrame = (frame: ComfyLiveFrame): void => {
      const nodes = frame.data?.nodes;
      if (frame.type === "execution_cached" && Array.isArray(nodes)) {
        liveSeen = true;
        for (const id of nodes) finish(String(id));
      }
      if (frame.type !== "progress_state" || !nodes || Array.isArray(nodes)) {
        return;
      }
      liveSeen = true;
      for (const [key, state] of Object.entries(nodes)) {
        const id = state.display_node_id ?? state.node_id ?? key;
        if (state.state === "finished") {
          finish(id);
        } else if (state.state === "running" && !done.has(id)) {
          emitNodeStatus(id, "running");
          const { value, max } = state;
          if (
            typeof value === "number" &&
            typeof max === "number" &&
            max > 1 &&
            lastNodeProgress.get(id) !== value
          ) {
            lastNodeProgress.set(id, value);
            nodeUpdates.push({
              nodeId: id,
              status: "running",
              progress: value,
              total: max
            });
            params.onEvent?.({
              type: "progress",
              nodeId: id,
              progress: value,
              total: max
            });
          }
        }
      }
    };

    let closeLive: () => void = () => {};
    if (apiKey) {
      try {
        closeLive = this.openLiveFrames(
          apiKey,
          (frame) => {
            const promptId = frame.data?.prompt_id;
            if (!promptId) return;
            if (liveJobId === null) earlyFrames.push(frame);
            else if (promptId === liveJobId) applyLiveFrame(frame);
          },
          () => emitLog("Live node status is unavailable for this run", "warning")
        );
      } catch {
        emitLog("Live node status is unavailable for this run", "warning");
      }
    }

    try {
      let job: ComfyJob;
      try {
        job = await transport.submit(prompt, { signal, apiKey });
      } catch (err) {
        transport.close?.();
        const error = describeComfyError(err);
        for (const node of graph.nodes) {
          emitNodeStatus(node.id, "error", { error: error.message });
        }
        throw error;
      }

      emitLog(`Comfy job ${job.id} submitted`);
      liveJobId = job.id;
      for (const frame of earlyFrames.splice(0)) {
        if (frame.data?.prompt_id === liveJobId) applyLiveFrame(frame);
      }

      const onAbort = (): void => {
        void job.cancel().catch(() => {
          // Best-effort cancellation.
        });
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });

      let active: string | null = null;
      const emitted = new Set<string>();
      let terminal: string | null = null;
      let runningMarked = false;
      let completed = false;

      try {
        for await (const event of job.events(signal)) {
          switch (event.kind) {
            case "statusChange":
              emitLog(
                event.queuePosition === null
                  ? `Status: ${event.status}`
                  : `Status: ${event.status} (queue position ${event.queuePosition})`
              );
              if (TERMINAL_STATUSES.has(event.status)) terminal = event.status;
              if (event.status === "running" && !runningMarked && !liveSeen) {
                runningMarked = true;
                for (const node of graph.nodes) {
                  if (!done.has(node.id)) emitNodeStatus(node.id, "running");
                }
              }
              break;
            case "progress": {
              const current = event.currentNode;
              if (current && current !== active) {
                finish(active);
                active = current;
                emitNodeStatus(current, "running");
              }
              if (
                active &&
                event.step !== null &&
                event.steps !== null &&
                event.steps > 0
              ) {
                nodeUpdates.push({
                  nodeId: active,
                  status: "running",
                  progress: event.step,
                  total: event.steps
                });
                params.onEvent?.({
                  type: "progress",
                  nodeId: active,
                  progress: event.step,
                  total: event.steps
                });
              }
              params.onEvent?.({
                type: "progress",
                progress: Math.round(event.value * 100),
                total: 100
              });
              break;
            }
            case "preview": {
              emitNodeStatus(event.nodeId, "running", {
                previewBytes: event.data,
                previewContentType: event.contentType
              });
              break;
            }
            case "outputReady": {
              emitted.add(event.output.id);
              emitLog(`Output from #${event.output.nodeId} (${event.output.name})`);
              const item = await toExecutionOutput(event.output, signal);
              outputs.push(item);
              done.add(event.output.nodeId);
              params.onEvent?.({ type: "output", output: item });
              break;
            }
            case "log":
              emitLog(event.message, event.level === "error" ? "error" : "info");
              break;
          }
        }
        await job.refresh(signal);
        completed = true;
      } catch (err) {
        completed = true;
        if (signal.aborted) {
          if (timeoutSignal.aborted && !params.signal?.aborted) {
            throw new Error(
              `Comfy job did not finish within ${timeoutSeconds}s`
            );
          }
          throw abortError(`Comfy job ${job.id} was canceled`);
        }
        throw describeComfyError(err);
      } finally {
        signal.removeEventListener("abort", onAbort);
        if (!completed && !terminal) {
          void job.cancel().catch(() => {
            // Best-effort cancellation on early exit.
          });
        }
      }

      const status = TERMINAL_STATUSES.has(job.status)
        ? job.status
        : (terminal ?? job.status);
      if (status === "canceled" || status === "canceling") {
        throw abortError(`Comfy job ${job.id} was canceled`);
      }
      if (status !== "succeeded") {
        const error =
          status === "failed"
            ? jobFailure(job)
            : new Error(`Comfy job ${job.id} ended ${status}`);
        const failedNode = job.error?.node_id ?? active;
        if (failedNode) {
          emitNodeStatus(String(failedNode), "error", { error: error.message });
        }
        emitLog(error.message, "error");
        throw error;
      }

      for (const output of job.outputs) {
        if (emitted.has(output.id)) continue;
        const item = await toExecutionOutput(output, signal);
        outputs.push(item);
        done.add(output.nodeId);
        params.onEvent?.({ type: "output", output: item });
      }
      for (const node of graph.nodes) finish(node.id);
      emitLog(
        `Comfy job ${job.id} completed (${outputs.length} file${outputs.length === 1 ? "" : "s"})`
      );

      return {
        jobId: job.id,
        status,
        outputs,
        rawOutput: {
          job_id: job.id,
          status,
          outputs: job.outputs.map((o) => ({
            node_id: o.nodeId,
            name: o.name,
            type: o.type,
            content_type: o.contentType,
            asset_id: o.id
          }))
        },
        logs,
        nodeUpdates
      };
    } finally {
      closeLive();
    }
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  private resolveTarget(
    explicit: ComfyGraphTarget | undefined,
    secrets: Record<string, string | null | undefined> | undefined
  ): ComfyGraphTarget {
    if (explicit) {
      if (explicit.kind === "server") {
        return { kind: "server", url: normalizeComfyServerUrl(explicit.url) };
      }
      return explicit;
    }

    const read = (key: string, fallback: string): string => {
      const val = secrets?.[key];
      return (typeof val === "string" ? val.trim() : "") || fallback;
    };

    const selected = read("COMFY_TARGET", this.defaultTarget);
    const serverUrl = read("COMFY_SERVER_URL", this.defaultServerUrl);
    const apiKey = read("COMFY_API_KEY", this.defaultApiKey);

    switch (selected) {
      case "cloud":
        if (!apiKey) {
          throw new Error(
            "The Comfy target is Comfy Cloud, but COMFY_API_KEY is not set. Add the key in Settings, or select another target."
          );
        }
        return { kind: "cloud", apiKey };
      case "server":
        if (!serverUrl) {
          throw new Error(
            "The Comfy target is a ComfyUI server, but COMFY_SERVER_URL is not set. Set the URL, or select another target."
          );
        }
        return { kind: "server", url: normalizeComfyServerUrl(serverUrl) };
      case "worker": {
        const url = read("COMFY_WORKER_URL", this.defaultWorkerUrl);
        if (!url) {
          throw new Error(
            "The Comfy target is a worker, but COMFY_WORKER_URL is not set. Select a running worker, or select another target."
          );
        }
        const token = read("COMFY_WORKER_TOKEN", this.defaultWorkerToken);
        return { kind: "worker", url, token: token || undefined };
      }
      case "":
        break;
      default:
        throw new Error(
          `COMFY_TARGET is "${selected}". Use cloud, server or worker.`
        );
    }

    if (serverUrl) {
      return { kind: "server", url: normalizeComfyServerUrl(serverUrl) };
    }
    if (apiKey) return { kind: "cloud", apiKey };
    throw new Error(
      "A Comfy workflow needs a place to run. Set COMFY_SERVER_URL for your own ComfyUI server, or add COMFY_API_KEY for Comfy Cloud, in Settings."
    );
  }

  private async runViaV2Transport(
    transport: ComfyTransport,
    source: ComfyPrompt,
    options: {
      scalarInputs?: Record<string, unknown>;
      mediaInputs?: ComfyMediaInput[];
      apiKey?: string;
      previews?: boolean;
      timeoutSeconds: number;
      timeoutMessage: string;
      signal?: AbortSignal;
      onEvent?: (event: ComfyProviderEvent) => void;
    }
  ): Promise<ComfyExecutionResult> {
    const logs: ComfyLogEntry[] = [];
    const outputs: ComfyExecutionOutput[] = [];
    const emitLog = (
      content: string,
      severity: "info" | "warning" | "error" = "info"
    ): void => {
      logs.push({ content, severity });
      options.onEvent?.({ type: "log", content, severity });
    };

    const timeoutSignal = AbortSignal.timeout(options.timeoutSeconds * 1000);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    const graph = JSON.parse(JSON.stringify(source)) as ComfyPrompt;
    applyScalarAndMediaToTransport(
      graph,
      options.scalarInputs,
      options.mediaInputs,
      transport
    );

    emitLog(`Submitting ComfyUI workflow (${Object.keys(graph).length} nodes)`);

    let job: ComfyJob;
    try {
      job = await transport.submit(graph, { signal, apiKey: options.apiKey });
    } catch (err) {
      if (timeoutSignal.aborted && !options.signal?.aborted) {
        throw new Error(options.timeoutMessage);
      }
      throw describeComfyError(err);
    }

    emitLog(`Comfy job ${job.id} submitted`);

    const onAbort = (): void => {
      void job.cancel().catch(() => {
        // Best-effort cancellation.
      });
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });

    let terminalStatus: string | null = null;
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
            options.onEvent?.({
              type: "progress",
              nodeId: event.currentNode ?? undefined,
              progress,
              total
            });
            break;
          }
          case "log":
            emitLog(
              event.message,
              event.level === "error"
                ? "error"
                : event.level === "warning"
                  ? "warning"
                  : "info"
            );
            break;
          case "statusChange":
            emitLog(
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
              emitLog(
                `Preview from #${event.nodeId} (${event.data.length} bytes, ${event.contentType})`
              );
            }
            break;
          case "outputReady": {
            emitted.add(event.output.id);
            emitLog(
              `Output from #${event.output.nodeId} (${event.output.name}, ${event.output.contentType})`
            );
            const item = await toExecutionOutput(event.output, signal);
            outputs.push(item);
            options.onEvent?.({ type: "output", output: item });
            break;
          }
        }
      }
      await job.refresh(signal);
    } catch (err) {
      if (timeoutSignal.aborted && !options.signal?.aborted) {
        throw new Error(options.timeoutMessage);
      }
      if (signal.aborted) {
        throw abortError(`Comfy job ${job.id} was canceled`);
      }
      throw describeComfyError(err);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }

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
      emitLog(error.message, "error");
      throw error;
    }

    for (const output of job.outputs) {
      if (emitted.has(output.id)) continue;
      const item = await toExecutionOutput(output, signal);
      outputs.push(item);
      options.onEvent?.({ type: "output", output: item });
    }

    emitLog(
      `Comfy job ${job.id} completed (${outputs.length} file${outputs.length === 1 ? "" : "s"})`
    );

    return {
      jobId: job.id,
      status,
      outputs,
      rawOutput: {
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
      },
      logs
    };
  }
}
