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
/** Default maximum concurrent Flow tabs (matches Storyboard batch concurrency). */
export const MAX_CONCURRENT_IMAGE_TABS = DEFAULT_MAX_CONCURRENT_TABS;

/** Project pathname (`/project/<id>`) currently owned by each active pool slot. */
const slotProjects = new Map<number, string>();

const flowPool = createExtensionTabPool({
  host: HOST,
  createUrl: `${BASE_URL}/`,
  maxConcurrency: MAX_CONCURRENT_IMAGE_TABS,
  envVar: "NODETOOL_GOOGLE_FLOW_CONCURRENCY",
  onReset: () => slotProjects.clear(),
  onSlotDrop: (slotId) => slotProjects.delete(slotId)
});

/** Replace the pool with a single injected tab (concurrency = 1). Tests use this to avoid a real browser. */
export function setGoogleFlowTab(next: ExtensionTab | null): void {
  flowPool.setSingleTab(next);
}

/** Inject a tab factory creating one isolated tab per concurrent slot. Pass `null` to restore real tabs. */
export function setGoogleFlowTabFactory(factory: ExtensionTabFactory | null): void {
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
    throw new Error(
      "Google Flow requested a CAPTCHA verification. Complete it in your flow.google.com Chrome tab and try again"
    );
  }
  if (state.dialog) {
    throw new Error(
      `Google Flow is showing a confirmation dialog in Chrome ("${state.dialog.split("\n")[0]}"). Complete it in your flow.google.com tab and try again`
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

/** Close any open Angular CDK overlay menus/popovers. */
async function closeOverlays(ctx: FlowTabContext): Promise<void> {
  await evaluate(ctx, `/*nt:flow:close-overlays*/ (() => {
    const backdrops = [...document.querySelectorAll(".cdk-overlay-backdrop")];
    for (const b of backdrops) b.click();
    const ov = document.querySelector(${JSON.stringify(OVERLAY)});
    if (ov && ov.querySelector("[role=menu], [role=listbox], button[aria-label='Select model family']")) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }
    return backdrops.length;
  })()`);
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

/**
 * Ensure the Flow tab is signed in, inside a dedicated project not owned by
 * any sibling pool slot, on the All media view, with the Creative Agent
 * sidebar/switch off so the direct media composer is active.
 */
async function ensureProjectComposerReady(ctx: FlowTabContext): Promise<void> {
  const otherClaimed = new Set<string>();
  for (const [slotId, projectId] of slotProjects) {
    if (slotId !== ctx.slot.id) otherClaimed.add(projectId);
  }

  let status = await readFlowPageStatus(ctx);
  if (!status.signedIn) {
    throw new Error(
      `Google Flow is not signed in. Open ${BASE_URL} in Chrome, sign in, and try again`
    );
  }

  let assignedProjectId = projectIdOf(status.pathname);
  if (assignedProjectId && !otherClaimed.has(assignedProjectId)) {
    // Already inside a dedicated project not owned by any sibling slot.
  } else {
    // If this tab landed on another active slot's project, return to Flow home
    // so it can open or create its own isolated project.
    if (assignedProjectId && otherClaimed.has(assignedProjectId)) {
      await ctx.slot.tab.navigate(`${BASE_URL}/`, ctx.signal);
      status = await readFlowPageStatus(ctx);
      if (!status.signedIn) {
        throw new Error(
          `Google Flow is not signed in. Open ${BASE_URL} in Chrome, sign in, and try again`
        );
      }
    }

    const pickUnclaimedHref = (pageStatus: FlowPageStatus): string | undefined => {
      const candidateHrefs =
        pageStatus.projectHrefs && pageStatus.projectHrefs.length > 0
          ? pageStatus.projectHrefs
          : pageStatus.firstProjectHref
            ? [pageStatus.firstProjectHref]
            : [];
      return candidateHrefs.find((href) => {
        const candidateId = projectIdOf(href);
        return candidateId !== null && !otherClaimed.has(candidateId);
      });
    };

    let unclaimedHref = pickUnclaimedHref(status);

    // Newly opened Flow tabs expose window.WIZ_global_data in SSR HTML (signedIn: true)
    // before Angular hydrates <flow-home-page>. Poll for home UI or project redirect first.
    if (!unclaimedHref && !status.hasNewProjectButton && !status.hasProjectsTab) {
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
          throw new Error(
            `Google Flow is not signed in. Open ${BASE_URL} in Chrome, sign in, and try again`
          );
        }
        assignedProjectId = projectIdOf(status.pathname);
        unclaimedHref = pickUnclaimedHref(status);
      }
    }

    if (assignedProjectId && !otherClaimed.has(assignedProjectId)) {
      // Flow redirected straight into an isolated project during hydration.
    } else {
      if (!unclaimedHref && !status.hasNewProjectButton && status.hasProjectsTab) {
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
            throw new Error(
              `Google Flow is not signed in. Open ${BASE_URL} in Chrome, sign in, and try again`
            );
          }
          unclaimedHref = pickUnclaimedHref(status);
        }
      }

      const navigateAndVerifyProject = async (href: string): Promise<string> => {
        await ctx.slot.tab.navigate(href, ctx.signal);
        const after = await readFlowPageStatus(ctx);
        if (!after.signedIn) {
          throw new Error(
            `Google Flow is not signed in. Open ${BASE_URL} in Chrome, sign in, and try again`
          );
        }
        const actualId = projectIdOf(after.pathname);
        if (!actualId || otherClaimed.has(actualId)) {
          throw new Error(
            "Could not open an isolated Google Flow project for concurrent generation. Open another project at https://flow.google.com and try again"
          );
        }
        return actualId;
      };

      const createFreshProject = async (): Promise<string> => {
        await evaluate(ctx, `/*nt:flow:new-project*/ (() => {
          const btn =
            document.querySelector("button.projects-grid-new-project-button") ||
            [...document.querySelectorAll("button")].find((b) =>
              b.querySelector("mat-icon")?.textContent?.trim() === "add" && /new project/i.test(b.innerText || "")
            );
          if (btn) btn.click();
          return Boolean(btn);
        })()`);
        const entered = await poll<string | boolean>(
          ctx,
          `/*nt:flow:project-url*/ (() => {
            const m = /^\\/project\\/([^/?#]+)/.exec(location.pathname);
            const taken = new Set(${JSON.stringify([...otherClaimed])});
            return m && !taken.has(m[1]) ? location.pathname : null;
          })()`,
          READY_TIMEOUT_MS
        );
        if (!entered) {
          throw new Error(
            "Could not open a Google Flow project. Open a project at https://flow.google.com and try again"
          );
        }
        const enteredId = typeof entered === "string" ? projectIdOf(entered) : null;
        if (enteredId && !otherClaimed.has(enteredId)) {
          return enteredId;
        }
        const afterStatus = await readFlowPageStatus(ctx);
        const actualId = projectIdOf(afterStatus.pathname);
        if (actualId && !otherClaimed.has(actualId)) {
          return actualId;
        }
        throw new Error(
          "Could not open an isolated Google Flow project for concurrent generation. Open another project at https://flow.google.com and try again"
        );
      };

      if (otherClaimed.size === 0) {
        if (unclaimedHref) {
          assignedProjectId = await navigateAndVerifyProject(unclaimedHref);
        } else if (status.hasNewProjectButton) {
          assignedProjectId = await createFreshProject();
        } else {
          throw new Error("Open a project in your https://flow.google.com Chrome tab and try again");
        }
      } else if (status.hasNewProjectButton) {
        assignedProjectId = await createFreshProject();
      } else if (unclaimedHref) {
        assignedProjectId = await navigateAndVerifyProject(unclaimedHref);
      } else {
        throw new Error(
          "Could not open an isolated Google Flow project for concurrent generation. Create another project at https://flow.google.com and try again"
        );
      }
    }
  }

  slotProjects.set(ctx.slot.id, assignedProjectId);

  // Wait for either the direct prompt box or the Flow Agent sidebar/switch to finish rendering.
  const loaded = await poll<boolean>(
    ctx,
    `/*nt:flow:project-ready*/ !!(document.querySelector(${JSON.stringify(PROMPT_BOX)}) || document.querySelector(${JSON.stringify(AGENT_PANEL_CLOSE)}) || document.querySelector(${JSON.stringify(AGENT_SWITCH)}))`,
    READY_TIMEOUT_MS
  );
  if (!loaded) {
    throw new Error("The Google Flow project editor did not load. Reload your flow.google.com tab and try again");
  }

  await assertNoBlockingChallenge(ctx);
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
  const stageId = await stageBytesInTab(ctx.slot.tab, bytes, ctx.signal);

  const beforeOverlayImgs = await snapshotSettledOverlayImages(ctx);
  const beforeFailed = await readFailedUploadTiles(ctx);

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

  let triggered: { ok: boolean; pending?: boolean; reason?: string } = {
    ok: false,
    reason: "Upload media did not open a file input"
  };
  let needsCleanup = true;
  try {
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
    if (needsCleanup) {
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
        ingredientImages,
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

    return flowPool.run({
      signal: options.signal,
      submit: async (slot) => {
        const ctx: FlowTabContext = { slot, signal: options.signal };
        await ensureProjectComposerReady(ctx);
        await configureImageSettings(ctx, spec, ratio, options.resolution);
        await clearComposerAttachments(ctx);
        await attachIngredientImages(ctx, images);

        const before = await readGridBaseline(ctx, IMAGE_TIMEOUT_MS);
        await submitPrompt(ctx, text, before.pendingCount, before.tileCount);
        return before;
      },
      waitAndDownload: async (slot, before) => {
        const ctx: FlowTabContext = { slot, signal: options.signal };
        const baseUrl = await awaitGeneratedAsset(ctx, "image", before, IMAGE_TIMEOUT_MS);
        return slot.tab.download(
          flowImageDownloadUrl(baseUrl),
          DOWNLOAD_TIMEOUT_MS,
          options.signal
        );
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
        await ensureProjectComposerReady(ctx);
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
        return before;
      },
      waitAndDownload: async (slot, before) => {
        const ctx: FlowTabContext = { slot, signal: options.signal };
        const baseUrl = await awaitGeneratedAsset(ctx, "video", before, timeoutMs);
        return slot.tab.download(
          flowVideoDownloadUrl(baseUrl),
          DOWNLOAD_TIMEOUT_MS,
          options.signal
        );
      }
    });
  }
}
