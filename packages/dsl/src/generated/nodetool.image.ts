// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef, FolderRef, Entity, ModelRef } from "../types.js";

// Paste — nodetool.image.Paste
export type PasteInputs = {
  /** The image to paste into. */
  image: Connectable<ImageRef>;
  /** The image to paste. */
  paste: Connectable<ImageRef>;
  /** The left coordinate. */
  left?: Connectable<number>;
  /** The top coordinate. */
  top?: Connectable<number>;
};

export interface PasteOutputs {
  output: ImageRef;
}

/**
 * Paste one image onto another at specified coordinates.
 * paste, composite, positioning, overlay
 */
export function paste(inputs: PasteInputs, options?: NodeOptions): NodeWithOutputs<PasteOutputs, "output"> {
  return createNode("nodetool.image.Paste", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Scale — nodetool.image.Scale
export type ScaleInputs = {
  /** The image to scale. */
  image: Connectable<ImageRef>;
  /** The scale factor. */
  scale?: Connectable<number>;
};

export interface ScaleOutputs {
  output: ImageRef;
}

/**
 * Deprecated — use Resize Image (nodetool.image.ResizeImage) instead.
 * Enlarge or shrink an image by a scale factor.
 *     image, resize, scale
 */
export function scale(inputs: ScaleInputs, options?: NodeOptions): NodeWithOutputs<ScaleOutputs, "output"> {
  return createNode("nodetool.image.Scale", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Resize Image — nodetool.image.ResizeImage
export type ResizeImageInputs = {
  /** The image to resize. */
  image: Connectable<ImageRef>;
  /** Scale multiplies pixel size; Dimensions sets exact W×H; Fit preserves aspect inside a box. */
  mode?: Connectable<"scale" | "dimensions" | "fit">;
  /** Scale factor (scale mode). */
  scale?: Connectable<number>;
  /** Target width (dimensions / fit modes). Use 0 in dimensions mode to preserve aspect on this axis. */
  width?: Connectable<number>;
  /** Target height (dimensions / fit modes). Use 0 in dimensions mode to preserve aspect on this axis. */
  height?: Connectable<number>;
};

export interface ResizeImageOutputs {
  output: ImageRef;
}

/**
 * Scale, set exact dimensions, or fit inside a box. In dimensions mode, set width or height to 0 to preserve that axis.
 * image, resize, scale, fit, dimensions
 */
export function resizeImage(inputs: ResizeImageInputs, options?: NodeOptions): NodeWithOutputs<ResizeImageOutputs, "output"> {
  return createNode("nodetool.image.ResizeImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Resize — nodetool.image.Resize
export type ResizeInputs = {
  /** The image to resize. */
  image: Connectable<ImageRef>;
  /** The target width. */
  width?: Connectable<number>;
  /** The target height. */
  height?: Connectable<number>;
};

export interface ResizeOutputs {
  output: ImageRef;
}

/**
 * Deprecated — use Resize Image (nodetool.image.ResizeImage) instead.
 * Change image dimensions to specified width and height.
 *     image, resize
 */
export function resize(inputs: ResizeInputs, options?: NodeOptions): NodeWithOutputs<ResizeOutputs, "output"> {
  return createNode("nodetool.image.Resize", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Canvas Resize — nodetool.image.CanvasResize
export type CanvasResizeInputs = {
  /** The image to place on the expanded canvas. */
  image: Connectable<ImageRef>;
  /** How to resize the canvas. */
  mode?: Connectable<"fixed" | "scale" | "padding">;
  /** Where to place the original image on the new canvas (fixed/scale modes). */
  anchor?: Connectable<"top-left" | "top" | "top-right" | "left" | "center" | "right" | "bottom-left" | "bottom" | "bottom-right">;
  /** Target canvas width (fixed mode). */
  width?: Connectable<number>;
  /** Target canvas height (fixed mode). */
  height?: Connectable<number>;
  /** Canvas scale factor relative to the source image. */
  scale?: Connectable<number>;
  /** Whether padding values are pixels or percent of source size. */
  padding_unit?: Connectable<"px" | "percent">;
  /** Padding above the image. */
  top?: Connectable<number>;
  /** Padding below the image. */
  bottom?: Connectable<number>;
  /** Padding to the left of the image. */
  left?: Connectable<number>;
  /** Padding to the right of the image. */
  right?: Connectable<number>;
  /** Background color for the expanded canvas area. */
  color?: Connectable<unknown>;
};

export interface CanvasResizeOutputs {
  output: ImageRef;
}

/**
 * Expand the canvas around an image without scaling its pixels.
 * canvas, resize, pad, outpaint, expand, anchor
 */
export function canvasResize(inputs: CanvasResizeInputs, options?: NodeOptions): NodeWithOutputs<CanvasResizeOutputs, "output"> {
  return createNode("nodetool.image.CanvasResize", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Crop — nodetool.image.Crop
export type CropInputs = {
  /** The image to crop. */
  image: Connectable<ImageRef>;
  /** The left coordinate. */
  left?: Connectable<number>;
  /** The top coordinate. */
  top?: Connectable<number>;
  /** The right coordinate. */
  right?: Connectable<number>;
  /** The bottom coordinate. */
  bottom?: Connectable<number>;
};

export interface CropOutputs {
  output: ImageRef;
}

/**
 * Crop an image to specified coordinates.
 * image, crop
 */
export function crop(inputs: CropInputs, options?: NodeOptions): NodeWithOutputs<CropOutputs, "output"> {
  return createNode("nodetool.image.Crop", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Fit — nodetool.image.Fit
export type FitInputs = {
  /** The image to fit. */
  image: Connectable<ImageRef>;
  /** Width to fit to. */
  width?: Connectable<number>;
  /** Height to fit to. */
  height?: Connectable<number>;
};

export interface FitOutputs {
  output: ImageRef;
}

/**
 * Deprecated — use Resize Image (nodetool.image.ResizeImage) instead.
 * Resize an image to fit within specified dimensions while preserving aspect ratio.
 *     image, resize, fit
 */
export function fit(inputs: FitInputs, options?: NodeOptions): NodeWithOutputs<FitOutputs, "output"> {
  return createNode("nodetool.image.Fit", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Rotate & Flip — nodetool.image.RotateAndFlip
export type RotateAndFlipInputs = {
  /** The image to rotate and flip. */
  image: Connectable<ImageRef>;
  /** Rotation angle in degrees (clockwise). */
  angle?: Connectable<number>;
  /** Mirror left/right. */
  flip_horizontal?: Connectable<boolean>;
  /** Mirror top/bottom. */
  flip_vertical?: Connectable<boolean>;
};

export interface RotateAndFlipOutputs {
  output: ImageRef;
}

/**
 * Rotate and/or flip an image in a single step.
 * image, rotate, flip, mirror, orientation, transform
 */
export function rotateAndFlip(inputs: RotateAndFlipInputs, options?: NodeOptions): NodeWithOutputs<RotateAndFlipOutputs, "output"> {
  return createNode("nodetool.image.RotateAndFlip", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Channels — nodetool.image.Channels
export type ChannelsInputs = {
  /** The image to extract a channel from. */
  image: Connectable<ImageRef>;
  /** Which channel to extract. */
  channel?: Connectable<string>;
};

export interface ChannelsOutputs {
  output: ImageRef;
}

/**
 * Extract a single channel from an image as a grayscale preview.
 * image, channel, red, green, blue, alpha, luminance
 */
export function channels(inputs: ChannelsInputs, options?: NodeOptions): NodeWithOutputs<ChannelsOutputs, "output"> {
  return createNode("nodetool.image.Channels", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Blur — nodetool.image.Blur
export type BlurInputs = {
  /** The image to blur. */
  image: Connectable<ImageRef>;
  /** Blur algorithm: gaussian (smooth), box (boxcar), motion (horizontal streak). */
  blur_type?: Connectable<string>;
  /** Blur amount (0 = none, 100 = max). */
  size?: Connectable<number>;
};

export interface BlurOutputs {
  output: ImageRef;
}

/**
 * Blur an image — Box, Gaussian, or horizontal Motion variants.
 * image, blur, gaussian, box, motion, filter
 */
export function blur(inputs: BlurInputs, options?: NodeOptions): NodeWithOutputs<BlurOutputs, "output"> {
  return createNode("nodetool.image.Blur", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Levels — nodetool.image.Levels
export type LevelsInputs = {
  /** The image to adjust. */
  image: Connectable<ImageRef>;
  /** Red channel input black point (0–255). */
  r_black?: Connectable<number>;
  /** Red channel gamma (0.01–10). */
  r_gamma?: Connectable<number>;
  /** Red channel input white point (0–255). */
  r_white?: Connectable<number>;
  /** Green channel input black point (0–255). */
  g_black?: Connectable<number>;
  /** Green channel gamma (0.01–10). */
  g_gamma?: Connectable<number>;
  /** Green channel input white point (0–255). */
  g_white?: Connectable<number>;
  /** Blue channel input black point (0–255). */
  b_black?: Connectable<number>;
  /** Blue channel gamma (0.01–10). */
  b_gamma?: Connectable<number>;
  /** Blue channel input white point (0–255). */
  b_white?: Connectable<number>;
};

export interface LevelsOutputs {
  output: ImageRef;
}

/**
 * Adjust input black point, gamma, and white point per RGB channel.
 * image, levels, color, tone, curves
 */
export function levels(inputs: LevelsInputs, options?: NodeOptions): NodeWithOutputs<LevelsOutputs, "output"> {
  return createNode("nodetool.image.Levels", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Compositor — nodetool.image.Compositor
export type CompositorInputs = {
  /** Per-layer state (positional): { opacity, blend_mode, visible, transform }. */
  layers?: Connectable<unknown[]>;
  /** Composite canvas width in pixels. 0 → use the first visible layer's width. */
  canvas_width?: Connectable<number>;
  /** Composite canvas height in pixels. 0 → use the first visible layer's height. */
  canvas_height?: Connectable<number>;
  [name: string]: unknown;
};

export interface CompositorOutputs {
  output: ImageRef;
}

/**
 * Composite multiple image layers with per-layer opacity and blend mode.
 * image, compositor, blend, layers, mask
 */
export function compositor(inputs: CompositorInputs, options?: NodeOptions): NodeWithOutputs<CompositorOutputs, "output"> {
  return createNode("nodetool.image.Compositor", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Load Image File — nodetool.image.LoadImageFile
export type LoadImageFileInputs = {
  /** Path to the image file to read */
  path?: Connectable<string>;
};

export interface LoadImageFileOutputs {
  output: ImageRef;
}

/**
 * Read an image file from disk.
 * image, input, load, file
 */
export function loadImageFile(inputs: LoadImageFileInputs, options?: NodeOptions): NodeWithOutputs<LoadImageFileOutputs, "output"> {
  return createNode("nodetool.image.LoadImageFile", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Load Image Folder — nodetool.image.LoadImageFolder
export type LoadImageFolderInputs = {
  /** Folder to scan for images */
  folder?: Connectable<string>;
  /** Include images in subfolders */
  include_subdirectories?: Connectable<boolean>;
  /** Image file extensions to include */
  extensions?: Connectable<string[]>;
  /** Pattern to match image files */
  pattern?: Connectable<string>;
};

export interface LoadImageFolderOutputs {
  image: ImageRef;
  path: string;
  images: any[];
}

/**
 * Load all images from a folder, optionally including subfolders.
 * image, load, folder, files
 */
export function loadImageFolder(inputs: LoadImageFolderInputs, options?: NodeOptions): NodeWithOutputs<LoadImageFolderOutputs> {
  return createNode("nodetool.image.LoadImageFolder", inputs, { id: options?.id, outputNames: ["image", "path", "images"], outputTypes: {"image":"image","path":"str","images":"list"}, streaming: true, inputMode: "buffered", outputCorrelation: {"image":{"kind":"iteration","source":"__execution__","group":"items"},"path":{"kind":"iteration","source":"__execution__","group":"items"},"images":{"kind":"single","source":"__execution__"}} });
}

// Load Image Assets — nodetool.image.LoadImageAssets
export type LoadImageAssetsInputs = {
  /** The asset folder to load the images from. */
  folder?: Connectable<FolderRef>;
};

export interface LoadImageAssetsOutputs {
  image: ImageRef;
  name: string;
  images: any[];
}

/**
 * Load images from an asset folder.
 * load, image, file, import
 */
export function loadImageAssets(inputs: LoadImageAssetsInputs, options?: NodeOptions): NodeWithOutputs<LoadImageAssetsOutputs> {
  return createNode("nodetool.image.LoadImageAssets", inputs, { id: options?.id, outputNames: ["image", "name", "images"], outputTypes: {"image":"image","name":"str","images":"list"}, streaming: true, inputMode: "buffered", outputCorrelation: {"image":{"kind":"iteration","source":"__execution__","group":"items"},"name":{"kind":"iteration","source":"__execution__","group":"items"},"images":{"kind":"single","source":"__execution__"}} });
}

// Save Image — nodetool.image.SaveImage
export type SaveImageInputs = {
  /** The image to save */
  image: Connectable<ImageRef>;
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: Connectable<boolean>;
  /** Folder where the file will be saved */
  folder?: Connectable<string>;
  /**
   * The name of the image file.
   * You can use time and date variables to create unique names:
   * %Y - Year
   * %m - Month
   * %d - Day
   * %H - Hour
   * %M - Minute
   * %S - Second
   */
  filename?: Connectable<string>;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: Connectable<boolean>;
};

export interface SaveImageOutputs {
  output: ImageRef;
  path: string;
}

/**
 * Save an image into the project folder, or to a folder on disk.
 * image, output, save, file, asset
 */
export function saveImage(inputs: SaveImageInputs, options?: NodeOptions): NodeWithOutputs<SaveImageOutputs> {
  return createNode("nodetool.image.SaveImage", inputs, { id: options?.id, outputNames: ["output", "path"], outputTypes: {"output":"image","path":"str"} });
}

// Get Metadata — nodetool.image.GetMetadata
export type GetMetadataInputs = {
  /** The input image. */
  image: Connectable<ImageRef>;
};

export interface GetMetadataOutputs {
  format: string;
  mode: string;
  width: number;
  height: number;
  channels: number;
}

/**
 * Get metadata about the input image.
 * metadata, properties, analysis, information
 */
export function getMetadata(inputs: GetMetadataInputs, options?: NodeOptions): NodeWithOutputs<GetMetadataOutputs> {
  return createNode("nodetool.image.GetMetadata", inputs, { id: options?.id, outputNames: ["format", "mode", "width", "height", "channels"], outputTypes: {"format":"str","mode":"str","width":"int","height":"int","channels":"int"} });
}

// Batch To List — nodetool.image.BatchToList
export type BatchToListInputs = {
  /** The batch of images to convert. */
  batch: Connectable<ImageRef>;
};

export interface BatchToListOutputs {
  output: ImageRef[];
}

/**
 * Convert an image batch to a list of image references.
 * batch, list, images, processing
 */
export function batchToList(inputs: BatchToListInputs, options?: NodeOptions): NodeWithOutputs<BatchToListOutputs, "output"> {
  return createNode("nodetool.image.BatchToList", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[image]"}, defaultOutput: "output" });
}

// Images To List — nodetool.image.ImagesToList
export type ImagesToListInputs = {
  [name: string]: unknown;
};

export interface ImagesToListOutputs {
  output: ImageRef[];
}

/**
 * Convert all dynamic properties to a list of image references.
 * list, images, processing
 */
export function imagesToList(inputs?: ImagesToListInputs, options?: NodeOptions): NodeWithOutputs<ImagesToListOutputs, "output"> {
  return createNode("nodetool.image.ImagesToList", inputs ?? {}, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[image]"}, defaultOutput: "output" });
}

// Painter — nodetool.image.Painter
export type PainterInputs = {
  /** Source image painted on (passed through to output). */
  image?: Connectable<ImageRef>;
  /** Base64-encoded PNG of the painted alpha mask. Managed by the UI. */
  mask_data?: Connectable<string>;
  /** Width of the paint canvas in pixels. Overwritten by the source image's width when an image is set. */
  canvas_width?: Connectable<number>;
  /** Height of the paint canvas in pixels. Overwritten by the source image's height when an image is set. */
  canvas_height?: Connectable<number>;
};

export interface PainterOutputs {
  mask: ImageRef;
  image: ImageRef;
}

/**
 * Paint an alpha mask on top of an image and output the mask.
 * image, painter, mask, brush, paint
 */
export function painter(inputs: PainterInputs, options?: NodeOptions): NodeWithOutputs<PainterOutputs> {
  return createNode("nodetool.image.Painter", inputs, { id: options?.id, outputNames: ["mask", "image"], outputTypes: {"mask":"image","image":"image"} });
}

// Text To Image — nodetool.image.TextToImage
export type TextToImageInputs = {
  /** The image generation model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** Text prompt describing the desired image */
  prompt?: Connectable<string>;
  /** Text prompt describing what to avoid in the image */
  negative_prompt?: Connectable<string>;
  /** Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt */
  entities?: Connectable<Entity[]>;
  /** Aspect ratio of the generated image */
  aspect_ratio?: Connectable<string>;
  /** Output resolution (short edge in pixels) */
  resolution?: Connectable<string>;
};

export interface TextToImageOutputs {
  output: ImageRef;
}

/**
 * Generate images from text prompts using any supported image provider. Automatically routes to the appropriate backend (HuggingFace, FAL, MLX).
 * image, generation, AI, text-to-image, t2i
 */
export function textToImage(inputs: TextToImageInputs, options?: NodeOptions): NodeWithOutputs<TextToImageOutputs, "output"> {
  return createNode("nodetool.image.TextToImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Image To Image — nodetool.image.ImageToImage
export type ImageToImageInputs = {
  /** The image generation model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** Input image(s) to transform. The first image is the primary subject; additional images are used as references by providers that support multi-image editing. */
  image?: Connectable<ImageRef[]>;
  /** Text prompt describing the desired transformation */
  prompt?: Connectable<string>;
  /** Text prompt describing what to avoid */
  negative_prompt?: Connectable<string>;
  /** Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt and whose reference images are appended to the input images */
  entities?: Connectable<Entity[]>;
  /** How much to transform the input image (subtle = minor edit, strong = major edit) */
  strength?: Connectable<number>;
  /** Aspect ratio of the output image */
  aspect_ratio?: Connectable<string>;
  /** Output resolution (short edge in pixels) */
  resolution?: Connectable<string>;
  /** Scheduler to use (provider-specific) */
  scheduler?: Connectable<string>;
};

export interface ImageToImageOutputs {
  output: ImageRef;
}

/**
 * Transform images using text prompts with any supported image provider. Automatically routes to the appropriate backend (HuggingFace, FAL, MLX).
 * image, transformation, AI, image-to-image, i2i
 */
export function imageToImage(inputs: ImageToImageInputs, options?: NodeOptions): NodeWithOutputs<ImageToImageOutputs, "output"> {
  return createNode("nodetool.image.ImageToImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Upscale Image — nodetool.image.Upscale
export type UpscaleInputs = {
  /** The upscaling model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** Input image to upscale */
  image: Connectable<ImageRef>;
  /** Target magnification factor */
  scale?: Connectable<number>;
  /** Optional guidance prompt for creative upscalers */
  prompt?: Connectable<string>;
};

export interface UpscaleOutputs {
  output: ImageRef;
}

/**
 * Increase the resolution and detail of an image using any supported upscaling provider.
 * image, upscale, super-resolution, enhance, AI
 */
export function upscale(inputs: UpscaleInputs, options?: NodeOptions): NodeWithOutputs<UpscaleOutputs, "output"> {
  return createNode("nodetool.image.Upscale", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Remove Background — nodetool.image.RemoveBackground
export type RemoveBackgroundInputs = {
  /** The background-removal model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** Input image to remove the background from */
  image: Connectable<ImageRef>;
};

export interface RemoveBackgroundOutputs {
  output: ImageRef;
}

/**
 * Remove the background from an image, returning a cutout with transparency.
 * image, background, remove, matte, cutout, AI
 */
export function removeBackground(inputs: RemoveBackgroundInputs, options?: NodeOptions): NodeWithOutputs<RemoveBackgroundOutputs, "output"> {
  return createNode("nodetool.image.RemoveBackground", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Estimate Depth — nodetool.image.EstimateDepth
export type EstimateDepthInputs = {
  /** The depth-estimation model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** Input image to estimate depth from */
  image: Connectable<ImageRef>;
};

export interface EstimateDepthOutputs {
  output: ImageRef;
}

/**
 * Estimate a depth map from an image. Brighter pixels are nearer to the camera.
 * image, depth, depth map, 3D, estimation, AI
 */
export function estimateDepth(inputs: EstimateDepthInputs, options?: NodeOptions): NodeWithOutputs<EstimateDepthOutputs, "output"> {
  return createNode("nodetool.image.EstimateDepth", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Relight Image — nodetool.image.Relight
export type RelightInputs = {
  /** The image-editing or dedicated relighting model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** Input image to relight */
  image: Connectable<ImageRef>;
  /** Description of the desired lighting */
  prompt?: Connectable<string>;
  /** Text prompt describing what to avoid */
  negative_prompt?: Connectable<string>;
};

export interface RelightOutputs {
  output: ImageRef;
}

/**
 * Re-light a subject according to a text prompt using any supported image-editing model.
 * image, relight, lighting, AI, image-to-image
 */
export function relight(inputs: RelightInputs, options?: NodeOptions): NodeWithOutputs<RelightOutputs, "output"> {
  return createNode("nodetool.image.Relight", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Vectorize Image — nodetool.image.Vectorize
export type VectorizeInputs = {
  /** The vectorization model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** Input image to vectorize */
  image: Connectable<ImageRef>;
};

export interface VectorizeOutputs {
  output: any;
}

/**
 * Convert a raster image into a scalable vector (SVG) using any supported vectorization provider.
 * image, vector, svg, vectorize, trace, AI
 */
export function vectorize(inputs: VectorizeInputs, options?: NodeOptions): NodeWithOutputs<VectorizeOutputs, "output"> {
  return createNode("nodetool.image.Vectorize", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"svg_element"}, defaultOutput: "output" });
}

// Segment Image — nodetool.image.Segment
export type SegmentInputs = {
  /** The segmentation model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** Input image to segment */
  image: Connectable<ImageRef>;
  /** The object to find, e.g. "the red car". Most models need this: a concept-driven model such as SAM 3.1 segments nothing without it, and ignores points and boxes. Leave it empty only for a model that finds objects on its own, such as fal-ai/sam2/auto-segment. */
  prompt?: Connectable<string>;
  /** Clicks that point at one object, in source-image pixels: {x, y, include}. `include: false` marks a point that is NOT part of it. */
  points?: Connectable<Record<string, unknown>[]>;
  /** A rectangle around one object, in source-image pixels: {x, y, width, height} */
  box?: Connectable<Record<string, unknown>>;
  /** Upper bound on how many masks to return */
  max_masks?: Connectable<number>;
  /** Drop masks the model scores below this (0 = keep every mask) */
  min_confidence?: Connectable<number>;
};

export interface SegmentOutputs {
  masks: ImageRef[];
  labels: string[];
  scores: number[];
}

/**
 * Find objects in an image and return one mask per object, using any supported segmentation provider.
 * image, segment, mask, sam, cutout, AI
 */
export function segment(inputs: SegmentInputs, options?: NodeOptions): NodeWithOutputs<SegmentOutputs> {
  return createNode("nodetool.image.Segment", inputs, { id: options?.id, outputNames: ["masks", "labels", "scores"], outputTypes: {"masks":"list[image]","labels":"list[str]","scores":"list[float]"} });
}

// Generate Layered SVG — nodetool.image.GenerateLayeredSvg
export type GenerateLayeredSvgInputs = {
  /** The SVG layering model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** What the SVG should show */
  prompt?: Connectable<string>;
  /** Optional images the design should follow */
  images?: Connectable<ImageRef[]>;
  /** Aspect ratio of the SVG canvas */
  aspect_ratio?: Connectable<string>;
  /** Size tier of the canvas and the embedded images */
  resolution?: Connectable<string>;
};

export interface GenerateLayeredSvgOutputs {
  output: any;
  preview: ImageRef;
  description: string;
}

/**
 * Generate an editable SVG with separate layers, live text and embedded images from a prompt, using any model with the SVG layering task.
 * image, svg, vector, layers, illustration, AI
 */
export function generateLayeredSvg(inputs: GenerateLayeredSvgInputs, options?: NodeOptions): NodeWithOutputs<GenerateLayeredSvgOutputs> {
  return createNode("nodetool.image.GenerateLayeredSvg", inputs, { id: options?.id, outputNames: ["output", "preview", "description"], outputTypes: {"output":"svg_element","preview":"image","description":"str"} });
}

// Video To Image — nodetool.image.VideoToImage
export type VideoToImageInputs = {
  /** The video-to-image model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** The video to read */
  video: Connectable<VideoRef>;
  /** The image to make from the video */
  prompt?: Connectable<string>;
  /** Optional images to guide the style or subject */
  images?: Connectable<ImageRef[]>;
  /** Aspect ratio of the output image */
  aspect_ratio?: Connectable<string>;
  /** Output resolution (short edge in pixels) */
  resolution?: Connectable<string>;
};

export interface VideoToImageOutputs {
  output: ImageRef;
}

/**
 * Make an image from what happens in a video, such as a key moment, a storyboard or a poster, using any model with the video-to-image task.
 * image, video, video-to-image, frame, storyboard, thumbnail, AI
 */
export function videoToImage(inputs: VideoToImageInputs, options?: NodeOptions): NodeWithOutputs<VideoToImageOutputs, "output"> {
  return createNode("nodetool.image.VideoToImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Decompose Layers — nodetool.image.DecomposeLayers
export type DecomposeLayersInputs = {
  /** The layer decomposition model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** The image to split */
  image: Connectable<ImageRef>;
  /** Optional names of the layers to extract, bottom to top, such as background, person, text. Overrides the layer count. */
  layers?: Connectable<string[]>;
  /** How many layers to make when no names are given */
  num_layers?: Connectable<number>;
  /** Optional extra instructions */
  prompt?: Connectable<string>;
};

export interface DecomposeLayersOutputs {
  layers: ImageRef[];
}

/**
 * Split an image into full-canvas layers, background first, each later layer on transparency, using any model with the layer decomposition task.
 * image, layers, decomposition, separate, psd, AI
 */
export function decomposeLayers(inputs: DecomposeLayersInputs, options?: NodeOptions): NodeWithOutputs<DecomposeLayersOutputs, "layers"> {
  return createNode("nodetool.image.DecomposeLayers", inputs, { id: options?.id, outputNames: ["layers"], outputTypes: {"layers":"list[image]"}, defaultOutput: "layers" });
}

// Perception Map — nodetool.image.PerceptionMap
export type PerceptionMapInputs = {
  /** The dense perception model to use */
  model?: Connectable<ModelRef<"image_model">>;
  /** The image to analyse */
  image: Connectable<ImageRef>;
  /** Metric depth (distance from the camera), surface normals (RGB = xyz) or instance segmentation (one color per object) */
  task?: Connectable<"metric_depth" | "surface_normals" | "instance_segmentation">;
  /** For instance segmentation, the kind of object to label, such as car */
  target?: Connectable<string>;
  /** Optional extra instructions */
  prompt?: Connectable<string>;
};

export interface PerceptionMapOutputs {
  output: ImageRef;
  description: string;
}

/**
 * Read a per-pixel map off an image: metric depth, surface normals or an instance segmentation map, using any model with the dense perception task.
 * image, depth, normals, normal map, instance segmentation, perception, AI
 */
export function perceptionMap(inputs: PerceptionMapInputs, options?: NodeOptions): NodeWithOutputs<PerceptionMapOutputs> {
  return createNode("nodetool.image.PerceptionMap", inputs, { id: options?.id, outputNames: ["output", "description"], outputTypes: {"output":"image","description":"str"} });
}
