/**
 * Nano Banana 3 on fal (`google/nano-banana-3/*`). The endpoints are not in
 * the generated fal manifest yet, so their request bodies are written here
 * from the schemas at `https://fal.ai/models/google/nano-banana-3/<task>/llms.txt`
 * (read 2026-12-09). Unset fields are left out, so fal applies its defaults.
 */
import type {
  DensePerceptionParams,
  ImageModel,
  ImageThinkingLevel,
  ImageToImageParams,
  LayerDecompositionParams,
  SegmentImageParams,
  SvgLayeringParams,
  TextToImageParams,
  UpscaleImageParams,
  VideoToImageParams
} from "./types.js";

export const FAL_NB3_TEXT_TO_IMAGE = "google/nano-banana-3";
export const FAL_NB3_EDIT = "google/nano-banana-3/edit";
export const FAL_NB3_UPSAMPLE = "google/nano-banana-3/upsample";
export const FAL_NB3_SVG_LAYERING = "google/nano-banana-3/svg-layering";
export const FAL_NB3_VIDEO_TO_IMAGE = "google/nano-banana-3/video-to-image";
export const FAL_NB3_LAYER_DECOMPOSITION =
  "google/nano-banana-3/layer-decomposition";
export const FAL_NB3_SEGMENT = "google/nano-banana-3/segment";
export const FAL_NB3_DENSE_PERCEPTION = "google/nano-banana-3/dense-perception";

const ASPECT_RATIOS = [
  "auto",
  "21:9",
  "16:9",
  "3:2",
  "4:3",
  "5:4",
  "1:1",
  "4:5",
  "3:4",
  "2:3",
  "9:16",
  "4:1",
  "1:4",
  "8:1",
  "1:8"
];
const RESOLUTIONS = ["1K", "2K", "4K", "8K"];

/** One endpoint per task, each listed as its own image model. */
const ENDPOINTS: ReadonlyArray<{
  id: string;
  name: string;
  tasks: string[];
  resolutions: string[];
  aspectRatios?: string[];
}> = [
  {
    id: FAL_NB3_TEXT_TO_IMAGE,
    name: "Nano Banana 3",
    tasks: ["text_to_image"],
    resolutions: RESOLUTIONS,
    aspectRatios: ASPECT_RATIOS
  },
  {
    id: FAL_NB3_EDIT,
    name: "Nano Banana 3 Edit",
    tasks: ["image_to_image", "inpainting"],
    resolutions: RESOLUTIONS,
    aspectRatios: ASPECT_RATIOS
  },
  {
    id: FAL_NB3_UPSAMPLE,
    name: "Nano Banana 3 Upsample",
    tasks: ["upscale_image"],
    resolutions: ["2K", "4K", "8K"]
  },
  {
    id: FAL_NB3_SVG_LAYERING,
    name: "Nano Banana 3 SVG Layering",
    tasks: ["svg_layering"],
    resolutions: RESOLUTIONS,
    aspectRatios: ASPECT_RATIOS
  },
  {
    id: FAL_NB3_VIDEO_TO_IMAGE,
    name: "Nano Banana 3 Video to Image",
    tasks: ["video_to_image"],
    resolutions: RESOLUTIONS,
    aspectRatios: ASPECT_RATIOS
  },
  {
    id: FAL_NB3_LAYER_DECOMPOSITION,
    name: "Nano Banana 3 Layer Decomposition",
    tasks: ["layer_decomposition"],
    resolutions: RESOLUTIONS,
    aspectRatios: ASPECT_RATIOS
  },
  {
    id: FAL_NB3_SEGMENT,
    name: "Nano Banana 3 Segment",
    tasks: ["segment_image"],
    resolutions: RESOLUTIONS,
    aspectRatios: ASPECT_RATIOS
  },
  {
    id: FAL_NB3_DENSE_PERCEPTION,
    name: "Nano Banana 3 Dense Perception",
    tasks: ["dense_perception"],
    resolutions: RESOLUTIONS,
    aspectRatios: ASPECT_RATIOS
  }
];

/** The Nano Banana 3 endpoints as image models. */
export function falNanoBanana3Models(): ImageModel[] {
  return ENDPOINTS.map((e) => {
    const model: ImageModel = {
      id: e.id,
      name: e.name,
      provider: "fal_ai",
      supportedTasks: [...e.tasks],
      resolutions: [...e.resolutions]
    };
    if (e.aspectRatios) model.aspectRatios = [...e.aspectRatios];
    return model;
  });
}

export function isFalNanoBanana3(modelId: string): boolean {
  return ENDPOINTS.some((e) => e.id === modelId);
}

/** Throw unless `modelId` is the Nano Banana 3 endpoint for `task`. */
export function requireFalNanoBanana3(
  modelId: string,
  endpoint: string,
  task: string
): void {
  if (modelId !== endpoint) {
    throw new Error(
      `fal model ${modelId} does not support ${task}. Use ${endpoint}.`
    );
  }
}

/** Copy the set fields of `fields` into a request body. */
function body(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

function seedOf(seed: number | null | undefined): number | undefined {
  return seed != null && seed >= 0 ? Math.trunc(seed) : undefined;
}

/** The generation fields most Nano Banana 3 endpoints share. */
function generationFields(params: {
  aspectRatio?: string | null;
  resolution?: string | null;
  thinkingLevel?: ImageThinkingLevel | null;
  seed?: number | null;
}): Record<string, unknown> {
  return {
    aspect_ratio: params.aspectRatio,
    resolution: params.resolution,
    thinking_level: params.thinkingLevel,
    seed: seedOf(params.seed)
  };
}

export function falNb3TextToImageInput(
  params: TextToImageParams
): Record<string, unknown> {
  return body({
    prompt: params.prompt,
    ...generationFields(params),
    // `transparent` needs PNG output.
    background: params.background,
    output_format: "png"
  });
}

/**
 * The edit body. With a mask, `image_urls[0]` is the base image and
 * `mask_image_url` marks the editable area (white).
 */
export function falNb3EditInput(
  imageUrls: string[],
  params: ImageToImageParams,
  maskUrl?: string
): Record<string, unknown> {
  return body({
    prompt: params.prompt,
    image_urls: imageUrls,
    mask_image_url: maskUrl,
    ...generationFields(params),
    // `transparent` needs PNG output.
    background: params.background,
    output_format: "png"
  });
}

export function falNb3UpsampleInput(
  imageUrl: string,
  params: UpscaleImageParams
): Record<string, unknown> {
  return body({
    image_urls: [imageUrl],
    resolution: params.resolution,
    output_format: "png"
  });
}

export function falNb3SvgLayeringInput(
  imageUrls: string[],
  params: SvgLayeringParams
): Record<string, unknown> {
  return body({
    prompt: params.prompt,
    image_urls: imageUrls,
    ...generationFields(params)
  });
}

export function falNb3VideoToImageInput(
  videoUrl: string,
  imageUrls: string[],
  params: VideoToImageParams
): Record<string, unknown> {
  return body({
    prompt: params.prompt,
    video_url: videoUrl,
    image_urls: imageUrls,
    ...generationFields(params),
    output_format: "png"
  });
}

export function falNb3LayerDecompositionInput(
  imageUrl: string,
  params: LayerDecompositionParams
): Record<string, unknown> {
  const layers = (params.layers ?? []).filter((l) => l.trim());
  return body({
    image_url: imageUrl,
    layers,
    num_layers: layers.length > 0 ? undefined : params.numLayers,
    prompt: params.prompt,
    ...generationFields(params)
  });
}

export function falNb3SegmentInput(
  imageUrl: string,
  markedImageUrl: string | undefined,
  params: SegmentImageParams
): Record<string, unknown> {
  const objects = (params.objects ?? []).filter((o) => o.trim());
  if (objects.length === 0 && !markedImageUrl && !params.prompt?.trim()) {
    throw new Error(
      `${FAL_NB3_SEGMENT} needs objects, a marked image or a prompt`
    );
  }
  return body({
    image_url: imageUrl,
    objects,
    marked_image_url: markedImageUrl,
    prompt: params.prompt,
    placement: params.placement,
    resolution: params.resolution,
    thinking_level: params.thinkingLevel
  });
}

export function falNb3DensePerceptionInput(
  imageUrl: string,
  params: DensePerceptionParams
): Record<string, unknown> {
  return body({
    image_url: imageUrl,
    task: params.task,
    target: params.target,
    prompt: params.prompt,
    ...generationFields(params)
  });
}

/** The `url` of a fal file object, or null. */
export function falFileUrl(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const url = (value as { url?: unknown }).url;
  return typeof url === "string" && url ? url : null;
}

/** The urls of a list of fal file objects, in order. */
export function falFileUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(falFileUrl).filter((u): u is string => u !== null);
}
