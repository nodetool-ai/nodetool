// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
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
export declare function output(inputs: OutputInputs, options?: NodeOptions): NodeWithOutputs<OutputOutputs, "output">;
