// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef } from "../types.js";

// Nano Banana 3 Text To Image — gemini.nano_banana_3.TextToImage
export type TextToImageInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: Connectable<"gemini" | "gemini_vertex" | "fal_ai">;
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: Connectable<"default" | "minimal" | "medium" | "high">;
  /** The shape of the output image. */
  aspect_ratio?: Connectable<"1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9">;
  /** The output size tier. 8K costs about ten times 1K. */
  resolution?: Connectable<"1K" | "2K" | "4K" | "8K">;
  /** Fixes the random seed for repeatable results. -1 picks one at random. */
  seed?: Connectable<number>;
  /** What the image should show. */
  prompt?: Connectable<string>;
  /** Transparent returns a cutout with an alpha channel, opaque always fills the background, auto lets the model decide. */
  background?: Connectable<"auto" | "transparent" | "opaque">;
};

export interface TextToImageOutputs {
  output: ImageRef;
}

/**
 * Generate an image from a prompt with Nano Banana 3, up to 8K, with an optional transparent background.
 * nano banana 3, google, gemini, image, text-to-image, generation
 */
export function textToImage(inputs: TextToImageInputs, options?: NodeOptions): NodeWithOutputs<TextToImageOutputs, "output"> {
  return createNode("gemini.nano_banana_3.TextToImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Nano Banana 3 Edit — gemini.nano_banana_3.Edit
export type EditInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: Connectable<"gemini" | "gemini_vertex" | "fal_ai">;
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: Connectable<"default" | "minimal" | "medium" | "high">;
  /** The shape of the output image. */
  aspect_ratio?: Connectable<"1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9">;
  /** The output size tier. 8K costs about ten times 1K. */
  resolution?: Connectable<"1K" | "2K" | "4K" | "8K">;
  /** Fixes the random seed for repeatable results. -1 picks one at random. */
  seed?: Connectable<number>;
  /** The image to edit first, then up to 13 reference images. */
  images?: Connectable<ImageRef[]>;
  /** The change to make. */
  prompt?: Connectable<string>;
  /** Optional. White marks the area to change, black the area to keep. */
  mask?: Connectable<ImageRef>;
  /** Transparent returns a cutout with an alpha channel, opaque always fills the background, auto lets the model decide. */
  background?: Connectable<"auto" | "transparent" | "opaque">;
};

export interface EditOutputs {
  output: ImageRef;
}

/**
 * Edit images with Nano Banana 3 from a prompt. The first image is the one to change and the rest are references. A mask limits the edit to its white area.
 * nano banana 3, google, gemini, image, edit, inpainting, image-to-image
 */
export function edit(inputs: EditInputs, options?: NodeOptions): NodeWithOutputs<EditOutputs, "output"> {
  return createNode("gemini.nano_banana_3.Edit", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Nano Banana 3 Upscale — gemini.nano_banana_3.Upscale
export type UpscaleInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: Connectable<"gemini" | "gemini_vertex" | "fal_ai">;
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: Connectable<"default" | "minimal" | "medium" | "high">;
  /** The image to upscale. */
  image: Connectable<ImageRef>;
  /** The output size tier. */
  resolution?: Connectable<"2K" | "4K" | "8K">;
};

export interface UpscaleOutputs {
  output: ImageRef;
}

/**
 * Upscale an image to 2K, 4K or 8K with Nano Banana 3, adding detail. 8K needs an input of at least 2K.
 * nano banana 3, google, gemini, image, upscale, upsample, super resolution
 */
export function upscale(inputs: UpscaleInputs, options?: NodeOptions): NodeWithOutputs<UpscaleOutputs, "output"> {
  return createNode("gemini.nano_banana_3.Upscale", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Nano Banana 3 SVG Layering — gemini.nano_banana_3.SvgLayering
export type SvgLayeringInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: Connectable<"gemini" | "gemini_vertex" | "fal_ai">;
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: Connectable<"default" | "minimal" | "medium" | "high">;
  /** The shape of the output image. */
  aspect_ratio?: Connectable<"1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9">;
  /** The output size tier. 8K costs about ten times 1K. */
  resolution?: Connectable<"1K" | "2K" | "4K" | "8K">;
  /** Fixes the random seed for repeatable results. -1 picks one at random. */
  seed?: Connectable<number>;
  /** What the SVG should show. */
  prompt?: Connectable<string>;
  /** Optional images the design should follow. */
  images?: Connectable<ImageRef[]>;
};

export interface SvgLayeringOutputs {
  svg: any;
  preview: ImageRef;
  description: string;
}

/**
 * Generate an editable SVG with separate layers from a prompt with Nano Banana 3, with a raster preview.
 * nano banana 3, google, gemini, image, svg, vector, layers, illustration
 */
export function svgLayering(inputs: SvgLayeringInputs, options?: NodeOptions): NodeWithOutputs<SvgLayeringOutputs> {
  return createNode("gemini.nano_banana_3.SvgLayering", inputs, { id: options?.id, outputNames: ["svg", "preview", "description"], outputTypes: {"svg":"svg_element","preview":"image","description":"str"} });
}

// Nano Banana 3 Video To Image — gemini.nano_banana_3.VideoToImage
export type VideoToImageInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: Connectable<"gemini" | "gemini_vertex" | "fal_ai">;
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: Connectable<"default" | "minimal" | "medium" | "high">;
  /** The shape of the output image. */
  aspect_ratio?: Connectable<"1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9">;
  /** The output size tier. 8K costs about ten times 1K. */
  resolution?: Connectable<"1K" | "2K" | "4K" | "8K">;
  /** Fixes the random seed for repeatable results. -1 picks one at random. */
  seed?: Connectable<number>;
  /** The video to read. */
  video: Connectable<VideoRef>;
  /** The image to make from the video. */
  prompt?: Connectable<string>;
  /** Optional images to guide the style or subject. */
  images?: Connectable<ImageRef[]>;
};

export interface VideoToImageOutputs {
  output: ImageRef;
}

/**
 * Make an image from what happens in a video with Nano Banana 3, such as a key moment, a storyboard or a summary poster.
 * nano banana 3, google, gemini, image, video-to-image, frame, storyboard, thumbnail
 */
export function videoToImage(inputs: VideoToImageInputs, options?: NodeOptions): NodeWithOutputs<VideoToImageOutputs, "output"> {
  return createNode("gemini.nano_banana_3.VideoToImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Nano Banana 3 Layer Decomposition — gemini.nano_banana_3.LayerDecomposition
export type LayerDecompositionInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: Connectable<"gemini" | "gemini_vertex" | "fal_ai">;
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: Connectable<"default" | "minimal" | "medium" | "high">;
  /** The image to split. */
  image: Connectable<ImageRef>;
  /** Optional names of the layers to extract, bottom to top, such as background, person, text. Overrides the layer count. */
  layers?: Connectable<string[]>;
  /** How many layers to make when no names are given. */
  num_layers?: Connectable<number>;
  /** Optional extra instructions. */
  prompt?: Connectable<string>;
};

export interface LayerDecompositionOutputs {
  layers: ImageRef[];
}

/**
 * Split an image into full-canvas layers with Nano Banana 3, background first, each with transparency.
 * nano banana 3, google, gemini, image, layers, decomposition, separate, psd
 */
export function layerDecomposition(inputs: LayerDecompositionInputs, options?: NodeOptions): NodeWithOutputs<LayerDecompositionOutputs, "layers"> {
  return createNode("gemini.nano_banana_3.LayerDecomposition", inputs, { id: options?.id, outputNames: ["layers"], outputTypes: {"layers":"list[image]"}, defaultOutput: "layers" });
}

// Nano Banana 3 Segment — gemini.nano_banana_3.Segment
export type SegmentInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: Connectable<"gemini" | "gemini_vertex" | "fal_ai">;
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: Connectable<"default" | "minimal" | "medium" | "high">;
  /** The image to cut objects from. */
  image: Connectable<ImageRef>;
  /** The objects to cut out, one cutout each, such as mug, spoon. Empty cuts out the main subject, or the object marked in the marked image. */
  objects?: Connectable<string[]>;
  /** Optional copy of the image with a box, circle or arrow drawn on the object to cut out. */
  marked_image?: Connectable<ImageRef>;
  /** Original keeps each cutout where it sits in the source. Centered puts it in the middle of the canvas. */
  placement?: Connectable<"original" | "centered">;
  /** Optional extra instructions. */
  prompt?: Connectable<string>;
};

export interface SegmentOutputs {
  cutouts: ImageRef[];
  masks: ImageRef[];
  labels: string[];
}

/**
 * Cut named objects out of an image with Nano Banana 3. Returns a transparent cutout and a mask for each object.
 * nano banana 3, google, gemini, image, segment, cutout, mask, remove background
 */
export function segment(inputs: SegmentInputs, options?: NodeOptions): NodeWithOutputs<SegmentOutputs> {
  return createNode("gemini.nano_banana_3.Segment", inputs, { id: options?.id, outputNames: ["cutouts", "masks", "labels"], outputTypes: {"cutouts":"list[image]","masks":"list[image]","labels":"list[str]"} });
}

// Nano Banana 3 Dense Perception — gemini.nano_banana_3.DensePerception
export type DensePerceptionInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: Connectable<"gemini" | "gemini_vertex" | "fal_ai">;
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: Connectable<"default" | "minimal" | "medium" | "high">;
  /** The image to analyse. */
  image: Connectable<ImageRef>;
  /** The map to make. */
  task?: Connectable<"metric_depth" | "surface_normals" | "instance_segmentation">;
  /** For instance segmentation, the kind of object to label, such as car. */
  target?: Connectable<string>;
  /** Optional extra instructions. */
  prompt?: Connectable<string>;
};

export interface DensePerceptionOutputs {
  output: ImageRef;
  description: string;
}

/**
 * Make a depth map, a surface normal map or an instance segmentation map of an image with Nano Banana 3.
 * nano banana 3, google, gemini, image, depth, normals, instance segmentation, perception
 */
export function densePerception(inputs: DensePerceptionInputs, options?: NodeOptions): NodeWithOutputs<DensePerceptionOutputs> {
  return createNode("gemini.nano_banana_3.DensePerception", inputs, { id: options?.id, outputNames: ["output", "description"], outputTypes: {"output":"image","description":"str"} });
}
