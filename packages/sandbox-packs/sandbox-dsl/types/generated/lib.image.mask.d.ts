// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type ApplyInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Coverage in alpha channel */
    mask?: Connectable<ImageRef>;
    /** Invert mask */
    invert?: Connectable<number>;
};
export interface ApplyOutputs {
    output: ImageRef;
}
/**
 * Multiply a coverage mask (read from mask.a) into the source's alpha. RGB unchanged.
 * image, mask, apply, alpha
 */
export declare function apply(inputs: ApplyInputs, options?: NodeOptions): NodeWithOutputs<ApplyOutputs, "output">;
export type FromImageInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Source channel */
    mode?: Connectable<number>;
    /** Invert */
    invert?: Connectable<number>;
};
export interface FromImageOutputs {
    output: ImageRef;
}
/**
 * Derive a mask from an image channel.
 * image, mask, alpha, channel
 *
 * Modes: 0 alpha / 1 luminance / 2 R / 3 G / 4 B / 5 max channel.
 */
export declare function fromImage(inputs: FromImageInputs, options?: NodeOptions): NodeWithOutputs<FromImageOutputs, "output">;
export type InvertInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
};
export interface InvertOutputs {
    output: ImageRef;
}
/**
 * Invert mask alpha (coverage → 1 − coverage).
 * image, mask, invert, alpha
 */
export declare function invert(inputs: InvertInputs, options?: NodeOptions): NodeWithOutputs<InvertOutputs, "output">;
