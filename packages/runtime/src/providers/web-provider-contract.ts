/**
 * Shared contract, precondition/postcondition validation, and upstream drift
 * detection primitives for all Chrome-extension web providers
 * (Google Flow, ChatGPT Web, Gemini Web, Dreamina).
 *
 * Separates upstream site/API code changes (`drift: true`) from runtime user or
 * platform conditions (`drift: false`: sign-in loss, CAPTCHAs, consent modals,
 * quota limits, or unexpected UI states).
 *
 * Security boundary: helpers in this module only detect challenges and modals;
 * they never interact with, solve, or bypass any CAPTCHA or access gate.
 */
import { sniffAudioMimeOrNull } from "./audio-mime.js";
import { sniffImageMime } from "./image-mime.js";
import { sniffVideoMimeOrNull } from "./video-mime.js";

export type WebProviderName = "google-flow" | "chatgpt" | "gemini-web" | "dreamina";

export type WebProviderContractCode =
  | "DOM_CONTRACT_DRIFT"
  | "API_CONTRACT_DRIFT"
  | "STREAM_CONTRACT_DRIFT"
  | "MODEL_OPTION_DRIFT"
  | "NOT_SIGNED_IN"
  | "CHALLENGE_DETECTED"
  | "QUOTA_OR_RATE_LIMITED"
  | "TRANSIENT_HTTP_ERROR"
  | "RESOURCE_NOT_FOUND"
  | "STALLED_ON_UNEXPECTED_UI"
  | "PRECONDITION_FAILED"
  | "POSTCONDITION_FAILED";

const DRIFT_CODES: ReadonlySet<WebProviderContractCode> = new Set([
  "DOM_CONTRACT_DRIFT",
  "API_CONTRACT_DRIFT",
  "STREAM_CONTRACT_DRIFT",
  "MODEL_OPTION_DRIFT"
]);

export interface WebProviderDiagnostics {
  readonly url?: string;
  readonly buildLabel?: string | null;
  readonly httpStatus?: number;
  readonly expected?: unknown;
  readonly observed?: unknown;
  readonly missingSelectors?: readonly string[];
  readonly unexpectedSignals?: readonly string[];
  readonly rawSample?: string;
}

export class WebProviderContractError extends Error {
  readonly provider: WebProviderName;
  readonly code: WebProviderContractCode;
  readonly phase: string;
  readonly drift: boolean;
  readonly diagnostics: WebProviderDiagnostics;

  constructor(
    provider: WebProviderName,
    code: WebProviderContractCode,
    phase: string,
    message: string,
    diagnostics: WebProviderDiagnostics = {}
  ) {
    super(message);
    this.name = "WebProviderContractError";
    this.provider = provider;
    this.code = code;
    this.phase = phase;
    this.drift = DRIFT_CODES.has(code);
    const sanitized: { -readonly [K in keyof WebProviderDiagnostics]: WebProviderDiagnostics[K] } = {
      ...diagnostics
    };
    if (diagnostics.url !== undefined) {
      sanitized.url = stripUrlQuery(diagnostics.url);
    }
    if (diagnostics.rawSample !== undefined) {
      sanitized.rawSample = redactDiagnosticSecrets(diagnostics.rawSample);
    }
    this.diagnostics = sanitized;
  }
}

export function isWebProviderDriftError(error: unknown): boolean {
  if (error instanceof WebProviderContractError) {
    return error.drift;
  }
  if (error instanceof Error && "drift" in error) {
    return Boolean((error as { drift?: unknown }).drift);
  }
  return false;
}

/**
 * Strip query string and fragment from a URL before including it in diagnostics
 * so signed tokens, signatures, and session parameters are never leaked.
 */
export function stripUrlQuery(url: string | undefined): string | undefined {
  if (!url) {
    return url;
  }
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const queryIdx = url.indexOf("?");
    const hashIdx = url.indexOf("#");
    const cutIdx =
      queryIdx === -1
        ? hashIdx
        : hashIdx === -1
          ? queryIdx
          : Math.min(queryIdx, hashIdx);
    return cutIdx === -1 ? url : url.slice(0, cutIdx);
  }
}

const SECRET_JSON_KEY_NAMES =
  "access_?token|refresh_?token|id_?token|session_?token|session_?key|secret_?access_?key|access_?key_?id|api_?key|authorization|auth|store_?auth|upload_?auth|csrf_?token|cookie|set-cookie|password|client_?secret|private_?key|signature|x-amz-security-token|x-amz-signature|security_?token|upload_?token|token";

const SECRET_JSON_KEY_RE = new RegExp(
  `("(?:${SECRET_JSON_KEY_NAMES})"\\s*:\\s*)"(?:\\\\[\\s\\S]|[^"\\\\])*"`,
  "gi"
);

const SECRET_JSON_TRUNCATED_KEY_RE = new RegExp(
  `("(?:${SECRET_JSON_KEY_NAMES})"\\s*:\\s*)"(?:\\\\[\\s\\S]|[^"\\\\\\r\\n])*\\\\?$`,
  "gi"
);

const AUTH_HEADER_RE =
  /\b(Bearer|Basic|AWS4-HMAC-SHA256)\s+[A-Za-z0-9._~+/=-]{6,}/gi;

const QUERY_SECRET_URL_RE = /(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>#]+/gi;

const KV_SECRET_RE =
  /\b(access_?token|refresh_?token|session_?token|session_?key|secret_?access_?key|access_?key_?id|api_?key|token|signature|sig|auth|store_?auth|upload_?auth|csrf_?token|x-amz-security-token|x-amz-signature)=([^\s&"'<>]+)/gi;

/**
 * Scrub credentials, auth tokens, and signed URL query parameters from text
 * before including it in error messages or diagnostics.
 */
export function redactDiagnosticSecrets(raw: string): string {
  if (!raw) {
    return "";
  }
  return raw
    .replace(SECRET_JSON_KEY_RE, '$1"[REDACTED]"')
    .replace(SECRET_JSON_TRUNCATED_KEY_RE, '$1"[REDACTED]"')
    .replace(AUTH_HEADER_RE, "$1 [REDACTED]")
    .replace(QUERY_SECRET_URL_RE, "$1?[REDACTED]")
    .replace(KV_SECRET_RE, "$1=[REDACTED]");
}

/**
 * Emit page-side `__safeUrl` and `__safeBody` helpers generated directly from
 * the shared redaction patterns so secrets and signed query strings are
 * scrubbed before any error crosses the Chrome extension boundary.
 */
export function buildPageDiagnosticSanitizerJs(maxLen = 600): string {
  return `const __safeUrl = (u) => {
      if (typeof u !== "string") return u;
      const q = u.indexOf("?");
      const h = u.indexOf("#");
      const cut = q === -1 ? h : h === -1 ? q : Math.min(q, h);
      return cut === -1 ? u : u.slice(0, cut);
    };
    const __safeBody = (t) => String(t || "").slice(0, ${maxLen})
      .replace(new RegExp(${JSON.stringify(SECRET_JSON_KEY_RE.source)}, ${JSON.stringify(SECRET_JSON_KEY_RE.flags)}), '$1"[REDACTED]"')
      .replace(new RegExp(${JSON.stringify(SECRET_JSON_TRUNCATED_KEY_RE.source)}, ${JSON.stringify(SECRET_JSON_TRUNCATED_KEY_RE.flags)}), '$1"[REDACTED]"')
      .replace(new RegExp(${JSON.stringify(AUTH_HEADER_RE.source)}, ${JSON.stringify(AUTH_HEADER_RE.flags)}), "$1 [REDACTED]")
      .replace(new RegExp(${JSON.stringify(QUERY_SECRET_URL_RE.source)}, ${JSON.stringify(QUERY_SECRET_URL_RE.flags)}), "$1?[REDACTED]")
      .replace(new RegExp(${JSON.stringify(KV_SECRET_RE.source)}, ${JSON.stringify(KV_SECRET_RE.flags)}), "$1=[REDACTED]");`;
}

/**
 * Summarize an arbitrary object's top-level field names and value types without
 * exposing any raw values (safe for credential / token diagnostics).
 */
export function summarizeObjectShape(raw: unknown): Record<string, string> | string {
  if (raw === null) {
    return "null";
  }
  if (raw === undefined) {
    return "undefined";
  }
  if (Array.isArray(raw)) {
    return `array(${raw.length})`;
  }
  if (typeof raw !== "object") {
    return typeof raw;
  }
  const shape: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null) {
      shape[key] = "null";
    } else if (Array.isArray(value)) {
      shape[key] = `array(${value.length})`;
    } else if (typeof value === "string") {
      shape[key] = value.length === 0 ? "empty-string" : "string";
    } else {
      shape[key] = typeof value;
    }
  }
  return shape;
}

export function truncateDiagnosticSample(raw: unknown, maxLen = 400): string {
  const str = typeof raw === "string" ? raw : JSON.stringify(raw);
  if (!str) {
    return "";
  }
  const redacted = redactDiagnosticSecrets(str);
  return redacted.length > maxLen ? `${redacted.slice(0, maxLen)}...` : redacted;
}

export const CHALLENGE_HTML_RE =
  /cf-browser-verification|challenges\.cloudflare\.com|turnstile|just a moment|verify you are human|captcha|recaptcha|verify-center|ttwid.*verify|unusual traffic/i;

export const SIGN_IN_HTML_RE =
  /accounts\.google\.com|auth0|\/auth\/login|sign in to continue|log in to continue/i;

/**
 * Parse a JSON HTTP response safely, checking status and HTML challenge/login
 * bodies BEFORE calling `JSON.parse` so CAPTCHA/WAF redirects or upstream API
 * changes never surface as raw `SyntaxError`.
 */
export function parseContractJsonResponse(params: {
  readonly provider: WebProviderName;
  readonly phase: string;
  readonly status: number;
  readonly bodyText: string;
  readonly url?: string;
  readonly buildLabel?: string | null;
  readonly allowNon2xxJson?: boolean;
}): unknown {
  const { provider, phase, status, bodyText, url, buildLabel, allowNon2xxJson } = params;
  const safeUrl = stripUrlQuery(url);
  const trimmed = bodyText.trim();
  const looksHtml = /^<(?:!doctype|html|head|body)\b/i.test(trimmed);

  if (CHALLENGE_HTML_RE.test(trimmed) && (looksHtml || status === 401 || status === 403 || status === 429 || status === 503)) {
    throw new WebProviderContractError(
      provider,
      "CHALLENGE_DETECTED",
      phase,
      `${provider} returned a CAPTCHA or anti-bot verification page (HTTP ${status}). Complete it in Chrome and try again`,
      { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
    );
  }

  if (looksHtml && SIGN_IN_HTML_RE.test(trimmed)) {
    throw new WebProviderContractError(
      provider,
      "NOT_SIGNED_IN",
      phase,
      `${provider} redirected to a sign-in page (HTTP ${status}). Sign in in Chrome and try again`,
      { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
    );
  }

  if (!allowNon2xxJson && (status < 200 || status >= 300)) {
    if (status === 401 || status === 403) {
      throw new WebProviderContractError(
        provider,
        "NOT_SIGNED_IN",
        phase,
        `${provider} ${phase} returned HTTP ${status}`,
        { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
      );
    }
    if (status === 404) {
      throw new WebProviderContractError(
        provider,
        "RESOURCE_NOT_FOUND",
        phase,
        `${provider} ${phase} returned HTTP 404`,
        { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
      );
    }
    if (status === 429) {
      throw new WebProviderContractError(
        provider,
        "QUOTA_OR_RATE_LIMITED",
        phase,
        `${provider} ${phase} was rate-limited (HTTP 429)`,
        { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
      );
    }
    if (status === 408 || status >= 500) {
      throw new WebProviderContractError(
        provider,
        "TRANSIENT_HTTP_ERROR",
        phase,
        `${provider} ${phase} returned transient HTTP ${status}`,
        { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
      );
    }
    throw new WebProviderContractError(
      provider,
      "API_CONTRACT_DRIFT",
      phase,
      `${provider} ${phase} returned unexpected HTTP ${status}`,
      { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
    );
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    if (CHALLENGE_HTML_RE.test(trimmed)) {
      throw new WebProviderContractError(
        provider,
        "CHALLENGE_DETECTED",
        phase,
        `${provider} ${phase} returned a verification challenge instead of JSON (HTTP ${status})`,
        { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
      );
    }
    if (SIGN_IN_HTML_RE.test(trimmed)) {
      throw new WebProviderContractError(
        provider,
        "NOT_SIGNED_IN",
        phase,
        `${provider} ${phase} returned a sign-in page instead of JSON (HTTP ${status})`,
        { url: safeUrl, buildLabel, httpStatus: status, rawSample: truncateDiagnosticSample(trimmed, 240) }
      );
    }
    throw new WebProviderContractError(
      provider,
      "API_CONTRACT_DRIFT",
      phase,
      `${provider} ${phase} returned non-JSON response (HTTP ${status})`,
      { url: safeUrl, buildLabel, httpStatus: status, expected: "JSON", rawSample: truncateDiagnosticSample(trimmed, 240) }
    );
  }
}

export type WebMediaKind = "image" | "video" | "audio";

/**
 * Postcondition validator for downloaded media bytes.
 * Rejects empty bodies, HTML error/login pages, short error text, and corrupted
 * payloads by verifying container magic bytes.
 */
export function validateWebMediaBytes(params: {
  readonly provider: WebProviderName;
  readonly mediaType: WebMediaKind;
  readonly bytes: Uint8Array;
  readonly label?: string;
  readonly url?: string;
  readonly buildLabel?: string | null;
}): string {
  const { provider, mediaType, bytes, label, url, buildLabel } = params;
  const safeUrl = stripUrlQuery(url);
  const tag = label ? ` (${label})` : "";
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new WebProviderContractError(
      provider,
      "POSTCONDITION_FAILED",
      "download",
      `${provider} downloaded empty ${mediaType} payload${tag}`,
      { url: safeUrl, buildLabel, expected: `non-empty ${mediaType} bytes`, observed: { byteLength: bytes?.byteLength ?? 0 } }
    );
  }

  // Decode up to 1024 raw bytes BEFORE sanitizing control characters so leading
  // newlines before `<!DOCTYPE html>` and challenge text deeper in the HTML
  // head are reliably detected.
  const headRaw = Buffer.from(bytes.subarray(0, 1024)).toString("utf8");
  const headAscii = truncateDiagnosticSample(
    headRaw.slice(0, 160).replace(/[^\x20-\x7e]/g, "."),
    160
  );
  if (/^\s*<(?:!doctype|html|head|body)\b/i.test(headRaw)) {
    const isChallenge = CHALLENGE_HTML_RE.test(headRaw);
    const isSignIn = !isChallenge && SIGN_IN_HTML_RE.test(headRaw);
    throw new WebProviderContractError(
      provider,
      isChallenge ? "CHALLENGE_DETECTED" : isSignIn ? "NOT_SIGNED_IN" : "POSTCONDITION_FAILED",
      "download",
      `${provider} returned an HTML page instead of ${mediaType} bytes${tag}`,
      { url: safeUrl, buildLabel, expected: mediaType, observed: { byteLength: bytes.byteLength, headAscii } }
    );
  }

  let mime: string | null = null;
  if (mediaType === "image") {
    mime = sniffImageMime(bytes);
  } else if (mediaType === "video") {
    mime = sniffVideoMimeOrNull(bytes);
  } else {
    mime = sniffAudioMimeOrNull(bytes);
  }

  if (!mime) {
    const isChallenge = CHALLENGE_HTML_RE.test(headRaw);
    const isSignIn = !isChallenge && SIGN_IN_HTML_RE.test(headRaw);
    throw new WebProviderContractError(
      provider,
      isChallenge ? "CHALLENGE_DETECTED" : isSignIn ? "NOT_SIGNED_IN" : "POSTCONDITION_FAILED",
      "download",
      `${provider} downloaded ${mediaType}${tag} failed container magic-byte validation`,
      {
        url: safeUrl,
        buildLabel,
        expected: mediaType,
        observed: { byteLength: bytes.byteLength, headAscii }
      }
    );
  }
  return mime;
}

export interface PageSafetySnapshot {
  readonly captchaVisible: boolean;
  readonly cloudflareVisible: boolean;
  readonly blockingDialog: string | null;
  readonly errorBanner: string | null;
}

export const CLEAN_PAGE_SAFETY_SNAPSHOT: PageSafetySnapshot = {
  captchaVisible: false,
  cloudflareVisible: false,
  blockingDialog: null,
  errorBanner: null
};

export function isValidPageSafetySnapshot(raw: unknown): raw is PageSafetySnapshot {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const snap = raw as Record<string, unknown>;
  return (
    typeof snap.captchaVisible === "boolean" &&
    typeof snap.cloudflareVisible === "boolean" &&
    (snap.blockingDialog === null || typeof snap.blockingDialog === "string") &&
    (snap.errorBanner === null || typeof snap.errorBanner === "string")
  );
}

/**
 * Evaluate a synchronous page safety check result.
 * Fails closed (`DOM_CONTRACT_DRIFT`) when the page probe returns a missing or
 * malformed snapshot instead of silently passing.
 */
export function assertPageSafetySnapshot(
  provider: WebProviderName,
  phase: string,
  raw: unknown,
  diagnostics: WebProviderDiagnostics = {}
): void {
  if (!isValidPageSafetySnapshot(raw)) {
    throw new WebProviderContractError(
      provider,
      "DOM_CONTRACT_DRIFT",
      phase,
      `${provider} page safety probe returned a malformed snapshot`,
      {
        ...diagnostics,
        expected: "PageSafetySnapshot",
        observed: summarizeObjectShape(raw)
      }
    );
  }
  if (raw.captchaVisible || raw.cloudflareVisible) {
    throw new WebProviderContractError(
      provider,
      "CHALLENGE_DETECTED",
      phase,
      `${provider} is displaying a verification challenge in Chrome. Complete it in the tab and try again`,
      {
        ...diagnostics,
        unexpectedSignals: [
          ...(raw.captchaVisible ? ["captcha"] : []),
          ...(raw.cloudflareVisible ? ["cloudflare"] : [])
        ]
      }
    );
  }
  if (typeof raw.blockingDialog === "string" && raw.blockingDialog.trim().length > 0) {
    const firstLine = raw.blockingDialog.trim().split("\n")[0] ?? raw.blockingDialog.trim();
    throw new WebProviderContractError(
      provider,
      "CHALLENGE_DETECTED",
      phase,
      `${provider} is showing a blocking dialog in Chrome ("${truncateDiagnosticSample(firstLine, 180)}"). Complete it in the tab and try again`,
      { ...diagnostics, unexpectedSignals: [truncateDiagnosticSample(firstLine, 180)] }
    );
  }
  if (typeof raw.errorBanner === "string" && raw.errorBanner.trim().length > 0) {
    const msg = raw.errorBanner.trim();
    const isQuota = /limit|quota|too many|rate limit|try again later|usage cap|credits/i.test(msg);
    throw new WebProviderContractError(
      provider,
      isQuota ? "QUOTA_OR_RATE_LIMITED" : "STALLED_ON_UNEXPECTED_UI",
      phase,
      `${provider} reported an error banner: ${truncateDiagnosticSample(msg, 220)}`,
      { ...diagnostics, unexpectedSignals: [truncateDiagnosticSample(msg, 220)] }
    );
  }
}

/**
 * Synchronous page JS snippet (no `setTimeout`) detecting visible CAPTCHA /
 * Cloudflare Turnstile / blocking modal dialogs / error banners.
 */
export function buildPageSafetyCheckBody(options: {
  readonly blockingKeywordsRegex: string;
  readonly errorBannerKeywordsRegex?: string;
  readonly ignoredDialogSelectors?: readonly string[];
}): string {
  const errorRe =
    options.errorBannerKeywordsRegex ??
    "something went wrong|rate limit|usage cap|reached your.*limit|too many requests|policy violation|unable to generate|try again later";
  const ignored = options.ignoredDialogSelectors ?? [];
  return `(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 16) return false;
      const s = getComputedStyle(el);
      return s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity || "1") > 0.1;
    };
    const captchaVisible = [...document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="captcha"], [id*="captcha-verify"], [class*="captcha_verify"]')].some((el) => {
      const src = el.getAttribute("src") || "";
      if (el.tagName === "IFRAME" && src.includes("recaptcha") && !src.includes("bframe")) return false;
      return isVisible(el);
    });
    const cloudflareVisible = Boolean(
      [...document.querySelectorAll('iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], #cf-turnstile, .cf-turnstile')].some(isVisible) ||
      (/just a moment/i.test(document.title || "") && /verify you are human|checking your browser/i.test(document.body?.innerText || ""))
    );
    const blockingRe = new RegExp(${JSON.stringify(options.blockingKeywordsRegex)}, "i");
    const ignoredSels = ${JSON.stringify(ignored)};
    const blockingEl = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], mat-dialog-container')].find((el) => {
      if (!isVisible(el)) return false;
      if (ignoredSels.some((sel) => el.matches(sel))) return false;
      const txt = (el.innerText || el.textContent || "").trim();
      return blockingRe.test(txt);
    });
    const errorRe = new RegExp(${JSON.stringify(errorRe)}, "i");
    const bannerEl = [...document.querySelectorAll('[role="alert"], .mat-mdc-snack-bar-container, [data-testid*="error"]')].find((el) => {
      if (!isVisible(el)) return false;
      const txt = (el.innerText || el.textContent || "").trim();
      return txt.length > 0 && errorRe.test(txt);
    });
    return {
      captchaVisible,
      cloudflareVisible,
      blockingDialog: blockingEl ? (blockingEl.innerText || blockingEl.textContent || "").trim().slice(0, 300) : null,
      errorBanner: bannerEl ? (bannerEl.innerText || bannerEl.textContent || "").trim().slice(0, 300) : null
    };
  })()`;
}

export function buildPageSafetyCheckJs(options: {
  readonly opTag: string;
  readonly blockingKeywordsRegex: string;
  readonly errorBannerKeywordsRegex?: string;
  readonly ignoredDialogSelectors?: readonly string[];
}): string {
  return `/*nt:${options.opTag}*/ ${buildPageSafetyCheckBody(options)}`;
}
