import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import {
  modelIdOf,
  providerModelProp,
  type ModelFieldValue,
  type TTSModelFieldValue
} from "./provider-model-prop.js";
import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type {
  StreamingInputs,
  StreamingOutputs
} from "@nodetool-ai/node-sdk";
import type { ImageRef, AudioRef } from "@nodetool-ai/node-sdk";
import type { Chunk } from "@nodetool-ai/protocol";
import {
  fetchExternalMedia,
  loadMediaRefBytes,
  openNodeWebSocket,
  readCredentialEnv,
  safeFetch,
  type HostFetchInit,
  type ProcessingContext,
  type ProviderWebSocket,
  type ProviderWebSocketRequest
} from "@nodetool-ai/runtime";
import { tagAsServer } from "@nodetool-ai/nodes-utils";
import { createLogger } from "@nodetool-ai/config";
import { encodeWav } from "./gemini.js";
import {
  isCallable,
  isString
} from "@nodetool-ai/node-sdk";

const OPENAI_API_BASE = "https://api.openai.com/v1";
const log = createLogger("nodetool.llm-nodes.openai");

type OpenAIApiFormField =
  | { name: string; value: string }
  | { name: string; data: Uint8Array; filename: string; contentType?: string };

type OpenAIApiPayload =
  | { json: Record<string, unknown> }
  | { form: OpenAIApiFormField[] };

type OpenAIApiProvider = {
  postApi(
    endpoint: string,
    payload: OpenAIApiPayload,
    signal?: AbortSignal
  ): Promise<Response>;
};

const WS_CONNECTING = 0;
const WS_OPEN = 1;

type OpenAIWebSocketProvider = {
  openWebSocket(request: ProviderWebSocketRequest): Promise<ProviderWebSocket>;
};

function wsMessageText(data: Buffer | Uint8Array | string): string {
  if (isString(data)) return data;
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
}

async function openOpenAISocket(
  request: ProviderWebSocketRequest,
  context?: ProcessingContext
): Promise<ProviderWebSocket> {
  if (context && isCallable(context.getProvider)) {
    const provider = (await context.getProvider(
      PROVIDER_IDS.OPENAI
    )) as Partial<OpenAIWebSocketProvider>;
    if (provider.openWebSocket) {
      return provider.openWebSocket(request);
    }
  }
  let apiKey = "";
  if (context && isCallable(context.getSecret)) {
    apiKey = (await context.getSecret("OPENAI_API_KEY")) ?? "";
  }
  if (!apiKey) apiKey = readCredentialEnv("OPENAI_API_KEY") ?? "";
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");
  if (request.endpoint === "live") {
    return openNodeWebSocket(LIVE_SESSIONS_URL, {
      Authorization: `Bearer ${apiKey}`
    });
  }
  return openNodeWebSocket(
    `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(request.model)}`,
    {
      Authorization: `Bearer ${apiKey}`,
      "OpenAI-Beta": "realtime=v1"
    }
  );
}

const REALTIME_PCM16_SAMPLE_RATE = 24000;
const SUPPORTED_PCM16_ENCODINGS = new Set(["pcm", "pcm16", "pcm16le"]);

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Operation aborted");
}

function float32ToMonoPcm16Base64(
  samples: Float32Array,
  channels: number
): string {
  if (samples.length === 0) return "";
  const frameCount =
    channels === 1 ? samples.length : Math.floor(samples.length / channels);
  if (frameCount === 0) return "";
  const out = new Uint8Array(frameCount * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < frameCount; i++) {
    let sample = 0;
    if (channels === 1) {
      sample = samples[i];
    } else {
      const base = i * channels;
      for (let ch = 0; ch < channels; ch++) {
        sample += samples[base + ch];
      }
      sample /= channels;
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, Math.round(clamped * 0x7fff), true);
  }
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString(
    "base64"
  );
}

function decodeF32leBytes(bytes: Uint8Array): Float32Array {
  const count = Math.floor(bytes.length / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

/**
 * Convert an audio chunk payload (native Float32Array, raw PCM bytes, or
 * base64-encoded PCM16/F32LE string) into base64-encoded mono PCM16LE for
 * OpenAI realtime / live WebSocket transports, validating sample rate, channel
 * count, and declared encoding.
 */
export function encodeRealtimePcm16Audio(
  content: unknown,
  metadata: Record<string, unknown> | undefined,
  options: { expectedSampleRate?: number; providerLabel: string }
): string {
  if (content === null || content === undefined || content === "") return "";

  if (metadata?.sample_rate !== undefined) {
    const rate = Number(metadata.sample_rate);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(
        `${options.providerLabel} received invalid audio sample_rate: ${String(metadata.sample_rate)}`
      );
    }
    if (
      options.expectedSampleRate !== undefined &&
      rate !== options.expectedSampleRate
    ) {
      throw new Error(
        `${options.providerLabel} expects ${options.expectedSampleRate} Hz PCM16 audio, got ${String(metadata.sample_rate)} Hz`
      );
    }
  }

  let channels = 1;
  if (metadata?.channels !== undefined) {
    const rawChannels = Number(metadata.channels);
    if (!Number.isInteger(rawChannels) || rawChannels < 1) {
      throw new Error(
        `${options.providerLabel} received invalid audio channels: ${String(metadata.channels)}`
      );
    }
    channels = rawChannels;
  }

  const rawEncoding = metadata?.encoding;
  const encoding =
    rawEncoding !== undefined && rawEncoding !== null && rawEncoding !== ""
      ? String(rawEncoding).toLowerCase()
      : undefined;

  if (content instanceof Float32Array) {
    if (
      encoding !== undefined &&
      !SUPPORTED_PCM16_ENCODINGS.has(encoding) &&
      encoding !== "f32le"
    ) {
      throw new Error(
        `${options.providerLabel} does not support audio encoding "${encoding}" for native samples`
      );
    }
    return float32ToMonoPcm16Base64(content, channels);
  }

  if (content instanceof Uint8Array) {
    if (encoding === "f32le") {
      return float32ToMonoPcm16Base64(decodeF32leBytes(content), channels);
    }
    if (encoding !== undefined && !SUPPORTED_PCM16_ENCODINGS.has(encoding)) {
      throw new Error(
        `${options.providerLabel} expects PCM16 audio, got encoding "${encoding}"`
      );
    }
    if (channels !== 1) {
      throw new Error(
        `${options.providerLabel} expects mono PCM16 audio, got ${channels} channels`
      );
    }
    return Buffer.from(
      content.buffer,
      content.byteOffset,
      content.byteLength
    ).toString("base64");
  }

  if (isString(content)) {
    if (encoding === "f32le") {
      const bytes = Buffer.from(content, "base64");
      return float32ToMonoPcm16Base64(decodeF32leBytes(bytes), channels);
    }
    if (encoding !== undefined && !SUPPORTED_PCM16_ENCODINGS.has(encoding)) {
      throw new Error(
        `${options.providerLabel} expects PCM16 audio, got encoding "${encoding}"`
      );
    }
    if (channels !== 1) {
      throw new Error(
        `${options.providerLabel} expects mono PCM16 audio, got ${channels} channels`
      );
    }
    return content;
  }

  throw new Error(
    `${options.providerLabel} received unsupported audio chunk payload`
  );
}

export class StopSignal {
  private triggered = false;
  private readonly listeners = new Set<() => void>();

  get isTriggered(): boolean {
    return this.triggered;
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  trigger(): void {
    if (this.triggered) return;
    this.triggered = true;
    for (const listener of this.listeners) {
      listener();
    }
    this.listeners.clear();
  }

  subscribe(listener: () => void): () => void {
    if (this.triggered) {
      listener();
      return () => {};
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export async function nextInputOrStop<T>(
  iter: AsyncIterator<T>,
  stop: StopSignal
): Promise<IteratorResult<T> | null> {
  if (stop.isTriggered) return null;
  const nextPromise = iter.next();
  return new Promise<IteratorResult<T> | null>((resolve, reject) => {
    let settled = false;
    const unsubscribe = stop.subscribe(() => {
      if (settled) return;
      settled = true;
      nextPromise.catch(() => {});
      resolve(null);
    });
    nextPromise.then(
      (value) => {
        if (settled) return;
        settled = true;
        unsubscribe();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        unsubscribe();
        reject(err);
      }
    );
  });
}

type DetachableSocket = ProviderWebSocket & {
  off?: (event: string, listener: (...args: never[]) => void) => unknown;
  removeListener?: (
    event: string,
    listener: (...args: never[]) => void
  ) => unknown;
};

function detachSocketListener(
  ws: ProviderWebSocket,
  event: string,
  listener: (...args: never[]) => void
): void {
  const detachable = ws as DetachableSocket;
  if (isCallable(detachable.off)) {
    detachable.off(event, listener);
  } else if (isCallable(detachable.removeListener)) {
    detachable.removeListener(event, listener);
  }
}

function closeSocketSafely(ws: ProviderWebSocket): void {
  if (ws.readyState !== WS_OPEN && ws.readyState !== WS_CONNECTING) {
    return;
  }
  if (ws.readyState === WS_CONNECTING) {
    // Closing a connecting ws socket triggers an asynchronous 'error' event
    // via abortHandshake(). Keep a temporary error handler until closure so
    // Node.js never sees an unhandled EventEmitter error.
    const swallowError = (): void => {};
    const onClosed = (): void => {
      detachSocketListener(ws, "error", swallowError);
      detachSocketListener(ws, "close", onClosed);
    };
    ws.on("error", swallowError);
    ws.on("close", onClosed);
  }
  ws.close();
}

function waitForSocketOpen(
  ws: ProviderWebSocket,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    closeSocketSafely(ws);
    return Promise.reject(abortError(signal));
  }
  if (ws.readyState === WS_OPEN) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      detachSocketListener(ws, "open", onOpen);
      detachSocketListener(ws, "error", onError);
      detachSocketListener(ws, "close", onClose);
      signal?.removeEventListener("abort", onAbort);
    };
    const onOpen = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onError = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onClose = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("OpenAI WebSocket closed before opening"));
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      closeSocketSafely(ws);
      reject(abortError(signal!));
    };
    ws.on("open", onOpen);
    ws.on("error", onError);
    ws.on("close", onClose);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function getApiKey(secrets: Record<string, string>): string {
  const key = secrets.OPENAI_API_KEY || readCredentialEnv("OPENAI_API_KEY") || "";
  if (!key) throw new Error("OPENAI_API_KEY is not configured");
  return key;
}

function authHeaders(apiKey: string) {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json"
  };
}

function openaiFetch(
  url: string,
  init: HostFetchInit,
  context?: ProcessingContext
): Promise<Response> {
  if (context?.host) {
    return context.host.io.fetch(url, init);
  }
  return safeFetch(url, init);
}

async function openaiPost(
  secrets: Record<string, string>,
  endpoint: string,
  payload: OpenAIApiPayload,
  context?: ProcessingContext
): Promise<Response> {
  if (!secrets.OPENAI_API_KEY && context?.getProvider) {
    const provider = (await context.getProvider(PROVIDER_IDS.OPENAI)) as Partial<OpenAIApiProvider>;
    if (provider.postApi) {
      return provider.postApi(endpoint, payload, context.signal);
    }
  }
  const apiKey = getApiKey(secrets);
  if ("json" in payload) {
    return openaiFetch(
      `${OPENAI_API_BASE}/${endpoint}`,
      {
        method: "POST",
        headers: authHeaders(apiKey),
        body: JSON.stringify(payload.json)
      },
      context
    );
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
  return openaiFetch(
    `${OPENAI_API_BASE}/${endpoint}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData
    },
    context
  );
}

// ---------------------------------------------------------------------------
// 1. Embedding
// ---------------------------------------------------------------------------
export class EmbeddingNode extends BaseNode {
  static readonly nodeType = "openai.text.Embedding";
  static readonly title = "Embedding";
  static readonly inlineFields = ["input"];
  static readonly inputFields: string[] = [];
  static readonly description =
    "Generate vector representations of text for semantic analysis.\n    embeddings, similarity, search, clustering, classification\n\n    Uses OpenAI's embedding models to create dense vector representations of text.\n    These vectors capture semantic meaning, enabling:\n    - Semantic search\n    - Text clustering\n    - Document classification\n    - Recommendation systems\n    - Anomaly detection\n    - Measuring text similarity and diversity";
  static readonly metadataOutputTypes = {
    output: "list"
  };
  static readonly requiredSettings = ["OPENAI_API_KEY"];

  @prop({ type: "str", default: "", title: "Input" })
  declare input: string;

  @providerModelProp(
    "embedding_model",
    PROVIDER_IDS.OPENAI,
    "text-embedding-3-small",
    "The model to use."
  )
  declare model: ModelFieldValue;

  @prop({ type: "int", default: 4096, title: "Chunk Size" })
  declare chunk_size: number;

  async process(context?: ProcessingContext): Promise<Record<string, unknown>> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const text = this.input;
    const model = modelIdOf(this.model);
    const chunkSize = Math.floor(Number(this.chunk_size));
    if (!Number.isFinite(chunkSize) || chunkSize < 1) {
      throw new Error("Chunk size must be a positive integer");
    }

    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += chunkSize) {
      chunks.push(text.slice(i, i + chunkSize));
    }
    if (chunks.length === 0) chunks.push("");

    const res = await openaiPost(
      this._secrets,
      "embeddings",
      { json: { input: chunks, model } },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI Embedding API error ${res.status}: ${err}`);
    }
    const data = (await res.json()) as {
      data: Array<{ embedding: number[] }>;
    };

    const allEmbeddings = data.data.map((d) => d.embedding);
    const dim = allEmbeddings[0]?.length ?? 0;
    const avg = new Array(dim).fill(0);
    for (const emb of allEmbeddings) {
      for (let i = 0; i < dim; i++) {
        avg[i] += emb[i] / allEmbeddings.length;
      }
    }

    return { output: avg };
  }
}

// ---------------------------------------------------------------------------
// 2. WebSearch
// ---------------------------------------------------------------------------
/**
 * The reasoning model that runs OpenAI's hosted `web_search` tool, at its
 * default effort. It rejects reasoning effort `none`, so the request leaves
 * effort unset.
 */
const OPENAI_WEB_SEARCH_MODEL = "gpt-6.2-sol";

/** Output handles WebSearchNode.process() emits. */
type WebSearchNodeOutputs = {
  output: string;
};

export class WebSearchNode extends BaseNode {
  static readonly nodeType = "openai.text.WebSearch";
  static readonly body = "content_card";
  static readonly title = "Web Search";
  static readonly inlineFields = [];
  static readonly inputFields: string[] = ["query"];
  static readonly description =
    "Search the web with OpenAI's web-search models to answer queries from current information.\n    openai, web, search, internet, browsing, current, realtime";
  static readonly metadataOutputTypes = {
    output: "str"
  };
  static readonly requiredSettings = ["OPENAI_API_KEY"];

  @prop({
    type: "str",
    default: "",
    title: "Query",
    description: "The search query to execute."
  })
  declare query: string;

  async process(context?: ProcessingContext): Promise<WebSearchNodeOutputs> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const query = this.query;
    if (!query) throw new Error("Search query cannot be empty");

    const res = await openaiPost(
      this._secrets,
      "responses",
      {
        json: {
          model: OPENAI_WEB_SEARCH_MODEL,
          tools: [{ type: "web_search" }],
          tool_choice: "required",
          input: query
        }
      },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI WebSearch API error ${res.status}: ${err}`);
    }
    const data = (await res.json()) as Record<string, unknown>;

    // The answer is every output_text part of every message item.
    let content = "";
    const output = Array.isArray(data.output) ? data.output : [];
    for (const item of output as Array<Record<string, unknown>>) {
      if (item?.type !== "message" || !Array.isArray(item.content)) continue;
      for (const part of item.content as Array<Record<string, unknown>>) {
        if (part?.type === "output_text" && isString(part.text)) {
          content += part.text;
        }
      }
    }
    if (!content) content = JSON.stringify(data);

    return { output: content };
  }
}

// ---------------------------------------------------------------------------
// 3. Moderation
// ---------------------------------------------------------------------------
export class ModerationNode extends BaseNode {
  static readonly nodeType = "openai.text.Moderation";
  static readonly title = "Moderation";
  static readonly description =
    "Check text content for potential policy violations using OpenAI's moderation API.\n    moderation, safety, content, filter, policy, harmful, toxic\n\n    Uses OpenAI's moderation models to detect potentially harmful content including:\n    - Hate speech\n    - Harassment\n    - Self-harm content\n    - Sexual content\n    - Violence\n    - Graphic violence\n\n    Returns flagged status and category scores for comprehensive content analysis.";
  static readonly metadataOutputTypes = {
    flagged: "bool",
    categories: "dict[str, bool]",
    category_scores: "dict[str, float]"
  };
  static readonly inlineFields = ["input"];
  static readonly inputFields: string[] = [];
  static readonly requiredSettings = ["OPENAI_API_KEY"];

  @prop({
    type: "str",
    default: "",
    title: "Input",
    description: "The text content to check for policy violations."
  })
  declare input: string;

  @prop({
    type: "enum",
    default: "omni-moderation-latest",
    title: "Model",
    description: "The moderation model to use.",
    values: [
      "omni-moderation-latest",
      "omni-moderation-2024-09-26",
      "text-moderation-latest",
      "text-moderation-stable"
    ]
  })
  declare model: string;

  async process(context?: ProcessingContext): Promise<Record<string, unknown>> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const text = this.input;
    const model = this.model;
    if (!text) throw new Error("Input text cannot be empty");

    const res = await openaiPost(
      this._secrets,
      "moderations",
      { json: { input: text, model } },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI Moderation API error ${res.status}: ${err}`);
    }
    const data = (await res.json()) as Record<string, unknown>;

    const results = data.results as Array<Record<string, unknown>> | undefined;
    if (results && results.length > 0) {
      const result = results[0];
      return {
        flagged: result.flagged ?? false,
        categories: result.categories ?? {},
        category_scores: result.category_scores ?? {}
      };
    }

    return { flagged: false, categories: {}, category_scores: {} };
  }
}

// ---------------------------------------------------------------------------
// 4. CreateImage
// ---------------------------------------------------------------------------
/** Output handles CreateImageNode.process() emits. */
type CreateImageNodeOutputs = {
  output: { type: string; data: string; content_type: string } | { type: string; uri: string };
};

export class CreateImageNode extends BaseNode {
  static readonly nodeType = "openai.image.CreateImage";
  static readonly body = "content_card";
  static readonly title = "Create Image";
  static readonly inlineFields = [];
  static readonly inputFields: string[] = ["prompt"];
  static readonly description =
    "Generates images from textual descriptions.\n    image, t2i, tti, text-to-image, create, generate, picture, photo, art, drawing, illustration";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly requiredSettings = ["OPENAI_API_KEY"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "The prompt to use."
  })
  declare prompt: string;

  @providerModelProp(
    "image_model",
    PROVIDER_IDS.OPENAI,
    "gpt-image-1",
    "The model to use for image generation."
  )
  declare model: ModelFieldValue;

  @prop({
    type: "enum",
    default: "1024x1024",
    title: "Size",
    description: "The size of the image to generate.",
    values: ["1024x1024", "1536x1024", "1024x1536"]
  })
  declare size: string;

  @prop({
    type: "enum",
    default: "auto",
    title: "Background",
    description: "The background of the image to generate.",
    values: ["transparent", "opaque", "auto"]
  })
  declare background: string;

  @prop({
    type: "enum",
    default: "high",
    title: "Quality",
    description: "The quality of the image to generate.",
    values: ["high", "medium", "low"]
  })
  declare quality: string;

  async process(context?: ProcessingContext): Promise<CreateImageNodeOutputs> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const prompt = this.prompt;
    if (!prompt) throw new Error("Prompt cannot be empty");

    const model = modelIdOf(this.model);
    const size = this.size;
    const quality = this.quality;
    const background = this.background;

    const res = await openaiPost(
      this._secrets,
      "images/generations",
      {
        json: {
          prompt,
          model,
          n: 1,
          size,
          quality,
          background
        }
      },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI CreateImage API error ${res.status}: ${err}`);
    }
    const data = (await res.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    };

    const item = data.data?.[0];
    if (!item) throw new Error("No image data in response");
    if (item.b64_json) {
      return { output: imageRefFromB64(item.b64_json) };
    } else if (item.url) {
      return { output: { type: "image", uri: item.url } };
    }
    throw new Error("No image data in response");
  }
}

// ---------------------------------------------------------------------------
// 5. EditImage
// ---------------------------------------------------------------------------
/** Output handles EditImageNode.process() emits. */
type EditImageNodeOutputs = {
  output: { type: string; data: string; content_type: string } | { type: string; uri: string };
};

export class EditImageNode extends BaseNode {
  static readonly nodeType = "openai.image.EditImage";
  static readonly body = "content_card";
  static readonly title = "Edit Image";
  static readonly inlineFields = [];
  static readonly inputFields = ["prompt", "image", "mask"];
  static readonly description =
    "Edit images using OpenAI's gpt-image-1 model.\n    image, edit, modify, transform, inpaint, outpaint, variation\n\n    Takes an input image and a text prompt to generate a modified version.\n    Can be used for inpainting, outpainting, style transfer, and image modification.\n    Optionally accepts a mask to specify which areas to edit.";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly requiredSettings = ["OPENAI_API_KEY"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to edit."
  })
  declare image: ImageRef;

  @prop({
    type: "image",
    required: false,
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Mask",
    description:
      "Optional mask image. White areas will be edited, black areas preserved."
  })
  declare mask: ImageRef;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "The prompt describing the desired edit."
  })
  declare prompt: string;

  @providerModelProp(
    "image_model",
    PROVIDER_IDS.OPENAI,
    "gpt-image-1",
    "The model to use for image editing."
  )
  declare model: ModelFieldValue;

  @prop({
    type: "enum",
    default: "1024x1024",
    title: "Size",
    description: "The size of the output image.",
    values: ["1024x1024", "1536x1024", "1024x1536"]
  })
  declare size: string;

  @prop({
    type: "enum",
    default: "high",
    title: "Quality",
    description: "The quality of the generated image.",
    values: ["high", "medium", "low"]
  })
  declare quality: string;

  async process(context?: ProcessingContext): Promise<EditImageNodeOutputs> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const prompt = this.prompt;
    if (!prompt) throw new Error("Edit prompt cannot be empty");

    const image = this.image;
    if (!image || (!image.data && !image.uri && !image.asset_id)) {
      throw new Error("Input image is required");
    }

    const model = modelIdOf(this.model);
    const size = this.size;
    const quality = this.quality;

    // gpt-image-1 always returns base64 and rejects `response_format`, so it
    // must not be sent (unlike the legacy dall-e-2 edits endpoint).
    const form: OpenAIApiFormField[] = [
      { name: "prompt", value: prompt },
      { name: "model", value: model },
      { name: "size", value: size },
      { name: "quality", value: quality },
      {
        name: "image",
        data: await refToBytes(image, "image", context),
        filename: "image.png",
        contentType: "image/png"
      }
    ];

    // Optional mask
    const mask = this.mask;
    if (mask && (mask.data || mask.uri || mask.asset_id)) {
      form.push({
        name: "mask",
        data: await refToBytes(mask, "image", context),
        filename: "mask.png",
        contentType: "image/png"
      });
    }

    const res = await openaiPost(
      this._secrets,
      "images/edits",
      { form },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI EditImage API error ${res.status}: ${err}`);
    }
    const data = (await res.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    };

    const item = data.data?.[0];
    if (!item) throw new Error("No image data in response");
    if (item.b64_json) {
      return { output: imageRefFromB64(item.b64_json) };
    } else if (item.url) {
      return { output: { type: "image", uri: item.url } };
    }
    throw new Error("No image data in response");
  }
}

// ---------------------------------------------------------------------------
// 5b. ImageVariation
// ---------------------------------------------------------------------------
/** Output handles ImageVariationNode.process() emits. */
type ImageVariationNodeOutputs = {
  output: { type: string; data: string; content_type: string } | { type: string; uri: string };
};

export class ImageVariationNode extends BaseNode {
  static readonly nodeType = "openai.image.ImageVariation";
  static readonly body = "content_card";
  static readonly title = "Image Variation";
  static readonly inlineFields = [];
  static readonly inputFields = ["image"];
  static readonly description =
    "Generate variations of an input image using OpenAI's image variations API.\n    image, variation, remix, generate, alternative, dall-e\n\n    Takes a square PNG image and produces a new image that is a variation of it.\n    No text prompt is used — the model riffs on the source image directly.";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly requiredSettings = ["OPENAI_API_KEY"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The source image to generate variations from (square PNG)."
  })
  declare image: ImageRef;

  @prop({
    type: "enum",
    default: "1024x1024",
    title: "Size",
    description: "The size of the generated image.",
    values: ["256x256", "512x512", "1024x1024"]
  })
  declare size: string;

  async process(
    context?: ProcessingContext
  ): Promise<ImageVariationNodeOutputs> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const image = this.image;
    if (!image || (!image.data && !image.uri && !image.asset_id)) {
      throw new Error("Input image is required");
    }
    const size = this.size;

    // The variations endpoint only supports dall-e-2, which requires the
    // `response_format` to request base64 output.
    const form: OpenAIApiFormField[] = [
      { name: "model", value: "dall-e-2" },
      { name: "n", value: "1" },
      { name: "size", value: size },
      { name: "response_format", value: "b64_json" },
      {
        name: "image",
        data: await refToBytes(image, "image", context),
        filename: "image.png",
        contentType: "image/png"
      }
    ];

    const res = await openaiPost(
      this._secrets,
      "images/variations",
      { form },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI ImageVariation API error ${res.status}: ${err}`);
    }
    const data = (await res.json()) as {
      data: Array<{ b64_json?: string; url?: string }>;
    };

    const item = data.data[0];
    if (item.b64_json) {
      return { output: imageRefFromB64(item.b64_json) };
    } else if (item.url) {
      return { output: { type: "image", uri: item.url } };
    }
    throw new Error("No image data in response");
  }
}

/**
 * Build an image ref from raw base64. NodeTool's media refs carry **raw**
 * base64 in `data` (matching `audioRefFromBytes` and the Gemini nodes); the
 * asset-saving path (`decodeAssetBytes`) and downstream providers decode the
 * field directly, so a `data:` prefix would corrupt the bytes.
 */
function imageRefFromB64(b64: string) {
  return { type: "image", data: b64, content_type: "image/png" };
}

/** Build an audio ref from raw base64 with an explicit mime type. */
function audioRefFromB64(b64: string, contentType: string) {
  return { type: "audio", data: b64, content_type: contentType };
}

/** Convert an image/audio ref object to raw bytes for multipart upload. */
type MediaRefLike = { uri?: string; asset_id?: string | null; data?: unknown };

async function refToBytes(
  ref: MediaRefLike,
  type: "image" | "audio",
  context?: ProcessingContext
): Promise<Uint8Array> {
  if (ref.data instanceof Uint8Array) {
    return ref.data;
  }
  if (ref.data && isString(ref.data)) {
    const dataStr = ref.data;
    if (dataStr.startsWith("data:")) {
      const commaIdx = dataStr.indexOf(",");
      const b64 = dataStr.slice(commaIdx + 1);
      return new Uint8Array(Buffer.from(b64, "base64"));
    }
    return new Uint8Array(Buffer.from(dataStr, "base64"));
  }
  if (context && (ref.asset_id || (ref.uri && !/^https?:\/\//i.test(ref.uri)))) {
    const bytes = await loadMediaRefBytes({ type, ...ref }, context);
    if (bytes && bytes.length > 0) return bytes;
  }
  if (ref.uri && isString(ref.uri)) {
    // Workflow data — the media-ref egress policy decides.
    const r = await fetchExternalMedia(ref.uri);
    return new Uint8Array(await r.arrayBuffer());
  }
  throw new Error("Cannot convert ref to blob: no data or uri");
}

// ---------------------------------------------------------------------------
// 6. TextToSpeech
// ---------------------------------------------------------------------------
/** Output handles TextToSpeechNode.process() emits. */
type TextToSpeechNodeOutputs = {
  output: { type: string; data: string; content_type: string };
};

export class TextToSpeechNode extends BaseNode {
  static readonly nodeType = "openai.audio.TextToSpeech";
  static readonly body = "content_card";
  static readonly title = "Text To Speech";
  static readonly description =
    "Converts text to speech using OpenAI TTS models.\n    audio, tts, text-to-speech, voice, synthesis";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields = [];
  static readonly inputFields: string[] = ["input"];
  static readonly requiredSettings = ["OPENAI_API_KEY"];
  static readonly autoSaveAsset = true;

  @providerModelProp(
    "tts_model",
    PROVIDER_IDS.OPENAI,
    "tts-1",
    "The model to use."
  )
  declare model: TTSModelFieldValue;

  @prop({
    type: "enum",
    default: "alloy",
    title: "Voice",
    values: [
      "alloy",
      "ash",
      "ballad",
      "coral",
      "echo",
      "fable",
      "onyx",
      "nova",
      "sage",
      "shimmer",
      "verse"
    ]
  })
  declare voice: string;

  @prop({ type: "str", default: "", title: "Input" })
  declare input: string;

  @prop({ type: "float", default: 1, title: "Speed", min: 0.25, max: 4 })
  declare speed: number;

  @prop({
    type: "str",
    default: "",
    title: "Instructions",
    description:
      "Steer the voice's tone, emotion, and delivery (gpt-4o-mini-tts only)."
  })
  declare instructions: string;

  async process(context?: ProcessingContext): Promise<TextToSpeechNodeOutputs> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const text = this.input;
    if (!text) throw new Error("Input text cannot be empty");
    const model = modelIdOf(this.model);
    const pickedVoice =
      isString(this.model) ? undefined : this.model?.selected_voice;
    const voice = pickedVoice || this.voice;
    const speed = this.speed;
    const instructions = this.instructions;

    const isMiniTts = model === "gpt-4o-mini-tts";
    const body: Record<string, unknown> = {
      model,
      input: text,
      voice,
      response_format: "mp3"
    };
    // `speed` is supported by tts-1 / tts-1-hd but not gpt-4o-mini-tts, while
    // `instructions` is the inverse — only honored by gpt-4o-mini-tts. Sending
    // the wrong one to a model returns a 400.
    if (isMiniTts) {
      if (instructions) body.instructions = instructions;
    } else {
      body.speed = speed;
    }

    const res = await openaiPost(
      this._secrets,
      "audio/speech",
      { json: body },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI TTS API error ${res.status}: ${err}`);
    }

    const arrayBuf = await res.arrayBuffer();
    const b64 = Buffer.from(arrayBuf).toString("base64");
    return { output: audioRefFromB64(b64, "audio/mpeg") };
  }
}

// ---------------------------------------------------------------------------
// 7. Translate
// ---------------------------------------------------------------------------
/** Output handles TranslateNode.process() emits. */
type TranslateNodeOutputs = {
  output: string;
};

export class TranslateNode extends BaseNode {
  static readonly nodeType = "openai.audio.Translate";
  static readonly body = "content_card";
  static readonly title = "Translate";
  static readonly inlineFields: string[] = [];
  static readonly inputFields = ["audio"];
  static readonly description =
    "Translates speech in audio to English text.\n    audio, translation, speech-to-text, localization";
  static readonly metadataOutputTypes = {
    output: "str"
  };
  static readonly requiredSettings = ["OPENAI_API_KEY"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to translate."
  })
  declare audio: AudioRef;

  @prop({
    type: "float",
    default: 0,
    title: "Temperature",
    description: "The temperature to use for the translation."
  })
  declare temperature: number;

  async process(context?: ProcessingContext): Promise<TranslateNodeOutputs> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const audio = this.audio;
    if (!audio || (!audio.data && !audio.uri && !audio.asset_id)) {
      throw new Error("Audio input is required");
    }
    const temperature = this.temperature;

    const form: OpenAIApiFormField[] = [
      {
        name: "file",
        data: await refToBytes(audio, "audio", context),
        filename: "audio.mp3",
        contentType: "audio/mpeg"
      },
      { name: "model", value: "whisper-1" },
      { name: "temperature", value: String(temperature) }
    ];

    const res = await openaiPost(
      this._secrets,
      "audio/translations",
      { form },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI Translate API error ${res.status}: ${err}`);
    }
    const data = (await res.json()) as { text: string };
    return { output: data.text };
  }
}

// ---------------------------------------------------------------------------
// 8. Transcribe
// ---------------------------------------------------------------------------
/** Output handles TranscribeNode.process() emits. */
type TranscribeNodeOutputs = {
  text: string;
  words: { timestamp: [number, number]; text: string }[];
  segments: { timestamp: [number, number]; text: string }[];
};

export class TranscribeNode extends BaseNode {
  static readonly nodeType = "openai.audio.Transcribe";
  static readonly body = "content_card";
  static readonly title = "Transcribe";
  static readonly description =
    "Converts speech to text using OpenAI's speech-to-text API.\n    audio, transcription, speech-to-text, stt, whisper";
  static readonly metadataOutputTypes = {
    text: "str",
    words: "list[audio_chunk]",
    segments: "list[audio_chunk]"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields = ["audio", "prompt"];
  static readonly requiredSettings = ["OPENAI_API_KEY"];

  @providerModelProp(
    "asr_model",
    PROVIDER_IDS.OPENAI,
    "whisper-1",
    "The model to use for transcription."
  )
  declare model: ModelFieldValue;

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to transcribe (max 25 MB)."
  })
  declare audio: AudioRef;

  @prop({
    type: "enum",
    default: "auto_detect",
    title: "Language",
    description: "The language of the input audio",
    values: [
      "auto_detect",
      "af",
      "ar",
      "hy",
      "az",
      "be",
      "bn",
      "bs",
      "bg",
      "ca",
      "hr",
      "cs",
      "da",
      "nl",
      "en",
      "et",
      "tl",
      "fi",
      "fr",
      "gl",
      "de",
      "el",
      "gu",
      "he",
      "hi",
      "hu",
      "is",
      "id",
      "it",
      "ja",
      "kn",
      "kk",
      "ko",
      "lv",
      "lt",
      "mk",
      "ms",
      "zh",
      "mi",
      "mr",
      "ne",
      "no",
      "fa",
      "pl",
      "pt",
      "pa",
      "ro",
      "ru",
      "sr",
      "sk",
      "sl",
      "es",
      "sw",
      "sv",
      "ta",
      "te",
      "th",
      "tr",
      "uk",
      "ur",
      "vi",
      "cy"
    ]
  })
  declare language: string;

  @prop({
    type: "bool",
    default: false,
    title: "Timestamps",
    description: "Whether to return timestamps for the generated text."
  })
  declare timestamps: boolean;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description:
      "Optional text to guide the model's style or continue a previous audio segment."
  })
  declare prompt: string;

  @prop({
    type: "float",
    default: 0,
    title: "Temperature",
    description:
      "The sampling temperature between 0 and 1. Higher values like 0.8 will make the output more random, while lower values like 0.2 will make it more focused and deterministic.",
    min: 0,
    max: 1
  })
  declare temperature: number;

  async process(context?: ProcessingContext): Promise<TranscribeNodeOutputs> {
    if (!context?.getProvider) getApiKey(this._secrets);
    const audio = this.audio;
    if (!audio || (!audio.data && !audio.uri && !audio.asset_id)) {
      throw new Error("Audio input is required");
    }

    const model = modelIdOf(this.model);
    const language = this.language;
    const timestamps = this.timestamps;
    const promptText = this.prompt;
    const temperature = this.temperature;

    const isNewModel =
      model === "gpt-4o-transcribe" || model === "gpt-4o-mini-transcribe";

    const form: OpenAIApiFormField[] = [
      {
        name: "file",
        data: await refToBytes(audio, "audio", context),
        filename: "audio.mp3",
        contentType: "audio/mpeg"
      },
      { name: "model", value: model },
      { name: "temperature", value: String(temperature) }
    ];

    if (timestamps) {
      if (isNewModel) {
        throw new Error(
          "New transcription models do not support verbose_json timestamps"
        );
      }
      form.push(
        { name: "response_format", value: "verbose_json" },
        { name: "timestamp_granularities[]", value: "segment" },
        { name: "timestamp_granularities[]", value: "word" }
      );
    } else {
      form.push({ name: "response_format", value: "json" });
    }

    if (language !== "auto_detect") {
      form.push({ name: "language", value: language });
    }
    if (promptText) {
      form.push({ name: "prompt", value: promptText });
    }

    const res = await openaiPost(
      this._secrets,
      "audio/transcriptions",
      { form },
      context
    );
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`OpenAI Transcribe API error ${res.status}: ${err}`);
    }
    const data = (await res.json()) as Record<string, unknown>;

    const text = String(data.text ?? "");
    const words: Array<{ timestamp: [number, number]; text: string }> = [];
    const segments: Array<{ timestamp: [number, number]; text: string }> = [];

    if (timestamps && !isNewModel) {
      const rawSegments = data.segments as
        | Array<Record<string, unknown>>
        | undefined;
      if (rawSegments) {
        for (const seg of rawSegments) {
          segments.push({
            timestamp: [Number(seg.start), Number(seg.end)],
            text: String(seg.text)
          });
        }
      }
      const rawWords = data.words as Array<Record<string, unknown>> | undefined;
      if (rawWords) {
        for (const w of rawWords) {
          words.push({
            timestamp: [Number(w.start), Number(w.end)],
            text: String(w.word)
          });
        }
      }
    }

    return { text, words, segments };
  }
}

// ---------------------------------------------------------------------------
// 9. RealtimeAgent
// ---------------------------------------------------------------------------
export class RealtimeAgentNode extends BaseNode {
  static readonly nodeType = "openai.agents.RealtimeAgent";
  static readonly body = "content_card";
  static readonly title = "Realtime Agent";
  static readonly description =
    "Realtime conversational agent over OpenAI's WebSocket Realtime API, streaming audio/text in and text/audio responses out at low latency.\n" +
    "    realtime, streaming, openai, audio-input, text-output, websocket";
  static readonly metadataOutputTypes = {
    chunk: "chunk",
    audio: "audio",
    text: "str"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["system", "chunk"];
  static readonly requiredSettings = ["OPENAI_API_KEY"];
  static readonly supportsDynamicOutputs = true;
  static readonly isStreamingInput = true;

  @prop({
    type: "enum",
    default: "gpt-4o-mini-realtime-preview",
    title: "Model",
    values: ["gpt-4o-realtime-preview", "gpt-4o-mini-realtime-preview"]
  })
  declare model: string;

  @prop({
    type: "str",
    default:
      "You are an AI assistant interacting in real-time. " +
      "Be concise but clear. Prioritize key information first. " +
      "Ask clarifying questions when needed.",
    title: "System",
    description: "System instructions for the realtime session"
  })
  declare system: string;

  @prop({
    type: "chunk",
    default: {
      type: "chunk",
      node_id: null,
      thread_id: null,
      workflow_id: null,
      content_type: "text",
      content: "",
      content_metadata: {},
      done: false,
      thinking: false
    },
    title: "Chunk",
    description: "The audio chunk to use as input."
  })
  declare chunk: Chunk;

  @prop({
    type: "enum",
    default: "alloy",
    title: "Voice",
    description: "The voice for the audio output",
    values: [
      "none",
      "ash",
      "alloy",
      "ballad",
      "coral",
      "echo",
      "fable",
      "onyx",
      "nova",
      "shimmer",
      "sage",
      "verse"
    ]
  })
  declare voice: string;

  @prop({
    type: "float",
    default: 1,
    title: "Speed",
    description: "The speed of the model’s spoken response",
    min: 0.25,
    max: 1.5
  })
  declare speed: number;

  @prop({
    type: "float",
    default: 0.8,
    title: "Temperature",
    description: "The temperature for the response",
    min: 0.6,
    max: 1.2
  })
  declare temperature: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs,
    context?: ProcessingContext
  ): Promise<void> {
    const model = this.model;
    const voice = this.voice;
    const system = this.system;
    const temperature = this.temperature;
    const speed = this.speed;
    const wantAudio = voice !== "none";

    const signal = context?.signal;
    if (signal?.aborted) throw abortError(signal);

    const ws = await openOpenAISocket({ endpoint: "realtime", model }, context);
    await waitForSocketOpen(ws, signal);

    // Configure session
    ws.send(
      JSON.stringify({
        type: "session.update",
        session: {
          modalities: wantAudio ? ["text", "audio"] : ["text"],
          instructions: system || undefined,
          voice: wantAudio ? voice : undefined,
          input_audio_format: "pcm16",
          output_audio_format: "pcm16",
          input_audio_transcription: { model: "gpt-4o-mini-transcribe" },
          turn_detection: {
            type: "server_vad",
            silence_duration_ms: 200
          },
          temperature,
          speed
        }
      })
    );

    // Consumer: listen for response events
    let fullText = "";
    let consumerDone = false;
    let socketClosed = false;
    let failure: Error | null = null;
    let hasPendingAudio = false;
    let finalizeRequested = false;
    let unstartedRequests = 0;
    let unacknowledgedLocalCommits = 0;
    let anonResponseSeq = 0;
    const activeResponseIds = new Set<string>();
    const outstandingResponses = (): number =>
      unstartedRequests + activeResponseIds.size;

    let resolveAllResponsesDone!: () => void;
    const allResponsesDonePromise = new Promise<void>((resolve) => {
      resolveAllResponsesDone = resolve;
    });
    let resolveClosed!: () => void;
    const closedPromise = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const stopInput = new StopSignal();
    const fail = (err: Error): void => {
      failure ??= err;
      resolveClosed();
      stopInput.trigger();
    };
    const onAbort = (): void => {
      fail(abortError(signal!));
      if (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING) {
        ws.close();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    // Emits run sequentially so chunk order matches arrival order and all
    // pending deltas settle before the final done chunk and full text.
    let emitQueue = Promise.resolve();
    const enqueueEmit = (fn: () => Promise<void>): void => {
      emitQueue = emitQueue.then(fn).catch((err: unknown) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
    };

    ws.on("message", (data: Buffer | Uint8Array | string) => {
      try {
        const msg = JSON.parse(wsMessageText(data)) as Record<string, unknown>;
        const msgType = String(msg.type ?? "");

        if (msgType === "response.created") {
          if (unstartedRequests > 0) unstartedRequests -= 1;
          const resp = msg.response as Record<string, unknown> | undefined;
          const respId = isString(resp?.id) && resp.id
            ? resp.id
            : `__anon_${++anonResponseSeq}`;
          activeResponseIds.add(respId);
        } else if (msgType === "response.text.delta") {
          const delta = String(msg.delta ?? "");
          if (delta) {
            fullText += delta;
            enqueueEmit(async () => {
              await outputs.emit("chunk", {
                type: "chunk",
                content: delta,
                done: false,
                content_type: "text"
              });
            });
          }
        } else if (msgType === "response.audio.delta") {
          const audioB64 = String(msg.delta ?? "");
          if (audioB64) {
            enqueueEmit(async () => {
              await outputs.emit("chunk", {
                type: "chunk",
                content: audioB64,
                done: false,
                content_type: "audio",
                content_metadata: {
                  format: "pcm16",
                  encoding: "pcm16",
                  sample_rate: 24000,
                  channels: 1
                }
              });
              // Also surface decoded PCM16 on the dedicated `audio` output so
              // the declared handle isn't dead. PCM frames concatenate cleanly
              // in arrival order downstream.
              await outputs.emit("audio", {
                data: new Uint8Array(Buffer.from(audioB64, "base64"))
              });
            });
          }
        } else if (msgType === "response.audio_transcript.delta") {
          const delta = String(msg.delta ?? "");
          if (delta) fullText += delta;
        } else if (msgType === "input_audio_buffer.committed") {
          hasPendingAudio = false;
          // Server VAD commits trigger a response automatically; local commits
          // were already counted when sent.
          if (unacknowledgedLocalCommits > 0) {
            unacknowledgedLocalCommits -= 1;
          } else {
            unstartedRequests += 1;
          }
        } else if (msgType === "input_audio_buffer.cleared") {
          hasPendingAudio = false;
        } else if (msgType === "response.done") {
          const resp = msg.response as Record<string, unknown> | undefined;
          const respId = isString(resp?.id) && resp.id ? resp.id : undefined;
          if (respId && activeResponseIds.has(respId)) {
            activeResponseIds.delete(respId);
          } else if (activeResponseIds.size > 0 && !respId) {
            const firstKey = activeResponseIds.values().next().value;
            if (firstKey !== undefined) activeResponseIds.delete(firstKey);
          } else if (unstartedRequests > 0) {
            unstartedRequests -= 1;
          }
          if (outstandingResponses() === 0 && unacknowledgedLocalCommits > 0) {
            unacknowledgedLocalCommits = 0;
          }
          if (finalizeRequested && outstandingResponses() === 0) {
            resolveAllResponsesDone();
          }
        } else if (msgType === "error") {
          const errMsg =
            (msg.error as Record<string, unknown> | undefined)?.message ??
            "Unknown realtime error";
          if (!consumerDone) {
            fail(new Error(`OpenAI Realtime error: ${errMsg}`));
          }
        }
      } catch (err) {
        if (!consumerDone) {
          fail(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });

    ws.on("error", (err: Error) => {
      if (!consumerDone) fail(err);
    });

    ws.on("close", () => {
      socketClosed = true;
      consumerDone = true;
      resolveClosed();
      stopInput.trigger();
    });

    // Producer: read streaming input and forward to WebSocket
    try {
      const inputIter = inputs.any()[Symbol.asyncIterator]();
      try {
        while (!failure && !socketClosed && !signal?.aborted) {
          const next = await nextInputOrStop(inputIter, stopInput);
          if (next === null || next.done) break;
          const [handle, item] = next.value;
          if (handle === "__control__") continue;
          if (failure || socketClosed || signal?.aborted) break;

          const chunk = item as Record<string, unknown> | string;

          if (isString(chunk)) {
            // Raw base64 audio
            if (chunk && ws.readyState === WS_OPEN) {
              hasPendingAudio = true;
              ws.send(
                JSON.stringify({
                  type: "input_audio_buffer.append",
                  audio: chunk
                })
              );
            }
            continue;
          }

          if (chunk.done) break;

          const contentType = String(chunk.content_type ?? "text");
          if (contentType === "audio") {
            const meta = chunk.content_metadata as
              | Record<string, unknown>
              | undefined;
            const audioB64 = encodeRealtimePcm16Audio(chunk.content, meta, {
              expectedSampleRate: REALTIME_PCM16_SAMPLE_RATE,
              providerLabel: "OpenAI Realtime"
            });
            if (!audioB64) continue;
            if (ws.readyState === WS_OPEN) {
              hasPendingAudio = true;
              ws.send(
                JSON.stringify({
                  type: "input_audio_buffer.append",
                  audio: audioB64
                })
              );
            }
          } else {
            const content = String(chunk.content ?? "");
            if (!content) continue;
            // Text chunk → create conversation item and trigger response
            if (ws.readyState === WS_OPEN) {
              unstartedRequests += 1;
              ws.send(
                JSON.stringify({
                  type: "conversation.item.create",
                  item: {
                    type: "message",
                    role: "user",
                    content: [{ type: "input_text", text: content }]
                  }
                })
              );
              ws.send(JSON.stringify({ type: "response.create" }));
            }
          }
        }
      } finally {
        void Promise.resolve(inputIter.return?.(undefined)).catch(() => {});
      }
      if (failure) throw failure;
      if (signal?.aborted) throw abortError(signal);

      // Commit only when audio was appended and not yet committed; sending an
      // empty commit causes OpenAI Realtime to reject text-only sessions.
      if (hasPendingAudio) {
        if (ws.readyState === WS_OPEN) {
          hasPendingAudio = false;
          unstartedRequests += 1;
          unacknowledgedLocalCommits += 1;
          ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
        } else {
          fail(
            new Error(
              "OpenAI Realtime connection closed before pending audio was committed"
            )
          );
        }
      }

      finalizeRequested = true;
      // Wait for every outstanding response to reach response.done
      if (!failure && outstandingResponses() > 0) {
        if (socketClosed) {
          fail(
            new Error(
              "OpenAI Realtime connection closed before response completed"
            )
          );
        } else {
          let waitTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            const outcome = await Promise.race([
              allResponsesDonePromise.then(() => "done" as const),
              closedPromise.then(() => "closed" as const),
              new Promise<"timeout">((resolve) => {
                waitTimer = setTimeout(() => resolve("timeout"), 10000);
              })
            ]);
            if (!failure && outstandingResponses() > 0) {
              if (outcome === "timeout") {
                fail(
                  new Error(
                    "OpenAI Realtime timed out waiting for response completion"
                  )
                );
              } else {
                fail(
                  new Error(
                    "OpenAI Realtime connection closed before response completed"
                  )
                );
              }
            }
          } finally {
            clearTimeout(waitTimer);
          }
        }
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      consumerDone = true;
      if (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING) {
        ws.close();
      }
    }

    await emitQueue;
    if (failure) throw failure;

    // Emit final done chunks
    await outputs.emit("chunk", {
      type: "chunk",
      content: "",
      done: true,
      content_type: "text"
    });
    await outputs.emit("text", fullText);
  }
}

// ---------------------------------------------------------------------------
// 10. RealtimeTranscription
// ---------------------------------------------------------------------------
export class RealtimeTranscriptionNode extends BaseNode {
  static readonly nodeType = "openai.agents.RealtimeTranscription";
  static readonly title = "Realtime Transcription";
  static readonly inlineFields: string[] = [];
  static readonly inputFields = ["chunk"];
  static readonly description =
    "Realtime speech-to-text over OpenAI's WebSocket Realtime API, streaming audio chunks in and transcription results out as they arrive.\n" +
    "    audio, transcription, stt, streaming, realtime, websocket, openai";
  static readonly metadataOutputTypes = {
    text: "str",
    chunk: "chunk"
  };
  static readonly requiredSettings = ["OPENAI_API_KEY"];
  static readonly isStreamingInput = true;

  @prop({
    type: "enum",
    default: "gpt-4o-mini-realtime-preview",
    title: "Model",
    description: "The realtime model to use.",
    values: ["gpt-4o-realtime-preview", "gpt-4o-mini-realtime-preview"]
  })
  declare model: string;

  @prop({
    type: "chunk",
    default: {
      type: "chunk",
      node_id: null,
      thread_id: null,
      workflow_id: null,
      content_type: "audio",
      content: "",
      content_metadata: {},
      done: false,
      thinking: false
    },
    title: "Chunk",
    description: "Audio chunk input stream (base64-encoded PCM16 audio)."
  })
  declare chunk: Chunk;

  @prop({
    type: "str",
    default: "",
    title: "System",
    description: "System instructions (optional)"
  })
  declare system: string;

  @prop({
    type: "float",
    default: 0.8,
    title: "Temperature",
    description: "Decoding temperature"
  })
  declare temperature: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs,
    context?: ProcessingContext
  ): Promise<void> {
    const model = this.model;
    const temperature = this.temperature;

    const signal = context?.signal;
    if (signal?.aborted) throw abortError(signal);

    const ws = await openOpenAISocket({ endpoint: "realtime", model }, context);
    await waitForSocketOpen(ws, signal);

    // Configure session for transcription only (no audio output)
    ws.send(
      JSON.stringify({
        type: "session.update",
        session: {
          modalities: ["text"],
          instructions: this.system || undefined,
          input_audio_format: "pcm16",
          input_audio_transcription: { model: "gpt-4o-mini-transcribe" },
          turn_detection: {
            type: "server_vad",
            silence_duration_ms: 500
          },
          temperature
        }
      })
    );

    // Consumer: listen for transcription events
    let fullText = "";
    let consumerDone = false;
    let socketClosed = false;
    let failure: Error | null = null;
    let hasPendingAudio = false;
    let pendingTranscriptions = 0;
    let unacknowledgedCommits = 0;
    let resolveLastTranscript!: () => void;
    const lastTranscriptPromise = new Promise<void>((resolve) => {
      resolveLastTranscript = resolve;
    });
    let resolveClosed!: () => void;
    const closedPromise = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const stopInput = new StopSignal();
    let finalizeRequested = false;
    const fail = (err: Error): void => {
      failure ??= err;
      resolveClosed();
      stopInput.trigger();
    };
    const onAbort = (): void => {
      fail(abortError(signal!));
      if (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING) {
        ws.close();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    // Emits run sequentially so transcript chunks settle in order before the
    // final done chunk and full text.
    let emitQueue = Promise.resolve();
    const enqueueEmit = (fn: () => Promise<void>): void => {
      emitQueue = emitQueue.then(fn).catch((err: unknown) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
    };

    ws.on("message", (data: Buffer | Uint8Array | string) => {
      try {
        const msg = JSON.parse(wsMessageText(data)) as Record<string, unknown>;
        const msgType = String(msg.type ?? "");

        if (
          msgType === "conversation.item.input_audio_transcription.completed"
        ) {
          if (pendingTranscriptions > 0) pendingTranscriptions -= 1;
          if (pendingTranscriptions === 0 && unacknowledgedCommits > 0) {
            unacknowledgedCommits = 0;
          }
          const text = String(msg.transcript ?? "");
          if (text) {
            fullText += (fullText ? " " : "") + text;
            enqueueEmit(async () => {
              await outputs.emit("chunk", {
                type: "chunk",
                content: text,
                done: false,
                content_type: "text"
              });
            });
          }
          if (finalizeRequested && pendingTranscriptions === 0) {
            resolveLastTranscript();
          }
        } else if (
          msgType === "conversation.item.input_audio_transcription.failed"
        ) {
          const errMsg =
            (msg.error as Record<string, unknown> | undefined)?.message ??
            "Transcription failed";
          if (!consumerDone) {
            fail(new Error(`OpenAI Realtime transcription error: ${errMsg}`));
          }
        } else if (msgType === "input_audio_buffer.committed") {
          hasPendingAudio = false;
          if (unacknowledgedCommits > 0) {
            unacknowledgedCommits -= 1;
          } else {
            pendingTranscriptions += 1;
          }
        } else if (msgType === "input_audio_buffer.cleared") {
          hasPendingAudio = false;
        } else if (msgType === "response.done") {
          if (finalizeRequested && pendingTranscriptions === 0) {
            resolveLastTranscript();
          }
        } else if (msgType === "error") {
          const errMsg =
            (msg.error as Record<string, unknown> | undefined)?.message ??
            "Unknown realtime error";
          if (!consumerDone) {
            fail(new Error(`OpenAI Realtime error: ${errMsg}`));
          }
        }
      } catch (err) {
        if (!consumerDone) {
          fail(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });

    ws.on("error", (err: Error) => {
      if (!consumerDone) fail(err);
    });

    ws.on("close", () => {
      socketClosed = true;
      consumerDone = true;
      resolveClosed();
      stopInput.trigger();
    });

    // Producer: read streaming audio input and forward to WebSocket
    try {
      const inputIter = inputs.any()[Symbol.asyncIterator]();
      try {
        while (!failure && !socketClosed && !signal?.aborted) {
          const next = await nextInputOrStop(inputIter, stopInput);
          if (next === null || next.done) break;
          const [handle, item] = next.value;
          if (handle === "__control__") continue;
          if (failure || socketClosed || signal?.aborted) break;

          const chunk = item as Record<string, unknown> | string;
          let audioB64: string;
          let done = false;

          if (isString(chunk)) {
            audioB64 = chunk;
          } else {
            if (chunk.content_type && chunk.content_type !== "audio") continue;
            done = Boolean(chunk.done ?? false);
            if (done) break;
            const meta = chunk.content_metadata as
              | Record<string, unknown>
              | undefined;
            audioB64 = encodeRealtimePcm16Audio(chunk.content, meta, {
              expectedSampleRate: REALTIME_PCM16_SAMPLE_RATE,
              providerLabel: "OpenAI Realtime Transcription"
            });
          }

          if (done) break;
          if (!audioB64) continue;

          if (ws.readyState === WS_OPEN) {
            hasPendingAudio = true;
            ws.send(
              JSON.stringify({
                type: "input_audio_buffer.append",
                audio: audioB64
              })
            );
          }
        }
      } finally {
        void Promise.resolve(inputIter.return?.(undefined)).catch(() => {});
      }
      if (failure) throw failure;
      if (signal?.aborted) throw abortError(signal);

      // Commit remaining audio only when uncommitted audio was appended.
      // Track the final commit independently so an earlier segment completing
      // cannot prematurely satisfy the final wait.
      finalizeRequested = true;
      if (hasPendingAudio) {
        if (ws.readyState === WS_OPEN) {
          hasPendingAudio = false;
          pendingTranscriptions += 1;
          unacknowledgedCommits += 1;
          ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
        } else {
          fail(
            new Error(
              "OpenAI Realtime transcription connection closed before pending audio was committed"
            )
          );
        }
      }

      // Wait for all committed segments to produce transcripts
      if (!failure && pendingTranscriptions > 0) {
        if (socketClosed) {
          fail(
            new Error(
              "OpenAI Realtime transcription connection closed before final transcript completed"
            )
          );
        } else {
          let waitTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            const outcome = await Promise.race([
              lastTranscriptPromise.then(() => "done" as const),
              closedPromise.then(() => "closed" as const),
              new Promise<"timeout">((resolve) => {
                waitTimer = setTimeout(() => resolve("timeout"), 5000);
              })
            ]);
            if (!failure && pendingTranscriptions > 0) {
              if (outcome === "timeout") {
                fail(
                  new Error(
                    "OpenAI Realtime transcription timed out waiting for final transcript"
                  )
                );
              } else {
                fail(
                  new Error(
                    "OpenAI Realtime transcription connection closed before final transcript completed"
                  )
                );
              }
            }
          } finally {
            clearTimeout(waitTimer);
          }
        }
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      consumerDone = true;
      if (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING) {
        ws.close();
      }
    }

    await emitQueue;
    if (failure) throw failure;

    // Emit final done chunk and full text
    await outputs.emit("chunk", {
      type: "chunk",
      content: "",
      done: true,
      content_type: "text"
    });
    await outputs.emit("text", fullText);
  }
}

// ---------------------------------------------------------------------------
// 11. LiveAgent (GPT-Live)
// ---------------------------------------------------------------------------
export const LIVE_SESSIONS_URL = "wss://api.openai.com/v1/live/sessions";
const LIVE_SAMPLE_RATE = 24000;
/** 100 ms of PCM16 mono silence at 24 kHz. */
const LIVE_SILENCE_FRAME = Buffer.alloc((LIVE_SAMPLE_RATE / 10) * 2).toString(
  "base64"
);
const LIVE_SILENCE_INTERVAL_MS = 100;
/** Quiet time after input ends before the session is closed. */
const LIVE_IDLE_CLOSE_MS = 3000;
/** Upper bound on the drain phase after input ends. */
const LIVE_MAX_DRAIN_MS = 120_000;
/** The API docs recommend waiting up to 15 s for `session.closed`. */
const LIVE_CLOSE_TIMEOUT_MS = 15_000;
const LIVE_RESPONSE_TERMINAL_EVENTS = new Set([
  "response.completed",
  "response.failed",
  "response.incomplete",
  "response.cancelled"
]);

export class LiveAgentNode extends BaseNode {
  static readonly nodeType = "openai.agents.LiveAgent";
  static readonly body = "content_card";
  static readonly title = "Live Agent";
  static readonly description =
    "Full-duplex voice agent over OpenAI's GPT-Live WebSocket API. Streams microphone audio in and spoken audio plus transcripts out, delegating lookups and reasoning to a Responses backend model.\n" +
    "    live, gpt-live, realtime, voice, streaming, openai, audio-input, audio-output, websocket";
  static readonly metadataOutputTypes = {
    chunk: "chunk",
    audio: "audio",
    text: "str",
    input_transcript: "str"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["instructions", "chunk"];
  static readonly requiredSettings = ["OPENAI_API_KEY"];
  static readonly isStreamingInput = true;

  @prop({
    type: "enum",
    default: "gpt-live-1",
    title: "Model",
    values: ["gpt-live-1"]
  })
  declare model: string;

  @prop({
    type: "str",
    default:
      "Be concise. Delegate requests needing current information or lookups to the backend.",
    title: "Instructions",
    description:
      "Conversation instructions for the voice model: style, and when to delegate to the backend"
  })
  declare instructions: string;

  @prop({
    type: "chunk",
    default: {
      type: "chunk",
      node_id: null,
      thread_id: null,
      workflow_id: null,
      content_type: "audio",
      content: "",
      content_metadata: {},
      done: false,
      thinking: false
    },
    title: "Chunk",
    description:
      "Streaming input. Audio chunks are base64 mono PCM16 at 24 kHz. Text chunks are queued for the backend as user messages."
  })
  declare chunk: Chunk;

  @prop({
    type: "enum",
    default: "marin",
    title: "Voice",
    description: "The voice for spoken output. Fixed for the session.",
    values: [
      "marin",
      "cedar",
      "alloy",
      "ash",
      "ballad",
      "coral",
      "echo",
      "sage",
      "shimmer",
      "verse",
      "quartz",
      "ripple",
      "vesper",
      "willow",
      "stone",
      "gleam",
      "meridian",
      "bossa",
      "tempo",
      "beacon",
      "delta",
      "cinder"
    ]
  })
  declare voice: string;

  @prop({
    type: "str",
    default: "gpt-5.6-luna",
    title: "Backend Model",
    description: "Responses model that handles delegated reasoning and tools"
  })
  declare backend_model: string;

  @prop({
    type: "str",
    default: "",
    title: "Backend Instructions",
    description:
      "Prompt for the backend model: task rules and how to return results"
  })
  declare backend_instructions: string;

  @prop({
    type: "bool",
    default: true,
    title: "Web Search",
    description: "Let the backend model search the web"
  })
  declare web_search: boolean;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs,
    context?: ProcessingContext
  ): Promise<void> {
    const backendModel = this.backend_model.trim();
    if (!backendModel) {
      throw new Error("Backend Model is required for GPT-Live delegation");
    }
    const responses: Record<string, unknown> = { model: backendModel };
    if (this.backend_instructions.trim()) {
      responses.instructions = this.backend_instructions;
    }
    if (this.web_search) {
      responses.tools = [{ type: "web_search" }];
      responses.tool_choice = "auto";
    }

    const signal = context?.signal;
    if (signal?.aborted) throw abortError(signal);

    const ws = await openOpenAISocket({ endpoint: "live" }, context);
    if (signal?.aborted) {
      closeSocketSafely(ws);
      throw abortError(signal);
    }
    const send = (event: Record<string, unknown>): void => {
      if (ws.readyState === WS_OPEN) ws.send(JSON.stringify(event));
    };

    let outputText = "";
    let inputText = "";
    const outputAudio: Buffer[] = [];
    let lastActivity: number;
    const openDelegations = new Set<string>();
    let started = false;
    let ended = false;
    let finalized = false;
    let failure: Error | null = null;

    let resolveStarted!: () => void;
    let resolveEnded!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    // Settles on session.closed, socket close, or a fatal error.
    const endedPromise = new Promise<void>((resolve) => {
      resolveEnded = resolve;
    });
    const stopInput = new StopSignal();
    const markEnded = (): void => {
      ended = true;
      resolveEnded();
      stopInput.trigger();
    };
    const fail = (err: Error): void => {
      failure ??= err;
      resolveStarted();
      markEnded();
    };
    const onAbort = (): void => {
      fail(abortError(signal!));
      if (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING) {
        ws.close();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const sendSessionStart = (): void => {
      send({
        type: "session.start",
        event_id: "event_start",
        session: {
          model: this.model,
          instructions: this.instructions || undefined,
          audio: {
            format: { type: "audio/pcm", rate: LIVE_SAMPLE_RATE },
            output: { voice: this.voice }
          },
          delegation: { type: "responses", responses }
        }
      });
    };
    if (ws.readyState === WS_OPEN) {
      sendSessionStart();
    } else {
      ws.on("open", sendSessionStart);
    }

    // Emits run sequentially so chunk order matches arrival order.
    let emitQueue = Promise.resolve();
    const enqueueEmit = (fn: () => Promise<void>): void => {
      emitQueue = emitQueue.then(fn).catch((err: unknown) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
    };

    ws.on("message", (data: Buffer | Uint8Array | string) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(wsMessageText(data)) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = String(msg.type ?? "");

      if (type === "session.started") {
        started = true;
        resolveStarted();
      } else if (type === "session.output_audio.delta") {
        const audioB64 = String(msg.delta ?? "");
        if (!audioB64) return;
        lastActivity = Date.now();
        outputAudio.push(Buffer.from(audioB64, "base64"));
        enqueueEmit(async () => {
          await outputs.emit("chunk", {
            type: "chunk",
            content: audioB64,
            done: false,
            content_type: "audio",
            content_metadata: {
              format: "pcm16le",
              encoding: "pcm16le",
              sample_rate: LIVE_SAMPLE_RATE,
              channels: 1
            }
          });
        });
      } else if (type === "session.output_transcript.delta") {
        const delta = String(msg.delta ?? "");
        if (!delta) return;
        lastActivity = Date.now();
        outputText += delta;
        enqueueEmit(async () => {
          await outputs.emit("chunk", {
            type: "chunk",
            content: delta,
            done: false,
            content_type: "text"
          });
        });
      } else if (type === "session.input_transcript.delta") {
        inputText += String(msg.delta ?? "");
        lastActivity = Date.now();
      } else if (type === "session.delegation.created") {
        const delegation = msg.delegation as
          | Record<string, unknown>
          | undefined;
        if (delegation?.id) openDelegations.add(String(delegation.id));
        lastActivity = Date.now();
      } else if (type === "response.event") {
        lastActivity = Date.now();
        const nested = msg.event as Record<string, unknown> | undefined;
        if (LIVE_RESPONSE_TERMINAL_EVENTS.has(String(nested?.type ?? ""))) {
          openDelegations.delete(String(msg.delegation_id ?? ""));
        }
      } else if (type === "session.closed") {
        finalized = true;
        markEnded();
      } else if (type === "error") {
        const error = msg.error as Record<string, unknown> | undefined;
        const message = String(error?.message ?? "Unknown GPT-Live error");
        // Before startup every error is fatal. Afterwards, moderation and
        // rejected commands are reported without ending the session.
        if (!started) {
          fail(new Error(`OpenAI GPT-Live error: ${message}`));
        } else {
          log.warn(`OpenAI GPT-Live error: ${message}`);
        }
      }
    });

    ws.on("error", (err: Error) => fail(err));
    ws.on("close", () => {
      if (!started) {
        fail(new Error("GPT-Live connection closed before session.started"));
      }
      markEnded();
    });

    let silenceTimer: ReturnType<typeof setInterval> | undefined;
    try {
      await startedPromise;
      if (failure) throw failure;
      if (signal?.aborted) throw abortError(signal);

      const inputIter = inputs.any()[Symbol.asyncIterator]();
      try {
        while (!failure && !ended && !signal?.aborted) {
          const next = await nextInputOrStop(inputIter, stopInput);
          if (next === null || next.done) break;
          const [handle, item] = next.value;
          if (handle === "__control__") continue;
          if (failure || ended || signal?.aborted) break;

          if (isString(item)) {
            if (item) send({ type: "session.input_audio.append", audio: item });
            continue;
          }

          const chunk = item as Record<string, unknown>;
          if (chunk.done) break;

          if (String(chunk.content_type ?? "text") === "audio") {
            const meta = chunk.content_metadata as
              | Record<string, unknown>
              | undefined;
            const audioB64 = encodeRealtimePcm16Audio(chunk.content, meta, {
              expectedSampleRate: LIVE_SAMPLE_RATE,
              providerLabel: "GPT-Live"
            });
            if (!audioB64) continue;
            send({ type: "session.input_audio.append", audio: audioB64 });
          } else {
            const content = String(chunk.content ?? "");
            if (!content) continue;
            send({
              type: "response.item.create",
              item: {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: content }]
              }
            });
            send({ type: "response.create" });
          }
        }
      } finally {
        void Promise.resolve(inputIter.return?.(undefined)).catch(() => {});
      }
      if (failure) throw failure;
      if (signal?.aborted) throw abortError(signal);

      // Input has ended, but the reply may still be in progress. The session
      // timeline advances with input audio, so keep sending silence until
      // the model and its delegations go quiet, then close gracefully.
      lastActivity = Date.now();
      silenceTimer = setInterval(() => {
        send({
          type: "session.input_audio.append",
          audio: LIVE_SILENCE_FRAME
        });
      }, LIVE_SILENCE_INTERVAL_MS);
      const drainStart = Date.now();
      while (
        !failure &&
        !ended &&
        !signal?.aborted &&
        ws.readyState === WS_OPEN &&
        Date.now() - drainStart < LIVE_MAX_DRAIN_MS &&
        (openDelegations.size > 0 ||
          Date.now() - lastActivity < LIVE_IDLE_CLOSE_MS)
      ) {
        await new Promise((resolve) =>
          setTimeout(resolve, LIVE_SILENCE_INTERVAL_MS)
        );
      }
      clearInterval(silenceTimer);
      silenceTimer = undefined;

      if (!ended && ws.readyState === WS_OPEN) {
        send({ type: "session.close" });
        let closeTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          endedPromise,
          new Promise<void>((resolve) => {
            closeTimer = setTimeout(resolve, LIVE_CLOSE_TIMEOUT_MS);
          })
        ]);
        clearTimeout(closeTimer);
        if (!finalized) {
          log.warn(
            "GPT-Live session.closed was not received; final usage is unconfirmed"
          );
        }
      }
      await emitQueue;
      if (failure) throw failure;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (silenceTimer) clearInterval(silenceTimer);
      if (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING) {
        ws.close();
      }
    }

    await outputs.emit("chunk", {
      type: "chunk",
      content: "",
      done: true,
      content_type: "text"
    });
    if (outputAudio.length > 0) {
      const pcm = Buffer.concat(outputAudio);
      const wav = encodeWav(pcm, LIVE_SAMPLE_RATE, 1, 16);
      await outputs.emit("audio", {
        type: "audio",
        data: Buffer.from(wav).toString("base64"),
        content_type: "audio/wav"
      });
    }
    await outputs.emit("text", outputText);
    await outputs.emit("input_transcript", inputText);
  }
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
export const OPENAI_NODES = tagAsServer([
  EmbeddingNode,
  WebSearchNode,
  ModerationNode,
  CreateImageNode,
  EditImageNode,
  ImageVariationNode,
  TextToSpeechNode,
  TranslateNode,
  TranscribeNode,
  RealtimeAgentNode,
  RealtimeTranscriptionNode,
  LiveAgentNode
]);
