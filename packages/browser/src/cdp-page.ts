/**
 * Minimal Page-like wrapper around the Chrome DevTools Protocol.
 *
 * Replaces the small subset of the Playwright API used by lib-browser nodes.
 * Backed by `chrome-launcher` (to start Chrome) and `chrome-remote-interface`
 * (to speak CDP). Designed to be lazy-loaded so installing Chrome is only
 * required when a browser node actually runs.
 */

import type { LaunchedChrome } from "chrome-launcher";

type CDPClient = any;

const DEFAULT_FLAGS = [
  "--headless=new",
  "--disable-gpu",
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-software-rasterizer",
  "--hide-scrollbars",
  "--mute-audio",
  "--window-size=1280,900"
];

export interface LaunchOptions {
  /** Existing CDP endpoint port. If set, a Chrome instance is not launched. */
  port?: number;
  extraFlags?: string[];
  viewport?: { width: number; height: number };
}

export type WaitUntil = "load" | "domcontentloaded" | "networkidle";

interface ConsoleHandler {
  (msg: { type: string; text: string }): void;
}

/** A function shipped into the page context and called through CDP. */
type PageFunction = (...args: never[]) => unknown;

/** The `Runtime.consoleAPICalled` payload this page reads. */
interface ConsoleApiEvent {
  type?: string;
  args?: Array<{ value?: unknown; description?: string }>;
}

/** The `Network.responseReceived` payload this page reads. */
interface ResponseReceivedEvent {
  type?: string;
  response?: { status?: number };
}

export class CdpPage {
  private currentUrl = "about:blank";
  private currentTitle = "";
  private viewport: { width: number; height: number };
  private consoleHandlers: ConsoleHandler[] = [];
  private lastNavStatus: number | null = null;

  constructor(private client: CDPClient, viewport: { width: number; height: number }) {
    this.viewport = viewport;
  }

  static async create(
    client: CDPClient,
    viewport: { width: number; height: number }
  ): Promise<CdpPage> {
    const { Page, Runtime, Network, DOM, Console } = client;
    await Promise.all([
      Page.enable(),
      Runtime.enable(),
      Network.enable(),
      DOM.enable(),
      Console.enable?.()
    ]);
    const page = new CdpPage(client, viewport);
    Runtime.consoleAPICalled((evt: ConsoleApiEvent) => {
      const text = (evt.args ?? [])
        .map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? "")))
        .join(" ");
      const type = evt.type ?? "log";
      for (const h of page.consoleHandlers) h({ type, text });
    });
    Network.responseReceived((evt: ResponseReceivedEvent) => {
      if (evt.type === "Document") {
        page.lastNavStatus = evt.response?.status ?? null;
      }
    });
    return page;
  }

  url(): string {
    return this.currentUrl;
  }

  viewportSize(): { width: number; height: number } {
    return this.viewport;
  }

  on(event: "console", handler: ConsoleHandler): void {
    if (event === "console") this.consoleHandlers.push(handler);
  }

  async title(): Promise<string> {
    const r = await this.client.Runtime.evaluate({
      expression: "document.title",
      returnByValue: true
    });
    return r.result?.value ?? this.currentTitle;
  }

  /**
   * Wait for a one-shot CDP page event. chrome-remote-interface's domain
   * namespace methods (`client.Page.loadEventFired(fn)`) subscribe and
   * return an unsubscribe function — there is no `.once()` like Playwright.
   * This helper subscribes, resolves on the first emission, and unsubscribes.
   */
  private createLoadWaiter(
    waitUntil: WaitUntil,
    timeout: number,
    label: string
  ): LoadWaiter {
    if (waitUntil === "networkidle") {
      return createNetworkIdleWaiter(this.client, timeout);
    }
    const eventName =
      waitUntil === "domcontentloaded" ? "domContentEventFired" : "loadEventFired";
    let settled = false;
    let off: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let resolvePromise: (() => void) | null = null;

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (off !== null) {
        const unsub = off;
        off = null;
        unsub();
      }
    };

    const promise = new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      try {
        off = this.client.Page[eventName](() => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        });
      } catch (err) {
        settled = true;
        cleanup();
        reject(err);
        return;
      }
      if (settled) {
        cleanup();
        return;
      }
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`Timed out after ${timeout}ms ${label}`));
      }, timeout);
    });

    return {
      promise,
      cancel: (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolvePromise?.();
      }
    };
  }

  async goto(
    url: string,
    opts: { waitUntil?: WaitUntil; timeout?: number } = {}
  ): Promise<{ status: number | null }> {
    const waitUntil: WaitUntil = opts.waitUntil ?? "load";
    const timeout = opts.timeout ?? 30000;
    this.lastNavStatus = null;
    const waiter = this.createLoadWaiter(waitUntil, timeout, `loading ${url}`);
    // Mark waiter.promise handled while Page.navigate is in flight so a short
    // timeout firing before navigate settles cannot emit unhandledRejection.
    void waiter.promise.catch(() => undefined);
    try {
      const navResult = (await this.client.Page.navigate({ url })) as
        | { errorText?: string }
        | undefined;
      if (navResult?.errorText) {
        throw new Error(`Navigation to ${url} failed: ${navResult.errorText}`);
      }
      await waiter.promise;
    } finally {
      waiter.cancel();
    }
    this.currentUrl = url;
    return { status: this.lastNavStatus };
  }

  async reload(opts: { waitUntil?: WaitUntil; timeout?: number } = {}): Promise<void> {
    const waitUntil: WaitUntil = opts.waitUntil ?? "load";
    const timeout = opts.timeout ?? 30000;
    const waiter = this.createLoadWaiter(waitUntil, timeout, "reloading");
    void waiter.promise.catch(() => undefined);
    try {
      await this.client.Page.reload({});
      await waiter.promise;
    } finally {
      waiter.cancel();
    }
  }

  async goBack(opts: { timeout?: number; waitUntil?: WaitUntil } = {}): Promise<void> {
    await this.historyNav(-1, opts);
  }
  async goForward(opts: { timeout?: number; waitUntil?: WaitUntil } = {}): Promise<void> {
    await this.historyNav(1, opts);
  }

  private async historyNav(
    delta: number,
    opts: { timeout?: number; waitUntil?: WaitUntil }
  ): Promise<void> {
    const history = await this.client.Page.getNavigationHistory();
    const idx = history.currentIndex + delta;
    const entry = history.entries[idx];
    if (!entry) return;
    await this.goto(entry.url, opts);
  }

  async content(): Promise<string> {
    const r = await this.client.Runtime.evaluate({
      expression: "document.documentElement.outerHTML",
      returnByValue: true
    });
    return r.result?.value ?? "";
  }

  /**
   * Run a function in the page context with arguments marshalled out-of-band
   * via CDP's `Runtime.callFunctionOn`. Argument values are passed in the
   * `arguments` array (serialised by the protocol) and never concatenated into
   * source, so untrusted strings cannot escape into executable code.
   */
  private async callFn<T = unknown>(
    fn: PageFunction,
    ...args: unknown[]
  ): Promise<T> {
    const Runtime = this.client.Runtime;
    const globalRef = await Runtime.evaluate({ expression: "globalThis" });
    const objectId = globalRef.result?.objectId;
    if (!objectId) {
      throw new Error("Failed to obtain global object reference");
    }
    try {
      const r = await Runtime.callFunctionOn({
        objectId,
        functionDeclaration: fn.toString(),
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        awaitPromise: true,
        userGesture: true
      });
      if (r.exceptionDetails) {
        throw new Error(
          r.exceptionDetails.exception?.description ??
            r.exceptionDetails.text ??
            "evaluation failed"
        );
      }
      return r.result?.value as T;
    } finally {
      try {
        await Runtime.releaseObject({ objectId });
      } catch {
        // ignore
      }
    }
  }

  async evaluate<T = unknown>(
    fnOrExpr: string | PageFunction,
    ...args: unknown[]
  ): Promise<T> {
    if (typeof fnOrExpr === "function") {
      return this.callFn<T>(fnOrExpr, ...args);
    }
    const r = await this.client.Runtime.evaluate({
      expression: `(async () => { return (${fnOrExpr}); })()`,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    });
    if (r.exceptionDetails) {
      throw new Error(
        r.exceptionDetails.exception?.description ??
          r.exceptionDetails.text ??
          "evaluation failed"
      );
    }
    return r.result?.value as T;
  }

  async waitForSelector(
    selector: string,
    opts: { timeout?: number } = {}
  ): Promise<{ exists: true }> {
    const timeout = opts.timeout ?? 30000;
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const found = await this.callFn<boolean>(
        (sel: string) => !!document.querySelector(sel),
        selector
      );
      if (found) return { exists: true };
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for selector: ${selector}`);
  }

  async click(selector: string): Promise<void> {
    const ok = await this.callFn<boolean>(
      (sel: string) => {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (!el) return false;
        el.scrollIntoView({ block: "center" });
        el.click();
        return true;
      },
      selector
    );
    if (!ok) throw new Error(`Element not found: ${selector}`);
  }

  async fill(selector: string, text: string): Promise<void> {
    const ok = await this.callFn<boolean>(
      (sel: string, val: string) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          el.focus();
          const prototype = el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
          if (!setter) {
            throw new Error(`Element has no value setter: ${sel}`);
          }
          // React tracks assignments through an own value setter. Use the native
          // setter so its input listener observes a change and updates state.
          setter.call(el, val);
        } else if (el instanceof HTMLElement && (
          el.isContentEditable ||
          ["", "true", "plaintext-only"].includes(el.getAttribute("contenteditable") ?? "false")
        )) {
          el.focus();
          el.textContent = val;
        } else {
          throw new Error(`Element is not an editable input, textarea or contenteditable element: ${sel}`);
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      },
      selector,
      text
    );
    if (!ok) throw new Error(`Element not found: ${selector}`);
  }

  async press(selector: string, key: string): Promise<void> {
    await this.click(selector);
    await this.keyboard.press(key);
  }

  async selectOption(selector: string, value: string): Promise<string[]> {
    const out = await this.callFn<string[] | null>(
      (sel: string, val: string) => {
        const el = document.querySelector(sel) as HTMLSelectElement | null;
        if (!el) return null;
        el.value = val;
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return [el.value];
      },
      selector,
      value
    );
    if (!out) throw new Error(`Element not found: ${selector}`);
    return out;
  }

  /**
   * Native file-input injection: resolve the `<input type="file">` matched by
   * `selector` to a CDP nodeId and hand Chrome real filesystem paths via
   * `DOM.setFileInputFiles`. The paths must exist on the machine running this
   * Chrome instance (host process for local Chrome, container for the sandbox);
   * when no such path is reachable — e.g. the extension transport driving the
   * user's own machine from the server — callers fall back to an in-page
   * DataTransfer injection instead.
   */
  async setFileInputFiles(selector: string, files: string[]): Promise<void> {
    const { root } = await this.client.DOM.getDocument({ depth: 0 });
    const { nodeId } = await this.client.DOM.querySelector({
      nodeId: root.nodeId,
      selector
    });
    if (!nodeId) throw new Error(`Element not found: ${selector}`);
    await this.client.DOM.setFileInputFiles({ files, nodeId });
  }

  async screenshot(opts: { fullPage?: boolean } = {}): Promise<Buffer> {
    const { data } = await this.client.Page.captureScreenshot({
      format: "png",
      captureBeyondViewport: opts.fullPage ?? false
    });
    return Buffer.from(data, "base64");
  }

  async screenshotOfElement(selector: string): Promise<Buffer> {
    const rect = await this.callFn<{ x: number; y: number; width: number; height: number } | null>(
      (sel: string) => {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (!el) return null;
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      },
      selector
    );
    if (!rect) throw new Error(`Element not found: ${selector}`);
    const { data } = await this.client.Page.captureScreenshot({
      format: "png",
      clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 }
    });
    return Buffer.from(data, "base64");
  }

  readonly mouse = {
    move: async (x: number, y: number): Promise<void> => {
      await this.client.Input.dispatchMouseEvent({ type: "mouseMoved", x, y });
    },
    click: async (x: number, y: number): Promise<void> => {
      await this.client.Input.dispatchMouseEvent({
        type: "mousePressed",
        x,
        y,
        button: "left",
        clickCount: 1
      });
      await this.client.Input.dispatchMouseEvent({
        type: "mouseReleased",
        x,
        y,
        button: "left",
        clickCount: 1
      });
    }
  };

  readonly keyboard = {
    type: async (text: string): Promise<void> => {
      for (const ch of text) {
        await this.client.Input.dispatchKeyEvent({ type: "char", text: ch });
      }
    },
    press: async (key: string): Promise<void> => {
      const code = mapKey(key);
      await this.client.Input.dispatchKeyEvent({
        type: "keyDown",
        key: code.key,
        code: code.code,
        windowsVirtualKeyCode: code.vk,
        text: code.text
      });
      await this.client.Input.dispatchKeyEvent({
        type: "keyUp",
        key: code.key,
        code: code.code,
        windowsVirtualKeyCode: code.vk
      });
    }
  };
}

interface LoadWaiter {
  promise: Promise<void>;
  cancel: () => void;
}

function createNetworkIdleWaiter(client: CDPClient, timeout: number): LoadWaiter {
  let settled = false;
  let inflight = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let overall: ReturnType<typeof setTimeout> | null = null;
  let offLoad: (() => void) | undefined;
  let offReq: (() => void) | undefined;
  let offFinished: (() => void) | undefined;
  let offFailed: (() => void) | undefined;
  let resolvePromise: (() => void) | null = null;

  const cleanup = (): void => {
    if (overall !== null) {
      clearTimeout(overall);
      overall = null;
    }
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    offLoad?.();
    offLoad = undefined;
    offReq?.();
    offReq = undefined;
    offFinished?.();
    offFinished = undefined;
    offFailed?.();
    offFailed = undefined;
  };

  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve;

    const armIdle = (): void => {
      if (settled) return;
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      }, 500);
    };
    const onLoad = (): void => {
      if (inflight === 0) armIdle();
    };
    const onReq = (): void => {
      inflight++;
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };
    const onDone = (): void => {
      inflight = Math.max(0, inflight - 1);
      if (inflight === 0) armIdle();
    };

    try {
      // Subscribe first so the unsubscribers exist before any timer can fire.
      offLoad = client.Page.loadEventFired(onLoad);
      offReq = client.Network.requestWillBeSent(onReq);
      offFinished = client.Network.loadingFinished(onDone);
      offFailed = client.Network.loadingFailed(onDone);
    } catch (err) {
      settled = true;
      cleanup();
      reject(err);
      return;
    }

    overall = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Timed out after ${timeout}ms waiting for network idle`));
    }, timeout);

    armIdle();
  });

  return {
    promise,
    cancel: (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise?.();
    }
  };
}

interface KeyDefinition {
  key: string;
  code: string;
  vk: number;
  text?: string;
}

const NAMED_KEYS = {
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", vk: 9 },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  Space: { key: " ", code: "Space", vk: 32, text: " " }
} satisfies Record<string, KeyDefinition>;

function isNamedKey(key: string): key is keyof typeof NAMED_KEYS {
  return Object.hasOwn(NAMED_KEYS, key);
}

function mapKey(key: string): KeyDefinition {
  if (isNamedKey(key)) return NAMED_KEYS[key];
  if (key.length === 1) {
    return { key, code: `Key${key.toUpperCase()}`, vk: key.toUpperCase().charCodeAt(0), text: key };
  }
  return { key, code: key, vk: 0 };
}

export async function launchBrowser(opts: LaunchOptions = {}): Promise<{
  client: CDPClient;
  chrome: LaunchedChrome | null;
  close: () => Promise<void>;
}> {
  const viewport = opts.viewport ?? { width: 1280, height: 900 };
  let chrome: LaunchedChrome | null = null;
  let port = opts.port;

  if (!port) {
    const { launch } = await import("chrome-launcher");
    const flags = [...DEFAULT_FLAGS];
    if (opts.extraFlags) flags.push(...opts.extraFlags);
    chrome = await launch({
      chromeFlags: flags,
      ignoreDefaultFlags: false,
      // Honor CHROME_PATH when set (sandbox container points at
      // /usr/bin/chromium); otherwise fall back to chrome-launcher's own
      // platform-aware discovery for local dev.
      chromePath: process.env.CHROME_PATH || undefined
    });
    port = chrome.port;
  }

  let client: CDPClient | null = null;
  try {
    const CDPMod = (await import("chrome-remote-interface")).default;
    client = await CDPMod({ port });
    await client.Emulation.setDeviceMetricsOverride({
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false
    });
  } catch (err) {
    if (client) {
      try {
        await client.close();
      } catch {
        // Best-effort cleanup of partially initialized CDP client.
      }
    }
    if (chrome) {
      try {
        await chrome.kill();
      } catch {
        // Best-effort cleanup of launched Chrome process.
      }
    }
    throw err;
  }

  return {
    client,
    chrome,
    close: async () => {
      try {
        await client.close();
      } catch {
        // ignore
      }
      if (chrome) {
        try {
          await chrome.kill();
        } catch {
          // ignore
        }
      }
    }
  };
}

export async function withPage<T>(
  opts: LaunchOptions,
  fn: (page: CdpPage) => Promise<T>
): Promise<T> {
  const session = await launchBrowser(opts);
  try {
    const page = await CdpPage.create(session.client, opts.viewport ?? { width: 1280, height: 900 });
    return await fn(page);
  } finally {
    await session.close();
  }
}
