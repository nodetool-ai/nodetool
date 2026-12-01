// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";
export type CreateImageInputs = {
    /** What the image should show. */
    prompt?: Connectable<string>;
    /** The image model. */
    model?: Connectable<ModelRef<"image_model">>;
    /** The image size in pixels, or auto. */
    size?: Connectable<"auto" | "1024x1024" | "1536x1024" | "1024x1536">;
    /** Rendering quality. Higher quality takes longer and uses more of your plan. */
    quality?: Connectable<"auto" | "low" | "medium" | "high">;
};
export interface CreateImageOutputs {
    output: ImageRef;
}
/**
 * Generate an image with GPT Image on your ChatGPT sign-in instead of an API key.
 * codex, chatgpt, openai, image, generation, gpt-image, text-to-image
 */
export declare function createImage(inputs: CreateImageInputs, options?: NodeOptions): NodeWithOutputs<CreateImageOutputs, "output">;
