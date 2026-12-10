/**
 * Request and response shapes for the Gemini image tasks beyond plain
 * generation and editing, as Nano Banana 3 (`gemini-nano-banana-3`) serves
 * them through `generateContent`.
 *
 * Two tasks have an API switch, `generationConfig.imageConfig.task`:
 * `UPSCALE` (image parts only, no text) and `SVG_LAYERING`. Layer
 * decomposition, segmentation and the perception maps have none: the model
 * reads the instruction from the prompt, so this module writes those prompts.
 * Sources: Google's Nano Banana 3 launch post and cookbook
 * (dev.to/googleai), the Vertex guide
 * (docs.cloud.google.com/gemini/platform/models/guides/gemini-nano-banana-3).
 */
import type {
  DensePerceptionTask,
  ImageBackground,
  ImageThinkingLevel
} from "./types.js";
import type { GeminiPart } from "./gemini-provider.js";

export const NANO_BANANA_3_MODEL_ID = "gemini-nano-banana-3";

/** Aspect ratios Nano Banana 3 takes. */
export const NANO_BANANA_3_ASPECT_RATIOS = [
  "1:1",
  "1:4",
  "1:8",
  "2:3",
  "3:2",
  "3:4",
  "4:1",
  "4:3",
  "4:5",
  "5:4",
  "8:1",
  "9:16",
  "16:9",
  "21:9"
];

export const NANO_BANANA_3_RESOLUTIONS = ["1K", "2K", "4K", "8K"];

/** The `imageConfig.task` values `generateContent` takes. */
export type GeminiImageConfigTask = "UPSCALE" | "SVG_LAYERING";

export interface GeminiImageConfigInput {
  aspectRatio?: string | null;
  resolution?: string | null;
  background?: ImageBackground | null;
  task?: GeminiImageConfigTask;
}

/** The `generationConfig` of an image request, with unset fields left out. */
export function geminiImageGenerationConfig(
  input: GeminiImageConfigInput & {
    thinkingLevel?: ImageThinkingLevel | null;
    imageOnly?: boolean;
    seed?: number | null;
  }
): Record<string, unknown> {
  const imageConfig: Record<string, unknown> = {};
  if (input.task) imageConfig.task = input.task;
  if (input.aspectRatio && input.aspectRatio !== "auto") {
    imageConfig.aspectRatio = input.aspectRatio;
  }
  if (input.resolution) imageConfig.imageSize = input.resolution;
  if (input.background && input.background !== "auto") {
    imageConfig.background = input.background.toUpperCase();
  }
  const config: Record<string, unknown> = {
    responseModalities: input.imageOnly ? ["IMAGE"] : ["IMAGE", "TEXT"]
  };
  if (Object.keys(imageConfig).length > 0) config.imageConfig = imageConfig;
  if (input.thinkingLevel) {
    config.thinkingConfig = {
      thinkingLevel: input.thinkingLevel.toUpperCase()
    };
  }
  if (input.seed != null && input.seed >= 0)
    config.seed = Math.trunc(input.seed);
  return config;
}

/** One media file a response returned. */
export interface GeminiOutputMedia {
  data: Uint8Array;
  mimeType: string;
}

/**
 * The media parts of a response, in order, without thought parts: a
 * thinking image model also returns its draft images, marked `thought`.
 */
export function geminiOutputMedia(
  parts: readonly GeminiPart[]
): GeminiOutputMedia[] {
  const out: GeminiOutputMedia[] = [];
  for (const part of parts) {
    if (part.thought || !part.inlineData?.data) continue;
    out.push({
      data: Uint8Array.from(Buffer.from(part.inlineData.data, "base64")),
      mimeType: part.inlineData.mimeType
    });
  }
  return out;
}

/** The non-thought text of a response, or null when it has none. */
export function geminiOutputText(parts: readonly GeminiPart[]): string | null {
  const text = parts
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
    .trim();
  return text || null;
}

/**
 * The SVG of an `SVG_LAYERING` response. It comes back as an
 * `image/svg+xml` part, or, per the Comfy Router schema of the Vertex model,
 * as `svg_code` in a tool call's args.
 */
export function geminiSvgOutput(
  parts: readonly GeminiPart[]
): Uint8Array | null {
  const media = geminiOutputMedia(parts).find(
    (m) => m.mimeType === "image/svg+xml"
  );
  if (media) return media.data;
  for (const part of parts) {
    const call = (part as { toolCall?: { args?: Record<string, unknown> } })
      .toolCall;
    const code = call?.args?.svg_code ?? part.functionCall?.args?.svg_code;
    if (typeof code === "string" && code.trim()) {
      return new TextEncoder().encode(code);
    }
  }
  return null;
}

/** Layer counts the decomposition prompt accepts. */
const MIN_LAYERS = 3;
const MAX_LAYERS = 6;
const DEFAULT_LAYERS = 4;

/**
 * The instruction for layer decomposition. Google's guidance: name each
 * layer, ask for full-canvas registered layers, keep the background layer
 * opaque and inpainted.
 */
export function layerDecompositionPrompt(input: {
  layers?: readonly string[] | null;
  numLayers?: number | null;
  prompt?: string | null;
}): string {
  const named = (input.layers ?? []).filter((l) => l.trim());
  if (
    named.length > 0 &&
    (named.length < MIN_LAYERS || named.length > MAX_LAYERS)
  ) {
    throw new Error(
      `layer_decomposition takes ${MIN_LAYERS} to ${MAX_LAYERS} layers, got ${named.length}`
    );
  }
  const count =
    named.length > 0
      ? named.length
      : Math.min(
          MAX_LAYERS,
          Math.max(MIN_LAYERS, Math.trunc(input.numLayers ?? DEFAULT_LAYERS))
        );
  const lines = [
    `Decompose this image into ${count} separate full-canvas registered layers. ` +
      "Every layer has the source's exact size. Do not re-center, enlarge or crop any layer.",
    "Return one image per layer, in z-order, background first."
  ];
  if (named.length > 0) {
    named.forEach((layer, i) => {
      lines.push(
        i === 0
          ? `1. ${layer}: an opaque background with every foreground element removed and the gaps inpainted.`
          : `${i + 1}. ${layer} on a transparent background at its original position and scale.`
      );
    });
  } else {
    lines.push(
      "Layer 1 is an opaque background with every foreground element removed and the gaps inpainted. " +
        "Each later layer holds one group of foreground elements on a transparent background at its original position and scale."
    );
  }
  if (input.prompt?.trim()) lines.push(input.prompt.trim());
  return lines.join("\n");
}

/** The instruction that cuts one object out of an image. */
export function segmentObjectPrompt(input: {
  object: string | null;
  placement?: "original" | "centered" | null;
  marked: boolean;
  prompt?: string | null;
}): string {
  const target = input.object
    ? `the ${input.object}`
    : input.marked
      ? "the object marked in the second image"
      : "the main subject";
  const lines = [
    `Extract ${target} from the first image as an isolated cutout on a transparent background.`,
    "Keep its pixels exactly as they are in the source. Do not repaint, restyle or add anything."
  ];
  if (input.marked && input.object) {
    lines.push(
      "The second image marks which one to extract. The markup is not part of the object."
    );
  }
  lines.push(
    input.placement === "centered"
      ? "Center the cutout on the canvas with even transparent margins."
      : "Keep the cutout at its original position and scale on a canvas the size of the source."
  );
  if (input.prompt?.trim()) lines.push(input.prompt.trim());
  return lines.join("\n");
}

/** The instruction for one perception map. */
export function densePerceptionPrompt(input: {
  task: DensePerceptionTask;
  target?: string | null;
  prompt?: string | null;
}): string {
  const aligned =
    "The map is aligned pixel for pixel with the input and has the same size. Output a lossless PNG and nothing else.";
  let instruction: string;
  switch (input.task) {
    case "metric_depth":
      instruction =
        "Estimate metric depth for this image: the distance of every pixel from the camera in meters, " +
        "drawn as a continuous rainbow gradient from red (nearest) to violet (farthest).";
      break;
    case "surface_normals":
      instruction =
        "Estimate camera-space 3D surface normals for this image, encoded as RGB where R, G and B are the x, y and z components mapped from [-1, 1] to [0, 255].";
      break;
    case "instance_segmentation":
      instruction =
        `Produce a dense instance segmentation map of ${input.target ? `every ${input.target}` : "every object"} in this image: ` +
        "each instance a distinct solid color, every other pixel solid black.";
      break;
  }
  return [instruction, aligned, input.prompt?.trim()]
    .filter(Boolean)
    .join("\n");
}
