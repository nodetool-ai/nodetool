// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type GenerateImageInputs = {
    /** Describes the image. Seeds the placeholder; no real model runs. */
    prompt?: Connectable<string>;
    /** Width */
    width?: Connectable<number>;
    /** Height */
    height?: Connectable<number>;
};
export interface GenerateImageOutputs {
    output: ImageRef;
}
/**
 * Simulate image generation with a fake provider — no API calls.
 * fake, placeholder, image, generate, test, demo
 *
 * Use cases:
 * - Build and demo media apps without API keys or cost
 * - Run an image-generation graph entirely in the browser
 * - Stand in for a real provider while wiring a workflow
 */
export declare function generateImage(inputs: GenerateImageInputs, options?: NodeOptions): NodeWithOutputs<GenerateImageOutputs, "output">;
export type ColorGradeInputs = {
    /** Source image to grade. */
    image: Connectable<ImageRef>;
    /** Hue */
    hue?: Connectable<number>;
    /** Saturation */
    saturation?: Connectable<number>;
    /** Brightness */
    brightness?: Connectable<number>;
};
export interface ColorGradeOutputs {
    output: ImageRef;
}
/**
 * Color-grade an image in the browser — hue, saturation, brightness.
 * image, color, grade, hue, saturation, brightness, realtime, browser
 *
 * Use cases:
 * - Drive realtime image adjustments from a slider, client-side
 * - Grade generated or input images without API calls
 */
export declare function colorGrade(inputs: ColorGradeInputs, options?: NodeOptions): NodeWithOutputs<ColorGradeOutputs, "output">;
