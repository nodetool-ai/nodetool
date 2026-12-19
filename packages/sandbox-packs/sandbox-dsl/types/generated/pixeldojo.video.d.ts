// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef } from "../types.js";
export type GenerateInputs = {
    /** Prompt */
    prompt?: Connectable<string>;
    /** Optional first frame */
    image?: Connectable<ImageRef>;
    aspect_ratio?: Connectable<string>;
    /** Seconds */
    duration?: Connectable<number>;
};
export interface GenerateOutputs {
    output: VideoRef;
}
/** Generate video from text or upload a starting frame. Uses credits. */
export declare function generate(inputs: GenerateInputs, options?: NodeOptions): NodeWithOutputs<GenerateOutputs, "output">;
export type EditInputs = {
    /** Prompt */
    prompt?: Connectable<string>;
    /** Source clip */
    video: Connectable<VideoRef>;
    action?: Connectable<string>;
    /** Extension seconds */
    seconds?: Connectable<number>;
};
export interface EditOutputs {
    output: VideoRef;
}
/** Upload a clip to edit, extend or upscale it. Uses credits. */
export declare function edit(inputs: EditInputs, options?: NodeOptions): NodeWithOutputs<EditOutputs, "output">;
