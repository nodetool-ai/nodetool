// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type MaskInputs = {
    /** The first image to composite. */
    image1?: Connectable<ImageRef>;
    /** The second image to composite. */
    image2?: Connectable<ImageRef>;
    /** The mask to composite with. */
    mask?: Connectable<ImageRef>;
};
export interface MaskOutputs {
    output: ImageRef;
}
/**
 * Combine two images using a mask for advanced compositing.
 * composite, mask, blend, layering
 *
 * Use cases:
 * - Create complex image compositions
 * - Apply selective blending or effects
 * - Implement advanced photo editing techniques
 */
export declare function mask(inputs: MaskInputs, options?: NodeOptions): NodeWithOutputs<MaskOutputs, "output">;
