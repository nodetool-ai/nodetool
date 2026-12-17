import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { ScreenshotLibNode } from "../src/nodes/lib-browser.js";

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 10, 20, 30, 40]);

describe("lib.browser.Screenshot", () => {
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
