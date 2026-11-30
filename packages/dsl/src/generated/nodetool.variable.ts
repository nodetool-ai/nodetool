// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// Set Variable — nodetool.variable.SetVariable
export type SetVariableInputs = {
  /** Name of the variable channel to publish the value on. */
  name?: Connectable<string>;
  /** Value to publish. Passed through unchanged to the output. */
  value?: Connectable<unknown>;
};

export interface SetVariableOutputs {
  output: any;
}

/**
 * Publishes a value to a named channel on the workflow's shared context.
 * variable, set, store, state, context, channel
 *
 * A Get Variable node, or a Prompt referencing {{ name }}, reads the value by name without an explicit wire — it waits until the value is published. The input value is also passed through to the output so this node can sit inline in a flow. Send multiple values (e.g. from a loop) to stream them to readers.
 */
export function setVariable(inputs: SetVariableInputs, options?: NodeOptions): NodeWithOutputs<SetVariableOutputs, "output"> {
  return createNode("nodetool.variable.SetVariable", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output" });
}

// Get Variable — nodetool.variable.GetVariable
export type GetVariableInputs = {
  /** Name of the variable channel to read. */
  name?: Connectable<string>;
  /** Optional input. Connect a node to gate when this node starts reading; the value itself is ignored. */
  trigger?: Connectable<unknown>;
};

export interface GetVariableOutputs {
  output: any;
}

/**
 * Reads a variable channel by name and streams its values.
 * variable, get, read, state, context, channel
 *
 * Waits for the first value published by a Set Variable node anywhere in the workflow, then emits every value it receives (a streaming output, so a setter that publishes repeatedly fans those out here). Ends when all Set Variable nodes for the name have finished; a name no one sets emits nothing.
 */
export function getVariable(inputs: GetVariableInputs, options?: NodeOptions): NodeWithOutputs<GetVariableOutputs, "output"> {
  return createNode("nodetool.variable.GetVariable", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, outputCorrelation: {"output":{"kind":"iteration","source":"__execution__","group":"channel"}} });
}
