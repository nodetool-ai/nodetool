import { IS_NODE, importHidden, isAuthEnforced } from "@nodetool-ai/config";
import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import { bytesToBase64, tagAsServer } from "@nodetool-ai/nodes-utils";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { isSafePublicHttpsUrl } from "@nodetool-ai/runtime/safe-url";

/** The single `output` slot `lib.browser.Screenshot` declares: a PNG image ref. */
type ScreenshotLibNodeOutputs = {
  output: {
    type: "image";
    /** Raw base64 PNG bytes — never a `data:` URI. */
    data: string;
    mime_type: string;
  };
};

interface BrowserScreenshotProvider {
  screenshot?: (params: {
    url: string;
    selector?: string;
    timeout?: number;
    waitUntil?: "load" | "domcontentloaded" | "networkidle";
    signal?: AbortSignal;
  }) => Promise<Uint8Array>;
}

interface BrowserFallbackPage {
  goto(
    url: string,
    opts?: { waitUntil?: "load" | "domcontentloaded" | "networkidle"; timeout?: number }
  ): Promise<void>;
  waitForSelector(
    selector: string,
    opts?: { timeout?: number }
  ): Promise<void>;
  screenshot(opts?: { fullPage?: boolean }): Promise<Uint8Array>;
  screenshotOfElement(selector: string): Promise<Uint8Array>;
}

interface BrowserFallbackModule {
  withPage: <T>(
    opts: { signal?: AbortSignal; timeout?: number },
    fn: (page: BrowserFallbackPage) => Promise<T>
  ) => Promise<T>;
}

export class ScreenshotLibNode extends BaseNode {
  static readonly nodeType = "lib.browser.Screenshot";
  static readonly title = "Screenshot";
  static readonly description =
    "Takes a screenshot of a web page or specific element.\n    browser, screenshot, capture, image\n\n    Use cases:\n    - Capture visual representation of web pages\n    - Document specific UI elements\n    - Create visual records of web content";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields = ["url", "selector"];
  static readonly inputFields = [];

  @prop({
    type: "str",
    default: "",
    title: "Url",
    description: "URL to navigate to before taking screenshot"
  })
  declare url: string;

  @prop({
    type: "str",
    default: "",
    title: "Selector",
    description: "Optional CSS selector for capturing a specific element"
  })
  declare selector: string;

  @prop({
    type: "int",
    default: 30000,
    title: "Timeout",
    description: "Timeout in milliseconds for page navigation"
  })
  declare timeout: number;

  async process(context?: ProcessingContext): Promise<ScreenshotLibNodeOutputs> {
    const { url, selector, timeout } = this;
    if (!url) {
      throw new Error("URL is required");
    }
    context?.signal?.throwIfAborted();

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error(`Invalid URL: ${url}`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`Only http and https URLs are allowed: ${url}`);
    }
    if (isAuthEnforced()) {
      if (!isSafePublicHttpsUrl(url)) {
        throw new Error(
          `Refusing to screenshot an unsafe URL (must be https to a public host): ${url}`
        );
      }
      if (parsedUrl.username || parsedUrl.password) {
        throw new Error("Browser URL must not contain credentials");
      }
    }

    let browserProvider: BrowserScreenshotProvider | null = null;
    let providerError: Error | null = null;
    if (context?.getProvider) {
      try {
        // SAFETY: `context.getProvider("browser")` returns the registered browser provider shape.
        const candidate = (await context.getProvider("browser")) as
          | BrowserScreenshotProvider
          | null
          | undefined;
        if (candidate?.screenshot) {
          browserProvider = candidate;
        }
      } catch (error) {
        if (context.signal?.aborted) {
          throw error;
        }
        providerError = error instanceof Error ? error : new Error(String(error));
      }
    }

    let bytes: Uint8Array;
    if (browserProvider?.screenshot) {
      bytes = await browserProvider.screenshot({
        url,
        selector: selector || undefined,
        timeout,
        waitUntil: "domcontentloaded",
        signal: context?.signal
      });
    } else if (IS_NODE) {
      const browserMod = await importHidden<BrowserFallbackModule>(
        "@nodetool-ai/browser"
      );
      if (!browserMod) {
        if (providerError instanceof Error) {
          throw providerError;
        }
        throw new Error(
          "lib.browser.Screenshot requires a browser provider or @nodetool-ai/browser"
        );
      }
      bytes = await browserMod.withPage({}, async (page) => {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout });
        if (selector) {
          await page.waitForSelector(selector, { timeout });
          return await page.screenshotOfElement(selector);
        }
        return await page.screenshot();
      });
    } else {
      if (providerError instanceof Error) {
        throw providerError;
      }
      throw new Error("lib.browser.Screenshot requires a browser provider");
    }

    return {
      output: {
        type: "image",
        data: bytesToBase64(bytes),
        mime_type: "image/png"
      }
    };
  }
}

export const LIB_BROWSER_NODES = tagAsServer([ScreenshotLibNode]);
