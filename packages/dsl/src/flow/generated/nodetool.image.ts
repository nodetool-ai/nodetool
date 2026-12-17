// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ImageRef, VideoRef, FolderRef, Entity, ModelRef } from "../../types.js";

// Paste — nodetool.image.Paste
export type PasteInputs = {
  /** The image to paste into. */
  image: ImageRef;
  /** The image to paste. */
  paste: ImageRef;
  /** The left coordinate. */
  left?: number;
  /** The top coordinate. */
  top?: number;
};

export interface PasteOutputs {
  output: ImageRef;
}

/**
 * Paste one image onto another at specified coordinates.
 * paste, composite, positioning, overlay
 */
export function paste(inputs: PasteInputs): Promise<PasteOutputs> {
  return callNode<PasteOutputs>("nodetool.image.Paste", inputs);
}

// Scale — nodetool.image.Scale
export type ScaleInputs = {
  /** The image to scale. */
  image: ImageRef;
  /** The scale factor. */
  scale?: number;
};

export interface ScaleOutputs {
  output: ImageRef;
}

/**
 * Deprecated — use Resize Image (nodetool.image.ResizeImage) instead.
 * Enlarge or shrink an image by a scale factor.
 *     image, resize, scale
 */
export function scale(inputs: ScaleInputs): Promise<ScaleOutputs> {
  return callNode<ScaleOutputs>("nodetool.image.Scale", inputs);
}

// Resize Image — nodetool.image.ResizeImage
export type ResizeImageInputs = {
  /** The image to resize. */
  image: ImageRef;
  /** Scale multiplies pixel size; Dimensions sets exact W×H; Fit preserves aspect inside a box. */
  mode?: "scale" | "dimensions" | "fit";
  /** Scale factor (scale mode). */
  scale?: number;
  /** Target width (dimensions / fit modes). Use 0 in dimensions mode to preserve aspect on this axis. */
  width?: number;
  /** Target height (dimensions / fit modes). Use 0 in dimensions mode to preserve aspect on this axis. */
  height?: number;
};

export interface ResizeImageOutputs {
  output: ImageRef;
}

/**
 * Scale, set exact dimensions, or fit inside a box. In dimensions mode, set width or height to 0 to preserve that axis.
 * image, resize, scale, fit, dimensions
 */
export function resizeImage(inputs: ResizeImageInputs): Promise<ResizeImageOutputs> {
  return callNode<ResizeImageOutputs>("nodetool.image.ResizeImage", inputs);
}

// Resize — nodetool.image.Resize
export type ResizeInputs = {
  /** The image to resize. */
  image: ImageRef;
  /** The target width. */
  width?: number;
  /** The target height. */
  height?: number;
};

export interface ResizeOutputs {
  output: ImageRef;
}

/**
 * Deprecated — use Resize Image (nodetool.image.ResizeImage) instead.
 * Change image dimensions to specified width and height.
 *     image, resize
 */
export function resize(inputs: ResizeInputs): Promise<ResizeOutputs> {
  return callNode<ResizeOutputs>("nodetool.image.Resize", inputs);
}

// Canvas Resize — nodetool.image.CanvasResize
export type CanvasResizeInputs = {
  /** The image to place on the expanded canvas. */
  image: ImageRef;
  /** How to resize the canvas. */
  mode?: "fixed" | "scale" | "padding";
  /** Where to place the original image on the new canvas (fixed/scale modes). */
  anchor?: "top-left" | "top" | "top-right" | "left" | "center" | "right" | "bottom-left" | "bottom" | "bottom-right";
  /** Target canvas width (fixed mode). */
  width?: number;
  /** Target canvas height (fixed mode). */
  height?: number;
  /** Canvas scale factor relative to the source image. */
  scale?: number;
  /** Whether padding values are pixels or percent of source size. */
  padding_unit?: "px" | "percent";
  /** Padding above the image. */
  top?: number;
  /** Padding below the image. */
  bottom?: number;
  /** Padding to the left of the image. */
  left?: number;
  /** Padding to the right of the image. */
  right?: number;
  /** Background color for the expanded canvas area. */
  color?: unknown;
};

export interface CanvasResizeOutputs {
  output: ImageRef;
}

/**
 * Expand the canvas around an image without scaling its pixels.
 * canvas, resize, pad, outpaint, expand, anchor
 */
export function canvasResize(inputs: CanvasResizeInputs): Promise<CanvasResizeOutputs> {
  return callNode<CanvasResizeOutputs>("nodetool.image.CanvasResize", inputs);
}

// Crop — nodetool.image.Crop
export type CropInputs = {
  /** The image to crop. */
  image: ImageRef;
  /** The left coordinate. */
  left?: number;
  /** The top coordinate. */
  top?: number;
  /** The right coordinate. */
  right?: number;
  /** The bottom coordinate. */
  bottom?: number;
};

export interface CropOutputs {
  output: ImageRef;
}

/**
 * Crop an image to specified coordinates.
 * image, crop
 */
export function crop(inputs: CropInputs): Promise<CropOutputs> {
  return callNode<CropOutputs>("nodetool.image.Crop", inputs);
}

// Fit — nodetool.image.Fit
export type FitInputs = {
  /** The image to fit. */
  image: ImageRef;
  /** Width to fit to. */
  width?: number;
  /** Height to fit to. */
  height?: number;
};

export interface FitOutputs {
  output: ImageRef;
}

/**
 * Deprecated — use Resize Image (nodetool.image.ResizeImage) instead.
 * Resize an image to fit within specified dimensions while preserving aspect ratio.
 *     image, resize, fit
 */
export function fit(inputs: FitInputs): Promise<FitOutputs> {
  return callNode<FitOutputs>("nodetool.image.Fit", inputs);
}

// Rotate & Flip — nodetool.image.RotateAndFlip
export type RotateAndFlipInputs = {
  /** The image to rotate and flip. */
  image: ImageRef;
  /** Rotation angle in degrees (clockwise). */
  angle?: number;
  /** Mirror left/right. */
  flip_horizontal?: boolean;
  /** Mirror top/bottom. */
  flip_vertical?: boolean;
};

export interface RotateAndFlipOutputs {
  output: ImageRef;
}

/**
 * Rotate and/or flip an image in a single step.
 * image, rotate, flip, mirror, orientation, transform
 */
export function rotateAndFlip(inputs: RotateAndFlipInputs): Promise<RotateAndFlipOutputs> {
  return callNode<RotateAndFlipOutputs>("nodetool.image.RotateAndFlip", inputs);
}

// Channels — nodetool.image.Channels
export type ChannelsInputs = {
  /** The image to extract a channel from. */
  image: ImageRef;
  /** Which channel to extract. */
  channel?: string;
};

export interface ChannelsOutputs {
  output: ImageRef;
}

/**
 * Extract a single channel from an image as a grayscale preview.
 * image, channel, red, green, blue, alpha, luminance
 */
export function channels(inputs: ChannelsInputs): Promise<ChannelsOutputs> {
  return callNode<ChannelsOutputs>("nodetool.image.Channels", inputs);
}

// Blur — nodetool.image.Blur
export type BlurInputs = {
  /** The image to blur. */
  image: ImageRef;
  /** Blur algorithm: gaussian (smooth), box (boxcar), motion (horizontal streak). */
  blur_type?: string;
  /** Blur amount (0 = none, 100 = max). */
  size?: number;
};

export interface BlurOutputs {
  output: ImageRef;
}

/**
 * Blur an image — Box, Gaussian, or horizontal Motion variants.
 * image, blur, gaussian, box, motion, filter
 */
export function blur(inputs: BlurInputs): Promise<BlurOutputs> {
  return callNode<BlurOutputs>("nodetool.image.Blur", inputs);
}

// Levels — nodetool.image.Levels
export type LevelsInputs = {
  /** The image to adjust. */
  image: ImageRef;
  /** Red channel input black point (0–255). */
  r_black?: number;
  /** Red channel gamma (0.01–10). */
  r_gamma?: number;
  /** Red channel input white point (0–255). */
  r_white?: number;
  /** Green channel input black point (0–255). */
  g_black?: number;
  /** Green channel gamma (0.01–10). */
  g_gamma?: number;
  /** Green channel input white point (0–255). */
  g_white?: number;
  /** Blue channel input black point (0–255). */
  b_black?: number;
  /** Blue channel gamma (0.01–10). */
  b_gamma?: number;
  /** Blue channel input white point (0–255). */
  b_white?: number;
};

export interface LevelsOutputs {
  output: ImageRef;
}

/**
 * Adjust input black point, gamma, and white point per RGB channel.
 * image, levels, color, tone, curves
 */
export function levels(inputs: LevelsInputs): Promise<LevelsOutputs> {
  return callNode<LevelsOutputs>("nodetool.image.Levels", inputs);
}

// Compositor — nodetool.image.Compositor
export type CompositorInputs = {
  /** Per-layer state (positional): { opacity, blend_mode, visible, transform }. */
  layers?: unknown[];
  /** Composite canvas width in pixels. 0 → use the first visible layer's width. */
  canvas_width?: number;
  /** Composite canvas height in pixels. 0 → use the first visible layer's height. */
  canvas_height?: number;
};

export interface CompositorOutputs {
  output: ImageRef;
}

/**
 * Composite multiple image layers with per-layer opacity and blend mode.
 * image, compositor, blend, layers, mask
 */
export function compositor(inputs: CompositorInputs): Promise<CompositorOutputs> {
  return callNode<CompositorOutputs>("nodetool.image.Compositor", inputs);
}

// Load Image File — nodetool.image.LoadImageFile
export type LoadImageFileInputs = {
  /** Path to the image file to read */
  path?: string;
};

export interface LoadImageFileOutputs {
  output: ImageRef;
}

/**
 * Read an image file from disk.
 * image, input, load, file
 */
export function loadImageFile(inputs: LoadImageFileInputs): Promise<LoadImageFileOutputs> {
  return callNode<LoadImageFileOutputs>("nodetool.image.LoadImageFile", inputs);
}

// Load Image Folder — nodetool.image.LoadImageFolder
export type LoadImageFolderInputs = {
  /** Folder to scan for images */
  folder?: string;
  /** Include images in subfolders */
  include_subdirectories?: boolean;
  /** Image file extensions to include */
  extensions?: string[];
  /** Pattern to match image files */
  pattern?: string;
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
export function loadImageFolder(inputs: LoadImageFolderInputs): Promise<LoadImageFolderOutputs> {
  return callNode<LoadImageFolderOutputs>("nodetool.image.LoadImageFolder", inputs);
}

loadImageFolder.stream = function (inputs: LoadImageFolderInputs): AsyncIterable<Partial<LoadImageFolderOutputs>> {
  return streamNode<Partial<LoadImageFolderOutputs>>("nodetool.image.LoadImageFolder", inputs);
};

// Load Image Assets — nodetool.image.LoadImageAssets
export type LoadImageAssetsInputs = {
  /** The asset folder to load the images from. */
  folder?: FolderRef;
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
export function loadImageAssets(inputs: LoadImageAssetsInputs): Promise<LoadImageAssetsOutputs> {
  return callNode<LoadImageAssetsOutputs>("nodetool.image.LoadImageAssets", inputs);
}

loadImageAssets.stream = function (inputs: LoadImageAssetsInputs): AsyncIterable<Partial<LoadImageAssetsOutputs>> {
  return streamNode<Partial<LoadImageAssetsOutputs>>("nodetool.image.LoadImageAssets", inputs);
};

// Save Image — nodetool.image.SaveImage
export type SaveImageInputs = {
  /** The image to save */
  image: ImageRef;
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: boolean;
  /** Folder where the file will be saved */
  folder?: string;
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
  filename?: string;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: boolean;
};

export interface SaveImageOutputs {
  output: ImageRef;
  path: string;
}

/**
 * Save an image into the project folder, or to a folder on disk.
 * image, output, save, file, asset
 */
export function saveImage(inputs: SaveImageInputs): Promise<SaveImageOutputs> {
  return callNode<SaveImageOutputs>("nodetool.image.SaveImage", inputs);
}

// Get Metadata — nodetool.image.GetMetadata
export type GetMetadataInputs = {
  /** The input image. */
  image: ImageRef;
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
export function getMetadata(inputs: GetMetadataInputs): Promise<GetMetadataOutputs> {
  return callNode<GetMetadataOutputs>("nodetool.image.GetMetadata", inputs);
}

// Batch To List — nodetool.image.BatchToList
export type BatchToListInputs = {
  /** The batch of images to convert. */
  batch: ImageRef;
};

export interface BatchToListOutputs {
  output: ImageRef[];
}

/**
 * Convert an image batch to a list of image references.
 * batch, list, images, processing
 */
export function batchToList(inputs: BatchToListInputs): Promise<BatchToListOutputs> {
  return callNode<BatchToListOutputs>("nodetool.image.BatchToList", inputs);
}

// Images To List — nodetool.image.ImagesToList
export type ImagesToListInputs = {
};

export interface ImagesToListOutputs {
  output: ImageRef[];
}

/**
 * Convert all dynamic properties to a list of image references.
 * list, images, processing
 */
export function imagesToList(inputs?: ImagesToListInputs): Promise<ImagesToListOutputs> {
  return callNode<ImagesToListOutputs>("nodetool.image.ImagesToList", inputs ?? {});
}

// Painter — nodetool.image.Painter
export type PainterInputs = {
  /** Source image painted on (passed through to output). */
  image?: ImageRef;
  /** Base64-encoded PNG of the painted alpha mask. Managed by the UI. */
  mask_data?: string;
  /** Width of the paint canvas in pixels. Overwritten by the source image's width when an image is set. */
  canvas_width?: number;
  /** Height of the paint canvas in pixels. Overwritten by the source image's height when an image is set. */
  canvas_height?: number;
};

export interface PainterOutputs {
  mask: ImageRef;
  image: ImageRef;
}

/**
 * Paint an alpha mask on top of an image and output the mask.
 * image, painter, mask, brush, paint
 */
export function painter(inputs: PainterInputs): Promise<PainterOutputs> {
  return callNode<PainterOutputs>("nodetool.image.Painter", inputs);
}

// Text To Image — nodetool.image.TextToImage
export type TextToImageInputs = {
  /** The image generation model to use */
  model?: ModelRef<"image_model">;
  /** Text prompt describing the desired image */
  prompt?: string;
  /** Text prompt describing what to avoid in the image */
  negative_prompt?: string;
  /** Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt */
  entities?: Entity[];
  /** Aspect ratio of the generated image */
  aspect_ratio?: string;
  /** Output resolution (short edge in pixels) */
  resolution?: string;
};

export interface TextToImageOutputs {
  output: ImageRef;
}

/**
 * Generate images from text prompts using any supported image provider. Automatically routes to the appropriate backend (HuggingFace, FAL, MLX).
 * image, generation, AI, text-to-image, t2i
 */
export function textToImage(inputs: TextToImageInputs): Promise<TextToImageOutputs> {
  return callNode<TextToImageOutputs>("nodetool.image.TextToImage", inputs);
}

// Image To Image — nodetool.image.ImageToImage
export type ImageToImageInputs = {
  /** The image generation model to use */
  model?: ModelRef<"image_model">;
  /** Input image(s) to transform. The first image is the primary subject; additional images are used as references by providers that support multi-image editing. */
  image?: ImageRef[];
  /** Text prompt describing the desired transformation */
  prompt?: string;
  /** Text prompt describing what to avoid */
  negative_prompt?: string;
  /** Consistency entities (characters, styles, locations) whose descriptors are injected into the prompt and whose reference images are appended to the input images */
  entities?: Entity[];
  /** How much to transform the input image (subtle = minor edit, strong = major edit) */
  strength?: number;
  /** Aspect ratio of the output image */
  aspect_ratio?: string;
  /** Output resolution (short edge in pixels) */
  resolution?: string;
  /** Scheduler to use (provider-specific) */
  scheduler?: string;
};

export interface ImageToImageOutputs {
  output: ImageRef;
}

/**
 * Transform images using text prompts with any supported image provider. Automatically routes to the appropriate backend (HuggingFace, FAL, MLX).
 * image, transformation, AI, image-to-image, i2i
 */
export function imageToImage(inputs: ImageToImageInputs): Promise<ImageToImageOutputs> {
  return callNode<ImageToImageOutputs>("nodetool.image.ImageToImage", inputs);
}

// Upscale Image — nodetool.image.Upscale
export type UpscaleInputs = {
  /** The upscaling model to use */
  model?: ModelRef<"image_model">;
  /** Input image to upscale */
  image: ImageRef;
  /** Target magnification factor */
  scale?: number;
  /** Optional guidance prompt for creative upscalers */
  prompt?: string;
};

export interface UpscaleOutputs {
  output: ImageRef;
}

/**
 * Increase the resolution and detail of an image using any supported upscaling provider.
 * image, upscale, super-resolution, enhance, AI
 */
export function upscale(inputs: UpscaleInputs): Promise<UpscaleOutputs> {
  return callNode<UpscaleOutputs>("nodetool.image.Upscale", inputs);
}

// Remove Background — nodetool.image.RemoveBackground
export type RemoveBackgroundInputs = {
  /** The background-removal model to use */
  model?: ModelRef<"image_model">;
  /** Input image to remove the background from */
  image: ImageRef;
};

export interface RemoveBackgroundOutputs {
  output: ImageRef;
}

/**
 * Remove the background from an image, returning a cutout with transparency.
 * image, background, remove, matte, cutout, AI
 */
export function removeBackground(inputs: RemoveBackgroundInputs): Promise<RemoveBackgroundOutputs> {
  return callNode<RemoveBackgroundOutputs>("nodetool.image.RemoveBackground", inputs);
}

// Estimate Depth — nodetool.image.EstimateDepth
export type EstimateDepthInputs = {
  /** The depth-estimation model to use */
  model?: ModelRef<"image_model">;
  /** Input image to estimate depth from */
  image: ImageRef;
};

export interface EstimateDepthOutputs {
  output: ImageRef;
}

/**
 * Estimate a depth map from an image. Brighter pixels are nearer to the camera.
 * image, depth, depth map, 3D, estimation, AI
 */
export function estimateDepth(inputs: EstimateDepthInputs): Promise<EstimateDepthOutputs> {
  return callNode<EstimateDepthOutputs>("nodetool.image.EstimateDepth", inputs);
}

// Relight Image — nodetool.image.Relight
export type RelightInputs = {
  /** The image-editing or dedicated relighting model to use */
  model?: ModelRef<"image_model">;
  /** Input image to relight */
  image: ImageRef;
  /** Description of the desired lighting */
  prompt?: string;
  /** Text prompt describing what to avoid */
  negative_prompt?: string;
};

export interface RelightOutputs {
  output: ImageRef;
}

/**
 * Re-light a subject according to a text prompt using any supported image-editing model.
 * image, relight, lighting, AI, image-to-image
 */
export function relight(inputs: RelightInputs): Promise<RelightOutputs> {
  return callNode<RelightOutputs>("nodetool.image.Relight", inputs);
}

// Vectorize Image — nodetool.image.Vectorize
export type VectorizeInputs = {
  /** The vectorization model to use */
  model?: ModelRef<"image_model">;
  /** Input image to vectorize */
  image: ImageRef;
};

export interface VectorizeOutputs {
  output: any;
}

/**
 * Convert a raster image into a scalable vector (SVG) using any supported vectorization provider.
 * image, vector, svg, vectorize, trace, AI
 */
export function vectorize(inputs: VectorizeInputs): Promise<VectorizeOutputs> {
  return callNode<VectorizeOutputs>("nodetool.image.Vectorize", inputs);
}

// Segment Image — nodetool.image.Segment
export type SegmentInputs = {
  /** The segmentation model to use */
  model?: ModelRef<"image_model">;
  /** Input image to segment */
  image: ImageRef;
  /** The object to find, e.g. "the red car". Most models need this: a concept-driven model such as SAM 3.1 segments nothing without it, and ignores points and boxes. Leave it empty only for a model that finds objects on its own, such as fal-ai/sam2/auto-segment. */
  prompt?: string;
  /** Clicks that point at one object, in source-image pixels: {x, y, include}. `include: false` marks a point that is NOT part of it. */
  points?: Record<string, unknown>[];
  /** A rectangle around one object, in source-image pixels: {x, y, width, height} */
  box?: Record<string, unknown>;
  /** Upper bound on how many masks to return */
  max_masks?: number;
  /** Drop masks the model scores below this (0 = keep every mask) */
  min_confidence?: number;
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
export function segment(inputs: SegmentInputs): Promise<SegmentOutputs> {
  return callNode<SegmentOutputs>("nodetool.image.Segment", inputs);
}

// Generate Layered SVG — nodetool.image.GenerateLayeredSvg
export type GenerateLayeredSvgInputs = {
  /** The SVG layering model to use */
  model?: ModelRef<"image_model">;
  /** What the SVG should show */
  prompt?: string;
  /** Optional images the design should follow */
  images?: ImageRef[];
  /** Aspect ratio of the SVG canvas */
  aspect_ratio?: string;
  /** Size tier of the canvas and the embedded images */
  resolution?: string;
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
export function generateLayeredSvg(inputs: GenerateLayeredSvgInputs): Promise<GenerateLayeredSvgOutputs> {
  return callNode<GenerateLayeredSvgOutputs>("nodetool.image.GenerateLayeredSvg", inputs);
}

// Video To Image — nodetool.image.VideoToImage
export type VideoToImageInputs = {
  /** The video-to-image model to use */
  model?: ModelRef<"image_model">;
  /** The video to read */
  video: VideoRef;
  /** The image to make from the video */
  prompt?: string;
  /** Optional images to guide the style or subject */
  images?: ImageRef[];
  /** Aspect ratio of the output image */
  aspect_ratio?: string;
  /** Output resolution (short edge in pixels) */
  resolution?: string;
};

export interface VideoToImageOutputs {
  output: ImageRef;
}

/**
 * Make an image from what happens in a video, such as a key moment, a storyboard or a poster, using any model with the video-to-image task.
 * image, video, video-to-image, frame, storyboard, thumbnail, AI
 */
export function videoToImage(inputs: VideoToImageInputs): Promise<VideoToImageOutputs> {
  return callNode<VideoToImageOutputs>("nodetool.image.VideoToImage", inputs);
}

// Decompose Layers — nodetool.image.DecomposeLayers
export type DecomposeLayersInputs = {
  /** The layer decomposition model to use */
  model?: ModelRef<"image_model">;
  /** The image to split */
  image: ImageRef;
  /** Optional names of the layers to extract, bottom to top, such as background, person, text. Overrides the layer count. */
  layers?: string[];
  /** How many layers to make when no names are given */
  num_layers?: number;
  /** Optional extra instructions */
  prompt?: string;
};

export interface DecomposeLayersOutputs {
  layers: ImageRef[];
}

/**
 * Split an image into full-canvas layers, background first, each later layer on transparency, using any model with the layer decomposition task.
 * image, layers, decomposition, separate, psd, AI
 */
export function decomposeLayers(inputs: DecomposeLayersInputs): Promise<DecomposeLayersOutputs> {
  return callNode<DecomposeLayersOutputs>("nodetool.image.DecomposeLayers", inputs);
}

// Perception Map — nodetool.image.PerceptionMap
export type PerceptionMapInputs = {
  /** The dense perception model to use */
  model?: ModelRef<"image_model">;
  /** The image to analyse */
  image: ImageRef;
  /** Metric depth (distance from the camera), surface normals (RGB = xyz) or instance segmentation (one color per object) */
  task?: "metric_depth" | "surface_normals" | "instance_segmentation";
  /** For instance segmentation, the kind of object to label, such as car */
  target?: string;
  /** Optional extra instructions */
  prompt?: string;
};

export interface PerceptionMapOutputs {
  output: ImageRef;
  description: string;
}

/**
 * Read a per-pixel map off an image: metric depth, surface normals or an instance segmentation map, using any model with the dense perception task.
 * image, depth, normals, normal map, instance segmentation, perception, AI
 */
export function perceptionMap(inputs: PerceptionMapInputs): Promise<PerceptionMapOutputs> {
  return callNode<PerceptionMapOutputs>("nodetool.image.PerceptionMap", inputs);
}
