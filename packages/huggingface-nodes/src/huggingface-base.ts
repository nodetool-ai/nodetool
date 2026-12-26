/**
 * Shared helpers for the Hugging Face Inference Providers nodes.
 *
 * Every task node reaches the router through the runtime HuggingFaceProvider
 * with `context.callProviderEndpoint`, so the provider holds the token and
 * each call writes a generation record. The route is the task id:
 *   - `chat-completion` uses the OpenAI-compatible `/v1/chat/completions`.
 *   - Every other ("pipeline") task posts a `{ inputs, parameters }` body to
 *     `/hf-inference/models/{model}`.
 *
 * Binary-input tasks (image/audio in) send the media as a base64 string in
 * `inputs`. Binary-output tasks (image/video out) come back as bytes that we
 * wrap into the matching media ref. A caller-supplied media uri is read
 * through `fetchExternalMedia`, the shared egress policy
 * (`docs/url-egress-inventory.md`).
 */

import { isRecord, isString } from "@nodetool-ai/node-sdk";
import {
  fetchExternalMedia,
  type EndpointCallResult,
  type ProcessingContext
} from "@nodetool-ai/runtime";

/** The PROVIDER_IDS value of the runtime Hugging Face provider. */
export const HF_PROVIDER_ID = "huggingface";

/** A JSON value — exactly what `JSON.parse` can produce. */
export type HfJsonValue =
  | string
  | number
  | boolean
  | null
  | HfJsonValue[]
  | HfJsonObject;

/** A JSON object: string keys, JSON values. */
export interface HfJsonObject {
  [key: string]: HfJsonValue;
}

function isJsonObject(value: HfJsonValue | undefined): value is HfJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object at `value`, or an empty object when the payload is not one. */
export function jsonObject(value: HfJsonValue | undefined): HfJsonObject {
  return isJsonObject(value) ? value : {};
}

/** The array at `value`, or an empty array when the payload is not one. */
export function jsonArray(value: HfJsonValue | undefined): HfJsonValue[] {
  return Array.isArray(value) ? value : [];
}

/** `value` rendered as a string; a missing or null value becomes `""`. */
export function jsonString(value: HfJsonValue | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

/** `value` read as a number; a missing or null value becomes `0`. */
export function jsonNumber(value: HfJsonValue | undefined): number {
  return value === null || value === undefined ? 0 : Number(value);
}

/**
 * The first element of an array payload, or the payload itself.
 *
 * Pipeline tasks return either the result or a one-element list holding it.
 */
export function jsonFirst(value: HfJsonValue | undefined): HfJsonValue {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/** A media reference (image/audio/video) as it arrives on a node property. */
export interface MediaRef {
  type?: string;
  uri?: string;
  data?: string | Uint8Array | null;
  asset_id?: string | null;
  metadata?: HfJsonObject | null;
}

/** Maximum bytes read from an external media URL response (100 MB). */
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;

/** True when a media ref actually carries bytes, a URI, or an asset id. */
export function isRefSet(ref: MediaRef | undefined | null): ref is MediaRef {
  if (!ref) return false;
  const hasData =
    ref.data instanceof Uint8Array
      ? ref.data.length > 0
      : isString(ref.data) && ref.data.length > 0;
  const hasUri = isString(ref.uri) && ref.uri.trim().length > 0;
  const hasAssetId = isString(ref.asset_id) && ref.asset_id.trim().length > 0;
  return hasData || hasUri || hasAssetId;
}

/**
 * Minimal structural view of the ProcessingContext that a node's `process()`
 * receives. `refToBytes` needs only `resolveAssetBytes`, which resolves
 * NodeTool's own reference schemes (`asset://<id>`, `package://<pkg>/<path>`).
 */
export type AssetResolveContext =
  | {
      resolveAssetBytes?: (
        uri: string,
        options?: { requireOwnedAsset?: boolean }
      ) => Promise<{ bytes: Uint8Array | null }>;
    }
  | undefined;

function isAllowedAssetRefUri(uri: string): boolean {
  if (uri.startsWith("asset://")) {
    return uri.length > "asset://".length;
  }
  if (uri.startsWith("package://")) {
    const rest = uri.slice("package://".length);
    const slash = rest.indexOf("/");
    return slash > 0 && rest.slice(slash + 1).replace(/^\/+/, "").length > 0;
  }
  return false;
}

function decodeBase64Payload(input: string): Uint8Array {
  if (/^data:/i.test(input)) {
    const comma = input.indexOf(",");
    if (comma < 0) {
      throw new Error("Invalid data URI: missing comma separator");
    }
    return new Uint8Array(Buffer.from(input.slice(comma + 1), "base64"));
  }
  return new Uint8Array(Buffer.from(input, "base64"));
}

async function readBoundedResponseBytes(
  res: Response,
  uri: string
): Promise<Uint8Array> {
  const declared = Number(res.headers?.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) {
    await res.body?.cancel().catch(() => {
      // Best-effort cancellation on oversized response.
    });
    throw new Error(
      `Media from ${uri} exceeds ${MAX_MEDIA_BYTES}-byte limit`
    );
  }
  if (!res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > MAX_MEDIA_BYTES) {
      throw new Error(
        `Media from ${uri} exceeds ${MAX_MEDIA_BYTES}-byte limit`
      );
    }
    return bytes;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > MAX_MEDIA_BYTES) {
        await reader.cancel().catch(() => {
          // Best-effort cancellation on oversized response.
        });
        throw new Error(
          `Media from ${uri} exceeds ${MAX_MEDIA_BYTES}-byte limit`
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Read the raw bytes behind an image/audio/video ref (data URI, base64, asset, or URL). */
export async function refToBytes(
  ref: MediaRef,
  context?: AssetResolveContext
): Promise<Uint8Array> {
  const data = ref.data;
  // A zero-length buffer is "no inline data": fall through to `uri` / `asset_id`.
  if (data instanceof Uint8Array) {
    if (data.length > 0) {
      return data;
    }
  } else if (data != null && data.length > 0) {
    return decodeBase64Payload(data);
  }
  const uri = isString(ref.uri) ? ref.uri.trim() : "";
  if (uri.length > 0) {
    if (/^data:/i.test(uri)) {
      return decodeBase64Payload(uri);
    }
    if (isAllowedAssetRefUri(uri)) {
      if (!context?.resolveAssetBytes) {
        throw new Error(`Failed to resolve media from ${uri}`);
      }
      const { bytes } = await context.resolveAssetBytes(uri, {
        requireOwnedAsset: true
      });
      if (bytes) {
        return bytes;
      }
      throw new Error(`Failed to resolve media from ${uri}`);
    }
    if (/^https?:\/\//i.test(uri)) {
      // Caller-supplied media uri — the media-ref egress policy decides.
      const res = await fetchExternalMedia(uri);
      if (!res.ok) {
        await res.body?.cancel().catch(() => {
          // Best-effort cancellation on HTTP error response.
        });
        throw new Error(`Failed to fetch media from ${uri}: ${res.status}`);
      }
      return readBoundedResponseBytes(res, uri);
    }
    throw new Error(`Unsupported media URI: ${uri}`);
  }
  const assetId = isString(ref.asset_id) ? ref.asset_id.trim() : "";
  if (assetId.length > 0) {
    if (assetId.includes("://")) {
      throw new Error(`Unsupported media asset_id: ${assetId}`);
    }
    const assetUri = `asset://${assetId}`;
    if (!context?.resolveAssetBytes) {
      throw new Error(`Failed to resolve media from ${assetUri}`);
    }
    const { bytes } = await context.resolveAssetBytes(assetUri, {
      requireOwnedAsset: true
    });
    if (bytes) {
      return bytes;
    }
    throw new Error(`Failed to resolve media from ${assetUri}`);
  }
  throw new Error("Media input is empty — provide an image/audio/video.");
}

/** Read a media ref as a base64 string (no `data:` prefix), as the API expects. */
export async function refToBase64(
  ref: MediaRef,
  context?: AssetResolveContext
): Promise<string> {
  const bytes = await refToBytes(ref, context);
  return Buffer.from(bytes).toString("base64");
}

/** An image ref as a node emits it: raw base64 bytes plus their mime type. */
export interface ImageRefOutput {
  type: "image";
  data: string;
  content_type: string;
}

/** A video ref as a node emits it: raw base64 bytes, mime type and container. */
export interface VideoRefOutput {
  type: "video";
  data: string;
  content_type: string;
  format: string;
}

const MIME_ESSENCE_RE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;

/**
 * Extract the lowercased `type/subtype` essence from a Content-Type header
 * (dropping `; parameters`), falling back when empty, malformed, or not
 * matching `requiredPrefix`.
 */
export function normalizeMediaMimeType(
  raw: string | undefined,
  fallback: string,
  requiredPrefix?: string
): string {
  const essence = (raw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    !MIME_ESSENCE_RE.test(essence) ||
    essence.includes("..") ||
    (requiredPrefix !== undefined && !essence.startsWith(requiredPrefix))
  ) {
    return fallback;
  }
  return essence;
}

/**
 * Wrap generated image bytes into an ImageRef-shaped output.
 *
 * `data` is RAW base64 (no `data:` prefix); the MIME type goes in
 * `content_type`. Asset-saving (`decodeAssetBytes`) and provider forwarding
 * (`asUint8Array`) decode `data` directly with `Buffer.from(data, "base64")`,
 * so a `data:` prefix would corrupt the bytes.
 */
export function imageRefFromBytes(
  bytes: Uint8Array,
  mimeType = "image/png"
): ImageRefOutput {
  return {
    type: "image",
    data: Buffer.from(bytes).toString("base64"),
    content_type: normalizeMediaMimeType(mimeType, "image/png", "image/")
  };
}

/** Wrap generated video bytes into a VideoRef-shaped output (raw base64 `data`). */
export function videoRefFromBytes(
  bytes: Uint8Array,
  mimeType = "video/mp4"
): VideoRefOutput {
  const contentType = normalizeMediaMimeType(mimeType, "video/mp4", "video/");
  return {
    type: "video",
    data: Buffer.from(bytes).toString("base64"),
    content_type: contentType,
    format: contentType.slice("video/".length) || "mp4"
  };
}

/** Wrap a base64 PNG mask (as returned by segmentation) into an ImageRef. */
export function imageRefFromBase64(
  base64: string,
  mimeType = "image/png"
): ImageRefOutput {
  const clean = /^data:/i.test(base64)
    ? base64.slice(base64.indexOf(",") + 1)
    : base64;
  return {
    type: "image",
    data: clean,
    content_type: normalizeMediaMimeType(mimeType, "image/png", "image/")
  };
}

/** Provider parameters for a pipeline task. Entries with no value are dropped. */
export interface HfParameters {
  [key: string]: HfJsonValue | undefined;
}

/** Body of a pipeline request: the task `inputs` plus provider parameters. */
export interface HfPipelineRequest {
  inputs: HfJsonValue;
  parameters?: HfParameters;
  options?: HfParameters;
}

/** A Hugging Face Inference Providers task id, the provider's endpoint route. */
export type HfTask =
  | "chat-completion"
  | "text-generation"
  | "summarization"
  | "translation"
  | "fill-mask"
  | "question-answering"
  | "table-question-answering"
  | "feature-extraction"
  | "text-classification"
  | "token-classification"
  | "zero-shot-classification"
  | "text-to-image"
  | "image-to-image"
  | "image-classification"
  | "image-segmentation"
  | "object-detection"
  | "automatic-speech-recognition"
  | "audio-classification"
  | "text-to-video";

type GenerationCapability = Parameters<
  ProcessingContext["callProviderEndpoint"]
>[0]["capability"];

/**
 * The capability each task's generation record carries. Text, classification
 * and detection tasks have no closer capability than `generate_message`.
 */
const TASK_CAPABILITY = {
  "chat-completion": "generate_message",
  "text-generation": "generate_message",
  summarization: "generate_message",
  translation: "generate_message",
  "fill-mask": "generate_message",
  "question-answering": "generate_message",
  "table-question-answering": "generate_message",
  "feature-extraction": "generate_embedding",
  "text-classification": "generate_message",
  "token-classification": "generate_message",
  "zero-shot-classification": "generate_message",
  "text-to-image": "text_to_image",
  "image-to-image": "image_to_image",
  "image-classification": "generate_message",
  "image-segmentation": "segment_image",
  "object-detection": "generate_message",
  "automatic-speech-recognition": "automatic_speech_recognition",
  "audio-classification": "generate_message",
  "text-to-video": "text_to_video"
} satisfies Record<HfTask, GenerationCapability>;

/** One task call: where it runs, which task and model, and its body. */
export interface HfTaskCall<Body> {
  /** The context the node's `process()` received. */
  context: ProcessingContext | undefined;
  /** The calling node's id, recorded on the generation. */
  nodeId?: string;
  task: HfTask;
  model: string;
  body: Body;
}

const MODEL_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const PROVIDER_SUFFIX_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * Validate a Hugging Face model repo id before passing it to the provider.
 * Accepts `repo` or `owner/repo` (plus an optional `:provider` routing suffix
 * for chat completions), rejecting path traversal, extra path segments,
 * percent-encoding, whitespace, and query/fragment characters.
 */
export function validateHfModelId(
  model: string,
  allowProviderSuffix = false
): string {
  if (!isString(model) || model.length === 0) {
    throw new Error("Hugging Face model id cannot be empty");
  }
  let repoPart = model;
  if (allowProviderSuffix) {
    const colonIndex = model.indexOf(":");
    if (colonIndex !== -1) {
      const suffix = model.slice(colonIndex + 1);
      if (!PROVIDER_SUFFIX_RE.test(suffix)) {
        throw new Error(`Invalid Hugging Face model id: "${model}"`);
      }
      repoPart = model.slice(0, colonIndex);
    }
  }
  const segments = repoPart.split("/");
  if (segments.length < 1 || segments.length > 2) {
    throw new Error(`Invalid Hugging Face model id: "${model}"`);
  }
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      segment.includes("..") ||
      !MODEL_SEGMENT_RE.test(segment)
    ) {
      throw new Error(`Invalid Hugging Face model id: "${model}"`);
    }
  }
  return model;
}

async function callTask(
  call: HfTaskCall<HfPipelineRequest | HfChatRequest>
): Promise<EndpointCallResult> {
  const { context } = call;
  if (!context) {
    throw new Error("Hugging Face nodes need a processing context to run");
  }
  const model = validateHfModelId(call.model, call.task === "chat-completion");
  const request: Parameters<ProcessingContext["callProviderEndpoint"]>[0] = {
    provider: HF_PROVIDER_ID,
    capability: TASK_CAPABILITY[call.task],
    model,
    route: call.task,
    input: { ...call.body }
  };
  if (call.nodeId) request.nodeId = call.nodeId;
  return context.callProviderEndpoint(request);
}

/**
 * Run a pipeline task that returns JSON (classification, NLP, embeddings…).
 *
 * The payload is returned as the JSON value it is — read it with `jsonObject`,
 * `jsonArray`, `jsonString` and `jsonNumber` rather than claiming a shape.
 */
export async function hfPipelineJson(
  call: HfTaskCall<HfPipelineRequest>
): Promise<HfJsonValue> {
  const { output } = await callTask(call);
  // SAFETY: the provider returns the parsed JSON body of a JSON task, and the
  // value domain of `JSON.parse` is exactly HfJsonValue.
  return output as HfJsonValue;
}

/** Result of a binary pipeline task (image/video generation). */
export interface HfBinaryResult {
  bytes: Uint8Array;
  mimeType: string;
}

/** Run a pipeline task that returns media bytes (text-to-image/video…). */
export async function hfPipelineBinary(
  call: HfTaskCall<HfPipelineRequest>
): Promise<HfBinaryResult> {
  const { output } = await callTask(call);
  // A media task answers `{ data, mimeType }` (HuggingFaceProvider.callEndpoint).
  if (!isRecord(output) || !(output.data instanceof Uint8Array)) {
    throw new Error(`Hugging Face returned no media for "${call.model}"`);
  }
  return {
    bytes: output.data,
    mimeType: normalizeMediaMimeType(
      isString(output.mimeType) ? output.mimeType : undefined,
      "application/octet-stream"
    )
  };
}

/** OpenAI-compatible chat completion via the HF router. */
export interface HfChatMessage {
  role: string;
  content: string;
}

/** Body of a chat-completion request. */
export interface HfChatRequest {
  model: string;
  messages: HfChatMessage[];
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
}

function optionalNumber(value: HfJsonValue | undefined): number | undefined {
  return value === null || value === undefined ? undefined : Number(value);
}

export interface HfChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface HfChatResult {
  content: string;
  usage?: HfChatUsage;
}

export async function hfChatCompletion(
  call: Omit<HfTaskCall<HfChatRequest>, "task" | "model">
): Promise<HfChatResult> {
  const { output } = await callTask({
    ...call,
    task: "chat-completion",
    model: call.body.model
  });
  // SAFETY: chat completion answers with JSON, see hfPipelineJson.
  const json = jsonObject(output as HfJsonValue);
  const choice = jsonObject(jsonArray(json["choices"])[0]);
  const result: HfChatResult = {
    content: jsonString(jsonObject(choice["message"])["content"])
  };
  const usage = json["usage"];
  if (isJsonObject(usage)) {
    result.usage = {
      prompt_tokens: optionalNumber(usage["prompt_tokens"]),
      completion_tokens: optionalNumber(usage["completion_tokens"]),
      total_tokens: optionalNumber(usage["total_tokens"])
    };
  }
  return result;
}

/** Build a `parameters` object, dropping null/undefined/empty entries. */
export function cleanParams(params: HfParameters): HfParameters {
  const out: HfParameters = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") {
      out[key] = value;
    }
  }
  return out;
}
