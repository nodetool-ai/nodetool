// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type BackgroundInputs = {
    /** Width */
    width?: Connectable<number>;
    /** Height */
    height?: Connectable<number>;
    /** Color */
    color?: Connectable<unknown>;
};
export interface BackgroundOutputs {
    output: ImageRef;
}
/**
 * The Background Node creates a blank background.
 * image, background, blank, base, layer
 * This node is mainly used for generating a base layer for image processing tasks. It produces a uniform image, having a user-specified width, height and color. The color is given in a hexadecimal format, defaulting to white if not specified.
 *
 * #### Applications
 * - As a base layer for creating composite images.
 * - As a starting point for generating patterns or graphics.
 * - When blank backgrounds of specific colors are required for visualization tasks.
 */
export declare function background(inputs: BackgroundInputs, options?: NodeOptions): NodeWithOutputs<BackgroundOutputs, "output">;
export type GaussianNoiseInputs = {
    /** Mean */
    mean?: Connectable<number>;
    /** Stddev */
    stddev?: Connectable<number>;
    /** Width */
    width?: Connectable<number>;
    /** Height */
    height?: Connectable<number>;
    /** Random seed for reproducibility (-1 for a fresh random seed each run). */
    seed?: Connectable<number>;
};
export interface GaussianNoiseOutputs {
    output: ImageRef;
}
/**
 * This node creates and adds Gaussian noise to an image.
 * image, noise, gaussian, distortion, artifact
 *
 * The Gaussian Noise Node is designed to simulate realistic distortions that can occur in a photographic image. It generates a noise-filled image using the Gaussian (normal) distribution. The noise level can be adjusted using the mean and standard deviation parameters.
 *
 * #### Applications
 * - Simulating sensor noise in synthetic data.
 * - Testing image-processing algorithms' resilience to noise.
 * - Creating artistic effects in images.
 */
export declare function gaussianNoise(inputs: GaussianNoiseInputs, options?: NodeOptions): NodeWithOutputs<GaussianNoiseOutputs, "output">;
export type RenderTextInputs = {
    /** The text to render. */
    text?: Connectable<string>;
    /** The font family to use, resolved by name against the fonts available to the renderer. Only the font name is used; source, url, and weight are ignored. */
    font?: Connectable<unknown>;
    /** The x coordinate. */
    x?: Connectable<number>;
    /** The y coordinate. */
    y?: Connectable<number>;
    /** The font size. */
    size?: Connectable<number>;
    /** The font color. */
    color?: Connectable<unknown>;
    /** Align */
    align?: Connectable<"left" | "center" | "right">;
    /** The image to render on. */
    image: Connectable<ImageRef>;
};
export interface RenderTextOutputs {
    output: ImageRef;
}
/**
 * Draw text onto an image using a system-available font family.
 * text, font, label, title, watermark, caption, image, overlay
 *
 * This node takes text, a font family name, coordinates (where to place the
 * text), and an image to work with. Use it to add a label or title to an
 * image, watermark an image, or place a caption directly on an image.
 *
 * You can set the font family name, size, color, and alignment (left, center,
 * or right), and position the text anywhere on the image.
 *
 * ### Fonts
 *
 * Only the font's `name` is used, as a font-family name resolved against the
 * fonts available to the renderer (Canvas2D in the browser, sharp/librsvg on
 * the server). If the named family isn't available, the renderer falls back to
 * a default. The node does not download fonts, so the font's `source`, `url`,
 * and `weight` fields are ignored.
 *
 * #### Applications
 * - Labeling images in an image gallery or database.
 * - Watermarking images for copyright protection.
 * - Adding custom captions to photographs.
 * - Creating instructional images to guide the reader's view.
 */
export declare function renderText(inputs: RenderTextInputs, options?: NodeOptions): NodeWithOutputs<RenderTextOutputs, "output">;
export type LinearGradientInputs = {
    /** Width */
    width?: Connectable<number>;
    /** Height */
    height?: Connectable<number>;
    /** Color A */
    color_a?: Connectable<unknown>;
    /** Color B */
    color_b?: Connectable<unknown>;
    /** Angle (°) */
    angle?: Connectable<number>;
    /** Midpoint */
    midpoint?: Connectable<number>;
};
export interface LinearGradientOutputs {
    output: ImageRef;
}
/**
 * Two-stop linear gradient with angle and midpoint.
 * image, gradient, linear, draw
 */
export declare function linearGradient(inputs: LinearGradientInputs, options?: NodeOptions): NodeWithOutputs<LinearGradientOutputs, "output">;
export type RadialGradientInputs = {
    /** Width */
    width?: Connectable<number>;
    /** Height */
    height?: Connectable<number>;
    /** Inner color */
    color_inner?: Connectable<unknown>;
    /** Outer color */
    color_outer?: Connectable<unknown>;
    /** Radius */
    radius?: Connectable<number>;
};
export interface RadialGradientOutputs {
    output: ImageRef;
}
/**
 * Inner-to-outer radial gradient centred on the canvas.
 * image, gradient, radial, draw
 */
export declare function radialGradient(inputs: RadialGradientInputs, options?: NodeOptions): NodeWithOutputs<RadialGradientOutputs, "output">;
export type AngularGradientInputs = {
    /** Width */
    width?: Connectable<number>;
    /** Height */
    height?: Connectable<number>;
    /** Color A */
    color_a?: Connectable<unknown>;
    /** Color B */
    color_b?: Connectable<unknown>;
    /** Rotation (°) */
    rotation?: Connectable<number>;
};
export interface AngularGradientOutputs {
    output: ImageRef;
}
/**
 * Sweep gradient around the canvas centre.
 * image, gradient, angular, conic, draw
 */
export declare function angularGradient(inputs: AngularGradientInputs, options?: NodeOptions): NodeWithOutputs<AngularGradientOutputs, "output">;
export type DiamondGradientInputs = {
    /** Width */
    width?: Connectable<number>;
    /** Height */
    height?: Connectable<number>;
    /** Inner color */
    color_inner?: Connectable<unknown>;
    /** Outer color */
    color_outer?: Connectable<unknown>;
    /** Radius */
    radius?: Connectable<number>;
};
export interface DiamondGradientOutputs {
    output: ImageRef;
}
/**
 * Inner-to-outer diamond / square gradient.
 * image, gradient, diamond, draw
 */
export declare function diamondGradient(inputs: DiamondGradientInputs, options?: NodeOptions): NodeWithOutputs<DiamondGradientOutputs, "output">;
export type CheckerboardInputs = {
    /** Width */
    width?: Connectable<number>;
    /** Height */
    height?: Connectable<number>;
    /** Color A */
    color_a?: Connectable<unknown>;
    /** Color B */
    color_b?: Connectable<unknown>;
    /** Cell size (px) */
    cell_size?: Connectable<number>;
};
export interface CheckerboardOutputs {
    output: ImageRef;
}
/**
 * Two-color checkerboard with configurable cell size.
 * image, checkerboard, pattern, draw
 */
export declare function checkerboard(inputs: CheckerboardInputs, options?: NodeOptions): NodeWithOutputs<CheckerboardOutputs, "output">;
