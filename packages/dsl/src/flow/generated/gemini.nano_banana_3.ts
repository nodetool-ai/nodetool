// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, VideoRef } from "../../types.js";

// Nano Banana 3 Text To Image — gemini.nano_banana_3.TextToImage
export type TextToImageInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: "gemini" | "gemini_vertex" | "fal_ai";
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: "default" | "minimal" | "medium" | "high";
  /** The shape of the output image. */
  aspect_ratio?: "1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9";
  /** The output size tier. 8K costs about ten times 1K. */
  resolution?: "1K" | "2K" | "4K" | "8K";
  /** Fixes the random seed for repeatable results. -1 picks one at random. */
  seed?: number;
  /** What the image should show. */
  prompt?: string;
  /** Transparent returns a cutout with an alpha channel, opaque always fills the background, auto lets the model decide. */
  background?: "auto" | "transparent" | "opaque";
};

export interface TextToImageOutputs {
  output: ImageRef;
}

/**
 * Generate an image from a prompt with Nano Banana 3, up to 8K, with an optional transparent background.
 * nano banana 3, google, gemini, image, text-to-image, generation
 */
export function textToImage(inputs: TextToImageInputs): Promise<TextToImageOutputs> {
  return callNode<TextToImageOutputs>("gemini.nano_banana_3.TextToImage", inputs);
}

// Nano Banana 3 Edit — gemini.nano_banana_3.Edit
export type EditInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: "gemini" | "gemini_vertex" | "fal_ai";
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: "default" | "minimal" | "medium" | "high";
  /** The shape of the output image. */
  aspect_ratio?: "1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9";
  /** The output size tier. 8K costs about ten times 1K. */
  resolution?: "1K" | "2K" | "4K" | "8K";
  /** Fixes the random seed for repeatable results. -1 picks one at random. */
  seed?: number;
  /** The image to edit first, then up to 13 reference images. */
  images?: ImageRef[];
  /** The change to make. */
  prompt?: string;
  /** Optional. White marks the area to change, black the area to keep. */
  mask?: ImageRef;
  /** Transparent returns a cutout with an alpha channel, opaque always fills the background, auto lets the model decide. */
  background?: "auto" | "transparent" | "opaque";
};

export interface EditOutputs {
  output: ImageRef;
}

/**
 * Edit images with Nano Banana 3 from a prompt. The first image is the one to change and the rest are references. A mask limits the edit to its white area.
 * nano banana 3, google, gemini, image, edit, inpainting, image-to-image
 */
export function edit(inputs: EditInputs): Promise<EditOutputs> {
  return callNode<EditOutputs>("gemini.nano_banana_3.Edit", inputs);
}

// Nano Banana 3 Upscale — gemini.nano_banana_3.Upscale
export type UpscaleInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: "gemini" | "gemini_vertex" | "fal_ai";
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: "default" | "minimal" | "medium" | "high";
  /** The image to upscale. */
  image: ImageRef;
  /** The output size tier. */
  resolution?: "2K" | "4K" | "8K";
};

export interface UpscaleOutputs {
  output: ImageRef;
}

/**
 * Upscale an image to 2K, 4K or 8K with Nano Banana 3, adding detail. 8K needs an input of at least 2K.
 * nano banana 3, google, gemini, image, upscale, upsample, super resolution
 */
export function upscale(inputs: UpscaleInputs): Promise<UpscaleOutputs> {
  return callNode<UpscaleOutputs>("gemini.nano_banana_3.Upscale", inputs);
}

// Nano Banana 3 SVG Layering — gemini.nano_banana_3.SvgLayering
export type SvgLayeringInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: "gemini" | "gemini_vertex" | "fal_ai";
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: "default" | "minimal" | "medium" | "high";
  /** The shape of the output image. */
  aspect_ratio?: "1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9";
  /** The output size tier. 8K costs about ten times 1K. */
  resolution?: "1K" | "2K" | "4K" | "8K";
  /** Fixes the random seed for repeatable results. -1 picks one at random. */
  seed?: number;
  /** What the SVG should show. */
  prompt?: string;
  /** Optional images the design should follow. */
  images?: ImageRef[];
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
export function svgLayering(inputs: SvgLayeringInputs): Promise<SvgLayeringOutputs> {
  return callNode<SvgLayeringOutputs>("gemini.nano_banana_3.SvgLayering", inputs);
}

// Nano Banana 3 Video To Image — gemini.nano_banana_3.VideoToImage
export type VideoToImageInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: "gemini" | "gemini_vertex" | "fal_ai";
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: "default" | "minimal" | "medium" | "high";
  /** The shape of the output image. */
  aspect_ratio?: "1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9";
  /** The output size tier. 8K costs about ten times 1K. */
  resolution?: "1K" | "2K" | "4K" | "8K";
  /** Fixes the random seed for repeatable results. -1 picks one at random. */
  seed?: number;
  /** The video to read. */
  video: VideoRef;
  /** The image to make from the video. */
  prompt?: string;
  /** Optional images to guide the style or subject. */
  images?: ImageRef[];
};

export interface VideoToImageOutputs {
  output: ImageRef;
}

/**
 * Make an image from what happens in a video with Nano Banana 3, such as a key moment, a storyboard or a summary poster.
 * nano banana 3, google, gemini, image, video-to-image, frame, storyboard, thumbnail
 */
export function videoToImage(inputs: VideoToImageInputs): Promise<VideoToImageOutputs> {
  return callNode<VideoToImageOutputs>("gemini.nano_banana_3.VideoToImage", inputs);
}

// Nano Banana 3 Layer Decomposition — gemini.nano_banana_3.LayerDecomposition
export type LayerDecompositionInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: "gemini" | "gemini_vertex" | "fal_ai";
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: "default" | "minimal" | "medium" | "high";
  /** The image to split. */
  image: ImageRef;
  /** Optional names of the layers to extract, bottom to top, such as background, person, text. Overrides the layer count. */
  layers?: string[];
  /** How many layers to make when no names are given. */
  num_layers?: number;
  /** Optional extra instructions. */
  prompt?: string;
};

export interface LayerDecompositionOutputs {
  layers: ImageRef[];
}

/**
 * Split an image into full-canvas layers with Nano Banana 3, background first, each with transparency.
 * nano banana 3, google, gemini, image, layers, decomposition, separate, psd
 */
export function layerDecomposition(inputs: LayerDecompositionInputs): Promise<LayerDecompositionOutputs> {
  return callNode<LayerDecompositionOutputs>("gemini.nano_banana_3.LayerDecomposition", inputs);
}

// Nano Banana 3 Segment — gemini.nano_banana_3.Segment
export type SegmentInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: "gemini" | "gemini_vertex" | "fal_ai";
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: "default" | "minimal" | "medium" | "high";
  /** The image to cut objects from. */
  image: ImageRef;
  /** The objects to cut out, one cutout each, such as mug, spoon. Empty cuts out the main subject, or the object marked in the marked image. */
  objects?: string[];
  /** Optional copy of the image with a box, circle or arrow drawn on the object to cut out. */
  marked_image?: ImageRef;
  /** Original keeps each cutout where it sits in the source. Centered puts it in the middle of the canvas. */
  placement?: "original" | "centered";
  /** Optional extra instructions. */
  prompt?: string;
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
export function segment(inputs: SegmentInputs): Promise<SegmentOutputs> {
  return callNode<SegmentOutputs>("gemini.nano_banana_3.Segment", inputs);
}

// Nano Banana 3 Dense Perception — gemini.nano_banana_3.DensePerception
export type DensePerceptionInputs = {
  /** Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). */
  provider?: "gemini" | "gemini_vertex" | "fal_ai";
  /** How much the model reasons before drawing. Higher is slower and follows complex instructions better. */
  thinking_level?: "default" | "minimal" | "medium" | "high";
  /** The image to analyse. */
  image: ImageRef;
  /** The map to make. */
  task?: "metric_depth" | "surface_normals" | "instance_segmentation";
  /** For instance segmentation, the kind of object to label, such as car. */
  target?: string;
  /** Optional extra instructions. */
  prompt?: string;
};

export interface DensePerceptionOutputs {
  output: ImageRef;
  description: string;
}

/**
 * Make a depth map, a surface normal map or an instance segmentation map of an image with Nano Banana 3.
 * nano banana 3, google, gemini, image, depth, normals, instance segmentation, perception
 */
export function densePerception(inputs: DensePerceptionInputs): Promise<DensePerceptionOutputs> {
  return callNode<DensePerceptionOutputs>("gemini.nano_banana_3.DensePerception", inputs);
}
