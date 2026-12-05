import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { z } from "zod";
import { recordGenerationReceipt, recordGenerationReceiptAsync } from "../generation-receipt.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { fetchWithRetry, sleep } from "./http-transport.js";
import { sniffImageMime } from "./image-mime.js";
import { safeFetch } from "./safe-url.js";
import type {
  ExtendVideoParams,
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  InpaintingParams,
  Message,
  ProviderStreamItem,
  TextToImageParams,
  TextToVideoParams,
  VideoModel
} from "./types.js";

/**
 * Global BFL API host. It routes across clusters and hands back a
 * `polling_url` on the cluster that took the task
 * (https://docs.bfl.ai/api_integration/integration_guidelines.md).
 */
export const BFL_BASE_URL = "https://api.bfl.ai";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

/**
 * Request shape of an image endpoint.
 * - `flux3`: `images` array plus `aspect_ratio` and a `resolution` tier
 *   (FLUX 3.1 Image, FLUX 3 Image, FLUX 3 Image Klein).
 * - `flux2`: `input_image`, `input_image_2`… plus pixel `width`/`height` (FLUX.2).
 * - `kontext`: `input_image`… plus a free `aspect_ratio` (FLUX.1 Kontext).
 * - `ultra`: text only, with `aspect_ratio` (FLUX1.1 [pro] Ultra).
 */
type ImageApi = "flux3" | "flux2" | "kontext" | "ultra";

interface ImageSpec {
  id: string;
  name: string;
  path: string;
  api: ImageApi;
  maxReferences: number;
  resolutions: string[];
  aspectRatios: string[];
  /** The body accepts `seed`. FLUX 3 Image rejects unknown fields and has none. */
  seed: boolean;
  /** FLUX 3.1 Image `mode`: fast or quality. */
  mode?: "fast" | "quality";
  /** FLUX 3.1 Image takes a `mask` for inpainting. */
  mask?: boolean;
}

const FLUX3_RATIOS = ["21:9", "2:1", "16:9", "3:2", "7:5", "4:3", "5:4", "1:1", "4:5", "3:4", "5:7", "2:3", "9:16", "1:2", "9:21"];
// Kontext and Ultra take any ratio between 21:9 and 9:21; these are the common ones.
const FREE_RATIOS = ["21:9", "16:9", "3:2", "4:3", "1:1", "3:4", "2:3", "9:16", "9:21"];
const FLUX3_TIERS = ["768sq", "1k", "1.5k", "2k", "4k"];
const FLUX2_MEGAPIXELS = ["1MP", "2MP", "4MP"];

// BFL has no model listing endpoint, so the models are listed by hand from the
// per-endpoint pages at https://docs.bfl.ai/llms.txt. FLUX 3 Max video is only
// sold through fal, so it is reached through the fal provider instead.
const IMAGE_SPECS: readonly ImageSpec[] = [
  { id: "flux-3.1-image", name: "FLUX 3.1 Image", path: "/v1/flux-3.1-image", api: "flux3", maxReferences: 10, resolutions: ["1k", "2k", "4k"], aspectRatios: FLUX3_RATIOS, seed: false, mode: "quality", mask: true },
  { id: "flux-3.1-image-fast", name: "FLUX 3.1 Image Fast", path: "/v1/flux-3.1-image", api: "flux3", maxReferences: 10, resolutions: ["1k", "2k", "4k"], aspectRatios: FLUX3_RATIOS, seed: false, mode: "fast", mask: true },
  { id: "flux-3-image", name: "FLUX 3 Image", path: "/v1/flux-3-image", api: "flux3", maxReferences: 10, resolutions: FLUX3_TIERS, aspectRatios: FLUX3_RATIOS, seed: false },
  { id: "flux-3-image-klein", name: "FLUX 3 Image Klein", path: "/v1/flux-3-image-klein", api: "flux3", maxReferences: 10, resolutions: FLUX3_TIERS, aspectRatios: FLUX3_RATIOS, seed: true },
  { id: "flux-2-max", name: "FLUX.2 [max]", path: "/v1/flux-2-max", api: "flux2", maxReferences: 8, resolutions: FLUX2_MEGAPIXELS, aspectRatios: FLUX3_RATIOS, seed: true },
  { id: "flux-2-pro", name: "FLUX.2 [pro]", path: "/v1/flux-2-pro", api: "flux2", maxReferences: 8, resolutions: FLUX2_MEGAPIXELS, aspectRatios: FLUX3_RATIOS, seed: true },
  { id: "flux-2-flex", name: "FLUX.2 [flex]", path: "/v1/flux-2-flex", api: "flux2", maxReferences: 8, resolutions: FLUX2_MEGAPIXELS, aspectRatios: FLUX3_RATIOS, seed: true },
  { id: "flux-2-klein-9b", name: "FLUX.2 [klein] 9B", path: "/v1/flux-2-klein-9b", api: "flux2", maxReferences: 4, resolutions: FLUX2_MEGAPIXELS, aspectRatios: FLUX3_RATIOS, seed: true },
  { id: "flux-2-klein-4b", name: "FLUX.2 [klein] 4B", path: "/v1/flux-2-klein-4b", api: "flux2", maxReferences: 4, resolutions: FLUX2_MEGAPIXELS, aspectRatios: FLUX3_RATIOS, seed: true },
  { id: "flux-kontext-max", name: "FLUX.1 Kontext [max]", path: "/v1/flux-kontext-max", api: "kontext", maxReferences: 4, resolutions: [], aspectRatios: FREE_RATIOS, seed: true },
  { id: "flux-kontext-pro", name: "FLUX.1 Kontext [pro]", path: "/v1/flux-kontext-pro", api: "kontext", maxReferences: 4, resolutions: [], aspectRatios: FREE_RATIOS, seed: true },
  { id: "flux-pro-1.1-ultra", name: "FLUX1.1 [pro] Ultra", path: "/v1/flux-pro-1.1-ultra", api: "ultra", maxReferences: 0, resolutions: [], aspectRatios: FREE_RATIOS, seed: true }
];

/** NodeTool resolution → FLUX 3 Video `resolution`. 1080p and up run the video upsampler. */
const VIDEO_RESOLUTIONS: Record<string, string> = { "720p": "hd", "1080p": "fhd", "1440p": "qhd", "4k": "uhd" };
const VIDEO_RATIOS = ["21:9", "2:1", "16:9", "4:3", "1:1", "3:4", "9:16", "9:21"];
const VIDEO_PATH = "/v1/flux-3-video";
// https://docs.bfl.ai/api-reference/utility/generate-a-video-with-flux-3.md
const VIDEO_MODELS: readonly VideoModel[] = [
  {
    id: "flux-3-video",
    name: "FLUX 3 Video",
    provider: PROVIDER_IDS.BFL,
    supportedTasks: ["text_to_video", "image_to_video", "extend_video"],
    durations: range(5, 20),
    resolutions: Object.keys(VIDEO_RESOLUTIONS),
    aspectRatios: VIDEO_RATIOS,
    endFrame: "optional"
  }
];

const MB = 1024 * 1024;
// One credit is $0.01 (https://docs.bfl.ai/quick_start/pricing.md).
const USD_PER_CREDIT = 0.01;
const INPUT_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGE_BYTES = 20 * MB;
// "Video inputs are mp4, up to 50 MB and 15 seconds."
// https://docs.bfl.ai/cookbook/video_edit_recast_continue.md
const MAX_VIDEO_BYTES = 50 * MB;
const IMAGE_POLL_INTERVAL_MS = 1500;
const VIDEO_POLL_INTERVAL_MS = 5000;
const IMAGE_TIMEOUT_SECONDS = 10 * 60;
const VIDEO_TIMEOUT_SECONDS = 30 * 60;

const CreatedSchema = z.object({
  id: z.string(),
  polling_url: z.string().nullish(),
  cost: z.number().nullish()
});

// https://docs.bfl.ai/api-reference/utility/get-result.md
const ResultSchema = z.object({
  id: z.string().nullish(),
  status: z.string(),
  result: z.unknown().optional(),
  details: z.unknown().optional(),
  /** Settled cost in credits, present once the task has finished. */
  cost: z.number().nullish()
});
type BflResult = z.infer<typeof ResultSchema>;

const READY = "Ready";
// Every other documented status ends the task without a result.
const PENDING = new Set(["Pending", "Reasoning", "Generating"]);

function imageSpec(modelId: string): ImageSpec {
  const spec = IMAGE_SPECS.find((candidate) => candidate.id === modelId);
  if (!spec) throw new Error(`Unknown BFL image model: ${modelId}`);
  return spec;
}

function videoModel(modelId: string): VideoModel {
  const model = VIDEO_MODELS.find((candidate) => candidate.id === modelId);
  if (!model) throw new Error(`Unknown BFL video model: ${modelId}`);
  return model;
}

function withNegative(prompt: string, negative?: string | null): string {
  return negative?.trim() ? `${prompt.trim()}\n\nDo not include: ${negative.trim()}` : prompt;
}

function nearest(values: readonly number[], target: number): number {
  return values.reduce((best, value) => (Math.abs(value - target) < Math.abs(best - target) ? value : best));
}

/** The supported ratio closest to a pixel size, compared on a log scale. */
function closestRatio(ratios: readonly string[], width: number, height: number): string {
  const target = Math.log(width / height);
  const score = (ratio: string) => {
    const [w = 1, h = 1] = ratio.split(":").map(Number);
    return Math.abs(Math.log(w / h) - target);
  };
  return ratios.reduce((best, ratio) => (score(ratio) < score(best) ? ratio : best));
}

function requireOption(model: string, kind: string, allowed: readonly string[], value: string): string {
  const match = allowed.find((option) => option.toLowerCase() === value.toLowerCase());
  if (!match) throw new Error(`BFL ${model} supports ${kind} ${allowed.join(", ")}, not ${value}`);
  return match;
}

/** Pixel size for a FLUX.2 request: `megapixels` area at `ratio`, in multiples of 16. */
function flux2Size(ratio: string, megapixels: number): { width: number; height: number } {
  const [w = 1, h = 1] = ratio.split(":").map(Number);
  const height = Math.sqrt((megapixels * 1_000_000 * h) / w);
  const snap = (value: number) => Math.max(64, Math.round(value / 16) * 16);
  return { width: snap((height * w) / h), height: snap(height) };
}

/** BFL takes inputs as an http(s) URL or raw Base64. */
function encodeImage(bytes: Uint8Array, role: string): string {
  const mime = sniffImageMime(bytes);
  if (!mime || !INPUT_MIMES.has(mime)) throw new Error(`BFL ${role} must be a JPEG, PNG, or WebP image`);
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`BFL ${role} exceeds the ${MAX_IMAGE_BYTES / MB} MB limit`);
  return Buffer.from(bytes).toString("base64");
}

/**
 * The `polling_url` names the cluster that took the task. It only receives
 * the key when it is an https URL on a bfl.ai host; anything else falls back
 * to `get_result` on the global host.
 */
export function resolveBflPollingURL(pollingUrl: string | null | undefined, id: string): string {
  if (pollingUrl) {
    try {
      const url = new URL(pollingUrl);
      if (url.protocol === "https:" && (url.hostname === "bfl.ai" || url.hostname.endsWith(".bfl.ai"))) {
        return url.toString();
      }
    } catch {
      // Fall through to the global host.
    }
  }
  return `${BFL_BASE_URL}/v1/get_result?id=${encodeURIComponent(id)}`;
}

function errorDetail(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const detail = (payload as { detail?: unknown }).detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => (item && typeof item === "object" ? (item as { msg?: unknown }).msg : undefined))
      .filter((msg): msg is string => typeof msg === "string");
    return messages.length > 0 ? messages.join("; ") : undefined;
  }
  return undefined;
}

/**
 * Black Forest Labs FLUX image and video generation, called directly with a
 * BFL API key. Every generation is an asynchronous task: submit it, poll the
 * returned `polling_url`, then download `result.sample`, which expires after
 * ten minutes.
 */
export class BflProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image", "image_to_image", "inpainting", "text_to_video", "image_to_video", "extend_video"];
  }

  static override requiredSecrets(): string[] {
    return ["BFL_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.BFL);
    const apiKey = secrets.BFL_API_KEY;
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new Error("BFL_API_KEY is required");
    }
    this.apiKey = apiKey.trim();
  }

  override getContainerEnv(): Record<string, string> {
    return { BFL_API_KEY: this.apiKey };
  }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    throw new Error("Black Forest Labs does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(_args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> {
    throw new Error("Black Forest Labs does not support chat generation");
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return IMAGE_SPECS.map((spec) => {
      const supportedTasks = spec.maxReferences > 0 ? ["text_to_image", "image_to_image"] : ["text_to_image"];
      if (spec.mask) supportedTasks.push("inpainting");
      const model: ImageModel = {
        id: spec.id,
        name: spec.name,
        provider: PROVIDER_IDS.BFL,
        supportedTasks,
        aspectRatios: spec.aspectRatios
      };
      if (spec.resolutions.length > 0) model.resolutions = spec.resolutions;
      return model;
    });
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [...VIDEO_MODELS];
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    if (!params.prompt?.trim()) throw new Error("BFL text-to-image requires a prompt");
    const spec = imageSpec(params.model.id);
    const body = this.imageBody(spec, params, params.aspectRatio, params.width, params.height);
    return this.generate(spec.path, body, "image", params.signal, IMAGE_TIMEOUT_SECONDS);
  }

  override async imageToImage(images: Uint8Array[], params: ImageToImageParams): Promise<Uint8Array> {
    if (!params.prompt?.trim()) throw new Error("BFL image-to-image requires a prompt");
    const spec = imageSpec(params.model.id);
    const body = this.imageBody(spec, params, params.aspectRatio, params.targetWidth, params.targetHeight);
    this.attachReferences(spec, body, images, spec.maxReferences);
    return this.generate(spec.path, body, "image", params.signal, IMAGE_TIMEOUT_SECONDS);
  }

  override async inpaint(images: Uint8Array[], params: InpaintingParams): Promise<Uint8Array> {
    if (!params.prompt?.trim()) throw new Error("BFL inpainting requires a prompt");
    const spec = imageSpec(params.model.id);
    if (!spec.mask) throw new Error(`BFL ${spec.id} does not take a mask`);
    if (!params.mask || params.mask.length === 0) throw new Error("BFL inpainting requires a mask");
    const body = this.imageBody(spec, params, params.aspectRatio, params.targetWidth, params.targetHeight);
    // The mask counts as the tenth input.
    this.attachReferences(spec, body, images, spec.maxReferences - 1);
    body.mask = encodeImage(params.mask, "mask");
    return this.generate(spec.path, body, "image", params.signal, IMAGE_TIMEOUT_SECONDS);
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    if (!params.prompt?.trim()) throw new Error("BFL text-to-video requires a prompt");
    const model = videoModel(params.model.id);
    const body = { mode: "t2v", prompt: withNegative(params.prompt, params.negativePrompt), ...this.videoSettings(model, params) };
    return this.generate(VIDEO_PATH, body, "video", params.signal, params.timeoutSeconds ?? VIDEO_TIMEOUT_SECONDS);
  }

  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    if (image.length === 0) throw new Error("BFL image-to-video requires a first frame");
    const model = videoModel(params.model.id);
    // One keyframe starts the video; two start and end it.
    const keyframes = [encodeImage(image, "first frame")];
    if (params.endImage && params.endImage.length > 0) keyframes.push(encodeImage(params.endImage, "last frame"));
    const prompt = params.prompt?.trim() ? withNegative(params.prompt, params.negativePrompt) : "";
    const body = { mode: "i2v", prompt, keyframes, ...this.videoSettings(model, params) };
    return this.generate(VIDEO_PATH, body, "video", params.signal, params.timeoutSeconds ?? VIDEO_TIMEOUT_SECONDS);
  }

  /**
   * `v2v` continues a clip from its final frames. The result is the new
   * segment only, and `duration` is its length
   * (https://docs.bfl.ai/cookbook/video_edit_recast_continue.md).
   */
  override async extendVideo(video: Uint8Array, params: ExtendVideoParams): Promise<Uint8Array> {
    if (video.length === 0) throw new Error("BFL video extension requires a source video");
    if (params.mode !== "end") throw new Error("BFL FLUX 3 Video extends videos at the end only");
    if (!params.prompt?.trim()) throw new Error("BFL video extension requires a prompt");
    if (video.length > MAX_VIDEO_BYTES) throw new Error(`BFL source video exceeds the ${MAX_VIDEO_BYTES / MB} MB limit`);
    videoModel(params.model.id);
    const body: Record<string, unknown> = {
      mode: "v2v",
      prompt: params.prompt,
      start_video: Buffer.from(video).toString("base64")
    };
    if (Number.isFinite(params.durationSeconds) && params.durationSeconds > 0) {
      body.duration = nearest(range(5, 15), Math.round(params.durationSeconds));
    }
    return this.generate(VIDEO_PATH, body, "video", params.signal, VIDEO_TIMEOUT_SECONDS);
  }

  private videoSettings(model: VideoModel, params: TextToVideoParams | ImageToVideoParams): Record<string, unknown> {
    const settings: Record<string, unknown> = {};
    if (params.resolution) {
      const resolution = requireOption(model.id, "resolutions", Object.keys(VIDEO_RESOLUTIONS), params.resolution);
      settings.resolution = VIDEO_RESOLUTIONS[resolution];
    }
    if (params.aspectRatio) {
      settings.aspect_ratio = requireOption(model.id, "aspect ratios", VIDEO_RATIOS, params.aspectRatio);
    }
    if (params.durationSeconds && params.durationSeconds > 0) {
      settings.duration = nearest(model.durations ?? range(5, 20), Math.round(params.durationSeconds));
    }
    return settings;
  }

  private imageBody(
    spec: ImageSpec,
    params: TextToImageParams | ImageToImageParams,
    ratio?: string | null,
    width?: number | null,
    height?: number | null
  ): Record<string, unknown> {
    const body: Record<string, unknown> = { prompt: withNegative(params.prompt, params.negativePrompt) };
    if (spec.mode) body.mode = spec.mode;
    if (spec.seed && typeof params.seed === "number" && params.seed >= 0) body.seed = params.seed;
    if (spec.api === "flux2" && spec.id === "flux-2-flex") {
      if (typeof params.numInferenceSteps === "number" && params.numInferenceSteps > 0) {
        body.steps = Math.min(50, Math.round(params.numInferenceSteps));
      }
      if (typeof params.guidanceScale === "number" && params.guidanceScale > 0) {
        body.guidance = Math.min(10, Math.max(1.5, params.guidanceScale));
      }
    }
    const hasSize = Boolean(width && height && width > 0 && height > 0);
    const pickedRatio = ratio
      ? requireOption(spec.id, "aspect ratios", spec.aspectRatios, ratio)
      : hasSize
        ? closestRatio(spec.aspectRatios, width as number, height as number)
        : undefined;
    const resolution = params.resolution && spec.resolutions.length > 0
      ? requireOption(spec.id, "resolutions", spec.resolutions, params.resolution)
      : undefined;

    if (spec.api === "flux3") {
      if (pickedRatio) body.aspect_ratio = pickedRatio;
      if (resolution) body.resolution = resolution;
    } else if (spec.api === "flux2") {
      if (hasSize && !ratio && !resolution) {
        body.width = Math.max(64, Math.round(width as number));
        body.height = Math.max(64, Math.round(height as number));
      } else if (pickedRatio || resolution) {
        Object.assign(body, flux2Size(pickedRatio ?? "1:1", Number.parseFloat(resolution ?? "1MP")));
      }
    } else if (pickedRatio) {
      body.aspect_ratio = pickedRatio;
    }
    return body;
  }

  private attachReferences(spec: ImageSpec, body: Record<string, unknown>, images: Uint8Array[], max: number): void {
    const sources = images.filter((image) => image.length > 0);
    if (sources.length === 0) throw new Error("BFL image editing requires at least one image");
    if (spec.maxReferences === 0) throw new Error(`BFL ${spec.id} does not take reference images`);
    if (sources.length > max) {
      throw new Error(`BFL ${spec.id} accepts at most ${max} reference image${max === 1 ? "" : "s"}`);
    }
    const encoded = sources.map((image, index) =>
      encodeImage(image, sources.length > 1 ? `reference image ${index + 1}` : "reference image")
    );
    if (spec.api === "flux3") {
      body.images = encoded;
      return;
    }
    encoded.forEach((image, index) => {
      body[index === 0 ? "input_image" : `input_image_${index + 1}`] = image;
    });
  }

  private headers(json = false): Record<string, string> {
    const headers: Record<string, string> = { "x-key": this.apiKey, Accept: "application/json" };
    if (json) headers["Content-Type"] = "application/json";
    return headers;
  }

  private async generate(
    path: string,
    body: Record<string, unknown>,
    noun: "image" | "video",
    signal: AbortSignal | undefined,
    timeoutSeconds: number
  ): Promise<Uint8Array> {
    signal?.throwIfAborted();
    // Submission is billed, so it is never retried.
    const response = await fetch(`${BFL_BASE_URL}${path}`, {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(body),
      signal
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = errorDetail(payload);
      const hint = response.status === 402 ? " (insufficient credits)" : "";
      throw new Error(`BFL ${noun} submission failed: HTTP ${response.status}${hint}${detail ? `: ${detail}` : ""}`);
    }
    const created = CreatedSchema.safeParse(payload);
    if (!created.success) throw new Error(`BFL ${noun} submission returned no task id`);
    const id = created.data.id;
    await recordGenerationReceiptAsync({ provider_request_id: id });

    const result = await this.poll(
      resolveBflPollingURL(created.data.polling_url, id),
      noun,
      noun === "video" ? VIDEO_POLL_INTERVAL_MS : IMAGE_POLL_INTERVAL_MS,
      signal,
      timeoutSeconds
    );
    const credits = result.cost ?? created.data.cost;
    if (typeof credits === "number" && Number.isFinite(credits)) {
      recordGenerationReceipt({
        cost: {
          amount: credits * USD_PER_CREDIT,
          currency: "USD",
          billing_unit: "credits",
          quantity: credits,
          unit_price: USD_PER_CREDIT
        }
      });
    }
    if (result.status !== READY) {
      const detail = result.details ? `: ${JSON.stringify(result.details)}` : "";
      throw new Error(`BFL ${noun} task ${id} ended with status ${result.status}${detail}`);
    }
    const sample = result.result && typeof result.result === "object"
      ? (result.result as { sample?: unknown }).sample
      : undefined;
    if (typeof sample !== "string" || !sample) throw new Error(`BFL ${noun} task ${id} is ready without a result URL`);
    return this.download(sample, signal);
  }

  /**
   * BFL documents no cancel endpoint, so a stopped or timed-out run leaves
   * the task to finish upstream; the caller only stops waiting for it.
   */
  private async poll(
    url: string,
    noun: string,
    interval: number,
    signal: AbortSignal | undefined,
    timeoutSeconds: number
  ): Promise<BflResult> {
    let current: BflResult = { status: "Pending" };
    const deadline = Date.now() + timeoutSeconds * 1000;
    const timeoutError = () => new Error(`BFL ${noun} task timed out while ${current.status}`);
    const timeout = new AbortController();
    const pollSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    const timer = setTimeout(() => timeout.abort(timeoutError()), Math.max(0, deadline - Date.now()));
    const checkDeadline = () => {
      pollSignal.throwIfAborted();
      if (Date.now() >= deadline) throw timeoutError();
    };
    try {
      while (PENDING.has(current.status)) {
        checkDeadline();
        await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), pollSignal);
        checkDeadline();
        const response = await fetchWithRetry(url, { headers: this.headers(), signal: pollSignal });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const detail = errorDetail(payload);
          throw new Error(`BFL ${noun} status failed: HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        }
        const parsed = ResultSchema.safeParse(payload);
        if (!parsed.success) throw new Error(`BFL ${noun} status returned an invalid result`);
        current = parsed.data;
      }
      return current;
    } finally {
      clearTimeout(timer);
    }
  }

  private async download(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    // The result is already billed, so transient CDN failures are retried.
    const response = await fetchWithRetry(url, { signal }, {
      fetchImpl: async (input, init) => {
        const response = await safeFetch(String(input), init);
        if (!response.ok) return response;
        // Read inside the retry boundary so a broken stream retries the download, not the generation.
        return new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers });
      }
    });
    if (!response.ok) throw new Error(`BFL result download failed: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
