/**
 * Tab selection, WebSocket transport lifecycle, auth handling, keepalive,
 * multi-session concurrent tab routing, and update-badge persistence for CdpRelay.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CdpRelay,
  EXTENSION_CAPABILITIES,
  EXTENSION_PROTOCOL_VERSION,
  NODETOOL_TAB_GROUP_COLOR,
  NODETOOL_TAB_GROUP_TITLE,
  WS_CLOSE_FORBIDDEN,
  WS_CLOSE_UNAUTHORIZED,
  attachBlockReason,
  findAttachableTab,
} from "../cdp-relay.js";
import {
  STORAGE_KEY_AVAILABLE_VERSION,
  STORAGE_KEY_PAIRING_TOKEN,
  STORAGE_KEY_WS_URL,
} from "../settings.js";

interface FakeTab {
  id?: number;
  windowId?: number;
  url?: string;
  active?: boolean;
  lastAccessed?: number;
  status?: string;
  discarded?: boolean;
  frozen?: boolean;
  pinned?: boolean;
  groupId?: number;
}

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  readonly sentRaw: string[] = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  get sent(): unknown[] {
    return this.sentRaw.map((raw) => JSON.parse(raw) as unknown);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  send(data: string): void {
    this.sentRaw.push(data);
  }

  close(code = 1000, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", { code, reason });
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open", {});
  }

  receive(frame: unknown): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  drop(code = 1006, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", { code, reason });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

let tabs: FakeTab[] = [];
let storageData = new Map<string, unknown>();

function createStorageMock() {
  return {
    local: {
      get: vi.fn(async (keys: string[]) => {
        const out: { [key: string]: unknown } = {};
        for (const key of keys) {
          if (storageData.has(key)) out[key] = storageData.get(key);
        }
        return out;
      }),
      set: vi.fn(async (entries: { [key: string]: unknown }) => {
        for (const [k, v] of Object.entries(entries)) storageData.set(k, v);
      }),
      remove: vi.fn(async (key: string) => {
        storageData.delete(key);
      }),
    },
  };
}

function installChrome(extensionId = "own-extension-id", version = "3.0.0"): void {
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: extensionId,
      getManifest: () => ({ version }),
    },
    storage: createStorageMock(),
    alarms: { create: vi.fn() },
    action: {
      setBadgeText: vi.fn(),
      setBadgeBackgroundColor: vi.fn(),
    },
    tabs: {
      query: vi.fn(async (info: { active?: boolean }) =>
        info.active ? tabs.filter((t) => t.active) : tabs,
      ),
      get: vi.fn(async (id: number) => {
        const found = tabs.find((t) => t.id === id);
        if (!found) throw new Error(`No tab ${id}`);
        return found;
      }),
      create: vi.fn(),
      remove: vi.fn(async () => undefined),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    debugger: {
      onEvent: { addListener: vi.fn() },
      onDetach: { addListener: vi.fn() },
      attach: vi.fn().mockResolvedValue(undefined),
      detach: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn().mockResolvedValue({}),
    },
  };
}

function seedPairing(
  wsUrl = "ws://127.0.0.1:7777/ws/extension",
  token = "pair-token-abc",
): void {
  storageData.set(STORAGE_KEY_WS_URL, wsUrl);
  storageData.set(STORAGE_KEY_PAIRING_TOKEN, token);
}

beforeEach(() => {
  tabs = [];
  storageData = new Map();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  installChrome();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("attachBlockReason", () => {
  it("blocks another extension's page", () => {
    expect(attachBlockReason("chrome-extension://other-id/page.html")).toMatch(
      /another Chrome extension/,
    );
  });

  it("allows this extension's own page", () => {
    expect(
      attachBlockReason("chrome-extension://own-extension-id/popup/popup.html"),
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

  it("skips discarded and frozen matching tabs in favor of a live matching tab", async () => {
    tabs = [
      {
        id: 10,
        url: "https://flow.google.com/project/old",
        discarded: true,
        lastAccessed: 900,
      },
      {
        id: 11,
        url: "https://flow.google.com/project/frozen",
        frozen: true,
        lastAccessed: 800,
      },
      {
        id: 12,
        url: "https://flow.google.com/project/live",
        lastAccessed: 400,
      },
    ];
    expect(await findAttachableTab("flow.google.com")).toEqual({ id: 12 });
  });

  it("picks the active or most recently accessed live matching tab over an older leftmost tab", async () => {
    tabs = [
      { id: 1, url: "https://flow.google.com/project/older", lastAccessed: 100 },
      { id: 2, url: "https://flow.google.com/project/recent", lastAccessed: 900 },
      { id: 3, url: "https://flow.google.com/project/mid", lastAccessed: 500 },
    ];
    expect(await findAttachableTab("flow.google.com")).toEqual({ id: 2 });

    tabs[2]!.active = true;
    expect(await findAttachableTab("flow.google.com")).toEqual({ id: 3 });
  });

  it("returns null when all matching tabs are discarded or frozen", async () => {
    tabs = [
      { id: 1, url: "https://flow.google.com/project/a", discarded: true },
      { id: 2, url: "https://flow.google.com/project/b", frozen: true },
    ];
    expect(await findAttachableTab("flow.google.com")).toBeNull();
  });
});

describe("WebSocket pairing, handshake, heartbeat, and auth rejection", () => {
  it("stays unpaired without opening a socket when no credentials are stored", async () => {
    const relay = new CdpRelay();
    await relay.start();

    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(relay.getStatus()).toMatchObject({
      connection: "unpaired",
      paired: false,
      wsUrl: null,
    });

    relay.handleKeepalive();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it("connects with ?token=, sends hello with protocolVersion + capabilities, and sends ping on keepalive", async () => {
    seedPairing("ws://127.0.0.1:7777/ws/extension", "tok+1/2=3");
    const relay = new CdpRelay();
    await relay.start();

    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe(
      "ws://127.0.0.1:7777/ws/extension?token=tok%2B1%2F2%3D3",
    );
    expect(relay.getStatus().connection).toBe("connecting");

    ws.open();
    expect(relay.getStatus()).toMatchObject({
      connection: "connected",
      paired: true,
      wsUrl: "ws://127.0.0.1:7777/ws/extension",
      version: "3.0.0",
    });
    expect(ws.sent).toContainEqual({
      kind: "hello",
      version: "3.0.0",
      protocolVersion: EXTENSION_PROTOCOL_VERSION,
      capabilities: [...EXTENSION_CAPABILITIES],
    });

    relay.handleKeepalive();
    expect(ws.sent).toContainEqual(
      expect.objectContaining({ kind: "ping", ts: expect.any(Number) }),
    );

    ws.receive({ kind: "ping", ts: 42 });
    expect(ws.sent).toContainEqual({ kind: "pong", ts: 42 });
  });

  it("stops reconnecting and marks auth_error on 4001/4003 close until re-paired", async () => {
    vi.useFakeTimers();
    seedPairing();
    const relay = new CdpRelay();
    await relay.start();

    const first = FakeWebSocket.instances[0]!;
    first.drop(WS_CLOSE_UNAUTHORIZED, "Invalid pairing token");

    expect(relay.getStatus()).toMatchObject({
      connection: "auth_error",
      paired: true,
      lastError: "Invalid pairing token",
    });

    // Neither timers nor keepalive alarms should hammer a rejected server.
    vi.advanceTimersByTime(60_000);
    relay.handleKeepalive();
    expect(FakeWebSocket.instances).toHaveLength(1);

    // Explicit re-pairing clears auth_error and immediately connects with the new token.
    await relay.pair("ws://localhost:7788/ws/extension", "fresh-token");
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = FakeWebSocket.instances[1]!;
    expect(second.url).toBe(
      "ws://localhost:7788/ws/extension?token=fresh-token",
    );
    second.open();
    expect(relay.getStatus()).toMatchObject({
      connection: "connected",
      lastError: null,
      wsUrl: "ws://localhost:7788/ws/extension",
    });

    // 4003 forbidden also stops reconnect cleanly.
    second.drop(WS_CLOSE_FORBIDDEN, "Cloud profile disabled");
    expect(relay.getStatus().connection).toBe("auth_error");
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("reconnects with backoff on transient disconnect", async () => {
    vi.useFakeTimers();
    seedPairing();
    const relay = new CdpRelay();
    await relay.start();

    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.drop(1006, "");
    expect(relay.getStatus().connection).toBe("disconnected");

    vi.advanceTimersByTime(1_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});

describe("host ownership lifecycle", () => {
  it("finishes a delayed attach before acknowledging its release", async () => {
    seedPairing();
    let finishAttach!: () => void;
    const detached = vi.fn().mockResolvedValue(undefined);
    tabs = [{ id: 7, url: "https://chatgpt.com/", active: true }];
    Object.assign(chrome.debugger, {
      attach: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishAttach = resolve;
          }),
      ),
      detach: detached,
    });

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    ws.receive({ kind: "attach", urlMatch: "chatgpt.com" });
    await vi.waitFor(() => expect(finishAttach).toBeDefined());
    await expect(relay.attachActiveTab()).rejects.toThrow("owns the tab");
    ws.receive({ kind: "detach" });
    expect(detached).not.toHaveBeenCalled();
    finishAttach();
    await vi.waitFor(() =>
      expect(ws.sent).toContainEqual({
        kind: "detach",
        reason: "Host detached",
      }),
    );
    expect(ws.sent).toContainEqual({ kind: "attached", tabId: 7 });
    expect(detached).toHaveBeenCalledOnce();
  });

  it("skips excludeTabIds on no-sessionId attach frames and picks the next healthy matching tab", async () => {
    seedPairing();
    tabs = [
      { id: 835303981, url: "https://flow.google.com/project/hung", lastAccessed: 900 },
      { id: 835304177, url: "https://flow.google.com/project/healthy", lastAccessed: 500 },
    ];
    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    ws.receive({
      kind: "attach",
      urlMatch: "flow.google.com",
      excludeTabIds: [835303981],
    });

    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({ kind: "attached", tabId: 835304177 });
    });
    expect(chrome.debugger.attach).toHaveBeenCalledWith(
      { tabId: 835304177 },
      "1.3",
    );
  });

  it("opens a background tab via createUrl on no-sessionId attach frames when all matching tabs are excluded", async () => {
    seedPairing();
    const createdTabs: Array<{ id: number; url: string }> = [];
    let nextTabId = 400;
    tabs = [
      { id: 835303981, url: "https://flow.google.com/project/hung", lastAccessed: 900 },
    ];
    Object.assign(chrome.tabs, {
      create: vi.fn(async ({ url }: { url: string; active?: boolean }) => {
        const created = {
          id: nextTabId++,
          url,
          active: false,
          status: "complete",
        };
        createdTabs.push({ id: created.id, url: created.url });
        tabs.push(created);
        return created;
      }),
    });

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    ws.receive({
      kind: "attach",
      urlMatch: "flow.google.com",
      excludeTabIds: [835303981],
      createUrl: "https://flow.google.com/",
    });

    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({ kind: "attached", tabId: 400 });
    });
    expect(createdTabs).toEqual([{ id: 400, url: "https://flow.google.com/" }]);
    expect(chrome.debugger.attach).toHaveBeenCalledWith({ tabId: 400 }, "1.3");
  });

  it("handles Page.bringToFront via chrome.tabs.update({ active: true }) without focusing Chrome's OS window or forwarding CDP Page.bringToFront", async () => {
    seedPairing();
    const tabsUpdate = vi.fn().mockResolvedValue(undefined);
    const windowsUpdate = vi.fn().mockResolvedValue(undefined);
    const sendCommand = vi.fn().mockResolvedValue({});
    tabs = [
      {
        id: 55,
        windowId: 9,
        url: "https://flow.google.com/project/p1",
        active: false,
      },
    ];
    Object.assign(chrome.tabs, { update: tabsUpdate });
    Object.assign(chrome.debugger, { sendCommand });
    Object.assign(chrome, { windows: { update: windowsUpdate } });

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    ws.receive({ kind: "attach", sessionId: "s-focus", urlMatch: "flow.google.com" });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s-focus",
        tabId: 55,
      });
    });

    ws.receive({
      kind: "cdp",
      id: 101,
      sessionId: "s-focus",
      method: "Page.bringToFront",
    });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "cdp_result",
        id: 101,
        sessionId: "s-focus",
        result: {},
      });
    });
    expect(tabsUpdate).toHaveBeenCalledWith(55, { active: true });
    expect(sendCommand).not.toHaveBeenCalledWith(
      expect.anything(),
      "Page.bringToFront",
      expect.anything(),
    );
    expect(windowsUpdate).not.toHaveBeenCalled();
  });
});

describe("tabs with another extension's frame", () => {
  const chromeRefusal =
    "Cannot access a chrome-extension:// URL of different extension";

  async function startRelay(
    attach: (target: { tabId: number }) => Promise<void>,
  ) {
    seedPairing();
    Object.assign(chrome.debugger, {
      attach: vi.fn(attach),
    });
    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();
    return { relay, ws };
  }

  it("moves a host attach to the next tab when Chrome refuses one", async () => {
    tabs = [
      { id: 7, url: "https://a.example/", active: true },
      { id: 8, url: "https://b.example/", lastAccessed: 100 },
    ];
    const { ws } = await startRelay(async ({ tabId }) => {
      if (tabId === 7) {
        throw new Error(chromeRefusal);
      }
    });
    ws.receive({ kind: "attach" });
    await vi.waitFor(() =>
      expect(ws.sent).toContainEqual({ kind: "attached", tabId: 8 }),
    );
    expect(ws.sent).not.toContainEqual(expect.objectContaining({ kind: "error" }));
  });

  it("explains the refusal when the user attaches such a tab", async () => {
    tabs = [{ id: 7, url: "https://a.example/", active: true }];
    const { relay } = await startRelay(async () => {
      throw new Error(chromeRefusal);
    });
    await expect(relay.attachActiveTab()).rejects.toThrow(
      "another extension embeds a frame",
    );
  });
});

describe("multi-session concurrent tabs", () => {
  it("attaches distinct tabs, creates background tabs on demand, routes commands & events by sessionId, and closes only host-created tabs", async () => {
    seedPairing();
    let triggerEvent!: (
      source: { tabId?: number },
      method: string,
      params?: { timestamp?: number },
    ) => void;
    let triggerDetach!: (source: { tabId?: number }, reason: string) => void;
    const sendCommandCalls: Array<{ tabId: number; method: string }> = [];
    const removedTabs: number[] = [];
    let nextTabId = 200;
    tabs = [{ id: 10, url: "https://flow.google.com/project/p1", active: true }];

    Object.assign(chrome.tabs, {
      create: vi.fn(async ({ url }: { url: string; active?: boolean }) => {
        const created = {
          id: nextTabId++,
          url,
          active: false,
          status: "complete",
        };
        tabs.push(created);
        return created;
      }),
      remove: vi.fn(async (id: number) => {
        removedTabs.push(id);
        tabs = tabs.filter((t) => t.id !== id);
      }),
    });
    Object.assign(chrome.debugger, {
      onEvent: {
        addListener: (listener: typeof triggerEvent) => {
          triggerEvent = listener;
        },
      },
      onDetach: {
        addListener: (listener: typeof triggerDetach) => {
          triggerDetach = listener;
        },
      },
      sendCommand: vi.fn(
        async ({ tabId }: { tabId: number }, method: string) => {
          sendCommandCalls.push({ tabId, method });
          return { tabId };
        },
      ),
    });

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    // Two concurrent multi-session attaches: s1 gets existing tab 10, s2 opens a new background tab 200.
    ws.receive({
      kind: "attach",
      sessionId: "s1",
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
    });
    ws.receive({
      kind: "attach",
      sessionId: "s2",
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
    });

    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s1",
        tabId: 10,
      });
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s2",
        tabId: 200,
      });
    });
    expect(relay.getStatus().attachedTabIds).toEqual([10, 200]);

    // CDP events forward with the owning sessionId.
    triggerEvent({ tabId: 200 }, "Page.loadEventFired", { timestamp: 1 });
    expect(ws.sent).toContainEqual({
      kind: "cdp_event",
      sessionId: "s2",
      method: "Page.loadEventFired",
      params: { timestamp: 1 },
    });

    // Commands route to each session's own tab.
    ws.receive({
      kind: "cdp",
      id: 1,
      sessionId: "s1",
      method: "Runtime.evaluate",
      params: { expression: "1" },
    });
    ws.receive({
      kind: "cdp",
      id: 2,
      sessionId: "s2",
      method: "Runtime.evaluate",
      params: { expression: "2" },
    });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "cdp_result",
        id: 1,
        sessionId: "s1",
        result: { tabId: 10 },
      });
      expect(ws.sent).toContainEqual({
        kind: "cdp_result",
        id: 2,
        sessionId: "s2",
        result: { tabId: 200 },
      });
    });
    expect(sendCommandCalls).toEqual([
      { tabId: 10, method: "Runtime.evaluate" },
      { tabId: 200, method: "Runtime.evaluate" },
    ]);

    // Detaching user-owned tab 10 with closeTab=true must NEVER close tab 10; closing host-created tab 200 does.
    ws.receive({ kind: "detach", sessionId: "s1", closeTab: true });
    ws.receive({ kind: "detach", sessionId: "s2", closeTab: true });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "detach",
        sessionId: "s1",
        reason: "Host detached",
      });
      expect(ws.sent).toContainEqual({
        kind: "detach",
        sessionId: "s2",
        reason: "Host detached",
      });
    });
    expect(removedTabs).toEqual([200]);

    // Re-attach s3 on tab 10 and s4 on new tab 201, then simulate unexpected debugger detach on 201 only.
    ws.receive({
      kind: "attach",
      sessionId: "s3",
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
    });
    ws.receive({
      kind: "attach",
      sessionId: "s4",
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
    });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s3",
        tabId: 10,
      });
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s4",
        tabId: 201,
      });
    });
    triggerDetach({ tabId: 201 }, "target_closed");
    expect(ws.sent).toContainEqual({
      kind: "error",
      sessionId: "s4",
      message: "Debugger detached: target_closed",
    });

    // s3 remains operational after s4 detached.
    ws.receive({
      kind: "cdp",
      id: 3,
      sessionId: "s3",
      method: "Runtime.evaluate",
    });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "cdp_result",
        id: 3,
        sessionId: "s3",
        result: { tabId: 10 },
      });
    });
  });

  it("cancels an in-flight tab creation attach when the WebSocket drops and removes the orphan tab", async () => {
    seedPairing();
    let finishCreate!: (tab: { id: number; url: string; status: string }) => void;
    const removed: number[] = [];
    const attachMock = vi.fn().mockResolvedValue(undefined);
    tabs = [];

    Object.assign(chrome.tabs, {
      get: vi.fn(async (id: number) => ({
        id,
        url: "https://flow.google.com/",
        status: "complete",
      })),
      create: vi.fn(
        () =>
          new Promise((resolve) => {
            finishCreate = resolve;
          }),
      ),
      remove: vi.fn(async (id: number) => {
        removed.push(id);
      }),
    });
    Object.assign(chrome.debugger, { attach: attachMock });

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    ws.receive({
      kind: "attach",
      sessionId: "s-orphan",
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
    });
    await vi.waitFor(() => expect(finishCreate).toBeDefined());

    // Socket drops while chrome.tabs.create is still pending.
    ws.drop(1006, "");
    finishCreate({
      id: 505,
      url: "https://flow.google.com/",
      status: "complete",
    });

    await vi.waitFor(() => expect(removed).toEqual([505]));
    expect(attachMock).not.toHaveBeenCalled();
  });

  it("updates action badge and storage on update_available", async () => {
    installChrome("own-extension-id", "3.0.0");
    seedPairing();
    const setBadgeText = vi.fn();
    const setBadgeBackgroundColor = vi.fn();
    Object.assign(chrome.action, {
      setBadgeText,
      setBadgeBackgroundColor,
    });

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    expect(relay.getStatus().version).toBe("3.0.0");
    expect(relay.getStatus().availableVersion).toBeNull();

    ws.receive({ kind: "update_available", bundledVersion: "3.1.0" });
    await vi.waitFor(() => {
      expect(storageData.get(STORAGE_KEY_AVAILABLE_VERSION)).toBe("3.1.0");
    });
    expect(relay.getStatus().availableVersion).toBe("3.1.0");
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "!" });
    expect(setBadgeBackgroundColor).toHaveBeenCalled();

    ws.receive({ kind: "update_available", bundledVersion: null });
    await vi.waitFor(() => {
      expect(storageData.has(STORAGE_KEY_AVAILABLE_VERSION)).toBe(false);
    });
    expect(relay.getStatus().availableVersion).toBeNull();
    expect(setBadgeText).toHaveBeenLastCalledWith({ text: "" });
  });

  it("opens a fresh background tab via createUrl when the only matching tab is discarded or frozen", async () => {
    seedPairing();
    const attachMock = vi.fn().mockResolvedValue(undefined);
    const createdTabs: Array<{ id: number; url: string }> = [];
    let nextTabId = 300;
    tabs = [
      {
        id: 835303981,
        url: "https://flow.google.com/project/sleeping",
        discarded: true,
        lastAccessed: 100,
      },
      {
        id: 835303982,
        url: "https://flow.google.com/project/frozen",
        frozen: true,
        lastAccessed: 200,
      },
    ];

    Object.assign(chrome.tabs, {
      create: vi.fn(async ({ url }: { url: string; active?: boolean }) => {
        const created = {
          id: nextTabId++,
          url,
          active: false,
          status: "complete",
        };
        createdTabs.push({ id: created.id, url: created.url });
        tabs.push(created);
        return created;
      }),
    });
    Object.assign(chrome.debugger, { attach: attachMock });

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    // Even when explicitly requesting the discarded tabId, tabMatchesRequest
    // rejects it and falls through to createUrl for a live background tab.
    ws.receive({
      kind: "attach",
      sessionId: "s-fresh",
      tabId: 835303981,
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
    });

    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s-fresh",
        tabId: 300,
      });
    });
    expect(createdTabs).toEqual([
      { id: 300, url: "https://flow.google.com/" },
    ]);
    expect(attachMock).toHaveBeenCalledWith({ tabId: 300 }, "1.3");
  });
});

describe("NodeTool tab group management", () => {
  interface FakeGroup {
    id: number;
    windowId: number;
    title?: string;
    color?: string;
  }

  function installTabGroupsApi(initialGroups: FakeGroup[] = []) {
    const groups: FakeGroup[] = initialGroups.map((g) => ({ ...g }));
    let nextGroupId =
      groups.reduce((max, g) => Math.max(max, g.id), 100) + 1;

    const groupFn = vi.fn(
      async (opts: {
        groupId?: number;
        createProperties?: { windowId?: number };
        tabIds: number | number[];
      }) => {
        const ids = Array.isArray(opts.tabIds) ? opts.tabIds : [opts.tabIds];
        let targetId = opts.groupId;
        if (targetId === undefined) {
          targetId = nextGroupId++;
          groups.push({
            id: targetId,
            windowId: opts.createProperties?.windowId ?? 1,
          });
        }
        for (const id of ids) {
          const found = tabs.find((t) => t.id === id);
          if (found) found.groupId = targetId;
        }
        return targetId;
      },
    );

    const queryFn = vi.fn(
      async (info: { windowId?: number; title?: string }) =>
        groups.filter(
          (g) =>
            (info.windowId === undefined || g.windowId === info.windowId) &&
            (info.title === undefined || g.title === info.title),
        ),
    );

    const updateFn = vi.fn(
      async (groupId: number, props: { title?: string; color?: string }) => {
        const found = groups.find((g) => g.id === groupId);
        if (found) {
          if (props.title !== undefined) found.title = props.title;
          if (props.color !== undefined) found.color = props.color;
        }
        return found;
      },
    );

    Object.assign(chrome.tabs, { group: groupFn });
    Object.assign(chrome, {
      tabGroups: {
        TAB_GROUP_ID_NONE: -1,
        query: queryFn,
        update: updateFn,
      },
    });

    return { groups, groupFn, queryFn, updateFn };
  }

  it("creates a cyan NodeTool tab group on urlMatch attach and createUrl background tab creation", async () => {
    seedPairing();
    const { groups, groupFn, updateFn } = installTabGroupsApi();
    let nextTabId = 500;
    tabs = [
      {
        id: 10,
        windowId: 1,
        url: "https://flow.google.com/project/p1",
        groupId: -1,
      },
    ];
    Object.assign(chrome.tabs, {
      create: vi.fn(async ({ url }: { url: string; active?: boolean }) => {
        const created: FakeTab = {
          id: nextTabId++,
          windowId: 1,
          url,
          active: false,
          status: "complete",
          groupId: -1,
        };
        tabs.push(created);
        return created;
      }),
    });

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    // First slot attaches existing matching tab -> creates cyan "NodeTool" group.
    ws.receive({
      kind: "attach",
      sessionId: "s1",
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
    });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s1",
        tabId: 10,
      });
    });

    expect(groups).toEqual([
      {
        id: 101,
        windowId: 1,
        title: NODETOOL_TAB_GROUP_TITLE,
        color: NODETOOL_TAB_GROUP_COLOR,
      },
    ]);
    expect(updateFn).toHaveBeenCalledTimes(1);
    expect(tabs.find((t) => t.id === 10)?.groupId).toBe(101);

    // Second slot creates a new background tab -> reuses existing group 101 immediately.
    ws.receive({
      kind: "attach",
      sessionId: "s2",
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
    });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s2",
        tabId: 500,
      });
    });

    expect(groups).toHaveLength(1);
    expect(tabs.find((t) => t.id === 500)?.groupId).toBe(101);
    expect(groupFn).toHaveBeenCalledWith({ groupId: 101, tabIds: [500] });
    expect(updateFn).toHaveBeenCalledTimes(1);
  });

  it("reuses a pre-existing NodeTool tab group in the same window", async () => {
    seedPairing();
    const { groups, groupFn, updateFn } = installTabGroupsApi([
      { id: 77, windowId: 2, title: NODETOOL_TAB_GROUP_TITLE, color: "cyan" },
    ]);
    tabs = [
      { id: 20, windowId: 2, url: "https://chatgpt.com/", groupId: -1 },
    ];

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    ws.receive({ kind: "attach", urlMatch: "chatgpt.com" });
    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({ kind: "attached", tabId: 20 });
    });

    expect(groups).toHaveLength(1);
    expect(groupFn).toHaveBeenCalledWith({ groupId: 77, tabIds: [20] });
    expect(updateFn).not.toHaveBeenCalled();
    expect(tabs.find((t) => t.id === 20)?.groupId).toBe(77);
  });

  it("serializes concurrent grouping in the same window so only one NodeTool group is created", async () => {
    seedPairing();
    const { groups, queryFn, updateFn } = installTabGroupsApi();
    // Simulate async delay inside chrome.tabGroups.query so unserialized calls would race and duplicate groups.
    const baseQuery = queryFn.getMockImplementation()!;
    queryFn.mockImplementation(async (info) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return baseQuery(info);
    });

    tabs = [
      { id: 31, windowId: 3, url: "https://flow.google.com/a", groupId: -1 },
      { id: 32, windowId: 3, url: "https://flow.google.com/b", groupId: -1 },
      { id: 33, windowId: 3, url: "https://flow.google.com/c", groupId: -1 },
    ];

    const relay = new CdpRelay();
    await Promise.all([
      relay.ensureTabInNodeToolGroup(31),
      relay.ensureTabInNodeToolGroup(32),
      relay.ensureTabInNodeToolGroup(33),
    ]);

    expect(groups).toHaveLength(1);
    expect(updateFn).toHaveBeenCalledTimes(1);
    expect(tabs.map((t) => t.groupId)).toEqual([
      groups[0]!.id,
      groups[0]!.id,
      groups[0]!.id,
    ]);
  });

  it("skips pinned tabs, tabs already in another group, and plain active-tab attaches", async () => {
    seedPairing();
    const { groupFn } = installTabGroupsApi();
    tabs = [
      {
        id: 41,
        windowId: 1,
        url: "https://flow.google.com/pinned",
        pinned: true,
        groupId: -1,
      },
      {
        id: 42,
        windowId: 1,
        url: "https://chatgpt.com/user-grouped",
        groupId: 99,
      },
      {
        id: 43,
        windowId: 1,
        url: "https://example.com/",
        active: true,
        groupId: -1,
      },
    ];

    const relay = new CdpRelay();
    await relay.start();
    const ws = FakeWebSocket.instances[0]!;
    ws.open();

    // Pinned provider tab -> attaches cleanly without grouping.
    ws.receive({ kind: "attach", sessionId: "s-pin", urlMatch: "flow.google.com" });
    // User-grouped provider tab -> attaches cleanly without leaving group 99.
    ws.receive({ kind: "attach", sessionId: "s-grp", urlMatch: "chatgpt.com" });
    // Plain active-tab attach (no urlMatch / no createUrl) -> attaches cleanly without grouping.
    ws.receive({ kind: "attach" });

    await vi.waitFor(() => {
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s-pin",
        tabId: 41,
      });
      expect(ws.sent).toContainEqual({
        kind: "attached",
        sessionId: "s-grp",
        tabId: 42,
      });
      expect(ws.sent).toContainEqual({ kind: "attached", tabId: 43 });
    });

    expect(groupFn).not.toHaveBeenCalled();
    expect(tabs.find((t) => t.id === 42)?.groupId).toBe(99);
    expect(tabs.find((t) => t.id === 43)?.groupId).toBe(-1);
  });

  it("advertises tab-groups in hello.capabilities only when chrome.tabGroups is available", async () => {
    seedPairing();

    // Without chrome.tabGroups: omitted from hello.capabilities.
    const relayWithout = new CdpRelay();
    await relayWithout.start();
    const wsWithout = FakeWebSocket.instances[0]!;
    wsWithout.open();
    expect(wsWithout.sent).toContainEqual({
      kind: "hello",
      version: "3.0.0",
      protocolVersion: EXTENSION_PROTOCOL_VERSION,
      capabilities: [...EXTENSION_CAPABILITIES],
    });

    // With chrome.tabs.group + chrome.tabGroups.query: includes "tab-groups".
    installTabGroupsApi();
    const relayWith = new CdpRelay();
    await relayWith.start();
    const wsWith = FakeWebSocket.instances[1]!;
    wsWith.open();
    expect(wsWith.sent).toContainEqual({
      kind: "hello",
      version: "3.0.0",
      protocolVersion: EXTENSION_PROTOCOL_VERSION,
      capabilities: [...EXTENSION_CAPABILITIES, "tab-groups"],
    });
  });

  it("survives missing chrome.tabGroups or rejected chrome.tabs.group with console.warn diagnostics and without failing attach", async () => {
    seedPairing();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      tabs = [
        { id: 51, windowId: 1, url: "https://flow.google.com/a", groupId: -1 },
        { id: 52, windowId: 1, url: "https://chatgpt.com/b", groupId: -1 },
      ];

      const relay = new CdpRelay();
      await relay.start();
      const ws = FakeWebSocket.instances[0]!;
      ws.open();

      // Missing chrome.tabGroups entirely -> warns and still attaches.
      ws.receive({
        kind: "attach",
        sessionId: "s-no-api",
        urlMatch: "flow.google.com",
      });
      await vi.waitFor(() => {
        expect(ws.sent).toContainEqual({
          kind: "attached",
          sessionId: "s-no-api",
          tabId: 51,
        });
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("[nodetool] tab group skipped"),
        expect.objectContaining({ tabId: 51 }),
      );

      // Present chrome.tabGroups, but chrome.tabs.group rejects -> warns with error and still attaches.
      warnSpy.mockClear();
      const { groupFn } = installTabGroupsApi();
      groupFn.mockRejectedValueOnce(new Error("Tab cannot be grouped right now"));
      ws.receive({
        kind: "attach",
        sessionId: "s-reject",
        urlMatch: "chatgpt.com",
      });
      await vi.waitFor(() => {
        expect(ws.sent).toContainEqual({
          kind: "attached",
          sessionId: "s-reject",
          tabId: 52,
        });
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("[nodetool] tab group failed"),
        expect.objectContaining({
          tabId: 52,
          windowId: 1,
          error: "Tab cannot be grouped right now",
        }),
      );
      expect(ws.sent).not.toContainEqual(
        expect.objectContaining({ kind: "error" }),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});
