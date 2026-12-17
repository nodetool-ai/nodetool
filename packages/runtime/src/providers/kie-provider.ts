/**
 * Kie.ai Provider — wraps the Kie.ai API to expose image, video, audio, and
 * chat generation through the standard BaseProvider interface.
 *
 * Media model lists are loaded from the kie-manifest.json shipped by
 * @nodetool-ai/kie-nodes. Chat models use Kie.ai's model-specific chat
 * endpoints and reuse the existing OpenAI/Anthropic provider implementations
 * where their APIs are wire-compatible.
 */

import { recordGenerationReceipt } from "../generation-receipt.js";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import {
  BaseProvider,
  type EndpointCallRequest,
  type EndpointCallResult,
  type MediaUpload,
  type ProviderCapability
} from "./base-provider.js";
import { safeFetch } from "./safe-url.js";
import { isString } from "@nodetool-ai/protocol";
import { createLogger } from "@nodetool-ai/config";
import type {
  EncodedAudioResult,
  ExtendVideoParams,
  ImageModel,
  ImageToImageParams,
  InpaintingParams,
  ImageToVideoParams,
  LanguageModel,
  Message,
  MusicCoverParams,
  MusicExtendParams,
  MusicInpaintParams,
  MusicModel,
  MusicSourceParams,
  MusicTask,
  ProviderStreamItem,
  TextToImageParams,
  TextToMusicParams,
  TextToVideoParams,
  TTSModel,
  UpscaleVideoParams,
  VideoModel
} from "./types.js";
import type { ReferenceToVideoInputs, ReferenceToVideoParams } from "./types.js";
import {
  loadVideoModels,
  loadImageModels,
  loadMusicModels,
  loadTTSModels,
  getModelImageInputs,
  getModelMediaInputs,
  getModelReferenceInputs,
  getModelInputFields,
  getManifestNodeMeta,
  selectPrimaryImageInput,
  selectMaskImageInput,
  selectEndFrameInput,
  endFrameUnsupportedError,
  type ModelInputField
} from "./manifest-models.js";
import { validateReferenceInputs } from "./manifest-models.js";
import { registerWebhookWait } from "./kie-webhook-registry.js";
import {
  KIE_API_BASE,
  KIE_MANIFEST_PATH,
  KIE_MANIFEST_PKG,
  KIE_SUNO_CALLBACK,
  KIE_UPLOAD_URL,
  callKieEndpoint,
  checkKieStatus,
  downloadKieMedia,
  fetchKieTaskCredits,
  getWebhookBaseUrl,
  kieHeaders,
  kieWebhookCallbackUrl,
  uploadKieMedia
} from "./kie-endpoint.js";
import { sniffAudioMime } from "./audio-mime.js";
import {
  buildManifestSpeechInput,
  isElevenLabsModelId,
  resellerVoiceList
} from "./tts-voice.js";
import { probeDurationSec } from "../media/probe.js";
import { detectImageMime, extForImageMime } from "./image-mime.js";
import { sniffMediaMime } from "./media-mime.js";
import { OpenAIProvider } from "./openai-provider.js";
import { AnthropicProvider } from "./anthropic-provider.js";
import {
  extractResponsesText,
  extractResponsesToolCalls,
  messagesToResponsesInput,
  responseToolChoice,
  responseTools,
  responseUsage,
  streamResponsesEvents
} from "./responses-api.js";

const log = createLogger("nodetool.runtime.providers.kie");

/**
 * Suno endpoints that edit an uploaded song, by KIE model id, and the music
 * task each performs. Their fields come from the KIE manifest
 * (`kie-codegen/src/configs/audio.ts`, read from docs.kie.ai).
 */
const KIE_MUSIC_EDIT_MODELS: Readonly<Record<string, MusicTask>> = {
  "upload-and-cover-audio": "music_cover",
  "upload-and-extend-audio": "music_extend",
  "add-vocals": "music_inpaint",
  "add-instrumental": "music_inpaint"
};

const KIE_MUSIC_EDIT_NAMES: Readonly<Record<string, string>> = {
  "upload-and-cover-audio": "Suno Cover (upload)",
  "upload-and-extend-audio": "Suno Extend (upload)",
  "add-vocals": "Suno Add Vocals",
  "add-instrumental": "Suno Add Instrumental"
};

export { kieEnvelopeError } from "./kie-endpoint.js";

function combineSignals(signal: AbortSignal | undefined, timeout: AbortSignal | undefined): AbortSignal | undefined {
  if (!signal) return timeout;
  if (!timeout) return signal;
  return AbortSignal.any([signal, timeout]);
}

type KieChatApi = "openai" | "anthropic" | "responses";

interface KieChatModel {
  id: string;
  name: string;
  api: KieChatApi;
  basePath: string;
}

// Mirrors the "Chat Models" section of docs.kie.ai/llms.txt. Each entry's
// basePath is the model's documented endpoint prefix: the Claude models share
// /claude/v1/messages, the GPT, Grok, Kimi and DeepSeek models post to a
// /responses endpoint, and every Gemini (plus GPT 5.2) endpoint is OpenAI
// chat-completions with the model pinned by the path.
const KIE_CHAT_MODELS: KieChatModel[] = [
  {
    id: "gpt-6-sol",
    name: "GPT 6 Sol",
    api: "responses",
    basePath: "/codex/v1"
  },
  {
    id: "gpt-6-astra",
    name: "GPT 6 Astra",
    api: "responses",
    basePath: "/codex/v1"
  },
  {
    id: "gpt-6-luna",
    name: "GPT 6 Luna",
    api: "responses",
    basePath: "/codex/v1"
  },
  {
    id: "gpt-5-6-sol",
    name: "GPT 5.6 Sol",
    api: "responses",
    basePath: "/codex/v1"
  },
  {
    id: "gpt-5-6-terra",
    name: "GPT 5.6 Terra",
    api: "responses",
    basePath: "/codex/v1"
  },
  {
    id: "gpt-5-6-luna",
    name: "GPT 5.6 Luna",
    api: "responses",
    basePath: "/codex/v1"
  },
  {
    id: "gpt-5-5",
    name: "GPT 5.5",
    api: "responses",
    basePath: "/codex/v1"
  },
  {
    id: "gpt-5-4",
    name: "GPT 5.4",
    api: "responses",
    basePath: "/codex/v1"
  },
  {
    id: "gpt-5.1-codex",
    name: "GPT Codex",
    api: "responses",
    basePath: "/api/v1"
  },
  {
    id: "gpt-5-2",
    name: "GPT 5.2",
    api: "openai",
    basePath: "/gpt-5-2/v1"
  },
  {
    id: "claude-opus-5",
    name: "Claude Opus 5",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-sonnet-5",
    name: "Claude Sonnet 5",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-fable-5",
    name: "Claude Fable 5",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-opus-4-8",
    name: "Claude Opus 4.8",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-opus-4-7",
    name: "Claude Opus 4.7",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-opus-4-6",
    name: "Claude Opus 4.6",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-opus-4-5",
    name: "Claude Opus 4.5",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "claude-haiku-4-5",
    name: "Claude Haiku 4.5",
    api: "anthropic",
    basePath: "/claude"
  },
  {
    id: "grok-4-7",
    name: "Grok 4.7",
    api: "responses",
    basePath: "/grok/v1"
  },
  {
    id: "grok-4-6",
    name: "Grok 4.6",
    api: "responses",
    basePath: "/grok/v1"
  },
  {
    id: "grok-4-5",
    name: "Grok 4.5",
    api: "responses",
    basePath: "/grok/v1"
  },
  {
    id: "grok-4-3",
    name: "Grok 4.3",
    api: "responses",
    basePath: "/grok/v1"
  },
  {
    id: "kimi-k3",
    name: "Kimi K3",
    api: "responses",
    basePath: "/openai/v1"
  },
  {
    id: "deepseek-v4-1-flash",
    name: "DeepSeek V4.1 Flash",
    api: "responses",
    basePath: "/openai/v1"
  },
  {
    id: "gemini-3.1-pro",
    name: "Gemini 3.1 Pro",
    api: "openai",
    basePath: "/gemini-3.1-pro/v1"
  },
  {
    id: "gemini-3-pro",
    name: "Gemini 3 Pro",
    api: "openai",
    basePath: "/gemini-3-pro/v1"
  },
  {
    id: "gemini-3-8-flash",
    name: "Gemini 3.8 Flash",
    api: "openai",
    basePath: "/gemini-3-8-flash-openai/v1"
  },
  {
    id: "gemini-3-7-flash",
    name: "Gemini 3.7 Flash",
    api: "openai",
    basePath: "/gemini-3-7-flash-openai/v1"
  },
  {
    id: "gemini-3-6-flash",
    name: "Gemini 3.6 Flash",
    api: "openai",
    basePath: "/gemini-3-6-flash-openai/v1"
  },
  {
    id: "gemini-3-5-flash",
    name: "Gemini 3.5 Flash",
    api: "openai",
    basePath: "/gemini-3-5-flash-openai/v1"
  },
  {
    id: "gemini-3-flash",
    name: "Gemini 3 Flash",
    api: "openai",
    basePath: "/gemini-3-flash/v1"
  },
  {
    id: "gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    api: "openai",
    basePath: "/gemini-2.5-pro/v1"
  },
  {
    id: "gemini-2.5-flash",
    name: "Gemini 2.5 Flash",
    api: "openai",
    basePath: "/gemini-2.5-flash/v1"
  }
];

function chatModel(model: string): KieChatModel | undefined {
  return KIE_CHAT_MODELS.find((m) => m.id === model);
}

/** Resolve the abort reason as an Error (mirrors the gemini provider). */
function abortError(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new Error("Aborted");
}

/** Sleep that rejects promptly when `signal` aborts instead of running full. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Decode a `createTask` body into the task id it announces. */
export function decodeKieTaskSubmission(data: Record<string, unknown>): string {
  checkKieStatus(data);
  const taskId = (data.data as Record<string, unknown>)?.taskId;
  if (!isString(taskId) || taskId.length === 0) {
    throw new Error(`No taskId in Kie response: ${JSON.stringify(data)}`);
  }
  return taskId;
}

/** Decode a `recordInfo` body into the job state the poller branches on. */
export function decodeKieRecordInfo(data: Record<string, unknown>): {
  state: string;
  failMsg: string;
} {
  checkKieStatus(data);
  const payload = (data.data as Record<string, unknown>) ?? {};
  const state = payload.state;
  if (!isString(state) || state.length === 0) {
    throw new Error(`No state in Kie recordInfo: ${JSON.stringify(data)}`);
  }
  return { state, failMsg: isString(payload.failMsg) ? payload.failMsg : "" };
}

/**
 * Decode the result URLs out of a finished `recordInfo` body. KIE nests them
 * as a JSON *string* under `data.resultJson`, so this is two decodes.
 */
export function decodeKieResultUrls(data: Record<string, unknown>): string[] {
  checkKieStatus(data);
  const resultJsonStr = (data.data as Record<string, unknown>)?.resultJson;
  if (!isString(resultJsonStr)) {
    throw new Error("No resultJson in Kie response");
  }
  let resultData: Record<string, unknown>;
  try {
    resultData = JSON.parse(resultJsonStr) as Record<string, unknown>;
  } catch {
    throw new Error("Kie resultJson is not JSON");
  }
  const resultUrls = resultData.resultUrls;
  if (!Array.isArray(resultUrls) || resultUrls.length === 0) {
    throw new Error("No resultUrls in Kie resultJson");
  }
  return resultUrls.filter(isString);
}

/**
 * Parse a KIE JSON response defensively: a gateway 502 returns an HTML page, not
 * JSON, so read the text and surface a "Kie <label> failed: <status> …" error
 * with a body snippet rather than a bare SyntaxError. Applies the HTTP-200 error
 * envelope check ({@link checkKieStatus}) on every parsed body.
 */
async function parseKieJson(
  res: Response,
  label: string
): Promise<Record<string, unknown>> {
  const text = await res.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(
      `Kie ${label} failed: ${res.status} ${text.slice(0, 200)}`
    );
  }
  if (data.code !== undefined) checkKieStatus(data);
  return data;
}

/** Parse an "a:b" aspect ratio string into its numeric value, or undefined. */
function aspectToNumber(ratio: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(ratio.trim());
  if (!m) return undefined;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || h === 0) return undefined;
  return w / h;
}

/** Choose the declared enum aspect ratio closest to a target numeric ratio. */
function nearestAspect(
  enumValues: string[],
  target: number
): string | undefined {
  let best: { value: string; diff: number } | undefined;
  for (const value of enumValues) {
    const n = aspectToNumber(value);
    if (n === undefined) continue;
    const diff = Math.abs(n - target);
    if (!best || diff < best.diff) best = { value, diff };
  }
  return best?.value ?? enumValues[0];
}

/**
 * Coerce a requested duration (seconds) to the model's declared `duration`
 * field type: snap to the nearest allowed enum value (sent as the enum's own
 * value type — the manifest enums are strings), round to an int, or pass a
 * float through. Returns undefined when the model declares no duration field.
 */
function coerceDuration(
  field: ModelInputField | undefined,
  seconds: number
): string | number | undefined {
  if (!field) return undefined;
  if (field.type === "enum" && field.enumValues && field.enumValues.length > 0) {
    let best: { value: string; diff: number } | undefined;
    for (const value of field.enumValues) {
      const n = Number(value);
      if (!Number.isFinite(n)) continue;
      const diff = Math.abs(n - seconds);
      if (!best || diff < best.diff) best = { value, diff };
    }
    return best?.value ?? field.enumValues[0];
  }
  if (field.type === "float") return seconds;
  // int and any other numeric type: send a rounded integer.
  return Math.round(seconds);
}

/**
 * A field's default usable as an input value: the declared default when it's
 * meaningful (not an empty string), otherwise the first enum option. KIE's
 * required `model` field ships with an empty default, so the first declared
 * version is used.
 */
/**
 * HOLDOUT (anti-slop/no-unknown-returns): the value comes straight from the
 * manifest's `default`, which `ModelInputField` declares `unknown`; naming the
 * result means typing the manifest decoder in `manifest-models.ts`.
 */
function defaultForField(field: ModelInputField): unknown {
  const d = field.default;
  if (d !== undefined && !(isString(d) && d === "")) return d;
  if (field.enumValues && field.enumValues.length > 0) return field.enumValues[0];
  return undefined;
}

/**
 * Upload raw image bytes to KIE's file store and return the hosted URL. Sniffs
 * the container from the magic bytes so the upload carries the right mime and
 * extension (KIE rejects a JPEG announced as PNG).
 */
async function uploadImageBytes(
  apiKey: string,
  bytes: Uint8Array,
  signal?: AbortSignal
): Promise<string> {
  const mime = detectImageMime(bytes);
  const ext = extForImageMime(mime) ?? "png";
  const fileName = `upload-${Date.now()}.${ext}`;
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), fileName);
  form.append("uploadPath", "images/user-uploads");
  form.append("fileName", fileName);
  const res = await fetch(KIE_UPLOAD_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal
  });
  const data = await parseKieJson(res, "upload");
  if (!res.ok || !data.success) {
    throw new Error(`Kie upload failed: ${res.status} ${JSON.stringify(data)}`);
  }
  const downloadUrl = (data.data as Record<string, unknown>)
    ?.downloadUrl as string;
  if (!downloadUrl) {
    throw new Error(`No downloadUrl in Kie upload response`);
  }
  return downloadUrl;
}

async function uploadMediaBytes(
  apiKey: string,
  bytes: Uint8Array,
  signal: AbortSignal | undefined,
  kind: "image" | "video"
): Promise<string> {
  const mime = sniffMediaMime(bytes, kind === "image" ? "image/png" : "video/mp4");
  const ext = kind === "image" ? (extForImageMime(mime) ?? "png") : "mp4";
  const fileName = `upload-${Date.now()}.${ext}`;
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), fileName);
  form.append("uploadPath", kind === "image" ? "images/user-uploads" : "videos/user-uploads");
  form.append("fileName", fileName);
  const res = await fetch(KIE_UPLOAD_URL, { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal });
  const data = await parseKieJson(res, "upload");
  if (!res.ok || !data.success) throw new Error(`Kie upload failed: ${res.status} ${JSON.stringify(data)}`);
  const downloadUrl = (data.data as Record<string, unknown>)?.downloadUrl;
  if (typeof downloadUrl !== "string" || !downloadUrl) throw new Error("No downloadUrl in Kie upload response");
  return downloadUrl;
}

async function submitTask(
  apiKey: string,
  model: string,
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<string> {
  const res = await fetch(`${KIE_API_BASE}/api/v1/jobs/createTask`, {
    method: "POST",
    headers: kieHeaders(apiKey),
    body: JSON.stringify({ model, input }),
    signal
  });
  const data = await parseKieJson(res, "submit");
  if (!res.ok) {
    throw new Error(`Kie submit failed: ${res.status} ${JSON.stringify(data)}`);
  }
  const taskId = decodeKieTaskSubmission(data);
  // KIE bills at submit, so the task id is the receipt even when the poll
  // later fails or times out: the reconciler looks the charge up by it.
  recordGenerationReceipt({ provider_request_id: taskId });
  return taskId;
}

/**
 * Submit a task with an optional webhook callback URL. When webhook mode is
 * enabled, the callBackUrl is injected into the input so KIE calls us back
 * when the task completes. The generic `/api/kie/webhook` endpoint extracts
 * the taskId from the callback body.
 */
async function submitTaskWithWebhook(
  apiKey: string,
  model: string,
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<string> {
  const webhookUrl = kieWebhookCallbackUrl();
  const finalInput = webhookUrl ? { ...input, callBackUrl: webhookUrl } : input;
  return submitTask(apiKey, model, finalInput, signal);
}

async function pollUntilDone(
  apiKey: string,
  taskId: string,
  pollInterval = 4000,
  maxAttempts = 300,
  signal?: AbortSignal
): Promise<void> {
  const url = `${KIE_API_BASE}/api/v1/jobs/recordInfo?taskId=${taskId}`;
  // KIE reports failures two ways that both look like "still running" to a naive
  // loop: a persistent non-OK poll (429/5xx/revoked key) after createTask
  // succeeded, and an HTTP-200 body carrying an error `code` (checkKieStatus). Both
  // used to run the full maxAttempts (~20 min) before blaming a slow job. Fail
  // fast: on a bounded run of consecutive HTTP errors, and immediately on a code
  // envelope (via parseKieJson).
  const MAX_CONSECUTIVE_ERRORS = 5;
  let consecutiveErrors = 0;
  for (let i = 0; i < maxAttempts; i++) {
    const res = await fetch(url, { headers: kieHeaders(apiKey), signal });
    if (!res.ok) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        const body = await res.text().catch(() => "");
        throw new Error(
          `Kie recordInfo failed ${consecutiveErrors}× (HTTP ${res.status}) for taskId ${taskId}: ${body.slice(0, 200)}`
        );
      }
      await sleep(pollInterval, signal);
      continue;
    }
    consecutiveErrors = 0;
    const { state, failMsg } = decodeKieRecordInfo(
      await parseKieJson(res, "recordInfo")
    );
    if (state === "success") return;
    if (state === "failed" || state === "fail") {
      throw new Error(
        `Kie task failed: ${failMsg || "Unknown error"} (taskId: ${taskId})`
      );
    }
    await sleep(pollInterval, signal);
  }
  const timeoutSeconds = (maxAttempts * pollInterval) / 1000;
  throw new Error(
    `Kie task timed out after ${timeoutSeconds}s (taskId: ${taskId}). ` +
      "The job may still complete on KIE — check recordInfo or the KIE dashboard."
  );
}

/**
 * Wait for a KIE task to complete: use webhook if KIE_WEBHOOK_URL is set,
 * otherwise fall back to polling.
 */
async function waitForCompletion(
  apiKey: string,
  taskId: string,
  pollInterval: number,
  maxAttempts: number,
  signal?: AbortSignal
): Promise<void> {
  if (getWebhookBaseUrl()) {
    const timeoutMs = pollInterval * maxAttempts;
    log.info("Waiting for KIE webhook callback", { taskId, timeoutMs });
    await registerWebhookWait(taskId, timeoutMs, signal);
    return;
  }
  await pollUntilDone(apiKey, taskId, pollInterval, maxAttempts, signal);
}

async function downloadResultBytes(
  apiKey: string,
  taskId: string,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const url = `${KIE_API_BASE}/api/v1/jobs/recordInfo?taskId=${taskId}`;
  const res = await fetch(url, { headers: kieHeaders(apiKey), signal });
  if (!res.ok) throw new Error(`Failed to get Kie result: ${res.status}`);
  const resultUrls = decodeKieResultUrls(
    await parseKieJson(res, "recordInfo")
  );
  const dlRes = await safeFetch(resultUrls[0], { signal });
  if (!dlRes.ok) {
    throw new Error(`Failed to download from ${resultUrls[0]}`);
  }
  return new Uint8Array(await dlRes.arrayBuffer());
}

/**
 * Submit a Suno music task to `<sunoEndpoint>` and return the task id. The Suno
 * API is separate from the generic jobs API and always requires `callBackUrl`.
 */
async function submitSuno(
  apiKey: string,
  endpoint: string,
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<string> {
  const callBackUrl = kieWebhookCallbackUrl() ?? KIE_SUNO_CALLBACK;
  const body = { ...input, callBackUrl };
  const res = await fetch(`${KIE_API_BASE}${endpoint}`, {
    method: "POST",
    headers: kieHeaders(apiKey),
    body: JSON.stringify(body),
    signal
  });
  const data = await parseKieJson(res, "submit");
  if (!res.ok) {
    throw new Error(`Kie submit failed: ${res.status} ${JSON.stringify(data)}`);
  }
  const taskId = decodeKieTaskSubmission(data);
  recordGenerationReceipt({ provider_request_id: taskId });
  return taskId;
}

/** Poll the Suno record-info endpoint until the task reaches a terminal state. */
async function pollSuno(
  apiKey: string,
  taskId: string,
  pollInterval: number,
  maxAttempts: number,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const url = `${KIE_API_BASE}/api/v1/generate/record-info?taskId=${taskId}`;
  const failed = new Set([
    "CREATE_TASK_FAILED",
    "GENERATE_AUDIO_FAILED",
    "CALLBACK_EXCEPTION",
    "SENSITIVE_WORD_ERROR"
  ]);
  for (let i = 0; i < maxAttempts; i++) {
    const res = await fetch(url, { headers: kieHeaders(apiKey), signal });
    const data = await parseKieJson(res, "record-info");
    const status = (data.data as Record<string, unknown>)?.status as string;
    if (status === "SUCCESS") return data;
    if (failed.has(status)) {
      throw new Error(`Kie Suno task failed: ${status} (taskId: ${taskId})`);
    }
    await sleep(pollInterval, signal);
  }
  const timeoutSeconds = (maxAttempts * pollInterval) / 1000;
  throw new Error(
    `Kie Suno task timed out after ${timeoutSeconds}s (taskId: ${taskId}). ` +
      "The job may still complete on KIE — check record-info or the KIE dashboard."
  );
}

export class KieProvider extends BaseProvider {
  private apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_image",
      "image_to_image",
      "text_to_video",
      "image_to_video",
      "reference_to_video",
      "inpainting",
      "extend_video",
      "upscale_video",
      "text_to_speech",
      "text_to_music",
      "music_cover",
      "music_extend",
      "music_inpaint"
    ];
  }

  static override requiredSecrets(): string[] {
    return ["KIE_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super("kie");
    this.apiKey = (secrets["KIE_API_KEY"] as string) ?? "";
  }

  override getContainerEnv() {
    return { KIE_API_KEY: this.apiKey };
  }

  private requireApiKey(): string {
    if (!this.apiKey || !this.apiKey.trim()) {
      throw new Error("KIE_API_KEY is not configured");
    }
    return this.apiKey;
  }

  override supportsEndpointCalls(): boolean {
    return true;
  }

  /**
   * Run a KIE endpoint the way the kie-nodes pack calls it. `route` selects
   * the endpoint family:
   *
   * - no route: the job API (`createTask`, then `recordInfo` polling).
   *   `model` is the KIE model name and `input` its arguments.
   * - `suno:<path>`: a Suno endpoint such as `suno:/api/v1/generate`, polled
   *   through `record-info`. `input` is the request body.
   * - `direct:<path>`: an endpoint that answers in its submit response, such
   *   as `direct:/api/v1/omni/audio/create`. `input` is the request body.
   *
   * Any other route is rejected. With `KIE_WEBHOOK_URL` set, job and Suno
   * tasks wait for KIE's callback instead of polling. `metadata.creditsConsumed`
   * carries the credits KIE reported for the task.
   */
  override async callEndpoint(
    req: EndpointCallRequest
  ): Promise<EndpointCallResult> {
    return callKieEndpoint(this.requireApiKey(), req);
  }

  /** Upload to KIE's file host. The top-level MIME type picks the folder. */
  override async uploadMedia(upload: MediaUpload): Promise<string> {
    return uploadKieMedia(this.requireApiKey(), upload);
  }

  /** Screened download that retries 429/5xx, since the result is billed. */
  override async downloadMedia(
    url: string,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    return downloadKieMedia(url, signal);
  }

  /**
   * The credits KIE billed for a task, for the cost reconciler. Null when no
   * key is configured or KIE reports no credits for the task.
   */
  async fetchBillingCost(
    requestId: string
  ): Promise<{ creditsConsumed: number } | null> {
    if (!this.apiKey || !this.apiKey.trim()) return null;
    const creditsConsumed = await fetchKieTaskCredits(this.apiKey, requestId);
    return creditsConsumed === undefined ? null : { creditsConsumed };
  }

  private makeOpenAIProvider(basePath: string): OpenAIProvider {
    return new OpenAIProvider(
      { OPENAI_API_KEY: this.requireApiKey() },
      {
        providerId: "kie",
        clientFactory: (apiKey) =>
          new OpenAI({
            apiKey,
            baseURL: `${KIE_API_BASE}${basePath}`
          })
      }
    );
  }

  private makeAnthropicProvider(basePath: string): AnthropicProvider {
    return new AnthropicProvider(
      { ANTHROPIC_API_KEY: this.requireApiKey() },
      {
        providerId: "kie",
        clientFactory: (apiKey) =>
          new Anthropic({
            authToken: apiKey,
            baseURL: `${KIE_API_BASE}${basePath}`
          })
      }
    );
  }

  private makeResponsesClient(basePath: string): OpenAI {
    return new OpenAI({
      apiKey: this.requireApiKey(),
      baseURL: `${KIE_API_BASE}${basePath}`
    });
  }

  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    return KIE_CHAT_MODELS.map((model) => ({
      id: model.id,
      name: model.name,
      provider: "kie"
    }));
  }

  override async hasToolSupport(model: string): Promise<boolean> {
    return chatModel(model) !== undefined;
  }

  async generateMessage(
    args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    const model = chatModel(args.model);
    if (!model) {
      throw new Error(`Kie does not support chat model: ${args.model}`);
    }

    if (model.api === "openai") {
      return this.makeOpenAIProvider(model.basePath).generateMessage(args);
    }
    if (model.api === "anthropic") {
      return this.makeAnthropicProvider(model.basePath).generateMessage(args);
    }
    return this.generateResponseMessage(args, model.basePath);
  }

  async *generateMessages(
    args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    const model = chatModel(args.model);
    if (!model) {
      throw new Error(`Kie does not support chat model: ${args.model}`);
    }

    if (model.api === "openai") {
      yield* this.makeOpenAIProvider(model.basePath).generateMessages(args);
      return;
    }
    if (model.api === "anthropic") {
      yield* this.makeAnthropicProvider(model.basePath).generateMessages(args);
      return;
    }
    yield* this.generateResponseMessages(args, model.basePath);
  }

  private async generateResponseMessage(
    args: Parameters<BaseProvider["generateMessage"]>[0],
    basePath: string
  ): Promise<Message> {
    const client = this.makeResponsesClient(basePath);
    const request: Record<string, unknown> = {
      model: args.model,
      input: await messagesToResponsesInput(args.messages, (uri) =>
        this.resolveUri(uri)
      ),
      stream: false
    };

    if (args.maxTokens != null) request.max_output_tokens = args.maxTokens;
    if (args.temperature != null) request.temperature = args.temperature;
    if (args.topP != null) request.top_p = args.topP;

    const tools = responseTools(args.tools);
    if (tools.length > 0) {
      request.tools = tools;
      request.tool_choice = responseToolChoice(args.toolChoice) ?? "auto";
    }

    this.recordRequestPayload(request);
    // SAFETY: the SDK's `create` is overloaded over a closed param interface,
    // while this request is assembled field by field.
    const response = (await (client.responses.create as unknown as (
      body: Record<string, unknown>,
      options?: { signal?: AbortSignal }
    ) => Promise<Record<string, unknown>>).call(client.responses, request, {
      signal: args.signal
    })) as Record<string, unknown>;

    this.trackUsage(args.model, responseUsage(response));

    const outputText =
      isString(response.output_text)
        ? response.output_text
        : extractResponsesText(response.output);
    const toolCalls = extractResponsesToolCalls(
      response.output,
      this.buildToolCall.bind(this)
    );

    return {
      role: "assistant",
      content: outputText || null,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined
    };
  }

  private async *generateResponseMessages(
    args: Parameters<BaseProvider["generateMessages"]>[0],
    basePath: string
  ): AsyncGenerator<ProviderStreamItem> {
    const client = this.makeResponsesClient(basePath);
    const request: Record<string, unknown> = {
      model: args.model,
      input: await messagesToResponsesInput(args.messages, (uri) =>
        this.resolveUri(uri)
      ),
      stream: true
    };

    if (args.maxTokens != null) request.max_output_tokens = args.maxTokens;
    if (args.temperature != null) request.temperature = args.temperature;
    if (args.topP != null) request.top_p = args.topP;

    const tools = responseTools(args.tools);
    if (tools.length > 0) {
      request.tools = tools;
      request.tool_choice = responseToolChoice(args.toolChoice) ?? "auto";
    }

    this.recordRequestPayload(request);
    // SAFETY: as above, for the streaming overload.
    const stream = (await (client.responses.create as unknown as (
      body: Record<string, unknown>,
      options?: { signal?: AbortSignal }
    ) => Promise<AsyncIterable<Record<string, unknown>>>).call(
      client.responses,
      request,
      { signal: args.signal }
    )) as AsyncIterable<Record<string, unknown>>;
    yield* streamResponsesEvents(stream, {
      model: args.model,
      buildToolCall: this.buildToolCall.bind(this),
      onUsage: (model, usage) => this.trackUsage(model, usage)
    });
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return loadVideoModels(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, "kie");
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return loadImageModels(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, "kie");
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return loadTTSModels(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, "kie").map(
      (model) => {
        const voices = resellerVoiceList(
          model.id,
          model.voices,
          isElevenLabsModelId(model.id)
        );
        return voices ? { ...model, voices } : model;
      }
    );
  }

  /**
   * The manifest's music generators, plus the Suno upload endpoints in
   * {@link KIE_MUSIC_EDIT_MODELS}, listed under the task each performs. The
   * manifest reader leaves those out of the music list because they require a
   * source song.
   */
  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    const generators = loadMusicModels(
      KIE_MANIFEST_PKG,
      KIE_MANIFEST_PATH,
      "kie"
    ).filter((m) => !(m.id in KIE_MUSIC_EDIT_MODELS));
    const editors: MusicModel[] = Object.entries(KIE_MUSIC_EDIT_MODELS).map(
      ([id, task]) => ({
        id,
        name: KIE_MUSIC_EDIT_NAMES[id] ?? id,
        provider: "kie",
        supportedTasks: [task],
        ...(task === "music_inpaint" && { inpaintModes: ["layer" as const] })
      })
    );
    return [...generators, ...editors];
  }

  /** Resolve poll interval and attempt count for a model's async task. */
  private pollConfig(
    modelId: string,
    timeoutSeconds?: number | null
  ) {
    const meta = getManifestNodeMeta(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const pollInterval = meta?.pollInterval ?? 4000;
    // A caller-supplied timeout wins: translate it into a bounded poll window.
    if (timeoutSeconds != null && timeoutSeconds > 0) {
      const maxAttempts = Math.max(
        1,
        Math.ceil((timeoutSeconds * 1000) / pollInterval)
      );
      return { pollInterval, maxAttempts };
    }
    return { pollInterval, maxAttempts: meta?.maxAttempts ?? 300 };
  }

  private declaresField(fields: ModelInputField[], name: string): boolean {
    return fields.some((f) => f.name === name);
  }

  /**
   * Per-call timeout signal (mirrors the gemini provider): threaded into the
   * poll-loop fetches and sleeps so an expired budget aborts the in-flight
   * request promptly instead of leaking it until the loop exhausts.
   */
  private timeoutSignal(
    timeoutSeconds?: number | null
  ): AbortSignal | undefined {
    return timeoutSeconds && timeoutSeconds > 0
      ? AbortSignal.timeout(timeoutSeconds * 1000)
      : undefined;
  }

  /**
   * Generate music as an encoded audio file. The advertised KIE music models
   * (generate-music, generate-sounds) run through the Suno API — a separate
   * submit endpoint and record-info poll, not the generic jobs task API. A
   * music model without Suno metadata falls back to the generic jobs path.
   */
  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    if (!params.prompt) throw new Error("Prompt is required");
    const apiKey = this.requireApiKey();
    const modelId = params.model.id;
    log.debug("Kie textToMusic", { model: modelId });

    if (KIE_MUSIC_EDIT_MODELS[modelId]) {
      throw new Error(
        `${modelId} edits an uploaded song and cannot generate from a prompt`
      );
    }
    const signal = combineSignals(params.signal, this.timeoutSignal(params.timeoutSeconds));
    const meta = getManifestNodeMeta(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    if (meta?.useSuno && meta.sunoEndpoint) {
      const input = this.buildSunoInput(modelId, params);
      return this.runSuno(apiKey, modelId, input, params.timeoutSeconds, signal);
    }

    // Fallback: a music model that doesn't route through Suno.
    const input: Record<string, unknown> = { prompt: params.prompt };
    if (params.lyrics) input.lyrics = params.lyrics;
    if (params.durationSeconds != null) {
      input.duration = Math.round(params.durationSeconds);
    }
    const { pollInterval, maxAttempts } = this.pollConfig(
      modelId,
      params.timeoutSeconds
    );
    const taskId = await submitTaskWithWebhook(apiKey, modelId, input, signal);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts, signal);
    const bytes = await downloadResultBytes(apiKey, taskId, signal);
    return { data: bytes, mimeType: sniffAudioMime(bytes) };
  }

  /**
   * Submit a Suno task, wait for it (webhook or poll) and download the first
   * track it produced.
   */
  private async runSuno(
    apiKey: string,
    modelId: string,
    input: Record<string, unknown>,
    timeoutSeconds: number | null | undefined,
    signal: AbortSignal | undefined
  ): Promise<EncodedAudioResult> {
    const meta = getManifestNodeMeta(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    if (!meta?.useSuno || !meta.sunoEndpoint) {
      throw new Error(`KIE model ${modelId} is not a Suno endpoint`);
    }
    const taskId = await submitSuno(apiKey, meta.sunoEndpoint, input, signal);
    const { pollInterval, maxAttempts } = this.sunoPollConfig(
      meta.pollInterval,
      meta.maxAttempts,
      timeoutSeconds
    );
    if (getWebhookBaseUrl()) {
      const timeoutMs = pollInterval * maxAttempts;
      log.info("Waiting for KIE Suno webhook callback", { taskId, timeoutMs });
      await registerWebhookWait(taskId, timeoutMs, signal);
      // After webhook fires, fetch the record to download audio
      const url = `${KIE_API_BASE}/api/v1/generate/record-info?taskId=${taskId}`;
      const res = await fetch(url, { headers: kieHeaders(apiKey), signal });
      const record = await parseKieJson(res, "record-info");
      const bytes = await this.downloadSunoAudio(record, signal);
      return { data: bytes, mimeType: sniffAudioMime(bytes) };
    }
    const record = await pollSuno(
      apiKey,
      taskId,
      pollInterval,
      maxAttempts,
      signal
    );
    const bytes = await this.downloadSunoAudio(record, signal);
    return { data: bytes, mimeType: sniffAudioMime(bytes) };
  }

  /** The upload endpoint for `modelId`, checked against the task. */
  private requireMusicEditModel(modelId: string, task: MusicTask): void {
    if (KIE_MUSIC_EDIT_MODELS[modelId] === task) return;
    const fits = Object.entries(KIE_MUSIC_EDIT_MODELS)
      .filter(([, t]) => t === task)
      .map(([id]) => id);
    throw new Error(
      `KIE model ${modelId} does not support ${task}. Use one of: ${fits.join(", ")}`
    );
  }

  /**
   * Upload the source song and build the Suno body every upload endpoint
   * shares. On these endpoints `style` carries the target style and `lyrics`
   * the words; `prompt` would be read as lyrics, so it is not sent.
   */
  private async sunoUploadInput(
    modelId: string,
    source: Uint8Array,
    params: MusicSourceParams,
    signal: AbortSignal | undefined
  ): Promise<Record<string, unknown>> {
    if (source.byteLength === 0) throw new Error("source audio is empty");
    signal?.throwIfAborted();
    const uploadUrl = await this.uploadMedia({
      bytes: source,
      mimeType: params.sourceMimeType || sniffAudioMime(source),
      signal
    });
    const fields = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const has = (name: string) => this.declaresField(fields, name);
    const input: Record<string, unknown> = { uploadUrl };
    const style = params.prompt?.trim();
    if (style) input[has("tags") ? "tags" : "style"] = style;
    const lyrics = params.lyrics?.trim();
    if (lyrics) input.lyrics = lyrics;
    // The add-* endpoints require a title and negative tags.
    if (has("title")) input.title = "NodeTool";
    if (has("negativeTags")) input.negativeTags = "low quality, distorted";
    for (const f of fields) {
      if (f.required && input[f.name] === undefined) {
        const d = defaultForField(f);
        if (d !== undefined && d !== "") input[f.name] = d;
      }
    }
    return input;
  }

  /** Suno cover of an uploaded song (`/api/v1/generate/upload-cover`). */
  override async musicCover(
    source: Uint8Array,
    params: MusicCoverParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    this.requireMusicEditModel(modelId, "music_cover");
    const apiKey = this.requireApiKey();
    const signal = combineSignals(params.signal, this.timeoutSignal(params.timeoutSeconds));
    const input = await this.sunoUploadInput(modelId, source, params, signal);
    const instrumental = params.instrumental === true;
    input.instrumental = instrumental;
    if (instrumental) delete input.lyrics;
    if (params.strength != null) {
      input.audioWeight = Math.round(Math.min(1, Math.max(0, params.strength)) * 100) / 100;
    }
    return this.runSuno(apiKey, modelId, input, params.timeoutSeconds, signal);
  }

  /**
   * Suno continuation of an uploaded song (`/api/v1/generate/upload-extend`).
   * Suno branches off at `continueAt`, which must fall inside the song, so an
   * unset point becomes one second before the end.
   */
  override async musicExtend(
    source: Uint8Array,
    params: MusicExtendParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    this.requireMusicEditModel(modelId, "music_extend");
    if (params.extendBeforeSeconds) {
      throw new Error("Suno extends forward only; extendBeforeSeconds is not supported");
    }
    const apiKey = this.requireApiKey();
    const signal = combineSignals(params.signal, this.timeoutSignal(params.timeoutSeconds));
    let continueAt = params.continueAtSeconds ?? undefined;
    if (continueAt == null) {
      const total = await probeDurationSec(source, { signal });
      if (total == null || !(total > 1)) {
        throw new Error("Could not read the source audio's duration; set continueAtSeconds");
      }
      continueAt = Math.floor(total - 1);
    }
    const input = await this.sunoUploadInput(modelId, source, params, signal);
    input.continueAt = continueAt;
    input.instrumental = !params.lyrics?.trim();
    return this.runSuno(apiKey, modelId, input, params.timeoutSeconds, signal);
  }

  /**
   * Suno overdub: `layer` with `track: "vocals"` sings over an instrumental
   * (`add-vocals`), with `track: "instrumental"` builds a backing around an
   * a cappella (`add-instrumental`). Both work on the whole song. Suno's
   * section replacement and stem separation need a Suno task id, not an
   * uploaded song, so `replace` and `extract` are not offered here.
   */
  override async musicInpaint(
    source: Uint8Array,
    params: MusicInpaintParams
  ): Promise<EncodedAudioResult> {
    const modelId = params.model.id;
    this.requireMusicEditModel(modelId, "music_inpaint");
    const mode = params.mode ?? "replace";
    const wanted = modelId === "add-vocals" ? "vocals" : "instrumental";
    if (mode !== "layer" || (params.track && params.track !== wanted)) {
      throw new Error(
        `KIE ${modelId} supports mode "layer" with track "${wanted}" only`
      );
    }
    if (params.startSeconds != null || params.endSeconds != null) {
      throw new Error(`KIE ${modelId} layers over the whole song; a time window is not supported`);
    }
    const apiKey = this.requireApiKey();
    const signal = combineSignals(params.signal, this.timeoutSignal(params.timeoutSeconds));
    const input = await this.sunoUploadInput(modelId, source, params, signal);
    return this.runSuno(apiKey, modelId, input, params.timeoutSeconds, signal);
  }

  /** Poll interval/attempts for a Suno task, honoring a per-call timeout. */
  private sunoPollConfig(
    metaPollInterval: number | undefined,
    metaMaxAttempts: number | undefined,
    timeoutSeconds?: number | null
  ) {
    const pollInterval = metaPollInterval ?? 4000;
    if (timeoutSeconds != null && timeoutSeconds > 0) {
      return {
        pollInterval,
        maxAttempts: Math.max(1, Math.ceil((timeoutSeconds * 1000) / pollInterval))
      };
    }
    return { pollInterval, maxAttempts: metaMaxAttempts ?? 120 };
  }

  /**
   * Build the Suno submit body from the model's manifest fields. `generate-music`
   * distinguishes custom mode (lyrics supplied → prompt = lyrics, style = the
   * description) from non-custom mode (KIE auto-generates lyrics from the
   * prompt). Required fields with a usable default (e.g. `model`) are filled.
   */
  private buildSunoInput(
    modelId: string,
    params: TextToMusicParams
  ) {
    const fields = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const has = (name: string) => this.declaresField(fields, name);
    const input: Record<string, unknown> = {};

    if (params.lyrics && has("customMode") && has("style")) {
      input.customMode = true;
      input.prompt = params.lyrics;
      input.style = params.prompt;
      if (has("instrumental")) input.instrumental = false;
    } else {
      if (has("customMode")) input.customMode = false;
      input.prompt = params.prompt;
    }

    for (const f of fields) {
      if (f.required && input[f.name] === undefined) {
        const d = defaultForField(f);
        if (d !== undefined) input[f.name] = d;
      }
    }
    return input;
  }

  /** Download the first audio track from a Suno record-info response. */
  private async downloadSunoAudio(
    record: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    const response = (record.data as Record<string, unknown>)?.response as
      | Record<string, unknown>
      | undefined;
    const sunoData = response?.sunoData as
      | Array<Record<string, unknown>>
      | undefined;
    const audioUrl = sunoData?.[0]?.audioUrl as string | undefined;
    if (!audioUrl) throw new Error("No audioUrl in Kie Suno response");
    const dlRes = await safeFetch(audioUrl, { signal });
    if (!dlRes.ok) {
      throw new Error(`Failed to download from ${audioUrl}`);
    }
    return new Uint8Array(await dlRes.arrayBuffer());
  }

  /**
   * Generate speech as an encoded audio file. KIE runs TTS as an async job and
   * returns a result URL (mp3); the unified TTS node consumes this encoded path
   * rather than streaming PCM samples.
   */
  override async textToSpeechEncoded(args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    audioFormat?: string;
  }): Promise<EncodedAudioResult | null> {
    if (!args.text) throw new Error("text must not be empty");
    // KIE's ElevenLabs models take a preset name or any voice id in `voice`,
    // whatever the manifest's list says.
    const input = buildManifestSpeechInput(
      args.model,
      getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, args.model),
      args,
      { acceptsAnyVoiceId: isElevenLabsModelId(args.model) }
    );

    log.debug("Kie textToSpeech", { model: args.model });
    const apiKey = this.requireApiKey();
    const { pollInterval, maxAttempts } = this.pollConfig(args.model);
    const taskId = await submitTaskWithWebhook(apiKey, args.model, input);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts);
    const bytes = await downloadResultBytes(apiKey, taskId);
    return { data: bytes, mimeType: sniffAudioMime(bytes) };
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    if (!params.prompt) throw new Error("Prompt is required");

    const modelId = params.model.id;
    const fields = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const input: Record<string, unknown> = { prompt: params.prompt };
    if (params.aspectRatio) input.aspect_ratio = params.aspectRatio;
    this.applyVideoDuration(input, fields, params);
    this.applyRequiredDefaults(input, fields);
    this.clampToDeclaredMax(input, fields);

    log.debug("Kie textToVideo", { model: modelId });
    const apiKey = this.requireApiKey();
    const signal = combineSignals(params.signal, this.timeoutSignal(params.timeoutSeconds));
    const { pollInterval, maxAttempts } = this.pollConfig(
      modelId,
      params.timeoutSeconds
    );
    const taskId = await submitTaskWithWebhook(apiKey, modelId, input, signal);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts, signal);
    return downloadResultBytes(apiKey, taskId, signal);
  }

  /**
   * Set the request `duration` from the caller's requested seconds (preferring
   * `durationSeconds`, falling back to `numFrames`/24), coerced to the model's
   * declared field type. A declared schema with no `duration` field sends
   * nothing; an unknown model keeps the historical numeric behavior.
   */
  /**
   * Fill required fields the model declares but nothing else set, using the
   * manifest's declared default.
   *
   * Kie rejects a task with `500 "This field is required"` when a declared
   * required field is absent — it does not fall back to the documented default
   * itself. `kling-2.6/image-to-video` requires `sound` (default false), which
   * no param maps to, so an image-to-video task failed outright.
   *
   * Only fields the manifest marks required AND gives a default are filled, so
   * this cannot invent a value the model never described.
   */
  /**
   * Trim string inputs to the length the manifest declares for them.
   *
   * Kie rejects an over-long field with `500 {"msg":"The text length cannot
   * exceed the maximum limit"}` — no field name, no limit, no actual length.
   * The manifest already carries the cap (Kling 2.6's `prompt` is capped at
   * 1000), so the ceiling is known here and there is no reason to spend a
   * round trip discovering it.
   *
   * Composed prompts are what hit this: `composeShotPrompt` concatenates a
   * shot's action, camera, motion and the screenplay's style bible, and a
   * verbose director clears 1000 characters without trying. Truncation is on a
   * word boundary and always logged with both lengths — silently reshaping
   * someone's prompt is worse than the 500 it replaces.
   */
  private clampToDeclaredMax(
    input: Record<string, unknown>,
    fields: ModelInputField[]
  ): void {
    for (const field of fields) {
      const max = field.max;
      if (max === undefined || max <= 0) continue;
      const value = input[field.name];
      if (!isString(value) || value.length <= max) continue;
      const cut = value.slice(0, max);
      const lastSpace = cut.lastIndexOf(" ");
      input[field.name] = (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd();
      log.warn("Kie input truncated to the manifest's declared maximum", {
        field: field.name,
        max,
        originalLength: value.length
      });
    }
  }

  private applyRequiredDefaults(
    input: Record<string, unknown>,
    fields: ModelInputField[]
  ): void {
    for (const field of fields) {
      if (!field.required) continue;
      if (field.default === undefined) continue;
      if (input[field.name] !== undefined) continue;
      input[field.name] = field.default;
    }
  }

  /**
   * Refuse a call whose required text field is blank, naming the field and the
   * model.
   *
   * Kie answers one with `500 {"msg":"This field is required"}` — no field, no
   * model, and by then the rest of the graph has been paid for. Reaching it is
   * easy from a generic node: `nodetool.video.ImageToVideo` treats `prompt` as
   * optional because Veo 3.1 does, so pointing the same node at
   * `kling-2.6/image-to-video` sends a blank one. `applyRequiredDefaults` does
   * not save it — the manifest's declared default for such a field is `""`,
   * which is the value the endpoint rejects.
   *
   * Text only. A required media field arrives under its upload descriptor's API
   * name (`images` is sent as `image_urls`), so reading it off the input bag
   * under the manifest's name would refuse a call that is correctly formed.
   */
  private assertRequiredTextFields(
    input: Record<string, unknown>,
    fields: ModelInputField[],
    modelId: string
  ): void {
    for (const field of fields) {
      if (!field.required || field.type !== "str") continue;
      const value = input[field.name];
      if (isString(value) && value.trim().length > 0) continue;
      throw new Error(
        `Kie model "${modelId}" requires "${field.name}", which is empty. ` +
          `Set the node's "${field.name}" property (or wire it), or choose a ` +
          "model that does not require it."
      );
    }
  }

  private applyVideoDuration(
    input: Record<string, unknown>,
    fields: ModelInputField[],
    params: { durationSeconds?: number | null; numFrames?: number | null }
  ): void {
    const seconds =
      params.durationSeconds != null
        ? params.durationSeconds
        : params.numFrames != null
          ? params.numFrames / 24
          : undefined;
    if (seconds == null) return;

    if (fields.length === 0) {
      // Unknown model: derive a plain integer as before (ceil for a frame count,
      // round for an explicit second count).
      input.duration =
        params.durationSeconds != null ? Math.round(seconds) : Math.ceil(seconds);
      return;
    }
    const durationField = fields.find((f) => f.name === "duration");
    if (!durationField) return;
    input.duration = coerceDuration(durationField, seconds);
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    if (!params.prompt) throw new Error("Prompt is required");

    const modelId = params.model.id;
    const fields = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const input: Record<string, unknown> = { prompt: params.prompt };

    // Schema-driven: only send fields the model declares. No KIE model declares
    // width/height, so those are never sent — an aspect ratio is derived instead.
    if (params.negativePrompt && this.declaresField(fields, "negative_prompt")) {
      input.negative_prompt = params.negativePrompt;
    }
    if (params.seed != null && this.declaresField(fields, "seed")) {
      input.seed = params.seed;
    }
    this.applyTextToImageAspect(input, fields, params);

    log.debug("Kie textToImage", { model: modelId });
    const apiKey = this.requireApiKey();
    const { pollInterval, maxAttempts } = this.pollConfig(modelId);
    this.applyRequiredDefaults(input, fields);
    this.clampToDeclaredMax(input, fields);
    const taskId = await submitTaskWithWebhook(apiKey, modelId, input);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts);
    return downloadResultBytes(apiKey, taskId);
  }

  /**
   * Set `aspect_ratio` when the model declares it: pass a caller-supplied ratio
   * through if it's a declared enum value (else snap to the nearest), or derive
   * the nearest declared ratio from width/height when no ratio was given.
   */
  private applyTextToImageAspect(
    input: Record<string, unknown>,
    fields: ModelInputField[],
    params: TextToImageParams
  ): void {
    const field = fields.find((f) => f.name === "aspect_ratio");
    if (!field) return;
    const enumValues = field.enumValues;

    if (params.aspectRatio) {
      if (enumValues && enumValues.length > 0) {
        input.aspect_ratio = enumValues.includes(params.aspectRatio)
          ? params.aspectRatio
          : nearestAspect(enumValues, aspectToNumber(params.aspectRatio) ?? 1);
      } else {
        input.aspect_ratio = params.aspectRatio;
      }
      return;
    }
    if (params.width && params.height && enumValues && enumValues.length > 0) {
      input.aspect_ratio = nearestAspect(enumValues, params.width / params.height);
    }
  }

  /**
   * Set the request's `negative_prompt` / `aspect_ratio` / `seed` from the
   * caller only when the model declares them. Unknown models (empty schema)
   * keep the historical behavior: send whatever the caller supplied under the
   * conventional names.
   */
  private applyEditOptions(
    input: Record<string, unknown>,
    fields: ModelInputField[],
    params: {
      negativePrompt?: string | null;
      aspectRatio?: string | null;
      seed?: number | null;
    }
  ): void {
    const declaredOrUnknown = (name: string) =>
      fields.length === 0 || this.declaresField(fields, name);
    if (params.negativePrompt && declaredOrUnknown("negative_prompt")) {
      input.negative_prompt = params.negativePrompt;
    }
    if (params.aspectRatio && declaredOrUnknown("aspect_ratio")) {
      input.aspect_ratio = params.aspectRatio;
    }
    if (params.seed != null && declaredOrUnknown("seed")) {
      input.seed = params.seed;
    }
  }

  /**
   * Edit/transform one or more source images. Uses the model's schema to route
   * the uploaded image(s) to the correct input field — single-image models
   * (`image_url`) and multi-image edit/composition models (`image_urls` /
   * `image_input`) are both supported.
   */
  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    const apiKey = this.requireApiKey();
    const imageUrls = await this.uploadImages(apiKey, images);
    if (imageUrls.length === 0) {
      throw new Error("The input image is empty.");
    }

    const modelId = params.model.id;
    const fields = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const input: Record<string, unknown> = {
      prompt: params.prompt,
      ...this.imageInput(modelId, imageUrls)
    };
    this.applyEditOptions(input, fields, params);

    log.debug("Kie imageToImage", { model: modelId, images: imageUrls.length });

    const { pollInterval, maxAttempts } = this.pollConfig(modelId);
    this.applyRequiredDefaults(input, fields);
    this.clampToDeclaredMax(input, fields);
    const taskId = await submitTaskWithWebhook(apiKey, modelId, input);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts);
    return downloadResultBytes(apiKey, taskId);
  }

  /**
   * Inpaint: regenerate the masked region of one or more source images. The
   * source image(s) route to the model's primary image field; the mask routes
   * to whatever mask field the model's schema declares (falling back to
   * `mask_url`).
   */
  override async inpaint(
    images: Uint8Array[],
    params: InpaintingParams
  ): Promise<Uint8Array> {
    const apiKey = this.requireApiKey();
    const imageUrls = await this.uploadImages(apiKey, images);
    if (imageUrls.length === 0) {
      throw new Error("The input image is empty.");
    }

    const modelId = params.model.id;
    const fields = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const input: Record<string, unknown> = {
      prompt: params.prompt,
      ...this.imageInput(modelId, imageUrls)
    };
    this.applyEditOptions(input, fields, params);

    if (params.mask && params.mask.length > 0) {
      const [maskUrl] = await this.uploadImages(apiKey, [params.mask]);
      if (maskUrl) {
        const maskField = selectMaskImageInput(
          getModelImageInputs(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId)
        );
        const fieldName = maskField?.apiName ?? "mask_url";
        input[fieldName] = maskField?.isList ? [maskUrl] : maskUrl;
      }
    }

    log.debug("Kie inpaint", { model: modelId, images: imageUrls.length });

    const { pollInterval, maxAttempts } = this.pollConfig(modelId);
    this.applyRequiredDefaults(input, fields);
    this.clampToDeclaredMax(input, fields);
    const taskId = await submitTaskWithWebhook(apiKey, modelId, input);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts);
    return downloadResultBytes(apiKey, taskId);
  }

  /**
   * Animate one or more source images into a video. The model schema decides
   * whether the frame goes to a single field (`image_url`) or a list.
   */
  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    const selected = loadVideoModels(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, "kie")
      .find((model) => model.id === params.model.id);
    if (selected && !selected.supportedTasks?.includes("image_to_video")) {
      throw new Error(`Kie model ${params.model.id} does not support image_to_video`);
    }
    const apiKey = this.requireApiKey();
    const signal = combineSignals(params.signal, this.timeoutSignal(params.timeoutSeconds));
    const imageUrls = await this.uploadImages(apiKey, [image], signal);
    if (imageUrls.length === 0) {
      throw new Error("The input image is empty.");
    }

    const modelId = params.model.id;
    const fields = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const input: Record<string, unknown> = this.imageInput(modelId, imageUrls);
    if (params.endImage?.length) {
      const endField = selectEndFrameInput(
        getModelImageInputs(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId)
      );
      if (!endField) throw endFrameUnsupportedError("Kie", modelId);
      const [endUrl] = await this.uploadImages(apiKey, [params.endImage], signal);
      if (endUrl) input[endField.apiName] = endField.isList ? [endUrl] : endUrl;
    }
    if (params.prompt) input.prompt = params.prompt;
    this.applyEditOptions(input, fields, params);
    this.applyVideoDuration(input, fields, params);
    this.applyRequiredDefaults(input, fields);
    this.clampToDeclaredMax(input, fields);
    this.assertRequiredTextFields(input, fields, modelId);

    log.debug("Kie imageToVideo", { model: modelId, images: imageUrls.length });

    const { pollInterval, maxAttempts } = this.pollConfig(
      modelId,
      params.timeoutSeconds
    );
    const taskId = await submitTaskWithWebhook(apiKey, modelId, input, signal);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts, signal);
    return downloadResultBytes(apiKey, taskId, signal);
  }

  override async extendVideo(
    video: Uint8Array,
    params: ExtendVideoParams
  ): Promise<Uint8Array> {
    if (video.length === 0) {
      throw new Error("The input video is empty.");
    }
    const modelId = params.model.id;
    const selected = loadVideoModels(
      KIE_MANIFEST_PKG,
      KIE_MANIFEST_PATH,
      "kie"
    ).find((model) => model.id === modelId);
    if (!selected?.supportedTasks?.includes("extend_video")) {
      throw new Error(`Kie model ${modelId} does not support extend_video`);
    }
    if (
      !selected.supportedTasks.includes(`extend_video_${params.mode}`)
    ) {
      throw new Error(`Kie model ${modelId} does not support ${params.mode} extension`);
    }
    if (
      !Number.isFinite(params.durationSeconds) ||
      params.durationSeconds <= 0 ||
      (selected.durations?.length &&
        !selected.durations.includes(params.durationSeconds))
    ) {
      throw new Error("Choose a supported extension duration.");
    }

    const fields = getModelInputFields(
      KIE_MANIFEST_PKG,
      KIE_MANIFEST_PATH,
      modelId
    );
    const durationField = fields.find((field) => field.name === "duration");
    if (
      (durationField?.min !== undefined &&
        params.durationSeconds < durationField.min) ||
      (durationField?.max !== undefined &&
        params.durationSeconds > durationField.max)
    ) {
      throw new Error(
        "Choose an extension duration within the model's supported range."
      );
    }
    const promptField = fields.find((field) => field.name === "prompt");
    if (promptField?.required && !params.prompt.trim()) {
      throw new Error(`Kie model ${modelId} requires a prompt`);
    }
    const videoField = getModelMediaInputs(
      KIE_MANIFEST_PKG,
      KIE_MANIFEST_PATH,
      modelId
    ).find((field) => field.kind === "video");
    if (!videoField) {
      throw new Error(`Kie model ${modelId} does not accept a source video`);
    }
    const qualityField = fields.find((field) => field.name === "quality");
    const quality = qualityField?.enumValues?.includes("720p")
      ? "720p"
      : qualityField?.enumValues?.[0];
    if (qualityField?.required && !quality) {
      throw new Error(`Kie model ${modelId} does not declare a usable quality`);
    }

    const apiKey = this.requireApiKey();
    const videoUrl = await uploadMediaBytes(apiKey, video, undefined, "video");
    const input: Record<string, unknown> = {
      [videoField.apiName]: videoField.isList ? [videoUrl] : videoUrl,
      prompt: params.prompt
    };
    this.applyVideoDuration(input, fields, params);
    if (quality) {
      input.quality = quality;
    }
    this.clampToDeclaredMax(input, fields);

    log.debug("Kie extendVideo", { model: modelId, mode: params.mode });

    const { pollInterval, maxAttempts } = this.pollConfig(modelId);
    const taskId = await submitTaskWithWebhook(apiKey, modelId, input);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts);
    return downloadResultBytes(apiKey, taskId);
  }

  /**
   * Upscale a video. The clip uploads to the model's declared video field and
   * the requested size is written to whichever of `upscale_factor` /
   * `resolution` the schema declares — Kie's two upscalers take one each.
   */
  override async upscaleVideo(
    video: Uint8Array,
    params: UpscaleVideoParams
  ): Promise<Uint8Array> {
    if (video.length === 0) {
      throw new Error("The input video is empty.");
    }
    const modelId = params.model.id;
    const supported = loadVideoModels(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, "kie")
      .find((model) => model.id === modelId)
      ?.supportedTasks;
    if (supported && !supported.includes("upscale_video")) {
      throw new Error(`Kie model ${modelId} does not support upscale_video`);
    }
    const apiKey = this.requireApiKey();
    const signal = combineSignals(params.signal, this.timeoutSignal(params.timeoutSeconds));
    const videoUrl = await uploadMediaBytes(apiKey, video, signal, "video");
    const fields = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId);
    const videoField = getModelMediaInputs(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId)
      .find((field) => field.kind === "video");
    const input: Record<string, unknown> = {
      [videoField?.apiName ?? "video_url"]: videoField?.isList
        ? [videoUrl]
        : videoUrl
    };
    if (params.scale != null && this.declaresField(fields, "upscale_factor")) {
      input.upscale_factor = params.scale;
    }
    if (
      params.targetResolution &&
      this.declaresField(fields, "resolution")
    ) {
      input.resolution = params.targetResolution;
    }
    this.applyEditOptions(input, fields, params);
    this.applyRequiredDefaults(input, fields);
    this.clampToDeclaredMax(input, fields);

    log.debug("Kie upscaleVideo", { model: modelId });

    const { pollInterval, maxAttempts } = this.pollConfig(
      modelId,
      params.timeoutSeconds
    );
    const taskId = await submitTaskWithWebhook(apiKey, modelId, input, signal);
    await waitForCompletion(apiKey, taskId, pollInterval, maxAttempts, signal);
    return downloadResultBytes(apiKey, taskId, signal);
  }

  override async referenceToVideo(inputs: ReferenceToVideoInputs, params: ReferenceToVideoParams): Promise<Uint8Array> {
    const images = inputs.images.filter((b) => b.length > 0);
    const videos = inputs.videos.filter((b) => b.length > 0);
    if (images.length === 0 && videos.length === 0) throw new Error("reference_to_video requires at least one reference image or video");
    // Only images and videos are uploaded and attached below. Refuse audio
    // rather than bill a clip that ignores it.
    if ((inputs.audios ?? []).some((b) => b.length > 0)) throw new Error(`Kie model ${params.model.id} does not support reference audio`);
    const apiKey = this.requireApiKey();
    const signal = combineSignals(params.signal, this.timeoutSignal(params.timeoutSeconds));
    if (params.useReferenceVideoAudio === true && videos.length === 0) throw new Error(`Kie model ${params.model.id} requires a reference video when audio is enabled`);
    if (!(loadVideoModels(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, "kie").find((m) => m.id === params.model.id)?.supportedTasks?.includes("reference_to_video") ?? false)) throw new Error(`Kie model ${params.model.id} does not support reference_to_video`);
    const referenceFields = getModelReferenceInputs(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, params.model.id);
    // H3's generated minimum describes clip duration (2 seconds), not video count.
    if (params.model.id === "minimax-h3/reference-to-video") {
      for (const field of referenceFields) {
        if (field.kind === "video") delete field.min;
      }
    }
    validateReferenceInputs("Kie", params.model.id, inputs, referenceFields);
    const imageField = referenceFields.find((f) => f.kind === "image");
    const videoField = referenceFields.find((f) => f.kind === "video");
    const fieldsForModel = getModelInputFields(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, params.model.id);
    if (params.useReferenceVideoAudio === true && !fieldsForModel.some((field) => field.name === "use_reference_video_audio")) {
      throw new Error(`Kie model ${params.model.id} does not support reference video audio`);
    }
    signal?.throwIfAborted();
    const [imageUrls, videoUrls] = await Promise.all([
      Promise.all(images.map((b) => uploadMediaBytes(apiKey, b, signal, "image"))),
      Promise.all(videos.map((b) => uploadMediaBytes(apiKey, b, signal, "video")))
    ]);
    const input: Record<string, unknown> = {};
    if (imageField && imageUrls.length > 0) input[imageField.apiName] = imageField.isList ? imageUrls : imageUrls[0];
    if (videoField && videoUrls.length > 0) input[videoField.apiName] = videoField.isList ? videoUrls : videoUrls[0];
    if (params.prompt) input.prompt = params.prompt;
    if (params.negativePrompt && fieldsForModel.some((f) => f.name === "negative_prompt")) input.negative_prompt = params.negativePrompt;
    this.applyEditOptions(input, fieldsForModel, params);
    if (params.useReferenceVideoAudio === true) {
      input.use_reference_video_audio = true;
    }
    this.applyVideoDuration(input, fieldsForModel, params);
    this.applyRequiredDefaults(input, fieldsForModel);
    this.assertRequiredTextFields(input, fieldsForModel, params.model.id);
    const taskId = await submitTaskWithWebhook(apiKey, params.model.id, input, signal);
    const polling = this.pollConfig(params.model.id, params.timeoutSeconds);
    await waitForCompletion(apiKey, taskId, polling.pollInterval, polling.maxAttempts, signal);
    return downloadResultBytes(apiKey, taskId, signal);
  }

  /**
   * Map uploaded image URLs to the model's declared input field. Single-image
   * models get `image_url` (string); multi-image models get `image_urls` /
   * `image_input` (array). Falls back to KIE's conventions for unknown models.
   */
  private imageInput(
    modelId: string,
    urls: string[]
  ) {
    const field = selectPrimaryImageInput(
      getModelImageInputs(KIE_MANIFEST_PKG, KIE_MANIFEST_PATH, modelId),
      urls.length
    );
    if (field) {
      return { [field.apiName]: field.isList ? urls : urls[0] };
    }
    return urls.length === 1
      ? { image_url: urls[0] }
      : { image_urls: urls };
  }

  /** Upload every non-empty image to KIE's file store, returning hosted URLs. */
  private async uploadImages(
    apiKey: string,
    images: Uint8Array[],
    signal?: AbortSignal
  ): Promise<string[]> {
    const valid = images.filter((b) => b && b.length > 0);
    return Promise.all(valid.map((b) => uploadImageBytes(apiKey, b, signal)));
  }
}
