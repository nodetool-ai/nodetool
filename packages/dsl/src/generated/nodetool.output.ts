// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// Output — nodetool.output.Output
export type OutputInputs = {
  /** The parameter name for the workflow. */
  name?: Connectable<string>;
  /** The value of the output. */
  value?: Connectable<unknown>;
  /** The description of the output for the workflow. */
  description?: Connectable<string>;
};

export interface OutputOutputs {
  output: any;
}

/**
 * Generic output node for any type.
 * output, result, sink, return
 */
export function output(inputs: OutputInputs, options?: NodeOptions): NodeWithOutputs<OutputOutputs, "output"> {
  return createNode("nodetool.output.Output", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, inputMode: "buffered", outputCorrelation: {"output":{"kind":"forward","source":"value"}} });
}
