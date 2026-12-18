import { createHash, createHmac, randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { createLogger } from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { fetchExternalMedia } from "../external-media-fetch.js";
import { recordGenerationReceiptAsync } from "../generation-receipt.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { DREAMINA_SEED_AUDIO_MODELS, generateSeedAudio } from "./dreamina-audio.js";
import { createDreaminaMusic, type DreaminaMusic, type DreaminaMusicApi } from "./dreamina-music.js";
import { DREAMINA_IMAGE_MODELS, DREAMINA_RECAST_MODES, DREAMINA_VIDEO_MODELS } from "./dreamina-models.js";
import { createExtensionTab, ExtensionTabStallError, isFatalTabError } from "./extension-tab.js";
import { filePendingStore, pendingJobKey, type DreaminaPendingStore } from "./dreamina-pending.js";
import {
  parseContractJsonResponse,
  stripUrlQuery,
  summarizeObjectShape,
  truncateDiagnosticSample,
  validateWebMediaBytes,
  WebProviderContractError,
  type WebMediaKind
} from "./web-provider-contract.js";
import type { EncodedAudioResult, ImageModel, Message, MusicModel, ImageToImageParams, ImageToVideoParams, ProviderStreamItem, ReferenceToVideoInputs, ReferenceToVideoParams, TextToImageParams, TextToMusicParams, TextToSpeechParams, TextToVideoParams, TTSModel, VideoModel, NamedReferenceImage, VideoRecreateMode, VideoToVideoParams } from "./types.js";

const log = createLogger("nodetool.runtime.providers.dreamina");

/** Evaluates JavaScript inside the user's logged-in Dreamina tab. */
export interface DreaminaPageRunner {
  /** Run `expression` (an async-wrapped JS expression) in the tab and return its JSON value. */
  evaluate(expression: string, timeoutMs?: number, signal?: AbortSignal): Promise<unknown>;
}

const DREAMINA_HOST = "dreamina.capcut.com";

let pageRunner: DreaminaPageRunner | null = null;

/** Replace the page runner. Tests use this to avoid a real browser. */
export function setDreaminaPageRunner(runner: DreaminaPageRunner | null): void {
  pageRunner = runner;
}

/**
 * The tab the NodeTool extension attaches to. Dreamina issues stateless XHRs
 * keyed by UUID `submit_id`, so concurrent generations share one tab safely
 * with zero cross-shot mixing while `multiSession: true` lets it coexist with
 * other browser providers. The tab unfreezes a background tab before each
 * script: a frozen page runs the script but not its own request callbacks, so
 * every request would stall.
 */
function runner(): DreaminaPageRunner {
  return (pageRunner ??= createExtensionTab(DREAMINA_HOST, { multiSession: true }));
}

let pendingStore: DreaminaPendingStore | null = null;

/** Replace the store of uncollected jobs. Tests use this to keep the data directory untouched. */
export function setDreaminaPendingStore(store: DreaminaPendingStore | null): void {
  pendingStore = store;
}

function pendingJobs(): DreaminaPendingStore {
  return (pendingStore ??= filePendingStore());
}

/**
 * A request to the tab that did not answer in time. Its outcome is unknown:
 * for the generate request, Dreamina may already run (and bill) the job.
 */
class DreaminaStallError extends Error {}

/** Whether `error` means a request stalled, so its outcome is unknown. */
function stalled(error: unknown): boolean {
  return error instanceof DreaminaStallError || error instanceof ExtensionTabStallError;
}

/**
 * Evaluate `expression` in the tab, but stop waiting after `timeoutMs`. The
 * provider keeps its own limit, so a stalled tab or bridge cannot hang a poll.
 */
async function evaluateBounded(
  expression: string,
  what: string,
  timeoutMs = TAB_CALL_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<unknown> {
  if (signal?.aborted) throw new Error("Dreamina generation aborted");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DreaminaStallError(`Dreamina tab did not answer ${what} within ${timeoutMs / 1000}s`)), timeoutMs);
    timer.unref?.();
  });
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error("Dreamina generation aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([runner().evaluate(expression, timeoutMs, signal), timeout, aborted]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

const API_BASE = "https://mweb-api-sg.capcut.com";
const APP_ID = "513641";
const APP_VERSION = "8.4.0";
const DA_VERSION = "3.3.28";
const WEB_VERSION = "7.5.0";
const POLL_INTERVAL_MS = 2500;
const MAX_POLL_FAILURES = 5;
/** How long a submit cut off by a lost tab has to show up in the history. */
const UNCONFIRMED_SUBMIT_GRACE_MS = 30_000;
const GENERATE_PATH = "/mweb/v1/aigc_draft/generate";
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
/** Dreamina queues video for well over ten minutes at busy times. */
const VIDEO_TIMEOUT_MS = 30 * 60_000;
const CONFIG_TTL_MS = 5 * 60_000;
/** One API request in the tab gives up after this, so a stalled request cannot block a poll. */
const API_TIMEOUT_MS = 30_000;
/** The whole tab round trip, past the request's own limit, before the provider stops waiting. */
const TAB_CALL_TIMEOUT_MS = API_TIMEOUT_MS + 15_000;
/** One image download attempt gives up after this. */
const DOWNLOAD_TIMEOUT_MS = 60_000;
const VIDEO_FPS = 24;

/** Dreamina's `image_ratio` enum, in the order the web app numbers it. */
const RATIO_TYPES: Record<string, number> = {
  "1:1": 1,
  "3:4": 2,
  "16:9": 3,
  "4:3": 4,
  "9:16": 5,
  "2:3": 6,
  "3:2": 7,
  "21:9": 8
};

/** `task.status` values returned by `get_history_by_ids`. */
const TASK_DONE = 50;
const TASK_FAILED = 30;

interface RatioSize { ratio_type: number; width: number; height: number }
interface DreaminaModelConfig {
  model_req_key: string;
  model_name: string;
  feats?: string[];
  default_resolution_type?: string;
  resolution_map?: Record<string, { image_ratio_sizes?: RatioSize[] }>;
}
interface VideoOption { key: string; enum_val?: { string_value?: string[] | null; int_value?: number[] | null; default_val_idx?: number | null } }
interface DreaminaVideoModelConfig { model_req_key: string; model_name: string; options?: VideoOption[] }
interface DreaminaResponse<T> { ret: string; errmsg?: string; data?: T }
interface HistoryRecord {
  task?: { status?: number };
  fail_code?: string;
  fail_msg?: string;
  fail_starling_message?: string;
  finish_time?: number;
  item_list?: Array<{
    image?: { large_images?: Array<{ image_url?: string }> };
    video?: { transcoded_video?: { origin?: { video_url?: string } } };
    audio?: { origin_audio?: { url?: string; audio_url?: string; format?: string; duration_ms?: number } };
    common_attr?: { item_urls?: string[] };
  }>;
}

function region(): string {
  const fromEnv = process.env.DREAMINA_REGION;
  if (fromEnv) return fromEnv.toUpperCase();
  return new Intl.DateTimeFormat().resolvedOptions().locale.split("-")[1]?.toUpperCase() ?? "US";
}

/** The web app signs each call as md5 over the path tail, platform, version and clock. */
function signedHeaders(path: string): Record<string, string> {
  const deviceTime = String(Math.floor(Date.now() / 1000));
  const sign = createHash("md5").update(`9e2c|${path.slice(-7)}|7|${APP_VERSION}|${deviceTime}||11ac`).digest("hex");
  const loc = region();
  return {
    "Content-Type": "application/json",
    sign,
    "device-time": deviceTime,
    tdid: "",
    "sign-ver": "1",
    pf: "7",
    appvr: APP_VERSION,
    loc,
    lan: "en",
    appid: APP_ID
  };
}

/**
 * Whether `error` means the Dreamina tab or extension bridge went away: closed,
 * reloaded, navigated, or dropped while a command ran. The runner drops its
 * attach on any error, so the next call attaches afresh.
 */
function tabLost(error: unknown): boolean {
  if (error instanceof WebProviderContractError || stalled(error)) return false;
  return isFatalTabError(error);
}

/**
 * Run `step` and, if the tab is lost, once more on a fresh attach. Only for
 * steps that cost nothing and can repeat: never the generate request.
 */
async function retryOnTabLoss<T>(what: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (!tabLost(error)) throw error;
    log.warn("Dreamina tab lost, retrying on a fresh attach", { what, error: (error as Error).message });
    return step();
  }
}

/** How long the tab check before a generation may take, the attach included. */
const TAB_CHECK_TIMEOUT_MS = 15_000;
const ACCOUNT_INFO_URL = `https://${DREAMINA_HOST}/passport/web/account/info/?aid=${APP_ID}&account_sdk_source=web&language=en`;

/** The Dreamina tab is missing, not logged in, or does not answer. Nothing was uploaded or paid. */
class DreaminaTabError extends Error {}

/** The logged-in account's user id, read through the tab's own cookies. */
async function accountUserId(timeoutMs = TAB_CALL_TIMEOUT_MS, signal?: AbortSignal): Promise<string> {
  const raw = await evaluateBounded(
    `(async () => { const r = await fetch(${JSON.stringify(ACCOUNT_INFO_URL)}, { credentials: "include" }); return { status: r.status, text: await r.text() }; })()`,
    "the login check",
    timeoutMs,
    signal
  );
  let account: unknown;
  if (typeof raw === "string") {
    account = parseContractJsonResponse({
      provider: "dreamina",
      phase: "account-check",
      status: 200,
      bodyText: raw,
      url: ACCOUNT_INFO_URL
    });
  } else if (
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).status === "number" &&
    typeof (raw as Record<string, unknown>).text === "string"
  ) {
    account = parseContractJsonResponse({
      provider: "dreamina",
      phase: "account-check",
      status: (raw as { status: number }).status,
      bodyText: (raw as { text: string }).text,
      url: ACCOUNT_INFO_URL
    });
  } else {
    account = raw;
  }
  if (account !== null && (typeof account !== "object" || Array.isArray(account))) {
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "account-check",
      "Dreamina account check returned a non-object JSON payload",
      {
        url: ACCOUNT_INFO_URL,
        expected: "{ data: { user_id_str: string } }",
        observed: Array.isArray(account) ? "array" : typeof account,
        rawSample: truncateDiagnosticSample(account, 240)
      }
    );
  }
  const userId = (account as { data?: { user_id_str?: string } } | null)?.data?.user_id_str;
  if (!userId) throw new DreaminaTabError(`The Dreamina tab is not logged in. Sign in at https://${DREAMINA_HOST} in that tab and try again`);
  return userId;
}

/**
 * Check that the Dreamina tab answers and is logged in, before anything is
 * uploaded or paid for. A frozen or broken tab fails here in seconds with a
 * clear cause, instead of as a stalled job minutes later.
 */
async function checkTab(signal?: AbortSignal): Promise<void> {
  try {
    await accountUserId(TAB_CHECK_TIMEOUT_MS, signal);
  } catch (error) {
    if (!stalled(error)) throw error;
    throw new DreaminaTabError(`The Dreamina tab does not answer. Bring the ${DREAMINA_HOST} tab to the front or reload it, then try again. Nothing was submitted`, { cause: error });
  }
}

async function callApi<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return path === GENERATE_PATH
    ? callApiOnce<T>(path, body, signal)
    : retryOnTabLoss(path, () => callApiOnce<T>(path, body, signal));
}

async function callApiOnce<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const query = new URLSearchParams({ aid: APP_ID, device_platform: "web", region: region(), da_version: DA_VERSION, web_version: WEB_VERSION, aigc_features: "app_lip_sync" });
  const request = { url: `${API_BASE}${path}?${query}`, headers: signedHeaders(path), body: JSON.stringify(body) };
  const expression = `(() => { const a = ${JSON.stringify(request)};
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", a.url);
      x.withCredentials = true;
      for (const k of Object.keys(a.headers)) x.setRequestHeader(k, a.headers[k]);
      x.onload = () => resolve({ status: x.status, text: x.responseText });
      x.onerror = () => reject(new Error("Dreamina request failed"));
      x.timeout = ${API_TIMEOUT_MS};
      x.ontimeout = () => reject(new Error("Dreamina request timed out after ${API_TIMEOUT_MS / 1000}s"));
      x.send(a.body);
    });
  })()`;
  const started = Date.now();
  let raw: unknown;
  try {
    raw = await evaluateBounded(expression, path, TAB_CALL_TIMEOUT_MS, signal);
  } catch (error) {
    // A request that ran out of time has an unknown outcome, like a lost tab.
    if (error instanceof Error && /timed out after/.test(error.message)) throw new DreaminaStallError(error.message);
    throw error;
  }
  const isCredentialPath = path.includes("get_upload_token");
  let parsed: unknown;
  if (typeof raw === "string") {
    parsed = isCredentialPath
      ? parseCredentialSafeJsonResponse(path, 200, raw, request.url)
      : parseContractJsonResponse({
          provider: "dreamina",
          phase: path,
          status: 200,
          bodyText: raw,
          url: request.url
        });
  } else if (
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).status === "number" &&
    typeof (raw as Record<string, unknown>).text === "string" &&
    !("ret" in raw)
  ) {
    const status = (raw as { status: number }).status;
    const bodyText = (raw as { text: string }).text;
    parsed = isCredentialPath
      ? parseCredentialSafeJsonResponse(path, status, bodyText, request.url)
      : parseContractJsonResponse({
          provider: "dreamina",
          phase: path,
          status,
          bodyText,
          url: request.url
        });
  } else {
    parsed = raw;
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof (parsed as Record<string, unknown>).ret !== "string"
  ) {
    const envelopeDiagnostics: {
      url?: string;
      expected: string;
      observed: unknown;
      rawSample?: string;
    } = {
      url: stripUrlQuery(request.url),
      expected: "{ ret: string, data?: object }",
      observed: isCredentialPath
        ? { shape: summarizeObjectShape(parsed) }
        : parsed === null
          ? "null"
          : Array.isArray(parsed)
            ? "array"
            : typeof parsed === "object"
              ? Object.keys(parsed as Record<string, unknown>)
              : typeof parsed
    };
    if (!isCredentialPath) {
      envelopeDiagnostics.rawSample = truncateDiagnosticSample(parsed, 240);
    }
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      path,
      `Dreamina ${path} returned an unexpected response envelope (missing string "ret")`,
      envelopeDiagnostics
    );
  }
  const response = parsed as DreaminaResponse<T>;
  log.debug("Dreamina API call", { path, ret: response.ret, ms: Date.now() - started });
  // `submit_audit_job` answers with an empty `ret`, which carries no error.
  if (response.ret !== "0" && response.ret !== "") {
    if (isCredentialPath) {
      const code = response.ret === "1015" || response.ret === "1014" ? "NOT_SIGNED_IN" : "API_CONTRACT_DRIFT";
      const suffix = code === "NOT_SIGNED_IN" ? " (is the Dreamina tab logged in?)" : "";
      throw new WebProviderContractError(
        "dreamina",
        code,
        path,
        `Dreamina ${path} failed (ret ${response.ret})${suffix}`,
        {
          url: stripUrlQuery(request.url),
          observed: { ret: response.ret, shape: summarizeObjectShape(parsed) }
        }
      );
    }
    if (response.ret === "1015" || response.ret === "1014") {
      throw new WebProviderContractError(
        "dreamina",
        "NOT_SIGNED_IN",
        path,
        `Dreamina ${path} failed: ${response.errmsg ?? "unknown error"} (ret ${response.ret}) (is the Dreamina tab logged in?)`,
        { url: stripUrlQuery(request.url), observed: { ret: response.ret, errmsg: response.errmsg } }
      );
    }
    throw new Error(`Dreamina ${path} failed: ${response.errmsg ?? "unknown error"} (ret ${response.ret})`);
  }
  return response.data as T;
}

function aspectRatioFor(params: { aspectRatio?: string | null; width?: number | null; height?: number | null }, fallback = "1:1"): string {
  if (params.aspectRatio && RATIO_TYPES[params.aspectRatio]) return params.aspectRatio;
  if (params.aspectRatio) throw new Error(`Dreamina does not support aspect ratio ${params.aspectRatio}. Use one of ${Object.keys(RATIO_TYPES).join(", ")}`);
  if (params.width && params.height) return nearestRatio(params.width, params.height);
  return fallback;
}

function draftFor(model: string, prompt: string, negativePrompt: string, seed: number, ratioType: number, size: RatioSize, resolution: string): string {
  const id = (): string => randomUUID();
  const component = {
    type: "image_base_component",
    id: id(),
    min_version: "3.0.2",
    aigc_mode: "workbench",
    metadata: { type: "", id: id(), created_platform: 3, created_platform_version: "", created_time_in_ms: String(Date.now()), created_did: "" },
    generate_type: "generate",
    abilities: {
      type: "",
      id: id(),
      generate: {
        type: "",
        id: id(),
        core_param: {
          type: "",
          id: id(),
          model,
          prompt,
          negative_prompt: negativePrompt,
          seed,
          sample_strength: 0.5,
          image_ratio: ratioType,
          large_image_info: { type: "", id: id(), height: size.height, width: size.width, resolution_type: resolution },
          intelligent_ratio: false,
          generate_type: 0
        },
        gen_option: { type: "", id: id(), gen_count: 1, generate_all: false }
      }
    }
  };
  return JSON.stringify({ type: "draft", id: id(), min_version: "3.0.2", min_features: [], is_from_tsn: true, version: DA_VERSION, main_component_id: component.id, component_list: [component] });
}

/** An image stored in Dreamina's media store, ready to reference in a draft. */
interface UploadedImage { uri: string; width: number; height: number }

/**
 * Image-to-image draft: the site's "blend" component with one `byte_edit`
 * ability that carries the source images. The prompt keeps the `##` lead the
 * web editor writes in front of a prompt that has references.
 */
function blendDraftFor(model: string, prompt: string, negativePrompt: string, seed: number, strength: number, ratioType: number, size: RatioSize, resolution: string, sources: UploadedImage[]): string {
  const id = (): string => randomUUID();
  const component = {
    type: "image_base_component",
    id: id(),
    min_version: "3.0.2",
    aigc_mode: "workbench",
    metadata: { type: "", id: id(), created_platform: 3, created_platform_version: "", created_time_in_ms: String(Date.now()), created_did: "" },
    generate_type: "blend",
    abilities: {
      type: "",
      id: id(),
      blend: {
        type: "",
        id: id(),
        min_features: [],
        core_param: {
          type: "",
          id: id(),
          model,
          prompt: `##${prompt}`,
          negative_prompt: negativePrompt,
          seed,
          sample_strength: strength,
          image_ratio: ratioType,
          large_image_info: { type: "", id: id(), height: size.height, width: size.width, resolution_type: resolution },
          intelligent_ratio: false,
          generate_type: 0
        },
        ability_list: [{
          type: "",
          id: id(),
          name: "byte_edit",
          image_uri_list: sources.map((image) => image.uri),
          image_list: sources.map((image) => ({ type: "image", id: id(), source_from: "upload", platform_type: 1, name: "", image_uri: image.uri, width: image.width, height: image.height, format: "", title: "", uri: image.uri })),
          strength: strength
        }],
        prompt_placeholder_info_list: [{ type: "", id: id(), ability_index: 0 }],
        postedit_param: { type: "", id: id(), generate_type: 0 }
      },
      gen_option: { type: "", id: id(), gen_count: 1, generate_all: false }
    }
  };
  return JSON.stringify({ type: "draft", id: id(), min_version: "3.0.2", min_features: [], is_from_tsn: true, version: DA_VERSION, main_component_id: component.id, component_list: [component] });
}

/** The nearest Dreamina ratio to a pixel size. */
function nearestRatio(width: number, height: number): string {
  const target = width / height;
  let best = "1:1";
  let bestDiff = Infinity;
  for (const key of Object.keys(RATIO_TYPES)) {
    const [w, h] = key.split(":").map(Number);
    const diff = Math.abs(w / h - target);
    if (diff < bestDiff) { best = key; bestDiff = diff; }
  }
  return best;
}

const MAX_REFERENCE_IMAGES = 9;
const MAX_REFERENCE_VIDEOS = 3;
const MAX_REFERENCE_AUDIOS = 3;
/** Chrome accepts at most 1 MiB per host-to-extension message, so the page receives uploads in pieces. */
const UPLOAD_PIECE_CHARS = 400_000;
/** One upload request in the tab. A reference video can take minutes on a slow line. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

interface PageFetchRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** Text body, or the id of base64 pieces already staged in the page. */
  body?: { text: string } | { staged: string };
}

/** Run one request in the Dreamina tab, so its origin and cookies apply. */
async function pageFetch(request: PageFetchRequest, signal?: AbortSignal): Promise<{ status: number; text: string }> {
  if (signal?.aborted) throw new Error("Dreamina generation aborted");
  const expression = `(async () => {
    const a = ${JSON.stringify(request)};
    let body;
    if (a.body && "staged" in a.body) {
      try {
        const binary = atob(window.__ntUp[a.body.staged]);
        body = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      } finally {
        if (window.__ntUp) delete window.__ntUp[a.body.staged];
      }
    } else if (a.body) {
      body = a.body.text;
    }
    const response = await fetch(a.url, { method: a.method, headers: a.headers, body, credentials: "omit" });
    return { status: response.status, text: await response.text() };
  })()`;
  const raw = (await runner().evaluate(expression, UPLOAD_TIMEOUT_MS, signal)) as { status?: unknown; text?: unknown } | null;
  if (!raw || typeof raw !== "object" || typeof raw.status !== "number" || typeof raw.text !== "string") {
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "upload-fetch",
      `Dreamina upload request (${request.method}) returned an unexpected response shape`,
      { url: stripUrlQuery(request.url), expected: "{ status: number, text: string }", observed: summarizeObjectShape(raw) }
    );
  }
  return { status: raw.status, text: raw.text };
}

/** Remove a staged upload buffer from the page, ignoring cleanup errors. */
async function clearStagedBytes(id: string): Promise<void> {
  await runner()
    .evaluate(`(() => { window.__ntUp ??= {}; delete window.__ntUp[${JSON.stringify(id)}]; return true; })()`, TAB_CALL_TIMEOUT_MS)
    .catch(() => undefined);
}

/** Stage `bytes` in the page as base64 pieces and return the staging id. */
async function stageBytes(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
  const id = randomUUID();
  const base64 = Buffer.from(bytes).toString("base64");
  try {
    for (let at = 0; at < base64.length; at += UPLOAD_PIECE_CHARS) {
      if (signal?.aborted) throw new Error("Dreamina generation aborted");
      const piece = base64.slice(at, at + UPLOAD_PIECE_CHARS);
      await runner().evaluate(
        `(() => { window.__ntUp ??= {}; window.__ntUp[${JSON.stringify(id)}] = (window.__ntUp[${JSON.stringify(id)}] ?? "") + ${JSON.stringify(piece)}; return true; })()`,
        TAB_CALL_TIMEOUT_MS,
        signal
      );
    }
    if (signal?.aborted) throw new Error("Dreamina generation aborted");
    await runner().evaluate(
      `(() => { window.__ntUp ??= {}; window.__ntUp[${JSON.stringify(id)}] ??= ""; return true; })()`,
      TAB_CALL_TIMEOUT_MS,
      signal
    );
    return id;
  } catch (error) {
    await clearStagedBytes(id);
    throw error;
  }
}

const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string): Buffer => createHmac("sha256", key).update(data).digest();
const encodeQuery = (value: string): string => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

interface UploadToken {
  access_key_id: string;
  secret_access_key: string;
  session_token: string;
  space_name: string;
  upload_domain: string;
  region?: string;
}

/** AWS Signature V4 headers for an ImageX or VOD call, which signs only the amz headers. */
function imagexHeaders(token: UploadToken, method: "GET" | "POST", query: Record<string, string>, payload: string, service: "imagex" | "vod" = "imagex"): Record<string, string> {
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const region = !token.region || token.region.length <= 3 ? "ap-singapore-1" : token.region;
  const headers: Record<string, string> = { "x-amz-date": amzDate, "x-amz-security-token": token.session_token };
  if (method === "POST") headers["x-amz-content-sha256"] = sha256Hex(payload);
  const signedNames = Object.keys(headers).sort();
  const canonicalQuery = Object.keys(query).sort().map((k) => `${encodeQuery(k)}=${encodeQuery(query[k])}`).join("&");
  const canonicalHeaders = signedNames.map((n) => `${n}:${headers[n]}\n`).join("");
  const canonical = [method, "/", canonicalQuery, canonicalHeaders, signedNames.join(";"), sha256Hex(payload)].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${token.secret_access_key}`, day), region), service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  if (method === "POST") { headers["Content-Type"] = "application/json"; }
  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${token.access_key_id}/${scope}, SignedHeaders=${signedNames.join(";")}, Signature=${signature}`
  };
}

interface ApplyResult {
  Result?: { UploadAddress?: { StoreInfos?: Array<{ StoreUri: string; Auth: string }>; UploadHosts?: string[]; SessionKey?: string } };
}
interface CommitResult {
  Result?: { PluginResult?: Array<{ ImageUri: string; ImageWidth: number; ImageHeight: number }> };
}

const REQUIRED_UPLOAD_TOKEN_FIELDS = [
  "access_key_id",
  "secret_access_key",
  "session_token",
  "space_name",
  "upload_domain"
] as const;

function assertUploadToken(token: unknown, phase: string): UploadToken {
  const candidate =
    token !== null && typeof token === "object" && !Array.isArray(token)
      ? (token as Partial<UploadToken>)
      : null;
  const missingFields = REQUIRED_UPLOAD_TOKEN_FIELDS.filter((field) => {
    const value = candidate?.[field];
    return typeof value !== "string" || value.length === 0;
  });
  if (!candidate || missingFields.length > 0) {
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      phase,
      candidate && missingFields.length > 0
        ? `Dreamina get_upload_token returned an incomplete upload token (missing: ${missingFields.join(", ")})`
        : "Dreamina get_upload_token returned an incomplete upload token",
      {
        expected: [...REQUIRED_UPLOAD_TOKEN_FIELDS],
        observed: {
          missingFields,
          shape: summarizeObjectShape(token)
        }
      }
    );
  }
  return candidate as UploadToken;
}

/**
 * Parse credential or apply-upload JSON without retaining raw response excerpts
 * that may include upload credentials, `Auth` tokens, or `SessionKey` values.
 */
function parseCredentialSafeJsonResponse(phase: string, status: number, bodyText: string, url: string): unknown {
  try {
    return parseContractJsonResponse({
      provider: "dreamina",
      phase,
      status,
      bodyText,
      url: stripUrlQuery(url)
    });
  } catch (error) {
    if (error instanceof WebProviderContractError) {
      const { rawSample: _omitted, ...safeDiagnostics } = error.diagnostics;
      let parsedShape: unknown;
      try {
        parsedShape = summarizeObjectShape(JSON.parse(bodyText));
      } catch {
        parsedShape = undefined;
      }
      const observedPayload: { bodyLength: number; shape?: unknown } = {
        bodyLength: bodyText.length
      };
      if (parsedShape !== undefined) {
        observedPayload.shape = parsedShape;
      }
      throw new WebProviderContractError(
        error.provider,
        error.code,
        error.phase,
        error.message,
        {
          ...safeDiagnostics,
          url: stripUrlQuery(url),
          observed: observedPayload
        }
      );
    }
    throw error;
  }
}

/** Upload an image through ImageX the way the web app does and return its store URI. */
function uploadImage(bytes: Uint8Array, signal?: AbortSignal): Promise<UploadedImage> {
  return retryOnTabLoss("image upload", () => uploadImageOnce(bytes, signal));
}

async function uploadImageOnce(bytes: Uint8Array, signal?: AbortSignal): Promise<UploadedImage> {
  const token = assertUploadToken(await callApi<UploadToken>("/mweb/v1/get_upload_token", { scene: 2 }, signal), "get_upload_token");
  const userId = await accountUserId(TAB_CALL_TIMEOUT_MS, signal);

  const applyQuery = { Action: "ApplyImageUpload", Version: "2018-08-01", ServiceId: token.space_name, FileSize: String(bytes.length), s: Math.random().toString(36).slice(2, 13), device_platform: "web" };
  const applyUrl = `https://${token.upload_domain}/?${Object.entries(applyQuery).map(([k, v]) => `${encodeQuery(k)}=${encodeQuery(v)}`).join("&")}`;
  const apply = await pageFetch({ url: applyUrl, method: "GET", headers: imagexHeaders(token, "GET", applyQuery, "") }, signal);
  const applyParsed = parseCredentialSafeJsonResponse("ApplyImageUpload", apply.status, apply.text, applyUrl) as ApplyResult | null;
  const address = applyParsed && typeof applyParsed === "object" ? applyParsed.Result?.UploadAddress : undefined;
  const store = address?.StoreInfos?.[0];
  const host = address?.UploadHosts?.[0];
  if (!store || !store.StoreUri || !store.Auth || !host || !address?.SessionKey) {
    const missingFields: string[] = [];
    if (!store) {
      missingFields.push("Result.UploadAddress.StoreInfos[0]");
    } else {
      if (!store.StoreUri) missingFields.push("Result.UploadAddress.StoreInfos[0].StoreUri");
      if (!store.Auth) missingFields.push("Result.UploadAddress.StoreInfos[0].Auth");
    }
    if (!host) missingFields.push("Result.UploadAddress.UploadHosts[0]");
    if (!address?.SessionKey) missingFields.push("Result.UploadAddress.SessionKey");
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "ApplyImageUpload",
      `Dreamina image upload was refused (ApplyImageUpload HTTP ${apply.status}; missing: ${missingFields.join(", ")})`,
      {
        url: stripUrlQuery(applyUrl),
        httpStatus: apply.status,
        expected: "Result.UploadAddress with StoreInfos, UploadHosts, SessionKey",
        observed: {
          missingFields,
          shape: summarizeObjectShape(applyParsed),
          uploadAddressShape: summarizeObjectShape(address)
        }
      }
    );
  }

  let staged: string | null = null;
  let uploadCompleted = false;
  let upload: { status: number; text: string };
  try {
    staged = await stageBytes(bytes, signal);
    upload = await pageFetch({
      url: `https://${host}/upload/v1/${store.StoreUri}`,
      method: "POST",
      headers: {
        Authorization: store.Auth,
        "Content-CRC32": (crc32(bytes) >>> 0).toString(16).padStart(8, "0"),
        "X-Storage-U": userId,
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="undefined"'
      },
      body: { staged }
    }, signal);
    uploadCompleted = true;
  } finally {
    if (staged && !uploadCompleted) await clearStagedBytes(staged);
  }
  if (upload.status !== 200) {
    const sample = truncateDiagnosticSample(upload.text, 240);
    throw new Error(`Dreamina image upload failed (HTTP ${upload.status})${sample ? `: ${sample}` : ""}`);
  }

  const commitQuery = { Action: "CommitImageUpload", Version: "2018-08-01", ServiceId: token.space_name };
  const commitBody = JSON.stringify({ SessionKey: address.SessionKey });
  const commitUrl = `https://${token.upload_domain}/?${Object.entries(commitQuery).map(([k, v]) => `${encodeQuery(k)}=${encodeQuery(v)}`).join("&")}`;
  const commit = await pageFetch({
    url: commitUrl,
    method: "POST",
    headers: imagexHeaders(token, "POST", commitQuery, commitBody),
    body: { text: commitBody }
  }, signal);
  const commitParsed = parseContractJsonResponse({
    provider: "dreamina",
    phase: "CommitImageUpload",
    status: commit.status,
    bodyText: commit.text,
    url: stripUrlQuery(commitUrl)
  }) as CommitResult | null;
  const result = commitParsed && typeof commitParsed === "object" ? commitParsed.Result?.PluginResult?.[0] : undefined;
  if (!result?.ImageUri) {
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "CommitImageUpload",
      `Dreamina image upload could not be committed (HTTP ${commit.status})`,
      { url: stripUrlQuery(commitUrl), httpStatus: commit.status, expected: "Result.PluginResult[0].ImageUri", rawSample: truncateDiagnosticSample(commit.text, 240) }
    );
  }
  await callApi("/mweb/v1/imagex/submit_audit_job", { uri_list: [result.ImageUri] }, signal);
  return { uri: result.ImageUri, width: result.ImageWidth, height: result.ImageHeight };
}

/** A video stored in Dreamina's VOD store, ready to reference in a draft. */
interface UploadedVideo { vid: string; width: number; height: number; durationMs: number }

interface VodApplyResult {
  Result?: { InnerUploadAddress?: { UploadNodes?: Array<{ Vid?: string; UploadHost?: string; SessionKey?: string; StoreInfos?: Array<{ StoreUri: string; Auth: string }> }> } };
}
interface VodCommitResult {
  Result?: { Results?: Array<{ Vid?: string; VideoMeta?: { Width?: number; Height?: number; Duration?: number } }> };
}

/** Upload a video or audio file through VOD the way the web app does and return its vid and size. VOD files audio as `video`. */
function uploadVideo(bytes: Uint8Array, signal?: AbortSignal): Promise<UploadedVideo> {
  return retryOnTabLoss("video upload", () => uploadVideoOnce(bytes, signal));
}

async function uploadVideoOnce(bytes: Uint8Array, signal?: AbortSignal): Promise<UploadedVideo> {
  const token = assertUploadToken(await callApi<UploadToken>("/mweb/v1/get_upload_token", { scene: 1 }, signal), "get_upload_token");
  const userId = await accountUserId(TAB_CALL_TIMEOUT_MS, signal);

  const applyQuery = { Action: "ApplyUploadInner", Version: "2020-11-19", SpaceName: token.space_name, FileType: "video", IsInner: "1", FileSize: String(bytes.length), s: Math.random().toString(36).slice(2, 13), device_platform: "web" };
  const url = (query: Record<string, string>): string => `https://${token.upload_domain}/?${Object.entries(query).map(([k, v]) => `${encodeQuery(k)}=${encodeQuery(v)}`).join("&")}`;
  const applyUrl = url(applyQuery);
  const apply = await pageFetch({ url: applyUrl, method: "GET", headers: imagexHeaders(token, "GET", applyQuery, "", "vod") }, signal);
  const applyParsed = parseCredentialSafeJsonResponse("ApplyUploadInner", apply.status, apply.text, applyUrl) as VodApplyResult | null;
  const node = applyParsed && typeof applyParsed === "object" ? applyParsed.Result?.InnerUploadAddress?.UploadNodes?.[0] : undefined;
  const store = node?.StoreInfos?.[0];
  if (!store || !store.StoreUri || !store.Auth || !node?.UploadHost || !node.SessionKey) {
    const missingFields: string[] = [];
    if (!node) {
      missingFields.push("Result.InnerUploadAddress.UploadNodes[0]");
    } else {
      if (!store) {
        missingFields.push("Result.InnerUploadAddress.UploadNodes[0].StoreInfos[0]");
      } else {
        if (!store.StoreUri) missingFields.push("Result.InnerUploadAddress.UploadNodes[0].StoreInfos[0].StoreUri");
        if (!store.Auth) missingFields.push("Result.InnerUploadAddress.UploadNodes[0].StoreInfos[0].Auth");
      }
      if (!node.UploadHost) missingFields.push("Result.InnerUploadAddress.UploadNodes[0].UploadHost");
      if (!node.SessionKey) missingFields.push("Result.InnerUploadAddress.UploadNodes[0].SessionKey");
    }
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "ApplyUploadInner",
      `Dreamina video upload was refused (ApplyUploadInner HTTP ${apply.status}; missing: ${missingFields.join(", ")})`,
      {
        url: stripUrlQuery(applyUrl),
        httpStatus: apply.status,
        expected: "Result.InnerUploadAddress.UploadNodes[0]",
        observed: {
          missingFields,
          shape: summarizeObjectShape(applyParsed),
          uploadNodeShape: summarizeObjectShape(node)
        }
      }
    );
  }

  let staged: string | null = null;
  let uploadCompleted = false;
  let upload: { status: number; text: string };
  try {
    staged = await stageBytes(bytes, signal);
    upload = await pageFetch({
      url: `https://${node.UploadHost}/upload/v1/${store.StoreUri}`,
      method: "POST",
      headers: {
        Authorization: store.Auth,
        "Content-CRC32": (crc32(bytes) >>> 0).toString(16).padStart(8, "0"),
        "X-Storage-U": userId,
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="undefined"'
      },
      body: { staged }
    }, signal);
    uploadCompleted = true;
  } finally {
    if (staged && !uploadCompleted) await clearStagedBytes(staged);
  }
  if (upload.status !== 200) {
    const sample = truncateDiagnosticSample(upload.text, 240);
    throw new Error(`Dreamina video upload failed (HTTP ${upload.status})${sample ? `: ${sample}` : ""}`);
  }

  const commitQuery = { Action: "CommitUploadInner", Version: "2020-11-19", SpaceName: token.space_name };
  const commitBody = JSON.stringify({ SessionKey: node.SessionKey, Functions: [{ name: "GetMeta" }] });
  const commitUrl = url(commitQuery);
  const commit = await pageFetch({
    url: commitUrl,
    method: "POST",
    headers: imagexHeaders(token, "POST", commitQuery, commitBody, "vod"),
    body: { text: commitBody }
  }, signal);
  const commitParsed = parseContractJsonResponse({
    provider: "dreamina",
    phase: "CommitUploadInner",
    status: commit.status,
    bodyText: commit.text,
    url: stripUrlQuery(commitUrl)
  }) as VodCommitResult | null;
  const result = commitParsed && typeof commitParsed === "object" ? commitParsed.Result?.Results?.[0] : undefined;
  if (!result?.Vid) {
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "CommitUploadInner",
      `Dreamina video upload could not be committed (HTTP ${commit.status})`,
      { url: stripUrlQuery(commitUrl), httpStatus: commit.status, expected: "Result.Results[0].Vid", rawSample: truncateDiagnosticSample(commit.text, 240) }
    );
  }
  const meta = result.VideoMeta;
  return { vid: result.Vid, width: meta?.Width ?? 0, height: meta?.Height ?? 0, durationMs: Math.round((meta?.Duration ?? 0) * 1000) };
}

/** Ask Dreamina's review whether it accepts these references for this model. */
async function auditReferences(model: string, images: UploadedImage[], videos: UploadedVideo[] = [], audios: UploadedVideo[] = [], signal?: AbortSignal): Promise<void> {
  const data = await callApi<{ result_list?: Array<{ audit_decision?: number }> }>("/mweb/v1/execute_generate_audit", {
    scene: 2,
    model_key: model,
    material_list: [
      ...images.map((image) => ({ uri: image.uri, material_type: 1 })),
      ...videos.map((video) => ({ vid: video.vid, material_type: 2 })),
      ...audios.map((audio) => ({ vid: audio.vid, material_type: 3 }))
    ]
  }, signal);
  if (!data || typeof data !== "object") {
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "/mweb/v1/execute_generate_audit",
      "Dreamina execute_generate_audit returned a non-object data payload",
      { expected: "{ result_list?: Array<{ audit_decision?: number }> }", rawSample: truncateDiagnosticSample(data, 240) }
    );
  }
  const rejected = (data.result_list ?? []).findIndex((entry) => entry.audit_decision !== 1);
  if (rejected >= 0) {
    const kind = rejected < images.length ? `image ${rejected + 1}` : rejected < images.length + videos.length ? `video ${rejected - images.length + 1}` : `audio ${rejected - images.length - videos.length + 1}`;
    throw new Error(`Dreamina review rejected reference ${kind}`);
  }
}

type MetaPart = { type: ""; id: string; meta_type: "text" | "image" | "video" | "audio"; text: string; material_ref?: { type: ""; id: string; material_idx: number } };

/**
 * Split a prompt on `[Image N]`, `[Video N]` and `[Audio N]` markers into the
 * segments the site's editor produces: every image, video and audio leads,
 * then the prompt follows with each marker as an inline mention of its
 * material. A material's index counts images first, then videos, then audios.
 */
function referenceMeta(prompt: string, imageCount: number, videoCount = 0, audioCount = 0): MetaPart[] {
  const counts = { image: imageCount, video: videoCount, audio: audioCount };
  const offsets = { image: 0, video: imageCount, audio: imageCount + videoCount };
  const media = (kind: "image" | "video" | "audio", index: number): MetaPart => ({ type: "", id: randomUUID(), meta_type: kind, text: "", material_ref: { type: "", id: randomUUID(), material_idx: offsets[kind] + index } });
  const text = (value: string): MetaPart => ({ type: "", id: randomUUID(), meta_type: "text", text: value });
  // Captured from the web app: the materials always lead, in order, even when
  // the prompt mentions them again inline.
  const parts: MetaPart[] = [
    ...Array.from({ length: imageCount }, (_, i) => media("image", i)),
    ...Array.from({ length: videoCount }, (_, i) => media("video", i)),
    ...Array.from({ length: audioCount }, (_, i) => media("audio", i))
  ];
  let last = 0;
  for (const match of prompt.matchAll(/\[(Image|Video|Audio) (\d+)\]/g)) {
    const kind = match[1].toLowerCase() as "image" | "video" | "audio";
    const index = Number(match[2]) - 1;
    if (index < 0 || index >= counts[kind]) throw new Error(`The prompt refers to [${match[1]} ${match[2]}] but only ${counts[kind]} reference ${kind}(s) were given`);
    if (match.index > last) parts.push(text(prompt.slice(last, match.index)));
    parts.push(media(kind, index));
    last = match.index + match[0].length;
  }
  if (last < prompt.length) parts.push(text(prompt.slice(last)));
  return parts;
}

/** The still frames that bound a clip: the first, and optionally the last. */
interface FrameImages { first: UploadedImage; last?: UploadedImage }

function videoDraftFor(model: string, prompt: string, seed: number, ratio: string, resolution: string, durationMs: number, submitId: string, references: UploadedImage[] = [], frames?: FrameImages, videos: UploadedVideo[] = [], audios: UploadedVideo[] = []): string {
  const id = (): string => randomUUID();
  // Seedance 2.5's 480p preview model renders in Dreamina's draft mode. The web
  // app marks the input as a draft on the current schema version, and the API
  // answers "invalid parameter" (ret 1000) without it.
  const draftMode = model.endsWith("_draft");
  const frameImage = (image: UploadedImage) => ({ type: "image", source_from: "upload", platform_type: 1, name: "", image_uri: image.uri, aigc_image: {}, width: image.width, height: image.height, format: "", uri: image.uri });
  const videoInput: Record<string, unknown> = {
    type: "",
    id: id(),
    min_version: draftMode ? DA_VERSION : references.length + videos.length + audios.length > 0 ? "3.3.9" : "3.0.5",
    prompt: references.length + videos.length + audios.length > 0 ? "" : prompt,
    ...(draftMode && { is_draft_mode: true }),
    video_mode: 2,
    fps: VIDEO_FPS,
    duration_ms: durationMs,
    resolution,
    idip_meta_list: [],
  };
  if (frames) {
    videoInput.first_frame_image = frameImage(frames.first);
    if (frames.last) {
      videoInput.end_frame_image = frameImage(frames.last);
      videoInput.ending_control = "1.0";
    }
  }
  if (references.length + videos.length + audios.length > 0) {
    videoInput.unified_edit_input = {
      material_list: [...references.map((image) => ({
        type: "",
        id: id(),
        material_type: "image",
        image_info: { type: "image", source_from: "upload", platform_type: 1, name: "", image_uri: image.uri, aigc_image: {}, width: image.width, height: image.height, format: "", title: "", uri: image.uri }
      })), ...videos.map((video) => ({
        type: "",
        id: id(),
        material_type: "video",
        video_info: { type: "video", source_from: "upload", name: "", vid: video.vid, fps: 0, width: video.width, height: video.height, duration: video.durationMs }
      })), ...audios.map((audio) => ({
        type: "",
        id: id(),
        material_type: "audio",
        audio_info: { type: "audio", source_from: "upload", vid: audio.vid, duration: audio.durationMs, name: "" }
      }))],
      meta_list: referenceMeta(prompt, references.length, videos.length, audios.length)
    };
  }
  const component = {
    type: "video_base_component",
    id: id(),
    min_version: "1.0.0",
    aigc_mode: "workbench",
    metadata: { type: "", id: id(), created_platform: 3, created_platform_version: "", created_time_in_ms: String(Date.now()), created_did: "" },
    generate_type: "gen_video",
    abilities: {
      type: "",
      id: id(),
      gen_video: {
        type: "",
        id: id(),
        text_to_video_params: {
          type: "",
          id: id(),
          video_gen_inputs: [videoInput],
          video_aspect_ratio: ratio,
          seed,
          model_req_key: model,
          priority: 0
        },
        video_task_extra: JSON.stringify({ isDefaultSeed: 1, originSubmitId: submitId, isRegenerate: false, enterFrom: "click", position: "page_bottom_box", promptType: "original_prompt", ...(frames ? { functionMode: "first_last_frames", generatorFeature: "firstLastFrames" } : { functionMode: "omni_reference", generatorFeature: "omniReference" }), batchNumber: 1, hasRejectedAudit: 0 })
      }
    },
    process_type: 1
  };
  // Captured from the web app: reference input declares the unified-edit
  // feature on the 3.3.9 schema, and every Seedance 2.5 model the 2.5 result
  // action.
  const unifiedEdit = references.length + videos.length + audios.length > 0;
  const minFeatures = [
    ...(unifiedEdit ? ["AIGC_Video_UnifiedEdit"] : []),
    ...(model.includes("seedance_45") ? ["AIGC_Video_Seedance25ResultAction"] : [])
  ];
  const minVersion = draftMode ? DA_VERSION : unifiedEdit ? "3.3.9" : "3.0.5";
  return JSON.stringify({ type: "draft", id: id(), min_version: minVersion, min_features: minFeatures, is_from_tsn: true, version: DA_VERSION, main_component_id: component.id, component_list: [component] });
}

/** The draft scene of each recreate mode, as the web app names it. */
const RECREATE_SCENES: Record<VideoRecreateMode, string> = { creative_remix: "ad_replicate", object_swap: "object_swap", motion_transfer: "motion_transfer" };
const MAX_RECREATE_IMAGES = 30;
/** From the recast model's live config. */
const RECREATE_RESOLUTIONS = ["480p", "720p", "1080p"];

/**
 * Recreate draft, captured from the web app's motion transfer submit: a
 * `scenario_tool_gen_video` component whose scenario binds the source video
 * and the reference images to slots. The prompt carries only the user's text.
 */
export function recreateDraftFor(mode: VideoRecreateMode, model: string, prompt: string, resolution: string, video: UploadedVideo, images: UploadedImage[]): string {
  const id = (): string => randomUUID();
  const scenario = {
    id: id(),
    min_version: "3.3.35",
    min_features: ["AIGC_Scenario"],
    scene: RECREATE_SCENES[mode],
    material_list: [
      { material_type: "video", video_info: { type: "video", source_from: "upload", name: "", vid: video.vid, fps: 0, width: video.width, height: video.height, duration: video.durationMs } },
      ...images.map((image) => ({ material_type: "image", image_info: { type: "image", source_from: "upload", platform_type: 1, name: "", image_uri: image.uri, width: image.width, height: image.height, format: "", title: mode === "motion_transfer" ? "subject" : "", uri: image.uri } }))
    ],
    material_bindings: [
      { slot_id: "source", role: "source", material_idxs: [0] },
      ...(images.length > 0 ? [{ slot_id: "reference", role: "reference", material_idxs: images.map((_, i) => i + 1) }] : [])
    ],
    text_inputs: prompt ? [{ id: id(), key: "prompt", enabled: true, meta_list: [{ id: id(), meta_type: "text", text: prompt }] }] : [],
    params: { duration_ms: video.durationMs, resolution, model_req_key: model }
  };
  const component = {
    type: "video_base_component",
    id: id(),
    min_version: "1.0.0",
    aigc_mode: "workbench",
    gen_type: 110,
    metadata: { type: "", id: id(), created_platform: 3, created_platform_version: "", created_time_in_ms: String(Date.now()), created_did: "" },
    generate_type: "scenario_tool_gen_video",
    abilities: { type: "", id: id(), scenario }
  };
  return JSON.stringify({ type: "draft", id: id(), min_version: "3.3.35", min_features: ["AIGC_Scenario"], is_from_tsn: true, version: "3.3.40", main_component_id: component.id, component_list: [component] });
}

/** Submit a generation and poll until it finishes, then return the finished record. */
async function submitAndAwait(body: Record<string, unknown>, submitId: string, timeoutMs: number, signal?: AbortSignal): Promise<HistoryRecord> {
  if (signal?.aborted) {
    throw new DreaminaSubmitRejectedError("Dreamina generation aborted");
  }
  // A lost tab leaves the submit's outcome unknown: Dreamina may already run
  // (and bill) the job. Sending it again could pay twice, so the job is looked
  // up by its submit id instead, and only a job that never appears fails.
  let unconfirmed: Error | null = null;
  try {
    await callApi(GENERATE_PATH, body, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof WebProviderContractError) throw error;
    if (!tabLost(error) && !stalled(error)) {
      throw new DreaminaSubmitRejectedError(error instanceof Error ? error.message : String(error), { cause: error });
    }
    unconfirmed = error as Error;
    log.warn("Dreamina submit has no answer, looking the job up by id", { submitId, error: unconfirmed.message });
  }
  log.info("Dreamina generation submitted", { submitId, timeoutMs, confirmed: !unconfirmed });
  // A confirmed submit is a job on Dreamina: its id tells the caller that
  // credits are in use. An unconfirmed one is recorded once the history shows it.
  if (!unconfirmed) await recordGenerationReceiptAsync({ provider_request_id: submitId });
  return awaitJob(submitId, timeoutMs, signal, unconfirmed);
}

/** Dreamina answered the submit with an error, so no job runs. */
class DreaminaSubmitRejectedError extends Error {}

/** The job is not in Dreamina's history: it never arrived, or the history dropped it. */
class DreaminaJobMissingError extends Error {}

/** A job that Dreamina itself reported as failed. Asking again for the same job cannot help. */
class DreaminaJobFailedError extends Error {}

/**
 * Poll the job `submitId` until it finishes and return its record. A job that
 * does not show in the history within {@link UNCONFIRMED_SUBMIT_GRACE_MS} is
 * missing, when its submit was not confirmed (`unconfirmed`) or when it is an
 * older job picked up again (`unconfirmed` is null and `resumed` is true).
 */
async function awaitJob(submitId: string, timeoutMs: number, signal?: AbortSignal, unconfirmed: Error | null = null, resumed = false): Promise<HistoryRecord> {
  const started = Date.now();
  const deadline = started + timeoutMs;
  let pollFailures = 0;
  let lastStatus: number | undefined;
  let seen = false;
  for (;;) {
    await sleep(POLL_INTERVAL_MS, signal);
    let history: Record<string, HistoryRecord>;
    try {
      history = await callApi<Record<string, HistoryRecord>>("/mweb/v1/get_history_by_ids", { submit_ids: [submitId] }, signal);
    } catch (error) {
      if (
        signal?.aborted ||
        (error instanceof WebProviderContractError && error.code !== "TRANSIENT_HTTP_ERROR")
      ) {
        throw error;
      }
      // Reading the history is idempotent, and Dreamina answers it with a
      // transient error while a fresh task registers. The submit is never retried.
      log.warn("Dreamina poll failed", { submitId, pollFailures: pollFailures + 1, error: error instanceof Error ? error.message : String(error) });
      if (++pollFailures > MAX_POLL_FAILURES) throw error;
      if (Date.now() > deadline) {
        throw new Error(`Dreamina generation ${submitId} timed out after ${timeoutMs / 1000}s (last task status ${lastStatus ?? "none"}, last poll failed: ${error instanceof Error ? error.message : String(error)})`);
      }
      continue;
    }
    if (!history || typeof history !== "object" || Array.isArray(history)) {
      throw new WebProviderContractError(
        "dreamina",
        "API_CONTRACT_DRIFT",
        "/mweb/v1/get_history_by_ids",
        "Dreamina get_history_by_ids returned an unexpected non-object data payload",
        {
          expected: "Record<submitId, HistoryRecord>",
          observed: history === null ? "null" : Array.isArray(history) ? "array" : typeof history,
          rawSample: truncateDiagnosticSample(history, 240)
        }
      );
    }
    pollFailures = 0;
    const record = history[submitId];
    if (record !== undefined && (record === null || typeof record !== "object" || Array.isArray(record))) {
      throw new WebProviderContractError(
        "dreamina",
        "API_CONTRACT_DRIFT",
        "/mweb/v1/get_history_by_ids",
        `Dreamina get_history_by_ids returned an unexpected history entry for ${submitId}`,
        {
          expected: "HistoryRecord object",
          observed: record === null ? "null" : Array.isArray(record) ? "array" : typeof record,
          rawSample: truncateDiagnosticSample(record, 240)
        }
      );
    }
    if (record) {
      if (!seen && (unconfirmed || resumed)) await recordGenerationReceiptAsync({ provider_request_id: submitId });
      seen = true;
    } else if (!seen && (unconfirmed || resumed) && Date.now() - started > UNCONFIRMED_SUBMIT_GRACE_MS) {
      throw new DreaminaJobMissingError(unconfirmed
        ? `Dreamina generation ${submitId} did not reach Dreamina before the tab was lost (${unconfirmed.message}). Keep the Dreamina tab open and try again`
        : `Dreamina generation ${submitId} is no longer in the Dreamina history`);
    }
    const status = record?.task?.status;
    if (status !== lastStatus) {
      log.info("Dreamina task status", { submitId, status, hasRecord: record !== undefined, elapsedMs: Date.now() - started });
      lastStatus = status;
    }
    if (status === TASK_DONE) return record!;
    // A recreate job that fails its input review keeps task status 10 and
    // reports the failure only through `fail_code` and `finish_time`.
    const failedEarly = Boolean(record?.finish_time) && Boolean(record?.fail_code) && record?.fail_code !== "0";
    if (status === TASK_FAILED || failedEarly) {
      const reason = [record?.fail_msg, record?.fail_starling_message].filter(Boolean).join(": ") || "unknown reason";
      throw new DreaminaJobFailedError(`Dreamina generation failed: ${reason} (fail_code ${record?.fail_code ?? "unknown"})`);
    }
    if (Date.now() > deadline) {
      log.warn("Dreamina generation timed out", { submitId, lastStatus, record: JSON.stringify(record ?? null).slice(0, 2000) });
      throw new Error(`Dreamina generation ${submitId} timed out after ${timeoutMs / 1000}s (last task status ${lastStatus ?? "none"}). The job keeps running on Dreamina; the same request picks it up again instead of paying for a new one`);
    }
  }
}

const ISO_AUDIO_BRANDS = new Set(["M4A ", "M4B ", "M4P ", "f4a ", "mp4a"]);
const ISO_NON_AUDIO_BRANDS = new Set([
  "avif",
  "avis",
  "heic",
  "heix",
  "hevc",
  "mif1",
  "msf1",
  "M4V ",
  "qt  "
]);

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0
  );
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readIsoBox(
  bytes: Uint8Array,
  offset: number,
  end: number
): { type: string; headerSize: number; boxEnd: number } | null {
  if (offset + 8 > end) return null;
  const rawSize = readUInt32BE(bytes, offset);
  const type = readFourCC(bytes, offset + 4);
  if (rawSize === 0) {
    return { type, headerSize: 8, boxEnd: end };
  }
  if (rawSize === 1) {
    if (offset + 16 > end) return null;
    const hi = readUInt32BE(bytes, offset + 8);
    const lo = readUInt32BE(bytes, offset + 12);
    if (hi > 0x1fffff) return null;
    const size = hi * 0x100000000 + lo;
    if (size < 16 || offset + size > end) return null;
    return { type, headerSize: 16, boxEnd: offset + size };
  }
  if (rawSize < 8 || offset + rawSize > end) return null;
  return { type, headerSize: 8, boxEnd: offset + rawSize };
}

/**
 * Validate an ISO BMFF audio container (M4A/MP4 audio): requires valid box
 * bounds, a supported audio brand (rejecting AVIF/HEIF/video-only brands),
 * non-empty `mdat` media payload, and a `moov` audio (`soun`) track with no
 * video (`vide`) track.
 */
function isIsoBmffAudio(bytes: Uint8Array): boolean {
  if (bytes.length < 24) return false;
  const ftyp = readIsoBox(bytes, 0, bytes.length);
  if (!ftyp || ftyp.type !== "ftyp") return false;
  const ftypPayloadStart = ftyp.headerSize;
  const ftypPayloadLen = ftyp.boxEnd - ftypPayloadStart;
  if (ftypPayloadLen < 8 || ftypPayloadLen % 4 !== 0) return false;

  const brands: string[] = [readFourCC(bytes, ftypPayloadStart)];
  for (let p = ftypPayloadStart + 8; p + 4 <= ftyp.boxEnd; p += 4) {
    brands.push(readFourCC(bytes, p));
  }
  if (brands.some((brand) => ISO_NON_AUDIO_BRANDS.has(brand))) return false;
  if (!brands.some((brand) => ISO_AUDIO_BRANDS.has(brand))) return false;

  let hasMoov = false;
  let hasMediaData = false;
  let hasAudioTrack = false;
  let hasVideoTrack = false;

  let offset = ftyp.boxEnd;
  while (offset < bytes.length) {
    const box = readIsoBox(bytes, offset, bytes.length);
    if (!box) return false;
    if (box.type === "mdat" && box.boxEnd > offset + box.headerSize) {
      hasMediaData = true;
    } else if (box.type === "moov") {
      hasMoov = true;
      let moovOff = offset + box.headerSize;
      while (moovOff < box.boxEnd) {
        const child = readIsoBox(bytes, moovOff, box.boxEnd);
        if (!child) return false;
        if (child.type === "trak") {
          let trakOff = moovOff + child.headerSize;
          while (trakOff < child.boxEnd) {
            const trakChild = readIsoBox(bytes, trakOff, child.boxEnd);
            if (!trakChild) return false;
            if (trakChild.type === "mdia") {
              let mdiaOff = trakOff + trakChild.headerSize;
              while (mdiaOff < trakChild.boxEnd) {
                const mdiaChild = readIsoBox(bytes, mdiaOff, trakChild.boxEnd);
                if (!mdiaChild) return false;
                if (mdiaChild.type === "hdlr") {
                  if (mdiaChild.boxEnd - mdiaOff < mdiaChild.headerSize + 12) return false;
                  const handler = readFourCC(bytes, mdiaOff + mdiaChild.headerSize + 8);
                  if (handler === "soun") hasAudioTrack = true;
                  if (handler === "vide") hasVideoTrack = true;
                }
                mdiaOff = mdiaChild.boxEnd;
              }
            }
            trakOff = trakChild.boxEnd;
          }
        }
        moovOff = child.boxEnd;
      }
    }
    offset = box.boxEnd;
  }

  return hasMoov && hasMediaData && hasAudioTrack && !hasVideoTrack;
}

function validateDownloadedBytes(bytes: Uint8Array, mediaType: WebMediaKind, url: string): void {
  if (mediaType === "audio" && bytes instanceof Uint8Array && isIsoBmffAudio(bytes)) return;
  validateWebMediaBytes({ provider: "dreamina", mediaType, bytes, url: stripUrlQuery(url) });
}

function extractImageUrl(record: HistoryRecord): string {
  const url = record.item_list?.[0]?.image?.large_images?.[0]?.image_url;
  if (typeof url === "string" && url.length > 0) return url;
  if (Array.isArray(record.item_list) && record.item_list.length > 0) {
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "extract-image-url",
      "Dreamina finished without an image (unexpected item_list shape)",
      { expected: "item_list[0].image.large_images[0].image_url", rawSample: truncateDiagnosticSample(record.item_list[0], 240) }
    );
  }
  throw new WebProviderContractError(
    "dreamina",
    "POSTCONDITION_FAILED",
    "extract-image-url",
    "Dreamina finished without an image (the prompt may have been rejected by review)",
    { expected: "non-empty item_list with image_url", observed: { itemCount: record.item_list?.length ?? 0 } }
  );
}

function extractVideoUrl(record: HistoryRecord): string {
  const url = record.item_list?.[0]?.video?.transcoded_video?.origin?.video_url;
  if (typeof url === "string" && url.length > 0) return url;
  if (Array.isArray(record.item_list) && record.item_list.length > 0) {
    throw new WebProviderContractError(
      "dreamina",
      "API_CONTRACT_DRIFT",
      "extract-video-url",
      "Dreamina finished without a video (unexpected item_list shape)",
      { expected: "item_list[0].video.transcoded_video.origin.video_url", rawSample: truncateDiagnosticSample(record.item_list[0], 240) }
    );
  }
  throw new WebProviderContractError(
    "dreamina",
    "POSTCONDITION_FAILED",
    "extract-video-url",
    "Dreamina finished without a video",
    { expected: "non-empty item_list with video_url", observed: { itemCount: record.item_list?.length ?? 0 } }
  );
}

async function downloadOnce(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const limit = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, limit]) : limit;
  const response = await fetchExternalMedia(url, { signal: combined });
  if (!response.ok) throw new Error(`Dreamina download failed: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Fetch `url` inside the Dreamina tab, which can always reach Dreamina's CDN. */
async function downloadViaTab(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const expression = `(async () => {
    const response = await fetch(${JSON.stringify(url)}, { credentials: "omit", signal: AbortSignal.timeout(${DOWNLOAD_TIMEOUT_MS}) });
    if (!response.ok) throw new Error("Dreamina download failed in the tab: HTTP " + response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  })()`;
  const base64 = await evaluateBounded(expression, "the download", DOWNLOAD_TIMEOUT_MS + 15_000, signal);
  if (typeof base64 !== "string") {
    throw new WebProviderContractError(
      "dreamina",
      "POSTCONDITION_FAILED",
      "download",
      "Dreamina tab download returned a non-string payload",
      { url: stripUrlQuery(url), expected: "base64 string", observed: typeof base64 }
    );
  }
  return new Uint8Array(Buffer.from(base64, "base64"));
}

/**
 * Download a finished result. The job is paid for by now, so a slow or broken
 * connection gets a second attempt, then the tab's own connection.
 */
async function download(url: string, signal?: AbortSignal, mediaType: WebMediaKind = "image"): Promise<Uint8Array> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const bytes = await downloadOnce(url, signal);
      validateDownloadedBytes(bytes, mediaType, url);
      return bytes;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof WebProviderContractError && error.code === "CHALLENGE_DETECTED") throw error;
      lastError = error;
      log.warn("Dreamina download failed", { attempt, error: error instanceof Error ? error.message : String(error) });
    }
  }
  try {
    const bytes = await downloadViaTab(url, signal);
    validateDownloadedBytes(bytes, mediaType, url);
    return bytes;
  } catch (error) {
    if (signal?.aborted || error instanceof WebProviderContractError) throw error;
    log.warn("Dreamina download through the tab failed", { error: error instanceof Error ? error.message : String(error) });
    if (lastError instanceof WebProviderContractError) throw lastError;
    throw new Error(`Dreamina download failed: ${lastError instanceof Error ? lastError.message : String(lastError)}. The result is still in your Dreamina history`);
  }
}

function videoEnum(model: DreaminaVideoModelConfig, key: string): { values: Array<string | number>; defaultIndex: number } {
  const option = model.options?.find((o) => o.key === key)?.enum_val;
  const values = (option?.string_value ?? option?.int_value ?? []) as Array<string | number>;
  return { values, defaultIndex: option?.default_val_idx ?? 0 };
}

/** Seedance 2.x models list reference input as `unified_edit`, as an option or an input type. */
function takesReferences(model: DreaminaVideoModelConfig): boolean {
  return Boolean(model.options?.some((o) => o.key === "unified_edit")) || videoEnum(model, "input_media_type").values.includes("unified_edit");
}

/** Images and prompt for one omni-reference render. */
interface OmniInputs {
  prompt: string;
  references: Uint8Array[];
}

/**
 * Turn a start frame, an end frame and named references into omni-reference
 * input: every image becomes a reference, and the prompt opens with one
 * mention per image (`[Image 2] is Mara.`), which the draft turns into inline
 * image mentions. The caller's own references keep their numbers, so markers
 * already in the prompt still point at them. Named references past the
 * model's limit drop.
 */
function omniInputs(prompt: string, inputs: { references: readonly Uint8Array[]; first?: Uint8Array; last?: Uint8Array; named?: readonly NamedReferenceImage[] }): OmniInputs {
  const references = [...inputs.references];
  const mentions: string[] = [];
  const mention = (image: Uint8Array, says: (marker: string) => string): void => {
    references.push(image);
    mentions.push(says(`[Image ${references.length}]`));
  };
  if (inputs.first) mention(inputs.first, (m) => `${m} is the first frame.`);
  if (inputs.last) mention(inputs.last, (m) => `${m} is the last frame.`);
  for (const named of inputs.named ?? []) {
    if (references.length >= MAX_REFERENCE_IMAGES) {
      log.warn("Dreamina reference limit reached, dropping a named reference", { name: named.name, limit: MAX_REFERENCE_IMAGES });
      continue;
    }
    mention(named.image, (m) => (named.name ? `${m} is ${named.name}.` : `${m} is a reference.`));
  }
  return { prompt: [mentions.join(" "), prompt].filter((part) => part.trim().length > 0).join("\n\n"), references };
}

function videoInputTypes(model: DreaminaVideoModelConfig): string[] {
  return videoEnum(model, "input_media_type").values.map(String);
}

/** Models that list `first_frame` among their input types take a start image. */
function takesFirstFrame(model: DreaminaVideoModelConfig): boolean {
  return videoInputTypes(model).includes("first_frame");
}

function videoDurations(model: DreaminaVideoModelConfig): number[] {
  return videoEnum(model, "frames").values.map((frames) => Number(frames) / VIDEO_FPS);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Dreamina generation aborted"));
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("Dreamina generation aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Dreamina (CapCut) image generation through the user's own logged-in Chrome.
 * Calls the same web API the site uses, from inside the attached Dreamina tab,
 * so the account's cookies and credits apply. Local installs only.
 */
export class DreaminaProvider extends BaseProvider {
  private configCache: { at: number; models: DreaminaModelConfig[] } | null = null;
  private configCacheInFlight: Promise<DreaminaModelConfig[]> | null = null;
  private videoConfigCache: { at: number; models: DreaminaVideoModelConfig[] } | null = null;
  private videoConfigCacheInFlight: Promise<DreaminaVideoModelConfig[]> | null = null;
  private readonly audioApi: DreaminaMusicApi = {
    callApi,
    submitAndAwait,
    download: (url, signal) => download(url, signal, "audio"),
    appId: Number(APP_ID),
    daVersion: DA_VERSION
  };
  private readonly music: DreaminaMusic = createDreaminaMusic(this.audioApi);

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image", "image_to_image", "text_to_video", "image_to_video", "reference_to_video", "video_to_video", "text_to_music", "text_to_speech"];
  }

  static override requiredSecrets(): string[] { return []; }
  constructor(_secrets: Record<string, unknown> = {}) { super(PROVIDER_IDS.DREAMINA); }

  async generateMessage(_args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> { throw new Error("dreamina does not support chat generation"); }
  // eslint-disable-next-line require-yield
  async *generateMessages(_args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> { throw new Error("dreamina does not support chat generation"); }

  private async imageConfigs(): Promise<DreaminaModelConfig[]> {
    if (this.configCache && Date.now() - this.configCache.at < CONFIG_TTL_MS) return this.configCache.models;
    if (!this.configCacheInFlight) {
      this.configCacheInFlight = callApi<{ model_list?: DreaminaModelConfig[] }>("/mweb/v1/get_common_config", {})
        .then((data) => {
          if (!data || typeof data !== "object" || !Array.isArray(data.model_list) || data.model_list.length === 0) {
            throw new WebProviderContractError(
              "dreamina",
              "API_CONTRACT_DRIFT",
              "/mweb/v1/get_common_config",
              "Dreamina image config returned an unexpected or empty model_list",
              {
                expected: "non-empty model_list array",
                observed: data && typeof data === "object" ? Object.keys(data as Record<string, unknown>) : typeof data,
                rawSample: truncateDiagnosticSample(data, 240)
              }
            );
          }
          const models = data.model_list.filter((m) => m.feats?.includes("t2i"));
          if (models.length === 0) {
            throw new WebProviderContractError(
              "dreamina",
              "API_CONTRACT_DRIFT",
              "/mweb/v1/get_common_config",
              "Dreamina image config listed no text-to-image models",
              { expected: "at least one model with feats including t2i", observed: { total: data.model_list.length } }
            );
          }
          this.configCache = { at: Date.now(), models };
          return models;
        })
        .finally(() => {
          this.configCacheInFlight = null;
        });
    }
    return this.configCacheInFlight;
  }

  /** Served from the captured catalog, so listing never waits on the browser tab. */
  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return [...DREAMINA_IMAGE_MODELS];
  }

  private async imageConfig(modelId: string): Promise<DreaminaModelConfig> {
    const config = (await this.imageConfigs()).find((m) => m.model_req_key === modelId);
    if (!config) throw new Error(`Unknown Dreamina image model: ${modelId}`);
    return config;
  }

  /** Pick the resolution, ratio and pixel size a model offers for a request. */
  private imageSize(config: DreaminaModelConfig, requestedResolution: string | null | undefined, ratio: string): { resolution: string; ratioType: number; size: RatioSize } {
    const resolutions = Object.keys(config.resolution_map ?? {});
    const requested = requestedResolution?.toLowerCase();
    const resolution = requested && resolutions.includes(requested)
      ? requested
      : config.default_resolution_type || (resolutions.includes("2k") ? "2k" : resolutions[0]);
    if (!resolution) throw new Error(`Dreamina model ${config.model_name} lists no resolutions`);
    const ratioType = RATIO_TYPES[ratio];
    const size = config.resolution_map?.[resolution]?.image_ratio_sizes?.find((s) => s.ratio_type === ratioType);
    if (!size) throw new Error(`Dreamina model ${config.model_name} does not offer ${ratio} at ${resolution}`);
    return { resolution, ratioType, size };
  }

  private async submitImage(config: DreaminaModelConfig, draft: (submitId: string) => string, signal?: AbortSignal | null): Promise<Uint8Array> {
    const submitId = randomUUID();
    const record = await submitAndAwait({
      extend: { root_model: config.model_req_key },
      submit_id: submitId,
      metrics_extra: JSON.stringify({ promptSource: "custom", generateCount: 1, enterFrom: "click", position: "page_bottom_box", isBoxSelect: false, isCutout: false, hasRejectedAudit: 0, generateId: submitId, isRegenerate: false }),
      draft_content: draft(submitId),
      http_common_info: { aid: Number(APP_ID) }
    }, submitId, DEFAULT_TIMEOUT_MS, signal ?? undefined);
    const url = extractImageUrl(record);
    log.debug("Dreamina image generation completed", { model: config.model_req_key, submitId });
    return download(url, signal ?? undefined, "image");
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    await checkTab(params.signal ?? undefined);
    const config = await this.imageConfig(params.model.id);
    if (params.signal?.aborted) throw new Error("Dreamina generation aborted");
    const { resolution, ratioType, size } = this.imageSize(config, params.resolution, aspectRatioFor(params));
    const seed = params.seed ?? Math.floor(Math.random() * 4_000_000_000);
    return this.submitImage(config, () => draftFor(config.model_req_key, params.prompt, params.negativePrompt ?? "", seed, ratioType, size, resolution), params.signal);
  }

  /**
   * Image-to-image through the site's "blend" mode: the source images guide a
   * new image that follows the prompt. `strength` is Dreamina's reference
   * strength (0 to 1, default 0.5). Without a ratio the output follows the
   * first source image. Only models that list `byte_edit` take sources.
   */
  override async imageToImage(images: Uint8Array[], params: ImageToImageParams): Promise<Uint8Array> {
    if (images.length === 0) throw new Error("imageToImage needs at least one source image");
    if (images.length > MAX_REFERENCE_IMAGES) throw new Error(`Dreamina takes at most ${MAX_REFERENCE_IMAGES} source images, not ${images.length}`);
    await checkTab(params.signal ?? undefined);
    const config = await this.imageConfig(params.model.id);
    if (params.signal?.aborted) throw new Error("Dreamina generation aborted");
    if (!config.feats?.includes("byte_edit")) throw new Error(`Dreamina model ${config.model_name} does not take source images`);
    const sources: UploadedImage[] = [];
    for (const image of images) {
      if (params.signal?.aborted) throw new Error("Dreamina generation aborted");
      sources.push(await uploadImage(image, params.signal ?? undefined));
    }
    if (params.signal?.aborted) throw new Error("Dreamina generation aborted");
    await auditReferences(config.model_req_key, sources, [], [], params.signal ?? undefined);
    if (params.signal?.aborted) throw new Error("Dreamina generation aborted");
    const ratio = aspectRatioFor({ aspectRatio: params.aspectRatio, width: params.targetWidth, height: params.targetHeight }, nearestRatio(sources[0].width, sources[0].height));
    const { resolution, ratioType, size } = this.imageSize(config, params.resolution, ratio);
    const seed = params.seed ?? Math.floor(Math.random() * 4_000_000_000);
    const strength = Math.min(1, Math.max(0, params.strength ?? 0.5));
    return this.submitImage(config, () => blendDraftFor(config.model_req_key, params.prompt, params.negativePrompt ?? "", seed, strength, ratioType, size, resolution, sources), params.signal);
  }

  private async videoConfigs(): Promise<DreaminaVideoModelConfig[]> {
    if (this.videoConfigCache && Date.now() - this.videoConfigCache.at < CONFIG_TTL_MS) return this.videoConfigCache.models;
    if (!this.videoConfigCacheInFlight) {
      this.videoConfigCacheInFlight = callApi<{ model_list?: DreaminaVideoModelConfig[] }>("/mweb/v1/video_generate/get_common_config", {})
        .then((data) => {
          if (!data || typeof data !== "object" || !Array.isArray(data.model_list) || data.model_list.length === 0) {
            throw new WebProviderContractError(
              "dreamina",
              "API_CONTRACT_DRIFT",
              "/mweb/v1/video_generate/get_common_config",
              "Dreamina video config returned an unexpected or empty model_list",
              {
                expected: "non-empty model_list array",
                observed: data && typeof data === "object" ? Object.keys(data as Record<string, unknown>) : typeof data,
                rawSample: truncateDiagnosticSample(data, 240)
              }
            );
          }
          const models = data.model_list;
          this.videoConfigCache = { at: Date.now(), models };
          return models;
        })
        .finally(() => {
          this.videoConfigCacheInFlight = null;
        });
    }
    return this.videoConfigCacheInFlight;
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [...DREAMINA_VIDEO_MODELS];
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    return this.generateVideo(params, { references: [], named: params.references ?? [] });
  }

  /**
   * Image-to-video. Models that take references (Seedance 2.x) always render
   * in "omni reference" mode: the image, `endImage` and `references` all go in
   * as references, and the prompt names each one, starting with
   * `[Image 1] is the first frame.` Older models use "first and last frames"
   * mode, where `endImage` needs `end_frame` and references are ignored.
   */
  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    return this.generateVideo({ ...params, prompt: params.prompt ?? "" }, { references: [], first: image, last: params.endImage ?? undefined, named: params.references ?? [] });
  }

  /**
   * Reference-to-video through Dreamina's "omni reference" mode: the images
   * condition the clip, and `[Image N]`, `[Video N]` and `[Audio N]` markers in
   * the prompt place them in the text. Without markers the images and videos lead and the
   * prompt follows. A reference video supplies motion or camera work and a
   * reference audio supplies the sound. Audio needs at least one image or video
   * beside it. Only the Seedance 2.x models take references.
   */
  override async referenceToVideo(inputs: ReferenceToVideoInputs, params: ReferenceToVideoParams): Promise<Uint8Array> {
    const audios = inputs.audios ?? [];
    if (inputs.images.length + inputs.videos.length === 0) throw new Error(audios.length > 0 ? "A reference audio needs at least one reference image or video beside it" : "referenceToVideo needs at least one reference image or video");
    if (audios.length > MAX_REFERENCE_AUDIOS) throw new Error(`Dreamina takes at most ${MAX_REFERENCE_AUDIOS} reference audios, not ${audios.length}`);
    if (inputs.images.length > MAX_REFERENCE_IMAGES) throw new Error(`Dreamina takes at most ${MAX_REFERENCE_IMAGES} reference images, not ${inputs.images.length}`);
    if (inputs.videos.length > MAX_REFERENCE_VIDEOS) throw new Error(`Dreamina takes at most ${MAX_REFERENCE_VIDEOS} reference videos, not ${inputs.videos.length}`);
    return this.generateVideo(params, { references: inputs.images, videos: inputs.videos, audios, named: params.references ?? undefined });
  }

  /**
   * Video recreate through a recast model. `mode` picks creative remix, object
   * swap or motion transfer. Object swap and motion transfer need 1 to 30
   * reference images. The output keeps the source video's length.
   */
  override async videoToVideo(video: Uint8Array, params: VideoToVideoParams): Promise<Uint8Array> {
    const modes = DREAMINA_RECAST_MODES.get(params.model.id);
    if (!modes) throw new Error(`Dreamina model ${params.model.id} does not recreate videos. Use one of ${[...DREAMINA_RECAST_MODES.keys()].join(", ")}`);
    const mode = params.mode ?? "creative_remix";
    if (!modes.includes(mode)) throw new Error(`Dreamina model ${params.model.id} offers ${modes.join(", ")}, not ${mode}`);
    const images = params.referenceImages ?? [];
    if (mode !== "creative_remix" && images.length === 0) throw new Error(`Dreamina ${mode} needs at least one reference image`);
    if (images.length > MAX_RECREATE_IMAGES) throw new Error(`Dreamina takes at most ${MAX_RECREATE_IMAGES} recreate images, not ${images.length}`);
    const resolution = (params.resolution ?? "720p").toLowerCase();
    if (!RECREATE_RESOLUTIONS.includes(resolution)) throw new Error(`Dreamina recreate offers ${RECREATE_RESOLUTIONS.join(", ")}, not ${params.resolution}`);
    const prompt = params.prompt ?? "";
    await checkTab(params.signal ?? undefined);
    const model = params.model.id;
    const timeoutMs = VIDEO_TIMEOUT_MS;
    const key = pendingJobKey({ kind: "recreate", model, mode, prompt, resolution, counts: [images.length] }, [video, ...images]);
    const earlier = pendingJobs().find(key);
    if (earlier) {
      log.info("Dreamina picks up the earlier job for this request", { submitId: earlier });
      try {
        return await this.collectVideo(model, key, await awaitJob(earlier, timeoutMs, params.signal, null, true), earlier, params.signal);
      } catch (error) {
        if (!(error instanceof DreaminaJobMissingError || error instanceof DreaminaJobFailedError)) throw error;
        pendingJobs().remove(key);
        log.warn("The earlier Dreamina job cannot be collected, submitting a new one", { submitId: earlier, error: error.message });
      }
    }
    const source = await uploadVideo(video, params.signal ?? undefined);
    const uploaded: UploadedImage[] = [];
    for (const image of images) uploaded.push(await uploadImage(image, params.signal ?? undefined));
    // The web app runs no omni-reference audit before a recreate submit, and that
    // audit rejects faces that recreate accepts. Dreamina reviews the job itself.

    const submitId = randomUUID();
    // Captured from the web app: recreate jobs pay from the marketing studio benefit.
    const commerce = { amount: 10, benefit_type: `recreat_high_${resolution}_mars`, resource_id: "marketing_studio", resource_id_type: "str", resource_sub_type: "aigc" };
    pendingJobs().add(key, submitId);
    let record: HistoryRecord;
    try {
      record = await submitAndAwait({
        extend: { m_video_commerce_info: commerce, m_video_commerce_info_list: [commerce] },
        action: 1,
        submit_id: submitId,
        metrics_extra: JSON.stringify({ genMode: "recreate", roiContext: { capability: RECREATE_SCENES[mode], businessMode: "workbench" }, originSubmitId: submitId }),
        draft_content: recreateDraftFor(mode, model, prompt, resolution, source, uploaded),
        http_common_info: { aid: Number(APP_ID) }
      }, submitId, timeoutMs, params.signal);
    } catch (error) {
      const blockedBeforeRun =
        error instanceof WebProviderContractError &&
        error.phase === GENERATE_PATH &&
        !error.drift &&
        error.code !== "TRANSIENT_HTTP_ERROR";
      if (!(blockedBeforeRun || error instanceof DreaminaSubmitRejectedError || error instanceof DreaminaJobFailedError || error instanceof DreaminaJobMissingError)) throw error;
      pendingJobs().remove(key);
      throw error;
    }
    return this.collectVideo(model, key, record, submitId, params.signal);
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return this.music.models();
  }

  /** Instrumental tracks need no model key. Vocal models appear only where the account lists them. */
  override async textToMusic(params: TextToMusicParams): Promise<EncodedAudioResult> {
    await checkTab(params.signal ?? undefined);
    return this.music.generate(params);
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return [...DREAMINA_SEED_AUDIO_MODELS];
  }

  /** Seed Audio 1.0 and 1.5: the text is a prompt for the whole track (voices, effects, ambience, music). The voice is ignored. */
  override async textToSpeechEncoded(params: TextToSpeechParams): Promise<EncodedAudioResult> {
    await checkTab(params.signal ?? undefined);
    return generateSeedAudio(this.audioApi, params);
  }

  private async generateVideo(params: TextToVideoParams, requested: { references: readonly Uint8Array[]; videos?: readonly Uint8Array[]; audios?: readonly Uint8Array[]; first?: Uint8Array; last?: Uint8Array; named?: readonly NamedReferenceImage[] }): Promise<Uint8Array> {
    await checkTab(params.signal ?? undefined);
    const config = (await this.videoConfigs()).find((m) => m.model_req_key === params.model.id);
    if (!config) throw new Error(`Unknown Dreamina video model: ${params.model.id}`);
    // Models that take references always render in omni-reference mode, so a
    // start frame sits beside the entity images instead of excluding them.
    const omni = takesReferences(config) && Boolean(requested.first || requested.named?.length)
      ? omniInputs(params.prompt, requested)
      : null;
    if (!omni && requested.named?.length) {
      log.debug("Dreamina model takes no references, ignoring them", { model: config.model_req_key, count: requested.named.length });
    }
    const inputs = omni ? { ...requested, references: omni.references, first: undefined, last: undefined } : requested;
    const prompt = omni?.prompt ?? params.prompt;

    const resolutions = videoEnum(config, "resolution");
    const resolution = params.resolution
      ? resolutions.values.map(String).find((r) => r.toLowerCase() === params.resolution!.toLowerCase())
      : String(resolutions.values[resolutions.defaultIndex] ?? resolutions.values[0] ?? "");
    if (!resolution) throw new Error(`Dreamina model ${config.model_name} does not offer ${params.resolution}. Use one of ${resolutions.values.join(", ")}`);

    const ratios = videoEnum(config, "video_aspect_ratio");
    const ratio = params.aspectRatio ?? String(ratios.values[ratios.defaultIndex] ?? "16:9");
    if (!ratios.values.includes(ratio)) throw new Error(`Dreamina model ${config.model_name} does not offer ${ratio}. Use one of ${ratios.values.join(", ")}`);

    const frames = videoEnum(config, "frames");
    const durations = videoDurations(config);
    const seconds = params.durationSeconds ?? Number(frames.values[frames.defaultIndex]) / VIDEO_FPS;
    if (!durations.includes(seconds)) throw new Error(`Dreamina model ${config.model_name} offers ${durations.join(", ")} second clips, not ${seconds}`);

    const videoInputs = inputs.videos ?? [];
    const audioInputs = inputs.audios ?? [];
    if (inputs.references.length + videoInputs.length + audioInputs.length > 0 && !takesReferences(config)) {
      throw new Error(`Dreamina model ${config.model_name} does not take reference ${inputs.references.length > 0 ? "images" : videoInputs.length > 0 ? "videos" : "audio"}. Use a Seedance 2.x model`);
    }
    if (inputs.first && !takesFirstFrame(config)) throw new Error(`Dreamina model ${config.model_name} does not take a first frame image`);
    if (inputs.last && !videoInputTypes(config).includes("end_frame")) throw new Error(`Dreamina model ${config.model_name} does not take a last frame image`);
    const timeoutMs = (params.timeoutSeconds ?? VIDEO_TIMEOUT_MS / 1000) * 1000;
    // A random seed is not part of the request's identity: a retry draws a new one.
    const key = pendingJobKey(
      { kind: "video", model: config.model_req_key, prompt, ratio, resolution, seconds, seed: params.seed ?? null, counts: [inputs.references.length, videoInputs.length, audioInputs.length] },
      [...inputs.references, ...videoInputs, ...audioInputs, inputs.first, inputs.last]
    );
    const earlier = pendingJobs().find(key);
    if (earlier) {
      log.info("Dreamina picks up the earlier job for this request", { submitId: earlier });
      try {
        return await this.collectVideo(config.model_req_key, key, await awaitJob(earlier, timeoutMs, params.signal, null, true), earlier, params.signal);
      } catch (error) {
        if (!(error instanceof DreaminaJobMissingError || error instanceof DreaminaJobFailedError)) throw error;
        pendingJobs().remove(key);
        log.warn("The earlier Dreamina job cannot be collected, submitting a new one", { submitId: earlier, error: error.message });
      }
    }
    const references: UploadedImage[] = [];
    for (const image of inputs.references) references.push(await uploadImage(image, params.signal ?? undefined));
    const videos: UploadedVideo[] = [];
    for (const video of videoInputs) videos.push(await uploadVideo(video, params.signal ?? undefined));
    const audios: UploadedVideo[] = [];
    for (const audio of audioInputs) audios.push(await uploadVideo(audio, params.signal ?? undefined));
    let bounds: FrameImages | undefined;
    if (inputs.first) {
      bounds = { first: await uploadImage(inputs.first, params.signal ?? undefined) };
      if (inputs.last) bounds.last = await uploadImage(inputs.last, params.signal ?? undefined);
    }
    const audited = [...references, ...(bounds ? [bounds.first, ...(bounds.last ? [bounds.last] : [])] : [])];
    if (audited.length + videos.length + audios.length > 0) await auditReferences(config.model_req_key, audited, videos, audios, params.signal ?? undefined);

    const submitId = randomUUID();
    const seed = params.seed ?? Math.floor(Math.random() * 4_000_000_000);
    // Recorded before the submit: a submit whose answer is lost may still run.
    pendingJobs().add(key, submitId);
    let record: HistoryRecord;
    try {
      record = await submitAndAwait({
        extend: { root_model: config.model_req_key },
        submit_id: submitId,
        metrics_extra: JSON.stringify({ isDefaultSeed: 1, originSubmitId: submitId, isRegenerate: false }),
        draft_content: videoDraftFor(config.model_req_key, prompt, seed, ratio, resolution, seconds * 1000, submitId, references, bounds, videos, audios),
        http_common_info: { aid: Number(APP_ID) }
      }, submitId, timeoutMs, params.signal);
    } catch (error) {
      // A rejected submit or a failed job leaves nothing to collect. Any other
      // error (a timeout, a lost tab, a cancel) may leave a running, paid job.
      const blockedBeforeRun =
        error instanceof WebProviderContractError &&
        error.phase === GENERATE_PATH &&
        !error.drift &&
        error.code !== "TRANSIENT_HTTP_ERROR";
      if (!(blockedBeforeRun || error instanceof DreaminaSubmitRejectedError || error instanceof DreaminaJobFailedError || error instanceof DreaminaJobMissingError)) throw error;
      pendingJobs().remove(key);
      throw error;
    }
    return this.collectVideo(config.model_req_key, key, record, submitId, params.signal);
  }

  /** Download a finished job's video and drop its record. */
  private async collectVideo(model: string, key: string, record: HistoryRecord, submitId: string, signal?: AbortSignal | null): Promise<Uint8Array> {
    let url: string;
    try {
      url = extractVideoUrl(record);
    } catch (error) {
      pendingJobs().remove(key);
      throw error;
    }
    const video = await download(url, signal ?? undefined, "video");
    pendingJobs().remove(key);
    log.debug("Dreamina video generation completed", { model, submitId });
    return video;
  }
}
