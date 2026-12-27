import type OpenAI from "openai";
import { createLogger } from "@nodetool-ai/config";
import {
  OpenAICompatProvider,
  type OpenAICompatProviderOptions
} from "./openai-compat-provider.js";
import {
  fetchWithRetry,
  pollUntilTerminal,
  TERMINAL_FAILURE_STATES
} from "./http-transport.js";
import { bytesToImageDataUri } from "./image-mime.js";
import { sniffSpeechAudioMimeOrNull } from "./audio-mime.js";
import { recordGenerationReceipt } from "../generation-receipt.js";
import { readBoundedResponseBytes } from "../external-media-fetch.js";
import { safeFetch } from "./safe-url.js";
import type {
  ASRModel,
  ASRResult,
  AudioChunk,
  EmbeddingModel,
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  LanguageModel,
  Message,
  ProviderStreamItem,
  ProviderTool,
  TextToImageParams,
  TextToVideoParams,
  TTSModel,
  VideoModel
} from "./types.js";
import { isString } from "@nodetool-ai/protocol";
import type { ProviderCapability } from "./base-provider.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.openrouter");

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** Attribution headers sent with every OpenRouter request. */
const OPENROUTER_HEADERS: Record<string, string> = {
  // Stryker disable next-line StringLiteral
  "HTTP-Referer": "https://nodetool.ai",
  // Stryker disable next-line StringLiteral
  "X-Title": "NodeTool"
};

/** Known image-capable models on OpenRouter. */
const OPENROUTER_IMAGE_MODELS: ImageModel[] = [
  {
    id: "stabilityai/stable-diffusion-xl",
    name: "Stable Diffusion XL",
    provider: "openrouter",
    supportedTasks: ["text_to_image"]
  },
  {
    id: "meta/muse-image-2",
    name: "Muse Image 2",
    provider: "openrouter",
    supportedTasks: ["text_to_image", "image_to_image"]
  },
  {
    id: "google/gemini-nano-banana-3",
    name: "Nano Banana 3",
    provider: "openrouter",
    supportedTasks: ["text_to_image", "image_to_image"]
  },
  {
    id: "google/gemini-2.5-flash-image",
    name: "Gemini 2.5 Flash Image",
    provider: "openrouter",
    supportedTasks: ["text_to_image", "image_to_image"]
  }
];

const VIDEO_POLL_INTERVAL_MS = 5000;
/** Terminal failure states of an OpenRouter video job. */
const VIDEO_FAILURE_STATES: ReadonlySet<string> = new Set([
  ...TERMINAL_FAILURE_STATES,
  "expired"
]);

/** Default polling window when the caller sets no timeout. */
const VIDEO_DEFAULT_TIMEOUT_SECONDS = 20 * 60;

/**
 * Video resolutions from low to high, under the names OpenRouter's
 * `/videos/models` uses, lower-cased. `1440p` and `2160p` are accepted as
 * aliases of `2k` and `4k`.
 */
const VIDEO_RESOLUTION_ORDER = [
  "360p",
  "480p",
  "540p",
  "720p",
  "768p",
  "1080p",
  "2k",
  "4k"
];
const VIDEO_RESOLUTION_ALIASES = new Map([
  ["1440p", "2k"],
  ["2160p", "4k"]
]);

/** Position of a resolution in VIDEO_RESOLUTION_ORDER, or -1 when unknown. */
function videoResolutionRank(value: string): number {
  const key = value.trim().toLowerCase();
  return VIDEO_RESOLUTION_ORDER.indexOf(VIDEO_RESOLUTION_ALIASES.get(key) ?? key);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

function numberList(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((v): v is number => typeof v === "number")
    : [];
}

/** `input_audio.format` values OpenRouter accepts, by sniffed MIME type. */
const AUDIO_FORMAT_BY_MIME: Record<string, string> = {
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/mp4": "m4a"
};

function architectureOf(row: Record<string, unknown>): Record<string, unknown> {
  const architecture = row.architecture;
  return architecture && typeof architecture === "object"
    ? (architecture as Record<string, unknown>)
    : {};
}

/** The enum values of one `supported_parameters` entry, or `[]`. */
function parameterValues(row: Record<string, unknown>, name: string): string[] {
  const parameters = row.supported_parameters;
  if (!parameters || typeof parameters !== "object") return [];
  const entry = (parameters as Record<string, unknown>)[name];
  if (!entry || typeof entry !== "object") return [];
  return stringList((entry as { values?: unknown }).values);
}

function withNegativePrompt(
  prompt: string,
  negativePrompt: string | null | undefined
): string {
  return negativePrompt
    ? `${prompt.trim()}\n\nDo not include: ${negativePrompt.trim()}`
    : prompt;
}

/** The message OpenRouter puts in `error` (a string or `{ message }`). */
function errorText(body: Record<string, unknown>): string {
  const error = body.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return JSON.stringify(body).slice(0, 500);
}

function reportedCost(body: Record<string, unknown>): number | undefined {
  const usage = body.usage;
  if (!usage || typeof usage !== "object") return undefined;
  const cost = (usage as { cost?: unknown }).cost;
  return typeof cost === "number" ? cost : undefined;
}

export class OpenRouterProvider extends OpenAICompatProvider {
  /** Whether each listed model accepts `tools`, from the last `/models` read. */
  private toolSupport = new Map<string, boolean>();

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_image",
      "image_to_image",
      "text_to_video",
      "image_to_video",
      "text_to_speech",
      "automatic_speech_recognition",
      "generate_embedding"
    ];
  }

  static override requiredSecrets(): string[] {
    return ["OPENROUTER_API_KEY"];
  }

  /** OPENROUTER_VIDEO_MAX_RESOLUTION from the stored setting, if any. */
  private readonly videoMaxResolution: string | undefined;

  constructor(
    secrets: {
      OPENROUTER_API_KEY?: string;
      OPENROUTER_VIDEO_MAX_RESOLUTION?: string;
    },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.OPENROUTER_API_KEY;
    if (!apiKey) {
      throw new Error("OPENROUTER_API_KEY is required");
    }

    super(
      {
        providerId: "openrouter",
        apiKey,
        baseURL: OPENROUTER_BASE_URL,
        // Attribution headers ride every chat request (and the SDK fallback);
        // the same header values are asserted on the /models fetch below.
        defaultHeaders: OPENROUTER_HEADERS
      },
      options
    );
    this.videoMaxResolution = secrets.OPENROUTER_VIDEO_MAX_RESOLUTION;
  }

  override getContainerEnv() {
    return { OPENROUTER_API_KEY: this.apiKey };
  }

  /**
   * OpenRouter's `/models` rows list `supported_parameters`, and a model that
   * can call tools includes `"tools"` there. The model picker lists models
   * before it asks, so the answer comes from that listing. A model this
   * instance has not listed falls back to the o1/o3 rule, without a fetch,
   * so a chat turn never waits on the catalog.
   */
  override async hasToolSupport(model: string): Promise<boolean> {
    const listed = this.toolSupport.get(model);
    if (listed !== undefined) return listed;
    const lower = model.toLowerCase();
    return !(lower.includes("o1") || lower.includes("o3"));
  }

  /**
   * Convert system messages to user messages for o1/o3 models
   * which do not support the system role.
   */
  private convertSystemToUserForReasoningModels(
    messages: Message[],
    model: string
  ): Message[] {
    const lower = model.toLowerCase();
    if (!lower.includes("o1") && !lower.includes("o3")) {
      return messages;
    }
    return messages.map((msg) =>
      msg.role === "system"
        ? {
            ...msg,
            role: "user" as const,
            content: `Instructions: ${isString(msg.content) ? msg.content : ""}`
          }
        : msg
    );
  }

  override async generateMessage(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
  }): Promise<Message> {
    const convertedMessages = this.convertSystemToUserForReasoningModels(
      args.messages,
      args.model
    );
    return super.generateMessage({ ...args, messages: convertedMessages });
  }

  override async *generateMessages(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    toolChoice?: string | "any";
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    audio?: Record<string, unknown>;
  }): AsyncGenerator<ProviderStreamItem> {
    const convertedMessages = this.convertSystemToUserForReasoningModels(
      args.messages,
      args.model
    );
    yield* super.generateMessages({ ...args, messages: convertedMessages });
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const size = this.resolveImageSize(
      params.width ?? undefined,
      params.height ?? undefined
    );
    return this.generateImage(params, [], size);
  }

  /**
   * Edit or compose from source images. OpenRouter's image API takes them as
   * `input_references`; entity reference images arrive here already appended
   * to `images` by the base provider.
   */
  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    const size = this.resolveImageSize(
      params.targetWidth ?? undefined,
      params.targetHeight ?? undefined
    );
    return this.generateImage(params, images, size);
  }

  private async generateImage(
    params: TextToImageParams | ImageToImageParams,
    inputs: readonly Uint8Array[],
    size: string | null
  ): Promise<Uint8Array> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }

    const prompt = params.negativePrompt
      ? `${params.prompt.trim()}\n\nDo not include: ${params.negativePrompt.trim()}`
      : params.prompt;

    const request: Record<string, unknown> = {
      model: params.model.id,
      prompt
    };

    if (params.quality) request.quality = params.quality;
    if (params.aspectRatio) request.aspect_ratio = params.aspectRatio;
    if (params.resolution) request.resolution = params.resolution;
    // OpenRouter rejects a `size` that disagrees with the aspect ratio or
    // resolution preset (400 `size "1536x1024" conflicts with resolution
    // "1K"`), so the explicit preset wins and the snapped size is dropped.
    if (size && !params.aspectRatio && !params.resolution) request.size = size;
    if (inputs.length > 0) {
      request.input_references = inputs.map((bytes) => ({
        type: "image_url",
        image_url: { url: bytesToImageDataUri(bytes) }
      }));
    }

    // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log, not asserted.
    log.debug("OpenRouter image generation", {
      model: params.model.id,
      inputs: inputs.length
    });

    // SAFETY: a dictionary request against the OpenAI SDK's closed image
    // params; OpenRouter is driven through the same client.
    this.recordRequestPayload(request);
    const response = (await this.getClient().images.generate(
      request as unknown as OpenAI.Images.ImageGenerateParams,
      { signal: params.signal }
    )) as OpenAI.Images.ImagesResponse;

    const item = response.data?.[0];
    if (!item) {
      throw new Error("OpenRouter image generation returned no image data.");
    }

    if (item.b64_json) {
      return Uint8Array.from(Buffer.from(item.b64_json, "base64"));
    }

    if (item.url) {
      const fetchResponse = await safeFetch(
        item.url,
        params.signal ? { signal: params.signal } : undefined,
        5,
        this.compatFetch
      );
      if (!fetchResponse.ok) {
        await fetchResponse.body?.cancel?.().catch(() => {});
        throw new Error(`Image fetch failed: ${fetchResponse.status}`);
      }
      return readBoundedResponseBytes(fetchResponse);
    }

    throw new Error("OpenRouter image generation returned no image data.");
  }

  /**
   * Video models are listed under `/videos/models`, not `/models`. A model
   * without durations (an editor) or with an upscale factor (an upscaler)
   * cannot render from a prompt, so it is left out.
   */
  override async getAvailableVideoModels(
    signal?: AbortSignal
  ): Promise<VideoModel[]> {
    const rows = await this.fetchCompatModelRows(
      `${OPENROUTER_BASE_URL}/videos/models`,
      { signal }
    );
    const models: VideoModel[] = [];
    for (const row of rows) {
      const durations = numberList(row.supported_durations);
      if (durations.length === 0 || row.upscale_factor != null) continue;
      const supportedTasks = ["text_to_video"];
      if (stringList(row.supported_frame_images).includes("first_frame")) {
        supportedTasks.push("image_to_video");
      }
      const model: VideoModel = {
        id: row.id,
        name: typeof row.name === "string" ? row.name : row.id,
        provider: "openrouter",
        supportedTasks,
        durations
      };
      const resolutions = stringList(row.supported_resolutions);
      if (resolutions.length > 0) model.resolutions = resolutions;
      const aspectRatios = stringList(row.supported_aspect_ratios);
      if (aspectRatios.length > 0) model.aspectRatios = aspectRatios;
      models.push(model);
    }
    return models;
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }
    return this.generateVideo(params, {});
  }

  /**
   * Animate a start frame. OpenRouter takes it as a data URI in
   * `frame_images`, plus an optional `last_frame` for interpolation.
   */
  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    if (image.length === 0) {
      throw new Error("imageToVideo requires a start frame");
    }
    const frames: Record<string, unknown>[] = [
      {
        type: "image_url",
        image_url: { url: bytesToImageDataUri(image) },
        frame_type: "first_frame"
      }
    ];
    if (params.endImage && params.endImage.length > 0) {
      frames.push({
        type: "image_url",
        image_url: { url: bytesToImageDataUri(params.endImage) },
        frame_type: "last_frame"
      });
    }
    return this.generateVideo(params, { frame_images: frames });
  }

  /**
   * Image models come from `/images/models`, with per-model aspect ratio and
   * resolution enums. The built-in list is the fallback when the listing is
   * unreachable, so the picker is never empty.
   */
  override async getAvailableImageModels(): Promise<ImageModel[]> {
    const rows = await this.fetchCompatModelRows(
      `${OPENROUTER_BASE_URL}/images/models`
    );
    if (rows.length === 0) return OPENROUTER_IMAGE_MODELS;
    return rows.map((row) => {
      const supportedTasks = ["text_to_image"];
      if (stringList(architectureOf(row).input_modalities).includes("image")) {
        supportedTasks.push("image_to_image");
      }
      const model: ImageModel = {
        id: row.id,
        name: typeof row.name === "string" ? row.name : row.id,
        provider: "openrouter",
        supportedTasks
      };
      const aspectRatios = parameterValues(row, "aspect_ratio");
      if (aspectRatios.length > 0) model.aspectRatios = aspectRatios;
      const resolutions = parameterValues(row, "resolution");
      if (resolutions.length > 0) model.resolutions = resolutions;
      return model;
    });
  }

  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    const rows = await this.fetchCompatModelRows();
    return rows.map((row) => {
      const parameters = row.supported_parameters;
      if (Array.isArray(parameters)) {
        this.toolSupport.set(row.id, parameters.includes("tools"));
      }
      return {
        id: row.id,
        name: isString(row.name) && row.name.length > 0 ? row.name : row.id,
        provider: this.provider
      };
    });
  }

  /** Speech models are `/models` rows whose output modality is `speech`. */
  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    const rows = await this.fetchCompatModelRows(
      `${OPENROUTER_BASE_URL}/models?output_modalities=speech`
    );
    return rows.map((row) => {
      const model: TTSModel = {
        id: row.id,
        name: typeof row.name === "string" ? row.name : row.id,
        provider: "openrouter"
      };
      const voices = stringList(row.supported_voices);
      if (voices.length > 0) model.voices = voices;
      return model;
    });
  }

  /** Transcription models are `/models` rows with output modality `transcription`. */
  override async getAvailableASRModels(): Promise<ASRModel[]> {
    const rows = await this.fetchCompatModelRows(
      `${OPENROUTER_BASE_URL}/models?output_modalities=transcription`
    );
    return rows.map((row) => ({
      id: row.id,
      name: typeof row.name === "string" ? row.name : row.id,
      provider: "openrouter"
    }));
  }

  override async getAvailableEmbeddingModels(): Promise<EmbeddingModel[]> {
    const rows = await this.fetchCompatModelRows(
      `${OPENROUTER_BASE_URL}/embeddings/models`
    );
    return rows.map((row) => ({
      id: row.id,
      name: typeof row.name === "string" ? row.name : row.id,
      provider: "openrouter"
    }));
  }

  /**
   * OpenRouter transcribes from a JSON body with base64 `input_audio`, not the
   * multipart upload the inherited OpenAI path sends. `prompt` has no
   * OpenRouter field and is ignored.
   */
  override async automaticSpeechRecognition(args: {
    audio: Uint8Array;
    model: string;
    language?: string;
    prompt?: string;
    temperature?: number;
    word_timestamps?: boolean;
  }): Promise<ASRResult> {
    if (!args.audio || args.audio.length === 0) {
      throw new Error("audio must not be empty");
    }
    const mime = sniffSpeechAudioMimeOrNull(args.audio);
    const request: Record<string, unknown> = {
      model: args.model,
      input_audio: {
        data: Buffer.from(args.audio).toString("base64"),
        format: (mime && AUDIO_FORMAT_BY_MIME[mime]) ?? "mp3"
      }
    };
    if (args.language) request.language = args.language;
    if (args.temperature != null) request.temperature = args.temperature;
    if (args.word_timestamps) {
      request.response_format = "verbose_json";
      request.timestamp_granularities = ["word"];
    }

    const res = await this.compatFetch(
      `${OPENROUTER_BASE_URL}/audio/transcriptions`,
      {
        method: "POST",
        headers: this.openRouterHeaders(),
        body: JSON.stringify(request)
      }
    );
    if (!res.ok) {
      throw new Error(
        `OpenRouter transcription failed: ${res.status} ${(await res.text()).slice(0, 500)}`
      );
    }
    const body = (await res.json()) as Record<string, unknown>;
    const usage = body.usage as { seconds?: unknown } | undefined;
    if (typeof usage?.seconds === "number") {
      this.trackUsage(args.model, { durationSeconds: usage.seconds });
    }

    const text = typeof body.text === "string" ? body.text : "";
    if (!args.word_timestamps) return { text };
    const chunks: AudioChunk[] = [];
    for (const word of Array.isArray(body.words) ? body.words : []) {
      if (
        word &&
        typeof word.word === "string" &&
        typeof word.start === "number" &&
        typeof word.end === "number"
      ) {
        chunks.push({ timestamp: [word.start, word.end], text: word.word });
      }
    }
    return chunks.length > 0 ? { text, chunks } : { text };
  }

  private openRouterHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      ...OPENROUTER_HEADERS
    };
  }

  /**
   * OpenRouter rejects a duration the model does not offer with a 400 (Veo
   * takes 4, 6 or 8 s). Use the shortest offered duration that is at least
   * as long as requested, else the longest one. A node run passes a bare
   * model, so the offered durations come from `/videos/models`, read with the
   * job's signal. When the listing is unreachable the requested value is
   * sent as before.
   */
  private async allowedVideoDuration(
    model: VideoModel,
    requested: number,
    signal: AbortSignal
  ): Promise<number> {
    let offered = model.durations;
    if (!offered) {
      try {
        offered = (await this.getAvailableVideoModels(signal)).find(
          (m) => m.id === model.id
        )?.durations;
      } catch (error) {
        if (signal.aborted) throw error;
        log.warn("OpenRouter video listing failed, sending the requested duration", {
          model: model.id,
          error: String(error)
        });
        return requested;
      }
    }
    if (!offered || offered.length === 0 || offered.includes(requested)) {
      return requested;
    }
    const sorted = [...offered].sort((a, b) => a - b);
    const chosen = sorted.find((d) => d >= requested) ?? sorted[sorted.length - 1]!;
    log.info("OpenRouter video duration adjusted", {
      model: model.id,
      requested,
      used: chosen
    });
    return chosen;
  }

  /**
   * OPENROUTER_VIDEO_MAX_RESOLUTION caps the requested resolution, since the
   * price of a clip grows with it. The stored setting wins over the
   * environment. The highest resolution the model offers at or below the cap
   * is sent, else its lowest one. When the model's offered resolutions are
   * unknown the job is refused before submit, because sending the cap blind
   * fails with a 400 when the model does not offer it.
   */
  private async cappedVideoResolution(
    model: VideoModel,
    requested: string,
    signal: AbortSignal
  ): Promise<string> {
    const cap =
      this.videoMaxResolution ||
      globalThis.process?.env?.["OPENROUTER_VIDEO_MAX_RESOLUTION"];
    if (!cap) return requested;
    const capRank = videoResolutionRank(cap);
    if (capRank < 0) {
      log.warn("OPENROUTER_VIDEO_MAX_RESOLUTION is not a known resolution, ignoring it", {
        value: cap
      });
      return requested;
    }
    const requestedRank = videoResolutionRank(requested);
    if (requestedRank < 0) {
      log.warn("OpenRouter video resolution not capped: unknown value", {
        model: model.id,
        requested
      });
      return requested;
    }
    if (requestedRank <= capRank) return requested;

    const offered =
      model.resolutions ??
      (await this.getAvailableVideoModels(signal)).find((m) => m.id === model.id)
        ?.resolutions ??
      [];
    const known = offered
      .filter((r) => videoResolutionRank(r) >= 0)
      .sort((a, b) => videoResolutionRank(a) - videoResolutionRank(b));
    if (known.length === 0) {
      throw new Error(
        `OPENROUTER_VIDEO_MAX_RESOLUTION is ${cap}, but OpenRouter lists no resolutions for ${model.id}, so the ${requested} request cannot be capped`
      );
    }
    const belowCap = known.filter((r) => videoResolutionRank(r) <= capRank);
    const chosen = belowCap[belowCap.length - 1] ?? known[0]!;
    log.info("OpenRouter video resolution capped", {
      model: model.id,
      requested,
      used: chosen
    });
    return chosen;
  }

  /**
   * Submit to `POST /videos`, poll the job, and download its first output.
   * The status and content URLs are built from the job id rather than taken
   * from the response, so the API key is only ever sent to OpenRouter.
   */
  private async generateVideo(
    params: TextToVideoParams | ImageToVideoParams,
    extra: Record<string, unknown>
  ): Promise<Uint8Array> {
    const request: Record<string, unknown> = {
      model: params.model.id,
      prompt: withNegativePrompt(params.prompt ?? "", params.negativePrompt),
      ...extra
    };
    const timeoutSeconds =
      params.timeoutSeconds && params.timeoutSeconds > 0
        ? params.timeoutSeconds
        : VIDEO_DEFAULT_TIMEOUT_SECONDS;
    const timeout = AbortSignal.timeout(timeoutSeconds * 1000);
    const signal = params.signal
      ? AbortSignal.any([params.signal, timeout])
      : timeout;

    if (params.durationSeconds) {
      request.duration = await this.allowedVideoDuration(
        params.model,
        Math.round(params.durationSeconds),
        signal
      );
    }
    if (params.resolution) {
      request.resolution = await this.cappedVideoResolution(
        params.model,
        params.resolution,
        signal
      );
    }
    if (params.aspectRatio) request.aspect_ratio = params.aspectRatio;
    if (params.seed != null && params.seed >= 0) request.seed = params.seed;

    // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log, not asserted.
    log.debug("OpenRouter video submit", { model: params.model.id });

    const submit = await this.compatFetch(`${OPENROUTER_BASE_URL}/videos`, {
      method: "POST",
      headers: this.openRouterHeaders(),
      body: JSON.stringify(request),
      signal
    });
    if (!submit.ok) {
      throw new Error(
        `OpenRouter video submit failed: ${submit.status} ${(await submit.text()).slice(0, 500)}`
      );
    }
    const submitted = (await submit.json()) as Record<string, unknown>;
    const jobId = submitted.id;
    if (typeof jobId !== "string" || jobId.length === 0) {
      throw new Error(
        `OpenRouter video submit returned no job id: ${JSON.stringify(submitted).slice(0, 500)}`
      );
    }
    const jobUrl = `${OPENROUTER_BASE_URL}/videos/${encodeURIComponent(jobId)}`;

    const done = await pollUntilTerminal<Record<string, unknown>>(
      async () => {
        // The job is already submitted and billed: a 429 or a gateway 5xx on
        // the status GET must back off, not throw the job away.
        const res = await fetchWithRetry(
          jobUrl,
          { headers: this.openRouterHeaders(), signal },
          { fetchImpl: this.compatFetch }
        );
        if (!res.ok) {
          throw new Error(
            `OpenRouter video status failed: ${res.status} ${(await res.text()).slice(0, 500)}`
          );
        }
        return (await res.json()) as Record<string, unknown>;
      },
      {
        intervalMs: VIDEO_POLL_INTERVAL_MS,
        // OpenRouter also ends a job as "expired". Polling on would only run
        // into the timeout.
        failure: VIDEO_FAILURE_STATES,
        maxAttempts: Math.max(
          1,
          Math.ceil((timeoutSeconds * 1000) / VIDEO_POLL_INTERVAL_MS)
        ),
        signal,
        onFailure: (body) =>
          new Error(`OpenRouter video job ${jobId} failed: ${errorText(body)}`),
        onTimeout: () =>
          new Error(
            `OpenRouter video job ${jobId} did not finish within ${timeoutSeconds}s`
          )
      }
    );
    const cost = reportedCost(done);
    if (cost !== undefined) {
      // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log, not asserted.
      log.info("OpenRouter video cost", { model: params.model.id, cost });
      // The stated charge reflects the resolution actually rendered, so the
      // generation record does not price the requested one.
      recordGenerationReceipt({ cost: { amount: cost, currency: "USD" } });
    }

    const content = await this.compatFetch(`${jobUrl}/content?index=0`, {
      headers: this.openRouterHeaders(),
      signal
    });
    if (!content.ok) {
      throw new Error(
        `OpenRouter video download failed: ${content.status} ${(await content.text()).slice(0, 500)}`
      );
    }
    return new Uint8Array(await content.arrayBuffer());
  }
}
