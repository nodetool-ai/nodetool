import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { ScreenshotLibNode } from "../src/nodes/lib-browser.js";

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 10, 20, 30, 40]);

const AUTH_ENV_KEYS = [
  "SUPABASE_URL",
  "SUPABASE_KEY",
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID"
] as const;

describe("lib.browser.Screenshot", () => {
  const savedEnv = new Map<string, string | undefined>();
  for (const key of AUTH_ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
  }

  afterEach(() => {
    for (const key of AUTH_ENV_KEYS) {
      const prev = savedEnv.get(key);
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  });

  it("has zero static imports of @nodetool-ai/browser or Node browser/process builtins", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../src/nodes/lib-browser.ts", import.meta.url)),
      "utf8"
    );
    expect(source).not.toMatch(/^\s*import\b.*["']@nodetool-ai\/browser["']/m);
    expect(source).not.toMatch(/node:(child_process|http|net|os)/);
  });

  it("rejects when url is empty", async () => {
    const node = new ScreenshotLibNode();
    node.url = "";
    await expect(node.process()).rejects.toThrow("URL is required");
  });

  it("rejects non-http(s) and malformed URLs before calling the browser provider", async () => {
    const screenshot = vi.fn(async () => FAKE_PNG);
    const context = {
      getProvider: vi.fn(async () => ({ screenshot }))
    } as unknown as ProcessingContext;

    for (const badUrl of [
      "file:///etc/passwd",
      "chrome://settings",
      "javascript:alert(1)",
      "data:text/html,<h1>hi</h1>",
      "ftp://example.com/file"
    ]) {
      const node = new ScreenshotLibNode();
      node.url = badUrl;
      await expect(node.process(context)).rejects.toThrow(
        /Only http and https URLs are allowed/
      );
    }

    const malformed = new ScreenshotLibNode();
    malformed.url = "not a valid url";
    await expect(malformed.process(context)).rejects.toThrow(/Invalid URL/);
    expect(screenshot).not.toHaveBeenCalled();
  });

  it("allows loopback http URLs when auth is not enforced", async () => {
    for (const key of AUTH_ENV_KEYS) {
      delete process.env[key];
    }
    const screenshot = vi.fn(async () => FAKE_PNG);
    const context = {
      getProvider: vi.fn(async () => ({ screenshot }))
    } as unknown as ProcessingContext;

    const node = new ScreenshotLibNode();
    node.url = "http://localhost:3000/preview";
    await node.process(context);

    expect(screenshot).toHaveBeenCalledWith(
      expect.objectContaining({ url: "http://localhost:3000/preview" })
    );
  });

  it("enforces public HTTPS and rejects credentials when auth is enforced", async () => {
    process.env.SUPABASE_URL = "https://auth.example.com";
    process.env.SUPABASE_KEY = "test-anon-key";

    const screenshot = vi.fn(async () => FAKE_PNG);
    const context = {
      getProvider: vi.fn(async () => ({ screenshot }))
    } as unknown as ProcessingContext;

    for (const unsafeUrl of [
      "http://example.com",
      "https://localhost/admin",
      "https://127.0.0.1/status",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/internal"
    ]) {
      const node = new ScreenshotLibNode();
      node.url = unsafeUrl;
      await expect(node.process(context)).rejects.toThrow(
        /Refusing to screenshot an unsafe URL/
      );
    }

    for (const credUrl of [
      "https://user:pass@example.com/",
      "https://user@example.com/"
    ]) {
      const node = new ScreenshotLibNode();
      node.url = credUrl;
      await expect(node.process(context)).rejects.toThrow(
        /must not contain credentials/
      );
    }

    expect(screenshot).not.toHaveBeenCalled();

    const okNode = new ScreenshotLibNode();
    okNode.url = "https://example.com/page";
    await okNode.process(context);
    expect(screenshot).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://example.com/page" })
    );
  });

  it("delegates to context.getProvider('browser').screenshot when available", async () => {
    const screenshot = vi.fn(async () => FAKE_PNG);
    const getProvider = vi.fn(async (id: string) => {
      expect(id).toBe("browser");
      return { screenshot };
    });
    const controller = new AbortController();
    const context = {
      getProvider,
      signal: controller.signal
    } as unknown as ProcessingContext;

    const node = new ScreenshotLibNode();
    node.url = "https://example.com";
    node.selector = "#main";
    node.timeout = 12_000;

    const result = await node.process(context);

    expect(getProvider).toHaveBeenCalledWith("browser");
    expect(screenshot).toHaveBeenCalledWith({
      url: "https://example.com",
      selector: "#main",
      timeout: 12_000,
      waitUntil: "domcontentloaded",
      signal: controller.signal
    });
    expect(result).toEqual({
      output: {
        type: "image",
        data: Buffer.from(FAKE_PNG).toString("base64"),
        mime_type: "image/png"
      }
    });
  });

  it("omits selector when empty string and propagates screenshot errors directly", async () => {
    const screenshot = vi.fn(async () => {
      throw new Error("Navigation timed out");
    });
    const context = {
      getProvider: vi.fn(async () => ({ screenshot }))
    } as unknown as ProcessingContext;

    const node = new ScreenshotLibNode();
    node.url = "https://example.com";
    node.selector = "";
    node.timeout = 5_000;

    await expect(node.process(context)).rejects.toThrow("Navigation timed out");
    expect(screenshot).toHaveBeenCalledWith({
      url: "https://example.com",
      selector: undefined,
      timeout: 5_000,
      waitUntil: "domcontentloaded",
      signal: undefined
    });
  });
});
