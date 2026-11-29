// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";

// Set Variable — nodetool.variable.SetVariable
export type SetVariableInputs = {
  /** Name of the variable channel to publish the value on. */
  name?: string;
  /** Value to publish. Passed through unchanged to the output. */
  value?: unknown;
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
export function setVariable(inputs: SetVariableInputs): Promise<SetVariableOutputs> {
  return callNode<SetVariableOutputs>("nodetool.variable.SetVariable", inputs);
}

// Get Variable — nodetool.variable.GetVariable
export type GetVariableInputs = {
  /** Name of the variable channel to read. */
  name?: string;
  /** Optional input. Connect a node to gate when this node starts reading; the value itself is ignored. */
  trigger?: unknown;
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
export function getVariable(inputs: GetVariableInputs): Promise<GetVariableOutputs> {
  return callNode<GetVariableOutputs>("nodetool.variable.GetVariable", inputs);
}

getVariable.stream = function (inputs: GetVariableInputs): AsyncIterable<Partial<GetVariableOutputs>> {
  return streamNode<Partial<GetVariableOutputs>>("nodetool.variable.GetVariable", inputs);
};
