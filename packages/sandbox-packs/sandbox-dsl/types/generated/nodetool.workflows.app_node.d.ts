// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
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
export declare function app(inputs: AppInputs, options?: NodeOptions): NodeWithOutputs<AppOutputs>;
