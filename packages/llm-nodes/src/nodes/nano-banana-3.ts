/**
 * Nano Banana 3 nodes: one node per mode of Google's image model, each
 * running on the Gemini API, Vertex AI or fal. The node picks the model id
 * the chosen provider serves the mode under and calls the provider task
 * through the generation seam, so keys stay with the provider and every run
 * is a ledger row.
 */

import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { ImageRef, PropOptions } from "@nodetool-ai/node-sdk";
import { isObjectLike, isString } from "@nodetool-ai/node-sdk";
import { tagAsServer } from "@nodetool-ai/nodes-utils";
import { loadMediaRefBytes } from "@nodetool-ai/runtime";
import type {
  DensePerceptionResult,
  ImageSegmentationMask,
  ProcessingContext,
  SvgLayeringResult
} from "@nodetool-ai/runtime";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";

/** The provider-task capability each node runs. */
type Nb3Capability =
  | "text_to_image"
  | "image_to_image"
  | "inpainting"
  | "upscale_image"
  | "svg_layering"
  | "video_to_image"
  | "layer_decomposition"
  | "segment_image"
  | "dense_perception";

/** The Gemini API and Vertex AI serve every mode under one model id. */
const GEMINI_MODEL_ID = "gemini-nano-banana-3";

/** fal serves each mode at its own endpoint. */
const FAL_ENDPOINTS: Record<Nb3Capability, string> = {
  text_to_image: "google/nano-banana-3",
  image_to_image: "google/nano-banana-3/edit",
  inpainting: "google/nano-banana-3/edit",
  upscale_image: "google/nano-banana-3/upsample",
  svg_layering: "google/nano-banana-3/svg-layering",
  video_to_image: "google/nano-banana-3/video-to-image",
  layer_decomposition: "google/nano-banana-3/layer-decomposition",
  segment_image: "google/nano-banana-3/segment",
  dense_perception: "google/nano-banana-3/dense-perception"
};

const NB3_PROVIDERS = [
  PROVIDER_IDS.GEMINI,
  PROVIDER_IDS.GEMINI_VERTEX,
  PROVIDER_IDS.FAL_AI
] as const;

type Nb3Provider = (typeof NB3_PROVIDERS)[number];

/** The model id a provider serves a Nano Banana 3 mode under. */
export function nanoBanana3ModelId(
  provider: string,
  capability: Nb3Capability
): string {
  if (provider === PROVIDER_IDS.FAL_AI) return FAL_ENDPOINTS[capability];
  if (provider === PROVIDER_IDS.GEMINI || provider === PROVIDER_IDS.GEMINI_VERTEX) {
    return GEMINI_MODEL_ID;
  }
  throw new Error(
    `Nano Banana 3 runs on ${NB3_PROVIDERS.join(", ")}, not ${JSON.stringify(provider)}`
  );
}

const ASPECT_RATIOS = [
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9"
];

const EMPTY_IMAGE: ImageRef = {
  type: "image",
  uri: "",
  asset_id: null,
  data: null,
  metadata: null
};

type MediaRefLike = { uri?: string; asset_id?: string | null; data?: unknown };

function isRefSet(ref: unknown): ref is MediaRefLike {
  if (!isObjectLike(ref)) return false;
  const r = ref as Record<string, unknown>;
  return Boolean(r.data || r.uri || r.asset_id);
}

async function refBytes(
  ref: unknown,
  type: "image" | "video",
  context: ProcessingContext | undefined,
  label: string
): Promise<Uint8Array> {
  if (!isRefSet(ref)) throw new Error(`Connect ${label}.`);
  const bytes = await loadMediaRefBytes(
    { data: ref.data, uri: ref.uri, asset_id: ref.asset_id, type },
    context
  );
  if (!bytes || bytes.length === 0) {
    throw new Error(`${label} could not be read.`);
  }
  return bytes;
}

async function optionalRefBytes(
  ref: unknown,
  type: "image" | "video",
  context: ProcessingContext | undefined,
  label: string
): Promise<Uint8Array | null> {
  return isRefSet(ref) ? refBytes(ref, type, context, label) : null;
}

async function imageListBytes(
  refs: unknown,
  context: ProcessingContext | undefined
): Promise<Uint8Array[]> {
  const list = Array.isArray(refs) ? refs.filter(isRefSet) : [];
  return Promise.all(
    list.map((ref, index) => refBytes(ref, "image", context, `Image ${index + 1}`))
  );
}

function imageOut(bytes: Uint8Array): ImageRef {
  return { type: "image", data: Buffer.from(bytes).toString("base64") };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(isString).map((s) => s.trim()).filter(Boolean)
    : [];
}

/** "default" leaves the field to the provider. */
function chosen(value: string): string | undefined {
  return value && value !== "default" ? value : undefined;
}

/** Fields every Nano Banana 3 node shares: the provider and the thinking level. */
abstract class NanoBanana3Node extends BaseNode {
  static readonly inlineFields = [];
  static readonly autoSaveAsset = true;

  @prop({
    type: "enum",
    default: PROVIDER_IDS.GEMINI,
    title: "Provider",
    description:
      "Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY).",
    values: [...NB3_PROVIDERS]
  })
  declare provider: Nb3Provider;

  @prop({
    type: "enum",
    default: "default",
    title: "Thinking Level",
    description:
      "How much the model reasons before drawing. Higher is slower and follows complex instructions better.",
    values: ["default", "minimal", "medium", "high"]
  })
  declare thinking_level: string;

  protected runNb3(
    context: ProcessingContext | undefined,
    capability: Nb3Capability,
    params: Record<string, unknown>
  ): Promise<unknown> {
    if (!context) throw new Error("Nano Banana 3 nodes need a processing context");
    return context.runProviderPrediction({
      provider: this.provider,
      capability,
      model: nanoBanana3ModelId(this.provider, capability),
      params: { ...params, thinking_level: chosen(this.thinking_level) }
    });
  }
}

/** Output size and seed, for the modes that draw a new image. */
abstract class NanoBanana3GenerateNode extends NanoBanana3Node {
  @prop({
    type: "enum",
    default: "1:1",
    title: "Aspect Ratio",
    description: "The shape of the output image.",
    values: ASPECT_RATIOS
  })
  declare aspect_ratio: string;

  @prop({
    type: "enum",
    default: "1K",
    title: "Resolution",
    description: "The output size tier. 8K costs about ten times 1K.",
    values: ["1K", "2K", "4K", "8K"]
  })
  declare resolution: string;

  @prop({
    type: "int",
    default: -1,
    title: "Seed",
    description: "Fixes the random seed for repeatable results. -1 picks one at random.",
    min: -1
  })
  declare seed: number;

  protected sizeParams(): Record<string, unknown> {
    return {
      aspect_ratio: this.aspect_ratio,
      resolution: this.resolution,
      seed: this.seed >= 0 ? this.seed : undefined
    };
  }
}

const BACKGROUND_PROP: PropOptions = {
  type: "enum",
  default: "auto",
  title: "Background",
  description:
    "Transparent returns a cutout with an alpha channel, opaque always fills the background, auto lets the model decide.",
  values: ["auto", "transparent", "opaque"]
};

const TAGS = "nano banana 3, google, gemini, image";

// ── Text to image ─────────────────────────────────────────────────────────

export class NanoBanana3TextToImageNode extends NanoBanana3GenerateNode {
  static readonly nodeType = "gemini.nano_banana_3.TextToImage";
  static readonly title = "Nano Banana 3 Text To Image";
  static readonly body = "content_card";
  static readonly description = `Generate an image from a prompt with Nano Banana 3, up to 8K, with an optional transparent background.\n    ${TAGS}, text-to-image, generation`;
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inputFields = ["prompt"];

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "What the image should show."
  })
  declare prompt: string;

  @prop(BACKGROUND_PROP)
  declare background: string;

  async process(context?: ProcessingContext): Promise<{ output: ImageRef }> {
    if (!this.prompt.trim()) throw new Error("Enter a prompt.");
    const bytes = (await this.runNb3(context, "text_to_image", {
      prompt: this.prompt,
      background: chosen(this.background === "auto" ? "" : this.background),
      ...this.sizeParams()
    })) as Uint8Array;
    return { output: imageOut(bytes) };
  }
}

// ── Edit ──────────────────────────────────────────────────────────────────

export class NanoBanana3EditNode extends NanoBanana3GenerateNode {
  static readonly nodeType = "gemini.nano_banana_3.Edit";
  static readonly title = "Nano Banana 3 Edit";
  static readonly body = "content_card";
  static readonly description = `Edit images with Nano Banana 3 from a prompt. The first image is the one to change and the rest are references. A mask limits the edit to its white area.\n    ${TAGS}, edit, inpainting, image-to-image`;
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inputFields = ["images", "prompt", "mask"];

  @prop({
    type: "list[image]",
    default: [],
    title: "Images",
    description: "The image to edit first, then up to 13 reference images."
  })
  declare images: ImageRef[];

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "The change to make."
  })
  declare prompt: string;

  @prop({
    type: "image",
    required: false,
    default: EMPTY_IMAGE,
    title: "Mask",
    description: "Optional. White marks the area to change, black the area to keep."
  })
  declare mask: ImageRef;

  @prop(BACKGROUND_PROP)
  declare background: string;

  async process(context?: ProcessingContext): Promise<{ output: ImageRef }> {
    if (!this.prompt.trim()) throw new Error("Enter a prompt.");
    const images = await imageListBytes(this.images, context);
    if (images.length === 0) throw new Error("Connect an image to edit.");
    const mask = await optionalRefBytes(this.mask, "image", context, "The mask");
    const bytes = (await this.runNb3(context, mask ? "inpainting" : "image_to_image", {
      prompt: this.prompt,
      images,
      mask: mask ?? undefined,
      background: chosen(this.background === "auto" ? "" : this.background),
      ...this.sizeParams()
    })) as Uint8Array;
    return { output: imageOut(bytes) };
  }
}

// ── Upscale ───────────────────────────────────────────────────────────────

export class NanoBanana3UpscaleNode extends NanoBanana3Node {
  static readonly nodeType = "gemini.nano_banana_3.Upscale";
  static readonly title = "Nano Banana 3 Upscale";
  static readonly body = "content_card";
  static readonly description = `Upscale an image to 2K, 4K or 8K with Nano Banana 3, adding detail. 8K needs an input of at least 2K.\n    ${TAGS}, upscale, upsample, super resolution`;
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: EMPTY_IMAGE,
    title: "Image",
    description: "The image to upscale."
  })
  declare image: ImageRef;

  @prop({
    type: "enum",
    default: "4K",
    title: "Resolution",
    description: "The output size tier.",
    values: ["2K", "4K", "8K"]
  })
  declare resolution: string;

  async process(context?: ProcessingContext): Promise<{ output: ImageRef }> {
    const image = await refBytes(this.image, "image", context, "The image");
    const bytes = (await this.runNb3(context, "upscale_image", {
      image,
      resolution: this.resolution
    })) as Uint8Array;
    return { output: imageOut(bytes) };
  }
}

// ── SVG layering ──────────────────────────────────────────────────────────

type SvgLayeringOutputs = {
  svg: { content: string };
  preview: ImageRef | null;
  description: string;
};

export class NanoBanana3SvgLayeringNode extends NanoBanana3GenerateNode {
  static readonly nodeType = "gemini.nano_banana_3.SvgLayering";
  static readonly title = "Nano Banana 3 SVG Layering";
  static readonly description = `Generate an editable SVG with separate layers from a prompt with Nano Banana 3, with a raster preview.\n    ${TAGS}, svg, vector, layers, illustration`;
  static readonly metadataOutputTypes = {
    svg: "svg_element",
    preview: "image",
    description: "str"
  };
  static readonly inputFields = ["prompt", "images"];
  static readonly primaryOutput = "svg";

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "What the SVG should show."
  })
  declare prompt: string;

  @prop({
    type: "list[image]",
    default: [],
    title: "Reference Images",
    description: "Optional images the design should follow."
  })
  declare images: ImageRef[];

  async process(context?: ProcessingContext): Promise<SvgLayeringOutputs> {
    if (!this.prompt.trim()) throw new Error("Enter a prompt.");
    const result = (await this.runNb3(context, "svg_layering", {
      prompt: this.prompt,
      images: await imageListBytes(this.images, context),
      ...this.sizeParams()
    })) as SvgLayeringResult;
    return {
      svg: { content: new TextDecoder().decode(result.data) },
      preview: result.preview?.length ? imageOut(result.preview) : null,
      description: result.description ?? ""
    };
  }
}

// ── Video to image ────────────────────────────────────────────────────────

export class NanoBanana3VideoToImageNode extends NanoBanana3GenerateNode {
  static readonly nodeType = "gemini.nano_banana_3.VideoToImage";
  static readonly title = "Nano Banana 3 Video To Image";
  static readonly body = "content_card";
  static readonly description = `Make an image from what happens in a video with Nano Banana 3, such as a key moment, a storyboard or a summary poster.\n    ${TAGS}, video-to-image, frame, storyboard, thumbnail`;
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inputFields = ["video", "prompt", "images"];

  @prop({
    type: "video",
    default: { type: "video", uri: "", asset_id: null, data: null, metadata: null },
    title: "Video",
    description: "The video to read."
  })
  declare video: { type: "video"; uri?: string; asset_id?: string | null; data?: unknown };

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "The image to make from the video."
  })
  declare prompt: string;

  @prop({
    type: "list[image]",
    default: [],
    title: "Reference Images",
    description: "Optional images to guide the style or subject."
  })
  declare images: ImageRef[];

  async process(context?: ProcessingContext): Promise<{ output: ImageRef }> {
    if (!this.prompt.trim()) throw new Error("Enter a prompt.");
    const video = await refBytes(this.video, "video", context, "The video");
    const bytes = (await this.runNb3(context, "video_to_image", {
      video,
      prompt: this.prompt,
      images: await imageListBytes(this.images, context),
      ...this.sizeParams()
    })) as Uint8Array;
    return { output: imageOut(bytes) };
  }
}

// ── Layer decomposition ───────────────────────────────────────────────────

export class NanoBanana3LayerDecompositionNode extends NanoBanana3Node {
  static readonly nodeType = "gemini.nano_banana_3.LayerDecomposition";
  static readonly title = "Nano Banana 3 Layer Decomposition";
  static readonly description = `Split an image into full-canvas layers with Nano Banana 3, background first, each with transparency.\n    ${TAGS}, layers, decomposition, separate, psd`;
  static readonly metadataOutputTypes = { layers: "list[image]" };
  static readonly inputFields = ["image"];

  @prop({
    type: "image",
    default: EMPTY_IMAGE,
    title: "Image",
    description: "The image to split."
  })
  declare image: ImageRef;

  @prop({
    type: "list[str]",
    default: [],
    title: "Layers",
    description:
      "Optional names of the layers to extract, bottom to top, such as background, person, text. Overrides the layer count."
  })
  declare layers: string[];

  @prop({
    type: "int",
    default: 4,
    title: "Number Of Layers",
    description: "How many layers to make when no names are given.",
    min: 3,
    max: 6
  })
  declare num_layers: number;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "Optional extra instructions."
  })
  declare prompt: string;

  async process(context?: ProcessingContext): Promise<{ layers: ImageRef[] }> {
    const image = await refBytes(this.image, "image", context, "The image");
    const layers = stringList(this.layers);
    const result = (await this.runNb3(context, "layer_decomposition", {
      image,
      layers: layers.length > 0 ? layers : undefined,
      num_layers: layers.length > 0 ? undefined : this.num_layers,
      prompt: this.prompt.trim() || undefined
    })) as Uint8Array[];
    return { layers: result.map(imageOut) };
  }
}

// ── Segment ───────────────────────────────────────────────────────────────

type SegmentOutputs = {
  cutouts: ImageRef[];
  masks: ImageRef[];
  labels: string[];
};

export class NanoBanana3SegmentNode extends NanoBanana3Node {
  static readonly nodeType = "gemini.nano_banana_3.Segment";
  static readonly title = "Nano Banana 3 Segment";
  static readonly description = `Cut named objects out of an image with Nano Banana 3. Returns a transparent cutout and a mask for each object.\n    ${TAGS}, segment, cutout, mask, remove background`;
  static readonly metadataOutputTypes = {
    cutouts: "list[image]",
    masks: "list[image]",
    labels: "list[str]"
  };
  static readonly inputFields = ["image", "marked_image"];
  static readonly primaryOutput = "cutouts";

  @prop({
    type: "image",
    default: EMPTY_IMAGE,
    title: "Image",
    description: "The image to cut objects from."
  })
  declare image: ImageRef;

  @prop({
    type: "list[str]",
    default: [],
    title: "Objects",
    description:
      "The objects to cut out, one cutout each, such as mug, spoon. Empty cuts out the main subject, or the object marked in the marked image."
  })
  declare objects: string[];

  @prop({
    type: "image",
    required: false,
    default: EMPTY_IMAGE,
    title: "Marked Image",
    description:
      "Optional copy of the image with a box, circle or arrow drawn on the object to cut out."
  })
  declare marked_image: ImageRef;

  @prop({
    type: "enum",
    default: "original",
    title: "Placement",
    description:
      "Original keeps each cutout where it sits in the source. Centered puts it in the middle of the canvas.",
    values: ["original", "centered"]
  })
  declare placement: string;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "Optional extra instructions."
  })
  declare prompt: string;

  async process(context?: ProcessingContext): Promise<SegmentOutputs> {
    const image = await refBytes(this.image, "image", context, "The image");
    const marked = await optionalRefBytes(
      this.marked_image,
      "image",
      context,
      "The marked image"
    );
    const objects = stringList(this.objects);
    const found = (await this.runNb3(context, "segment_image", {
      image,
      objects: objects.length > 0 ? objects : undefined,
      marked_image: marked ?? undefined,
      placement: this.placement,
      prompt: this.prompt.trim() || undefined
    })) as ImageSegmentationMask[];
    return {
      cutouts: found.map((entry) => imageOut(entry.cutout ?? entry.mask)),
      masks: found.map((entry) => imageOut(entry.mask)),
      labels: found.map((entry, index) => entry.label ?? `Object ${index + 1}`)
    };
  }
}

// ── Dense perception ──────────────────────────────────────────────────────

export class NanoBanana3DensePerceptionNode extends NanoBanana3Node {
  static readonly nodeType = "gemini.nano_banana_3.DensePerception";
  static readonly title = "Nano Banana 3 Dense Perception";
  static readonly description = `Make a depth map, a surface normal map or an instance segmentation map of an image with Nano Banana 3.\n    ${TAGS}, depth, normals, instance segmentation, perception`;
  static readonly metadataOutputTypes = { output: "image", description: "str" };
  static readonly inputFields = ["image"];
  static readonly primaryOutput = "output";

  @prop({
    type: "image",
    default: EMPTY_IMAGE,
    title: "Image",
    description: "The image to analyse."
  })
  declare image: ImageRef;

  @prop({
    type: "enum",
    default: "metric_depth",
    title: "Task",
    description: "The map to make.",
    values: ["metric_depth", "surface_normals", "instance_segmentation"]
  })
  declare task: string;

  @prop({
    type: "str",
    default: "",
    title: "Target",
    description: "For instance segmentation, the kind of object to label, such as car."
  })
  declare target: string;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "Optional extra instructions."
  })
  declare prompt: string;

  async process(
    context?: ProcessingContext
  ): Promise<{ output: ImageRef; description: string }> {
    const image = await refBytes(this.image, "image", context, "The image");
    const result = (await this.runNb3(context, "dense_perception", {
      image,
      task: this.task,
      target: this.target.trim() || undefined,
      prompt: this.prompt.trim() || undefined
    })) as DensePerceptionResult;
    return {
      output: imageOut(result.data),
      description: result.description ?? ""
    };
  }
}

export const NANO_BANANA_3_NODES = tagAsServer([
  NanoBanana3TextToImageNode,
  NanoBanana3EditNode,
  NanoBanana3UpscaleNode,
  NanoBanana3SvgLayeringNode,
  NanoBanana3VideoToImageNode,
  NanoBanana3LayerDecompositionNode,
  NanoBanana3SegmentNode,
  NanoBanana3DensePerceptionNode
]);
