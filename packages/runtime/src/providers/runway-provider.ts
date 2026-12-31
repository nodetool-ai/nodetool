/**
 * Runway (`https://mcp.runwayml.com/mcp`) media provider over Runway's official
 * Streamable HTTP MCP server, authenticated with the user's Runway OAuth
 * sign-in (`RUNWAY_ACCESS_TOKEN`).
 *
 * Tool contract follows Runway's MCP server (`runway_listModels`,
 * `runway_generateImage`, `runway_generateVideo`, `runway_editVideo`,
 * `runway_upscaleVideo`, `runway_generateAudio`, `runway_getTask`,
 * `runway_cancelTask`), with runtime tool-name resolution from `tools/list` so
 * unprefixed aliases also resolve if the hosted server renames them.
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
  McpAuthError,
  McpSessionExpiredError,
  StreamableHttpMcpClient
} from "./mcp-http-client.js";
import {
  getErrorBillingCredential,
  setErrorBillingCredential
} from "./provider-error.js";
import type {
  EncodedAudioResult,
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  Message,
  ProviderStreamItem,
  TextToImageParams,
  TextToSpeechParams,
  TextToVideoParams,
  TTSModel,
  UpscaleVideoParams,
  VideoModel,
  VideoToVideoParams
} from "./types.js";

const RUNWAY_MCP_URL = MCP_OAUTH_PROVIDERS.runway.mcpUrl;
const MODELS_CACHE_TTL_MS = 10 * 60_000;
const DEFAULT_POLL_TIMEOUT_MS = 10 * 60_000;
const POLL_INTERVAL_MS = 3_000;

const RUNWAY_PENDING_STATUSES = new Set([
  "PENDING",
  "THROTTLED",
  "RUNNING",
  "QUEUED",
  "PROCESSING"
]);
const RUNWAY_FAILURE_STATUSES = new Set([
  "FAILED",
  "CANCELLED",
  "CANCELED",
  "ERROR"
]);
const RUNWAY_SUCCESS_STATUSES = new Set([
  "SUCCEEDED",
  "COMPLETED",
  "DONE"
]);

/** Documented Runway video model task support when the catalog omits explicit tasks. */
const KNOWN_RUNWAY_VIDEO_TASKS: Readonly<Record<string, readonly string[]>> = {
  seedance2: ["text_to_video", "image_to_video"],
  "gen4.5": ["text_to_video", "image_to_video"],
  gen4_5: ["text_to_video", "image_to_video"],
  gen4_turbo: ["image_to_video"],
  gen3a_turbo: ["image_to_video"],
  gen4_aleph: ["video_to_video"],
  aleph2: ["video_to_video"],
  upscale_v1: ["upscale_video"],
  veo3: ["text_to_video", "image_to_video"],
  "veo3.1": ["text_to_video", "image_to_video"],
  "veo3.1_fast": ["text_to_video", "image_to_video"]
};

const FALLBACK_IMAGE_MODELS: readonly ImageModel[] = [
  {
    id: "gemini_image3_pro",
    name: "Runway · Nano Banana Pro",
    provider: PROVIDER_IDS.RUNWAY,
    supportedTasks: ["text_to_image", "image_to_image"]
  },
  {
    id: "gen4_image",
    name: "Runway · Gen-4 Image",
    provider: PROVIDER_IDS.RUNWAY,
    supportedTasks: ["text_to_image", "image_to_image"]
  },
  {
    id: "gen4_image_turbo",
    name: "Runway · Gen-4 Image Turbo",
    provider: PROVIDER_IDS.RUNWAY,
    supportedTasks: ["text_to_image", "image_to_image"]
  }
];

const FALLBACK_VIDEO_MODELS: readonly VideoModel[] = [
  {
    id: "seedance2",
    name: "Runway · Seedance",
    provider: PROVIDER_IDS.RUNWAY,
    supportedTasks: ["text_to_video", "image_to_video"]
  },
  {
    id: "gen4.5",
    name: "Runway · Gen-4.5",
    provider: PROVIDER_IDS.RUNWAY,
    supportedTasks: ["text_to_video", "image_to_video"]
  },
  {
    id: "gen4_turbo",
    name: "Runway · Gen-4 Turbo",
    provider: PROVIDER_IDS.RUNWAY,
    supportedTasks: ["image_to_video"]
  },
  {
    id: "aleph2",
    name: "Runway · Aleph 2 (Video Edit)",
    provider: PROVIDER_IDS.RUNWAY,
    supportedTasks: ["video_to_video"]
  },
  {
    id: "upscale_v1",
    name: "Runway · Upscale v1",
    provider: PROVIDER_IDS.RUNWAY,
    supportedTasks: ["upscale_video"]
  }
];

const FALLBACK_TTS_MODELS: readonly TTSModel[] = [
  {
    id: "eleven_multilingual_v2",
    name: "Runway · Text to Speech",
    provider: PROVIDER_IDS.RUNWAY
  }
];

type RunwayToolKey =
  | "listModels"
  | "generateImage"
  | "generateVideo"
  | "editVideo"
  | "upscaleVideo"
  | "generateAudio"
  | "getTask"
  | "cancelTask";

const TOOL_CANDIDATES: Readonly<Record<RunwayToolKey, readonly string[]>> = {
  listModels: ["runway_listModels", "list_models", "listModels"],
  generateImage: ["runway_generateImage", "generate_image", "generateImage"],
  generateVideo: ["runway_generateVideo", "generate_video", "generateVideo"],
  editVideo: ["runway_editVideo", "edit_video", "editVideo"],
  upscaleVideo: ["runway_upscaleVideo", "upscale_video", "upscaleVideo"],
  generateAudio: ["runway_generateAudio", "generate_audio", "generateAudio"],
  getTask: ["runway_getTask", "get_task", "getTask"],
  cancelTask: ["runway_cancelTask", "cancel_task", "cancelTask"]
};

export interface RunwayProviderOptions {
  RUNWAY_ACCESS_TOKEN?: string;
  _resolveAccessToken?: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}

function cleanArgs(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined && value !== null)
  );
}

function toImageDataUri(bytes: Uint8Array): string {
  const mime = sniffImageMime(bytes) ?? "image/png";
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

function toVideoDataUri(bytes: Uint8Array): string {
  return `data:video/mp4;base64,${Buffer.from(bytes).toString("base64")}`;
}

const RESPONSE_ENVELOPE_KEYS = ["task", "job", "data", "result", "output"] as const;

function extractTaskId(data: Record<string, unknown>, depth = 0): string | null {
  if (depth > 4) return null;
  for (const key of ["taskId", "task_id", "id"]) {
    const val = data[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  for (const envelopeKey of RESPONSE_ENVELOPE_KEYS) {
    const nested = data[envelopeKey];
    if (isJsonRecord(nested)) {
      const found = extractTaskId(nested, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function readStatus(data: Record<string, unknown>, depth = 0): string {
  if (depth > 4) return "";
  const direct = data.status ?? data.state;
  if (typeof direct === "string") return direct.toUpperCase();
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
    "failure",
    "failureCode",
    "failure_reason",
    "error",
    "error_message",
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
    const nestedStatus = String(nested.status ?? nested.state ?? "").toUpperCase();
    if (RUNWAY_FAILURE_STATUSES.has(nestedStatus)) {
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

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((v): v is string => typeof v === "string" && v.length > 0);
  return items.length > 0 ? items : undefined;
}

function readNumberArray(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .map((v) => (typeof v === "number" ? v : Number(v)))
    .filter((n) => Number.isFinite(n) && n > 0);
  return items.length > 0 ? items : undefined;
}

function taggedError(message: string, credential: string | undefined): Error {
  const err = new Error(message);
  setErrorBillingCredential(err, credential);
  return err;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  ) {
    return true;
  }
  if (
    typeof DOMException !== "undefined" &&
    err instanceof DOMException &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  ) {
    return true;
  }
  return false;
}

function guessAudioMime(contentType: string | null, url: string): string {
  if (contentType && contentType.startsWith("audio/")) return contentType;
  if (url.includes(".wav")) return "audio/wav";
  if (url.includes(".ogg")) return "audio/ogg";
  return "audio/mpeg";
}

interface ParsedRunwayCatalog {
  images: ImageModel[];
  videos: VideoModel[];
  tts: TTSModel[];
}

type RunwayVideoBucketKind =
  | "video"
  | "text_to_video"
  | "image_to_video"
  | "edit"
  | "upscale";

const RUNWAY_EXPLICIT_TASK_FIELDS = [
  "supportedTasks",
  "supported_tasks",
  "tasks",
  "capabilities",
  "endpoints",
  "modes",
  "task",
  "endpoint"
] as const;

const RUNWAY_NON_MEDIA_PARAM_TOKENS = new Set([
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
  "bitrate"
]);

function splitRunwayInputTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isRunwayMediaParam(tokens: readonly string[]): boolean {
  return (
    tokens.length > 0 &&
    !tokens.some((t) => RUNWAY_NON_MEDIA_PARAM_TOKENS.has(t))
  );
}

const RUNWAY_IMAGE_OR_MEDIA_TOKENS = new Set([
  "image",
  "images",
  "img",
  "frame",
  "frames",
  "bitmap",
  "bitmaps",
  "photo",
  "photos",
  "picture",
  "pictures",
  "mask",
  "masks",
  "reference",
  "references",
  "ref",
  "refs",
  "source",
  "url",
  "urls",
  "uri",
  "uris",
  "file",
  "files",
  "media",
  "attachment",
  "attachments"
]);

function isImageInputName(name: string): boolean {
  const tokens = splitRunwayInputTokens(name);
  if (!isRunwayMediaParam(tokens)) return false;
  if (tokens.some((t) => t === "video" || t === "videos")) return false;
  return tokens.some((t) => RUNWAY_IMAGE_OR_MEDIA_TOKENS.has(t));
}

// Exact wire keys unconditionally sent by Runway's text-to-image and
// text-to-video request builders (`ratio` and `duration` are omitted when
// undefined by `cleanArgs`, and literal `prompt` is never sent) (F52, F94).
const RUNWAY_T2I_ALLOWED_REQUIRED_PARAMS = new Set(["model", "promptText"]);
const RUNWAY_T2V_ALLOWED_REQUIRED_PARAMS = new Set(["model", "promptText"]);

// Documented single prompt-image aliases satisfied by Runway's `imageToVideo`
// request builder (strictly excluding `mask`, `inputFile`, `attachment`, etc.) (F94).
const RUNWAY_I2V_PROMPT_IMAGE_ALIASES = new Set([
  "prompt_image",
  "image",
  "image_url",
  "image_uri",
  "start_frame",
  "start_image",
  "first_frame",
  "first_image",
  "input_image",
  "input_image_url"
]);

function isRunwayPromptImageInputName(name: string): boolean {
  const normalized = splitRunwayInputTokens(name).join("_");
  return RUNWAY_I2V_PROMPT_IMAGE_ALIASES.has(normalized);
}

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
 * candidate set across `const`/`enum`/`allOf`/`oneOf`/`not` (F94, F108).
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
 * whenever a finite candidate set is available (F94, F108).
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

function isRunwayNonImageMediaSchema(prop: unknown, depth = 0): boolean {
  if (prop === false) return true;
  if (!isJsonRecord(prop) || depth > 8) return false;
  if (prop.__incompatibleNonImageMedia === true) return true;
  const mediaType =
    typeof prop.contentMediaType === "string"
      ? prop.contentMediaType.toLowerCase()
      : typeof prop.mediaType === "string"
        ? prop.mediaType.toLowerCase()
        : "";
  if (mediaType && !mediaType.startsWith("image/")) {
    return true;
  }
  const format = typeof prop.format === "string" ? prop.format.toLowerCase() : "";
  if (format === "binary" || format === "byte") {
    return true;
  }
  if (Array.isArray(prop.allOf)) {
    if (prop.allOf.some((branch) => isRunwayNonImageMediaSchema(branch, depth + 1))) {
      return true;
    }
  }
  if (Array.isArray(prop.anyOf)) {
    if (
      !prop.anyOf.some(
        (branch) =>
          schemaPermitsScalarString(branch, depth + 1) &&
          !isRunwayNonImageMediaSchema(branch, depth + 1)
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
          !isRunwayNonImageMediaSchema(branch, depth + 1)
      )
    ) {
      return true;
    }
  }
  if (prop.items !== undefined) {
    if (isJsonRecord(prop.items) && isRunwayNonImageMediaSchema(prop.items, depth + 1)) {
      return true;
    }
    if (
      Array.isArray(prop.items) &&
      prop.items.some((el) => isRunwayNonImageMediaSchema(el, depth + 1))
    ) {
      return true;
    }
  }
  return false;
}

function isRunwayNonTextMediaSchema(prop: unknown, depth = 0): boolean {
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
    if (prop.allOf.some((branch) => isRunwayNonTextMediaSchema(branch, depth + 1))) {
      return true;
    }
  }
  if (Array.isArray(prop.anyOf)) {
    if (
      !prop.anyOf.some(
        (branch) =>
          schemaPermitsScalarString(branch, depth + 1) &&
          !isRunwayNonTextMediaSchema(branch, depth + 1)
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
          !isRunwayNonTextMediaSchema(branch, depth + 1)
      )
    ) {
      return true;
    }
  }
  return false;
}

interface RunwayRequiredInputSpec {
  readonly name: string;
  readonly schema: Record<string, unknown> | null;
}

function mergeRunwayInputSchemas(
  existing: Record<string, unknown> | null | undefined,
  incoming: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!existing && !incoming) return null;
  if (!existing) {
    const copy: Record<string, unknown> = { ...incoming };
    if (!schemaPermitsScalarString(incoming)) {
      copy.__incompatibleScalarString = true;
    }
    if (isRunwayNonTextMediaSchema(incoming)) {
      copy.__incompatibleMedia = true;
    }
    if (isRunwayNonImageMediaSchema(incoming)) {
      copy.__incompatibleNonImageMedia = true;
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
  if (isRunwayNonTextMediaSchema(existing) || isRunwayNonTextMediaSchema(incoming)) {
    merged.__incompatibleMedia = true;
  }
  if (isRunwayNonImageMediaSchema(existing) || isRunwayNonImageMediaSchema(incoming)) {
    merged.__incompatibleNonImageMedia = true;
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

function collectRunwayRequiredInputSpecs(
  item: Record<string, unknown>
): RunwayRequiredInputSpec[] {
  const requiredNames = new Set<string>();
  const schemasByName = new Map<string, Record<string, unknown> | null>();

  const mergeSchema = (name: string, schema: unknown) => {
    if (schema === false) {
      schemasByName.set(
        name,
        mergeRunwayInputSchemas(schemasByName.get(name), {
          __incompatibleScalarString: true,
          __incompatibleMedia: true,
          __incompatibleNonImageMedia: true
        })
      );
      return;
    }
    if (!isJsonRecord(schema)) return;
    schemasByName.set(name, mergeRunwayInputSchemas(schemasByName.get(name), schema));
  };

  if (isJsonRecord(item.inputSchema) && isJsonRecord(item.inputSchema.properties)) {
    for (const [key, prop] of Object.entries(item.inputSchema.properties)) {
      mergeSchema(key, prop);
    }
  }
  if (Array.isArray(item.inputs)) {
    for (const descriptor of item.inputs) {
      if (!isJsonRecord(descriptor)) continue;
      const name = descriptor.name ?? descriptor.id ?? descriptor.field;
      if (typeof name !== "string" || !name.trim()) continue;
      mergeSchema(name, descriptor);
      if (descriptor.required === true || descriptor.required === "required") {
        requiredNames.add(name);
      }
    }
  } else if (isJsonRecord(item.inputs)) {
    for (const [key, val] of Object.entries(item.inputs)) {
      mergeSchema(key, val);
      if (val === "required" || (isJsonRecord(val) && val.required === true)) {
        requiredNames.add(key);
      }
    }
  }

  const requiredInputs = readStringArray(
    item.requiredInputs ?? item.required_inputs
  );
  if (requiredInputs) {
    for (const name of requiredInputs) requiredNames.add(name);
  }
  if (
    isJsonRecord(item.inputSchema) &&
    Array.isArray(item.inputSchema.required)
  ) {
    const schemaReq = readStringArray(item.inputSchema.required);
    if (schemaReq) {
      for (const name of schemaReq) requiredNames.add(name);
    }
  }

  return [...requiredNames].map((name) => ({
    name,
    schema: schemasByName.get(name) ?? null
  }));
}

function collectRunwayRequiredInputNames(item: Record<string, unknown>): string[] {
  return collectRunwayRequiredInputSpecs(item).map((spec) => spec.name);
}

function requiresUnsupportedTextToImageInput(item: Record<string, unknown>): boolean {
  for (const spec of collectRunwayRequiredInputSpecs(item)) {
    if (isRunwayNonTextMediaSchema(spec.schema)) return true;
    if (!RUNWAY_T2I_ALLOWED_REQUIRED_PARAMS.has(spec.name.trim())) return true;
  }
  return false;
}

function requiresUnsupportedTextToVideoInput(item: Record<string, unknown>): boolean {
  for (const spec of collectRunwayRequiredInputSpecs(item)) {
    if (isRunwayNonTextMediaSchema(spec.schema)) return true;
    if (!RUNWAY_T2V_ALLOWED_REQUIRED_PARAMS.has(spec.name.trim())) return true;
  }
  return false;
}

/**
 * Runway's `imageToVideo` request builder unconditionally sends only `model`
 * and a single `promptImage` (image data URI). Non-prompt-image fields
 * (`mask`, `inputFile`, `seed`, `prompt`, `promptText`, `ratio`, `duration`,
 * etc.) or non-image media schemas (`audio/*`, `video/*`, `binary`) cannot be
 * satisfied (F94).
 */
function requiresUnsupportedImageToVideoInput(
  item: Record<string, unknown>
): boolean {
  let imageInputCount = 0;
  for (const spec of collectRunwayRequiredInputSpecs(item)) {
    const trimmed = spec.name.trim();
    if (trimmed === "model") {
      if (isRunwayNonTextMediaSchema(spec.schema)) return true;
      continue;
    }
    if (isEndFrameInputName(trimmed) || isVideoInputName(trimmed)) {
      return true;
    }
    if (isRunwayPromptImageInputName(trimmed)) {
      if (
        !schemaPermitsScalarString(spec.schema) ||
        isRunwayNonImageMediaSchema(spec.schema)
      ) {
        return true;
      }
      imageInputCount += 1;
      if (imageInputCount > 1) return true;
      continue;
    }
    // Any other required field (`mask`, `inputFile`, `seed`, `prompt`,
    // `promptText`, `ratio`, `duration`, etc.) is not guaranteed by `imageToVideo`.
    return true;
  }
  return false;
}

function requiresMultiImageInput(item: Record<string, unknown>): boolean {
  const specs = collectRunwayRequiredInputSpecs(item);
  const imageSpecs = specs.filter(
    (spec) =>
      isImageInputName(spec.name) ||
      (isRunwayNonTextMediaSchema(spec.schema) && !isVideoInputName(spec.name))
  );
  if (imageSpecs.length >= 2) {
    return true;
  }
  for (const spec of imageSpecs) {
    const schema = spec.schema;
    if (!schema) continue;
    const minItems = schema.minItems ?? schema.minCount;
    if (
      schema.type === "array" &&
      typeof minItems === "number" &&
      minItems >= 2
    ) {
      return true;
    }
    if (typeof schema.minCount === "number" && schema.minCount >= 2) {
      return true;
    }
  }
  return false;
}

function isEndFrameInputName(name: string): boolean {
  const tokens = splitRunwayInputTokens(name);
  if (!isRunwayMediaParam(tokens)) return false;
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

function isVideoInputName(name: string): boolean {
  const tokens = splitRunwayInputTokens(name);
  if (!isRunwayMediaParam(tokens)) return false;
  return tokens.some((t) => t === "video" || t === "videos");
}

function requiresEndFrameInput(item: Record<string, unknown>): boolean {
  if (
    item.requiresEndFrame === true ||
    item.requires_end_frame === true ||
    item.endFrameRequired === true ||
    item.end_frame_required === true
  ) {
    return true;
  }
  return collectRunwayRequiredInputNames(item).some(isEndFrameInputName);
}

function requiresImageInput(item: Record<string, unknown>): boolean {
  if (
    item.requiresImage === true ||
    item.requires_image === true ||
    item.imageRequired === true ||
    item.image_required === true ||
    requiresEndFrameInput(item)
  ) {
    return true;
  }
  if (collectRunwayRequiredInputNames(item).some(isImageInputName)) {
    return true;
  }
  const inputs = readStringArray(item.inputs);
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

function requiresVideoInput(item: Record<string, unknown>): boolean {
  if (
    item.requiresVideo === true ||
    item.requires_video === true ||
    item.videoRequired === true ||
    item.video_required === true
  ) {
    return true;
  }
  if (collectRunwayRequiredInputNames(item).some(isVideoInputName)) {
    return true;
  }
  const inputs = readStringArray(item.inputs);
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

function extractRunwayExplicitTaskMetadata(
  item: Record<string, unknown>,
  ignoreGeneric: readonly string[]
): ExplicitTaskMetadata {
  const ignored = new Set(ignoreGeneric.map((s) => s.toLowerCase()));
  const isIgnored = (raw: string): boolean =>
    ignored.has(raw.trim().toLowerCase().replace(/[\s-]+/g, "_"));

  let present = false;
  const enabled: string[] = [];
  const disabled: string[] = [];

  for (const key of RUNWAY_EXPLICIT_TASK_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
    const val = item[key];
    if (val === undefined || val === null) continue;

    if (typeof val === "string") {
      present = true;
      const trimmed = val.trim();
      if (trimmed && !isIgnored(trimmed)) {
        enabled.push(trimmed);
      }
    } else if (Array.isArray(val)) {
      present = true;
      const stringItems = val
        .filter((entry): entry is string => typeof entry === "string")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const entry of stringItems) {
        if (!isIgnored(entry)) {
          enabled.push(entry);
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

  // Honor explicit task-valued `type` fields (e.g. `type: "image_to_image"` or
  // `type: "image_to_video"`) while ignoring generic media category labels such
  // as `type: "image"` or `type: "video"`.
  if (typeof item.type === "string" && item.type.trim()) {
    const rawType = item.type.trim();
    if (!isIgnored(rawType)) {
      const normalizedType = rawType.toLowerCase().replace(/[\s-]+/g, "_");
      if (
        normalizedType !== "image" &&
        normalizedType !== "images" &&
        normalizedType !== "video" &&
        normalizedType !== "videos" &&
        normalizedType !== "audio" &&
        normalizedType !== "speech" &&
        normalizedType !== "media" &&
        normalizedType !== "model"
      ) {
        present = true;
        enabled.push(rawType);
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
  return null;
}

function resolveRunwayImageTasks(
  item: Record<string, unknown>,
  defaultTasks: readonly string[],
  restrictToBucket: boolean
): string[] {
  if (requiresVideoInput(item)) {
    return [];
  }
  const meta = extractRunwayExplicitTaskMetadata(item, ["image", "images"]);
  const needsImage =
    requiresImageInput(item) || requiresUnsupportedTextToImageInput(item);
  const disallowT2I =
    needsImage ||
    item.supportsTextToImage === false ||
    item.supports_text_to_image === false ||
    item.textToImage === false ||
    item.text_to_image === false;

  const allowed = restrictToBucket ? new Set(defaultTasks) : null;
  let tasks: Set<string>;
  if (meta.present) {
    tasks = new Set<string>();
    for (const raw of meta.enabled) {
      const normalized = normalizeImageTaskToken(raw);
      if (normalized && (!allowed || allowed.has(normalized))) {
        tasks.add(normalized);
      }
    }
    for (const raw of meta.disabled) {
      const normalized = normalizeImageTaskToken(raw);
      if (normalized) tasks.delete(normalized);
    }
  } else {
    tasks = new Set<string>(defaultTasks);
  }
  if (disallowT2I) {
    tasks.delete("text_to_image");
  }
  return [...tasks];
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
    token === "video_to_video" ||
    token === "v2v" ||
    token === "video_editing" ||
    token === "edit_video"
  ) {
    return "video_to_video";
  }
  if (
    token === "upscale_video" ||
    token === "video_upscale" ||
    token === "video_upscaling" ||
    token === "upscale"
  ) {
    return "upscale_video";
  }
  return null;
}

function resolveRunwayVideoTasks(
  item: Record<string, unknown>,
  id: string,
  kind: RunwayVideoBucketKind
): string[] {
  const needsImage = requiresImageInput(item);
  const needsVideo = requiresVideoInput(item);
  const needsEndFrame = requiresEndFrameInput(item);
  const needsMultiImage = requiresMultiImageInput(item);
  const disallowT2V =
    needsImage ||
    needsVideo ||
    needsEndFrame ||
    needsMultiImage ||
    requiresUnsupportedTextToVideoInput(item) ||
    item.supportsTextToVideo === false ||
    item.supports_text_to_video === false ||
    item.textToVideo === false ||
    item.text_to_video === false;

  const bucketTask =
    kind === "text_to_video"
      ? "text_to_video"
      : kind === "image_to_video"
        ? "image_to_video"
        : kind === "edit"
          ? "video_to_video"
          : kind === "upscale"
            ? "upscale_video"
            : null;

  const meta = extractRunwayExplicitTaskMetadata(item, ["video", "videos"]);
  let tasks: Set<string>;

  if (meta.present) {
    tasks = new Set<string>();
    for (const raw of meta.enabled) {
      const task = normalizeVideoTaskToken(raw);
      if (task && (!bucketTask || task === bucketTask)) {
        tasks.add(task);
      }
    }
    for (const raw of meta.disabled) {
      const task = normalizeVideoTaskToken(raw);
      if (task) tasks.delete(task);
    }
  } else if (bucketTask) {
    tasks = new Set<string>([bucketTask]);
  } else if (
    item.supportsTextToVideo === true ||
    item.supports_text_to_video === true ||
    item.textToVideo === true ||
    item.text_to_video === true
  ) {
    tasks = new Set<string>(["text_to_video", "image_to_video"]);
  } else {
    const inputs = readStringArray(item.inputs);
    if (inputs) {
      const normalizedInputs = new Set(inputs.map((v) => v.toLowerCase()));
      if (normalizedInputs.has("video")) {
        tasks = new Set<string>(["video_to_video"]);
      } else if (normalizedInputs.has("text") && !inputs.some(isImageInputName)) {
        tasks = new Set<string>(["text_to_video"]);
      } else {
        tasks = new Set<string>(["image_to_video"]);
      }
    } else {
      const known = KNOWN_RUNWAY_VIDEO_TASKS[id.toLowerCase()];
      tasks = new Set<string>(known ? [...known] : ["image_to_video"]);
    }
  }

  // Intersect every advertised operation with the inputs Runway actually sends:
  // `imageToVideo` unconditionally supplies only `model` and a single
  // `promptImage` (no end frame, video, multi-image array, or optional fields).
  if (disallowT2V) {
    tasks.delete("text_to_video");
  }
  if (
    needsVideo ||
    needsEndFrame ||
    needsMultiImage ||
    requiresUnsupportedImageToVideoInput(item)
  ) {
    tasks.delete("image_to_video");
  }
  if (needsImage || needsEndFrame || needsMultiImage) {
    tasks.delete("upscale_video");
  }
  return [...tasks];
}

function parseRunwayModelsCatalog(data: Record<string, unknown>): ParsedRunwayCatalog {
  const images = new Map<string, ImageModel>();
  const videos = new Map<string, VideoModel>();
  const tts = new Map<string, TTSModel>();
  let hasImageBucket = false;
  let hasVideoBucket = false;
  let hasAudioBucket = false;

  const listOf = (bucket: unknown): Record<string, unknown>[] => {
    const list = Array.isArray(bucket)
      ? bucket
      : isJsonRecord(bucket) && Array.isArray(bucket.models)
        ? bucket.models
        : [];
    return list.filter(isJsonRecord);
  };

  const addImageBucket = (
    bucket: unknown,
    defaultTasks: readonly string[],
    restrictToBucket: boolean
  ) => {
    if (bucket !== undefined && bucket !== null) hasImageBucket = true;
    for (const item of listOf(bucket)) {
      const id = String(item.id ?? item.model ?? "").trim();
      if (!id) continue;
      const tasks = resolveRunwayImageTasks(item, defaultTasks, restrictToBucket);
      if (tasks.length === 0) continue;
      const label = String(item.name ?? item.label ?? id);
      const displayName = label.startsWith("Runway") ? label : `Runway · ${label}`;
      const existing = images.get(id);
      if (existing) {
        existing.supportedTasks = [
          ...new Set([...(existing.supportedTasks ?? []), ...tasks])
        ];
      } else {
        images.set(id, {
          id,
          name: displayName,
          provider: PROVIDER_IDS.RUNWAY,
          supportedTasks: tasks,
          aspectRatios: readStringArray(item.ratios ?? item.aspectRatios)
        });
      }
    }
  };

  const addVideoBucket = (bucket: unknown, kind: RunwayVideoBucketKind) => {
    if (bucket !== undefined && bucket !== null) hasVideoBucket = true;
    for (const item of listOf(bucket)) {
      const id = String(item.id ?? item.model ?? "").trim();
      if (!id) continue;
      const label = String(item.name ?? item.label ?? id);
      const displayName = label.startsWith("Runway") ? label : `Runway · ${label}`;
      const tasks = resolveRunwayVideoTasks(item, id, kind);
      if (tasks.length === 0) continue;
      const existing = videos.get(id);
      if (existing) {
        existing.supportedTasks = [
          ...new Set([...(existing.supportedTasks ?? []), ...tasks])
        ];
        if (!existing.aspectRatios) {
          existing.aspectRatios = readStringArray(item.ratios ?? item.aspectRatios);
        }
        if (!existing.durations) {
          existing.durations = readNumberArray(item.durations);
        }
      } else {
        videos.set(id, {
          id,
          name: displayName,
          provider: PROVIDER_IDS.RUNWAY,
          supportedTasks: tasks,
          aspectRatios: readStringArray(item.ratios ?? item.aspectRatios),
          durations: readNumberArray(item.durations)
        });
      }
    }
  };

  const addAudioBucket = (bucket: unknown) => {
    if (bucket !== undefined && bucket !== null) hasAudioBucket = true;
    for (const item of listOf(bucket)) {
      const id = String(item.id ?? item.model ?? "").trim();
      if (!id) continue;
      const label = String(item.name ?? item.label ?? id);
      const displayName = label.startsWith("Runway") ? label : `Runway · ${label}`;
      tts.set(id, {
        id,
        name: displayName,
        provider: PROVIDER_IDS.RUNWAY,
        voices: readStringArray(item.voices)
      });
    }
  };

  addImageBucket(data.image, ["text_to_image", "image_to_image"], false);
  addImageBucket(data.images, ["text_to_image", "image_to_image"], false);
  addImageBucket(data.text_to_image, ["text_to_image"], true);
  addImageBucket(data.image_to_image, ["image_to_image"], true);

  addVideoBucket(data.video, "video");
  addVideoBucket(data.videos, "video");
  addVideoBucket(data.text_to_video, "text_to_video");
  addVideoBucket(data.textToVideo, "text_to_video");
  addVideoBucket(data.image_to_video, "image_to_video");
  addVideoBucket(data.imageToVideo, "image_to_video");
  addVideoBucket(data.video_editing, "edit");
  addVideoBucket(data.videoEditing, "edit");
  addVideoBucket(data.video_to_video, "edit");
  addVideoBucket(data.videoToVideo, "edit");
  addVideoBucket(data.upscale, "upscale");
  addVideoBucket(data.video_upscale, "upscale");
  addVideoBucket(data.video_upscaling, "upscale");
  addVideoBucket(data.upscale_video, "upscale");

  addAudioBucket(data.audio);
  addAudioBucket(data.speech);
  addAudioBucket(data.text_to_speech);

  return {
    images: hasImageBucket ? [...images.values()] : [...FALLBACK_IMAGE_MODELS],
    videos: hasVideoBucket ? [...videos.values()] : [...FALLBACK_VIDEO_MODELS],
    tts: hasAudioBucket ? [...tts.values()] : [...FALLBACK_TTS_MODELS]
  };
}

export class RunwayProvider extends BaseProvider {
  private readonly client: StreamableHttpMcpClient;
  private readonly pollIntervalMs: number;
  private readonly resolvedToolsByCred = new Map<
    string,
    Map<RunwayToolKey, string>
  >();
  private readonly catalogCache = new Map<
    string,
    { at: number; catalog: ParsedRunwayCatalog }
  >();

  static override requiredSecrets(): string[] {
    return ["RUNWAY_ACCESS_TOKEN"];
  }

  constructor(options: RunwayProviderOptions | Record<string, unknown> = {}) {
    super(PROVIDER_IDS.RUNWAY);
    const token =
      typeof options.RUNWAY_ACCESS_TOKEN === "string"
        ? options.RUNWAY_ACCESS_TOKEN.trim()
        : "";
    const resolveAccessToken =
      typeof options._resolveAccessToken === "function"
        ? (options._resolveAccessToken as () => Promise<string | null>)
        : undefined;
    if (!token && !resolveAccessToken) {
      throw new Error(
        "Runway is not signed in. Connect your Runway account in Settings -> Models & Providers."
      );
    }
    this.pollIntervalMs =
      typeof options.pollIntervalMs === "number" &&
      Number.isFinite(options.pollIntervalMs) &&
      options.pollIntervalMs > 0
        ? options.pollIntervalMs
        : POLL_INTERVAL_MS;
    this.client = new StreamableHttpMcpClient({
      url: RUNWAY_MCP_URL,
      accessToken: token || undefined,
      getAccessToken: resolveAccessToken,
      providerName: "Runway",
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
      "video_to_video",
      "upscale_video",
      "text_to_speech"
    ];
  }

  override getCapabilities(): ProviderCapability[] {
    return [...this.declaredCapabilities()];
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("runway does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("runway does not support chat generation");
  }

  private async resolveToolWithCredential(
    key: RunwayToolKey,
    signal?: AbortSignal
  ): Promise<{ tool: string; accessToken: string | undefined }> {
    let preToken: string;
    try {
      preToken = await this.client.currentAccessToken(signal);
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
      return { tool: TOOL_CANDIDATES[key][0], accessToken: undefined };
    }
    const preCredKey = this.client.credentialKeyFor(preToken);
    const cached = this.resolvedToolsByCred.get(preCredKey);
    if (cached) {
      return {
        tool: cached.get(key) ?? TOOL_CANDIDATES[key][0],
        accessToken: preToken
      };
    }
    try {
      const { tools: listed, credentialUsed } =
        await this.client.listToolsWithMeta(signal);
      const available = new Set(listed.map((t) => t.name));
      const map = new Map<RunwayToolKey, string>();
      for (const [toolKey, candidates] of Object.entries(TOOL_CANDIDATES) as Array<
        [RunwayToolKey, readonly string[]]
      >) {
        const match = candidates.find((name) => available.has(name));
        map.set(toolKey, match ?? candidates[0]);
      }
      const postCredKey = this.client.credentialKeyFor(credentialUsed);
      this.resolvedToolsByCred.set(postCredKey, map);
      return {
        tool: map.get(key) ?? TOOL_CANDIDATES[key][0],
        accessToken: credentialUsed
      };
    } catch (err) {
      if (isAbortError(err, signal)) {
        throw err;
      }
      // Leave discovery uncached on transient failures so a subsequent call
      // can still resolve non-default aliases once the server responds.
      return { tool: TOOL_CANDIDATES[key][0], accessToken: preToken };
    }
  }

  private async resolveFreshToolWithCredential(
    toolKey: RunwayToolKey,
    signal?: AbortSignal
  ): Promise<{ tool: string; accessToken: string | undefined }> {
    let resolved = await this.resolveToolWithCredential(toolKey, signal);
    const latestToken = await this.client
      .currentAccessToken(signal)
      .catch(() => resolved.accessToken);
    if (
      latestToken &&
      resolved.accessToken &&
      this.client.credentialKeyFor(latestToken) !==
        this.client.credentialKeyFor(resolved.accessToken)
    ) {
      resolved = await this.resolveToolWithCredential(toolKey, signal);
    }
    return resolved;
  }

  /**
   * Invoke a read-only/idempotent Runway tool discovered via `tools/list`.
   * Pins the invocation to the exact bearer token used for alias discovery so
   * a concurrent credential switch cannot replay one account's alias under
   * another account's bearer. On HTTP 401/403 or HTTP 404 session expiry,
   * re-discovers aliases under the active credential and retries once.
   */
  private async callIdempotentDiscoveredTool(
    toolKey: RunwayToolKey,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ data: Record<string, unknown>; credentialUsed: string }> {
    let resolved = await this.resolveFreshToolWithCredential(toolKey, signal);
    try {
      return await this.client.callJsonWithMeta(resolved.tool, args, {
        signal,
        idempotent: true,
        retryOnAuthError: false,
        retryOnSessionExpired: false,
        pinnedAccessToken: resolved.accessToken
      });
    } catch (err) {
      if (err instanceof McpAuthError) {
        const rejectedToken =
          getErrorBillingCredential(err) ?? resolved.accessToken;
        const rejectedCredKey = rejectedToken
          ? this.client.credentialKeyFor(rejectedToken)
          : null;
        const refreshedCredKey = await this.client.currentCredentialKey(signal);
        if (!rejectedCredKey || refreshedCredKey === rejectedCredKey) {
          throw err;
        }
        resolved = await this.resolveFreshToolWithCredential(toolKey, signal);
        return this.client.callJsonWithMeta(resolved.tool, args, {
          signal,
          idempotent: true,
          retryOnAuthError: false,
          retryOnSessionExpired: false,
          pinnedAccessToken: resolved.accessToken
        });
      }
      if (err instanceof McpSessionExpiredError) {
        resolved = await this.resolveFreshToolWithCredential(toolKey, signal);
        return this.client.callJsonWithMeta(resolved.tool, args, {
          signal,
          idempotent: true,
          retryOnAuthError: false,
          retryOnSessionExpired: false,
          pinnedAccessToken: resolved.accessToken
        });
      }
      throw err;
    }
  }

  private async loadCatalog(): Promise<ParsedRunwayCatalog> {
    let preCacheKey: string;
    try {
      preCacheKey = await this.client.currentCredentialKey();
    } catch {
      return {
        images: [...FALLBACK_IMAGE_MODELS],
        videos: [...FALLBACK_VIDEO_MODELS],
        tts: [...FALLBACK_TTS_MODELS]
      };
    }
    const cached = this.catalogCache.get(preCacheKey);
    if (cached && Date.now() - cached.at < MODELS_CACHE_TTL_MS) {
      return cached.catalog;
    }
    try {
      const { data: raw, credentialUsed } =
        await this.callIdempotentDiscoveredTool("listModels", {});
      const catalog = parseRunwayModelsCatalog(raw);
      // Cache under the credential that actually completed the catalog call
      // (which may differ from `preCacheKey` after a 401 retry).
      const postCacheKey = this.client.credentialKeyFor(credentialUsed);
      this.catalogCache.set(postCacheKey, { at: Date.now(), catalog });
      return catalog;
    } catch {
      return {
        images: [...FALLBACK_IMAGE_MODELS],
        videos: [...FALLBACK_VIDEO_MODELS],
        tts: [...FALLBACK_TTS_MODELS]
      };
    }
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return (await this.loadCatalog()).images;
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return (await this.loadCatalog()).videos;
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return (await this.loadCatalog()).tts;
  }

  private async submitAndDownload(
    toolKey: RunwayToolKey,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutSeconds?: number | null
  ): Promise<{ bytes: Uint8Array; contentType: string | null; url: string }> {
    let resolved = await this.resolveToolWithCredential(toolKey, signal);
    // If the active credential changed between discovery and dispatch, re-resolve
    // before sending the single paid call so we never dispatch one account's alias
    // under another account's bearer.
    const latestToken = await this.client
      .currentAccessToken(signal)
      .catch(() => resolved.accessToken);
    if (
      latestToken &&
      resolved.accessToken &&
      this.client.credentialKeyFor(latestToken) !==
        this.client.credentialKeyFor(resolved.accessToken)
    ) {
      resolved = await this.resolveToolWithCredential(toolKey, signal);
    }
    const tool = resolved.tool;
    // Submit once so retries never spend Runway plan credits twice.
    const { data: submitted, credentialUsed: submitCred } =
      await this.client.callJsonWithMeta(tool, cleanArgs(args), {
        signal,
        pinnedAccessToken: resolved.accessToken
      });
    const taskId = extractTaskId(submitted);
    if (taskId) {
      await recordGenerationReceiptAsync({ provider_request_id: taskId });
    }

    const initialStatus = readStatus(submitted);
    if (RUNWAY_FAILURE_STATUSES.has(initialStatus)) {
      throw taggedError(
        `Runway ${tool} failed: ${readErrorMessage(submitted)}`,
        submitCred
      );
    }
    const pollTimeoutMs =
      timeoutSeconds && timeoutSeconds > 0
        ? timeoutSeconds * 1000
        : DEFAULT_POLL_TIMEOUT_MS;
    const isImmediateSuccess =
      RUNWAY_SUCCESS_STATUSES.has(initialStatus) ||
      (!taskId && !RUNWAY_PENDING_STATUSES.has(initialStatus));
    if (isImmediateSuccess) {
      const immediateUrl = extractHttpsUrl(submitted);
      if (immediateUrl) {
        const dlDeadline = createDeadlineSignal(
          pollTimeoutMs,
          signal,
          `Runway ${tool} timed out before downloading output`
        );
        try {
          const downloaded = await downloadMcpMedia(
            immediateUrl,
            "Runway",
            dlDeadline.signal
          );
          return { ...downloaded, url: immediateUrl };
        } catch (err) {
          if (dlDeadline.didTimeout()) {
            throw taggedError(
              `Runway ${tool} timed out before downloading output`,
              submitCred
            );
          }
          setErrorBillingCredential(err, submitCred);
          throw err;
        } finally {
          dlDeadline.dispose();
        }
      }
      if (RUNWAY_SUCCESS_STATUSES.has(initialStatus)) {
        throw taggedError(
          `Runway ${tool} succeeded without an output URL`,
          submitCred
        );
      }
    }
    if (!taskId) {
      throw taggedError(
        `Runway ${tool} returned neither a taskId nor an output URL`,
        submitCred
      );
    }

    const timeoutMessage = `Runway task ${taskId} timed out before completing`;
    const deadline = createDeadlineSignal(pollTimeoutMs, signal, timeoutMessage);

    try {
      while (!deadline.signal.aborted && deadline.remainingMs() > 0) {
        deadline.signal.throwIfAborted();
        const { data: state, credentialUsed: pollCred } =
          await this.callIdempotentDiscoveredTool(
            "getTask",
            { taskId },
            deadline.signal
          );
        const status = readStatus(state);
        if (RUNWAY_FAILURE_STATUSES.has(status)) {
          throw taggedError(
            `Runway task ${taskId} ${status}: ${readErrorMessage(state)}`,
            submitCred ?? pollCred
          );
        }
        if (RUNWAY_SUCCESS_STATUSES.has(status)) {
          const outputUrl = extractHttpsUrl(state);
          if (!outputUrl) {
            throw taggedError(
              `Runway task ${taskId} succeeded without an output URL`,
              submitCred ?? pollCred
            );
          }
          try {
            const downloaded = await downloadMcpMedia(
              outputUrl,
              "Runway",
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
        // `THROTTLED` is an accepted Runway task waiting for capacity; keep
        // polling the same `taskId` rather than failing or re-submitting.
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
      "generateImage",
      {
        model: params.model.id,
        promptText: params.prompt,
        ratio: params.aspectRatio ?? undefined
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
      throw new Error("Runway image-to-image requires at least one reference image");
    }
    const { bytes } = await this.submitAndDownload(
      "generateImage",
      {
        model: params.model.id,
        promptText: params.prompt,
        referenceImages: images.map((img, idx) => ({
          uri: toImageDataUri(img),
          tag: `ref_${idx + 1}`
        })),
        ratio: params.aspectRatio ?? undefined
      },
      params.signal
    );
    return bytes;
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    const { bytes } = await this.submitAndDownload(
      "generateVideo",
      {
        model: params.model.id,
        promptText: params.prompt,
        ratio: params.aspectRatio ?? undefined,
        duration: params.durationSeconds ?? undefined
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
    const { bytes } = await this.submitAndDownload(
      "generateVideo",
      {
        model: params.model.id,
        promptImage: toImageDataUri(image),
        promptText: params.prompt ?? undefined,
        ratio: params.aspectRatio ?? undefined,
        duration: params.durationSeconds ?? undefined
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
    const referenceImages = params.referenceImages?.length
      ? params.referenceImages.map((img, idx) => ({
          uri: toImageDataUri(img),
          tag: `ref_${idx + 1}`
        }))
      : undefined;
    const { bytes } = await this.submitAndDownload(
      "editVideo",
      {
        model: params.model.id,
        videoUri: toVideoDataUri(video),
        promptText: params.prompt ?? undefined,
        referenceImages
      },
      params.signal
    );
    return bytes;
  }

  override async upscaleVideo(
    video: Uint8Array,
    params: UpscaleVideoParams
  ): Promise<Uint8Array> {
    const { bytes } = await this.submitAndDownload(
      "upscaleVideo",
      {
        model: params.model.id,
        videoUri: toVideoDataUri(video)
      },
      params.signal,
      params.timeoutSeconds
    );
    return bytes;
  }

  override async textToSpeechEncoded(
    args: TextToSpeechParams
  ): Promise<EncodedAudioResult> {
    const { bytes, contentType, url } = await this.submitAndDownload(
      "generateAudio",
      {
        model: args.model || "eleven_multilingual_v2",
        promptText: args.text,
        voice: args.voice ?? undefined
      },
      args.signal
    );
    return { data: bytes, mimeType: guessAudioMime(contentType, url) };
  }
}
