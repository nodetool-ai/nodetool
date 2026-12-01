// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type CannyInputs = {
    /** The image to canny. */
    image: Connectable<ImageRef>;
    /** Low threshold. */
    low_threshold?: Connectable<number>;
    /** High threshold. */
    high_threshold?: Connectable<number>;
};
export interface CannyOutputs {
    output: ImageRef;
}
/**
 * Apply Canny edge detection to an image.
 * image, filter, edges
 *
 * - Highlight areas of rapid intensity change
 * - Outline object boundaries and structure
 * - Enhance inputs for object detection and image segmentation
 */
export declare function canny(inputs: CannyInputs, options?: NodeOptions): NodeWithOutputs<CannyOutputs, "output">;
export type ContourInputs = {
    /** The image to contour. */
    image: Connectable<ImageRef>;
};
export interface ContourOutputs {
    output: ImageRef;
}
/**
 * Apply a contour filter to highlight image edges.
 * image, filter, contour
 *
 * - Extract key features from complex images
 * - Aid pattern recognition and object detection
 * - Create stylized contour sketch art effects
 */
export declare function contour(inputs: ContourInputs, options?: NodeOptions): NodeWithOutputs<ContourOutputs, "output">;
export type ConvertToGrayscaleInputs = {
    /** The image to convert. */
    image: Connectable<ImageRef>;
};
export interface ConvertToGrayscaleOutputs {
    output: ImageRef;
}
/**
 * Convert an image to grayscale.
 * image, grayscale
 *
 * - Simplify images for feature and edge detection
 * - Prepare images for shape-based machine learning
 * - Create vintage or monochrome aesthetic effects
 */
export declare function convertToGrayscale(inputs: ConvertToGrayscaleInputs, options?: NodeOptions): NodeWithOutputs<ConvertToGrayscaleOutputs, "output">;
export type EmbossInputs = {
    /** The image to emboss. */
    image: Connectable<ImageRef>;
};
export interface EmbossOutputs {
    output: ImageRef;
}
/**
 * Apply an emboss filter for a 3D raised effect.
 * image, filter, emboss
 *
 * - Add texture and depth to photos
 * - Create visually interesting graphics
 * - Incorporate unique effects in digital artwork
 */
export declare function emboss(inputs: EmbossInputs, options?: NodeOptions): NodeWithOutputs<EmbossOutputs, "output">;
export type ExpandInputs = {
    /** The image to expand. */
    image: Connectable<ImageRef>;
    /** Border size. */
    border?: Connectable<number>;
    /** Fill color. */
    fill?: Connectable<number>;
};
export interface ExpandOutputs {
    output: ImageRef;
}
/**
 * Add a border around an image to increase its size.
 * image, border, expand
 *
 * - Make images stand out by adding a colored border
 * - Create framed photo effects
 * - Separate image content from surroundings
 */
export declare function expand(inputs: ExpandInputs, options?: NodeOptions): NodeWithOutputs<ExpandOutputs, "output">;
export type FindEdgesInputs = {
    /** The image to find edges. */
    image: Connectable<ImageRef>;
};
export interface FindEdgesOutputs {
    output: ImageRef;
}
/**
 * Detect and highlight edges in an image.
 * image, filter, edges
 *
 * - Analyze structural patterns in images
 * - Aid object detection in computer vision
 * - Detect important features like corners and ridges
 */
export declare function findEdges(inputs: FindEdgesInputs, options?: NodeOptions): NodeWithOutputs<FindEdgesOutputs, "output">;
export type InvertInputs = {
    /** The image to adjust the brightness for. */
    image: Connectable<ImageRef>;
};
export interface InvertOutputs {
    output: ImageRef;
}
/**
 * Invert the colors of an image.
 * image, filter, invert
 *
 * - Create negative versions of images for visual effects
 * - Analyze image data by bringing out hidden details
 * - Preprocess images for operations that work better on inverted colors
 */
export declare function invert(inputs: InvertInputs, options?: NodeOptions): NodeWithOutputs<InvertOutputs, "output">;
export type PosterizeInputs = {
    /** The image to posterize. */
    image: Connectable<ImageRef>;
    /** Number of bits to posterize to. */
    bits?: Connectable<number>;
};
export interface PosterizeOutputs {
    output: ImageRef;
}
/**
 * Reduce the number of colors in an image for a poster-like effect.
 * image, filter, posterize
 *
 * - Create graphic art by simplifying image colors
 * - Apply artistic effects to photographs
 * - Generate visually compelling content for advertising
 */
export declare function posterize(inputs: PosterizeInputs, options?: NodeOptions): NodeWithOutputs<PosterizeOutputs, "output">;
export type SmoothInputs = {
    /** The image to smooth. */
    image: Connectable<ImageRef>;
};
export interface SmoothOutputs {
    output: ImageRef;
}
/**
 * Apply smoothing to reduce image noise and detail.
 * image, filter, smooth
 *
 * - Enhance visual aesthetics of images
 * - Improve object detection by reducing irrelevant details
 * - Aid facial recognition by simplifying images
 */
export declare function smooth(inputs: SmoothInputs, options?: NodeOptions): NodeWithOutputs<SmoothOutputs, "output">;
export type SolarizeInputs = {
    /** The image to solarize. */
    image: Connectable<ImageRef>;
    /** Threshold for solarization. */
    threshold?: Connectable<number>;
};
export interface SolarizeOutputs {
    output: ImageRef;
}
/**
 * Apply a solarize effect to partially invert image tones.
 * image, filter, solarize
 *
 * - Create surreal artistic photo effects
 * - Enhance visual data by making certain elements more prominent
 * - Add a unique style to images for graphic design
 */
export declare function solarize(inputs: SolarizeInputs, options?: NodeOptions): NodeWithOutputs<SolarizeOutputs, "output">;
export type ThresholdInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Threshold */
    threshold?: Connectable<number>;
    /** Softness */
    softness?: Connectable<number>;
};
export interface ThresholdOutputs {
    output: ImageRef;
}
/**
 * Smoothstep luminance threshold — keeps pixels above the cutoff, fades around it.
 * image, threshold, brightpass, filter
 */
export declare function threshold(inputs: ThresholdInputs, options?: NodeOptions): NodeWithOutputs<ThresholdOutputs, "output">;
export type PixelateInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Optional coverage mask */
    mask?: Connectable<ImageRef>;
    /** Cell size (px) */
    cell_size?: Connectable<number>;
};
export interface PixelateOutputs {
    output: ImageRef;
}
/**
 * Average each N×N block to a single colour.
 * image, pixelate, mosaic, filter
 */
export declare function pixelate(inputs: PixelateInputs, options?: NodeOptions): NodeWithOutputs<PixelateOutputs, "output">;
export type GaussianBlurInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Radius (px) */
    radius?: Connectable<number>;
    /** 0 = derived from radius */
    sigma?: Connectable<number>;
};
export interface GaussianBlurOutputs {
    output: ImageRef;
}
/**
 * Separable two-pass gaussian blur (horizontal then vertical).
 * image, blur, gaussian, smooth, filter
 */
export declare function gaussianBlur(inputs: GaussianBlurInputs, options?: NodeOptions): NodeWithOutputs<GaussianBlurOutputs, "output">;
export type UnsharpMaskInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Optional coverage mask */
    mask?: Connectable<ImageRef>;
    /** Amount */
    amount?: Connectable<number>;
    /** Threshold */
    threshold?: Connectable<number>;
};
export interface UnsharpMaskOutputs {
    output: ImageRef;
}
/**
 * Sharpening via local-contrast boost. Amount controls strength, threshold suppresses noise.
 * image, sharpen, unsharp mask, filter, detail
 */
export declare function unsharpMask(inputs: UnsharpMaskInputs, options?: NodeOptions): NodeWithOutputs<UnsharpMaskOutputs, "output">;
export type VignetteInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Optional coverage mask */
    mask?: Connectable<ImageRef>;
    /** Intensity */
    intensity?: Connectable<number>;
    /** Radius */
    radius?: Connectable<number>;
    /** Softness */
    softness?: Connectable<number>;
};
export interface VignetteOutputs {
    output: ImageRef;
}
/**
 * Radial darkening around the frame corners. Negative intensity brightens edges.
 * image, vignette, filter, lens
 */
export declare function vignette(inputs: VignetteInputs, options?: NodeOptions): NodeWithOutputs<VignetteOutputs, "output">;
