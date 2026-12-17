import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearUnresponsiveTabs,
  createExtensionPage
} from "../src/extension/page.js";
import type {
  AttachFrame,
  CdpCommandFrame,
  DetachFrame,
  ExtensionHostToExtFrame
} from "../src/extension/protocol.js";
import {
  ExtensionWsHub,
  registerExtensionHub,
  type ExtensionWsSocket
} from "../src/extension/ws-hub.js";

const SOCKET_ENV = "NODETOOL_BROWSER_BRIDGE_SOCKET";
let originalSocketEnv: string | undefined;

interface SimTab {
  id: number;
  responsive: boolean;
}

interface SimulatedExtension {
  hub: ExtensionWsHub;
  attaches: AttachFrame[];
  detaches: DetachFrame[];
  tabs: SimTab[];
  nextCreatedTabId: number;
  ignoreExcludeTabIds: boolean;
}

function createSimulatedExtension(
  tabs: SimTab[],
  options: { nextCreatedTabId?: number; ignoreExcludeTabIds?: boolean } = {}
): SimulatedExtension {
  const hub = new ExtensionWsHub();
  registerExtensionHub(hub);

  const state: SimulatedExtension = {
    hub,
    attaches: [],
    detaches: [],
    tabs: tabs.map((tab) => ({ ...tab })),
    nextCreatedTabId: options.nextCreatedTabId ?? 500,
    ignoreExcludeTabIds: options.ignoreExcludeTabIds ?? false
  };

  const sessionToTab = new Map<string, number>();

  const socket: ExtensionWsSocket = {
    readyState: 1,
    send(raw: string): void {
      const frame = JSON.parse(raw) as ExtensionHostToExtFrame;
      if (frame.kind === "attach") {
        state.attaches.push(frame);
        const excluded = new Set<number>(
          state.ignoreExcludeTabIds ? [] : (frame.excludeTabIds ?? [])
        );

        let chosen: SimTab | undefined;
        if (frame.tabId !== undefined) {
          chosen = state.tabs.find((tab) => tab.id === frame.tabId);
        }
        if (!chosen) {
          chosen = state.tabs.find((tab) => !excluded.has(tab.id));
        }
        if (!chosen && frame.createUrl) {
          const created: SimTab = { id: state.nextCreatedTabId++, responsive: true };
          state.tabs.push(created);
          chosen = created;
        }
        if (!chosen) {
          const errorFrame = frame.sessionId
            ? { kind: "error", sessionId: frame.sessionId, message: "No matching tab" }
            : { kind: "error", message: "No matching tab" };
          queueMicrotask(() => {
            hub.handleExtensionMessage(socket, JSON.stringify(errorFrame));
          });
          return;
        }

        const key = frame.sessionId ?? "__legacy__";
        sessionToTab.set(key, chosen.id);
        const attachedFrame = frame.sessionId
          ? { kind: "attached", tabId: chosen.id, sessionId: frame.sessionId }
          : { kind: "attached", tabId: chosen.id };
        queueMicrotask(() => {
          hub.handleExtensionMessage(socket, JSON.stringify(attachedFrame));
        });
        return;
      }

      if (frame.kind === "detach") {
        state.detaches.push(frame);
        const key = frame.sessionId ?? "__legacy__";
        sessionToTab.delete(key);
        const detachAck = frame.sessionId
          ? { kind: "detach", sessionId: frame.sessionId, reason: frame.reason }
          : { kind: "detach", reason: frame.reason };
        queueMicrotask(() => {
          hub.handleExtensionMessage(socket, JSON.stringify(detachAck));
        });
        return;
      }

      if (frame.kind === "cdp") {
        const cdpFrame: CdpCommandFrame = frame;
        const key = cdpFrame.sessionId ?? "__legacy__";
        const tabId = sessionToTab.get(key);
        const tab = state.tabs.find((entry) => entry.id === tabId);
        if (!tab || !tab.responsive) {
          // Simulate frozen/discarded renderer: never replies to CDP commands.
          return;
        }
        const resultFrame = cdpFrame.sessionId
          ? {
              kind: "cdp_result",
              id: cdpFrame.id,
              sessionId: cdpFrame.sessionId,
              result: { result: { value: 1 } }
            }
          : {
              kind: "cdp_result",
              id: cdpFrame.id,
              result: { result: { value: 1 } }
            };
        queueMicrotask(() => {
          hub.handleExtensionMessage(socket, JSON.stringify(resultFrame));
        });
      }
    },
    close(): void {
      socket.readyState = 3;
    }
  };

  hub.attachExtension(socket);
  hub.handleExtensionMessage(
    socket,
    JSON.stringify({
      kind: "hello",
      version: "3.0.0",
      protocolVersion: 2,
      capabilities: ["cdp", "multi-session"]
    })
  );

  return state;
}

beforeEach(() => {
  originalSocketEnv = process.env[SOCKET_ENV];
  process.env[SOCKET_ENV] = path.join(
    tmpdir(),
    `nt-ext-page-missing-${process.pid}.sock`
  );
  clearUnresponsiveTabs();
});

afterEach(() => {
  clearUnresponsiveTabs();
  registerExtensionHub(null);
  vi.restoreAllMocks();
  if (originalSocketEnv === undefined) {
    delete process.env[SOCKET_ENV];
  } else {
    process.env[SOCKET_ENV] = originalSocketEnv;
  }
});

describe("createExtensionPage unresponsive-tab failover", () => {
  it("fails over to a healthy second tab when checkHealth times out and omits stale tabId on retry", async () => {
    const ext = createSimulatedExtension([
      { id: 835303981, responsive: false },
      { id: 900, responsive: true }
    ]);

    const handle = await createExtensionPage(undefined, {
      urlMatch: "flow.google.com",
      tabId: 835303981,
      createUrl: "https://flow.google.com/",
      sessionId: "slot-1",
      healthCheckTimeoutMs: 30
    });

    expect(handle.tabId).toBe(900);
    expect(ext.attaches).toHaveLength(2);
    expect(ext.attaches[0].tabId).toBe(835303981);
    expect(ext.attaches[1].tabId).toBeUndefined();
    expect(ext.attaches[1].excludeTabIds).toEqual([835303981]);
    expect(ext.detaches.some((frame) => frame.reason === "Unresponsive tab")).toBe(true);

    await handle.close();
    ext.hub.close();
  });

  it("fails over past two unresponsive tabs to open a fresh tab via createUrl on attempt 3", async () => {
    const ext = createSimulatedExtension(
      [
        { id: 101, responsive: false },
        { id: 102, responsive: false }
      ],
      { nextCreatedTabId: 777 }
    );

    const handle = await createExtensionPage(undefined, {
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
      sessionId: "slot-2",
      healthCheckTimeoutMs: 30
    });

    expect(handle.tabId).toBe(777);
    expect(ext.attaches).toHaveLength(3);
    expect(ext.attaches[1].excludeTabIds).toEqual([101]);
    expect(ext.attaches[2].excludeTabIds).toEqual([101, 102]);

    await handle.close();
    ext.hub.close();
  });

  it("remembers unresponsive tabs across sibling calls until the 60s TTL expires", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const ext = createSimulatedExtension([
      { id: 835303981, responsive: false },
      { id: 900, responsive: true }
    ]);

    // First call discovers 835303981 is unresponsive and fails over to 900.
    const first = await createExtensionPage(undefined, {
      urlMatch: "flow.google.com",
      tabId: 835303981,
      sessionId: "sibling-1",
      healthCheckTimeoutMs: 30
    });
    expect(first.tabId).toBe(900);

    // Sibling call 5s later with the same stale tabId immediately excludes 835303981
    // without retrying or timing out on the dead tab.
    now += 5_000;
    const second = await createExtensionPage(undefined, {
      urlMatch: "flow.google.com",
      tabId: 835303981,
      sessionId: "sibling-2",
      healthCheckTimeoutMs: 30
    });
    expect(second.tabId).toBe(900);
    expect(ext.attaches).toHaveLength(3);
    expect(ext.attaches[2].tabId).toBeUndefined();
    expect(ext.attaches[2].excludeTabIds).toEqual([835303981]);

    // After the 60s TTL elapses and the tab recovers, it is no longer excluded.
    ext.tabs[0].responsive = true;
    now += 60_000;
    const third = await createExtensionPage(undefined, {
      urlMatch: "flow.google.com",
      tabId: 835303981,
      sessionId: "sibling-3",
      healthCheckTimeoutMs: 30
    });
    expect(third.tabId).toBe(835303981);
    expect(ext.attaches[3].tabId).toBe(835303981);
    expect(ext.attaches[3].excludeTabIds).toBeUndefined();

    await Promise.all([first.close(), second.close(), third.close()]);
    ext.hub.close();
  });

  it("throws the clear reload error without retrying when neither urlMatch nor createUrl is provided", async () => {
    const ext = createSimulatedExtension([{ id: 42, responsive: false }]);

    await expect(
      createExtensionPage(undefined, { healthCheckTimeoutMs: 30 })
    ).rejects.toThrow(
      "The attached tab (id 42) does not respond to the debugger. Reload the tab and try again"
    );

    expect(ext.attaches).toHaveLength(1);
    expect(ext.attaches[0].sessionId).toBeUndefined();
    ext.hub.close();
  });

  it("assigns a fresh sessionId per attempt for targeted attaches when caller omits sessionId so failover honors excludeTabIds and createUrl", async () => {
    const ext = createSimulatedExtension(
      [{ id: 835303981, responsive: false }],
      { nextCreatedTabId: 905 }
    );

    const handle = await createExtensionPage(undefined, {
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/",
      healthCheckTimeoutMs: 30
    });

    expect(handle.tabId).toBe(905);
    expect(ext.attaches).toHaveLength(2);
    expect(typeof ext.attaches[0].sessionId).toBe("string");
    expect(typeof ext.attaches[1].sessionId).toBe("string");
    expect(ext.attaches[0].sessionId).not.toBe(ext.attaches[1].sessionId);
    expect(ext.attaches[1].excludeTabIds).toEqual([835303981]);
    expect(ext.attaches[1].createUrl).toBe("https://flow.google.com/");

    await handle.close();
    ext.hub.close();
  });

  it("stops after 3 attempts when every candidate tab is unresponsive", async () => {
    const ext = createSimulatedExtension([
      { id: 1, responsive: false },
      { id: 2, responsive: false },
      { id: 3, responsive: false },
      { id: 4, responsive: true }
    ]);

    await expect(
      createExtensionPage(undefined, {
        urlMatch: "flow.google.com",
        sessionId: "capped",
        healthCheckTimeoutMs: 30
      })
    ).rejects.toThrow(
      "The attached tab (id 3) does not respond to the debugger. Reload the tab and try again"
    );

    expect(ext.attaches).toHaveLength(3);
    ext.hub.close();
  });

  it("stops retrying immediately if an older extension ignores excludeTabIds and returns the same dead tab", async () => {
    const ext = createSimulatedExtension([{ id: 77, responsive: false }], {
      ignoreExcludeTabIds: true
    });

    await expect(
      createExtensionPage(undefined, {
        urlMatch: "flow.google.com",
        sessionId: "legacy-ext",
        healthCheckTimeoutMs: 30
      })
    ).rejects.toThrow(
      "The attached tab (id 77) does not respond to the debugger. Reload the tab and try again"
    );

    expect(ext.attaches).toHaveLength(2);
    ext.hub.close();
  });
});
