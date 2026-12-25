/**
 * Google Flow (`flow.google.com`) image and video generation through the user's
 * own logged-in Chrome tab, driven by the NodeTool Chrome extension. No API
 * key: requests run on the user's signed-in Google account and Flow AI credits.
 *
 * Generations are submitted through Flow's own Angular Material composer with a
 * trusted CDP mouse click (`ExtensionTab.clickAt`). The provider never invokes
 * `grecaptcha` or attempts to solve or bypass any verification challenge: if
 * Flow shows a CAPTCHA or a confirmation dialog (such as the one-time upload
 * rights notice), the provider stops and reports it so the user can complete it
 * directly in Chrome.
 *
 * Outputs always request `x1` so a single workflow run does not burn 2x–4x
 * credits. Generated images download via their FIFE `=s0` full-resolution URL
 * and videos download via Flow's `=mm,22,15` MP4 URL using the browser's cookies.
 *
 * Generations run across a pool of isolated Flow tabs (up to 4 by default),
 * each pinned to its own Flow project URL so concurrent grids never collide.
 * Only the short interactive composer phase is serialized; generation polling
 * and downloads run in parallel across tabs. Local installs only.
 */
import { createHash, randomUUID } from "node:crypto";
import { createLogger } from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import {
  createExtensionTabPool,
  DEFAULT_MAX_CONCURRENT_TABS,
  isFatalTabError,
  pollTab,
  sleepWithSignal,
  stageBytesInTab,
  type ExtensionTab,
  type ExtensionTabFactory,
  type ExtensionTabSlot
} from "./extension-tab.js";
import {
  FLOW_AGENT_CONTRACT,
  FLOW_AGENT_MAX_BATCH_SIZE,
  FLOW_AGENT_MAX_REFERENCES,
  FlowAgentClient,
  FlowAgentError,
  type FlowBatchItemRequest,
  type FlowConfirmPolicy,
  type FlowReferenceInput
} from "./google-flow-agent-client.js";
import {
  validateWebMediaBytes,
  WebProviderContractError
} from "./web-provider-contract.js";
import {
  FLOW_IMAGE_SPECS,
  FLOW_VIDEO_SPECS,
  GOOGLE_FLOW_IMAGE_MODELS,
  GOOGLE_FLOW_VIDEO_MODELS,
  type FlowImageModelSpec,
  type FlowVideoModelSpec
} from "./google-flow-models.js";
import { detectImageMime, extForImageMime } from "./image-mime.js";
import type {
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  Message,
  ProviderStreamItem,
  ReferenceToVideoInputs,
  ReferenceToVideoParams,
  TextToImageParams,
  TextToVideoParams,
  VideoModel
} from "./types.js";

const log = createLogger("nodetool.runtime.providers.google-flow");

const HOST = "flow.google.com";
const BASE_URL = `https://${HOST}`;
const PROMPT_BOX = "flow-prompt-box";
const COMPOSER = `${PROMPT_BOX} .ProseMirror[role="textbox"]`;
const SETTINGS_TRIGGER = `${PROMPT_BOX} .settings-trigger-button`;
const GENERATE_BUTTON = `${PROMPT_BOX} button.generate-icon-button`;
const ADD_INGREDIENTS_BUTTON = `${PROMPT_BOX} button[aria-label="Add ingredients to the prompt box"]`;
const AGENT_SWITCH = 'button[aria-label="Flow Agent"]';
const AGENT_PANEL_CLOSE = 'flow-agent-panel button[aria-label="Close"]';
const MODEL_DROPDOWN = '.cdk-overlay-container button[aria-label="Select model family"]';
const ASPECT_DROPDOWN = '.cdk-overlay-container button[aria-label^="Aspect ratio"]';
const OVERLAY = ".cdk-overlay-container";
const IMAGE_FULL_SIZE_SUFFIX = "=s0";
const VIDEO_MP4_SUFFIX = "=mm,22,15";

const ASPECT_ICONS: Readonly<Record<string, string>> = {
  "16:9": "crop_16_9",
  "4:3": "crop_landscape",
  "1:1": "crop_square",
  "3:4": "crop_portrait",
  "9:16": "crop_9_16"
};

const READY_TIMEOUT_MS = 25_000;
const OVERLAY_TIMEOUT_MS = 8_000;
const UPLOAD_TIMEOUT_MS = 45_000;
const SUBMIT_READY_TIMEOUT_MS = 30_000;
const SUBMIT_START_TIMEOUT_MS = 15_000;
const IMAGE_POLL_INTERVAL_MS = 2_000;
const VIDEO_POLL_INTERVAL_MS = 3_000;
const IMAGE_TIMEOUT_MS = 5 * 60_000;
const VIDEO_TIMEOUT_MS = 15 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const MISSING_TILE_GRACE_MS = 15_000;
const MAX_POLL_FAILURES = 5;
const PICKER_SETTLE_INTERVAL_MS = 150;
const PICKER_SETTLE_MAX_READS = 3;
const PICKER_RETRY_SELECTION_MS = 2_000;
const UPLOAD_INPUT_WAIT_MS = 200;
const BOX_IMAGES_SELECTOR = `${PROMPT_BOX} img, flow-ingredient-bar img`;
const REFERENCE_CHIP_SELECTOR = "flow-ingredient-bar flow-ingredient-chip.reference-ingredient-chip";
const INLINE_CHIP_SELECTOR =
  'img, [contenteditable="false"], [data-media-id], [data-testid*="ingredient"], flow-ingredient-chip, mat-chip';
const BLOCKING_DIALOG_KEYWORDS =
  "rights to use|terms of service|privacy|verify you|captcha|sign in|log in|agree and continue|consent|policy violation|not available|upgrade";
const MAX_REFERENCE_IMAGES = 10;
const DEFAULT_BATCH_COALESCE_MS = 150;
/** Default maximum concurrent Flow tabs (matches Storyboard batch concurrency). */
export const MAX_CONCURRENT_IMAGE_TABS = DEFAULT_MAX_CONCURRENT_TABS;

/** Project pathname (`/project/<id>`) currently owned by each active pool slot. */
const slotProjects = new Map<number, string>();

/**
 * Projects that this process created with Flow's "New project" button. Flow keeps
 * `Confirm before generating` for each project, and no user chose the value in
 * these, so NodeTool sets `Never` here. A project of the user is never in this set.
 */
const createdProjects = new Set<string>();

/**
 * Projects whose confirmation preference an opted-in batch changed and could not
 * verifiably restore inside the submit lock, with the value to restore. The next
 * batch in that project reconciles it under the submit lock (F18).
 */
const confirmRestoreQuarantine = new Map<string, FlowConfirmPolicy>();

let injectedTabOverride = false;
let batchCoalesceMsOverride: number | null = null;

function effectiveBatchCoalesceMs(): number {
  if (batchCoalesceMsOverride !== null) {
    return batchCoalesceMsOverride;
  }
  if (injectedTabOverride) {
    return 0;
  }
  if (process.env.NODETOOL_GOOGLE_FLOW_AGENT_BATCH === "0") {
    return 0;
  }
  const envMs = process.env.NODETOOL_GOOGLE_FLOW_BATCH_COALESCE_MS;
  if (envMs !== undefined && envMs !== "") {
    const parsed = Number(envMs);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed);
    }
  }
  return DEFAULT_BATCH_COALESCE_MS;
}

/**
 * Override the Flow Agent batch coalescing window in milliseconds.
 * Pass `0` to disable automatic coalescing (direct single-shot mode), or `null`
 * to restore the default (`150ms` in production, `0ms` under injected test tabs).
 */
export function setGoogleFlowBatchCoalesceMs(ms: number | null): void {
  batchCoalesceMsOverride = ms === null ? null : Math.max(0, Math.floor(ms));
}

const flowPool = createExtensionTabPool({
  host: HOST,
  createUrl: `${BASE_URL}/`,
  maxConcurrency: MAX_CONCURRENT_IMAGE_TABS,
  envVar: "NODETOOL_GOOGLE_FLOW_CONCURRENCY",
  onReset: () => {
    slotProjects.clear();
    createdProjects.clear();
    confirmRestoreQuarantine.clear();
  },
  onSlotDrop: (slotId) => slotProjects.delete(slotId)
});

/** Replace the pool with a single injected tab (concurrency = 1). Tests use this to avoid a real browser. */
export function setGoogleFlowTab(next: ExtensionTab | null): void {
  injectedTabOverride = next !== null;
  if (next === null) {
    batchCoalesceMsOverride = null;
  }
  flowPool.setSingleTab(next);
}

/** Inject a tab factory creating one isolated tab per concurrent slot. Pass `null` to restore real tabs. */
export function setGoogleFlowTabFactory(factory: ExtensionTabFactory | null): void {
  injectedTabOverride = factory !== null;
  if (factory === null) {
    batchCoalesceMsOverride = null;
  }
  flowPool.setTabFactory(factory);
}

/** Override maximum concurrent Flow tabs (clamped to >= 1). Pass `null` to restore default/env. */
export function setGoogleFlowMaxConcurrency(max: number | null): void {
  flowPool.setMaxConcurrency(max);
}

interface FlowTabContext {
  readonly slot: ExtensionTabSlot;
  readonly signal?: AbortSignal;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return sleepWithSignal(ms, signal);
}

async function evaluate<T>(ctx: FlowTabContext, expression: string, timeoutMs?: number): Promise<T> {
  ctx.signal?.throwIfAborted();
  return (await ctx.slot.tab.evaluate(expression, timeoutMs, ctx.signal)) as T;
}

function poll<T>(ctx: FlowTabContext, expression: string, timeoutMs: number): Promise<T | null> {
  return pollTab<T>(ctx.slot.tab, expression, timeoutMs, ctx.signal);
}

/** Strip Google FIFE sizing/format suffix (`=s512-rw`, `=mm,22,15`, etc.). */
export function stripFlowMediaSuffix(url: string): string {
  return url.replace(/=[^=/]+$/, "");
}

/** Full-resolution image URL for a Flow `/asb/` asset. */
export function flowImageDownloadUrl(url: string): string {
  return `${stripFlowMediaSuffix(url)}${IMAGE_FULL_SIZE_SUFFIX}`;
}

/** Full MP4 video URL for a Flow `/asb/` asset. */
export function flowVideoDownloadUrl(url: string): string {
  return `${stripFlowMediaSuffix(url)}${VIDEO_MP4_SUFFIX}`;
}

/** Normalize an aspect ratio string (`"16 / 9"` -> `"16:9"`); `"auto"` or blank returns null. */
function normalizeAspectRatio(aspectRatio?: string | null): string | null {
  if (!aspectRatio) return null;
  const trimmed = aspectRatio.trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") return null;
  const spaced = /^(\d+)\s*[:/]\s*(\d+)$/.exec(trimmed);
  return spaced ? `${spaced[1]}:${spaced[2]}` : trimmed;
}

/** Resolve an image aspect ratio from explicit ratio or pixel dimensions. */
export function resolveAspectRatio(
  allowed: readonly string[],
  aspectRatio?: string | null,
  width?: number | null,
  height?: number | null,
  fallback = "16:9"
): string {
  const normalized = normalizeAspectRatio(aspectRatio);
  if (normalized) {
    if (allowed.includes(normalized)) return normalized;
    throw new Error(
      `Google Flow does not support aspect ratio ${normalized}. Use one of ${allowed.join(", ")}`
    );
  }
  if (width && height && width > 0 && height > 0) {
    const target = width / height;
    let best = allowed[0] ?? fallback;
    let bestDiff = Infinity;
    for (const candidate of allowed) {
      const [w, h] = candidate.split(":").map(Number);
      if (!w || !h) continue;
      const diff = Math.abs(w / h - target);
      if (diff < bestDiff) {
        best = candidate;
        bestDiff = diff;
      }
    }
    return best;
  }
  return allowed.includes(fallback) ? fallback : (allowed[0] ?? fallback);
}

function imageSpecFor(modelId: string): FlowImageModelSpec {
  const spec = FLOW_IMAGE_SPECS.find((m) => m.id === modelId);
  if (!spec) {
    throw new Error(
      `Unknown Google Flow image model: ${modelId}. Available: ${FLOW_IMAGE_SPECS.map((m) => m.id).join(", ")}`
    );
  }
  return spec;
}

function videoSpecFor(modelId: string): FlowVideoModelSpec {
  const spec = FLOW_VIDEO_SPECS.find((m) => m.id === modelId);
  if (!spec) {
    throw new Error(
      `Unknown Google Flow video model: ${modelId}. Available: ${FLOW_VIDEO_SPECS.map((m) => m.id).join(", ")}`
    );
  }
  return spec;
}

interface BlockingState {
  captcha: boolean;
  dialog: string | null;
  snackbar: string | null;
}

/**
 * Inspect the page for a visible reCAPTCHA challenge or blocking modal dialog.
 * Never interacts with or attempts to solve a challenge: throws immediately so
 * the user can complete it directly in Chrome.
 *
 * When `allowMediaPicker` is true (while Flow's own ingredient/frame picker is
 * intentionally open), ignores Flow's own media picker overlay even if Angular
 * renders it with `role="dialog"` or inside `mat-dialog-container`, while still
 * aborting on any confirmation, rights, consent, sign-in, or CAPTCHA modal.
 */
async function assertNoBlockingChallenge(
  ctx: FlowTabContext,
  options?: { allowMediaPicker?: boolean }
): Promise<void> {
  const allowMediaPicker = Boolean(options?.allowMediaPicker);
  const state = await evaluate<BlockingState>(ctx, `/*nt:flow:check-block*/ (() => {
    const blockingRe = new RegExp(${JSON.stringify(BLOCKING_DIALOG_KEYWORDS)}, "i");
    const captchaFrame = [...document.querySelectorAll('iframe[src*="recaptcha"]')].find((f) => {
      const src = f.getAttribute("src") || "";
      if (!src.includes("bframe")) return false;
      const rect = f.getBoundingClientRect();
      const style = window.getComputedStyle(f);
      return rect.width > 20 && rect.height > 20 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || "1") > 0;
    });
    const dialog = [...document.querySelectorAll('[role="dialog"], mat-dialog-container')].find((el) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (!(rect.width > 20 && rect.height > 20 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || "1") > 0.2)) {
        return false;
      }
      if (${JSON.stringify(allowMediaPicker)}) {
        const text = (el.innerText || el.textContent || "").trim();
        const isPickerOverlay =
          [...el.querySelectorAll("button")].some((b) => /upload media|add to prompt/i.test(b.innerText || b.textContent || "")) ||
          Boolean(el.querySelector('input[type="file"]'));
        if (isPickerOverlay && !blockingRe.test(text)) {
          return false;
        }
      }
      return true;
    });
    const snackbar = document.querySelector(".mat-mdc-snack-bar-container, [role=alert]");
    const snackText = snackbar ? (snackbar.innerText || snackbar.textContent || "").trim() : "";
    return {
      captcha: Boolean(captchaFrame),
      dialog: dialog ? (dialog.innerText || dialog.textContent || "").trim().slice(0, 300) : null,
      snackbar: snackText ? snackText.slice(0, 300) : null
    };
  })()`);
  if (state.captcha) {
    throw new WebProviderContractError(
      "google-flow",
      "CHALLENGE_DETECTED",
      "challenge",
      "Google Flow requested a CAPTCHA verification. Complete it in your flow.google.com Chrome tab and try again",
      { unexpectedSignals: ["recaptcha_bframe"] }
    );
  }
  if (state.dialog) {
    throw new WebProviderContractError(
      "google-flow",
      "CHALLENGE_DETECTED",
      "challenge",
      `Google Flow is showing a confirmation dialog in Chrome ("${state.dialog.split("\n")[0]}"). Complete it in your flow.google.com tab and try again`,
      { unexpectedSignals: [state.dialog] }
    );
  }
}

let submitFocusTail: Promise<void> = Promise.resolve();

/**
 * Serialize only the brief foreground-focus + trusted submit click section across
 * concurrent Flow tabs so Tab B never steals focus during Tab A's settle window.
 */
async function withSubmitFocusLock<T>(
  signal: AbortSignal | undefined,
  fn: () => Promise<T>
): Promise<T> {
  signal?.throwIfAborted();
  const prev = submitFocusTail;
  let release!: () => void;
  submitFocusTail = new Promise<void>((resolve) => {
    release = resolve;
  });

  let acquired = false;
  try {
    if (signal) {
      let onAbort: (() => void) | undefined;
      try {
        await Promise.race([
          prev,
          new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason ?? new Error("Aborted"));
            signal.addEventListener("abort", onAbort, { once: true });
          })
        ]);
      } finally {
        if (onAbort) signal.removeEventListener("abort", onAbort);
      }
      signal.throwIfAborted();
    } else {
      await prev;
    }
    acquired = true;
    return await fn();
  } finally {
    if (acquired) {
      release();
    } else {
      void prev.finally(release);
    }
  }
}

/**
 * Issue a trusted CDP click on the center of `selector`.
 *
 * Tries `clickAt` directly first with zero focus/tab-switch (active tabs in
 * unfocused/occluded Chrome windows still accept trusted CDP input). Only if
 * Chrome dropped the event (inactive background tab) does it activate the tab
 * via `bringToFront` and retry `clickAt`, falling back to `el.click()` only if
 * the second attempt still did not deliver a click.
 */
export async function trustedClick(
  ctx: FlowTabContext,
  selector: string,
  label: string
): Promise<void> {
  const activeTab = ctx.slot.tab;

  const tryClickAtOnce = async (allowSyntheticFallback: boolean): Promise<boolean> => {
    const rect = await evaluate<{ x: number; y: number } | null>(ctx, `/*nt:flow:rect*/ (() => {
      for (const lp of document.querySelectorAll("flow-loading-page.loading-page-fade-out")) {
        const animationName = getComputedStyle(lp).animationName || "";
        const event =
          typeof AnimationEvent === "function"
            ? new AnimationEvent("animationend", { animationName, bubbles: true })
            : new Event("animationend", { bubbles: true });
        lp.dispatchEvent(event);
        if (lp.isConnected) {
          lp.style.pointerEvents = "none";
        }
      }
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const b = el.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) return null;
      const prev = window.__ntTrustedClick;
      if (prev && typeof prev.cleanup === "function") prev.cleanup();
      const tracker = { delivered: false, el, cleanup: () => {} };
      const onClick = () => {
        tracker.delivered = true;
      };
      el.addEventListener("click", onClick, { capture: true, once: true });
      tracker.cleanup = () => {
        el.removeEventListener("click", onClick, true);
      };
      window.__ntTrustedClick = tracker;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    })()`);
    if (!rect) {
      throw new Error(`Google Flow ${label} was not visible (${selector})`);
    }
    let cleanedUp = false;
    try {
      await activeTab.clickAt!(rect.x, rect.y, ctx.signal);
      const delivered = await evaluate<boolean>(ctx, `/*nt:flow:click-fallback*/ (() => {
        const tracker = window.__ntTrustedClick;
        delete window.__ntTrustedClick;
        if (!tracker) return false;
        if (typeof tracker.cleanup === "function") tracker.cleanup();
        if (tracker.delivered) return true;
        if (${JSON.stringify(allowSyntheticFallback)} && tracker.el && tracker.el.isConnected) {
          tracker.el.click();
          return true;
        }
        return false;
      })()`);
      cleanedUp = true;
      return delivered;
    } finally {
      if (!cleanedUp) {
        try {
          await activeTab.evaluate(`/*nt:flow:click-fallback*/ (() => {
            const tracker = window.__ntTrustedClick;
            delete window.__ntTrustedClick;
            if (tracker && typeof tracker.cleanup === "function") tracker.cleanup();
            return false;
          })()`);
        } catch {
          // Best-effort cleanup if the tab closed or detached.
        }
      }
    }
  };

  if (activeTab.clickAt) {
    await withSubmitFocusLock(ctx.signal, async () => {
      // Attempt 1: zero focus, zero tab switch.
      const delivered = await tryClickAtOnce(!activeTab.bringToFront);
      if (delivered || !activeTab.bringToFront) {
        return;
      }
      // Attempt 2: tab was inactive (tab.active === false) so Chrome dropped clickAt;
      // activate only the tab inside Chrome and retry clickAt, falling back to el.click() if still dropped.
      await activeTab.bringToFront(ctx.signal);
      await sleep(150, ctx.signal);
      await tryClickAtOnce(true);
    });
  } else {
    const rect = await evaluate<{ x: number; y: number } | null>(ctx, `/*nt:flow:rect*/ (() => {
      for (const lp of document.querySelectorAll("flow-loading-page.loading-page-fade-out")) {
        const animationName = getComputedStyle(lp).animationName || "";
        const event =
          typeof AnimationEvent === "function"
            ? new AnimationEvent("animationend", { animationName, bubbles: true })
            : new Event("animationend", { bubbles: true });
        lp.dispatchEvent(event);
        if (lp.isConnected) {
          lp.style.pointerEvents = "none";
        }
      }
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const b = el.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) return null;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    })()`);
    if (!rect) {
      throw new Error(`Google Flow ${label} was not visible (${selector})`);
    }
    await evaluate(ctx, `/*nt:flow:fallback-click*/ (() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (el) el.click();
      return true;
    })()`);
  }
}

/**
 * Close ONLY positively identified Flow-owned overlays (settings popover,
 * dropdown menu, or media picker). Never clicks generic CDK backdrops or
 * dispatches document-wide Escape, and aborts immediately if an unexpected
 * modal or CAPTCHA is visible (F6).
 */
async function closeOverlays(ctx: FlowTabContext): Promise<void> {
  const res = await evaluate<
    boolean | number | { captcha?: boolean; blockingDialog?: string | null; closed?: boolean }
  >(ctx, `/*nt:flow:close-overlays*/ (() => {
    const blockingRe = new RegExp(${JSON.stringify(BLOCKING_DIALOG_KEYWORDS)}, "i");
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = window.getComputedStyle(el);
      return r.width > 20 && r.height > 20 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity || "1") > 0.2;
    };
    const captcha = [...document.querySelectorAll('iframe[src*="recaptcha"]')].some((f) =>
      (f.getAttribute("src") || "").includes("bframe") && isVisible(f)
    );
    if (captcha) return { captcha: true, blockingDialog: null, closed: false };

    const isOwnedPicker = (el) => {
      const text = (el.innerText || el.textContent || "").trim();
      const hasPickerControls =
        [...el.querySelectorAll("button")].some((b) => /upload media|add to prompt/i.test(b.innerText || b.textContent || "")) ||
        Boolean(el.querySelector('input[type="file"]'));
      return hasPickerControls && !blockingRe.test(text);
    };
    const isOwnedSettings = (el) => {
      const text = (el.innerText || el.textContent || "").trim();
      const hasSettingsControls = Boolean(
        el.querySelector("button[aria-label='Select model family'], button[aria-label^='Aspect ratio']")
      );
      return hasSettingsControls && !blockingRe.test(text);
    };

    const unexpectedDialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], mat-dialog-container')].find((el) => {
      if (!isVisible(el)) return false;
      if (isOwnedPicker(el) || isOwnedSettings(el)) return false;
      return true;
    });
    if (unexpectedDialog) {
      return {
        captcha: false,
        blockingDialog: (unexpectedDialog.innerText || unexpectedDialog.textContent || "").trim().slice(0, 300) || "Unexpected dialog",
        closed: false
      };
    }

    const ov = document.querySelector(${JSON.stringify(OVERLAY)});
    if (!ov) return { captcha: false, blockingDialog: null, closed: false };

    let closed = false;
    if (ov.querySelector("button[aria-label='Select model family'], button[aria-label^='Aspect ratio'], [role='menu'], [role='menuitemradio'], [role='listbox']")) {
      const settingsBtn = document.querySelector(${JSON.stringify(SETTINGS_TRIGGER)});
      if (settingsBtn) {
        settingsBtn.click();
        closed = true;
      }
    } else if (
      [...ov.querySelectorAll("button")].some((b) => /upload media|add to prompt/i.test(b.innerText || b.textContent || "")) ||
      ov.querySelector('input[type="file"]')
    ) {
      const closeBtn = ov.querySelector('button[aria-label="Close"], button[aria-label*="Close"]');
      const addBtn = document.querySelector(${JSON.stringify(ADD_INGREDIENTS_BUTTON)});
      if (closeBtn) {
        closeBtn.click();
        closed = true;
      } else if (addBtn && addBtn.getAttribute("aria-expanded") === "true") {
        addBtn.click();
        closed = true;
      }
    }
    return { captcha: false, blockingDialog: null, closed };
  })()`);

  if (res && typeof res === "object") {
    if (res.captcha) {
      throw new WebProviderContractError(
        "google-flow",
        "CHALLENGE_DETECTED",
        "challenge",
        "Google Flow requested a CAPTCHA verification. Complete it in your flow.google.com Chrome tab and try again",
        { unexpectedSignals: ["recaptcha_bframe"] }
      );
    }
    if (res.blockingDialog) {
      throw new WebProviderContractError(
        "google-flow",
        "CHALLENGE_DETECTED",
        "challenge",
        `Google Flow is showing a confirmation dialog in Chrome ("${res.blockingDialog.split("\n")[0]}"). Complete it in your flow.google.com tab and try again`,
        { unexpectedSignals: [res.blockingDialog] }
      );
    }
  }
  await sleep(250, ctx.signal);
}

interface FlowPageStatus {
  href: string;
  pathname: string;
  signedIn: boolean;
  firstProjectHref: string | null;
  projectHrefs?: string[];
  hasNewProjectButton: boolean;
  hasProjectsTab?: boolean;
}

const PROJECT_PATH_RE = /^\/project\/([^/?#]+)/;
const PROJECT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJECT_CREATE_BODY_SETTLE_MS = 1_500;
const PROJECT_CREATE_BODY_POLL_MS = 50;

/**
 * Known non-create Google Flow `batchexecute` RPC IDs that must never be
 * treated as project-creation acknowledgements.
 */
const FLOW_NON_CREATE_PROJECT_RPC_IDS: ReadonlySet<string> = new Set([
  FLOW_AGENT_CONTRACT.uploadRpcId,
  FLOW_AGENT_CONTRACT.mediaRpcId,
  "Zzl0ze",
  "cPZSdc",
  "ogiZ0b",
  "eb1hJf",
  "MZZa6b",
  "jwpduf"
]);

const PROJECT_CREATE_API_PATH_RE =
  /(?:^|\/)(?:trpc\/project\.create(?:Project)?|api\/(?:trpc\/)?project\.create(?:Project)?|(?:v\d+|api)\/projects(?:\/create|:create)?|create[-_]?project)\/?$/i;

const LIST_COLLECTION_KEYS: ReadonlySet<string> = new Set([
  "projects",
  "items",
  "results",
  "entries",
  "list"
]);

export interface FlowProjectCreateNetworkRecord {
  readonly method: string;
  readonly url: string;
  readonly sentPathname: string;
  readonly requestBody: string;
  readonly requestBodyReadable: boolean;
  readonly requestBodyTruncated?: boolean;
  readonly status: number;
  readonly responseBody: string;
  readonly completed: boolean;
  readonly truncated?: boolean;
  readonly unreadableBody?: boolean;
  readonly initiatedDuringClick?: boolean;
}

function normalizePathname(pathname: string): string {
  if (!pathname || pathname === "/") {
    return "/";
  }
  return pathname.replace(/\/+$/, "") || "/";
}

function extractBatchExecuteRpcIds(parsed: URL): string[] {
  const raw = parsed.searchParams.get("rpcids") ?? "";
  if (!raw) {
    return [];
  }
  return raw
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

function classifyProjectCreateEndpoint(rawUrl: string): "batchexecute" | "project-create-api" | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, BASE_URL);
  } catch {
    return null;
  }
  if (parsed.origin !== BASE_URL) {
    return null;
  }
  if (/\/data\/batchexecute\/?$/i.test(parsed.pathname)) {
    return extractBatchExecuteRpcIds(parsed).length > 0 ? "batchexecute" : null;
  }
  if (PROJECT_CREATE_API_PATH_RE.test(parsed.pathname)) {
    return "project-create-api";
  }
  return null;
}

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function containsProjectIdNormalized(haystack: string, projectId: string): boolean {
  if (!haystack || !projectId) {
    return false;
  }
  const needle = projectId.toLowerCase();
  const variants = new Set<string>();
  const addVariants = (raw: string): void => {
    const lower = raw.toLowerCase();
    variants.add(lower);
    if (lower.includes("\\u002d")) {
      variants.add(lower.replace(/\\u002d/g, "-"));
    }
  };
  addVariants(haystack);
  const decodedOnce = safeDecodeUriComponent(haystack.replace(/\+/g, " "));
  addVariants(decodedOnce);
  const decodedTwice = safeDecodeUriComponent(decodedOnce);
  addVariants(decodedTwice);
  for (const variant of variants) {
    if (variant.includes(needle)) {
      return true;
    }
  }
  return false;
}

function payloadContainsAnyProjectId(
  value: unknown,
  excludedLower: ReadonlySet<string>,
  seen: Set<object> = new Set()
): boolean {
  if (excludedLower.size === 0 || value === null || value === undefined) {
    return false;
  }
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if (excludedLower.has(trimmed)) {
      return true;
    }
    const pathId = projectIdOf(trimmed);
    return pathId !== null && excludedLower.has(pathId);
  }
  if (typeof value !== "object") {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => payloadContainsAnyProjectId(item, excludedLower, seen));
  }
  return Object.values(value as Record<string, unknown>).some((item) =>
    payloadContainsAnyProjectId(item, excludedLower, seen)
  );
}

function extractSingleCreatedProjectIdFromObject(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 4) {
    return null;
  }
  const rec = value as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (LIST_COLLECTION_KEYS.has(key.toLowerCase()) && Array.isArray(rec[key])) {
      return null;
    }
  }
  const directCandidates: string[] = [];
  for (const key of ["projectId", "project_id"] as const) {
    const raw = rec[key];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (PROJECT_UUID_RE.test(trimmed)) {
        directCandidates.push(trimmed);
      }
    }
  }
  const nestedMatches: string[] = [];
  for (const key of ["project", "result", "data", "json"] as const) {
    const nested = rec[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const found = extractSingleCreatedProjectIdFromObject(nested, depth + 1);
      if (found) {
        nestedMatches.push(found);
      }
    }
  }
  const combined = [...directCandidates, ...nestedMatches];
  if (combined.length > 0) {
    const unique = new Set(combined.map((id) => id.toLowerCase()));
    return unique.size === 1 ? combined[0]! : null;
  }
  if (typeof rec.id === "string" && PROJECT_UUID_RE.test(rec.id.trim())) {
    return rec.id.trim();
  }
  return null;
}

function extractSingleCreatedProjectIdFromBatchPayload(payload: unknown): string | null {
  if (typeof payload === "string") {
    const trimmed = payload.trim();
    return PROJECT_UUID_RE.test(trimmed) ? trimmed : null;
  }
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    return extractSingleCreatedProjectIdFromObject(payload);
  }
  if (!Array.isArray(payload) || payload.length === 0) {
    return null;
  }
  // CreateProjectResponse { string project_id = 1; ... } -> [uuid, ...]
  if (typeof payload[0] === "string") {
    const first = payload[0].trim();
    if (!PROJECT_UUID_RE.test(first)) {
      return null;
    }
    if (
      payload.length > 1 &&
      payload.every((el) => typeof el === "string" && PROJECT_UUID_RE.test(el.trim()))
    ) {
      return null;
    }
    const hasOtherProjectTuple = payload.slice(1).some(
      (el) =>
        Array.isArray(el) &&
        typeof el[0] === "string" &&
        PROJECT_UUID_RE.test(el[0].trim()) &&
        el[0].trim().toLowerCase() !== first.toLowerCase()
    );
    return hasOtherProjectTuple ? null : first;
  }
  // CreateProjectResponse { Project project = 1; } -> [[uuid, ...]]
  // Depth-3 arrays ([[[uuid, ...]]]) represent repeated Project lists and are rejected.
  if (Array.isArray(payload[0]) && typeof payload[0][0] === "string") {
    const first = payload[0][0].trim();
    if (!PROJECT_UUID_RE.test(first)) {
      return null;
    }
    const projectTupleEntries = payload.filter(
      (el) => Array.isArray(el) && typeof el[0] === "string" && PROJECT_UUID_RE.test(el[0].trim())
    );
    if (projectTupleEntries.length > 1) {
      return null;
    }
    const inner = payload[0] as unknown[];
    if (
      inner.length > 1 &&
      inner.every((el) => typeof el === "string" && PROJECT_UUID_RE.test(el.trim()))
    ) {
      return null;
    }
    return first;
  }
  if (
    payload.length === 1 &&
    payload[0] &&
    typeof payload[0] === "object" &&
    !Array.isArray(payload[0])
  ) {
    return extractSingleCreatedProjectIdFromObject(payload[0]);
  }
  return null;
}

function extractBatchExecuteCreateProjectIds(
  rawBody: string,
  urlRpcIds: ReadonlySet<string>,
  excludedLower: ReadonlySet<string>
): string[] {
  const cleaned = rawBody.replace(/^\)\]\}'\s*/, "");
  const idsByRpc = new Map<string, Set<string>>();
  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^\d+$/.test(trimmed) || !trimmed.startsWith("[")) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) {
      continue;
    }
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry[0] !== "wrb.fr" || typeof entry[1] !== "string") {
        continue;
      }
      const rpcId = entry[1].trim();
      if (!rpcId || !urlRpcIds.has(rpcId) || FLOW_NON_CREATE_PROJECT_RPC_IDS.has(rpcId)) {
        continue;
      }
      // Google batchexecute places RPC-level error tuples at index 5.
      if (entry[5] !== undefined && entry[5] !== null) {
        continue;
      }
      const inner = entry[2];
      let payload: unknown;
      if (typeof inner === "string") {
        try {
          payload = JSON.parse(inner);
        } catch {
          continue;
        }
      } else if (inner !== undefined && inner !== null) {
        payload = inner;
      } else {
        continue;
      }
      if (payloadContainsAnyProjectId(payload, excludedLower)) {
        continue;
      }
      const createdId = extractSingleCreatedProjectIdFromBatchPayload(payload);
      if (createdId && !excludedLower.has(createdId.toLowerCase())) {
        let rpcSet = idsByRpc.get(rpcId);
        if (!rpcSet) {
          rpcSet = new Set();
          idsByRpc.set(rpcId, rpcSet);
        }
        rpcSet.add(createdId.toLowerCase());
      }
    }
  }
  const ids: string[] = [];
  for (const rpcIds of idsByRpc.values()) {
    // A single create-project RPC returns exactly one created project ID; multiple
    // distinct IDs under the same RPC indicate a batched lookup or listing.
    if (rpcIds.size === 1) {
      ids.push(...rpcIds);
    }
  }
  return ids;
}

/**
 * Verify that `candidateProjectId` was authoritatively minted by a create-project
 * network response triggered from `startPathname` after NodeTool clicked Flow's
 * "New project" button. Fails closed whenever verification is incomplete or ambiguous
 * so an existing user project is never marked as NodeTool-created (F16).
 */
export function isProjectCreationAuthoritativelyVerified(params: {
  readonly candidateProjectId: string;
  readonly clickedNew: boolean;
  readonly startPathname: string;
  readonly records: readonly FlowProjectCreateNetworkRecord[];
  readonly listedBeforeIds?: Iterable<string>;
  readonly takenBeforeIds?: Iterable<string>;
}): boolean {
  const candidate = params.candidateProjectId.trim();
  if (!params.clickedNew || !candidate || !PROJECT_UUID_RE.test(candidate)) {
    return false;
  }
  const candidateLower = candidate.toLowerCase();
  const normalizedStart = normalizePathname(params.startPathname);
  const startProjectId = projectIdOf(normalizedStart);
  if (startProjectId && startProjectId.toLowerCase() === candidateLower) {
    return false;
  }

  const excludedLower = new Set<string>();
  for (const id of params.listedBeforeIds ?? []) {
    if (id) excludedLower.add(id.trim().toLowerCase());
  }
  for (const id of params.takenBeforeIds ?? []) {
    if (id) excludedLower.add(id.trim().toLowerCase());
  }
  if (excludedLower.has(candidateLower)) {
    return false;
  }

  for (const rec of params.records) {
    if (
      !rec.completed ||
      rec.unreadableBody ||
      rec.truncated ||
      !rec.requestBodyReadable ||
      rec.requestBodyTruncated
    ) {
      continue;
    }
    if (rec.method.toUpperCase() !== "POST") {
      continue;
    }
    if (rec.status < 200 || rec.status >= 300) {
      continue;
    }
    const normalizedSent = normalizePathname(rec.sentPathname);
    if (normalizedSent !== normalizedStart) {
      continue;
    }
    const sentProjectId = projectIdOf(normalizedSent);
    if (sentProjectId && sentProjectId.toLowerCase() === candidateLower) {
      continue;
    }
    const endpointKind = classifyProjectCreateEndpoint(rec.url);
    if (!endpointKind) {
      continue;
    }
    if (
      containsProjectIdNormalized(rec.url, candidate) ||
      containsProjectIdNormalized(rec.requestBody, candidate)
    ) {
      continue;
    }

    if (endpointKind === "batchexecute") {
      const parsedUrl = new URL(rec.url, BASE_URL);
      const urlRpcIds = new Set(extractBatchExecuteRpcIds(parsedUrl));
      const createdIds = extractBatchExecuteCreateProjectIds(
        rec.responseBody,
        urlRpcIds,
        excludedLower
      );
      if (createdIds.some((id) => id.toLowerCase() === candidateLower)) {
        return true;
      }
    } else {
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rec.responseBody.replace(/^\)\]\}'\s*/, ""));
      } catch {
        continue;
      }
      if (payloadContainsAnyProjectId(parsedBody, excludedLower)) {
        continue;
      }
      const createdId = extractSingleCreatedProjectIdFromObject(parsedBody);
      if (createdId && createdId.toLowerCase() === candidateLower) {
        return true;
      }
    }
  }

  return false;
}

function readFlowPageStatus(ctx: FlowTabContext): Promise<FlowPageStatus> {
  return evaluate<FlowPageStatus>(ctx, `/*nt:flow:status*/ (() => {
    const signedIn = Boolean(
      document.querySelector('a[aria-label*="Google Account"], flow-header-user-icon, flow-user-tier-chip') ||
      (window.WIZ_global_data && (window.WIZ_global_data.oPEP7c || window.WIZ_global_data.SNlM0e))
    );
    const projectLinks = [...document.querySelectorAll('a[aria-label="Open project"]')];
    const projectHrefs = projectLinks.map((a) => a.href).filter(Boolean);
    const newBtn =
      document.querySelector("button.projects-grid-new-project-button") ||
      [...document.querySelectorAll("button")].find((b) =>
        b.querySelector("mat-icon")?.textContent?.trim() === "add" && /new project/i.test(b.innerText || "")
      );
    const projectsTab = [...document.querySelectorAll('button[role="tab"]')].find((b) =>
      b.getAttribute("aria-selected") !== "true" &&
      (b.querySelector("mat-icon")?.textContent?.trim() === "grid_view" ||
        /\\bprojects\\b/i.test(b.innerText || b.textContent || ""))
    );
    return {
      href: location.href,
      pathname: location.pathname,
      signedIn,
      firstProjectHref: projectHrefs[0] ?? null,
      projectHrefs,
      hasNewProjectButton: Boolean(newBtn),
      hasProjectsTab: Boolean(projectsTab)
    };
  })()`);
}

function projectIdOf(pathOrHref: string): string | null {
  let pathname = pathOrHref;
  if (/^https?:\/\//i.test(pathOrHref)) {
    try {
      pathname = new URL(pathOrHref).pathname;
    } catch {
      return null;
    }
  }
  const match = PROJECT_PATH_RE.exec(pathname);
  return match?.[1] ?? null;
}

function throwNotSignedIn(url?: string): never {
  throw new WebProviderContractError(
    "google-flow",
    "NOT_SIGNED_IN",
    "auth",
    `Google Flow is not signed in. Open ${BASE_URL} in Chrome, sign in, and try again`,
    url ? { url } : {}
  );
}

function isProjectClaimedByOther(slotId: number, projectId: string): boolean {
  for (const [otherSlotId, claimedId] of slotProjects) {
    if (otherSlotId !== slotId && claimedId === projectId) {
      return true;
    }
  }
  return false;
}

function getOtherClaimedProjects(slotId: number): Set<string> {
  const claimed = new Set<string>();
  for (const [otherSlotId, projectId] of slotProjects) {
    if (otherSlotId !== slotId) {
      claimed.add(projectId);
    }
  }
  return claimed;
}

function tryClaimProject(slotId: number, projectId: string): boolean {
  if (isProjectClaimedByOther(slotId, projectId)) {
    return false;
  }
  slotProjects.set(slotId, projectId);
  return true;
}

function releaseProjectClaim(slotId: number, expectedProjectId?: string): void {
  if (expectedProjectId === undefined || slotProjects.get(slotId) === expectedProjectId) {
    slotProjects.delete(slotId);
  }
}

/**
 * Atomically claim an isolated `/project/<id>` page for `ctx.slot` that is not
 * owned by any sibling pool slot, revalidating ownership after any navigation.
 */
async function ensureIsolatedProject(ctx: FlowTabContext): Promise<string> {
  let status = await readFlowPageStatus(ctx);
  if (!status.signedIn) {
    throwNotSignedIn(status.href);
  }

  let assignedProjectId = projectIdOf(status.pathname);
  if (assignedProjectId && tryClaimProject(ctx.slot.id, assignedProjectId)) {
    return assignedProjectId;
  }

  const findUnclaimedCandidate = (
    pageStatus: FlowPageStatus
  ): { href: string; projectId: string } | null => {
    const candidateHrefs =
      pageStatus.projectHrefs && pageStatus.projectHrefs.length > 0
        ? pageStatus.projectHrefs
        : pageStatus.firstProjectHref
          ? [pageStatus.firstProjectHref]
          : [];
    for (const href of candidateHrefs) {
      const candidateId = projectIdOf(href);
      if (candidateId !== null && !isProjectClaimedByOther(ctx.slot.id, candidateId)) {
        return { href, projectId: candidateId };
      }
    }
    return null;
  };

  const navigateAndVerifyProject = async (href: string, targetId: string): Promise<string> => {
    if (!tryClaimProject(ctx.slot.id, targetId)) {
      throw new Error(
        "Could not open an isolated Google Flow project for concurrent generation. Open another project at https://flow.google.com and try again"
      );
    }
    try {
      await ctx.slot.tab.navigate(href, ctx.signal);
      const after = await readFlowPageStatus(ctx);
      if (!after.signedIn) {
        throwNotSignedIn(after.href);
      }
      const actualId = projectIdOf(after.pathname);
      if (!actualId || !tryClaimProject(ctx.slot.id, actualId)) {
        throw new Error(
          "Could not open an isolated Google Flow project for concurrent generation. Open another project at https://flow.google.com and try again"
        );
      }
      return actualId;
    } catch (err) {
      releaseProjectClaim(ctx.slot.id, targetId);
      throw err;
    }
  };

  const readProjectCreateObserver = async (
    attemptToken: string,
    candidateId: string,
    startPathname: string,
    listedBeforeIds: ReadonlySet<string>,
    takenBeforeIds: ReadonlySet<string>
  ): Promise<boolean> => {
    const deadline = Date.now() + PROJECT_CREATE_BODY_SETTLE_MS;
    while (true) {
      const snapshot = await evaluate<{
        installed?: boolean;
        token?: string | null;
        startPathname?: string;
        pendingBodyReads?: number;
        records?: FlowProjectCreateNetworkRecord[];
      } | null>(
        ctx,
        `/*nt:flow:read-project-create*/ (() => {
          const st = window.__ntFlowProjectCreate;
          if (!st || st.token !== ${JSON.stringify(attemptToken)}) {
            return { installed: false, token: null, startPathname: "", pendingBodyReads: 0, records: [] };
          }
          return {
            installed: true,
            token: st.token,
            startPathname: st.startPathname,
            pendingBodyReads: st.pendingBodyReads || 0,
            records: st.records.map((r) => ({ ...r }))
          };
        })()`
      );
      if (
        !snapshot ||
        typeof snapshot !== "object" ||
        snapshot.installed !== true ||
        snapshot.token !== attemptToken
      ) {
        return false;
      }
      const effectiveStartPathname =
        typeof snapshot.startPathname === "string" && snapshot.startPathname
          ? snapshot.startPathname
          : startPathname;
      const records = Array.isArray(snapshot.records) ? snapshot.records : [];
      if (
        isProjectCreationAuthoritativelyVerified({
          candidateProjectId: candidateId,
          clickedNew: true,
          startPathname: effectiveStartPathname,
          records,
          listedBeforeIds,
          takenBeforeIds
        })
      ) {
        return true;
      }
      const pending = typeof snapshot.pendingBodyReads === "number" ? snapshot.pendingBodyReads : 0;
      if (pending <= 0 || Date.now() >= deadline) {
        return false;
      }
      await sleep(PROJECT_CREATE_BODY_POLL_MS, ctx.signal);
    }
  };

  const createFreshProject = async (): Promise<string> => {
    ctx.signal?.throwIfAborted();
    const takenBefore = [...getOtherClaimedProjects(ctx.slot.id)];
    const takenBeforeSet = new Set(takenBefore);
    const listedBefore = new Set(
      [...(status.projectHrefs ?? []), ...(status.firstProjectHref ? [status.firstProjectHref] : [])]
        .map(projectIdOf)
        .filter((id): id is string => id !== null)
    );
    const attemptToken = randomUUID();
    let observerMayBeInstalled = true;
    try {
      const clickResult = await evaluate<
        boolean | { clicked?: boolean; startPathname?: string; observerInstalled?: boolean }
      >(ctx, `/*nt:flow:new-project*/ (() => {
        const btn =
          document.querySelector("button.projects-grid-new-project-button") ||
          [...document.querySelectorAll("button")].find((b) =>
            b.querySelector("mat-icon")?.textContent?.trim() === "add" && /new project/i.test(b.innerText || "")
          );
        if (!btn) {
          return { clicked: false, startPathname: location.pathname || "", observerInstalled: false };
        }
        const token = ${JSON.stringify(attemptToken)};
        const MAX_RECORDS = 20;
        const MAX_REQ_BODY_CHARS = 64 * 1024;
        const MAX_RESP_BODY_CHARS = 200 * 1024;
        const prev = window.__ntFlowProjectCreate;
        if (prev && typeof prev.teardown === "function") {
          try { prev.teardown(); } catch {}
        }
        const origFetch = typeof window.fetch === "function" ? window.fetch : null;
        const hasXhr = typeof XMLHttpRequest === "function" && Boolean(XMLHttpRequest.prototype);
        const origOpen = hasXhr ? XMLHttpRequest.prototype.open : null;
        const origSend = hasXhr ? XMLHttpRequest.prototype.send : null;
        const capturedStartPathname = location.pathname || "";
        const state = {
          token,
          active: true,
          inClickDispatch: false,
          startPathname: capturedStartPathname,
          pendingBodyReads: 0,
          records: [],
          origFetch,
          origOpen,
          origSend,
          wrappedFetch: null,
          wrappedOpen: null,
          wrappedSend: null,
          teardown: null
        };
        const pushRecord = (entry) => {
          state.records.push(entry);
          while (state.records.length > MAX_RECORDS) {
            state.records.shift();
          }
        };
        const isCandidateUrl = (rawUrl) => {
          try {
            const u = new URL(String(rawUrl || ""), location.origin);
            if (u.origin !== location.origin) return false;
            if (/\\/data\\/batchexecute\\/?$/i.test(u.pathname)) {
              return Boolean(u.searchParams.get("rpcids"));
            }
            return /(?:^|\\/)(?:trpc\\/project\\.create(?:Project)?|api\\/(?:trpc\\/)?project\\.create(?:Project)?|(?:v\\d+|api)\\/projects(?:\\/create|:create)?|create[-_]?project)\\/?$/i.test(u.pathname);
          } catch {
            return false;
          }
        };
        const serializeSyncBody = (body) => {
          if (body === undefined || body === null) {
            return { text: "", readable: true, truncated: false };
          }
          if (typeof body === "string") {
            const truncated = body.length > MAX_REQ_BODY_CHARS;
            return { text: truncated ? body.slice(0, MAX_REQ_BODY_CHARS) : body, readable: true, truncated };
          }
          if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
            const text = body.toString();
            const truncated = text.length > MAX_REQ_BODY_CHARS;
            return { text: truncated ? text.slice(0, MAX_REQ_BODY_CHARS) : text, readable: true, truncated };
          }
          if (typeof FormData !== "undefined" && body instanceof FormData) {
            const parts = [];
            for (const [k, v] of body.entries()) {
              if (typeof v !== "string") {
                return { text: "", readable: false, truncated: false };
              }
              parts.push(k + "=" + v);
            }
            const text = parts.join("&");
            const truncated = text.length > MAX_REQ_BODY_CHARS;
            return { text: truncated ? text.slice(0, MAX_REQ_BODY_CHARS) : text, readable: true, truncated };
          }
          if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
            try {
              const bytes = body instanceof ArrayBuffer
                ? new Uint8Array(body)
                : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
              const text = new TextDecoder().decode(bytes);
              const truncated = text.length > MAX_REQ_BODY_CHARS;
              return { text: truncated ? text.slice(0, MAX_REQ_BODY_CHARS) : text, readable: true, truncated };
            } catch {
              return { text: "", readable: false, truncated: false };
            }
          }
          return { text: "", readable: false, truncated: false };
        };
        const extractFetchUrl = (input) => {
          if (typeof input === "string") return input;
          if (!input) return "";
          if (typeof input.href === "string") return input.href;
          if (typeof input.url === "string") return input.url;
          return "";
        };
        const extractFetchMethod = (input, init) => {
          if (init && typeof init.method === "string") return init.method.toUpperCase();
          if (input && typeof input === "object" && typeof input.method === "string") return input.method.toUpperCase();
          return "GET";
        };

        if (origFetch) {
          const wrappedFetch = async function(...args) {
            const input = args[0];
            const init = args[1];
            const rawUrl = extractFetchUrl(input);
            const method = extractFetchMethod(input, init);
            const shouldTrack = state.active && method === "POST" && isCandidateUrl(rawUrl);
            let entry = null;
            if (shouldTrack) {
              let resolvedUrl = rawUrl;
              try { resolvedUrl = new URL(rawUrl, location.origin).href; } catch {}
              entry = {
                method: "POST",
                url: resolvedUrl,
                sentPathname: location.pathname || "",
                initiatedDuringClick: state.inClickDispatch,
                requestBody: "",
                requestBodyReadable: false,
                requestBodyTruncated: false,
                status: 0,
                responseBody: "",
                completed: false,
                truncated: false,
                unreadableBody: false
              };
              if (init && init.body !== undefined) {
                const serialized = serializeSyncBody(init.body);
                entry.requestBody = serialized.text;
                entry.requestBodyReadable = serialized.readable;
                entry.requestBodyTruncated = serialized.truncated;
              } else if (input && typeof input === "object" && typeof input.clone === "function") {
                try {
                  const reqClone = input.clone();
                  state.pendingBodyReads += 1;
                  reqClone.text().then((txt) => {
                    const truncated = txt.length > MAX_REQ_BODY_CHARS;
                    entry.requestBody = truncated ? txt.slice(0, MAX_REQ_BODY_CHARS) : txt;
                    entry.requestBodyReadable = true;
                    entry.requestBodyTruncated = truncated;
                  }).catch(() => {
                    entry.requestBodyReadable = false;
                  }).finally(() => {
                    state.pendingBodyReads = Math.max(0, state.pendingBodyReads - 1);
                  });
                } catch {
                  entry.requestBodyReadable = false;
                }
              } else {
                entry.requestBody = "";
                entry.requestBodyReadable = true;
                entry.requestBodyTruncated = false;
              }
            }
            const resp = await origFetch.apply(this, args);
            if (entry && state.active) {
              entry.status = resp.status;
              pushRecord(entry);
              try {
                const clone = resp.clone();
                state.pendingBodyReads += 1;
                clone.text().then((txt) => {
                  const truncated = txt.length > MAX_RESP_BODY_CHARS;
                  entry.responseBody = truncated ? txt.slice(0, MAX_RESP_BODY_CHARS) : txt;
                  entry.truncated = truncated;
                  entry.completed = true;
                }).catch(() => {
                  entry.unreadableBody = true;
                  entry.completed = true;
                }).finally(() => {
                  state.pendingBodyReads = Math.max(0, state.pendingBodyReads - 1);
                });
              } catch {
                entry.unreadableBody = true;
                entry.completed = true;
              }
            }
            return resp;
          };
          state.wrappedFetch = wrappedFetch;
          window.fetch = wrappedFetch;
        }

        if (origOpen && origSend) {
          const wrappedOpen = function(method, url, ...rest) {
            if (typeof this.__ntProjCreateCleanup === "function") {
              try { this.__ntProjCreateCleanup(false); } catch {}
              this.__ntProjCreateCleanup = null;
            }
            this.__ntProjCreateMethod = String(method || "GET").toUpperCase();
            this.__ntProjCreateUrl = String(url || "");
            this.__ntProjCreateSendToken = (this.__ntProjCreateSendToken || 0) + 1;
            return origOpen.call(this, method, url, ...rest);
          };
          const wrappedSend = function(body) {
            if (typeof this.__ntProjCreateCleanup === "function") {
              try { this.__ntProjCreateCleanup(false); } catch {}
              this.__ntProjCreateCleanup = null;
            }
            const sendToken = (this.__ntProjCreateSendToken || 0) + 1;
            this.__ntProjCreateSendToken = sendToken;
            const method = this.__ntProjCreateMethod || "GET";
            const rawUrl = this.__ntProjCreateUrl || "";
            if (state.active && method === "POST" && isCandidateUrl(rawUrl)) {
              let resolvedUrl = rawUrl;
              try { resolvedUrl = new URL(rawUrl, location.origin).href; } catch {}
              const serialized = serializeSyncBody(body);
              const entry = {
                method: "POST",
                url: resolvedUrl,
                sentPathname: location.pathname || "",
                initiatedDuringClick: state.inClickDispatch,
                requestBody: serialized.text,
                requestBodyReadable: serialized.readable,
                requestBodyTruncated: serialized.truncated,
                status: 0,
                responseBody: "",
                completed: false,
                truncated: false,
                unreadableBody: false
              };
              pushRecord(entry);
              let settled = false;
              const flush = () => {
                if (settled || !state.active) return;
                entry.status = this.status || 0;
                try {
                  if (!this.responseType || this.responseType === "text") {
                    if (typeof this.responseText === "string") {
                      const txt = this.responseText;
                      const truncated = txt.length > MAX_RESP_BODY_CHARS;
                      entry.responseBody = truncated ? txt.slice(0, MAX_RESP_BODY_CHARS) : txt;
                      entry.truncated = truncated;
                    } else {
                      entry.unreadableBody = true;
                    }
                  } else if (this.responseType === "json") {
                    const txt = JSON.stringify(this.response);
                    const truncated = txt.length > MAX_RESP_BODY_CHARS;
                    entry.responseBody = truncated ? txt.slice(0, MAX_RESP_BODY_CHARS) : txt;
                    entry.truncated = truncated;
                  } else {
                    entry.unreadableBody = true;
                  }
                } catch {
                  entry.unreadableBody = true;
                }
                entry.completed = true;
              };
              const cleanup = (skipFlush) => {
                if (settled) return;
                if (!skipFlush && this.readyState === 4) {
                  flush();
                }
                settled = true;
                try { this.removeEventListener("load", onDone); } catch {}
                try { this.removeEventListener("loadend", onDone); } catch {}
                if (this.__ntProjCreateCleanup === cleanup) {
                  this.__ntProjCreateCleanup = null;
                }
              };
              const onDone = () => {
                if (settled || this.__ntProjCreateSendToken !== sendToken) return;
                if (this.readyState >= 1 && this.readyState < 4) return;
                cleanup(false);
              };
              this.__ntProjCreateCleanup = cleanup;
              this.addEventListener("load", onDone);
              this.addEventListener("loadend", onDone);
              try {
                const res = origSend.call(this, body);
                if (!settled && this.readyState === 4) {
                  cleanup(false);
                }
                return res;
              } catch (err) {
                cleanup(true);
                throw err;
              }
            }
            return origSend.call(this, body);
          };
          state.wrappedOpen = wrappedOpen;
          state.wrappedSend = wrappedSend;
          XMLHttpRequest.prototype.open = wrappedOpen;
          XMLHttpRequest.prototype.send = wrappedSend;
        }

        state.teardown = () => {
          state.active = false;
          state.records = [];
          if (state.wrappedFetch && window.fetch === state.wrappedFetch && state.origFetch) {
            window.fetch = state.origFetch;
          }
          if (state.wrappedOpen && XMLHttpRequest.prototype.open === state.wrappedOpen && state.origOpen) {
            XMLHttpRequest.prototype.open = state.origOpen;
          }
          if (state.wrappedSend && XMLHttpRequest.prototype.send === state.wrappedSend && state.origSend) {
            XMLHttpRequest.prototype.send = state.origSend;
          }
          if (window.__ntFlowProjectCreate === state) {
            delete window.__ntFlowProjectCreate;
          }
        };

        window.__ntFlowProjectCreate = state;
        state.inClickDispatch = true;
        try {
          btn.click();
        } catch (err) {
          state.teardown();
          throw err;
        } finally {
          state.inClickDispatch = false;
        }
        return { clicked: true, startPathname: capturedStartPathname, observerInstalled: true };
      })()`);
      const clickedNew =
        typeof clickResult === "boolean"
          ? clickResult
          : Boolean(clickResult && typeof clickResult === "object" && clickResult.clicked);
      const observerInstalled = Boolean(
        clickResult && typeof clickResult === "object" && clickResult.observerInstalled === true
      );
      const startPathname =
        clickResult && typeof clickResult === "object" && typeof clickResult.startPathname === "string"
          ? clickResult.startPathname
          : status.pathname;
      observerMayBeInstalled = observerInstalled;
      const entered = await poll<string | boolean>(
        ctx,
        `/*nt:flow:project-url*/ (() => {
          const m = /^\\/project\\/([^/?#]+)/.exec(location.pathname);
          const taken = new Set(${JSON.stringify(takenBefore)});
          return m && !taken.has(m[1]) ? location.pathname : null;
        })()`,
        READY_TIMEOUT_MS
      );
      if (!entered) {
        throw new Error(
          "Could not open a Google Flow project. Open a project at https://flow.google.com and try again"
        );
      }
      const claimAndRecordIfCreated = async (projectId: string): Promise<string | null> => {
        if (!tryClaimProject(ctx.slot.id, projectId)) {
          return null;
        }
        try {
          if (
            clickedNew &&
            observerInstalled &&
            (await readProjectCreateObserver(
              attemptToken,
              projectId,
              startPathname,
              listedBefore,
              takenBeforeSet
            ))
          ) {
            createdProjects.add(projectId.toLowerCase());
          }
          return projectId;
        } catch (err) {
          releaseProjectClaim(ctx.slot.id, projectId);
          throw err;
        }
      };
      const enteredId = typeof entered === "string" ? projectIdOf(entered) : null;
      if (enteredId) {
        const claimed = await claimAndRecordIfCreated(enteredId);
        if (claimed) {
          return claimed;
        }
      }
      const afterStatus = await readFlowPageStatus(ctx);
      if (!afterStatus.signedIn) {
        throwNotSignedIn(afterStatus.href);
      }
      const actualId = projectIdOf(afterStatus.pathname);
      if (actualId) {
        const claimed = await claimAndRecordIfCreated(actualId);
        if (claimed) {
          return claimed;
        }
      }
      throw new Error(
        "Could not open an isolated Google Flow project for concurrent generation. Open another project at https://flow.google.com and try again"
      );
    } finally {
      if (observerMayBeInstalled) {
        try {
          await ctx.slot.tab.evaluate(
            `/*nt:flow:release-project-create*/ (() => {
              const st = window.__ntFlowProjectCreate;
              if (st && st.token === ${JSON.stringify(attemptToken)} && typeof st.teardown === "function") {
                st.teardown();
              }
              return true;
            })()`,
            5_000
          );
        } catch {
          // Best-effort cleanup if the tab closed, navigated, or detached.
        }
      }
    }
  };

  // If this tab landed on another active slot's project, switch to an unclaimed
  // project or return to Flow home so it can open/create its own isolated project.
  if (assignedProjectId && isProjectClaimedByOther(ctx.slot.id, assignedProjectId)) {
    const directCandidate = findUnclaimedCandidate(status);
    if (directCandidate && !status.hasNewProjectButton) {
      return navigateAndVerifyProject(directCandidate.href, directCandidate.projectId);
    }
    await ctx.slot.tab.navigate(`${BASE_URL}/`, ctx.signal);
    status = await readFlowPageStatus(ctx);
    if (!status.signedIn) {
      throwNotSignedIn(status.href);
    }
    assignedProjectId = projectIdOf(status.pathname);
    if (assignedProjectId && tryClaimProject(ctx.slot.id, assignedProjectId)) {
      return assignedProjectId;
    }
  }

  let unclaimed = findUnclaimedCandidate(status);

  // Newly opened Flow tabs expose window.WIZ_global_data in SSR HTML (signedIn: true)
  // before Angular hydrates <flow-home-page>. Poll for home UI or project redirect first.
  if (!unclaimed && !status.hasNewProjectButton && !status.hasProjectsTab) {
    const hydrated = await poll<boolean>(
      ctx,
      `/*nt:flow:home-ready*/ Boolean(
        /^\\/project\\/([^/?#]+)/.test(location.pathname) ||
        document.querySelector('a[aria-label="Open project"]') ||
        document.querySelector("button.projects-grid-new-project-button") ||
        [...document.querySelectorAll("button")].find((b) =>
          b.querySelector("mat-icon")?.textContent?.trim() === "add" && /new project/i.test(b.innerText || "")
        ) ||
        [...document.querySelectorAll('button[role="tab"]')].find((b) =>
          b.getAttribute("aria-selected") !== "true" &&
          (b.querySelector("mat-icon")?.textContent?.trim() === "grid_view" ||
            /\\bprojects\\b/i.test(b.innerText || b.textContent || ""))
        )
      )`,
      READY_TIMEOUT_MS
    );
    if (hydrated) {
      status = await readFlowPageStatus(ctx);
      if (!status.signedIn) {
        throwNotSignedIn(status.href);
      }
      assignedProjectId = projectIdOf(status.pathname);
      if (assignedProjectId && tryClaimProject(ctx.slot.id, assignedProjectId)) {
        return assignedProjectId;
      }
      unclaimed = findUnclaimedCandidate(status);
    }
  }

  if (!unclaimed && !status.hasNewProjectButton && status.hasProjectsTab) {
    const clickedProjectsTab = await evaluate<boolean>(ctx, `/*nt:flow:projects-tab*/ (() => {
      const tab = [...document.querySelectorAll('button[role="tab"]')].find((b) =>
        b.getAttribute("aria-selected") !== "true" &&
        (b.querySelector("mat-icon")?.textContent?.trim() === "grid_view" ||
          /\\bprojects\\b/i.test(b.innerText || b.textContent || ""))
      );
      if (!tab) return false;
      tab.click();
      return true;
    })()`);
    if (clickedProjectsTab) {
      await poll<boolean>(
        ctx,
        `/*nt:flow:projects-ready*/ Boolean(
          document.querySelector('a[aria-label="Open project"]') ||
          document.querySelector("button.projects-grid-new-project-button") ||
          [...document.querySelectorAll("button")].find((b) =>
            b.querySelector("mat-icon")?.textContent?.trim() === "add" && /new project/i.test(b.innerText || "")
          )
        )`,
        READY_TIMEOUT_MS
      );
      status = await readFlowPageStatus(ctx);
      if (!status.signedIn) {
        throwNotSignedIn(status.href);
      }
      unclaimed = findUnclaimedCandidate(status);
    }
  }

  if (getOtherClaimedProjects(ctx.slot.id).size === 0) {
    if (unclaimed) {
      return navigateAndVerifyProject(unclaimed.href, unclaimed.projectId);
    }
    if (status.hasNewProjectButton) {
      return createFreshProject();
    }
    throw new Error("Open a project in your https://flow.google.com Chrome tab and try again");
  }
  if (status.hasNewProjectButton) {
    return createFreshProject();
  }
  if (unclaimed) {
    return navigateAndVerifyProject(unclaimed.href, unclaimed.projectId);
  }
  throw new Error(
    "Could not open an isolated Google Flow project for concurrent generation. Create another project at https://flow.google.com and try again"
  );
}

/**
 * Ensure the Flow tab is signed in, inside a dedicated project not owned by
 * any sibling pool slot, on the All media view, with the Creative Agent
 * sidebar/switch off so the direct media composer is active.
 */
const EXISTING_AGENT_CHAT_PATH_RE = /^\/project\/([^/?#]+)\/chat\/([^/?#]+)/i;

function isExistingAgentChatPath(pathname: string): boolean {
  const match = EXISTING_AGENT_CHAT_PATH_RE.exec(pathname);
  return Boolean(match && match[2] && match[2].toLowerCase() !== "new");
}

/**
 * If an idle, clean Flow Agent tab is sitting on an existing chat thread
 * (`/project/<id>/chat/<uuid>`), navigate back to `/project/<id>` so a fresh
 * composer and new BrowserChannel XHR are created (L9, L10, L11).
 * Never navigates away from an active stream, populated draft, or mismatched project.
 */
async function ensureFreshAgentChatRoute(
  ctx: FlowTabContext,
  assignedProjectId: string
): Promise<boolean> {
  const chatState = await evaluate<
    | boolean
    | null
    | {
        pathname: string;
        liveProjectId: string | null;
        editorReady?: boolean;
        submitOrStopReady?: boolean;
        isStreaming: boolean;
        composerDirty: boolean;
      }
  >(
    ctx,
    `/*nt:flow:agent-chat-state*/ (() => {
      const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
      const isVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity || "1") > 0;
      };
      const pathname = location.pathname || "";
      const m = /^\\/project\\/([^/?#]+)/.exec(pathname);
      const root = document.querySelector(c.composerRoot);
      const editorEl = root ? root.querySelector('div.ProseMirror[role="textbox"]') : null;
      const stopEl = document.querySelector(c.stopButtonSelector);
      const submitEl = document.querySelector(c.submitButtonSelector);
      const editorReady = Boolean(editorEl && isVisible(editorEl));
      const submitOrStopReady = Boolean((submitEl && isVisible(submitEl)) || (stopEl && isVisible(stopEl)));
      const composerText = editorEl ? (editorEl.innerText || editorEl.textContent || "").trim() : "";
      const ingredientCount = document.querySelectorAll(c.ingredientChipSelector).length;
      return {
        pathname,
        liveProjectId: m ? m[1] : null,
        editorReady,
        submitOrStopReady,
        isStreaming: Boolean(stopEl && isVisible(stopEl)),
        composerDirty: composerText.length > 0 || ingredientCount > 0
      };
    })()`
  );
  // Fail closed (F62): only navigate away from an existing chat route when we
  // positively observe a visible editor AND settled submit/stop controls on the
  // assigned project with an idle, clean composer.
  if (
    !chatState ||
    typeof chatState !== "object" ||
    typeof chatState.pathname !== "string" ||
    chatState.liveProjectId !== assignedProjectId ||
    chatState.editorReady !== true ||
    chatState.submitOrStopReady !== true ||
    chatState.isStreaming ||
    chatState.composerDirty ||
    !isExistingAgentChatPath(chatState.pathname)
  ) {
    return false;
  }

  await ctx.slot.tab.navigate(`${BASE_URL}/project/${assignedProjectId}/chat/new`, ctx.signal);
  return true;
}

async function ensureProjectComposerReady(
  ctx: FlowTabContext,
  options?: { readonly allowUnifiedAgent?: boolean }
): Promise<{ readonly mode: "direct" | "unified-agent"; readonly projectId: string }> {
  const claimedProjectId = await ensureIsolatedProject(ctx);
  const allowUnifiedAgent = Boolean(options?.allowUnifiedAgent);

  // Wait for either the direct prompt box, unified Creative Agent composer (when
  // allowed for single-shot images/videos), or legacy Agent sidebar/switch toggles (L3, F42, L11, L14).
  // Precedence: direct `flow-prompt-box` (when it does not wrap `flow-creative-agent-prompt-box`,
  // or exposes a direct `.settings-trigger-button`) > unified `flow-creative-agent-prompt-box`
  // (when allowed) > legacy Agent controls requiring a mode transition.
  // Returns "direct", "unified-agent", or (for legacy test stubs) boolean true.
  const loaded = await poll<boolean | "direct" | "unified-agent">(
    ctx,
    `/*nt:flow:project-ready*/ (() => {
      const directBox = document.querySelector(${JSON.stringify(PROMPT_BOX)});
      const agentBox = document.querySelector(${JSON.stringify(FLOW_AGENT_CONTRACT.composerRoot)});
      const hasDirectSettingsTrigger = Boolean(
        directBox &&
        [...directBox.querySelectorAll(".settings-trigger-button")].some(
          (el) => !agentBox || !agentBox.contains(el)
        )
      );
      const hasDirectPromptBox = Boolean(
        directBox &&
        (!agentBox || !directBox.contains(agentBox) || hasDirectSettingsTrigger)
      );
      if (hasDirectPromptBox) return "direct";
      if (${JSON.stringify(allowUnifiedAgent)} && agentBox) {
        return "unified-agent";
      }
      if (
        document.querySelector(${JSON.stringify(AGENT_PANEL_CLOSE)}) ||
        document.querySelector(${JSON.stringify(AGENT_SWITCH)})
      ) {
        return "direct";
      }
      return null;
    })()`,
    READY_TIMEOUT_MS
  );
  if (!loaded) {
    releaseProjectClaim(ctx.slot.id, claimedProjectId);
    throw new Error("The Google Flow project editor did not load. Reload your flow.google.com tab and try again");
  }

  await assertNoBlockingChallenge(ctx);

  // Unified Agent UI detection (L3, F42): when `flow-prompt-box` is absent and
  // `flow-creative-agent-prompt-box` is present, route single-shot image/video
  // generation through a 1-item FlowAgentClient turn carrying the claimed project ID (F40).
  if (allowUnifiedAgent && loaded === "unified-agent") {
    const resetToFreshChat = await ensureFreshAgentChatRoute(ctx, claimedProjectId);
    if (resetToFreshChat) {
      const reloaded = await poll<boolean>(
        ctx,
        `/*nt:flow:agent-ready*/ (() => {
          const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
          const isVisible = (el) => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity || "1") > 0;
          };
          const root = document.querySelector(c.composerRoot);
          if (!root) return false;
          const editor = root.querySelector('div.ProseMirror[role="textbox"]');
          const submit = document.querySelector(c.submitButtonSelector);
          const stop = document.querySelector(c.stopButtonSelector);
          return Boolean(editor && isVisible(editor) && ((submit && isVisible(submit)) || (stop && isVisible(stop))));
        })()`,
        READY_TIMEOUT_MS
      );
      if (!reloaded) {
        releaseProjectClaim(ctx.slot.id, claimedProjectId);
        throw new Error("The Google Flow project editor did not reload cleanly. Reload your flow.google.com tab and try again");
      }
      await assertNoBlockingChallenge(ctx);
      const after = await readFlowPageStatus(ctx);
      if (!after.signedIn) {
        releaseProjectClaim(ctx.slot.id, claimedProjectId);
        throwNotSignedIn(after.href);
      }
      const actualId = projectIdOf(after.pathname);
      if (!actualId || actualId !== claimedProjectId || !tryClaimProject(ctx.slot.id, actualId)) {
        releaseProjectClaim(ctx.slot.id, claimedProjectId);
        throw new Error(
          "Could not maintain an isolated Google Flow project for concurrent generation. Open another project at https://flow.google.com and try again"
        );
      }
      return { mode: "unified-agent", projectId: actualId };
    }
    return { mode: "unified-agent", projectId: claimedProjectId };
  }

  await closeOverlays(ctx);

  // Close the right-hand Flow Agent panel if it is open, then switch Flow Agent mode OFF.
  await evaluate(ctx, `/*nt:flow:disable-agent*/ (() => {
    const closeBtn = document.querySelector(${JSON.stringify(AGENT_PANEL_CLOSE)});
    if (closeBtn) closeBtn.click();
    return Boolean(closeBtn);
  })()`);
  await sleep(300, ctx.signal);

  await evaluate(ctx, `/*nt:flow:direct-mode*/ (() => {
    const sw = document.querySelector(${JSON.stringify(AGENT_SWITCH)});
    if (sw && (sw.classList.contains("checked") || sw.getAttribute("aria-checked") === "true" || sw.getAttribute("aria-pressed") === "true")) {
      sw.click();
      return "toggled";
    }
    return "already-direct";
  })()`);

  const composerReady = await poll<boolean>(
    ctx,
    `/*nt:flow:composer*/ !!(document.querySelector(${JSON.stringify(COMPOSER)}) && document.querySelector(${JSON.stringify(SETTINGS_TRIGGER)}) && !document.querySelector(${JSON.stringify(SETTINGS_TRIGGER)}).hidden)`,
    READY_TIMEOUT_MS
  );
  if (!composerReady) {
    throw new Error(
      "The Google Flow direct media composer did not appear. Turn off Flow Agent mode in your flow.google.com tab and try again"
    );
  }

  // Ensure the "All media" view is active so newly created image/video tiles appear in the grid.
  await evaluate(ctx, `/*nt:flow:all-media*/ (() => {
    const item =
      document.querySelector('button[aria-label="All media"]') ||
      [...document.querySelectorAll("flow-media-filter-bar button")].find(
        (b) => b.querySelector("mat-icon")?.textContent?.trim() === "dashboard"
      ) ||
      [...document.querySelectorAll("mat-sidenav button")].find(
        (b) => b.querySelector("mat-icon")?.textContent?.trim() === "dashboard"
      );
    if (!item) return false;
    if (item.getAttribute("aria-pressed") !== "true") {
      item.click();
    }
    return true;
  })()`);
  await sleep(250, ctx.signal);
  return { mode: "direct", projectId: claimedProjectId };
}

/** Click a radio button inside the open settings overlay matching `predicate`. */
async function clickOverlayRadio(
  ctx: FlowTabContext,
  tag: string,
  predicateJs: string,
  label: string
): Promise<void> {
  const ok = await evaluate<boolean>(ctx, `/*nt:flow:radio:${tag}*/ (() => {
    const ov = document.querySelector(${JSON.stringify(OVERLAY)});
    if (!ov) return false;
    const btn = [...ov.querySelectorAll('button[role="radio"]')].find((b) => (${predicateJs}));
    if (!btn) return false;
    if (btn.getAttribute("aria-checked") !== "true") btn.click();
    return true;
  })()`);
  if (!ok) {
    throw new Error(`Google Flow settings has no "${label}" option`);
  }
  await sleep(250, ctx.signal);
}

/** Select a model from Flow's "Select model family" dropdown inside the open settings overlay. */
async function selectModelInOverlay(ctx: FlowTabContext, menuLabel: string): Promise<void> {
  const current = await evaluate<string | null>(ctx, `/*nt:flow:model-current*/ (() => {
    const btn = document.querySelector(${JSON.stringify(MODEL_DROPDOWN)});
    return btn ? (btn.innerText || "").trim() : null;
  })()`);
  if (!current) {
    throw new Error("Google Flow settings popover has no model selector");
  }
  if (current.includes(menuLabel)) return;

  await evaluate(ctx, `/*nt:flow:model-open*/ (() => {
    const btn = document.querySelector(${JSON.stringify(MODEL_DROPDOWN)});
    if (btn) btn.click();
    return Boolean(btn);
  })()`);

  const menuItems = await poll<string[]>(
    ctx,
    `/*nt:flow:model-items*/ (() => {
      const items = [...document.querySelectorAll(${JSON.stringify(`${OVERLAY} [role="menuitem"]`)})];
      return items.length > 0 ? items.map((i) => (i.innerText || "").trim().replace(/\\s+/g, " ")) : null;
    })()`,
    OVERLAY_TIMEOUT_MS
  );
  if (!menuItems) {
    throw new Error("Google Flow model menu did not open");
  }

  const picked = await evaluate<boolean>(ctx, `/*nt:flow:model-pick*/ (() => {
    const items = [...document.querySelectorAll(${JSON.stringify(`${OVERLAY} [role="menuitem"]`)})];
    const target = items.find((i) => (i.innerText || "").includes(${JSON.stringify(menuLabel)}));
    if (!target) return false;
    target.click();
    return true;
  })()`);
  if (!picked) {
    throw new Error(
      `Google Flow does not offer model "${menuLabel}" on this account. Available: ${menuItems.join(", ")}`
    );
  }
  await sleep(350, ctx.signal);
}

/** Set Omni 1.2 Flash's MDC length slider (`min=0` -> 3s, `max=12` -> 15s) via trusted CDP click. */
async function setLengthSlider(ctx: FlowTabContext, seconds: number): Promise<void> {
  const slider = await evaluate<{
    min: number;
    max: number;
    current: number;
    x: number;
    y: number;
    width: number;
  } | null>(ctx, `/*nt:flow:slider-info*/ (() => {
    const inp = document.querySelector(".cdk-overlay-container input.mdc-slider__input");
    const host = document.querySelector(".cdk-overlay-container mat-slider, .cdk-overlay-container .mdc-slider");
    if (!inp || !host) return null;
    const b = host.getBoundingClientRect();
    return {
      min: Number(inp.min || "0"),
      max: Number(inp.max || "12"),
      current: Number(inp.value || "0"),
      x: b.x,
      y: b.y + b.height / 2,
      width: b.width
    };
  })()`);
  if (!slider || slider.width <= 0) {
    throw new Error("Google Flow video length slider did not appear");
  }
  const targetVal = Math.min(slider.max, Math.max(slider.min, Math.round(seconds) - 3));
  if (slider.current === targetVal) return;

  const span = Math.max(1, slider.max - slider.min);
  const frac = (targetVal - slider.min) / span;
  const clickX = slider.x + slider.width * Math.min(0.99, Math.max(0.01, frac));
  const activeTab = ctx.slot.tab;
  if (activeTab.clickAt) {
    await activeTab.clickAt(clickX, slider.y, ctx.signal);
  } else {
    await evaluate(ctx, `/*nt:flow:slider-fallback*/ (() => {
      const inp = document.querySelector(".cdk-overlay-container input.mdc-slider__input");
      if (!inp) return false;
      inp.value = ${JSON.stringify(String(targetVal))};
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
  }
  await sleep(300, ctx.signal);
}

/**
 * Select `aspectRatio` inside the open settings overlay.
 *
 * Flow renders image aspect ratios as a dropdown menu (`button[aria-label^="Aspect ratio"]`
 * opening `[role="menuitemradio"]` items like `"16:9 Widescreen"`, `"21:9 Cinematic"`)
 * and video aspect ratios as `button[role="radio"]` controls (`crop_16_9` / `crop_9_16`).
 * Support both shapes and match exact `\d+:\d+` tokens so `"1:9"` never collides with `"21:9"`.
 */
async function selectAspectInOverlay(ctx: FlowTabContext, aspectRatio: string): Promise<void> {
  const dropdown = await evaluate<{ present: boolean; current: string | null }>(
    ctx,
    `/*nt:flow:aspect-current*/ (() => {
      const btn = document.querySelector(${JSON.stringify(ASPECT_DROPDOWN)});
      if (!btn) return { present: false, current: null };
      const raw = (btn.getAttribute("aria-label") || "") + " " + (btn.innerText || "");
      const m = /\\b(\\d+:\\d+)\\b/.exec(raw);
      return { present: true, current: m ? m[1] : null };
    })()`
  );

  if (dropdown.present) {
    if (dropdown.current === aspectRatio) return;

    await evaluate(ctx, `/*nt:flow:aspect-open*/ (() => {
      const btn = document.querySelector(${JSON.stringify(ASPECT_DROPDOWN)});
      if (btn) btn.click();
      return Boolean(btn);
    })()`);

    const menuItems = await poll<string[]>(
      ctx,
      `/*nt:flow:aspect-items*/ (() => {
        const items = [...document.querySelectorAll(${JSON.stringify(`${OVERLAY} [role="menuitemradio"], ${OVERLAY} [role="menuitem"]`)})]
          .filter((i) => /\\b\\d+:\\d+\\b/.test(i.innerText || ""));
        return items.length > 0 ? items.map((i) => (i.innerText || "").trim().replace(/\\s+/g, " ")) : null;
      })()`,
      OVERLAY_TIMEOUT_MS
    );
    if (!menuItems) {
      throw new Error("Google Flow aspect ratio menu did not open");
    }

    const picked = await evaluate<boolean>(ctx, `/*nt:flow:aspect-pick*/ (() => {
      const wanted = ${JSON.stringify(aspectRatio)};
      const items = [...document.querySelectorAll(${JSON.stringify(`${OVERLAY} [role="menuitemradio"], ${OVERLAY} [role="menuitem"]`)})];
      const target = items.find((i) => {
        const m = /\\b(\\d+:\\d+)\\b/.exec(i.innerText || "");
        return m && m[1] === wanted;
      });
      if (!target) return false;
      target.click();
      return true;
    })()`);
    if (!picked) {
      throw new Error(
        `Google Flow settings does not offer aspect ratio "${aspectRatio}". Available: ${menuItems.join(", ")}`
      );
    }
    await sleep(250, ctx.signal);
    return;
  }

  const ratioIcon = ASPECT_ICONS[aspectRatio];
  const iconCheck = ratioIcon
    ? `b.querySelector("mat-icon")?.textContent?.trim() === ${JSON.stringify(ratioIcon)} || `
    : "";
  await clickOverlayRadio(
    ctx,
    "aspect",
    `${iconCheck}((/\\b(\\d+:\\d+)\\b/.exec(b.innerText || "")?.[1]) === ${JSON.stringify(aspectRatio)})`,
    aspectRatio
  );
}

/** Configure Flow's settings popover for image generation (`x1`). */
async function configureImageSettings(
  ctx: FlowTabContext,
  spec: FlowImageModelSpec,
  aspectRatio: string,
  resolution?: string | null
): Promise<void> {
  await evaluate(ctx, `/*nt:flow:settings-open*/ (() => {
    document.querySelector(${JSON.stringify(SETTINGS_TRIGGER)})?.click();
    return true;
  })()`);
  const opened = await poll<boolean>(
    ctx,
    `/*nt:flow:settings-ready*/ !!document.querySelector(${JSON.stringify(MODEL_DROPDOWN)})`,
    OVERLAY_TIMEOUT_MS
  );
  if (!opened) throw new Error("Google Flow settings popover did not open");

  await clickOverlayRadio(
    ctx,
    "mode-image",
    'b.querySelector("mat-icon")?.textContent?.trim() === "image"',
    "Image"
  );
  await selectModelInOverlay(ctx, spec.menuLabel);
  await selectAspectInOverlay(ctx, aspectRatio);

  if (resolution && spec.resolutions) {
    const normalized = spec.resolutions.find((r) => r.toLowerCase() === resolution.toLowerCase());
    if (!normalized) {
      await closeOverlays(ctx);
      throw new Error(
        `Google Flow model ${spec.name} does not offer resolution ${resolution}. Use one of ${spec.resolutions.join(", ")}`
      );
    }
    await clickOverlayRadio(
      ctx,
      "resolution",
      `(b.innerText || "").trim().toLowerCase() === ${JSON.stringify(normalized.toLowerCase())}`,
      normalized
    );
  }

  await clickOverlayRadio(ctx, "count-1", '(b.innerText || "").trim() === "x1"', "x1");
  await closeOverlays(ctx);
}

/** Configure Flow's settings popover for video generation (`x1`). */
async function configureVideoSettings(
  ctx: FlowTabContext,
  spec: FlowVideoModelSpec,
  subMode: "frames" | "ingredients",
  aspectRatio: string,
  resolution: string | null | undefined,
  durationSeconds: number | null | undefined
): Promise<void> {
  await evaluate(ctx, `/*nt:flow:settings-open*/ (() => {
    document.querySelector(${JSON.stringify(SETTINGS_TRIGGER)})?.click();
    return true;
  })()`);
  const opened = await poll<boolean>(
    ctx,
    `/*nt:flow:settings-ready*/ !!document.querySelector(${JSON.stringify(MODEL_DROPDOWN)})`,
    OVERLAY_TIMEOUT_MS
  );
  if (!opened) throw new Error("Google Flow settings popover did not open");

  await clickOverlayRadio(
    ctx,
    "mode-video",
    'b.querySelector("mat-icon")?.textContent?.trim() === "videocam"',
    "Video"
  );
  const subIcon = subMode === "frames" ? "crop_free" : "chrome_extension";
  await clickOverlayRadio(
    ctx,
    "submode",
    `b.querySelector("mat-icon")?.textContent?.trim() === ${JSON.stringify(subIcon)}`,
    subMode === "frames" ? "Frames" : "Ingredients"
  );
  await selectModelInOverlay(ctx, spec.menuLabel);
  await selectAspectInOverlay(ctx, aspectRatio);

  if (resolution && spec.resolutions) {
    const normalized = spec.resolutions.find((r) => r.toLowerCase() === resolution.toLowerCase());
    if (!normalized) {
      await closeOverlays(ctx);
      throw new Error(
        `Google Flow model ${spec.name} does not offer resolution ${resolution}. Use one of ${spec.resolutions.join(", ")}`
      );
    }
    await clickOverlayRadio(
      ctx,
      "resolution",
      `(b.innerText || "").trim().toLowerCase().startsWith(${JSON.stringify(normalized.toLowerCase())})`,
      normalized
    );
  }

  if (durationSeconds != null) {
    if (!spec.durations.includes(durationSeconds)) {
      await closeOverlays(ctx);
      throw new Error(
        `Google Flow model ${spec.name} offers ${spec.durations.join(", ")} second clips, not ${durationSeconds}`
      );
    }
    if (spec.durationControl === "slider") {
      await setLengthSlider(ctx, durationSeconds);
    } else {
      await clickOverlayRadio(
        ctx,
        "duration",
        `(b.innerText || "").trim() === ${JSON.stringify(`${durationSeconds}s`)}`,
        `${durationSeconds}s`
      );
    }
  }

  await clickOverlayRadio(ctx, "count-1", '(b.innerText || "").trim() === "x1"', "x1");
  await closeOverlays(ctx);
}

/** Clear any leftover attached chips, frames, and stale prompt text before attaching new inputs. */
async function clearComposerAttachments(ctx: FlowTabContext): Promise<void> {
  await evaluate(ctx, `/*nt:flow:clear-attachments*/ (() => {
    const box = document.querySelector(${JSON.stringify(PROMPT_BOX)});
    if (!box) return 0;
    const removeButtons = [...box.querySelectorAll("button")].filter((b) => {
      if (b.closest(".bottom-controls")) return false;
      const icon = b.querySelector("mat-icon")?.textContent?.trim();
      const aria = (b.getAttribute("aria-label") || "").toLowerCase();
      return icon === "close" || icon === "cancel" || icon === "delete" || aria.includes("remove") || aria.includes("clear");
    });
    for (const b of removeButtons) b.click();
    const pm = document.querySelector(${JSON.stringify(COMPOSER)});
    if (pm) {
      pm.focus();
      if (typeof document.execCommand === "function") {
        document.execCommand("selectAll", false);
        document.execCommand("delete", false);
      }
    }
    return removeButtons.length;
  })()`);
  await sleep(250, ctx.signal);
}

/**
 * Snapshot overlay thumbnail URLs after waiting briefly for lazy-loaded
 * existing project tiles to finish rendering so they are not mistaken for
 * the freshly uploaded image.
 */
async function snapshotSettledOverlayImages(ctx: FlowTabContext): Promise<string[]> {
  let prev: string[] = [];
  for (let i = 0; i < PICKER_SETTLE_MAX_READS; i += 1) {
    const current = await evaluate<string[]>(
      ctx,
      `/*nt:flow:picker-before*/ [...document.querySelectorAll(".cdk-overlay-container img")].map((i) => i.src).filter(Boolean)`
    );
    if (i > 0 && current.length === prev.length && current.every((src, idx) => src === prev[idx])) {
      return current;
    }
    prev = current;
    if (i + 1 < PICKER_SETTLE_MAX_READS) {
      await sleep(PICKER_SETTLE_INTERVAL_MS, ctx.signal);
    }
  }
  return prev;
}

function readComposerAttachmentCount(ctx: FlowTabContext): Promise<number> {
  return evaluate<number>(
    ctx,
    `/*nt:flow:box-imgs*/ Math.max(document.querySelectorAll(${JSON.stringify(BOX_IMAGES_SELECTOR)}).length, document.querySelectorAll(${JSON.stringify(REFERENCE_CHIP_SELECTOR)}).length)`
  );
}

interface FailedUploadTilesSnapshot {
  count: number;
  texts: string[];
}

function readFailedUploadTiles(ctx: FlowTabContext): Promise<FailedUploadTilesSnapshot> {
  return evaluate<FailedUploadTilesSnapshot>(ctx, `/*nt:flow:upload-failed*/ (() => {
    const texts = [];
    for (const t of document.querySelectorAll("flow-tile-container")) {
      if (t.querySelector("flow-pending-tile")) continue;
      if (t.querySelector('img[src*="/asb/"]')) continue;
      const errIcon = [...t.querySelectorAll("mat-icon")].find((i) =>
        /^(warning|error|report)$/i.test(i.textContent?.trim() || "")
      );
      if (!errIcon) continue;
      const text = (t.innerText || t.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 200);
      texts.push(text || "Upload rejected by Google Flow");
    }
    return { count: texts.length, texts };
  })()`);
}

/**
 * Upload one image through an open Flow media picker (`Start` frame, `End` frame,
 * or `Add ingredients`) by intercepting the transient `<input type="file">.click()`
 * (synchronously or asynchronously) or reusing a picker-owned file input so no
 * native OS file dialog opens.
 */
async function uploadImageInOpenPicker(
  ctx: FlowTabContext,
  bytes: Uint8Array,
  filenamePrefix: string,
  expectedBoxImagesAfter: number,
  reopenPicker?: () => Promise<boolean>
): Promise<void> {
  const mime = detectImageMime(bytes);
  const ext = extForImageMime(mime);
  const uploadStem = `${filenamePrefix}-${Date.now().toString(36)}`;
  const filename = `${uploadStem}.${ext}`;

  // Capture baselines BEFORE staging bytes so no async step runs between
  // staging and the cleanup try/finally block (F15).
  const beforeOverlayImgs = await snapshotSettledOverlayImages(ctx);
  const beforeFailed = await readFailedUploadTiles(ctx);

  let stageId: string | null = null;
  let triggered: { ok: boolean; pending?: boolean; reason?: string } = {
    ok: false,
    reason: "Upload media did not open a file input"
  };
  let needsCleanup = true;
  try {
    stageId = await stageBytesInTab(ctx.slot.tab, bytes, ctx.signal);
    const attachToInputJs = `
      const attach = (input, st) => {
        const binary = atob(window.__ntStage[${JSON.stringify(stageId)}]);
        const data = Uint8Array.from(binary, (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([data], ${JSON.stringify(filename)}, { type: ${JSON.stringify(mime)} }));
        input.files = dt.files;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        if (st && typeof st.origClick === "function") {
          HTMLInputElement.prototype.click = st.origClick;
        }
        delete window.__ntUploadState;
        if (window.__ntStage) delete window.__ntStage[${JSON.stringify(stageId)}];
        return { ok: true };
      };
    `;

    triggered = await evaluate<{ ok: boolean; pending?: boolean; reason?: string }>(
      ctx,
      `/*nt:flow:upload-trigger*/ (async () => {
        const origClick = HTMLInputElement.prototype.click;
        const existingInputs = new Set([...document.querySelectorAll('input[type="file"]')]);
        const st = { origClick, existingInputs, captured: null };
        window.__ntUploadState = st;
        HTMLInputElement.prototype.click = function () {
          if (this.type === "file") {
            st.captured = this;
            return;
          }
          return origClick.apply(this, arguments);
        };
        const cleanup = () => {
          HTMLInputElement.prototype.click = origClick;
          delete window.__ntUploadState;
          if (window.__ntStage) delete window.__ntStage[${JSON.stringify(stageId)}];
        };
        try {
          const btn = [...document.querySelectorAll(".cdk-overlay-container button")].find(
            (b) => /upload media/i.test(b.innerText || b.textContent || "")
          );
          if (!btn) {
            cleanup();
            return { ok: false, reason: "no Upload media button in picker" };
          }
          btn.click();
          if (!st.captured) {
            await Promise.resolve();
          }
          const input =
            st.captured ||
            [...document.querySelectorAll('input[type="file"]')].find(
              (el) => !existingInputs.has(el)
            ) ||
            null;
          if (!input) {
            return { ok: false, pending: true };
          }
          ${attachToInputJs}
          return attach(input, st);
        } catch (err) {
          cleanup();
          throw err;
        }
      })()`
    );
    if (!triggered.pending) {
      needsCleanup = false;
    }

    if (triggered.pending) {
      const pollFileInput = (
        allowFallback: boolean
      ): Promise<{ ok: boolean; pending?: boolean; reason?: string }> =>
        evaluate<{ ok: boolean; pending?: boolean; reason?: string }>(
          ctx,
          `/*nt:flow:upload-poll*/ (() => {
            const st = window.__ntUploadState;
            const existingInputs = st && st.existingInputs ? st.existingInputs : new Set();
            let input =
              (st && st.captured) ||
              [...document.querySelectorAll('input[type="file"]')].find(
                (el) => !existingInputs.has(el)
              ) ||
              null;
            if (!input && ${JSON.stringify(allowFallback)}) {
              const ov = document.querySelector(${JSON.stringify(OVERLAY)});
              const box = document.querySelector(${JSON.stringify(PROMPT_BOX)});
              input =
                (ov ? ov.querySelector('input[type="file"]') : null) ||
                (box ? box.querySelector('input[type="file"]') : null) ||
                document.querySelector('body > input[type="file"]');
            }
            if (!input) {
              return ${
                allowFallback
                  ? '{ ok: false, reason: "Upload media did not open a file input" }'
                  : "{ ok: false, pending: true }"
              };
            }
            ${attachToInputJs}
            return attach(input, st);
          })()`
        );

      const waitDeadline = Date.now() + UPLOAD_INPUT_WAIT_MS;
      while (triggered.pending && Date.now() < waitDeadline) {
        await sleep(50, ctx.signal);
        triggered = await pollFileInput(false);
        if (!triggered.pending) {
          needsCleanup = false;
          break;
        }
      }
      if (triggered.pending) {
        triggered = await pollFileInput(true);
        if (triggered.ok) {
          needsCleanup = false;
        }
      }
    }
  } finally {
    if (needsCleanup && stageId) {
      try {
        await ctx.slot.tab.evaluate(
          `/*nt:flow:upload-cleanup*/ (() => {
            const st = window.__ntUploadState;
            if (st && typeof st.origClick === "function") {
              HTMLInputElement.prototype.click = st.origClick;
            }
            delete window.__ntUploadState;
            if (window.__ntStage) delete window.__ntStage[${JSON.stringify(stageId)}];
            return true;
          })()`
        );
      } catch {
        // Best-effort cleanup; ignore if the tab closed or detached.
      }
    }
  }

  if (!triggered.ok) {
    await closeOverlays(ctx);
    throw new Error(`Google Flow could not attach ${filename}: ${triggered.reason ?? "unknown error"}`);
  }

  // Wait for either: (a) blocking confirmation dialog (e.g. "Rights to use this image")
  // or a new failed grid tile, (b) Flow auto-attaching the image directly to the
  // prompt box, or (c) the newly uploaded asset finishing in the picker so we can
  // click it to attach (matching button.asset-item even without an <img> thumbnail,
  // and never clicking a stale pre-selected asset or premature "Add to prompt").
  const startedAt = Date.now();
  const deadline = startedAt + UPLOAD_TIMEOUT_MS;
  let selectedFromOverlay = false;
  let selectedWithoutImg = false;
  let selectedAt = 0;
  let clickedAddButton = false;
  let refreshedPicker = false;
  const triedKeys: string[] = [];

  while (Date.now() < deadline) {
    await sleep(400, ctx.signal);
    await assertNoBlockingChallenge(ctx, { allowMediaPicker: true });

    const currentFailed = await readFailedUploadTiles(ctx);
    if (currentFailed.count > beforeFailed.count) {
      const remainingBaseline = [...beforeFailed.texts];
      let failureText: string | null = null;
      for (const text of currentFailed.texts) {
        const idx = remainingBaseline.indexOf(text);
        if (idx >= 0) {
          remainingBaseline.splice(idx, 1);
        } else {
          failureText = text;
          break;
        }
      }
      await closeOverlays(ctx);
      throw new Error(
        `Google Flow upload failed: ${failureText ?? currentFailed.texts[0] ?? "Upload rejected by Google Flow"}`
      );
    }

    const boxImages = await readComposerAttachmentCount(ctx);
    if (boxImages >= expectedBoxImagesAfter) {
      await closeOverlays(ctx);
      return;
    }

    const allowRetryFresh =
      selectedFromOverlay && Date.now() - selectedAt >= PICKER_RETRY_SELECTION_MS;

    if (allowRetryFresh && selectedWithoutImg && !refreshedPicker && reopenPicker) {
      refreshedPicker = true;
      await closeOverlays(ctx);
      const reopened = await reopenPicker();
      if (reopened) {
        triedKeys.length = 0;
        selectedFromOverlay = false;
        selectedWithoutImg = false;
        clickedAddButton = false;
        continue;
      }
    }

    if (!selectedFromOverlay || allowRetryFresh) {
      const result = await evaluate<
        { selected: boolean; added: boolean; key?: string | null; src?: string | null; hadImg?: boolean } | boolean
      >(ctx, `/*nt:flow:pick-uploaded*/ (() => {
        const before = new Set(${JSON.stringify(beforeOverlayImgs)});
        const tried = new Set(${JSON.stringify(triedKeys)});
        const wantedName = ${JSON.stringify(filename.toLowerCase())};
        const wantedStem = ${JSON.stringify(uploadStem.toLowerCase())};
        const ov = document.querySelector(${JSON.stringify(OVERLAY)});
        if (!ov) return { selected: false, added: false, key: null, hadImg: false };
        const isEnabled = (el) =>
          Boolean(el && !el.disabled && el.getAttribute("aria-disabled") !== "true");
        const normalizeText = (el) =>
          (el.innerText || el.textContent || "").trim().replace(/\\s+/g, " ");
        const matchesUploadName = (text) => {
          const lower = text.toLowerCase();
          return lower.includes(wantedName) || lower.includes(wantedStem);
        };

        const items = [...ov.querySelectorAll('button.asset-item, [role="option"]')];
        const stillUploading = items.some((el) => {
          const text = normalizeText(el);
          return matchesUploadName(text) && /\\buploading\\b/i.test(text);
        });
        if (stillUploading) {
          return { selected: false, added: false, key: null, hadImg: false };
        }

        for (const opt of items) {
          if (!isEnabled(opt)) continue;
          const text = normalizeText(opt);
          if (!matchesUploadName(text)) continue;
          if (/\\buploading\\b/i.test(text)) continue;
          const optImg = opt.querySelector("img");
          const imgSrc = optImg && optImg.src && optImg.complete !== false ? optImg.src : null;
          const key = imgSrc || text.toLowerCase();
          if (!key || tried.has(key)) continue;
          opt.click();
          return { selected: true, added: false, key, hadImg: Boolean(imgSrc) };
        }

        // Flow's named asset rows refresh thumbnail URLs asynchronously (ANqvLO... -> AEOJRH...),
        // so never fall back to arbitrary !before.has(src) when named rows exist.
        const hasNamedItems = items.some((el) => normalizeText(el).length > 0);
        if (hasNamedItems) {
          return { selected: false, added: false, key: null, hadImg: false };
        }

        const imgs = [...ov.querySelectorAll("img")].filter((i) => i.src && i.complete !== false);
        const freshImg = imgs.find((i) => !before.has(i.src) && !tried.has(i.src));
        if (freshImg) {
          const clickable = freshImg.closest('button, [role="option"], [role="button"]') || freshImg;
          clickable.click();
          return { selected: true, added: false, key: freshImg.src, hadImg: true };
        }
        return { selected: false, added: false, key: null, hadImg: false };
      })()`);
      if (typeof result === "boolean") {
        if (result) {
          selectedFromOverlay = true;
          selectedWithoutImg = false;
          selectedAt = Date.now();
          clickedAddButton = true;
        }
      } else if (result?.selected) {
        selectedFromOverlay = true;
        selectedWithoutImg = result.hadImg === false;
        selectedAt = Date.now();
        clickedAddButton = result.added;
        const key = result.key ?? result.src ?? null;
        if (key && !triedKeys.includes(key)) {
          triedKeys.push(key);
        }
      }
    } else if (!clickedAddButton) {
      const added = await evaluate<boolean>(ctx, `/*nt:flow:add-to-prompt*/ (() => {
        const ov = document.querySelector(${JSON.stringify(OVERLAY)});
        if (!ov) return false;
        const addBtn = [...ov.querySelectorAll("button")].find((b) => /add to prompt/i.test(b.innerText || b.textContent || ""));
        if (!addBtn || addBtn.disabled || addBtn.getAttribute("aria-disabled") === "true") return false;
        addBtn.click();
        return true;
      })()`);
      if (added) clickedAddButton = true;
    }
  }
  await closeOverlays(ctx);
  throw new Error(`Google Flow upload for ${filename} did not attach within ${UPLOAD_TIMEOUT_MS / 1000}s`);
}

/** Attach one or more reference images through the Ingredients `+` picker. */
async function attachIngredientImages(
  ctx: FlowTabContext,
  images: readonly Uint8Array[]
): Promise<void> {
  if (images.length === 0) return;
  if (images.length > MAX_REFERENCE_IMAGES) {
    throw new Error(`Google Flow takes at most ${MAX_REFERENCE_IMAGES} reference images, not ${images.length}`);
  }
  const openIngredientsPicker = async (): Promise<boolean> => {
    const opened = await evaluate<boolean>(ctx, `/*nt:flow:ingredients-open*/ (() => {
      const btn = document.querySelector(${JSON.stringify(ADD_INGREDIENTS_BUTTON)});
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    if (!opened) return false;
    const ready = await poll<boolean>(
      ctx,
      `/*nt:flow:ingredients-ready*/ [...document.querySelectorAll(".cdk-overlay-container button")].some((b) => /upload media/i.test(b.innerText || b.textContent || ""))`,
      OVERLAY_TIMEOUT_MS
    );
    return Boolean(ready);
  };

  let attached = await readComposerAttachmentCount(ctx);
  for (const [index, bytes] of images.entries()) {
    const opened = await evaluate<boolean>(ctx, `/*nt:flow:ingredients-open*/ (() => {
      const btn = document.querySelector(${JSON.stringify(ADD_INGREDIENTS_BUTTON)});
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    if (!opened) {
      throw new Error("Google Flow composer has no Add ingredients button");
    }
    const ready = await poll<boolean>(
      ctx,
      `/*nt:flow:ingredients-ready*/ [...document.querySelectorAll(".cdk-overlay-container button")].some((b) => /upload media/i.test(b.innerText || b.textContent || ""))`,
      OVERLAY_TIMEOUT_MS
    );
    if (!ready) {
      await closeOverlays(ctx);
      throw new Error("Google Flow ingredients picker did not open");
    }
    attached += 1;
    await uploadImageInOpenPicker(
      ctx,
      bytes,
      `reference-${index + 1}`,
      attached,
      openIngredientsPicker
    );
  }
}

/** Attach start frame (and optional end frame) in Video `Frames` mode. */
async function attachVideoFrames(
  ctx: FlowTabContext,
  startImage: Uint8Array,
  endImage?: Uint8Array | null
): Promise<void> {
  const openChip = async (chipIndex: 0 | 1, name: string): Promise<void> => {
    const clicked = await evaluate<boolean>(ctx, `/*nt:flow:frame-chip*/ (() => {
      const chips = [...document.querySelectorAll("flow-ingredient-bar .frame-trigger button")];
      const chip = chips[${chipIndex}];
      if (!chip) return false;
      chip.click();
      return true;
    })()`);
    if (!clicked) {
      throw new Error(`Google Flow Frames composer has no ${name} frame slot`);
    }
    const ready = await poll<boolean>(
      ctx,
      `/*nt:flow:frame-picker*/ [...document.querySelectorAll(".cdk-overlay-container button")].some((b) => /upload media/i.test(b.innerText || b.textContent || ""))`,
      OVERLAY_TIMEOUT_MS
    );
    if (!ready) {
      await closeOverlays(ctx);
      throw new Error(`Google Flow ${name} frame picker did not open`);
    }
  };

  let attached = await readComposerAttachmentCount(ctx);
  await openChip(0, "Start");
  attached += 1;
  await uploadImageInOpenPicker(ctx, startImage, "start-frame", attached);

  if (endImage && endImage.length > 0) {
    await openChip(1, "End");
    attached += 1;
    await uploadImageInOpenPicker(ctx, endImage, "end-frame", attached);
  }
}

interface TileSnapshot {
  kind: "image" | "video";
  mediaId: string | null;
  baseUrl: string | null;
  pending: boolean;
  failedText: string | null;
}

interface GridSnapshot {
  tiles: TileSnapshot[];
  pendingCount: number;
  snackbar: string | null;
}

/** Read the current grid tiles and any error snackbar in one page evaluation. */
async function readGridSnapshot(ctx: FlowTabContext): Promise<GridSnapshot> {
  return evaluate<GridSnapshot>(ctx, `/*nt:flow:grid*/ (() => {
    const strip = (u) => (u ? u.replace(/=[^=/]+$/, "") : null);
    const tiles = [...document.querySelectorAll("flow-tile-container")].map((t) => {
      const isVideo = Boolean(t.querySelector("flow-video-tile"));
      const pending = Boolean(t.querySelector("flow-pending-tile"));
      const mediaEl = t.querySelector("[data-media-id]");
      const mediaId = mediaEl ? mediaEl.getAttribute("data-media-id") : null;
      let rawUrl = null;
      if (isVideo) {
        const v = t.querySelector("flow-video-tile video");
        const thumb = t.querySelector("flow-video-tile img.thumbnail, flow-video-tile img");
        rawUrl = v?.src || v?.querySelector("source")?.src || thumb?.src || null;
      } else {
        const img = t.querySelector("flow-image-tile img");
        rawUrl = img?.src || null;
      }
      const hasAsb = typeof rawUrl === "string" && rawUrl.includes("/asb/");
      const errIcon = [...t.querySelectorAll("mat-icon")].find((i) => /error|warning|report/i.test(i.textContent?.trim() || ""));
      const failedText = !pending && !hasAsb && errIcon ? (t.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 200) : null;
      return {
        kind: isVideo ? "video" : "image",
        mediaId,
        baseUrl: hasAsb ? strip(rawUrl) : null,
        pending,
        failedText
      };
    });
    const pendingCount = document.querySelectorAll("flow-pending-tile").length;
    const snackEl = document.querySelector(".mat-mdc-snack-bar-container, [role=alert]");
    const snackbar = snackEl ? (snackEl.innerText || "").trim().slice(0, 300) || null : null;
    return { tiles, pendingCount, snackbar };
  })()`);
}

/**
 * What the reused project's grid held before this request submitted. Tiles in
 * it belong to earlier requests, so the wait for this request's result
 * ignores them whether they later finish or fail.
 */
interface GridBaseline {
  urls: ReadonlySet<string>;
  mediaIds: ReadonlySet<string>;
  /** Failed tiles with no media ID, counted per kind and text. */
  failed: ReadonlyMap<string, number>;
  pendingCount: number;
  tileCount: number;
}

function failedTileKey(tile: TileSnapshot): string {
  return `${tile.kind}\n${tile.failedText ?? ""}`;
}

/**
 * Read the grid as the baseline for one request. A pending tile with no media
 * ID cannot be told apart from the tile this request is about to add, so the
 * read waits for such tiles to settle first and fails before any credits are
 * spent when they do not.
 */
async function readGridBaseline(ctx: FlowTabContext, timeoutMs: number): Promise<GridBaseline> {
  const started = Date.now();
  let grid = await readGridSnapshot(ctx);
  while (grid.tiles.some((tile) => tile.pending && tile.mediaId === null)) {
    // Release the provider-wide submit lock while waiting for an earlier
    // anonymous pending tile on THIS tab so sibling tabs keep submitting.
    grid = await ctx.slot.yieldSubmitLock(async () => {
      let current = grid;
      while (current.tiles.some((tile) => tile.pending && tile.mediaId === null)) {
        if (Date.now() - started > timeoutMs) {
          throw new Error(
            `Google Flow is still running an earlier generation after ${timeoutMs / 1000}s. Wait for it to finish and try again`
          );
        }
        await sleep(IMAGE_POLL_INTERVAL_MS, ctx.signal);
        await assertNoBlockingChallenge(ctx);
        current = await readGridSnapshot(ctx);
      }
      return current;
    });
    // Revalidate project ownership after re-acquiring the submit lock.
    const claimedId = slotProjects.get(ctx.slot.id);
    if (claimedId) {
      const currentStatus = await readFlowPageStatus(ctx);
      if (projectIdOf(currentStatus.pathname) !== claimedId) {
        throw new Error(
          "Google Flow tab navigated away from its assigned project before submission. Try again"
        );
      }
    }
  }
  const failed = new Map<string, number>();
  for (const tile of grid.tiles) {
    if (tile.failedText && tile.mediaId === null) {
      const key = failedTileKey(tile);
      failed.set(key, (failed.get(key) ?? 0) + 1);
    }
  }
  return {
    urls: new Set(grid.tiles.map((t) => t.baseUrl).filter((u): u is string => Boolean(u))),
    mediaIds: new Set(grid.tiles.map((t) => t.mediaId).filter((id): id is string => Boolean(id))),
    failed,
    pendingCount: grid.pendingCount,
    tileCount: grid.tiles.length
  };
}

/**
 * Type `prompt` into Flow's ProseMirror composer without deleting inline
 * ingredient chips (F1), then click Start generation with a trusted CDP click.
 */
async function submitPrompt(
  ctx: FlowTabContext,
  prompt: string,
  beforePendingCount: number,
  beforeTileCount: number
): Promise<void> {
  const hasPromptText = Boolean(prompt.trim());
  await evaluate(ctx, `/*nt:flow:type*/ (() => {
    const pm = document.querySelector(${JSON.stringify(COMPOSER)});
    if (!pm) throw new Error("Google Flow prompt box disappeared");
    pm.focus();
    const chipSel = ${JSON.stringify(INLINE_CHIP_SELECTOR)};
    const hasInlineChips = Boolean(pm.querySelector(chipSel));
    const textToInsert = ${JSON.stringify(prompt)};
    if (hasInlineChips) {
      // Preserve attached inline ingredient chips: remove only standalone text
      // nodes outside chip elements, then collapse caret after the chips.
      const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
      const staleTextNodes = [];
      let current = walker.nextNode();
      while (current) {
        const parentEl = current.parentElement;
        if (!parentEl || !parentEl.closest(chipSel)) {
          staleTextNodes.push(current);
        }
        current = walker.nextNode();
      }
      for (const node of staleTextNodes) {
        if (node.parentNode) node.parentNode.removeChild(node);
      }
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel && document.createRange) {
        const range = document.createRange();
        const target = pm.lastElementChild && pm.lastElementChild.tagName === "P" ? pm.lastElementChild : pm;
        range.selectNodeContents(target);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      if (textToInsert) {
        const inserted =
          typeof document.execCommand === "function" &&
          document.execCommand("insertText", false, ${JSON.stringify(prompt)});
        if (!inserted) {
          const target = pm.lastElementChild && pm.lastElementChild.tagName === "P" ? pm.lastElementChild : pm;
          target.appendChild(document.createTextNode(textToInsert));
          pm.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    } else {
      if (typeof document.execCommand === "function") {
        document.execCommand("selectAll", false);
        document.execCommand("delete", false);
      } else {
        pm.textContent = "";
      }
      if (textToInsert) {
        const inserted =
          typeof document.execCommand === "function" &&
          document.execCommand("insertText", false, ${JSON.stringify(prompt)});
        if (!inserted) {
          pm.textContent = textToInsert;
          pm.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    }
    return true;
  })()`);
  await sleep(350, ctx.signal);

  const ready = await poll<boolean>(
    ctx,
    `/*nt:flow:submit-ready*/ (() => {
      const btn = document.querySelector(${JSON.stringify(GENERATE_BUTTON)});
      return Boolean(btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true");
    })()`,
    SUBMIT_READY_TIMEOUT_MS
  );
  if (!ready) {
    throw new Error("Google Flow did not enable the generate button (prompt may be empty or upload incomplete)");
  }

  await trustedClick(ctx, GENERATE_BUTTON, "Start generation button");

  const started = await poll<boolean>(
    ctx,
    `/*nt:flow:started*/ (() => {
      const pending = document.querySelectorAll("flow-pending-tile").length;
      const tiles = document.querySelectorAll("flow-tile-container").length;
      const pmEl = document.querySelector(${JSON.stringify(COMPOSER)});
      const pmText = (pmEl?.innerText || pmEl?.textContent || "").trim();
      const captcha = [...document.querySelectorAll('iframe[src*="recaptcha"]')].some((f) => {
        const src = f.getAttribute("src") || "";
        const r = f.getBoundingClientRect();
        return src.includes("bframe") && r.width > 20 && r.height > 20;
      });
      const snackEl = document.querySelector(".mat-mdc-snack-bar-container, [role=alert]");
      const snack = Boolean((snackEl?.innerText || snackEl?.textContent || "").trim());
      return pending > ${beforePendingCount} || tiles > ${beforeTileCount} || (${JSON.stringify(hasPromptText)} && pmText.length === 0) || captcha || snack;
    })()`,
    SUBMIT_START_TIMEOUT_MS
  );

  await assertNoBlockingChallenge(ctx);
  if (!started) {
    throw new Error(
      "Google Flow did not start generation after clicking submit. Bring the flow.google.com tab to the front and try again"
    );
  }
}

/** Wait until a newly generated image or video tile completes, then return its base `/asb/` URL. */
async function awaitGeneratedAsset(
  ctx: FlowTabContext,
  kind: "image" | "video",
  baseline: GridBaseline,
  timeoutMs: number
): Promise<string> {
  const intervalMs = kind === "video" ? VIDEO_POLL_INTERVAL_MS : IMAGE_POLL_INTERVAL_MS;
  const started = Date.now();
  let failures = 0;
  let sawPending = false;
  let pendingGoneAt: number | null = null;
  let lastSnackbar: string | null = null;

  for (;;) {
    await sleep(intervalMs, ctx.signal);
    try {
      await assertNoBlockingChallenge(ctx);
      const grid = await readGridSnapshot(ctx);
      failures = 0;
      if (grid.snackbar) lastSnackbar = grid.snackbar;

      // A tile of our kind that the baseline does not account for is this
      // request's: a failure fails it, a completed one is its result.
      const staleFailed = new Map(baseline.failed);
      for (const tile of grid.tiles) {
        if (tile.kind !== kind) continue;
        if (tile.mediaId !== null && baseline.mediaIds.has(tile.mediaId)) continue;
        if (tile.failedText) {
          const key = failedTileKey(tile);
          const stale = tile.mediaId === null ? (staleFailed.get(key) ?? 0) : 0;
          if (stale > 0) {
            staleFailed.set(key, stale - 1);
            continue;
          }
          throw new Error(`Google Flow ${kind} generation failed: ${tile.failedText}`);
        }
        const isFresh =
          tile.mediaId !== null || (tile.baseUrl !== null && !baseline.urls.has(tile.baseUrl));
        if (!isFresh) continue;

        // Images render their full `/asb/` img URL as soon as ready (even while the
        // pending overlay fades out); videos settle once `flow-pending-tile` detaches.
        if (tile.baseUrl && (kind === "image" || !tile.pending)) {
          log.info("Google Flow generation finished", {
            kind,
            mediaId: tile.mediaId,
            seconds: Math.round((Date.now() - started) / 1000)
          });
          return tile.baseUrl;
        }
      }

      if (grid.pendingCount > 0) {
        sawPending = true;
        pendingGoneAt = null;
      } else if (sawPending) {
        pendingGoneAt ??= Date.now();
        if (Date.now() - pendingGoneAt > MISSING_TILE_GRACE_MS) {
          throw new Error(
            `Google Flow ${kind} generation ended without producing media${lastSnackbar ? `: ${lastSnackbar}` : ""}`
          );
        }
      }
    } catch (error) {
      if (isFatalTabError(error)) {
        ctx.slot.invalidate();
        throw error;
      }
      if (
        ctx.signal?.aborted ||
        error instanceof WebProviderContractError ||
        (error instanceof Error &&
          (error.message.startsWith("Google Flow ") || error.name === "AbortError"))
      ) {
        throw error;
      }
      failures += 1;
      log.warn("Google Flow poll failed", {
        kind,
        failures,
        error: error instanceof Error ? error.message : String(error)
      });
      if (failures > MAX_POLL_FAILURES) throw error;
    }

    if (Date.now() - started > timeoutMs) {
      ctx.slot.invalidate();
      throw new Error(
        `Google Flow ${kind} generation did not finish within ${timeoutMs / 1000}s${lastSnackbar ? ` (${lastSnackbar})` : ""}`
      );
    }
  }
}

/** One item submitted to {@link GoogleFlowProvider.generateImageBatch}. */
export interface FlowImageBatchItem {
  readonly id?: string;
  readonly prompt: string;
  readonly images?: readonly Uint8Array[];
  readonly negativePrompt?: string | null;
  /** Optional per-item cancellation signal. */
  readonly signal?: AbortSignal;
}

/** Options shared across a batch of Flow image requests. */
export interface FlowImageBatchOptions {
  readonly modelId: string;
  readonly aspectRatio?: string | null;
  readonly resolution?: string | null;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly signal?: AbortSignal;
  /** Fall back to direct single-shot generation for safe pre-submission failures. Defaults to true. */
  readonly fallbackToDirect?: boolean;
  /**
   * Explicitly opt in to temporarily switching Flow's 'Confirm before generating'
   * preference from 'Always' to 'Never' (restored in finally). Defaults to false.
   */
  readonly allowDisableConfirmation?: boolean;
}

/** Per-item outcome returned by {@link GoogleFlowProvider.generateImageBatch}. */
export interface FlowImageBatchOutcome {
  readonly index: number;
  readonly id: string;
  readonly ok: boolean;
  readonly bytes?: Uint8Array;
  readonly mediaId?: string | null;
  readonly error?: string;
  /** Original typed error when this item failed due to a terminal blocker (F2). */
  readonly errorCause?: unknown;
  readonly via: "agent-batch" | "direct-fallback";
}

interface DeduplicatedChunk {
  readonly indices: readonly number[];
  readonly items: readonly FlowBatchItemRequest[];
  readonly references: readonly FlowReferenceInput[];
}

/**
 * Partition `items` into Flow Agent chunks obeying both the 24-item batch limit
 * and the 100-unique-reference limit, deduplicating identical reference images
 * by SHA-256 hash within each chunk.
 */
function partitionAndDeduplicateImageBatch(
  items: readonly FlowImageBatchItem[]
): DeduplicatedChunk[] {
  const chunks: DeduplicatedChunk[] = [];
  let curIndices: number[] = [];
  let curItems: FlowBatchItemRequest[] = [];
  let curRefs: FlowReferenceInput[] = [];
  let curHashToKey = new Map<string, string>();

  const flush = (): void => {
    if (curItems.length === 0) {
      return;
    }
    chunks.push({ indices: curIndices, items: curItems, references: curRefs });
    curIndices = [];
    curItems = [];
    curRefs = [];
    curHashToKey = new Map<string, string>();
  };

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const rawImages = (item.images ?? []).filter((b) => b instanceof Uint8Array && b.byteLength > 0);
    const uniqueHashes = rawImages.map((bytes) => ({
      bytes,
      hash: createHash("sha256").update(bytes).digest("hex")
    }));
    const newUniqueCount = new Set(
      uniqueHashes.filter((u) => !curHashToKey.has(u.hash)).map((u) => u.hash)
    ).size;

    if (
      curItems.length >= FLOW_AGENT_MAX_BATCH_SIZE ||
      (curItems.length > 0 && curRefs.length + newUniqueCount > FLOW_AGENT_MAX_REFERENCES)
    ) {
      flush();
    }

    const refKeys: string[] = [];
    const seenInItem = new Set<string>();
    for (const { bytes, hash } of uniqueHashes) {
      let key = curHashToKey.get(hash);
      if (!key) {
        const refNum = curRefs.length + 1;
        key = `ref-${refNum}`;
        curHashToKey.set(hash, key);
        curRefs.push({ key, label: `Ref ${refNum}`, bytes });
      }
      if (!seenInItem.has(key)) {
        seenInItem.add(key);
        refKeys.push(key);
      }
    }

    const promptText = buildPromptText(item.prompt, item.negativePrompt);
    curIndices.push(i);
    curItems.push({
      id: item.id ?? `item-${i + 1}`,
      prompt: promptText,
      referenceKeys: refKeys
    });
  }
  flush();
  return chunks;
}

/**
 * Restore a project's confirmation preference that an earlier opted-in batch left
 * changed. Throws when it cannot, unless this batch opts in too (`allowUnresolved`).
 * Call it under the submit lock.
 */
async function reconcileConfirmPreference(
  client: FlowAgentClient,
  projectId: string,
  signal: AbortSignal | undefined,
  allowUnresolved = false
): Promise<void> {
  const previousConfirm = confirmRestoreQuarantine.get(projectId);
  if (previousConfirm === undefined) {
    return;
  }
  // Verify the tab is still on the claimed project before touching settings (F40).
  await client.probeContract(
    { allowStreaming: true, allowOwnedComposer: true, expectedProjectId: projectId },
    signal
  );
  const reconciled = await client.restoreSettings(
    { previousConfirm, changedConfirm: true },
    { expectedProjectId: projectId }
  );
  if (reconciled) {
    confirmRestoreQuarantine.delete(projectId);
  } else if (!allowUnresolved) {
    throw new FlowAgentError(
      "FLOW_CHALLENGE_DETECTED",
      "settings",
      `Google Flow confirmation preference could not be restored to "${previousConfirm}" after an earlier opted-in batch; refusing ordinary submission until confirmation state is reconciled in Chrome`
    );
  }
}

/**
 * Ensure the Flow tab is signed in and inside an isolated `/project/<id>` page
 * with the Creative Agent composer rendered (without switching Agent mode off).
 */
async function ensureProjectPageForAgent(ctx: FlowTabContext): Promise<string> {
  const assignedProjectId = await ensureIsolatedProject(ctx);

  const waitForAgentReady = async (requireAgentOnly: boolean): Promise<void> => {
    const ready = await poll<boolean>(
      ctx,
      `/*nt:flow:agent-ready*/ (() => {
        const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
        const isVisible = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity || "1") > 0;
        };
        const root = document.querySelector(c.composerRoot);
        if (!${JSON.stringify(requireAgentOnly)}) {
          const directBox = document.querySelector(${JSON.stringify(PROMPT_BOX)});
          const hasDirectSettingsTrigger = Boolean(
            directBox &&
            [...directBox.querySelectorAll(".settings-trigger-button")].some(
              (el) => !root || !root.contains(el)
            )
          );
          if (
            directBox &&
            isVisible(directBox) &&
            (!root || !directBox.contains(root) || hasDirectSettingsTrigger)
          ) {
            return true;
          }
        }
        if (!root) return false;
        const editor = root.querySelector('div.ProseMirror[role="textbox"]');
        const submit = document.querySelector(c.submitButtonSelector);
        const stop = document.querySelector(c.stopButtonSelector);
        return Boolean(editor && isVisible(editor) && ((submit && isVisible(submit)) || (stop && isVisible(stop))));
      })()`,
      READY_TIMEOUT_MS
    );
    if (!ready) {
      releaseProjectClaim(ctx.slot.id, assignedProjectId);
      throw new Error(
        "The Google Flow Agent composer did not finish loading. Reload your flow.google.com tab and try again"
      );
    }
  };

  await waitForAgentReady(false);
  const resetToFreshChat = await ensureFreshAgentChatRoute(ctx, assignedProjectId);
  if (resetToFreshChat) {
    await waitForAgentReady(true);
  }
  await assertNoBlockingChallenge(ctx);

  // Revalidate exclusive ownership of the EXACT assigned project (F9, F64).
  const after = await readFlowPageStatus(ctx);
  if (!after.signedIn) {
    releaseProjectClaim(ctx.slot.id, assignedProjectId);
    throwNotSignedIn(after.href);
  }
  const actualId = projectIdOf(after.pathname);
  if (!actualId || actualId !== assignedProjectId || !tryClaimProject(ctx.slot.id, actualId)) {
    releaseProjectClaim(ctx.slot.id, assignedProjectId);
    throw new Error(
      "Could not maintain an isolated Google Flow project for concurrent generation. Open another project at https://flow.google.com and try again"
    );
  }
  return actualId;
}

interface PendingCoalescedImage {
  readonly prompt: string;
  readonly images: readonly Uint8Array[];
  readonly negativePrompt?: string | null;
  readonly signal?: AbortSignal;
  readonly resolve: (bytes: Uint8Array) => void;
  readonly reject: (error: unknown) => void;
  settled: boolean;
  abortHandler?: () => void;
}

interface CoalescingBucket {
  readonly key: string;
  readonly modelId: string;
  readonly ratio: string;
  readonly resolution?: string | null;
  readonly entries: PendingCoalescedImage[];
  timer: ReturnType<typeof setTimeout> | null;
}

const coalescingBuckets = new Map<string, CoalescingBucket>();

function createAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const err = new Error(typeof reason === "string" && reason ? reason : "Aborted");
  err.name = "AbortError";
  return err;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  if (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") {
    return true;
  }
  return false;
}

function linkAbortSignals(
  primary?: AbortSignal,
  secondary?: AbortSignal
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (!primary) return { signal: secondary, cleanup: () => {} };
  if (!secondary) return { signal: primary, cleanup: () => {} };
  const controller = new AbortController();
  if (primary.aborted) {
    controller.abort(createAbortError(primary));
    return { signal: controller.signal, cleanup: () => {} };
  }
  if (secondary.aborted) {
    controller.abort(createAbortError(secondary));
    return { signal: controller.signal, cleanup: () => {} };
  }
  const onPrimary = (): void => controller.abort(createAbortError(primary));
  const onSecondary = (): void => controller.abort(createAbortError(secondary));
  primary.addEventListener("abort", onPrimary, { once: true });
  secondary.addEventListener("abort", onSecondary, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      primary.removeEventListener("abort", onPrimary);
      secondary.removeEventListener("abort", onSecondary);
    }
  };
}

/**
 * Explicit safe allowlist of pre-submission failures that may fall back from
 * Flow Agent batch mode to direct single-shot generation.
 *
 * Never permits fallback after submission (`submitted === true`), on CAPTCHA or
 * confirmation challenges, sign-in loss, agent stall cards, aborts, or unknown
 * runtime errors.
 */
function canFallbackToDirect(error: unknown, submitted: boolean): boolean {
  if (submitted) {
    return false;
  }
  if (isAbortError(error)) {
    return false;
  }
  if (error instanceof WebProviderContractError) {
    return false;
  }
  if (error instanceof FlowAgentError) {
    if (error.diagnostics.submitted === true) {
      return false;
    }
    if (
      error.code === "FLOW_DOM_CHANGED" &&
      (error.phase === "probe" || error.phase === "settings" || error.phase === "compose")
    ) {
      return true;
    }
    if (error.code === "FLOW_MODEL_OPTION_MISSING" && error.phase === "settings") {
      return true;
    }
    if (error.code === "FLOW_MENTION_SCHEMA_CHANGED" && error.phase === "compose") {
      return true;
    }
    return false;
  }
  return false;
}

function buildPromptText(prompt: string, negativePrompt?: string | null): string {
  return [
    prompt.trim(),
    negativePrompt?.trim() ? `Avoid: ${negativePrompt.trim()}` : ""
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Google Flow (`flow.google.com`) image and video provider driven through the
 * user's signed-in Chrome tab via the NodeTool extension. Local installs only.
 */
export class GoogleFlowProvider extends BaseProvider {
  static override requiredSecrets(): string[] {
    return [];
  }

  constructor(_secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.GOOGLE_FLOW);
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "text_to_image",
      "image_to_image",
      "text_to_video",
      "image_to_video",
      "reference_to_video"
    ];
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("google_flow does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("google_flow does not support chat generation");
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return [...GOOGLE_FLOW_IMAGE_MODELS];
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [...GOOGLE_FLOW_VIDEO_MODELS];
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    return this.runImageGeneration(params.model.id, params.prompt, [], {
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      width: params.width,
      height: params.height,
      negativePrompt: params.negativePrompt,
      batchScope: params.batchScope,
      signal: params.signal
    });
  }

  override async imageToImage(
    images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    if (images.length === 0) {
      throw new Error("imageToImage needs at least one source image");
    }
    return this.runImageGeneration(params.model.id, params.prompt, images, {
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      width: params.targetWidth,
      height: params.targetHeight,
      negativePrompt: params.negativePrompt,
      batchScope: params.batchScope,
      signal: params.signal
    });
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    const refs = (params.references ?? []).map((r) => r.image);
    return this.runVideoGeneration(params.model.id, params.prompt, {
      subMode: "ingredients",
      ingredientImages: refs,
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      durationSeconds: params.durationSeconds,
      negativePrompt: params.negativePrompt,
      timeoutSeconds: params.timeoutSeconds,
      signal: params.signal
    });
  }

  override async imageToVideo(
    image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    const refs = (params.references ?? [])
      .map((r) => r.image)
      .filter((b) => b.length > 0);
    if (refs.length > 0) {
      const ingredientImages =
        params.endImage && params.endImage.length > 0
          ? [image, params.endImage, ...refs]
          : [image, ...refs];
      return this.runVideoGeneration(params.model.id, params.prompt ?? "", {
        subMode: "ingredients",
        startImage: image,
        endImage: params.endImage ?? null,
        ingredientImages,
        extraReferenceImages: refs,
        aspectRatio: params.aspectRatio,
        resolution: params.resolution,
        durationSeconds: params.durationSeconds,
        negativePrompt: params.negativePrompt,
        timeoutSeconds: params.timeoutSeconds,
        signal: params.signal
      });
    }
    return this.runVideoGeneration(params.model.id, params.prompt ?? "", {
      subMode: "frames",
      startImage: image,
      endImage: params.endImage ?? null,
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      durationSeconds: params.durationSeconds,
      negativePrompt: params.negativePrompt,
      timeoutSeconds: params.timeoutSeconds,
      signal: params.signal
    });
  }

  override async referenceToVideo(
    inputs: ReferenceToVideoInputs,
    params: ReferenceToVideoParams
  ): Promise<Uint8Array> {
    if (inputs.videos.length > 0 || (inputs.audios?.length ?? 0) > 0) {
      throw new Error(
        "Google Flow referenceToVideo currently supports reference images only"
      );
    }
    const allImages = [
      ...inputs.images,
      ...(params.references ?? []).map((r) => r.image)
    ];
    if (allImages.length === 0) {
      throw new Error("referenceToVideo needs at least one reference image");
    }
    return this.runVideoGeneration(params.model.id, params.prompt, {
      subMode: "ingredients",
      ingredientImages: allImages,
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      durationSeconds: params.durationSeconds,
      negativePrompt: params.negativePrompt,
      timeoutSeconds: params.timeoutSeconds,
      signal: params.signal
    });
  }

  /**
   * Generate up to 24+ images in batches through Google Flow's native Creative Agent
   * with SHA-256 reference deduplication, per-frame `@` mention binding, `x1` credit
   * protection, and optional transparent fallback to direct mode for any failed/missed item.
   */
  async generateImageBatch(
    items: readonly FlowImageBatchItem[],
    options: FlowImageBatchOptions
  ): Promise<FlowImageBatchOutcome[]> {
    if (items.length === 0) {
      return [];
    }
    const spec = imageSpecFor(options.modelId);
    const ratio = resolveAspectRatio(
      spec.aspectRatios,
      options.aspectRatio,
      options.width,
      options.height,
      "16:9"
    );
    const fallbackToDirect = options.fallbackToDirect !== false;
    const chunks = partitionAndDeduplicateImageBatch(items);
    const outcomes = new Array<FlowImageBatchOutcome>(items.length);
    let hasAnyPreservedOutcome = false;

    const fillRemainingChunksFailed = (startChunkIdx: number, cause: unknown): void => {
      const errMsg = cause instanceof Error ? cause.message : String(cause);
      for (let c = startChunkIdx; c < chunks.length; c += 1) {
        for (const globalIdx of chunks[c]!.indices) {
          if (outcomes[globalIdx]) continue;
          const reqItem = items[globalIdx]!;
          const itemId = reqItem.id ?? `item-${globalIdx + 1}`;
          outcomes[globalIdx] = {
            index: globalIdx,
            id: itemId,
            ok: false,
            mediaId: null,
            error: reqItem.signal?.aborted ? createAbortError(reqItem.signal).message : errMsg,
            errorCause: reqItem.signal?.aborted ? createAbortError(reqItem.signal) : cause,
            via: "agent-batch"
          };
        }
      }
    };

    for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx += 1) {
      const chunk = chunks[chunkIdx]!;
      options.signal?.throwIfAborted();

      // Skip leasing a slot if every item in this chunk was already aborted.
      if (chunk.indices.every((globalIdx) => items[globalIdx]!.signal?.aborted)) {
        for (const globalIdx of chunk.indices) {
          const reqItem = items[globalIdx]!;
          outcomes[globalIdx] = {
            index: globalIdx,
            id: reqItem.id ?? `item-${globalIdx + 1}`,
            ok: false,
            error: createAbortError(reqItem.signal).message,
            via: "agent-batch"
          };
        }
        continue;
      }

      let activeGlobalIndices: number[] = chunk.indices.filter(
        (globalIdx) => !items[globalIdx]!.signal?.aborted
      );
      let chunkResult: Awaited<ReturnType<FlowAgentClient["observeAndDownloadBatch"]>> | null = null;
      let batchError: unknown = null;
      let chunkSubmitted = false;
      let allowChunkFallback = false;

      try {
        chunkResult = await flowPool.run({
          signal: options.signal,
          submit: async (slot) => {
            const ctx: FlowTabContext = { slot, signal: options.signal };
            const claimedProjectId = await ensureProjectPageForAgent(ctx);
            const client = new FlowAgentClient({ tab: slot.tab });
            return withSubmitFocusLock(options.signal, async () => {
              // Recompute active items & references AFTER acquiring slot + submit lock
              // so items aborted while waiting are excluded before upload & submit (F8).
              const freshGlobalIndices: number[] = [];
              const freshBatchItems: FlowImageBatchItem[] = [];
              for (const globalIdx of chunk.indices) {
                const reqItem = items[globalIdx]!;
                if (reqItem.signal?.aborted) {
                  outcomes[globalIdx] = {
                    index: globalIdx,
                    id: reqItem.id ?? `item-${globalIdx + 1}`,
                    ok: false,
                    error: createAbortError(reqItem.signal).message,
                    via: "agent-batch"
                  };
                  continue;
                }
                freshGlobalIndices.push(globalIdx);
                freshBatchItems.push(reqItem);
              }
              activeGlobalIndices = freshGlobalIndices;
              if (freshGlobalIndices.length === 0) {
                return null;
              }
              const freshChunk = partitionAndDeduplicateImageBatch(freshBatchItems)[0]!;
              const freshChunkItems: FlowBatchItemRequest[] = freshChunk.items.map((item, localIdx) => {
                const globalIdx = freshGlobalIndices[localIdx]!;
                const reqItem = items[globalIdx]!;
                return {
                  ...item,
                  id: reqItem.id ?? `item-${globalIdx + 1}`,
                  signal: reqItem.signal
                };
              });

              await reconcileConfirmPreference(client, claimedProjectId, options.signal, options.allowDisableConfirmation);

              const batchSettings: {
                modelLabel: string;
                aspectRatio: string;
                resolution: string | undefined;
                outputCount: number;
                confirmBeforeGenerating: "never";
                allowDisableConfirmation?: boolean;
                projectCreatedByNodeTool: boolean;
              } = {
                modelLabel: spec.menuLabel,
                aspectRatio: ratio,
                resolution: options.resolution ?? undefined,
                outputCount: 1,
                confirmBeforeGenerating: "never",
                projectCreatedByNodeTool: createdProjects.has(claimedProjectId.toLowerCase())
              };
              if (options.allowDisableConfirmation) {
                batchSettings.allowDisableConfirmation = true;
              }
              const prepared = await client.prepareAndSubmitBatch(
                {
                  mediaType: "image",
                  references: freshChunk.references,
                  items: freshChunkItems,
                  expectedProjectId: claimedProjectId,
                  allowResetComposer: false,
                  settings: batchSettings,
                  download: true,
                  strict: false,
                  onSubmitted: () => {
                    chunkSubmitted = true;
                  },
                  onConfirmRestorationPending: (previousConfirm) => {
                    confirmRestoreQuarantine.set(claimedProjectId, previousConfirm);
                  }
                },
                options.signal
              );
              if (prepared.confirmRestorationPending) {
                confirmRestoreQuarantine.set(
                  claimedProjectId,
                  prepared.settingsChange.previousConfirm ?? "always"
                );
              }
              chunkSubmitted = chunkSubmitted || prepared.submitted;
              return { client, prepared };
            });
          },
          waitAndDownload: async (_slot, state) => {
            if (!state) {
              return null;
            }
            return state.client.observeAndDownloadBatch(state.prepared, options.signal);
          }
        });
      } catch (error) {
        // Extract any partial succeeded items / mediaIds preserved on a terminal
        // download or stream error before deciding whether to throw or return (F2).
        if (
          error instanceof FlowAgentError &&
          Array.isArray(error.diagnostics.partialItems) &&
          error.diagnostics.partialItems.length > 0
        ) {
          // Index partialItems safely by (itemIndex, itemId) and unique itemId so
          // compacted or reordered partial results can never attribute a sibling's
          // generated mediaId to the wrong/cancelled shot (F23).
          const idCounts = new Map<string, number>();
          const byId = new Map<string, (typeof error.diagnostics.partialItems)[number]>();
          const byIndex = new Map<number, (typeof error.diagnostics.partialItems)[number]>();
          for (const part of error.diagnostics.partialItems) {
            if (typeof part.itemId === "string" && part.itemId.length > 0) {
              idCounts.set(part.itemId, (idCounts.get(part.itemId) ?? 0) + 1);
              byId.set(part.itemId, part);
            }
            if (typeof part.itemIndex === "number" && !byIndex.has(part.itemIndex)) {
              byIndex.set(part.itemIndex, part);
            }
          }
          for (let localIdx = 0; localIdx < activeGlobalIndices.length; localIdx += 1) {
            const globalIdx = activeGlobalIndices[localIdx]!;
            const reqItem = items[globalIdx]!;
            const itemId = reqItem.id ?? `item-${globalIdx + 1}`;
            const byIdxMatch = byIndex.get(localIdx);
            const exactPairMatch =
              byIdxMatch && (!byIdxMatch.itemId || byIdxMatch.itemId === itemId) ? byIdxMatch : undefined;
            const uniqueIdMatch = idCounts.get(itemId) === 1 ? byId.get(itemId) : undefined;
            const matched = exactPairMatch ?? uniqueIdMatch;
            if (!matched) continue;
            if (reqItem.signal?.aborted) {
              if (matched.mediaId) {
                hasAnyPreservedOutcome = true;
              }
              outcomes[globalIdx] = {
                index: globalIdx,
                id: itemId,
                ok: false,
                mediaId: matched.mediaId ?? null,
                error: createAbortError(reqItem.signal).message,
                errorCause: createAbortError(reqItem.signal),
                via: "agent-batch"
              };
              continue;
            }
            const isMatchedSuccess =
              matched.status === "succeeded" &&
              Boolean(matched.bytes && matched.bytes.byteLength > 0) &&
              !matched.referenceMismatch &&
              matched.matchConfidence !== "unmatched";
            if (isMatchedSuccess) {
              hasAnyPreservedOutcome = true;
              outcomes[globalIdx] = {
                index: globalIdx,
                id: itemId,
                ok: true,
                bytes: matched.bytes,
                mediaId: matched.mediaId,
                via: "agent-batch"
              };
            } else {
              if (matched.mediaId) {
                hasAnyPreservedOutcome = true;
              }
              outcomes[globalIdx] = {
                index: globalIdx,
                id: itemId,
                ok: false,
                mediaId: matched.mediaId ?? null,
                error: matched.errorMessage ?? error.message,
                errorCause: error,
                via: "agent-batch"
              };
            }
          }
        }

        if (options.signal?.aborted || !canFallbackToDirect(error, chunkSubmitted)) {
          // Preserve earlier succeeded items and generated mediaIds on terminal
          // blockers instead of discarding paid work; stop further chunks (F2).
          if (!options.signal?.aborted && hasAnyPreservedOutcome) {
            fillRemainingChunksFailed(chunkIdx, error);
            return outcomes;
          }
          throw error;
        }
        batchError = error;
        allowChunkFallback = fallbackToDirect;
        log.warn("Google Flow Agent batch fell back to direct mode before submission", {
          count: activeGlobalIndices.length,
          error: error instanceof Error ? error.message : String(error)
        });
      }

      if (activeGlobalIndices.length === 0) {
        continue;
      }

      const fallbackQueue: number[] = [];
      for (let localIdx = 0; localIdx < activeGlobalIndices.length; localIdx += 1) {
        const globalIdx = activeGlobalIndices[localIdx]!;
        if (outcomes[globalIdx]) continue;
        const reqItem = items[globalIdx]!;
        const itemId = reqItem.id ?? `item-${globalIdx + 1}`;
        const matched = chunkResult?.items[localIdx];
        if (reqItem.signal?.aborted) {
          if (matched?.mediaId) {
            hasAnyPreservedOutcome = true;
          }
          outcomes[globalIdx] = {
            index: globalIdx,
            id: itemId,
            ok: false,
            mediaId: matched?.mediaId ?? null,
            error: createAbortError(reqItem.signal).message,
            via: "agent-batch"
          };
          continue;
        }
        const isMatchedSuccess =
          Boolean(matched) &&
          matched!.status === "succeeded" &&
          Boolean(matched!.bytes && matched!.bytes.byteLength > 0) &&
          !matched!.referenceMismatch &&
          matched!.matchConfidence !== "unmatched";
        if (isMatchedSuccess) {
          hasAnyPreservedOutcome = true;
          outcomes[globalIdx] = {
            index: globalIdx,
            id: itemId,
            ok: true,
            bytes: matched!.bytes,
            mediaId: matched!.mediaId,
            via: "agent-batch"
          };
        } else if (allowChunkFallback && !chunkSubmitted) {
          fallbackQueue.push(globalIdx);
        } else {
          if (matched?.mediaId) {
            hasAnyPreservedOutcome = true;
          }
          outcomes[globalIdx] = {
            index: globalIdx,
            id: itemId,
            ok: false,
            mediaId: matched?.mediaId ?? null,
            error:
              matched?.errorMessage ??
              (matched?.referenceMismatch
                ? "Flow Agent reference mismatch"
                : matched?.matchConfidence === "unmatched"
                  ? "Flow Agent output correlation unmatched"
                  : matched?.status === "succeeded"
                    ? "Flow Agent media download missing"
                    : undefined) ??
              (batchError instanceof Error ? batchError.message : "Flow Agent batch failed"),
            via: "agent-batch"
          };
        }
      }

      if (fallbackQueue.length > 0) {
        await Promise.all(
          fallbackQueue.map(async (globalIdx) => {
            const reqItem = items[globalIdx]!;
            const itemId = reqItem.id ?? `item-${globalIdx + 1}`;
            if (reqItem.signal?.aborted) {
              outcomes[globalIdx] = {
                index: globalIdx,
                id: itemId,
                ok: false,
                error: createAbortError(reqItem.signal).message,
                via: "direct-fallback"
              };
              return;
            }
            const linked = linkAbortSignals(options.signal, reqItem.signal);
            try {
              const bytes = await this.runDirectImageGeneration(
                options.modelId,
                reqItem.prompt,
                reqItem.images ?? [],
                {
                  aspectRatio: ratio,
                  resolution: options.resolution,
                  negativePrompt: reqItem.negativePrompt,
                  signal: linked.signal,
                  allowUnifiedAgent: false
                }
              );
              hasAnyPreservedOutcome = true;
              outcomes[globalIdx] = {
                index: globalIdx,
                id: itemId,
                ok: true,
                bytes,
                via: "direct-fallback"
              };
            } catch (err) {
              if (options.signal?.aborted || (!reqItem.signal?.aborted && isAbortError(err))) {
                throw err;
              }
              outcomes[globalIdx] = {
                index: globalIdx,
                id: itemId,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
                errorCause: err,
                via: "direct-fallback"
              };
            } finally {
              linked.cleanup();
            }
          })
        );
      }
    }

    return outcomes;
  }

  private async runImageGeneration(
    modelId: string,
    prompt: string,
    images: readonly Uint8Array[],
    options: {
      aspectRatio?: string | null;
      resolution?: string | null;
      width?: number | null;
      height?: number | null;
      negativePrompt?: string | null;
      batchScope?: string | null;
      signal?: AbortSignal;
    }
  ): Promise<Uint8Array> {
    const spec = imageSpecFor(modelId);
    const ratio = resolveAspectRatio(
      spec.aspectRatios,
      options.aspectRatio,
      options.width,
      options.height,
      "16:9"
    );
    const text = buildPromptText(prompt, options.negativePrompt);
    if (!text) throw new Error("Google Flow image generation needs a prompt");

    const coalesceMs = effectiveBatchCoalesceMs();
    const batchScope = typeof options.batchScope === "string" ? options.batchScope.trim() : "";
    if (coalesceMs <= 0 || !batchScope) {
      return this.runDirectImageGeneration(modelId, prompt, images, { ...options, aspectRatio: ratio });
    }

    options.signal?.throwIfAborted();
    return new Promise<Uint8Array>((resolve, reject) => {
      const bucketKey = `${batchScope}|${modelId}|${ratio}|${options.resolution ?? ""}`;
      let bucket = coalescingBuckets.get(bucketKey);
      if (!bucket) {
        bucket = {
          key: bucketKey,
          modelId,
          ratio,
          resolution: options.resolution,
          entries: [],
          timer: null
        };
        coalescingBuckets.set(bucketKey, bucket);
      }

      const entry: PendingCoalescedImage = {
        prompt,
        images,
        negativePrompt: options.negativePrompt,
        signal: options.signal,
        resolve,
        reject,
        settled: false
      };

      const settleResolve = (item: PendingCoalescedImage, bytes: Uint8Array): void => {
        if (item.settled) return;
        item.settled = true;
        item.resolve(bytes);
      };
      const settleReject = (item: PendingCoalescedImage, err: unknown): void => {
        if (item.settled) return;
        item.settled = true;
        item.reject(err);
      };

      const flushBucket = (target: CoalescingBucket): void => {
        if (target.timer !== null) {
          clearTimeout(target.timer);
          target.timer = null;
        }
        if (coalescingBuckets.get(target.key) === target) {
          coalescingBuckets.delete(target.key);
        }
        const active: PendingCoalescedImage[] = [];
        for (const e of target.entries) {
          if (e.abortHandler && e.signal) {
            e.signal.removeEventListener("abort", e.abortHandler);
            e.abortHandler = undefined;
          }
          if (e.settled) {
            continue;
          }
          if (e.signal?.aborted) {
            settleReject(e, createAbortError(e.signal));
            continue;
          }
          active.push(e);
        }
        if (active.length === 0) {
          return;
        }
        if (active.length === 1) {
          const solo = active[0]!;
          void this.runDirectImageGeneration(target.modelId, solo.prompt, solo.images, {
            aspectRatio: target.ratio,
            resolution: target.resolution,
            negativePrompt: solo.negativePrompt,
            signal: solo.signal
          }).then(
            (bytes) => settleResolve(solo, bytes),
            (err) => settleReject(solo, err)
          );
          return;
        }

        // 2..24 concurrent compatible requests in the same batchScope -> ONE Flow Agent batch.
        const batchController = new AbortController();
        const postFlushCleanups: Array<() => void> = [];
        const cleanupPostFlushListeners = (): void => {
          for (const cleanup of postFlushCleanups) {
            cleanup();
          }
          postFlushCleanups.length = 0;
        };

        for (const item of active) {
          if (!item.signal) continue;
          const onItemAbort = (): void => {
            settleReject(item, createAbortError(item.signal));
            if (active.every((e) => e.settled || e.signal?.aborted)) {
              batchController.abort(createAbortError(item.signal));
            }
          };
          item.signal.addEventListener("abort", onItemAbort, { once: true });
          postFlushCleanups.push(() => item.signal?.removeEventListener("abort", onItemAbort));
        }

        void this.generateImageBatch(
          active.map((e, idx) => ({
            id: `batch-${idx + 1}`,
            prompt: e.prompt,
            images: e.images,
            negativePrompt: e.negativePrompt,
            signal: e.signal
          })),
          {
            modelId: target.modelId,
            aspectRatio: target.ratio,
            resolution: target.resolution,
            signal: batchController.signal,
            fallbackToDirect: true
          }
        ).then(
          (outcomes) => {
            cleanupPostFlushListeners();
            for (let i = 0; i < active.length; i += 1) {
              const item = active[i]!;
              if (item.settled) continue;
              const out = outcomes[i];
              if (item.signal?.aborted) {
                settleReject(item, createAbortError(item.signal));
              } else if (out?.ok && out.bytes) {
                settleResolve(item, out.bytes);
              } else {
                settleReject(item, out?.errorCause ?? new Error(out?.error ?? "Google Flow batch generation failed"));
              }
            }
          },
          (err) => {
            cleanupPostFlushListeners();
            for (const item of active) {
              if (item.settled) continue;
              if (item.signal?.aborted) {
                settleReject(item, createAbortError(item.signal));
              } else {
                settleReject(item, err);
              }
            }
          }
        );
      };

      if (options.signal) {
        const onAbort = (): void => {
          const idx = bucket!.entries.indexOf(entry);
          if (idx !== -1) {
            bucket!.entries.splice(idx, 1);
            entry.abortHandler = undefined;
            settleReject(entry, createAbortError(options.signal));
            if (bucket!.entries.length === 0 && bucket!.timer !== null) {
              clearTimeout(bucket!.timer);
              bucket!.timer = null;
              if (coalescingBuckets.get(bucket!.key) === bucket) {
                coalescingBuckets.delete(bucket!.key);
              }
            }
          }
        };
        entry.abortHandler = onAbort;
        options.signal.addEventListener("abort", onAbort, { once: true });
      }

      bucket.entries.push(entry);
      if (bucket.entries.length >= FLOW_AGENT_MAX_BATCH_SIZE) {
        flushBucket(bucket);
      } else if (bucket.timer === null) {
        bucket.timer = setTimeout(() => flushBucket(bucket!), coalesceMs);
        bucket.timer.unref?.();
      }
    });
  }

  private async runDirectImageGeneration(
    modelId: string,
    prompt: string,
    images: readonly Uint8Array[],
    options: {
      aspectRatio?: string | null;
      resolution?: string | null;
      width?: number | null;
      height?: number | null;
      negativePrompt?: string | null;
      signal?: AbortSignal;
      /**
       * When true (default for standalone single-shot calls), routes through a
       * 1-item FlowAgentClient turn if the live Flow UI renders ONLY the unified
       * `flow-creative-agent-prompt-box` without `flow-prompt-box` (L3).
       * Set to false when called as a fallback from `generateImageBatch`.
       */
      allowUnifiedAgent?: boolean;
    }
  ): Promise<Uint8Array> {
    const spec = imageSpecFor(modelId);
    const ratio = resolveAspectRatio(
      spec.aspectRatios,
      options.aspectRatio,
      options.width,
      options.height,
      "16:9"
    );
    const text = buildPromptText(prompt, options.negativePrompt);
    if (!text) throw new Error("Google Flow image generation needs a prompt");
    const allowUnifiedAgent = options.allowUnifiedAgent !== false;

    return flowPool.run({
      signal: options.signal,
      submit: async (slot) => {
        const ctx: FlowTabContext = { slot, signal: options.signal };
        const { mode: composerMode, projectId: claimedProjectId } = await ensureProjectComposerReady(ctx, {
          allowUnifiedAgent
        });

        if (composerMode === "unified-agent") {
          const singleChunk = partitionAndDeduplicateImageBatch([
            {
              id: "single-1",
              prompt,
              negativePrompt: options.negativePrompt,
              images,
              signal: options.signal
            }
          ])[0]!;
          const client = new FlowAgentClient({ tab: slot.tab });
          return withSubmitFocusLock(options.signal, async () => {
            await reconcileConfirmPreference(client, claimedProjectId, options.signal);
            const prepared = await client.prepareAndSubmitBatch(
              {
                mediaType: "image",
                references: singleChunk.references,
                items: [
                  {
                    ...singleChunk.items[0]!,
                    id: "single-1",
                    signal: options.signal
                  }
                ],
                expectedProjectId: claimedProjectId,
                allowResetComposer: false,
                settings: {
                  modelLabel: spec.menuLabel,
                  aspectRatio: ratio,
                  resolution: options.resolution ?? undefined,
                  outputCount: 1,
                  confirmBeforeGenerating: "never",
                  projectCreatedByNodeTool: createdProjects.has(claimedProjectId.toLowerCase())
                },
                download: true,
                strict: false,
                onConfirmRestorationPending: (previousConfirm) => {
                  confirmRestoreQuarantine.set(claimedProjectId, previousConfirm);
                }
              },
              options.signal
            );
            if (prepared.confirmRestorationPending) {
              confirmRestoreQuarantine.set(
                claimedProjectId,
                prepared.settingsChange.previousConfirm ?? "always"
              );
            }
            return { mode: "unified-agent" as const, client, prepared };
          });
        }

        await configureImageSettings(ctx, spec, ratio, options.resolution);
        await clearComposerAttachments(ctx);
        await attachIngredientImages(ctx, images);

        const before = await readGridBaseline(ctx, IMAGE_TIMEOUT_MS);
        await submitPrompt(ctx, text, before.pendingCount, before.tileCount);
        return { mode: "direct" as const, before };
      },
      waitAndDownload: async (slot, state) => {
        if (state.mode === "unified-agent") {
          const result = await state.client.observeAndDownloadBatch(state.prepared, options.signal);
          const matched = result.items[0];
          if (
            matched &&
            matched.status === "succeeded" &&
            matched.bytes &&
            matched.bytes.byteLength > 0 &&
            !matched.referenceMismatch &&
            matched.matchConfidence !== "unmatched"
          ) {
            return matched.bytes;
          }
          throw new Error(
            matched?.errorMessage ??
              (matched?.referenceMismatch
                ? "Google Flow Agent reference mismatch"
                : matched?.matchConfidence === "unmatched"
                  ? "Google Flow Agent output correlation unmatched"
                  : "Google Flow Agent single-shot image generation failed")
          );
        }

        const ctx: FlowTabContext = { slot, signal: options.signal };
        const baseUrl = await awaitGeneratedAsset(ctx, "image", state.before, IMAGE_TIMEOUT_MS);
        const bytes = await slot.tab.download(
          flowImageDownloadUrl(baseUrl),
          DOWNLOAD_TIMEOUT_MS,
          options.signal
        );
        validateWebMediaBytes({ provider: "google-flow", mediaType: "image", bytes, url: baseUrl });
        return bytes;
      }
    });
  }

  private async runVideoGeneration(
    modelId: string,
    prompt: string,
    options: {
      subMode: "frames" | "ingredients";
      startImage?: Uint8Array;
      endImage?: Uint8Array | null;
      ingredientImages?: readonly Uint8Array[];
      /** Extra reference images besides startImage/endImage for unified Agent routing. */
      extraReferenceImages?: readonly Uint8Array[];
      aspectRatio?: string | null;
      resolution?: string | null;
      durationSeconds?: number | null;
      negativePrompt?: string | null;
      timeoutSeconds?: number | null;
      signal?: AbortSignal;
    }
  ): Promise<Uint8Array> {
    const spec = videoSpecFor(modelId);
    const ratio = resolveAspectRatio(
      spec.aspectRatios,
      options.aspectRatio,
      null,
      null,
      "16:9"
    );
    const text = buildPromptText(prompt, options.negativePrompt);
    if (!text && !options.startImage) {
      throw new Error("Google Flow video generation needs a prompt or start frame");
    }
    const timeoutMs = options.timeoutSeconds
      ? options.timeoutSeconds * 1000
      : VIDEO_TIMEOUT_MS;

    return flowPool.run({
      signal: options.signal,
      submit: async (slot) => {
        const ctx: FlowTabContext = { slot, signal: options.signal };
        const { mode: composerMode, projectId: claimedProjectId } = await ensureProjectComposerReady(ctx, {
          allowUnifiedAgent: true
        });

        if (composerMode === "unified-agent") {
          const references: FlowReferenceInput[] = [];
          const hashToKey = new Map<string, string>();
          let refSeq = 0;
          const registerRef = (bytes: Uint8Array, labelPrefix: string): string => {
            const hash = createHash("sha256").update(bytes).digest("hex");
            const existing = hashToKey.get(hash);
            if (existing) {
              return existing;
            }
            refSeq += 1;
            const mime = detectImageMime(bytes);
            const ext = extForImageMime(mime);
            const key = `${labelPrefix}-${refSeq}`;
            hashToKey.set(hash, key);
            references.push({
              key,
              label: key,
              filename: `${key}.${ext}`,
              bytes
            });
            return key;
          };

          const startFrameKey =
            options.startImage && options.startImage.length > 0
              ? registerRef(options.startImage, "start-frame")
              : undefined;
          const endFrameKey =
            options.endImage && options.endImage.length > 0
              ? registerRef(options.endImage, "end-frame")
              : undefined;
          const extraImages = options.startImage
            ? (options.extraReferenceImages ?? [])
            : (options.ingredientImages ?? []);
          const referenceKeys: string[] = [];
          const seenRefKeys = new Set<string>(
            [startFrameKey, endFrameKey].filter((k): k is string => typeof k === "string")
          );
          for (const imgBytes of extraImages) {
            if (!imgBytes || imgBytes.length === 0) {
              continue;
            }
            const key = registerRef(imgBytes, "ref");
            if (!seenRefKeys.has(key)) {
              seenRefKeys.add(key);
              referenceKeys.push(key);
            }
          }

          const basePrompt =
            text ||
            (endFrameKey
              ? "Animate smoothly from the starting frame to the ending frame."
              : "Animate this starting frame smoothly with natural motion.");
          const videoPromptParts = [basePrompt];
          if (options.durationSeconds != null) {
            videoPromptParts.push(`Duration: ${options.durationSeconds} seconds.`);
          }
          if (options.resolution) {
            videoPromptParts.push(`Resolution: ${options.resolution}.`);
          }
          const videoPrompt = videoPromptParts.join(" ");

          const client = new FlowAgentClient({
            tab: slot.tab,
            defaultBatchTimeoutMs: timeoutMs
          });
          return withSubmitFocusLock(options.signal, async () => {
            await reconcileConfirmPreference(client, claimedProjectId, options.signal);
            const prepared = await client.prepareAndSubmitBatch(
              {
                mediaType: "video",
                references,
                items: [
                  {
                    id: "single-video-1",
                    prompt: videoPrompt,
                    startFrameKey,
                    endFrameKey,
                    referenceKeys,
                    signal: options.signal
                  }
                ],
                expectedProjectId: claimedProjectId,
                allowResetComposer: false,
                timeoutMs,
                settings: {
                  modelLabel: spec.menuLabel,
                  aspectRatio: ratio,
                  outputCount: 1,
                  confirmBeforeGenerating: "never",
                  projectCreatedByNodeTool: createdProjects.has(claimedProjectId.toLowerCase())
                },
                download: true,
                strict: false,
                onConfirmRestorationPending: (previousConfirm) => {
                  confirmRestoreQuarantine.set(claimedProjectId, previousConfirm);
                }
              },
              options.signal
            );
            if (prepared.confirmRestorationPending) {
              confirmRestoreQuarantine.set(
                claimedProjectId,
                prepared.settingsChange.previousConfirm ?? "always"
              );
            }
            return { mode: "unified-agent" as const, client, prepared };
          });
        }

        await configureVideoSettings(
          ctx,
          spec,
          options.subMode,
          ratio,
          options.resolution,
          options.durationSeconds
        );
        await clearComposerAttachments(ctx);
        if (options.subMode === "frames" && options.startImage) {
          await attachVideoFrames(ctx, options.startImage, options.endImage);
        } else if (options.ingredientImages?.length) {
          await attachIngredientImages(ctx, options.ingredientImages);
        }

        const before = await readGridBaseline(ctx, timeoutMs);
        await submitPrompt(ctx, text, before.pendingCount, before.tileCount);
        return { mode: "direct" as const, before };
      },
      waitAndDownload: async (slot, state) => {
        if (state.mode === "unified-agent") {
          const result = await state.client.observeAndDownloadBatch(state.prepared, options.signal);
          const matched = result.items[0];
          if (
            matched &&
            matched.status === "succeeded" &&
            matched.bytes &&
            matched.bytes.byteLength > 0 &&
            !matched.referenceMismatch &&
            matched.matchConfidence !== "unmatched"
          ) {
            return matched.bytes;
          }
          throw new Error(
            matched?.errorMessage ??
              (matched?.referenceMismatch
                ? "Google Flow Agent video reference mismatch"
                : matched?.matchConfidence === "unmatched"
                  ? "Google Flow Agent video output correlation unmatched"
                  : "Google Flow Agent single-shot video generation failed")
          );
        }

        const ctx: FlowTabContext = { slot, signal: options.signal };
        const baseUrl = await awaitGeneratedAsset(ctx, "video", state.before, timeoutMs);
        const bytes = await slot.tab.download(
          flowVideoDownloadUrl(baseUrl),
          DOWNLOAD_TIMEOUT_MS,
          options.signal
        );
        validateWebMediaBytes({ provider: "google-flow", mediaType: "video", bytes, url: baseUrl });
        return bytes;
      }
    });
  }
}
