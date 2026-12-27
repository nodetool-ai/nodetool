import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LaunchedChrome } from "chrome-launcher";
import {
  browserCaptureMedia,
  browserClick,
  browserConsoleExec,
  browserConsoleView,
  browserInput,
  browserMoveMouse,
  browserNavigate,
  browserPressKey,
  browserRestart,
  browserSelectOption,
  browserUploadAsset,
  closeBrowserSession
} from "../src/actions.js";
import { BrowserCaptureMediaInput } from "../src/schemas.js";

const mockLaunch = vi.fn<() => Promise<LaunchedChrome>>();
const mockCdp = vi.fn();

vi.mock("chrome-launcher", () => ({
  launch: (...args: unknown[]) => mockLaunch(...(args as []))
}));

vi.mock("chrome-remote-interface", () => ({
  default: (...args: unknown[]) => mockCdp(...args)
}));

function makeFakeCdpClient(overrides?: {
  pageEnable?: () => Promise<void>;
  close?: () => Promise<void>;
}) {
  return {
    Page: {
      enable: overrides?.pageEnable ?? vi.fn(async () => undefined),
      navigate: vi.fn(async () => ({ frameId: "main" })),
      loadEventFired: vi.fn(() => () => undefined),
      domContentEventFired: vi.fn(() => () => undefined)
    },
    Runtime: {
      enable: vi.fn(async () => undefined),
      consoleAPICalled: vi.fn(() => () => undefined),
      evaluate: vi.fn(async () => ({ result: { value: "Title" } }))
    },
    Network: {
      enable: vi.fn(async () => undefined),
      responseReceived: vi.fn(() => () => undefined),
      loadingFinished: vi.fn(() => () => undefined),
      getResponseBody: vi.fn(async () => ({ body: "", base64Encoded: false }))
    },
    DOM: { enable: vi.fn(async () => undefined) },
    Console: { enable: vi.fn(async () => undefined) },
    Emulation: {
      setDeviceMetricsOverride: vi.fn(async () => undefined)
    },
    close: overrides?.close ?? vi.fn(async () => undefined)
  };
}

let savedTransport: string | undefined;

beforeEach(() => {
  savedTransport = process.env.NODETOOL_BROWSER_TRANSPORT;
  delete process.env.NODETOOL_BROWSER_TRANSPORT;
  mockLaunch.mockReset();
  mockCdp.mockReset();
});

afterEach(async () => {
  await closeBrowserSession();
  if (savedTransport === undefined) {
    delete process.env.NODETOOL_BROWSER_TRANSPORT;
  } else {
    process.env.NODETOOL_BROWSER_TRANSPORT = savedTransport;
  }
});

describe("browser action runtime Zod validation and URL scheme filtering", () => {
  it.each([
    "file:///etc/passwd",
    "FILE:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "chrome://settings",
    "not-a-url",
    ""
  ])("rejects unsafe or invalid navigation URL %j before launching Chrome", async (url) => {
    await expect(browserNavigate({ url })).rejects.toThrow();
    await expect(browserRestart({ url })).rejects.toThrow();
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("rejects invalid element references and parameter types before launching Chrome", async () => {
    await expect(browserClick({})).rejects.toThrow();
    await expect(browserClick({ index: -1 })).rejects.toThrow();
    await expect(
      browserClick({ index: '0"]' as unknown as number })
    ).rejects.toThrow();
    await expect(browserInput({ text: "hello" })).rejects.toThrow();
    await expect(
      browserMoveMouse({
        coordinate_x: "bad" as unknown as number,
        coordinate_y: 10
      })
    ).rejects.toThrow();
    await expect(browserPressKey({ key: "" })).rejects.toThrow();
    await expect(
      browserSelectOption({ index: -2, option: "a" })
    ).rejects.toThrow();
    await expect(browserConsoleExec({ javascript: "" })).rejects.toThrow();
    await expect(browserConsoleView({ max_lines: 0 })).rejects.toThrow();
    await expect(
      browserRestart({ transport: "invalid" as unknown as "local" })
    ).rejects.toThrow();
    await expect(
      browserCaptureMedia({ url: "file:///etc/passwd" })
    ).rejects.toThrow();
    await expect(
      browserCaptureMedia({ resource_url: "javascript:alert(1)" })
    ).rejects.toThrow();
    await expect(
      browserUploadAsset({
        index: 0,
        file_b64: "YQ==",
        file_name: "../secret.txt",
        mime_type: "text/plain"
      })
    ).rejects.toThrow();

    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it("allows http, https, blob, and data URLs in BrowserCaptureMediaInput", () => {
    expect(() =>
      BrowserCaptureMediaInput.parse({ url: "https://example.com/img.png" })
    ).not.toThrow();
    expect(() =>
      BrowserCaptureMediaInput.parse({ url: "http://127.0.0.1:8080/a.png" })
    ).not.toThrow();
    expect(() =>
      BrowserCaptureMediaInput.parse({ url: "blob:https://example.com/abc" })
    ).not.toThrow();
    expect(() =>
      BrowserCaptureMediaInput.parse({ url: "data:image/png;base64,AAAA" })
    ).not.toThrow();
  });
});

describe("ensureState concurrency and failure cleanup", () => {
  it("coalesces concurrent initial ensureState calls into a single Chrome launch", async () => {
    let releaseLaunch!: () => void;
    const kill = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);

    mockLaunch.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseLaunch = () =>
            resolve({ port: 9222, pid: 1, kill } as unknown as LaunchedChrome);
        })
    );
    mockCdp.mockResolvedValue(makeFakeCdpClient({ close }));

    const first = browserConsoleView({});
    const second = browserConsoleView({});
    await vi.waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));

    releaseLaunch();
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual({ messages: [] });
    expect(r2).toEqual({ messages: [] });
    expect(mockLaunch).toHaveBeenCalledTimes(1);
    expect(mockCdp).toHaveBeenCalledTimes(1);

    await closeBrowserSession();
    expect(close).toHaveBeenCalledOnce();
    expect(kill).toHaveBeenCalledOnce();
  });

  it("closes CDP client and kills Chrome when CdpPage.create fails", async () => {
    const kill = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);
    mockLaunch.mockResolvedValue({
      port: 9222,
      pid: 2,
      kill
    } as unknown as LaunchedChrome);
    mockCdp.mockResolvedValue(
      makeFakeCdpClient({
        pageEnable: async () => {
          throw new Error("Page.enable failed");
        },
        close
      })
    );

    await expect(browserConsoleView({})).rejects.toThrow("Page.enable failed");
    expect(close).toHaveBeenCalledOnce();
    expect(kill).toHaveBeenCalledOnce();
  });

  it("closes an in-flight session if closeBrowserSession runs during initialization", async () => {
    let releaseLaunch!: () => void;
    const kill = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);

    mockLaunch.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseLaunch = () =>
            resolve({ port: 9222, pid: 3, kill } as unknown as LaunchedChrome);
        })
    );
    mockCdp.mockResolvedValue(makeFakeCdpClient({ close }));

    const pending = browserConsoleView({});
    await vi.waitFor(() => expect(mockLaunch).toHaveBeenCalledTimes(1));

    const closing = closeBrowserSession();
    releaseLaunch();

    await expect(pending).rejects.toThrow(/closed during initialization/);
    await closing;
    expect(close).toHaveBeenCalledOnce();
    expect(kill).toHaveBeenCalledOnce();
  });
});
