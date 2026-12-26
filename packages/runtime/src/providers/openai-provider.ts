import { context, trace } from "@opentelemetry/api";
import { tracedProviderLoop, tracedToolCall, beginProviderRound, providerRoundContext, tracedProviderLlm } from "./loop-tracing.js";
import OpenAI, { toFile } from "openai";
// `sharp` is loaded lazily at the call site. Importing it at module scope
// pulls its native binding into anything that re-exports this provider —
// notably the Electron main bundle, where Vite/Rollup can't resolve sharp's
// dynamic require for `@img/sharp-*.node` and the app crashes at launch.
import type { Chunk } from "@nodetool-ai/protocol/guest";
import { createLogger, importHidden } from "@nodetool-ai/config";
import {
  BaseProvider,
  budgetStopItem,
  resolveTurnBudget,
  splitToolResultImages,
  type ProviderCapability
} from "./base-provider.js";
import { openAIContextExceeded } from "./context-exceeded.js";
import {
  fetchExternalMedia,
  readBoundedResponseBytes
} from "../external-media-fetch.js";
import { hashSystemPrompt } from "./provider-session.js";
import { sniffAudioMime, sniffSpeechAudioMimeOrNull } from "./audio-mime.js";
import type {
  RunBudget,
  TurnBudget,
  TurnReservationHandle
} from "../turn-budget.js";

/** Extension for each mime `sniffSpeechAudioMimeOrNull` can return; anything else is mp3. */
const AUDIO_MIME_EXT: Record<string, string> = {
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a"
};
import {
  extractResponsesImages,
  extractResponsesText,
  extractResponsesToolCalls,
  messagesToResponsesInput,
  responseToolChoice,
  responseTools,
  responseUsage,
  streamResponsesEvents,
  type ResponsesInputOptions
} from "./responses-api.js";
import {
  PROVIDER_IDS,
  isCallable,
  isNumber,
  isRecord,
  isString,
  supportsReasoningEffort
} from "@nodetool-ai/protocol/guest";
import {
  isProviderMessageEvent,
  isProviderSessionUpdate,
  IMAGE_GENERATION_TOOL_NAME,
  PROVIDER_STOP_ABORTED,
  WEB_SEARCH_TOOL_NAME
} from "./types.js";

type SharpModuleNs = typeof import("sharp");
type SharpFn = SharpModuleNs["default"];
type SharpModule = SharpModuleNs | { default: SharpFn };
async function loadSharp(): Promise<SharpFn> {
  const mod = await importHidden<SharpModule>("sharp");
  if (!mod) throw new Error("sharp requires Node");
  return "default" in mod ? mod.default : mod;
}

const log = createLogger("nodetool.runtime.providers.openai");
import type {
  ASRModel,
  EmbeddingModel,
  EncodedAudioResult,
  ImageModel,
  ImageToImageParams,
  InpaintingParams,
  ImageToVideoParams,
  LanguageModel,
  Message,
  MessageContent,
  MessageImageContent,
  ProviderId,
  ProviderSession,
  ProviderStreamItem,
  ProviderTool,
  StreamingAudioChunk,
  TextToImageParams,
  TextToVideoParams,
  ToolCall,
  TTSModel,
  VideoModel
} from "./types.js";
import { snapToGptImage2Size } from "./gpt-image-size.js";
import { endFrameUnsupportedError } from "./manifest-models.js";

function openAIImageUsage(
  response: OpenAI.Images.ImagesResponse,
  quality: string | null | undefined
) {
  return {
    imageCount: response.data?.length ?? 1,
    imageQuality: quality ?? undefined,
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
    inputTextTokens: response.usage?.input_tokens_details?.text_tokens,
    inputImageTokens: response.usage?.input_tokens_details?.image_tokens,
    outputImageTokens: response.usage?.output_tokens_details?.image_tokens
  };
}

const RELATIVE_API_ENDPOINT_RE = /^[a-zA-Z0-9][a-zA-Z0-9/_-]*$/;

export type ProviderApiFormField =
  | { name: string; value: string }
  | { name: string; data: Uint8Array; filename: string; contentType?: string };

export type ProviderApiPayload =
  | { json: Record<string, unknown> }
  | { form: ProviderApiFormField[] };

export interface ProviderWebSocket {
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(): void;
  on(event: "open", listener: () => void): this;
  on(event: "message", listener: (data: Buffer | Uint8Array | string, isBinary?: boolean) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
  on(event: "close", listener: () => void): this;
}

export type ProviderWebSocketRequest =
  | { endpoint: "realtime"; model: string }
  | { endpoint: "live" };

/** Open a direct Node.js WebSocket (used on Node.js providers and legacy tests). */
export async function openNodeWebSocket(
  url: string,
  headers: Record<string, string>
): Promise<ProviderWebSocket> {
  const { WebSocket } = await import("ws");
  return new WebSocket(url, { headers }) as unknown as ProviderWebSocket;
}

interface OpenAIProviderOptions {
  client?: OpenAI;
  clientFactory?: (apiKey: string) => OpenAI;
  fetchFn?: typeof fetch;
  /**
   * Provider id reported by this instance. Defaults to `"openai"`.
   * OpenAI-compatible subclasses (gateways pointed at a different base URL)
   * pass their own id so the readonly `provider` field is set via the base
   * constructor rather than reassigned afterwards.
   */
  providerId?: ProviderId;
}

interface MutableToolCall {
  id: string;
  name: string;
  arguments: string;
}

function asUint8Array(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (Array.isArray(data) && data.every((v) => Number.isInteger(v))) {
    return new Uint8Array(data as number[]);
  }
  if (isString(data)) {
    return Uint8Array.from(Buffer.from(data, "base64"));
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  throw new Error("Unsupported binary payload format");
}

function toInt16Samples(bytes: Uint8Array): Int16Array {
  const copy = Uint8Array.from(bytes);
  return new Int16Array(copy.buffer);
}

function parseDataUri(uri: string) {
  const idx = uri.indexOf(",");
  if (idx < 0) {
    throw new Error("Invalid data URI");
  }

  const header = uri.slice(5, idx);
  const payload = uri.slice(idx + 1);
  const isBase64 = header.includes(";base64");
  const mime = header.split(";")[0] || "application/octet-stream";

  if (isBase64) {
    return { mime, data: Uint8Array.from(Buffer.from(payload, "base64")) };
  }

  return {
    mime,
    data: Uint8Array.from(Buffer.from(decodeURIComponent(payload), "utf8"))
  };
}

function makeDataUri(mime: string, data: Uint8Array): string {
  const b64 = Buffer.from(data).toString("base64");
  return `data:${mime};base64,${b64}`;
}

/**
 * OpenAI's Chat Completions `input_audio` block accepts only `"wav"` or `"mp3"`
 * as its `format` — a bare token, not a mime type. Resolve it from the declared
 * mime when present, otherwise sniff the leading magic bytes. Anything that
 * isn't WAV is sent as `"mp3"` (the only other format OpenAI decodes).
 */
function openAiAudioFormat(
  mime: string | undefined,
  bytes: Uint8Array
): "wav" | "mp3" {
  const resolved =
    mime && mime !== "application/octet-stream" ? mime : sniffAudioMime(bytes);
  return /wave?$/i.test(resolved) ? "wav" : "mp3";
}

/**
 * Custom JSON replacer that handles objects with toJSON() methods
 * and other non-serializable types. Mirrors Python's _default_serializer.
 */
/** A value `JSON.stringify` can emit directly. */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

function defaultSerializer<T>(_key: string, value: T): T | JsonValue {
  if (value === null || value === undefined) return value;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) return Object.fromEntries(value);
  if (value instanceof Set) return [...value];
  if (
    typeof value === "object" &&
    "toJSON" in value &&
    isCallable(value.toJSON)
  ) {
    // SAFETY: `toJSON` is the JSON.stringify protocol hook — it exists on the
    // value and, by that contract, produces a JSON-representable result.
    return (value as { toJSON: () => JsonValue }).toJSON();
  }
  return value;
}

const RESPONSE_WEB_SEARCH_TOOL = {
  type: "web_search"
} satisfies Record<string, unknown>;

const RESPONSE_IMAGE_GENERATION_TOOL = {
  type: "image_generation"
} satisfies Record<string, unknown>;

const RESPONSE_TOOL_SEARCH_TOOL = {
  type: "tool_search"
} satisfies Record<string, unknown>;

const RESPONSE_HOSTED_TOOL_CHOICES: Readonly<Record<string, string>> = {
  [WEB_SEARCH_TOOL_NAME]: "web_search",
  [IMAGE_GENERATION_TOOL_NAME]: "image_generation"
};

const SORA_VIDEO_DURATIONS = [4, 8, 12, 16, 20] as const;

export const OPENAI_FALLBACK_MODELS: LanguageModel[] = [
  "gpt-6-astra",
  "gpt-5.6",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.5-pro",
  "gpt-5.4",
  "gpt-5.4-pro",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5",
  "gpt-5-mini",
  "gpt-5-nano"
].map((id) => ({
  id,
  name: id,
  provider: PROVIDER_IDS.OPENAI
}));

type ResponsesCreate = (
  body: Record<string, unknown>,
  options?: { signal?: AbortSignal }
) => Promise<Record<string, unknown> | AsyncIterable<Record<string, unknown>>>;

interface StreamTurnState {
  assistantText: string;
  images: MessageImageContent[];
  pending: ToolCall[];
  responseId: string | null;
  emittedContent: boolean;
}

/**
 * OpenAI language models we support: the GPT-5 and GPT-6 families, served through the
 * Responses API. Everything before gpt-5 (gpt-4o, gpt-4.1, the o-series, …) is
 * retired. OpenAI-compatible subclasses set their own provider id and never
 * reach this predicate, so they keep their own model support on Chat Completions.
 */
function isOpenAIResponsesModel(model: string): boolean {
  const id = model.toLowerCase();
  // Audio / realtime / transcription variants stay on Chat Completions — the
  // Responses API doesn't serve the `modalities: ["text","audio"]` path.
  if (/audio|realtime|transcribe/.test(id)) return false;
  return /^gpt-[56](?:[.-]|$)/.test(id);
}

/**
 * Decode a `GET /v1/models` body into the language models it announces.
 *
 * Split out of {@link OpenAIProvider.getAvailableLanguageModels} so the live
 * contract probe and its raw-response fixtures parse a real production
 * response the same way the provider does. Strict on the envelope: a body
 * without a `data` array throws, and the caller decides what to fall back to.
 */
export function decodeOpenAIModelList(
  payload: unknown,
  options: { provider: ProviderId; onlyResponsesModels: boolean }
): LanguageModel[] {
  if (!isRecord(payload)) {
    throw new Error("OpenAI model list is not an object");
  }
  const rows = payload.data;
  if (!Array.isArray(rows)) {
    throw new Error("OpenAI model list has no `data` array");
  }
  return rows
    .filter(isRecord)
    .filter((row): row is { id: string } => isString(row.id) && row.id.length > 0)
    .filter((row) => !options.onlyResponsesModels || isOpenAIResponsesModel(row.id))
    .map((row) => ({
      id: row.id,
      name: row.id,
      provider: options.provider
    }));
}

function responsesSystemPrompt(messages: Message[]): string {
  return messages
    .filter((m) => m.role === "system")
    .map((m) => (isString(m.content) ? m.content : ""))
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A native image_generation result surfaced by the stream parser as an image
 * chunk. Returns the content block to attach to the assistant message, or
 * null for any other stream item. The multi-megabyte base64 blob must be
 * absorbed here, never yielded onward as a chunk.
 */
function imageContentFromChunk(
  item: ProviderStreamItem
): MessageImageContent | null {
  if (
    !isRecord(item) ||
    item.type !== "chunk" ||
    item.content_type !== "image" ||
    !isString(item.content)
  ) {
    return null;
  }
  const metadata = isRecord(item.content_metadata) ? item.content_metadata : {};
  const mimeType = isString(metadata.mimeType)
    ? metadata.mimeType
    : "image/png";
  return { type: "image_url", image: { data: item.content, mimeType } };
}

/** Text block (when non-empty) followed by generated-image blocks. */
function assistantContentWithImages(
  text: string,
  images: MessageImageContent[]
): MessageContent[] {
  const blocks: MessageContent[] = [];
  if (text) blocks.push({ type: "text", text });
  blocks.push(...images);
  return blocks;
}

/** A dated model snapshot such as `tts-1-1106` or `gpt-image-1-2025-04-15`. */
const DATED_SNAPSHOT = /-\d{4}(-\d{2}-\d{2})?$/;

export class OpenAIProvider extends BaseProvider {
  static requiredSecrets(): string[] {
    return ["OPENAI_API_KEY"];
  }

  readonly apiKey: string;
  private _client: OpenAI | null;
  private _clientFactory: (apiKey: string) => OpenAI;
  private _fetch: typeof fetch;
  private _openaiHasCustomFetch: boolean;

  constructor(
    secrets: { OPENAI_API_KEY?: string },
    options: OpenAIProviderOptions = {}
  ) {
    super(options.providerId ?? "openai");

    const apiKey = secrets.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is required");
    }

    this.apiKey = apiKey;
    this._client = options.client ?? null;
    this._clientFactory =
      options.clientFactory ?? ((key) => new OpenAI({ apiKey: key }));
    this._openaiHasCustomFetch = Boolean(options.fetchFn);
    this._fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  getContainerEnv(): Record<string, string> {
    return { OPENAI_API_KEY: this.apiKey };
  }

  getClient(): OpenAI {
    if (!this._client) {
      this._client = this._clientFactory(this.apiKey);
    }
    return this._client;
  }

  /**
   * True when this instance should serve `model` through the Responses API.
   * Gated on the real `openai` provider so OpenAI-compatible subclasses (which
   * pass their own provider id) stay on Chat Completions.
   */
  protected usesResponsesApi(model: string): boolean {
    return (
      this.provider === PROVIDER_IDS.OPENAI && isOpenAIResponsesModel(model)
    );
  }

  override get supportsNativeWebSearch(): boolean {
    return this.provider === PROVIDER_IDS.OPENAI;
  }

  override get supportsNativeImageGeneration(): boolean {
    return this.provider === PROVIDER_IDS.OPENAI;
  }

  /**
   * `prompt_cache_key` for a request. OpenAI picks the cache machine from a
   * hash of the prompt's first tokens combined with this key, so requests that
   * share a key and a prefix land where that prefix is already cached. All
   * turns and tool rounds of one thread share a key; without a thread the
   * system prompt stands in, which groups the calls of one agent or node.
   * Only OpenAI's own API takes the field, so compatible endpoints get none.
   */
  protected promptCacheKey(args: {
    threadId?: string | null;
    messages?: Message[];
  }): string | undefined {
    if (this.provider !== PROVIDER_IDS.OPENAI) return undefined;
    if (args.threadId) return `nodetool-${hashSystemPrompt(args.threadId)}`;
    const system = responsesSystemPrompt(args.messages ?? []);
    return system ? `nodetool-${hashSystemPrompt(system)}` : undefined;
  }

  async hasToolSupport(model: string): Promise<boolean> {
    if (this.usesResponsesApi(model)) return true;
    return !(model.startsWith("o1") || model.startsWith("o3"));
  }

  /**
   * Whether this instance actually serves OpenAI's own model catalog.
   *
   * The media and embedding lists below are hardcoded OpenAI models tagged
   * `provider: "openai"`. Subclasses inherit OpenAI's *chat dialect*, not its
   * lineup — a Groq or vLLM instance offering `gpt-image-2` or `whisper-1` is
   * always wrong, and picking one sends the request to a host that has no such
   * endpoint. Subclasses that do serve media (Together, MiniMax, GMI, xAI, …)
   * override these methods with their own catalog; everyone else correctly
   * reports none.
   */
  protected apiBaseUrl(): string {
    return "https://api.openai.com/v1";
  }

  protected apiDefaultHeaders(): Record<string, string> {
    return {};
  }

  /**
   * POST to a relative REST endpoint under this provider's own base URL,
   * authenticated with the provider's API key. Vendor-specific nodes use this
   * so credentials never leave the provider host.
   */
  async postApi(
    endpoint: string,
    payload: ProviderApiPayload,
    signal?: AbortSignal
  ): Promise<Response> {
    if (!RELATIVE_API_ENDPOINT_RE.test(endpoint) || endpoint.includes("..")) {
      throw new Error(`Invalid provider API endpoint '${endpoint}'`);
    }
    const url = `${this.apiBaseUrl().replace(/\/+$/, "")}/${endpoint}`;
    const headers: Record<string, string> = {
      ...this.apiDefaultHeaders(),
      Authorization: `Bearer ${this.apiKey}`
    };
    if ("json" in payload) {
      headers["Content-Type"] = "application/json";
      return this._fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload.json),
        signal
      });
    }
    const formData = new FormData();
    for (const field of payload.form) {
      if ("value" in field) {
        formData.append(field.name, field.value);
      } else {
        const bytes = new Uint8Array(
          field.data.buffer,
          field.data.byteOffset,
          field.data.byteLength
        ).slice();
        formData.append(
          field.name,
          new Blob([bytes], field.contentType ? { type: field.contentType } : undefined),
          field.filename
        );
      }
    }
    return this._fetch(url, {
      method: "POST",
      headers,
      body: formData,
      signal
    });
  }

  /**
   * Open an authenticated WebSocket to one of OpenAI's fixed Realtime or
   * GPT-Live endpoints. Credentials stay on the provider host.
   */
  async openWebSocket(
    request: ProviderWebSocketRequest
  ): Promise<ProviderWebSocket> {
    if (this.provider !== PROVIDER_IDS.OPENAI) {
      throw new Error(`Provider '${this.provider}' does not support OpenAI WebSocket sessions`);
    }
    if (request.endpoint === "live") {
      return openNodeWebSocket("wss://api.openai.com/v1/live/sessions", {
        Authorization: `Bearer ${this.apiKey}`
      });
    }
    if (request.endpoint === "realtime") {
      const model = typeof request.model === "string" ? request.model.trim() : "";
      if (!model) throw new Error("Realtime WebSocket requires a model");
      return openNodeWebSocket(
        `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`,
        {
          Authorization: `Bearer ${this.apiKey}`,
          "OpenAI-Beta": "realtime=v1"
        }
      );
    }
    throw new Error("Unsupported OpenAI WebSocket endpoint");
  }

  protected servesOpenAICatalog(): boolean {
    return this.provider === PROVIDER_IDS.OPENAI;
  }

  /**
   * OpenAI's own media and embedding operations. A subclass serves them only
   * through {@link servesOpenAICatalog}; one with its own catalog declares its
   * own list.
   */
  protected override declaredCapabilities(): readonly ProviderCapability[] {
    if (!this.servesOpenAICatalog()) return [];
    return [
      "text_to_image",
      "image_to_image",
      "inpainting",
      "text_to_video",
      "image_to_video",
      "text_to_speech",
      "automatic_speech_recognition",
      "generate_embedding"
    ];
  }

  async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    // The `openai` provider only serves the supported (gpt-5+) models; retire
    // everything older. Subclasses (their own provider id) keep their full list.
    const isOpenAI = this.provider === PROVIDER_IDS.OPENAI;

    const response = await this._fetch("https://api.openai.com/v1/models", {
      headers: {
        Authorization: `Bearer ${this.apiKey}`
      }
    });

    if (!response.ok) {
      return isOpenAI ? OPENAI_FALLBACK_MODELS : [];
    }

    let models: LanguageModel[];
    try {
      models = decodeOpenAIModelList(await response.json(), {
        provider: this.provider,
        onlyResponsesModels: isOpenAI
      });
    } catch {
      // A body OpenAI's own decoder rejects is the same situation as an
      // unreachable listing: fall back rather than fail model discovery.
      return isOpenAI ? OPENAI_FALLBACK_MODELS : [];
    }
    if (models.length === 0 && isOpenAI) {
      return OPENAI_FALLBACK_MODELS;
    }
    return models;
  }

  /**
   * Model ids `/v1/models` lists for this key, without dated snapshots, or
   * null when the listing fails.
   */
  private async listModelIds(): Promise<string[] | null> {
    try {
      const response = await this._fetch("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${this.apiKey}` }
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { data?: unknown };
      if (!Array.isArray(body.data)) return null;
      return body.data
        .map((row: unknown) => (isRecord(row) && isString(row.id) ? row.id : ""))
        .filter((id) => id.length > 0 && !DATED_SNAPSHOT.test(id));
    } catch {
      return null;
    }
  }

  /**
   * The live listing's models that match `select`. A model this file
   * describes keeps its known metadata and its place at the top. Without a
   * live listing the known models are returned unchanged.
   */
  private async liveCatalog<T extends { id: string }>(
    known: T[],
    select: (id: string) => boolean,
    create: (id: string) => T
  ): Promise<T[]> {
    if (!this.servesOpenAICatalog()) return [];
    const ids = await this.listModelIds();
    if (!ids) return known;
    const live = new Set(ids.filter(select));
    if (live.size === 0) return known;
    const kept = known.filter((model) => live.has(model.id));
    const keptIds = new Set(kept.map((model) => model.id));
    return [...kept, ...[...live].filter((id) => !keptIds.has(id)).sort().map(create)];
  }

  async getAvailableTTSModels(): Promise<TTSModel[]> {
    const known = this.knownTTSModels();
    return this.liveCatalog(known, (id) => /tts/.test(id), (id) => ({
      id,
      name: id,
      provider: this.provider,
      voices: known[0]?.voices
    }));
  }

  async getAvailableASRModels(): Promise<ASRModel[]> {
    return this.liveCatalog(
      this.knownASRModels(),
      (id) => /^whisper|transcribe/.test(id),
      (id) => ({ id, name: id, provider: this.provider })
    );
  }

  async getAvailableImageModels(): Promise<ImageModel[]> {
    return this.liveCatalog(
      this.knownImageModels(),
      (id) => /^gpt-image/.test(id),
      (id) => ({
        id,
        name: id,
        provider: this.provider,
        supportedTasks: ["text_to_image", "image_to_image"]
      })
    );
  }

  async getAvailableEmbeddingModels(): Promise<EmbeddingModel[]> {
    return this.liveCatalog(
      this.knownEmbeddingModels(),
      (id) => /^text-embedding/.test(id),
      (id) => ({ id, name: id, provider: this.provider })
    );
  }

  private knownTTSModels(): TTSModel[] {
    if (!this.servesOpenAICatalog()) return [];
    const legacyVoices = [
      "alloy",
      "ash",
      "coral",
      "echo",
      "fable",
      "onyx",
      "nova",
      "sage",
      "shimmer"
    ];
    return [
      {
        id: "gpt-4o-mini-tts",
        name: "GPT-4o Mini TTS (Deprecated)",
        provider: "openai",
        voices: [
          "alloy",
          "ash",
          "ballad",
          "coral",
          "echo",
          "fable",
          "nova",
          "onyx",
          "sage",
          "shimmer",
          "verse",
          "marin",
          "cedar"
        ]
      },
      {
        id: "tts-1",
        name: "TTS 1",
        provider: "openai",
        voices: legacyVoices
      },
      {
        id: "tts-1-hd",
        name: "TTS 1 HD",
        provider: "openai",
        voices: legacyVoices
      }
    ];
  }

  private knownASRModels(): ASRModel[] {
    if (!this.servesOpenAICatalog()) return [];
    return [
      {
        id: "gpt-4o-transcribe",
        name: "GPT-4o Transcribe",
        provider: "openai"
      },
      {
        id: "gpt-4o-mini-transcribe",
        name: "GPT-4o Mini Transcribe",
        provider: "openai"
      },
      {
        id: "gpt-4o-transcribe-diarize",
        name: "GPT-4o Transcribe Diarize",
        provider: "openai"
      },
      {
        id: "whisper-1",
        name: "Whisper",
        provider: "openai"
      }
    ];
  }

  async getAvailableVideoModels(): Promise<VideoModel[]> {
    if (!this.servesOpenAICatalog()) return [];
    return [
      {
        id: "sora-2",
        name: "Sora 2",
        provider: "openai",
        supportedTasks: ["text_to_video", "image_to_video"],
        durations: [...SORA_VIDEO_DURATIONS],
        resolutions: ["720p"],
        aspectRatios: ["16:9", "9:16"]
      },
      {
        id: "sora-2-pro",
        name: "Sora 2 Pro",
        provider: "openai",
        supportedTasks: ["text_to_video", "image_to_video"],
        durations: [...SORA_VIDEO_DURATIONS],
        resolutions: ["720p", "1024p", "1080p"],
        aspectRatios: ["16:9", "9:16"]
      }
    ];
  }

  private knownImageModels(): ImageModel[] {
    if (!this.servesOpenAICatalog()) return [];
    return [
      {
        id: "gpt-image-2.6-flare",
        name: "GPT Image 2.6 Flare",
        provider: "openai",
        supportedTasks: ["text_to_image", "image_to_image"]
      },
      {
        id: "gpt-image-2.6-sunburst",
        name: "GPT Image 2.6 Sunburst",
        provider: "openai",
        supportedTasks: ["text_to_image", "image_to_image"]
      },
      {
        id: "gpt-image-2.5-flare",
        name: "GPT Image 2.5 Flare",
        provider: "openai",
        supportedTasks: ["text_to_image", "image_to_image"]
      },
      {
        id: "gpt-image-2.5-sunburst",
        name: "GPT Image 2.5 Sunburst",
        provider: "openai",
        supportedTasks: ["text_to_image", "image_to_image"]
      },
      {
        id: "gpt-image-2",
        name: "GPT Image 2",
        provider: "openai",
        supportedTasks: ["text_to_image", "image_to_image"]
      },
      {
        id: "gpt-image-1.5",
        name: "GPT Image 1.5",
        provider: "openai",
        supportedTasks: ["text_to_image", "image_to_image"]
      },
      {
        id: "gpt-image-1-mini",
        name: "GPT Image 1 Mini",
        provider: "openai",
        supportedTasks: ["text_to_image", "image_to_image"]
      }
    ];
  }

  private knownEmbeddingModels(): EmbeddingModel[] {
    if (!this.servesOpenAICatalog()) return [];
    return [
      {
        id: "text-embedding-3-small",
        name: "Text Embedding 3 Small",
        provider: "openai",
        dimensions: 1536
      },
      {
        id: "text-embedding-3-large",
        name: "Text Embedding 3 Large",
        provider: "openai",
        dimensions: 3072
      },
      {
        id: "text-embedding-ada-002",
        name: "Text Embedding Ada 002",
        provider: "openai",
        dimensions: 1536
      }
    ];
  }

  /**
   * gpt-image-2 accepts arbitrary sizes within limits: both edges a multiple of
   * 16, long edge <= 3840, aspect ratio <= 3:1, and total area between 0.64MP
   * and 8.3MP. Requested sizes rarely land on that grid (16:9 at 1K is
   * 1820x1024), so snap to the nearest valid size preserving the aspect ratio
   * rather than dropping `size` and letting the API default to a square.
   */
  static snapToGptImage2Size(width: number, height: number): string | null {
    const size = snapToGptImage2Size(width, height);
    return size ? `${size[0]}x${size[1]}` : null;
  }

  resolveImageSize(
    width?: number | null,
    height?: number | null,
    model?: string
  ): string | null {
    if (!width || !height) {
      return null;
    }

    const usesFlexibleDimensions =
      model === "gpt-image-2" ||
      model?.startsWith("gpt-image-2-") === true ||
      model?.startsWith("gpt-image-2.") === true;
    if (usesFlexibleDimensions) {
      return OpenAIProvider.snapToGptImage2Size(width, height);
    }

    const supported: Array<[number, number]> = [
      [1024, 1024],
      [1024, 1536],
      [1536, 1024]
    ];

    const targetArea = width * height;
    const targetRatio = width / height;

    const score = (w: number, h: number): number => {
      const area = w * h;
      const ratio = w / h;
      const areaScore =
        Math.abs(area - targetArea) / Math.max(area, targetArea);
      const ratioScore = Math.abs(ratio - targetRatio);
      return areaScore * 0.7 + ratioScore * 0.3;
    };

    const best = supported.reduce((bestSoFar, candidate) =>
      score(candidate[0], candidate[1]) < score(bestSoFar[0], bestSoFar[1])
        ? candidate
        : bestSoFar
    );

    return `${best[0]}x${best[1]}`;
  }

  static resolveVideoSize(
    aspectRatio?: string | null,
    resolution?: string | null,
    model?: string
  ): string | null {
    if (!resolution) {
      return null;
    }

    const isStandardSora2 =
      model?.startsWith("sora-2") === true && !model.includes("pro");
    const supported: Array<[number, number]> = isStandardSora2
      ? [
          [1280, 720],
          [720, 1280]
        ]
      : [
          [1280, 720],
          [1792, 1024],
          [1920, 1080],
          [720, 1280],
          [1024, 1792],
          [1080, 1920]
        ];

    const aspect = (aspectRatio ?? "16:9").replaceAll(" ", "");
    const resolutionKey = resolution.toLowerCase();

    const presets: Record<string, Record<string, string>> = {
      "16:9": { "480p": "854x480", "720p": "1280x720", "1080p": "1920x1080" },
      "9:16": { "480p": "480x854", "720p": "720x1280", "1080p": "1080x1920" },
      "1:1": { "480p": "480x480", "720p": "720x720", "1080p": "1080x1080" },
      "4:3": { "480p": "640x480", "720p": "960x720", "1080p": "1440x1080" },
      "3:4": { "480p": "480x640", "720p": "720x960", "1080p": "1080x1440" }
    };

    const score = (
      targetW: number,
      targetH: number,
      candidate: [number, number]
    ): number => {
      const [w, h] = candidate;
      const ratioDiff = Math.abs(w / h - targetW / targetH);
      const areaDiff =
        Math.abs(w * h - targetW * targetH) /
        Math.max(w * h, targetW * targetH);
      return ratioDiff * 5 + areaDiff;
    };

    const closest = (targetW: number, targetH: number): string => {
      const best = supported.reduce((bestSoFar, candidate) =>
        score(targetW, targetH, candidate) < score(targetW, targetH, bestSoFar)
          ? candidate
          : bestSoFar
      );
      return `${best[0]}x${best[1]}`;
    };

    const preset = presets[aspect]?.[resolutionKey];
    if (preset) {
      const [w, h] = preset.split("x").map(Number);
      return closest(w, h);
    }

    const numeric = Number(resolutionKey.replace(/[^0-9]/g, ""));
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return null;
    }

    const [arW, arH] = aspect.includes(":")
      ? aspect.split(":").map((n) => Number(n))
      : [1, 1];

    if (
      !Number.isFinite(arW) ||
      !Number.isFinite(arH) ||
      arW <= 0 ||
      arH <= 0
    ) {
      return null;
    }

    const targetW = arW >= arH ? numeric * (arW / arH) : numeric;
    const targetH = arW >= arH ? numeric : numeric * (arH / arW);

    return closest(
      Math.max(2, Math.round(targetW)),
      Math.max(2, Math.round(targetH))
    );
  }

  /**
   * The `size` and `seconds` a video request sends, before defaults. A
   * subclass whose endpoint declares its own sizes and durations overrides
   * this instead of the Sora snapping below.
   */
  protected async resolveVideoRequest(
    params: TextToVideoParams | ImageToVideoParams
  ): Promise<{ size: string | null; seconds: number | null }> {
    return {
      size: OpenAIProvider.resolveVideoSize(
        params.aspectRatio,
        params.resolution,
        params.model.id
      ),
      seconds: OpenAIProvider.secondsFromParams(params)
    };
  }

  static secondsFromParams(params: {
    durationSeconds?: number | null;
    numFrames?: number | null;
  }): number | null {
    const isPositive = (n: number | null | undefined): n is number =>
      n != null && Number.isFinite(n) && n > 0;
    const snap = (seconds: number): number =>
      SORA_VIDEO_DURATIONS.reduce(
        (duration, candidate) => (candidate <= seconds ? candidate : duration),
        SORA_VIDEO_DURATIONS[0]
      );

    if (isPositive(params.durationSeconds)) {
      return snap(params.durationSeconds);
    }
    if (isPositive(params.numFrames)) {
      return snap(Math.ceil(params.numFrames / 24));
    }
    return null;
  }

  static snapToValidVideoDimensions(width: number, height: number): string {
    const supported: Array<[number, number]> = [
      [1280, 720],
      [720, 1280]
    ];

    const targetRatio = width / height;
    const targetArea = width * height;

    const score = ([w, h]: [number, number]): number => {
      const ratioDiff = Math.abs(w / h - targetRatio);
      const areaDiff =
        Math.abs(w * h - targetArea) / Math.max(w * h, targetArea);
      return ratioDiff * 3 + areaDiff;
    };

    const best = supported.reduce((bestSoFar, candidate) =>
      score(candidate) < score(bestSoFar) ? candidate : bestSoFar
    );

    return `${best[0]}x${best[1]}`;
  }

  static extractImageDimensions(image: Uint8Array): [number, number] {
    // PNG IHDR
    if (
      image.length >= 24 &&
      image[0] === 0x89 &&
      image[1] === 0x50 &&
      image[2] === 0x4e &&
      image[3] === 0x47
    ) {
      const view = new DataView(
        image.buffer,
        image.byteOffset,
        image.byteLength
      );
      const width = view.getUint32(16, false);
      const height = view.getUint32(20, false);
      return [width, height];
    }

    // JPEG SOF marker scan
    if (image.length >= 4 && image[0] === 0xff && image[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < image.length) {
        if (image[offset] !== 0xff) {
          offset += 1;
          continue;
        }

        const marker = image[offset + 1];
        const size = (image[offset + 2] << 8) + image[offset + 3];
        if (size < 2) {
          break;
        }

        if (marker >= 0xc0 && marker <= 0xc3) {
          const height = (image[offset + 5] << 8) + image[offset + 6];
          const width = (image[offset + 7] << 8) + image[offset + 8];
          return [width, height];
        }

        offset += 2 + size;
      }
    }

    throw new Error("Unsupported image format for dimension extraction");
  }

  async uriToBase64(uri: string): Promise<string> {
    const resolved = await this.resolveUri(uri);
    if (resolved.startsWith("data:")) {
      return this.normalizeDataUri(resolved);
    }
    const response = this._openaiHasCustomFetch
      ? await this._fetch(resolved)
      : await fetchExternalMedia(resolved);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Failed to fetch URI: ${response.status}`);
    }

    const mime =
      response.headers.get("content-type") ?? "application/octet-stream";
    const data = await readBoundedResponseBytes(response);
    return makeDataUri(mime, data);
  }

  normalizeDataUri(uri: string): string {
    const { mime, data } = parseDataUri(uri);
    return makeDataUri(mime, data);
  }

  private async messageContentToOpenAIContentPart(
    content: MessageContent, model?: string
  ): Promise<Record<string, unknown>> {
    if (content.type === "text") {
      const c = content;
      return { type: "text", text: c.text };
    }

    if (content.type === "audio") {
      const c = content;
      let bytes: Uint8Array;
      let mime = c.audio.mimeType;
      if (c.audio.uri) {
        const parsed = parseDataUri(await this.uriToBase64(c.audio.uri));
        bytes = parsed.data;
        mime = mime ?? parsed.mime;
      } else {
        bytes = asUint8Array(c.audio.data ?? new Uint8Array());
      }

      return {
        type: "input_audio",
        input_audio: {
          format: openAiAudioFormat(mime, bytes),
          data: Buffer.from(bytes).toString("base64")
        }
      };
    }

    if (content.type === "video") {
      if (model && this.supportsVideoInputForModel(model)) {
        const { uri, mimeType, data } = content.video;
        const url = uri ? await this.uriToBase64(uri) : makeDataUri(
          mimeType ?? "video/mp4", asUint8Array(data)
        );
        return { type: "video_url", video_url: { url } };
      }
      // Reached only with the fallback switched off: BaseProvider otherwise
      // samples the clip into frames before conversion whenever
      // `supportsVideoInput` is false, and a clip it cannot decode fails there
      // with its own message. Named for the configured provider, not the wire
      // format: every
      // OpenAI-compatible re-host lands here, and reporting "openai" sent a
      // diagnosis after the wrong provider.
      throw new Error(
        `video input is not supported by ${this.provider} — its chat API is ` +
          `OpenAI-compatible, which has no video content part. Frame sampling ` +
          `is off (NODETOOL_VIDEO_FRAME_FALLBACK=0); unset it to read the clip ` +
          `as stills, or use a provider whose chat models read video natively ` +
          `(gemini).`
      );
    }

    const c = content as MessageImageContent;
    const imageUrl = c.image.uri
      ? await this.uriToBase64(c.image.uri)
      : makeDataUri(
          c.image.mimeType ?? "image/jpeg",
          asUint8Array(c.image.data ?? new Uint8Array())
        );

    return {
      type: "image_url",
      image_url: { url: imageUrl }
    };
  }

  async convertMessage(message: Message, model?: string): Promise<Record<string, unknown>> {
    if (message.role === "tool") {
      if (!message.toolCallId) {
        throw new Error("Tool message requires toolCallId");
      }

      let content = "";
      if (isString(message.content)) {
        content = message.content;
      } else if (message.content != null) {
        content = JSON.stringify(message.content, defaultSerializer);
      }

      return {
        role: "tool",
        content,
        tool_call_id: message.toolCallId
      };
    }

    if (message.role === "system") {
      return {
        role: "system",
        content: isString(message.content) ? message.content : ""
      };
    }

    if (message.role === "assistant") {
      const toolCalls = (message.toolCalls ?? []).map((tc) => ({
        type: "function",
        id: tc.id,
        function: {
          name: tc.name,
          arguments: JSON.stringify(tc.args, defaultSerializer)
        }
      }));

      if (isString(message.content) || message.content == null) {
        type AssistantFields = {
          role: "assistant";
          content: string | null | undefined;
          tool_calls?: typeof toolCalls;
        };
        const assistant: AssistantFields = {
          role: "assistant",
          content: message.content
        };
        if (toolCalls.length > 0) {
          assistant.tool_calls = toolCalls;
        }
        return assistant;
      }

      const parts = await Promise.all(
        message.content.map((part) =>
          this.messageContentToOpenAIContentPart(part, model)
        )
      );

      type AssistantFields2 = {
        role: "assistant";
        content: typeof parts;
        tool_calls?: typeof toolCalls;
      };
      const assistant: AssistantFields2 = {
        role: "assistant",
        content: parts
      };
      if (toolCalls.length > 0) {
        assistant.tool_calls = toolCalls;
      }
      return assistant;
    }

    if (message.role !== "user") {
      throw new Error(`Unsupported role: ${message.role}`);
    }

    if (isString(message.content)) {
      return {
        role: "user",
        content: message.content
      };
    }

    const parts = await Promise.all(
      (message.content ?? []).map((part) =>
        this.messageContentToOpenAIContentPart(part, model)
      )
    );

    return {
      role: "user",
      content: parts
    };
  }

  formatTools(tools: ProviderTool[]): Array<Record<string, unknown>> {
    return tools.map((tool) => {
      if (
        tool.type === "code_interpreter" ||
        tool.name === "code_interpreter"
      ) {
        return { type: "code_interpreter" };
      }

      return {
        type: "function",
        function: {
          name: tool.name,
          description: tool.description ?? "",
          parameters: tool.inputSchema ?? { type: "object", properties: {} }
        }
      };
    });
  }

  protected convertSystemToUserForOModels(
    messages: Message[],
    model: string
  ): Message[] {
    // Match ONLY genuine OpenAI reasoning models (o1/o3/o4), not any id that
    // merely starts with "o". Compat providers use namespaced ids like
    // "openai/gpt-4o" or "openai/gpt-oss-120b" that begin with "o" but fully
    // support the system role — mangling their system prompt corrupts every
    // request. Strip a leading "vendor/" namespace before matching.
    const bareModel = model.includes("/")
      ? model.slice(model.lastIndexOf("/") + 1)
      : model;
    if (!/^o[134](-|$)/.test(bareModel)) {
      return messages;
    }

    return messages.map((msg) =>
      msg.role === "system"
        ? {
            ...msg,
            role: "user",
            content: `Instructions: ${isString(msg.content) ? msg.content : ""}`
          }
        : msg
    );
  }

  async *generateMessages(
    args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    if (this.usesResponsesApi(args.model)) {
      yield* this.generateMessagesResponses(args);
      return;
    }
    const {
      model,
      tools = [],
      maxTokens = 16384,
      temperature,
      topP,
      presencePenalty,
      frequencyPenalty,
      audio,
      toolChoice
    } = args;

    const messages = this.convertSystemToUserForOModels(args.messages, model);
    const openaiMessages = await Promise.all(
      messages.map((m) => this.convertMessage(m))
    );

    const request: Record<string, unknown> = {
      model,
      messages: openaiMessages,
      max_completion_tokens: maxTokens,
      stream: true,
      stream_options: { include_usage: true }
    };
    const promptCacheKey = this.promptCacheKey(args);
    if (promptCacheKey) request.prompt_cache_key = promptCacheKey;

    const hasTools = tools.length > 0 && (await this.hasToolSupport(model));

    if (temperature != null) request.temperature = temperature;
    if (topP != null) request.top_p = topP;
    if (presencePenalty != null) request.presence_penalty = presencePenalty;
    if (frequencyPenalty != null) request.frequency_penalty = frequencyPenalty;

    if (audio) {
      request.audio = audio;
      request.modalities = ["text", "audio"];
    }

    if (hasTools) {
      request.tools = this.formatTools(tools);
      if (toolChoice) {
        request.tool_choice =
          toolChoice === "any"
            ? "required"
            : { type: "function", function: { name: toolChoice } };
      }
    }

    log.debug("OpenAI request", { model });

    this.recordRequestPayload(request);
    // SAFETY: the request is assembled field by field as a dictionary, which
    // the SDK's closed param interface does not overlap; `stream: true` on it
    // selects the streaming overload.
    const stream = (await this.getClient().chat.completions.create(
      request as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
      { signal: args.signal }
    )) as AsyncIterable<any> & { close?: () => Promise<void> };

    const deltaToolCalls = new Map<number, MutableToolCall>();

    try {
      for await (const chunk of stream) {
        if (chunk?.usage) {
          this.trackUsage(model, {
            inputTokens: chunk.usage.prompt_tokens ?? 0,
            outputTokens: chunk.usage.completion_tokens ?? 0,
            cachedTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0
          });
        }

        const choice = chunk?.choices?.[0];
        if (!choice) continue;

        const delta = choice.delta;

        if (delta?.audio?.data) {
          const audioChunk: Chunk = {
            type: "chunk",
            content_type: "audio",
            content: String(delta.audio.data)
          };
          yield audioChunk;
        }

        if (Array.isArray(delta?.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const index = Number(tc.index ?? 0);
            const current = deltaToolCalls.get(index) ?? {
              id: String(tc.id ?? ""),
              name: String(tc.function?.name ?? ""),
              arguments: ""
            };

            if (tc.id) current.id = String(tc.id);
            if (tc.function?.name) current.name = String(tc.function.name);
            if (tc.function?.arguments)
              current.arguments += String(tc.function.arguments);

            deltaToolCalls.set(index, current);
          }
        }

        if (delta?.content !== undefined || choice.finish_reason === "stop") {
          const item: Chunk = {
            type: "chunk",
            content: String(delta?.content ?? ""),
            done: choice.finish_reason === "stop"
          };
          yield item;
        }

        if (choice.finish_reason && deltaToolCalls.size > 0) {
          for (const call of deltaToolCalls.values()) {
            const toolCall: ToolCall = this.buildToolCall(
              call.id,
              call.name,
              call.arguments
            );
            yield toolCall;
          }
          deltaToolCalls.clear();
        }

        // Always emit a terminal `done: true` chunk when the completion
        // finishes, regardless of reason. "stop" already emits one above; for
        // every other terminal reason (tool_calls, length, content_filter)
        // emit one here so consumers get a consistent end-of-stream marker
        // (matching the Anthropic and Gemini providers).
        if (choice.finish_reason && choice.finish_reason !== "stop") {
          const doneChunk: Chunk = { type: "chunk", content: "", done: true };
          yield doneChunk;
        }
      }
    } finally {
      if (isCallable(stream.close)) {
        await stream.close();
      }
    }
  }

  async generateMessage(
    args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    if (this.usesResponsesApi(args.model)) {
      return this.generateMessageResponses(args);
    }
    const {
      model,
      tools = [],
      toolChoice,
      maxTokens = 16384,
      temperature,
      topP,
      presencePenalty,
      frequencyPenalty
    } = args;

    const messages = this.convertSystemToUserForOModels(args.messages, model);
    const openaiMessages = await Promise.all(
      messages.map((m) => this.convertMessage(m))
    );

    const request: Record<string, unknown> = {
      model,
      messages: openaiMessages,
      stream: false,
      max_completion_tokens: maxTokens
    };
    const promptCacheKey = this.promptCacheKey(args);
    if (promptCacheKey) request.prompt_cache_key = promptCacheKey;

    const hasTools = tools.length > 0 && (await this.hasToolSupport(model));

    if (temperature != null) request.temperature = temperature;
    if (topP != null) request.top_p = topP;
    if (presencePenalty != null) request.presence_penalty = presencePenalty;
    if (frequencyPenalty != null) request.frequency_penalty = frequencyPenalty;

    if (hasTools) {
      request.tools = this.formatTools(tools);
      if (toolChoice) {
        request.tool_choice =
          toolChoice === "any"
            ? "required"
            : { type: "function", function: { name: toolChoice } };
      }
    }

    log.debug("OpenAI request", { model });

    this.recordRequestPayload(request);
    // SAFETY: as above — a dictionary request against the SDK's closed
    // non-streaming param interface.
    const completion = await this.getClient().chat.completions.create(
      request as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
      { signal: args.signal }
    );

    const choice = completion.choices?.[0];
    if (!choice) {
      throw new Error("OpenAI returned no choices");
    }

    const usage = completion.usage;
    if (usage) {
      this.trackUsage(model, {
        inputTokens: usage.prompt_tokens ?? 0,
        outputTokens: usage.completion_tokens ?? 0,
        cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? 0
      });
    }

    const responseMessage = choice.message;

    const toolCalls = Array.isArray(responseMessage.tool_calls)
      ? responseMessage.tool_calls
          .filter(
            (
              tc
            ): tc is OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall =>
              tc.type === "function"
          )
          .map((tc) =>
            this.buildToolCall(tc.id, tc.function.name, tc.function.arguments)
          )
      : undefined;

    return {
      role: "assistant",
      content: responseMessage.content ?? null,
      toolCalls
    };
  }

  // ---------------------------------------------------------------------------
  // Responses API path (used for OpenAI models matched by isOpenAIResponsesModel)
  // ---------------------------------------------------------------------------

  /**
   * Media parts beyond text and images that this endpoint's Responses input
   * accepts. OpenAI's accepts neither video nor audio.
   */
  protected responsesInputOptions(): ResponsesInputOptions {
    return {};
  }

  /**
   * Whether this endpoint's Responses API hosts `tool_search`: a function
   * marked `deferLoading` is sent with `defer_loading: true`, so its schema
   * stays out of the prompt until the server's search loads it. Off for
   * OpenAI, which sends every schema up front.
   */
  protected get supportsNativeToolSearch(): boolean {
    return false;
  }

  /** Responses uses native equivalents by default, caller dispatch when restricted. */
  private formatResponsesTools(
    tools: ProviderTool[],
    providedToolsOnly = false
  ): Array<Record<string, unknown>> {
    const formatted: Array<Record<string, unknown>> = [];
    const deferLoading = !providedToolsOnly && this.supportsNativeToolSearch;
    let deferred = false;
    for (const tool of tools) {
      if (
        !providedToolsOnly &&
        this.supportsNativeWebSearch &&
        tool.name === WEB_SEARCH_TOOL_NAME
      ) {
        formatted.push(RESPONSE_WEB_SEARCH_TOOL);
        continue;
      }
      if (
        !providedToolsOnly &&
        this.supportsNativeImageGeneration &&
        tool.name === IMAGE_GENERATION_TOOL_NAME
      ) {
        formatted.push(RESPONSE_IMAGE_GENERATION_TOOL);
        continue;
      }
      const [functionTool] = responseTools([tool]);
      if (!functionTool) continue;
      if (deferLoading && tool.deferLoading) {
        functionTool.defer_loading = true;
        deferred = true;
      }
      formatted.push(functionTool);
    }
    // The server rejects a deferred function without a `tool_search` tool to
    // load it, and a `tool_search` tool with nothing deferred.
    if (deferred) formatted.push(RESPONSE_TOOL_SEARCH_TOOL);
    return formatted;
  }

  private async generateMessageResponses(
    args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    const request = await this.buildResponsesRequest(args, {
      input: await messagesToResponsesInput(
        args.messages,
        (uri) => this.resolveUri(uri),
        this.responsesInputOptions()
      ),
      stream: false,
      store: false
    });
    const client = this.getClient();

    this.recordRequestPayload(request);
    // SAFETY: the SDK's `create` is overloaded over a closed param interface,
    // while this request is assembled field by field; `stream: false` is set
    // on it, so the SDK resolves a response object, not an async iterable.
    const response = (await (
      client.responses.create as unknown as ResponsesCreate
    ).call(client.responses, request, {
      signal: args.signal
    })) as Record<string, unknown>;

    this.trackUsage(args.model, responseUsage(response));
    const outputText = isString(response.output_text)
      ? response.output_text
      : extractResponsesText(response.output);
    const toolCalls = extractResponsesToolCalls(
      response.output,
      this.buildToolCall.bind(this)
    );
    const images = extractResponsesImages(response.output);
    const content: string | MessageContent[] | null =
      images.length > 0
        ? assistantContentWithImages(outputText, images)
        : outputText || null;

    return {
      role: "assistant",
      content,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined
    };
  }

  private async *generateMessagesResponses(
    args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    const input = await messagesToResponsesInput(
      args.messages,
      (uri) => this.resolveUri(uri),
      this.responsesInputOptions()
    );
    const request = await this.buildResponsesRequest(args, {
      input,
      stream: true,
      store: false
    });
    // Absorb native image results here too — this non-loop path must uphold
    // the same invariant as collectModelTurn: the base64 blob never leaks
    // outward as a chunk. The image rides a trailing assistant message event.
    const images: MessageImageContent[] = [];
    let assistantText = "";
    for await (const item of this.streamResponsesRequest(args, request)) {
      const image = imageContentFromChunk(item);
      if (image) {
        images.push(image);
        continue;
      }
      if (
        isRecord(item) &&
        item.type === "chunk" &&
        isString(item.content) &&
        !item.thinking
      ) {
        assistantText += item.content;
      }
      yield item;
    }
    if (images.length > 0) {
      yield {
        type: "message",
        message: {
          role: "assistant",
          content: assistantContentWithImages(assistantText, images)
        }
      };
    }
  }

  override async *generateLoop(
    args: Parameters<BaseProvider["generateMessages"]>[0] & {
      executeTool?: (toolCall: ToolCall) => Promise<string | MessageContent[]>;
      maxIterations?: number;
      sequentialTools?: boolean;
      providedToolsOnly?: boolean;
      turnBudget?: TurnBudget | RunBudget;
      resolveMedia?: (messages: Message[]) => Promise<Message[]>;
    }
  ): AsyncGenerator<ProviderStreamItem> {
    if (!this.usesResponsesApi(args.model)) { return yield* super.generateLoop(args); }
    return yield* tracedProviderLoop(this.provider, args.model, () => this.generateResponsesLoop(args));
  }

  private async *generateResponsesLoop(args: Parameters<OpenAIProvider["generateLoop"]>[0]): AsyncGenerator<ProviderStreamItem> {
    const maxIterations = args.maxIterations ?? 25;
    const {
      executeTool,
      maxIterations: _omitMaxIterations,
      sequentialTools,
      providedToolsOnly,
      turnBudget: budgetArg,
      resolveMedia,
      ...turnArgs
    } = args;
    const { runBudget, turnBudget } = resolveTurnBudget(budgetArg);
    const systemHash = hashSystemPrompt(responsesSystemPrompt(args.messages));
    const prior = args.providerSession ?? null;
    const canResume =
      prior != null &&
      prior.providerId === this.provider &&
      prior.model === args.model &&
      (prior.systemHash == null || prior.systemHash === systemHash) &&
      args.messages.length > prior.checkpoint;

    if (canResume && prior) {
      const firstMessages = args.messages.slice(prior.checkpoint);
      const firstTurnState = this.createResponsesTurnState(prior.token);
      try {
        yield* this.runResponsesLoop({
          args: turnArgs,
          resolveMedia,
          executeTool,
          providedToolsOnly,
          sequentialTools: sequentialTools === true,
          maxIterations,
          firstMessages,
          firstPreviousResponseId: prior.token,
          systemHash,
          firstTurnState,
          turnBudget,
          runBudget
        });
        return;
      } catch (err) {
        if (firstTurnState.emittedContent) {
          throw err;
        }
        log.warn("OpenAI Responses resume failed; starting fresh", {
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }

    const freshMessages = args.loadFullHistory
      ? await args.loadFullHistory()
      : args.messages;
    yield* this.runResponsesLoop({
      args: turnArgs,
      resolveMedia,
      executeTool,
      providedToolsOnly,
      sequentialTools: sequentialTools === true,
      maxIterations,
      firstMessages: freshMessages,
      firstPreviousResponseId: null,
      systemHash,
      firstTurnState: this.createResponsesTurnState(null),
      turnBudget,
      runBudget
    });
  }

  private async buildResponsesRequest(
    args: Pick<
      Parameters<BaseProvider["generateMessages"]>[0],
      | "model"
      | "tools"
      | "toolChoice"
      | "maxTokens"
      | "temperature"
      | "topP"
      | "effort"
      | "threadId"
      | "messages"
    >,
    config: {
      input: Array<Record<string, unknown>>;
      stream: boolean;
      store: boolean;
      previousResponseId?: string | null;
      providedToolsOnly?: boolean;
    }
  ): Promise<Record<string, unknown>> {
    const request: Record<string, unknown> = {
      model: args.model,
      input: config.input,
      stream: config.stream,
      store: config.store
    };

    if (config.previousResponseId) {
      request.previous_response_id = config.previousResponseId;
    }
    const promptCacheKey = this.promptCacheKey(args);
    if (promptCacheKey) request.prompt_cache_key = promptCacheKey;
    if (args.maxTokens != null) request.max_output_tokens = args.maxTokens;
    if (args.temperature != null) request.temperature = args.temperature;
    if (args.topP != null) request.top_p = args.topP;
    // `reasoning.effort` tops out at "high" on gpt-5, and the `-chat` models
    // take no reasoning at all.
    if (args.effort && supportsReasoningEffort(PROVIDER_IDS.OPENAI, args.model)) {
      request.reasoning = {
        effort:
          args.effort === "xhigh" || args.effort === "max"
            ? "high"
            : args.effort
      };
    }

    const tools = this.formatResponsesTools(
      args.tools ?? [],
      config.providedToolsOnly
    );
    if (tools.length > 0) {
      request.tools = tools;
      const hostedToolChoice =
        !config.providedToolsOnly && args.toolChoice
          ? RESPONSE_HOSTED_TOOL_CHOICES[args.toolChoice]
          : undefined;
      request.tool_choice = hostedToolChoice
        ? { type: hostedToolChoice }
        : (responseToolChoice(args.toolChoice) ?? "auto");
    }

    return request;
  }

  private async *streamResponsesRequest(
    args: Parameters<BaseProvider["generateMessages"]>[0],
    request: Record<string, unknown>,
    onResponseId?: (responseId: string) => void
  ): AsyncGenerator<ProviderStreamItem> {
    const client = this.getClient();
    this.recordRequestPayload(request);
    // SAFETY: as in `generateMessageResponses` — an overloaded SDK method over
    // a closed param interface, given a request assembled field by field. The
    // caller set `stream: true`, so the SDK resolves an async iterable.
    const stream = (await (
      client.responses.create as unknown as ResponsesCreate
    ).call(client.responses, request, {
      signal: args.signal
    })) as AsyncIterable<Record<string, unknown>>;
    yield* streamResponsesEvents(stream, {
      model: args.model,
      buildToolCall: this.buildToolCall.bind(this),
      onUsage: (model, usage) => {
        const cost = this.trackUsage(model, usage);
        const span = trace.getActiveSpan();
        span?.setAttributes({
          "gen_ai.usage.input_tokens": usage.inputTokens ?? 0,
          "gen_ai.usage.output_tokens": usage.outputTokens ?? 0,
          "gen_ai.usage.total_tokens": (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
        });
        if (usage.cachedTokens !== undefined) { span?.setAttribute("gen_ai.usage.cached_input_tokens", usage.cachedTokens); }
        if (this.unpricedReason === null) { span?.setAttribute("gen_ai.usage.cost_usd", cost); }
        return cost;
      },
      onResponseId
    });
  }

  private createResponsesTurnState(responseId: string | null): StreamTurnState {
    return {
      assistantText: "",
      images: [],
      pending: [],
      responseId,
      emittedContent: false
    };
  }

  private async *runResponsesLoop(config: {
    args: Parameters<BaseProvider["generateMessages"]>[0];
    resolveMedia?: (messages: Message[]) => Promise<Message[]>;
    executeTool?: (toolCall: ToolCall) => Promise<string | MessageContent[]>;
    sequentialTools: boolean;
    providedToolsOnly?: boolean;
    maxIterations: number;
    firstMessages: Message[];
    firstPreviousResponseId: string | null;
    systemHash: string;
    firstTurnState: StreamTurnState;
    turnBudget?: TurnBudget;
    /** Run-level bounds, when the caller passed a {@link RunBudget}. */
    runBudget?: RunBudget | null;
  }): AsyncGenerator<ProviderStreamItem> {
    const toolMap = new Map<string, ProviderTool>(
      (config.args.tools ?? []).map((tool) => [tool.name, tool])
    );
    let previousResponseId = config.firstPreviousResponseId;
    const toInput = async (
      messages: Message[]
    ): Promise<Array<Record<string, unknown>>> =>
      messagesToResponsesInput(
        config.resolveMedia ? await config.resolveMedia(messages) : messages,
        (uri) => this.resolveUri(uri),
        this.responsesInputOptions()
      );
    let input = await toInput(config.firstMessages);
    let state = config.firstTurnState;

    // Responses carries prior turns server-side behind `previousResponseId`,
    // so `input` holds only the delta. Reserving against the delta would price
    // a turn as if the conversation restarted; the transcript is tracked here
    // so the reservation grows with the turn it is admitting.
    const transcript: Message[] = [...config.firstMessages];

    const runBudget = config.runBudget ?? null;
    for (let iteration = 0; iteration < config.maxIterations; iteration++) {
      if (config.args.signal?.aborted) {
        yield PROVIDER_STOP_ABORTED;
        return;
      }
      if (runBudget?.deadline.expired()) {
        yield budgetStopItem(runBudget);
        return;
      }
      let reservation: TurnReservationHandle | null = null;
      if (config.turnBudget) {
        reservation = this._admitTurn(
          config.turnBudget,
          config.args.model,
          transcript
        );
        if (reservation === null) {
          yield budgetStopItem(runBudget);
          return;
        }
      }
      beginProviderRound(this.provider, config.args.model);
      const costBeforeTurn = config.turnBudget ? this.getTotalCost() : 0;

      // The reservation covers exactly one turn, so it has to be reconciled
      // even when that turn throws. Left outstanding, a single provider error
      // would shrink the run's headroom for good — the budget is run-level and
      // outlives the decision that hit the error.
      try {
        const request = await this.buildResponsesRequest(config.args, {
          input,
          stream: true,
          store: true,
          previousResponseId,
          providedToolsOnly: config.providedToolsOnly
        });
        const llm = context.with(providerRoundContext(), () => tracedProviderLlm(this.provider, config.args.model, transcript, () => this.collectResponsesTurn(config.args, request, config.systemHash, state)));
        yield* llm;
      } finally {
        if (config.turnBudget && reservation) {
          config.turnBudget.commit(
            reservation,
            this.getTotalCost() - costBeforeTurn
          );
        }
      }

      previousResponseId = state.responseId;
      // Native image_generation results ride the assistant message as image
      // content and don't affect pending-tool semantics.
      const assistantContent: string | MessageContent[] | null =
        state.images.length > 0
          ? assistantContentWithImages(state.assistantText, state.images)
          : state.assistantText || null;
      const assistantMsg: Message = {
        role: "assistant",
        content: assistantContent,
        toolCalls: state.pending.length > 0 ? state.pending : null
      };
      yield { type: "message", message: assistantMsg };
      transcript.push(assistantMsg);

      if (state.pending.length === 0) {
        return;
      }

      if (!previousResponseId) {
        throw new Error(
          "OpenAI Responses returned tool calls without a response id"
        );
      }

      const toolMessages: Message[] = [];
      const runTool = async (
        tc: ToolCall
      ): Promise<string | MessageContent[]> => {
        // Per-tool error isolation: a thrown tool must still yield a
        // tool_result so a parallel Promise.all rejection can't discard sibling
        // results and leave a dangling tool_use (rejected by the API next turn).
        try {
          const tool = toolMap.get(tc.name);
          if (tool?.execute) { const execute = tool.execute; return await tracedToolCall(tc, () => execute(tc.args ?? {}, tc.id)); }
          if (config.executeTool) { const execute = config.executeTool; return await tracedToolCall(tc, () => execute(tc)); }
          return `Tool "${tc.name}" is not available`;
        } catch (err) {
          return `Error executing tool "${tc.name}": ${
            err instanceof Error ? err.message : String(err)
          }`;
        }
      };
      const emitToolResult = function* (
        tc: ToolCall,
        content: string | MessageContent[]
      ): Generator<ProviderStreamItem> {
        const { toolContent, imageMessage } = splitToolResultImages(content);
        const toolMsg: Message = {
          role: "tool",
          toolCallId: tc.id,
          content: toolContent
        };
        toolMessages.push(toolMsg);
        transcript.push(toolMsg);
        yield { type: "message", message: toolMsg };
        if (imageMessage) {
          toolMessages.push(imageMessage);
          // It rides the next turn's input, so it is part of what that turn
          // is billed for — and therefore part of what its reservation covers.
          transcript.push(imageMessage);
        }
      };

      let terminated = false;
      if (config.sequentialTools) {
        for (const tc of state.pending) {
          // Honor a mid-turn abort (mirrors base-provider generateLoop): a tool
          // like finish_step aborts the signal to stop the model running any
          // further tools THIS turn. Without this check the Responses loop would
          // keep executing pending tools after completion — duplicate
          // step_result/StepCompleted events, overwritten memory, and stray
          // side-effecting tools after the step is already done.
          if (config.args.signal?.aborted) break;
          const content = await runTool(tc);
          yield* emitToolResult(tc, content);
          const tool = toolMap.get(tc.name);
          if (tool?.terminal) {
            terminated = true;
            break;
          }
        }
      } else {
        const results = await Promise.all(
          state.pending.map(async (tc) => ({
            tc,
            content: await runTool(tc)
          }))
        );
        for (const { tc, content } of results) {
          yield* emitToolResult(tc, content);
          const tool = toolMap.get(tc.name);
          if (tool?.terminal) terminated = true;
        }
      }

      input = await toInput(toolMessages);
      if (terminated) return;
      state = this.createResponsesTurnState(previousResponseId);
    }

    yield { type: "chunk", content: "", done: true };
    yield {
      type: "stop",
      reason: "iterations",
      detail: `stopped after ${config.maxIterations} tool-calling round(s)`
    };
  }

  private async *collectResponsesTurn(
    args: Parameters<BaseProvider["generateMessages"]>[0],
    request: Record<string, unknown>,
    systemHash: string,
    state: StreamTurnState
  ): AsyncGenerator<ProviderStreamItem> {
    const sessionUpdates: ProviderStreamItem[] = [];
    const enqueueSession = (responseId: string): void => {
      if (state.responseId === responseId) return;
      state.responseId = responseId;
      const session: ProviderSession = {
        providerId: this.provider,
        model: args.model,
        token: responseId,
        checkpoint: args.messages.length,
        systemHash
      };
      sessionUpdates.push({ type: "session", session });
    };
    const flushSessions = function* (): Generator<ProviderStreamItem> {
      while (sessionUpdates.length > 0) {
        const update = sessionUpdates.shift();
        if (update) yield update;
      }
    };

    for await (const item of this.streamResponsesRequest(
      args,
      request,
      enqueueSession
    )) {
      yield* flushSessions();
      if (isProviderSessionUpdate(item) || isProviderMessageEvent(item)) {
        yield item;
        continue;
      }
      if ("id" in item && "name" in item && "args" in item) {
        state.pending.push(item);
        state.emittedContent = true;
        yield item;
        continue;
      }
      if (isRecord(item) && item.type === "chunk") {
        const image = imageContentFromChunk(item);
        if (image) {
          state.images.push(image);
          state.emittedContent = true;
          continue;
        }
        if (isString(item.content) && !item.thinking) {
          state.assistantText += item.content;
          if (item.content) state.emittedContent = true;
        }
        yield item;
      }
    }
    yield* flushSessions();
  }

  async textToImage(params: TextToImageParams): Promise<Uint8Array> {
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

    const size = this.resolveImageSize(
      params.width ?? undefined,
      params.height ?? undefined,
      params.model.id
    );
    if (size) request.size = size;
    if (params.quality) request.quality = params.quality;

    // SAFETY: a dictionary request against the SDK's closed image params.
    const response = (await this.getClient().images.generate(
      request as unknown as OpenAI.Images.ImageGenerateParams,
      { signal: params.signal }
    )) as OpenAI.Images.ImagesResponse;

    this.trackUsage(
      params.model.id,
      openAIImageUsage(response, params.quality)
    );

    const item = response.data?.[0];
    if (!item) {
      throw new Error("OpenAI image generation returned no image data.");
    }

    if (item.b64_json) {
      return Uint8Array.from(Buffer.from(item.b64_json, "base64"));
    }

    if (item.url) {
      const fetchResponse = await this._fetch(item.url);
      if (!fetchResponse.ok) {
        throw new Error(`Image fetch failed: ${fetchResponse.status}`);
      }
      return new Uint8Array(await fetchResponse.arrayBuffer());
    }

    throw new Error("OpenAI image generation returned no image data.");
  }

  /**
   * Convert a white-region mask (R=G=B=255, alpha = selection) into the mask
   * OpenAI's edit endpoint expects, where fully transparent pixels mark the
   * region to regenerate. Inverts the alpha channel and keeps RGBA shape.
   */
  private async toOpenAiEditMask(mask: Uint8Array): Promise<Uint8Array> {
    const sharp = await loadSharp();
    const { data, info } = await sharp(Buffer.from(mask))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let i = 3; i < data.length; i += 4) {
      data[i] = 255 - data[i];
    }
    const png = await sharp(data, {
      raw: { width: info.width, height: info.height, channels: 4 }
    })
      .png()
      .toBuffer();
    return new Uint8Array(png);
  }

  async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    return this.runImageEdit(images, params);
  }

  override async inpaint(
    images: Uint8Array[],
    params: InpaintingParams
  ): Promise<Uint8Array> {
    return this.runImageEdit(images, params, params.mask);
  }

  /**
   * Shared OpenAI image-edit call for both image-to-image and inpaint. When
   * `mask` is supplied the masked region is regenerated.
   */
  private async runImageEdit(
    images: Uint8Array[],
    params: ImageToImageParams,
    mask?: Uint8Array
  ): Promise<Uint8Array> {
    const sources = images.filter((b) => b && b.length > 0);
    if (sources.length === 0) {
      throw new Error("image must not be empty.");
    }
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }

    const prompt = params.negativePrompt
      ? `${params.prompt.trim()}\n\nDo not include: ${params.negativePrompt.trim()}`
      : params.prompt;

    // gpt-image-* accepts multiple reference images as an array; fall back to a
    // single file for one input so older edit models keep working.
    const imageFiles = await Promise.all(
      sources.map((b, i) =>
        toFile(Buffer.from(b), `image_${i}.png`, { type: "image/png" })
      )
    );

    const request: Record<string, unknown> = {
      model: params.model.id,
      image: imageFiles.length === 1 ? imageFiles[0] : imageFiles,
      prompt
    };

    // Inpainting: the edit endpoint marks the region to regenerate with the
    // mask's *transparent* pixels. Our masks use the opposite convention
    // (opaque/white alpha = edit region, matching FAL), so invert the alpha
    // channel before sending.
    if (mask && mask.length > 0) {
      const openAiMask = await this.toOpenAiEditMask(mask);
      request.mask = await toFile(Buffer.from(openAiMask), "mask.png", {
        type: "image/png"
      });
    }

    const size = this.resolveImageSize(
      params.targetWidth ?? undefined,
      params.targetHeight ?? undefined,
      params.model.id
    );
    if (size) request.size = size;
    if (params.quality) request.quality = params.quality;

    // SAFETY: a dictionary request against the SDK's closed edit params.
    const response = (await this.getClient().images.edit(
      request as unknown as OpenAI.Images.ImageEditParams,
      { signal: params.signal }
    )) as OpenAI.Images.ImagesResponse;

    this.trackUsage(
      params.model.id,
      openAIImageUsage(response, params.quality)
    );

    const item = response.data?.[0];
    if (!item) {
      throw new Error("OpenAI image editing returned no image data.");
    }

    if (item.b64_json) {
      return Uint8Array.from(Buffer.from(item.b64_json, "base64"));
    }

    if (item.url) {
      const fetchResponse = await this._fetch(item.url);
      if (!fetchResponse.ok) {
        throw new Error(`Image fetch failed: ${fetchResponse.status}`);
      }
      return new Uint8Array(await fetchResponse.arrayBuffer());
    }

    throw new Error("OpenAI image editing returned no image data.");
  }

  /** Resolve model capabilities separately from the ID sent to the API. */
  protected mediaModelIdentity(model: string): string {
    return model;
  }

  async *textToSpeech(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    language?: string;
    instructions?: string;
    audioFormat?: string;
  }): AsyncGenerator<StreamingAudioChunk> {
    if (!args.text) {
      throw new Error("text must not be empty");
    }

    const voice = args.voice ?? "alloy";
    const speed = Math.max(0.25, Math.min(4.0, args.speed ?? 1.0));

    const speechApi = this.getClient().audio.speech as any;

    if (speechApi.with_streaming_response?.create) {
      const request: Record<string, unknown> = {
        model: args.model,
        input: args.text,
        voice,
        speed,
        response_format: "pcm"
      };
      if (this.mediaModelIdentity(args.model) === "gpt-4o-mini-tts" && (args.language || args.instructions)) {
        request.instructions = [
          args.language ? `Speak in ${args.language}.` : undefined,
          args.instructions
        ]
          .filter((value): value is string => value !== undefined)
          .join(" ");
      }
      const response = await speechApi.with_streaming_response.create(request);

      // TTS is billed per input character, not per token.
      this.trackUsage(args.model, { inputCharacters: args.text.length });

      let carry: number | undefined;
      for await (const chunk of response.iterBytes(4096)) {
        const incoming = asUint8Array(chunk);
        const bytes = new Uint8Array(incoming.length + (carry == null ? 0 : 1));
        if (carry != null) bytes[0] = carry;
        bytes.set(incoming, carry == null ? 0 : 1);
        const completeLength = bytes.length - (bytes.length % 2);
        carry =
          completeLength < bytes.length ? bytes[bytes.length - 1] : undefined;
        if (completeLength > 0) {
          yield { samples: toInt16Samples(bytes.subarray(0, completeLength)) };
        }
      }
      return;
    }

    const request: Record<string, unknown> = {
      model: args.model,
      input: args.text,
      voice,
      speed,
      response_format: "pcm"
    };
    if (this.mediaModelIdentity(args.model) === "gpt-4o-mini-tts" && (args.language || args.instructions)) {
      request.instructions = [
        args.language ? `Speak in ${args.language}.` : undefined,
        args.instructions
      ]
        .filter((value): value is string => value !== undefined)
        .join(" ");
    }
    const response = await speechApi.create(request);

    this.trackUsage(args.model, { inputCharacters: args.text.length });

    const bytes = asUint8Array(
      isCallable(response.arrayBuffer) ? await response.arrayBuffer() : response
    );
    yield { samples: toInt16Samples(bytes) };
  }

  /**
   * OpenAI supports several fully-encoded TTS formats directly (mp3, opus,
   * aac, flac, wav). Use this path when the caller has requested one of them
   * so we can skip the PCM → WAV wrapping step and honor the user's choice.
   * For `"pcm"` (and anything unrecognised) we return `null` and let the
   * streaming PCM path handle it.
   */
  override async textToSpeechEncoded(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    language?: string;
    instructions?: string;
    audioFormat?: string;
  }): Promise<EncodedAudioResult | null> {
    if (!args.text) {
      throw new Error("text must not be empty");
    }

    const fmt = (args.audioFormat ?? "").toLowerCase();
    const formatToMime: Record<string, string> = {
      mp3: "audio/mpeg",
      opus: "audio/ogg",
      aac: "audio/aac",
      flac: "audio/flac",
      wav: "audio/wav"
    };
    if (!(fmt in formatToMime)) {
      return null;
    }

    const voice = args.voice ?? "alloy";
    const speed = Math.max(0.25, Math.min(4.0, args.speed ?? 1.0));

    const speechApi = this.getClient().audio.speech as any;
    const request: Record<string, unknown> = {
      model: args.model,
      input: args.text,
      voice,
      speed,
      response_format: fmt
    };
    if (this.mediaModelIdentity(args.model) === "gpt-4o-mini-tts" && (args.language || args.instructions)) {
      request.instructions = [
        args.language ? `Speak in ${args.language}.` : undefined,
        args.instructions
      ]
        .filter((value): value is string => value !== undefined)
        .join(" ");
    }
    const response = await speechApi.create(request);

    this.trackUsage(args.model, { inputCharacters: args.text.length });

    const bytes = asUint8Array(
      isCallable(response.arrayBuffer) ? await response.arrayBuffer() : response
    );
    return { data: bytes, mimeType: formatToMime[fmt] };
  }

  async automaticSpeechRecognition(args: {
    audio: Uint8Array;
    model: string;
    language?: string;
    prompt?: string;
    temperature?: number;
    word_timestamps?: boolean;
  }): Promise<import("./types.js").ASRResult> {
    if (!args.audio || args.audio.length === 0) {
      throw new Error("audio must not be empty");
    }

    const temperature = Math.max(0, Math.min(1, args.temperature ?? 0));

    const audioPart = new Uint8Array(args.audio);
    // Label the upload with what the bytes actually are. Hardcoding audio/mpeg
    // made OpenAI reject anything that was not MP3 with "400 Audio file might
    // be corrupted or unsupported" — which is every clip coming through
    // `nodetool.video.ExtractAudio`, since that writes PCM WAV.
    const audioMime = sniffSpeechAudioMimeOrNull(audioPart) ?? "audio/mpeg";
    const audioName = `audio.${AUDIO_MIME_EXT[audioMime] ?? "mp3"}`;
    const fileLike =
      typeof File !== "undefined"
        ? new File([audioPart], audioName, { type: audioMime })
        : Object.assign(new Blob([audioPart], { type: audioMime }), {
            name: audioName
          });

    const isDiarizationModel = this.mediaModelIdentity(args.model).startsWith(
      "gpt-4o-transcribe-diarize"
    );
    if (args.word_timestamps && this.mediaModelIdentity(args.model) !== "whisper-1") {
      throw new Error("Word timestamps are only supported by whisper-1");
    }

    const requestParams: Record<string, unknown> = {
      file: fileLike,
      model: args.model,
      language: args.language,
      temperature
    };

    if (!isDiarizationModel && args.prompt) {
      requestParams.prompt = args.prompt;
    }

    if (isDiarizationModel) {
      requestParams.response_format = "diarized_json";
      requestParams.chunking_strategy = "auto";
    }

    if (args.word_timestamps) {
      requestParams.response_format = "verbose_json";
      requestParams.timestamp_granularities = ["word", "segment"];
    }

    const response = await (
      this.getClient().audio.transcriptions as any
    ).create(requestParams);

    // Whisper/transcribe is billed per second of audio. The duration is only
    // reported on the verbose/diarized formats (and as `usage.seconds` on the
    // newer transcribe models); skip accounting when it is absent rather than
    // guessing.
    const durationSeconds = isNumber(response.duration)
      ? response.duration
      : isNumber(response.usage?.seconds)
        ? response.usage.seconds
        : undefined;
    if (durationSeconds !== undefined) {
      this.trackUsage(args.model, { durationSeconds });
    }

    const text = String(response.text ?? "");

    if (!args.word_timestamps && !isDiarizationModel) {
      return { text };
    }

    const chunks: import("./types.js").AudioChunk[] = [];
    const rawWords = response.words as
      | Array<{ start: number; end: number; word: string }>
      | undefined;
    if (rawWords) {
      for (const w of rawWords) {
        chunks.push({
          timestamp: [w.start, w.end],
          text: w.word
        });
      }
    } else {
      const rawSegments = response.segments as
        | Array<{ start: number; end: number; text: string }>
        | undefined;
      if (rawSegments) {
        for (const s of rawSegments) {
          chunks.push({
            timestamp: [s.start, s.end],
            text: s.text
          });
        }
      }
    }

    return { text, chunks: chunks.length > 0 ? chunks : undefined };
  }

  async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }

    const { size, seconds: requestedSeconds } =
      await this.resolveVideoRequest(params);
    const seconds = requestedSeconds ?? 4;

    const request: Record<string, unknown> = {
      model: params.model.id,
      prompt: params.prompt,
      size: size ?? "1280x720",
      seconds: String(seconds)
    };

    // SAFETY: a dictionary request against the SDK's closed video params.
    const video = await this.getClient().videos.create(
      request as unknown as OpenAI.Videos.VideoCreateParams,
      { signal: params.signal }
    );
    if (!video?.id) {
      throw new Error(
        "OpenAI video create response did not contain a video id"
      );
    }

    const timeoutMs =
      params.timeoutSeconds != null &&
      Number.isFinite(params.timeoutSeconds) &&
      params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : 10 * 60 * 1000;
    const intervalMs = 2000;
    const start = Date.now();

    let latest = video;
    while (latest.status === "queued" || latest.status === "in_progress") {
      if (Date.now() - start > timeoutMs) {
        throw new Error("Video generation timed out");
      }

      const remainingMs = timeoutMs - (Date.now() - start);
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(intervalMs, remainingMs))
      );
      if (Date.now() - start >= timeoutMs) {
        throw new Error("Video generation timed out");
      }
      if (params.signal?.aborted) {
        throw new Error("Video generation cancelled");
      }
      latest = await this.getClient().videos.retrieve(video.id, {
        signal: params.signal
      });
    }

    if (latest.status !== "completed") {
      throw new Error(
        String(
          latest.error ??
            `Video generation ended with status '${latest.status}'`
        )
      );
    }

    const contentResponse = await this.getClient().videos.downloadContent(
      video.id,
      { variant: "video" }
    );
    return new Uint8Array(await contentResponse.arrayBuffer());
  }

  async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    if (!image || image.length === 0) {
      throw new Error("The input image cannot be empty.");
    }
    // This API has no end-frame input.
    if (params.endImage?.length) {
      throw endFrameUnsupportedError("OpenAI", params.model.id);
    }

    const [width, height] = OpenAIProvider.extractImageDimensions(image);
    const { size: requestedSize, seconds: requestedSeconds } =
      await this.resolveVideoRequest(params);
    const size =
      requestedSize ?? OpenAIProvider.snapToValidVideoDimensions(width, height);
    const seconds = requestedSeconds ?? 4;

    const [targetW, targetH] = size.split("x").map(Number);
    const resized =
      width === targetW && height === targetH
        ? image
        : new Uint8Array(
            await (await loadSharp())(image)
              .resize(targetW, targetH, { fit: "cover", position: "centre" })
              .png()
              .toBuffer()
          );

    const video = await this.getClient().videos.create(
      {
        model: params.model.id,
        prompt: params.prompt ?? "",
        input_reference: await toFile(Buffer.from(resized), "input_image.png", {
          type: "image/png"
        }),
        size: size as OpenAI.Videos.VideoSize,
        seconds: String(seconds) as OpenAI.Videos.VideoSeconds
      },
      { signal: params.signal }
    );

    if (!video?.id) {
      throw new Error(
        "OpenAI image-to-video create response did not contain a video id"
      );
    }

    const timeoutMs =
      params.timeoutSeconds != null &&
      Number.isFinite(params.timeoutSeconds) &&
      params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : 10 * 60 * 1000;
    const intervalMs = 2000;
    const start = Date.now();

    let latest = video;
    while (latest.status === "queued" || latest.status === "in_progress") {
      if (Date.now() - start > timeoutMs) {
        throw new Error("Image-to-video generation timed out");
      }

      const remainingMs = timeoutMs - (Date.now() - start);
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(intervalMs, remainingMs))
      );
      if (Date.now() - start >= timeoutMs) {
        throw new Error("Image-to-video generation timed out");
      }
      if (params.signal?.aborted) {
        throw new Error("Image-to-video generation cancelled");
      }
      latest = await this.getClient().videos.retrieve(video.id, {
        signal: params.signal
      });
    }

    if (latest.status !== "completed") {
      throw new Error(
        String(
          latest.error ??
            `Image-to-video generation ended with status '${latest.status}'`
        )
      );
    }

    const contentResponse = await this.getClient().videos.downloadContent(
      video.id,
      { variant: "video" }
    );
    return new Uint8Array(await contentResponse.arrayBuffer());
  }

  async generateEmbedding(args: {
    text: string | string[];
    model: string;
    dimensions?: number;
  }): Promise<number[][]> {
    const input = Array.isArray(args.text) ? args.text : [args.text];
    if (input.length === 0 || input.every((v) => !v)) {
      throw new Error("text must not be empty");
    }

    type RequestFields = {
      model: string;
      input: string[];
      dimensions?: number;
    };
    const request: RequestFields = { model: args.model, input };
    if (args.dimensions) {
      request.dimensions = args.dimensions;
    }
    const response = await this.getClient().embeddings.create(request);

    return response.data.map((row) => row.embedding);
  }

  override isContextExceededError(error: unknown): boolean {
    return openAIContextExceeded(error) !== null;
  }

  isContextLengthError(error: unknown): boolean {
    const msg = String(error).toLowerCase();
    return msg.includes("context length") || msg.includes("maximum context");
  }
}
