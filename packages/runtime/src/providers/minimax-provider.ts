/**
 * MiniMax provider — exposes MiniMax's full multimodal stack through the
 * standard BaseProvider interface.
 *
 * Chat inherits the OpenAI-compatible path (MiniMax-M2.x models), while image,
 * video, and speech generation go through MiniMax's own REST endpoints. Video
 * uses the async task + File API download pattern. `callEndpoint` exposes the
 * same endpoints with vendor-shaped bodies for `@nodetool-ai/minimax-nodes`.
 *
 * Docs: https://platform.minimax.io/docs/api-reference/api-overview
 */

import {
  OpenAICompatProvider,
  type OpenAICompatProviderOptions
} from "./openai-compat-provider.js";
import type { ChatCompletionsRequest } from "./openai-compat/index.js";
import type { OpenAIProvider } from "./openai-provider.js";
import { MINIMAX_H3_IMAGE_MODELS, minimaxImageData } from "./minimax-image.js";
import { createLogger, importNodeBuiltin } from "@nodetool-ai/config";
import { safeFetch } from "./safe-url.js";
import { fetchWithRetry, pollUntilTerminal } from "./http-transport.js";
import { sniffImageMime } from "./image-mime.js";
import type {
  EncodedAudioResult,
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  LanguageModel,
  ProviderEffort,
  MusicCoverParams,
  MusicModel,
  StreamingAudioChunk,
  TextToImageParams,
  TextToMusicParams,
  TextToVideoParams,
  TTSModel,
  VideoModel,
  ReferenceToVideoInputs,
  ReferenceToVideoParams
} from "./types.js";
import type {
  EndpointCallRequest,
  EndpointCallResult,
  EndpointProgress,
  ProviderCapability
} from "./base-provider.js";
import { recordGenerationReceiptAsync } from "../generation-receipt.js";
import { endFrameUnsupportedError } from "./manifest-models.js";

const log = createLogger("nodetool.runtime.providers.minimax");

/** The `/v1/music_generation` model that covers a reference song. */
export const MINIMAX_MUSIC_COVER_MODEL = "music-cover";

/** H3 may take ten minutes to send its first response headers. */
const MINIMAX_H3_TIMEOUT_MS = 610_000;

/**
 * Node's built-in fetch enforces a 300 s headersTimeout that cannot be raised
 * without bundling `undici`. Send long-running H3 POSTs through `node:https` /
 * `node:http` with a 610 s timeout on Node, falling back to `fallbackFetch` off-Node.
 */
export async function postJsonWithLongTimeout(
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  fallbackFetch: typeof fetch
): Promise<Response> {
  const parsed = new URL(url);
  const modName = parsed.protocol === "http:" ? "node:http" : "node:https";
  const httpMod = await importNodeBuiltin<typeof import("node:https")>(modName);
  if (!httpMod) {
    const init: RequestInit = { method: "POST", headers, body };
    if (signal) init.signal = signal;
    return fallbackFetch(url, init);
  }
  const payload = Buffer.from(body, "utf8");
  return new Promise<Response>((resolve, reject) => {
    const req = httpMod.request(
      parsed,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": String(payload.byteLength)
        },
        timeout: timeoutMs,
        signal
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        });
        res.on("end", () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) responseHeaders.append(key, item);
            } else if (value !== undefined) {
              responseHeaders.set(key, value);
            }
          }
          const bytes = Buffer.concat(chunks);
          const status = res.statusCode ?? 500;
          const bodyInit = status === 204 || status === 304 ? null : bytes;
          resolve(
            new Response(bodyInit, {
              status,
              statusText: res.statusMessage ?? "",
              headers: responseHeaders
            })
          );
        });
        res.on("error", reject);
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error(`MiniMax request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

/**
 * `MINIMAX_REGION` → API host. The international platform serves
 * https://api.minimax.io
 * (https://platform.minimax.io/docs/api-reference/text-chat-openai.md). The
 * mainland China platform (platform.minimaxi.com, which redirects to
 * platform.minimax.cn) serves every endpoint family, including H3 image and
 * video, from https://api.minimax.cn
 * (https://platform.minimax.cn/docs/api-reference/text-chat-openai.md,
 * https://platform.minimax.cn/docs/guides/image-generation.md). Keys are not
 * shared between the two platforms.
 */
export const MINIMAX_BASE_URLS = {
  international: "https://api.minimax.io",
  china: "https://api.minimax.cn"
} as const;

/** `MINIMAX_REGION` → API host. Empty or unknown values use the international host. */
export function resolveMinimaxBaseURL(region?: string | null): string {
  const key = (region ?? "").trim().toLowerCase();
  return key === "china" ? MINIMAX_BASE_URLS.china : MINIMAX_BASE_URLS.international;
}

/**
 * The endpoint families `callEndpoint` accepts as `route`, and the API path
 * under `/v1/` each one posts to. `video` also polls the task and retrieves
 * the file.
 */
const MINIMAX_ENDPOINT_PATHS = {
  tts: "t2a_v2",
  music: "music_generation",
  image: "image_generation",
  video: "video_generation"
} as const;

type MinimaxEndpointRoute = keyof typeof MINIMAX_ENDPOINT_PATHS;

function isEndpointRoute(route: string): route is MinimaxEndpointRoute {
  return Object.hasOwn(MINIMAX_ENDPOINT_PATHS, route);
}

/** MiniMax's per-request trace id, which its support uses to find a call. */
function traceIdOf(data: Record<string, unknown>): string | null {
  return typeof data.trace_id === "string" && data.trace_id
    ? data.trace_id
    : null;
}

function combineSignals(
  request: AbortSignal | undefined,
  timeout: AbortSignal | undefined
): AbortSignal | undefined {
  if (request && timeout) return AbortSignal.any([request, timeout]);
  return request ?? timeout;
}

/**
 * Known voice IDs shipped with MiniMax speech models. This is a curated subset
 * of the 300+ system voices — sufficient for UI voice pickers. Users can still
 * pass any MiniMax voice_id (including cloned voices) through the API.
 */
const MINIMAX_VOICES: string[] = [
  "English_Trustworth_Man",
  "English_CalmWoman",
  "English_UpsetGirl",
  "English_Gentle-voiced_man",
  "English_Whispering_girl_v3",
  "English_Diligent_Man",
  "English_Graceful_Lady",
  "English_ReservedYoungMan",
  "English_PlayfulGirl",
  "English_ManWithDeepVoice",
  "English_GentleTeacher",
  "English_MaturePartner",
  "English_FriendlyPerson",
  "English_MatureBoss",
  "English_Debator",
  "English_LovelyGirl",
  "English_Steadymentor",
  "English_Deep-VoicedGentleman",
  "English_DecentYoungMan",
  "English_SentimentalLady",
  "English_ImposingManner",
  "English_SadTeen",
  "English_Wiselady",
  "English_CaptivatingStoryteller",
  "English_AttractiveGirl",
  "English_DescendPriest",
  "English_ConfidentWoman",
  "English_CuteElf",
  "English_radiant_girl",
  "English_Insightful_Speaker",
  "Chinese (Mandarin)_Warm_Bestie",
  "Chinese (Mandarin)_Gentleman",
  "Chinese (Mandarin)_Kind-hearted_Antie",
  "Chinese (Mandarin)_Lyrical_Voice",
  "Chinese (Mandarin)_Straightforward_Boy",
  "Chinese (Mandarin)_Stubborn_Friend",
  "Chinese (Mandarin)_Sweet_Girl_2",
  "Chinese (Mandarin)_Gentle_Youth",
  "Chinese (Mandarin)_Warm_Girl",
  "Chinese (Mandarin)_Male_Announcer"
];

const SUPPORTED_IMAGE_ASPECTS: readonly string[] = [
  "1:1",
  "16:9",
  "4:3",
  "3:2",
  "2:3",
  "3:4",
  "9:16",
  "21:9"
];

function chooseAspectRatio(
  width?: number | null,
  height?: number | null
): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const target = width / height;
  let best: string | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const aspect of SUPPORTED_IMAGE_ASPECTS) {
    const [a, b] = aspect.split(":").map(Number);
    if (!a || !b) continue;
    const diff = Math.abs(a / b - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = aspect;
    }
  }
  return best;
}

function b64(data: Uint8Array): string {
  return Buffer.from(data).toString("base64");
}

function hexToUint8(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toInt16Samples(bytes: Uint8Array): Int16Array {
  const aligned =
    bytes.length % 2 === 0 ? bytes : bytes.slice(0, bytes.length - 1);
  return new Int16Array(
    aligned.buffer,
    aligned.byteOffset,
    aligned.byteLength / 2
  );
}

interface MinimaxBaseResp {
  status_code?: number;
  status_msg?: string;
}

/** Resolve the abort reason as an Error (mirrors the gemini provider). */
/** MiniMax embeds a `base_resp` on most responses; surface failures as errors. */
function assertBaseResp(data: Record<string, unknown>, context: string): void {
  const baseResp = data.base_resp as MinimaxBaseResp | undefined;
  if (baseResp && baseResp.status_code && baseResp.status_code !== 0) {
    throw new Error(
      `MiniMax ${context} failed: ${baseResp.status_msg ?? "unknown error"} (code ${baseResp.status_code})`
    );
  }
}

export class MinimaxProvider extends OpenAICompatProvider {
  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_image",
      "image_to_image",
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "text_to_speech",
      "text_to_music",
      "music_cover"
    ];
  }

  static override requiredSecrets(): string[] {
    return ["MINIMAX_API_KEY"];
  }

  private readonly _baseUrl: string;
  private readonly _h3BaseUrl: string;
  private readonly _minimaxFetch: typeof fetch;
  private readonly _hasCustomFetch: boolean;

  constructor(
    secrets: {
      MINIMAX_API_KEY?: string;
      MINIMAX_REGION?: string;
      MINIMAX_IMAGE_REGION?: string;
    },
    options: OpenAICompatProviderOptions = {}
  ) {
    const apiKey = secrets.MINIMAX_API_KEY;
    if (!apiKey) {
      throw new Error("MINIMAX_API_KEY is required");
    }

    const fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    const baseUrl = resolveMinimaxBaseURL(secrets.MINIMAX_REGION);

    super(
      {
        providerId: "minimax",
        apiKey,
        baseURL: `${baseUrl}/v1`
      },
      { ...options, fetchFn }
    );

    this._baseUrl = baseUrl;
    // MINIMAX_IMAGE_REGION predates MINIMAX_REGION and still overrides it for
    // H3 image requests. Unset, H3 follows MINIMAX_REGION.
    this._h3BaseUrl = secrets.MINIMAX_IMAGE_REGION?.trim()
      ? resolveMinimaxBaseURL(secrets.MINIMAX_IMAGE_REGION)
      : baseUrl;
    this._minimaxFetch = fetchFn;
    this._hasCustomFetch = options.fetchFn !== undefined;
  }

  override getContainerEnv() {
    return { MINIMAX_API_KEY: this.apiKey };
  }

  override async hasToolSupport(_model: string): Promise<boolean> {
    return true;
  }

  private headers() {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json"
    };
  }

  /**
   * POST a JSON body to `/v1/<path>` and return the reply. Throws on an HTTP
   * error and on a non-zero `base_resp.status_code`, both labelled with
   * `path`.
   */
  private async _postJson(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    const isH3 = path === "images/generations";
    const url = `${isH3 ? this._h3BaseUrl : this._baseUrl}/v1/${path}`;
    const serialized = JSON.stringify(body);
    let res: Response;
    if (isH3 && !this._hasCustomFetch) {
      res = await postJsonWithLongTimeout(
        url,
        this.headers(),
        serialized,
        MINIMAX_H3_TIMEOUT_MS,
        signal,
        this._minimaxFetch
      );
    } else {
      const init: RequestInit = {
        method: "POST",
        headers: this.headers(),
        body: serialized
      };
      if (signal) init.signal = signal;
      res = await this._minimaxFetch(url, init);
    }
    if (!res.ok) {
      throw new Error(
        `MiniMax ${path} failed: ${res.status} ${await res.text()}`
      );
    }
    const data = (await res.json()) as Record<string, unknown>;
    assertBaseResp(data, path);
    return data;
  }

  // ---------------------------------------------------------------------------
  // Endpoint calls
  // ---------------------------------------------------------------------------

  override supportsEndpointCalls(): boolean {
    return true;
  }

  /**
   * Call one MiniMax endpoint family with a vendor-shaped body. `route`
   * selects it:
   *
   *   - `tts`   → POST /v1/t2a_v2
   *   - `music` → POST /v1/music_generation
   *   - `image` → POST /v1/image_generation
   *   - `video` → POST /v1/video_generation, then poll
   *               /v1/query/video_generation and call /v1/files/retrieve
   *
   * `model` is sent as the body's `model` and `input` is the rest of the
   * body. An HTTP error or a non-zero `base_resp.status_code` throws. The
   * output is MiniMax's JSON reply: hex audio or a URL in `data.audio`,
   * images in `data.image_base64` or `data.image_urls`, and for `video` the
   * files/retrieve reply, whose `file.download_url` downloadMedia fetches.
   * The request id is the video `task_id`, or the reply's `trace_id`.
   */
  override async callEndpoint(
    req: EndpointCallRequest
  ): Promise<EndpointCallResult> {
    const route = req.route;
    if (route === undefined || !isEndpointRoute(route)) {
      const routes = Object.keys(MINIMAX_ENDPOINT_PATHS).join(", ");
      const got = route === undefined ? "none" : `"${route}"`;
      throw new Error(
        `minimax endpoint route must be one of ${routes}, got ${got}`
      );
    }
    const body = { ...req.input, model: req.model };
    if (route === "video") {
      const taskId = await this._submitVideoTask(body, req.signal);
      await recordGenerationReceiptAsync({ provider_request_id: taskId });
      const fileId = await this._pollVideoTask(
        taskId,
        5000,
        360,
        req.signal,
        req.onProgress
      );
      const { reply } = await this._retrieveFile(fileId, req.signal);
      return {
        output: reply,
        requestId: taskId,
        metadata: { task_id: taskId, file_id: fileId }
      };
    }
    const isH3 = route === "image" && MINIMAX_H3_IMAGE_MODELS.includes(req.model);
    const data = await this._postJson(
      isH3 ? "images/generations" : MINIMAX_ENDPOINT_PATHS[route],
      body,
      req.signal
    );
    const requestId = isH3 && typeof data.request_id === "string" ? data.request_id : traceIdOf(data);
    if (requestId) {
      await recordGenerationReceiptAsync({ provider_request_id: requestId });
    }
    return { output: data, requestId };
  }

  /**
   * Download a URL MiniMax returned: hosted audio, an image URL or a file
   * `download_url`. It comes from a response body, so it goes through
   * safeFetch over the provider's fetch.
   */
  override async downloadMedia(
    url: string,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    const dl = await safeFetch(url, { signal }, 5, this._minimaxFetch);
    if (!dl.ok) {
      throw new Error(`Failed to download MiniMax file from ${url}`);
    }
    return new Uint8Array(await dl.arrayBuffer());
  }

  // ---------------------------------------------------------------------------
  // Model catalogues
  // ---------------------------------------------------------------------------

  override supportsVideoInputForModel(model: string): boolean {
    return model === "MiniMax-M4";
  }

  override async getContextWindow(model: string): Promise<number | null> {
    return model === "MiniMax-M4" ? 1_000_000 : super.getContextWindow(model);
  }

  protected override replaysChatToolReasoning(model: string): boolean {
    return model === "MiniMax-M4";
  }

  protected override transformChatRequest(
    request: ChatCompletionsRequest, effort?: ProviderEffort
  ): ChatCompletionsRequest {
    if (request.model !== "MiniMax-M4") return request;
    const { max_completion_tokens: maxTokens, ...body } = request;
    if (typeof maxTokens === "number" && maxTokens > 262_144) {
      throw new RangeError("MiniMax-M4 accepts up to 262144 output tokens");
    }
    if (maxTokens !== undefined) body.max_tokens = maxTokens;
    if (effort) body.reasoning_effort = effort;
    return body;
  }

  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    return [
      {
        id: "MiniMax-M3.1-Flash",
        name: "MiniMax M3.1 Flash",
        provider: "minimax"
      },
      { id: "MiniMax-M4", name: "MiniMax M4", provider: "minimax" },
      { id: "MiniMax-M3", name: "MiniMax M3", provider: "minimax" },
      { id: "MiniMax-M2.7", name: "MiniMax M2.7", provider: "minimax" },
      {
        id: "MiniMax-M2.7-highspeed",
        name: "MiniMax M2.7 Highspeed",
        provider: "minimax"
      },
      { id: "MiniMax-M2.5", name: "MiniMax M2.5", provider: "minimax" },
      {
        id: "MiniMax-M2.5-highspeed",
        name: "MiniMax M2.5 Highspeed",
        provider: "minimax"
      },
      { id: "MiniMax-M2.1", name: "MiniMax M2.1", provider: "minimax" },
      {
        id: "MiniMax-M2.1-highspeed",
        name: "MiniMax M2.1 Highspeed",
        provider: "minimax"
      },
      { id: "MiniMax-M2", name: "MiniMax M2", provider: "minimax" }
    ];
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return [
      {
        id: "image-01",
        name: "MiniMax Image-01",
        provider: "minimax",
        supportedTasks: ["text_to_image", "image_to_image"]
      },
      ...MINIMAX_H3_IMAGE_MODELS.map((id): ImageModel => ({
        id,
        name: id,
        provider: "minimax",
        supportedTasks: ["text_to_image"],
        resolutions: ["1K", "2K", "4K"]
      }))
    ];
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    const both = ["text_to_video", "image_to_video"];
    return [
      {
        id: "MiniMax-Hailuo-2.3",
        name: "MiniMax Hailuo 2.3",
        provider: "minimax",
        supportedTasks: both
      },
      {
        id: "MiniMax-Hailuo-2.3-Fast",
        name: "MiniMax Hailuo 2.3 Fast",
        provider: "minimax",
        supportedTasks: ["image_to_video"]
      },
      {
        id: "MiniMax-Hailuo-02",
        name: "MiniMax Hailuo 02",
        provider: "minimax",
        supportedTasks: both
      },
      {
        id: "T2V-01-Director",
        name: "MiniMax Video-01 Director",
        provider: "minimax",
        supportedTasks: ["text_to_video"]
      },
      {
        id: "I2V-01-Director",
        name: "MiniMax Video-01 Director (I2V)",
        provider: "minimax",
        supportedTasks: ["image_to_video"]
      },
      {
        id: "S2V-01",
        name: "MiniMax Video-01 Subject",
        provider: "minimax",
        supportedTasks: ["reference_to_video"]
      }
    ];
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return [
      {
        id: "speech-2.8-hd",
        name: "MiniMax Speech 2.8 HD",
        provider: "minimax",
        voices: MINIMAX_VOICES
      },
      {
        id: "speech-2.8-turbo",
        name: "MiniMax Speech 2.8 Turbo",
        provider: "minimax",
        voices: MINIMAX_VOICES
      },
      {
        id: "speech-2.6-hd",
        name: "MiniMax Speech 2.6 HD",
        provider: "minimax",
        voices: MINIMAX_VOICES
      },
      {
        id: "speech-2.6-turbo",
        name: "MiniMax Speech 2.6 Turbo",
        provider: "minimax",
        voices: MINIMAX_VOICES
      },
      {
        id: "speech-02-hd",
        name: "MiniMax Speech 02 HD",
        provider: "minimax",
        voices: MINIMAX_VOICES
      },
      {
        id: "speech-02-turbo",
        name: "MiniMax Speech 02 Turbo",
        provider: "minimax",
        voices: MINIMAX_VOICES
      }
    ];
  }

  /**
   * The `model` values `/v1/music_generation` accepts
   * (https://platform.minimax.io/docs/api-reference/music-generation). The
   * `-free` tiers are left out: MiniMax announced their discontinuation.
   */
  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return [
      {
        id: "music-3.0",
        name: "MiniMax Music 3.0",
        provider: "minimax",
        supportedTasks: ["text_to_music"]
      },
      {
        id: "music-2.6",
        name: "MiniMax Music 2.6",
        provider: "minimax",
        supportedTasks: ["text_to_music"]
      },
      {
        id: MINIMAX_MUSIC_COVER_MODEL,
        name: "MiniMax Music Cover",
        provider: "minimax",
        supportedTasks: ["music_cover"]
      }
    ];
  }

  /**
   * Generate a full song from a style prompt and lyrics — POST
   * /v1/music_generation. Returns the encoded audio file (mp3/wav). Without
   * lyrics the song is requested as an instrumental (`is_instrumental`).
   */
  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    if (!params.prompt) throw new Error("prompt must not be empty");
    const model = params.model.id || "music-3.0";
    if (model === MINIMAX_MUSIC_COVER_MODEL) {
      throw new Error(`${model} covers a reference song; use musicCover`);
    }
    const lyrics = params.lyrics?.trim();
    const body: Record<string, unknown> = {
      model,
      prompt: params.prompt
    };
    if (lyrics) {
      body.lyrics = lyrics;
    } else {
      body.is_instrumental = true;
    }
    log.debug("MiniMax textToMusic", { model });
    return this._generateMusic(body, params.audioFormat, params.signal);
  }

  /**
   * Re-render a reference song in a new style — POST /v1/music_generation with
   * `model: "music-cover"` and the song as `audio_base64`. The reference must
   * run 6 seconds to 6 minutes. Without lyrics MiniMax transcribes the
   * reference's own.
   */
  override async musicCover(
    source: Uint8Array,
    params: MusicCoverParams
  ): Promise<EncodedAudioResult> {
    const prompt = params.prompt?.trim();
    if (!prompt) throw new Error("MiniMax music cover needs a style prompt");
    if (source.byteLength === 0) throw new Error("MiniMax music cover needs source audio");
    const body: Record<string, unknown> = {
      model: MINIMAX_MUSIC_COVER_MODEL,
      prompt,
      audio_base64: Buffer.from(source).toString("base64")
    };
    const lyrics = params.lyrics?.trim();
    if (lyrics) body.lyrics = lyrics;
    log.debug("MiniMax musicCover", { bytes: source.byteLength });
    return this._generateMusic(body, params.audioFormat, params.signal);
  }

  private async _generateMusic(
    body: Record<string, unknown>,
    audioFormat: string | null | undefined,
    signal: AbortSignal | undefined
  ): Promise<EncodedAudioResult> {
    const fmt = (audioFormat ?? "mp3").toLowerCase() === "wav" ? "wav" : "mp3";
    const data = await this._postJson(
      "music_generation",
      {
        ...body,
        audio_setting: { sample_rate: 44100, bitrate: 256000, format: fmt },
        output_format: "hex"
      },
      signal
    );
    const payload = data.data as Record<string, unknown> | undefined;
    const audioHex = payload?.audio as string | undefined;
    if (!audioHex) {
      throw new Error(
        `MiniMax music_generation returned no audio data: ${JSON.stringify(data)}`
      );
    }
    return {
      data: hexToUint8(audioHex),
      mimeType: fmt === "wav" ? "audio/wav" : "audio/mpeg"
    };
  }

  override async automaticSpeechRecognition(
    _args: Parameters<OpenAIProvider["automaticSpeechRecognition"]>[0]
  ): Promise<import("./types.js").ASRResult> {
    throw new Error("minimax does not support automaticSpeechRecognition");
  }

  override async generateEmbedding(
    _args: Parameters<OpenAIProvider["generateEmbedding"]>[0]
  ): Promise<number[][]> {
    throw new Error("minimax does not support generateEmbedding");
  }

  // ---------------------------------------------------------------------------
  // Image generation — POST /v1/image_generation
  // ---------------------------------------------------------------------------

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const images = await this._generateImages(params, null, 1);
    return images[0];
  }

  override async textToImages(
    params: TextToImageParams,
    numImages: number
  ): Promise<Uint8Array[]> {
    return this._generateImages(params, null, numImages);
  }

  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    const [first] = await this._generateImages(
      this._imageToImageAsTextParams(params),
      images,
      1
    );
    return first;
  }

  override async imageToImages(
    images: Uint8Array[],
    params: ImageToImageParams,
    numImages: number
  ): Promise<Uint8Array[]> {
    return this._generateImages(
      this._imageToImageAsTextParams(params),
      images,
      numImages
    );
  }

  private _imageToImageAsTextParams(
    params: ImageToImageParams
  ): TextToImageParams {
    return {
      model: params.model,
      prompt: params.prompt,
      negativePrompt: params.negativePrompt,
      width: params.targetWidth ?? undefined,
      height: params.targetHeight ?? undefined,
      quality: params.quality,
      guidanceScale: params.guidanceScale,
      numInferenceSteps: params.numInferenceSteps,
      seed: params.seed,
      scheduler: params.scheduler
    };
  }

  private async _generateImages(
    params: TextToImageParams,
    referenceImages: Uint8Array[] | null,
    numImages: number
  ): Promise<Uint8Array[]> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }

    const prompt = params.negativePrompt
      ? `${params.prompt.trim()}\n\nDo not include: ${params.negativePrompt.trim()}`
      : params.prompt;

    const isH3 = MINIMAX_H3_IMAGE_MODELS.includes(params.model.id);
    if (isH3 && referenceImages) {
      throw new Error("MiniMax H3 image generation requires a text prompt without reference images");
    }
    if (isH3 && (!Number.isInteger(numImages) || numImages < 1 || numImages > 10)) {
      throw new Error("MiniMax H3 supports 1 to 10 images per request");
    }
    if (!isH3 && numImages > 9) {
      throw new Error(
        `MiniMax image_generation supports at most 9 images per request (got ${numImages})`
      );
    }

    const body: Record<string, unknown> = {
      model: params.model.id || "image-01",
      prompt,
      n: Math.max(1, numImages),
      ...(isH3
        ? { response_format: numImages === 1 ? "b64_json" : "url" }
        : { response_format: "base64", prompt_optimizer: true })
    };

    const aspect = chooseAspectRatio(
      params.width ?? undefined,
      params.height ?? undefined
    );
    if (isH3 && params.width && params.height) {
      body.size = `${params.width}x${params.height}`;
    } else if (isH3) {
      if (params.aspectRatio) body.aspect_ratio = params.aspectRatio;
      if (params.resolution) body.area = params.resolution;
    } else {
      if (aspect) body.aspect_ratio = aspect;
      if (params.seed != null) body.seed = params.seed;
    }

    // MiniMax i2i accepts multiple subject/reference images via a
    // subject_reference array; each entry carries a base64 Data URL. The first
    // image is the primary subject, the rest are additional references. The API
    // docs document no maximum count, so we forward all provided images.
    if (referenceImages && referenceImages.length > 0) {
      body.subject_reference = referenceImages.map((image) => ({
        type: "character",
        image_file: `data:image/png;base64,${b64(image)}`
      }));
    }

    log.debug("MiniMax textToImage", { model: body.model, n: body.n });

    const data = await this._postJson(isH3 ? "images/generations" : "image_generation", body, params.signal);
    if (isH3 && typeof data.request_id === "string") {
      await recordGenerationReceiptAsync({ provider_request_id: data.request_id });
    }
    const { imageBase64: b64List, imageUrls: urls } = minimaxImageData(data.data);
    if (b64List && b64List.length > 0) {
      return b64List.map(
        (encoded) => new Uint8Array(Buffer.from(encoded, "base64"))
      );
    }

    if (urls && urls.length > 0) {
      const results: Uint8Array[] = [];
      for (const url of urls) {
        // safeFetch (not the raw API fetch): this URL comes from the provider
        // response body, so block internal/link-local targets (SSRF). Route
        // through the injected fetch so the guard stays testable.
        const dl = await safeFetch(url, undefined, 5, this._minimaxFetch);
        if (!dl.ok) {
          throw new Error(`Failed to download MiniMax image from ${url}`);
        }
        results.push(new Uint8Array(await dl.arrayBuffer()));
      }
      return results;
    }

    throw new Error("MiniMax image_generation returned no image data");
  }

  // ---------------------------------------------------------------------------
  // Video generation — POST /v1/video_generation + async polling
  // ---------------------------------------------------------------------------

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    return this._generateVideo(params.model.id, {
      prompt: params.prompt,
      durationSeconds: params.durationSeconds,
      resolution: params.resolution,
      signal: combineSignals(params.signal, this._timeoutSignal(params.timeoutSeconds))
    });
  }

  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    const model = (await this.getAvailableVideoModels()).find((m) => m.id === params.model.id);
    if (!model?.supportedTasks?.includes("image_to_video")) throw new Error(`MiniMax model ${params.model.id} does not support image_to_video`);
    return this._generateVideo(params.model.id, {
      prompt: params.prompt ?? undefined,
      durationSeconds: params.durationSeconds,
      resolution: params.resolution,
      firstFrame: image,
      lastFrame: this._lastFrameFor(params.model.id, params.endImage),
      signal: combineSignals(params.signal, this._timeoutSignal(params.timeoutSeconds))
    });
  }

  override async referenceToVideo(inputs: ReferenceToVideoInputs, params: ReferenceToVideoParams): Promise<Uint8Array> {
    const images = inputs.images.filter((b) => b.length > 0);
    const videos = inputs.videos.filter((b) => b.length > 0);
    if (images.length === 0 && videos.length === 0) throw new Error("reference_to_video requires at least one reference image or video");
    if (params.model.id !== "S2V-01") throw new Error(`MiniMax model ${params.model.id} does not support reference_to_video`);
    if (videos.length > 0) throw new Error(`MiniMax model ${params.model.id} does not support reference videos`);
    if ((inputs.audios ?? []).some((b) => b.length > 0)) throw new Error(`MiniMax model ${params.model.id} does not support reference audio`);
    if (params.useReferenceVideoAudio === true) throw new Error(`MiniMax model ${params.model.id} does not support reference video audio`);
    if (images.length !== 1) throw new Error(`MiniMax model ${params.model.id} accepts exactly one reference image`);
    return this._generateVideo(params.model.id, {
      prompt: params.prompt ?? undefined,
      durationSeconds: params.durationSeconds,
      resolution: params.resolution,
      subjectReference: images[0],
      signal: combineSignals(params.signal, this._timeoutSignal(params.timeoutSeconds))
    });
  }

  /**
   * MiniMax takes `last_frame_image` on MiniMax-Hailuo-02 only (first-and-last
   * frame mode). Any other model refuses an end frame rather than ignoring it.
   */
  private _lastFrameFor(modelId: string, endImage?: Uint8Array | null): Uint8Array | undefined {
    if (!endImage?.length) return undefined;
    if (modelId !== "MiniMax-Hailuo-02") throw endFrameUnsupportedError("MiniMax", modelId);
    return endImage;
  }

  /**
   * Per-call timeout signal (mirrors the gemini provider): threaded into the
   * poll-loop fetch and sleep so an expired budget aborts the in-flight request
   * promptly instead of leaking it until the fixed poll cap.
   */
  private _timeoutSignal(
    timeoutSeconds?: number | null
  ): AbortSignal | undefined {
    return timeoutSeconds && timeoutSeconds > 0
      ? AbortSignal.timeout(timeoutSeconds * 1000)
      : undefined;
  }

  private async _generateVideo(
    modelId: string,
    opts: {
      prompt?: string;
      durationSeconds?: number | null;
      resolution?: string | null;
      firstFrame?: Uint8Array;
      lastFrame?: Uint8Array;
      subjectReference?: Uint8Array;
      signal?: AbortSignal;
    }
  ): Promise<Uint8Array> {
    const body: Record<string, unknown> = { model: modelId };
    if (opts.prompt) body.prompt = opts.prompt;

    // duration/resolution are Hailuo-only knobs; the 01-series models
    // (T2V-01-Director, I2V-01-Director, S2V-01) are fixed at 6s/720P and
    // reject the parameters outright.
    const isHailuo = modelId.startsWith("MiniMax-Hailuo");
    if (isHailuo) {
      let duration: number | null = null;
      if (opts.durationSeconds) {
        // Hailuo models only render 6s or 10s clips.
        duration = opts.durationSeconds >= 9 ? 10 : 6;
        body.duration = duration;
      }
      if (opts.resolution) {
        const r = opts.resolution.toLowerCase();
        let resolution: string | null = null;
        if (r.includes("1080")) resolution = "1080P";
        else if (r.includes("768") || r.includes("720")) resolution = "768P";
        else if (r.includes("512")) resolution = "512P";
        // 512P only exists on Hailuo-02; 1080P only renders 6s clips. Keep the
        // requested duration and fall back to 768P (the API default) rather
        // than letting MiniMax reject the combination.
        if (resolution === "512P" && modelId !== "MiniMax-Hailuo-02") {
          resolution = "768P";
        }
        if (resolution === "1080P" && duration === 10) {
          log.warn(
            "MiniMax Hailuo renders 10s clips only at 768P; downgrading from 1080P"
          );
          resolution = "768P";
        }
        if (resolution) body.resolution = resolution;
      }
    }

    if (opts.subjectReference) {
      const mime = sniffImageMime(opts.subjectReference) ?? "image/png";
      const dataUrl = `data:${mime};base64,${b64(opts.subjectReference)}`;
      body.subject_reference = [{ type: "character", image: [dataUrl] }];
    } else if (opts.firstFrame) {
      const dataUrl = `data:image/png;base64,${b64(opts.firstFrame)}`;
      body.first_frame_image = dataUrl;
    }
    if (opts.lastFrame) {
      const mime = sniffImageMime(opts.lastFrame) ?? "image/png";
      body.last_frame_image = `data:${mime};base64,${b64(opts.lastFrame)}`;
    }

    log.debug("MiniMax textToVideo submit", { model: modelId });

    const taskId = await this._submitVideoTask(body, opts.signal);
    const fileId = await this._pollVideoTask(taskId, 5000, 360, opts.signal);
    return this._downloadFile(fileId, opts.signal);
  }

  /** Submit a video generation task and return its task id. */
  private async _submitVideoTask(
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    const submit = await this._minimaxFetch(
      `${this._baseUrl}/v1/video_generation`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal
      }
    );
    if (!submit.ok) {
      throw new Error(
        `MiniMax video_generation submit failed: ${submit.status} ${await submit.text()}`
      );
    }
    const submitData = (await submit.json()) as Record<string, unknown>;
    assertBaseResp(submitData, "video_generation submit");

    const taskId = submitData.task_id as string | undefined;
    if (!taskId) {
      throw new Error(
        `MiniMax video_generation returned no task_id: ${JSON.stringify(submitData)}`
      );
    }
    return taskId;
  }

  private async _pollVideoTask(
    taskId: string,
    pollIntervalMs = 5000,
    maxAttempts = 360,
    signal?: AbortSignal,
    onProgress?: (event: EndpointProgress) => void
  ): Promise<string> {
    const url = `${this._baseUrl}/v1/query/video_generation?task_id=${encodeURIComponent(
      taskId
    )}`;
    const pollOptions: Parameters<
      typeof pollUntilTerminal<Record<string, unknown>>
    >[1] = {
      intervalMs: pollIntervalMs,
      maxAttempts,
      onFailure: (body) =>
        new Error(
          `MiniMax video task failed: ${JSON.stringify(body.base_resp ?? body)}`
        ),
      onTimeout: () =>
        new Error(
          `MiniMax video task timed out after ${maxAttempts * pollIntervalMs}ms`
        )
    };
    if (signal) {
      pollOptions.signal = signal;
    }
    const data = await pollUntilTerminal<Record<string, unknown>>(
      async () => {
        // The job is already submitted and billed: a 429 or a gateway 5xx on
        // the status GET must back off, not throw the job away.
        const statusRequest: RequestInit = { headers: this.headers() };
        if (signal) {
          statusRequest.signal = signal;
        }
        const res = await fetchWithRetry(url, statusRequest, {
          fetchImpl: this._minimaxFetch
        });
        if (!res.ok) {
          throw new Error(
            `MiniMax video status failed: ${res.status} ${await res.text()}`
          );
        }
        const body = (await res.json()) as Record<string, unknown>;
        // Surface API-level failures (expired task, auth, rate limit) instead
        // of polling an empty status until the timeout.
        assertBaseResp(body, "video status");
        if (onProgress && typeof body.status === "string") {
          onProgress({ message: body.status });
        }
        return body;
      },
      pollOptions
    );
    const fileId = data.file_id as string | undefined;
    if (!fileId) {
      throw new Error("MiniMax video task succeeded but returned no file_id");
    }
    return fileId;
  }

  private async _downloadFile(
    fileId: string,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    const { downloadUrl } = await this._retrieveFile(fileId, signal);
    return this.downloadMedia(downloadUrl, signal);
  }

  /**
   * Retrieve a generated file's record. The status GET is retried: the job is
   * already billed, so a 429 or a gateway 5xx must not discard its output.
   * Throws unless the record carries a download URL.
   */
  private async _retrieveFile(
    fileId: string,
    signal?: AbortSignal
  ): Promise<{ reply: Record<string, unknown>; downloadUrl: string }> {
    const url = `${this._baseUrl}/v1/files/retrieve?file_id=${encodeURIComponent(
      fileId
    )}`;
    const request: RequestInit = { headers: this.headers() };
    if (signal) {
      request.signal = signal;
    }
    const res = await fetchWithRetry(url, request, {
      fetchImpl: this._minimaxFetch
    });
    if (!res.ok) {
      throw new Error(
        `MiniMax files/retrieve failed: ${res.status} ${await res.text()}`
      );
    }
    const data = (await res.json()) as Record<string, unknown>;
    assertBaseResp(data, "files/retrieve");
    const file = data.file as Record<string, unknown> | undefined;
    const downloadUrl = (file?.download_url ?? file?.downloadURL) as
      | string
      | undefined;
    if (!downloadUrl) {
      throw new Error(
        `MiniMax files/retrieve returned no download_url: ${JSON.stringify(data)}`
      );
    }
    return { reply: data, downloadUrl };
  }

  // ---------------------------------------------------------------------------
  // Text-to-Speech — POST /v1/t2a_v2
  // ---------------------------------------------------------------------------

  override async textToSpeechEncoded(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    audioFormat?: string;
  }): Promise<EncodedAudioResult | null> {
    if (!args.text) {
      throw new Error("text must not be empty");
    }

    const fmt = (args.audioFormat ?? "mp3").toLowerCase();
    const formatToMime: Record<string, string> = {
      mp3: "audio/mpeg",
      wav: "audio/wav",
      flac: "audio/flac",
      pcm: "audio/pcm"
    };
    if (!(fmt in formatToMime) || fmt === "pcm") {
      // Defer to streaming PCM path for raw samples / unknown formats
      return null;
    }

    const bytes = await this._synthesize(args, fmt);
    return { data: bytes, mimeType: formatToMime[fmt] };
  }

  override async *textToSpeech(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    audioFormat?: string;
  }): AsyncGenerator<StreamingAudioChunk> {
    if (!args.text) {
      throw new Error("text must not be empty");
    }
    const bytes = await this._synthesize(args, "pcm");
    yield { samples: toInt16Samples(bytes), sampleRate: 32000 };
  }

  private async _synthesize(
    args: {
      text: string;
      model: string;
      voice?: string;
      speed?: number;
    },
    format: string
  ): Promise<Uint8Array> {
    const body: Record<string, unknown> = {
      model: args.model || "speech-2.6-hd",
      text: args.text,
      stream: false,
      voice_setting: {
        voice_id: args.voice ?? "English_Trustworth_Man",
        speed: Math.max(0.5, Math.min(2.0, args.speed ?? 1.0)),
        vol: 1.0,
        pitch: 0
      },
      audio_setting: {
        sample_rate: 32000,
        bitrate: 128000,
        format,
        channel: 1
      }
    };

    log.debug("MiniMax textToSpeech", { model: body.model, format });

    const data = await this._postJson("t2a_v2", body);

    const payload = data.data as Record<string, unknown> | undefined;
    const audioHex = payload?.audio as string | undefined;
    if (!audioHex) {
      throw new Error(
        `MiniMax t2a_v2 returned no audio data: ${JSON.stringify(data)}`
      );
    }
    return hexToUint8(audioHex);
  }
}
