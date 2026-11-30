/**
 * Unified provider for ElevenLabs text-to-speech and music.
 *
 * Surfaces ElevenLabs voices/models in the unified TTS picker and generates
 * speech via the REST API. Chat / LLM generation is not supported.
 *
 * Music (https://elevenlabs.io/docs/api-reference/music/compose):
 * `textToMusic` posts `/v1/music`. `musicExtend` and `musicInpaint` upload the
 * source with `/v1/music/upload`, then compose a v2 `composition_plan` whose
 * audio-reference chunks keep the untouched parts of the upload and whose
 * generation chunks write the new part. `separateStems` posts
 * `/v1/music/stem-separation` and unpacks the ZIP it returns.
 *
 * - `textToSpeech()` requests raw `pcm_24000` and yields Int16 samples (the
 *   streaming path used by the unified TTS node and realtime callers).
 * - `textToSpeechEncoded()` requests `mp3_44100_128` and returns the encoded
 *   bytes (the path used by chat audio / media tools).
 */

import { createLogger } from "@nodetool-ai/config";
import {
  BaseProvider,
  type EndpointCallRequest,
  type EndpointCallResult,
  type MediaUpload,
  type ProviderCapability
} from "./base-provider.js";
import { unzipSync } from "fflate";
import { recordGenerationReceipt } from "../generation-receipt.js";
import { probeDurationSec } from "../media/probe.js";
import { sniffAudioMime } from "./audio-mime.js";
import type {
  AudioStem,
  EncodedAudioResult,
  Message,
  MusicExtendParams,
  MusicInpaintParams,
  MusicModel,
  MusicSourceParams,
  StemSeparationParams,
  StemSeparationResult,
  StreamingAudioChunk,
  TextToMusicParams,
  TTSModel
} from "./types.js";

const log = createLogger("nodetool.runtime.providers.elevenlabs");

const ELEVENLABS_API_BASE = "https://api.elevenlabs.io/v1";

/** Built-in ElevenLabs voices (name → voice id). */
const VOICE_ID_MAP: Record<string, string> = {
  Aria: "9BWtsMINqrJLrRacOk9x",
  Roger: "CwhRBWXzGAHq8TQ4Fs17",
  Sarah: "EXAVITQu4vr4xnSDxMaL",
  Laura: "FGY2WhTYpPnrIDTdsKH5",
  Charlie: "IKne3meq5aSn9XLyUdCD",
  George: "JBFqnCBsd6RMkjVDRZzb",
  Callum: "N2lVS1w4EtoT3dr4eOWO",
  River: "SAz9YHcvj6GT2YYXdXww",
  Liam: "TX3LPaxmHKxFdv7VOQHJ",
  Charlotte: "XB0fDUnXU5powFXDhCwa",
  Alice: "Xb7hH8MSUJpSbSDYk0k2",
  Will: "bIHbv24MWmeRgasZH58o",
  Jessica: "cgSgspJ2msm6clMCkdW9",
  Eric: "cjVigY5qzO86Huf0OWal",
  Chris: "iP95p4xoKVk53GoZ742B",
  Brian: "nPczCjzI2devNBz1zQrb",
  Daniel: "onwK4e9ZLuTAKqWW03F9",
  Lily: "pFZP5JQG7iQjIQuC4Bku",
  Bill: "pqHfZKP75CvOlQylNhV4"
};

const VOICE_NAMES = Object.keys(VOICE_ID_MAP);

/** Available TTS models (id → display name). */
const MODELS: Array<{ id: string; name: string }> = [
  { id: "eleven_v3", name: "Eleven v3" },
  { id: "eleven_multilingual_v2", name: "Multilingual v2" },
  { id: "eleven_turbo_v2_5", name: "Turbo v2.5" },
  { id: "eleven_flash_v2_5", name: "Flash v2.5" },
  { id: "eleven_turbo_v2", name: "Turbo v2" },
  { id: "eleven_flash_v2", name: "Flash v2" },
  { id: "eleven_monolingual_v1", name: "Monolingual v1" },
  { id: "eleven_multilingual_v1", name: "Multilingual v1" }
];

const SAMPLE_RATE = 24000;

/** `model_id` values `/v1/music` accepts. */
const MUSIC_MODELS: Array<{ id: string; name: string }> = [
  { id: "music_v2_5", name: "Eleven Music v2.5" },
  { id: "music_v2", name: "Eleven Music v2" },
  { id: "music_v1", name: "Eleven Music v1" }
];

/**
 * The stem separator has no `model_id`. This id stands for the endpoint in the
 * music model list, tagged so no text-to-music picker offers it.
 */
export const ELEVENLABS_STEM_SEPARATION_MODEL = "music_stem_separation";

/** Bounds `/v1/music` puts on `music_length_ms` and on a plan chunk. */
const MUSIC_MIN_MS = 3000;
const MUSIC_MAX_MS = 600000;
const CHUNK_MAX_MS = 120000;

/** Map an audio format hint to the closest `output_format` value. */
function musicOutputFormat(hint?: string | null): string | undefined {
  const fmt = hint?.toLowerCase();
  if (!fmt) return undefined;
  if (fmt === "wav" || fmt === "pcm") return "pcm_44100";
  if (fmt === "opus" || fmt === "ogg") return "opus_48000_128";
  if (fmt === "mp3" || fmt === "mpeg") return "mp3_44100_192";
  return undefined;
}

/** A plan chunk that keeps `[startMs, endMs)` of an uploaded song. */
function audioRefChunk(songId: string, startMs: number, endMs: number) {
  return { song_id: songId, range: { start_ms: startMs, end_ms: endMs } };
}

/**
 * Plan chunks that write `durationMs` of new music, split at the per-chunk
 * limit. Lyrics go with the first chunk.
 */
function generationChunks(
  durationMs: number,
  params: MusicSourceParams
): Array<Record<string, unknown>> {
  const style = params.prompt?.trim();
  const chunks: Array<Record<string, unknown>> = [];
  let remaining = Math.max(MUSIC_MIN_MS, Math.round(durationMs));
  let first = true;
  while (remaining > 0) {
    let length = Math.min(remaining, CHUNK_MAX_MS);
    // Never leave a tail shorter than the minimum chunk.
    if (remaining - length > 0 && remaining - length < MUSIC_MIN_MS) {
      length = remaining - MUSIC_MIN_MS;
    }
    // `text` is required. A chunk without lyrics carries the style as a
    // `{direction}`, which the API reads as an instruction, not as words.
    const lyrics = first ? params.lyrics?.trim() : undefined;
    const text = lyrics || `{${style || "instrumental"}}`;
    chunks.push({
      text,
      duration_ms: length,
      positive_styles: style ? [style] : []
    });
    remaining -= length;
    first = false;
  }
  return chunks;
}

interface ElevenLabsProviderOptions {
  fetchFn?: typeof fetch;
}

/** A multipart file field: the bytes with their type and file name. */
type MediaPart = Pick<MediaUpload, "bytes" | "mimeType" | "filename">;

/** Put a synchronous call's vendor request id on the generation receipt. */
function recordRequestId(requestId: string | null): string | null {
  if (requestId) recordGenerationReceipt({ provider_request_id: requestId });
  return requestId;
}

function isMediaPart(value: unknown): value is MediaPart {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.bytes instanceof Uint8Array && typeof record.mimeType === "string";
}

export class ElevenLabsProvider extends BaseProvider {
  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_speech",
      "text_to_music",
      "music_extend",
      "music_inpaint",
      "stem_separation"
    ];
  }

  static requiredSecrets(): string[] {
    return ["ELEVENLABS_API_KEY"];
  }

  readonly apiKey: string;
  private readonly _fetch: typeof fetch;

  constructor(
    secrets: { ELEVENLABS_API_KEY?: string },
    options: ElevenLabsProviderOptions = {}
  ) {
    super("elevenlabs");
    const apiKey = secrets.ELEVENLABS_API_KEY;
    if (!apiKey) {
      throw new Error("ELEVENLABS_API_KEY is required");
    }
    this.apiKey = apiKey;
    this._fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  getContainerEnv() {
    return { ELEVENLABS_API_KEY: this.apiKey };
  }

  generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("elevenlabs does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): ReturnType<BaseProvider["generateMessages"]> {
    throw new Error("elevenlabs does not support chat generation");
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return MODELS.map((m) => ({
      id: m.id,
      name: m.name,
      provider: "elevenlabs",
      voices: VOICE_NAMES
    }));
  }

  /**
   * Music models. Every `/v1/music` model composes from a prompt. Extending and
   * inpainting use v2 plan chunks, so only v2 and v2.5 list those tasks.
   */
  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    const models: MusicModel[] = MUSIC_MODELS.map((m) => ({
      id: m.id,
      name: m.name,
      provider: "elevenlabs",
      supportedTasks:
        m.id === "music_v1"
          ? ["text_to_music"]
          : ["text_to_music", "music_extend", "music_inpaint"]
    }));
    models.push({
      id: ELEVENLABS_STEM_SEPARATION_MODEL,
      name: "Eleven Music Stem Separation",
      provider: "elevenlabs",
      supportedTasks: ["stem_separation"]
    });
    return models;
  }

  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    if (!params.prompt) throw new Error("prompt must not be empty");
    const model = params.model.id || "music_v1";
    if (model === ELEVENLABS_STEM_SEPARATION_MODEL) {
      throw new Error(`${model} separates stems and cannot compose music`);
    }
    // `prompt` and `seed` are mutually exclusive on /v1/music, and lyrics have
    // no field of their own outside a plan, so they join the prompt.
    const prompt = params.lyrics?.trim()
      ? `${params.prompt}\n\nLyrics:\n${params.lyrics.trim()}`
      : params.prompt;
    const body: Record<string, unknown> = { prompt, model_id: model };
    if (params.durationSeconds != null) {
      body.music_length_ms = Math.min(
        MUSIC_MAX_MS,
        Math.max(MUSIC_MIN_MS, Math.round(params.durationSeconds * 1000))
      );
    }
    return this.compose(body, params.audioFormat, params.signal);
  }

  override async musicExtend(
    source: Uint8Array,
    params: MusicExtendParams
  ): Promise<EncodedAudioResult> {
    const model = this.planModel(params.model.id, "musicExtend");
    const before = params.extendBeforeSeconds ?? 0;
    const after =
      params.extendAfterSeconds ?? (before > 0 ? 0 : 30);
    if (before <= 0 && after <= 0) {
      throw new Error("musicExtend needs extendAfterSeconds or extendBeforeSeconds");
    }
    const totalMs = await this.sourceDurationMs(source, params.signal);
    const keepEndMs =
      params.continueAtSeconds != null
        ? Math.min(totalMs, Math.max(0, Math.round(params.continueAtSeconds * 1000)))
        : totalMs;
    const songId = await this.uploadSong(source, params.sourceMimeType, params.signal);
    const chunks: Array<Record<string, unknown>> = [];
    if (before > 0) chunks.push(...generationChunks(before * 1000, params));
    if (keepEndMs > 0) chunks.push(audioRefChunk(songId, 0, keepEndMs));
    if (after > 0) chunks.push(...generationChunks(after * 1000, params));
    return this.compose(
      { composition_plan: { chunks }, model_id: model, ...this.seedField(params) },
      params.audioFormat,
      params.signal
    );
  }

  override async musicInpaint(
    source: Uint8Array,
    params: MusicInpaintParams
  ): Promise<EncodedAudioResult> {
    const mode = params.mode ?? "replace";
    if (mode !== "replace") {
      throw new Error(`ElevenLabs music supports inpaint mode "replace" only, not "${mode}"`);
    }
    const model = this.planModel(params.model.id, "musicInpaint");
    const totalMs = await this.sourceDurationMs(source, params.signal);
    const startMs = Math.max(0, Math.round((params.startSeconds ?? 0) * 1000));
    const endMs = Math.min(
      totalMs,
      Math.round((params.endSeconds ?? totalMs / 1000) * 1000)
    );
    if (endMs - startMs < MUSIC_MIN_MS) {
      throw new Error(
        `ElevenLabs inpaint window must be at least ${MUSIC_MIN_MS / 1000} seconds`
      );
    }
    const songId = await this.uploadSong(source, params.sourceMimeType, params.signal);
    const chunks: Array<Record<string, unknown>> = [];
    if (startMs > 0) chunks.push(audioRefChunk(songId, 0, startMs));
    chunks.push(...generationChunks(endMs - startMs, params));
    if (endMs < totalMs) chunks.push(audioRefChunk(songId, endMs, totalMs));
    return this.compose(
      { composition_plan: { chunks }, model_id: model, ...this.seedField(params) },
      params.audioFormat,
      params.signal
    );
  }

  override async separateStems(
    source: Uint8Array,
    params: StemSeparationParams
  ): Promise<StemSeparationResult> {
    const form = new FormData();
    const mimeType = params.sourceMimeType || sniffAudioMime(source);
    form.append("file", new Blob([new Uint8Array(source)], { type: mimeType }), "source");
    let url = `${ELEVENLABS_API_BASE}/music/stem-separation`;
    const format = musicOutputFormat(params.audioFormat);
    if (format) url += `?output_format=${format}`;
    const response = await this.postEndpoint(
      url,
      { "xi-api-key": this.apiKey },
      form,
      params.signal
    );
    recordRequestId(response.headers.get("request-id"));
    const zip = new Uint8Array(await response.arrayBuffer());
    const stems: AudioStem[] = [];
    for (const [path, data] of Object.entries(unzipSync(zip))) {
      if (path.endsWith("/") || data.byteLength === 0) continue;
      const file = path.split("/").pop() ?? path;
      stems.push({
        name: file.replace(/\.[^.]+$/, ""),
        data,
        mimeType: sniffAudioMime(data)
      });
    }
    if (stems.length === 0) {
      throw new Error("ElevenLabs stem separation returned no stems");
    }
    return { stems };
  }

  /** The model for a plan-based edit; only v2 models take plan chunks. */
  private planModel(id: string, task: string): string {
    const model = id || "music_v2";
    if (model !== "music_v2" && model !== "music_v2_5") {
      throw new Error(`ElevenLabs ${task} needs music_v2 or music_v2_5, got ${model}`);
    }
    return model;
  }

  private seedField(params: MusicSourceParams): Record<string, number> {
    return params.seed != null && params.seed >= 0
      ? { seed: Math.trunc(params.seed) }
      : {};
  }

  private async sourceDurationMs(
    source: Uint8Array,
    signal?: AbortSignal
  ): Promise<number> {
    const seconds = await probeDurationSec(source, { signal });
    if (seconds == null || !(seconds > 0)) {
      throw new Error("Could not read the source audio's duration");
    }
    return Math.round(seconds * 1000);
  }

  /** Upload a song for later plan references and return its `song_id`. */
  private async uploadSong(
    source: Uint8Array,
    mimeType: string | null | undefined,
    signal?: AbortSignal
  ): Promise<string> {
    const form = new FormData();
    const type = mimeType || sniffAudioMime(source);
    form.append("file", new Blob([new Uint8Array(source)], { type }), "source");
    const response = await this.postEndpoint(
      `${ELEVENLABS_API_BASE}/music/upload`,
      { "xi-api-key": this.apiKey },
      form,
      signal
    );
    const body: unknown = await response.json();
    const songId =
      body !== null && typeof body === "object"
        ? (body as Record<string, unknown>).song_id
        : undefined;
    if (typeof songId !== "string" || !songId) {
      throw new Error("ElevenLabs music upload returned no song_id");
    }
    return songId;
  }

  /** POST `/v1/music` and return the audio it answers with. */
  private async compose(
    body: Record<string, unknown>,
    audioFormat: string | null | undefined,
    signal?: AbortSignal
  ): Promise<EncodedAudioResult> {
    let url = `${ELEVENLABS_API_BASE}/music`;
    const format = musicOutputFormat(audioFormat);
    if (format) url += `?output_format=${format}`;
    log.debug("ElevenLabs music", { model: body.model_id });
    const response = await this.postEndpoint(
      url,
      { "xi-api-key": this.apiKey, "Content-Type": "application/json" },
      JSON.stringify(body),
      signal
    );
    recordRequestId(response.headers.get("request-id"));
    const data = new Uint8Array(await response.arrayBuffer());
    return { data, mimeType: sniffAudioMime(data) };
  }

  /** Resolve a voice name ("Aria") or raw voice id to a voice id. */
  private resolveVoiceId(voice?: string): string {
    if (!voice) return VOICE_ID_MAP.Aria;
    return VOICE_ID_MAP[voice] ?? voice;
  }

  private async requestSpeech(
    args: { text: string; model: string; voice?: string; speed?: number },
    outputFormat: string
  ): Promise<Uint8Array> {
    const voiceId = this.resolveVoiceId(args.voice);
    const url =
      `${ELEVENLABS_API_BASE}/text-to-speech/${voiceId}` +
      `?output_format=${outputFormat}`;
    const body: Record<string, unknown> = {
      text: args.text,
      model_id: args.model
    };
    // ElevenLabs applies playback speed via voice_settings.speed (0.7–1.2).
    // Forward it when the caller asked for a non-default tempo — omitting it
    // silently discarded the request.
    if (args.speed != null && args.speed !== 1.0) {
      body.voice_settings = { speed: Math.max(0.7, Math.min(1.2, args.speed)) };
    }
    const response = await this._fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": this.apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`ElevenLabs TTS failed: ${response.status} ${detail}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  override supportsEndpointCalls(): boolean {
    return true;
  }

  /**
   * Call one ElevenLabs REST endpoint. `route` selects the family:
   *
   * - `text-to-speech`: POST `/text-to-speech/{voice_id}`. `input.voice_id`
   *   fills the path and an optional `input.output_format` the query. The
   *   rest of `input` is the JSON body, with `model_id` defaulting to
   *   `model`. The output is the audio as `{ data, mimeType }`.
   * - `speech-to-text`: POST `/speech-to-text` as multipart form data. Each
   *   `input` entry is one form field in order. A `{ bytes, mimeType,
   *   filename }` value is sent as a file part, any other scalar as its
   *   string. The output is the transcription JSON.
   *
   * ElevenLabs reads media from the request itself, so there is no upload
   * step: `uploadMedia` keeps the base default.
   */
  override async callEndpoint(
    req: EndpointCallRequest
  ): Promise<EndpointCallResult> {
    if (req.route === "text-to-speech") {
      return this.callTextToSpeech(req);
    }
    if (req.route === "speech-to-text") {
      return this.callSpeechToText(req);
    }
    throw new Error(
      `elevenlabs endpoint route must be "text-to-speech" or "speech-to-text", got ${req.route === undefined ? "none" : `"${req.route}"`}`
    );
  }

  private async callTextToSpeech(
    req: EndpointCallRequest
  ): Promise<EndpointCallResult> {
    const { voice_id: voiceId, output_format: outputFormat, ...rest } =
      req.input;
    if (typeof voiceId !== "string" || !voiceId) {
      throw new Error("elevenlabs text-to-speech needs input.voice_id");
    }
    const body = { ...rest };
    if (body.model_id === undefined) body.model_id = req.model;
    let url = `${ELEVENLABS_API_BASE}/text-to-speech/${encodeURIComponent(voiceId)}`;
    if (outputFormat !== undefined) {
      url += `?output_format=${encodeURIComponent(String(outputFormat))}`;
    }
    const response = await this.postEndpoint(
      url,
      {
        "xi-api-key": this.apiKey,
        "Content-Type": "application/json"
      },
      JSON.stringify(body),
      req.signal
    );
    const data = new Uint8Array(await response.arrayBuffer());
    return {
      output: {
        data,
        mimeType: response.headers.get("content-type") || "audio/mpeg"
      },
      requestId: recordRequestId(response.headers.get("request-id"))
    };
  }

  private async callSpeechToText(
    req: EndpointCallRequest
  ): Promise<EndpointCallResult> {
    const form = new FormData();
    for (const [name, value] of Object.entries(req.input)) {
      if (value === undefined || value === null) continue;
      if (isMediaPart(value)) {
        form.append(
          name,
          new Blob([new Uint8Array(value.bytes)], { type: value.mimeType }),
          value.filename ?? name
        );
      } else if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        form.append(name, String(value));
      } else {
        throw new Error(
          `elevenlabs speech-to-text field "${name}" must be a string, number, boolean or file part`
        );
      }
    }
    const response = await this.postEndpoint(
      `${ELEVENLABS_API_BASE}/speech-to-text`,
      { "xi-api-key": this.apiKey },
      form,
      req.signal
    );
    const output: unknown = await response.json();
    const transcriptionId =
      output !== null && typeof output === "object"
        ? (output as Record<string, unknown>).transcription_id
        : undefined;
    return {
      output,
      requestId: recordRequestId(
        typeof transcriptionId === "string"
          ? transcriptionId
          : response.headers.get("request-id")
      )
    };
  }

  /** POST and return the response, or throw with the vendor's error text. */
  private async postEndpoint(
    url: string,
    headers: Record<string, string>,
    body: string | FormData,
    signal: AbortSignal | undefined
  ): Promise<Response> {
    const init: RequestInit = { method: "POST", headers, body };
    if (signal) init.signal = signal;
    const response = await this._fetch(url, init);
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`ElevenLabs API error: ${errorText}`);
    }
    return response;
  }

  override async *textToSpeech(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    audioFormat?: string;
  }): AsyncGenerator<StreamingAudioChunk> {
    if (!args.text) throw new Error("text must not be empty");
    log.debug("ElevenLabs textToSpeech", { model: args.model });
    const bytes = await this.requestSpeech(args, `pcm_${SAMPLE_RATE}`);
    // ElevenLabs `pcm_24000` is raw little-endian PCM16, no header.
    const samples = new Int16Array(
      bytes.buffer,
      bytes.byteOffset,
      Math.floor(bytes.byteLength / 2)
    );
    yield { samples, sampleRate: SAMPLE_RATE };
  }

  override async textToSpeechEncoded(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    audioFormat?: string;
  }): Promise<EncodedAudioResult | null> {
    if (!args.text) throw new Error("text must not be empty");
    log.debug("ElevenLabs textToSpeechEncoded", { model: args.model });
    const fmt = (args.audioFormat ?? "mp3").toLowerCase();
    if (fmt !== "mp3" && fmt !== "mpeg") {
      // This encoded path only produces MP3. For any other requested format
      // (pcm/wav/flac/…) defer to the streaming PCM path instead of silently
      // handing back MP3 bytes mislabeled as the requested format.
      return null;
    }
    const bytes = await this.requestSpeech(args, "mp3_44100_128");
    return { data: bytes, mimeType: "audio/mpeg" };
  }
}
