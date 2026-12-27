import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LaunchedChrome } from "chrome-launcher";
import { CdpPage, launchBrowser } from "../src/cdp-page.js";

const mockLaunch = vi.fn<() => Promise<LaunchedChrome>>();
const mockCdp = vi.fn();

vi.mock("chrome-launcher", () => ({
  launch: (...args: unknown[]) => mockLaunch(...(args as []))
}));

vi.mock("chrome-remote-interface", () => ({
  default: (...args: unknown[]) => mockCdp(...args)
}));

interface ListenerTracker {
  active: Map<string, number>;
  client: Record<string, unknown>;
}

function createFakeClient(overrides?: {
  navigate?: (params: { url: string }) => Promise<unknown>;
  reload?: () => Promise<unknown>;
}): ListenerTracker {
  const active = new Map<string, number>();
  const subscribe = (name: string) => () => {
    active.set(name, (active.get(name) ?? 0) + 1);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      active.set(name, (active.get(name) ?? 1) - 1);
    };
  };

  const client = {
    Page: {
      enable: vi.fn(async () => undefined),
      navigate: overrides?.navigate ?? vi.fn(async () => ({ frameId: "f1" })),
      reload: overrides?.reload ?? vi.fn(async () => ({})),
      loadEventFired: subscribe("Page.loadEventFired"),
      domContentEventFired: subscribe("Page.domContentEventFired")
    },
    Runtime: {
      enable: vi.fn(async () => undefined),
      consoleAPICalled: subscribe("Runtime.consoleAPICalled")
    },
    Network: {
      enable: vi.fn(async () => undefined),
      responseReceived: subscribe("Network.responseReceived"),
      requestWillBeSent: subscribe("Network.requestWillBeSent"),
      loadingFinished: subscribe("Network.loadingFinished"),
      loadingFailed: subscribe("Network.loadingFailed")
    },
    DOM: { enable: vi.fn(async () => undefined) },
    Console: { enable: vi.fn(async () => undefined) }
  };

  return { active, client };
}

describe("CdpPage navigation lifecycle", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.off("unhandledRejection", onUnhandled);
    mockLaunch.mockReset();
    mockCdp.mockReset();
  });

  it("throws on Page.navigate errorText and cleans up listeners and timers without unhandled rejection", async () => {
    const { active, client } = createFakeClient({
      navigate: async () => ({
        frameId: "f1",
        errorText: "net::ERR_NAME_NOT_RESOLVED"
      })
    });
    const page = new CdpPage(client, { width: 1280, height: 900 });

    await expect(
      page.goto("https://nonexistent.invalid/", { timeout: 5_000 })
    ).rejects.toThrow("net::ERR_NAME_NOT_RESOLVED");

    expect(page.url()).toBe("about:blank");
    expect(active.get("Page.loadEventFired")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(unhandled).toEqual([]);
  });

  it("cancels load waiter timers and listeners when Page.navigate rejects", async () => {
    const { active, client } = createFakeClient({
      navigate: async () => {
        throw new Error("CDP target crashed");
      }
    });
    const page = new CdpPage(client, { width: 1280, height: 900 });

    await expect(
      page.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 5_000 })
    ).rejects.toThrow("CDP target crashed");

    expect(active.get("Page.domContentEventFired")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(unhandled).toEqual([]);
  });

  it("cancels all networkidle listeners and timers when Page.navigate fails with errorText", async () => {
    const { active, client } = createFakeClient({
      navigate: async () => ({
        frameId: "f1",
        errorText: "net::ERR_CONNECTION_REFUSED"
      })
    });
    const page = new CdpPage(client, { width: 1280, height: 900 });

    await expect(
      page.goto("https://example.com/", { waitUntil: "networkidle", timeout: 5_000 })
    ).rejects.toThrow("net::ERR_CONNECTION_REFUSED");

    expect(active.get("Page.loadEventFired")).toBe(0);
    expect(active.get("Network.requestWillBeSent")).toBe(0);
    expect(active.get("Network.loadingFinished")).toBe(0);
    expect(active.get("Network.loadingFailed")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(unhandled).toEqual([]);
  });

  it("cancels load waiter timers and listeners when Page.reload rejects", async () => {
    const { active, client } = createFakeClient({
      reload: async () => {
        throw new Error("reload failed");
      }
    });
    const page = new CdpPage(client, { width: 1280, height: 900 });

    await expect(
      page.reload({ waitUntil: "networkidle", timeout: 5_000 })
    ).rejects.toThrow("reload failed");

    expect(active.get("Page.loadEventFired")).toBe(0);
    expect(active.get("Network.requestWillBeSent")).toBe(0);
    expect(active.get("Network.loadingFinished")).toBe(0);
    expect(active.get("Network.loadingFailed")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(unhandled).toEqual([]);
  });

  it("does not emit unhandledRejection when load timeout expires before Page.navigate settles", async () => {
    let resolveNav!: () => void;
    const { active, client } = createFakeClient({
      navigate: () =>
        new Promise((resolve) => {
          resolveNav = () => resolve({ frameId: "f1" });
        })
    });
    const page = new CdpPage(client, { width: 1280, height: 900 });

    const gotoPromise = page.goto("https://slow.example.test/", { timeout: 50 });
    await vi.advanceTimersByTimeAsync(100);
    resolveNav();

    await expect(gotoPromise).rejects.toThrow(/Timed out after 50ms/);
    expect(active.get("Page.loadEventFired")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(unhandled).toEqual([]);
  });
});

describe("launchBrowser init failure cleanup", () => {
  afterEach(() => {
    mockLaunch.mockReset();
    mockCdp.mockReset();
  });

  it("kills launched Chrome when CDP connection fails", async () => {
    const kill = vi.fn(async () => undefined);
    mockLaunch.mockResolvedValue({
      port: 9222,
      pid: 1234,
      kill
    } as unknown as LaunchedChrome);
    mockCdp.mockRejectedValue(new Error("CDP connect refused"));

    await expect(launchBrowser()).rejects.toThrow("CDP connect refused");
    expect(kill).toHaveBeenCalledOnce();
  });

  it("closes CDP client and kills launched Chrome when setDeviceMetricsOverride fails", async () => {
    const kill = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);
    mockLaunch.mockResolvedValue({
      port: 9222,
      pid: 1234,
      kill
    } as unknown as LaunchedChrome);
    mockCdp.mockResolvedValue({
      Emulation: {
        setDeviceMetricsOverride: vi.fn(async () => {
          throw new Error("emulation unsupported");
        })
      },
      close
    });

    await expect(launchBrowser()).rejects.toThrow("emulation unsupported");
    expect(close).toHaveBeenCalledOnce();
    expect(kill).toHaveBeenCalledOnce();
  });
});
