/**
 * Pika (`https://mcp.pika.art/mcp`) media provider over Pika's official
 * Streamable HTTP MCP server, authenticated with the user's Pika OAuth sign-in
 * (`PIKA_ACCESS_TOKEN`).
 *
 * Tool names and parameter shapes match the live `tools/list` schema advertised
 * by `mcp.pika.art/mcp`: `create_image`, `edit_image`, `create_video`,
 * `edit_video`, `create_audio`, `create_speech`, `create_3d`,
 * `upload_media_bytes`, `prepare_upload`, `get_job`, and `cancel_job`.
 */

import { randomUUID } from "node:crypto";
import { MCP_OAUTH_PROVIDERS, PROVIDER_IDS } from "@nodetool-ai/protocol";
import { recordGenerationReceiptAsync } from "../generation-receipt.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { sleep } from "./http-transport.js";
import { sniffImageMime } from "./image-mime.js";
import {
  createDeadlineSignal,
  downloadMcpMedia,
  extractHttpsUrl,
  isJsonRecord,
  StreamableHttpMcpClient
} from "./mcp-http-client.js";
import { setErrorBillingCredential } from "./provider-error.js";
import { safeFetch } from "./safe-url.js";
import type {
  EncodedAudioResult,
  ImageModel,
  ImageTo3DParams,
  ImageToImageParams,
  ImageToVideoParams,
  Message,
  Model3D,
  MusicModel,
  ProviderStreamItem,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  SoundModel,
  TextTo3DParams,
  TextToImageParams,
  TextToMusicParams,
  TextToSoundParams,
  TextToSpeechParams,
  TextToVideoParams,
  TTSModel,
  VideoModel,
  VideoToVideoParams
} from "./types.js";

const PIKA_MCP_URL = MCP_OAUTH_PROVIDERS.pika.mcpUrl;
const INLINE_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_POLL_TIMEOUT_MS = 10 * 60_000;
const POLL_INTERVAL_MS = 3_000;

const PIKA_TERMINAL_SUCCESS_STATUSES = new Set([
  "completed",
  "succeeded",
  "done",
  "finished"
]);
const PIKA_TERMINAL_FAILURE_STATUSES = new Set([
  "failed",
  "failure",
  "error",
  "canceled",
  "cancelled",
  "rejected"
]);

/** Image models that accept `size` instead of `resolution` in Pika's `create_image` schema. */
const SIZE_TIER_IMAGE_MODELS = new Set([
  "seedream-5.5",
  "seedream-5-lite",
  "seedream-5-pro",
  "seedream-4",
  "muse-image-2",
  "ideogram-46",
  "ideogram-45"
]);

/** Image models that accept `quality` in Pika's `create_image` schema. */
const QUALITY_IMAGE_MODELS = new Set([
  "gpt-image-2",
  "ideogram-46",
  "ideogram-45"
]);

export const PIKA_IMAGE_MODELS: readonly ImageModel[] = [
  {
    id: "seedream-5.5",
    name: "Pika · Seedream 5.5",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
    resolutions: ["1K", "1.5K", "2K"]
  },
  {
    id: "gpt-image-2",
    name: "Pika · GPT Image 2.6",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "3:4", "9:16", "4:3", "16:9"],
    resolutions: ["1K", "2K", "4K"]
  },
  {
    id: "nano-banana-3",
    name: "Pika · Nano Banana 3",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"],
    resolutions: ["1K", "2K", "4K", "8K"]
  },
  {
    id: "nano-banana-pro",
    name: "Pika · Nano Banana Pro",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"],
    resolutions: ["1K", "2K", "4K"]
  },
  {
    id: "kling-image-4",
    name: "Pika · Kling Image 4.0",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"],
    resolutions: ["2k", "4k", "8k"]
  },
  {
    id: "ideogram-46",
    name: "Pika · Ideogram 4.6",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"]
  },
  {
    id: "grok-imagine",
    name: "Pika · Grok Imagine",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "2:1", "1:2"],
    resolutions: ["1K", "2K"]
  },
  {
    id: "seedream-5-pro",
    name: "Pika · Seedream 5 Pro",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
    resolutions: ["1K", "1.5K", "2K"]
  },
  {
    id: "seedream-5-lite",
    name: "Pika · Seedream 5 Lite",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
    resolutions: ["2K", "3K", "4K"]
  }
];

export const PIKA_VIDEO_MODELS: readonly VideoModel[] = [
  {
    id: "seedance-25",
    name: "Pika · Seedance 2.5",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video", "reference_to_video", "video_to_video"],
    resolutions: ["480p", "720p", "1080p", "4k"],
    durations: [4, 5, 8, 10, 12, 15],
    endFrame: "optional"
  },
  {
    id: "seedance-25-flash",
    name: "Pika · Seedance 2.5 Flash",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video", "reference_to_video", "video_to_video"],
    resolutions: ["480p", "720p"],
    durations: [4, 5, 8, 10, 12, 15],
    endFrame: "optional"
  },
  {
    id: "seedance-26",
    name: "Pika · Seedance 2.6",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video", "reference_to_video", "video_to_video"],
    resolutions: ["720p", "1080p", "4k"],
    durations: [4, 5, 8, 10, 12, 15],
    endFrame: "optional"
  },
  {
    id: "seedance-26-flash",
    name: "Pika · Seedance 2.6 Flash",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video", "reference_to_video", "video_to_video"],
    resolutions: ["480p", "720p"],
    durations: [4, 5, 8, 10, 12, 15],
    endFrame: "optional"
  },
  {
    id: "pika-h3-flex",
    name: "Pika · H3 Flex",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video", "reference_to_video"],
    durations: [3, 5, 8, 10, 15],
    endFrame: "optional"
  },
  {
    id: "kling-45",
    name: "Pika · Kling 4.5",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video"],
    durations: [5, 10],
    endFrame: "optional"
  },
  {
    id: "kling-4",
    name: "Pika · Kling 4.0",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video", "video_to_video"],
    durations: [5, 10],
    endFrame: "optional"
  },
  {
    id: "minimax-h3",
    name: "Pika · MiniMax H3",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video", "reference_to_video"],
    durations: [4, 6, 10, 15],
    endFrame: "optional"
  },
  {
    id: "wan-3",
    name: "Pika · Wan 3.0",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video", "reference_to_video"],
    durations: [5, 10, 15],
    endFrame: "optional"
  },
  {
    id: "grok-15",
    name: "Pika · Grok Video 1.5",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_video", "image_to_video"],
    durations: [5, 10],
    endFrame: "none"
  }
];

export const PIKA_MUSIC_MODELS: readonly MusicModel[] = [
  {
    id: "pika/pika-audio/pika-music",
    name: "Pika · Music",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_music"]
  },
  {
    id: "minimax/minimax-music-3.0/text-to-audio",
    name: "Pika · MiniMax Music 3.0",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_music"]
  },
  {
    id: "google/lyria-3-pro/text-to-audio",
    name: "Pika · Lyria 3 Pro",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_music"]
  },
  {
    id: "sonilo/sonilo-v1.1-music/text-to-music",
    name: "Pika · Sonilo v1.1 Music",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_music"]
  }
];

export const PIKA_SOUND_MODELS: readonly SoundModel[] = [
  {
    id: "pika/pika-audio/pika-sfx",
    name: "Pika · Sound Effects",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_sound"]
  },
  {
    id: "elevenlabs/eleven-text-to-sound-v2/sound-effects",
    name: "Pika · ElevenLabs SFX v2",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_sound"]
  },
  {
    id: "google/lyria-2/sound-effects",
    name: "Pika · Lyria 2 SFX",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_sound"]
  },
  {
    id: "sonilo/sonilo-v1.1-sfx/sound-effects",
    name: "Pika · Sonilo v1.1 SFX",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_sound"]
  }
];

export const PIKA_TTS_MODELS: readonly TTSModel[] = [
  {
    id: "pika/pika-audio/pika-speech",
    name: "Pika · Speech",
    provider: PROVIDER_IDS.PIKA,
    voices: ["calm_documentary_narrator"]
  },
  {
    id: "fish-audio/s3-pro/text-to-speech",
    name: "Pika · Fish Audio S3 Pro",
    provider: PROVIDER_IDS.PIKA
  },
  {
    id: "elevenlabs/eleven-v4/text-to-speech",
    name: "Pika · ElevenLabs v4",
    provider: PROVIDER_IDS.PIKA,
    voices: ["darian", "talia", "elara", "baxter", "eldrin", "elowen", "jade", "caleb"]
  },
  {
    id: "elevenlabs/eleven-v4-turbo/text-to-speech",
    name: "Pika · ElevenLabs v4 Turbo",
    provider: PROVIDER_IDS.PIKA,
    voices: ["darian", "talia", "elara", "baxter", "eldrin", "elowen", "jade", "caleb"]
  }
];

export const PIKA_3D_MODELS: readonly Model3D[] = [
  {
    id: "tripo-h35",
    name: "Pika · Tripo H3.5",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_3d", "image_to_3d"],
    outputFormats: ["glb"]
  },
  {
    id: "meshy-75",
    name: "Pika · Meshy 7.5",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_3d", "image_to_3d"],
    outputFormats: ["glb"]
  },
  {
    id: "seed3d",
    name: "Pika · Seed 3D 3.0",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["image_to_3d"],
    outputFormats: ["glb"]
  },
  {
    id: "tripo-h31",
    name: "Pika · Tripo H3.1",
    provider: PROVIDER_IDS.PIKA,
    supportedTasks: ["text_to_3d", "image_to_3d"],
    outputFormats: ["glb"]
  }
];

export interface PikaProviderOptions {
  PIKA_ACCESS_TOKEN?: string;
  _resolveAccessToken?: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}

function cleanArgs(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined && value !== null)
  );
}

const RESPONSE_ENVELOPE_KEYS = ["job", "task", "data", "result", "output"] as const;

function extractJobId(data: Record<string, unknown>, depth = 0): string | null {
  if (depth > 4) return null;
  for (const key of ["job_id", "jobId", "id"]) {
    const val = data[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  for (const envelopeKey of RESPONSE_ENVELOPE_KEYS) {
    const nested = data[envelopeKey];
    if (isJsonRecord(nested)) {
      const found = extractJobId(nested, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function readStatus(data: Record<string, unknown>, depth = 0): string {
  if (depth > 4) return "";
  const direct = data.status ?? data.state;
  if (typeof direct === "string") return direct.toLowerCase();
  for (const envelopeKey of RESPONSE_ENVELOPE_KEYS) {
    const nested = data[envelopeKey];
    if (isJsonRecord(nested)) {
      const found = readStatus(nested, depth + 1);
      if (found) return found;
    }
  }
  return "";
}

function readDirectExplicitError(data: Record<string, unknown>): string | null {
  for (const key of [
    "error",
    "error_message",
    "failure_reason",
    "failure",
    "failureCode",
    "detail",
    "reason"
  ]) {
    const val = data[key];
    if (typeof val === "string" && val.trim()) return val.trim();
    if (isJsonRecord(val)) {
      for (const nestedKey of ["message", "detail", "reason", "error"]) {
        const inner = val[nestedKey];
        if (typeof inner === "string" && inner.trim()) return inner.trim();
      }
    }
  }
  return null;
}

function extractNestedFailedEnvelopeDetail(
  data: Record<string, unknown>,
  depth = 0
): string | null {
  if (depth > 4) return null;
  for (const envelopeKey of RESPONSE_ENVELOPE_KEYS) {
    const nested = data[envelopeKey];
    if (!isJsonRecord(nested)) continue;
    const deeper = extractNestedFailedEnvelopeDetail(nested, depth + 1);
    if (deeper) return deeper;
    const explicit = readDirectExplicitError(nested);
    if (explicit) return explicit;
    const nestedStatus = String(nested.status ?? nested.state ?? "").toLowerCase();
    if (PIKA_TERMINAL_FAILURE_STATUSES.has(nestedStatus)) {
      const msg = nested.message;
      if (typeof msg === "string" && msg.trim()) return msg.trim();
    }
  }
  return null;
}

function extractExplicitError(data: Record<string, unknown>, depth = 0): string | null {
  if (depth > 4) return null;
  // Prefer nested failure envelopes over generic outer fields when a nested
  // envelope carries an explicit error reason.
  for (const envelopeKey of RESPONSE_ENVELOPE_KEYS) {
    const nested = data[envelopeKey];
    if (isJsonRecord(nested)) {
      const found = extractExplicitError(nested, depth + 1);
      if (found) return found;
    }
  }
  return readDirectExplicitError(data);
}

function extractFallbackMessage(data: Record<string, unknown>, depth = 0): string | null {
  if (depth > 4) return null;
  for (const envelopeKey of RESPONSE_ENVELOPE_KEYS) {
    const nested = data[envelopeKey];
    if (isJsonRecord(nested)) {
      const found = extractFallbackMessage(nested, depth + 1);
      if (found) return found;
    }
  }
  const msg = data.message;
  return typeof msg === "string" && msg.trim() ? msg.trim() : null;
}

function readErrorMessage(data: Record<string, unknown>): string {
  return (
    extractNestedFailedEnvelopeDetail(data) ??
    extractExplicitError(data) ??
    extractFallbackMessage(data) ??
    "generation failed"
  );
}

function taggedError(message: string, credential: string | undefined): Error {
  const err = new Error(message);
  setErrorBillingCredential(err, credential);
  return err;
}

function guessAudioMime(contentType: string | null, url: string): string {
  if (contentType && contentType.startsWith("audio/")) return contentType;
  if (url.includes(".wav")) return "audio/wav";
  if (url.includes(".ogg")) return "audio/ogg";
  if (url.includes(".m4a")) return "audio/mp4";
  if (url.includes(".flac")) return "audio/flac";
  return "audio/mpeg";
}

export class PikaProvider extends BaseProvider {
  private readonly client: StreamableHttpMcpClient;
  private readonly pollIntervalMs: number;

  static override requiredSecrets(): string[] {
    return ["PIKA_ACCESS_TOKEN"];
  }

  constructor(options: PikaProviderOptions | Record<string, unknown> = {}) {
    super(PROVIDER_IDS.PIKA);
    const token =
      typeof options.PIKA_ACCESS_TOKEN === "string"
        ? options.PIKA_ACCESS_TOKEN.trim()
        : "";
    const resolveAccessToken =
      typeof options._resolveAccessToken === "function"
        ? (options._resolveAccessToken as () => Promise<string | null>)
        : undefined;
    if (!token && !resolveAccessToken) {
      throw new Error(
        "Pika is not signed in. Connect your Pika account in Settings -> Models & Providers."
      );
    }
    this.pollIntervalMs =
      typeof options.pollIntervalMs === "number" &&
      Number.isFinite(options.pollIntervalMs) &&
      options.pollIntervalMs > 0
        ? options.pollIntervalMs
        : POLL_INTERVAL_MS;
    this.client = new StreamableHttpMcpClient({
      url: PIKA_MCP_URL,
      accessToken: token || undefined,
      getAccessToken: resolveAccessToken,
      providerName: "Pika",
      fetchImpl:
        typeof options.fetchImpl === "function"
          ? (options.fetchImpl as typeof fetch)
          : undefined
    });
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_image",
      "image_to_image",
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "video_to_video",
      "text_to_music",
      "text_to_sound",
      "text_to_speech",
      "text_to_3d",
      "image_to_3d"
    ];
  }

  override getCapabilities(): ProviderCapability[] {
    return [...this.declaredCapabilities()];
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("pika does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("pika does not support chat generation");
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return [...PIKA_IMAGE_MODELS];
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [...PIKA_VIDEO_MODELS];
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return [...PIKA_MUSIC_MODELS];
  }

  override async getAvailableSoundModels(): Promise<SoundModel[]> {
    return [...PIKA_SOUND_MODELS];
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return [...PIKA_TTS_MODELS];
  }

  override async getAvailable3DModels(): Promise<Model3D[]> {
    return [...PIKA_3D_MODELS];
  }

  private async uploadFile(
    bytes: Uint8Array,
    contentType: string,
    ext: string,
    signal?: AbortSignal
  ): Promise<string> {
    const filename = `nodetool-${randomUUID().slice(0, 8)}.${ext}`;
    if (bytes.byteLength <= INLINE_UPLOAD_MAX_BYTES) {
      const res = await this.client.callJson(
        "upload_media_bytes",
        {
          filename,
          content_type: contentType,
          data: Buffer.from(bytes).toString("base64"),
          save: false
        },
        signal
      );
      const url = extractHttpsUrl(res, ["media_url", "mediaUrl", "url"]);
      if (url) return url;
    }

    const { data: prep, credentialUsed } = await this.client.callJsonWithMeta(
      "prepare_upload",
      {
        filename,
        content_type: contentType,
        size_bytes: bytes.byteLength
      },
      signal
    );
    const uploadUrl = extractHttpsUrl(prep, ["upload_url", "uploadUrl", "put_url", "putUrl"]);
    if (!uploadUrl) {
      throw taggedError("Pika prepare_upload returned no upload URL", credentialUsed);
    }
    let putRes: Response;
    try {
      putRes = await safeFetch(
        uploadUrl,
        {
          method: "PUT",
          headers: { "content-type": contentType },
          body: Uint8Array.from(bytes),
          signal
        },
        0
      );
    } catch (err) {
      setErrorBillingCredential(err, credentialUsed);
      throw err;
    }
    if (!putRes.ok) {
      const err = Object.assign(
        new Error(`Pika media upload failed with HTTP ${putRes.status}`),
        { status: putRes.status }
      );
      setErrorBillingCredential(err, credentialUsed);
      throw err;
    }
    const mediaUrl = extractHttpsUrl(prep, ["media_url", "mediaUrl", "asset_url", "url"]);
    if (!mediaUrl) {
      throw taggedError("Pika prepare_upload returned no media URL", credentialUsed);
    }
    return mediaUrl;
  }

  private uploadImage(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
    const mime = sniffImageMime(bytes) ?? "image/png";
    const ext = mime.split("/")[1] || "png";
    return this.uploadFile(bytes, mime, ext, signal);
  }

  private async submitAndDownload(
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutSeconds?: number | null
  ): Promise<{ bytes: Uint8Array; contentType: string | null; url: string }> {
    // Submit once with a fresh request_id so retries never spend credits twice.
    const { data: submitted, credentialUsed: submitCred } =
      await this.client.callJsonWithMeta(
        tool,
        cleanArgs({ ...args, request_id: randomUUID() }),
        signal
      );
    const jobId = extractJobId(submitted);
    if (jobId) {
      await recordGenerationReceiptAsync({ provider_request_id: jobId });
    }

    const initialStatus = readStatus(submitted);
    if (PIKA_TERMINAL_FAILURE_STATUSES.has(initialStatus)) {
      throw taggedError(
        `Pika ${tool} failed: ${readErrorMessage(submitted)}`,
        submitCred
      );
    }
    const pollTimeoutMs =
      timeoutSeconds && timeoutSeconds > 0
        ? timeoutSeconds * 1000
        : DEFAULT_POLL_TIMEOUT_MS;
    const isImmediateSuccess =
      PIKA_TERMINAL_SUCCESS_STATUSES.has(initialStatus) ||
      (!jobId && initialStatus === "");
    if (isImmediateSuccess) {
      const immediateUrl = extractHttpsUrl(submitted);
      if (immediateUrl) {
        const dlDeadline = createDeadlineSignal(
          pollTimeoutMs,
          signal,
          `Pika ${tool} timed out before downloading output`
        );
        try {
          const downloaded = await downloadMcpMedia(
            immediateUrl,
            "Pika",
            dlDeadline.signal
          );
          return { ...downloaded, url: immediateUrl };
        } catch (err) {
          if (dlDeadline.didTimeout()) {
            throw taggedError(
              `Pika ${tool} timed out before downloading output`,
              submitCred
            );
          }
          setErrorBillingCredential(err, submitCred);
          throw err;
        } finally {
          dlDeadline.dispose();
        }
      }
      if (PIKA_TERMINAL_SUCCESS_STATUSES.has(initialStatus)) {
        throw taggedError(
          `Pika ${tool} completed without an output URL`,
          submitCred
        );
      }
    }
    if (!jobId) {
      throw taggedError(
        `Pika ${tool} returned neither a job_id nor an output URL`,
        submitCred
      );
    }

    const timeoutMessage = `Pika job ${jobId} timed out before completing`;
    const deadline = createDeadlineSignal(pollTimeoutMs, signal, timeoutMessage);

    try {
      while (!deadline.signal.aborted && deadline.remainingMs() > 0) {
        deadline.signal.throwIfAborted();
        const remainingSec = Math.max(
          0,
          Math.min(20, Math.floor(deadline.remainingMs() / 1000))
        );
        const { data: state, credentialUsed: pollCred } =
          await this.client.callJsonWithMeta(
            "get_job",
            { job_id: jobId, wait_s: remainingSec },
            { signal: deadline.signal, idempotent: true }
          );
        const status = readStatus(state);
        if (PIKA_TERMINAL_FAILURE_STATUSES.has(status)) {
          throw taggedError(
            `Pika job ${jobId} ${status}: ${readErrorMessage(state)}`,
            submitCred ?? pollCred
          );
        }
        if (PIKA_TERMINAL_SUCCESS_STATUSES.has(status)) {
          const outputUrl = extractHttpsUrl(state);
          if (!outputUrl) {
            throw taggedError(
              `Pika job ${jobId} completed without an output URL`,
              submitCred ?? pollCred
            );
          }
          try {
            const downloaded = await downloadMcpMedia(
              outputUrl,
              "Pika",
              deadline.signal
            );
            return { ...downloaded, url: outputUrl };
          } catch (err) {
            if (!deadline.didTimeout()) {
              setErrorBillingCredential(err, submitCred ?? pollCred);
            }
            throw err;
          }
        }
        const waitMs = Math.min(this.pollIntervalMs, deadline.remainingMs());
        if (waitMs <= 0) break;
        await sleep(waitMs, deadline.signal);
      }
    } catch (err) {
      if (deadline.didTimeout()) {
        throw taggedError(timeoutMessage, submitCred);
      }
      throw err;
    } finally {
      deadline.dispose();
    }

    signal?.throwIfAborted();
    throw taggedError(timeoutMessage, submitCred);
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const modelId = params.model.id;
    const prompt = [
      params.prompt,
      params.negativePrompt ? `Avoid: ${params.negativePrompt}` : ""
    ]
      .filter(Boolean)
      .join("\n");
    const args: Record<string, unknown> = {
      model: modelId,
      aspect_ratio: params.aspectRatio ?? undefined,
      background: params.background ?? undefined,
      thinking_level: params.thinkingLevel ?? undefined
    };
    if (modelId === "ideogram-4") {
      args.text_prompt = prompt;
    } else {
      args.prompt = prompt;
    }
    if (params.resolution) {
      if (SIZE_TIER_IMAGE_MODELS.has(modelId)) {
        args.size = params.resolution;
      } else {
        args.resolution = params.resolution;
      }
    }
    if (params.quality && QUALITY_IMAGE_MODELS.has(modelId)) {
      args.quality = params.quality;
    }
    const { bytes } = await this.submitAndDownload(
      "create_image",
      args,
      params.signal
    );
    return bytes;
  }

  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    if (images.length === 0) {
      throw new Error("Pika image-to-image requires at least one source image");
    }
    const urls = await Promise.all(
      images.map((bytes) => this.uploadImage(bytes, params.signal))
    );
    const { bytes } = await this.submitAndDownload(
      "edit_image",
      {
        model: params.model.id,
        image_url: urls[0],
        reference_urls: urls.length > 1 ? urls.slice(1) : undefined,
        instructions: params.prompt,
        resolution: params.resolution ?? undefined,
        quality: params.quality ?? undefined,
        background: params.background ?? undefined
      },
      params.signal
    );
    return bytes;
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    const { bytes } = await this.submitAndDownload(
      "create_video",
      {
        model: params.model.id,
        prompt: params.prompt,
        duration: params.durationSeconds ?? undefined,
        resolution: params.resolution ?? undefined,
        aspect_ratio: params.aspectRatio ?? undefined
      },
      params.signal,
      params.timeoutSeconds
    );
    return bytes;
  }

  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    const [imageUrl, endImageUrl] = await Promise.all([
      this.uploadImage(image, params.signal),
      params.endImage?.length
        ? this.uploadImage(params.endImage, params.signal)
        : Promise.resolve(undefined)
    ]);
    const { bytes } = await this.submitAndDownload(
      "create_video",
      {
        model: params.model.id,
        prompt: params.prompt ?? undefined,
        image_url: imageUrl,
        end_image_url: endImageUrl,
        duration: params.durationSeconds ?? undefined,
        resolution: params.resolution ?? undefined,
        aspect_ratio: params.aspectRatio ?? undefined
      },
      params.signal,
      params.timeoutSeconds
    );
    return bytes;
  }

  override async referenceToVideo(
    inputs: ReferenceToVideoInputs,
    params: ReferenceToVideoParams
  ): Promise<Uint8Array> {
    const [imageUrls, videoUrls, audioUrls] = await Promise.all([
      Promise.all(inputs.images.map((img) => this.uploadImage(img, params.signal))),
      Promise.all(
        inputs.videos.map((vid) =>
          this.uploadFile(vid, "video/mp4", "mp4", params.signal)
        )
      ),
      Promise.all(
        (inputs.audios ?? []).map((aud) =>
          this.uploadFile(aud, "audio/mpeg", "mp3", params.signal)
        )
      )
    ]);
    const { bytes } = await this.submitAndDownload(
      "create_video",
      {
        model: params.model.id,
        prompt: params.prompt,
        image_urls: imageUrls.length > 0 ? imageUrls : undefined,
        video_urls: videoUrls.length > 0 ? videoUrls : undefined,
        audio_urls: audioUrls.length > 0 ? audioUrls : undefined,
        duration: params.durationSeconds ?? undefined,
        resolution: params.resolution ?? undefined,
        aspect_ratio: params.aspectRatio ?? undefined
      },
      params.signal,
      params.timeoutSeconds
    );
    return bytes;
  }

  override async videoToVideo(
    video: Uint8Array,
    params: VideoToVideoParams
  ): Promise<Uint8Array> {
    const [videoUrl, imageUrls] = await Promise.all([
      this.uploadFile(video, "video/mp4", "mp4", params.signal),
      Promise.all(
        (params.referenceImages ?? []).map((img) =>
          this.uploadImage(img, params.signal)
        )
      )
    ]);
    const { bytes } = await this.submitAndDownload(
      "edit_video",
      {
        model: params.model.id,
        prompt: params.prompt ?? "Edit video",
        video_urls: [videoUrl],
        image_urls: imageUrls.length > 0 ? imageUrls : undefined,
        duration: params.durationSeconds ?? undefined,
        resolution: params.resolution ?? undefined
      },
      params.signal
    );
    return bytes;
  }

  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    const args: Record<string, unknown> = {
      model: modelId,
      prompt: params.prompt,
      duration: params.durationSeconds ?? undefined
    };
    if (params.lyrics) {
      args.lyrics = params.lyrics;
    } else if (modelId === "minimax/minimax-music-3.0/text-to-audio") {
      args.is_instrumental = true;
    }
    const { bytes, contentType, url } = await this.submitAndDownload(
      "create_audio",
      args,
      params.signal,
      params.timeoutSeconds
    );
    return { data: bytes, mimeType: guessAudioMime(contentType, url) };
  }

  override async textToSound(
    params: TextToSoundParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    const isElevenLabs =
      modelId === "elevenlabs/eleven-text-to-sound-v2/sound-effects";
    const args: Record<string, unknown> = isElevenLabs
      ? {
          model: modelId,
          text: params.prompt,
          duration_seconds: params.durationSeconds ?? undefined
        }
      : {
          model: modelId,
          prompt: params.prompt,
          duration: params.durationSeconds ?? undefined
        };
    const { bytes, contentType, url } = await this.submitAndDownload(
      "create_audio",
      args,
      params.signal,
      params.timeoutSeconds
    );
    return { data: bytes, mimeType: guessAudioMime(contentType, url) };
  }

  override async textToSpeechEncoded(
    args: TextToSpeechParams
  ): Promise<EncodedAudioResult> {
    const modelId = args.model || "pika/pika-audio/pika-speech";
    const payload: Record<string, unknown> = { model: modelId };
    if (modelId === "pika/pika-audio/pika-speech") {
      payload.script = args.text;
      if (args.voice) payload.voice_preset = args.voice;
    } else if (modelId.startsWith("elevenlabs/")) {
      payload.text = args.text;
      if (args.voice) {
        if (modelId.includes("multilingual-v2")) {
          payload.voice_id = args.voice;
        } else {
          payload.stock_voice = args.voice;
        }
      }
    } else if (modelId.startsWith("fish-audio/")) {
      payload.text = args.text;
      if (args.voice) payload.reference_id = args.voice;
    } else {
      payload.prompt = args.text;
      if (args.voice) payload.voice = args.voice;
    }
    const { bytes, contentType, url } = await this.submitAndDownload(
      "create_speech",
      payload,
      args.signal
    );
    return { data: bytes, mimeType: guessAudioMime(contentType, url) };
  }

  override async textTo3D(params: TextTo3DParams): Promise<Uint8Array> {
    const { bytes } = await this.submitAndDownload(
      "create_3d",
      {
        model: params.model.id,
        prompt: params.prompt
      },
      undefined,
      params.timeoutSeconds
    );
    return bytes;
  }

  override async imageTo3D(
    image: Uint8Array,
    params: ImageTo3DParams
  ): Promise<Uint8Array> {
    const imageUrl = await this.uploadImage(image);
    const { bytes } = await this.submitAndDownload(
      "create_3d",
      {
        model: params.model.id,
        image_url: imageUrl
      },
      undefined,
      params.timeoutSeconds
    );
    return bytes;
  }
}
