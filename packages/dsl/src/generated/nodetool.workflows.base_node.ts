// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// Preview — nodetool.workflows.base_node.Preview
export type PreviewInputs = {
  value?: Connectable<unknown>;
  name?: Connectable<string>;
};

export interface PreviewOutputs {
}

/** Preview values inside the workflow graph */
export function preview(inputs: PreviewInputs, options?: NodeOptions): NodeWithOutputs<PreviewOutputs> {
  return createNode("nodetool.workflows.base_node.Preview", inputs, { id: options?.id, outputNames: [], outputTypes: {} });
}
