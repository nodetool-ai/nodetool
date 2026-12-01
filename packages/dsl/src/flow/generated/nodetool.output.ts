// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";

// Output — nodetool.output.Output
export type OutputInputs = {
  /** The parameter name for the workflow. */
  name?: string;
  /** The value of the output. */
  value?: unknown;
  /** The description of the output for the workflow. */
  description?: string;
};

export interface OutputOutputs {
  output: any;
}

/**
 * Generic output node for any type.
 * output, result, sink, return
 */
export function output(inputs: OutputInputs): Promise<OutputOutputs> {
  return callNode<OutputOutputs>("nodetool.output.Output", inputs);
}

output.stream = function (inputs: OutputInputs): AsyncIterable<Partial<OutputOutputs>> {
  return streamNode<Partial<OutputOutputs>>("nodetool.output.Output", inputs);
};
