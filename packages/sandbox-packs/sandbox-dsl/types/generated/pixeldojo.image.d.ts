// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type GenerateInputs = {
    /** Prompt */
    prompt?: Connectable<string>;
    /** Optional reference */
    image?: Connectable<ImageRef>;
    aspect_ratio?: Connectable<string>;
};
export interface GenerateOutputs {
    output: ImageRef;
}
/** Generate an image or upload a reference to edit it. Uses credits. */
export declare function generate(inputs: GenerateInputs, options?: NodeOptions): NodeWithOutputs<GenerateOutputs, "output">;
