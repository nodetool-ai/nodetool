// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// Run ComfyUI Workflow — lib.comfy.RunWorkflow
export type RunWorkflowInputs = {
  /** ComfyUI server address, e.g. 127.0.0.1:8188 or http://host:8188. */
  endpoint: Connectable<string>;
  /** Which API to speak. `native` speaks ComfyUI's own /prompt and WebSocket protocol; `v2` speaks Comfy API v2 for a server behind comfy-api-proxy (port 8189) or a ComfyUI that serves /api/v2. */
  api?: Connectable<"native" | "v2">;
  /** ComfyUI workflow in API (prompt) format, as a JSON string: a map of node id to { class_type, inputs }. */
  workflow: Connectable<string>;
  /** Maximum seconds to wait for the workflow to finish. */
  timeout?: Connectable<number>;
  [name: string]: unknown;
};

export interface RunWorkflowOutputs {
  output: Record<string, any>;
  [name: string]: any;
}

/**
 * Run a ComfyUI workflow on a ComfyUI server.
 * comfy, comfyui, workflow, image, diffusion
 *
 * Use cases:
 * - Generate images with an existing ComfyUI workflow
 * - Call a local or remote ComfyUI server (RunPod, etc.)
 * - Embed ComfyUI generation inside a NodeTool workflow
 */
export function runWorkflow(inputs: RunWorkflowInputs, options?: NodeOptions): NodeWithOutputs<RunWorkflowOutputs, "output"> {
  return createNode("lib.comfy.RunWorkflow", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"dict[str, any]"}, defaultOutput: "output", supportsDynamicOutputs: true, streaming: true });
}

// Run ComfyUI Workflow (Worker) — lib.comfy.RunWorkflowOnWorker
export type RunWorkflowOnWorkerInputs = {
  /** WebSocket URL of the NodeTool worker fronting ComfyUI, e.g. ws://host:7777/ws. */
  worker_url: Connectable<string>;
  /** Bearer token for the worker, if it requires authentication. */
  worker_token?: Connectable<string>;
  /** ComfyUI workflow in API (prompt) format, as a JSON string: a map of node id to { class_type, inputs }. */
  workflow: Connectable<string>;
  /** Maximum seconds to wait for the workflow to finish. */
  timeout?: Connectable<number>;
  /** Stream ComfyUI preview images while the workflow runs. */
  previews?: Connectable<boolean>;
  [name: string]: unknown;
};

export interface RunWorkflowOnWorkerOutputs {
  output: Record<string, any>;
  [name: string]: any;
}

/**
 * Run a ComfyUI workflow on a NodeTool worker (nodetool-worker-comfy) over the worker bridge.
 * comfy, comfyui, workflow, worker, runpod, diffusion
 *
 * Use cases:
 * - Run ComfyUI on a remote GPU worker without exposing ComfyUI directly
 * - Drive a RunPod ComfyUI worker from inside a NodeTool workflow
 */
export function runWorkflowOnWorker(inputs: RunWorkflowOnWorkerInputs, options?: NodeOptions): NodeWithOutputs<RunWorkflowOnWorkerOutputs, "output"> {
  return createNode("lib.comfy.RunWorkflowOnWorker", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"dict[str, any]"}, defaultOutput: "output", supportsDynamicOutputs: true, streaming: true });
}

// Run ComfyUI Workflow (Comfy Cloud) — lib.comfy.RunWorkflowOnCloud
export type RunWorkflowOnCloudInputs = {
  /** ComfyUI workflow in API (prompt) format, as a JSON string: a map of node id to { class_type, inputs }. */
  workflow: Connectable<string>;
  /** Maximum seconds to wait for the job to finish. */
  timeout?: Connectable<number>;
  /** Log ComfyUI preview frames while the job runs. */
  previews?: Connectable<boolean>;
  [name: string]: unknown;
};

export interface RunWorkflowOnCloudOutputs {
  output: Record<string, any>;
  [name: string]: any;
}

/**
 * Run a ComfyUI workflow on Comfy Cloud via the Comfy API v2.
 * comfy, comfyui, cloud, workflow, image, diffusion
 *
 * Use cases:
 * - Run a ComfyUI workflow without hosting a GPU
 * - Generate images or video from an exported API-format workflow
 * - Embed Comfy Cloud generation inside a NodeTool workflow
 */
export function runWorkflowOnCloud(inputs: RunWorkflowOnCloudInputs, options?: NodeOptions): NodeWithOutputs<RunWorkflowOnCloudOutputs, "output"> {
  return createNode("lib.comfy.RunWorkflowOnCloud", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"dict[str, any]"}, defaultOutput: "output", supportsDynamicOutputs: true, streaming: true });
}

// Run Comfy Workflow — lib.comfy.RunComfyGraphOnCloud
export type RunComfyGraphOnCloudInputs = {
  /** The Comfy workflow's `comfy.*` nodes. */
  nodes?: Connectable<Record<string, unknown>[]>;
  /** The Comfy workflow's edges. */
  edges?: Connectable<Record<string, unknown>[]>;
  /** The `<comfyNodeId>:<handle>` slots that workflow Output nodes read. */
  output_slots?: Connectable<string[]>;
  /** Maximum seconds to wait for the job to finish. */
  timeout?: Connectable<number>;
  [name: string]: unknown;
};

export interface RunComfyGraphOnCloudOutputs {
  output: Record<string, any>;
  [name: string]: any;
}

/**
 * Runs a whole Comfy workflow as one job on the target in COMFY_TARGET: Comfy Cloud, a ComfyUI server or a ComfyUI worker.
 * comfy, comfyui, cloud, workflow
 */
export function runComfyGraphOnCloud(inputs: RunComfyGraphOnCloudInputs, options?: NodeOptions): NodeWithOutputs<RunComfyGraphOnCloudOutputs, "output"> {
  return createNode("lib.comfy.RunComfyGraphOnCloud", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"dict[str, any]"}, defaultOutput: "output", supportsDynamicOutputs: true, streaming: true });
}
