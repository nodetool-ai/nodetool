// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
export type PreviewInputs = {
    value?: Connectable<unknown>;
    name?: Connectable<string>;
};
export interface PreviewOutputs {
}
/** Preview values inside the workflow graph */
export declare function preview(inputs: PreviewInputs, options?: NodeOptions): NodeWithOutputs<PreviewOutputs>;
