// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
export type SubgraphInputs = {
    graph?: Connectable<Record<string, unknown>>;
    [name: string]: unknown;
};
export interface SubgraphOutputs {
    [name: string]: any;
}
/** Execute an inline sub-graph as an isolated workflow. Inputs/outputs are derived from inner Input/Output nodes. */
export declare function subgraph(inputs: SubgraphInputs, options?: NodeOptions): NodeWithOutputs<SubgraphOutputs>;
