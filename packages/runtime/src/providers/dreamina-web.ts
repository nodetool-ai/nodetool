/**
 * The two Dreamina functions its official command-line tool does not offer:
 * video recreate (recast) and music. They still call the web app's own API
 * from inside the user's signed-in Chrome tab, the way the whole provider
 * worked before the CLI. Dreamina's risk control can reject these calls.
 * Remove this module once the CLI offers both.
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { createLogger } from "@nodetool-ai/config";
import { fetchExternalMedia } from "../external-media-fetch.js";
import { recordGenerationReceiptAsync } from "../generation-receipt.js";
import type { DreaminaMusicApi } from "./dreamina-music.js";
import { DREAMINA_RECAST_MODES } from "./dreamina-models.js";
import { createExtensionTab, ExtensionTabStallError, isFatalTabError } from "./extension-tab.js";
import { pendingJobKey, pendingJobs } from "./dreamina-pending.js";
import {
  parseContractJsonResponse,
  stripUrlQuery,
  summarizeObjectShape,
  truncateDiagnosticSample,
  validateWebMediaBytes,
  WebProviderContractError,
  type WebMediaKind
} from "./web-provider-contract.js";
import type { VideoRecreateMode, VideoToVideoParams } from "./types.js";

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
/** Dreamina queues video for well over ten minutes at busy times. */
const VIDEO_TIMEOUT_MS = 30 * 60_000;
/** One API request in the tab gives up after this, so a stalled request cannot block a poll. */
const API_TIMEOUT_MS = 30_000;
/** The whole tab round trip, past the request's own limit, before the provider stops waiting. */
const TAB_CALL_TIMEOUT_MS = API_TIMEOUT_MS + 15_000;
/** One download attempt gives up after this. */
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** `task.status` values returned by `get_history_by_ids`. */
const TASK_DONE = 50;
const TASK_FAILED = 30;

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
  const fromEnv = typeof process !== "undefined" ? process.env.DREAMINA_REGION : undefined;
  if (fromEnv) return fromEnv.toUpperCase();
  return new Intl.DateTimeFormat().resolvedOptions().locale.split("-")[1]?.toUpperCase() ?? "US";
}

/**
 * Serialize a value as a JS-safe literal for page evaluation, escaping HTML
 * breakout characters and Unicode line separators.
 */
function serializeJsLiteral(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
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
    `(async () => { const r = await fetch(${serializeJsLiteral(ACCOUNT_INFO_URL)}, { credentials: "include" }); return { status: r.status, text: await r.text() }; })()`,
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
  const expression = `(() => { const a = ${serializeJsLiteral(request)};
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

/** An image stored in Dreamina's media store, ready to reference in a draft. */
interface UploadedImage { uri: string; width: number; height: number }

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
    const a = ${serializeJsLiteral(request)};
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
    .evaluate(`(() => { window.__ntUp ??= {}; delete window.__ntUp[${serializeJsLiteral(id)}]; return true; })()`, TAB_CALL_TIMEOUT_MS)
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
        `(() => { window.__ntUp ??= {}; window.__ntUp[${serializeJsLiteral(id)}] = (window.__ntUp[${serializeJsLiteral(id)}] ?? "") + ${serializeJsLiteral(piece)}; return true; })()`,
        TAB_CALL_TIMEOUT_MS,
        signal
      );
    }
    if (signal?.aborted) throw new Error("Dreamina generation aborted");
    await runner().evaluate(
      `(() => { window.__ntUp ??= {}; window.__ntUp[${serializeJsLiteral(id)}] ??= ""; return true; })()`,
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
export function isIsoBmffAudio(bytes: Uint8Array): boolean {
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
    const response = await fetch(${serializeJsLiteral(url)}, { credentials: "omit", signal: AbortSignal.timeout(${DOWNLOAD_TIMEOUT_MS}) });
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

/** Check that the Dreamina tab answers and is logged in before running a tab-backed call. */
export function checkDreaminaTab(signal?: AbortSignal): Promise<void> {
  return checkTab(signal);
}

/** Tab-backed transport used by `dreamina-music.ts`. */
export const dreaminaWebMusicApi: DreaminaMusicApi = {
  callApi,
  submitAndAwait,
  download: (url, signal) => download(url, signal, "audio"),
  appId: Number(APP_ID),
  daVersion: DA_VERSION
};

/**
 * Video recreate through a recast model. `mode` picks creative remix, object
 * swap or motion transfer. Object swap and motion transfer need 1 to 30
 * reference images. The output keeps the source video's length.
 */
export async function recreateDreaminaVideo(video: Uint8Array, params: VideoToVideoParams): Promise<Uint8Array> {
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
  const earlier = pendingJobs().find(key)?.submitId;
  if (earlier) {
    log.info("Dreamina picks up the earlier job for this request", { submitId: earlier });
    try {
      return await collectVideo(model, key, await awaitJob(earlier, timeoutMs, params.signal, null, true), earlier, params.signal);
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
  pendingJobs().add(key, { submitId });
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
  return collectVideo(model, key, record, submitId, params.signal);
}

/** Download a finished job's video and drop its record. */
async function collectVideo(model: string, key: string, record: HistoryRecord, submitId: string, signal?: AbortSignal | null): Promise<Uint8Array> {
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
