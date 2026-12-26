/**
 * Runner for Comfy workflows (`run_mode: "comfy"`).
 *
 * A Comfy workflow is a NodeTool graph of `comfy.<ClassName>` nodes. The
 * kernel never executes those nodes one by one: `collapseComfyGraph` in
 * `@nodetool-ai/protocol` swaps the whole graph for one
 * {@link ComfyCloudGraphNode}, which delegates compilation and execution to
 * `context.getProvider("comfy").runComfyGraph(...)` and relays per-node
 * updates, progress, logs, and saved assets back to the editor.
 */

import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  COMFY_CLOUD_GRAPH_NODE_TYPE,
  comfyClassType,
  isComfyNodeType,
  type ComfyGraph,
  type ComfyGraphEdge,
  type ComfyGraphNode,
  type ComfyObjectInfo
} from "@nodetool-ai/protocol";
import {
  collectComfyDynamicInputs,
  executionOutputToFrame,
  extFromUri,
  requireComfyProvider,
  streamComfyProviderCall,
  type ComfyExecutionOutput
} from "./comfy-sdk.js";
import {
  buildComfyServerUrl,
  normalizeComfyServerUrl,
  resolveComfyTarget,
  sanitizeComfyUrl,
  type ComfyTarget
} from "./comfy-target.js";

export {
  describeComfyTarget,
  normalizeComfyServerUrl,
  resolveComfyTarget,
  type ComfyTarget
} from "./comfy-target.js";

/** Comfy Cloud origin. The v2 job API and the v1 node catalog share it. */
export const COMFY_CLOUD_ORIGIN = "https://cloud.comfy.org";

const OBJECT_INFO_TTL_MS = 30 * 60 * 1000;
const SERVER_OBJECT_INFO_TTL_MS = 30 * 1000;
const MAX_OBJECT_INFO_CACHE_ENTRIES = 32;

interface ObjectInfoCacheEntry {
  at: number;
  ttlMs: number;
  info: Promise<ComfyObjectInfo>;
  settled: boolean;
  waiters: number;
  controller: AbortController;
}

const objectInfoCache = new Map<string, ObjectInfoCacheEntry>();
const cacheKeySalt = new Uint8Array(16);
globalThis.crypto.getRandomValues(cacheKeySalt);

async function hashCacheKey(parts: readonly string[]): Promise<string> {
  const payload = new TextEncoder().encode(JSON.stringify(parts));
  const salted = new Uint8Array(cacheKeySalt.length + payload.length);
  salted.set(cacheKeySalt, 0);
  salted.set(payload, cacheKeySalt.length);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", salted);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

async function cancelResponseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Ignore body cancellation failures so the original HTTP error is preserved.
  }
}

function pruneObjectInfoCache(now: number): void {
  for (const [entryKey, entry] of objectInfoCache) {
    if (entry.settled && now - entry.at >= entry.ttlMs) {
      objectInfoCache.delete(entryKey);
    }
  }
  while (objectInfoCache.size > MAX_OBJECT_INFO_CACHE_ENTRIES) {
    let evictKey: string | undefined;
    for (const [entryKey, entry] of objectInfoCache) {
      if (entry.settled) {
        evictKey = entryKey;
        break;
      }
    }
    if (evictKey === undefined) {
      evictKey = objectInfoCache.keys().next().value;
    }
    if (evictKey === undefined) break;
    objectInfoCache.delete(evictKey);
  }
}

/**
 * Comfy Cloud's node catalog (`GET /api/object_info`), cached per API key for
 * half an hour. The catalog is about 10 MB and changes when Comfy deploys.
 */
export function fetchComfyObjectInfo(
  apiKey: string,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}
): Promise<ComfyObjectInfo> {
  const doFetch = options.fetchImpl ?? fetch;
  return cachedObjectInfo(
    ["cloud", apiKey],
    OBJECT_INFO_TTL_MS,
    async (signal) => {
      const res = await doFetch(`${COMFY_CLOUD_ORIGIN}/api/object_info`, {
        headers: { "X-API-Key": apiKey, Accept: "application/json" },
        signal
      });
      if (!res.ok) {
        await cancelResponseBody(res);
        throw new Error(
          `Comfy Cloud node catalog request failed: HTTP ${res.status}`
        );
      }
      return (await res.json()) as ComfyObjectInfo;
    },
    options.signal
  );
}

async function cachedObjectInfo(
  keyParts: readonly string[],
  ttlMs: number,
  load: (signal: AbortSignal) => Promise<ComfyObjectInfo>,
  callerSignal?: AbortSignal
): Promise<ComfyObjectInfo> {
  if (callerSignal?.aborted) {
    throw createAbortError(callerSignal);
  }
  const key = await hashCacheKey(keyParts);
  if (callerSignal?.aborted) {
    throw createAbortError(callerSignal);
  }
  const now = Date.now();
  pruneObjectInfoCache(now);

  let entry = objectInfoCache.get(key);
  if (entry && (!entry.settled || now - entry.at < entry.ttlMs)) {
    objectInfoCache.delete(key);
    objectInfoCache.set(key, entry);
  } else {
    if (entry) {
      objectInfoCache.delete(key);
    }
    const controller = new AbortController();
    const created: ObjectInfoCacheEntry = {
      at: now,
      ttlMs,
      info: Promise.resolve({} as ComfyObjectInfo),
      settled: false,
      waiters: 0,
      controller
    };
    created.info = load(controller.signal).then(
      (result) => {
        created.settled = true;
        created.at = Date.now();
        return result;
      },
      (err) => {
        created.settled = true;
        if (objectInfoCache.get(key) === created) {
          objectInfoCache.delete(key);
        }
        throw err;
      }
    );
    created.info.catch(() => {
      // Rejection is forwarded to active callers and evicts the cache entry.
    });
    objectInfoCache.set(key, created);
    pruneObjectInfoCache(now);
    entry = created;
  }

  if (!callerSignal) {
    entry.waiters += 1;
    try {
      return await entry.info;
    } finally {
      entry.waiters -= 1;
    }
  }

  entry.waiters += 1;
  return await new Promise<ComfyObjectInfo>((resolve, reject) => {
    let done = false;
    const cleanup = (): void => {
      callerSignal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      if (done) return;
      done = true;
      cleanup();
      entry.waiters -= 1;
      if (!entry.settled && entry.waiters === 0) {
        if (objectInfoCache.get(key) === entry) {
          objectInfoCache.delete(key);
        }
        entry.controller.abort(createAbortError(callerSignal));
      }
      reject(createAbortError(callerSignal));
    };
    if (callerSignal.aborted) {
      onAbort();
      return;
    }
    callerSignal.addEventListener("abort", onAbort, { once: true });
    entry.info.then(
      (value) => {
        if (done) return;
        done = true;
        cleanup();
        entry.waiters -= 1;
        resolve(value);
      },
      (err) => {
        if (done) return;
        done = true;
        cleanup();
        entry.waiters -= 1;
        reject(err);
      }
    );
  });
}

/**
 * A self-hosted ComfyUI's node catalog. It is cached briefly, because a restart
 * of the server can add custom nodes and models.
 */
export function fetchComfyServerObjectInfo(
  serverUrl: string,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}
): Promise<ComfyObjectInfo> {
  const url = normalizeComfyServerUrl(serverUrl);
  const safeUrl = sanitizeComfyUrl(url);
  const doFetch = options.fetchImpl ?? fetch;
  return cachedObjectInfo(
    ["server", url],
    SERVER_OBJECT_INFO_TTL_MS,
    async (signal) => {
      let res: Response;
      try {
        res = await doFetch(buildComfyServerUrl(url, "/object_info"), {
          headers: { Accept: "application/json" },
          signal
        });
      } catch (err) {
        throw new Error(
          `Could not reach the ComfyUI server at ${safeUrl}. Start it or correct COMFY_SERVER_URL in Settings. (${err instanceof Error ? err.message : String(err)})`
        );
      }
      if (!res.ok) {
        await cancelResponseBody(res);
        const hint =
          res.status === 404
            ? " ComfyUI may still be starting, or this URL may not be a ComfyUI server."
            : "";
        throw new Error(
          `The ComfyUI server at ${safeUrl} returned HTTP ${res.status} for its node catalog.${hint}`
        );
      }
      return (await res.json()) as ComfyObjectInfo;
    },
    options.signal
  );
}

const WORKER_TRANSPORT_SPECIFIER = "./comfy-worker-transport.js";

/** A ComfyUI worker's node catalog, cached briefly like a server's (Node-only). */
export function fetchComfyWorkerCatalog(
  url: string,
  token?: string,
  options: { signal?: AbortSignal } = {}
): Promise<ComfyObjectInfo> {
  return cachedObjectInfo(
    ["worker", url, token ? `token:${token}` : "anonymous"],
    SERVER_OBJECT_INFO_TTL_MS,
    async () => {
      const mod = (await import(
        /* @vite-ignore */ WORKER_TRANSPORT_SPECIFIER
      )) as {
        fetchComfyWorkerObjectInfo: (
          workerUrl: string,
          workerToken?: string
        ) => Promise<Record<string, unknown>>;
      };
      return (await mod.fetchComfyWorkerObjectInfo(
        url,
        token
      )) as ComfyObjectInfo;
    },
    options.signal
  );
}

/** The node catalog of the selected target. */
export function fetchComfyTargetCatalog(
  target: ComfyTarget,
  options: { signal?: AbortSignal } = {}
): Promise<ComfyObjectInfo> {
  switch (target.kind) {
    case "cloud":
      return fetchComfyObjectInfo(target.apiKey, options);
    case "server":
      return fetchComfyServerObjectInfo(target.url, options);
    case "worker":
      return fetchComfyWorkerCatalog(target.url, target.token, options);
  }
}

/** Test hook: forget cached catalogs. */
export function clearComfyObjectInfoCache(): void {
  objectInfoCache.clear();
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

export class ComfyCloudGraphNode extends BaseNode {
  static readonly nodeType = COMFY_CLOUD_GRAPH_NODE_TYPE;
  static readonly title = "Run Comfy Workflow";
  static readonly description =
    "Runs a whole Comfy workflow as one job on the target in COMFY_TARGET: Comfy Cloud, a ComfyUI server or a ComfyUI worker.\n    comfy, comfyui, cloud, workflow";
  static readonly hidden = true;
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];
  static readonly supportsDynamicInputs = true;
  static readonly supportsDynamicOutputs = true;
  static readonly autoSaveAsset = true;
  static readonly metadataOutputTypes = {
    output: "dict[str, any]"
  };

  @prop({
    type: "list[dict[str, any]]",
    default: [],
    title: "Nodes",
    description: "The Comfy workflow's `comfy.*` nodes."
  })
  declare nodes: ComfyGraphNode[];

  @prop({
    type: "list[dict[str, any]]",
    default: [],
    title: "Edges",
    description: "The Comfy workflow's edges."
  })
  declare edges: ComfyGraphEdge[];

  @prop({
    type: "list[str]",
    default: [],
    title: "Output Slots",
    description: "The `<comfyNodeId>:<handle>` slots that workflow Output nodes read."
  })
  declare output_slots: string[];

  @prop({
    type: "int",
    default: 1800,
    title: "Timeout",
    description: "Maximum seconds to wait for the job to finish.",
    min: 1
  })
  declare timeout: number;

  /**
   * Save one output file as an asset of the Comfy node that produced it, so it
   * appears in the assets panel and in that node's history. A failed save keeps
   * the bytes on the frame: the job has already been paid for.
   */
  private async saveOutput(
    output: ComfyExecutionOutput,
    frame: Record<string, unknown>,
    context: ProcessingContext | undefined,
    warn: (content: string) => void
  ): Promise<Record<string, unknown>> {
    const [slot, value] = Object.entries(frame)[0] ?? [];
    const ref = value as
      | { type?: string; data?: string; mimeType?: string }
      | undefined;
    if (!slot || !ref?.data || !context?.hasModelInterface?.("createAsset")) {
      return frame;
    }
    try {
      const content = output.bytes
        ? Buffer.from(output.bytes)
        : Buffer.from(ref.data, "base64");
      const created = (await context.createAsset({
        name: output.name,
        contentType: output.mimeType,
        content,
        nodeId: output.nodeId,
        metadata: { output_name: "output" }
      })) as { id?: unknown };
      if (typeof created?.id !== "string") return frame;
      const ext = extFromUri(output.name);
      return {
        [slot]: {
          type: ref.type,
          uri: `asset://${created.id}${ext ? `.${ext}` : ""}`,
          asset_id: created.id,
          mimeType: ref.mimeType
        }
      };
    } catch (err) {
      warn(
        `Could not save ${output.name} as an asset: ${err instanceof Error ? err.message : String(err)}`
      );
      return frame;
    }
  }

  async process(context?: ProcessingContext): Promise<Record<string, unknown>> {
    const merged: Record<string, unknown> = {};
    for await (const frame of this.genProcess(context)) {
      Object.assign(merged, frame);
    }
    return merged;
  }

  async *genProcess(
    context?: ProcessingContext
  ): AsyncGenerator<Record<string, unknown>> {
    const target = await resolveComfyTarget(async (key) =>
      key === "COMFY_API_KEY"
        ? this._secrets.COMFY_API_KEY?.trim() || context?.getSecret?.(key)
        : context?.getSecret?.(key)
    );

    const graph: ComfyGraph = {
      nodes: (Array.isArray(this.nodes) ? this.nodes : []).filter((n) =>
        isComfyNodeType(n?.type)
      ),
      edges: Array.isArray(this.edges) ? this.edges : []
    };
    if (graph.nodes.length === 0) {
      throw new Error("The Comfy workflow has no ComfyUI nodes to run.");
    }

    const provider = await requireComfyProvider(context);
    const nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
    const { scalarInputs, mediaInputs } = await collectComfyDynamicInputs(
      this.dynamicProps,
      context,
      {
        strictMedia: true,
        validNodeIds: new Set(nodesById.keys())
      }
    );

    const runnerId = this.__node_id;
    const runnerName = this.__node_name || ComfyCloudGraphNode.title;
    const log = (
      content: string,
      severity: "info" | "warning" | "error" = "info"
    ): void => {
      context?.postMessage({
        type: "log_update",
        node_id: runnerId,
        node_name: runnerName,
        content,
        severity
      });
    };

    const lastStatus = new Map<string, string>();
    const nameOf = (node: ComfyGraphNode): string => {
      const title = node.ui_properties?.title;
      return typeof title === "string" && title
        ? title
        : comfyClassType(node.type);
    };
    const nodeUpdate = (
      nodeId: string,
      status: string,
      extra: Record<string, unknown> = {}
    ): void => {
      const node = nodesById.get(nodeId);
      if (!node) return;
      if (lastStatus.get(nodeId) === status && Object.keys(extra).length === 0) {
        return;
      }
      lastStatus.set(nodeId, status);
      context?.postMessage({
        type: "node_update",
        node_id: nodeId,
        node_name: nameOf(node),
        node_type: node.type,
        status,
        ...extra
      });
    };

    const outputSlots = Array.isArray(this.output_slots)
      ? this.output_slots
      : [];
    const timeoutSeconds = Math.max(1, this.timeout);

    yield* streamComfyProviderCall({
      signal: context?.signal,
      invoke: (signal, onEvent) =>
        provider.runComfyGraph({
          nodes: graph.nodes,
          edges: graph.edges,
          outputSlots,
          scalarInputs,
          mediaInputs,
          target,
          timeoutSeconds,
          signal,
          onEvent
        }),
      onLog: log,
      onProgress: (targetNodeId, progress, total) => {
        context?.postMessage({
          type: "node_progress",
          node_id: targetNodeId ?? runnerId,
          progress,
          total
        });
      },
      onNodeStatus: (update) => {
        const extra: Record<string, unknown> = {};
        if (update.error !== undefined) {
          extra.error = update.error;
        }
        if (update.previewBytes) {
          const uri = `data:${update.previewContentType ?? "image/jpeg"};base64,${Buffer.from(update.previewBytes).toString("base64")}`;
          extra.result = { output: { type: "image", uri } };
        }
        nodeUpdate(update.nodeId, update.status, extra);
      },
      formatOutput: async (output) => {
        const rawFrame = executionOutputToFrame(output);
        const frame = await this.saveOutput(
          output,
          rawFrame,
          context,
          (content) => log(content, "warning")
        );
        const value = Object.values(frame)[0] as
          | { type?: string; data?: string; mimeType?: string }
          | string
          | undefined;
        const shown =
          value && typeof value === "object" && value.data
            ? {
                type: value.type,
                uri: `data:${value.mimeType ?? "application/octet-stream"};base64,${value.data}`
              }
            : value;
        nodeUpdate(output.nodeId, "completed", { result: { output: shown } });
        return { ...frame, [`${output.nodeId}:output`]: Object.values(frame)[0] };
      }
    });
  }
}
