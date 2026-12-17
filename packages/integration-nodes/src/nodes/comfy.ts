import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import { comfyDynamicSlots } from "./comfy-schema.js";
import { tagAsServer } from "@nodetool-ai/nodes-utils";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { ComfyCloudWorkflowNode } from "./comfy-cloud.js";
import { ComfyCloudGraphNode } from "./comfy-graph-cloud.js";
import {
  collectComfyDynamicInputs,
  requireComfyProvider,
  streamComfyProviderCall,
  type ComfyPrompt
} from "./comfy-sdk.js";

export { workerHttpOrigin } from "./comfy-sdk.js";

/**
 * Parse a `workflow` prop into a ComfyUI API prompt object.
 */
function parseWorkflowProp(value: unknown): ComfyPrompt {
  let parsed: unknown = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return {};
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(
        `ComfyUI workflow is not valid JSON: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  return parsed as ComfyPrompt;
}

/**
 * Run a ComfyUI workflow on any ComfyUI server, with typed inputs/outputs
 * derived from the workflow.
 *
 * Delegates all execution (both native `/prompt` + WebSocket and Comfy API v2)
 * to `context.getProvider("comfy").runComfyWorkflow(...)` using plain JSON and
 * `Uint8Array` media buffers.
 */
export class ComfyWorkflowNode extends BaseNode {
  static readonly nodeType = "lib.comfy.RunWorkflow";
  static readonly title = "Run ComfyUI Workflow";
  static readonly description =
    "Run a ComfyUI workflow on a ComfyUI server.\n    comfy, comfyui, workflow, image, diffusion\n\n    Use cases:\n    - Generate images with an existing ComfyUI workflow\n    - Call a local or remote ComfyUI server (RunPod, etc.)\n    - Embed ComfyUI generation inside a NodeTool workflow";
  static readonly supportsDynamicInputs = true;
  static readonly supportsDynamicOutputs = true;
  static readonly resolveDynamicSlots = comfyDynamicSlots;
  static readonly metadataOutputTypes = {
    output: "dict[str, any]"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];

  @prop({
    type: "str",
    default: "127.0.0.1:8188",
    title: "Endpoint",
    description:
      "ComfyUI server address, e.g. 127.0.0.1:8188 or http://host:8188.",
    required: true
  })
  declare endpoint: string;

  @prop({
    type: "enum",
    default: "native",
    title: "API",
    description:
      "Which API to speak. `native` speaks ComfyUI's own /prompt and WebSocket protocol; `v2` speaks Comfy API v2 for a server behind comfy-api-proxy (port 8189) or a ComfyUI that serves /api/v2.",
    values: ["native", "v2"]
  })
  declare api: "native" | "v2";

  @prop({
    type: "str",
    default: "",
    title: "Workflow",
    description:
      "ComfyUI workflow in API (prompt) format, as a JSON string: a map of node id to { class_type, inputs }.",
    required: true
  })
  declare workflow: string | ComfyPrompt;

  @prop({
    type: "int",
    default: 600,
    title: "Timeout",
    description: "Maximum seconds to wait for the workflow to finish.",
    min: 1
  })
  declare timeout: number;

  /**
   * Buffered fallback for non-streaming consumers: drain the streaming output
   * and merge frames into a single record (slots with multiple files collapse
   * to an array).
   */
  async process(context?: ProcessingContext): Promise<Record<string, unknown>> {
    const merged: Record<string, unknown> = {};
    for await (const frame of this.genProcess(context)) {
      for (const [key, value] of Object.entries(frame)) {
        if (key in merged) {
          const prev = merged[key];
          merged[key] = Array.isArray(prev) ? [...prev, value] : [prev, value];
        } else {
          merged[key] = value;
        }
      }
    }
    return merged;
  }

  async *genProcess(
    context?: ProcessingContext
  ): AsyncGenerator<Record<string, unknown>> {
    const endpoint = this.endpoint.trim();
    if (!endpoint) {
      throw new Error("ComfyUI endpoint is required");
    }

    const source = parseWorkflowProp(this.workflow);
    if (Object.keys(source).length === 0) {
      throw new Error(
        "ComfyUI workflow is required (API prompt format: { nodeId: { class_type, inputs } })"
      );
    }

    const provider = await requireComfyProvider(context);
    const { scalarInputs, mediaInputs } = await collectComfyDynamicInputs(
      this.dynamicProps,
      context,
      {
        strictMedia: this.api === "v2",
        validNodeIds: new Set(Object.keys(source))
      }
    );

    const nodeId = this.__node_id;
    const nodeName = this.__node_name ?? "Run ComfyUI Workflow";
    const timeoutSeconds = Math.max(1, this.timeout);

    yield* streamComfyProviderCall({
      signal: context?.signal,
      invoke: (signal, onEvent) =>
        provider.runComfyWorkflow({
          endpoint,
          api: this.api,
          prompt: source,
          scalarInputs,
          mediaInputs,
          timeoutSeconds,
          signal,
          onEvent
        }),
      onLog: (content, severity) => {
        context?.postMessage({
          type: "log_update",
          node_id: nodeId,
          node_name: nodeName,
          content,
          severity
        });
      },
      onProgress: (_targetNodeId, progress, total) => {
        context?.postMessage({
          type: "node_progress",
          node_id: nodeId,
          progress,
          total
        });
      }
    });
  }
}

/**
 * Run a ComfyUI workflow on a NodeTool worker that fronts a co-located,
 * loopback-only ComfyUI server (the `nodetool-worker-comfy` image).
 *
 * Delegates all execution (both worker API v2 and WebSocket bridge
 * `comfy.execute`) to `context.getProvider("comfy").runComfyOnWorker(...)`
 * using plain JSON and `Uint8Array` media buffers.
 */
export class ComfyWorkerWorkflowNode extends BaseNode {
  static readonly nodeType = "lib.comfy.RunWorkflowOnWorker";
  static readonly title = "Run ComfyUI Workflow (Worker)";
  static readonly description =
    "Run a ComfyUI workflow on a NodeTool worker (nodetool-worker-comfy) over the worker bridge.\n    comfy, comfyui, workflow, worker, runpod, diffusion\n\n    Use cases:\n    - Run ComfyUI on a remote GPU worker without exposing ComfyUI directly\n    - Drive a RunPod ComfyUI worker from inside a NodeTool workflow";
  static readonly supportsDynamicInputs = true;
  static readonly supportsDynamicOutputs = true;
  static readonly metadataOutputTypes = {
    output: "dict[str, any]"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];

  @prop({
    type: "str",
    default: "ws://127.0.0.1:7777/ws",
    title: "Worker URL",
    description:
      "WebSocket URL of the NodeTool worker fronting ComfyUI, e.g. ws://host:7777/ws.",
    required: true
  })
  declare worker_url: string;

  @prop({
    type: "str",
    default: "",
    title: "Worker Token",
    description: "Bearer token for the worker, if it requires authentication."
  })
  declare worker_token: string;

  @prop({
    type: "str",
    default: "",
    title: "Workflow",
    description:
      "ComfyUI workflow in API (prompt) format, as a JSON string: a map of node id to { class_type, inputs }.",
    required: true
  })
  declare workflow: string | ComfyPrompt;

  @prop({
    type: "int",
    default: 600,
    title: "Timeout",
    description: "Maximum seconds to wait for the workflow to finish.",
    min: 1
  })
  declare timeout: number;

  @prop({
    type: "bool",
    default: false,
    title: "Previews",
    description: "Stream ComfyUI preview images while the workflow runs."
  })
  declare previews: boolean;

  /**
   * Buffered fallback for non-streaming consumers: drain the streaming output
   * and merge frames into a single record (slots with multiple files collapse
   * to an array).
   */
  async process(context?: ProcessingContext): Promise<Record<string, unknown>> {
    const merged: Record<string, unknown> = {};
    for await (const frame of this.genProcess(context)) {
      for (const [key, value] of Object.entries(frame)) {
        if (key in merged) {
          const prev = merged[key];
          merged[key] = Array.isArray(prev) ? [...prev, value] : [prev, value];
        } else {
          merged[key] = value;
        }
      }
    }
    return merged;
  }

  async *genProcess(
    context?: ProcessingContext
  ): AsyncGenerator<Record<string, unknown>> {
    const url = this.worker_url.trim();
    if (!url) {
      throw new Error("Worker URL is required");
    }

    const source = parseWorkflowProp(this.workflow);
    if (Object.keys(source).length === 0) {
      throw new Error(
        "ComfyUI workflow is required (API prompt format: { nodeId: { class_type, inputs } })"
      );
    }

    const provider = await requireComfyProvider(context);
    const { scalarInputs, mediaInputs } = await collectComfyDynamicInputs(
      this.dynamicProps,
      context,
      {
        strictMedia: false,
        validNodeIds: new Set(Object.keys(source))
      }
    );

    const nodeId = this.__node_id;
    const nodeName = this.__node_name ?? "Run ComfyUI Workflow (Worker)";
    const token = this.worker_token.trim() || undefined;
    const timeoutSeconds = Math.max(1, this.timeout);

    yield* streamComfyProviderCall({
      signal: context?.signal,
      invoke: (signal, onEvent) =>
        provider.runComfyOnWorker({
          workerUrl: url,
          workerToken: token,
          prompt: source,
          scalarInputs,
          mediaInputs,
          timeoutSeconds,
          previews: this.previews,
          signal,
          onEvent
        }),
      onLog: (content, severity) => {
        context?.postMessage({
          type: "log_update",
          node_id: nodeId,
          node_name: nodeName,
          content,
          severity
        });
      },
      onProgress: (_targetNodeId, progress, total) => {
        context?.postMessage({
          type: "node_progress",
          node_id: nodeId,
          progress,
          total
        });
      }
    });
  }
}

export const COMFY_NODES = tagAsServer([
  ComfyWorkflowNode,
  ComfyWorkerWorkflowNode,
  ComfyCloudWorkflowNode,
  ComfyCloudGraphNode
]);
