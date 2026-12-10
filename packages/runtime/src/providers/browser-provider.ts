/**
 * BrowserProvider — headless Chromium automation over CDP (pure JS, no
 * Playwright, no native `.node` addons) for:
 *
 * - `screenshot`: navigate to a URL and capture a PNG of the page or an element
 *   via `@nodetool-ai/browser`'s `withPage`.
 * - `renderModel3D`: render a GLB/glTF 3D model to a PNG via headless Chromium
 *   with SwiftShader WebGL2 and the pre-bundled `render3d-page.js` three.js
 *   scene runner.
 *
 * Runs identically in the full Node.js server and in `packages/sidecar`
 * (sidecar Rule R4 compliant).
 */

import {
  createLogger,
  loadPackageAssetBytes,
  runtimeLocations
} from "@nodetool-ai/config";
import {
  isNonEmptyString,
  missingRuntimePackageError
} from "@nodetool-ai/protocol";
import { BaseProvider } from "./base-provider.js";
import type { Message, ProviderStreamItem } from "./types.js";

const log = createLogger("nodetool.runtime.providers.browser");

import { BROWSER_PROVIDER_ID } from "./defaults.js";
export { BROWSER_PROVIDER_ID } from "./defaults.js";

export type BrowserWaitUntil = "load" | "domcontentloaded" | "networkidle";
export type BrowserScreenshotFormat = "png";
export type BrowserModel3DLightingPreset = "studio" | "soft" | "flat";
export type BrowserModel3DRenderPass = "beauty" | "clay" | "depth" | "normal";

export interface BrowserViewport {
  width: number;
  height: number;
}

export interface BrowserScreenshotParams {
  url: string;
  selector?: string;
  timeout?: number;
  viewport?: BrowserViewport;
  waitUntil?: BrowserWaitUntil;
  fullPage?: boolean;
  format?: BrowserScreenshotFormat;
  signal?: AbortSignal;
}

export interface BrowserRenderModel3DParams {
  glbBytes: Uint8Array;
  width?: number;
  height?: number;
  azimuthDeg?: number;
  elevationDeg?: number;
  fovDeg?: number;
  zoom?: number;
  lighting?: BrowserModel3DLightingPreset;
  lightIntensity?: number;
  backgroundColor?: string;
  transparent?: boolean;
  pass?: BrowserModel3DRenderPass;
  signal?: AbortSignal;
}

export interface BrowserScreenshotPage {
  goto(
    url: string,
    opts?: { waitUntil?: BrowserWaitUntil; timeout?: number }
  ): Promise<unknown>;
  waitForSelector(
    selector: string,
    opts?: { timeout?: number }
  ): Promise<unknown>;
  screenshot(opts?: { fullPage?: boolean }): Promise<Uint8Array>;
  screenshotOfElement(selector: string): Promise<Uint8Array>;
}

export interface BrowserWithPageOptions {
  port?: number;
  extraFlags?: string[];
  viewport?: BrowserViewport;
}

export type BrowserWithPageFn = <T>(
  opts: BrowserWithPageOptions,
  fn: (page: BrowserScreenshotPage) => Promise<T>
) => Promise<T>;

export interface RenderCdpEvaluateResult {
  result?: { type?: string; value?: unknown };
  exceptionDetails?: {
    text?: string;
    exception?: { description?: string; value?: unknown };
  };
}

export interface RenderCdpClient {
  Runtime: {
    enable(): Promise<object>;
    evaluate(params: {
      expression: string;
      awaitPromise?: boolean;
      returnByValue?: boolean;
    }): Promise<RenderCdpEvaluateResult>;
  };
  close(): Promise<void>;
}

export interface EventLoopHandle {
  ref(): void;
  unref(): void;
}

export interface LaunchedRenderChrome {
  pid?: number;
  port: number;
  process?: EventLoopHandle;
  kill(): void | Promise<void>;
}

export interface BrowserProviderOptions {
  withPage?: BrowserWithPageFn;
  loadRenderBundle?: () => Promise<string>;
  launchChrome?: (opts: {
    chromeFlags: string[];
    chromePath?: string;
  }) => Promise<LaunchedRenderChrome>;
  connectCdp?: (port: number) => Promise<RenderCdpClient>;
  resolveChromePath?: () => Promise<string | undefined>;
  idleCloseMs?: number;
  renderTimeoutMs?: number;
  launchRetryDelayMs?: number;
}

const DEFAULT_SCREENSHOT_TIMEOUT_MS = 30_000;
const RENDER_TIMEOUT_MS = 120_000;
const CDP_CONNECT_TIMEOUT_MS = 10_000;
const CDP_CONNECT_RETRY_MS = 100;
const IDLE_CLOSE_MS = 60_000;
const LAUNCH_RETRY_DELAY_MS = 1_000;

const RENDER_CHROME_FLAGS = [
  "--headless=new",
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  // Software WebGL: ANGLE on SwiftShader, explicitly allowed (Chrome 137+
  // refuses software WebGL in headless without the unsafe opt-in).
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--hide-scrollbars",
  "--mute-audio"
];

interface RenderBrowser {
  readonly chrome: LaunchedRenderChrome;
  readonly client: RenderCdpClient;
  readonly chromePath: string | undefined;
  readonly onExit: () => void;
}

/** A failure of the page or browser, not of the 3D model being rendered. */
class RenderBrowserError extends Error {}

function toPlainUint8Array(bytes: Uint8Array): Uint8Array {
  return bytes.constructor === Uint8Array
    ? bytes
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

async function raceAbort<T>(
  work: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) {
    return work;
  }
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      reject(signal.reason ?? new Error("Aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
    void work.catch(() => undefined);
  }
}

async function withTimeoutAndAbort<T>(
  work: Promise<T>,
  label: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const racers: Promise<T>[] = [work];

  racers.push(
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new Error(`RenderToImage: ${label} timed out after ${timeoutMs}ms`)
        );
      }, timeoutMs);
      timer.unref?.();
    })
  );

  if (signal) {
    racers.push(
      new Promise<never>((_, reject) => {
        onAbort = () => {
          reject(signal.reason ?? new Error("Aborted"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      })
    );
  }

  try {
    return await Promise.race(racers);
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
    void work.catch(() => undefined);
  }
}

function throwOnCdpException(
  result: RenderCdpEvaluateResult,
  stage: string
): void {
  if (!result.exceptionDetails) {
    return;
  }
  const exception = result.exceptionDetails.exception;
  const detail =
    exception?.description ??
    (exception?.value !== undefined ? String(exception.value) : undefined) ??
    result.exceptionDetails.text ??
    "unknown error";
  throw new Error(`RenderToImage (${stage}): ${detail}`);
}

function isChromeNotInstalled(err: unknown): boolean {
  return (
    err instanceof Error &&
    (("code" in err && err.code === "ERR_LAUNCHER_NOT_INSTALLED") ||
      /No Chrome installations found/i.test(err.message))
  );
}

function holdEventLoop(browser: RenderBrowser, hold: boolean): void {
  // SAFETY: chrome-remote-interface keeps its `ws` socket on `_ws`, and ws
  // keeps the net.Socket on `_socket`; both are absent once the client closes.
  const socket = (
    browser.client as unknown as { _ws?: { _socket?: EventLoopHandle | null } }
  )._ws?._socket;
  for (const handle of [browser.chrome.process, socket]) {
    if (hold) {
      handle?.ref();
    } else {
      handle?.unref();
    }
  }
}

async function launchChromeWithRetry<T>(
  launch: () => Promise<T>,
  retryDelayMs: number
): Promise<T> {
  try {
    return await launch();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    return await launch();
  }
}

async function defaultResolveChromePath(): Promise<string | undefined> {
  const configured = process.env.CHROME_PATH?.trim();
  if (configured) {
    return configured;
  }
  try {
    const { installedAppBinary } = await import(
      "@nodetool-ai/config/app-binary-runtime"
    );
    return (
      (await installedAppBinary("chrome", runtimeLocations().chrome)) ??
      undefined
    );
  } catch {
    return undefined;
  }
}

async function defaultLaunchChrome(opts: {
  chromeFlags: string[];
  chromePath?: string;
}): Promise<LaunchedRenderChrome> {
  const { launch } = await import("chrome-launcher");
  return await launch(opts);
}

async function defaultConnectCdp(port: number): Promise<RenderCdpClient> {
  const CDP = (await import("chrome-remote-interface")).default;
  const deadline = Date.now() + CDP_CONNECT_TIMEOUT_MS;
  let lastError: unknown;

  for (;;) {
    try {
      // SAFETY: `RenderCdpClient` is the `Runtime.enable`/`Runtime.evaluate`/`close`
      // subset this renderer drives; chrome-remote-interface types domains dynamically.
      return (await CDP({ port })) as unknown as RenderCdpClient;
    } catch (err) {
      lastError = err;
      if (Date.now() + CDP_CONNECT_RETRY_MS >= deadline) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, CDP_CONNECT_RETRY_MS));
    }
  }

  const detail =
    lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(
    `RenderToImage: could not attach to headless Chrome on port ${port} ` +
      `within ${CDP_CONNECT_TIMEOUT_MS}ms: ${detail}`,
    { cause: lastError }
  );
}

let cachedRenderBundlePromise: Promise<string> | null = null;

async function defaultLoadRenderBundle(): Promise<string> {
  if (!cachedRenderBundlePromise) {
    cachedRenderBundlePromise = Promise.resolve()
      .then(() =>
        new TextDecoder().decode(
          loadPackageAssetBytes(
            { pkg: "@nodetool-ai/video-nodes", path: "render3d-page.js" },
            import.meta.url
          )
        )
      )
      .catch((err) => {
        cachedRenderBundlePromise = null;
        throw err;
      });
  }
  return cachedRenderBundlePromise;
}

const defaultWithPage: BrowserWithPageFn = async (opts, fn) => {
  const { withPage } = await import("@nodetool-ai/browser");
  return withPage(opts, fn);
};

interface ResolvedPoolDeps {
  loadRenderBundle: () => Promise<string>;
  launchChrome: (opts: {
    chromeFlags: string[];
    chromePath?: string;
  }) => Promise<LaunchedRenderChrome>;
  connectCdp: (port: number) => Promise<RenderCdpClient>;
  resolveChromePath: () => Promise<string | undefined>;
  idleCloseMs: number;
  renderTimeoutMs: number;
  launchRetryDelayMs: number;
}

class HeadlessModel3DRenderPool {
  private browserPromise: Promise<RenderBrowser> | null = null;
  private activeRenders = 0;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: ResolvedPoolDeps) {}

  private async launchBrowser(
    chromePath: string | undefined
  ): Promise<RenderBrowser> {
    const bundle = await this.deps.loadRenderBundle();
    const chrome = await launchChromeWithRetry(
      () =>
        this.deps.launchChrome({
          chromeFlags: [...RENDER_CHROME_FLAGS],
          chromePath
        }),
      this.deps.launchRetryDelayMs
    ).catch((err: unknown) => {
      if (!chromePath && isChromeNotInstalled(err)) {
        throw missingRuntimePackageError("chrome", "chrome", err);
      }
      throw err;
    });

    const onExit = () => {
      try {
        void chrome.kill();
      } catch {
        // Process may already be gone.
      }
    };
    process.once("exit", onExit);
    try {
      const client = await this.deps.connectCdp(chrome.port);
      await client.Runtime.enable();
      const injected = await client.Runtime.evaluate({ expression: bundle });
      throwOnCdpException(injected, "inject bundle");
      return { chrome, client, chromePath, onExit };
    } catch (err) {
      process.removeListener("exit", onExit);
      onExit();
      throw err;
    }
  }

  private async closeBrowser(browser: RenderBrowser): Promise<void> {
    process.removeListener("exit", browser.onExit);
    try {
      await browser.client.close();
    } catch {
      // Chrome is being killed right after; a failed CDP close is harmless.
    }
    try {
      await browser.chrome.kill();
    } catch {
      // Process may already be gone.
    }
  }

  private discardBrowser(promise: Promise<RenderBrowser>): void {
    if (this.browserPromise !== promise) {
      return;
    }
    this.browserPromise = null;
    void promise.then((browser) => this.closeBrowser(browser), () => undefined);
  }

  async close(): Promise<void> {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const promise = this.browserPromise;
    this.browserPromise = null;
    if (promise) {
      await promise.then(
        (browser) => this.closeBrowser(browser),
        () => undefined
      );
    }
  }

  private async renderInBrowser(
    browser: RenderBrowser,
    params: BrowserRenderModel3DParams
  ): Promise<Uint8Array> {
    const glbBase64 = Buffer.from(
      params.glbBytes.buffer,
      params.glbBytes.byteOffset,
      params.glbBytes.byteLength
    ).toString("base64");

    const lighting = params.lighting ?? "studio";
    const lightIntensity = params.lightIntensity ?? 1;
    const transparent = params.transparent ?? false;
    const backgroundColor = params.backgroundColor ?? "#ffffff";

    const sessionOptions = {
      lighting,
      lightIntensity,
      background: transparent
        ? { transparent: true as const }
        : { transparent: false as const, color: backgroundColor },
      animation: { loop: false, speed: 1 }
    };

    const frame: {
      timeSec: number;
      width: number;
      height: number;
      camera: {
        mode: "orbit";
        azimuthDeg: number;
        elevationDeg: number;
        fovDeg: number;
        zoom: number;
      };
      pass?: typeof params.pass;
    } = {
      timeSec: 0,
      width: params.width ?? 1024,
      height: params.height ?? 1024,
      camera: {
        mode: "orbit" as const,
        azimuthDeg: params.azimuthDeg ?? 45,
        elevationDeg: params.elevationDeg ?? 25,
        fovDeg: params.fovDeg ?? 35,
        zoom: params.zoom ?? 1
      }
    };
    if (params.pass !== undefined) {
      frame.pass = params.pass;
    }

    let call: RenderCdpEvaluateResult;
    try {
      call = await withTimeoutAndAbort(
        browser.client.Runtime.evaluate({
          expression: `globalThis.__nodetoolRenderGlbFrames(${JSON.stringify(
            glbBase64
          )}, ${JSON.stringify(JSON.stringify(sessionOptions))}, ${JSON.stringify(
            JSON.stringify([frame])
          )})`,
          awaitPromise: true,
          returnByValue: true
        }),
        "render",
        this.deps.renderTimeoutMs,
        params.signal
      );
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      throw new RenderBrowserError(
        err instanceof Error ? err.message : String(err),
        { cause: err }
      );
    }

    throwOnCdpException(call, "render");

    const pngsBase64 = call.result?.value;
    if (!Array.isArray(pngsBase64) || pngsBase64.length !== 1) {
      throw new Error(
        `RenderToImage: headless render returned ${
          Array.isArray(pngsBase64) ? pngsBase64.length : "no"
        } images for 1 frames`
      );
    }
    const pngBase64: unknown = pngsBase64[0];
    if (!isNonEmptyString(pngBase64)) {
      throw new Error("RenderToImage: headless render returned no image data");
    }
    return toPlainUint8Array(Buffer.from(pngBase64, "base64"));
  }

  async render(params: BrowserRenderModel3DParams): Promise<Uint8Array> {
    params.signal?.throwIfAborted();
    const chromePath = await this.deps.resolveChromePath();
    params.signal?.throwIfAborted();

    clearTimeout(this.idleTimer);
    this.activeRenders += 1;
    try {
      for (let attempt = 0; ; attempt += 1) {
        let promise = this.browserPromise;
        if (
          promise &&
          (await promise.catch(() => null))?.chromePath !== chromePath
        ) {
          this.discardBrowser(promise);
          promise = null;
        }
        const launched = !promise;
        if (!promise) {
          promise = this.launchBrowser(chromePath);
          this.browserPromise = promise;
        }
        let browser: RenderBrowser;
        try {
          browser = await raceAbort(promise, params.signal);
        } catch (err) {
          if (!params.signal?.aborted) {
            this.discardBrowser(promise);
          }
          throw err;
        }
        holdEventLoop(browser, true);
        try {
          return await this.renderInBrowser(browser, params);
        } catch (err) {
          if (!(err instanceof RenderBrowserError)) {
            throw err;
          }
          this.discardBrowser(promise);
          if (launched || attempt > 0) {
            throw new Error(err.message, { cause: err.cause });
          }
          log.warn("Headless 3D render browser failed while warm; retrying", {
            error: err.message
          });
        }
      }
    } finally {
      this.activeRenders -= 1;
      if (this.activeRenders === 0 && this.browserPromise) {
        void this.browserPromise.then(
          (browser) => {
            if (this.activeRenders === 0) {
              holdEventLoop(browser, false);
            }
          },
          () => undefined
        );
        this.idleTimer = setTimeout(() => {
          void this.close();
        }, this.deps.idleCloseMs);
        this.idleTimer.unref?.();
      }
    }
  }
}

const sharedRenderPool = new HeadlessModel3DRenderPool({
  loadRenderBundle: defaultLoadRenderBundle,
  launchChrome: defaultLaunchChrome,
  connectCdp: defaultConnectCdp,
  resolveChromePath: defaultResolveChromePath,
  idleCloseMs: IDLE_CLOSE_MS,
  renderTimeoutMs: RENDER_TIMEOUT_MS,
  launchRetryDelayMs: LAUNCH_RETRY_DELAY_MS
});

/** Close the shared headless 3D render browser immediately. */
export async function closeBrowserProviderRenderer(): Promise<void> {
  await sharedRenderPool.close();
}

function hasCustomRenderDeps(options: BrowserProviderOptions): boolean {
  return Boolean(
    options.loadRenderBundle ||
      options.launchChrome ||
      options.connectCdp ||
      options.resolveChromePath ||
      options.idleCloseMs !== undefined ||
      options.renderTimeoutMs !== undefined ||
      options.launchRetryDelayMs !== undefined
  );
}

export class BrowserProvider extends BaseProvider {
  private readonly withPageFn: BrowserWithPageFn;
  private readonly renderPool: HeadlessModel3DRenderPool;

  static override requiredSecrets(): string[] {
    return [];
  }

  constructor(
    _kwargs: Record<string, unknown> = {},
    options: BrowserProviderOptions = {}
  ) {
    super(BROWSER_PROVIDER_ID);
    this.withPageFn = options.withPage ?? defaultWithPage;
    this.renderPool = hasCustomRenderDeps(options)
      ? new HeadlessModel3DRenderPool({
          loadRenderBundle: options.loadRenderBundle ?? defaultLoadRenderBundle,
          launchChrome: options.launchChrome ?? defaultLaunchChrome,
          connectCdp: options.connectCdp ?? defaultConnectCdp,
          resolveChromePath:
            options.resolveChromePath ?? defaultResolveChromePath,
          idleCloseMs: options.idleCloseMs ?? IDLE_CLOSE_MS,
          renderTimeoutMs: options.renderTimeoutMs ?? RENDER_TIMEOUT_MS,
          launchRetryDelayMs:
            options.launchRetryDelayMs ?? LAUNCH_RETRY_DELAY_MS
        })
      : sharedRenderPool;
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("browser provider does not support chat generation");
  }

  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    yield* [];
    throw new Error("browser provider does not support chat generation");
  }

  override async close(): Promise<void> {
    await this.renderPool.close();
  }

  async screenshot(params: BrowserScreenshotParams): Promise<Uint8Array> {
    if (!params.url || !params.url.trim()) {
      throw new Error("URL is required");
    }
    if (params.format !== undefined && params.format !== "png") {
      throw new Error(
        `Unsupported screenshot format "${String(params.format)}"; only "png" is supported`
      );
    }
    if (
      params.viewport !== undefined &&
      (!Number.isFinite(params.viewport.width) ||
        !Number.isFinite(params.viewport.height) ||
        params.viewport.width <= 0 ||
        params.viewport.height <= 0)
    ) {
      throw new Error("Viewport width and height must be positive numbers");
    }

    const timeout = params.timeout ?? DEFAULT_SCREENSHOT_TIMEOUT_MS;
    const waitUntil: BrowserWaitUntil = params.waitUntil ?? "domcontentloaded";
    const fullPage = params.fullPage ?? false;
    const selector = params.selector?.trim() || undefined;
    const launchOpts: BrowserWithPageOptions = params.viewport
      ? { viewport: params.viewport }
      : {};

    params.signal?.throwIfAborted();

    const raw = await raceAbort(
      this.withPageFn(launchOpts, async (page) => {
        params.signal?.throwIfAborted();
        await page.goto(params.url, { waitUntil, timeout });
        params.signal?.throwIfAborted();
        if (selector) {
          await page.waitForSelector(selector, { timeout });
          params.signal?.throwIfAborted();
          return await page.screenshotOfElement(selector);
        }
        return await page.screenshot({ fullPage });
      }),
      params.signal
    );

    return toPlainUint8Array(raw);
  }

  async renderModel3D(params: BrowserRenderModel3DParams): Promise<Uint8Array> {
    if (
      !(params.glbBytes instanceof Uint8Array) ||
      params.glbBytes.byteLength === 0
    ) {
      throw new Error(
        "RenderToImage: model input is empty — connect a 3D model (GLB)"
      );
    }
    return await this.renderPool.render(params);
  }
}
