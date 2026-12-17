import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { z } from "zod";
import { recordGenerationReceipt, recordGenerationReceiptAsync } from "../generation-receipt.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { fetchWithRetry, sleep } from "./http-transport.js";
import { sniffImageMime } from "./image-mime.js";
import { safeFetch } from "./safe-url.js";
import type { ImageToVideoParams, Message, ProviderStreamItem, VideoModel } from "./types.js";

/** Giky API host for uploads, tasks and the public catalog (https://gikyapi.com/openapi.json). */
export const GIKY_BASE_URL = "https://gikyapi.com";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

const SEEDANCE_2_5 = "seedance-2-5";
const OPERATION = "image-to-video";

// From the `seedance-2-5` image-to-video schema in https://gikyapi.com/api/catalog.
// The issue scoped this provider to the first/last-frame path, so text-to-video
// and the other catalog models are left out.
const VIDEO_MODELS: readonly VideoModel[] = [
  {
    id: SEEDANCE_2_5,
    name: "Seedance 2.5",
    provider: PROVIDER_IDS.GIKY,
    supportedTasks: ["image_to_video"],
    durations: range(4, 30),
    resolutions: ["480p", "720p", "1080p"],
    aspectRatios: ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
    endFrame: "optional"
  }
];

const MAX_PROMPT_CHARS = 20480;
const MIB = 1024 * 1024;
// "image/jpeg, image/png, image/webp, video/mp4", "max 15 MiB" (POST /v1/uploads).
const MAX_UPLOAD_BYTES = 15 * MIB;
const INPUT_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
// The task guide asks for polls "at least five seconds apart".
const POLL_INTERVAL_MS = 5000;
const DEFAULT_TIMEOUT_SECONDS = 30 * 60;
const CANCEL_TIMEOUT_MS = 10_000;

const TaskSchema = z.object({
  id: z.string(),
  status: z.string(),
  outputs: z.array(z.string()).nullish(),
  error_code: z.string().nullish(),
  error_message: z.string().nullish(),
  billed_usd: z.string().nullish()
});
type GikyTask = z.infer<typeof TaskSchema>;

const UploadSchema = z.object({ url: z.string() });

const PENDING = new Set(["queued", "submitting", "running"]);
/**
 * `needs_review` is an uncertain outcome: Giky asks callers to keep polling
 * the same task instead of creating new work, so it is polled like a pending
 * task and reported on its own when the wait runs out.
 */
const NEEDS_REVIEW = "needs_review";

function videoModel(modelId: string): VideoModel {
  const model = VIDEO_MODELS.find((candidate) => candidate.id === modelId);
  if (!model) throw new Error(`Unknown Giky video model: ${modelId}`);
  return model;
}

function requireOption(model: string, kind: string, allowed: readonly string[], value: string): string {
  const match = allowed.find((option) => option.toLowerCase() === value.toLowerCase());
  if (!match) throw new Error(`Giky ${model} supports ${kind} ${allowed.join(", ")}, not ${value}`);
  return match;
}

function nearest(values: readonly number[], target: number): number {
  return values.reduce((best, value) => (Math.abs(value - target) < Math.abs(best - target) ? value : best));
}

/** Message from Giky's `{ "error": { "code", "message" } }` envelope. */
function errorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const error = (payload as { error?: unknown }).error;
  if (!error || typeof error !== "object") return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  const parts = [typeof code === "string" ? code : undefined, typeof message === "string" ? message : undefined];
  const text = parts.filter(Boolean).join(": ");
  return text || undefined;
}

function statusHint(status: number): string {
  if (status === 402) return " (insufficient Giky balance)";
  if (status === 409) return " (configuration changed or idempotency conflict)";
  if (status === 429) return " (rate limited)";
  return "";
}

/**
 * Seedance 2.5 first/last-frame video through Giky API, billed to the user's
 * prepaid Giky balance with their own key. Frames are uploaded to Giky's
 * temporary storage, the task is created with an Idempotency-Key, and the task
 * is polled until it settles. The provider never falls back to another
 * provider or model.
 */
export class GikyProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["image_to_video"];
  }

  static override requiredSecrets(): string[] {
    return ["GIKY_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.GIKY);
    const apiKey = secrets.GIKY_API_KEY;
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new Error("GIKY_API_KEY is required");
    }
    this.apiKey = apiKey.trim();
  }

  override getContainerEnv(): Record<string, string> {
    return { GIKY_API_KEY: this.apiKey };
  }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    throw new Error("Giky does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(_args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> {
    throw new Error("Giky does not support chat generation");
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [...VIDEO_MODELS];
  }

  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    const model = videoModel(params.model.id);
    if (image.length === 0) throw new Error("Giky image-to-video requires a first frame");
    const prompt = params.negativePrompt?.trim()
      ? `${params.prompt?.trim() ?? ""}\n\nDo not include: ${params.negativePrompt.trim()}`
      : (params.prompt?.trim() ?? "");
    if (!prompt) throw new Error("Giky image-to-video requires a prompt");
    if (prompt.length > MAX_PROMPT_CHARS) {
      throw new Error(`Giky ${model.id} accepts prompts up to ${MAX_PROMPT_CHARS} characters`);
    }
    const resolution = requireOption(model.id, "resolutions", model.resolutions ?? [], params.resolution || "720p");
    const durations = model.durations ?? [];
    const duration = params.durationSeconds && params.durationSeconds > 0
      ? nearest(durations, Math.round(params.durationSeconds))
      : 5;
    const input: Record<string, unknown> = { prompt, resolution, duration_seconds: duration };
    if (params.aspectRatio) {
      input.aspect_ratio = requireOption(model.id, "aspect ratios", model.aspectRatios ?? [], params.aspectRatio);
    }
    // Validate both frames before uploading either, so a bad last frame spends nothing.
    this.checkImage(image, "first frame");
    const endImage = params.endImage && params.endImage.length > 0 ? params.endImage : null;
    if (endImage) this.checkImage(endImage, "last frame");

    input.image_urls = [await this.upload(image, "first frame", params.signal)];
    if (endImage) input.last_image_urls = [await this.upload(endImage, "last frame", params.signal)];

    return this.generate(
      { model: model.id, operation: OPERATION, input },
      params.signal,
      params.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS
    );
  }

  private headers(json = false): Record<string, string> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" };
    if (json) headers["Content-Type"] = "application/json";
    return headers;
  }

  private checkImage(bytes: Uint8Array, role: string): string {
    const mime = sniffImageMime(bytes);
    if (!mime || !INPUT_MIMES.has(mime)) throw new Error(`Giky ${role} must be a JPEG, PNG, or WebP image`);
    if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`Giky ${role} exceeds the ${MAX_UPLOAD_BYTES / MIB} MiB upload limit`);
    return mime;
  }

  /** Uploads are free and expire after a day, so a retried upload only leaves a spare copy. */
  private async upload(bytes: Uint8Array, role: string, signal?: AbortSignal): Promise<string> {
    const mime = this.checkImage(bytes, role);
    const response = await fetchWithRetry(
      `${GIKY_BASE_URL}/v1/uploads`,
      {
        method: "POST",
        headers: this.headers(true),
        body: JSON.stringify({ data: Buffer.from(bytes).toString("base64"), content_type: mime }),
        signal
      },
      { idempotentOnly: false, maxAttempts: 3 }
    );
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = errorMessage(payload);
      throw new Error(`Giky ${role} upload failed: HTTP ${response.status}${statusHint(response.status)}${detail ? `: ${detail}` : ""}`);
    }
    const parsed = UploadSchema.safeParse(payload);
    if (!parsed.success) throw new Error(`Giky ${role} upload returned no URL`);
    return parsed.data.url;
  }

  private async generate(
    body: Record<string, unknown>,
    signal: AbortSignal | undefined,
    timeoutSeconds: number
  ): Promise<Uint8Array> {
    signal?.throwIfAborted();
    // Giky deduplicates creation by Idempotency-Key, so one key is kept across
    // retries of this request and a repeat returns the same task, not a second charge.
    const response = await fetchWithRetry(
      `${GIKY_BASE_URL}/v1/tasks`,
      {
        method: "POST",
        headers: { ...this.headers(true), "Idempotency-Key": `nodetool-${globalThis.crypto.randomUUID()}` },
        body: JSON.stringify(body),
        signal
      },
      { idempotentOnly: false, maxAttempts: 4 }
    );
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = errorMessage(payload);
      throw new Error(
        `Giky video task creation failed: HTTP ${response.status}${statusHint(response.status)}${detail ? `: ${detail}` : ""}`
      );
    }
    const created = TaskSchema.safeParse(payload);
    if (!created.success) throw new Error("Giky video task creation returned no task");
    await recordGenerationReceiptAsync({ provider_request_id: created.data.id });

    const task = await this.waitForTask(created.data, signal, timeoutSeconds);
    this.recordCost(task);
    if (task.status !== "succeeded") {
      const reason = [task.error_code, task.error_message].filter(Boolean).join(": ") || "no reason given";
      throw new Error(`Giky video task ${task.id} ${task.status}: ${reason}`);
    }
    const output = task.outputs?.find((url) => typeof url === "string" && url.length > 0);
    if (!output) throw new Error(`Giky video task ${task.id} succeeded without an output URL`);
    return this.download(output, signal);
  }

  private recordCost(task: GikyTask): void {
    const amount = task.billed_usd ? Number(task.billed_usd) : Number.NaN;
    if (!Number.isFinite(amount)) return;
    recordGenerationReceipt({
      cost: { amount, currency: "USD", billing_unit: "usd", quantity: amount, unit_price: 1 }
    });
  }

  private async waitForTask(created: GikyTask, signal: AbortSignal | undefined, timeoutSeconds: number): Promise<GikyTask> {
    const path = `${GIKY_BASE_URL}/v1/tasks/${encodeURIComponent(created.id)}`;
    const timeout = new AbortController();
    const pollingSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    const timer = setTimeout(() => timeout.abort(), timeoutSeconds * 1000);
    let current = created;
    try {
      while (PENDING.has(current.status) || current.status === NEEDS_REVIEW) {
        pollingSignal.throwIfAborted();
        await sleep(POLL_INTERVAL_MS, pollingSignal);
        pollingSignal.throwIfAborted();
        const response = await fetchWithRetry(path, { headers: this.headers(), signal: pollingSignal });
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const detail = errorMessage(payload);
          throw new Error(`Giky video task status failed: HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
        }
        const parsed = TaskSchema.safeParse(payload);
        if (!parsed.success) throw new Error("Giky video task status returned an invalid task");
        current = parsed.data;
      }
    } catch (error) {
      // An abort can land in the sleep or inside the status request.
      if (timeout.signal.aborted || signal?.aborted) await this.cancel(created.id);
      if (signal?.aborted) signal.throwIfAborted();
      if (timeout.signal.aborted) {
        if (current.status === NEEDS_REVIEW) {
          throw new Error(
            `Giky video task ${created.id} is still in needs_review. It was not resubmitted; check it in your Giky dashboard before running again.`
          );
        }
        throw new Error(`Giky video task ${created.id} timed out while ${current.status}`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return current;
  }

  /**
   * Best-effort cancellation. Giky cancels only a queued task that has not
   * been submitted upstream and answers 409 otherwise, so a failure here must
   * not mask the abort or timeout that triggered it.
   */
  private async cancel(id: string): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CANCEL_TIMEOUT_MS);
    try {
      await fetch(`${GIKY_BASE_URL}/v1/tasks/${encodeURIComponent(id)}/cancel`, {
        method: "POST",
        headers: this.headers(),
        signal: controller.signal
      });
    } catch {
      // The caller is already failing with the abort or timeout reason.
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
    if (!response.ok) throw new Error(`Giky result download failed: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
