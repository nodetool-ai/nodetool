import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createExtensionTab,
  createExtensionTabPool,
  createKeyedLock,
  type ExtensionTab
} from "../../src/providers/extension-tab.js";
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@nodetool-ai/browser", () => ({ createExtensionPage: mocks.open }));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
describe("extension tab opening", () => {
  it("does not run abandoned navigation when a timed-out open resolves", async () => {
    vi.useFakeTimers();
    let resolve!: (handle: unknown) => void;
    const close = vi.fn().mockResolvedValue(undefined);
    const goto = vi.fn();
    mocks.open.mockReturnValue(new Promise((done) => { resolve = done; }));
    const tab = createExtensionTab("chatgpt.com");
    const pending = tab.navigate("https://chatgpt.com/");
    const rejected = expect(pending).rejects.toThrow("did not answer");
    await vi.advanceTimersByTimeAsync(45_000);
    await rejected;
    resolve({ page: { evaluate: vi.fn().mockResolvedValue("chatgpt.com"), goto }, close });
    await vi.advanceTimersByTimeAsync(1);
    expect(goto).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("dispatches trusted CDP mouse events via clickAt", async () => {
    const dispatchMouseEvent = vi.fn().mockResolvedValue(undefined);
    const setWebLifecycleState = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({
      page: { evaluate: vi.fn().mockResolvedValue("flow.google.com"), goto: vi.fn() },
      client: {
        Page: { setWebLifecycleState },
        Input: { dispatchMouseEvent }
      },
      close
    });
    const tab = createExtensionTab("flow.google.com");
    await tab.clickAt?.(420, 680);
    expect(setWebLifecycleState).toHaveBeenCalledWith({ state: "active" });
    expect(dispatchMouseEvent).toHaveBeenNthCalledWith(1, { type: "mouseMoved", x: 420, y: 680 });
    expect(dispatchMouseEvent).toHaveBeenNthCalledWith(2, {
      type: "mousePressed",
      x: 420,
      y: 680,
      button: "left",
      clickCount: 1
    });
    expect(dispatchMouseEvent).toHaveBeenNthCalledWith(3, {
      type: "mouseReleased",
      x: 420,
      y: 680,
      button: "left",
      clickCount: 1
    });
    await tab.release?.();
  });

  it("enables CDP focus emulation before dispatching clickAt mouse events and tolerates Emulation failures (L5)", async () => {
    const order: string[] = [];
    const setWebLifecycleState = vi.fn(async () => {
      order.push("lifecycle");
    });
    const setFocusEmulationEnabled = vi.fn(async (params: { enabled: boolean }) => {
      order.push(`focus:${params.enabled}`);
    });
    const dispatchMouseEvent = vi.fn(async (params: { type: string }) => {
      order.push(`mouse:${params.type}`);
    });
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({
      page: { evaluate: vi.fn().mockResolvedValue("flow.google.com"), goto: vi.fn() },
      client: {
        Page: { setWebLifecycleState },
        Emulation: { setFocusEmulationEnabled },
        Input: { dispatchMouseEvent }
      },
      close
    });

    const tab = createExtensionTab("flow.google.com");
    await tab.clickAt?.(420, 680);
    expect(setFocusEmulationEnabled).toHaveBeenCalledWith({ enabled: true });
    expect(order).toEqual([
      "lifecycle",
      "focus:true",
      "mouse:mouseMoved",
      "mouse:mousePressed",
      "mouse:mouseReleased"
    ]);
    await tab.release?.();

    // If Emulation.setFocusEmulationEnabled rejects on an older browser/mock, clickAt still dispatches mouse events.
    const failingFocus = vi.fn().mockRejectedValue(new Error("Method not found"));
    const fallbackMouse = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({
      page: { evaluate: vi.fn().mockResolvedValue("flow.google.com"), goto: vi.fn() },
      client: {
        Page: { setWebLifecycleState: vi.fn().mockResolvedValue(undefined) },
        Emulation: { setFocusEmulationEnabled: failingFocus },
        Input: { dispatchMouseEvent: fallbackMouse }
      },
      close: vi.fn().mockResolvedValue(undefined)
    });
    const tab2 = createExtensionTab("flow.google.com");
    await tab2.clickAt?.(100, 200);
    expect(failingFocus).toHaveBeenCalledWith({ enabled: true });
    expect(fallbackMouse).toHaveBeenCalledTimes(3);
    await tab2.release?.();
  });

  it("focuses the tab via Page.bringToFront after activating web lifecycle state", async () => {
    const setWebLifecycleState = vi.fn().mockResolvedValue(undefined);
    const bringToFront = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({
      page: { evaluate: vi.fn().mockResolvedValue("flow.google.com"), goto: vi.fn() },
      client: {
        Page: { setWebLifecycleState, bringToFront }
      },
      close
    });
    const tab = createExtensionTab("flow.google.com");
    await tab.bringToFront?.();
    expect(setWebLifecycleState).toHaveBeenCalledWith({ state: "active" });
    expect(bringToFront).toHaveBeenCalledOnce();
    await tab.release?.();
  });

  it("keeps a shared tab handle alive when one concurrent caller fails with a non-fatal script error", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    let resolveSlow!: (value: unknown) => void;
    const evaluate = vi.fn(async (expr: string) => {
      if (expr === "location.hostname") return "dreamina.capcut.com";
      if (expr === "slow") return new Promise((resolve) => { resolveSlow = resolve; });
      throw new Error("HTTP 500");
    });
    mocks.open.mockResolvedValue({
      page: { evaluate, goto: vi.fn() },
      client: { Page: { setWebLifecycleState: vi.fn().mockResolvedValue(undefined) } },
      tabId: 12,
      multiSessionSupported: true,
      close
    });

    const tab = createExtensionTab("dreamina.capcut.com", { multiSession: true });
    const slow = tab.evaluate("slow");
    await vi.waitFor(() => expect(resolveSlow).toBeDefined());
    await expect(tab.evaluate("fail")).rejects.toThrow("HTTP 500");
    expect(close).not.toHaveBeenCalled();

    resolveSlow("ok");
    expect(await slow).toBe("ok");
    await tab.release?.();
    expect(close).toHaveBeenCalledOnce();
  });

  it("closes an established tab with closeTab=true without prematurely aborting the opening signal", async () => {
    let signalAbortedBeforeClose = false;
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockImplementation(async (_transport: unknown, opts: { signal?: AbortSignal }) => {
      opts.signal?.addEventListener("abort", () => {
        signalAbortedBeforeClose = true;
      });
      return {
        page: { evaluate: vi.fn().mockResolvedValue("flow.google.com"), goto: vi.fn() },
        client: { Page: { setWebLifecycleState: vi.fn().mockResolvedValue(undefined) } },
        tabId: 99,
        multiSessionSupported: true,
        close
      };
    });

    const tab = createExtensionTab("flow.google.com", { multiSession: true });
    await tab.evaluate("1");
    await tab.close?.({ closeTab: true });

    expect(signalAbortedBeforeClose).toBe(false);
    expect(close).toHaveBeenCalledWith({ closeTab: true });
  });
});

describe("createExtensionTabPool", () => {
  it("expands to multi-tab concurrency when real browser confirms multiSessionSupported, and degrades to 1 on legacy extensions", async () => {
    const makeFakeHandle = (tabId: number, multiSessionSupported: boolean) => ({
      page: {
        evaluate: vi.fn(async (expr: string) => (expr === "location.hostname" ? "flow.google.com" : tabId)),
        goto: vi.fn()
      },
      client: { Page: { setWebLifecycleState: vi.fn().mockResolvedValue(undefined) } },
      tabId,
      multiSessionSupported,
      close: vi.fn().mockResolvedValue(undefined)
    });

    // Legacy extension: multiSessionSupported = false -> degrades to sequential (concurrency 1).
    let nextTab = 10;
    mocks.open.mockImplementation(async () => makeFakeHandle(nextTab++, false));
    const legacyPool = createExtensionTabPool({
      host: "flow.google.com",
      createUrl: "https://flow.google.com/",
      maxConcurrency: 4
    });
    let activeWaits = 0;
    let peakWaits = 0;
    let finishFirst!: () => void;
    const first = legacyPool.run({
      submit: async (slot) => {
        await slot.tab.evaluate("ping");
        return "a";
      },
      waitAndDownload: async () => {
        activeWaits += 1;
        peakWaits = Math.max(peakWaits, activeWaits);
        await new Promise<void>((r) => { finishFirst = r; });
        activeWaits -= 1;
        return "a";
      }
    });
    const second = legacyPool.run({
      submit: async (slot) => {
        await slot.tab.evaluate("ping");
        return "b";
      },
      waitAndDownload: async () => {
        activeWaits += 1;
        peakWaits = Math.max(peakWaits, activeWaits);
        activeWaits -= 1;
        return "b";
      }
    });
    await vi.waitFor(() => expect(finishFirst).toBeDefined());
    // Give second a microtask window: on legacy extension it must NOT enter submit while first is waiting.
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.open).toHaveBeenCalledTimes(1);
    finishFirst();
    expect(await Promise.all([first, second])).toEqual(["a", "b"]);
    expect(peakWaits).toBe(1);

    // Upgraded extension: multiSessionSupported = true -> second starts immediately after first submit finishes!
    mocks.open.mockReset();
    nextTab = 20;
    mocks.open.mockImplementation(async () => makeFakeHandle(nextTab++, true));
    const multiPool = createExtensionTabPool({
      host: "flow.google.com",
      createUrl: "https://flow.google.com/",
      maxConcurrency: 4
    });
    let finishM1!: () => void;
    let finishM2!: () => void;
    let multiActive = 0;
    let multiPeak = 0;
    const m1 = multiPool.run({
      submit: async (slot) => { await slot.tab.evaluate("ping"); return 1; },
      waitAndDownload: async () => {
        multiActive += 1;
        multiPeak = Math.max(multiPeak, multiActive);
        await new Promise<void>((r) => { finishM1 = r; });
        multiActive -= 1;
        return 1;
      }
    });
    const m2 = multiPool.run({
      submit: async (slot) => { await slot.tab.evaluate("ping"); return 2; },
      waitAndDownload: async () => {
        multiActive += 1;
        multiPeak = Math.max(multiPeak, multiActive);
        await new Promise<void>((r) => { finishM2 = r; });
        multiActive -= 1;
        return 2;
      }
    });
    await vi.waitFor(() => {
      expect(finishM1).toBeDefined();
      expect(finishM2).toBeDefined();
    });
    expect(multiPeak).toBe(2);
    expect(mocks.open).toHaveBeenCalledTimes(2);
    finishM1();
    finishM2();
    expect(await Promise.all([m1, m2])).toEqual([1, 2]);
  });

  it("aborts queued waiters immediately without consuming a tab", async () => {
    const created: number[] = [];
    const pool = createExtensionTabPool({
      host: "flow.google.com",
      createUrl: "https://flow.google.com/",
      maxConcurrency: 1
    });
    const fakeTab = (): ExtensionTab => ({
      evaluate: vi.fn().mockResolvedValue(true),
      navigate: vi.fn().mockResolvedValue(undefined),
      download: vi.fn().mockResolvedValue(new Uint8Array())
    });
    pool.setTabFactory((idx) => {
      created.push(idx);
      return fakeTab();
    });

    let releaseFirst!: () => void;
    const first = pool.run({
      submit: async () => "ok",
      waitAndDownload: async () => {
        await new Promise<void>((r) => { releaseFirst = r; });
        return "first";
      }
    });
    await vi.waitFor(() => expect(releaseFirst).toBeDefined());

    const controller = new AbortController();
    const second = pool.run({
      signal: controller.signal,
      submit: async () => "never",
      waitAndDownload: async () => "never"
    });
    controller.abort(new Error("cancelled while waiting"));
    await expect(second).rejects.toThrow("cancelled while waiting");
    expect(created).toEqual([0]);

    releaseFirst();
    expect(await first).toBe("first");
  });
});

describe("createKeyedLock", () => {
  it("aborts a queued waiter immediately via AbortSignal while preserving order for remaining callers", async () => {
    const lock = createKeyedLock();
    const order: string[] = [];
    let releaseFirst!: () => void;

    const first = lock("conv-1", async () => {
      order.push("first-start");
      await new Promise<void>((r) => { releaseFirst = r; });
      order.push("first-end");
      return "first";
    });

    const controller = new AbortController();
    const second = lock("conv-1", async () => {
      order.push("second");
      return "second";
    }, controller.signal);

    const third = lock("conv-1", async () => {
      order.push("third");
      return "third";
    });

    controller.abort(new Error("aborted in queue"));
    await expect(second).rejects.toThrow("aborted in queue");

    releaseFirst();
    expect(await Promise.all([first, third])).toEqual(["first", "third"]);
    expect(order).toEqual(["first-start", "first-end", "third"]);
  });
});
