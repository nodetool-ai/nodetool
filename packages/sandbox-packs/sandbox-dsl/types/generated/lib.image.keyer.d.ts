// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type ChromaKeyInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Key color */
    key_color?: Connectable<unknown>;
    /** Tolerance */
    tolerance?: Connectable<number>;
    /** Softness */
    softness?: Connectable<number>;
    /** Spill suppression */
    spill?: Connectable<number>;
};
export interface ChromaKeyOutputs {
    output: ImageRef;
}
/**
 * Knock out pixels close to a key colour, with optional spill suppression.
 * image, chroma key, green screen, keying
 */
export declare function chromaKey(inputs: ChromaKeyInputs, options?: NodeOptions): NodeWithOutputs<ChromaKeyOutputs, "output">;
export type LumaKeyInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Low */
    low?: Connectable<number>;
    /** High */
    high?: Connectable<number>;
    /** Softness */
    softness?: Connectable<number>;
};
export interface LumaKeyOutputs {
    output: ImageRef;
}
/**
 * Keep pixels whose luminance falls inside [low, high] with smoothstep edges.
 * image, luma key, keying, brightness
 */
export declare function lumaKey(inputs: LumaKeyInputs, options?: NodeOptions): NodeWithOutputs<LumaKeyOutputs, "output">;
