// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";

// App — nodetool.workflows.app_node.App
export type AppInputs = {
  /** App */
  app_id?: string;
  /** App Snapshot */
  app_json?: Record<string, unknown>;
};

export interface AppOutputs {
  [name: string]: any;
}

/**
 * Run a mini app inside a workflow. Select an app to expose its inputs and outputs; streamed results pass through as they arrive.
 * app, mini app, sub-workflow, reuse
 */
export function app(inputs: AppInputs): Promise<AppOutputs> {
  return callNode<AppOutputs>("nodetool.workflows.app_node.App", inputs);
}

app.stream = function (inputs: AppInputs): AsyncIterable<Partial<AppOutputs>> {
  return streamNode<Partial<AppOutputs>>("nodetool.workflows.app_node.App", inputs);
};
