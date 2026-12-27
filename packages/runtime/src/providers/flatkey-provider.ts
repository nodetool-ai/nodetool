import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { z } from "zod";
import { recordGenerationReceiptAsync } from "../generation-receipt.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { geminiImageGenerationConfig, geminiOutputMedia, geminiOutputText } from "./gemini-image-tasks.js";
import { fetchWithRetry, pollUntilTerminal } from "./http-transport.js";
import { sniffImageMime } from "./image-mime.js";
import { safeFetch } from "./safe-url.js";
import type {
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  Message,
  ProviderStreamItem,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  TextToImageParams,
  TextToVideoParams,
  VideoModel
} from "./types.js";
import { sniffVideoMimeOrNull } from "./video-mime.js";

/** Flatkey API (https://docs.flatkey.ai/api-reference/overview). */
export const FLATKEY_BASE_URL = "https://router.flatkey.ai";

interface SeedreamSpec {
  id: string;
  name: string;
  resolutions: string[];
  maxImages: number;
}

const SEEDREAM_SPECS: readonly SeedreamSpec[] = [
  { id: "seedream-5-0-pro", name: "Seedream 5.0 Pro", resolutions: ["1K", "1.5K", "2K"], maxImages: 10 },
  { id: "seedream-5-0", name: "Seedream 5.0", resolutions: ["2K", "3K", "4K"], maxImages: 14 },
  { id: "seedream-4-5", name: "Seedream 4.5", resolutions: ["2K", "4K"], maxImages: 14 }
];

/** Side of a square image at each Seedream resolution. */
const SEEDREAM_SIDE: Record<string, number> = { "1K": 1024, "1.5K": 1536, "2K": 2048, "3K": 3072, "4K": 4096 };

// https://docs.flatkey.ai/guides/image-generation
const GEMINI_SPECS = [
  { id: "gemini-nano-banana-3", name: "Nano Banana 3" },
  { id: "gemini-3-pro-image", name: "Gemini 3 Pro Image" },
  { id: "gemini-3.1-flash-image", name: "Gemini 3.1 Flash Image" }
];
const GEMINI_RESOLUTIONS = ["1K", "2K", "4K"];

const IMAGE_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "5:4", "4:5", "21:9"];

interface VideoSpec {
  id: string;
  name: string;
  resolutions: string[];
  minSeconds: number;
  maxSeconds: number;
  maxImages: number;
  maxVideos: number;
}

const UP_TO_1080P = ["480p", "720p", "1080p"];
const SEEDANCE_2 = { minSeconds: 4, maxSeconds: 15, maxImages: 9, maxVideos: 3 };
const WAN_3 = { resolutions: UP_TO_1080P, minSeconds: 2, maxSeconds: 30, maxImages: 10, maxVideos: 5 };
const HAPPYWAN = { resolutions: UP_TO_1080P, minSeconds: 2, maxSeconds: 45, maxImages: 50, maxVideos: 10 };

// Limits from the seedance, minimax-h3 and wan-3 guides at https://docs.flatkey.ai.
const VIDEO_SPECS: readonly VideoSpec[] = [
  { id: "seedance-2.5", name: "Seedance 2.5", resolutions: UP_TO_1080P, minSeconds: 4, maxSeconds: 30, maxImages: 30, maxVideos: 10 },
  { id: "seedance-2.0", name: "Seedance 2.0", resolutions: [...UP_TO_1080P, "4k"], ...SEEDANCE_2 },
  { id: "seedance-2.0-fast", name: "Seedance 2.0 Fast", resolutions: ["480p", "720p"], ...SEEDANCE_2 },
  { id: "seedance-2.0-mini", name: "Seedance 2.0 Mini", resolutions: ["480p", "720p"], ...SEEDANCE_2 },
  { id: "MiniMax-H3", name: "MiniMax H3", resolutions: ["768P", "2K"], minSeconds: 4, maxSeconds: 15, maxImages: 9, maxVideos: 3 },
  { id: "wan3.0-video", name: "Wan 3.0", ...WAN_3 },
  { id: "wan3.0-video-prime", name: "Wan 3.0 Prime", ...WAN_3 },
  { id: "happywan", name: "HappyWan", ...HAPPYWAN },
  { id: "happywan-prime", name: "HappyWan Prime", ...HAPPYWAN }
];

const VIDEO_RATIOS = ["adaptive", "16:9", "9:16", "4:3", "3:4", "21:9", "1:1"];

const MIB = 1024 * 1024;
const MAX_IMAGE_MIB = 20;
const MAX_VIDEO_MIB = 200;
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIMES = new Set(["video/mp4", "video/quicktime"]);

const DEFAULT_SECONDS = 5;
// The video guide polls about every 15 seconds (https://docs.flatkey.ai/guides/video-generation).
const POLL_INTERVAL_MS = 15_000;
const VIDEO_TIMEOUT_SECONDS = 60 * 60;

type MediaRole = "first_frame" | "last_frame" | "reference_image" | "reference_video";

interface MediaInput {
  bytes: Uint8Array;
  role: MediaRole;
  /** How an error names this input. */
  label: string;
}

const ErrorSchema = z.union([
  z.object({ error: z.object({ message: z.string() }) }),
  z.object({ error: z.string() }),
  z.object({ message: z.string() })
]);
const UploadSchema = z.object({ data: z.object({ signed_url: z.url({ protocol: /^https$/ }) }) });
const SeedreamSchema = z.object({ data: z.array(z.object({ b64_json: z.string() })).min(1) });
const GeminiPartSchema = z.object({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  inlineData: z.object({ mimeType: z.string(), data: z.string() }).optional()
});
const GeminiSchema = z.object({
  candidates: z
    .array(z.object({ finishReason: z.string().optional(), content: z.object({ parts: z.array(GeminiPartSchema).optional() }).optional() }))
    .optional()
});
const TaskSchema = z.object({
  id: z.string(),
  status: z.string(),
  metadata: z.object({ url: z.string().nullish() }).nullish(),
  error: z.unknown().optional()
});

function videoSpec(modelId: string): VideoSpec {
  const spec = VIDEO_SPECS.find((candidate) => candidate.id === modelId);
  if (!spec) throw new Error(`Flatkey has no video model ${modelId}`);
  return spec;
}

function requireOption(model: string, kind: string, allowed: readonly string[], value: string): string {
  const match = allowed.find((option) => option.toLowerCase() === value.toLowerCase());
  if (!match) throw new Error(`Flatkey ${model} supports ${kind} ${allowed.join(", ")}, not ${value}`);
  return match;
}

function withNegative(prompt: string | null | undefined, negative: string | null | undefined): string {
  const text = prompt?.trim() ?? "";
  return text && negative?.trim() ? `${text}\n\nDo not include: ${negative.trim()}` : text;
}

function errorMessage(payload: unknown): string | undefined {
  const parsed = ErrorSchema.safeParse(payload);
  if (!parsed.success) return undefined;
  if ("message" in parsed.data) return parsed.data.message;
  const { error } = parsed.data;
  return typeof error === "string" ? error : error.message;
}

function statusHint(status: number): string {
  if (status === 402) return " (Flatkey balance used up)";
  if (status === 429) return " (rate limited)";
  return "";
}

type ImageRequest = Pick<TextToImageParams, "prompt" | "negativePrompt" | "aspectRatio" | "resolution" | "signal"> & {
  width?: number | null;
  height?: number | null;
};

/**
 * Seedream takes `size` as a resolution name, and then picks the shape itself,
 * or as WIDTHxHEIGHT. The picture nodes send a width and height next to the
 * ratio and resolution they come from, so those two win. Rounding down keeps a
 * 4K image within Seedream's limit of 4096 x 4096 pixels in total.
 */
function seedreamSize(spec: SeedreamSpec, request: ImageRequest): string | undefined {
  const resolution = request.resolution ? requireOption(spec.id, "resolutions", spec.resolutions, request.resolution) : undefined;
  if (!request.aspectRatio) {
    if (resolution) return resolution;
    return request.width && request.height ? `${request.width}x${request.height}` : undefined;
  }
  const [wide, high] = requireOption(spec.id, "aspect ratios", IMAGE_RATIOS, request.aspectRatio).split(":").map(Number);
  const square = SEEDREAM_SIDE[resolution ?? "2K"];
  const side = (ratio: number) => Math.floor((square * Math.sqrt(ratio)) / 16) * 16;
  return `${side(wide / high)}x${side(high / wide)}`;
}

function videoRatio(spec: VideoSpec, media: readonly MediaInput[], requested: string | null | undefined): string | undefined {
  // Seedance 2.5 gives a video that starts from a frame the shape of that frame.
  if (spec.id === "seedance-2.5" && media[0]?.role === "first_frame") return "adaptive";
  if (requested) return requireOption(spec.id, "aspect ratios", VIDEO_RATIOS, requested);
  // MiniMax H3 needs a ratio when there is no media to take one from.
  return spec.id === "MiniMax-H3" && media.length === 0 ? "16:9" : undefined;
}

/** Checks an input against Flatkey's limits, so a bad one fails before anything is uploaded or billed. */
function inputMime({ bytes, role, label }: MediaInput): string {
  const isVideo = role === "reference_video";
  const mime = isVideo ? sniffVideoMimeOrNull(bytes) : sniffImageMime(bytes);
  if (!mime || !(isVideo ? VIDEO_MIMES : IMAGE_MIMES).has(mime)) {
    throw new Error(`Flatkey ${label} must be ${isVideo ? "an MP4 or MOV file" : "a JPEG, PNG, or WebP image"}`);
  }
  const limit = isVideo ? MAX_VIDEO_MIB : MAX_IMAGE_MIB;
  if (bytes.length > limit * MIB) throw new Error(`Flatkey ${label} exceeds the ${limit} MB limit`);
  return mime;
}

/**
 * Image and video models behind one Flatkey key, billed to the user's Flatkey
 * balance: Seedream over the OpenAI-style images endpoint, Gemini image models
 * over `generateContent`, and Seedance, MiniMax H3, Wan and HappyWan video as
 * tasks that are created once and polled until they settle.
 */
export class FlatkeyProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image", "image_to_image", "text_to_video", "image_to_video", "reference_to_video"];
  }

  static override requiredSecrets(): string[] {
    return ["FLATKEY_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.FLATKEY);
    const apiKey = secrets.FLATKEY_API_KEY;
    if (typeof apiKey !== "string" || !apiKey.trim()) throw new Error("FLATKEY_API_KEY is required");
    this.apiKey = apiKey.trim();
  }

  override getContainerEnv(): Record<string, string> {
    return { FLATKEY_API_KEY: this.apiKey };
  }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    throw new Error("Flatkey does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(_args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> {
    throw new Error("Flatkey does not support chat generation");
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return [...SEEDREAM_SPECS, ...GEMINI_SPECS.map((spec) => ({ ...spec, resolutions: GEMINI_RESOLUTIONS }))].map((spec) => ({
      id: spec.id,
      name: spec.name,
      provider: PROVIDER_IDS.FLATKEY,
      supportedTasks: ["text_to_image", "image_to_image"],
      aspectRatios: IMAGE_RATIOS,
      resolutions: spec.resolutions
    }));
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return VIDEO_SPECS.map((spec) => ({
      id: spec.id,
      name: spec.name,
      provider: PROVIDER_IDS.FLATKEY,
      supportedTasks: ["text_to_video", "image_to_video", "reference_to_video"],
      durations: Array.from({ length: spec.maxSeconds - spec.minSeconds + 1 }, (_, index) => spec.minSeconds + index),
      resolutions: spec.resolutions,
      aspectRatios: VIDEO_RATIOS,
      endFrame: "optional"
    }));
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    return this.generateImage(params.model.id, params, []);
  }

  override async imageToImage(images: Uint8Array[], params: ImageToImageParams): Promise<Uint8Array> {
    const sources = images.filter((image) => image.length > 0);
    if (sources.length === 0) throw new Error("Flatkey image editing requires a source image");
    return this.generateImage(params.model.id, { ...params, width: params.targetWidth, height: params.targetHeight }, sources);
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    return this.generateVideo(videoSpec(params.model.id), params, []);
  }

  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    const media: MediaInput[] = [{ bytes: image, role: "first_frame", label: "first frame" }];
    if (params.endImage?.length) media.push({ bytes: params.endImage, role: "last_frame", label: "last frame" });
    return this.generateVideo(videoSpec(params.model.id), params, media);
  }

  override async referenceToVideo(inputs: ReferenceToVideoInputs, params: ReferenceToVideoParams): Promise<Uint8Array> {
    const spec = videoSpec(params.model.id);
    if (inputs.audios?.some((audio) => audio.length > 0)) {
      throw new Error("Flatkey reference-to-video takes reference images and videos, not audio");
    }
    const images = inputs.images.filter((image) => image.length > 0);
    const videos = inputs.videos.filter((video) => video.length > 0);
    if (images.length + videos.length === 0) throw new Error("Flatkey reference-to-video requires a reference image or video");
    if (images.length > spec.maxImages || videos.length > spec.maxVideos) {
      throw new Error(`Flatkey ${spec.id} takes at most ${spec.maxImages} reference images and ${spec.maxVideos} reference videos`);
    }
    return this.generateVideo(spec, params, [
      ...images.map((bytes, index): MediaInput => ({ bytes, role: "reference_image", label: `reference image ${index + 1}` })),
      ...videos.map((bytes, index): MediaInput => ({ bytes, role: "reference_video", label: `reference video ${index + 1}` }))
    ]);
  }

  private async generateImage(model: string, request: ImageRequest, sources: Uint8Array[]): Promise<Uint8Array> {
    const prompt = withNegative(request.prompt, request.negativePrompt);
    if (!prompt) throw new Error("Flatkey image generation requires a prompt");
    const images = sources.map((bytes, index): MediaInput => ({ bytes, role: "reference_image", label: `image ${index + 1}` }));
    images.forEach(inputMime);
    const seedream = SEEDREAM_SPECS.find((spec) => spec.id === model);
    const bytes = seedream ? await this.seedream(seedream, prompt, request, images) : await this.gemini(model, prompt, request, images);
    if (!sniffImageMime(bytes)) throw new Error(`Flatkey ${model} returned a file that is not an image`);
    return bytes;
  }

  private async seedream(spec: SeedreamSpec, prompt: string, request: ImageRequest, images: MediaInput[]): Promise<Uint8Array> {
    if (images.length > spec.maxImages) throw new Error(`Flatkey ${spec.id} takes at most ${spec.maxImages} images`);
    const size = seedreamSize(spec, request);
    const image = await this.uploadAll(images, request.signal);
    const { data } = await this.create(
      "/v1/images/generations",
      // `watermark` defaults to true at Seedream; NodeTool output is unmarked.
      { model: spec.id, prompt, size, image: image.length > 0 ? image : undefined, response_format: "b64_json", watermark: false },
      SeedreamSchema,
      `${spec.id} image`,
      request.signal
    );
    return new Uint8Array(Buffer.from(data[0].b64_json, "base64"));
  }

  private async gemini(model: string, prompt: string, request: ImageRequest, images: MediaInput[]): Promise<Uint8Array> {
    if (!GEMINI_SPECS.some((spec) => spec.id === model)) throw new Error(`Flatkey has no image model ${model}`);
    const inline = images.map((input) => ({
      inlineData: { mimeType: inputMime(input), data: Buffer.from(input.bytes).toString("base64") }
    }));
    const { candidates } = await this.create(
      `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        contents: [{ role: "user", parts: [{ text: prompt }, ...inline] }],
        generationConfig: geminiImageGenerationConfig({
          aspectRatio: request.aspectRatio && requireOption(model, "aspect ratios", IMAGE_RATIOS, request.aspectRatio),
          resolution: request.resolution && requireOption(model, "resolutions", GEMINI_RESOLUTIONS, request.resolution)
        })
      },
      GeminiSchema,
      `${model} image`,
      request.signal
    );
    const candidate = candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const image = geminiOutputMedia(parts)[0];
    if (!image) {
      throw new Error(`Flatkey ${model} returned no image: ${geminiOutputText(parts) ?? candidate?.finishReason ?? "no reason given"}`);
    }
    return image.data;
  }

  private async generateVideo(spec: VideoSpec, params: TextToVideoParams | ImageToVideoParams, media: MediaInput[]): Promise<Uint8Array> {
    const prompt = withNegative(params.prompt, params.negativePrompt);
    if (!prompt) throw new Error(`Flatkey ${spec.id} requires a prompt`);
    const { signal } = params;
    const seconds = Math.round(params.durationSeconds || DEFAULT_SECONDS);
    const body = {
      model: spec.id,
      // Both are named every time, because each model has another default.
      resolution: requireOption(spec.id, "resolutions", spec.resolutions, params.resolution || (spec.id === "MiniMax-H3" ? "768P" : "720p")),
      duration: Math.min(Math.max(seconds, spec.minSeconds), spec.maxSeconds),
      ratio: videoRatio(spec, media, params.aspectRatio),
      // Seedance 2.5 can also edit or extend a clip. With the task named, a request it refuses fails before it starts.
      omni_reference_task_type: spec.id === "seedance-2.5" && media[0]?.role.startsWith("reference") ? "reference" : undefined
    };
    media.forEach(inputMime);
    const urls = await this.uploadAll(media, signal);
    const content = media.map(({ role }, index) =>
      role === "reference_video"
        ? { type: "video_url", video_url: { url: urls[index] }, role }
        : { type: "image_url", image_url: { url: urls[index] }, role }
    );

    const { id } = await this.create(
      "/v1/videos",
      { ...body, content: [{ type: "text", text: prompt }, ...content] },
      TaskSchema,
      `${spec.id} video`,
      signal
    );
    await recordGenerationReceiptAsync({ provider_request_id: id });
    const url = await this.waitForVideo(id, params.timeoutSeconds || VIDEO_TIMEOUT_SECONDS, signal);
    const bytes = await this.download(url, signal);
    if (!sniffVideoMimeOrNull(bytes)) throw new Error(`Flatkey task ${id} returned a file that is not a video`);
    return bytes;
  }

  /**
   * A status request that fails with a network error, 429 or 5xx is retried
   * inside fetchWithRetry, so one bad poll does not abandon a billed task.
   */
  private async waitForVideo(id: string, timeoutSeconds: number, signal?: AbortSignal): Promise<string> {
    const task = await pollUntilTerminal(
      async () => {
        const response = await fetchWithRetry(`${FLATKEY_BASE_URL}/v1/videos/${encodeURIComponent(id)}`, {
          headers: this.headers(),
          redirect: "error",
          signal
        });
        return this.answer(response, TaskSchema, `task ${id} status`);
      },
      {
        intervalMs: POLL_INTERVAL_MS,
        maxAttempts: Math.ceil((timeoutSeconds * 1000) / POLL_INTERVAL_MS) + 1,
        onFailure: (failed) => new Error(`Flatkey task ${id} ${failed.status}: ${errorMessage(failed) ?? "no reason given"}`),
        // Flatkey has no cancel endpoint, so a task that is still running finishes and is billed.
        onTimeout: () => new Error(`Flatkey task ${id} is still running after ${timeoutSeconds} seconds`),
        signal
      }
    );
    const url = task.metadata?.url;
    if (!url) throw new Error(`Flatkey task ${id} completed without a video URL`);
    return url;
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" };
  }

  /** Sent once: Flatkey may have accepted and billed a request before an error reaches us. */
  private async create<T>(path: string, body: Record<string, unknown>, schema: z.ZodType<T>, what: string, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const response = await fetch(`${FLATKEY_BASE_URL}${path}`, {
      method: "POST",
      headers: { ...this.headers(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal
    });
    return this.answer(response, schema, what);
  }

  private async answer<T>(response: Response, schema: z.ZodType<T>, what: string): Promise<T> {
    const payload: unknown = await response.json().catch(() => null);
    const detail = errorMessage(payload);
    if (!response.ok) {
      throw new Error(`Flatkey ${what} request failed: HTTP ${response.status}${statusHint(response.status)}${detail ? `: ${detail}` : ""}`);
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new Error(`Flatkey ${what} request returned an unexpected answer${detail ? `: ${detail}` : ""}`);
    return parsed.data;
  }

  private async uploadAll(inputs: readonly MediaInput[], signal?: AbortSignal): Promise<string[]> {
    const urls: string[] = [];
    for (const input of inputs) urls.push(await this.upload(input, signal));
    return urls;
  }

  /** An upload is not billed, so a retried one only leaves a spare copy. */
  private async upload(input: MediaInput, signal?: AbortSignal): Promise<string> {
    const mime = inputMime(input);
    const extension = mime === "video/quicktime" ? "mov" : mime.split("/")[1];
    const response = await fetchWithRetry(
      `${FLATKEY_BASE_URL}/v1/temp-media/${mime.startsWith("video/") ? "videos" : "images"}`,
      {
        method: "POST",
        headers: this.headers(),
        // A fresh body per attempt, since a FormData stream is consumed by the first send.
        get body() {
          const form = new FormData();
          form.set("file", new File([new Uint8Array(input.bytes)], `input.${extension}`, { type: mime }));
          return form;
        },
        redirect: "error",
        signal
      },
      { idempotentOnly: false, maxAttempts: 3 }
    );
    return (await this.answer(response, UploadSchema, `${input.label} upload`)).data.signed_url;
  }

  private async download(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    // The video is already billed, so transient failures are retried. Its URL needs no key and can redirect to storage.
    const response = await fetchWithRetry(url, { signal }, {
      fetchImpl: async (input, init) => {
        const response = await safeFetch(String(input), init);
        if (!response.ok) return response;
        // Read inside the retry boundary so a broken stream retries the download, not the generation.
        return new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers });
      }
    });
    if (!response.ok) throw new Error(`Flatkey video download failed: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
