/**
 * Gemini through the user's own logged-in gemini.google.com tab, driven by
 * the NodeTool Chrome extension: chat, image generation and video generation.
 * No API key: requests run on the user's Google account and its Gemini plan.
 *
 * A turn is submitted through the page's own composer, so the site computes
 * its anti-abuse tokens itself. The page streams the turn over a WebChannel
 * of base64 protobuf frames, which this module does not parse. The composer's
 * stop button shows while the turn runs. When it goes away, the provider reads
 * the stored turn with the read call the page itself uses (`hNvQHb`). The tab
 * renders no reply text while it is hidden, so the read is the only reliable
 * place to get the result.
 *
 * The tab stays in the background. Chrome can freeze a background tab, and
 * a frozen Gemini runs a send click only when the tab is shown, which starts
 * a second turn later. The extension tab unfreezes the page before each
 * script. A click that still starts no request is dropped with a reload, and
 * the turn is retried once. Chrome also throttles the timers of a page hidden
 * for a while to one wake-up a minute, so no page script waits on a timer: each
 * one does a single step, and every wait polls from here ({@link pollTab}).
 *
 * A video finishes minutes after its turn ends. The provider polls the chat
 * with the same read until the video appears.
 *
 * Generated media need the user's Google cookies and send no CORS headers for
 * the page, so the browser itself downloads them ({@link ExtensionTab.download}).
 *
 * Image and video turns start a new Gemini chat. A chat records its Gemini
 * chat as the provider session and the next turn continues it, sending only
 * the new messages. Every turn shows in the user's history. No selector
 * depends on interface text, so a localized Gemini works. Calls run across a
 * pool of isolated `gemini.google.com` tabs (up to 4 by default), serializing
 * only the short interactive submit phase while polling and downloads run in
 * parallel.
 */
import { createLogger } from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { fetchExternalMedia } from "../external-media-fetch.js";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { composeDelta, composePrompt, hashSystemPrompt, replyMessage, replyStreamItems } from "./chatgpt-provider.js";
import {
  createExtensionTabPool,
  createKeyedLock,
  DEFAULT_MAX_CONCURRENT_TABS,
  isFatalTabError,
  pollTab,
  sleepWithSignal,
  stageBytesInTab,
  type ExtensionTab,
  type ExtensionTabFactory,
  type ExtensionTabSlot
} from "./extension-tab.js";
import { detectImageMime } from "./image-mime.js";
import {
  assertPageSafetySnapshot,
  buildPageSafetyCheckBody,
  buildPageSafetyCheckJs,
  CHALLENGE_HTML_RE,
  SIGN_IN_HTML_RE,
  truncateDiagnosticSample,
  validateWebMediaBytes,
  WebProviderContractError
} from "./web-provider-contract.js";
import type {
  ImageModel,
  ImageToImageParams,
  ImageToVideoParams,
  LanguageModel,
  Message,
  MessageImageContent,
  ProviderSession,
  ProviderStreamItem,
  ProviderTool,
  TextToImageParams,
  TextToVideoParams,
  VideoModel
} from "./types.js";
import { endFrameUnsupportedError } from "./manifest-models.js";

const log = createLogger("nodetool.runtime.providers.gemini-web");

const HOST = "gemini.google.com";
const BASE_URL = `https://${HOST}`;
/** The model id that keeps the mode the user picked last in Gemini. */
export const GEMINI_WEB_AUTO_MODEL = "auto";
/** The image model: Gemini's own image tool, run by the current mode. `gemini-web-image:<mode id>` picks a mode. */
export const GEMINI_WEB_IMAGE_MODEL = "gemini-web-image";
/** The video model: Gemini's video tool (Veo). */
export const GEMINI_WEB_VIDEO_MODEL = "gemini-web-video";
const COMPOSER = 'rich-textarea .ql-editor, [data-test-id="prompt-input"][contenteditable="true"]';
const SUBMIT = 'gem-icon-button.send-button button, button[data-test-id="send-button"], button[aria-label="Send message"]';
/** The send button turns into a stop button while a turn runs. */
const STOP = 'gem-icon-button.send-button.stop, button[data-test-id="stop-button"], button[aria-label*="Stop"]';
const ATTACHMENT = 'uploader-file-preview, [data-test-id*="attachment-preview"], [data-test-id*="file-preview"]';
const INPUT_AREA = "input-area-v2";
const TOOLS_BUTTON = 'gem-icon-button.menu-button button, button[aria-label="Open input menu to select tools and upload types"]';
const USER_QUERY = 'user-query, [data-test-id*="user-query"], [data-message-author-role="user"]';
const MODE_BUTTON = "[data-test-id=bard-mode-menu-button]";
const OVERLAY = ".cdk-overlay-container";
/** Tools and aspect options are found by their icon, which no locale changes. */
const VIDEO_TOOL_ICON = "movie";
/** The full-size original. Without a size suffix the URL serves a 512 px preview. */
const FULL_SIZE_SUFFIX = "=s0-d-I";
const CHAT_PATH_RE = /^(?:\/u\/\d+)?\/app\/([0-9a-f]+)\/?$/;
const GEMINI_SAFETY_OPTIONS = {
  blockingKeywordsRegex:
    "terms of service|privacy notice|before you continue|verify it's you|unusual traffic|confirm your age|accept all|i agree|consent|captcha|verify you are human|sign in to continue|account suspended",
  errorBannerKeywordsRegex:
    "something went wrong|rate limit|usage cap|reached your.*limit|too many requests|policy violation|unable to generate|try again later|temporarily unavailable|can't create|limit for today"
} as const;
const GEMINI_PAGE_SAFETY_BODY_JS = buildPageSafetyCheckBody(GEMINI_SAFETY_OPTIONS);
const GEMINI_PAGE_SAFETY_JS = buildPageSafetyCheckJs({
  opTag: "safety",
  ...GEMINI_SAFETY_OPTIONS
});
const POLL_INTERVAL_MS = 1_500;
const VIDEO_POLL_INTERVAL_MS = 5_000;
const READY_TIMEOUT_MS = 20_000;
const APP_SETTLE_TIMEOUT_MS = 10_000;
/** The send script waits in the page for uploads to finish before it clicks. */
/** How long after `execCommand("insertText")` a Lexical/async editor has to flush text into DOM. */
const SEND_INSERT_SETTLE_TIMEOUT_MS = 1_000;
/** Short settle window after a rejected `execCommand` or fallback event before checking DOM text. */
const SEND_FALLBACK_SETTLE_TIMEOUT_MS = 500;
/** How long the send button may stay disabled while attachments upload. */
const SEND_READY_TIMEOUT_MS = 75_000;
/** How long after the send click the page has to start its request. */
const SEND_START_TIMEOUT_MS = 10_000;
/** How long the chat read may lag behind the end of a turn. */
const TURN_STORED_TIMEOUT_MS = 30_000;
/** How long a background tab may take to render a composer menu button. */
const MENU_TIMEOUT_MS = 10_000;
/** How long an opened menu may take to show its items. */
const MENU_ITEM_TIMEOUT_MS = 3_000;
/** The first open of the mode picker after a page load can take a few seconds. */
const MODE_LIST_TIMEOUT_MS = 6_000;
/** A paste before the uploader is ready shows no preview. Paste again after this wait. */
const PASTE_TIMEOUT_MS = 3_000;
const PASTE_ATTEMPTS = 5;
const CHAT_TIMEOUT_MS = 10 * 60_000;
const IMAGE_TIMEOUT_MS = 10 * 60_000;
const VIDEO_TIMEOUT_MS = 15 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const MAX_POLL_FAILURES = 5;
const MODELS_TTL_MS = 10 * 60_000;
/** Default maximum concurrent Gemini web tabs. */
export const MAX_CONCURRENT_GEMINI_TABS = DEFAULT_MAX_CONCURRENT_TABS;

/** Modes read from the page during an earlier call, so listing never attaches. */
let liveModes: { at: number; modes: GeminiMode[] } | null = null;

const geminiPool = createExtensionTabPool({
  host: HOST,
  createUrl: `${BASE_URL}/app`,
  maxConcurrency: MAX_CONCURRENT_GEMINI_TABS,
  envVar: "NODETOOL_GEMINI_WEB_CONCURRENCY",
  onReset: () => {
    liveModes = null;
  }
});

const lockConversation = createKeyedLock();

/** Replace the pool with a single injected tab (concurrency = 1). Tests use this to avoid a real browser. */
export function setGeminiWebTab(next: ExtensionTab | null): void {
  geminiPool.setSingleTab(next);
}

/** Inject a tab factory creating one isolated tab per concurrent slot. Pass `null` to restore real tabs. */
export function setGeminiWebTabFactory(factory: ExtensionTabFactory | null): void {
  geminiPool.setTabFactory(factory);
}

/** Override maximum concurrent Gemini web tabs (clamped to >= 1). Pass `null` to restore default/env. */
export function setGeminiWebMaxConcurrency(max: number | null): void {
  geminiPool.setMaxConcurrency(max);
}

interface GeminiTabContext {
  readonly slot: ExtensionTabSlot;
  readonly signal?: AbortSignal;
}

interface GeminiMode {
  /** The stable `data-mode-id` of the mode picker item. */
  id: string;
  name: string;
}

/**
 * The modes of the Gemini mode picker, listed before any call has read the
 * live picker. An account can offer more, or fewer. Picking a mode the
 * account lacks fails with the list of the modes it has.
 */
const KNOWN_MODES: readonly GeminiMode[] = [
  { id: "8c46e95b1a07cecc", name: "3.5 Flash-Lite" },
  { id: "56fdd199312815e2", name: "3.8 Flash" },
  { id: "e6fa609c3fa255c0", name: "3.1 Pro" },
  { id: "95a4c0abcba24364", name: "4 Argon" }
];

/** The live modes when a call has read them, else {@link KNOWN_MODES}. */
function listedModes(): readonly GeminiMode[] {
  return liveModes?.modes ?? KNOWN_MODES;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return sleepWithSignal(ms, signal);
}

async function evaluate<T>(ctx: GeminiTabContext, expression: string, timeoutMs?: number): Promise<T> {
  ctx.signal?.throwIfAborted();
  return (await ctx.slot.tab.evaluate(expression, timeoutMs, ctx.signal)) as T;
}

/** {@link pollTab} on one Gemini tab. */
function poll<T>(ctx: GeminiTabContext, expression: string, timeoutMs: number): Promise<T | null> {
  return pollTab<T>(ctx.slot.tab, expression, timeoutMs, ctx.signal);
}

/** The page path of a chat drops the `c_` prefix of its id. */
function chatPath(conversationId: string): string {
  return `/app/${conversationId.replace(/^c_/, "")}`;
}

/** Extract a Gemini chat id (`c_<hex>`) from `/app/<hex>` or multi-account `/u/<n>/app/<hex>`. */
export function parseChatIdFromPathname(pathname: string): string | null {
  const id = CHAT_PATH_RE.exec(pathname)?.[1];
  return id ? `c_${id}` : null;
}

/** Ensure full-size download suffix is present without double-appending it. */
function fullSizeImageUrl(url: string): string {
  return url.endsWith(FULL_SIZE_SUFFIX) ? url : `${url}${FULL_SIZE_SUFFIX}`;
}

/** A link to the chat for error messages. */
function chatLink(conversationId: string | null): string {
  return conversationId ? ` The chat is ${BASE_URL}${chatPath(conversationId)}` : "";
}

/** Synchronous check for CAPTCHAs, consent/TOS modals, and rate-limit/error banners. */
async function checkPageSafety(ctx: GeminiTabContext, phase: string): Promise<void> {
  const snapshot = await evaluate<unknown>(ctx, GEMINI_PAGE_SAFETY_JS);
  assertPageSafetySnapshot("gemini-web", phase, snapshot);
}

/** Wait for the composer, then check that a Google account is signed in. */
async function waitForComposer(ctx: GeminiTabContext): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    ready = await evaluate<boolean>(ctx, `/*nt:ready*/ !!document.querySelector(${JSON.stringify(COMPOSER)})`);
    if (!ready) {
      await checkPageSafety(ctx, "waitForComposer");
      await sleep(250, ctx.signal);
    }
  }
  // `oPEP7c` holds the signed-in account. A signed-out page has a composer but no account.
  const signedIn = await evaluate<boolean>(ctx, `/*nt:session*/ !!(window.WIZ_global_data && WIZ_global_data.oPEP7c)`);
  if (!signedIn) {
    throw new WebProviderContractError(
      "gemini-web",
      "NOT_SIGNED_IN",
      "session",
      "Gemini is not signed in. Open https://gemini.google.com in Chrome, sign in, and try again"
    );
  }
  await checkPageSafety(ctx, "waitForComposer");
  if (!ready) {
    throw new WebProviderContractError(
      "gemini-web",
      "DOM_CONTRACT_DRIFT",
      "waitForComposer",
      "The Gemini composer did not appear. The gemini.google.com page layout may have changed",
      { missingSelectors: [COMPOSER] }
    );
  }
  // A background tab renders the rest of the composer seconds later, and a
  // click before that starts no request. The mode picker is the last part.
  const settled = Date.now() + APP_SETTLE_TIMEOUT_MS;
  while (Date.now() < settled && !(await evaluate<boolean>(ctx, `/*nt:settled*/ !!document.querySelector(${JSON.stringify(MODE_BUTTON)})`))) {
    await sleep(250, ctx.signal);
  }
}

/** Wait until the open chat shows its earlier turns. */
async function waitForHistory(ctx: GeminiTabContext): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await evaluate<boolean>(ctx, `/*nt:history*/ document.querySelectorAll(${JSON.stringify(USER_QUERY)}).length > 0`)) return;
    await sleep(250, ctx.signal);
  }
  throw new ChatUnavailableError("The Gemini chat did not load its earlier turns");
}

/** Open a new chat with no tool selected. */
async function openNewChat(ctx: GeminiTabContext): Promise<void> {
  await ctx.slot.tab.navigate(`${BASE_URL}/app`, ctx.signal);
  await waitForComposer(ctx);
  // A selected tool shows as a chip with a close icon.
  await evaluate(ctx, `/*nt:clear-tools*/ (async () => {
    const chips = [...document.querySelectorAll(${JSON.stringify(`${INPUT_AREA} button`)})]
      .filter((b) => b.querySelector('mat-icon[fonticon="close"]') && !b.closest(${JSON.stringify(ATTACHMENT)}));
    for (const chip of chips) chip.click();
    return chips.length;
  })()`);
}

/** Turn on the tool whose menu item shows `icon`. */
async function enableTool(ctx: GeminiTabContext, icon: string): Promise<void> {
  const tools = await poll<boolean>(ctx, `/*nt:tool-menu*/ !!document.querySelector(${JSON.stringify(TOOLS_BUTTON)})`, MENU_TIMEOUT_MS);
  if (!tools) {
    throw new WebProviderContractError(
      "gemini-web",
      "DOM_CONTRACT_DRIFT",
      "enableTool",
      "The Gemini composer has no tools menu",
      { missingSelectors: [TOOLS_BUTTON] }
    );
  }
  const opened = await evaluate<boolean>(ctx, `/*nt:tool-open*/ (() => {
    const button = document.querySelector(${JSON.stringify(TOOLS_BUTTON)});
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!opened) {
    throw new WebProviderContractError(
      "gemini-web",
      "DOM_CONTRACT_DRIFT",
      "enableTool",
      "The Gemini composer tools button disappeared before it could be clicked",
      { missingSelectors: [TOOLS_BUTTON] }
    );
  }
  const item = await poll<"on" | "off">(ctx, `/*nt:tool-item*/ (() => {
    const item = [...document.querySelectorAll(${JSON.stringify(`${OVERLAY} [role=menuitemcheckbox]`)})].find((b) => b.querySelector(${JSON.stringify(`mat-icon[fonticon="${icon}"]`)}));
    return item ? (item.getAttribute("aria-checked") === "true" ? "on" : "off") : null;
  })()`, MENU_ITEM_TIMEOUT_MS);
  if (!item) throw new Error(`The Gemini tools menu has no ${icon} tool. The account may not offer it`);
  if (item === "off") {
    await evaluate(ctx, `/*nt:tool-pick*/ (() => {
      const item = [...document.querySelectorAll(${JSON.stringify(`${OVERLAY} [role=menuitemcheckbox]`)})].find((b) => b.querySelector(${JSON.stringify(`mat-icon[fonticon="${icon}"]`)}));
      if (item) item.click();
      return true;
    })()`);
  }
  const chip = await poll<boolean>(ctx, `/*nt:tool-chip*/ [...document.querySelectorAll(${JSON.stringify(`${INPUT_AREA} button`)})].some((b) => b.querySelector(${JSON.stringify(`mat-icon[fonticon="${icon}"]`)}))`, MENU_ITEM_TIMEOUT_MS);
  if (!chip) {
    throw new WebProviderContractError(
      "gemini-web",
      "POSTCONDITION_FAILED",
      "enableTool",
      `The Gemini ${icon} tool did not turn on`
    );
  }
}

/** Pick a video aspect ratio in the composer's aspect menu. */
async function selectVideoAspect(ctx: GeminiTabContext, aspectRatio: "16:9" | "9:16"): Promise<void> {
  const icon = aspectRatio === "9:16" ? "crop_9_16" : "crop_16_9";
  // Angular mounts the secondary video toolbar asynchronously after the Videos chip renders.
  const state = await poll<"selected" | "opened" | true>(ctx, `/*nt:aspect*/ (() => {
    const button = [...document.querySelectorAll(${JSON.stringify(`${INPUT_AREA} button`)})].find((b) => b.querySelector('mat-icon[fonticon^="crop_"]'));
    if (!button) return null;
    if (button.querySelector(${JSON.stringify(`mat-icon[fonticon="${icon}"]`)})) return "selected";
    button.click();
    return "opened";
  })()`, MENU_TIMEOUT_MS);
  if (!state) throw new Error("The Gemini video composer has no aspect ratio menu");
  if (state === "selected") return;
  const picked = await poll<boolean>(ctx, `/*nt:aspect-pick*/ (() => {
    const option = [...document.querySelectorAll(${JSON.stringify(`${OVERLAY} [role=menuitemradio]`)})].find((b) => b.querySelector(${JSON.stringify(`mat-icon[fonticon="${icon}"]`)}));
    if (!option) return false;
    option.click();
    return true;
  })()`, MENU_ITEM_TIMEOUT_MS);
  if (!picked) throw new Error(`The Gemini aspect ratio menu has no ${aspectRatio} option`);
}

/**
 * Open the mode picker, record its modes, and pick `modeId` unless it is
 * {@link GEMINI_WEB_AUTO_MODEL}. Modes carry a stable `data-mode-id`.
 */
async function selectMode(ctx: GeminiTabContext, modeId: string): Promise<void> {
  // A background tab renders the mode picker seconds after the composer.
  const toggle = await poll<boolean>(ctx, `/*nt:mode-menu*/ !!document.querySelector(${JSON.stringify(MODE_BUTTON)})`, MENU_TIMEOUT_MS);
  let modes: Array<{ id: string; name: string }> = [];
  if (toggle) {
    const modeOpened = await evaluate<boolean>(ctx, `/*nt:mode-open*/ (() => {
      const toggle = document.querySelector(${JSON.stringify(MODE_BUTTON)});
      if (!toggle) return false;
      if (toggle.getAttribute("aria-expanded") !== "true") toggle.click();
      return true;
    })()`);
    if (!modeOpened) {
      throw new WebProviderContractError(
        "gemini-web",
        "DOM_CONTRACT_DRIFT",
        "selectMode",
        "The Gemini mode picker button disappeared before it could be opened",
        { missingSelectors: [MODE_BUTTON] }
      );
    }
    // The first open after a page load can take a few seconds.
    modes = (await poll<Array<{ id: string; name: string }>>(ctx, `/*nt:modes*/ (() => {
      const items = [...document.querySelectorAll("[data-mode-id]")];
      if (items.length === 0) return null;
      const modes = items.map((item) => ({ id: item.getAttribute("data-mode-id"), name: (item.innerText || item.textContent || "").split("\\n")[0].trim() }));
      const wanted = ${JSON.stringify(modeId)};
      const pick = items.find((item) => item.getAttribute("data-mode-id") === wanted);
      const toggle = document.querySelector(${JSON.stringify(MODE_BUTTON)});
      if (pick) pick.click();
      else if (toggle && toggle.getAttribute("aria-expanded") === "true") toggle.click();
      return modes;
    })()`, MODE_LIST_TIMEOUT_MS)) ?? [];
    await sleep(300, ctx.signal);
  }
  if (modes.length > 0) {
    liveModes = { at: Date.now(), modes: modes.filter((m) => m.id).map((m) => ({ id: m.id, name: m.name || m.id })) };
  }
  if (modeId !== GEMINI_WEB_AUTO_MODEL && !modes.some((m) => m.id === modeId)) {
    throw new Error(`Gemini has no mode ${modeId}. Its modes are: ${modes.map((m) => `${m.id} (${m.name})`).join(", ") || "none found"}`);
  }
}

/**
 * Attach images to the composer. Tries synthetic clipboard paste first, then
 * falls back to Gemini's hidden `<input type="file">` on subsequent attempts
 * if the background tab drops paste events.
 */
async function attachImages(ctx: GeminiTabContext, images: Uint8Array[]): Promise<void> {
  if (images.length === 0) return;
  const files: Array<{ id: string; name: string; type: string }> = [];
  let attached = false;
  try {
    for (const [index, image] of images.entries()) {
      const type = detectImageMime(image);
      const id = await stageBytesInTab(ctx.slot.tab, image, ctx.signal);
      files.push({ id, name: `image-${index + 1}.${type.split("/")[1] ?? "png"}`, type });
    }
    const paste = `/*nt:attach*/ (() => {
      const files = ${JSON.stringify(files)};
      const composer = document.querySelector(${JSON.stringify(COMPOSER)});
      if (!composer || !window.__ntStage) return false;
      const transfer = new DataTransfer();
      for (const f of files) {
        const staged = window.__ntStage[f.id];
        if (typeof staged !== "string") return false;
        const binary = atob(staged);
        transfer.items.add(new File([Uint8Array.from(binary, (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      }
      composer.focus();
      composer.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
      return true;
    })()`;
    const pickFile = `/*nt:attach*/ (() => {
      const files = ${JSON.stringify(files)};
      const inputs = [...document.querySelectorAll('input[type="file"][accept*="image"], input[type="file"]')];
      const input =
        inputs.find((i) => i.multiple && (i.accept || "").includes("image")) ||
        inputs.find((i) => (i.accept || "").includes("image")) ||
        inputs[0];
      if (!input || !window.__ntStage) return false;
      const transfer = new DataTransfer();
      for (const f of files) {
        const staged = window.__ntStage[f.id];
        if (typeof staged !== "string") return false;
        const binary = atob(staged);
        transfer.items.add(new File([Uint8Array.from(binary, (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      }
      input.files = transfer.files;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`;
    for (let attempt = 1; !attached && attempt <= PASTE_ATTEMPTS; attempt++) {
      const useFileInput = attempt % 2 === 0;
      if (useFileInput) {
        const picked = await evaluate<boolean>(ctx, pickFile);
        if (!picked) {
          await evaluate(ctx, paste);
        }
      } else {
        await evaluate(ctx, paste);
      }
      attached = !!(await poll<boolean>(ctx, `/*nt:attached*/ document.querySelectorAll(${JSON.stringify(ATTACHMENT)}).length >= ${files.length}`, PASTE_TIMEOUT_MS));
    }
  } finally {
    if (files.length > 0) {
      try {
        await ctx.slot.tab.evaluate(`/*nt:unstage*/ (() => { if (window.__ntStage) { for (const id of ${JSON.stringify(files.map((f) => f.id))}) delete window.__ntStage[id]; } return true; })()`);
      } catch {
        // Best-effort cleanup if the tab closed or detached.
      }
    }
  }
  if (!attached) throw new AttachFailedError("Gemini did not take the pasted images: no attachment preview appeared");
}

/** The send click started no request. The caller reloads the page and sends again. */
class NotSentError extends Error {}

/** Image attachment produced no preview. The caller reloads the page and retries once. */
class AttachFailedError extends Error {}

const READ_COMPOSER_TEXT_FN_JS = `const readComposerText = (el) => {
  if (!el) return "";
  if (typeof el.innerText === "string") return el.innerText;
  const blocks = [...el.children].filter((c) => c.tagName === "P" || c.tagName === "DIV");
  if (blocks.length > 0) return blocks.map((b) => b.textContent || "").join("\\n");
  return el.textContent || "";
};`;

const PLACE_CARET_FN_JS = `const placeCaret = (el) => {
  el.focus();
  const sel = window.getSelection();
  if (!sel) return;
  const paragraphs = el.querySelectorAll("p");
  const target = paragraphs.length > 0 ? paragraphs[paragraphs.length - 1] : el;
  const range = document.createRange();
  range.selectNodeContents(target);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
};`;

/**
 * Type the text and click send once. The click waits for the attachment
 * previews and an enabled button. Then the page must show the new turn: a
 * new user query or the stop button.
 */
async function submit(ctx: GeminiTabContext, text: string, attachments: number): Promise<void> {
  const sendResult = await evaluate<
    boolean | { ok: boolean; reason?: string; length?: number; inserted?: boolean; isQuill?: boolean }
  >(ctx, `/*nt:send*/ (async () => {
    window.__ntGemini = { queries: document.querySelectorAll(${JSON.stringify(USER_QUERY)}).length, pathname: location.pathname };
    const composer = document.querySelector(${JSON.stringify(COMPOSER)});
    if (!composer) return { ok: false, reason: "missing_composer" };
    ${PLACE_CARET_FN_JS}
    placeCaret(composer);
    const isQuill = composer.classList.contains("ql-editor");
    // Live Gemini's Lexical prompt-input strips bare newlines inside execCommand("insertText"),
    // gluing adjacent paragraphs together. Normalize line breaks to single spaces on non-Quill
    // composers so word boundaries survive and match the pre-click verification check.
    const rawText = ${JSON.stringify(text)};
    const inserted = Boolean(
      isQuill
        ? document.execCommand("insertText", false, ${JSON.stringify(text)})
        : document.execCommand("insertText", false, rawText.replace(/\\r?\\n+/g, " "))
    );
    // Flush microtasks without timers so Lexical editors that commit insertText on a microtask
    // reflect DOM text before we judge the editor empty.
    await Promise.resolve();
    await Promise.resolve();
    const content = (composer.innerText || composer.textContent || "").trim();
    return {
      ok: true,
      length: content.length,
      inserted,
      isQuill
    };
  })()`);
  if (sendResult && typeof sendResult === "object" && !sendResult.ok) {
    if (sendResult.reason === "missing_composer") {
      throw new WebProviderContractError(
        "gemini-web",
        "DOM_CONTRACT_DRIFT",
        "submit",
        "The Gemini composer disappeared before text could be entered",
        { missingSelectors: [COMPOSER] }
      );
    }
    throw new WebProviderContractError(
      "gemini-web",
      "POSTCONDITION_FAILED",
      "submit",
      "Gemini composer ignored inserted prompt text (editor remained empty after insertText)",
      { expected: "non-empty composer text", observed: { length: sendResult.length ?? 0 } }
    );
  }
  if (sendResult === false) {
    throw new WebProviderContractError(
      "gemini-web",
      "POSTCONDITION_FAILED",
      "submit",
      "Gemini composer rejected text insertion"
    );
  }
  if (
    text.trim().length > 0 &&
    sendResult &&
    typeof sendResult === "object" &&
    (sendResult.length ?? 0) === 0
  ) {
    const readTextLengthJs = `/*nt:send-text*/ (() => {
      const composer = document.querySelector(${JSON.stringify(COMPOSER)});
      if (!composer) return 0;
      ${READ_COMPOSER_TEXT_FN_JS}
      return readComposerText(composer).trim().length;
    })()`;
    // Lexical (live Gemini's prompt-input) flushes execCommand("insertText") asynchronously on a
    // microtask/next tick. Poll from Node (never setTimeout inside the page) before falling back so
    // we never double-insert or trigger Lexical's DOM reconciliation wipe.
    let settledLength = await poll<number>(
      ctx,
      readTextLengthJs,
      sendResult.inserted ? SEND_INSERT_SETTLE_TIMEOUT_MS : 250
    );
    if (!settledLength) {
      if (sendResult.isQuill) {
        await evaluate<number>(ctx, `/*nt:send-fallback*/ (() => {
          const composer = document.querySelector(${JSON.stringify(COMPOSER)});
          if (!composer) return 0;
          ${READ_COMPOSER_TEXT_FN_JS}
          const existing = readComposerText(composer).trim();
          if (existing.length > 0) return existing.length;
          const promptText = ${JSON.stringify(text)};
          ${PLACE_CARET_FN_JS}
          while (composer.firstChild) composer.removeChild(composer.firstChild);
          const lines = promptText.split(/\\r?\\n/);
          for (const line of lines) {
            const p = document.createElement("p");
            if (line.length > 0) p.textContent = line;
            else p.appendChild(document.createElement("br"));
            composer.appendChild(p);
          }
          composer.classList.remove("ql-blank");
          placeCaret(composer);
          const ev =
            typeof InputEvent === "function"
              ? new InputEvent("input", { bubbles: true, inputType: "insertText", data: promptText })
              : new Event("input", { bubbles: true });
          composer.dispatchEvent(ev);
          return readComposerText(composer).trim().length;
        })()`);
        settledLength = await poll<number>(ctx, readTextLengthJs, SEND_FALLBACK_SETTLE_TIMEOUT_MS);
      } else {
        // Non-Quill (Lexical) fallback: dispatch a Lexical-compatible beforeinput event first (never
        // raw textContent + InputEvent("input"), which Lexical reconciles back to empty).
        const lexicalText = text.replace(/\r?\n+/g, " ");
        await evaluate<boolean>(ctx, `/*nt:send-fallback*/ (() => {
          const composer = document.querySelector(${JSON.stringify(COMPOSER)});
          if (!composer) return false;
          ${READ_COMPOSER_TEXT_FN_JS}
          if (readComposerText(composer).trim().length > 0) return true;
          const promptText = ${JSON.stringify(lexicalText)};
          ${PLACE_CARET_FN_JS}
          placeCaret(composer);
          const ev =
            typeof InputEvent === "function"
              ? new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: promptText })
              : new Event("beforeinput", { bubbles: true, cancelable: true });
          return !composer.dispatchEvent(ev);
        })()`);
        settledLength = await poll<number>(ctx, readTextLengthJs, SEND_FALLBACK_SETTLE_TIMEOUT_MS);
        if (!settledLength) {
          await evaluate<boolean>(ctx, `/*nt:send-paste*/ (() => {
            const composer = document.querySelector(${JSON.stringify(COMPOSER)});
            if (!composer || typeof DataTransfer !== "function" || typeof ClipboardEvent !== "function") return false;
            ${READ_COMPOSER_TEXT_FN_JS}
            if (readComposerText(composer).trim().length > 0) return true;
            const promptText = ${JSON.stringify(lexicalText)};
            ${PLACE_CARET_FN_JS}
            placeCaret(composer);
            const dt = new DataTransfer();
            dt.setData("text/plain", promptText);
            return !composer.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
          })()`);
          settledLength = await poll<number>(ctx, readTextLengthJs, SEND_FALLBACK_SETTLE_TIMEOUT_MS);
        }
      }
    }
    if (!settledLength) {
      throw new WebProviderContractError(
        "gemini-web",
        "POSTCONDITION_FAILED",
        "submit",
        "Gemini composer ignored inserted prompt text (editor remained empty after insertText)",
        { expected: "non-empty composer text", observed: { length: 0 } }
      );
    }
  }
  // The send button slides in after the first character. A click during
  // that animation starts no request.
  await sleep(500, ctx.signal);
  const ready = await poll<boolean>(ctx, `/*nt:send-ready*/ (() => {
    const button = document.querySelector(${JSON.stringify(SUBMIT)});
    const previews = document.querySelectorAll(${JSON.stringify(ATTACHMENT)});
    const uploading = [...previews].some((p) => p.querySelector("mat-progress-spinner, [role=progressbar]"));
    return !!button && !button.disabled && button.getAttribute("aria-disabled") !== "true" && previews.length >= ${attachments} && !uploading;
  })()`, SEND_READY_TIMEOUT_MS);
  if (!ready) {
    await checkPageSafety(ctx, "submit");
    throw new Error("Gemini did not accept the message: the send button stayed disabled or the upload did not finish");
  }
  const clickResult = await evaluate<unknown>(ctx, `/*nt:click*/ (() => {
    const safety = ${GEMINI_PAGE_SAFETY_BODY_JS};
    if (
      !safety ||
      safety.captchaVisible ||
      safety.cloudflareVisible ||
      (typeof safety.blockingDialog === "string" && safety.blockingDialog.trim().length > 0) ||
      (typeof safety.errorBanner === "string" && safety.errorBanner.trim().length > 0)
    ) {
      return { status: "unsafe", safety };
    }
    ${READ_COMPOSER_TEXT_FN_JS}
    const normalize = (s) => (s || "").replace(/\\s+/g, " ").trim();
    const expected = normalize(${JSON.stringify(text)});
    const box = document.querySelector(${JSON.stringify(COMPOSER)});
    if (expected.length > 0) {
      if (!box) {
        return { status: "missing_composer", safety };
      }
      const actual = normalize(readComposerText(box));
      if (actual !== expected) {
        return { status: "mismatch", safety, expectedLength: expected.length, actualLength: actual.length };
      }
    }
    const button = document.querySelector(${JSON.stringify(SUBMIT)});
    if (!button) return { status: "missing", safety };
    button.click();
    return { status: "clicked", safety };
  })()`);
  const clickObj =
    clickResult && typeof clickResult === "object" && !Array.isArray(clickResult)
      ? (clickResult as {
          status?: unknown;
          safety?: unknown;
          expectedLength?: unknown;
          actualLength?: unknown;
        })
      : null;
  assertPageSafetySnapshot("gemini-web", "submit", clickObj?.safety);
  if (clickObj?.status === "unsafe") {
    throw new WebProviderContractError(
      "gemini-web",
      "CHALLENGE_DETECTED",
      "submit",
      "Gemini is displaying a blocking challenge or error banner before send"
    );
  }
  if (clickObj?.status === "missing_composer") {
    throw new WebProviderContractError(
      "gemini-web",
      "DOM_CONTRACT_DRIFT",
      "submit",
      "The Gemini composer disappeared before the send click could verify prompt text",
      { missingSelectors: [COMPOSER] }
    );
  }
  if (clickObj?.status === "mismatch") {
    throw new WebProviderContractError(
      "gemini-web",
      "POSTCONDITION_FAILED",
      "submit",
      "Gemini composer text did not match the expected prompt before send",
      {
        expected: { length: text.trim().length },
        observed: {
          expectedLength: clickObj.expectedLength,
          actualLength: clickObj.actualLength
        }
      }
    );
  }
  if (clickObj?.status === "missing") {
    throw new WebProviderContractError(
      "gemini-web",
      "DOM_CONTRACT_DRIFT",
      "submit",
      "The Gemini send button disappeared before it could be clicked",
      { missingSelectors: [SUBMIT] }
    );
  }
  if (clickObj?.status !== "clicked") {
    throw new WebProviderContractError(
      "gemini-web",
      "DOM_CONTRACT_DRIFT",
      "submit",
      "Gemini send click script returned an unexpected result",
      { expected: '{ status: "clicked" | "missing", safety: PageSafetySnapshot }' }
    );
  }
  const started = await poll<boolean>(ctx, `/*nt:sent*/ !!window.__ntGemini && (document.querySelectorAll(${JSON.stringify(USER_QUERY)}).length > window.__ntGemini.queries || !!document.querySelector(${JSON.stringify(STOP)}) || (window.__ntGemini.pathname && location.pathname !== window.__ntGemini.pathname))`, SEND_START_TIMEOUT_MS);
  if (!started) {
    await checkPageSafety(ctx, "submit");
    throw new NotSentError("Gemini did not start a request after the send click");
  }
}

/** The chat id in the page path, or null on a new chat that has none yet. */
async function currentChatId(ctx: GeminiTabContext): Promise<string | null> {
  const pathname = await evaluate<string>(ctx, `/*nt:location*/ location.pathname`);
  return typeof pathname === "string" ? parseChatIdFromPathname(pathname) : null;
}

/**
 * Wait until the turn after `priorTurnId` ends, then read it from the chat.
 * The stop button shows while the turn runs. The read finds the turn only
 * once Gemini has stored it, a moment after the button goes away.
 */
async function waitForReply(ctx: GeminiTabContext, priorTurnId: string | null, timeoutMs: number): Promise<GeminiWebReply> {
  const started = Date.now();
  let endedAt: number | null = null;
  let failures = 0;
  for (;;) {
    await sleep(POLL_INTERVAL_MS, ctx.signal);
    try {
      const running = await evaluate<boolean>(ctx, `/*nt:running*/ !!document.querySelector(${JSON.stringify(STOP)})`);
      const conversationId = running ? null : await currentChatId(ctx);
      if (conversationId) {
        const reply = parseChatTurn(await readChat(ctx, conversationId));
        if (reply.turnId && reply.turnId !== priorTurnId) return reply;
      }
      failures = 0;
      if (running) endedAt = null;
      else endedAt ??= Date.now();
    } catch (error) {
      if (isFatalTabError(error)) {
        ctx.slot.invalidate();
        throw error;
      }
      if (error instanceof WebProviderContractError && error.code !== "TRANSIENT_HTTP_ERROR") throw error;
      if (ctx.signal?.aborted) throw error;
      log.warn("Gemini poll failed", { failures: failures + 1, error: error instanceof Error ? error.message : String(error) });
      if (++failures > MAX_POLL_FAILURES) throw error;
    }
    if (endedAt !== null && Date.now() - endedAt > TURN_STORED_TIMEOUT_MS) {
      await checkPageSafety(ctx, "waitForReply");
      const conversationId = await currentChatId(ctx).catch(() => null);
      throw new Error(`Gemini ended the turn, but its chat shows no reply.${chatLink(conversationId)}`);
    }
    if (Date.now() - started > timeoutMs) {
      ctx.slot.invalidate();
      throw new Error(`Gemini did not finish within ${timeoutMs / 1000}s`);
    }
  }
}

/**
 * Prepare the page with `setup`, paste the images, and submit the turn. Runs
 * inside the pool's short serialized submit lock so concurrent tabs never fight
 * over focus/paste. When the click starts no request, `setup` runs again, which
 * reloads the page and drops the pending click, and the send is retried once.
 */
async function submitTurn(
  ctx: GeminiTabContext,
  setup: (ctx: GeminiTabContext) => Promise<void>,
  text: string,
  images: Uint8Array[]
): Promise<string | null> {
  let priorTurnId: string | null;
  for (let attempt = 1; ; attempt++) {
    ctx.signal?.throwIfAborted();
    await setup(ctx);
    ctx.signal?.throwIfAborted();
    // A continued chat already has turns. The reply is the next one.
    const conversationId = await currentChatId(ctx);
    priorTurnId = conversationId ? parseChatTurn(await readChat(ctx, conversationId)).turnId : null;
    try {
      await attachImages(ctx, images);
      ctx.signal?.throwIfAborted();
      await submit(ctx, text, images.length);
      break;
    } catch (error) {
      if (error instanceof AttachFailedError) {
        if (attempt > 1) throw error;
        log.warn("Gemini did not accept the attached images; reloading the page and retrying once");
        continue;
      }
      if (!(error instanceof NotSentError)) throw error;
      if (attempt > 1) throw new Error("Gemini did not send the message from the background tab. Show the Gemini tab once and try again");
      log.warn("Gemini did not send the message; reloading the page and retrying once");
    }
  }
  log.info("Gemini turn submitted", { images: images.length });
  return priorTurnId;
}

/** Read a chat the way the page does, with the `hNvQHb` call. Returns the raw response body. */
async function readChat(ctx: GeminiTabContext, conversationId: string): Promise<string> {
  const raw = await evaluate<
    string | { __ntMissingWizKeys?: string[]; __ntHttpStatus?: number; __ntBodySample?: string }
  >(ctx, `/*nt:read*/ (async () => {
    const w = window.WIZ_global_data;
    const missing = ["SNlM0e", "cfb2h", "FdrFJe"].filter((k) => !w || typeof w[k] !== "string" || !w[k]);
    if (missing.length > 0) return { __ntMissingWizKeys: missing };
    const params = new URLSearchParams({
      rpcids: "hNvQHb",
      "source-path": location.pathname,
      bl: w.cfb2h,
      "f.sid": w.FdrFJe,
      hl: document.documentElement.lang || "en",
      _reqid: String(100000 + Math.floor(Math.random() * 900000)),
      rt: "c"
    });
    const acctPrefix = /^(\\/u\\/\\d+)\\//.exec(location.pathname)?.[1] || "";
    const request = JSON.stringify([[["hNvQHb", JSON.stringify([${JSON.stringify(conversationId)}, 10, null, 1, [1], [4], null, 1]), null, "generic"]]]);
    const response = await fetch(acctPrefix + "/_/BardChatUi/data/batchexecute?" + params, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "x-same-domain": "1" },
      body: new URLSearchParams({ "f.req": request, at: w.SNlM0e }).toString()
    });
    if (!response.ok) {
      let sample = "";
      try { sample = (await response.text()).slice(0, 1024); } catch {}
      return { __ntHttpStatus: response.status, __ntBodySample: sample };
    }
    return await response.text();
  })()`);
  if (raw && typeof raw === "object") {
    if (Array.isArray(raw.__ntMissingWizKeys) && raw.__ntMissingWizKeys.length > 0) {
      throw new WebProviderContractError(
        "gemini-web",
        "API_CONTRACT_DRIFT",
        "readChat",
        `Gemini page is missing required WIZ_global_data keys (${raw.__ntMissingWizKeys.join(", ")}). The gemini.google.com page contract may have changed`,
        {
          expected: ["SNlM0e", "cfb2h", "FdrFJe"],
          observed: { missingKeys: raw.__ntMissingWizKeys }
        }
      );
    }
    if (typeof raw.__ntHttpStatus === "number") {
      const status = raw.__ntHttpStatus;
      const bodySample = typeof raw.__ntBodySample === "string" ? raw.__ntBodySample : "";
      const trimmedSample = bodySample.trim();
      const rawSample = truncateDiagnosticSample(trimmedSample, 240);
      if (CHALLENGE_HTML_RE.test(trimmedSample)) {
        throw new WebProviderContractError(
          "gemini-web",
          "CHALLENGE_DETECTED",
          "readChat",
          `Gemini chat read returned a verification challenge (HTTP ${status}). Complete it in Chrome and try again`,
          { httpStatus: status, rawSample }
        );
      }
      if (status === 401 || status === 403) {
        throw new WebProviderContractError(
          "gemini-web",
          "NOT_SIGNED_IN",
          "readChat",
          `Gemini chat read failed: HTTP ${status}`,
          { httpStatus: status, rawSample }
        );
      }
      if (status === 404) {
        throw new WebProviderContractError(
          "gemini-web",
          "RESOURCE_NOT_FOUND",
          "readChat",
          `Gemini chat read failed: HTTP ${status}`,
          { httpStatus: status, rawSample }
        );
      }
      if (status === 429) {
        throw new WebProviderContractError(
          "gemini-web",
          "QUOTA_OR_RATE_LIMITED",
          "readChat",
          `Gemini chat read failed: HTTP ${status}`,
          { httpStatus: status, rawSample }
        );
      }
      if (status === 408 || status >= 500) {
        throw new WebProviderContractError(
          "gemini-web",
          "TRANSIENT_HTTP_ERROR",
          "readChat",
          `Gemini chat read failed: HTTP ${status}`,
          { httpStatus: status, rawSample }
        );
      }
      throw new WebProviderContractError(
        "gemini-web",
        "API_CONTRACT_DRIFT",
        "readChat",
        `Gemini chat read failed: HTTP ${status}`,
        { httpStatus: status, rawSample }
      );
    }
  }
  if (typeof raw !== "string") {
    throw new WebProviderContractError(
      "gemini-web",
      "API_CONTRACT_DRIFT",
      "readChat",
      "Gemini chat read returned a non-string response body",
      { expected: "string", observed: typeof raw }
    );
  }
  return raw;
}

/** The newest turn of a chat, read from its `hNvQHb` response. */
export interface GeminiWebReply {
  /** The chat id (`c_…`), or null when the read found no turn. */
  conversationId: string | null;
  /** The turn's response id (`r_…`), or null when the read found no turn. */
  turnId: string | null;
  /** The reply text without the media placeholders. */
  text: string;
  /** Generated image URLs, preview size. */
  images: string[];
  /** Gemini started its video tool, so a video follows in the chat later. */
  videoPending: boolean;
}

/** Extract numeric error codes nested under any `BardErrorInfo` protobuf tuple. */
function extractBardErrorCodes(value: unknown, out: number[] = []): number[] {
  if (!Array.isArray(value)) return out;
  if (typeof value[0] === "string" && value[0].includes("BardErrorInfo") && Array.isArray(value[1])) {
    for (const item of value[1]) {
      if (typeof item === "number") out.push(item);
    }
    return out;
  }
  for (const item of value) {
    extractBardErrorCodes(item, out);
  }
  return out;
}

/**
 * Convert a batchexecute application error entry (`wrb.fr` error tuple or `er`
 * frame) into a structured contract error. Returns `null` for the benign
 * "chat not stored yet" response (gRPC NOT_FOUND / BardErrorInfo 1167).
 */
function classifyBatchExecuteErrorFrame(entry: unknown[]): WebProviderContractError | null {
  if (entry[0] === "er") {
    const status = entry.find((item, index): item is number => index > 0 && typeof item === "number");
    const code =
      status === 401 || status === 403
        ? "NOT_SIGNED_IN"
        : status === 404
          ? "RESOURCE_NOT_FOUND"
          : status === 429
            ? "QUOTA_OR_RATE_LIMITED"
            : status === 408 || (typeof status === "number" && status >= 500)
              ? "TRANSIENT_HTTP_ERROR"
              : "API_CONTRACT_DRIFT";
    return new WebProviderContractError(
      "gemini-web",
      code,
      "parseChatTurn",
      `Gemini batchexecute returned an error frame (er${status !== undefined ? ` ${status}` : ""})`,
      {
        httpStatus: status,
        observed: entry,
        rawSample: truncateDiagnosticSample(entry, 240)
      }
    );
  }
  if (entry[0] === "wrb.fr" && entry[2] == null && Array.isArray(entry[5])) {
    const errorInfo = entry[5] as unknown[];
    const grpcCode = typeof errorInfo[0] === "number" ? errorInfo[0] : null;
    const bardErrorCodes = extractBardErrorCodes(errorInfo);
    // gRPC NOT_FOUND (5) + BardErrorInfo 1167 means Gemini has not persisted the chat turn yet.
    if (grpcCode === 5 && bardErrorCodes.includes(1167)) {
      return null;
    }
    const code =
      grpcCode === 16 || grpcCode === 7
        ? "NOT_SIGNED_IN"
        : grpcCode === 8
          ? "QUOTA_OR_RATE_LIMITED"
          : grpcCode === 4 || grpcCode === 10 || grpcCode === 13 || grpcCode === 14
            ? "TRANSIENT_HTTP_ERROR"
            : "API_CONTRACT_DRIFT";
    const detail = [
      grpcCode !== null ? `gRPC ${grpcCode}` : null,
      bardErrorCodes.length > 0 ? `BardErrorInfo [${bardErrorCodes.join(", ")}]` : null
    ]
      .filter(Boolean)
      .join(", ");
    return new WebProviderContractError(
      "gemini-web",
      code,
      "parseChatTurn",
      `Gemini batchexecute returned an application error frame${detail ? ` (${detail})` : ""}`,
      {
        observed: { grpcCode, bardErrorCodes },
        rawSample: truncateDiagnosticSample(entry, 240)
      }
    );
  }
  return null;
}

/** Each `wrb.fr` entry's payload in a batchexecute body, one JSON frame per line. */
function payloads(body: string): unknown[][] {
  const trimmed = body.trim();
  if (/^<(?:!doctype|html|head|body)\b/i.test(trimmed)) {
    const isChallenge = CHALLENGE_HTML_RE.test(trimmed);
    const isSignIn = !isChallenge && SIGN_IN_HTML_RE.test(trimmed);
    throw new WebProviderContractError(
      "gemini-web",
      isChallenge ? "CHALLENGE_DETECTED" : isSignIn ? "NOT_SIGNED_IN" : "API_CONTRACT_DRIFT",
      "parseChatTurn",
      isChallenge
        ? "Gemini batchexecute returned a CAPTCHA or verification HTML page"
        : isSignIn
          ? "Gemini batchexecute redirected to a Google sign-in page"
          : "Gemini batchexecute returned an unexpected HTML page instead of JSON frames",
      { rawSample: truncateDiagnosticSample(trimmed, 240) }
    );
  }
  const found: unknown[][] = [];
  let firstError: WebProviderContractError | null = null;
  for (const line of body.split("\n")) {
    if (!line.startsWith("[")) continue;
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      // A partial or non-JSON line carries nothing to read.
      continue;
    }
    if (!Array.isArray(frame)) continue;
    for (const entry of frame) {
      if (!Array.isArray(entry)) continue;
      if (entry[0] === "wrb.fr" && typeof entry[2] === "string") {
        let payload: unknown;
        try {
          payload = JSON.parse(entry[2]) as unknown;
        } catch {
          throw new WebProviderContractError(
            "gemini-web",
            "API_CONTRACT_DRIFT",
            "parseChatTurn",
            "Gemini batchexecute returned malformed JSON inside wrb.fr payload",
            {
              expected: "valid JSON array in wrb.fr[2]",
              rawSample: truncateDiagnosticSample(entry[2], 240)
            }
          );
        }
        if (!Array.isArray(payload)) {
          throw new WebProviderContractError(
            "gemini-web",
            "API_CONTRACT_DRIFT",
            "parseChatTurn",
            "Gemini batchexecute wrb.fr payload was not an array",
            {
              expected: "array",
              observed: typeof payload,
              rawSample: truncateDiagnosticSample(entry[2], 240)
            }
          );
        }
        found.push(payload);
        continue;
      }
      if (!firstError) {
        firstError = classifyBatchExecuteErrorFrame(entry);
      }
    }
  }
  if (found.length === 0 && firstError) {
    throw firstError;
  }
  return found;
}

function contains(value: unknown, match: (text: string) => boolean): boolean {
  if (typeof value === "string") return match(value);
  if (Array.isArray(value)) return value.some((item) => contains(item, match));
  if (value && typeof value === "object") return Object.values(value).some((item) => contains(item, match));
  return false;
}

const VIDEO_PLACEHOLDER = /https?:\/\/googleusercontent\.com\/generated_video_content\//;

/** A candidate's reply text, without the placeholders Gemini puts where media go. */
function candidateText(candidate: unknown[]): string {
  const parts = Array.isArray(candidate[1]) ? candidate[1] : [];
  return parts
    .filter((part): part is string => typeof part === "string")
    .join("")
    .replace(/https?:\/\/googleusercontent\.com\/(image_generation_content|generated_video_content)\/\S+/g, "")
    .trim();
}

/**
 * The newest turn in an `hNvQHb` chat read and its first candidate. The
 * payload lists the turns at `[0]`, newest first. A turn holds its ids at
 * `[0]` and its candidates at `[3][0]`. A read of a chat that Gemini has not
 * stored yet carries an error entry and no payload.
 */
function newestTurn(body: string): { turn: unknown[]; candidate: unknown[] | null } | null {
  const payload = payloads(body)[0];
  const turn = Array.isArray(payload?.[0]) ? (payload[0] as unknown[])[0] : null;
  if (!Array.isArray(turn)) return null;
  const candidates = Array.isArray(turn[3]) ? turn[3][0] : null;
  const candidate = Array.isArray(candidates) && Array.isArray(candidates[0]) ? (candidates[0] as unknown[]) : null;
  return { turn, candidate };
}

/**
 * Parse the newest turn of an `hNvQHb` chat read. Generated images sit under
 * the candidate's `[12]` as `lh3.googleusercontent.com/gg/` URLs. A started
 * video shows as a video placeholder in the text or a `video_generation` entry.
 */
export function parseChatTurn(body: string): GeminiWebReply {
  const found = newestTurn(body);
  if (!found) return { conversationId: null, turnId: null, text: "", images: [], videoPending: false };
  const ids = Array.isArray(found.turn[0]) ? found.turn[0] : [];
  const conversationId = typeof ids[0] === "string" ? ids[0] : null;
  const turnId = typeof ids[1] === "string" ? ids[1] : null;
  const candidate = found.candidate;
  const videoPending =
    contains(found.turn, (text) => text === "video_generation") ||
    (candidate !== null && contains(candidate[1], (text) => VIDEO_PLACEHOLDER.test(text)));
  if (!candidate) return { conversationId, turnId, text: "", images: [], videoPending };
  const images = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      if (/^https:\/\/lh3\.googleusercontent\.com\/gg(-dl)?\//.test(value)) images.add(value);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    }
  };
  walk(candidate[12]);
  return { conversationId, turnId, text: candidateText(candidate), images: [...images], videoPending };
}

/**
 * Find the generated video in the newest turn of an `hNvQHb` chat read. A
 * finished video is an array that holds `"video/mp4"` and, at `[7]`, its
 * URLs: thumbnails on lh3 and the file itself on
 * `contribution.usercontent.google.com`.
 */
export function findGeneratedVideo(body: string): { url: string | null; text: string } {
  const found = newestTurn(body);
  if (!found) return { url: null, text: "" };
  const text = found.candidate ? candidateText(found.candidate) : "";
  let entry: unknown[] | null = null;
  const walk = (value: unknown): void => {
    if (entry || !Array.isArray(value)) return;
    if (value.includes("video/mp4")) entry = value;
    else value.forEach(walk);
  };
  walk(found.turn);
  const urls = entry && Array.isArray(entry[7]) ? (entry[7] as unknown[]).filter((u): u is string => typeof u === "string") : [];
  const url = urls.find((u) => u.startsWith("https://contribution.usercontent.google.com/download")) ?? null;
  return { url, text };
}

function aspectHint(aspectRatio?: string | null, width?: number | null, height?: number | null): string {
  if (aspectRatio) return `Aspect ratio: ${aspectRatio}.`;
  if (width && height) return `Size: about ${width}x${height} pixels.`;
  return "";
}

function imagesOf(content: Message["content"]): MessageImageContent[] {
  return Array.isArray(content) ? content.filter((part): part is MessageImageContent => part.type === "image_url") : [];
}

/** The chat to continue is gone, so the caller starts a new one. Thrown before anything is sent. */
class ChatUnavailableError extends Error {}

interface ChatTurn {
  model: string;
  text: string;
  images: Uint8Array[];
  /** Continue this chat (`c_…`) instead of starting a new one. */
  conversationId?: string;
  signal?: AbortSignal;
}

/** Run one chat turn in a pooled tab, serializing only the interactive submit phase. */
async function runChatTurn(turn: ChatTurn): Promise<{ conversationId: string; text: string }> {
  const execute = (): Promise<{ conversationId: string; text: string }> =>
    geminiPool.run({
      signal: turn.signal,
      submit: async (slot) => {
        const ctx: GeminiTabContext = { slot, signal: turn.signal };
        const setup = async (setupCtx: GeminiTabContext): Promise<void> => {
          if (turn.conversationId) {
            const path = chatPath(turn.conversationId);
            await setupCtx.slot.tab.navigate(`${BASE_URL}${path}`, setupCtx.signal);
            await waitForComposer(setupCtx);
            // A deleted or foreign chat redirects to a new one.
            const pathname = await evaluate<string>(setupCtx, `/*nt:location*/ location.pathname`);
            const loadedChatId = typeof pathname === "string" ? parseChatIdFromPathname(pathname) : null;
            const expectedChatId = turn.conversationId.startsWith("c_") ? turn.conversationId : `c_${turn.conversationId}`;
            if (loadedChatId !== expectedChatId) {
              throw new ChatUnavailableError(`Gemini chat ${turn.conversationId} is no longer available`);
            }
            // The history loads after the composer. A send before it starts a new chat.
            await waitForHistory(setupCtx);
          } else {
            await openNewChat(setupCtx);
          }
          if (turn.model !== GEMINI_WEB_AUTO_MODEL || !liveModes || Date.now() - liveModes.at > MODELS_TTL_MS) {
            await selectMode(setupCtx, turn.model);
          }
        };
        return submitTurn(ctx, setup, turn.text, turn.images);
      },
      waitAndDownload: async (slot, priorTurnId) => {
        const ctx: GeminiTabContext = { slot, signal: turn.signal };
        const reply = await waitForReply(ctx, priorTurnId, CHAT_TIMEOUT_MS);
        const conversationId = reply.conversationId ?? turn.conversationId;
        if (!conversationId) throw new Error("Gemini replied without a chat id");
        return { conversationId, text: reply.text };
      }
    });
  return turn.conversationId ? lockConversation(turn.conversationId, execute, turn.signal) : execute();
}

export class GeminiWebProvider extends BaseProvider {
  static override requiredSecrets(): string[] {
    return [];
  }

  constructor(_secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.GEMINI_WEB);
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image", "image_to_image", "text_to_video", "image_to_video"];
  }

  /**
   * Listing never attaches to the tab: it returns `auto` plus the modes read
   * during an earlier call, or the known public modes before any call. A mode
   * id from the Gemini mode picker also works as a model id.
   */
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    const auto: LanguageModel = { id: GEMINI_WEB_AUTO_MODEL, name: "Gemini (current mode)", provider: PROVIDER_IDS.GEMINI_WEB };
    return [auto, ...listedModes().map((m) => ({ id: m.id, name: `Gemini ${m.name}`, provider: PROVIDER_IDS.GEMINI_WEB }))];
  }

  /** One image model for the current mode, and one for each listed mode. */
  override async getAvailableImageModels(): Promise<ImageModel[]> {
    const image = (id: string, name: string): ImageModel => ({
      id,
      name,
      provider: PROVIDER_IDS.GEMINI_WEB,
      supportedTasks: ["text_to_image", "image_to_image"],
      aspectRatios: ["1:1", "16:9", "9:16", "4:3", "3:4"]
    });
    return [
      image(GEMINI_WEB_IMAGE_MODEL, "Gemini Images (web)"),
      ...listedModes().map((m) => image(`${GEMINI_WEB_IMAGE_MODEL}:${m.id}`, `Gemini Images (${m.name})`))
    ];
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [{
      id: GEMINI_WEB_VIDEO_MODEL,
      name: "Gemini Video (web)",
      provider: PROVIDER_IDS.GEMINI_WEB,
      supportedTasks: ["text_to_video", "image_to_video"],
      aspectRatios: ["16:9", "9:16"]
    }];
  }

  /** Chats by conversation thread id, for callers that do not persist the session themselves. */
  private readonly sessions = new Map<string, ProviderSession>();

  /** Chat models write tool calls as text. See text-tool-calls.ts. */
  override async hasToolSupport(_model: string): Promise<boolean> {
    return true;
  }

  override async generateMessage(args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<Message> {
    const { text } = await this.chatTurn(args);
    return replyMessage(text, args.tools ?? []);
  }

  override async *generateMessages(args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<ProviderStreamItem> {
    const { text, session } = await this.chatTurn(args);
    if (args.threadId) yield { type: "session", session };
    yield* replyStreamItems(replyMessage(text, args.tools ?? []));
  }

  /**
   * Continue the chat the prior session names, or start a new one. A chat
   * continues when the model and system prompt still match and there are new
   * messages. Then only those are sent. A chat that is gone falls back to a
   * new one with the whole conversation.
   */
  private async chatTurn(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    threadId?: string | null;
    providerSession?: ProviderSession | null;
    loadFullHistory?: () => Promise<Message[]>;
    signal?: AbortSignal;
  }): Promise<{ text: string; session: ProviderSession }> {
    const tools = args.tools ?? [];
    const systemHash = hashSystemPrompt(args.messages, tools);
    const threadId = args.threadId ?? null;
    const prior = args.providerSession ?? (threadId ? this.sessions.get(threadId) ?? null : null);
    const canResume =
      prior != null &&
      prior.providerId === this.provider &&
      prior.model === args.model &&
      (prior.systemHash == null || prior.systemHash === systemHash) &&
      args.messages.length > prior.checkpoint;

    let result: { conversationId: string; text: string } | null = null;
    if (canResume && prior) {
      const delta = args.messages.slice(prior.checkpoint);
      const images = await this.lastUserImages(delta, args.signal);
      try {
        result = await runChatTurn({ model: args.model, text: composeDelta(delta), images, conversationId: prior.token, signal: args.signal });
      } catch (error) {
        if (!(error instanceof ChatUnavailableError)) throw error;
        log.warn("Gemini chat cannot continue; starting a new one", { conversationId: prior.token, error: error.message });
      }
    }
    if (!result) {
      // The caller may have sent only the delta; a new chat needs the whole conversation.
      const messages = args.loadFullHistory ? await args.loadFullHistory() : args.messages;
      const images = await this.lastUserImages(messages, args.signal);
      result = await runChatTurn({ model: args.model, text: composePrompt(messages, tools), images, signal: args.signal });
    }
    const session: ProviderSession = {
      providerId: this.provider,
      model: args.model,
      token: result.conversationId,
      checkpoint: args.messages.length,
      systemHash
    };
    // Cache only when the caller does not thread the session itself; its copy is authoritative.
    if (threadId && args.providerSession == null) this.sessions.set(threadId, session);
    return { text: result.text, session };
  }

  /** The images of the last user message among `messages`. Gemini gets no earlier ones. */
  private async lastUserImages(messages: Message[], signal?: AbortSignal): Promise<Uint8Array[]> {
    const last = [...messages].reverse().find((m) => m.role === "user");
    const dropped = messages.filter((m) => m !== last).reduce((n, m) => n + imagesOf(m.content).length, 0);
    if (dropped > 0) log.warn("Gemini gets images from the last user message only; dropping earlier ones", { dropped });
    return last ? Promise.all(imagesOf(last.content).map((part) => this.imageBytes(part, signal))) : [];
  }

  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    return this.generateImage(params.prompt, [], params);
  }

  override async imageToImage(images: Uint8Array[], params: ImageToImageParams): Promise<Uint8Array> {
    if (images.length === 0) throw new Error("imageToImage needs at least one source image");
    return this.generateImage(params.prompt, images, { ...params, width: params.targetWidth, height: params.targetHeight });
  }

  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    return this.generateVideo(params.prompt, null, params);
  }

  override async imageToVideo(image: Uint8Array, params: ImageToVideoParams): Promise<Uint8Array> {
    if (params.endImage?.length) throw endFrameUnsupportedError("Gemini Web", params.model.id);
    return this.generateVideo(params.prompt ?? "", image, params);
  }

  private async generateImage(
    prompt: string,
    images: Uint8Array[],
    params: { model?: { id: string }; aspectRatio?: string | null; width?: number | null; height?: number | null; negativePrompt?: string | null; signal?: AbortSignal }
  ): Promise<Uint8Array> {
    // `gemini-web-image:<mode id>` runs the image tool in that mode.
    const modeId = params.model?.id.startsWith(`${GEMINI_WEB_IMAGE_MODEL}:`) ? params.model.id.slice(GEMINI_WEB_IMAGE_MODEL.length + 1) : null;
    const setup = async (ctx: GeminiTabContext): Promise<void> => {
      await openNewChat(ctx);
      if (modeId) await selectMode(ctx, modeId);
    };
    const text = [
      images.length > 0
        ? "Edit the attached image(s) as described and reply with one image. Do not ask questions."
        : "Generate one image. Do not ask questions.",
      prompt,
      aspectHint(params.aspectRatio, params.width, params.height),
      params.negativePrompt ? `Avoid: ${params.negativePrompt}.` : ""
    ].filter(Boolean).join("\n\n");
    // Each call owns its isolated tab from submit through full-size download,
    // while sibling calls submit and poll concurrently on other pool tabs.
    return geminiPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: GeminiTabContext = { slot, signal: params.signal };
        return submitTurn(ctx, setup, text, images);
      },
      waitAndDownload: async (slot, priorTurnId) => {
        const ctx: GeminiTabContext = { slot, signal: params.signal };
        const reply = await waitForReply(ctx, priorTurnId, IMAGE_TIMEOUT_MS);
        const url = reply.images.at(-1);
        if (!url) {
          throw new Error(`Gemini finished without an image${reply.text ? `: ${reply.text.slice(0, 300)}` : ""}.${chatLink(reply.conversationId)}`);
        }
        const downloadUrl = fullSizeImageUrl(url);
        const bytes = await slot.tab.download(downloadUrl, DOWNLOAD_TIMEOUT_MS, params.signal);
        validateWebMediaBytes({
          provider: "gemini-web",
          mediaType: "image",
          bytes,
          label: "generated image",
          url: downloadUrl
        });
        return bytes;
      }
    });
  }

  private async generateVideo(
    prompt: string,
    image: Uint8Array | null,
    params: { aspectRatio?: string | null; negativePrompt?: string | null; timeoutSeconds?: number | null; signal?: AbortSignal }
  ): Promise<Uint8Array> {
    const text = [
      image ? "Animate the attached image into a video." : "",
      prompt,
      params.negativePrompt ? `Avoid: ${params.negativePrompt}.` : ""
    ].filter(Boolean).join("\n\n");
    if (!text) throw new Error("A Gemini video needs a prompt or a start image");
    const timeoutMs = params.timeoutSeconds ? params.timeoutSeconds * 1000 : VIDEO_TIMEOUT_MS;
    return geminiPool.run({
      signal: params.signal,
      submit: async (slot) => {
        const ctx: GeminiTabContext = { slot, signal: params.signal };
        const setup = async (setupCtx: GeminiTabContext): Promise<void> => {
          await openNewChat(setupCtx);
          await enableTool(setupCtx, VIDEO_TOOL_ICON);
          await selectVideoAspect(setupCtx, params.aspectRatio === "9:16" ? "9:16" : "16:9");
        };
        return submitTurn(ctx, setup, text, image ? [image] : []);
      },
      waitAndDownload: async (slot, priorTurnId) => {
        const ctx: GeminiTabContext = { slot, signal: params.signal };
        const reply = await waitForReply(ctx, priorTurnId, CHAT_TIMEOUT_MS);
        if (!reply.conversationId) throw new Error("Gemini replied without a chat id");
        if (!reply.videoPending) {
          throw new Error(`Gemini did not start a video${reply.text ? `: ${reply.text.slice(0, 300)}` : ""}.${chatLink(reply.conversationId)}`);
        }
        const started = Date.now();
        let failures = 0;
        let lastText = reply.text;
        for (;;) {
          await sleep(VIDEO_POLL_INTERVAL_MS, params.signal);
          try {
            const found = findGeneratedVideo(await readChat(ctx, reply.conversationId));
            failures = 0;
            lastText = found.text || lastText;
            if (found.url) {
              log.info("Gemini video ready", { conversationId: reply.conversationId, seconds: Math.round((Date.now() - started) / 1000) });
              const bytes = await slot.tab.download(found.url, DOWNLOAD_TIMEOUT_MS, params.signal);
              validateWebMediaBytes({
                provider: "gemini-web",
                mediaType: "video",
                bytes,
                label: "generated video",
                url: found.url
              });
              return bytes;
            }
          } catch (error) {
            if (isFatalTabError(error)) {
              slot.invalidate();
              throw error;
            }
            if (error instanceof WebProviderContractError && error.code !== "TRANSIENT_HTTP_ERROR") throw error;
            if (params.signal?.aborted) throw error;
            log.warn("Gemini video poll failed", { failures: failures + 1, error: error instanceof Error ? error.message : String(error) });
            if (++failures > MAX_POLL_FAILURES) throw error;
          }
          if (Date.now() - started > timeoutMs) {
            slot.invalidate();
            throw new Error(`Gemini did not finish the video within ${timeoutMs / 1000}s${lastText ? ` (last reply: ${lastText.slice(0, 200)})` : ""}.${chatLink(reply.conversationId)}`);
          }
        }
      }
    });
  }

  /** Bytes of one image part: inline data, a data URI, an asset URI or a URL. */
  private async imageBytes(part: MessageImageContent, signal?: AbortSignal): Promise<Uint8Array> {
    const { data, uri } = part.image;
    if (data instanceof Uint8Array && data.length > 0) return data;
    const fromDataUri = (value: string): Uint8Array => new Uint8Array(Buffer.from(value.slice(value.indexOf(",") + 1), "base64"));
    if (typeof data === "string" && data.length > 0) return data.startsWith("data:") ? fromDataUri(data) : new Uint8Array(Buffer.from(data, "base64"));
    if (!uri) throw new Error("Image part has neither data nor a URI");
    const resolved = uri.startsWith("data:") ? uri : await this.resolveUri(uri);
    if (resolved.startsWith("data:")) return fromDataUri(resolved);
    const response = await fetchExternalMedia(resolved, signal ? { signal } : undefined);
    if (!response.ok) throw new Error(`Image download failed: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}
