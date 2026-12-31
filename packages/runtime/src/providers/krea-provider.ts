/**
 * Krea (`https://api.krea.ai/mcp`) media provider over Krea's official
 * Streamable HTTP MCP server.
 *
 * Authentication prefers the user's Krea OAuth sign-in (`KREA_ACCESS_TOKEN`),
 * which bills workspace compute units, and falls back to a personal or service
 * Bearer token (`KREA_API_KEY`), which bills the workspace's API balance.
 *
 * Tool contract follows `https://www.krea.ai/docs/developers/mcp`:
 * `list_models`, `get_model_schema`, `generate_image`, `generate_video`,
 * `enhance_image`, `enhance_video`, `generate_3d`, `generate_audio`,
 * `remove_background`, `get_job`, `cancel_job`, and `get_upload_url`.
 */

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
  ProviderId,
  ProviderStreamItem,
  RemoveBackgroundParams,
  SoundModel,
  TextTo3DParams,
  TextToImageParams,
  TextToMusicParams,
  TextToSoundParams,
  TextToSpeechParams,
  TextToVideoParams,
  TTSModel,
  UpscaleImageParams,
  UpscaleVideoParams,
  VideoModel
} from "./types.js";

const KREA_MCP_URL = MCP_OAUTH_PROVIDERS.krea.mcpUrl;
const MODELS_CACHE_TTL_MS = 10 * 60_000;
/** Krea presigned upload URLs stay valid for 3 hours; refresh after 2.5h. */
const UPLOAD_URL_TTL_MS = 150 * 60_000;
const DEFAULT_POLL_TIMEOUT_MS = 10 * 60_000;
const POLL_INTERVAL_MS = 3_000;

const KREA_TERMINAL_SUCCESS_STATUSES = new Set([
  "completed",
  "succeeded",
  "done"
]);
const KREA_TERMINAL_FAILURE_STATUSES = new Set([
  "failed",
  "failure",
  "error",
  "canceled",
  "cancelled"
]);

const REST_CATEGORY_PREFIX = /^(image|video|enhance|3d|audio)\//;

/** Strip any legacy REST category prefix (`image/krea/krea-3` -> `krea/krea-3`). */
export function normalizeKreaModelId(modelId: string): string {
  return modelId.replace(REST_CATEGORY_PREFIX, "");
}

const FALLBACK_IMAGE_MODELS: readonly ImageModel[] = [
  {
    id: "krea/krea-3",
    name: "Krea · Krea 3",
    provider: PROVIDER_IDS.KREA,
    supportedTasks: ["text_to_image", "image_to_image", "upscale_image", "remove_background"]
  },
  {
    id: "krea/krea-2/medium",
    name: "Krea · Krea 2 Medium",
    provider: PROVIDER_IDS.KREA,
    supportedTasks: ["text_to_image", "image_to_image"]
  }
];

const FALLBACK_VIDEO_MODELS: readonly VideoModel[] = [
  {
    id: "google/veo-3.1",
    name: "Krea · Veo 3.1",
    provider: PROVIDER_IDS.KREA,
    supportedTasks: ["text_to_video", "image_to_video", "upscale_video"]
  }
];

const FALLBACK_3D_MODELS: readonly Model3D[] = [
  {
    id: "krea/3d",
    name: "Krea · 3D",
    provider: PROVIDER_IDS.KREA,
    supportedTasks: ["text_to_3d", "image_to_3d"],
    outputFormats: ["glb"]
  }
];

const FALLBACK_MUSIC_MODELS: readonly MusicModel[] = [
  {
    id: "krea/audio-music",
    name: "Krea · Music",
    provider: PROVIDER_IDS.KREA,
    supportedTasks: ["text_to_music"]
  }
];

const FALLBACK_SOUND_MODELS: readonly SoundModel[] = [
  {
    id: "krea/audio-sfx",
    name: "Krea · Sound Effects",
    provider: PROVIDER_IDS.KREA,
    supportedTasks: ["text_to_sound"]
  }
];

const FALLBACK_TTS_MODELS: readonly TTSModel[] = [
  {
    id: "krea/audio-speech",
    name: "Krea · Speech",
    provider: PROVIDER_IDS.KREA
  }
];

export interface KreaProviderOptions {
  KREA_ACCESS_TOKEN?: string;
  KREA_API_KEY?: string;
  _resolveAccessToken?: () => Promise<string | null>;
  /** Provider id override (used by `KreaAccountProvider`). */
  providerId?: ProviderId;
  /**
   * Credential isolation mode:
   * - `"api_key"`: strictly uses `KREA_API_KEY` (never reads OAuth tokens)
   * - `"oauth"`: strictly uses `KREA_ACCESS_TOKEN` / `_resolveAccessToken` (never reads `KREA_API_KEY`)
   * - `"auto"` (default for direct `new KreaProvider(...)` callers)
   */
  authMode?: "api_key" | "oauth" | "auto";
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
    if (KREA_TERMINAL_FAILURE_STATUSES.has(nestedStatus)) {
      const msg = nested.message;
      if (typeof msg === "string" && msg.trim()) return msg.trim();
    }
  }
  return null;
}

function extractExplicitError(data: Record<string, unknown>, depth = 0): string | null {
  if (depth > 4) return null;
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

function extractListEntries(data: Record<string, unknown>): Record<string, unknown>[] {
  for (const key of ["models", "items", "data", "results"]) {
    const list = data[key];
    if (Array.isArray(list)) {
      return list.filter(isJsonRecord);
    }
  }
  return [];
}

function guessAudioMime(contentType: string | null, url: string): string {
  if (contentType && contentType.startsWith("audio/")) return contentType;
  if (url.includes(".wav")) return "audio/wav";
  if (url.includes(".ogg")) return "audio/ogg";
  return "audio/mpeg";
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((v): v is string => typeof v === "string" && v.length > 0);
  return items.length > 0 ? items : undefined;
}

type KreaAudioTask = "text_to_music" | "text_to_sound" | "text_to_speech";

const EXCLUDED_AUDIO_PATTERN =
  /\b(transcrib\w*|transcription|speech[-_ ]to[-_ ]text|audio[-_ ]to[-_ ]text|speech[-_ ]to[-_ ]speech|audio[-_ ]to[-_ ]audio|voice[-_ ]?conversion|voice[-_ ]?changer|voice[-_ ]?activity[-_ ]?detection|speech[-_ ]?detection|speech[-_ ]?recognition|automatic[-_ ]speech[-_ ]recognition|diariz\w*|vad|stt|asr|whisper|scribe)\b/i;
const TTS_PATTERN =
  /\b(text[-_ ]to[-_ ]speech|tts|speech|narrat\w*|dialogue|voice[-_ ]?(?:synthesis|gen\w*|clon\w*|over)|eleven[-_ ]?(?:v\d|multilingual|turbo|flash)|fish[-_ ]?audio|kokoro|orpheus|chatterbox)\b/i;
const MUSIC_PATTERN =
  /\b(text[-_ ]to[-_ ]music|music|song|songs|instrumental|melody|lyria|suno|udio|ace[-_ ]?step|acestep)\b/i;
const SFX_PATTERN =
  /\b(text[-_ ]to[-_ ]sound|sound[-_ ]?effects?|sfx|foley|sound[-_ ]?design|audio[-_ ]?sfx)\b/i;

function collectStringValues(
  entry: Record<string, unknown>,
  keys: readonly string[]
): string[] {
  const tokens: string[] = [];
  for (const key of keys) {
    const val = entry[key];
    if (typeof val === "string" && val.trim()) {
      tokens.push(val.trim());
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" && item.trim()) {
          tokens.push(item.trim());
        }
      }
    }
  }
  return tokens;
}

const EXPLICIT_TASK_FIELDS = [
  "tasks",
  "supported_tasks",
  "supportedTasks",
  "capabilities",
  "operations",
  "task",
  "operation",
  "subcategory",
  "sub_category",
  "subtype",
  "endpoint"
] as const;

const EXPLICIT_TTS_TOKENS = new Set([
  "text_to_speech",
  "tts",
  "speech_synthesis",
  "speech_generation",
  "voice_synthesis",
  "voice_generation",
  "create_speech",
  "generate_speech"
]);

const EXPLICIT_MUSIC_TOKENS = new Set([
  "text_to_music",
  "music",
  "music_generation",
  "create_music",
  "generate_music",
  "song",
  "song_generation"
]);

const EXPLICIT_SFX_TOKENS = new Set([
  "text_to_sound",
  "sound_effects",
  "sound_effect",
  "sfx",
  "foley",
  "sound_effect_generation",
  "sound_generation"
]);

function taggedError(message: string, credential: string | undefined): Error {
  const err = new Error(message);
  setErrorBillingCredential(err, credential);
  return err;
}

const NON_MEDIA_PARAM_TOKENS = new Set([
  "count",
  "num",
  "number",
  "size",
  "width",
  "height",
  "ratio",
  "format",
  "quality",
  "rate",
  "fps",
  "duration",
  "length",
  "style",
  "strength",
  "scale",
  "steps",
  "seed",
  "guidance",
  "codec",
  "bitrate",
  "channels",
  "volume",
  "speed",
  "pitch"
]);

function splitInputTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isMediaParamTokens(tokens: readonly string[]): boolean {
  return tokens.length > 0 && !tokens.some((t) => NON_MEDIA_PARAM_TOKENS.has(t));
}

function isImageInputName(name: string): boolean {
  const tokens = splitInputTokens(name);
  if (!isMediaParamTokens(tokens)) return false;
  return tokens.some(
    (t) =>
      t === "image" ||
      t === "images" ||
      t === "img" ||
      t === "frame" ||
      t === "frames"
  );
}

function isEndFrameInputName(name: string): boolean {
  const tokens = splitInputTokens(name);
  if (!isMediaParamTokens(tokens)) return false;
  const hasEnd = tokens.some(
    (t) => t === "end" || t === "last" || t === "tail" || t === "final"
  );
  const hasVisual = tokens.some(
    (t) =>
      t === "frame" ||
      t === "frames" ||
      t === "image" ||
      t === "images" ||
      t === "img"
  );
  return hasEnd && hasVisual;
}

const UNSUPPORTED_KREA_AUDIO_INPUT_TOKENS = new Set([
  "audio",
  "audios",
  "url",
  "urls",
  "uri",
  "uris",
  "file",
  "files",
  "sample",
  "samples",
  "waveform",
  "waveforms",
  "clip",
  "clips",
  "track",
  "tracks",
  "reference",
  "references",
  "ref",
  "refs",
  "source",
  "recording",
  "recordings",
  "media",
  "image",
  "images",
  "img",
  "frame",
  "frames",
  "video",
  "videos"
]);

function isAudioInputName(name: string): boolean {
  const tokens = splitInputTokens(name);
  if (!isMediaParamTokens(tokens)) return false;
  return tokens.some((t) => UNSUPPORTED_KREA_AUDIO_INPUT_TOKENS.has(t));
}

function isVideoInputName(name: string): boolean {
  const tokens = splitInputTokens(name);
  if (!isMediaParamTokens(tokens)) return false;
  return tokens.some((t) => t === "video" || t === "videos");
}

// Exact required parameters unconditionally sent by Krea's request builders (F94).
const KREA_TTS_REQUIRED_PARAMS = new Set(["model", "text", "prompt"]);
const KREA_MUSIC_SOUND_REQUIRED_PARAMS = new Set(["model", "prompt"]);

type ScalarStringDomain =
  | { readonly kind: "none" }
  | { readonly kind: "finite"; readonly values: ReadonlySet<string> }
  | {
      readonly kind: "cofinite";
      readonly excluded: ReadonlySet<string>;
      readonly minLen: number;
      readonly maxLen: number;
    }
  | {
      readonly kind: "some";
      readonly excluded: ReadonlySet<string>;
      readonly minLen: number;
      readonly maxLen: number;
    };

const STRING_DOMAIN_NONE: ScalarStringDomain = { kind: "none" };
const STRING_DOMAIN_ALL: ScalarStringDomain = {
  kind: "cofinite",
  excluded: new Set<string>(),
  minLen: 0,
  maxLen: Infinity
};

function finiteStringDomain(values: Iterable<string>): ScalarStringDomain {
  const set = new Set<string>(values);
  return set.size === 0 ? STRING_DOMAIN_NONE : { kind: "finite", values: set };
}

function cofiniteStringDomain(
  excluded: ReadonlySet<string>,
  minLen: number,
  maxLen: number
): ScalarStringDomain {
  const lo = Math.max(0, Math.ceil(minLen));
  const hi = Number.isFinite(maxLen) ? Math.floor(maxLen) : Infinity;
  if (lo > hi || hi < 0) return STRING_DOMAIN_NONE;
  if (lo === 0 && hi === 0) {
    return excluded.has("") ? STRING_DOMAIN_NONE : finiteStringDomain([""]);
  }
  return { kind: "cofinite", excluded, minLen: lo, maxLen: hi };
}

function someStringDomain(
  excluded: ReadonlySet<string>,
  minLen: number,
  maxLen: number
): ScalarStringDomain {
  const lo = Math.max(0, Math.ceil(minLen));
  const hi = Number.isFinite(maxLen) ? Math.floor(maxLen) : Infinity;
  if (lo > hi || hi < 0) return STRING_DOMAIN_NONE;
  if (lo === 0 && hi === 0) {
    return excluded.has("") ? STRING_DOMAIN_NONE : finiteStringDomain([""]);
  }
  return { kind: "some", excluded, minLen: lo, maxLen: hi };
}

function domainContainsExact(
  domain: Extract<ScalarStringDomain, { kind: "finite" | "cofinite" }>,
  value: string
): boolean {
  if (domain.kind === "finite") return domain.values.has(value);
  return (
    value.length >= domain.minLen &&
    value.length <= domain.maxLen &&
    !domain.excluded.has(value)
  );
}

function domainMinLen(domain: Exclude<ScalarStringDomain, { kind: "none" }>): number {
  if (domain.kind === "finite") {
    let min = Infinity;
    for (const v of domain.values) {
      if (v.length < min) min = v.length;
    }
    return min;
  }
  return domain.minLen;
}

function domainMaxLen(domain: Exclude<ScalarStringDomain, { kind: "none" }>): number {
  if (domain.kind === "finite") {
    let max = 0;
    for (const v of domain.values) {
      if (v.length > max) max = v.length;
    }
    return max;
  }
  return domain.maxLen;
}

function intersectStringDomains(
  a: ScalarStringDomain,
  b: ScalarStringDomain
): ScalarStringDomain {
  if (a.kind === "none" || b.kind === "none") return STRING_DOMAIN_NONE;
  if (a.kind === "finite" && b.kind === "finite") {
    return finiteStringDomain([...a.values].filter((v) => b.values.has(v)));
  }
  if (a.kind === "finite" && b.kind !== "finite") {
    return finiteStringDomain(
      [...a.values].filter(
        (v) =>
          !b.excluded.has(v) &&
          v.length >= b.minLen &&
          v.length <= b.maxLen
      )
    );
  }
  if (b.kind === "finite" && a.kind !== "finite") {
    return finiteStringDomain(
      [...b.values].filter(
        (v) =>
          !a.excluded.has(v) &&
          v.length >= a.minLen &&
          v.length <= a.maxLen
      )
    );
  }
  if (a.kind === "finite" || b.kind === "finite") {
    return STRING_DOMAIN_NONE;
  }
  const excluded = new Set<string>([...a.excluded, ...b.excluded]);
  const minLen = Math.max(a.minLen, b.minLen);
  const maxLen = Math.min(a.maxLen, b.maxLen);
  return a.kind === "cofinite" && b.kind === "cofinite"
    ? cofiniteStringDomain(excluded, minLen, maxLen)
    : someStringDomain(excluded, minLen, maxLen);
}

function unionStringDomains(
  a: ScalarStringDomain,
  b: ScalarStringDomain
): ScalarStringDomain {
  if (a.kind === "none") return b;
  if (b.kind === "none") return a;
  if (a.kind === "finite" && b.kind === "finite") {
    return finiteStringDomain([...a.values, ...b.values]);
  }
  if (a.kind === "cofinite" && b.kind === "finite") {
    const remaining = new Set<string>(
      [...a.excluded].filter((v) => !b.values.has(v))
    );
    if (a.minLen === 0 && a.maxLen === Infinity) {
      return cofiniteStringDomain(remaining, 0, Infinity);
    }
    return someStringDomain(
      remaining,
      Math.min(a.minLen, domainMinLen(b)),
      Math.max(a.maxLen, domainMaxLen(b))
    );
  }
  if (a.kind === "finite" && b.kind === "cofinite") {
    return unionStringDomains(b, a);
  }
  const minLen = Math.min(domainMinLen(a), domainMinLen(b));
  const maxLen = Math.max(domainMaxLen(a), domainMaxLen(b));
  if (a.kind === "cofinite" && b.kind === "cofinite") {
    const excluded = new Set<string>(
      [...a.excluded, ...b.excluded].filter(
        (v) => !domainContainsExact(a, v) && !domainContainsExact(b, v)
      )
    );
    const touches =
      Math.max(a.minLen, b.minLen) <= Math.min(a.maxLen, b.maxLen) + 1;
    return touches
      ? cofiniteStringDomain(excluded, minLen, maxLen)
      : someStringDomain(excluded, minLen, maxLen);
  }
  const aExcl = a.kind === "finite" ? new Set<string>() : a.excluded;
  const bExcl = b.kind === "finite" ? new Set<string>() : b.excluded;
  const excluded = new Set<string>(
    [...aExcl].filter((v) => bExcl.has(v))
  );
  return someStringDomain(excluded, minLen, maxLen);
}

function negateStringDomain(domain: ScalarStringDomain): ScalarStringDomain {
  if (domain.kind === "none") return STRING_DOMAIN_ALL;
  if (domain.kind === "finite") {
    return cofiniteStringDomain(new Set(domain.values), 0, Infinity);
  }
  if (domain.kind === "cofinite") {
    if (domain.minLen === 0 && domain.maxLen === Infinity) {
      return finiteStringDomain(domain.excluded);
    }
    if (domain.excluded.size === 0) {
      if (domain.minLen > 0 && domain.maxLen === Infinity) {
        return cofiniteStringDomain(new Set(), 0, domain.minLen - 1);
      }
      if (domain.minLen === 0 && Number.isFinite(domain.maxLen)) {
        return cofiniteStringDomain(new Set(), domain.maxLen + 1, Infinity);
      }
    }
    return someStringDomain(new Set(), 0, Infinity);
  }
  return someStringDomain(new Set(), 0, Infinity);
}

function oneOfStringDomains(
  domains: readonly ScalarStringDomain[]
): ScalarStringDomain {
  const nonNone = domains.filter(
    (d): d is Exclude<ScalarStringDomain, { kind: "none" }> => d.kind !== "none"
  );
  if (nonNone.length === 0) return STRING_DOMAIN_NONE;
  if (nonNone.length === 1) return nonNone[0];

  const fullCofinites = nonNone.filter(
    (d): d is Extract<ScalarStringDomain, { kind: "cofinite" }> =>
      d.kind === "cofinite" && d.minLen === 0 && d.maxLen === Infinity
  );
  const allExact = nonNone.every(
    (d): d is Extract<ScalarStringDomain, { kind: "finite" | "cofinite" }> =>
      d.kind === "finite" || d.kind === "cofinite"
  );

  if (fullCofinites.length >= 2) {
    if (allExact) {
      const candidates = new Set<string>();
      for (const d of nonNone) {
        if (d.kind === "finite") {
          for (const v of d.values) candidates.add(v);
        } else {
          for (const v of d.excluded) candidates.add(v);
        }
      }
      const exactBranches = nonNone as Array<
        Extract<ScalarStringDomain, { kind: "finite" | "cofinite" }>
      >;
      return finiteStringDomain(
        [...candidates].filter(
          (v) =>
            exactBranches.filter((branch) => domainContainsExact(branch, v))
              .length === 1
        )
      );
    }
    const emptyFullCount = fullCofinites.filter((d) => d.excluded.size === 0).length;
    if (emptyFullCount >= 2) return STRING_DOMAIN_NONE;
    return someStringDomain(new Set(), 0, Infinity);
  }

  if (
    fullCofinites.length === 1 &&
    nonNone.every((d) => d === fullCofinites[0] || d.kind === "finite")
  ) {
    const exactBranches = nonNone as Array<
      Extract<ScalarStringDomain, { kind: "finite" | "cofinite" }>
    >;
    const interesting = new Set<string>(fullCofinites[0].excluded);
    for (const d of nonNone) {
      if (d.kind === "finite") {
        for (const v of d.values) interesting.add(v);
      }
    }
    const excluded = new Set<string>();
    for (const v of interesting) {
      const hits = exactBranches.filter((branch) =>
        domainContainsExact(branch, v)
      ).length;
      if (hits !== 1) excluded.add(v);
    }
    return cofiniteStringDomain(excluded, 0, Infinity);
  }

  if (nonNone.every((d) => d.kind === "finite")) {
    const counts = new Map<string, number>();
    for (const d of nonNone) {
      for (const v of d.values) {
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
    }
    return finiteStringDomain(
      [...counts.entries()].filter(([, c]) => c === 1).map(([v]) => v)
    );
  }

  const minLen = Math.min(...nonNone.map(domainMinLen));
  const maxLen = Math.max(...nonNone.map(domainMaxLen));
  return someStringDomain(new Set(), minLen, maxLen);
}

/**
 * Exact concrete string matcher used whenever a schema yields a finite
 * candidate set across `const`/`enum`/`allOf`/`oneOf`/`not` (F104, F108).
 */
function matchesStringSchema(
  schema: unknown,
  value: string,
  depth = 0
): boolean {
  if (schema === false) return false;
  if (schema === true || schema == null) return true;
  if (!isJsonRecord(schema) || depth > 8) return true;
  if (schema.__incompatibleScalarString === true) return false;
  if (
    schema.items !== undefined ||
    schema.prefixItems !== undefined ||
    typeof schema.minItems === "number" ||
    typeof schema.maxItems === "number" ||
    typeof schema.minCount === "number" ||
    schema.properties !== undefined ||
    Array.isArray(schema.required) ||
    schema.additionalProperties !== undefined
  ) {
    return false;
  }
  if (schema.type !== undefined) {
    if (typeof schema.type === "string") {
      if (schema.type.trim().toLowerCase() !== "string") return false;
    } else if (Array.isArray(schema.type)) {
      if (
        !schema.type.some(
          (entry) =>
            typeof entry === "string" && entry.trim().toLowerCase() === "string"
        )
      ) {
        return false;
      }
    } else {
      return false;
    }
  }
  if ("const" in schema && schema.const !== undefined && schema.const !== value) {
    return false;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return false;
  }
  if (typeof schema.minLength === "number" && value.length < schema.minLength) {
    return false;
  }
  if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
    return false;
  }
  if (typeof schema.pattern === "string") {
    try {
      if (!new RegExp(schema.pattern).test(value)) return false;
    } catch {
      // Ignore invalid regex patterns.
    }
  }
  if (
    Array.isArray(schema.allOf) &&
    !schema.allOf.every((branch) => matchesStringSchema(branch, value, depth + 1))
  ) {
    return false;
  }
  if (
    Array.isArray(schema.anyOf) &&
    !schema.anyOf.some((branch) => matchesStringSchema(branch, value, depth + 1))
  ) {
    return false;
  }
  if (Array.isArray(schema.oneOf)) {
    const hits = schema.oneOf.filter((branch) =>
      matchesStringSchema(branch, value, depth + 1)
    ).length;
    if (hits !== 1) return false;
  }
  if (
    "not" in schema &&
    schema.not !== undefined &&
    matchesStringSchema(schema.not, value, depth + 1)
  ) {
    return false;
  }
  return true;
}

/**
 * Cofinite + length-bounded abstract string-domain evaluator for JSON Schema /
 * input descriptors, paired with concrete `matchesStringSchema` filtering
 * whenever a finite candidate set is available (F104, F108).
 */
function evaluateScalarStringDomain(
  schema: unknown,
  depth = 0
): ScalarStringDomain {
  if (schema === false) return STRING_DOMAIN_NONE;
  if (schema === true || schema == null) return STRING_DOMAIN_ALL;
  if (!isJsonRecord(schema)) return STRING_DOMAIN_ALL;
  if (depth > 8) return someStringDomain(new Set(), 0, Infinity);
  if (schema.__incompatibleScalarString === true) return STRING_DOMAIN_NONE;
  if (
    schema.items !== undefined ||
    schema.prefixItems !== undefined ||
    typeof schema.minItems === "number" ||
    typeof schema.maxItems === "number" ||
    typeof schema.minCount === "number" ||
    schema.properties !== undefined ||
    Array.isArray(schema.required) ||
    schema.additionalProperties !== undefined
  ) {
    return STRING_DOMAIN_NONE;
  }
  if (schema.type !== undefined) {
    if (typeof schema.type === "string") {
      if (schema.type.trim().toLowerCase() !== "string") {
        return STRING_DOMAIN_NONE;
      }
    } else if (Array.isArray(schema.type)) {
      const hasString = schema.type.some(
        (entry) =>
          typeof entry === "string" && entry.trim().toLowerCase() === "string"
      );
      if (!hasString) return STRING_DOMAIN_NONE;
    } else {
      return STRING_DOMAIN_NONE;
    }
  }

  const minLen =
    typeof schema.minLength === "number" && Number.isFinite(schema.minLength)
      ? schema.minLength
      : 0;
  const maxLen =
    typeof schema.maxLength === "number" && Number.isFinite(schema.maxLength)
      ? schema.maxLength
      : Infinity;
  let domain: ScalarStringDomain = cofiniteStringDomain(
    new Set(),
    minLen,
    maxLen
  );
  if (domain.kind === "none") return STRING_DOMAIN_NONE;

  if ("const" in schema && schema.const !== undefined) {
    if (typeof schema.const !== "string") return STRING_DOMAIN_NONE;
    domain = intersectStringDomains(domain, finiteStringDomain([schema.const]));
  }
  if (Array.isArray(schema.enum)) {
    const strings = schema.enum.filter(
      (entry): entry is string => typeof entry === "string"
    );
    domain = intersectStringDomains(domain, finiteStringDomain(strings));
  }
  if (
    domain.kind === "cofinite" &&
    (typeof schema.pattern === "string" ||
      typeof schema.format === "string" ||
      typeof schema.contentMediaType === "string" ||
      typeof schema.mediaType === "string")
  ) {
    domain = someStringDomain(domain.excluded, domain.minLen, domain.maxLen);
  }
  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      domain = intersectStringDomains(
        domain,
        evaluateScalarStringDomain(branch, depth + 1)
      );
    }
  }
  if (Array.isArray(schema.anyOf)) {
    let union: ScalarStringDomain = STRING_DOMAIN_NONE;
    for (const branch of schema.anyOf) {
      union = unionStringDomains(
        union,
        evaluateScalarStringDomain(branch, depth + 1)
      );
    }
    domain = intersectStringDomains(domain, union);
  }
  if (Array.isArray(schema.oneOf)) {
    const exclusive = oneOfStringDomains(
      schema.oneOf.map((branch) => evaluateScalarStringDomain(branch, depth + 1))
    );
    domain = intersectStringDomains(domain, exclusive);
  }
  if ("not" in schema && schema.not !== undefined) {
    domain = intersectStringDomains(
      domain,
      negateStringDomain(evaluateScalarStringDomain(schema.not, depth + 1))
    );
  }
  if (domain.kind === "finite") {
    domain = finiteStringDomain(
      [...domain.values].filter((v) => matchesStringSchema(schema, v, depth))
    );
  }
  return domain;
}

function schemaPermitsScalarString(schema: unknown, depth = 0): boolean {
  return evaluateScalarStringDomain(schema, depth).kind !== "none";
}

function isNonTextMediaPropertySchema(prop: unknown, depth = 0): boolean {
  if (prop === false) return true;
  if (!isJsonRecord(prop) || depth > 8) return false;
  if (
    prop.__incompatibleMedia === true ||
    prop.__incompatibleScalarString === true ||
    !schemaPermitsScalarString(prop, depth)
  ) {
    return true;
  }
  const mediaType =
    typeof prop.contentMediaType === "string"
      ? prop.contentMediaType.toLowerCase()
      : typeof prop.mediaType === "string"
        ? prop.mediaType.toLowerCase()
        : "";
  if (
    mediaType &&
    !mediaType.startsWith("text/") &&
    mediaType !== "application/json"
  ) {
    return true;
  }
  const format = typeof prop.format === "string" ? prop.format.toLowerCase() : "";
  if (
    format === "uri" ||
    format === "url" ||
    format === "binary" ||
    format === "byte" ||
    format === "data-url"
  ) {
    return true;
  }
  if (Array.isArray(prop.allOf)) {
    if (prop.allOf.some((branch) => isNonTextMediaPropertySchema(branch, depth + 1))) {
      return true;
    }
  }
  if (Array.isArray(prop.anyOf)) {
    if (
      !prop.anyOf.some(
        (branch) =>
          schemaPermitsScalarString(branch, depth + 1) &&
          !isNonTextMediaPropertySchema(branch, depth + 1)
      )
    ) {
      return true;
    }
  }
  if (Array.isArray(prop.oneOf)) {
    if (
      !prop.oneOf.some(
        (branch) =>
          schemaPermitsScalarString(branch, depth + 1) &&
          !isNonTextMediaPropertySchema(branch, depth + 1)
      )
    ) {
      return true;
    }
  }
  return false;
}

interface RequiredInputSpec {
  readonly name: string;
  readonly schema: Record<string, unknown> | null;
}

function mergeKreaInputSchemas(
  existing: Record<string, unknown> | null | undefined,
  incoming: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!existing && !incoming) return null;
  if (!existing) {
    const copy: Record<string, unknown> = { ...incoming };
    if (!schemaPermitsScalarString(incoming)) {
      copy.__incompatibleScalarString = true;
    }
    if (isNonTextMediaPropertySchema(incoming)) {
      copy.__incompatibleMedia = true;
    }
    return copy;
  }
  if (!incoming) return { ...existing };
  const merged: Record<string, unknown> = { ...existing, ...incoming };
  if (existing.type === "array" || incoming.type === "array") {
    merged.type = "array";
  }
  const minItemsValues = [existing.minItems, incoming.minItems].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v)
  );
  if (minItemsValues.length > 0) {
    merged.minItems = Math.max(...minItemsValues);
  }
  const minCountValues = [existing.minCount, incoming.minCount].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v)
  );
  if (minCountValues.length > 0) {
    merged.minCount = Math.max(...minCountValues);
  }
  if (!schemaPermitsScalarString(existing) || !schemaPermitsScalarString(incoming)) {
    merged.__incompatibleScalarString = true;
  }
  if (isNonTextMediaPropertySchema(existing) || isNonTextMediaPropertySchema(incoming)) {
    merged.__incompatibleMedia = true;
  }
  if (existing.contentMediaType !== undefined && incoming.contentMediaType === undefined) {
    merged.contentMediaType = existing.contentMediaType;
  }
  if (existing.mediaType !== undefined && incoming.mediaType === undefined) {
    merged.mediaType = existing.mediaType;
  }
  if (existing.format !== undefined && incoming.format === undefined) {
    merged.format = existing.format;
  }
  return merged;
}

function collectRequiredInputSpecs(entry: Record<string, unknown>): RequiredInputSpec[] {
  const requiredNames = new Set<string>();
  const schemasByName = new Map<string, Record<string, unknown> | null>();

  const mergeSchema = (name: string, schema: unknown) => {
    if (schema === false) {
      schemasByName.set(
        name,
        mergeKreaInputSchemas(schemasByName.get(name), {
          __incompatibleScalarString: true,
          __incompatibleMedia: true
        })
      );
      return;
    }
    if (!isJsonRecord(schema)) return;
    schemasByName.set(name, mergeKreaInputSchemas(schemasByName.get(name), schema));
  };

  if (isJsonRecord(entry.inputSchema) && isJsonRecord(entry.inputSchema.properties)) {
    for (const [key, prop] of Object.entries(entry.inputSchema.properties)) {
      mergeSchema(key, prop);
    }
  }
  if (Array.isArray(entry.inputs)) {
    for (const item of entry.inputs) {
      if (!isJsonRecord(item)) continue;
      const name = item.name ?? item.id ?? item.field;
      if (typeof name !== "string" || !name.trim()) continue;
      mergeSchema(name, item);
      if (item.required === true || item.required === "required") {
        requiredNames.add(name);
      }
    }
  } else if (isJsonRecord(entry.inputs)) {
    for (const [key, val] of Object.entries(entry.inputs)) {
      mergeSchema(key, val);
      if (val === "required" || (isJsonRecord(val) && val.required === true)) {
        requiredNames.add(key);
      }
    }
  }

  const requiredInputs = readStringArray(
    entry.requiredInputs ?? entry.required_inputs
  );
  if (requiredInputs) {
    for (const name of requiredInputs) requiredNames.add(name);
  }
  if (
    isJsonRecord(entry.inputSchema) &&
    Array.isArray(entry.inputSchema.required)
  ) {
    const schemaReq = readStringArray(entry.inputSchema.required);
    if (schemaReq) {
      for (const name of schemaReq) requiredNames.add(name);
    }
  }

  return [...requiredNames].map((name) => ({
    name,
    schema: schemasByName.get(name) ?? null
  }));
}

function requiresUnsupportedAudioInputForTask(
  entry: Record<string, unknown>,
  allowedParams: ReadonlySet<string>
): boolean {
  if (requiresAudioInput(entry)) return true;
  for (const spec of collectRequiredInputSpecs(entry)) {
    if (isNonTextMediaPropertySchema(spec.schema)) {
      return true;
    }
    const normalized = splitInputTokens(spec.name).join("_");
    if (!allowedParams.has(normalized)) {
      return true;
    }
  }
  return false;
}

function collectRequiredInputNames(entry: Record<string, unknown>): string[] {
  return collectRequiredInputSpecs(entry).map((spec) => spec.name);
}

function requiresAudioInput(entry: Record<string, unknown>): boolean {
  if (
    entry.requiresAudio === true ||
    entry.requires_audio === true ||
    entry.audioRequired === true ||
    entry.audio_required === true
  ) {
    return true;
  }
  if (collectRequiredInputNames(entry).some(isAudioInputName)) {
    return true;
  }
  const inputs = readStringArray(entry.inputs);
  if (inputs) {
    const lower = new Set(inputs.map((v) => v.trim().toLowerCase()));
    if (
      inputs.some(isAudioInputName) &&
      !lower.has("text") &&
      !lower.has("prompt")
    ) {
      return true;
    }
  }
  return false;
}

function requiresEndFrameInput(entry: Record<string, unknown>): boolean {
  if (
    entry.requiresEndFrame === true ||
    entry.requires_end_frame === true ||
    entry.endFrameRequired === true ||
    entry.end_frame_required === true
  ) {
    return true;
  }
  return collectRequiredInputNames(entry).some(isEndFrameInputName);
}

function requiresImageInput(entry: Record<string, unknown>): boolean {
  if (
    entry.requiresImage === true ||
    entry.requires_image === true ||
    entry.imageRequired === true ||
    entry.image_required === true ||
    requiresEndFrameInput(entry)
  ) {
    return true;
  }
  if (collectRequiredInputNames(entry).some(isImageInputName)) {
    return true;
  }
  const inputs = readStringArray(entry.inputs);
  if (inputs) {
    const lower = new Set(inputs.map((v) => v.trim().toLowerCase()));
    if (
      inputs.some(isImageInputName) &&
      !lower.has("text") &&
      !lower.has("prompt")
    ) {
      return true;
    }
  }
  return false;
}

function requiresVideoInput(entry: Record<string, unknown>): boolean {
  if (
    entry.requiresVideo === true ||
    entry.requires_video === true ||
    entry.videoRequired === true ||
    entry.video_required === true
  ) {
    return true;
  }
  if (collectRequiredInputNames(entry).some(isVideoInputName)) {
    return true;
  }
  const inputs = readStringArray(entry.inputs);
  if (inputs) {
    const lower = new Set(inputs.map((v) => v.trim().toLowerCase()));
    if (
      inputs.some(isVideoInputName) &&
      !lower.has("text") &&
      !lower.has("prompt") &&
      !inputs.some(isImageInputName)
    ) {
      return true;
    }
  }
  return false;
}

interface ExplicitTaskMetadata {
  present: boolean;
  enabled: string[];
  disabled: string[];
}

function extractExplicitTaskMetadata(
  entry: Record<string, unknown>,
  ignoreGeneric: readonly string[]
): ExplicitTaskMetadata {
  const ignored = new Set(ignoreGeneric.map((s) => s.toLowerCase()));
  const isIgnored = (raw: string): boolean =>
    ignored.has(raw.trim().toLowerCase().replace(/[\s-]+/g, "_"));

  let present = false;
  const enabled: string[] = [];
  const disabled: string[] = [];

  for (const key of EXPLICIT_TASK_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(entry, key)) continue;
    const val = entry[key];
    if (val === undefined || val === null) continue;

    if (typeof val === "string") {
      // Any explicitly supplied task/capability field is authoritative, even
      // when empty (`""`) or carrying only a generic category token.
      present = true;
      const trimmed = val.trim();
      if (trimmed && !isIgnored(trimmed)) {
        enabled.push(trimmed);
      }
    } else if (Array.isArray(val)) {
      present = true;
      const stringItems = val
        .filter((item): item is string => typeof item === "string")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const item of stringItems) {
        if (!isIgnored(item)) {
          enabled.push(item);
        }
      }
    } else if (isJsonRecord(val)) {
      present = true;
      for (const [capKey, capVal] of Object.entries(val)) {
        if (isIgnored(capKey)) continue;
        if (capVal === true) {
          enabled.push(capKey);
        } else if (capVal === false) {
          disabled.push(capKey);
        } else if (typeof capVal === "string" && capVal.trim()) {
          if (capVal.trim().toLowerCase() === "false") {
            disabled.push(capKey);
          } else {
            enabled.push(capKey);
          }
        }
      }
    }
  }

  return { present, enabled, disabled };
}

function normalizeImageTaskToken(raw: string): string | null {
  const token = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (token === "text_to_image" || token === "t2i" || token === "text2image") {
    return "text_to_image";
  }
  if (
    token === "image_to_image" ||
    token === "i2i" ||
    token === "image2image" ||
    token === "edit_image" ||
    token === "image_edit"
  ) {
    return "image_to_image";
  }
  if (
    token === "remove_background" ||
    token === "background_removal" ||
    token === "rembg" ||
    token === "remove_bg"
  ) {
    return "remove_background";
  }
  if (
    token === "upscale_image" ||
    token === "image_upscale" ||
    token === "enhance_image" ||
    token === "image_enhance" ||
    token === "upscale"
  ) {
    return "upscale_image";
  }
  return null;
}

function normalizeVideoTaskToken(raw: string): string | null {
  const token = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (token === "text_to_video" || token === "t2v" || token === "text2video") {
    return "text_to_video";
  }
  if (token === "image_to_video" || token === "i2v" || token === "image2video") {
    return "image_to_video";
  }
  if (
    token === "upscale_video" ||
    token === "video_upscale" ||
    token === "video_upscaling" ||
    token === "enhance_video" ||
    token === "video_enhance"
  ) {
    return "upscale_video";
  }
  return null;
}

function normalize3DTaskToken(raw: string): string | null {
  const token = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (token === "text_to_3d" || token === "t23d" || token === "text23d") {
    return "text_to_3d";
  }
  if (token === "image_to_3d" || token === "i23d" || token === "image23d") {
    return "image_to_3d";
  }
  return null;
}

function resolveKreaImageTasks(
  entry: Record<string, unknown>,
  category: "image" | "enhance"
): string[] {
  const needsVideo = requiresVideoInput(entry);
  if (needsVideo) {
    // No Krea image/enhance operation sends a source video.
    return [];
  }
  const meta = extractExplicitTaskMetadata(
    entry,
    category === "enhance" ? ["enhance", "image"] : ["image"]
  );
  const needsImage = requiresImageInput(entry);
  const disallowT2I =
    needsImage ||
    entry.supportsTextToImage === false ||
    entry.supports_text_to_image === false ||
    entry.textToImage === false ||
    entry.text_to_image === false;

  if (meta.present) {
    const tasks = new Set<string>();
    for (const raw of meta.enabled) {
      const normalized = normalizeImageTaskToken(raw);
      if (normalized) tasks.add(normalized);
    }
    for (const raw of meta.disabled) {
      const normalized = normalizeImageTaskToken(raw);
      if (normalized) tasks.delete(normalized);
    }
    if (disallowT2I) {
      tasks.delete("text_to_image");
    }
    return [...tasks];
  }

  if (category === "enhance") {
    return ["upscale_image"];
  }
  if (disallowT2I) {
    return ["image_to_image"];
  }
  return ["text_to_image", "image_to_image", "remove_background"];
}

function resolveKreaVideoTasks(entry: Record<string, unknown>): string[] {
  const meta = extractExplicitTaskMetadata(entry, ["video"]);
  const needsImage = requiresImageInput(entry);
  const needsVideo = requiresVideoInput(entry);
  const disallowT2V =
    needsImage ||
    needsVideo ||
    entry.supportsTextToVideo === false ||
    entry.supports_text_to_video === false ||
    entry.textToVideo === false ||
    entry.text_to_video === false;

  const tasks = new Set<string>(
    meta.present ? [] : ["text_to_video", "image_to_video", "upscale_video"]
  );
  if (meta.present) {
    for (const raw of meta.enabled) {
      const normalized = normalizeVideoTaskToken(raw);
      if (normalized) tasks.add(normalized);
    }
    for (const raw of meta.disabled) {
      const normalized = normalizeVideoTaskToken(raw);
      if (normalized) tasks.delete(normalized);
    }
  }

  // Intersect every advertised operation with the inputs Krea actually sends:
  // `textToVideo` sends prompt only; `imageToVideo` sends start/end images
  // (no video); `upscaleVideo` sends `video_url` only (no image).
  if (disallowT2V) {
    tasks.delete("text_to_video");
  }
  if (needsVideo) {
    tasks.delete("image_to_video");
  }
  if (needsImage) {
    tasks.delete("upscale_video");
  }
  return [...tasks];
}

function resolveKrea3DTasks(entry: Record<string, unknown>): string[] {
  if (requiresVideoInput(entry)) {
    // No Krea 3D operation sends a source video.
    return [];
  }
  const meta = extractExplicitTaskMetadata(entry, ["3d", "model3d"]);
  const needsImage = requiresImageInput(entry);
  const disallowT23D =
    needsImage ||
    entry.supportsTextTo3D === false ||
    entry.supports_text_to_3d === false ||
    entry.textTo3D === false ||
    entry.text_to_3d === false;

  if (meta.present) {
    const tasks = new Set<string>();
    for (const raw of meta.enabled) {
      const normalized = normalize3DTaskToken(raw);
      if (normalized) tasks.add(normalized);
    }
    for (const raw of meta.disabled) {
      const normalized = normalize3DTaskToken(raw);
      if (normalized) tasks.delete(normalized);
    }
    if (disallowT23D) {
      tasks.delete("text_to_3d");
    }
    return [...tasks];
  }

  if (disallowT23D) {
    return ["image_to_3d"];
  }
  return ["text_to_3d", "image_to_3d"];
}

/**
 * Derive which NodeTool audio generation tasks a Krea `audio` catalog entry
 * actually supports. Explicit task/capability metadata (including empty lists
 * or boolean capability maps) is authoritative and never falls back to name/id
 * matching when present; loose descriptive `tags` are never treated as task
 * declarations; non-generation audio operations (transcription, STT, ASR,
 * speech-to-speech, VAD, diarization) are excluded.
 */
function classifyKreaAudioTasks(
  entry: Record<string, unknown>
): Set<KreaAudioTask> {
  const tasks = new Set<KreaAudioTask>();
  // Krea's TTS, music, and sound-effect methods send only their unconditional
  // text/prompt/model inputs — exclude models requiring unsupported fields or
  // non-text media schemas (F15, F94).
  if (requiresImageInput(entry) || requiresVideoInput(entry)) {
    return tasks;
  }
  const canRunTts = !requiresUnsupportedAudioInputForTask(
    entry,
    KREA_TTS_REQUIRED_PARAMS
  );
  const canRunMusicOrSfx = !requiresUnsupportedAudioInputForTask(
    entry,
    KREA_MUSIC_SOUND_REQUIRED_PARAMS
  );
  if (!canRunTts && !canRunMusicOrSfx) {
    return tasks;
  }
  const filterByBuilderCompatibility = (
    candidate: Set<KreaAudioTask>
  ): Set<KreaAudioTask> => {
    if (!canRunTts) candidate.delete("text_to_speech");
    if (!canRunMusicOrSfx) {
      candidate.delete("text_to_music");
      candidate.delete("text_to_sound");
    }
    return candidate;
  };
  const meta = extractExplicitTaskMetadata(entry, ["audio"]);

  if (meta.present) {
    for (const raw of meta.enabled) {
      const normalized = raw.toLowerCase().replace(/[\s-]+/g, "_");
      if (EXCLUDED_AUDIO_PATTERN.test(raw)) {
        continue;
      }
      if (EXPLICIT_TTS_TOKENS.has(normalized)) {
        tasks.add("text_to_speech");
      }
      if (EXPLICIT_MUSIC_TOKENS.has(normalized)) {
        tasks.add("text_to_music");
      }
      if (EXPLICIT_SFX_TOKENS.has(normalized)) {
        tasks.add("text_to_sound");
      }
    }
    for (const raw of meta.disabled) {
      const normalized = raw.toLowerCase().replace(/[\s-]+/g, "_");
      if (EXPLICIT_TTS_TOKENS.has(normalized)) tasks.delete("text_to_speech");
      if (EXPLICIT_MUSIC_TOKENS.has(normalized)) tasks.delete("text_to_music");
      if (EXPLICIT_SFX_TOKENS.has(normalized)) tasks.delete("text_to_sound");
    }
    return filterByBuilderCompatibility(tasks);
  }

  const rawId = normalizeKreaModelId(String(entry.id ?? entry.model ?? "").trim());
  const label = String(entry.name ?? entry.title ?? "").trim();
  const description = typeof entry.description === "string" ? entry.description.trim() : "";
  const tags = collectStringValues(entry, ["tags"]);

  // Exclude non-generation audio models strictly before matching loose
  // id, name, or description keywords such as "speech".
  if (
    EXCLUDED_AUDIO_PATTERN.test(rawId) ||
    EXCLUDED_AUDIO_PATTERN.test(label) ||
    EXCLUDED_AUDIO_PATTERN.test(description) ||
    tags.some((tag) => EXCLUDED_AUDIO_PATTERN.test(tag))
  ) {
    return tasks;
  }

  const identityText = `${rawId} ${label}`.trim();
  if (identityText) {
    if (TTS_PATTERN.test(identityText)) tasks.add("text_to_speech");
    if (MUSIC_PATTERN.test(identityText)) tasks.add("text_to_music");
    if (SFX_PATTERN.test(identityText)) tasks.add("text_to_sound");
    if (tasks.size > 0) {
      return filterByBuilderCompatibility(tasks);
    }
  }

  if (description) {
    if (TTS_PATTERN.test(description)) tasks.add("text_to_speech");
    if (MUSIC_PATTERN.test(description)) tasks.add("text_to_music");
    if (SFX_PATTERN.test(description)) tasks.add("text_to_sound");
  }

  return filterByBuilderCompatibility(tasks);
}

export class KreaProvider extends BaseProvider {
  private readonly client: StreamableHttpMcpClient;
  private readonly pollIntervalMs: number;
  private uploadUrlCache: {
    credKey: string;
    credentialUsed: string;
    url: string;
    expiresAt: number;
  } | null = null;
  private readonly modelCache = new Map<
    string,
    { at: number; entries: Record<string, unknown>[] }
  >();

  static override requiredSecrets(): string[] {
    return ["KREA_API_KEY"];
  }

  constructor(options: KreaProviderOptions | Record<string, unknown> = {}) {
    const providerId =
      typeof options.providerId === "string" && options.providerId.trim().length > 0
        ? (options.providerId.trim() as ProviderId)
        : PROVIDER_IDS.KREA;
    super(providerId);
    const authMode =
      options.authMode === "api_key" || options.authMode === "oauth"
        ? options.authMode
        : "auto";
    const oauthToken =
      authMode !== "api_key" && typeof options.KREA_ACCESS_TOKEN === "string"
        ? options.KREA_ACCESS_TOKEN.trim()
        : "";
    const apiKey =
      authMode !== "oauth" && typeof options.KREA_API_KEY === "string"
        ? options.KREA_API_KEY.trim()
        : "";
    const resolveAccessToken =
      authMode !== "api_key" &&
      (authMode === "oauth" || oauthToken || !apiKey) &&
      typeof options._resolveAccessToken === "function"
        ? (options._resolveAccessToken as () => Promise<string | null>)
        : undefined;
    // Prefer OAuth so workspace compute units are spent rather than API balance.
    const token =
      authMode === "oauth"
        ? oauthToken
        : authMode === "api_key"
          ? apiKey
          : oauthToken || apiKey;
    if (!token && !resolveAccessToken) {
      if (authMode === "oauth") {
        throw new Error(
          "Krea (your account) requires signing in with Krea in Settings -> Models & Providers."
        );
      }
      if (authMode === "api_key") {
        throw new Error(
          "Krea requires setting KREA_API_KEY in Settings -> Models & Providers."
        );
      }
      throw new Error(
        "Krea requires signing in with Krea or setting KREA_API_KEY in Settings -> Models & Providers."
      );
    }
    this.pollIntervalMs =
      typeof options.pollIntervalMs === "number" &&
      Number.isFinite(options.pollIntervalMs) &&
      options.pollIntervalMs > 0
        ? options.pollIntervalMs
        : POLL_INTERVAL_MS;
    this.client = new StreamableHttpMcpClient({
      url: KREA_MCP_URL,
      accessToken: token || undefined,
      getAccessToken: resolveAccessToken,
      providerName: authMode === "oauth" ? "Krea (account)" : "Krea",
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
      "upscale_image",
      "remove_background",
      "text_to_video",
      "image_to_video",
      "upscale_video",
      "text_to_3d",
      "image_to_3d",
      "text_to_speech",
      "text_to_music",
      "text_to_sound"
    ];
  }

  override getCapabilities(): ProviderCapability[] {
    return [...this.declaredCapabilities()];
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error(`${this.provider} does not support chat generation`);
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error(`${this.provider} does not support chat generation`);
  }

  private async listCategoryModels(
    category: "image" | "video" | "enhance" | "3d" | "audio",
    forceRefresh = false
  ): Promise<{ entries: Record<string, unknown>[]; credKey: string } | null> {
    let preCredKey: string;
    try {
      preCredKey = await this.client.currentCredentialKey();
    } catch {
      return null;
    }
    const preCacheKey = `${category}:${preCredKey}`;
    if (!forceRefresh) {
      const cached = this.modelCache.get(preCacheKey);
      if (cached && Date.now() - cached.at < MODELS_CACHE_TTL_MS) {
        return { entries: cached.entries, credKey: preCredKey };
      }
    }
    try {
      const { data, credentialUsed } = await this.client.callJsonWithMeta(
        "list_models",
        {
          category,
          type: category
        },
        { idempotent: true }
      );
      const entries = extractListEntries(data).filter(
        (entry) => entry.deprecated !== true
      );
      // Cache under the credential that actually completed the successful
      // request (which may differ from `preCredKey` after a 401 retry).
      const postCredKey = this.client.credentialKeyFor(credentialUsed);
      this.modelCache.set(`${category}:${postCredKey}`, {
        at: Date.now(),
        entries
      });
      return { entries, credKey: postCredKey };
    } catch {
      return null;
    }
  }

  private async fetchCategoryModels(
    category: "image" | "video" | "enhance" | "3d" | "audio"
  ): Promise<Record<string, unknown>[]> {
    return (await this.listCategoryModels(category))?.entries ?? [];
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    let [imageRes, enhanceRes] = await Promise.all([
      this.listCategoryModels("image"),
      this.listCategoryModels("enhance")
    ]);
    // Reconcile both categories against the active credential even when one
    // category failed (e.g. cached A enhance + 401->503 B image) so a stale
    // account's catalog never leaks into the result.
    const currentCredKey = await this.client
      .currentCredentialKey()
      .catch(() => null);
    if (currentCredKey) {
      if (imageRes && imageRes.credKey !== currentCredKey) {
        imageRes = await this.listCategoryModels("image", true);
      }
      if (enhanceRes && enhanceRes.credKey !== currentCredKey) {
        enhanceRes = await this.listCategoryModels("enhance", true);
      }
    }
    const finalCredKey = await this.client
      .currentCredentialKey()
      .catch(() => null);
    if (!finalCredKey) {
      // Active credential was lost/disconnected; never return stale previous-account models.
      return [];
    }
    if (imageRes && imageRes.credKey !== finalCredKey) imageRes = null;
    if (enhanceRes && enhanceRes.credKey !== finalCredKey) enhanceRes = null;
    if (imageRes && enhanceRes && imageRes.credKey !== enhanceRes.credKey) {
      enhanceRes = null;
    }
    const images = imageRes?.entries ?? [];
    const enhances = enhanceRes?.entries ?? [];
    if (images.length === 0 && enhances.length === 0) {
      return FALLBACK_IMAGE_MODELS.map((m) => ({ ...m, provider: this.provider }));
    }
    const rows = new Map<string, ImageModel>();
    for (const entry of images) {
      const rawId = String(entry.id ?? entry.model ?? "").trim();
      if (!rawId) continue;
      const tasks = resolveKreaImageTasks(entry, "image");
      if (tasks.length === 0) continue;
      const id = normalizeKreaModelId(rawId);
      const name = String(entry.name ?? entry.title ?? id);
      rows.set(id, {
        id,
        name: name.startsWith("Krea") ? name : `Krea · ${name}`,
        provider: this.provider,
        supportedTasks: tasks
      });
    }
    for (const entry of enhances) {
      const rawId = String(entry.id ?? entry.model ?? "").trim();
      if (!rawId) continue;
      const tasks = resolveKreaImageTasks(entry, "enhance");
      if (tasks.length === 0) continue;
      const id = normalizeKreaModelId(rawId);
      const existing = rows.get(id);
      if (existing) {
        existing.supportedTasks = [
          ...new Set([...(existing.supportedTasks ?? []), ...tasks])
        ];
      } else {
        const name = String(entry.name ?? entry.title ?? id);
        rows.set(id, {
          id,
          name: name.startsWith("Krea") ? name : `Krea · ${name}`,
          provider: this.provider,
          supportedTasks: tasks
        });
      }
    }
    return [...rows.values()];
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    const videos = await this.fetchCategoryModels("video");
    if (videos.length === 0) {
      return FALLBACK_VIDEO_MODELS.map((m) => ({ ...m, provider: this.provider }));
    }
    const rows: VideoModel[] = [];
    for (const entry of videos) {
      const rawId = String(entry.id ?? entry.model ?? "").trim();
      if (!rawId) continue;
      const tasks = resolveKreaVideoTasks(entry);
      if (tasks.length === 0) continue;
      const id = normalizeKreaModelId(rawId);
      const name = String(entry.name ?? entry.title ?? id);
      const endFrame = requiresEndFrameInput(entry) ? "required" : undefined;
      const row: VideoModel = {
        id,
        name: name.startsWith("Krea") ? name : `Krea · ${name}`,
        provider: this.provider,
        supportedTasks: tasks
      };
      if (endFrame) {
        row.endFrame = endFrame;
      }
      rows.push(row);
    }
    return rows;
  }

  override async getAvailable3DModels(): Promise<Model3D[]> {
    const models = await this.fetchCategoryModels("3d");
    if (models.length === 0) {
      return FALLBACK_3D_MODELS.map((m) => ({ ...m, provider: this.provider }));
    }
    const rows: Model3D[] = [];
    for (const entry of models) {
      const rawId = String(entry.id ?? entry.model ?? "").trim();
      if (!rawId) continue;
      const tasks = resolveKrea3DTasks(entry);
      if (tasks.length === 0) continue;
      const id = normalizeKreaModelId(rawId);
      const name = String(entry.name ?? entry.title ?? id);
      rows.push({
        id,
        name: name.startsWith("Krea") ? name : `Krea · ${name}`,
        provider: this.provider,
        supportedTasks: tasks,
        outputFormats: ["glb"]
      });
    }
    return rows;
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    const models = await this.fetchCategoryModels("audio");
    if (models.length === 0) {
      return FALLBACK_MUSIC_MODELS.map((m) => ({ ...m, provider: this.provider }));
    }
    const rows: MusicModel[] = [];
    for (const entry of models) {
      if (!classifyKreaAudioTasks(entry).has("text_to_music")) continue;
      const rawId = String(entry.id ?? entry.model ?? "").trim();
      if (!rawId) continue;
      const id = normalizeKreaModelId(rawId);
      const name = String(entry.name ?? entry.title ?? id);
      rows.push({
        id,
        name: name.startsWith("Krea") ? name : `Krea · ${name}`,
        provider: this.provider,
        supportedTasks: ["text_to_music"]
      });
    }
    return rows;
  }

  override async getAvailableSoundModels(): Promise<SoundModel[]> {
    const models = await this.fetchCategoryModels("audio");
    if (models.length === 0) {
      return FALLBACK_SOUND_MODELS.map((m) => ({ ...m, provider: this.provider }));
    }
    const rows: SoundModel[] = [];
    for (const entry of models) {
      if (!classifyKreaAudioTasks(entry).has("text_to_sound")) continue;
      const rawId = String(entry.id ?? entry.model ?? "").trim();
      if (!rawId) continue;
      const id = normalizeKreaModelId(rawId);
      const name = String(entry.name ?? entry.title ?? id);
      rows.push({
        id,
        name: name.startsWith("Krea") ? name : `Krea · ${name}`,
        provider: this.provider,
        supportedTasks: ["text_to_sound"]
      });
    }
    return rows;
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    const models = await this.fetchCategoryModels("audio");
    if (models.length === 0) {
      return FALLBACK_TTS_MODELS.map((m) => ({ ...m, provider: this.provider }));
    }
    const rows: TTSModel[] = [];
    for (const entry of models) {
      if (!classifyKreaAudioTasks(entry).has("text_to_speech")) continue;
      const rawId = String(entry.id ?? entry.model ?? "").trim();
      if (!rawId) continue;
      const id = normalizeKreaModelId(rawId);
      const name = String(entry.name ?? entry.title ?? id);
      const voices = readStringArray(entry.voices);
      const row: TTSModel = {
        id,
        name: name.startsWith("Krea") ? name : `Krea · ${name}`,
        provider: this.provider
      };
      if (voices) {
        row.voices = voices;
      }
      rows.push(row);
    }
    return rows;
  }

  /** Request a preflight cost quote without submitting a generation job. */
  async preflightQuote(
    tool:
      | "generate_image"
      | "generate_video"
      | "enhance_image"
      | "enhance_video"
      | "generate_3d"
      | "generate_audio"
      | "remove_background",
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    return this.client.callJson(
      tool,
      cleanArgs({ ...args, preflight: true }),
      { signal, idempotent: true }
    );
  }

  private async getPresignedUploadUrl(
    signal?: AbortSignal
  ): Promise<{ url: string; credentialUsed: string }> {
    const preCredKey = await this.client.currentCredentialKey(signal);
    if (
      this.uploadUrlCache &&
      this.uploadUrlCache.credKey === preCredKey &&
      Date.now() < this.uploadUrlCache.expiresAt
    ) {
      return {
        url: this.uploadUrlCache.url,
        credentialUsed: this.uploadUrlCache.credentialUsed
      };
    }
    const { data: res, credentialUsed } = await this.client.callJsonWithMeta(
      "get_upload_url",
      {},
      signal
    );
    const url = extractHttpsUrl(res, [
      "upload_url",
      "uploadUrl",
      "presigned_url",
      "presignedUrl",
      "url"
    ]);
    if (!url) {
      throw taggedError(
        "Krea get_upload_url returned no presigned URL",
        credentialUsed
      );
    }
    this.uploadUrlCache = {
      credKey: this.client.credentialKeyFor(credentialUsed),
      credentialUsed,
      url,
      expiresAt: Date.now() + UPLOAD_URL_TTL_MS
    };
    return { url, credentialUsed };
  }

  private async uploadAsset(
    bytes: Uint8Array,
    contentType: string,
    filename: string,
    signal?: AbortSignal
  ): Promise<string> {
    const { url: uploadUrl, credentialUsed } =
      await this.getPresignedUploadUrl(signal);
    const body = new FormData();
    body.set("file", new Blob([Uint8Array.from(bytes)], { type: contentType }), filename);
    let res: Response;
    try {
      res = await safeFetch(uploadUrl, { method: "POST", body, signal }, 0);
    } catch (err) {
      setErrorBillingCredential(err, credentialUsed);
      throw err;
    }
    if (!res.ok) {
      if (this.uploadUrlCache?.url === uploadUrl) {
        this.uploadUrlCache = null;
      }
      const err = Object.assign(
        new Error(`Krea asset upload failed with HTTP ${res.status}`),
        { status: res.status }
      );
      setErrorBillingCredential(err, credentialUsed);
      throw err;
    }
    const text = (await res.text()).trim();
    if (text.startsWith("https://")) {
      return text;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      const url = extractHttpsUrl(parsed, ["url", "asset_url", "assetUrl"]);
      if (url) return url;
    } catch {
      // Fall through to error below.
    }
    throw taggedError(
      "Krea asset upload returned no HTTPS asset URL",
      credentialUsed
    );
  }

  private uploadImage(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
    const mime = sniffImageMime(bytes) ?? "image/png";
    const ext = mime.split("/")[1] || "png";
    return this.uploadAsset(bytes, mime, `reference.${ext}`, signal);
  }

  private async submitAndDownload(
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutSeconds?: number | null
  ): Promise<{ bytes: Uint8Array; contentType: string | null; url: string }> {
    // Submit once so a retry never spends compute units or API balance twice.
    const { data: submitted, credentialUsed: submitCred } =
      await this.client.callJsonWithMeta(tool, cleanArgs(args), signal);
    const jobId = extractJobId(submitted);
    if (jobId) {
      await recordGenerationReceiptAsync({ provider_request_id: jobId });
    }

    const initialStatus = readStatus(submitted);
    if (KREA_TERMINAL_FAILURE_STATUSES.has(initialStatus)) {
      throw taggedError(
        `Krea ${tool} failed: ${readErrorMessage(submitted)}`,
        submitCred
      );
    }
    const pollTimeoutMs =
      timeoutSeconds && timeoutSeconds > 0
        ? timeoutSeconds * 1000
        : DEFAULT_POLL_TIMEOUT_MS;
    // Accept immediate output only for documented terminal success states or a
    // synchronous response with no async job handle; ignore intermediate preview
    // states such as `intermediate-complete`.
    const isImmediateSuccess =
      KREA_TERMINAL_SUCCESS_STATUSES.has(initialStatus) ||
      (!jobId && initialStatus === "");
    if (isImmediateSuccess) {
      const immediateUrl = extractHttpsUrl(submitted);
      if (immediateUrl) {
        const dlDeadline = createDeadlineSignal(
          pollTimeoutMs,
          signal,
          `Krea ${tool} timed out before downloading output`
        );
        try {
          const downloaded = await downloadMcpMedia(
            immediateUrl,
            "Krea",
            dlDeadline.signal
          );
          return { ...downloaded, url: immediateUrl };
        } catch (err) {
          if (dlDeadline.didTimeout()) {
            throw taggedError(
              `Krea ${tool} timed out before downloading output`,
              submitCred
            );
          }
          setErrorBillingCredential(err, submitCred);
          throw err;
        } finally {
          dlDeadline.dispose();
        }
      }
      if (KREA_TERMINAL_SUCCESS_STATUSES.has(initialStatus)) {
        throw taggedError(
          `Krea ${tool} completed without an output URL`,
          submitCred
        );
      }
    }
    if (!jobId) {
      throw taggedError(
        `Krea ${tool} returned neither a job_id nor an output URL`,
        submitCred
      );
    }

    const timeoutMessage = `Krea job ${jobId} timed out before completing`;
    const deadline = createDeadlineSignal(pollTimeoutMs, signal, timeoutMessage);

    try {
      while (!deadline.signal.aborted && deadline.remainingMs() > 0) {
        deadline.signal.throwIfAborted();
        const { data: state, credentialUsed: pollCred } =
          await this.client.callJsonWithMeta(
            "get_job",
            { jobId },
            { signal: deadline.signal, idempotent: true }
          );
        const status = readStatus(state);
        if (KREA_TERMINAL_FAILURE_STATUSES.has(status)) {
          throw taggedError(
            `Krea job ${jobId} ${status}: ${readErrorMessage(state)}`,
            submitCred ?? pollCred
          );
        }
        // Only accept async outputs on documented terminal success states.
        // Non-terminal states including `intermediate-complete` may carry
        // preview URLs while generation is still in flight.
        if (KREA_TERMINAL_SUCCESS_STATUSES.has(status)) {
          const outputUrl = extractHttpsUrl(state);
          if (!outputUrl) {
            throw taggedError(
              `Krea job ${jobId} completed without an output URL`,
              submitCred ?? pollCred
            );
          }
          try {
            const downloaded = await downloadMcpMedia(
              outputUrl,
              "Krea",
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
    const { bytes } = await this.submitAndDownload(
      "generate_image",
      {
        model: normalizeKreaModelId(params.model.id),
        prompt: params.prompt,
        negative_prompt: params.negativePrompt ?? undefined,
        aspect_ratio: params.aspectRatio ?? undefined,
        resolution: params.resolution ?? undefined,
        seed: params.seed ?? undefined
      },
      params.signal
    );
    return bytes;
  }

  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    if (images.length === 0) {
      throw new Error("Krea image-to-image requires at least one reference image");
    }
    const urls = await Promise.all(
      images.map((img) => this.uploadImage(img, params.signal))
    );
    const { bytes } = await this.submitAndDownload(
      "generate_image",
      {
        model: normalizeKreaModelId(params.model.id),
        prompt: params.prompt,
        negative_prompt: params.negativePrompt ?? undefined,
        reference_images: urls,
        aspect_ratio: params.aspectRatio ?? undefined,
        resolution: params.resolution ?? undefined,
        seed: params.seed ?? undefined
      },
      params.signal
    );
    return bytes;
  }

  override async upscaleImage(
    image: Uint8Array,
    params: UpscaleImageParams
  ): Promise<Uint8Array> {
    const imageUrl = await this.uploadImage(image, params.signal);
    const { bytes } = await this.submitAndDownload(
      "enhance_image",
      {
        model: normalizeKreaModelId(params.model.id),
        image_url: imageUrl,
        prompt: params.prompt ?? undefined,
        scale: params.scale ?? undefined,
        resolution: params.resolution ?? undefined,
        creativity: params.creativity ?? undefined,
        seed: params.seed ?? undefined
      },
      params.signal
    );
    return bytes;
  }

  override async removeBackground(
    image: Uint8Array,
    params: RemoveBackgroundParams
  ): Promise<Uint8Array> {
    const imageUrl = await this.uploadImage(image);
    const { bytes } = await this.submitAndDownload("remove_background", {
      model: normalizeKreaModelId(params.model.id),
      image_url: imageUrl
    });
    return bytes;
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    const { bytes } = await this.submitAndDownload(
      "generate_video",
      {
        model: normalizeKreaModelId(params.model.id),
        prompt: params.prompt,
        duration: params.durationSeconds ?? undefined,
        aspect_ratio: params.aspectRatio ?? undefined,
        resolution: params.resolution ?? undefined,
        seed: params.seed ?? undefined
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
    const [startImage, endImage] = await Promise.all([
      this.uploadImage(image, params.signal),
      params.endImage?.length
        ? this.uploadImage(params.endImage, params.signal)
        : Promise.resolve(undefined)
    ]);
    const { bytes } = await this.submitAndDownload(
      "generate_video",
      {
        model: normalizeKreaModelId(params.model.id),
        prompt: params.prompt ?? undefined,
        start_image: startImage,
        end_image: endImage,
        duration: params.durationSeconds ?? undefined,
        aspect_ratio: params.aspectRatio ?? undefined,
        resolution: params.resolution ?? undefined,
        seed: params.seed ?? undefined
      },
      params.signal,
      params.timeoutSeconds
    );
    return bytes;
  }

  override async upscaleVideo(
    video: Uint8Array,
    params: UpscaleVideoParams
  ): Promise<Uint8Array> {
    const videoUrl = await this.uploadAsset(
      video,
      "video/mp4",
      "source.mp4",
      params.signal
    );
    const { bytes } = await this.submitAndDownload(
      "enhance_video",
      {
        model: normalizeKreaModelId(params.model.id),
        video_url: videoUrl,
        scale: params.scale ?? undefined,
        resolution: params.targetResolution ?? undefined,
        prompt: params.prompt ?? undefined,
        creativity: params.creativity ?? undefined,
        seed: params.seed ?? undefined
      },
      params.signal,
      params.timeoutSeconds
    );
    return bytes;
  }

  override async textTo3D(params: TextTo3DParams): Promise<Uint8Array> {
    const { bytes } = await this.submitAndDownload(
      "generate_3d",
      {
        model: normalizeKreaModelId(params.model.id),
        prompt: params.prompt,
        seed: params.seed ?? undefined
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
      "generate_3d",
      {
        model: normalizeKreaModelId(params.model.id),
        image_url: imageUrl,
        prompt: params.prompt ?? undefined,
        seed: params.seed ?? undefined
      },
      undefined,
      params.timeoutSeconds
    );
    return bytes;
  }

  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    const { bytes, contentType, url } = await this.submitAndDownload(
      "generate_audio",
      {
        model: normalizeKreaModelId(params.model.id),
        prompt: params.prompt,
        lyrics: params.lyrics ?? undefined,
        duration: params.durationSeconds ?? undefined
      },
      params.signal,
      params.timeoutSeconds
    );
    return { data: bytes, mimeType: guessAudioMime(contentType, url) };
  }

  override async textToSound(
    params: TextToSoundParams
  ): Promise<EncodedAudioResult> {
    const { bytes, contentType, url } = await this.submitAndDownload(
      "generate_audio",
      {
        model: normalizeKreaModelId(params.model.id),
        prompt: params.prompt,
        duration: params.durationSeconds ?? undefined
      },
      params.signal,
      params.timeoutSeconds
    );
    return { data: bytes, mimeType: guessAudioMime(contentType, url) };
  }

  override async textToSpeechEncoded(
    args: TextToSpeechParams
  ): Promise<EncodedAudioResult> {
    const { bytes, contentType, url } = await this.submitAndDownload(
      "generate_audio",
      {
        model: normalizeKreaModelId(args.model),
        text: args.text,
        prompt: args.text,
        voice: args.voice ?? undefined
      },
      args.signal
    );
    return { data: bytes, mimeType: guessAudioMime(contentType, url) };
  }
}

/**
 * Separate OAuth-only provider for Krea account billing (`krea_account`).
 * Never reads or falls back to `KREA_API_KEY`.
 */
export class KreaAccountProvider extends KreaProvider {
  static override requiredSecrets(): string[] {
    return ["KREA_ACCESS_TOKEN"];
  }

  constructor(options: KreaProviderOptions | Record<string, unknown> = {}) {
    super({
      ...options,
      providerId: PROVIDER_IDS.KREA_ACCOUNT,
      authMode: "oauth"
    });
  }
}
