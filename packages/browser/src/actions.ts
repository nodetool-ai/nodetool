/**
 * The browser action loop: one page, driven action by action.
 *
 * The session is a process singleton, so cookies, navigation history and
 * indexed elements persist between actions — and every caller in the process
 * shares one page. It is transport-agnostic: the same actions run against a
 * headless Chrome this process launched or, over the extension relay, the tab
 * the user is already signed in to.
 *
 * Element indexing on `browser_view`: a JS expression assigns a sequential
 * `data-nt-idx` attribute to interactive elements; subsequent click/input/
 * select_option tools address by that index. Indexes are rebuilt on every
 * view, so callers must view before relying on an index.
 */

import {
  BrowserViewInput,
  BrowserNavigateInput,
  BrowserRestartInput,
  BrowserClickInput,
  BrowserInputTextInput,
  BrowserMoveMouseInput,
  BrowserPressKeyInput,
  BrowserSelectOptionInput,
  BrowserScrollInput,
  BrowserConsoleExecInput,
  BrowserConsoleViewInput,
  BrowserCaptureMediaInput,
  BrowserUploadAssetRaw,
  type BrowserViewOutput,
  type BrowserNavigateOutput,
  type BrowserRestartOutput,
  type BrowserClickOutput,
  type BrowserInputTextOutput,
  type BrowserMoveMouseOutput,
  type BrowserPressKeyOutput,
  type BrowserSelectOptionOutput,
  type BrowserScrollOutput,
  type BrowserConsoleExecOutput,
  type BrowserConsoleViewOutput,
  type BrowserCaptureMediaRaw,
  type BrowserUploadAssetOutput,
  type BrowserStatusOutput,
  type BrowserTransport,
  type BrowserElement,
  type BrowserConsoleMessage
} from "./schemas.js";
import { Buffer } from "node:buffer";
import { createLogger } from "@nodetool-ai/config";
import type { CdpPage } from "./cdp-page.js";
import { captureMediaInPage } from "./capture.js";
import { uploadAssetToInput } from "./upload.js";

const log = createLogger("nodetool.browser");

const CONSOLE_BUFFER_MAX = 500;

/** How many recent response bodies the capture rung-1 tracker remembers. */
const RESPONSE_TRACKER_MAX = 256;

/**
 * Minimal `chrome-remote-interface`-shaped surface the capture ladder uses for
 * its rung-1 `Network.getResponseBody` lookup. Both the local CDP client and
 * the synthetic extension client satisfy it.
 */
interface CaptureCdpClient {
  Network: {
    responseReceived(
      cb: (evt: Record<string, unknown>) => void
    ): () => void;
    loadingFinished(
      cb: (evt: Record<string, unknown>) => void
    ): () => void;
    getResponseBody(params: {
      requestId: string;
    }): Promise<{ body: string; base64Encoded: boolean }>;
  };
}

/**
 * Tracks finished network responses by URL so capture_media can pull bytes via
 * `Network.getResponseBody` (rung 1) before falling back to an in-page fetch.
 * The map is bounded to the most recent {@link RESPONSE_TRACKER_MAX} entries.
 */
interface ResponseTracker {
  /** Resolve the requestId + MIME for the most recent response at `url`. */
  lookup(url: string): { requestId: string; mime: string } | null;
}

function attachResponseTracker(client: CaptureCdpClient): ResponseTracker {
  const byUrl = new Map<string, { requestId: string; mime: string }>();
  const order: string[] = [];
  client.Network.responseReceived((evt) => {
    const response = evt.response as
      | { url?: string; mimeType?: string }
      | undefined;
    const requestId = evt.requestId;
    if (!response?.url || typeof requestId !== "string") return;
    if (!byUrl.has(response.url)) order.push(response.url);
    byUrl.set(response.url, {
      requestId,
      mime: response.mimeType ?? "application/octet-stream"
    });
    while (order.length > RESPONSE_TRACKER_MAX) {
      const evicted = order.shift();
      if (evicted !== undefined) byUrl.delete(evicted);
    }
  });
  return {
    lookup: (url) => byUrl.get(url) ?? null
  };
}

interface BrowserState {
  page: CdpPage;
  close: () => Promise<void>;
  consoleMessages: BrowserConsoleMessage[];
  /** How the page was built — determines the {@link browserRestart} strategy. */
  transport: BrowserTransport;
  /**
   * Tracks finished network responses for capture_media's rung-1 lookup. Null
   * when the underlying client doesn't expose the Network domain we need.
   */
  responseTracker: ResponseTracker | null;
  /** Raw CDP client for rung-1 `Network.getResponseBody`. */
  captureClient: CaptureCdpClient | null;
}

let state: BrowserState | null = null;
let pendingState: Promise<BrowserState> | null = null;
let sessionGeneration = 0;
let shutdownHooked = false;
/** Transport a caller pinned with `browser_restart`, overriding the env. */
let transportOverride: BrowserTransport | null = null;

/**
 * Resolve the transport for the shared browser session.
 *
 * The extension transport drives the user's real, logged-in Chrome through the
 * native messaging host's socket. It is selected by `NODETOOL_BROWSER_TRANSPORT`.
 */
function resolveTransport(): BrowserTransport {
  if (transportOverride) return transportOverride;
  if (process.env.NODETOOL_BROWSER_TRANSPORT === "extension") return "extension";
  return "local";
}

/** Whether a native host is accepting connections, meaning the extension is running. */
async function extensionConnected(): Promise<boolean> {
  const { isBridgeAvailable } = await import("./extension/socket-channel.js");
  return isBridgeAvailable();
}

/**
 * Wire the console ring buffer to a {@link CdpPage}. Console events flow through
 * the same `CdpPage` path regardless of transport, so this is shared verbatim
 * between the local and extension branches.
 */
function attachConsoleBuffer(
  page: CdpPage,
  consoleMessages: BrowserConsoleMessage[]
): void {
  page.on("console", (msg) => {
    consoleMessages.push({
      type: msg.type,
      text: msg.text,
      timestamp: Date.now()
    });
    if (consoleMessages.length > CONSOLE_BUFFER_MAX) {
      consoleMessages.splice(0, consoleMessages.length - CONSOLE_BUFFER_MAX);
    }
  });
}

function hookShutdown(): void {
  if (shutdownHooked || typeof process === "undefined") return;
  shutdownHooked = true;
  const onExit = (): void => {
    sessionGeneration++;
    pendingState = null;
    if (state) {
      // Best-effort, synchronous fire-and-forget — process is exiting.
      state.close().catch(() => undefined);
      state = null;
    }
  };
  process.once("SIGINT", onExit);
  process.once("SIGTERM", onExit);
  process.once("exit", onExit);
}

interface ExtensionAttachOptions {
  urlMatch?: string;
  createUrl?: string;
}

async function createBrowserState(
  attachOptions?: ExtensionAttachOptions
): Promise<BrowserState> {
  const transport = resolveTransport();
  const consoleMessages: BrowserConsoleMessage[] = [];

  if (transport === "extension") {
    const { createExtensionPage } = await import("./extension/page.js");
    log.info("Extension transport selected", {
      extensionConnected: await extensionConnected()
    });
    let handle: Awaited<ReturnType<typeof createExtensionPage>>;
    try {
      const pageOptions: NonNullable<Parameters<typeof createExtensionPage>[1]> = {
        viewport: { width: 1280, height: 900 }
      };
      if (attachOptions?.urlMatch) {
        pageOptions.urlMatch = attachOptions.urlMatch;
      }
      if (attachOptions?.createUrl) {
        pageOptions.createUrl = attachOptions.createUrl;
      }
      handle = await createExtensionPage(undefined, pageOptions);
      log.info("Extension attached; CDP page ready");
    } catch (err) {
      log.error(
        "Failed to attach to browser extension",
        err instanceof Error ? err : new Error(String(err))
      );
      throw err;
    }
    try {
      attachConsoleBuffer(handle.page, consoleMessages);
      // SAFETY: the extension client types every CDP domain as a dynamic
      // `DomainNamespace`, which declares none of the three `Network.*` members
      // `CaptureCdpClient` names, though the live client answers all three.
      const captureClient = handle.client as unknown as CaptureCdpClient;
      return {
        page: handle.page,
        close: handle.close,
        consoleMessages,
        transport,
        captureClient,
        responseTracker: attachResponseTracker(captureClient)
      };
    } catch (err) {
      await handle.close().catch(() => undefined);
      throw err;
    }
  }

  const { launchBrowser, CdpPage: CdpPageCls } = await import("./cdp-page.js");
  const session = await launchBrowser({
    viewport: { width: 1280, height: 900 }
  });
  try {
    const page = await CdpPageCls.create(session.client, {
      width: 1280,
      height: 900
    });

    attachConsoleBuffer(page, consoleMessages);

    // SAFETY: as above — a dynamically typed CDP domain namespace that answers
    // the three `Network.*` members at runtime.
    const captureClient = session.client as unknown as CaptureCdpClient;
    return {
      page,
      close: session.close,
      consoleMessages,
      transport,
      captureClient,
      responseTracker: attachResponseTracker(captureClient)
    };
  } catch (err) {
    await session.close().catch(() => undefined);
    throw err;
  }
}

async function ensureState(
  attachOptions?: ExtensionAttachOptions
): Promise<BrowserState> {
  if (state) return state;
  if (pendingState) return pendingState;

  const generation = sessionGeneration;
  const init = (async (): Promise<BrowserState> => {
    const created = await createBrowserState(attachOptions);
    if (generation !== sessionGeneration) {
      await created.close().catch(() => undefined);
      throw new Error("Browser session was closed during initialization");
    }
    state = created;
    hookShutdown();
    return created;
  })();

  pendingState = init;
  try {
    return await init;
  } finally {
    if (pendingState === init) {
      pendingState = null;
    }
  }
}

async function teardownCurrentSession(): Promise<void> {
  sessionGeneration++;
  const inflight = pendingState;
  pendingState = null;
  const active = state;
  state = null;
  if (inflight) {
    await inflight.catch(() => undefined);
  }
  if (active) {
    try {
      await active.close();
    } catch {
      // ignore
    }
  }
}

export async function browserView(
  input: BrowserViewInput
): Promise<BrowserViewOutput> {
  const parsed = BrowserViewInput.parse(input);
  const s = await ensureState();
  const { page } = s;

  const elements = (await page.evaluate(() => {
    const SELECTOR =
      "a, button, input, select, textarea, [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='menuitem'], [role='tab'], [onclick], [tabindex]";
    const nodes = Array.from(document.querySelectorAll(SELECTOR));
    return nodes.flatMap((el, i) => {
      const he = el as HTMLElement;
      const rect = he.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return [];
      const style = window.getComputedStyle(he);
      if (style.visibility === "hidden" || style.display === "none") return [];
      he.setAttribute("data-nt-idx", String(i));
      const attrs: Record<string, string> = {};
      for (const a of Array.from(he.attributes)) {
        if (a.name.startsWith("data-nt-")) continue;
        attrs[a.name] = a.value;
      }
      return [
        {
          index: i,
          tag: he.tagName.toLowerCase(),
          role: he.getAttribute("role"),
          text: (he.innerText || he.getAttribute("value") || "").slice(0, 200),
          attributes: attrs,
          bbox: {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height
          }
        }
      ];
    });
  })) as BrowserElement[];

  const viewport = page.viewportSize();
  const url = page.url();
  const title = await page.title();

  const want =
    parsed.include_screenshot === undefined ? true : parsed.include_screenshot;
  let screenshot: string | null = null;
  if (want) {
    const buf = await page.screenshot({ fullPage: false });
    screenshot = buf.toString("base64");
  }

  return { url, title, viewport, elements, screenshot_png_b64: screenshot };
}

export async function browserNavigate(
  input: BrowserNavigateInput
): Promise<BrowserNavigateOutput> {
  const parsed = BrowserNavigateInput.parse(input);
  const s = await ensureState();
  const waitUntil = parsed.wait_until ?? "load";
  const res = await s.page.goto(parsed.url, { waitUntil });
  return {
    url: s.page.url(),
    title: await s.page.title(),
    status: res.status
  };
}

export async function browserRestart(
  input: BrowserRestartInput
): Promise<BrowserRestartOutput> {
  const parsed = BrowserRestartInput.parse(input);
  // Local transport: close() kills Chrome, ensureState() relaunches it.
  // Extension transport: close() detaches the debugger (Chrome stays alive),
  // ensureState() re-attaches to the active tab. Same detach+re-attach cycle,
  // no Chrome process is killed.
  //
  // A restart is also the only point where the transport can change: the
  // session is a process singleton, so switching means tearing it down first.
  if (parsed.transport) {
    transportOverride = parsed.transport;
  }
  await teardownCurrentSession();
  const attachOptions: ExtensionAttachOptions | undefined = parsed.url_match
    ? { urlMatch: parsed.url_match, createUrl: parsed.url }
    : undefined;
  const s = await ensureState(attachOptions);
  if (parsed.url && !parsed.url_match) {
    await s.page.goto(parsed.url, { waitUntil: "load" });
  }
  return { url: s.page.url(), transport: s.transport };
}

/**
 * Report what a browser action would drive right now, without opening a
 * session — which transport is selected, whether an extension is attached to
 * the server, and where an already-open session is pointed.
 *
 * The question this answers is the one that used to be a 30-second attach
 * timeout: an agent asked to drive the user's logged-in Chrome can find out
 * that nobody has clicked "Attach to this tab" before it spends the wait.
 */
export async function browserStatus(): Promise<BrowserStatusOutput> {
  const transport = resolveTransport();
  const connected =
    transport === "extension" ? await extensionConnected() : null;

  let hint: string | null = null;
  if (transport === "local") {
    hint =
      "Driving a headless Chrome launched by this process — the page carries " +
      "no login. Call browser_restart with transport:'extension' to drive " +
      "the user's own signed-in Chrome instead.";
  } else if (connected === false) {
    const { BRIDGE_UNAVAILABLE_MESSAGE } = await import("./extension/socket-channel.js");
    hint = BRIDGE_UNAVAILABLE_MESSAGE;
  }

  const active = state;
  if (!active) {
    return {
      transport,
      session_open: false,
      extension_connected: connected,
      url: null,
      title: null,
      hint
    };
  }
  try {
    const title = await active.page.title();
    return {
      transport: active.transport,
      session_open: true,
      extension_connected: connected,
      url: active.page.url(),
      title,
      hint
    };
  } catch {
    if (state === active) {
      state = null;
    }
    await active.close().catch(() => undefined);
    return {
      transport,
      session_open: false,
      extension_connected: connected,
      url: null,
      title: null,
      hint
    };
  }
}

export async function browserClick(
  input: BrowserClickInput
): Promise<BrowserClickOutput> {
  const parsed = BrowserClickInput.parse(input);
  const s = await ensureState();
  if (parsed.index !== undefined) {
    await s.page.click(`[data-nt-idx="${parsed.index}"]`);
  } else {
    await s.page.mouse.click(parsed.coordinate_x!, parsed.coordinate_y!);
  }
  return { clicked: true };
}

export async function browserInput(
  input: BrowserInputTextInput
): Promise<BrowserInputTextOutput> {
  const parsed = BrowserInputTextInput.parse(input);
  const s = await ensureState();
  if (parsed.index !== undefined) {
    const sel = `[data-nt-idx="${parsed.index}"]`;
    await s.page.fill(sel, parsed.text);
    if (parsed.press_enter) {
      await s.page.press(sel, "Enter");
    }
  } else {
    await s.page.mouse.click(parsed.coordinate_x!, parsed.coordinate_y!);
    await s.page.keyboard.type(parsed.text);
    if (parsed.press_enter) {
      await s.page.keyboard.press("Enter");
    }
  }
  return { typed: true };
}

export async function browserMoveMouse(
  input: BrowserMoveMouseInput
): Promise<BrowserMoveMouseOutput> {
  const parsed = BrowserMoveMouseInput.parse(input);
  const s = await ensureState();
  await s.page.mouse.move(parsed.coordinate_x, parsed.coordinate_y);
  return { moved: true };
}

export async function browserPressKey(
  input: BrowserPressKeyInput
): Promise<BrowserPressKeyOutput> {
  const parsed = BrowserPressKeyInput.parse(input);
  const s = await ensureState();
  await s.page.keyboard.press(parsed.key);
  return { pressed: true };
}

export async function browserSelectOption(
  input: BrowserSelectOptionInput
): Promise<BrowserSelectOptionOutput> {
  const parsed = BrowserSelectOptionInput.parse(input);
  const s = await ensureState();
  const sel = `[data-nt-idx="${parsed.index}"]`;
  const selected = await s.page.selectOption(sel, parsed.option);
  return { selected };
}

export async function browserScroll(
  input: BrowserScrollInput
): Promise<BrowserScrollOutput> {
  const parsed = BrowserScrollInput.parse(input);
  const s = await ensureState();
  const args = {
    top: parsed.to_top === true,
    bottom: parsed.to_bottom === true,
    pixels: parsed.pixels ?? null
  };
  const scrollY = await s.page.evaluate(
    (a: { top: boolean; bottom: boolean; pixels: number | null }) => {
      if (a.top) {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      } else if (a.bottom) {
        window.scrollTo({
          top: document.documentElement.scrollHeight,
          behavior: "instant" as ScrollBehavior
        });
      } else if (a.pixels !== null) {
        window.scrollBy({
          top: a.pixels,
          behavior: "instant" as ScrollBehavior
        });
      }
      return window.scrollY;
    },
    args
  );
  return { scroll_y: scrollY as number };
}

export async function browserConsoleExec(
  input: BrowserConsoleExecInput
): Promise<BrowserConsoleExecOutput> {
  const parsed = BrowserConsoleExecInput.parse(input);
  const s = await ensureState();
  const result = await s.page.evaluate(parsed.javascript);
  return { result_json: JSON.stringify(result ?? null) };
}

export async function browserConsoleView(
  input: BrowserConsoleViewInput
): Promise<BrowserConsoleViewOutput> {
  const parsed = BrowserConsoleViewInput.parse(input);
  const s = await ensureState();
  const max = parsed.max_lines ?? 100;
  const messages = s.consoleMessages.slice(-max);
  return { messages };
}

/**
 * Capture generated media from the page as bytes, via the capture ladder:
 *
 *   1. `Network.getResponseBody` for a tracked requestId (when a `resource_url`
 *      the page already fetched is given). Cheapest — no re-fetch.
 *   2. In-page `fetch()` of a `blob:`/`<video>`/`<audio>`/`<img>` source to an
 *      ArrayBuffer, base64 back. The universal rung.
 *
 * Rung 3 (extension `chrome.downloads` → media_chunk/media_end) is not wired in
 * this build; rungs 1–2 cover the consumer media-generation UIs we target.
 *
 * Returns raw base64 bytes + MIME; the calling tool wrapper persists them as an
 * asset via the same `persistOutput` path screenshots use.
 */
export async function browserCaptureMedia(
  input: BrowserCaptureMediaInput
): Promise<BrowserCaptureMediaRaw> {
  const parsed = BrowserCaptureMediaInput.parse(input);
  const s = await ensureState();

  // Rung 1: a response body the page already fetched, addressed by URL.
  const resourceUrl = parsed.resource_url;
  if (resourceUrl && s.responseTracker && s.captureClient) {
    const hit = s.responseTracker.lookup(resourceUrl);
    if (hit) {
      try {
        const { body, base64Encoded } =
          await s.captureClient.Network.getResponseBody({
            requestId: hit.requestId
          });
        const media_b64 = base64Encoded
          ? body
          : Buffer.from(body, "utf-8").toString("base64");
        if (media_b64.length > 0) {
          return {
            media_b64,
            mime_type: hit.mime || "application/octet-stream",
            source_url: resourceUrl,
            via: "response_body"
          };
        }
      } catch {
        // Body evicted or unavailable — fall through to the in-page fetch.
      }
    }
  }

  // Rung 2: in-page fetch (handles index / url / resource_url uniformly).
  return captureMediaInPage(s.page, parsed);
}

/**
 * Inject a NodeTool asset (resolved to bytes host-side) into a page file input.
 *
 * Tries native `DOM.setFileInputFiles` against a temp file this process writes
 * — reachable by the local host Chrome and the sandbox container's Chrome — and
 * falls back to an in-page DataTransfer `File` injection when no path is
 * reachable (the extension transport drives the user's own machine). The
 * fallback is automatic.
 */
export async function browserUploadAsset(
  input: BrowserUploadAssetRaw
): Promise<BrowserUploadAssetOutput> {
  const parsed = BrowserUploadAssetRaw.parse(input);
  const s = await ensureState();
  return uploadAssetToInput(s.page, parsed);
}

/** Close the shared session and forget the pinned transport. */
export async function closeBrowserSession(): Promise<void> {
  transportOverride = null;
  await teardownCurrentSession();
}
