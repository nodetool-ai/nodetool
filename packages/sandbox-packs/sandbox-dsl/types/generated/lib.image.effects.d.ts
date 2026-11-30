// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type ColorOverlayInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Overlay color */
    color?: Connectable<unknown>;
    /** Amount */
    amount?: Connectable<number>;
};
export interface ColorOverlayOutputs {
    output: ImageRef;
}
/**
 * Tint an image with a constant colour while preserving source coverage.
 * image, overlay, tint, layer effect
 */
export declare function colorOverlay(inputs: ColorOverlayInputs, options?: NodeOptions): NodeWithOutputs<ColorOverlayOutputs, "output">;
export type OutlineInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Outline color */
    color?: Connectable<unknown>;
    /** Width (px) */
    width?: Connectable<number>;
    /** Alpha threshold */
    threshold?: Connectable<number>;
};
export interface OutlineOutputs {
    output: ImageRef;
}
/**
 * Draw a flat outline / stroke around the source silhouette.
 * image, outline, stroke, edge, layer effect
 */
export declare function outline(inputs: OutlineInputs, options?: NodeOptions): NodeWithOutputs<OutlineOutputs, "output">;
export type DropShadowInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Shadow color */
    color?: Connectable<unknown>;
    /** Offset X */
    offset_x?: Connectable<number>;
    /** Offset Y */
    offset_y?: Connectable<number>;
    /** Radius (px) */
    radius?: Connectable<number>;
    /** Intensity */
    intensity?: Connectable<number>;
};
export interface DropShadowOutputs {
    output: ImageRef;
}
/**
 * Cast a soft drop shadow behind the source silhouette.
 * image, drop shadow, layer effect, blur
 */
export declare function dropShadow(inputs: DropShadowInputs, options?: NodeOptions): NodeWithOutputs<DropShadowOutputs, "output">;
export type GlowInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Threshold */
    threshold?: Connectable<number>;
    /** Softness */
    softness?: Connectable<number>;
    /** Radius (px) */
    radius?: Connectable<number>;
    /** Intensity */
    intensity?: Connectable<number>;
};
export interface GlowOutputs {
    output: ImageRef;
}
/**
 * Bloom / glow effect: bright-pass + blur + additive composite over source.
 * image, glow, bloom, layer effect, blur
 */
export declare function glow(inputs: GlowInputs, options?: NodeOptions): NodeWithOutputs<GlowOutputs, "output">;
export type AddInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Image added on top of the source */
    over?: Connectable<ImageRef>;
    /** Gain */
    gain?: Connectable<number>;
};
export interface AddOutputs {
    output: ImageRef;
}
/**
 * Additive composite of two images: out = source + over × gain.
 * image, add, blend, composite
 */
export declare function add(inputs: AddInputs, options?: NodeOptions): NodeWithOutputs<AddOutputs, "output">;
