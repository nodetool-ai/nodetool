import { createLogger } from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { z } from "zod";
import { recordGenerationReceipt, recordGenerationReceiptAsync } from "../generation-receipt.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import {
  RETRYABLE_STATUS,
  TERMINAL_FAILURE_STATES,
  TERMINAL_SUCCESS_STATES,
  downloadWithRetry,
  fetchWithRetry,
  retryAfterMs,
  sleep
} from "./http-transport.js";
import { endFrameUnsupportedError } from "./manifest-models.js";
import { safeFetch } from "./safe-url.js";
import type { ImageToVideoParams, Message, ProviderStreamItem, TextToVideoParams, VideoModel } from "./types.js";

const log = createLogger("nodetool.runtime.providers.loopling");

/** The only host the key is sent to (https://loopling.ai/developers/docs). */
const BASE_URL = "https://loopling.ai/v1";

const SUBMIT_ATTEMPTS = 6;
const SUBMIT_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 5000;
/** How long to keep asking after `deadline_at`, the latest moment a clip ends by itself. */
const DEADLINE_GRACE_MS = 60_000;
/** Used only when an answer carries no `deadline_at`. */
const FALLBACK_WAIT_MS = 6 * 60 * 60 * 1000;
const CANCEL_TIMEOUT_MS = 10_000;
const MAX_MESSAGE_CHARS = 500;
const MAX_SEED = 2 ** 31 - 1;

/** A video row of `GET /v1/models`. Rows of other kinds do not parse. */
const ModelRowSchema = z.object({
  id: z.string(),
  type: z.literal("video"),
  label: z.string(),
  available: z.boolean(),
  availability: z.object({ resolutions: z.record(z.string(), z.boolean()).optional() }).optional(),
  constraints: z.object({
    resolutions: z.array(z.string()),
    aspect_ratios: z.array(z.string()),
    duration_seconds: z.object({ min: z.number().int(), max: z.number().int() }),
    frames: z.boolean(),
    last_frame: z.boolean().optional()
  })
});

const GenerationSchema = z.object({
  id: z.string(),
  status: z.string(),
  estimated_seconds: z.number().nullish(),
  deadline_at: z.string().nullish(),
  usd_payg_charged: z.number().nullish(),
  video: z.object({ url: z.string() }).nullish(),
  error: z.object({ message: z.string() }).nullish()
});
type Generation = z.infer<typeof GenerationSchema>;

const FileSchema = z.object({ id: z.string() });

/** The API's own error envelope. A gateway page or an unrelated body does not parse. */
const ErrorSchema = z.object({ error: z.object({ type: z.string(), message: z.string() }) });

function apiMessage(payload: unknown): string | undefined {
  const parsed = ErrorSchema.safeParse(payload);
  return parsed.success ? parsed.data.error.message.slice(0, MAX_MESSAGE_CHARS) : undefined;
}

/** The model as it is on sale now, or null when it or all its resolutions are switched off. */
function toVideoModel(value: unknown): VideoModel | null {
  const parsed = ModelRowSchema.safeParse(value);
  if (!parsed.success || !parsed.data.available) return null;
  const { id, label, availability, constraints } = parsed.data;
  const resolutions = constraints.resolutions.filter((resolution) => availability?.resolutions?.[resolution] !== false);
  if (resolutions.length === 0) return null;
  const { min, max } = constraints.duration_seconds;
  return {
    id,
    name: label,
    provider: PROVIDER_IDS.LOOPLING,
    supportedTasks: constraints.frames ? ["text_to_video", "image_to_video"] : ["text_to_video"],
    durations: Array.from({ length: max - min + 1 }, (_, index) => min + index),
    resolutions,
    aspectRatios: constraints.aspect_ratios,
    endFrame: constraints.frames && constraints.last_frame !== false ? "optional" : "none"
  };
}

function requireOption(model: VideoModel, kind: string, allowed: readonly string[], value: string): string {
  const match = allowed.find((option) => option.toLowerCase() === value.toLowerCase());
  if (!match) throw new Error(`loopling ${model.id} supports ${kind} ${allowed.join(", ")}, not ${value}`);
  return match;
}

/** The API takes few uploads at once per key, so clips that start together upload in turn. */
let lastUpload: Promise<unknown> = Promise.resolve();

/**
 * Video models from several vendors through loopling (loopling.ai), billed to
 * the user's own loopling account. The model list is read from the API, so a
 * model or resolution that is switched off there is not offered here. A clip is
 * submitted once under an Idempotency-Key, polled until it ends, and downloaded.
 */
export class LooplingProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_video", "image_to_video"];
  }

  static override requiredSecrets(): string[] {
    return ["LOOPLING_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.LOOPLING);
    const apiKey = secrets.LOOPLING_API_KEY;
    if (typeof apiKey !== "string" || !apiKey.trim()) {
      throw new Error("LOOPLING_API_KEY is required");
    }
    this.apiKey = apiKey.trim();
  }

  override getContainerEnv(): Record<string, string> {
    return { LOOPLING_API_KEY: this.apiKey };
  }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    throw new Error("loopling does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(_args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> {
    throw new Error("loopling does not support chat generation");
  }

  override async getAvailableVideoModels(signal?: AbortSignal): Promise<VideoModel[]> {
    try {
      return await this.listVideoModels(signal);
    } catch (error) {
      signal?.throwIfAborted();
      log.warn("Could not read the loopling model list", { error: String(error) });
      return [];
    }
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    if (!params.prompt?.trim()) throw new Error("loopling text-to-video requires a prompt");
    const model = await this.videoModel(params.model.id, params.signal);
    return this.generate(this.videoBody(model, params), params);
  }

  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    if (image.length === 0) throw new Error("loopling image-to-video requires a first frame");
    const model = await this.videoModel(params.model.id, params.signal);
    if (!model.supportedTasks?.includes("image_to_video")) {
      throw new Error(`loopling ${model.id} makes video from text only`);
    }
    const endImage = params.endImage && params.endImage.length > 0 ? params.endImage : null;
    if (endImage && model.endFrame === "none") throw endFrameUnsupportedError("loopling", model.id);
    const body = this.videoBody(model, params);
    // Without a ratio the clip takes the frame's own shape, on the models that can.
    if (!body.aspect_ratio && model.aspectRatios?.includes("adaptive")) body.aspect_ratio = "adaptive";
    body.first_frame_url = await this.upload(image, "first frame", params.signal);
    if (endImage) body.last_frame_url = await this.upload(endImage, "last frame", params.signal);
    return this.generate(body, params);
  }

  /** The list is public, so it is read without the key. */
  private async listVideoModels(signal?: AbortSignal): Promise<VideoModel[]> {
    const response = await fetchWithRetry(`${BASE_URL}/models`, { signal });
    if (!response.ok) throw new Error(`loopling model list failed: HTTP ${response.status}`);
    const rows = z.object({ data: z.array(z.unknown()) }).parse(await response.json()).data;
    return rows.map(toVideoModel).filter((model): model is VideoModel => model !== null);
  }

  /** A run names the model by id only, so its limits are read from the list. */
  private async videoModel(id: string, signal?: AbortSignal): Promise<VideoModel> {
    const model = (await this.listVideoModels(signal)).find((candidate) => candidate.id === id);
    if (!model) throw new Error(`loopling does not offer the video model ${id} right now`);
    return model;
  }

  private videoBody(model: VideoModel, params: TextToVideoParams | ImageToVideoParams): Record<string, unknown> {
    const { durations = [], resolutions = [], aspectRatios = [] } = model;
    const negative = params.negativePrompt?.trim();
    const prompt = [params.prompt?.trim(), negative && `Do not include: ${negative}`].filter(Boolean).join("\n\n");
    const seconds = params.durationSeconds && params.durationSeconds > 0 ? Math.round(params.durationSeconds) : 5;
    const body: Record<string, unknown> = {
      model: model.id,
      duration: Math.min(durations[durations.length - 1], Math.max(durations[0], seconds)),
      resolution: params.resolution
        ? requireOption(model, "resolutions", resolutions, params.resolution)
        : resolutions.includes("720p") ? "720p" : resolutions[0],
      metadata: { client: "nodetool" }
    };
    if (prompt) body.prompt = prompt;
    if (params.aspectRatio) {
      body.aspect_ratio = requireOption(model, "aspect ratios", aspectRatios, params.aspectRatio);
    }
    if (typeof params.seed === "number" && params.seed >= 0 && params.seed <= MAX_SEED) body.seed = params.seed;
    return body;
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" };
  }

  /** Uploads are free, and the same bytes return the same id, so a repeat is harmless. */
  private upload(bytes: Uint8Array, role: string, signal?: AbortSignal): Promise<string> {
    const send = async (): Promise<string> => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(bytes)]), "frame");
      const response = await fetchWithRetry(
        `${BASE_URL}/files`,
        { method: "POST", headers: this.headers(), body: form, signal },
        { idempotentOnly: false }
      );
      const payload: unknown = await response.json().catch(() => null);
      const parsed = FileSchema.safeParse(payload);
      if (!response.ok || !parsed.success) {
        const detail = apiMessage(payload);
        throw new Error(`loopling ${role} upload failed: HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
      }
      return parsed.data.id;
    };
    const upload = lastUpload.then(send);
    lastUpload = upload.catch(() => undefined);
    return upload;
  }

  private async generate(
    body: Record<string, unknown>,
    { signal, timeoutSeconds }: Pick<TextToVideoParams, "signal" | "timeoutSeconds">
  ): Promise<Uint8Array> {
    const created = await this.submit(body, signal);
    await recordGenerationReceiptAsync({ provider_request_id: created.id });

    const ended = await this.waitForEnd(created, signal, timeoutSeconds);
    const amount = ended.usd_payg_charged;
    if (typeof amount === "number") {
      recordGenerationReceipt({
        cost: { amount, currency: "USD", billing_unit: "usd", quantity: amount, unit_price: 1 }
      });
    }
    if (!TERMINAL_SUCCESS_STATES.has(ended.status)) {
      const reason = ended.error?.message.slice(0, MAX_MESSAGE_CHARS);
      throw new Error(`loopling video ${ended.id} ${ended.status}${reason ? `: ${reason}` : ""}`);
    }
    return this.download(ended, signal);
  }

  /**
   * Create the clip. An error in the API's own envelope is final and uncharged,
   * except 409 and 500. Those two, a gateway page and a lost connection leave
   * the outcome unknown, so the same body is sent again under the same
   * Idempotency-Key, which returns the first clip and never starts a second.
   *
   * The caller's signal does not cut the request short: a stop at that moment
   * would leave a billed clip with no id to cancel it by.
   */
  private async submit(body: Record<string, unknown>, signal?: AbortSignal): Promise<Generation> {
    const headers = {
      ...this.headers(),
      "Content-Type": "application/json",
      "Idempotency-Key": globalThis.crypto.randomUUID()
    };
    let reason = "no answer";
    let delay = 1000;
    for (let attempt = 1; attempt <= SUBMIT_ATTEMPTS; attempt++) {
      signal?.throwIfAborted();
      const response = await fetch(`${BASE_URL}/video/generations`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS)
      }).catch(() => null);
      const payload: unknown = await response?.json().catch(() => null);
      const created = GenerationSchema.safeParse(payload);
      if (response?.ok && created.success) return created.data;
      const message = apiMessage(payload);
      // After an unclear answer, a refusal speaks for the repeat and not for the first request.
      if (response && message && attempt === 1 && response.status !== 409 && response.status !== 500) {
        throw new Error(`loopling refused the video: HTTP ${response.status}: ${message}`);
      }
      if (response) reason = message ?? `answer ${response.status}`;
      if (attempt < SUBMIT_ATTEMPTS) await sleep(retryAfterMs(response?.headers.get("Retry-After"), delay), signal);
      delay *= 2;
    }
    throw new Error(
      `loopling did not confirm whether this video started (${reason}). It may be rendering and billed. Check https://loopling.ai/developers/usage before you run it again.`
    );
  }

  /** Poll until the clip ends, up to its `deadline_at`, which may move later, or the caller's own limit. */
  private async waitForEnd(
    created: Generation,
    signal: AbortSignal | undefined,
    timeoutSeconds: number | null | undefined
  ): Promise<Generation> {
    const started = Date.now();
    const limit = timeoutSeconds && timeoutSeconds > 0 ? started + timeoutSeconds * 1000 : null;
    const timeLeft = ({ deadline_at }: Generation): number => {
      const deadline = Date.parse(deadline_at ?? "");
      const end = limit ?? (Number.isFinite(deadline) ? deadline + DEADLINE_GRACE_MS : started + FALLBACK_WAIT_MS);
      return Math.max(0, end - Date.now());
    };
    const hasEnded = ({ status }: Generation): boolean =>
      TERMINAL_SUCCESS_STATES.has(status) || TERMINAL_FAILURE_STATES.has(status);
    let current = created;
    while (!hasEnded(current)) {
      const interval = Math.max(POLL_INTERVAL_MS, ((current.estimated_seconds ?? 0) * 1000) / 10);
      await sleep(Math.min(interval, timeLeft(current)), signal);
      if (!signal?.aborted) current = (await this.read(created.id, signal)) ?? current;
      if (!hasEnded(current) && (signal?.aborted || timeLeft(current) === 0)) {
        const cancelled = await this.cancel(created.id);
        signal?.throwIfAborted();
        throw new Error(
          `loopling video ${created.id} was still ${current.status} when the wait ended. ${
            cancelled ? "It was cancelled and is not billed." : "It may still finish and be billed."
          }`
        );
      }
    }
    return current;
  }

  /** The clip's state, or null when this one answer says nothing about it. The next poll asks again. */
  private async read(id: string, signal?: AbortSignal): Promise<Generation | null> {
    const response = await fetch(`${BASE_URL}/video/generations/${encodeURIComponent(id)}`, {
      headers: this.headers(),
      signal
    }).catch(() => null);
    const payload: unknown = await response?.json().catch(() => null);
    const parsed = GenerationSchema.safeParse(payload);
    if (response?.ok && parsed.success) return parsed.data;
    const message = apiMessage(payload);
    if (response && message && !RETRYABLE_STATUS.has(response.status)) {
      throw new Error(
        `loopling video ${id} could not be read: HTTP ${response.status}: ${message} It may still finish and be billed.`
      );
    }
    return null;
  }

  /**
   * Best-effort cancellation. The API cancels a clip that has not started
   * rendering and answers 409 otherwise, so a failure here must not mask the
   * stop or the timeout that led to it.
   */
  private async cancel(id: string): Promise<boolean> {
    const response = await fetch(`${BASE_URL}/video/generations/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      headers: this.headers(),
      signal: AbortSignal.timeout(CANCEL_TIMEOUT_MS)
    }).catch(() => null);
    return response?.ok ?? false;
  }

  /** The address is a signed storage link, so the key is not sent to it. */
  private async download(ended: Generation, signal?: AbortSignal): Promise<Uint8Array> {
    let reason = "no address";
    if (ended.video) {
      const result = await downloadWithRetry(ended.video.url, { signal }, (input, init) =>
        safeFetch(String(input), init)
      ).catch(() => null);
      if (result?.response.ok) return result.bytes;
      signal?.throwIfAborted();
      reason = result ? `answer ${result.response.status}` : "no answer";
    }
    throw new Error(
      `loopling finished and billed video ${ended.id}, but its download failed (${reason}). Do not run it again to get it: the clip is kept at https://loopling.ai/developers/usage.`
    );
  }
}
