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
  Message,
  ProviderStreamItem,
  TextToImageParams,
  TextToVideoParams,
  UpscaleVideoParams,
  VideoModel,
  VideoToVideoParams
} from "./types.js";
import { mp4DurationSeconds } from "./video-duration.js";
import { sniffVideoMimeOrNull } from "./video-mime.js";

/** PixelDojo API v1 (https://pixeldojo.ai/api-platform, https://pixeldojo.ai/llm.txt). */
export const PIXELDOJO_BASE_URL = "https://pixeldojo.ai/api/v1";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

// Ratios listed on the p-image, p-image-edit and p-video model pages.
const RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3"];

const P_IMAGE = "p-image";
const P_IMAGE_EDIT = "p-image-edit";
const P_VIDEO = "p-video";
const P_VIDEO_EDIT = "p-video-edit";
const GROK_VIDEO_EXTEND = "grok-video-extend";
const P_VIDEO_UPSCALE = "p-video-upscale";

const IMAGE_MODELS: readonly ImageModel[] = [
  { id: P_IMAGE, name: "P-Image", provider: PROVIDER_IDS.PIXELDOJO, supportedTasks: ["text_to_image"], aspectRatios: RATIOS },
  {
    id: P_IMAGE_EDIT,
    name: "P-Image Edit",
    provider: PROVIDER_IDS.PIXELDOJO,
    supportedTasks: ["image_to_image"],
    aspectRatios: RATIOS
  }
];

const UPSCALE_TARGETS = ["720p", "1080p", "2k", "4k"];

const VIDEO_MODELS: readonly VideoModel[] = [
  {
    id: P_VIDEO,
    name: "P-Video",
    provider: PROVIDER_IDS.PIXELDOJO,
    supportedTasks: ["text_to_video", "image_to_video"],
    durations: range(1, 20),
    resolutions: ["720p", "1080p"],
    aspectRatios: RATIOS,
    endFrame: "optional"
  },
  { id: P_VIDEO_EDIT, name: "P-Video Edit", provider: PROVIDER_IDS.PIXELDOJO, supportedTasks: ["video_to_video"] },
  {
    id: GROK_VIDEO_EXTEND,
    name: "Grok Video Extend",
    provider: PROVIDER_IDS.PIXELDOJO,
    supportedTasks: ["extend_video"],
    durations: range(2, 10)
  },
  {
    id: P_VIDEO_UPSCALE,
    name: "P-Video Upscale",
    provider: PROVIDER_IDS.PIXELDOJO,
    supportedTasks: ["upscale_video"],
    resolutions: UPSCALE_TARGETS
  }
];

const MIB = 1024 * 1024;
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIMES = new Set(["video/mp4", "video/quicktime"]);
// p-image-edit takes 1 to 5 images, p-video-edit up to 4 references.
const MAX_EDIT_IMAGES = 5;
const MAX_VIDEO_EDIT_REFERENCES = 4;
// p-video-edit: "Maximum 15 seconds". grok-video-extend: 2 to 15 seconds, and
// "a clip exactly 15 seconds is refused as too long".
const MAX_EDIT_SECONDS = 15;
const MIN_EXTEND_SECONDS = 2;
// p-video-upscale: "max 50 MB", and per-target length limits.
const MAX_UPSCALE_BYTES = 50 * MIB;
const UPSCALE_MAX_SECONDS: Record<string, number> = { "720p": 80, "1080p": 40, "2k": 20, "4k": 10 };
// llm.txt asks for polling with backoff "starting at 2s and capping at 30s".
const FIRST_POLL_MS = 2000;
const MAX_POLL_MS = 30_000;
const IMAGE_TIMEOUT_SECONDS = 10 * 60;
const VIDEO_TIMEOUT_SECONDS = 60 * 60;

const JobSchema = z.object({
  jobId: z.string(),
  status: z.string(),
  priceUsd: z.number().nullish(),
  output: z
    .object({ video: z.string().nullish(), images: z.array(z.string()).nullish() })
    .nullish(),
  error: z.unknown().optional()
});
type PixelDojoJob = z.infer<typeof JobSchema>;

const UploadSchema = z.object({ url: z.string() });

const PENDING = new Set(["pending", "processing", "queued", "running"]);
// llm.txt names `completed`; the synonyms guard against a renamed success state
// being reported as a failure.
const SUCCEEDED = new Set(["completed", "succeeded", "success"]);

function imageModel(modelId: string, task: string): ImageModel {
  const model = IMAGE_MODELS.find((candidate) => candidate.id === modelId);
  if (!model?.supportedTasks?.includes(task)) throw new Error(`PixelDojo has no ${task} image model ${modelId}`);
  return model;
}

function videoModel(modelId: string, task: string): VideoModel {
  const model = VIDEO_MODELS.find((candidate) => candidate.id === modelId);
  if (!model?.supportedTasks?.includes(task)) throw new Error(`PixelDojo has no ${task} video model ${modelId}`);
  return model;
}

function requireOption(model: string, kind: string, allowed: readonly string[], value: string): string {
  const match = allowed.find((option) => option.toLowerCase() === value.toLowerCase());
  if (!match) throw new Error(`PixelDojo ${model} supports ${kind} ${allowed.join(", ")}, not ${value}`);
  return match;
}

function nearest(values: readonly number[], target: number): number {
  return values.reduce((best, value) => (Math.abs(value - target) < Math.abs(best - target) ? value : best));
}

function withNegative(prompt: string | null | undefined, negative: string | null | undefined): string {
  const text = prompt?.trim() ?? "";
  return negative?.trim() ? `${text}\n\nDo not include: ${negative.trim()}` : text;
}

/** Message from `{ "error": "..." }` or `{ "error": { "code", "message" } }`. */
function errorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const error = (payload as { error?: unknown }).error;
  if (typeof error === "string") return error;
  if (!error || typeof error !== "object") return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  const text = [code, message].filter((part) => typeof part === "string" && part).join(": ");
  return text || undefined;
}

function statusHint(status: number): string {
  if (status === 402) return " (insufficient PixelDojo credits)";
  if (status === 410) return " (job expired)";
  if (status === 429) return " (rate limited)";
  return "";
}

/** The rung PixelDojo names for an upscale target such as "2160p" or "4K". */
function upscaleTarget(params: UpscaleVideoParams): string {
  const requested = params.targetResolution?.trim().toLowerCase();
  if (!requested) {
    if (params.scale && params.scale >= 4) return "4k";
    return "1080p";
  }
  const aliases: Record<string, string> = { "1440p": "2k", "2160p": "4k", uhd: "4k", fhd: "1080p", hd: "720p" };
  return requireOption(P_VIDEO_UPSCALE, "targets", UPSCALE_TARGETS, aliases[requested] ?? requested);
}

/**
 * PixelDojo's own and resold models (P-Image, P-Video, Grok video extend),
 * billed to the user's PixelDojo credits with their own key. Media inputs go
 * through PixelDojo's 24-hour upload storage, jobs are submitted once with an
 * Idempotency-Key and polled with backoff until they settle. Limits PixelDojo
 * documents are checked before anything is uploaded or billed.
 */
export class PixelDojoProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image", "image_to_image", "text_to_video", "image_to_video", "video_to_video", "extend_video", "upscale_video"];
  }

  static override requiredSecrets(): string[] {
    return ["PIXELDOJO_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.PIXELDOJO);
    const apiKey = secrets.PIXELDOJO_API_KEY;
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new Error("PIXELDOJO_API_KEY is required");
    }
    this.apiKey = apiKey.trim();
  }

  override getContainerEnv(): Record<string, string> {
    return { PIXELDOJO_API_KEY: this.apiKey };
  }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    throw new Error("PixelDojo does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(_args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> {
    throw new Error("PixelDojo does not support chat generation");
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return IMAGE_MODELS.map((model) => ({ ...model }));
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return VIDEO_MODELS.map((model) => ({ ...model }));
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const model = imageModel(params.model.id, "text_to_image");
    const prompt = withNegative(params.prompt, params.negativePrompt);
    if (!prompt) throw new Error("PixelDojo image generation requires a prompt");
    const input: Record<string, unknown> = { prompt };
    if (params.aspectRatio) input.aspect_ratio = requireOption(model.id, "aspect ratios", RATIOS, params.aspectRatio);
    return this.generate(model.id, input, "image", params.signal, IMAGE_TIMEOUT_SECONDS);
  }

  override async imageToImage(images: Uint8Array[], params: ImageToImageParams): Promise<Uint8Array> {
    const model = imageModel(params.model.id, "image_to_image");
    const prompt = withNegative(params.prompt, params.negativePrompt);
    if (!prompt) throw new Error("PixelDojo image editing requires a prompt");
    const sources = images.filter((image) => image.length > 0);
    if (sources.length === 0) throw new Error("PixelDojo image editing requires a source image");
    if (sources.length > MAX_EDIT_IMAGES) throw new Error(`PixelDojo ${model.id} takes at most ${MAX_EDIT_IMAGES} images`);
    const input: Record<string, unknown> = { prompt };
    if (params.aspectRatio) input.aspect_ratio = requireOption(model.id, "aspect ratios", RATIOS, params.aspectRatio);
    sources.forEach((image, index) => this.checkImage(image, `image ${index + 1}`));
    input.images = await this.uploadAll(sources, "image", params.signal);
    return this.generate(model.id, input, "image", params.signal, IMAGE_TIMEOUT_SECONDS);
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    const model = videoModel(params.model.id, "text_to_video");
    const prompt = withNegative(params.prompt, params.negativePrompt);
    if (!prompt) throw new Error("PixelDojo video generation requires a prompt");
    const input = { prompt, ...this.videoSettings(model, params) };
    return this.generate(model.id, input, "video", params.signal, params.timeoutSeconds ?? VIDEO_TIMEOUT_SECONDS);
  }

  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    const model = videoModel(params.model.id, "image_to_video");
    const prompt = withNegative(params.prompt, params.negativePrompt);
    if (!prompt) throw new Error("PixelDojo image-to-video requires a prompt");
    if (image.length === 0) throw new Error("PixelDojo image-to-video requires a first frame");
    const input: Record<string, unknown> = { prompt, ...this.videoSettings(model, params) };
    // Check both frames before uploading either, so a bad last frame spends nothing.
    this.checkImage(image, "first frame");
    const endImage = params.endImage && params.endImage.length > 0 ? params.endImage : null;
    if (endImage) this.checkImage(endImage, "last frame");
    input.image = await this.upload(image, "first frame", params.signal);
    if (endImage) input.last_frame_image = await this.upload(endImage, "last frame", params.signal);
    return this.generate(model.id, input, "video", params.signal, params.timeoutSeconds ?? VIDEO_TIMEOUT_SECONDS);
  }

  override async videoToVideo(video: Uint8Array, params: VideoToVideoParams): Promise<Uint8Array> {
    const model = videoModel(params.model.id, "video_to_video");
    const prompt = withNegative(params.prompt, params.negativePrompt);
    if (!prompt) throw new Error("PixelDojo video editing requires a prompt");
    this.checkVideo(video, "source video", { maxSeconds: MAX_EDIT_SECONDS, inclusive: true });
    const references = (params.referenceImages ?? []).filter((image) => image.length > 0);
    if (references.length > MAX_VIDEO_EDIT_REFERENCES) {
      throw new Error(`PixelDojo ${model.id} takes at most ${MAX_VIDEO_EDIT_REFERENCES} reference images`);
    }
    references.forEach((image, index) => this.checkImage(image, `reference image ${index + 1}`));
    const input: Record<string, unknown> = { prompt };
    if (typeof params.seed === "number" && params.seed >= 0) input.seed = params.seed;
    input.video = await this.upload(video, "source video", params.signal);
    if (references.length > 0) input.images = await this.uploadAll(references, "reference image", params.signal);
    return this.generate(model.id, input, "video", params.signal, VIDEO_TIMEOUT_SECONDS);
  }

  /** grok-video-extend returns the source clip with the new footage appended. */
  override async extendVideo(video: Uint8Array, params: ExtendVideoParams): Promise<Uint8Array> {
    const model = videoModel(params.model.id, "extend_video");
    if (params.mode !== "end") throw new Error("PixelDojo extends videos at the end only");
    if (!params.prompt?.trim()) throw new Error("PixelDojo video extension requires a prompt");
    this.checkVideo(video, "source video", { minSeconds: MIN_EXTEND_SECONDS, maxSeconds: MAX_EDIT_SECONDS, inclusive: false });
    const input: Record<string, unknown> = { prompt: params.prompt.trim() };
    if (Number.isFinite(params.durationSeconds) && params.durationSeconds > 0) {
      input.extension_duration = nearest(model.durations ?? range(2, 10), Math.round(params.durationSeconds));
    }
    input.video_url = await this.upload(video, "source video", params.signal);
    return this.generate(model.id, input, "video", params.signal, VIDEO_TIMEOUT_SECONDS);
  }

  override async upscaleVideo(video: Uint8Array, params: UpscaleVideoParams): Promise<Uint8Array> {
    const model = videoModel(params.model.id, "upscale_video");
    const target = upscaleTarget(params);
    this.checkVideo(video, "source video", { maxSeconds: UPSCALE_MAX_SECONDS[target], inclusive: true, maxBytes: MAX_UPSCALE_BYTES, target });
    const input: Record<string, unknown> = { target };
    input.video = await this.upload(video, "source video", params.signal);
    return this.generate(model.id, input, "video", params.signal, params.timeoutSeconds ?? VIDEO_TIMEOUT_SECONDS);
  }

  private videoSettings(model: VideoModel, params: TextToVideoParams | ImageToVideoParams): Record<string, unknown> {
    const settings: Record<string, unknown> = {};
    if (params.resolution) settings.resolution = requireOption(model.id, "resolutions", model.resolutions ?? [], params.resolution);
    if (params.aspectRatio) settings.aspect_ratio = requireOption(model.id, "aspect ratios", RATIOS, params.aspectRatio);
    if (params.durationSeconds && params.durationSeconds > 0) {
      settings.duration = nearest(model.durations ?? range(1, 20), Math.round(params.durationSeconds));
    }
    if (typeof params.seed === "number" && params.seed >= 0) settings.seed = params.seed;
    return settings;
  }

  private checkImage(bytes: Uint8Array, role: string): string {
    const mime = sniffImageMime(bytes);
    if (!mime || !IMAGE_MIMES.has(mime)) throw new Error(`PixelDojo ${role} must be a JPEG, PNG, or WebP image`);
    return mime;
  }

  /**
   * Refuses a clip PixelDojo would refuse, before it is uploaded or billed.
   * A clip whose length cannot be read is passed through for PixelDojo to judge.
   */
  private checkVideo(
    bytes: Uint8Array,
    role: string,
    limits: { minSeconds?: number; maxSeconds: number; inclusive: boolean; maxBytes?: number; target?: string }
  ): string {
    if (bytes.length === 0) throw new Error(`PixelDojo requires a ${role}`);
    const mime = sniffVideoMimeOrNull(bytes);
    if (!mime || !VIDEO_MIMES.has(mime)) throw new Error(`PixelDojo ${role} must be an MP4 or MOV file`);
    if (limits.maxBytes && bytes.length > limits.maxBytes) {
      throw new Error(`PixelDojo ${role} exceeds the ${limits.maxBytes / MIB} MB limit`);
    }
    const seconds = mp4DurationSeconds(bytes);
    if (seconds === null) return mime;
    const forTarget = limits.target ? ` for ${limits.target}` : "";
    const tooLong = limits.inclusive ? seconds > limits.maxSeconds : seconds >= limits.maxSeconds;
    if (tooLong) {
      const bound = limits.inclusive ? `up to ${limits.maxSeconds}` : `under ${limits.maxSeconds}`;
      throw new Error(`PixelDojo takes a ${role} ${bound} seconds long${forTarget}, not ${seconds.toFixed(1)} seconds`);
    }
    if (limits.minSeconds && seconds < limits.minSeconds) {
      throw new Error(`PixelDojo takes a ${role} at least ${limits.minSeconds} seconds long, not ${seconds.toFixed(1)} seconds`);
    }
    return mime;
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" };
  }

  private async uploadAll(images: Uint8Array[], role: string, signal?: AbortSignal): Promise<string[]> {
    const urls: string[] = [];
    for (const [index, image] of images.entries()) urls.push(await this.upload(image, `${role} ${index + 1}`, signal));
    return urls;
  }

  /** Uploads are free and expire after a day, so a retried upload only leaves a spare copy. */
  private async upload(bytes: Uint8Array, role: string, signal?: AbortSignal): Promise<string> {
    const mime = sniffImageMime(bytes) ?? sniffVideoMimeOrNull(bytes) ?? "application/octet-stream";
    const ext = mime === "video/quicktime" ? "mov" : (mime.split("/")[1] ?? "bin");
    const response = await fetchWithRetry(
      `${PIXELDOJO_BASE_URL}/upload`,
      {
        method: "POST",
        headers: this.headers(),
        // A fresh body per attempt, since a FormData stream is consumed by the first send.
        get body() {
          const form = new FormData();
          form.set("file", new File([new Uint8Array(bytes)], `source.${ext}`, { type: mime }));
          return form;
        },
        redirect: "error",
        signal
      },
      { idempotentOnly: false, maxAttempts: 3 }
    );
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = errorMessage(payload);
      throw new Error(`PixelDojo ${role} upload failed: HTTP ${response.status}${statusHint(response.status)}${detail ? `: ${detail}` : ""}`);
    }
    const parsed = UploadSchema.safeParse(payload);
    if (!parsed.success || !parsed.data.url.startsWith("https://")) throw new Error(`PixelDojo ${role} upload returned no URL`);
    return parsed.data.url;
  }

  private async generate(
    model: string,
    input: Record<string, unknown>,
    kind: "image" | "video",
    signal: AbortSignal | undefined,
    timeoutSeconds: number
  ): Promise<Uint8Array> {
    signal?.throwIfAborted();
    // A submission is sent once: PixelDojo may have started and billed a job
    // before an error reaches us. The Idempotency-Key lets PixelDojo drop a
    // duplicate of this request if the transport resends it.
    const response = await fetch(
      `${PIXELDOJO_BASE_URL}/models/${encodeURIComponent(model)}/run`,
      {
        method: "POST",
        headers: {
          ...this.headers(),
          "Content-Type": "application/json",
          "Idempotency-Key": `nodetool-${globalThis.crypto.randomUUID()}`
        },
        body: JSON.stringify(input),
        redirect: "error",
        signal
      }
    );
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = errorMessage(payload);
      throw new Error(`PixelDojo ${model} submission failed: HTTP ${response.status}${statusHint(response.status)}${detail ? `: ${detail}` : ""}`);
    }
    const created = JobSchema.safeParse(payload);
    if (!created.success) throw new Error(`PixelDojo ${model} submission returned no job`);
    await recordGenerationReceiptAsync({ provider_request_id: created.data.jobId });
    this.recordCost(created.data);

    const job = await this.waitForJob(created.data, signal, timeoutSeconds);
    if (!SUCCEEDED.has(job.status)) {
      throw new Error(`PixelDojo job ${job.jobId} ${job.status}: ${errorMessage(job) ?? "no reason given"}`);
    }
    const url = kind === "video" ? job.output?.video : job.output?.images?.find((candidate) => candidate.length > 0);
    if (!url) throw new Error(`PixelDojo job ${job.jobId} completed without an output URL`);
    const bytes = await this.download(url, signal);
    const valid = kind === "image" ? sniffImageMime(bytes) : sniffVideoMimeOrNull(bytes);
    if (!valid) throw new Error(`PixelDojo job ${job.jobId} returned a file that is not ${kind === "image" ? "an image" : "a video"}`);
    return bytes;
  }

  private recordCost(job: PixelDojoJob): void {
    const amount = job.priceUsd;
    if (typeof amount !== "number" || !Number.isFinite(amount)) return;
    recordGenerationReceipt({
      cost: { amount, currency: "USD", billing_unit: "usd", quantity: amount, unit_price: 1 }
    });
  }

  /**
   * Polls with backoff from 2 to 30 seconds, as PixelDojo asks. A status
   * request that fails with a network error, 429 or 5xx is retried inside
   * fetchWithRetry, so one bad poll does not abandon a job already billed.
   */
  private async waitForJob(created: PixelDojoJob, signal: AbortSignal | undefined, timeoutSeconds: number): Promise<PixelDojoJob> {
    const path = `${PIXELDOJO_BASE_URL}/jobs/${encodeURIComponent(created.jobId)}`;
    const timeout = new AbortController();
    const pollingSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    const timer = setTimeout(() => timeout.abort(), timeoutSeconds * 1000);
    let current = created;
    let delay = FIRST_POLL_MS;
    try {
      while (PENDING.has(current.status)) {
        await sleep(delay, pollingSignal);
        delay = Math.min(delay * 2, MAX_POLL_MS);
        const response = await fetchWithRetry(path, { headers: this.headers(), redirect: "error", signal: pollingSignal });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const detail = errorMessage(payload);
          throw new Error(`PixelDojo job ${created.jobId} status failed: HTTP ${response.status}${statusHint(response.status)}${detail ? `: ${detail}` : ""}`);
        }
        const parsed = JobSchema.safeParse(payload);
        if (!parsed.success) throw new Error(`PixelDojo job ${created.jobId} status returned an invalid job`);
        current = parsed.data;
      }
    } catch (error) {
      if (signal?.aborted) signal.throwIfAborted();
      // PixelDojo has no cancel endpoint, so a job that is still running finishes and is billed.
      if (timeout.signal.aborted) throw new Error(`PixelDojo job ${created.jobId} timed out while ${current.status}`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return current;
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
    if (!response.ok) throw new Error(`PixelDojo result download failed: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
