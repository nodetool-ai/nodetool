import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { z } from "zod";
import { recordGenerationReceipt, recordGenerationReceiptAsync } from "../generation-receipt.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { fetchWithRetry, sleep } from "./http-transport.js";
import { sniffImageMime } from "./image-mime.js";
import { safeFetch } from "./safe-url.js";
import type {
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  Message,
  ProviderStreamItem,
  TextToImageParams,
  TextToVideoParams,
  VideoModel
} from "./types.js";

/** Studio Router API (https://api.studiorouter.com/openapi.json). */
export const STUDIOROUTER_BASE_URL = "https://api.studiorouter.com";

const UPLOAD_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MIB = 1024 * 1024;
// "image, video or audio; max 50 MB" (POST /v1/files).
const MAX_UPLOAD_BYTES = 50 * MIB;
const CATALOG_TTL_MS = 10 * 60 * 1000;
// GET /v1/jobs/{id} long-polls for up to 50 seconds.
const LONG_POLL_SECONDS = 30;
const POLL_PAUSE_MS = 1000;
const FREE_SLOT_PAUSE_MS = 5000;
const IMAGE_TIMEOUT_SECONDS = 10 * 60;
const VIDEO_TIMEOUT_SECONDS = 30 * 60;
const PENDING = new Set(["queued", "running"]);

const OptionSchema = z.object({
  name: z.string(),
  values: z.array(z.union([z.string(), z.number()])).optional(),
  min: z.number().optional(),
  max: z.number().optional()
});
const ModeSchema = z.object({
  mode: z.string(),
  inputs: z.array(z.object({ name: z.string(), max: z.number().optional() })),
  options: z.array(OptionSchema)
});
const CatalogModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  modes: z.array(ModeSchema)
});
const CatalogSchema = z.object({ data: z.array(CatalogModelSchema) });
type Mode = z.infer<typeof ModeSchema>;
type CatalogModel = z.infer<typeof CatalogModelSchema>;

const ErrorSchema = z.object({ code: z.string(), message: z.string() });
const JobSchema = z.object({
  id: z.string(),
  status: z.string(),
  output: z.array(z.object({ url: z.string() })).nullish(),
  error: ErrorSchema.nullish(),
  cost_usd: z.number().nullish()
});
type Job = z.infer<typeof JobSchema>;

const UploadSchema = z.object({ url: z.string() });

type MediaParams = TextToImageParams | ImageToImageParams | TextToVideoParams | ImageToVideoParams;

/** The catalog is public and the same for every key, so all instances share one copy. */
let catalog: { models: Promise<CatalogModel[]>; expiresAt: number } | null = null;

async function fetchCatalog(): Promise<CatalogModel[]> {
  const response = await fetchWithRetry(`${STUDIOROUTER_BASE_URL}/v1/models`, {}, { maxAttempts: 3 });
  if (!response.ok) throw new Error(`Studio Router model list failed: HTTP ${response.status}`);
  const parsed = CatalogSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error("Studio Router returned an invalid model list");
  return parsed.data.data;
}

function listCatalog(): Promise<CatalogModel[]> {
  if (!catalog || Date.now() >= catalog.expiresAt) {
    const entry = { models: fetchCatalog(), expiresAt: Date.now() + CATALOG_TTL_MS };
    // Keep only a successful listing, so an outage does not outlive itself.
    entry.models.catch(() => {
      if (catalog === entry) catalog = null;
    });
    catalog = entry;
  }
  return catalog.models;
}

const findMode = (model: CatalogModel, mode: string) => model.modes.find((candidate) => candidate.mode === mode);
const findOption = (mode: Mode, name: string) => mode.options.find((option) => option.name === name);

function optionValues(mode: Mode, name: string): string[] | undefined {
  const values = findOption(mode, name)?.values?.map(String);
  return values && values.length > 0 ? values : undefined;
}

/** `[task, catalog mode]` pairs the model has, in order. */
function tasksOf(model: CatalogModel, pairs: readonly (readonly [string, string])[]) {
  return pairs.flatMap(([task, name]) => {
    const mode = findMode(model, name);
    return mode ? [{ task, mode }] : [];
  });
}

/** Lines per "720p" or "2k" label, to compare one with another. */
function resolutionSize(label: string): number {
  const match = /^(\d+(?:\.\d+)?)(p|k)$/i.exec(label.trim());
  if (!match) return Number.NaN;
  return Number(match[1]) * (match[2]?.toLowerCase() === "k" ? 540 : 1);
}

/** The supported resolution closest to the requested one: nodes default to 1080p, which some models lack. */
function nearestResolution(allowed: readonly string[], requested: string): string | undefined {
  const target = resolutionSize(requested);
  if (Number.isNaN(target)) return undefined;
  const distance = (label: string) => Math.abs(resolutionSize(label) - target);
  return allowed
    .filter((label) => !Number.isNaN(resolutionSize(label)))
    .sort((a, b) => distance(a) - distance(b))[0];
}

function ratioValue(ratio: string): number {
  const [width = Number.NaN, height = Number.NaN] = ratio.split(":").map(Number);
  return Math.log(width / height);
}

function resolveAspectRatio(allowed: readonly string[], params: MediaParams): string | undefined {
  if (params.aspectRatio && !["auto", "adaptive"].includes(params.aspectRatio.toLowerCase())) {
    if (allowed.includes(params.aspectRatio)) return params.aspectRatio;
    throw new Error(
      `Studio Router ${params.model.id} supports aspect ratios ${allowed.join(", ")}, not ${params.aspectRatio}`
    );
  }
  const width = "width" in params ? params.width : "targetWidth" in params ? params.targetWidth : null;
  const height = "height" in params ? params.height : "targetHeight" in params ? params.targetHeight : null;
  if (!width || !height || width <= 0 || height <= 0) return undefined;
  const target = Math.log(width / height);
  const distance = (ratio: string) => Math.abs(ratioValue(ratio) - target);
  return allowed.reduce((best, ratio) => (distance(ratio) < distance(best) ? ratio : best));
}

/** Request `options`, limited to what the catalog lists for the mode: the API refuses any other. */
function buildOptions(mode: Mode, params: MediaParams): Record<string, unknown> {
  const options: Record<string, unknown> = {};

  const resolutions = optionValues(mode, "resolution");
  const resolution = resolutions && params.resolution ? nearestResolution(resolutions, params.resolution) : undefined;
  if (resolution) options.resolution = resolution;

  // Absent on modes where the output always follows the first frame.
  const ratios = optionValues(mode, "aspect_ratio");
  const ratio = ratios ? resolveAspectRatio(ratios, params) : undefined;
  if (ratio) options.aspect_ratio = ratio;

  const duration = findOption(mode, "duration");
  if (duration && "durationSeconds" in params && params.durationSeconds && params.durationSeconds > 0) {
    const { min = 1, max = Number.POSITIVE_INFINITY } = duration;
    options.duration = Math.min(max, Math.max(min, Math.round(params.durationSeconds)));
  }

  const seed = findOption(mode, "seed");
  if (seed && typeof params.seed === "number" && params.seed >= 0 && params.seed <= (seed.max ?? params.seed)) {
    options.seed = params.seed;
  }

  if ("quality" in params && params.quality) {
    const quality = params.quality.toLowerCase();
    if (optionValues(mode, "quality")?.includes(quality)) options.quality = quality;
  }

  if ("background" in params && params.background === "transparent") {
    if (!findOption(mode, "transparent_background")) {
      throw new Error(`Studio Router ${params.model.id} cannot make a transparent background`);
    }
    options.transparent_background = true;
  }

  const negativePrompt = params.negativePrompt?.trim();
  if (negativePrompt && findOption(mode, "negative_prompt")) options.negative_prompt = negativePrompt;
  return options;
}

function buildPrompt(mode: Mode, params: MediaParams): string {
  const prompt = params.prompt?.trim() ?? "";
  const negativePrompt = params.negativePrompt?.trim();
  if (!prompt || !negativePrompt || findOption(mode, "negative_prompt")) return prompt;
  return `${prompt}\n\nDo not include: ${negativePrompt}`;
}

/** Reads `{ "error": { "code", "message" } }`. */
function apiError(payload: unknown): { code: string; message: string } | null {
  const parsed = z.object({ error: ErrorSchema }).safeParse(payload);
  return parsed.success ? parsed.data.error : null;
}

function failure(action: string, response: Response, payload: unknown): Error {
  const error = apiError(payload);
  const detail = error ? `: ${error.code}: ${error.message}` : "";
  return new Error(`Studio Router ${action} failed: HTTP ${response.status}${detail}`);
}

/**
 * Image and video generation through Studio Router (studiorouter.com), which
 * runs third-party models at several providers under one API key, billed to the
 * user's prepaid balance. The models and their options come from the public
 * catalog. Input images are uploaded first, because the API takes URLs, then a
 * job is created with an Idempotency-Key and polled until it ends.
 */
export class StudioRouterProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image", "image_to_image", "text_to_video", "image_to_video"];
  }

  static override requiredSecrets(): string[] {
    return ["STUDIOROUTER_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.STUDIOROUTER);
    const apiKey = secrets.STUDIOROUTER_API_KEY;
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new Error("STUDIOROUTER_API_KEY is required");
    }
    this.apiKey = apiKey.trim();
  }

  override getContainerEnv(): Record<string, string> {
    return { STUDIOROUTER_API_KEY: this.apiKey };
  }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    throw new Error("Studio Router does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(_args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> {
    throw new Error("Studio Router does not support chat generation");
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return (await listCatalog()).flatMap((model) => {
      const tasks = tasksOf(model, [
        ["text_to_image", "text_to_image"],
        ["image_to_image", "image_edit"]
      ]);
      const mode = tasks[0]?.mode;
      if (!mode) return [];
      return {
        id: model.id,
        name: model.name,
        provider: PROVIDER_IDS.STUDIOROUTER,
        supportedTasks: tasks.map(({ task }) => task),
        aspectRatios: optionValues(mode, "aspect_ratio"),
        // The image picker names tiers "1K", "2K", "4K".
        resolutions: optionValues(mode, "resolution")?.map((value) => value.toUpperCase())
      };
    });
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return (await listCatalog()).flatMap((model) => {
      const tasks = tasksOf(model, [
        ["text_to_video", "text"],
        ["image_to_video", "first_frame"]
      ]);
      const mode = tasks[0]?.mode;
      if (!mode) return [];
      const { min, max } = findOption(mode, "duration") ?? {};
      return {
        id: model.id,
        name: model.name,
        provider: PROVIDER_IDS.STUDIOROUTER,
        supportedTasks: tasks.map(({ task }) => task),
        durations:
          min !== undefined && max !== undefined
            ? Array.from({ length: max - min + 1 }, (_, index) => min + index)
            : undefined,
        resolutions: optionValues(mode, "resolution"),
        aspectRatios: optionValues(mode, "aspect_ratio"),
        endFrame: findMode(model, "first_last_frame") ? ("optional" as const) : ("none" as const)
      };
    });
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    return this.generate("text_to_image", params, {}, params.signal, IMAGE_TIMEOUT_SECONDS);
  }

  override async imageToImage(images: Uint8Array[], params: ImageToImageParams): Promise<Uint8Array> {
    const sources = images.filter((image) => image.length > 0);
    if (sources.length === 0) throw new Error("Studio Router image editing requires at least one image");
    return this.generate("image_edit", params, { images: sources }, params.signal, IMAGE_TIMEOUT_SECONDS);
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    return this.generate("text", params, {}, params.signal, params.timeoutSeconds ?? VIDEO_TIMEOUT_SECONDS);
  }

  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    if (image.length === 0) throw new Error("Studio Router image-to-video requires a first frame");
    const lastFrame = params.endImage && params.endImage.length > 0 ? params.endImage : null;
    return this.generate(
      lastFrame ? "first_last_frame" : "first_frame",
      params,
      lastFrame ? { image, last_image: lastFrame } : { image },
      params.signal,
      params.timeoutSeconds ?? VIDEO_TIMEOUT_SECONDS
    );
  }

  private async generate(
    modeName: string,
    params: MediaParams,
    media: Record<string, Uint8Array | Uint8Array[]>,
    signal: AbortSignal | undefined,
    timeoutSeconds: number
  ): Promise<Uint8Array> {
    signal?.throwIfAborted();
    const model = (await listCatalog()).find((candidate) => candidate.id === params.model.id);
    if (!model) throw new Error(`Unknown Studio Router model: ${params.model.id}`);
    const mode = findMode(model, modeName);
    if (!mode) throw new Error(`Studio Router ${model.id} does not support ${modeName.replaceAll("_", " ")}`);
    const prompt = buildPrompt(mode, params);
    if (!prompt) throw new Error("Studio Router requires a prompt");
    const options = buildOptions(mode, params);

    // Check every file before uploading the first, so a bad one costs no time.
    for (const [name, value] of Object.entries(media)) {
      const max = mode.inputs.find((input) => input.name === name)?.max;
      if (Array.isArray(value) && max !== undefined && value.length > max) {
        throw new Error(`Studio Router ${model.id} accepts at most ${max} images`);
      }
      for (const bytes of [value].flat()) this.checkImage(bytes);
    }
    const inputs: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(media)) {
      inputs[name] = Array.isArray(value)
        ? await Promise.all(value.map((bytes) => this.upload(bytes, signal)))
        : await this.upload(value, signal);
    }

    const job = await this.runJob({ model: model.id, mode: mode.mode, prompt, inputs, options }, signal, timeoutSeconds);
    if (job.status !== "succeeded") {
      const reason = job.error ? `${job.error.code}: ${job.error.message}` : "no reason given";
      throw new Error(`Studio Router job ${job.id} ${job.status}: ${reason}`);
    }
    this.recordCost(job);
    const url = job.output?.[0]?.url;
    if (!url) throw new Error(`Studio Router job ${job.id} succeeded without an output URL`);
    return this.download(url, signal);
  }

  private headers(contentType?: string): Record<string, string> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}` };
    if (contentType) headers["Content-Type"] = contentType;
    return headers;
  }

  private checkImage(bytes: Uint8Array): string {
    const mime = sniffImageMime(bytes);
    if (!mime || !UPLOAD_MIMES.has(mime)) throw new Error("Studio Router takes JPEG, PNG, WebP, or GIF images");
    if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`Studio Router takes images up to ${MAX_UPLOAD_BYTES / MIB} MB`);
    return mime;
  }

  /** Uploads are free and an unused one is deleted after a day, so a repeat is harmless. */
  private async upload(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
    const response = await fetchWithRetry(
      `${STUDIOROUTER_BASE_URL}/v1/files`,
      { method: "POST", headers: this.headers(this.checkImage(bytes)), body: new Uint8Array(bytes), signal },
      { idempotentOnly: false, maxAttempts: 3 }
    );
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw failure("image upload", response, payload);
    const parsed = UploadSchema.safeParse(payload);
    if (!parsed.success) throw new Error("Studio Router image upload returned no URL");
    return parsed.data.url;
  }

  /** The API has no cancel endpoint: a stopped or timed-out run leaves the job to finish and be billed. */
  private async runJob(
    body: Record<string, unknown>,
    signal: AbortSignal | undefined,
    timeoutSeconds: number
  ): Promise<Job> {
    const timeout = new AbortController();
    const runSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    const timer = setTimeout(() => timeout.abort(), timeoutSeconds * 1000);
    let job: Job | undefined;
    try {
      job = await this.createJob(body, runSignal);
      await recordGenerationReceiptAsync({ provider_request_id: job.id });
      const url = `${STUDIOROUTER_BASE_URL}/v1/jobs/${encodeURIComponent(job.id)}?wait=${LONG_POLL_SECONDS}`;
      while (PENDING.has(job.status)) {
        const response = await fetchWithRetry(url, { headers: this.headers(), signal: runSignal });
        job = this.parseJob("job status", response, await response.json().catch(() => null));
        if (PENDING.has(job.status)) await sleep(POLL_PAUSE_MS, runSignal);
      }
      return job;
    } catch (error) {
      signal?.throwIfAborted();
      if (!timeout.signal.aborted) throw error;
      throw new Error(
        job
          ? `Studio Router job ${job.id} was still ${job.status} after ${timeoutSeconds} seconds. It keeps running, and its result appears in your Studio Router dashboard.`
          : `Studio Router did not start the job within ${timeoutSeconds} seconds`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async createJob(body: Record<string, unknown>, signal: AbortSignal): Promise<Job> {
    // A repeat with the same Idempotency-Key returns the first job, so retrying cannot buy a second one.
    const init: RequestInit = {
      method: "POST",
      headers: {
        ...this.headers("application/json"),
        "Idempotency-Key": `nodetool-${globalThis.crypto.randomUUID()}`
      },
      body: JSON.stringify(body),
      signal
    };
    for (;;) {
      const response = await fetchWithRetry(`${STUDIOROUTER_BASE_URL}/v1/generations`, init, {
        idempotentOnly: false,
        maxAttempts: 4
      });
      const payload: unknown = await response.json().catch(() => null);
      // An account runs a limited number of jobs at once, and a storyboard can ask for more: wait for a free slot.
      if (response.status !== 429 || apiError(payload)?.code !== "too_many_jobs") {
        return this.parseJob("job creation", response, payload);
      }
      await sleep(FREE_SLOT_PAUSE_MS, signal);
    }
  }

  private parseJob(action: string, response: Response, payload: unknown): Job {
    if (!response.ok) throw failure(action, response, payload);
    const parsed = JobSchema.safeParse(payload);
    if (!parsed.success) throw new Error(`Studio Router ${action} returned an invalid job`);
    return parsed.data;
  }

  private recordCost(job: Job): void {
    if (typeof job.cost_usd !== "number") return;
    recordGenerationReceipt({
      cost: { amount: job.cost_usd, currency: "USD", billing_unit: "usd", quantity: job.cost_usd, unit_price: 1 }
    });
  }

  private async download(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    // The result is already billed, so transient failures are retried.
    const response = await fetchWithRetry(url, { signal }, {
      fetchImpl: async (input, init) => {
        const result = await safeFetch(String(input), init);
        if (!result.ok) return result;
        // Read inside the retry boundary so a broken stream retries the download, not the generation.
        return new Response(await result.arrayBuffer(), { status: result.status, headers: result.headers });
      }
    });
    if (!response.ok) throw new Error(`Studio Router result download failed: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
