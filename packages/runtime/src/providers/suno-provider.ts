/**
 * Suno (`suno.com`) provider through Suno's official MCP server
 * (`https://api.suno.com/mcp`). The user signs in to their Suno account once
 * (Settings > Providers > Suno); requests run on that account's plan credits
 * and every result lands in the user's Suno library.
 *
 * Tasks and the MCP tools behind them:
 * - `text_to_music`: `audio-create` (custom mode with style and lyrics, or
 *   simple mode from a description)
 * - `text_to_sound`: `sounds-create` (one-shots and loops)
 * - `text_to_speech`: `speech-create` (a script read verbatim, with a tone)
 * - `music_cover`: `audio-covers-create`
 * - `music_extend`: `audio-extensions-create`, then `audio-full-song`
 * - `stem_separation`: `audio-stems-create` and `audio-stems-retrieve`
 *
 * Every generation makes two takes. `audio-wait` waits for the chosen take and
 * `audio-download` returns a one-hour file URL; a download that needs one of
 * the account's download credits is confirmed, as downloading from suno.com
 * does.
 *
 * Cover, extend and stem separation start from a song in the user's Suno
 * library: the clip id in `providerOptions.clipId`, or a song this process
 * generated or uploaded earlier, recognized by its bytes. Suno's MCP server
 * takes no raw audio outside ChatGPT, so any other source audio is uploaded
 * through a signed-in suno.com tab in Chrome (`suno-upload.ts`).
 */
import { createHash, randomUUID } from "node:crypto";
import { MCP_OAUTH_PROVIDERS, PROVIDER_IDS } from "@nodetool-ai/protocol";
import { probeDurationSec } from "../media/probe.js";
import { sniffSpeechAudioMimeOrNull } from "./audio-mime.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { uploadSunoAudio } from "./suno-upload.js";
import { downloadWithRetry, sleep } from "./http-transport.js";
import { safeFetch } from "./safe-url.js";
import {
  StreamableHttpMcpClient,
  mcpToolData as toolData,
  mcpToolText as toolText,
  type McpToolResult
} from "./mcp-http-client.js";
import {
  SUNO_DEFAULT_MODEL,
  SUNO_MODEL_SPECS,
  SUNO_MUSIC_MODELS,
  SUNO_SOUND_MODELS,
  SUNO_SOUNDS_MODEL,
  SUNO_SPEECH_MODEL,
  SUNO_STEMS_ALL_MODEL,
  SUNO_STEMS_VOCALS_MODEL,
  SUNO_TTS_MODELS,
  type SunoModelSpec
} from "./suno-models.js";
import type {
  AudioStem,
  EncodedAudioResult,
  Message,
  MusicConditioning,
  MusicCoverParams,
  MusicExtendParams,
  MusicModel,
  ProviderStreamItem,
  SoundModel,
  StemSeparationParams,
  StemSeparationResult,
  TextToMusicParams,
  TextToSoundParams,
  TextToSpeechParams,
  TTSModel
} from "./types.js";

export { SUNO_DEFAULT_MODEL };

const MAX_STYLE_LENGTH = 1_000;
const MAX_LYRICS_LENGTH = 5_000;
const MAX_DESCRIPTION_LENGTH = 3_000;
const MAX_SPEECH_SCRIPT_LENGTH = 5_000;
const MAX_SPEECH_STYLE_LENGTH = 1_000;
const MAX_SOUND_PROMPT_LENGTH = 500;
const MAX_TITLE_LENGTH = 256;
const MIN_DURATION_SECONDS = 15;
const MAX_DURATION_SECONDS = 360;
const MIN_CONTINUE_AT_SECONDS = 0.4;

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const WAIT_RETRY_DELAY_MS = 2_000;
const DOWNLOAD_RETRY_DELAY_MS = 3_000;
const MAX_DOWNLOAD_CALLS = 8;
const STEMS_POLL_INTERVAL_MS = 5_000;

const DONE_STATES = new Set(["complete", "completed", "succeeded", "success"]);
const FAILED_STATES = new Set([
  "error",
  "failed",
  "fail",
  "cancelled",
  "canceled"
]);
const FILE_URL_KEYS = ["url", "download_url", "audio_url", "file_url"] as const;

/** Clip ids of songs this process generated, keyed by the SHA-256 of their bytes. */
const generatedClips = new Map<string, string>();
const MAX_GENERATED_CLIPS = 500;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function rememberClip(bytes: Uint8Array, clipId: string): void {
  const key = sha256(bytes);
  generatedClips.delete(key);
  generatedClips.set(key, clipId);
  while (generatedClips.size > MAX_GENERATED_CLIPS) {
    const oldest = generatedClips.keys().next().value;
    if (oldest === undefined) break;
    generatedClips.delete(oldest);
  }
}

/** Forget every remembered clip. Tests use this. */
export function resetSunoClipRegistry(): void {
  generatedClips.clear();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isPositiveFinite(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

function assertMaxLength(label: string, value: string, max: number): void {
  if (value.length > max) {
    throw new Error(
      `Suno ${label} exceeds ${max} characters (got ${value.length})`
    );
  }
}

/** Append BPM, key and time signature to a style prompt unless it names them. */
export function buildStylePrompt(
  prompt: string,
  conditioning: Pick<MusicConditioning, "bpm" | "key" | "timeSignature">
): string {
  const base = prompt.trim();
  const { bpm, key, timeSignature } = conditioning;
  const extras: string[] = [];
  if (isPositiveFinite(bpm) && !/\b\d+\s*bpm\b/i.test(base)) {
    extras.push(`${Math.round(bpm)} BPM`);
  }
  const keyText = key?.trim();
  if (keyText && !base.toLowerCase().includes(keyText.toLowerCase())) {
    extras.push(keyText);
  }
  if (isPositiveFinite(timeSignature)) {
    const tsText = `${Math.round(timeSignature)}/4`;
    if (!base.includes(tsText)) {
      extras.push(tsText);
    }
  }
  return [base, ...extras].filter(Boolean).join(", ");
}

/** Build Suno's speech style (tone and delivery) from TTS voice, instructions, language and speed. */
export function buildSpeechStyle(args: TextToSpeechParams): string {
  const parts: string[] = [];
  const voice = args.voice?.trim();
  const instructions = args.instructions?.trim();
  const language = args.language?.trim();
  if (voice) parts.push(voice);
  if (instructions) parts.push(instructions);
  if (language) parts.push(`spoken in ${language}`);
  if (isPositiveFinite(args.speed)) {
    if (args.speed < 0.85) {
      parts.push("slow deliberate pacing");
    } else if (args.speed > 1.15) {
      parts.push("brisk energetic pacing");
    }
  }
  return parts.join(", ").slice(0, MAX_SPEECH_STYLE_LENGTH);
}

/** Resolve a song model id, MCP version name or display name to its spec. */
export function resolveSunoModelSpec(
  modelId: string | null | undefined
): SunoModelSpec {
  const wanted = (modelId ?? "").trim();
  const fallback = SUNO_MODEL_SPECS.find((s) => s.id === SUNO_DEFAULT_MODEL);
  if (!fallback)
    throw new Error("Suno default model is missing from the catalog");
  if (!wanted || wanted === "auto") return fallback;
  const lower = wanted.toLowerCase();
  const spec = SUNO_MODEL_SPECS.find(
    (s) =>
      s.id === wanted ||
      s.mcpModel.toLowerCase() === lower ||
      s.name.toLowerCase() === lower
  );
  if (!spec) {
    throw new Error(
      `Unknown Suno model: ${wanted}. Available: ${SUNO_MODEL_SPECS.map((s) => s.id).join(", ")}`
    );
  }
  return spec;
}

function clampDuration(seconds: number | null | undefined): number | undefined {
  if (!isPositiveFinite(seconds)) return undefined;
  return Math.min(
    MAX_DURATION_SECONDS,
    Math.max(MIN_DURATION_SECONDS, Math.round(seconds))
  );
}

function titleOption(opts: Record<string, unknown>): string | undefined {
  const title = nonEmptyString(opts.title);
  return title ? title.slice(0, MAX_TITLE_LENGTH) : undefined;
}

function timeoutMsOf(timeoutSeconds: number | null | undefined): number {
  return isPositiveFinite(timeoutSeconds)
    ? timeoutSeconds * 1000
    : DEFAULT_TIMEOUT_MS;
}

/** The download format: `wav` when asked for, else `mp3`. */
function downloadFormat(audioFormat: string | null | undefined): "mp3" | "wav" {
  return audioFormat?.trim().toLowerCase() === "wav" ? "wav" : "mp3";
}

/** The clip ids a create tool returned, in take order. */
export function extractClipIds(data: Record<string, unknown>): string[] {
  for (const key of ["clip_ids", "ids"]) {
    const value = data[key];
    if (Array.isArray(value)) {
      const ids = value.filter(
        (v): v is string => typeof v === "string" && v.length > 0
      );
      if (ids.length > 0) return ids;
    }
  }
  for (const key of ["clips", "songs", "results"]) {
    const value = data[key];
    if (Array.isArray(value)) {
      const ids = value
        .map((entry) => (isRecord(entry) ? nonEmptyString(entry.id) : null))
        .filter((id): id is string => id !== null);
      if (ids.length > 0) return ids;
    }
  }
  const single = nonEmptyString(data.clip_id) ?? nonEmptyString(data.id);
  return single ? [single] : [];
}

/** The entry for `clipId` in an `audio-wait` or `audio-retrieve` answer. */
function clipEntry(
  data: Record<string, unknown>,
  clipId: string
): Record<string, unknown> {
  for (const key of ["clips", "songs", "results", "items"]) {
    const value = data[key];
    if (Array.isArray(value)) {
      const match = value.find(
        (entry) => isRecord(entry) && entry.id === clipId
      );
      if (isRecord(match)) return match;
      if (value.length === 1 && isRecord(value[0])) return value[0];
    }
  }
  return data;
}

function statusOf(entry: Record<string, unknown>): string {
  return String(entry.status ?? "")
    .trim()
    .toLowerCase();
}

function errorOf(entry: Record<string, unknown>): string {
  const metadata = isRecord(entry.metadata) ? entry.metadata : {};
  return (
    nonEmptyString(entry.error_message) ??
    nonEmptyString(entry.error) ??
    nonEmptyString(metadata.error_message) ??
    nonEmptyString(metadata.error_type) ??
    statusOf(entry)
  );
}

/** The first `https://` file URL in a tool answer: a URL key at any depth, or a bare URL text block. */
export function findFileUrl(result: McpToolResult): string | null {
  const stack: unknown[] = [toolData(result)];
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      stack.push(...node);
      continue;
    }
    if (!isRecord(node)) continue;
    for (const key of FILE_URL_KEYS) {
      const value = node[key];
      if (typeof value === "string" && value.startsWith("https://"))
        return value;
    }
    for (const value of Object.values(node)) {
      if (typeof value === "object" && value !== null) stack.push(value);
    }
  }
  for (const block of result.content ?? []) {
    const text = typeof block.text === "string" ? block.text.trim() : "";
    if (text.startsWith("https://") && !/\s/.test(text)) return text;
  }
  return null;
}

/** A stem's part name from its title (`Song - Vocals` -> `vocals`). */
export function stemNameOf(
  entry: Record<string, unknown>,
  index: number
): string {
  const metadata = isRecord(entry.metadata) ? entry.metadata : {};
  const raw =
    nonEmptyString(entry.stem) ??
    nonEmptyString(entry.stem_name) ??
    nonEmptyString(metadata.stem_name) ??
    nonEmptyString(entry.name) ??
    (() => {
      const title = nonEmptyString(entry.title);
      if (!title) return null;
      const dash = title.lastIndexOf(" - ");
      return dash >= 0 ? title.slice(dash + 3) : title;
    })();
  let slug = (raw ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
  let start = 0;
  let end = slug.length;
  while (start < end && slug.charCodeAt(start) === 95) start += 1;
  while (end > start && slug.charCodeAt(end - 1) === 95) end -= 1;
  slug = slug.slice(start, end);
  return slug || `stem_${index + 1}`;
}

interface CallContext {
  client: StreamableHttpMcpClient;
  signal?: AbortSignal;
  deadline: number;
}

export interface SunoProviderSecrets {
  SUNO_ACCESS_TOKEN?: string;
  /** Internal live bearer token resolver injected by provider-registry. */
  _resolveAccessToken?: () => Promise<string | null>;
}

export interface SunoProviderOptions {
  /** MCP server URL. Tests point this at a fake. */
  mcpUrl?: string;
  /** Live bearer token resolver for OAuth-backed sessions. */
  getAccessToken?: () => Promise<string | null>;
  /** Fetch for the MCP server. Tests inject a fake. */
  fetchImpl?: typeof fetch;
  /** Fetch for result files. Defaults to `safeFetch`. */
  downloadFetch?: typeof fetch;
  /** Delay between polls; tests set 0. */
  pollDelayMs?: number;
  /** Uploads source audio and returns its clip id. Defaults to the suno.com Chrome tab. */
  uploadAudio?: (
    source: Uint8Array,
    mimeType: string | null | undefined,
    signal?: AbortSignal
  ) => Promise<string>;
}

export class SunoProvider extends BaseProvider {
  static override requiredSecrets(): string[] {
    return ["SUNO_ACCESS_TOKEN"];
  }

  private readonly accessToken: string | undefined;
  private readonly getAccessToken:
    | (() => Promise<string | null>)
    | undefined;
  private readonly mcpUrl: string;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly downloadFetch: typeof fetch;
  private readonly pollDelayMs: number | null;
  private readonly uploadAudio: NonNullable<SunoProviderOptions["uploadAudio"]>;

  constructor(
    secrets: SunoProviderSecrets = {},
    options: SunoProviderOptions = {}
  ) {
    super(PROVIDER_IDS.SUNO);
    const token = secrets.SUNO_ACCESS_TOKEN?.trim() || undefined;
    const resolveAccessToken =
      typeof options.getAccessToken === "function"
        ? options.getAccessToken
        : typeof secrets._resolveAccessToken === "function"
          ? secrets._resolveAccessToken
          : undefined;
    if (!token && !resolveAccessToken) {
      throw new Error(
        "Suno is not signed in (no SUNO_ACCESS_TOKEN). Sign in to Suno in Settings -> Models & Providers."
      );
    }
    this.accessToken = token;
    this.getAccessToken = resolveAccessToken;
    this.mcpUrl = options.mcpUrl ?? MCP_OAUTH_PROVIDERS.suno.mcpUrl;
    this.fetchImpl = options.fetchImpl;
    this.downloadFetch =
      options.downloadFetch ??
      ((input, init) => safeFetch(String(input), init));
    this.pollDelayMs = options.pollDelayMs ?? null;
    this.uploadAudio = options.uploadAudio ?? uploadSunoAudio;
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_music",
      "text_to_sound",
      "text_to_speech",
      "music_cover",
      "music_extend",
      "stem_separation"
    ];
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("suno does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("suno does not support chat generation");
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return SUNO_MUSIC_MODELS.map((m) => ({ ...m }));
  }

  override async getAvailableSoundModels(): Promise<SoundModel[]> {
    return SUNO_SOUND_MODELS.map((m) => ({ ...m }));
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return SUNO_TTS_MODELS.map((m) => ({ ...m }));
  }

  private context(
    signal: AbortSignal | undefined,
    timeoutMs: number
  ): CallContext {
    return {
      client: new StreamableHttpMcpClient({
        url: this.mcpUrl,
        accessToken: this.accessToken,
        getAccessToken: this.getAccessToken,
        providerName: "Suno",
        fetchImpl: this.fetchImpl
      }),
      signal,
      deadline: Date.now() + timeoutMs
    };
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    return sleep(this.pollDelayMs ?? ms, signal);
  }

  /** Call `audio-wait` until the clip is complete. */
  private async waitForClip(ctx: CallContext, clipId: string): Promise<void> {
    while (Date.now() < ctx.deadline) {
      const result = await ctx.client.callTool(
        "audio-wait",
        { ids: [clipId], until: "complete" },
        { signal: ctx.signal, idempotent: true }
      );
      const entry = clipEntry(toolData(result), clipId);
      const status = statusOf(entry);
      if (DONE_STATES.has(status)) return;
      if (FAILED_STATES.has(status)) {
        throw new Error(
          `Suno could not generate clip ${clipId}: ${errorOf(entry)}`
        );
      }
      // `audio-wait` itself blocks for up to about 50 s; call it again.
      await this.delay(WAIT_RETRY_DELAY_MS, ctx.signal);
    }
    throw new Error(`Timed out waiting for Suno clip ${clipId}`);
  }

  /** Fetch a clip's file through `audio-download`, confirming a download credit when Suno asks. */
  private async downloadClip(
    ctx: CallContext,
    clipId: string,
    format: "mp3" | "wav"
  ): Promise<{ data: Uint8Array; mimeType: string }> {
    const args: Record<string, unknown> = { id: clipId, format };
    for (
      let call = 0;
      call < MAX_DOWNLOAD_CALLS && Date.now() < ctx.deadline;
      call++
    ) {
      const result = await ctx.client.callTool(
        "audio-download",
        args,
        ctx.signal
      );
      const url = findFileUrl(result);
      if (url) return this.fetchFile(url, format, ctx.signal);
      const data = toolData(result);
      const status = statusOf(data);
      if (status === "requires_credit" && args.confirm !== true) {
        args.confirm = true;
        continue;
      }
      if (status === "requires_credit") {
        // A stem right after its song was unlocked can still report this once.
        await this.delay(1_000, ctx.signal);
        continue;
      }
      if (status === "processing") {
        await this.delay(DOWNLOAD_RETRY_DELAY_MS, ctx.signal);
        continue;
      }
      if (status === "rate_limited") {
        const retry = Number(data.retry_after_seconds);
        await this.delay(
          Number.isFinite(retry) && retry > 0
            ? retry * 1000
            : DOWNLOAD_RETRY_DELAY_MS,
          ctx.signal
        );
        continue;
      }
      throw new Error(
        `Suno audio-download returned no file URL for clip ${clipId}: ${toolText(result) || "empty answer"}`
      );
    }
    throw new Error(`Timed out downloading Suno clip ${clipId}`);
  }

  private async fetchFile(
    url: string,
    format: "mp3" | "wav",
    signal?: AbortSignal
  ): Promise<{ data: Uint8Array; mimeType: string }> {
    const { response, bytes } = await downloadWithRetry(
      url,
      { signal },
      this.downloadFetch
    );
    if (!response.ok) {
      throw new Error(
        `Failed to download the Suno audio (HTTP ${response.status})`
      );
    }
    if (bytes.byteLength === 0) {
      throw new Error("Suno returned an empty audio file");
    }
    const mimeType =
      sniffSpeechAudioMimeOrNull(bytes) ??
      (format === "wav" ? "audio/wav" : "audio/mpeg");
    return { data: bytes, mimeType };
  }

  /** Run a create tool, wait for the chosen take and download it. */
  private async createAndDownload(
    ctx: CallContext,
    tool: string,
    args: Record<string, unknown>,
    opts: { clipIndex: number; format: "mp3" | "wav" }
  ): Promise<EncodedAudioResult> {
    const created = await ctx.client.callTool(
      tool,
      { ...args, idempotency_key: randomUUID() },
      ctx.signal
    );
    const clipIds = extractClipIds(toolData(created));
    if (clipIds.length === 0) {
      throw new Error(
        `Suno ${tool} returned no clip id: ${toolText(created) || "empty answer"}`
      );
    }
    const clipId = clipIds[Math.min(opts.clipIndex, clipIds.length - 1)];
    await this.waitForClip(ctx, clipId);
    const file = await this.downloadClip(ctx, clipId, opts.format);
    rememberClip(file.data, clipId);
    return {
      data: file.data,
      mimeType: file.mimeType,
      providerData: { suno_clip_id: clipId, suno_clip_ids: clipIds }
    };
  }

  /**
   * The library clip a cover, extend or stem split starts from: an explicit
   * clip id, a clip this process made or uploaded, or a fresh upload.
   */
  private async sourceClipId(
    source: Uint8Array,
    opts: Record<string, unknown>,
    mimeType: string | null | undefined,
    signal: AbortSignal | undefined
  ): Promise<string> {
    const explicit =
      nonEmptyString(opts.clipId) ?? nonEmptyString(opts.clip_id);
    if (explicit) return explicit;
    if (source.byteLength === 0) {
      throw new Error(
        "Suno needs source audio, or providerOptions.clipId set to a song's Suno id"
      );
    }
    const known = generatedClips.get(sha256(source));
    if (known) return known;
    const uploaded = await this.uploadAudio(source, mimeType, signal);
    rememberClip(source, uploaded);
    return uploaded;
  }

  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    const prompt = params.prompt?.trim() ?? "";
    if (!prompt) {
      throw new Error("Suno music generation requires a non-empty prompt");
    }
    const opts = params.providerOptions ?? {};
    const spec = resolveSunoModelSpec(params.model?.id);
    const simple = opts.mode === "simple" || opts.autoLyrics === true;
    const args: Record<string, unknown> = { model: spec.mcpModel };
    const lyrics = params.lyrics?.trim() ?? "";

    if (simple) {
      assertMaxLength("description", prompt, MAX_DESCRIPTION_LENGTH);
      args.description = prompt;
      if (opts.instrumental === true) args.instrumental = true;
    } else {
      const style = buildStylePrompt(prompt, params);
      assertMaxLength("style prompt", style, MAX_STYLE_LENGTH);
      assertMaxLength("lyrics", lyrics, MAX_LYRICS_LENGTH);
      args.style = style;
      if (lyrics) {
        args.lyrics = lyrics;
      } else {
        // Custom mode without lyrics is an instrumental, as on suno.com.
        args.instrumental = true;
      }
      const negative =
        nonEmptyString(opts.negativeTags) ?? nonEmptyString(opts.excludeStyles);
      if (negative) args.negative_style = negative.slice(0, MAX_STYLE_LENGTH);
    }
    const title = titleOption(opts);
    if (title) args.title = title;
    const duration = clampDuration(params.durationSeconds);
    if (duration !== undefined) {
      args.duration = duration;
      args.duration_strict = false;
    }

    const ctx = this.context(params.signal, timeoutMsOf(params.timeoutSeconds));
    return this.createAndDownload(ctx, "audio-create", args, {
      clipIndex: opts.clipIndex === 1 ? 1 : 0,
      format: downloadFormat(params.audioFormat)
    });
  }

  override async textToSound(
    params: TextToSoundParams
  ): Promise<EncodedAudioResult> {
    const prompt = params.prompt?.trim() ?? "";
    if (!prompt) {
      throw new Error("Suno sound generation requires a non-empty prompt");
    }
    assertMaxLength("sound prompt", prompt, MAX_SOUND_PROMPT_LENGTH);
    const modelId = (params.model?.id ?? "").trim();
    if (modelId && modelId !== "auto" && modelId !== SUNO_SOUNDS_MODEL) {
      throw new Error(
        `Unknown Suno sound model: ${modelId}. Available: ${SUNO_SOUNDS_MODEL}`
      );
    }
    const opts = params.providerOptions ?? {};
    const args: Record<string, unknown> = {
      description: prompt,
      loop: params.loop === true || opts.type === "loop"
    };
    if (isPositiveFinite(params.bpm)) {
      args.tempo = Math.min(300, Math.max(1, Math.round(params.bpm)));
    }
    const key = nonEmptyString(opts.key);
    if (key) args.key = key;
    const title = titleOption(opts);
    if (title) args.title = title;

    const ctx = this.context(params.signal, timeoutMsOf(params.timeoutSeconds));
    return this.createAndDownload(ctx, "sounds-create", args, {
      clipIndex: opts.clipIndex === 1 ? 1 : 0,
      format: downloadFormat(params.audioFormat)
    });
  }

  override async textToSpeechEncoded(
    args: TextToSpeechParams
  ): Promise<EncodedAudioResult | null> {
    const script = args.text?.trim() ?? "";
    if (!script) {
      throw new Error("Suno speech generation requires non-empty text");
    }
    assertMaxLength("speech text", script, MAX_SPEECH_SCRIPT_LENGTH);
    const modelId = (args.model ?? "").trim();
    if (modelId && modelId !== "auto" && modelId !== SUNO_SPEECH_MODEL) {
      throw new Error(
        `Unknown Suno speech model: ${modelId}. Available: ${SUNO_SPEECH_MODEL}`
      );
    }
    const toolArgs: Record<string, unknown> = { script };
    const style = buildSpeechStyle(args);
    if (style) toolArgs.style = style;

    const ctx = this.context(args.signal, DEFAULT_TIMEOUT_MS);
    return this.createAndDownload(ctx, "speech-create", toolArgs, {
      clipIndex: 0,
      format: downloadFormat(args.audioFormat)
    });
  }

  override async musicCover(
    source: Uint8Array,
    params: MusicCoverParams
  ): Promise<EncodedAudioResult> {
    const opts = params.providerOptions ?? {};
    const clipId = await this.sourceClipId(
      source,
      opts,
      params.sourceMimeType,
      params.signal
    );
    const spec = resolveSunoModelSpec(params.model?.id);
    const args: Record<string, unknown> = { id: clipId, model: spec.mcpModel };
    const prompt = params.prompt?.trim() ?? "";
    if (prompt) {
      const style = buildStylePrompt(prompt, params);
      assertMaxLength("style prompt", style, MAX_STYLE_LENGTH);
      args.style = style;
    }
    // Without lyrics a cover is instrumental, so carry the source lyrics over.
    const lyrics =
      params.instrumental === true
        ? ""
        : params.lyrics?.trim() || params.sourceLyrics?.trim() || "";
    if (lyrics) {
      assertMaxLength("lyrics", lyrics, MAX_LYRICS_LENGTH);
      args.lyrics = lyrics;
    }
    if (params.strength != null && Number.isFinite(params.strength)) {
      args.controls = {
        audio_influence: Math.min(1, Math.max(0, params.strength))
      };
    }
    const title = titleOption(opts);
    if (title) args.title = title;

    const ctx = this.context(params.signal, timeoutMsOf(params.timeoutSeconds));
    return this.createAndDownload(ctx, "audio-covers-create", args, {
      clipIndex: opts.clipIndex === 1 ? 1 : 0,
      format: downloadFormat(params.audioFormat)
    });
  }

  override async musicExtend(
    source: Uint8Array,
    params: MusicExtendParams
  ): Promise<EncodedAudioResult> {
    if (isPositiveFinite(params.extendBeforeSeconds)) {
      throw new Error(
        "Suno can only extend a song forward, not add audio before it"
      );
    }
    const opts = params.providerOptions ?? {};
    const clipId = await this.sourceClipId(
      source,
      opts,
      params.sourceMimeType,
      params.signal
    );
    const spec = resolveSunoModelSpec(params.model?.id);

    let continueAt = params.continueAtSeconds;
    if (!isPositiveFinite(continueAt)) {
      continueAt =
        source.byteLength > 0 ? await probeDurationSec(source) : null;
    }
    if (!isPositiveFinite(continueAt)) {
      throw new Error(
        "Suno needs the point to continue from: set continueAtSeconds, or pass the song's audio so its length can be read"
      );
    }
    const args: Record<string, unknown> = {
      id: clipId,
      continue_at: Math.max(MIN_CONTINUE_AT_SECONDS, continueAt),
      model: spec.mcpModel
    };
    const prompt = params.prompt?.trim() ?? "";
    if (prompt) {
      const style = buildStylePrompt(prompt, params);
      assertMaxLength("style prompt", style, MAX_STYLE_LENGTH);
      args.style = style;
    }
    const lyrics = params.lyrics?.trim() ?? "";
    if (lyrics) {
      assertMaxLength("lyrics", lyrics, MAX_LYRICS_LENGTH);
      args.lyrics = lyrics;
    }
    const duration = clampDuration(params.extendAfterSeconds);
    if (duration !== undefined) args.duration = duration;
    const title = titleOption(opts);
    if (title) args.title = title;

    const ctx = this.context(params.signal, timeoutMsOf(params.timeoutSeconds));
    const format = downloadFormat(params.audioFormat);
    const clipIndex = opts.clipIndex === 1 ? 1 : 0;
    if (opts.fullSong === false) {
      return this.createAndDownload(ctx, "audio-extensions-create", args, {
        clipIndex,
        format
      });
    }

    // An extension clip holds only the new part. `audio-full-song` joins the
    // chain into one song for free.
    const created = await ctx.client.callTool(
      "audio-extensions-create",
      { ...args, idempotency_key: randomUUID() },
      ctx.signal
    );
    const clipIds = extractClipIds(toolData(created));
    if (clipIds.length === 0) {
      throw new Error(
        `Suno audio-extensions-create returned no clip id: ${toolText(created) || "empty answer"}`
      );
    }
    const extensionId = clipIds[Math.min(clipIndex, clipIds.length - 1)];
    await this.waitForClip(ctx, extensionId);
    const joined = await ctx.client.callTool(
      "audio-full-song",
      { id: extensionId, idempotency_key: randomUUID() },
      ctx.signal
    );
    const fullId = extractClipIds(toolData(joined))[0] ?? extensionId;
    if (fullId !== extensionId) await this.waitForClip(ctx, fullId);
    const file = await this.downloadClip(ctx, fullId, format);
    rememberClip(file.data, fullId);
    return {
      data: file.data,
      mimeType: file.mimeType,
      providerData: {
        suno_clip_id: fullId,
        suno_extension_clip_id: extensionId
      }
    };
  }

  override async separateStems(
    source: Uint8Array,
    params: StemSeparationParams
  ): Promise<StemSeparationResult> {
    const modelId = (params.model?.id ?? "").trim();
    if (
      modelId &&
      modelId !== "auto" &&
      modelId !== SUNO_STEMS_ALL_MODEL &&
      modelId !== SUNO_STEMS_VOCALS_MODEL
    ) {
      throw new Error(
        `Unknown Suno stem model: ${modelId}. Available: ${SUNO_STEMS_ALL_MODEL}, ${SUNO_STEMS_VOCALS_MODEL}`
      );
    }
    const opts =
      (params as { providerOptions?: Record<string, unknown> | null })
        .providerOptions ?? {};
    const clipId = await this.sourceClipId(
      source,
      opts,
      params.sourceMimeType,
      params.signal
    );
    const mode = modelId === SUNO_STEMS_VOCALS_MODEL ? "two" : "twelve";
    const format = downloadFormat(params.audioFormat);
    const ctx = this.context(params.signal, timeoutMsOf(params.timeoutSeconds));

    const created = await ctx.client.callTool(
      "audio-stems-create",
      { id: clipId, mode, idempotency_key: randomUUID() },
      ctx.signal
    );
    const createdData = toolData(created);
    const groupId =
      nonEmptyString(createdData.group_id) ?? nonEmptyString(createdData.id);
    if (!groupId) {
      throw new Error(
        `Suno audio-stems-create returned no group id: ${toolText(created) || "empty answer"}`
      );
    }

    let entries: Record<string, unknown>[];
    for (;;) {
      if (Date.now() >= ctx.deadline) {
        throw new Error(`Timed out waiting for Suno stems of clip ${clipId}`);
      }
      const result = await ctx.client.callTool(
        "audio-stems-retrieve",
        { id: clipId, group_id: groupId },
        { signal: ctx.signal, idempotent: true }
      );
      const data = toolData(result);
      const status = statusOf(data);
      const stems = Array.isArray(data.stems)
        ? data.stems.filter(isRecord)
        : [];
      if (status === "error" || status === "failed") {
        throw new Error(`Suno could not separate the stems: ${errorOf(data)}`);
      }
      if (
        status &&
        status !== "pending" &&
        status !== "processing" &&
        status !== "queued"
      ) {
        entries = stems;
        break;
      }
      await this.delay(STEMS_POLL_INTERVAL_MS, ctx.signal);
    }

    const ready = entries.filter((entry) => {
      const status = statusOf(entry);
      return (
        nonEmptyString(entry.id) && (!status || !FAILED_STATES.has(status))
      );
    });
    if (ready.length === 0) {
      throw new Error("Suno returned no stems");
    }
    const result: AudioStem[] = [];
    for (const [index, entry] of ready.entries()) {
      const stemId = String(entry.id);
      if (!DONE_STATES.has(statusOf(entry)))
        await this.waitForClip(ctx, stemId);
      const file = await this.downloadClip(ctx, stemId, format);
      result.push({
        name: stemNameOf(entry, index),
        data: file.data,
        mimeType: file.mimeType
      });
    }
    return { stems: result };
  }
}
