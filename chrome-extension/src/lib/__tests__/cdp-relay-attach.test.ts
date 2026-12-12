/**
 * Tab selection for `chrome.debugger.attach`.
 *
 * Chrome refuses to debug its own pages, another extension's pages and the
 * Web Store, and reports the refusal as a bare string ("Cannot access a
 * chrome-extension:// URL of different extension") that reaches the agent as
 * an unexplained tool error. These cases pin the pre-check that replaces it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { attachBlockReason, findAttachableTab } from "../cdp-relay.js";

interface FakeTab {
  id?: number;
  url?: string;
  active?: boolean;
  lastAccessed?: number;
}

let tabs: FakeTab[] = [];

function installChrome(extensionId = "own-extension-id"): void {
  (globalThis as Record<string, unknown>).chrome = {
    runtime: { id: extensionId },
    tabs: {
      query: vi.fn(async (info: { active?: boolean }) =>
        info.active ? tabs.filter((t) => t.active) : tabs,
      ),
    },
  };
}

beforeEach(() => {
  tabs = [];
  installChrome();
});

describe("attachBlockReason", () => {
  it("blocks another extension's page", () => {
    expect(attachBlockReason("chrome-extension://other-id/page.html")).toMatch(
      /another Chrome extension/,
    );
  });

  it("allows this extension's own page", () => {
    expect(
      attachBlockReason("chrome-extension://own-extension-id/sidepanel.html"),
    ).toBeNull();
  });

  it("blocks chrome:// and devtools:// pages and the Web Store", () => {
    expect(attachBlockReason("chrome://settings")).toMatch(/chrome:/);
    expect(attachBlockReason("devtools://devtools/bundled/x.html")).toMatch(
      /devtools:/,
    );
    expect(
      attachBlockReason("https://chromewebstore.google.com/detail/x"),
    ).toMatch(/Web Store/);
  });

  it("allows an ordinary web page", () => {
    expect(attachBlockReason("https://example.com/")).toBeNull();
    expect(attachBlockReason("http://localhost:3000/")).toBeNull();
  });

  it("blocks a tab with no URL", () => {
    expect(attachBlockReason(undefined)).not.toBeNull();
  });
});

describe("findAttachableTab", () => {
  it("takes the active tab when Chrome can debug it", async () => {
    tabs = [{ id: 7, url: "https://example.com/", active: true }];
    expect(await findAttachableTab()).toEqual({ id: 7 });
  });

  it("falls back to the most recent web page when the active tab is another extension", async () => {
    tabs = [
      { id: 1, url: "chrome-extension://other-id/page.html", active: true },
      { id: 2, url: "https://a.example/", lastAccessed: 100 },
      { id: 3, url: "https://b.example/", lastAccessed: 500 },
      { id: 4, url: "chrome://settings" },
    ];
    expect(await findAttachableTab()).toEqual({ id: 3 });
  });

  it("returns null when no tab is debuggable", async () => {
    tabs = [
      { id: 1, url: "chrome://newtab", active: true },
      { id: 2, url: "chrome-extension://other-id/x.html" },
    ];
    expect(await findAttachableTab()).toBeNull();
  });
});

describe("native-host ownership lifecycle", () => {
  it("finishes a delayed attach before acknowledging its release", async () => {
    const { CdpRelay } = await import("../cdp-relay.js");
    let receive!: (frame: unknown) => void;
    let finishAttach!: () => void;
    const sent: unknown[] = [];
    const detached = vi.fn().mockResolvedValue(undefined);
    tabs = [{ id: 7, url: "https://chatgpt.com/", active: true }];
    const port = {
      onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
      onDisconnect: { addListener: vi.fn() },
      postMessage: (frame: unknown) => sent.push(frame)
    };
    Object.assign(chrome, {
      runtime: { id: "own-extension-id", connectNative: () => port },
      alarms: { create: vi.fn() },
      debugger: {
        onEvent: { addListener: vi.fn() }, onDetach: { addListener: vi.fn() },
        attach: vi.fn(() => new Promise<void>((resolve) => { finishAttach = resolve; })),
        detach: detached,
        sendCommand: vi.fn().mockResolvedValue({})
      }
    });
    const relay = new CdpRelay();
    await relay.start();
    receive({ kind: "attach", urlMatch: "chatgpt.com" });
    await vi.waitFor(() => expect(finishAttach).toBeDefined());
    await expect(relay.attachActiveTab()).rejects.toThrow("owns the tab");
    receive({ kind: "detach" });
    expect(detached).not.toHaveBeenCalled();
    finishAttach();
    await vi.waitFor(() => expect(sent).toContainEqual({ kind: "detach", reason: "Host detached" }));
    expect(sent).toContainEqual({ kind: "attached", tabId: 7 });
    expect(detached).toHaveBeenCalledOnce();
  });
});

describe("tabs with another extension's frame", () => {
  const chromeRefusal = "Cannot access a chrome-extension:// URL of different extension";

  async function startRelay(attach: (target: { tabId: number }) => Promise<void>) {
    const { CdpRelay } = await import("../cdp-relay.js");
    let receive!: (frame: unknown) => void;
    const sent: unknown[] = [];
    const port = {
      onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
      onDisconnect: { addListener: vi.fn() },
      postMessage: (frame: unknown) => sent.push(frame)
    };
    Object.assign(chrome, {
      runtime: { id: "own-extension-id", connectNative: () => port },
      alarms: { create: vi.fn() },
      debugger: {
        onEvent: { addListener: vi.fn() }, onDetach: { addListener: vi.fn() },
        attach: vi.fn(attach),
        detach: vi.fn().mockResolvedValue(undefined),
        sendCommand: vi.fn().mockResolvedValue({})
      }
    });
    const relay = new CdpRelay();
    await relay.start();
    return { relay, receive, sent };
  }

  it("moves a host attach to the next tab when Chrome refuses one", async () => {
    tabs = [
      { id: 7, url: "https://a.example/", active: true },
      { id: 8, url: "https://b.example/", lastAccessed: 100 },
    ];
    const { receive, sent } = await startRelay(async ({ tabId }) => {
      if (tabId === 7) {
        throw new Error(chromeRefusal);
      }
    });
    receive({ kind: "attach" });
    await vi.waitFor(() => expect(sent).toContainEqual({ kind: "attached", tabId: 8 }));
    expect(sent).not.toContainEqual(expect.objectContaining({ kind: "error" }));
  });

  it("explains the refusal when the user attaches such a tab", async () => {
    tabs = [{ id: 7, url: "https://a.example/", active: true }];
    const { relay } = await startRelay(async () => {
      throw new Error(chromeRefusal);
    });
    await expect(relay.attachActiveTab()).rejects.toThrow("another extension embeds a frame");
  });
});

describe("multi-session concurrent tabs", () => {
  it("attaches distinct tabs, creates background tabs on demand, routes commands by sessionId, and closes only host-created tabs", async () => {
    const { CdpRelay } = await import("../cdp-relay.js");
    let receive!: (frame: unknown) => void;
    let triggerDetach!: (source: { tabId: number }, reason: string) => void;
    const sent: unknown[] = [];
    const sendCommandCalls: Array<{ tabId: number; method: string }> = [];
    const removedTabs: number[] = [];
    let nextTabId = 200;
    tabs = [{ id: 10, url: "https://flow.google.com/project/p1", active: true }];

    const port = {
      onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
      onDisconnect: { addListener: vi.fn() },
      postMessage: (frame: unknown) => sent.push(frame),
    };
    Object.assign(chrome, {
      runtime: { id: "own-extension-id", connectNative: () => port },
      alarms: { create: vi.fn() },
      tabs: {
        query: vi.fn(async (info: { active?: boolean }) =>
          info.active ? tabs.filter((t) => t.active) : tabs,
        ),
        get: vi.fn(async (id: number) => {
          const found = tabs.find((t) => t.id === id);
          if (!found) throw new Error(`No tab ${id}`);
          return found;
        }),
        create: vi.fn(async ({ url }: { url: string; active?: boolean }) => {
          const created = { id: nextTabId++, url, active: false, status: "complete" };
          tabs.push(created);
          return created;
        }),
        remove: vi.fn(async (id: number) => {
          removedTabs.push(id);
          tabs = tabs.filter((t) => t.id !== id);
        }),
        onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      debugger: {
        onEvent: { addListener: vi.fn() },
        onDetach: { addListener: (listener: typeof triggerDetach) => { triggerDetach = listener; } },
        attach: vi.fn().mockResolvedValue(undefined),
        detach: vi.fn().mockResolvedValue(undefined),
        sendCommand: vi.fn(async ({ tabId }: { tabId: number }, method: string) => {
          sendCommandCalls.push({ tabId, method });
          return { tabId };
        }),
      },
    });

    const relay = new CdpRelay();
    await relay.start();

    // Two concurrent multi-session attaches: s1 gets existing tab 10, s2 opens a new background tab 200.
    receive({ kind: "attach", sessionId: "s1", urlMatch: "flow.google.com", createUrl: "https://flow.google.com/" });
    receive({ kind: "attach", sessionId: "s2", urlMatch: "flow.google.com", createUrl: "https://flow.google.com/" });

    await vi.waitFor(() => {
      expect(sent).toContainEqual({ kind: "attached", sessionId: "s1", tabId: 10 });
      expect(sent).toContainEqual({ kind: "attached", sessionId: "s2", tabId: 200 });
    });

    // Commands route to each session's own tab.
    receive({ kind: "cdp", id: 1, sessionId: "s1", method: "Runtime.evaluate", params: { expression: "1" } });
    receive({ kind: "cdp", id: 2, sessionId: "s2", method: "Runtime.evaluate", params: { expression: "2" } });
    await vi.waitFor(() => {
      expect(sent).toContainEqual({ kind: "cdp_result", id: 1, sessionId: "s1", result: { tabId: 10 } });
      expect(sent).toContainEqual({ kind: "cdp_result", id: 2, sessionId: "s2", result: { tabId: 200 } });
    });
    expect(sendCommandCalls).toEqual([
      { tabId: 10, method: "Runtime.evaluate" },
      { tabId: 200, method: "Runtime.evaluate" },
    ]);

    // Detaching user-owned tab 10 with closeTab=true must NEVER close tab 10; closing host-created tab 200 does.
    receive({ kind: "detach", sessionId: "s1", closeTab: true });
    receive({ kind: "detach", sessionId: "s2", closeTab: true });
    await vi.waitFor(() => {
      expect(sent).toContainEqual({ kind: "detach", sessionId: "s1", reason: "Host detached" });
      expect(sent).toContainEqual({ kind: "detach", sessionId: "s2", reason: "Host detached" });
    });
    expect(removedTabs).toEqual([200]);

    // Re-attach s3 on tab 10 and s4 on new tab 201, then simulate unexpected debugger detach on 201 only.
    receive({ kind: "attach", sessionId: "s3", urlMatch: "flow.google.com", createUrl: "https://flow.google.com/" });
    receive({ kind: "attach", sessionId: "s4", urlMatch: "flow.google.com", createUrl: "https://flow.google.com/" });
    await vi.waitFor(() => {
      expect(sent).toContainEqual({ kind: "attached", sessionId: "s3", tabId: 10 });
      expect(sent).toContainEqual({ kind: "attached", sessionId: "s4", tabId: 201 });
    });
    triggerDetach({ tabId: 201 }, "target_closed");
    expect(sent).toContainEqual({ kind: "error", sessionId: "s4", message: "Debugger detached: target_closed" });

    // s3 remains operational after s4 detached.
    receive({ kind: "cdp", id: 3, sessionId: "s3", method: "Runtime.evaluate" });
    await vi.waitFor(() => {
      expect(sent).toContainEqual({ kind: "cdp_result", id: 3, sessionId: "s3", result: { tabId: 10 } });
    });
  });

  it("cancels an in-flight tab creation attach when the native port disconnects and removes the orphan tab", async () => {
    const { CdpRelay } = await import("../cdp-relay.js");
    let receive!: (frame: unknown) => void;
    let disconnect!: () => void;
    let finishCreate!: (tab: { id: number; url: string; status: string }) => void;
    const sent: unknown[] = [];
    const removed: number[] = [];
    const attachMock = vi.fn().mockResolvedValue(undefined);
    tabs = [];

    const port = {
      onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
      onDisconnect: { addListener: (listener: typeof disconnect) => { disconnect = listener; } },
      postMessage: (frame: unknown) => sent.push(frame),
    };
    Object.assign(chrome, {
      runtime: { id: "own-extension-id", connectNative: () => port },
      alarms: { create: vi.fn() },
      tabs: {
        query: vi.fn(async () => tabs),
        get: vi.fn(async (id: number) => ({ id, url: "https://flow.google.com/", status: "complete" })),
        create: vi.fn(() => new Promise((resolve) => { finishCreate = resolve; })),
        remove: vi.fn(async (id: number) => { removed.push(id); }),
        onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      debugger: {
        onEvent: { addListener: vi.fn() },
        onDetach: { addListener: vi.fn() },
        attach: attachMock,
        detach: vi.fn().mockResolvedValue(undefined),
        sendCommand: vi.fn().mockResolvedValue({}),
      },
    });

    const relay = new CdpRelay();
    await relay.start();

    receive({ kind: "attach", sessionId: "s-orphan", urlMatch: "flow.google.com", createUrl: "https://flow.google.com/" });
    await vi.waitFor(() => expect(finishCreate).toBeDefined());

    // Port drops while chrome.tabs.create is still pending.
    disconnect();
    finishCreate({ id: 505, url: "https://flow.google.com/", status: "complete" });

    await vi.waitFor(() => expect(removed).toEqual([505]));
    expect(attachMock).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});
