// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// App — nodetool.workflows.app_node.App
export type AppInputs = {
  /** App */
  app_id?: Connectable<string>;
  /** App Snapshot */
  app_json?: Connectable<Record<string, unknown>>;
  [name: string]: unknown;
};

export interface AppOutputs {
  [name: string]: any;
}

/**
 * Run a mini app inside a workflow. Select an app to expose its inputs and outputs; streamed results pass through as they arrive.
 * app, mini app, sub-workflow, reuse
 */
export function app(inputs: AppInputs, options?: NodeOptions): NodeWithOutputs<AppOutputs> {
  return createNode("nodetool.workflows.app_node.App", inputs, { id: options?.id, outputNames: [], outputTypes: {}, supportsDynamicOutputs: true, streaming: true, inputMode: "buffered" });
}
