// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
export type WorkflowInputs = {
    workflow_id?: Connectable<string>;
    workflow_json?: Connectable<Record<string, unknown>>;
    [name: string]: unknown;
};
export interface WorkflowOutputs {
    [name: string]: any;
}
/** Execute a sub-workflow. Select a workflow to populate its inputs and outputs dynamically. */
export declare function workflow(inputs: WorkflowInputs, options?: NodeOptions): NodeWithOutputs<WorkflowOutputs>;
