/**
 * Suno (`suno.com`) multimodal provider through the user's own logged-in
 * Chrome tab, driven by the NodeTool Chrome extension. No API key: requests
 * run on the user's signed-in Suno account and plan credits.
 *
 * Supported capabilities:
 * - Audio generation via `/create` UI + `/a/api/*`:
 *   - `text_to_music` (Songs — Custom/Advanced and Simple modes)
 *   - `text_to_sound` (Sounds — one-shot and loop SFX with optional BPM)
 *   - `text_to_speech` (Speech — script + tone/delivery instructions)
 *   - `music_cover` (Upload audio -> Cover with audio influence / strength)
 *   - `music_extend` (Upload audio -> Extend from timestamp + concat)
 *   - `music_inpaint` (Upload audio -> Replace section or layer vocals / instrumental)
 *   - `stem_separation` (Upload audio -> Extract Stems: all 12 or vocals + instrumental)
 * - Visual generation via same-origin `/a/api/visual/*` REST API (no UI clicks):
 *   - `text_to_image`, `image_to_image`, `text_to_video`, `image_to_video`, `extend_video`
 *
 * Audio generations submit through Suno's own UI with a trusted CDP mouse
 * click (`ExtensionTab.clickAt`), because Suno's `/a/api/generate/v2-web/`
 * validates a page-issued anti-abuse token. The provider never invokes
 * `turnstile`, `hcaptcha`, or `grecaptcha` and never attempts to solve or
 * bypass any challenge: if Suno presents a visible CAPTCHA or blocking modal,
 * the provider stops immediately and reports it so the user can handle it
 * directly in Chrome.
 *
 * Calls run across a pool of isolated `suno.com` tabs (up to 4 by default),
 * serializing only the short submit phase while polling and downloads run in
 * parallel across tabs. Local installs only.
 */
import { createLogger } from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { probeDurationSec } from "../media/probe.js";
import { sniffSpeechAudioMimeOrNull } from "./audio-mime.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import {
  createExtensionTabPool,
  DEFAULT_MAX_CONCURRENT_TABS,
  isFatalTabError,
  pollTab,
  sleepWithSignal,
  type ExtensionTab,
  type ExtensionTabFactory,
  type ExtensionTabSlot
} from "./extension-tab.js";
import {
  SUNO_DEFAULT_MODEL,
  SUNO_IMAGE_MODELS,
  SUNO_INPAINT_MODES,
  SUNO_MODEL_SPECS,
  SUNO_MUSIC_MODELS,
  SUNO_MUSIC_TASKS,
  SUNO_SOUND_MODELS,
  SUNO_SOUNDS_MODEL,
  SUNO_SPEECH_MODEL,
  SUNO_STEM_MODELS,
  SUNO_STEMS_ALL_MODEL,
  SUNO_STEMS_VOCALS_MODEL,
  SUNO_TTS_MODELS,
  SUNO_VIDEO_MODELS,
  type SunoModelSpec
} from "./suno-models.js";
import {
  awaitAndDownloadSunoVisual,
  buildExtendVideoBody,
  buildImageToImageBody,
  buildImageToVideoBody,
  buildTextToImageBody,
  buildTextToVideoBody,
  fetchSunoVisualCatalog,
  resolveSunoImageSpec,
  resolveSunoVideoSpec,
  submitSunoVisualGeneration,
  SUNO_VISUAL_TIMEOUTS,
  type SunoVisualCatalog,
  type SunoVisualTabOps
} from "./suno-visuals.js";
import type {
  AudioStem,
  EncodedAudioResult,
  ExtendVideoParams,
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  Message,
  MusicConditioning,
  MusicCoverParams,
  MusicExtendParams,
  MusicInpaintParams,
  MusicModel,
  ProviderStreamItem,
  SoundModel,
  StemSeparationParams,
  StemSeparationResult,
  TextToImageParams,
  TextToMusicParams,
  TextToSoundParams,
  TextToSpeechParams,
  TextToVideoParams,
  TTSModel,
  VideoModel
} from "./types.js";

export { SUNO_DEFAULT_MODEL };

const log = createLogger("nodetool.runtime.providers.suno");

const HOST = "suno.com";
const BASE_URL = `https://${HOST}`;
const CREATE_URL = `${BASE_URL}/create`;

const READY_TIMEOUT_MS = 25_000;
const DIALOG_TIMEOUT_MS = 8_000;
const FIELD_SETTLE_TIMEOUT_MS = 4_000;
const REMIX_LOAD_TIMEOUT_MS = 20_000;
const SUBMIT_START_TIMEOUT_MS = 25_000;
const SUBMIT_POLL_INTERVAL_MS = 750;
const CLIP_POLL_INTERVAL_MS = 3_000;
const UPLOAD_POLL_INTERVAL_MS = 2_000;
const UPLOAD_TIMEOUT_MS = 3 * 60_000;
const DEFAULT_MUSIC_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_STEMS_TIMEOUT_MS = 6 * 60_000;
const WAV_CONVERT_TIMEOUT_MS = 2 * 60_000;
const WAV_POLL_INTERVAL_MS = 3_000;
const DOWNLOAD_PREP_TIMEOUT_MS = 3 * 60_000;
const DOWNLOAD_PREP_POLL_INTERVAL_MS = 2_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const MAX_POLL_FAILURES = 5;
const MODELS_TTL_MS = 10 * 60_000;

const MAX_STYLES_LENGTH = 1_000;
const MAX_LYRICS_LENGTH = 5_000;
const MAX_SIMPLE_PROMPT_LENGTH = 3_000;
const MAX_SPEECH_SCRIPT_LENGTH = 5_000;
const MAX_SPEECH_TONE_LENGTH = 1_000;
const MAX_SOUND_PROMPT_LENGTH = 500;
const MAX_TITLE_LENGTH = 100;
const MIN_DURATION_SECONDS = 10;
const MAX_DURATION_SECONDS = 360;
const DURATION_STEP_SECONDS = 5;

const BLOCKING_DIALOG_KEYWORDS =
  "verify you|captcha|are you human|sign in|log in|out of credits|insufficient credits|upgrade|subscribe|copyright|terms of service|policy violation|too many requests|rate limit";
const ERROR_TOAST_KEYWORDS =
  "insufficient credits|out of credits|rate limit|simultaneous|wait for other|copyright|token validation|failed|could not be verified|permission denied|upgrade";

/** Default maximum concurrent Suno tabs. */
export const MAX_CONCURRENT_SUNO_TABS = DEFAULT_MAX_CONCURRENT_TABS;

interface LiveSunoModel extends SunoModelSpec {
  readonly canUse: boolean;
  readonly isDefault: boolean;
  readonly maxPromptLength: number;
  readonly maxTagsLength: number;
  readonly maxSimplePromptLength: number;
  readonly maxTitleLength: number;
}

interface BillingSnapshot {
  credits: number | null;
  downloadsRemaining: number | null;
  models: LiveSunoModel[];
}

/** Live account models cached from `/a/api/billing/info/` during an earlier call. */
let liveBilling: { at: number; snapshot: BillingSnapshot } | null = null;

/** Live visual catalog cached from `/a/api/visual/models` during an earlier call. */
let liveVisualCatalog: { at: number; catalog: SunoVisualCatalog } | null = null;

/** Clip IDs already claimed by in-flight or completed requests in this process. */
const claimedClipIds = new Set<string>();
const MAX_CLAIMED_CLIP_IDS = 500;

const sunoPool = createExtensionTabPool({
  host: HOST,
  createUrl: CREATE_URL,
  maxConcurrency: MAX_CONCURRENT_SUNO_TABS,
  envVar: "NODETOOL_SUNO_CONCURRENCY",
  onReset: () => {
    liveBilling = null;
    liveVisualCatalog = null;
    claimedClipIds.clear();
  }
});

/** Replace the pool with a single injected tab (concurrency = 1). Tests use this to avoid a real browser. */
export function setSunoTab(next: ExtensionTab | null): void {
  sunoPool.setSingleTab(next);
}

/** Inject a tab factory creating one isolated tab per concurrent slot. Pass `null` to restore real tabs. */
export function setSunoTabFactory(factory: ExtensionTabFactory | null): void {
  sunoPool.setTabFactory(factory);
}

/** Override maximum concurrent Suno tabs (clamped to >= 1). Pass `null` to restore default/env. */
export function setSunoMaxConcurrency(max: number | null): void {
  sunoPool.setMaxConcurrency(max);
}

export interface SunoTabContext {
  readonly slot: ExtensionTabSlot;
  readonly signal?: AbortSignal;
}

export interface SunoClipMediaUrl {
  url?: string;
  content_type?: string;
  delivery?: string;
  encoding?: string;
}

export interface SunoClip {
  id: string;
  status?: string;
  title?: string;
  audio_url?: string;
  is_download_unlocked?: boolean;
  media_urls?: SunoClipMediaUrl[];
  model_name?: string;
  major_model_version?: string;
  created_at?: string;
  metadata?: {
    tags?: string;
    prompt?: string;
    duration?: number;
    task?: string;
    stem_from_id?: string;
    stem_name?: string;
    stem_task?: string;
    stem_type_group_name?: string;
    is_loudness_under_threshold?: boolean;
    error_type?: string;
    error_message?: string;
  };
}

interface SunoSubmitOptions {
  model: SunoModelSpec;
  mode: "custom" | "simple";
  prompt: string;
  lyrics: string;
  negativeTags?: string;
  title?: string;
  vocalGender?: "male" | "female";
  durationSeconds?: number;
  audioInfluence?: number;
}

interface BlockingState {
  captcha: boolean;
  dialog: string | null;
  toast: string | null;
}

interface ClickPoint {
  x: number;
  y: number;
}

/**
 * In-page auth preamble for Suno's same-origin `/a/api/*` proxy. Reads the
 * Clerk `__session` JWT cookie and `suno_device_id`, refreshes an expired JWT
 * through `/api/clerk/v1/client/sessions/<sid>/tokens` when possible, and
 * builds the `Authorization`, `Device-Id`, and `Browser-Token` headers.
 */
const AUTH_PREAMBLE = `const __cookies = Object.fromEntries(document.cookie.split(";").map((s) => {
  const i = s.indexOf("=");
  return i < 0 ? [s.trim(), ""] : [s.slice(0, i).trim(), s.slice(i + 1).trim()];
}));
let __jwt = __cookies.__session || Object.entries(__cookies).find(([k, v]) => k.startsWith("__session_") && v)?.[1] || "";
const __deviceId = __cookies.suno_device_id || "";
const __decodeJwt = (t) => {
  const parts = t.split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/").padEnd(parts[1].length + (4 - parts[1].length % 4) % 4, "=");
    return JSON.parse(atob(b64));
  } catch { return null; }
};
const __claims = __jwt ? __decodeJwt(__jwt) : null;
const __nowSec = Math.floor(Date.now() / 1000);
if ((!__jwt || (__claims && typeof __claims.exp === "number" && __claims.exp - __nowSec < 30)) && __claims && typeof __claims.sid === "string") {
  try {
    const __r = await fetch("/api/clerk/v1/client/sessions/" + encodeURIComponent(__claims.sid) + "/tokens", {
      method: "POST",
      credentials: "include"
    });
    if (__r.ok) {
      const __d = await __r.json();
      if (__d && typeof __d.jwt === "string" && __d.jwt) __jwt = __d.jwt;
    }
  } catch {}
}
if (!__jwt) throw new Error("NT_NOT_SIGNED_IN");
const __headers = {
  authorization: "Bearer " + __jwt,
  "browser-token": JSON.stringify({ token: btoa(JSON.stringify({ timestamp: Date.now() })) }),
  ...(__deviceId ? { "device-id": __deviceId } : {})
};`;

function signedOut(error: unknown): boolean {
  return error instanceof Error && error.message.includes("NT_NOT_SIGNED_IN");
}

function signInError(): Error {
  return new Error(
    "Suno is not signed in. Open https://suno.com in Chrome, sign in, and try again"
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return sleepWithSignal(ms, signal);
}

async function evaluate<T>(
  ctx: SunoTabContext,
  expression: string,
  timeoutMs?: number
): Promise<T> {
  ctx.signal?.throwIfAborted();
  try {
    return (await ctx.slot.tab.evaluate(expression, timeoutMs, ctx.signal)) as T;
  } catch (error) {
    if (signedOut(error)) {
      throw signInError();
    }
    throw error;
  }
}

async function poll<T>(
  ctx: SunoTabContext,
  expression: string,
  timeoutMs: number
): Promise<T | null> {
  try {
    return await pollTab<T>(ctx.slot.tab, expression, timeoutMs, ctx.signal);
  } catch (error) {
    if (signedOut(error)) {
      throw signInError();
    }
    throw error;
  }
}

const visualTabOps: SunoVisualTabOps = {
  authPreamble: AUTH_PREAMBLE,
  evaluate
};

/**
 * Click `(x, y)` with a trusted CDP mouse event when the tab supports
 * `clickAt`, verifying click delivery.
 *
 * Tries `clickAt` directly first with zero focus/tab-switch (active tabs in
 * unfocused Chrome windows accept trusted CDP input). Only if Chrome drops the
 * click because the tab is inactive in the background does it call
 * `bringToFront` and retry `clickAt`, falling back to synthetic `.click()` if
 * delivery still fails.
 */
export async function trustedClick(
  ctx: SunoTabContext,
  x: number,
  y: number
): Promise<void> {
  const activeTab = ctx.slot.tab;
  if (!activeTab.clickAt) {
    await evaluate(
      ctx,
      `/*nt:suno-fallback-click*/ (() => {
        const el = document.elementFromPoint(${JSON.stringify(x)}, ${JSON.stringify(y)});
        if (el && typeof el.click === "function") el.click();
        return Boolean(el);
      })()`
    );
    return;
  }

  const tryClickOnce = async (
    cx: number,
    cy: number,
    allowSyntheticFallback: boolean
  ): Promise<boolean> => {
    const target = await evaluate<ClickPoint | null>(
      ctx,
      `/*nt:suno-click-arm*/ (() => {
        const prev = window.__ntSunoClick;
        if (prev && typeof prev.cleanup === "function") prev.cleanup();
        const hit = document.elementFromPoint(${JSON.stringify(cx)}, ${JSON.stringify(cy)});
        const el = hit ? (hit.closest("button, [role='button'], [role='menuitem'], [role='radio'], a") || hit) : null;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const tracker = { delivered: false, el, cleanup: () => {} };
        const onClick = () => {
          tracker.delivered = true;
        };
        el.addEventListener("click", onClick, { capture: true, once: true });
        tracker.cleanup = () => {
          el.removeEventListener("click", onClick, true);
        };
        window.__ntSunoClick = tracker;
        if (r.width > 0 && r.height > 0) {
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        }
        return { x: ${JSON.stringify(cx)}, y: ${JSON.stringify(cy)} };
      })()`
    );

    const clickX = target?.x ?? cx;
    const clickY = target?.y ?? cy;
    let cleanedUp = false;
    try {
      await activeTab.clickAt!(clickX, clickY, ctx.signal);
      if (!target) {
        cleanedUp = true;
        return true;
      }
      const delivered = await evaluate<boolean>(
        ctx,
        `/*nt:suno-click-verify*/ (() => {
          const tracker = window.__ntSunoClick;
          delete window.__ntSunoClick;
          if (!tracker) return false;
          if (typeof tracker.cleanup === "function") tracker.cleanup();
          if (tracker.delivered) return true;
          if (${JSON.stringify(allowSyntheticFallback)} && tracker.el && tracker.el.isConnected && typeof tracker.el.click === "function") {
            tracker.el.click();
            return true;
          }
          return false;
        })()`
      );
      cleanedUp = true;
      return delivered;
    } finally {
      if (!cleanedUp) {
        try {
          await activeTab.evaluate(
            `/*nt:suno-click-cleanup*/ (() => {
              const tracker = window.__ntSunoClick;
              delete window.__ntSunoClick;
              if (tracker && typeof tracker.cleanup === "function") tracker.cleanup();
              return false;
            })()`
          );
        } catch {
          // Best-effort cleanup if the tab closed or detached.
        }
      }
    }
  };

  const delivered = await tryClickOnce(x, y, !activeTab.bringToFront);
  if (delivered || !activeTab.bringToFront) {
    return;
  }
  await activeTab.bringToFront(ctx.signal);
  await sleep(150, ctx.signal);
  await tryClickOnce(x, y, true);
}

/** Clamp a requested duration in seconds to Suno's 10–360s slider (5s steps). */
export function clampSunoDuration(seconds: number): number {
  const rounded = Math.round(seconds / DURATION_STEP_SECONDS) * DURATION_STEP_SECONDS;
  return Math.min(MAX_DURATION_SECONDS, Math.max(MIN_DURATION_SECONDS, rounded));
}

/**
 * Build Suno's style description string from the prompt and optional
 * {@link MusicConditioning} fields (BPM, musical key, time signature).
 */
export function buildStylePrompt(
  prompt: string,
  conditioning: Pick<MusicConditioning, "bpm" | "key" | "timeSignature">
): string {
  const base = prompt.trim();
  const extras: string[] = [];
  if (
    conditioning.bpm != null &&
    Number.isFinite(conditioning.bpm) &&
    conditioning.bpm > 0
  ) {
    const bpmText = `${Math.round(conditioning.bpm)} BPM`;
    if (!/\b\d+\s*bpm\b/i.test(base)) {
      extras.push(bpmText);
    }
  }
  if (conditioning.key?.trim()) {
    const keyText = conditioning.key.trim();
    if (!base.toLowerCase().includes(keyText.toLowerCase())) {
      extras.push(keyText);
    }
  }
  if (
    conditioning.timeSignature != null &&
    Number.isFinite(conditioning.timeSignature) &&
    conditioning.timeSignature > 0
  ) {
    const tsText = `${Math.round(conditioning.timeSignature)}/4`;
    if (!base.includes(tsText)) {
      extras.push(tsText);
    }
  }
  return [base, ...extras].filter(Boolean).join(", ");
}

/** Build Suno's Speech Tone description from TTS voice/instructions/language/speed. */
export function buildSpeechTonePrompt(args: TextToSpeechParams): string {
  const parts: string[] = [];
  if (args.voice?.trim()) {
    parts.push(args.voice.trim());
  }
  if (args.instructions?.trim()) {
    parts.push(args.instructions.trim());
  }
  if (args.language?.trim()) {
    parts.push(`spoken in ${args.language.trim()}`);
  }
  if (args.speed != null && Number.isFinite(args.speed) && args.speed > 0) {
    if (args.speed < 0.85) {
      parts.push("slow deliberate pacing");
    } else if (args.speed > 1.15) {
      parts.push("brisk energetic pacing");
    }
  }
  return parts.join(", ").slice(0, MAX_SPEECH_TONE_LENGTH);
}

/** Resolve a requested song model id or short picker label against live or captured Suno models. */
export function resolveSunoModelSpec(
  modelId: string | null | undefined,
  liveModels?: readonly LiveSunoModel[]
): SunoModelSpec {
  const trimmed = (modelId ?? "").trim();
  if (trimmed === SUNO_STEMS_ALL_MODEL || trimmed === SUNO_STEMS_VOCALS_MODEL) {
    throw new Error(`${trimmed} separates stems and cannot compose or edit songs`);
  }
  const catalog: readonly SunoModelSpec[] =
    liveModels && liveModels.length > 0 ? liveModels : SUNO_MODEL_SPECS;
  if (!trimmed || trimmed.toLowerCase() === "auto") {
    const liveDefault = liveModels?.find((m) => m.isDefault);
    return liveDefault ?? catalog[0] ?? SUNO_MODEL_SPECS[0];
  }
  const lower = trimmed.toLowerCase();
  const found = catalog.find(
    (m) => m.id.toLowerCase() === lower || m.menuLabel.toLowerCase() === lower
  );
  if (found) {
    return found;
  }
  const fallback = SUNO_MODEL_SPECS.find(
    (m) => m.id.toLowerCase() === lower || m.menuLabel.toLowerCase() === lower
  );
  if (fallback) {
    return fallback;
  }
  throw new Error(
    `Unknown Suno model: ${trimmed}. Available: ${catalog.map((m) => m.id).join(", ")}`
  );
}

function recordClaimedClipIds(ids: readonly string[]): void {
  for (const id of ids) {
    claimedClipIds.add(id);
  }
  while (claimedClipIds.size > MAX_CLAIMED_CLIP_IDS) {
    const oldest = claimedClipIds.values().next().value;
    if (oldest === undefined) {
      break;
    }
    claimedClipIds.delete(oldest);
  }
}

function assertAccountCanGenerateAndDownload(
  billing: BillingSnapshot,
  requiresPro: boolean
): void {
  if (billing.credits !== null && billing.credits <= 0 && requiresPro) {
    throw new Error(
      "Suno account has no credits remaining. Add credits at https://suno.com and try again."
    );
  }
  if (billing.downloadsRemaining !== null && billing.downloadsRemaining <= 0) {
    throw new Error(
      "Suno download quota is exhausted. Add downloads or upgrade your plan at https://suno.com/account and try again."
    );
  }
}

/**
 * Inspect the page for a visible CAPTCHA challenge, blocking modal dialog, or
 * generation error toast. Never interacts with or attempts to solve a
 * challenge: throws immediately so the user can handle it directly in Chrome.
 */
async function assertNoBlockingChallenge(
  ctx: SunoTabContext,
  options: { allowClearConfirm?: boolean; checkErrorToast?: boolean } = {}
): Promise<void> {
  const allowClearConfirm = options.allowClearConfirm === true;
  const checkErrorToast = options.checkErrorToast === true;
  const state = await evaluate<BlockingState>(
    ctx,
    `/*nt:suno-check-blocking*/ (() => {
      const isVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const s = getComputedStyle(el);
        return s.display !== "none" && s.visibility !== "hidden" && s.opacity !== "0";
      };
      const captchaFrames = [...document.querySelectorAll('iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha"], iframe[title*="captcha" i], iframe[title*="challenge" i]')];
      const captcha = captchaFrames.some((f) => {
        if (!isVisible(f)) return false;
        const r = f.getBoundingClientRect();
        const src = (f.getAttribute("src") || "").toLowerCase();
        if (src.includes("hcaptcha.com") && src.includes("challenge")) return r.width >= 100 && r.height >= 100;
        return r.width >= 150 && r.height >= 60;
      });
      const dialogRe = new RegExp(${JSON.stringify(BLOCKING_DIALOG_KEYWORDS)}, "i");
      const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
        .filter((d) => {
          if (!isVisible(d)) return false;
          if (d.querySelector('[role="grid"]')) return false;
          if (${JSON.stringify(allowClearConfirm)} && d.getAttribute("role") === "alertdialog") return false;
          return true;
        });
      let dialog = null;
      for (const d of dialogs) {
        const text = (d.innerText || "").replace(/\\s+/g, " ").trim();
        if (dialogRe.test(text)) {
          dialog = text.slice(0, 260);
          break;
        }
      }
      let toast = null;
      if (${JSON.stringify(checkErrorToast)}) {
        const toastRe = new RegExp(${JSON.stringify(ERROR_TOAST_KEYWORDS)}, "i");
        const toasts = [...document.querySelectorAll('[role="alert"], [role="status"], [data-sonner-toast], [data-toast]')]
          .filter(isVisible);
        for (const t of toasts) {
          const text = (t.innerText || "").replace(/\\s+/g, " ").trim();
          if (text && toastRe.test(text)) {
            toast = text.slice(0, 260);
            break;
          }
        }
      }
      return { captcha, dialog, toast };
    })()`
  );
  if (state.captcha) {
    throw new Error(
      "Suno is showing a verification challenge (CAPTCHA). Complete it directly in Chrome at https://suno.com/create and retry."
    );
  }
  if (state.dialog) {
    throw new Error(
      `Suno requires confirmation in Chrome before continuing: "${state.dialog}". Dismiss or resolve it at https://suno.com/create and retry.`
    );
  }
  if (state.toast) {
    throw new Error(`Suno reported an error: ${state.toast}`);
  }
}

/** Read account credits, download quota, and live models from `/a/api/billing/info/`. */
async function fetchBillingSnapshot(ctx: SunoTabContext): Promise<BillingSnapshot> {
  const raw = await evaluate<{
    status: number;
    credits?: number | null;
    download_usage?: {
      current_period_downloads_limit?: number | null;
      current_period_downloads_used?: number | null;
      additional_download_remaining?: number | null;
    } | null;
    models?: Array<{
      external_key?: string;
      name?: string;
      can_use?: boolean;
      is_default_model?: boolean;
      badges?: string[];
      max_lengths?: {
        prompt?: number;
        tags?: number;
        gpt_description_prompt?: number;
        title?: number;
      };
    }>;
  }>(
    ctx,
    `/*nt:suno-billing*/ (async () => {
      ${AUTH_PREAMBLE}
      const res = await fetch("/a/api/billing/info/", { headers: __headers });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!res.ok) return { status: res.status };
      const data = await res.json();
      return {
        status: res.status,
        credits: typeof data.credits === "number" ? data.credits : (typeof data.total_credits_left === "number" ? data.total_credits_left : null),
        download_usage: data.download_usage ?? null,
        models: Array.isArray(data.models) ? data.models : []
      };
    })()`
  );
  if (raw.status !== 200) {
    throw new Error(`Suno account lookup failed: HTTP ${raw.status}`);
  }
  let downloadsRemaining: number | null = null;
  if (raw.download_usage && typeof raw.download_usage === "object") {
    const limit = raw.download_usage.current_period_downloads_limit ?? 0;
    const used = raw.download_usage.current_period_downloads_used ?? 0;
    const additional = raw.download_usage.additional_download_remaining ?? 0;
    downloadsRemaining = Math.max(0, limit - used) + Math.max(0, additional);
  }
  const models: LiveSunoModel[] = (raw.models ?? [])
    .filter(
      (m): m is NonNullable<typeof m> & { external_key: string; name: string } =>
        typeof m.external_key === "string" &&
        m.external_key.length > 0 &&
        typeof m.name === "string" &&
        m.name.length > 0
    )
    .map((m) => {
      const known = SUNO_MODEL_SPECS.find((s) => s.id === m.external_key);
      return {
        id: m.external_key,
        name: known?.name ?? `Suno ${m.name}`,
        menuLabel: m.name,
        requiresPro: Array.isArray(m.badges) ? m.badges.includes("pro") : (known?.requiresPro ?? false),
        canUse: m.can_use !== false,
        isDefault: m.is_default_model === true,
        maxPromptLength: m.max_lengths?.prompt ?? MAX_LYRICS_LENGTH,
        maxTagsLength: m.max_lengths?.tags ?? MAX_STYLES_LENGTH,
        maxSimplePromptLength:
          m.max_lengths?.gpt_description_prompt ?? MAX_SIMPLE_PROMPT_LENGTH,
        maxTitleLength: m.max_lengths?.title ?? MAX_TITLE_LENGTH
      };
    });
  const snapshot: BillingSnapshot = {
    credits: typeof raw.credits === "number" ? raw.credits : null,
    downloadsRemaining,
    models
  };
  liveBilling = { at: Date.now(), snapshot };
  return snapshot;
}

function isSunoHostname(rawHost: string): boolean {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || /[\s/@:?#\\]/.test(trimmed)) return false;
  let hostname: string;
  try {
    hostname = new URL(`https://${trimmed}`).hostname;
  } catch {
    return false;
  }
  return hostname === "suno.com" || hostname.endsWith(".suno.com");
}

/** Ensure the tab is on the `suno.com` origin and signed in (for pure REST visual calls). */
async function ensureSunoOriginReady(ctx: SunoTabContext): Promise<SunoVisualCatalog | null> {
  const host = await evaluate<string>(ctx, `/*nt:suno-host*/ location.hostname`);
  if (!isSunoHostname(host)) {
    await ctx.slot.tab.navigate(CREATE_URL, ctx.signal);
  }
  const hasSession = await evaluate<boolean>(
    ctx,
    `/*nt:suno-session-check*/ document.cookie.includes("__session")`
  );
  if (!hasSession) {
    throw signInError();
  }
  if (!liveVisualCatalog || Date.now() - liveVisualCatalog.at > MODELS_TTL_MS) {
    const catalog = await fetchSunoVisualCatalog(ctx, visualTabOps);
    if (catalog) {
      liveVisualCatalog = { at: Date.now(), catalog };
    }
  }
  return liveVisualCatalog?.catalog ?? null;
}

/** Ensure the tab is on `https://suno.com/create` and its form is mounted. */
async function ensureCreatePageReady(ctx: SunoTabContext): Promise<BillingSnapshot> {
  const pathname = await evaluate<string>(ctx, `/*nt:suno-path*/ location.pathname`);
  if (!/^(\/[a-z]{2}(?:-[A-Z]{2})?)?\/create(?:\/|$)/.test(pathname)) {
    await ctx.slot.tab.navigate(CREATE_URL, ctx.signal);
  }
  const readyState = await poll<"ready" | "signed-out">(
    ctx,
    `/*nt:suno-ready*/ (() => {
      const tablists = document.querySelectorAll('[role="tablist"]');
      const createBtn =
        document.querySelector('button[aria-label="Create song"]') ||
        document.querySelector('button[aria-label="Create speech"]') ||
        document.querySelector('button[aria-label="Extend"]') ||
        document.querySelector('button[aria-label="Replace section"]') ||
        document.querySelector('button.hxc-btn-size-large.hxc-btn-shape-pill.flex-grow');
      if (tablists.length >= 1 && Boolean(createBtn)) return "ready";
      if (!document.cookie.includes("__session")) return "signed-out";
      return null;
    })()`,
    READY_TIMEOUT_MS
  );
  if (readyState === "signed-out") {
    throw signInError();
  }
  if (readyState !== "ready") {
    await fetchBillingSnapshot(ctx);
    throw new Error(
      "The Suno Create form did not appear. The suno.com/create page layout may have changed."
    );
  }
  const billing = await fetchBillingSnapshot(ctx);
  await assertNoBlockingChallenge(ctx);
  return billing;
}

/** Switch the top Create tab (`0 = Songs`, `1 = Speech`, `2 = Sounds`). */
async function selectTopCreateTab(
  ctx: SunoTabContext,
  tabIndex: 0 | 1 | 2
): Promise<void> {
  const switched = await evaluate<boolean>(
    ctx,
    `/*nt:suno-top-tab*/ (() => {
      const tl = document.querySelectorAll('[role="tablist"]')[0];
      if (!tl) return false;
      const target = tl.querySelectorAll('[role="tab"]')[${tabIndex}];
      if (!target) return false;
      if (target.getAttribute("aria-selected") !== "true") {
        target.click();
      }
      return true;
    })()`
  );
  if (!switched) {
    throw new Error(`Could not switch Suno top create tab to index ${tabIndex}`);
  }
}

/** Switch to Songs -> Advanced (Custom) or Simple mode using tablist positions. */
async function selectCreateMode(
  ctx: SunoTabContext,
  mode: "custom" | "simple"
): Promise<void> {
  const targetModeIndex = mode === "simple" ? 0 : 1;
  const switched = await evaluate<{ ok: boolean; reason?: string }>(
    ctx,
    `/*nt:suno-mode*/ (() => {
      const tablists = [...document.querySelectorAll('[role="tablist"]')];
      if (tablists.length < 1) return { ok: false, reason: "Missing Create tablists" };
      const songsTab = tablists[0].querySelectorAll('[role="tab"]')[0];
      if (songsTab && songsTab.getAttribute("aria-selected") !== "true") {
        songsTab.click();
      }
      const modeList = document.querySelectorAll('[role="tablist"]')[1];
      if (!modeList) return { ok: false, reason: "Missing mode tablist" };
      const modeTabs = modeList.querySelectorAll('[role="tab"]');
      const target = modeTabs[${targetModeIndex}];
      if (!target) return { ok: false, reason: "Missing mode tab" };
      if (target.getAttribute("aria-selected") !== "true") {
        target.click();
      }
      return { ok: true };
    })()`
  );
  if (!switched.ok) {
    throw new Error(`Could not switch Suno to ${mode} mode: ${switched.reason ?? "unknown"}`);
  }
  const selector =
    mode === "custom"
      ? `!!document.querySelector('textarea[maxlength="1000"]')`
      : `!!document.querySelector('textarea')`;
  const mounted = await poll<boolean>(
    ctx,
    `/*nt:suno-mode-ready*/ ${selector}`,
    FIELD_SETTLE_TIMEOUT_MS
  );
  if (!mounted) {
    throw new Error(`Suno ${mode} form inputs did not appear after switching tabs`);
  }
}

/** Reset any leftover inputs, lyrics, vocal gender, or custom duration without opening modals. */
async function clearCreateForm(ctx: SunoTabContext): Promise<void> {
  await evaluate(
    ctx,
    `/*nt:suno-reset-leftovers*/ (() => {
      const staleAlert = document.querySelector('[role="alertdialog"]');
      if (staleAlert) {
        const cancelBtn = staleAlert.querySelectorAll("button")[1] || staleAlert.querySelectorAll("button")[0];
        if (cancelBtn) cancelBtn.click();
      }
      const resetDur =
        document.querySelector('button[aria-label="Reset to auto: Duration"]') ||
        (() => {
          const range = document.querySelector('input[type="range"][min="10"][max="360"]');
          const row = range?.closest("div")?.parentElement?.parentElement;
          return row ? [...row.querySelectorAll("button")].find((b) => !(b.innerText || "").trim()) : null;
        })();
      if (resetDur) resetDur.click();
      const clearLyrics = document.querySelector('button[aria-label="Clear lyrics"]');
      if (clearLyrics && !clearLyrics.disabled) clearLyrics.click();
      const lyricsEl = document.querySelector('[data-lexical-editor="true"]');
      if (lyricsEl && (lyricsEl.innerText || "").trim() !== "") {
        lyricsEl.focus();
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(lyricsEl);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand("delete", false);
        }
      }
      const clearStyles = document.querySelector('button[aria-label="Clear styles"]');
      if (clearStyles && !clearStyles.disabled) clearStyles.click();
      const stylesEl = document.querySelector('textarea[maxlength="1000"]');
      if (stylesEl && stylesEl.value) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        setter?.call(stylesEl, "");
        stylesEl.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const excludeEl = document.querySelector('input[maxlength="1000"]');
      if (excludeEl && excludeEl.value) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(excludeEl, "");
        excludeEl.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const titleEl = [...document.querySelectorAll('input[type="text"], input:not([type])')].find((i) =>
        /title/i.test(i.getAttribute("placeholder") || "")
      );
      if (titleEl && titleEl.value) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(titleEl, "");
        titleEl.dispatchEvent(new Event("input", { bubbles: true }));
      }
      const pressedGender = [...document.querySelectorAll('button[aria-pressed="true"]')].filter((b) => {
        const t = (b.innerText || "").trim().toLowerCase();
        return t === "male" || t === "female" || t === "männlich" || t === "weiblich";
      });
      for (const b of pressedGender) b.click();
      return true;
    })()`
  );
}

/** Select the requested Suno model from the Create page's model picker dialog. */
async function selectModel(ctx: SunoTabContext, spec: SunoModelSpec): Promise<void> {
  const current = await evaluate<string | null>(
    ctx,
    `/*nt:suno-model-current*/ (() => {
      const btn =
        [...document.querySelectorAll('button[aria-haspopup="dialog"]')].find((b) =>
          /^v\\d/i.test((b.innerText || "").trim()) || /model/i.test(b.getAttribute("aria-label") || "")
        ) ||
        [...document.querySelectorAll("button")].find((b) =>
          /model/i.test(b.getAttribute("aria-label") || "")
        );
      return btn ? (btn.innerText || "").trim() : null;
    })()`
  );
  if (current === null) {
    throw new Error("The Suno model picker button did not appear on suno.com/create");
  }
  if (current.toLowerCase() === spec.menuLabel.toLowerCase()) {
    return;
  }

  await evaluate(
    ctx,
    `/*nt:suno-model-open*/ (() => {
      const btn =
        [...document.querySelectorAll('button[aria-haspopup="dialog"]')].find((b) =>
          /^v\\d/i.test((b.innerText || "").trim()) || /model/i.test(b.getAttribute("aria-label") || "")
        ) ||
        [...document.querySelectorAll("button")].find((b) =>
          /model/i.test(b.getAttribute("aria-label") || "")
        );
      if (!btn) return false;
      btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
      btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      btn.click();
      return true;
    })()`
  );

  const pickResult = await poll<{ picked: boolean; available: string[] } | null>(
    ctx,
    `/*nt:suno-model-pick*/ (() => {
      const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter((d) => {
        const r = d.getBoundingClientRect();
        return r.width > 50 && r.height > 50 && d.querySelector('[role="grid"]');
      });
      if (dialogs.length === 0) return null;
      const dialog = dialogs[0];
      const rows = [...dialog.querySelectorAll('[role="row"][aria-selected]')];
      if (rows.length === 0) return null;
      const available = [];
      const targetLower = ${JSON.stringify(spec.menuLabel.toLowerCase())};
      for (const row of rows) {
        const firstLine = (row.innerText || "").split("\\n").map((s) => s.trim()).filter(Boolean)[0] || "";
        if (firstLine) available.push(firstLine);
        if (firstLine.toLowerCase() === targetLower) {
          row.click();
          return { picked: true, available };
        }
      }
      return { picked: false, available };
    })()`,
    DIALOG_TIMEOUT_MS
  );

  if (!pickResult) {
    throw new Error("The Suno model picker dialog did not open");
  }
  if (!pickResult.picked) {
    await evaluate(
      ctx,
      `/*nt:suno-model-close*/ (() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        return true;
      })()`
    ).catch(() => undefined);
    throw new Error(
      `Suno model ${spec.menuLabel} (${spec.id}) is not available in the model picker. Available: ${pickResult.available.join(", ")}`
    );
  }

  const confirmed = await poll<boolean>(
    ctx,
    `/*nt:suno-model-confirm*/ (() => {
      const btn =
        [...document.querySelectorAll('button[aria-haspopup="dialog"]')].find((b) =>
          /^v\\d/i.test((b.innerText || "").trim()) || /model/i.test(b.getAttribute("aria-label") || "")
        ) ||
        [...document.querySelectorAll("button")].find((b) =>
          /model/i.test(b.getAttribute("aria-label") || "")
        );
      return Boolean(btn && (btn.innerText || "").trim().toLowerCase() === ${JSON.stringify(spec.menuLabel.toLowerCase())});
    })()`,
    FIELD_SETTLE_TIMEOUT_MS
  );
  if (!confirmed) {
    throw new Error(`Suno did not switch to model ${spec.menuLabel} (${spec.id})`);
  }
}

/** Populate the Advanced (Custom) song creation or remix form. */
async function fillCustomForm(
  ctx: SunoTabContext,
  options: SunoSubmitOptions
): Promise<void> {
  if (options.prompt) {
    const stylesSet = await evaluate<boolean>(
      ctx,
      `/*nt:suno-set-styles*/ (() => {
        const el = document.querySelector('textarea[aria-label="Styles"]') || document.querySelector('textarea[maxlength="1000"]');
        if (!el) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        if (!setter) return false;
        el.focus();
        setter.call(el, ${JSON.stringify(options.prompt)});
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return el.value === ${JSON.stringify(options.prompt)};
      })()`
    );
    if (!stylesSet) {
      throw new Error("Could not fill the Suno Styles field");
    }
  }

  if (options.lyrics) {
    await evaluate(
      ctx,
      `/*nt:suno-paste-lyrics*/ (() => {
        const el = document.querySelector('[data-lexical-editor="true"]');
        if (!el) throw new Error("The Suno Lyrics editor did not appear");
        el.focus();
        const dt = new DataTransfer();
        dt.setData("text/plain", ${JSON.stringify(options.lyrics)});
        const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
        return true;
      })()`
    );
    const pasted = await poll<boolean>(
      ctx,
      `/*nt:suno-lyrics-ready*/ (() => {
        const el = document.querySelector('[data-lexical-editor="true"]');
        return Boolean(el && (el.innerText || "").trim().length > 0);
      })()`,
      FIELD_SETTLE_TIMEOUT_MS
    );
    if (!pasted) {
      await evaluate(
        ctx,
        `/*nt:suno-lyrics-fallback*/ (() => {
          const el = document.querySelector('[data-lexical-editor="true"]');
          if (!el) return false;
          el.focus();
          document.execCommand("insertText", false, ${JSON.stringify(options.lyrics)});
          return true;
        })()`
      );
      const inserted = await poll<boolean>(
        ctx,
        `/*nt:suno-lyrics-ready*/ (() => {
          const el = document.querySelector('[data-lexical-editor="true"]');
          return Boolean(el && (el.innerText || "").trim().length > 0);
        })()`,
        FIELD_SETTLE_TIMEOUT_MS
      );
      if (!inserted) {
        throw new Error("Suno did not accept the lyrics input");
      }
    }
  }

  if (options.negativeTags) {
    await evaluate(
      ctx,
      `/*nt:suno-set-exclude*/ (() => {
        const el = document.querySelector('input[maxlength="1000"]') || document.querySelector('input[placeholder*="Exclude" i]');
        if (!el) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (!setter) return false;
        setter.call(el, ${JSON.stringify(options.negativeTags)});
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
  }

  if (options.title) {
    await evaluate(
      ctx,
      `/*nt:suno-set-title*/ (() => {
        const el = [...document.querySelectorAll('input[type="text"], input:not([type])')].find((i) =>
          /title/i.test(i.getAttribute("placeholder") || "")
        );
        if (!el) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (!setter) return false;
        setter.call(el, ${JSON.stringify(options.title)});
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
  }

  if (options.vocalGender) {
    const wantedGender = options.vocalGender === "male" ? 0 : 1;
    await evaluate(
      ctx,
      `/*nt:suno-set-gender*/ (() => {
        const genderButtons = [...document.querySelectorAll('button[aria-pressed]')].filter((b) => {
          const text = (b.innerText || "").trim().toLowerCase();
          return text === "male" || text === "female" || text === "männlich" || text === "weiblich";
        });
        const target = genderButtons[${wantedGender}];
        if (target && target.getAttribute("aria-pressed") !== "true") {
          target.click();
        }
        return Boolean(target);
      })()`
    );
  }

  if (options.audioInfluence !== undefined) {
    const pct = Math.round(Math.min(100, Math.max(0, options.audioInfluence)));
    await evaluate(
      ctx,
      `/*nt:suno-set-audio-influence*/ (() => {
        const range = document.querySelector('input[type="range"][aria-label="Audio Influence"]');
        if (!range) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (!setter) return false;
        setter.call(range, ${JSON.stringify(String(pct))});
        range.dispatchEvent(new Event("input", { bubbles: true }));
        range.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`
    );
  }

  if (options.durationSeconds !== undefined) {
    const clamped = clampSunoDuration(options.durationSeconds);
    await evaluate(
      ctx,
      `/*nt:suno-duration-custom*/ (() => {
        const radio = [...document.querySelectorAll('input[type="radio"]')].find((r) => r.value === "custom");
        if (radio && !radio.checked) {
          (radio.closest("label") || radio.parentElement || radio).click();
        }
        return Boolean(radio);
      })()`
    );
    const hasRange = await poll<boolean>(
      ctx,
      `/*nt:suno-duration-range*/ !!document.querySelector('input[type="range"][min="10"][max="360"]')`,
      FIELD_SETTLE_TIMEOUT_MS
    );
    if (hasRange) {
      await evaluate(
        ctx,
        `/*nt:suno-set-duration*/ (() => {
          const range = document.querySelector('input[type="range"][min="10"][max="360"]');
          if (!range) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
          if (!setter) return false;
          setter.call(range, ${JSON.stringify(String(clamped))});
          range.dispatchEvent(new Event("input", { bubbles: true }));
          range.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        })()`
      );
    }
  }
}

/** Populate the Simple (Onebox) song creation form. */
async function fillSimpleForm(
  ctx: SunoTabContext,
  prompt: string
): Promise<void> {
  const filled = await evaluate<boolean>(
    ctx,
    `/*nt:suno-set-simple*/ (() => {
      const el = [...document.querySelectorAll("textarea")].find((t) => {
        const r = t.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      if (!el) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (!setter) return false;
      el.focus();
      setter.call(el, ${JSON.stringify(prompt)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return el.value === ${JSON.stringify(prompt)};
    })()`
  );
  if (!filled) {
    throw new Error("Could not fill the Suno Simple song description field");
  }
}

/** Read the newest clip IDs from Suno's `/a/api/feed/v3` endpoint. */
async function readRecentFeedClips(
  ctx: SunoTabContext,
  limit = 20
): Promise<SunoClip[]> {
  return evaluate<SunoClip[]>(
    ctx,
    `/*nt:suno-feed*/ (async () => {
      ${AUTH_PREAMBLE}
      const res = await fetch("/a/api/feed/v3", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({ limit: ${limit}, filters: {} })
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!res.ok) throw new Error("Suno feed request failed: HTTP " + res.status);
      const data = await res.json();
      return Array.isArray(data.clips) ? data.clips : [];
    })()`
  );
}

/** Poll one or more clip IDs via `/a/api/feed/v2?ids=...` with `/a/api/clip/<id>` fallback. */
async function readClipsByIds(
  ctx: SunoTabContext,
  clipIds: readonly string[]
): Promise<SunoClip[]> {
  return evaluate<SunoClip[]>(
    ctx,
    `/*nt:suno-clips*/ (async () => {
      ${AUTH_PREAMBLE}
      const ids = ${JSON.stringify(clipIds)};
      const res = await fetch("/a/api/feed/v2?ids=" + encodeURIComponent(ids.join(",")), {
        headers: __headers
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (res.ok) {
        const data = await res.json();
        const clips = Array.isArray(data) ? data : (Array.isArray(data.clips) ? data.clips : []);
        if (clips.length > 0) return clips;
      }
      const fetched = [];
      for (const id of ids) {
        const r = await fetch("/a/api/clip/" + encodeURIComponent(id), { headers: __headers });
        if (r.status === 401 || r.status === 403) throw new Error("NT_NOT_SIGNED_IN");
        if (r.ok) fetched.push(await r.json());
      }
      return fetched;
    })()`
  );
}

/**
 * Click the Create / Extend / Replace / Speech button with a trusted mouse
 * click and wait for new clip IDs to appear in `/a/api/feed/v3`.
 */
async function submitAndCaptureClips(
  ctx: SunoTabContext,
  primarySelector = 'button[aria-label="Create song"]'
): Promise<string[]> {
  await assertNoBlockingChallenge(ctx);
  const baseline = await readRecentFeedClips(ctx, 20);
  const baselineIds = new Set<string>(baseline.map((c) => c.id));
  for (const claimed of claimedClipIds) {
    baselineIds.add(claimed);
  }

  const point = await poll<ClickPoint>(
    ctx,
    `/*nt:suno-submit-btn*/ (() => {
      const findVisibleEnabled = (sel) => {
        for (const el of document.querySelectorAll(sel)) {
          if (el.disabled) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const s = getComputedStyle(el);
          if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") continue;
          return el;
        }
        return null;
      };
      const btn =
        findVisibleEnabled(${JSON.stringify(primarySelector)}) ||
        findVisibleEnabled('button[aria-label="Create song"]') ||
        findVisibleEnabled('button.hxc-btn-size-large.hxc-btn-shape-pill.flex-grow');
      if (!btn) return null;
      btn.scrollIntoView({ block: "center", inline: "center" });
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`,
    FIELD_SETTLE_TIMEOUT_MS
  );
  if (!point) {
    throw new Error("The Suno submit button is missing or disabled");
  }

  await trustedClick(ctx, point.x, point.y);

  const deadline = Date.now() + SUBMIT_START_TIMEOUT_MS;
  let feedFailures = 0;
  while (Date.now() < deadline) {
    await sleep(SUBMIT_POLL_INTERVAL_MS, ctx.signal);
    await assertNoBlockingChallenge(ctx, { checkErrorToast: true });
    try {
      const recent = await readRecentFeedClips(ctx, 10);
      feedFailures = 0;
      const fresh = recent.filter((c) => typeof c.id === "string" && !baselineIds.has(c.id));
      if (fresh.length > 0) {
        const ids = fresh.map((c) => c.id);
        recordClaimedClipIds(ids);
        log.info("Suno generation submitted", { clipIds: ids });
        return ids;
      }
    } catch (error) {
      if (isFatalTabError(error) || ctx.signal?.aborted) {
        throw error;
      }
      if (error instanceof Error && error.message.startsWith("Suno is not signed in")) {
        throw error;
      }
      feedFailures += 1;
      if (feedFailures > MAX_POLL_FAILURES) {
        throw error;
      }
    }
  }

  await assertNoBlockingChallenge(ctx, { checkErrorToast: true });
  throw new Error(
    "Suno did not start a generation after clicking Create. Open https://suno.com/create in Chrome to check for any prompt, CAPTCHA, or credit notice."
  );
}

/** Poll the submitted clips until the preferred (or sibling) clip completes. */
async function awaitCompletedClip(
  ctx: SunoTabContext,
  clipIds: readonly string[],
  preferredIndex: number,
  timeoutMs: number
): Promise<SunoClip> {
  const started = Date.now();
  let failures = 0;
  let lastClips: SunoClip[] = [];

  for (;;) {
    try {
      lastClips = await readClipsByIds(ctx, clipIds);
      failures = 0;
    } catch (error) {
      if (isFatalTabError(error)) {
        ctx.slot.invalidate();
        throw error;
      }
      if (ctx.signal?.aborted) {
        throw error;
      }
      if (error instanceof Error && error.message.startsWith("Suno is not signed in")) {
        throw error;
      }
      failures += 1;
      log.warn("Suno clip poll failed", {
        clipIds,
        failures,
        error: error instanceof Error ? error.message : String(error)
      });
      if (failures > MAX_POLL_FAILURES) {
        throw error;
      }
    }

    const byId = new Map(lastClips.map((c) => [c.id, c]));
    const ordered = clipIds
      .map((id) => byId.get(id))
      .filter((c): c is SunoClip => c !== undefined);

    const preferred = ordered[preferredIndex] ?? ordered[0];
    if (preferred?.status === "complete") {
      return preferred;
    }
    if (preferred?.status === "error") {
      const siblingComplete = ordered.find((c) => c.status === "complete");
      if (siblingComplete) {
        return siblingComplete;
      }
    }
    if (ordered.length > 0 && ordered.every((c) => c.status === "error")) {
      const detail =
        ordered[0]?.metadata?.error_message ||
        ordered[0]?.metadata?.error_type ||
        "Suno generation failed";
      throw new Error(`Suno failed to generate the track: ${detail}`);
    }

    if (Date.now() - started > timeoutMs) {
      ctx.slot.invalidate();
      const summary = ordered.map((c) => `${c.id}:${c.status ?? "unknown"}`).join(", ");
      throw new Error(
        `Suno did not finish within ${Math.round(timeoutMs / 1000)}s (${summary || "no clips"}).`
      );
    }

    await sleep(CLIP_POLL_INTERVAL_MS, ctx.signal);
  }
}

/** Stitch an extend or infill segment back into a full song via `/a/api/generate/concat/v2/`. */
async function concatClipIfNeeded(
  ctx: SunoTabContext,
  clip: SunoClip,
  isInfill: boolean,
  timeoutMs: number
): Promise<SunoClip> {
  const res = await evaluate<{ ok: boolean; id?: string }>(
    ctx,
    `/*nt:suno-concat*/ (async () => {
      ${AUTH_PREAMBLE}
      const r = await fetch("/a/api/generate/concat/v2/", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({ clip_id: ${JSON.stringify(clip.id)}, is_infill: ${JSON.stringify(isInfill)} })
      });
      if (r.status === 401 || r.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!r.ok) return { ok: false };
      const data = await r.json().catch(() => null);
      return { ok: true, id: typeof data?.id === "string" ? data.id : undefined };
    })()`
  );
  if (res.ok && res.id && res.id !== clip.id) {
    recordClaimedClipIds([res.id]);
    return awaitCompletedClip(ctx, [res.id], 0, timeoutMs);
  }
  return clip;
}

/** Authorize a generated clip for official download via `/a/api/download/authorize`. */
async function authorizeClipDownload(
  ctx: SunoTabContext,
  clip: SunoClip
): Promise<void> {
  if (clip.is_download_unlocked === true) {
    return;
  }
  const result = await evaluate<{
    httpStatus: number;
    ok?: boolean;
    reason?: string;
    message?: string;
    detail?: string;
  }>(
    ctx,
    `/*nt:suno-dl-authorize*/ (async () => {
      ${AUTH_PREAMBLE}
      const res = await fetch("/a/api/download/authorize", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({ item_id: ${JSON.stringify(clip.id)}, item_type: "clip" })
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      const data = await res.json().catch(() => ({}));
      return {
        httpStatus: res.status,
        ok: data?.ok,
        reason: data?.reason,
        message: data?.message,
        detail: data?.detail
      };
    })()`
  );
  if (result.httpStatus < 200 || result.httpStatus >= 300 || result.ok !== true) {
    if (result.reason === "quota_exhausted") {
      throw new Error(
        "Suno download quota is exhausted. Add downloads or upgrade your plan at https://suno.com/account and try again."
      );
    }
    const detail =
      result.message ||
      result.detail ||
      result.reason ||
      `HTTP ${result.httpStatus}`;
    throw new Error(`Suno did not authorize clip download (${clip.id}): ${detail}`);
  }
}

/** Poll Suno's `/a/api/download/clip/<id>?format=mp3|m4a` endpoint until `status === "ready"`. */
async function resolveClipDownloadUrl(
  ctx: SunoTabContext,
  clipId: string,
  format: "mp3" | "m4a"
): Promise<string> {
  const deadline = Date.now() + DOWNLOAD_PREP_TIMEOUT_MS;
  for (;;) {
    const res = await evaluate<{
      httpStatus: number;
      ok?: boolean;
      status?: string;
      download_url?: string;
      reason?: string;
      message?: string;
      detail?: string;
    }>(
      ctx,
      `/*nt:suno-dl-prepare*/ (async () => {
        ${AUTH_PREAMBLE}
        const res = await fetch(
          "/a/api/download/clip/" + encodeURIComponent(${JSON.stringify(clipId)}) + "?format=" + ${JSON.stringify(format)},
          { headers: __headers }
        );
        if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
        const data = await res.json().catch(() => ({}));
        return {
          httpStatus: res.status,
          ok: data?.ok,
          status: data?.status,
          download_url: data?.download_url,
          reason: data?.reason,
          message: data?.message,
          detail: data?.detail
        };
      })()`
    );
    if (res.reason === "rate_limited" || res.httpStatus === 429) {
      if (Date.now() >= deadline) {
        throw new Error(`Suno rate-limited download preparation for clip ${clipId}`);
      }
      await sleep(DOWNLOAD_PREP_POLL_INTERVAL_MS, ctx.signal);
      continue;
    }
    if (res.ok === true && res.status === "ready" && res.download_url) {
      return res.download_url;
    }
    if (res.ok === false || res.status === "error" || res.httpStatus >= 400) {
      const detail =
        res.detail || res.message || res.reason || `HTTP ${res.httpStatus}`;
      throw new Error(`Suno ${format.toUpperCase()} download failed for clip ${clipId}: ${detail}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for Suno to prepare ${format.toUpperCase()} download for clip ${clipId}`
      );
    }
    await sleep(DOWNLOAD_PREP_POLL_INTERVAL_MS, ctx.signal);
  }
}

/** Convert a completed Suno clip to WAV via `/a/api/gen/<id>/convert_wav/` and return its URL. */
async function convertClipToWavUrl(
  ctx: SunoTabContext,
  clipId: string
): Promise<string> {
  const existing = await evaluate<string | null>(
    ctx,
    `/*nt:suno-wav-get*/ (async () => {
      ${AUTH_PREAMBLE}
      const res = await fetch("/a/api/gen/" + encodeURIComponent(${JSON.stringify(clipId)}) + "/wav_file/", {
        headers: __headers
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!res.ok) return null;
      const data = await res.json();
      return typeof data.wav_file_url === "string" && data.wav_file_url ? data.wav_file_url : null;
    })()`
  );
  if (existing) {
    return existing;
  }

  await evaluate(
    ctx,
    `/*nt:suno-wav-start*/ (async () => {
      ${AUTH_PREAMBLE}
      const res = await fetch("/a/api/gen/" + encodeURIComponent(${JSON.stringify(clipId)}) + "/convert_wav/", {
        method: "POST",
        headers: __headers
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!res.ok) throw new Error("Suno WAV conversion failed: HTTP " + res.status);
      return true;
    })()`
  );

  const deadline = Date.now() + WAV_CONVERT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(WAV_POLL_INTERVAL_MS, ctx.signal);
    const url = await evaluate<string | null>(
      ctx,
      `/*nt:suno-wav-poll*/ (async () => {
        ${AUTH_PREAMBLE}
        const res = await fetch("/a/api/gen/" + encodeURIComponent(${JSON.stringify(clipId)}) + "/wav_file/", {
          headers: __headers
        });
        if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
        if (!res.ok) return null;
        const data = await res.json();
        return typeof data.wav_file_url === "string" && data.wav_file_url ? data.wav_file_url : null;
      })()`
    );
    if (url) {
      return url;
    }
  }
  throw new Error(`Timed out waiting for Suno WAV conversion for clip ${clipId}`);
}

/** Authorize, prepare, and download one completed Suno audio clip. */
async function authorizeAndDownloadClip(
  ctx: SunoTabContext,
  clip: SunoClip,
  requestedFormat: string
): Promise<EncodedAudioResult> {
  await authorizeClipDownload(ctx, clip);

  let downloadUrl: string;
  let fallbackMime: string;
  if (requestedFormat === "wav") {
    downloadUrl = await convertClipToWavUrl(ctx, clip.id);
    fallbackMime = "audio/wav";
  } else if (requestedFormat === "m4a") {
    downloadUrl = await resolveClipDownloadUrl(ctx, clip.id, "m4a");
    fallbackMime = "audio/mp4";
  } else {
    downloadUrl = await resolveClipDownloadUrl(ctx, clip.id, "mp3");
    fallbackMime = "audio/mpeg";
  }

  const data = await ctx.slot.tab.download(
    downloadUrl,
    DOWNLOAD_TIMEOUT_MS,
    ctx.signal
  );
  if (data.byteLength === 0) {
    throw new Error(`Suno returned empty audio for clip ${clip.id}`);
  }
  const mimeType = sniffSpeechAudioMimeOrNull(data) ?? fallbackMime;
  return { data, mimeType };
}

function audioExtensionForMime(mime: string): string {
  switch (mime.toLowerCase()) {
    case "audio/mpeg":
    case "audio/mp3":
      return "mp3";
    case "audio/mp4":
    case "audio/x-m4a":
    case "audio/m4a":
    case "audio/aac":
      return "m4a";
    case "audio/flac":
    case "audio/x-flac":
      return "flac";
    case "audio/ogg":
    case "audio/opus":
      return "ogg";
    case "audio/webm":
      return "webm";
    default:
      return "wav";
  }
}

/**
 * Upload source audio bytes to Suno (`/a/api/uploads/audio/` -> S3 POST ->
 * `/upload-finish/` -> poll status -> `/initialize-clip/`) and return the
 * initialized Suno clip id and duration.
 */
async function uploadAudioAndInitClip(
  ctx: SunoTabContext,
  source: Uint8Array,
  sourceMimeType: string | null | undefined
): Promise<{ clipId: string; durationSeconds: number | null }> {
  if (!source || source.byteLength === 0) {
    throw new Error("Suno audio upload requires non-empty audio bytes");
  }
  const mime =
    sourceMimeType?.trim() || sniffSpeechAudioMimeOrNull(source) || "audio/wav";
  const ext = audioExtensionForMime(mime);
  const b64 = Buffer.from(
    source.buffer,
    source.byteOffset,
    source.byteLength
  ).toString("base64");

  const started = await evaluate<{
    httpStatus: number;
    uploadId?: string;
    error?: string;
  }>(
    ctx,
    `/*nt:suno-audio-upload*/ (async () => {
      ${AUTH_PREAMBLE}
      const bin = atob(${JSON.stringify(b64)});
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
      const blob = new Blob([arr], { type: ${JSON.stringify(mime)} });

      const initRes = await fetch("/a/api/uploads/audio/", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({ extension: ${JSON.stringify(ext)}, is_stem_mix: false, upload_type: "file_upload" })
      });
      if (initRes.status === 401 || initRes.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initData?.id || !initData?.url) {
        return {
          httpStatus: initRes.status,
          error: initData?.detail || initData?.error_message || ("Audio upload presign HTTP " + initRes.status)
        };
      }
      const form = new FormData();
      const fields = initData.fields || {};
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v === "string") form.append(k, v);
      }
      form.append("file", blob, "input." + ${JSON.stringify(ext)});
      const s3Res = await fetch(initData.url, { method: "POST", body: form });
      if (!s3Res.ok) {
        return { httpStatus: s3Res.status, error: "S3 audio upload HTTP " + s3Res.status };
      }
      const finRes = await fetch("/a/api/uploads/audio/" + encodeURIComponent(initData.id) + "/upload-finish/", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({
          upload_type: "file_upload",
          upload_filename: "input." + ${JSON.stringify(ext)},
          agreed_to_vip_upload_terms: false
        })
      });
      if (finRes.status === 401 || finRes.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!finRes.ok) {
        const finData = await finRes.json().catch(() => ({}));
        return {
          httpStatus: finRes.status,
          error: finData?.detail || ("Audio upload finish HTTP " + finRes.status)
        };
      }
      return { httpStatus: finRes.status, uploadId: initData.id };
    })()`,
    UPLOAD_TIMEOUT_MS
  );

  if (!started.uploadId || started.error) {
    throw new Error(
      `Suno audio upload failed: ${started.error ?? `HTTP ${started.httpStatus}`}`
    );
  }

  const deadline = Date.now() + UPLOAD_TIMEOUT_MS;
  for (;;) {
    const status = await evaluate<{
      status?: string;
      error_message?: string;
      error_type?: string;
    }>(
      ctx,
      `/*nt:suno-audio-upload-poll*/ (async () => {
        ${AUTH_PREAMBLE}
        const res = await fetch("/a/api/uploads/audio/" + encodeURIComponent(${JSON.stringify(started.uploadId)}) + "/", {
          headers: __headers
        });
        if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
        if (!res.ok) return { status: "processing" };
        return await res.json();
      })()`
    );
    if (status.status === "complete") {
      break;
    }
    if (status.status === "error") {
      const detail = status.error_message || status.error_type || "audio processing failed";
      throw new Error(`Suno rejected uploaded audio: ${detail}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for Suno to process audio upload ${started.uploadId}`);
    }
    await sleep(UPLOAD_POLL_INTERVAL_MS, ctx.signal);
  }

  const initialized = await evaluate<{
    httpStatus: number;
    clip_id?: string;
    detail?: string;
  }>(
    ctx,
    `/*nt:suno-audio-init-clip*/ (async () => {
      ${AUTH_PREAMBLE}
      const res = await fetch("/a/api/uploads/audio/" + encodeURIComponent(${JSON.stringify(started.uploadId)}) + "/initialize-clip/", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({})
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      const data = await res.json().catch(() => ({}));
      return { httpStatus: res.status, clip_id: data?.clip_id, detail: data?.detail };
    })()`
  );
  if (
    initialized.httpStatus < 200 ||
    initialized.httpStatus >= 300 ||
    !initialized.clip_id
  ) {
    throw new Error(
      `Suno failed to initialize clip from uploaded audio: ${initialized.detail ?? `HTTP ${initialized.httpStatus}`}`
    );
  }

  const clips = await readClipsByIds(ctx, [initialized.clip_id]).catch(() => []);
  const clipDuration = clips[0]?.metadata?.duration;
  const durationSeconds =
    typeof clipDuration === "number" && Number.isFinite(clipDuration) && clipDuration > 0
      ? clipDuration
      : await probeDurationSec(source, { signal: ctx.signal }).catch(() => null);

  return { clipId: initialized.clip_id, durationSeconds };
}

/**
 * Navigate `/create` to a Suno remix deep-link (`cover`, `extend`,
 * `replace_section`, `add_vocal`, `add_instrumental`) and wait for the
 * condition bar to mount.
 */
async function openRemixInCreate(
  ctx: SunoTabContext,
  clipId: string,
  remixType: "cover" | "extend" | "replace_section" | "add_vocal" | "add_instrumental",
  range?: { start: number; end: number }
): Promise<void> {
  const qs = new URLSearchParams({
    remix_clip: clipId,
    remix_type: remixType
  });
  if (range) {
    qs.set("start", String(range.start));
    qs.set("end", String(range.end));
  }
  const url = `${CREATE_URL}?${qs.toString()}`;
  await evaluate(ctx, `/*nt:suno-remix-nav*/ location.assign(${JSON.stringify(url)})`);
  await sleep(600, ctx.signal);

  const mounted = await poll<boolean>(
    ctx,
    `/*nt:suno-remix-ready*/ (() => {
      const condBtn = document.querySelector('button[aria-label^="Change condition type from"]');
      const styles = document.querySelector('textarea[aria-label="Styles"]') || document.querySelector('textarea[maxlength="1000"]');
      return Boolean(condBtn && styles);
    })()`,
    REMIX_LOAD_TIMEOUT_MS
  );
  if (!mounted) {
    await assertNoBlockingChallenge(ctx, { checkErrorToast: true });
    throw new Error(`Suno did not load ${remixType} mode for clip ${clipId}`);
  }
  await assertNoBlockingChallenge(ctx);
}

/** Read all stem clips attached to `clipId` via `/a/api/clip/{clip_id}/stems`. */
async function readClipStems(
  ctx: SunoTabContext,
  clipId: string
): Promise<SunoClip[]> {
  return evaluate<SunoClip[]>(
    ctx,
    `/*nt:suno-clip-stems*/ (async () => {
      ${AUTH_PREAMBLE}
      const res = await fetch("/a/api/clip/" + encodeURIComponent(${JSON.stringify(clipId)}) + "/stems?page=0", {
        headers: __headers
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data?.stems) ? data.stems : [];
    })()`
  );
}

function normalizeStemName(clip: SunoClip, index: number): string {
  const rawBase =
    clip.metadata?.stem_name ||
    clip.metadata?.stem_type_group_name ||
    clip.title ||
    `stem_${index + 1}`;
  const slug =
    rawBase
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || `stem_${index + 1}`;
  if (clip.metadata?.stem_task === "remove") {
    if (/vocal/i.test(rawBase)) {
      return "instrumental";
    }
    return `without_${slug}`;
  }
  return slug;
}

export class SunoProvider extends BaseProvider {
  static override requiredSecrets(): string[] {
    return [];
  }

  constructor(_secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.SUNO);
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_music",
      "text_to_sound",
      "text_to_speech",
      "music_cover",
      "music_extend",
      "music_inpaint",
      "stem_separation",
      "text_to_image",
      "image_to_image",
      "text_to_video",
      "image_to_video",
      "extend_video"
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

  /**
   * Listing never attaches to the browser tab: serves live models cached from
   * `/a/api/billing/info/` during an earlier call, or the static catalog.
   */
  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    if (
      liveBilling &&
      Date.now() - liveBilling.at < MODELS_TTL_MS &&
      liveBilling.snapshot.models.length > 0
    ) {
      return [
        ...liveBilling.snapshot.models.map((m) => ({
          id: m.id,
          name: m.name,
          provider: PROVIDER_IDS.SUNO,
          supportedTasks: [...SUNO_MUSIC_TASKS],
          inpaintModes: [...SUNO_INPAINT_MODES]
        })),
        ...SUNO_STEM_MODELS.map((m) => ({ ...m }))
      ];
    }
    return SUNO_MUSIC_MODELS.map((m) => ({ ...m }));
  }

  override async getAvailableSoundModels(): Promise<SoundModel[]> {
    return SUNO_SOUND_MODELS.map((m) => ({ ...m }));
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return SUNO_TTS_MODELS.map((m) => ({ ...m }));
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    if (
      liveVisualCatalog &&
      Date.now() - liveVisualCatalog.at < MODELS_TTL_MS &&
      liveVisualCatalog.catalog.imageModels.length > 0
    ) {
      return liveVisualCatalog.catalog.imageModels.map((m) => ({ ...m }));
    }
    return SUNO_IMAGE_MODELS.map((m) => ({ ...m }));
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    if (
      liveVisualCatalog &&
      Date.now() - liveVisualCatalog.at < MODELS_TTL_MS &&
      liveVisualCatalog.catalog.videoModels.length > 0
    ) {
      return liveVisualCatalog.catalog.videoModels.map((m) => ({ ...m }));
    }
    return SUNO_VIDEO_MODELS.map((m) => ({ ...m }));
  }

  override async textToMusic(
    params: TextToMusicParams
  ): Promise<EncodedAudioResult> {
    const rawPrompt = params.prompt?.trim() ?? "";
    if (!rawPrompt) {
      throw new Error("Suno music generation requires a non-empty prompt");
    }

    const opts = params.providerOptions ?? {};
    const mode: "custom" | "simple" =
      opts.mode === "simple" || opts.autoLyrics === true ? "simple" : "custom";
    const lyrics = mode === "custom" ? (params.lyrics?.trim() ?? "") : "";
    const stylePrompt =
      mode === "custom" ? buildStylePrompt(rawPrompt, params) : rawPrompt;
    const negativeTags =
      typeof opts.negativeTags === "string"
        ? opts.negativeTags.trim()
        : typeof opts.excludeStyles === "string"
          ? opts.excludeStyles.trim()
          : undefined;
    const title =
      typeof opts.title === "string" && opts.title.trim()
        ? opts.title.trim().slice(0, MAX_TITLE_LENGTH)
        : undefined;
    const vocalGender =
      opts.vocalGender === "male" || opts.vocalGender === "female"
        ? opts.vocalGender
        : undefined;
    const clipIndex = opts.clipIndex === 1 ? 1 : 0;
    const requestedFormat = params.audioFormat?.trim().toLowerCase() ?? "";
    const durationSeconds =
      params.durationSeconds != null &&
      Number.isFinite(params.durationSeconds) &&
      params.durationSeconds > 0
        ? params.durationSeconds
        : undefined;
    const timeoutMs =
      params.timeoutSeconds != null && params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : DEFAULT_MUSIC_TIMEOUT_MS;

    const initialSpec = resolveSunoModelSpec(
      params.model?.id,
      liveBilling?.snapshot.models
    );
    if (mode === "simple" && stylePrompt.length > MAX_SIMPLE_PROMPT_LENGTH) {
      throw new Error(
        `Suno simple prompt exceeds ${MAX_SIMPLE_PROMPT_LENGTH} characters (got ${stylePrompt.length})`
      );
    }
    if (mode === "custom" && stylePrompt.length > MAX_STYLES_LENGTH) {
      throw new Error(
        `Suno style prompt exceeds ${MAX_STYLES_LENGTH} characters (got ${stylePrompt.length})`
      );
    }
    if (lyrics.length > MAX_LYRICS_LENGTH) {
      throw new Error(
        `Suno lyrics exceed ${MAX_LYRICS_LENGTH} characters (got ${lyrics.length})`
      );
    }

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const billing = await ensureCreatePageReady(ctx);
        const spec = resolveSunoModelSpec(
          params.model?.id ?? initialSpec.id,
          billing.models
        );
        const liveModel = billing.models.find((m) => m.id === spec.id);
        if (liveModel && !liveModel.canUse) {
          throw new Error(
            `Suno model ${spec.name} (${spec.menuLabel}) is not available on this account`
          );
        }
        assertAccountCanGenerateAndDownload(billing, spec.requiresPro);

        await selectCreateMode(ctx, mode);
        await clearCreateForm(ctx);
        await selectModel(ctx, spec);
        if (mode === "simple") {
          await fillSimpleForm(ctx, stylePrompt);
        } else {
          await fillCustomForm(ctx, {
            model: spec,
            mode,
            prompt: stylePrompt,
            lyrics,
            negativeTags: negativeTags || undefined,
            title,
            vocalGender,
            durationSeconds
          });
        }
        return submitAndCaptureClips(ctx);
      },
      waitAndDownload: async (slot, clipIds) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const clip = await awaitCompletedClip(ctx, clipIds, clipIndex, timeoutMs);
        return authorizeAndDownloadClip(ctx, clip, requestedFormat);
      }
    });
  }

  /** Generate a sound effect, one-shot, or loop via Suno's Sounds tab (`text_to_sound`). */
  override async textToSound(
    params: TextToSoundParams
  ): Promise<EncodedAudioResult> {
    const prompt = params.prompt?.trim() ?? "";
    if (!prompt) {
      throw new Error("Suno sound generation requires a non-empty prompt");
    }
    if (prompt.length > MAX_SOUND_PROMPT_LENGTH) {
      throw new Error(
        `Suno sound prompt exceeds ${MAX_SOUND_PROMPT_LENGTH} characters (got ${prompt.length})`
      );
    }
    const modelId = (params.model?.id ?? "").trim();
    if (modelId && modelId !== "auto" && modelId !== SUNO_SOUNDS_MODEL) {
      throw new Error(
        `Unknown Suno sound model: ${modelId}. Available: ${SUNO_SOUNDS_MODEL}`
      );
    }
    const opts = params.providerOptions ?? {};
    const isLoop = params.loop === true || opts.type === "loop";
    const bpm =
      params.bpm != null && Number.isFinite(params.bpm) && params.bpm > 0
        ? Math.min(300, Math.max(1, Math.round(params.bpm)))
        : undefined;
    const clipIndex = opts.clipIndex === 1 ? 1 : 0;
    const requestedFormat = params.audioFormat?.trim().toLowerCase() ?? "";
    const timeoutMs =
      params.timeoutSeconds != null && params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : DEFAULT_MUSIC_TIMEOUT_MS;

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const billing = await ensureCreatePageReady(ctx);
        assertAccountCanGenerateAndDownload(billing, true);

        await selectTopCreateTab(ctx, 2);
        const mounted = await poll<boolean>(
          ctx,
          `/*nt:suno-sound-ready*/ (() => {
            const ta = document.querySelector('textarea[aria-label="Sound"]');
            return Boolean(ta && ta.getBoundingClientRect().width > 0);
          })()`,
          FIELD_SETTLE_TIMEOUT_MS
        );
        if (!mounted) {
          throw new Error("The Suno Sounds form did not appear on suno.com/create");
        }

        const filled = await evaluate<boolean>(
          ctx,
          `/*nt:suno-fill-sound*/ (() => {
            const ta = document.querySelector('textarea[aria-label="Sound"]');
            if (!ta) return false;
            const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
            if (!taSetter) return false;
            ta.focus();
            taSetter.call(ta, ${JSON.stringify(prompt)});
            ta.dispatchEvent(new Event("input", { bubbles: true }));
            ta.dispatchEvent(new Event("change", { bubbles: true }));

            const radioVal = ${JSON.stringify(isLoop ? "loop" : "one-shot")};
            const radio = [...document.querySelectorAll('input[type="radio"]')].find((r) => r.value === radioVal);
            if (radio && !radio.checked) {
              (radio.closest("label") || radio.parentElement || radio).click();
            }

            const bpmInput = document.querySelector('input[aria-label="BPM"]');
            if (bpmInput) {
              const inSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
              inSetter?.call(bpmInput, ${JSON.stringify(bpm != null ? String(bpm) : "")});
              bpmInput.dispatchEvent(new Event("input", { bubbles: true }));
              bpmInput.dispatchEvent(new Event("change", { bubbles: true }));
            }
            return ta.value === ${JSON.stringify(prompt)};
          })()`
        );
        if (!filled) {
          throw new Error("Could not fill the Suno Sound description field");
        }

        return submitAndCaptureClips(ctx);
      },
      waitAndDownload: async (slot, clipIds) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const clip = await awaitCompletedClip(ctx, clipIds, clipIndex, timeoutMs);
        return authorizeAndDownloadClip(ctx, clip, requestedFormat);
      }
    });
  }

  /** Synthesize speech via Suno's Speech tab (`text_to_speech`, encoded audio). */
  override async textToSpeechEncoded(
    args: TextToSpeechParams
  ): Promise<EncodedAudioResult | null> {
    const script = args.text?.trim() ?? "";
    if (!script) {
      throw new Error("Suno speech generation requires non-empty text");
    }
    if (script.length > MAX_SPEECH_SCRIPT_LENGTH) {
      throw new Error(
        `Suno speech text exceeds ${MAX_SPEECH_SCRIPT_LENGTH} characters (got ${script.length})`
      );
    }
    const modelId = (args.model ?? "").trim();
    if (modelId && modelId !== "auto" && modelId !== SUNO_SPEECH_MODEL) {
      throw new Error(
        `Unknown Suno speech model: ${modelId}. Available: ${SUNO_SPEECH_MODEL}`
      );
    }
    const tone = buildSpeechTonePrompt(args);
    const requestedFormat = args.audioFormat?.trim().toLowerCase() ?? "";

    return sunoPool.run({
      signal: args.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: args.signal };
        const billing = await ensureCreatePageReady(ctx);
        assertAccountCanGenerateAndDownload(billing, true);

        await selectTopCreateTab(ctx, 1);
        const mounted = await poll<boolean>(
          ctx,
          `/*nt:suno-speech-ready*/ (() => {
            const ta = document.querySelector('textarea[aria-label="Script"]');
            return Boolean(ta && ta.getBoundingClientRect().width > 0);
          })()`,
          FIELD_SETTLE_TIMEOUT_MS
        );
        if (!mounted) {
          throw new Error("The Suno Speech form did not appear on suno.com/create");
        }

        const filled = await evaluate<boolean>(
          ctx,
          `/*nt:suno-fill-speech*/ (() => {
            const scriptEl = document.querySelector('textarea[aria-label="Script"]');
            if (!scriptEl) return false;
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
            if (!setter) return false;
            scriptEl.focus();
            setter.call(scriptEl, ${JSON.stringify(script)});
            scriptEl.dispatchEvent(new Event("input", { bubbles: true }));
            scriptEl.dispatchEvent(new Event("change", { bubbles: true }));

            const toneEl = document.querySelector('textarea[aria-label="Tone"]');
            if (toneEl) {
              setter.call(toneEl, ${JSON.stringify(tone)});
              toneEl.dispatchEvent(new Event("input", { bubbles: true }));
              toneEl.dispatchEvent(new Event("change", { bubbles: true }));
            }
            return scriptEl.value === ${JSON.stringify(script)};
          })()`
        );
        if (!filled) {
          throw new Error("Could not fill the Suno Speech script field");
        }

        return submitAndCaptureClips(ctx, 'button[aria-label="Create speech"]');
      },
      waitAndDownload: async (slot, clipIds) => {
        const ctx: SunoTabContext = { slot, signal: args.signal };
        const clip = await awaitCompletedClip(ctx, clipIds, 0, DEFAULT_MUSIC_TIMEOUT_MS);
        return authorizeAndDownloadClip(ctx, clip, requestedFormat);
      }
    });
  }

  /** Re-render a source song in a new style via Suno Cover (`music_cover`). */
  override async musicCover(
    source: Uint8Array,
    params: MusicCoverParams
  ): Promise<EncodedAudioResult> {
    const opts = params.providerOptions ?? {};
    const existingClipId =
      typeof opts.clipId === "string" && opts.clipId.trim() ? opts.clipId.trim() : null;
    if (!existingClipId && (!source || source.byteLength === 0)) {
      throw new Error("Suno musicCover requires non-empty source audio bytes");
    }
    const stylePrompt = buildStylePrompt(params.prompt?.trim() ?? "", params);
    if (stylePrompt.length > MAX_STYLES_LENGTH) {
      throw new Error(
        `Suno style prompt exceeds ${MAX_STYLES_LENGTH} characters (got ${stylePrompt.length})`
      );
    }
    const lyrics = params.instrumental === true ? "" : (params.lyrics?.trim() ?? "");
    if (lyrics.length > MAX_LYRICS_LENGTH) {
      throw new Error(
        `Suno lyrics exceed ${MAX_LYRICS_LENGTH} characters (got ${lyrics.length})`
      );
    }
    const initialSpec = resolveSunoModelSpec(
      params.model?.id,
      liveBilling?.snapshot.models
    );
    const clipIndex = opts.clipIndex === 1 ? 1 : 0;
    const requestedFormat = params.audioFormat?.trim().toLowerCase() ?? "";
    const timeoutMs =
      params.timeoutSeconds != null && params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : DEFAULT_MUSIC_TIMEOUT_MS;
    const audioInfluence =
      params.strength != null && Number.isFinite(params.strength)
        ? Math.round(Math.min(1, Math.max(0, params.strength)) * 100)
        : undefined;

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const billing = await ensureCreatePageReady(ctx);
        const spec = resolveSunoModelSpec(
          params.model?.id ?? initialSpec.id,
          billing.models
        );
        assertAccountCanGenerateAndDownload(billing, true);

        const sourceClipId =
          existingClipId ??
          (await uploadAudioAndInitClip(ctx, source, params.sourceMimeType)).clipId;

        await openRemixInCreate(ctx, sourceClipId, "cover");
        await selectModel(ctx, spec);
        if (params.instrumental === true) {
          await clearCreateForm(ctx);
        }
        await fillCustomForm(ctx, {
          model: spec,
          mode: "custom",
          prompt: stylePrompt,
          lyrics,
          negativeTags:
            typeof opts.negativeTags === "string" ? opts.negativeTags.trim() : undefined,
          title: typeof opts.title === "string" ? opts.title.trim().slice(0, MAX_TITLE_LENGTH) : undefined,
          audioInfluence
        });
        return submitAndCaptureClips(ctx);
      },
      waitAndDownload: async (slot, clipIds) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const clip = await awaitCompletedClip(ctx, clipIds, clipIndex, timeoutMs);
        return authorizeAndDownloadClip(ctx, clip, requestedFormat);
      }
    });
  }

  /** Continue a source song forward via Suno Extend (`music_extend`). */
  override async musicExtend(
    source: Uint8Array,
    params: MusicExtendParams
  ): Promise<EncodedAudioResult> {
    if (params.extendBeforeSeconds && params.extendBeforeSeconds > 0) {
      throw new Error(
        "Suno extends forward only; extendBeforeSeconds is not supported"
      );
    }
    const opts = params.providerOptions ?? {};
    const existingClipId =
      typeof opts.clipId === "string" && opts.clipId.trim() ? opts.clipId.trim() : null;
    if (!existingClipId && (!source || source.byteLength === 0)) {
      throw new Error("Suno musicExtend requires non-empty source audio bytes");
    }
    const stylePrompt = buildStylePrompt(params.prompt?.trim() ?? "", params);
    const lyrics = params.lyrics?.trim() ?? "";
    const initialSpec = resolveSunoModelSpec(
      params.model?.id,
      liveBilling?.snapshot.models
    );
    const clipIndex = opts.clipIndex === 1 ? 1 : 0;
    const requestedFormat = params.audioFormat?.trim().toLowerCase() ?? "";
    const timeoutMs =
      params.timeoutSeconds != null && params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : DEFAULT_MUSIC_TIMEOUT_MS;

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const billing = await ensureCreatePageReady(ctx);
        const spec = resolveSunoModelSpec(
          params.model?.id ?? initialSpec.id,
          billing.models
        );
        assertAccountCanGenerateAndDownload(billing, true);

        let sourceClipId: string;
        let durationSeconds: number | null;
        if (existingClipId) {
          sourceClipId = existingClipId;
          const existing = await readClipsByIds(ctx, [existingClipId]).catch(() => []);
          durationSeconds = existing[0]?.metadata?.duration ?? null;
        } else {
          const uploaded = await uploadAudioAndInitClip(
            ctx,
            source,
            params.sourceMimeType
          );
          sourceClipId = uploaded.clipId;
          durationSeconds = uploaded.durationSeconds;
        }

        const range =
          params.continueAtSeconds != null && Number.isFinite(params.continueAtSeconds)
            ? {
                start: Math.max(0, params.continueAtSeconds),
                end: Math.max(
                  params.continueAtSeconds + 1,
                  durationSeconds ?? params.continueAtSeconds + 10
                )
              }
            : durationSeconds != null && durationSeconds > 2
              ? {
                  start: Math.floor(durationSeconds - 1),
                  end: durationSeconds
                }
              : undefined;

        await openRemixInCreate(ctx, sourceClipId, "extend", range);
        await selectModel(ctx, spec);
        await fillCustomForm(ctx, {
          model: spec,
          mode: "custom",
          prompt: stylePrompt,
          lyrics,
          durationSeconds:
            params.extendAfterSeconds != null && params.extendAfterSeconds > 0
              ? params.extendAfterSeconds
              : undefined
        });
        return submitAndCaptureClips(ctx, 'button[aria-label="Extend"]');
      },
      waitAndDownload: async (slot, clipIds) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const clip = await awaitCompletedClip(ctx, clipIds, clipIndex, timeoutMs);
        const finalClip = await concatClipIfNeeded(ctx, clip, false, timeoutMs);
        return authorizeAndDownloadClip(ctx, finalClip, requestedFormat);
      }
    });
  }

  /**
   * Regenerate a section (`mode: "replace"`) or layer vocals/instruments
   * (`mode: "layer"`, `track: "vocals" | "instrumental"`) over a song
   * (`music_inpaint`).
   */
  override async musicInpaint(
    source: Uint8Array,
    params: MusicInpaintParams
  ): Promise<EncodedAudioResult> {
    const mode = params.mode ?? "replace";
    if (mode === "extract") {
      throw new Error(
        'Suno extracts stems via separateStems; musicInpaint supports mode "replace" and "layer" only'
      );
    }
    const opts = params.providerOptions ?? {};
    const existingClipId =
      typeof opts.clipId === "string" && opts.clipId.trim() ? opts.clipId.trim() : null;
    if (!existingClipId && (!source || source.byteLength === 0)) {
      throw new Error("Suno musicInpaint requires non-empty source audio bytes");
    }

    let layerRemixType: "add_vocal" | "add_instrumental" | null = null;
    if (mode === "layer") {
      const track = (
        params.track ?? (params.lyrics?.trim() ? "vocals" : "instrumental")
      )
        .trim()
        .toLowerCase();
      if (track === "vocals" || track === "vocal") {
        layerRemixType = "add_vocal";
      } else if (track === "instrumental" || track === "instruments") {
        layerRemixType = "add_instrumental";
      } else {
        throw new Error(
          `Suno musicInpaint layer mode supports track "vocals" or "instrumental", got ${JSON.stringify(params.track)}`
        );
      }
    }

    const stylePrompt = buildStylePrompt(params.prompt?.trim() ?? "", params);
    const lyrics = params.lyrics?.trim() ?? "";
    const initialSpec = resolveSunoModelSpec(
      params.model?.id,
      liveBilling?.snapshot.models
    );
    const clipIndex = opts.clipIndex === 1 ? 1 : 0;
    const requestedFormat = params.audioFormat?.trim().toLowerCase() ?? "";
    const timeoutMs =
      params.timeoutSeconds != null && params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : DEFAULT_MUSIC_TIMEOUT_MS;

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const billing = await ensureCreatePageReady(ctx);
        const spec = resolveSunoModelSpec(
          params.model?.id ?? initialSpec.id,
          billing.models
        );
        assertAccountCanGenerateAndDownload(billing, true);

        let sourceClipId: string;
        let durationSeconds: number | null;
        if (existingClipId) {
          sourceClipId = existingClipId;
          const existing = await readClipsByIds(ctx, [existingClipId]).catch(() => []);
          durationSeconds = existing[0]?.metadata?.duration ?? null;
        } else {
          const uploaded = await uploadAudioAndInitClip(
            ctx,
            source,
            params.sourceMimeType
          );
          sourceClipId = uploaded.clipId;
          durationSeconds = uploaded.durationSeconds;
        }

        if (mode === "layer" && layerRemixType) {
          await openRemixInCreate(ctx, sourceClipId, layerRemixType);
          await selectModel(ctx, spec);
          await fillCustomForm(ctx, {
            model: spec,
            mode: "custom",
            prompt: stylePrompt,
            lyrics
          });
          return { clipIds: await submitAndCaptureClips(ctx), isReplace: false };
        }

        const start = Math.max(0, params.startSeconds ?? 0);
        const end =
          params.endSeconds ??
          (durationSeconds != null ? Math.min(durationSeconds, start + 10) : start + 10);
        if (end <= start) {
          throw new Error(
            `Suno musicInpaint requires endSeconds > startSeconds (got ${start}..${end})`
          );
        }

        await openRemixInCreate(ctx, sourceClipId, "replace_section", { start, end });
        await selectModel(ctx, spec);
        await fillCustomForm(ctx, {
          model: spec,
          mode: "custom",
          prompt: stylePrompt,
          lyrics
        });
        return {
          clipIds: await submitAndCaptureClips(ctx, 'button[aria-label="Replace section"]'),
          isReplace: true
        };
      },
      waitAndDownload: async (slot, { clipIds, isReplace }) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const clip = await awaitCompletedClip(ctx, clipIds, clipIndex, timeoutMs);
        const finalClip = isReplace
          ? await concatClipIfNeeded(ctx, clip, true, timeoutMs)
          : clip;
        return authorizeAndDownloadClip(ctx, finalClip, requestedFormat);
      }
    });
  }

  /**
   * Separate a mix into stems via Suno's Extract Stems dialog (`stem_separation`).
   * Use `suno-stems-vocals` for 2-stem Vocals + Instrumental or `suno-stems-all`
   * (default) for 12-instrument Auto split.
   */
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
    const wantVocalsSplit = modelId === SUNO_STEMS_VOCALS_MODEL;
    const providerOpts = (params as { providerOptions?: Record<string, unknown> })
      .providerOptions;
    const existingClipId =
      typeof providerOpts?.clipId === "string" && providerOpts.clipId.trim()
        ? providerOpts.clipId.trim()
        : null;
    if (!existingClipId && (!source || source.byteLength === 0)) {
      throw new Error("Suno separateStems requires non-empty source audio bytes");
    }
    const requestedFormat = params.audioFormat?.trim().toLowerCase() ?? "";
    const timeoutMs =
      params.timeoutSeconds != null && params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : DEFAULT_STEMS_TIMEOUT_MS;

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const billing = await ensureCreatePageReady(ctx);
        assertAccountCanGenerateAndDownload(billing, true);

        const sourceClipId =
          existingClipId ??
          (await uploadAudioAndInitClip(ctx, source, params.sourceMimeType)).clipId;
        const priorStems = await readClipStems(ctx, sourceClipId);
        const baselineStemIds = new Set(priorStems.map((c) => c.id));

        const songUrl = `${BASE_URL}/song/${encodeURIComponent(sourceClipId)}`;
        await evaluate(ctx, `/*nt:suno-song-nav*/ location.assign(${JSON.stringify(songUrl)})`);
        await sleep(600, ctx.signal);

        const morePoint = await poll<ClickPoint>(
          ctx,
          `/*nt:suno-song-more*/ (() => {
            const btn = [...document.querySelectorAll("button")].find((b) =>
              /more options for/i.test(b.getAttribute("aria-label") || "") &&
              b.getBoundingClientRect().width > 0
            );
            if (!btn) return null;
            btn.scrollIntoView({ block: "center", inline: "center" });
            const r = btn.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return null;
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          })()`,
          REMIX_LOAD_TIMEOUT_MS
        );
        if (!morePoint) {
          throw new Error(`Could not open song options menu for clip ${sourceClipId}`);
        }
        await trustedClick(ctx, morePoint.x, morePoint.y);

        const editPoint = await poll<ClickPoint>(
          ctx,
          `/*nt:suno-song-edit*/ (() => {
            const edit = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
              /^edit$/i.test((el.innerText || "").trim()) && el.getBoundingClientRect().width > 0
            );
            if (!edit) return null;
            const r = edit.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return null;
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          })()`,
          DIALOG_TIMEOUT_MS
        );
        if (!editPoint) {
          throw new Error(`Could not open Edit submenu for clip ${sourceClipId}`);
        }
        await trustedClick(ctx, editPoint.x, editPoint.y);

        const getStemsPoint = await poll<ClickPoint>(
          ctx,
          `/*nt:suno-song-get-stems*/ (() => {
            const item = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
              /get stems/i.test(el.getAttribute("aria-label") || el.innerText || "") &&
              el.getBoundingClientRect().width > 0
            );
            if (!item) return null;
            const r = item.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return null;
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          })()`,
          DIALOG_TIMEOUT_MS
        );
        if (!getStemsPoint) {
          throw new Error(`Could not open Get stems dialog for clip ${sourceClipId}`);
        }
        await trustedClick(ctx, getStemsPoint.x, getStemsPoint.y);

        const modeLabel = wantVocalsSplit ? "Split from mix" : "Auto split";
        const modePoint = await poll<ClickPoint>(
          ctx,
          `/*nt:suno-stems-mode-btn*/ (() => {
            const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter((d) =>
              /extract/i.test(d.innerText || "") && d.getBoundingClientRect().width > 50
            );
            if (dialogs.length === 0) return null;
            const d = dialogs[0];
            const candidates = [...d.querySelectorAll('button, [role="radio"], [role="option"]')];
            const modeBtn = candidates.find((b) =>
              (b.innerText || "").trim().toLowerCase().includes(${JSON.stringify(modeLabel.toLowerCase())}) &&
              b.getBoundingClientRect().width > 0
            );
            if (!modeBtn) return null;
            const r = modeBtn.getBoundingClientRect();
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          })()`,
          DIALOG_TIMEOUT_MS
        );
        if (modePoint) {
          await trustedClick(ctx, modePoint.x, modePoint.y);
          await sleep(250, ctx.signal);
        }

        const extractPoint = await poll<ClickPoint>(
          ctx,
          `/*nt:suno-stems-extract-btn*/ (() => {
            const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter((d) =>
              /extract/i.test(d.innerText || "") && d.getBoundingClientRect().width > 50
            );
            if (dialogs.length === 0) return null;
            const d = dialogs[0];
            const buttons = [...d.querySelectorAll("button")].filter((b) => !b.disabled && b.getBoundingClientRect().width > 0);
            const extractBtn =
              buttons.find((b) => /^extract(?:\\s|$|\\()/i.test((b.innerText || "").trim())) ||
              buttons.find((b) => /^extract/i.test((b.innerText || "").replace(/\\s+/g, " ").trim()));
            if (!extractBtn) return null;
            extractBtn.scrollIntoView({ block: "center", inline: "center" });
            const r = extractBtn.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return null;
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          })()`,
          DIALOG_TIMEOUT_MS
        );
        if (!extractPoint) {
          await assertNoBlockingChallenge(ctx, { checkErrorToast: true });
          throw new Error(`Could not find Extract button in Suno Stems dialog for ${sourceClipId}`);
        }

        await trustedClick(ctx, extractPoint.x, extractPoint.y);

        const deadline = Date.now() + SUBMIT_START_TIMEOUT_MS;
        while (Date.now() < deadline) {
          await sleep(SUBMIT_POLL_INTERVAL_MS, ctx.signal);
          await assertNoBlockingChallenge(ctx, { checkErrorToast: true });
          const stems = await readClipStems(ctx, sourceClipId);
          const fresh = stems.filter((c) => !baselineStemIds.has(c.id));
          if (fresh.length > 0) {
            const ids = fresh.map((c) => c.id);
            recordClaimedClipIds(ids);
            log.info("Suno stem separation submitted", { sourceClipId, stemClipIds: ids });
            return { sourceClipId, stemIds: ids };
          }
        }
        throw new Error(
          `Suno did not start stem extraction for clip ${sourceClipId}. Open https://suno.com/song/${sourceClipId} to verify.`
        );
      },
      waitAndDownload: async (slot, { sourceClipId, stemIds }) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const started = Date.now();
        let completedStems: SunoClip[] = [];

        for (;;) {
          const listed = await readClipStems(ctx, sourceClipId);
          const trackedIds = [
            ...new Set([...stemIds, ...listed.map((c) => c.id)])
          ];
          const fetched = await readClipsByIds(ctx, trackedIds);
          const active = fetched.filter(
            (c) => c.metadata?.is_loudness_under_threshold !== true
          );
          const allTerminal =
            active.length > 0 &&
            active.every((c) => c.status === "complete" || c.status === "error");
          if (allTerminal) {
            completedStems = active.filter((c) => c.status === "complete");
            break;
          }
          if (Date.now() - started > timeoutMs) {
            ctx.slot.invalidate();
            throw new Error(
              `Suno stem separation did not finish within ${Math.round(timeoutMs / 1000)}s`
            );
          }
          await sleep(CLIP_POLL_INTERVAL_MS, ctx.signal);
        }

        if (completedStems.length === 0) {
          throw new Error(`Suno stem separation produced no completed stems for ${sourceClipId}`);
        }

        const stems: AudioStem[] = [];
        const seenNames = new Map<string, number>();
        for (let i = 0; i < completedStems.length; i += 1) {
          const clip = completedStems[i];
          const encoded = await authorizeAndDownloadClip(ctx, clip, requestedFormat);
          const baseName = normalizeStemName(clip, i);
          const count = seenNames.get(baseName) ?? 0;
          seenNames.set(baseName, count + 1);
          const name = count === 0 ? baseName : `${baseName}_${count + 1}`;
          stems.push({ name, data: encoded.data, mimeType: encoded.mimeType });
        }
        return { stems };
      }
    });
  }

  /** Generate an image via Suno Visuals REST API (`/a/api/visual/generations`). */
  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    const initialSpec = resolveSunoImageSpec(
      params.model?.id,
      liveVisualCatalog?.catalog.imageSpecs
    );
    buildTextToImageBody(params, initialSpec);
    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const catalog = await ensureSunoOriginReady(ctx);
        const spec = resolveSunoImageSpec(params.model?.id, catalog?.imageSpecs);
        const resolvedBody = buildTextToImageBody(params, spec);
        return submitSunoVisualGeneration(ctx, visualTabOps, resolvedBody);
      },
      waitAndDownload: async (slot, generationId) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        return awaitAndDownloadSunoVisual(
          ctx,
          visualTabOps,
          generationId,
          SUNO_VISUAL_TIMEOUTS.image
        );
      }
    });
  }

  /** Edit or restyle images via Suno Visuals REST API (`image_edit`). */
  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    if (!Array.isArray(images) || images.every((b) => !b || b.byteLength === 0)) {
      throw new Error("Suno imageToImage requires at least one non-empty image");
    }
    const prompt = params.prompt?.trim() ?? "";
    if (!prompt) {
      throw new Error("Suno imageToImage requires a non-empty prompt");
    }
    resolveSunoImageSpec(params.model?.id, liveVisualCatalog?.catalog.imageSpecs);

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const catalog = await ensureSunoOriginReady(ctx);
        const spec = resolveSunoImageSpec(params.model?.id, catalog?.imageSpecs);
        const body = await buildImageToImageBody(
          ctx,
          visualTabOps,
          images,
          params,
          spec
        );
        return submitSunoVisualGeneration(ctx, visualTabOps, body);
      },
      waitAndDownload: async (slot, generationId) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        return awaitAndDownloadSunoVisual(
          ctx,
          visualTabOps,
          generationId,
          SUNO_VISUAL_TIMEOUTS.image
        );
      }
    });
  }

  /** Generate video from text via Suno Visuals REST API (`text_to_video`). */
  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    if (!params.prompt?.trim()) {
      throw new Error("Suno textToVideo requires a non-empty prompt");
    }
    resolveSunoVideoSpec(params.model?.id, liveVisualCatalog?.catalog.videoSpecs);
    const timeoutMs =
      params.timeoutSeconds != null && params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : SUNO_VISUAL_TIMEOUTS.video;

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const catalog = await ensureSunoOriginReady(ctx);
        const spec = resolveSunoVideoSpec(params.model?.id, catalog?.videoSpecs);
        const body = await buildTextToVideoBody(ctx, visualTabOps, params, spec);
        return submitSunoVisualGeneration(ctx, visualTabOps, body);
      },
      waitAndDownload: async (slot, generationId) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        return awaitAndDownloadSunoVisual(ctx, visualTabOps, generationId, timeoutMs);
      }
    });
  }

  /** Animate a start frame (and optional end frame / references) via Suno Visuals (`image_to_video`). */
  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    if (!image || image.byteLength === 0) {
      throw new Error("Suno imageToVideo requires a non-empty start image");
    }
    resolveSunoVideoSpec(params.model?.id, liveVisualCatalog?.catalog.videoSpecs);
    const timeoutMs =
      params.timeoutSeconds != null && params.timeoutSeconds > 0
        ? params.timeoutSeconds * 1000
        : SUNO_VISUAL_TIMEOUTS.video;

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const catalog = await ensureSunoOriginReady(ctx);
        const spec = resolveSunoVideoSpec(params.model?.id, catalog?.videoSpecs);
        const body = await buildImageToVideoBody(
          ctx,
          visualTabOps,
          image,
          params,
          spec
        );
        return submitSunoVisualGeneration(ctx, visualTabOps, body);
      },
      waitAndDownload: async (slot, generationId) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        return awaitAndDownloadSunoVisual(ctx, visualTabOps, generationId, timeoutMs);
      }
    });
  }

  /** Extend a video clip forward via Suno Visuals (`extend_video`). */
  override async extendVideo(
    video: Uint8Array,
    params: ExtendVideoParams
  ): Promise<Uint8Array> {
    if (!video || video.byteLength === 0) {
      throw new Error("Suno extendVideo requires non-empty source video bytes");
    }
    if (params.mode === "start") {
      throw new Error("Suno extends videos forward only; mode 'start' is not supported");
    }
    resolveSunoVideoSpec(params.model?.id, liveVisualCatalog?.catalog.videoSpecs);

    return sunoPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        const catalog = await ensureSunoOriginReady(ctx);
        const spec = resolveSunoVideoSpec(params.model?.id, catalog?.videoSpecs);
        const body = await buildExtendVideoBody(
          ctx,
          visualTabOps,
          video,
          params,
          spec
        );
        return submitSunoVisualGeneration(ctx, visualTabOps, body);
      },
      waitAndDownload: async (slot, generationId) => {
        const ctx: SunoTabContext = { slot, signal: params.signal };
        return awaitAndDownloadSunoVisual(
          ctx,
          visualTabOps,
          generationId,
          SUNO_VISUAL_TIMEOUTS.video
        );
      }
    });
  }
}
