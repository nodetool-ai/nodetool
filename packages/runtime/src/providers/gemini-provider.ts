import { PROVIDER_IDS, type Chunk, type ProviderId } from "@nodetool-ai/protocol/guest";
import { createLogger } from "@nodetool-ai/config";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { geminiContextExceeded } from "./context-exceeded.js";
import { sniffAudioMime, sniffAudioMimeOrNull } from "./audio-mime.js";
import { sniffVideoMime } from "./video-mime.js";
import { detectImageMime } from "./image-mime.js";
import { safeFetch } from "./safe-url.js";
import { downloadWithRetry, fetchWithRetry } from "./http-transport.js";
import {
  ContentFilterRefusal,
  isContentFilterRefusal
} from "./content-filter.js";
import {
  isBoolean,
  isFiniteNumber,
  isNonEmptyString,
  isString,
  geminiModelCapabilities,
  type GeminiThinkingLevel
} from "@nodetool-ai/protocol/guest";

const log = createLogger("nodetool.runtime.providers.gemini");
import type {
  ASRModel,
  EmbeddingModel,
  EncodedAudioResult,
  ExtendVideoParams,
  DensePerceptionParams,
  DensePerceptionResult,
  ImageModel,
  ImageSegmentationMask,
  ImageToImageParams,
  ImageToVideoParams,
  InpaintingParams,
  LanguageModel,
  LayerDecompositionParams,
  Message,
  MessageContent,
  MessageAudioContent,
  MessageImageContent,
  MessageTextContent,
  MessageVideoContent,
  MusicConditioning,
  MusicCoverParams,
  MusicExtendParams,
  MusicInpaintParams,
  MusicModel,
  MusicSourceParams,
  MusicTask,
  ProviderEffort,
  ProviderStreamItem,
  ProviderTool,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  SegmentImageParams,
  StreamingAudioChunk,
  SvgLayeringParams,
  SvgLayeringResult,
  TextToImageParams,
  TextToMusicParams,
  TextToVideoParams,
  ToolCall,
  TTSModel,
  UpscaleImageParams,
  VideoModel,
  VideoToImageParams,
  VideoToVideoParams
} from "./types.js";
import { WEB_SEARCH_TOOL_NAME } from "./types.js";
import { alphaMaskOf, imageSizeOf } from "../image-codec.js";
import { nanoBanana3SegmentParams } from "./nano-banana-3-segment.js";
import {
  NANO_BANANA_3_ASPECT_RATIOS,
  NANO_BANANA_3_MODEL_ID,
  NANO_BANANA_3_RESOLUTIONS,
  densePerceptionPrompt,
  geminiImageGenerationConfig,
  geminiOutputMedia,
  geminiOutputText,
  geminiSvgOutput,
  layerDecompositionPrompt,
  segmentObjectPrompt
} from "./gemini-image-tasks.js";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_UPLOAD_BASE = `${GEMINI_API_BASE.replace(
  "/v1beta",
  ""
)}/upload/v1beta/files`;

/**
 * Largest payload sent as `inlineData`. Gemini caps a generateContent request
 * at 20 MB total; anything above this goes through the Files API instead, which
 * leaves room for the rest of the request.
 */
export const GEMINI_INLINE_VIDEO_MAX_BYTES = 19 * 1024 * 1024;

/** Polls of `files/{name}` before an uploaded file is declared stuck. */
const GEMINI_FILE_MAX_POLLS = 60;
const GEMINI_FILE_POLL_INTERVAL_MS = 2_000;

/** Veo accepts at most three `asset` reference images per request. */
const VEO_MAX_REFERENCE_IMAGES = 3;
/** Veo requires 8-second clips for reference images and first/last frames. */
const VEO_CONSTRAINED_DURATION_SECONDS = 8;
/** Veo appends a fixed 7-second continuation to the input video. */
const VEO_EXTENSION_SECONDS = 7;
/** Omni Flash accepts at most three reference clips. */
const OMNI_MAX_REFERENCE_VIDEOS = 3;

/**
 * Video models and the tasks each accepts. Veo 3.1 Lite takes no reference
 * images, last frame, or extension. Omni Flash runs through the Interactions
 * API and edits existing video; its duration follows the prompt.
 *
 * Veo lists no `durations`: callers apply that list to extension length too,
 * and Veo generates 4, 6, or 8 seconds but extends by 7 only.
 */
const GEMINI_VIDEO_MODELS: readonly VideoModel[] = [
  {
    id: "veo-3.1-generate-preview",
    name: "Veo 3.1 Preview",
    provider: "gemini",
    supportedTasks: [
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "extend_video",
      "extend_video_end"
    ],
    resolutions: ["720p", "1080p", "4k"],
    aspectRatios: ["16:9", "9:16"]
  },
  {
    id: "veo-3.1-fast-generate-preview",
    name: "Veo 3.1 Fast Preview",
    provider: "gemini",
    supportedTasks: [
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "extend_video",
      "extend_video_end"
    ],
    resolutions: ["720p", "1080p", "4k"],
    aspectRatios: ["16:9", "9:16"]
  },
  {
    id: "veo-3.1-lite-generate-preview",
    name: "Veo 3.1 Lite Preview",
    provider: "gemini",
    supportedTasks: ["text_to_video", "image_to_video"],
    resolutions: ["720p", "1080p"],
    aspectRatios: ["16:9", "9:16"]
  },
  {
    id: "gemini-omni-1.1-flash",
    name: "Gemini Omni Flash",
    provider: "gemini",
    supportedTasks: [
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "video_to_video"
    ],
    resolutions: ["360p", "720p", "1080p", "4k"],
    aspectRatios: ["16:9", "9:16"]
  }
];

function isOmniVideoModel(modelId: string): boolean {
  return modelId.startsWith("gemini-omni-");
}

function requireVideoTask(modelId: string, task: string): void {
  const model = GEMINI_VIDEO_MODELS.find((entry) => entry.id === modelId);
  if (!model?.supportedTasks?.includes(task)) {
    throw new Error(`Gemini model ${modelId} does not support ${task}`);
  }
}

/**
 * Lyria models, newest first. Only Lyria 4 edits a song: it takes one purely
 * instrumental WAV or MP3 per call and rejects singing, speech or humming.
 */
const LYRIA_MODELS: readonly MusicModel[] = [
  {
    id: "lyria-4",
    name: "Lyria 4",
    provider: "gemini",
    supportedTasks: [
      "text_to_music",
      "music_cover",
      "music_extend",
      "music_inpaint"
    ],
    inpaintModes: ["replace", "layer", "extract"]
  },
  {
    id: "lyria-3.5",
    name: "Lyria 3.5",
    provider: "gemini",
    supportedTasks: ["text_to_music"]
  },
  {
    id: "lyria-3-clip-preview",
    name: "Lyria 3 Clip Preview",
    provider: "gemini",
    supportedTasks: ["text_to_music"]
  }
];

/** Upload formats Lyria 4 accepts for a source song. */
const LYRIA_SOURCE_MIME_TYPES = new Set(["audio/wav", "audio/mpeg", "audio/mp3"]);

function requireMusicTask(modelId: string, task: MusicTask): void {
  const model = LYRIA_MODELS.find((entry) => entry.id === modelId);
  if (!model?.supportedTasks?.includes(task)) {
    throw new Error(`Gemini model ${modelId} does not support ${task}`);
  }
}

/** Seconds as `m:ss`, the form Lyria's editing prompts use. */
function songTime(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Tempo, key and meter as prompt lines. Lyria has no fields for them. */
function musicConditioningLines(params: MusicConditioning): string[] {
  const lines: string[] = [];
  if (params.bpm) lines.push(`Tempo: ${params.bpm} BPM.`);
  if (params.key) lines.push(`Key: ${params.key}.`);
  if (params.timeSignature) lines.push(`Time signature: ${params.timeSignature} beats per bar.`);
  return lines;
}

function combineSignals(
  signal: AbortSignal | undefined,
  timeoutSeconds?: number | null
): AbortSignal | undefined {
  const timeout =
    timeoutSeconds && timeoutSeconds > 0
      ? AbortSignal.timeout(timeoutSeconds * 1000)
      : undefined;
  if (!signal) return timeout;
  if (!timeout) return signal;
  return AbortSignal.any([signal, timeout]);
}

/** The image object Veo reads for `image`, `lastFrame`, and references. */
function veoImage(bytes: Uint8Array): {
  bytesBase64Encoded: string;
  mimeType: string;
} {
  return {
    bytesBase64Encoded: Buffer.from(bytes).toString("base64"),
    mimeType: detectImageMime(bytes)
  };
}

/** Drop `; charset=…`/`; codecs=…` parameters from a Content-Type header. */
function stripMimeParams(value: string | null): string | undefined {
  const mime = value?.split(";")[0].trim();
  return mime || undefined;
}

/**
 * Normalize an audio mime to one Gemini's `inlineData` accepts. Gemini lists
 * audio/wav, audio/mp3, audio/aiff, audio/aac, audio/ogg and audio/flac; the
 * common `audio/mpeg` label is remapped to `audio/mp3`. Falls back to
 * `audio/mp3` when the type is unknown.
 */
function geminiAudioMime(mime: string | undefined): string {
  if (!mime) return "audio/mp3";
  if (mime === "audio/mpeg" || mime === "audio/mpga") return "audio/mp3";
  return mime;
}

/**
 * Gemini's `thinkingConfig` for a reasoning level, from the per-model
 * capability table. A level model gets the requested `thinkingLevel` when it
 * accepts it. "xhigh" and "max" fall back to the highest level the model
 * takes, and "medium" on a model without it keeps the model's own default.
 * Gemini 2.5 takes a token budget. Gemini 4 rejects `thinkingBudget`, so it
 * never gets one.
 */
function geminiThinkingConfig(
  model: string,
  effort: ProviderEffort | undefined
): Record<string, unknown> | undefined {
  if (!effort) return undefined;
  const thinking = geminiModelCapabilities(model).thinking;
  if (!thinking) return undefined;
  if (thinking.kind === "level") {
    const wanted: GeminiThinkingLevel = effort === "max" ? "xhigh" : effort;
    if (thinking.levels.includes(wanted)) return { thinkingLevel: wanted };
    if (wanted === "xhigh") {
      return { thinkingLevel: thinking.levels[thinking.levels.length - 1] };
    }
    return undefined;
  }
  const budgets: Record<ProviderEffort, number> = {
    low: 1024,
    medium: 8192,
    high: 24576,
    xhigh: 24576,
    max: 24576
  };
  return { thinkingBudget: budgets[effort] };
}

/**
 * Whether this request may send built-in tools next to function
 * declarations. Decided from the model id supplied for the request, so a
 * newly released Gemini 3 or 4 id works before it appears in the catalog.
 */
function combinesBuiltInAndFunctionTools(model: string): boolean {
  return geminiModelCapabilities(model).combinesBuiltInAndFunctionTools;
}

export interface GeminiProviderOptions {
  fetchFn?: typeof fetch;
  /** Delay between Files API polls — overridden in tests to run them back to back. */
  sleepFn?: (ms: number) => Promise<void>;
}

/** A file record returned by the Gemini Files API. */
interface GeminiFile {
  name?: string;
  uri?: string;
  mimeType?: string;
  state?: string;
  error?: { message?: string };
}

/** A Gemini content part. */
export interface GeminiPart {
  text?: string;
  thought?: boolean;
  inlineData?: { mimeType: string; data: string };
  fileData?: { mimeType: string; fileUri: string };
  /** Role of an image in a mask edit (Nano Banana 3). */
  imageMetadata?: { referenceType: "BASE_IMAGE" | "MASK" };
  functionCall?: {
    id?: string;
    name: string;
    args?: Record<string, unknown>;
  };
  functionResponse?: { id?: string; name: string; response: unknown };
  /** Thought signature — at part level, camelCase per Gemini API. */
  thoughtSignature?: string;
}

/** A Gemini content entry (role + parts). */
interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

/** Shape of Gemini generateContent / streamGenerateContent request body. */
interface GeminiRequest {
  contents: GeminiContent[];
  systemInstruction?: { parts: Array<{ text: string }> };
  tools?: Array<
    | { functionDeclarations: Array<Record<string, unknown>> }
    | { googleSearch: Record<string, never> }
    | { codeExecution: Record<string, never> }
  >;
  toolConfig?: {
    functionCallingConfig?: { mode: "ANY"; allowedFunctionNames?: string[] };
    /**
     * Required by Gemini when a built-in tool (googleSearch, codeExecution) is
     * sent alongside functionDeclarations — the API 400s without it.
     */
    includeServerSideToolInvocations?: boolean;
  };
  generationConfig?: Record<string, unknown>;
}

/** A single candidate in a Gemini response. */
interface GeminiCandidate {
  content?: { parts?: GeminiPart[] };
  finishReason?: string;
}

/** Top-level Gemini response shape. */
interface GeminiResponse {
  candidates?: GeminiCandidate[];
  error?: { message?: string };
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

/** Shape of a model entry from the Gemini models list API. */
interface GeminiModelEntry {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
}

function hasMethod(entry: GeminiModelEntry, ...methods: string[]): boolean {
  const supported = entry.supportedGenerationMethods ?? [];
  return methods.some((method) => supported.includes(method));
}

interface GeminiModelsPage {
  models?: GeminiModelEntry[];
  nextPageToken?: string;
}

/**
 * Veo reports a content-filtered take by counting it out of the response
 * rather than by failing the operation: `raiMediaFilteredCount` rises, the
 * reasons list carries the support codes, and `generatedSamples` comes back
 * short — or empty, when every take was filtered.
 */
interface GeminiRaiFilterFields {
  raiMediaFilteredCount?: number;
  raiMediaFilteredReasons?: string[];
}

interface GeminiVideoOperation {
  name?: string;
  done?: boolean;
  error?: { message?: string; code?: number; status?: string };
  response?: GeminiRaiFilterFields & {
    generateVideoResponse?: GeminiRaiFilterFields & {
      generatedSamples?: Array<{ video?: { uri?: string } }>;
    };
    generatedVideos?: Array<{ video?: { uri?: string } }>;
    /** Vertex AI returns the video inline when no storage bucket is given. */
    videos?: Array<{ bytesBase64Encoded?: string; gcsUri?: string }>;
  };
}

/** A content block in an Interactions API request or response. */
interface GeminiInteractionContent {
  type?: string;
  text?: string;
  data?: string;
  uri?: string;
  mime_type?: string;
}

/** The subset of an Interactions API `Interaction` the provider reads. */
interface GeminiInteraction {
  id?: string;
  status?: string;
  steps?: Array<{ type?: string; content?: GeminiInteractionContent[] }>;
}

// Gemini's function-declaration schema is a strict subset of OpenAPI 3.0.
// It rejects JSON-Schema-only fields like `const`, `additionalProperties`,
// `$schema`, `$ref`, `definitions`, `patternProperties`, etc. Any one of these
// anywhere in the tree causes a 400 that aborts the entire tool batch, so we
// recursively strip them before sending. Zod 4's `z.toJSONSchema` (draft
// 2020-12) emits several of them — `const` for every `z.literal()`, `$ref` +
// `$defs` for every reused schema — so tools defined in Zod hit this.
const GEMINI_UNSUPPORTED_SCHEMA_KEYS = new Set([
  "additionalProperties",
  "$schema",
  "$id",
  "$ref",
  "$defs",
  "$comment",
  "definitions",
  "patternProperties",
  "propertyNames",
  "unevaluatedProperties",
  "unevaluatedItems",
  "dependentSchemas",
  "dependentRequired",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "const",
  "allOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "prefixItems",
  "additionalItems",
  "contains",
  "minContains",
  "maxContains",
  "uniqueItems",
  "multipleOf",
  "examples",
  "readOnly",
  "writeOnly",
  "deprecated",
  "contentEncoding",
  "contentMediaType"
]);

/** Keywords whose value is data, not a schema — never recurse into them. */
const GEMINI_DATA_KEYS = new Set([
  "enum",
  "const",
  "default",
  "example",
  "examples"
]);

function isArraySchemaType(type: unknown): boolean {
  if (isString(type)) return type.toLowerCase() === "array";
  if (Array.isArray(type)) {
    return type.some(
      (t) => isString(t) && t.toLowerCase() === "array"
    );
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The JSON Schema type name for a primitive literal, if it has one. */
function primitiveSchemaType(value: unknown): string | undefined {
  if (isString(value)) return "string";
  if (isBoolean(value)) return "boolean";
  if (isFiniteNumber(value)) {
    return Number.isInteger(value) ? "integer" : "number";
  }
  return undefined;
}

function resolveJsonPointer(
  root: unknown,
  pointer: string
) {
  if (pointer === "#" || pointer === "") return { found: true, value: root };
  if (!pointer.startsWith("#/")) return { found: false, value: undefined };
  let cursor: unknown = root;
  for (const rawSegment of pointer.slice(2).split("/")) {
    const segment = decodeURIComponent(rawSegment)
      .replace(/~1/g, "/")
      .replace(/~0/g, "~");
    if (Array.isArray(cursor)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) {
        return { found: false, value: undefined };
      }
      cursor = cursor[index];
      continue;
    }
    if (!isPlainObject(cursor) || !(segment in cursor)) {
      return { found: false, value: undefined };
    }
    cursor = cursor[segment];
  }
  return { found: true, value: cursor };
}

/**
 * Inline local `$ref`s so dropping `$defs` doesn't leave empty schemas behind.
 * A ref that is cyclic or unresolvable degrades to a permissive object.
 */
/**
 * One node of a JSON Schema document: an object of nodes, a list of nodes, or
 * a scalar. This is the domain the three walkers below rewrite.
 */
type SchemaNode =
  | string
  | number
  | boolean
  | null
  | undefined
  | SchemaNode[]
  | { [key: string]: SchemaNode };

function inlineGeminiRefs(
  node: unknown,
  root: unknown,
  seen: ReadonlySet<string>
): SchemaNode {
  if (Array.isArray(node)) {
    return node.map((item) => inlineGeminiRefs(item, root, seen));
  }
  // SAFETY: a schema node that is neither a list nor an object is a JSON
  // scalar — this walker is only ever handed a decoded JSON Schema.
  if (!isPlainObject(node)) return node as SchemaNode;

  if (isString(node.$ref)) {
    const { $ref, ...rest } = node;
    if (seen.has($ref)) return { type: "object", ...rest };
    const { found, value } = resolveJsonPointer(root, $ref);
    if (!found || !isPlainObject(value)) return { type: "object", ...rest };
    // SAFETY: both inputs are objects, so both results are objects too.
    const resolved = inlineGeminiRefs(
      value,
      root,
      new Set([...seen, $ref])
    ) as {
      [key: string]: SchemaNode;
    };
    // SAFETY: as above.
    const overrides = inlineGeminiRefs(rest, root, seen) as {
      [key: string]: SchemaNode;
    };
    return { ...resolved, ...overrides };
  }

  const out: { [key: string]: SchemaNode } = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = GEMINI_DATA_KEYS.has(key)
      ? // SAFETY: a data key's value is carried through verbatim; it is part of
        // the same decoded JSON Schema.
        (value as SchemaNode)
      : inlineGeminiRefs(value, root, seen);
  }
  return out;
}

/** Fold `allOf` members into the parent schema; parent keys win. */
function mergeAllOf(
  out: { [key: string]: SchemaNode },
  members: unknown[]
): { [key: string]: SchemaNode } {
  for (const member of members) {
    const sanitized = sanitizeSchemaNode(member);
    if (!isPlainObject(sanitized)) continue;
    for (const [key, value] of Object.entries(sanitized)) {
      if (key === "properties" && isPlainObject(value)) {
        // SAFETY: both sides are `properties` maps of the same schema.
        out.properties = {
          ...(value as { [key: string]: SchemaNode }),
          ...((out.properties as { [key: string]: SchemaNode }) ?? {})
        };
        continue;
      }
      if (key === "required" && Array.isArray(value)) {
        const existing = Array.isArray(out.required) ? out.required : [];
        out.required = [...new Set([...existing, ...value])];
        continue;
      }
      if (out[key] === undefined) out[key] = value;
    }
  }
  return out;
}

function sanitizeSchemaNode(value: unknown): SchemaNode {
  if (Array.isArray(value)) return value.map(sanitizeSchemaNode);
  // SAFETY: as in `inlineGeminiRefs` — a non-list, non-object node is a scalar.
  if (!isPlainObject(value)) return value as SchemaNode;

  const out: { [key: string]: SchemaNode } = {};
  for (const [key, nested] of Object.entries(value)) {
    if (GEMINI_UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" && isPlainObject(nested)) {
      const properties: { [key: string]: SchemaNode } = {};
      // Property *names* are data — a property called "const" must survive.
      for (const [name, sub] of Object.entries(nested)) {
        properties[name] = sanitizeSchemaNode(sub);
      }
      out.properties = properties;
      continue;
    }
    if (key === "items") {
      out.items = sanitizeSchemaNode(
        Array.isArray(nested) ? (nested[0] ?? { type: "string" }) : nested
      );
      continue;
    }
    if (key === "anyOf" && Array.isArray(nested)) {
      out.anyOf = nested.map(sanitizeSchemaNode);
      continue;
    }
    out[key] = GEMINI_DATA_KEYS.has(key)
      ? // SAFETY: a data key's value is carried through verbatim; it is part of
        // the same decoded JSON Schema.
        (nested as SchemaNode)
      : sanitizeSchemaNode(nested);
  }

  // `oneOf` means the same thing to a model as `anyOf`, which Gemini accepts.
  if (out.anyOf === undefined && Array.isArray(value.oneOf)) {
    out.anyOf = value.oneOf.map(sanitizeSchemaNode);
  }
  if (Array.isArray(value.allOf)) mergeAllOf(out, value.allOf);

  // `const` is what Zod emits for a literal. A single-value `enum` says the
  // same thing in Gemini's dialect, but only for strings — its `enum` is a
  // list of strings — so other literals keep the constraint in the description.
  if (value.const !== undefined && out.enum === undefined) {
    const literalType = primitiveSchemaType(value.const);
    if (literalType === "string") {
      // SAFETY: `primitiveSchemaType` proved the literal is a string.
      out.enum = [value.const as string];
      out.type ??= "string";
    } else if (literalType) {
      out.type ??= literalType;
      const hint = `Must be ${JSON.stringify(value.const)}.`;
      out.description =
        isNonEmptyString(out.description)
          ? `${out.description} ${hint}`
          : hint;
    }
  }

  // Gemini's `type` is one string; JSON Schema allows a union. `["x","null"]`
  // is Zod's optional/nullable shape and maps onto `nullable`.
  if (Array.isArray(out.type)) {
    const named = out.type.filter(
      (t): t is string => typeof t === "string" && t.toLowerCase() !== "null"
    );
    if (named.length < out.type.length) out.nullable = true;
    if (named.length > 0) out.type = named[0];
    else delete out.type;
  }

  // Gemini rejects an array schema that omits `items` ("items: missing
  // field"). JSON Schema allows it, so backfill a permissive default.
  if (isArraySchemaType(out.type) && out.items === undefined) {
    out.items = { type: "string" };
  }
  return out;
}

function sanitizeGeminiSchema(value: unknown): SchemaNode {
  return sanitizeSchemaNode(inlineGeminiRefs(value, value, new Set()));
}

function sanitizeToolName(name: string): string {
  let sanitized = (name ?? "").trim();
  sanitized = sanitized.replace(/[^a-zA-Z0-9_-]/g, "_");
  sanitized = sanitized.replace(/_+/g, "_");
  if (!sanitized) sanitized = "_tool";
  if (!/^[a-zA-Z_]/.test(sanitized)) sanitized = `_${sanitized}`;
  if (sanitized.length > 64) sanitized = sanitized.slice(0, 64);
  if (!sanitized) sanitized = "_tool";
  return sanitized;
}

function appendGeminiContent(
  contents: GeminiContent[],
  content: GeminiContent
): void {
  const previous = contents[contents.length - 1];
  if (previous?.role === content.role) {
    previous.parts.push(...content.parts);
  } else {
    contents.push(content);
  }
}

/**
 * Sentinel Gemini accepts in place of a real thought signature. Gemini 3
 * rejects a request whose history replays a function call with no signature —
 * which is every turn recorded before signatures were persisted, and every
 * call a caller injected by hand. The documented escape hatch is this literal:
 * https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures
 * Reasoning continuity is lost for that call, so it is only ever a fallback
 * for a signature we do not have.
 */
const GEMINI_UNSIGNED_CALL_SENTINEL = "skip_thought_signature_validator";

/**
 * Gemini validates that the *first* functionCall part of each model turn
 * carries a signature. Stamp the sentinel on any that reaches us without one
 * so an unsigned history fails soft (degraded reasoning) instead of 400.
 */
function signUnsignedFunctionCalls(contents: GeminiContent[]): void {
  for (const content of contents) {
    if (content.role !== "model") continue;
    const first = content.parts.find((p) => p.functionCall !== undefined);
    if (first && !first.thoughtSignature) {
      first.thoughtSignature = GEMINI_UNSIGNED_CALL_SENTINEL;
    }
  }
}

function geminiResponseError(data: GeminiResponse): Error | null {
  if (data.error?.message)
    return new Error(`Gemini API error: ${data.error.message}`);
  if (data.promptFeedback?.blockReason) {
    const detail = data.promptFeedback.blockReasonMessage
      ? `: ${data.promptFeedback.blockReasonMessage}`
      : "";
    return new Error(
      `Gemini prompt blocked (${data.promptFeedback.blockReason})${detail}`
    );
  }
  return null;
}

function parseGeminiResponse(value: unknown): GeminiResponse {
  if (!isPlainObject(value)) {
    throw new Error("Gemini returned an invalid response envelope");
  }
  const response = value as GeminiResponse;
  if (
    response.candidates !== undefined &&
    !Array.isArray(response.candidates)
  ) {
    throw new Error("Gemini returned invalid candidates");
  }
  for (const candidate of response.candidates ?? []) {
    if (
      candidate.content?.parts !== undefined &&
      !Array.isArray(candidate.content.parts)
    ) {
      throw new Error("Gemini returned invalid candidate parts");
    }
  }
  return response;
}

/** What a decoded `generateContent` body carries for the caller to shape. */
export interface DecodedGeminiGeneration {
  parts: GeminiPart[];
  finishReason: string | null;
  usage: GeminiResponse["usageMetadata"];
}

/**
 * Decode a `:generateContent` body: validate the envelope, raise the API's own
 * error or block reason, and return the first candidate's parts.
 *
 * The live contract probe and the checked-in raw-response fixtures
 * (`packages/runtime/tests/fixtures/provider-contract/`) run this same
 * function, so a wire change surfaces here rather than only on a real call.
 */
export function decodeGeminiGenerateContent(
  value: unknown
): DecodedGeminiGeneration {
  const data = parseGeminiResponse(value);
  const dataError = geminiResponseError(data);
  if (dataError) throw dataError;
  const candidate = data.candidates?.[0];
  if (!candidate?.content?.parts) {
    throw new Error("Gemini returned no candidates");
  }
  return {
    parts: candidate.content.parts,
    finishReason: candidate.finishReason ?? null,
    usage: data.usageMetadata
  };
}

/**
 * Decode one page of `GET /models`. Throws when the page carries no `models`
 * array; {@link GeminiProvider.getAvailableLanguageModels} treats that the same
 * way it treats an unreachable listing.
 */
export function decodeGeminiModelsPage(value: unknown): GeminiModelsPage {
  if (!isPlainObject(value)) {
    throw new Error("Gemini model page is not an object");
  }
  const page = value as GeminiModelsPage;
  if (!Array.isArray(page.models)) {
    throw new Error("Gemini model page has no `models` array");
  }
  return page;
}

function normalizeEmbedding(values: number[]): number[] {
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  return norm > 0 ? values.map((value) => value / norm) : values;
}

function abortError(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error
    ? signal.reason
    : new DOMException("Aborted", "AbortError");
}

async function* decodeGeminiSse(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<GeminiResponse> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      if (signal?.aborted) throw abortError(signal);
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? "";
      if (done && buffer.trim()) {
        events.push(buffer);
        buffer = "";
      }
      for (const eventText of events) {
        const data = eventText
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n")
          .trim();
        if (!data || data === "[DONE]") continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch (error) {
          throw new Error("Gemini returned malformed SSE JSON", {
            cause: error
          });
        }
        if (!isPlainObject(parsed)) {
          throw new Error("Gemini returned an invalid SSE event");
        }
        yield parseGeminiResponse(parsed);
      }
      if (done) break;
    }
  } finally {
    // Stop the underlying connection whenever the consumer bails early (abort
    // or `break`); releasing the lock alone leaves the HTTP body undrained.
    await reader
      .cancel(signal?.aborted ? signal.reason : undefined)
      .catch(() => undefined);
    reader.releaseLock();
  }
}

/** An image as an `inlineData` part, typed by its bytes. */
function inlineImagePart(bytes: Uint8Array): GeminiPart {
  return {
    inlineData: {
      mimeType: detectImageMime(bytes),
      data: Buffer.from(bytes).toString("base64")
    }
  };
}

/** The first non-thought image of a response. */
function firstImage(parts: readonly GeminiPart[]): Uint8Array {
  const media = geminiOutputMedia(parts)[0];
  if (!media) throw new Error("No image data returned in response");
  return media.data;
}

/** Tasks only Nano Banana 3 serves through `generateContent`. */
function requireNanoBanana3(modelId: string, task: string): void {
  if (modelId !== NANO_BANANA_3_MODEL_ID) {
    throw new Error(
      `Gemini model ${modelId} does not support ${task}. Use ${NANO_BANANA_3_MODEL_ID}.`
    );
  }
}

export class GeminiProvider extends BaseProvider {
  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_image",
      "image_to_image",
      "inpainting",
      "upscale_image",
      "svg_layering",
      "video_to_image",
      "layer_decomposition",
      "segment_image",
      "dense_perception",
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "video_to_video",
      "extend_video",
      "text_to_speech",
      "text_to_music",
      "music_cover",
      "music_extend",
      "music_inpaint",
      "automatic_speech_recognition",
      "generate_embedding"
    ];
  }

  static requiredSecrets(): string[] {
    return ["GEMINI_API_KEY"];
  }

  readonly apiKey: string;
  protected readonly _fetch: typeof fetch;
  private _sleep: (ms: number) => Promise<void>;

  /**
   * `providerId` is set only by a subclass that reaches the same models through
   * another endpoint and authenticates itself (see {@link GeminiVertexProvider}).
   */
  constructor(
    secrets: { GEMINI_API_KEY?: string },
    options: GeminiProviderOptions = {},
    providerId: ProviderId = PROVIDER_IDS.GEMINI
  ) {
    super(providerId);

    const apiKey = secrets.GEMINI_API_KEY ?? "";
    if (!apiKey && providerId === PROVIDER_IDS.GEMINI) {
      throw new Error("GEMINI_API_KEY is required");
    }

    this.apiKey = apiKey;
    this._fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this._sleep =
      options.sleepFn ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  getContainerEnv(): Record<string, string> {
    return { GEMINI_API_KEY: this.apiKey };
  }

  // ---------------------------------------------------------------------------
  // Endpoint. The Gemini Developer API (AI Studio) is the default; Vertex AI
  // overrides these to use its own host, resource paths, and credentials.
  // ---------------------------------------------------------------------------

  /** URL of an API resource or collection, e.g. `models` or `interactions`. */
  protected apiUrl(path: string): string {
    return `${GEMINI_API_BASE}/${path}`;
  }

  /** URL of a method on a model, e.g. `generateContent`. */
  protected modelUrl(
    model: string,
    method: string,
    query: Record<string, string> = {}
  ): string {
    const search = new URLSearchParams(query).toString();
    const url = this.apiUrl(`models/${model}:${method}`);
    return search ? `${url}?${search}` : url;
  }

  /** Headers that authenticate one request. */
  protected async authHeaders(): Promise<Record<string, string>> {
    return { "x-goog-api-key": this.apiKey };
  }

  /** Whether a media URI is served by this API and needs its credentials. */
  protected isApiHost(hostname: string): boolean {
    return hostname === "generativelanguage.googleapis.com";
  }

  /** Fetch the current state of a long-running Veo operation. */
  protected async fetchVideoOperation(
    _modelId: string,
    operationName: string,
    signal?: AbortSignal
  ): Promise<Response> {
    return this._fetch(this.apiUrl(operationName), {
      headers: await this.authHeaders(),
      signal
    });
  }

  /**
   * POST a JSON body to a method on a model, authenticated for this endpoint.
   * Nodes that build their own Gemini request bodies use it to reach either
   * the Developer API or Vertex AI with the same code.
   */
  async postModel(
    model: string,
    method: string,
    body: unknown,
    signal?: AbortSignal
  ): Promise<Response> {
    return this._fetch(this.modelUrl(model, method), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(await this.authHeaders())
      },
      body: JSON.stringify(body),
      signal
    });
  }

  /**
   * The current state of a long-running video operation started with {@link postModel}.
   * Reading it is free of side effects, so a transient error is retried.
   */
  getVideoOperation(
    model: string,
    operationName: string,
    signal?: AbortSignal
  ): Promise<Response> {
    return fetchWithRetry(operationName, { signal }, {
      fetchImpl: () => this.fetchVideoOperation(model, operationName, signal)
    });
  }

  /** Headers for downloading a media URI, when this API serves it. */
  async mediaHeaders(uri: string): Promise<Record<string, string> | undefined> {
    let hostname: string;
    try {
      hostname = new URL(uri).hostname;
    } catch {
      return undefined;
    }
    return this.isApiHost(hostname) ? this.authHeaders() : undefined;
  }

  /**
   * Download a media URI returned by Gemini or Vertex AI. Attaches API
   * credentials only to this provider's own host and retries transient errors.
   */
  override downloadMedia(
    url: string,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    return this.downloadGeminiMedia(url, signal);
  }

  async hasToolSupport(_model: string): Promise<boolean> {
    return true;
  }

  override get supportsNativeWebSearch(): boolean {
    return true;
  }

  /** Gemini reads a whole clip: see {@link videoContentToGeminiPart}. */
  override get supportsVideoInput(): boolean {
    return true;
  }

  // ---------------------------------------------------------------------------
  // Model listing
  // ---------------------------------------------------------------------------

  /**
   * Every model the Developer API lists for this key, or null when the
   * listing fails. Media listings use it to show the models the API serves
   * now instead of only the ones written into this file.
   */
  protected async listModelEntries(): Promise<GeminiModelEntry[] | null> {
    const items: GeminiModelEntry[] = [];
    let pageToken: string | undefined;
    try {
      do {
        const query = new URLSearchParams({ pageSize: "1000" });
        if (pageToken) query.set("pageToken", pageToken);
        const response = await this._fetch(this.apiUrl(`models?${query}`), {
          headers: await this.authHeaders()
        });
        if (!response.ok) return null;
        const payload = decodeGeminiModelsPage(await response.json());
        items.push(...(payload.models ?? []));
        pageToken = payload.nextPageToken;
      } while (pageToken);
    } catch {
      return null;
    }
    return items;
  }

  /**
   * The live listing's models that match `select`, in listing order. A model
   * this file describes keeps its known metadata. Without a live listing the
   * known models are returned unchanged.
   */
  private async liveModels<T extends { id: string; name: string; provider: string }>(
    known: T[],
    select: (entry: GeminiModelEntry, id: string) => boolean,
    create: (id: string, name: string) => T
  ): Promise<T[]> {
    const entries = await this.listModelEntries();
    if (!entries) return known;
    const byId = new Map(known.map((model) => [model.id, model]));
    const seen = new Set<string>();
    const models: T[] = [];
    for (const entry of entries) {
      const id = entry.name?.split("/").pop();
      if (!id || seen.has(id) || !select(entry, id)) continue;
      seen.add(id);
      models.push(byId.get(id) ?? create(id, entry.displayName ?? id));
    }
    return models.length > 0 ? models : known;
  }

  async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    const items = await this.listModelEntries();
    if (!items) return [];

    const seen = new Set<string>();
    return items
      .filter((m) =>
        (m.supportedGenerationMethods ?? []).includes("generateContent")
      )
      .filter((m) => !!m.name)
      .filter(
        (m) => !/(embedding|aqa|imagen|veo|image|tts)/i.test(m.name ?? "")
      )
      .map((m) => {
        const id = (m.name as string).split("/").pop() as string;
        if (seen.has(id)) return null;
        seen.add(id);
        return {
          id,
          name: m.displayName ?? id,
          provider: "gemini"
        };
      })
      .filter((model): model is LanguageModel => model !== null);
  }

  // ---------------------------------------------------------------------------
  // Message conversion helpers
  // ---------------------------------------------------------------------------

  private async messageContentToGeminiPart(
    content: MessageContent
  ): Promise<GeminiPart> {
    if (content.type === "text") {
      return { text: (content as MessageTextContent).text };
    }

    if (content.type === "image_url") {
      const img = (content as MessageImageContent).image;
      let base64Data: string;
      let mimeType = img.mimeType ?? "image/jpeg";

      const parseImageDataUri = (uri: string): string => {
        const idx = uri.indexOf(",");
        if (idx < 0) throw new Error("Invalid image data URI");
        const header = uri.slice(5, idx);
        mimeType = header.split(";")[0] || mimeType;
        return uri.slice(idx + 1);
      };

      if (
        isNonEmptyString(img.data) ||
        (img.data instanceof Uint8Array && img.data.length > 0)
      ) {
        if (isString(img.data)) {
          // Inline data may itself be a data: URI — strip the prefix and take
          // the real mime type from it rather than shipping the header as
          // base64 payload.
          base64Data = img.data.startsWith("data:")
            ? parseImageDataUri(img.data)
            : img.data;
        } else {
          base64Data = Buffer.from(img.data).toString("base64");
        }
      } else if (img.uri) {
        // resolveUri turns asset file:// URIs (what the chat pipeline produces)
        // into data: URIs; http(s) URIs pass through to safeFetch.
        const resolvedUri = img.uri.startsWith("data:")
          ? img.uri
          : await this.resolveUri(img.uri);
        if (resolvedUri.startsWith("data:")) {
          base64Data = parseImageDataUri(resolvedUri);
        } else {
          const resp = await safeFetch(resolvedUri, undefined, 5, this._fetch);
          if (!resp.ok)
            throw new Error(`Failed to fetch image: ${resp.status}`);
          mimeType =
            stripMimeParams(resp.headers.get("content-type")) ?? mimeType;
          base64Data = Buffer.from(await resp.arrayBuffer()).toString("base64");
        }
      } else {
        base64Data = "";
      }

      return { inlineData: { mimeType, data: base64Data } };
    }

    if (content.type === "audio") {
      const aud = (content as MessageAudioContent).audio;
      let base64Data: string;
      let mimeType = aud.mimeType;

      const parseAudioDataUri = (uri: string): string => {
        const idx = uri.indexOf(",");
        if (idx < 0) throw new Error("Invalid audio data URI");
        const header = uri.slice(5, idx);
        mimeType = mimeType ?? header.split(";")[0];
        return uri.slice(idx + 1);
      };

      if (
        isNonEmptyString(aud.data) ||
        (aud.data instanceof Uint8Array && aud.data.length > 0)
      ) {
        if (isString(aud.data)) {
          base64Data = aud.data.startsWith("data:")
            ? parseAudioDataUri(aud.data)
            : aud.data;
          mimeType =
            mimeType ?? sniffAudioMime(Buffer.from(base64Data, "base64"));
        } else {
          const bytes = Buffer.from(aud.data);
          base64Data = bytes.toString("base64");
          mimeType = mimeType ?? sniffAudioMime(bytes);
        }
      } else if (aud.uri) {
        const resolvedUri = aud.uri.startsWith("data:")
          ? aud.uri
          : await this.resolveUri(aud.uri);
        if (resolvedUri.startsWith("data:")) {
          base64Data = parseAudioDataUri(resolvedUri);
        } else {
          const resp = await safeFetch(resolvedUri, undefined, 5, this._fetch);
          if (!resp.ok)
            throw new Error(`Failed to fetch audio: ${resp.status}`);
          const bytes = Buffer.from(await resp.arrayBuffer());
          mimeType =
            stripMimeParams(resp.headers.get("content-type")) ??
            mimeType ??
            sniffAudioMime(bytes);
          base64Data = bytes.toString("base64");
        }
      } else {
        base64Data = "";
      }

      return {
        inlineData: { mimeType: geminiAudioMime(mimeType), data: base64Data }
      };
    }

    if (content.type === "video") {
      return await this.videoContentToGeminiPart(
        (content as MessageVideoContent).video
      );
    }

    return { text: "[unsupported content type]" };
  }

  /**
   * Source a video's bytes the way the image and audio branches do, then send
   * them inline when small enough and through the Files API when not.
   */
  private async videoContentToGeminiPart(
    video: MessageVideoContent["video"]
  ): Promise<GeminiPart> {
    let bytes: Buffer;
    let mimeType = video.mimeType;

    const parseVideoDataUri = (uri: string): Buffer => {
      const idx = uri.indexOf(",");
      if (idx < 0) throw new Error("Invalid video data URI");
      const header = uri.slice(5, idx);
      mimeType = mimeType ?? stripMimeParams(header.split(";base64")[0]);
      return Buffer.from(uri.slice(idx + 1), "base64");
    };

    if (
      isNonEmptyString(video.data) ||
      (video.data instanceof Uint8Array && video.data.length > 0)
    ) {
      if (isString(video.data)) {
        bytes = video.data.startsWith("data:")
          ? parseVideoDataUri(video.data)
          : Buffer.from(video.data, "base64");
      } else {
        bytes = Buffer.from(video.data);
      }
    } else if (video.uri) {
      const resolvedUri = video.uri.startsWith("data:")
        ? video.uri
        : await this.resolveUri(video.uri);
      if (resolvedUri.startsWith("data:")) {
        bytes = parseVideoDataUri(resolvedUri);
      } else {
        const resp = await safeFetch(resolvedUri, undefined, 5, this._fetch);
        if (!resp.ok) throw new Error(`Failed to fetch video: ${resp.status}`);
        mimeType =
          stripMimeParams(resp.headers.get("content-type")) ?? mimeType;
        bytes = Buffer.from(await resp.arrayBuffer());
      }
    } else {
      bytes = Buffer.alloc(0);
    }

    const resolvedMime = mimeType ?? sniffVideoMime(bytes);

    if (bytes.length > GEMINI_INLINE_VIDEO_MAX_BYTES) {
      const fileUri = await this.uploadFileToGemini(bytes, resolvedMime);
      return { fileData: { mimeType: resolvedMime, fileUri } };
    }

    return {
      inlineData: { mimeType: resolvedMime, data: bytes.toString("base64") }
    };
  }

  /**
   * Upload bytes with the Files API resumable protocol and wait until the file
   * is ACTIVE — Gemini rejects a `fileData` part that references a file still
   * being processed. Returns the file's uri.
   */
  protected async uploadFileToGemini(
    bytes: Uint8Array,
    mimeType: string
  ): Promise<string> {
    const startResp = await this._fetch(
      GEMINI_UPLOAD_BASE,
      {
        method: "POST",
        headers: {
          ...(await this.authHeaders()),
          "X-Goog-Upload-Protocol": "resumable",
          "X-Goog-Upload-Command": "start",
          "X-Goog-Upload-Header-Content-Length": String(bytes.length),
          "X-Goog-Upload-Header-Content-Type": mimeType,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          file: { display_name: `nodetool-upload.${mimeType.split("/")[1]}` }
        })
      }
    );
    if (!startResp.ok) {
      const errText = await startResp.text();
      throw new Error(
        `Gemini file upload failed to start ${startResp.status}: ${errText}`
      );
    }
    const uploadUrl = startResp.headers.get("x-goog-upload-url");
    if (!uploadUrl) {
      throw new Error("Gemini file upload returned no X-Goog-Upload-URL");
    }

    const uploadResp = await this._fetch(uploadUrl, {
      method: "POST",
      headers: {
        "Content-Length": String(bytes.length),
        "X-Goog-Upload-Offset": "0",
        "X-Goog-Upload-Command": "upload, finalize"
      },
      body: new Blob([new Uint8Array(bytes) as Uint8Array<ArrayBuffer>], {
        type: mimeType
      })
    });
    if (!uploadResp.ok) {
      const errText = await uploadResp.text();
      throw new Error(
        `Gemini file upload failed ${uploadResp.status}: ${errText}`
      );
    }

    const uploaded = (await uploadResp.json()) as { file?: GeminiFile };
    let file = uploaded.file;
    if (!file?.name || !file.uri) {
      throw new Error("Gemini file upload returned no file record");
    }
    const fileUri = file.uri;
    const fileName = file.name;

    for (let poll = 0; poll < GEMINI_FILE_MAX_POLLS; poll++) {
      if (file?.state === "ACTIVE") return fileUri;
      if (file?.state === "FAILED") {
        throw new Error(
          `Gemini file processing failed: ${file.error?.message ?? "unknown error"}`
        );
      }
      await this._sleep(GEMINI_FILE_POLL_INTERVAL_MS);
      const pollResp = await this._fetch(this.apiUrl(fileName), {
        headers: await this.authHeaders()
      });
      if (!pollResp.ok) {
        const errText = await pollResp.text();
        throw new Error(`Gemini file poll failed ${pollResp.status}: ${errText}`);
      }
      file = (await pollResp.json()) as GeminiFile;
    }

    if (file?.state === "ACTIVE") return fileUri;
    throw new Error(`Gemini file ${fileName} did not become ACTIVE in time`);
  }

  /**
   * Convert our Message array into Gemini contents + optional system instruction.
   */
  async convertMessages(
    messages: Message[],
    nameMap: ReadonlyMap<string, string> = new Map()
  ): Promise<{ contents: GeminiContent[]; systemInstruction?: string }> {
    let systemInstruction: string | undefined;
    const contents: GeminiContent[] = [];

    // Gemini correlates a tool result to its call by the function *name*, not
    // by id (and our tool-call ids are synthesized — never valid Gemini
    // function names). Map each tool-call id back to its function name so the
    // `functionResponse.name` below matches the earlier `functionCall.name`.
    const toolCallNames = new Map<string, string>();
    for (const m of messages) {
      if (m.role === "assistant" && m.toolCalls) {
        for (const tc of m.toolCalls) {
          if (tc.id) toolCallNames.set(tc.id, nameMap.get(tc.name) ?? tc.name);
        }
      }
    }

    for (const msg of messages) {
      if (msg.role === "system") {
        const instruction =
          isString(msg.content)
            ? msg.content
            : (msg.content ?? [])
                .filter((c): c is MessageTextContent => c.type === "text")
                .map((c) => c.text)
                .join(" ");
        systemInstruction = systemInstruction
          ? `${systemInstruction}\n${instruction}`
          : instruction;
        continue;
      }

      if (msg.role === "tool") {
        // Tool result → user role with functionResponse part. The name must
        // match the originating functionCall's name, resolved from the call id.
        const responseText =
          isString(msg.content)
            ? msg.content
            : JSON.stringify(msg.content);

        const functionName =
          (msg.toolCallId ? toolCallNames.get(msg.toolCallId) : undefined) ??
          msg.toolCallId ??
          "unknown";

        const responsePart: GeminiPart = {
          functionResponse: {
            name: functionName,
            id: msg.toolCallId ?? undefined,
            response: { result: responseText }
          }
        };

        // Merge parallel tool results into a single user turn so the request
        // keeps alternating user/model roles.
        const prev = contents[contents.length - 1];
        if (
          prev &&
          prev.role === "user" &&
          prev.parts.length > 0 &&
          prev.parts.every((p) => p.functionResponse !== undefined)
        ) {
          prev.parts.push(responsePart);
        } else {
          appendGeminiContent(contents, {
            role: "user",
            parts: [responsePart]
          });
        }
        continue;
      }

      if (msg.role === "assistant") {
        // If we have raw Gemini parts (with thought content), replay them exactly
        if (msg._rawGeminiParts && Array.isArray(msg._rawGeminiParts)) {
          // Copy: the contents we build get merged and stamped below, and the
          // message's own parts must survive that untouched for the next turn.
          appendGeminiContent(contents, {
            role: "model",
            parts: (msg._rawGeminiParts as GeminiPart[]).map((part) => ({
              ...part
            }))
          });
          continue;
        }

        const parts: GeminiPart[] = [];

        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            const part: GeminiPart = {
              functionCall: {
                id: tc.id,
                name: nameMap.get(tc.name) ?? tc.name,
                args: tc.args
              }
            };
            if (tc.thought_signature) {
              part.thoughtSignature = tc.thought_signature;
            }
            parts.push(part);
          }
        }

        if (isNonEmptyString(msg.content)) {
          parts.push({ text: msg.content });
        } else if (Array.isArray(msg.content)) {
          for (const c of msg.content) {
            parts.push(await this.messageContentToGeminiPart(c));
          }
        }

        if (parts.length > 0) {
          appendGeminiContent(contents, { role: "model", parts });
        }
        continue;
      }

      const parts: GeminiPart[] = [];
      if (isString(msg.content)) {
        parts.push({ text: msg.content });
      } else if (Array.isArray(msg.content)) {
        for (const c of msg.content) {
          parts.push(await this.messageContentToGeminiPart(c));
        }
      }
      if (parts.length > 0) {
        appendGeminiContent(contents, { role: "user", parts });
      }
    }

    signUnsignedFunctionCalls(contents);

    return { contents, systemInstruction };
  }

  formatTools(tools: ProviderTool[]) {
    return this.formatToolsForModel(tools, "gemini-3");
  }

  private formatToolsForModel(tools: ProviderTool[], model: string) {
    const nameMap = new Map<string, string>();
    const reverseMap = new Map<string, string>();
    const usedNames = new Set<string>();
    const declarations: Array<Record<string, unknown>> = [];

    for (const tool of tools) {
      if (
        (tool.name === WEB_SEARCH_TOOL_NAME &&
          this.usesNativeWebSearch(model, tools)) ||
        tool.type === "code_interpreter"
      ) {
        continue;
      }
      const original = tool.name;
      let unique = sanitizeToolName(original);

      let suffix = 2;
      while (usedNames.has(unique)) {
        const sfx = `_${suffix}`;
        unique = `${sanitizeToolName(original).slice(0, 64 - sfx.length)}${sfx}`;
        suffix++;
      }

      usedNames.add(unique);
      nameMap.set(original, unique);
      reverseMap.set(unique, original);

      const rawParameters = tool.inputSchema ?? {
        type: "object",
        properties: {}
      };
      declarations.push({
        name: unique,
        description: tool.description ?? "",
        parameters: sanitizeGeminiSchema(rawParameters) as Record<
          string,
          unknown
        >
      });
    }

    return {
      geminiTools:
        declarations.length > 0 ? [{ functionDeclarations: declarations }] : [],
      nameMap,
      reverseMap
    };
  }

  private usesNativeWebSearch(
    model: string,
    tools: ProviderTool[]
  ): boolean {
    const hasWebSearch = tools.some(
      (tool) => tool.name === WEB_SEARCH_TOOL_NAME
    );
    if (!hasWebSearch) return false;

    const hasCustomTools = this.hasCustomFunctionTools(tools);
    return !hasCustomTools || combinesBuiltInAndFunctionTools(model);
  }

  private hasCustomFunctionTools(tools: ProviderTool[]): boolean {
    return tools.some(
      (tool) =>
        tool.name !== WEB_SEARCH_TOOL_NAME &&
        tool.type !== "code_interpreter"
    );
  }

  private validateToolCombination(
    model: string,
    tools: ProviderTool[]
  ): void {
    if (combinesBuiltInAndFunctionTools(model)) return;

    const hasCodeExecution = tools.some(
      (tool) => tool.type === "code_interpreter"
    );
    if (hasCodeExecution && this.hasCustomFunctionTools(tools)) {
      throw new Error(
        `Gemini code execution cannot be combined with other tools on ${model}; ` +
          "only Gemini 3 and Gemini 4 models support this combination"
      );
    }
  }

  /**
   * Fill in `tools` and `toolConfig` on a request body.
   *
   * Built-in tools (googleSearch, codeExecution) run server side. When they are
   * combined with functionDeclarations, Gemini rejects the request unless
   * `toolConfig.includeServerSideToolInvocations` is set — the built-in calls
   * and their results have to be echoed back into the conversation for the
   * function-calling loop to stay coherent.
   */
  private applyTools(
    body: GeminiRequest,
    model: string,
    tools: ProviderTool[],
    geminiTools: Array<{
      functionDeclarations: Array<Record<string, unknown>>;
    }>,
    nameMap: Map<string, string>,
    toolChoice?: string | "any"
  ): void {
    if (geminiTools.length > 0) {
      body.tools = geminiTools;
    }

    let hasBuiltIn = false;
    if (this.usesNativeWebSearch(model, tools)) {
      body.tools = [...(body.tools ?? []), { googleSearch: {} }];
      hasBuiltIn = true;
    }
    if (tools.some((tool) => tool.type === "code_interpreter")) {
      body.tools = [...(body.tools ?? []), { codeExecution: {} }];
      hasBuiltIn = true;
    }

    const toolConfig: NonNullable<GeminiRequest["toolConfig"]> = {};

    if (hasBuiltIn && geminiTools.length > 0) {
      toolConfig.includeServerSideToolInvocations = true;
    }

    if (
      toolChoice &&
      (toolChoice === "any" ? geminiTools.length > 0 : nameMap.has(toolChoice))
    ) {
      const selected =
        toolChoice === "any"
          ? undefined
          : (nameMap.get(toolChoice) ?? sanitizeToolName(toolChoice));
      type FunctionCallingConfigFields = {
        mode: "ANY";
        allowedFunctionNames?: string[];
      };
      const functionCallingConfig: FunctionCallingConfigFields = {
        mode: "ANY"
      };
      if (selected) {
        functionCallingConfig.allowedFunctionNames = [selected];
      }
      toolConfig.functionCallingConfig = functionCallingConfig;
    }

    if (Object.keys(toolConfig).length > 0) {
      body.toolConfig = toolConfig;
    }
  }

  // ---------------------------------------------------------------------------
  // Non-streaming generation
  // ---------------------------------------------------------------------------

  async generateMessage(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    toolChoice?: string | "any";
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    effort?: ProviderEffort;
    signal?: AbortSignal;
  }): Promise<Message> {
    const {
      model,
      tools = [],
      maxTokens = 16384,
      temperature,
      topP,
      presencePenalty,
      frequencyPenalty
    } = args;

    this.validateToolCombination(model, tools);
    const { geminiTools, nameMap, reverseMap } = this.formatToolsForModel(
      tools,
      model
    );
    const { contents, systemInstruction } = await this.convertMessages(
      args.messages,
      nameMap
    );

    const body: GeminiRequest = { contents };

    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    this.applyTools(body, model, tools, geminiTools, nameMap, args.toolChoice);

    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: maxTokens
    };
    if (temperature != null) generationConfig.temperature = temperature;
    if (topP != null) generationConfig.topP = topP;
    if (presencePenalty != null)
      generationConfig.presencePenalty = presencePenalty;
    if (frequencyPenalty != null)
      generationConfig.frequencyPenalty = frequencyPenalty;
    const thinkingConfig = geminiThinkingConfig(model, args.effort);
    if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;
    body.generationConfig = generationConfig;

    log.debug("Gemini request", { model });

    const url = this.modelUrl(model, "generateContent");
    this.recordRequestPayload(body);
    const response = await this._fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(await this.authHeaders())
      },
      body: JSON.stringify(body),
      signal: args.signal
    });

    if (!response.ok) {
      const text = await response.text();
      log.error("Gemini request failed", {
        model,
        error: `${response.status}: ${text.slice(0, 200)}`
      });
      throw new Error(`Gemini API error ${response.status}: ${text}`);
    }

    const decoded = decodeGeminiGenerateContent(await response.json());

    this.trackGeminiUsage(model, decoded.usage);

    return this.extractMessage(decoded.parts, reverseMap);
  }

  /** Record token usage from a Gemini usageMetadata block (if present). */
  private trackGeminiUsage(
    model: string,
    usage: GeminiResponse["usageMetadata"]
  ): void {
    if (!usage) return;
    this.trackUsage(model, {
      inputTokens: usage.promptTokenCount ?? 0,
      outputTokens:
        (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
      cachedTokens: usage.cachedContentTokenCount ?? 0
    });
  }

  // ---------------------------------------------------------------------------
  // Streaming generation
  // ---------------------------------------------------------------------------

  async *generateMessages(args: {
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
    effort?: ProviderEffort;
    signal?: AbortSignal;
  }): AsyncGenerator<ProviderStreamItem> {
    const {
      model,
      tools = [],
      maxTokens = 16384,
      temperature,
      topP,
      presencePenalty,
      frequencyPenalty
    } = args;

    this.validateToolCombination(model, tools);
    const { geminiTools, nameMap, reverseMap } = this.formatToolsForModel(
      tools,
      model
    );
    const { contents, systemInstruction } = await this.convertMessages(
      args.messages,
      nameMap
    );

    const body: GeminiRequest = { contents };

    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    this.applyTools(body, model, tools, geminiTools, nameMap, args.toolChoice);

    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: maxTokens
    };
    if (temperature != null) generationConfig.temperature = temperature;
    if (topP != null) generationConfig.topP = topP;
    if (presencePenalty != null)
      generationConfig.presencePenalty = presencePenalty;
    if (frequencyPenalty != null)
      generationConfig.frequencyPenalty = frequencyPenalty;
    const thinkingConfig = geminiThinkingConfig(model, args.effort);
    if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;
    body.generationConfig = generationConfig;

    log.debug("Gemini request", { model });

    const url = this.modelUrl(model, "streamGenerateContent", { alt: "sse" });
    this.recordRequestPayload(body);
    const response = await this._fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(await this.authHeaders())
      },
      body: JSON.stringify(body),
      signal: args.signal
    });

    if (!response.ok) {
      const text = await response.text();
      log.error("Gemini request failed", {
        model,
        error: `${response.status}: ${text.slice(0, 200)}`
      });
      throw new Error(`Gemini API error ${response.status}: ${text}`);
    }

    if (!response.body) {
      throw new Error("Gemini streaming response has no body");
    }

    // Accumulate all parts across SSE events for raw replay.
    // Gemini thinking models emit thought parts and function calls across
    // separate SSE events, but they must all be sent back together.
    const allParts: GeminiPart[] = [];
    const pendingToolCalls: ToolCall[] = [];
    // Gemini SSE reports CUMULATIVE usageMetadata; keep the last one seen and
    // record it once after the stream (accumulating each event would over-count).
    let lastUsage: GeminiResponse["usageMetadata"];

    for await (const event of decodeGeminiSse(response.body, args.signal)) {
      const eventError = geminiResponseError(event);
      if (eventError) throw eventError;
      if (event.usageMetadata) lastUsage = event.usageMetadata;

      const parts = event.candidates?.[0]?.content?.parts;
      if (!parts) continue;

      for (const part of parts) {
        allParts.push(part);

        if (part.text !== undefined && !part.thought) {
          const chunk: Chunk = {
            type: "chunk",
            content: part.text,
            done: false
          };
          yield chunk;
        } else if (part.functionCall) {
          const originalName =
            reverseMap.get(part.functionCall.name) ?? part.functionCall.name;
          const toolCall: ToolCall = {
            id:
              part.functionCall.id ??
              `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            name: originalName,
            args: part.functionCall.args ?? {}
          };
          if (part.thoughtSignature) {
            toolCall.thought_signature = part.thoughtSignature;
          }
          pendingToolCalls.push(toolCall);
        }
      }
    }

    this.trackGeminiUsage(model, lastUsage);

    // Attach accumulated raw parts to tool calls for thought replay
    const hasThoughts = allParts.some((p) => p.thought || p.thoughtSignature);
    for (const tc of pendingToolCalls) {
      if (hasThoughts) {
        tc._rawGeminiParts = allParts;
      }
      yield tc;
    }

    // Emit synthetic done chunk
    const doneChunk: Chunk = {
      type: "chunk",
      content: "",
      done: true
    };
    yield doneChunk;
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private extractMessage(
    parts: GeminiPart[],
    reverseMap: Map<string, string>
  ): Message {
    const textParts: string[] = [];
    const toolCalls: ToolCall[] = [];

    for (const part of parts) {
      if (part.text !== undefined && !part.thought) {
        textParts.push(part.text);
      } else if (part.functionCall) {
        const originalName =
          reverseMap.get(part.functionCall.name) ?? part.functionCall.name;
        const tc: ToolCall = {
          id:
            part.functionCall.id ??
            `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          name: originalName,
          args: part.functionCall.args ?? {}
        };
        if (part.thoughtSignature) {
          tc.thought_signature = part.thoughtSignature;
        }
        toolCalls.push(tc);
      }
    }

    const hasThoughts = parts.some((p) => p.thought || p.thoughtSignature);
    const msg: Message = {
      role: "assistant",
      content: textParts.join("") || null,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined
    };
    if (hasThoughts) {
      msg._rawGeminiParts = parts;
    }
    return msg;
  }

  // ---------------------------------------------------------------------------
  // Model listing — image, TTS, ASR, video, embedding
  // ---------------------------------------------------------------------------

  async getAvailableImageModels(): Promise<ImageModel[]> {
    return this.liveModels(
      this.knownImageModels(),
      (entry, id) =>
        (/image/i.test(id) && hasMethod(entry, "generateContent", "predict")) ||
        (/^(?:gemini-)?nano-banana-/i.test(id) && hasMethod(entry, "generateContent")),
      (id, name) => ({
        id,
        name,
        provider: "gemini",
        supportedTasks: /^imagen/i.test(id)
          ? ["text_to_image"]
          : ["text_to_image", "image_to_image"]
      })
    );
  }

  async getAvailableTTSModels(): Promise<TTSModel[]> {
    const known = this.knownTTSModels();
    return this.liveModels(
      known,
      (entry, id) => /tts/i.test(id) && hasMethod(entry, "generateContent"),
      (id, name) => ({ id, name, provider: "gemini", voices: known[0]?.voices })
    );
  }

  async getAvailableEmbeddingModels(): Promise<EmbeddingModel[]> {
    return this.liveModels(
      this.knownEmbeddingModels(),
      (entry) => hasMethod(entry, "embedContent"),
      (id, name) => ({ id, name, provider: "gemini" })
    );
  }

  private knownImageModels(): ImageModel[] {
    return [
      {
        id: NANO_BANANA_3_MODEL_ID,
        name: "Nano Banana 3",
        provider: "gemini",
        supportedTasks: [
          "text_to_image",
          "image_to_image",
          "inpainting",
          "upscale",
          "svg_layering",
          "video_to_image",
          "layer_decomposition",
          "segment",
          "dense_perception"
        ],
        aspectRatios: NANO_BANANA_3_ASPECT_RATIOS,
        resolutions: NANO_BANANA_3_RESOLUTIONS
      },
      {
        id: "gemini-3.1-flash-image",
        name: "Gemini 3.1 Flash Image",
        provider: "gemini",
        supportedTasks: ["text_to_image", "image_to_image"],
        aspectRatios: [
          "1:1",
          "2:3",
          "3:2",
          "3:4",
          "4:3",
          "4:5",
          "5:4",
          "9:16",
          "16:9",
          "21:9"
        ],
        resolutions: ["1K", "2K", "4K"]
      },
      {
        id: "gemini-nano-banana-2.1",
        name: "Nano Banana 2.1",
        provider: "gemini",
        supportedTasks: ["text_to_image", "image_to_image"],
        aspectRatios: [
          "1:1",
          "1:4",
          "1:8",
          "2:3",
          "3:2",
          "3:4",
          "4:1",
          "4:3",
          "4:5",
          "5:4",
          "8:1",
          "9:16",
          "16:9",
          "21:9"
        ],
        resolutions: ["1K", "2K", "4K"]
      },
      {
        id: "gemini-3.1-flash-lite-image",
        name: "Gemini 3.1 Flash-Lite Image",
        provider: "gemini",
        supportedTasks: ["text_to_image", "image_to_image"],
        aspectRatios: ["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"]
      },
      {
        id: "gemini-3-pro-image",
        name: "Gemini 3 Pro Image",
        provider: "gemini",
        supportedTasks: ["text_to_image", "image_to_image"],
        aspectRatios: [
          "1:1",
          "2:3",
          "3:2",
          "3:4",
          "4:3",
          "4:5",
          "5:4",
          "9:16",
          "16:9",
          "21:9"
        ],
        resolutions: ["1K", "2K", "4K"]
      }
    ];
  }

  private knownTTSModels(): TTSModel[] {
    const voices = [
      "Zephyr",
      "Puck",
      "Charon",
      "Kore",
      "Fenrir",
      "Leda",
      "Orus",
      "Aoede",
      "Callirrhoe",
      "Autonoe",
      "Enceladus",
      "Iapetus",
      "Umbriel",
      "Algieba",
      "Despina",
      "Erinome",
      "Algenib",
      "Rasalgethi",
      "Laomedeia",
      "Achernar",
      "Alnilam",
      "Schedar",
      "Gacrux",
      "Pulcherrima",
      "Achird",
      "Zubenelgenubi",
      "Vindemiatrix",
      "Sadachbia",
      "Sadaltager",
      "Sulafat"
    ];
    return [
      {
        id: "gemini-3.8-flash-tts",
        name: "Gemini 3.8 Flash TTS",
        provider: "gemini",
        voices
      },
      {
        id: "gemini-3.8-flash-lite-tts",
        name: "Gemini 3.8 Flash-Lite TTS",
        provider: "gemini",
        voices
      },
      {
        id: "gemini-3.1-flash-tts-preview",
        name: "Gemini 3.1 Flash TTS Preview",
        provider: "gemini",
        voices
      },
      {
        id: "gemini-2.5-flash-preview-tts",
        name: "Gemini 2.5 Flash TTS",
        provider: "gemini",
        voices
      },
      {
        id: "gemini-2.5-pro-preview-tts",
        name: "Gemini 2.5 Pro TTS",
        provider: "gemini",
        voices
      }
    ];
  }

  async getAvailableASRModels(): Promise<ASRModel[]> {
    return [
      {
        // The transcription-specific model. It answers `generateContent`, so
        // it runs through the same path as the general models below.
        id: "gemini-3.5-transcribe",
        name: "Gemini 3.5 Transcribe",
        provider: "gemini"
      },
      {
        id: "gemini-3.5-flash",
        name: "Gemini 3.5 Flash",
        provider: "gemini"
      },
      {
        id: "gemini-3.1-flash-lite",
        name: "Gemini 3.1 Flash-Lite",
        provider: "gemini"
      }
    ];
  }

  /**
   * The video models this file describes, less any Veo model the key's live
   * listing leaves out. A Veo id offered from this file alone answered 404 to
   * keys that cannot reach it. Omni Flash runs through the Interactions API,
   * which the listing does not cover, so it stays. Without a listing the
   * known models are returned unchanged.
   */
  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    const entries = await this.listModelEntries();
    if (!entries) return [...GEMINI_VIDEO_MODELS];
    const listed = new Set(
      entries.map((entry) => entry.name?.split("/").pop()).filter(Boolean)
    );
    return GEMINI_VIDEO_MODELS.filter(
      (model) => !model.id.startsWith("veo-") || listed.has(model.id)
    );
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return LYRIA_MODELS.map((model) => ({
      ...model,
      supportedTasks: [...(model.supportedTasks ?? [])],
      ...(model.inpaintModes && { inpaintModes: [...model.inpaintModes] })
    }));
  }

  private knownEmbeddingModels(): EmbeddingModel[] {
    return [
      {
        id: "gemini-embedding-2",
        name: "Gemini Embedding 2",
        provider: "gemini",
        dimensions: 3072
      },
      {
        id: "gemini-embedding-001",
        name: "Gemini Embedding 001",
        provider: "gemini",
        dimensions: 3072
      }
    ];
  }

  // ---------------------------------------------------------------------------
  // Embeddings
  // ---------------------------------------------------------------------------

  override async generateEmbedding(args: {
    text: string | string[];
    model: string;
    dimensions?: number;
  }): Promise<number[][]> {
    const { text, model, dimensions } = args;
    if (!text || (Array.isArray(text) && text.length === 0)) {
      throw new Error("text must not be empty");
    }

    const texts = isString(text) ? [text] : text;

    // Gemini embedContent supports a single content; batch by calling per text
    const embeddings: number[][] = [];
    for (const t of texts) {
      const body: Record<string, unknown> = {
        content: { parts: [{ text: t }] }
      };
      if (dimensions) {
        body.outputDimensionality = dimensions;
      }

      const url = this.modelUrl(model, "embedContent");
      const response = await this._fetch(url, {
        method: "POST",
        headers: {
        "Content-Type": "application/json",
        ...(await this.authHeaders())
      },
        body: JSON.stringify(body)
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(
          `Gemini embedding error ${response.status}: ${errText}`
        );
      }

      const data = (await response.json()) as {
        embedding?: { values?: number[] };
      };
      if (!data.embedding?.values) {
        throw new Error("No embedding returned from Gemini API");
      }
      embeddings.push(
        dimensions && dimensions < 3072
          ? normalizeEmbedding(data.embedding.values)
          : data.embedding.values
      );
    }

    return embeddings;
  }

  // ---------------------------------------------------------------------------
  // Text-to-image
  // ---------------------------------------------------------------------------

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }

    const modelId = params.model.id;
    if (!modelId.startsWith("gemini-") && !modelId.startsWith("nano-banana-")) {
      // Google shut down Imagen in the Gemini API; `predict` now answers 404.
      throw new Error(
        `Model ${modelId} is not available. Use a gemini-*-image model for text-to-image.`
      );
    }
    const parts = await this.runImageRequest(
      modelId,
      [{ text: params.prompt }],
      geminiImageGenerationConfig(params),
      params.signal,
      "text-to-image"
    );
    return firstImage(parts);
  }

  // ---------------------------------------------------------------------------
  // Image-to-image
  // ---------------------------------------------------------------------------

  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }

    const modelId = params.model.id;
    if (!modelId.startsWith("gemini-") && !modelId.startsWith("nano-banana-")) {
      throw new Error(
        `Model ${modelId} does not support image-to-image. Only gemini-* models supported.`
      );
    }

    const imageParts = images
      .filter((b) => b && b.length > 0)
      .map((b) => inlineImagePart(b));
    if (imageParts.length === 0) {
      throw new Error("At least one input image is required");
    }

    const parts = await this.runImageRequest(
      modelId,
      [{ text: params.prompt }, ...imageParts],
      geminiImageGenerationConfig(params),
      params.signal,
      "image-to-image"
    );
    return firstImage(parts);
  }

  // ---------------------------------------------------------------------------
  // Nano Banana 3 image tasks (see gemini-image-tasks.ts)
  // ---------------------------------------------------------------------------

  /**
   * Edit inside a binary mask: white pixels change, black ones stay. The base
   * image and the mask are tagged with `imageMetadata.referenceType`.
   */
  override async inpaint(
    images: Uint8Array[],
    params: InpaintingParams
  ): Promise<Uint8Array> {
    requireNanoBanana3(params.model.id, "inpainting");
    if (!params.prompt) throw new Error("The input prompt cannot be empty.");
    const [base, ...references] = images.filter((b) => b && b.length > 0);
    if (!base) throw new Error("inpainting needs a base image");
    if (!params.mask?.length) throw new Error("inpainting needs a mask");
    const parts = await this.runImageRequest(
      params.model.id,
      [
        {
          ...inlineImagePart(base),
          imageMetadata: { referenceType: "BASE_IMAGE" }
        },
        {
          inlineData: {
            mimeType: "image/png",
            data: Buffer.from(params.mask).toString("base64")
          },
          imageMetadata: { referenceType: "MASK" }
        },
        ...references.map((b) => inlineImagePart(b)),
        { text: params.prompt }
      ],
      geminiImageGenerationConfig(params),
      params.signal,
      "inpainting"
    );
    return firstImage(parts);
  }

  /** `imageConfig.task: UPSCALE`. The request carries the image and no text. */
  override async upscaleImage(
    image: Uint8Array,
    params: UpscaleImageParams
  ): Promise<Uint8Array> {
    requireNanoBanana3(params.model.id, "upscale_image");
    if (!image.length) throw new Error("upscale_image needs an image");
    const parts = await this.runImageRequest(
      params.model.id,
      [inlineImagePart(image)],
      geminiImageGenerationConfig({
        task: "UPSCALE",
        resolution: params.resolution ?? "2K",
        imageOnly: true
      }),
      params.signal,
      "upscale"
    );
    return firstImage(parts);
  }

  /** `imageConfig.task: SVG_LAYERING`: an SVG document plus a PNG preview. */
  override async svgLayering(
    params: SvgLayeringParams
  ): Promise<SvgLayeringResult> {
    requireNanoBanana3(params.model.id, "svg_layering");
    if (!params.prompt) throw new Error("The input prompt cannot be empty.");
    const parts = await this.runImageRequest(
      params.model.id,
      [
        { text: params.prompt },
        ...(params.images ?? [])
          .filter((b) => b.length > 0)
          .map((b) => inlineImagePart(b))
      ],
      geminiImageGenerationConfig({ ...params, task: "SVG_LAYERING" }),
      params.signal,
      "SVG layering"
    );
    const svg = geminiSvgOutput(parts);
    if (!svg) throw new Error("Gemini SVG layering returned no SVG");
    const preview = geminiOutputMedia(parts).find(
      (m) => m.mimeType !== "image/svg+xml"
    );
    return {
      data: svg,
      mimeType: "image/svg+xml",
      preview: preview?.data ?? null,
      previewMimeType: preview?.mimeType ?? null,
      description: geminiOutputText(parts)
    };
  }

  /** An image from a video's content. Large videos go through the Files API. */
  override async videoToImage(
    video: Uint8Array,
    params: VideoToImageParams
  ): Promise<Uint8Array> {
    if (!params.model.id.startsWith("gemini-")) {
      throw new Error(
        `Model ${params.model.id} does not support video_to_image. Use a gemini-*-image model.`
      );
    }
    if (!params.prompt) throw new Error("The input prompt cannot be empty.");
    if (!video?.length) throw new Error("video_to_image needs a video");
    const mimeType = params.videoMimeType || sniffVideoMime(video);
    const videoPart: GeminiPart =
      video.length > GEMINI_INLINE_VIDEO_MAX_BYTES
        ? {
            fileData: {
              mimeType,
              fileUri: await this.uploadFileToGemini(video, mimeType)
            }
          }
        : {
            inlineData: { mimeType, data: Buffer.from(video).toString("base64") }
          };
    const parts = await this.runImageRequest(
      params.model.id,
      [
        videoPart,
        ...(params.images ?? [])
          .filter((b) => b.length > 0)
          .map((b) => inlineImagePart(b)),
        { text: params.prompt }
      ],
      geminiImageGenerationConfig(params),
      params.signal,
      "video-to-image"
    );
    return firstImage(parts);
  }

  /** Prompt-driven: every image the response returns is one layer, in order. */
  override async decomposeLayers(
    image: Uint8Array,
    params: LayerDecompositionParams
  ): Promise<Uint8Array[]> {
    requireNanoBanana3(params.model.id, "layer_decomposition");
    if (!image.length) throw new Error("layer_decomposition needs an image");
    const parts = await this.runImageRequest(
      params.model.id,
      [inlineImagePart(image), { text: layerDecompositionPrompt(params) }],
      geminiImageGenerationConfig({
        ...params,
        thinkingLevel: params.thinkingLevel ?? "high"
      }),
      params.signal,
      "layer decomposition"
    );
    const layers = geminiOutputMedia(parts).map((m) => m.data);
    if (layers.length === 0) {
      throw new Error("Gemini layer decomposition returned no layers");
    }
    return layers;
  }

  /**
   * Prompt-driven cutouts: one request per object, each returning the object
   * on a transparent background. `mask` is the cutout's alpha channel.
   */
  override async segmentImage(
    image: Uint8Array,
    params: SegmentImageParams
  ): Promise<ImageSegmentationMask[]> {
    requireNanoBanana3(params.model.id, "segment_image");
    if (!image.length) throw new Error("segment_image needs an image");
    params = await nanoBanana3SegmentParams(image, params);
    const marked = params.markedImage?.length ? params.markedImage : null;
    const objects: Array<string | null> = params.objects?.length
      ? params.objects
      : [marked ? null : params.prompt?.trim() || null];
    const sourceSize =
      params.placement === "centered" ? null : await imageSizeOf(image);
    const results: ImageSegmentationMask[] = [];
    for (const object of objects) {
      const parts = await this.runImageRequest(
        params.model.id,
        [
          inlineImagePart(image),
          ...(marked ? [inlineImagePart(marked)] : []),
          {
            text: segmentObjectPrompt({
              object,
              placement: params.placement,
              marked: marked !== null,
              prompt: params.objects?.length || marked ? params.prompt : null
            })
          }
        ],
        geminiImageGenerationConfig({
          background: "transparent",
          resolution: params.resolution,
          thinkingLevel: params.thinkingLevel
        }),
        params.signal,
        "segmentation"
      );
      const cutout = firstImage(parts);
      results.push({
        ...(await alphaMaskOf(cutout, sourceSize)),
        mimeType: "image/png",
        cutout,
        label: object
      });
    }
    return results;
  }

  /** Prompt-driven perception map, requested as a lossless PNG. */
  override async densePerception(
    image: Uint8Array,
    params: DensePerceptionParams
  ): Promise<DensePerceptionResult> {
    requireNanoBanana3(params.model.id, "dense_perception");
    if (!image.length) throw new Error("dense_perception needs an image");
    const parts = await this.runImageRequest(
      params.model.id,
      [inlineImagePart(image), { text: densePerceptionPrompt(params) }],
      geminiImageGenerationConfig({
        aspectRatio: params.aspectRatio,
        resolution: params.resolution,
        seed: params.seed,
        thinkingLevel: params.thinkingLevel ?? "high"
      }),
      params.signal,
      "dense perception"
    );
    const media = geminiOutputMedia(parts)[0];
    if (!media) throw new Error("Gemini dense perception returned no map");
    return {
      data: media.data,
      mimeType: media.mimeType,
      task: params.task,
      description: geminiOutputText(parts)
    };
  }

  /** POST one image `generateContent` request and return the candidate's parts. */
  private async runImageRequest(
    modelId: string,
    parts: GeminiPart[],
    generationConfig: Record<string, unknown>,
    signal: AbortSignal | undefined,
    label: string
  ): Promise<GeminiPart[]> {
    const body = { contents: [{ role: "user" as const, parts }], generationConfig };
    this.recordRequestPayload(body);
    const response = await this.postModel(modelId, "generateContent", body, signal);
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini ${label} failed ${response.status}: ${errText}`);
    }
    const data = parseGeminiResponse(await response.json());
    const candidateParts = data.candidates?.[0]?.content?.parts;
    if (!candidateParts) throw new Error("No candidates in response");
    return candidateParts;
  }

  // ---------------------------------------------------------------------------
  // Text-to-speech
  // ---------------------------------------------------------------------------

  override async *textToSpeech(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    language?: string;
    instructions?: string;
    /** Ignored — Gemini returns raw PCM; backend wraps/encodes to honor. */
    audioFormat?: string;
  }): AsyncGenerator<StreamingAudioChunk> {
    const { model, voice = "Puck" } = args;
    const text = [
      args.language ? `Speak in ${args.language}.` : undefined,
      args.instructions,
      args.text
    ]
      .filter((value): value is string => value !== undefined)
      .join(" ");

    const body = {
      contents: [{ role: "user" as const, parts: [{ text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voice }
          }
        }
      }
    };

    const url = this.modelUrl(model, "generateContent");
    const response = await this._fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(await this.authHeaders())
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini TTS failed ${response.status}: ${errText}`);
    }

    const data = parseGeminiResponse(await response.json());
    const parts = data.candidates?.[0]?.content?.parts;
    if (!parts) throw new Error("No audio in response");

    for (const part of parts) {
      if (part.inlineData?.data) {
        const raw = Buffer.from(part.inlineData.data, "base64");
        // Gemini TTS returns raw PCM int16 at 24kHz
        const samples = new Int16Array(
          raw.buffer,
          raw.byteOffset,
          raw.byteLength / 2
        );
        yield { samples };
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Automatic speech recognition
  // ---------------------------------------------------------------------------

  override async automaticSpeechRecognition(args: {
    audio: Uint8Array;
    model: string;
    language?: string;
    prompt?: string;
    temperature?: number;
  }): Promise<import("./types.js").ASRResult> {
    const { audio, model, language, temperature = 0 } = args;

    if (!audio || audio.length === 0) {
      throw new Error("audio must not be empty");
    }
    if (audio.length > 20 * 1024 * 1024) {
      throw new Error(
        "Gemini inline audio is limited to 20 MB; upload the audio with the File API first"
      );
    }

    // Detect MIME type from the audio header.
    let mimeType = geminiAudioMime(sniffAudioMime(audio));
    if (
      audio[0] === 0x52 &&
      audio[1] === 0x49 &&
      audio[2] === 0x46 &&
      audio[3] === 0x46
    ) {
      mimeType = "audio/wav";
    } else if (audio[0] === 0x49 && audio[1] === 0x44 && audio[2] === 0x33) {
      mimeType = "audio/mp3";
    } else if (audio[0] === 0xff && (audio[1] === 0xfb || audio[1] === 0xf3)) {
      mimeType = "audio/mp3";
    } else if (
      audio[0] === 0x66 &&
      audio[1] === 0x4c &&
      audio[2] === 0x61 &&
      audio[3] === 0x43
    ) {
      mimeType = "audio/flac";
    } else if (
      audio[0] === 0x4f &&
      audio[1] === 0x67 &&
      audio[2] === 0x67 &&
      audio[3] === 0x53
    ) {
      mimeType = "audio/ogg";
    }

    let promptText = args.prompt ?? "Transcribe this audio to text.";
    if (language) {
      promptText = `${promptText} The audio is in ${language}.`;
    }

    const audioBase64 = Buffer.from(audio).toString("base64");

    const body = {
      contents: [
        {
          role: "user" as const,
          parts: [
            { inlineData: { mimeType, data: audioBase64 } },
            { text: promptText }
          ]
        }
      ],
      generationConfig: {
        temperature
      }
    };

    const url = this.modelUrl(model, "generateContent");
    const response = await this._fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(await this.authHeaders())
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini ASR failed ${response.status}: ${errText}`);
    }

    const data = parseGeminiResponse(await response.json());
    const parts = data.candidates?.[0]?.content?.parts;
    if (!parts) return { text: "" };

    const text = parts
      .filter((p) => p.text !== undefined)
      .map((p) => p.text!)
      .join("");
    return { text };
  }

  private buildVideoParameters(
    params: TextToVideoParams | ImageToVideoParams
  ) {
    const parameters: Record<string, unknown> = {};
    if (params.negativePrompt) {
      parameters.negativePrompt = params.negativePrompt;
    }
    if (params.aspectRatio) {
      parameters.aspectRatio = params.aspectRatio;
    }
    if (params.resolution) {
      parameters.resolution = params.resolution;
    }
    if (params.durationSeconds != null) {
      parameters.durationSeconds = params.durationSeconds;
    }
    if (params.seed != null) {
      parameters.seed = params.seed;
    }
    return parameters;
  }

  private getVideoUri(operation: GeminiVideoOperation): string | undefined {
    return (
      operation.response?.generateVideoResponse?.generatedSamples?.[0]?.video
        ?.uri ?? operation.response?.generatedVideos?.[0]?.video?.uri
    );
  }

  /**
   * The refusal to raise when an operation came back with no video, or null
   * when nothing says the filter is why. A filtered take leaves the operation
   * successful and the samples empty, so without this the caller sees only
   * "No video URI in response" — indistinguishable from a broken response, and
   * fatal to a run that has already paid for its other shots.
   */
  private videoContentFilterRefusal(
    operation: GeminiVideoOperation,
    modelId: string
  ): ContentFilterRefusal | null {
    const rai = operation.response?.generateVideoResponse ?? operation.response;
    const reasons = rai?.raiMediaFilteredReasons ?? [];
    const filtered = rai?.raiMediaFilteredCount ?? 0;
    if (filtered <= 0 && reasons.length === 0) return null;
    const detail = reasons.length
      ? reasons.join("; ")
      : "no reason given by the provider";
    return new ContentFilterRefusal(
      `Veo filtered every generated video for this prompt: ${detail}`,
      { provider: this.provider, model: modelId, reasons }
    );
  }

  private async waitForVideoOperation(
    modelId: string,
    operation: GeminiVideoOperation,
    timeoutSeconds?: number | null,
    signal?: AbortSignal
  ): Promise<GeminiVideoOperation> {
    const maxWait =
      timeoutSeconds && timeoutSeconds > 0 ? timeoutSeconds * 1000 : 600_000;
    const pollInterval = 10_000;
    let elapsed = 0;
    let current = operation;

    while (!current.done && elapsed < maxWait) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          clearTimeout(timer);
          reject(abortError(signal));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, pollInterval);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      elapsed += pollInterval;

      if (!current.name) {
        throw new Error("No operation name for polling");
      }
      const pollResp = await this.getVideoOperation(
        modelId,
        current.name,
        signal
      );
      if (!pollResp.ok) {
        const errText = await pollResp.text();
        throw new Error(`Poll failed ${pollResp.status}: ${errText}`);
      }
      current = (await pollResp.json()) as GeminiVideoOperation;
    }

    if (!current.done) {
      throw new Error("Video generation timed out");
    }
    if (current.error?.message) {
      // Vertex answers a filtered prompt through the operation's error slot
      // ("videos were filtered out because they violated ... usage
      // guidelines"), so the refusal has to be recognized here too.
      if (isContentFilterRefusal(current.error.message)) {
        throw new ContentFilterRefusal(current.error.message, {
          provider: this.provider
        });
      }
      throw new Error(
        `Gemini video generation failed: ${current.error.message}`
      );
    }
    return current;
  }

  private async downloadGeminiMedia(
    uri: string,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    const hostname = new URL(uri).hostname;
    const headers = this.isApiHost(hostname)
      ? await this.authHeaders()
      : undefined;
    const { response, bytes } = await downloadWithRetry(
      uri,
      { headers, signal },
      (input, init) => safeFetch(String(input), init, 5, this._fetch)
    );
    if (!response.ok) {
      throw new Error(`Gemini media download failed: ${response.status}`);
    }
    return bytes;
  }

  /**
   * Submit a Veo `predictLongRunning` request, wait for the operation, and
   * download the first generated video.
   */
  private async runVeoOperation(
    modelId: string,
    body: Record<string, unknown>,
    label: string,
    options: { timeoutSeconds?: number | null; signal?: AbortSignal }
  ): Promise<Uint8Array> {
    const signal = combineSignals(options.signal, options.timeoutSeconds);
    this.recordRequestPayload(body);
    const response = await this._fetch(
      this.modelUrl(modelId, "predictLongRunning"),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(await this.authHeaders())
        },
        body: JSON.stringify(body),
        signal
      }
    );

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini ${label} failed ${response.status}: ${errText}`);
    }

    const operation = await this.waitForVideoOperation(
      modelId,
      (await response.json()) as GeminiVideoOperation,
      options.timeoutSeconds,
      signal
    );
    const inlineVideo = operation.response?.videos?.[0]?.bytesBase64Encoded;
    if (inlineVideo) return new Uint8Array(Buffer.from(inlineVideo, "base64"));
    const videoUri = this.getVideoUri(operation);
    if (!videoUri) {
      const refusal = this.videoContentFilterRefusal(operation, modelId);
      if (refusal) throw refusal;
      throw new Error("No video URI in response");
    }
    return this.downloadGeminiMedia(videoUri, signal);
  }

  /** Send one request to the Interactions API and return the finished interaction. */
  private async createInteraction(
    body: Record<string, unknown>,
    label: string,
    modelId: string,
    signal?: AbortSignal
  ): Promise<GeminiInteraction> {
    this.recordRequestPayload(body);
    const response = await this._fetch(this.apiUrl("interactions"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(await this.authHeaders())
      },
      body: JSON.stringify(body),
      signal
    });
    if (!response.ok) {
      const errText = await response.text();
      if (isContentFilterRefusal(errText)) {
        throw new ContentFilterRefusal(errText, {
          provider: this.provider,
          model: modelId
        });
      }
      throw new Error(`Gemini ${label} failed ${response.status}: ${errText}`);
    }
    const interaction = (await response.json()) as GeminiInteraction;
    if (interaction.status && interaction.status !== "completed") {
      throw new Error(
        `Gemini ${label} ended with status ${interaction.status}`
      );
    }
    return interaction;
  }

  /** The first `type` output of an interaction, inline or behind a file uri. */
  private async interactionMedia(
    interaction: GeminiInteraction,
    type: "audio" | "video",
    signal?: AbortSignal
  ): Promise<{ data: Uint8Array; mimeType?: string }> {
    for (const step of interaction.steps ?? []) {
      for (const content of step.content ?? []) {
        if (content.type !== type) continue;
        if (content.data) {
          return {
            data: new Uint8Array(Buffer.from(content.data, "base64")),
            mimeType: content.mime_type
          };
        }
        if (content.uri) {
          return {
            data: await this.downloadGeminiMedia(content.uri, signal),
            mimeType: content.mime_type
          };
        }
      }
    }
    throw new Error(`Gemini returned no ${type} output`);
  }

  /** An Interactions API video block: inline, or uploaded when too large. */
  private async omniVideoInput(
    video: Uint8Array
  ): Promise<GeminiInteractionContent> {
    const mimeType = sniffVideoMime(video);
    if (video.length > GEMINI_INLINE_VIDEO_MAX_BYTES) {
      const uri = await this.uploadFileToGemini(video, mimeType);
      return { type: "video", uri, mime_type: mimeType };
    }
    return {
      type: "video",
      data: Buffer.from(video).toString("base64"),
      mime_type: mimeType
    };
  }

  /** Generate or edit a video with Gemini Omni through the Interactions API. */
  private async runOmniVideo(
    modelId: string,
    input: GeminiInteractionContent[],
    options: {
      aspectRatio?: string | null;
      resolution?: string | null;
      timeoutSeconds?: number | null;
      signal?: AbortSignal;
    }
  ): Promise<Uint8Array> {
    const responseFormat: Record<string, unknown> = { type: "video" };
    if (options.aspectRatio) responseFormat.aspect_ratio = options.aspectRatio;
    if (options.resolution) responseFormat.resolution = options.resolution;
    const signal = combineSignals(options.signal, options.timeoutSeconds);
    const interaction = await this.createInteraction(
      { model: modelId, input, response_format: responseFormat },
      "video generation",
      modelId,
      signal
    );
    return (await this.interactionMedia(interaction, "video", signal)).data;
  }

  // ---------------------------------------------------------------------------
  // Text-to-video (Veo: long-running operation; Omni: Interactions API)
  // ---------------------------------------------------------------------------

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }

    const modelId = params.model.id;
    if (isOmniVideoModel(modelId)) {
      return this.runOmniVideo(
        modelId,
        [{ type: "text", text: params.prompt }],
        params
      );
    }
    if (!modelId.startsWith("veo-")) {
      throw new Error(
        `Model ${modelId} is not a Gemini video model. Use a Veo or Gemini Omni model for text-to-video.`
      );
    }

    const body: Record<string, unknown> = {
      instances: [{ prompt: params.prompt }]
    };
    const parameters = this.buildVideoParameters(params);
    if (Object.keys(parameters).length > 0) {
      body.parameters = parameters;
    }
    return this.runVeoOperation(modelId, body, "video generation", params);
  }

  // ---------------------------------------------------------------------------
  // Image-to-video
  // ---------------------------------------------------------------------------

  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    if (!image || image.length === 0) {
      throw new Error("Input image cannot be empty.");
    }

    const modelId = params.model.id;
    const prompt = params.prompt || "Animate this image";
    if (isOmniVideoModel(modelId)) {
      if (params.endImage?.length) {
        throw new Error(`Gemini model ${modelId} does not accept a last frame`);
      }
      return this.runOmniVideo(
        modelId,
        [
          {
            type: "image",
            data: Buffer.from(image).toString("base64"),
            mime_type: detectImageMime(image)
          },
          { type: "text", text: prompt }
        ],
        params
      );
    }
    if (!modelId.startsWith("veo-")) {
      throw new Error(
        `Model ${modelId} is not a Gemini video model. Use a Veo or Gemini Omni model for image-to-video.`
      );
    }

    const instance: Record<string, unknown> = {
      prompt,
      image: veoImage(image)
    };
    const parameters = this.buildVideoParameters(params);
    if (params.endImage?.length) {
      // Veo interpolates between the two frames only in an 8-second clip.
      instance.lastFrame = veoImage(params.endImage);
      parameters.durationSeconds ??= VEO_CONSTRAINED_DURATION_SECONDS;
    }
    const body: Record<string, unknown> = { instances: [instance] };
    if (Object.keys(parameters).length > 0) {
      body.parameters = parameters;
    }
    return this.runVeoOperation(modelId, body, "image-to-video", params);
  }

  // ---------------------------------------------------------------------------
  // Reference-to-video
  // ---------------------------------------------------------------------------

  override async referenceToVideo(
    inputs: ReferenceToVideoInputs,
    params: ReferenceToVideoParams
  ): Promise<Uint8Array> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }
    const modelId = params.model.id;
    requireVideoTask(modelId, "reference_to_video");
    const images = inputs.images.filter((bytes) => bytes.length > 0);
    const videos = inputs.videos.filter((bytes) => bytes.length > 0);
    if ((inputs.audios ?? []).some((bytes) => bytes.length > 0)) {
      throw new Error(`Gemini model ${modelId} does not accept reference audio`);
    }
    if (images.length === 0 && videos.length === 0) {
      throw new Error("At least one reference image or video is required");
    }

    if (isOmniVideoModel(modelId)) {
      if (videos.length > OMNI_MAX_REFERENCE_VIDEOS) {
        throw new Error(
          `Gemini model ${modelId} accepts at most ${OMNI_MAX_REFERENCE_VIDEOS} reference videos`
        );
      }
      const input: GeminiInteractionContent[] = images.map((bytes) => ({
        type: "image",
        data: Buffer.from(bytes).toString("base64"),
        mime_type: detectImageMime(bytes)
      }));
      for (const video of videos) {
        input.push(await this.omniVideoInput(video));
      }
      input.push({ type: "text", text: params.prompt });
      return this.runOmniVideo(modelId, input, params);
    }

    if (videos.length > 0) {
      throw new Error(`Gemini model ${modelId} accepts reference images only`);
    }
    if (images.length > VEO_MAX_REFERENCE_IMAGES) {
      throw new Error(
        `Gemini model ${modelId} accepts at most ${VEO_MAX_REFERENCE_IMAGES} reference images`
      );
    }
    const parameters = this.buildVideoParameters(params);
    parameters.durationSeconds ??= VEO_CONSTRAINED_DURATION_SECONDS;
    const body = {
      instances: [
        {
          prompt: params.prompt,
          referenceImages: images.map((bytes) => ({
            image: veoImage(bytes),
            referenceType: "asset"
          }))
        }
      ],
      parameters
    };
    return this.runVeoOperation(modelId, body, "reference-to-video", params);
  }

  // ---------------------------------------------------------------------------
  // Video extension (Veo) and editing (Omni)
  // ---------------------------------------------------------------------------

  override async extendVideo(
    video: Uint8Array,
    params: ExtendVideoParams
  ): Promise<Uint8Array> {
    if (video.length === 0) {
      throw new Error("The input video is empty.");
    }
    const modelId = params.model.id;
    requireVideoTask(modelId, "extend_video");
    if (params.mode !== "end") {
      throw new Error(`Gemini model ${modelId} extends videos at the end only`);
    }
    if (params.durationSeconds !== VEO_EXTENSION_SECONDS) {
      throw new Error(
        `Gemini model ${modelId} extends a video by exactly ${VEO_EXTENSION_SECONDS} seconds`
      );
    }
    const body = {
      instances: [
        {
          prompt: params.prompt,
          video: {
            inlineData: {
              mimeType: sniffVideoMime(video),
              data: Buffer.from(video).toString("base64")
            }
          }
        }
      ],
      // Veo extends 720p input only and returns the input plus the new seconds.
      parameters: { numberOfVideos: 1, resolution: "720p" }
    };
    return this.runVeoOperation(modelId, body, "video extension", {
      signal: params.signal
    });
  }

  override async videoToVideo(
    video: Uint8Array,
    params: VideoToVideoParams
  ): Promise<Uint8Array> {
    if (video.length === 0) {
      throw new Error("The input video is empty.");
    }
    if (!params.prompt) {
      throw new Error("The edit instruction cannot be empty.");
    }
    const modelId = params.model.id;
    requireVideoTask(modelId, "video_to_video");
    const input: GeminiInteractionContent[] = [await this.omniVideoInput(video)];
    for (const bytes of params.referenceImages ?? []) {
      if (bytes.length === 0) continue;
      input.push({
        type: "image",
        data: Buffer.from(bytes).toString("base64"),
        mime_type: detectImageMime(bytes)
      });
    }
    input.push({ type: "text", text: params.prompt });
    return this.runOmniVideo(modelId, input, params);
  }

  // ---------------------------------------------------------------------------
  // Text-to-music (Lyria, Interactions API)
  // ---------------------------------------------------------------------------

  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    if (!params.prompt) {
      throw new Error("The input prompt cannot be empty.");
    }
    const modelId = params.model.id;
    if (!modelId.startsWith("lyria-")) {
      throw new Error(
        `Model ${modelId} is not a Lyria model. Use a Lyria model for text-to-music.`
      );
    }

    // Lyria takes length, lyrics and tempo from the prompt; it has no fields for them.
    const input = [
      params.prompt,
      params.durationSeconds
        ? `Length: about ${Math.round(params.durationSeconds)} seconds.`
        : undefined,
      ...musicConditioningLines(params),
      params.lyrics ? `Lyrics:\n${params.lyrics}` : undefined
    ]
      .filter((part): part is string => part !== undefined)
      .join("\n\n");
    return this.runLyria(modelId, input, params, "music generation");
  }

  /** Re-render an instrumental song in a new style with Lyria 4. */
  override async musicCover(
    source: Uint8Array,
    params: MusicCoverParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    requireMusicTask(modelId, "music_cover");
    if (params.styleReference?.length) {
      throw new Error(
        "Lyria 4 takes one audio file per call. Describe the target style in the prompt instead of a style reference."
      );
    }
    const style = params.prompt?.trim();
    const instruction = [
      `Make a cover of this track${style ? ` in this style: ${style}` : " in a new style"}.`,
      "Keep its melody and song structure.",
      params.instrumental ? "Instrumental only, no vocals." : undefined
    ];
    return this.editLyriaSong(source, params, instruction, "music cover");
  }

  /** Continue an instrumental song, add an intro, or branch off inside it. */
  override async musicExtend(
    source: Uint8Array,
    params: MusicExtendParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    requireMusicTask(modelId, "music_extend");
    const after = params.extendAfterSeconds ?? 0;
    const before = params.extendBeforeSeconds ?? 0;
    const continueAt = params.continueAtSeconds;
    if (after <= 0 && before <= 0 && continueAt == null) {
      throw new Error(
        "Set extendAfterSeconds, extendBeforeSeconds or continueAtSeconds to extend a song."
      );
    }
    const instruction: Array<string | undefined> = [];
    if (continueAt != null) {
      instruction.push(
        `Keep everything before ${songTime(continueAt)} identical and replace the rest with a new continuation${after > 0 ? ` of about ${Math.round(after)} seconds` : ""}.`
      );
    } else if (after > 0) {
      instruction.push(
        `Extend this track by about ${Math.round(after)} seconds after its end, continuing it naturally.`
      );
    }
    if (before > 0) {
      instruction.push(
        `Add an intro of about ${Math.round(before)} seconds before its start that leads into it.`
      );
    }
    instruction.push(
      params.prompt?.trim() ? `New section: ${params.prompt.trim()}` : undefined,
      continueAt == null ? "Keep the existing audio unchanged." : undefined
    );
    return this.editLyriaSong(source, params, instruction, "music extension");
  }

  /** Regenerate a window, add one part, or isolate one stem with Lyria 4. */
  override async musicInpaint(
    source: Uint8Array,
    params: MusicInpaintParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    requireMusicTask(modelId, "music_inpaint");
    const mode = params.mode ?? "replace";
    const track = params.track?.trim();
    if (mode !== "replace" && !track) {
      throw new Error(`Inpaint mode ${mode} needs a track, e.g. drums or bass.`);
    }
    const { startSeconds: start, endSeconds: end } = params;
    const window =
      start != null && end != null
        ? `between ${songTime(start)} and ${songTime(end)}`
        : start != null
          ? `from ${songTime(start)} to the end`
          : end != null
            ? `from the start to ${songTime(end)}`
            : undefined;
    const prompt = params.prompt?.trim();
    const instruction: Array<string | undefined> = [];
    if (mode === "replace") {
      instruction.push(
        `${window ? capitalize(window) : "Across the whole track"}, regenerate the music${prompt ? `: ${prompt}` : "."}`,
        window
          ? "Keep everything outside that section identical."
          : "Keep its tempo and key."
      );
    } else if (mode === "layer") {
      instruction.push(
        `Add a ${track} part ${window ?? "across the whole track"}${prompt ? `: ${prompt}` : "."}`,
        "Keep every other part unchanged."
      );
    } else {
      instruction.push(
        `Isolate the ${track} stem ${window ?? "across the whole track"} and remove every other part.`
      );
    }
    return this.editLyriaSong(source, params, instruction, "music inpainting");
  }

  /** Send one source song and an editing instruction to Lyria 4. */
  private async editLyriaSong(
    source: Uint8Array,
    params: MusicSourceParams,
    instruction: Array<string | undefined>,
    label: string
  ): Promise<EncodedAudioResult> {
    const text = [
      ...instruction,
      ...musicConditioningLines(params),
      params.lyrics ? `Lyrics:\n${params.lyrics}` : undefined
    ]
      .filter((part): part is string => Boolean(part))
      .join("\n\n");
    const input: GeminiInteractionContent[] = [
      await this.lyriaSourceInput(source, params.sourceMimeType),
      { type: "text", text }
    ];
    return this.runLyria(params.model.id, input, params, label);
  }

  /** A source song as an Interactions API audio block: WAV or MP3 only. */
  private async lyriaSourceInput(
    source: Uint8Array,
    declaredMime?: string | null
  ): Promise<GeminiInteractionContent> {
    if (source.length === 0) {
      throw new Error("The source audio is empty.");
    }
    const mimeType = sniffAudioMimeOrNull(source) ?? declaredMime ?? null;
    if (!mimeType || !LYRIA_SOURCE_MIME_TYPES.has(mimeType)) {
      throw new Error(
        `Lyria 4 edits WAV or MP3 audio, and this file is ${mimeType ?? "an unknown format"}. Convert it first.`
      );
    }
    if (source.length > GEMINI_INLINE_VIDEO_MAX_BYTES) {
      const uri = await this.uploadFileToGemini(source, mimeType);
      return { type: "audio", uri, mime_type: mimeType };
    }
    return {
      type: "audio",
      data: Buffer.from(source).toString("base64"),
      mime_type: mimeType
    };
  }

  /** Run one Lyria interaction and return its audio. */
  private async runLyria(
    modelId: string,
    input: string | GeminiInteractionContent[],
    params: {
      audioFormat?: string | null;
      signal?: AbortSignal;
      timeoutSeconds?: number | null;
    },
    label: string
  ): Promise<EncodedAudioResult> {
    const body: Record<string, unknown> = { model: modelId, input };
    // Lyria answers MP3 by default. Lyria 4 and 3.5 return WAV on request.
    if (params.audioFormat === "wav") {
      if (modelId === "lyria-4") {
        body.response_format = { type: "audio", mime_type: "audio/wav" };
      } else if (modelId === "lyria-3.5") {
        body.response_format = { type: "audio" };
      }
    }

    const signal = combineSignals(params.signal, params.timeoutSeconds);
    const interaction = await this.createInteraction(body, label, modelId, signal);
    const audio = await this.interactionMedia(interaction, "audio", signal);
    return {
      data: audio.data,
      mimeType: audio.mimeType ?? sniffAudioMime(audio.data)
    };
  }

  // ---------------------------------------------------------------------------
  // Error detection
  // ---------------------------------------------------------------------------

  override isContextExceededError(error: unknown): boolean {
    return geminiContextExceeded(error) !== null;
  }

  isContextLengthError(error: unknown): boolean {
    const msg = String(error).toLowerCase();
    return (
      msg.includes("context length") ||
      msg.includes("maximum context") ||
      msg.includes("too long") ||
      msg.includes("token limit")
    );
  }
}
