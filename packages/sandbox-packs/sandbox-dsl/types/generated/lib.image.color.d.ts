// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type InvertInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Optional coverage mask */
    mask?: Connectable<ImageRef>;
    /** Amount */
    amount?: Connectable<number>;
};
export interface InvertOutputs {
    output: ImageRef;
}
/**
 * Invert RGB (1 - rgb), preserve alpha. Amount fades between passthrough and full invert.
 * image, color, invert, negative
 */
export declare function invert(inputs: InvertInputs, options?: NodeOptions): NodeWithOutputs<InvertOutputs, "output">;
export type BrightnessContrastInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Optional coverage mask */
    mask?: Connectable<ImageRef>;
    /** Brightness */
    brightness?: Connectable<number>;
    /** Contrast */
    contrast?: Connectable<number>;
};
export interface BrightnessContrastOutputs {
    output: ImageRef;
}
/**
 * Additive brightness, multiplicative contrast around mid-gray.
 * image, color, brightness, contrast, levels
 */
export declare function brightnessContrast(inputs: BrightnessContrastInputs, options?: NodeOptions): NodeWithOutputs<BrightnessContrastOutputs, "output">;
export type HSBInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Optional coverage mask */
    mask?: Connectable<ImageRef>;
    /** Hue (°) */
    hue?: Connectable<number>;
    /** Saturation */
    saturation?: Connectable<number>;
    /** Brightness */
    brightness?: Connectable<number>;
};
export interface HSBOutputs {
    output: ImageRef;
}
/**
 * Hue rotation (degrees), saturation and brightness multipliers.
 * image, color, hue, saturation, brightness, hsb, hsv
 */
export declare function hsb(inputs: HSBInputs, options?: NodeOptions): NodeWithOutputs<HSBOutputs, "output">;
export type ExposureInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Optional coverage mask */
    mask?: Connectable<ImageRef>;
    /** Stops */
    stops?: Connectable<number>;
};
export interface ExposureOutputs {
    output: ImageRef;
}
/**
 * Adjust exposure in stops (rgb *= 2^stops).
 * image, color, exposure, stops, ev
 */
export declare function exposure(inputs: ExposureInputs, options?: NodeOptions): NodeWithOutputs<ExposureOutputs, "output">;
export type PosterizeInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Optional coverage mask */
    mask?: Connectable<ImageRef>;
    /** Levels */
    levels?: Connectable<number>;
};
export interface PosterizeOutputs {
    output: ImageRef;
}
/**
 * Quantize each channel to N levels.
 * image, color, posterize, quantize, levels
 */
export declare function posterize(inputs: PosterizeInputs, options?: NodeOptions): NodeWithOutputs<PosterizeOutputs, "output">;
export type GradeInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Brightness */
    brightness?: Connectable<number>;
    /** Contrast */
    contrast?: Connectable<number>;
    /** Saturation */
    saturation?: Connectable<number>;
    /** Hue (°) */
    hue?: Connectable<number>;
    /** Temperature */
    temperature?: Connectable<number>;
    /** Tint */
    tint?: Connectable<number>;
    /** Shadows */
    shadows?: Connectable<number>;
    /** Highlights */
    highlights?: Connectable<number>;
};
export interface GradeOutputs {
    output: ImageRef;
}
/**
 * Full colour-grade pass: brightness, contrast, saturation, hue, temperature, tint, shadows, highlights.
 * image, color, grade, color correction
 */
export declare function grade(inputs: GradeInputs, options?: NodeOptions): NodeWithOutputs<GradeOutputs, "output">;
export type ChannelSplitInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** 0=R, 1=G, 2=B, 3=A */
    mode?: Connectable<number>;
};
export interface ChannelSplitOutputs {
    output: ImageRef;
}
/**
 * Extract a single channel (R/G/B/A) as a grayscale image, preserving alpha.
 * image, color, channel, split, isolate
 */
export declare function channelSplit(inputs: ChannelSplitInputs, options?: NodeOptions): NodeWithOutputs<ChannelSplitOutputs, "output">;
