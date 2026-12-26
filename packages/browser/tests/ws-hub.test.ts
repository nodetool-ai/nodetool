import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExtensionCdpClient } from "../src/extension/client.js";
import {
  createSocketChannel,
  getBridgeStatus,
  isBridgeAvailable,
  notifyBridgeUpdate
} from "../src/extension/socket-channel.js";
import {
  ExtensionWsHub,
  registerExtensionHub,
  type ExtensionWsSocket
} from "../src/extension/ws-hub.js";

const SOCKET_ENV = "NODETOOL_BROWSER_BRIDGE_SOCKET";
let originalSocketEnv: string | undefined;

beforeEach(() => {
  originalSocketEnv = process.env[SOCKET_ENV];
  // Point legacy native-host lookup at a nonexistent socket so tests don't hit
  // a real Chrome native host running on the developer's machine.
  process.env[SOCKET_ENV] = path.join(tmpdir(), `nt-ws-hub-missing-${process.pid}.sock`);
});

interface FakeWsSocket extends ExtensionWsSocket {
  sent: Array<Record<string, unknown>>;
  closedWith: { code?: number; reason?: string } | null;
  readyState: number;
}

function makeFakeSocket(): FakeWsSocket {
  const sent: Array<Record<string, unknown>> = [];
  const socket: FakeWsSocket = {
    sent,
    closedWith: null,
    readyState: 1,
    send(data: string) {
      sent.push(JSON.parse(data) as Record<string, unknown>);
    },
    close(code?: number, reason?: string) {
      socket.readyState = 3;
      socket.closedWith = { code, reason };
    }
  };
  return socket;
}

afterEach(() => {
  registerExtensionHub(null);
  if (originalSocketEnv === undefined) {
    delete process.env[SOCKET_ENV];
  } else {
    process.env[SOCKET_ENV] = originalSocketEnv;
  }
});

describe("ExtensionWsHub", () => {
  it("tracks hello handshake metadata, answers extension pings, and routes getBridgeStatus/notifyBridgeUpdate", async () => {
    const hub = new ExtensionWsHub();
    registerExtensionHub(hub);

    expect(await isBridgeAvailable()).toBe(false);

    const extSocket = makeFakeSocket();
    const detach = hub.attachExtension(extSocket);

    expect(await isBridgeAvailable()).toBe(true);
    expect(await getBridgeStatus()).toEqual({
      connected: true,
      version: null,
      hostSupportsVersion: true,
      transport: "websocket"
    });

    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({
        kind: "hello",
        version: "3.0.0",
        protocolVersion: 2,
        capabilities: ["cdp", "multi-session"]
      })
    );
    expect(await getBridgeStatus()).toEqual({
      connected: true,
      version: "3.0.0",
      hostSupportsVersion: true,
      transport: "websocket"
    });
    expect(hub.getProtocolVersion()).toBe(2);
    expect(hub.getCapabilities()).toEqual(["cdp", "multi-session"]);

    // Extension heartbeat ping -> immediate pong reply.
    hub.handleExtensionMessage(extSocket, JSON.stringify({ kind: "ping", ts: 12345 }));
    expect(extSocket.sent).toContainEqual({ kind: "pong", ts: 12345 });

    // Update notifications forward over the WebSocket directly.
    expect(await notifyBridgeUpdate("3.1.0")).toBe(true);
    expect(await notifyBridgeUpdate(null)).toBe(true);
    expect(extSocket.sent).toContainEqual({ kind: "update_available", bundledVersion: "3.1.0" });
    expect(extSocket.sent).toContainEqual({ kind: "update_available", bundledVersion: null });

    detach();
    expect(hub.isConnected()).toBe(false);
    expect(hub.getStatus()).toEqual({
      connected: false,
      version: null,
      hostSupportsVersion: true,
      transport: null
    });
  });

  it("multiplexes concurrent multi-session ExtensionCdpClient requests over createSocketChannel", async () => {
    const hub = new ExtensionWsHub();
    registerExtensionHub(hub);
    const extSocket = makeFakeSocket();
    hub.attachExtension(extSocket);
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({
        kind: "hello",
        version: "3.0.0",
        protocolVersion: 2,
        capabilities: ["cdp", "multi-session"]
      })
    );

    const clientA = new ExtensionCdpClient(createSocketChannel(), { sessionId: "slot-a" });
    const clientB = new ExtensionCdpClient(createSocketChannel(), { sessionId: "slot-b" });

    const attachA = clientA.attach(5_000, { urlMatch: "flow.google.com" });
    const attachB = clientB.attach(5_000, {
      urlMatch: "flow.google.com",
      createUrl: "https://flow.google.com/"
    });

    // Because `capabilities` included "multi-session", both attaches dispatch concurrently immediately.
    const attaches = extSocket.sent.filter((frame) => frame.kind === "attach");
    expect(attaches).toHaveLength(2);
    const wireA = attaches[0].sessionId as string;
    const wireB = attaches[1].sessionId as string;
    expect(wireA).not.toBe(wireB);

    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({ kind: "attached", tabId: 101, sessionId: wireA })
    );
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({ kind: "attached", tabId: 102, sessionId: wireB })
    );
    await Promise.all([attachA, attachB]);
    expect(clientA.getTabId()).toBe(101);
    expect(clientB.getTabId()).toBe(102);

    // Concurrent CDP commands with overlapping client ids (both start at id=1) are rewritten & demuxed.
    const evalA = clientA.client.Runtime.evaluate({ expression: "'a'" });
    const evalB = clientB.client.Runtime.evaluate({ expression: "'b'" });
    const cdpFrames = extSocket.sent.filter((frame) => frame.kind === "cdp");
    expect(cdpFrames).toHaveLength(2);
    expect(cdpFrames[0].id).not.toBe(cdpFrames[1].id);

    // Reply out of order.
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({
        kind: "cdp_result",
        id: cdpFrames[1].id,
        sessionId: wireB,
        result: { value: "b" }
      })
    );
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({
        kind: "cdp_result",
        id: cdpFrames[0].id,
        sessionId: wireA,
        result: { value: "a" }
      })
    );
    expect(await evalA).toEqual({ value: "a" });
    expect(await evalB).toEqual({ value: "b" });

    // Events isolate per session.
    const eventsA: unknown[] = [];
    const eventsB: unknown[] = [];
    clientA.client.Page.loadEventFired((params) => eventsA.push(params));
    clientB.client.Page.loadEventFired((params) => eventsB.push(params));
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({
        kind: "cdp_event",
        sessionId: wireB,
        method: "Page.loadEventFired",
        params: { timestamp: 99 }
      })
    );
    expect(eventsA).toEqual([]);
    expect(eventsB).toEqual([{ timestamp: 99 }]);

    await clientA.close();
    await clientB.close();
    hub.close();
  });

  it("replaces a stale socket cleanly without letting its late close tear down the replacement", async () => {
    const hub = new ExtensionWsHub();
    registerExtensionHub(hub);

    const first = makeFakeSocket();
    const detachFirst = hub.attachExtension(first);
    hub.handleExtensionMessage(first, JSON.stringify({ kind: "hello", version: "3.0.0" }));

    const cdp = new ExtensionCdpClient(createSocketChannel(), { sessionId: "s1" });
    const pendingAttach = cdp.attach(5_000, { urlMatch: "flow.google.com" });

    const second = makeFakeSocket();
    hub.attachExtension(second);
    expect(first.closedWith?.code).toBe(4000);
    await expect(pendingAttach).rejects.toThrow(/Replaced by newer extension connection/);

    hub.handleExtensionMessage(second, JSON.stringify({ kind: "hello", version: "3.0.1" }));
    // Late disconnect callback from the replaced socket must not affect `second`.
    detachFirst();
    expect(hub.isConnected()).toBe(true);
    expect(hub.getConnectedVersion()).toBe("3.0.1");

    await cdp.close();
    hub.close();
  });

  it("flushes queued multi-session attaches immediately when hello advertises multi-session capability", async () => {
    const hub = new ExtensionWsHub();
    registerExtensionHub(hub);
    const extSocket = makeFakeSocket();
    hub.attachExtension(extSocket);

    // Queue three concurrent attaches BEFORE hello arrives (multiSessionSupport === "unknown").
    const clientA = new ExtensionCdpClient(createSocketChannel(), { sessionId: "batch-1" });
    const clientB = new ExtensionCdpClient(createSocketChannel(), { sessionId: "batch-2" });
    const clientC = new ExtensionCdpClient(createSocketChannel(), { sessionId: "batch-3" });

    const attachA = clientA.attach(5_000, { urlMatch: "flow.google.com" });
    const attachB = clientB.attach(5_000, { urlMatch: "flow.google.com" });
    const attachC = clientC.attach(5_000, { urlMatch: "flow.google.com" });

    // While capability is unknown, only the single probe attach is dispatched.
    expect(extSocket.sent.filter((frame) => frame.kind === "attach")).toHaveLength(1);

    // As soon as hello advertises "multi-session", queued attaches flush immediately
    // without waiting for the probe's "attached" reply.
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({
        kind: "hello",
        version: "3.0.0",
        protocolVersion: 2,
        capabilities: ["cdp", "multi-session"]
      })
    );

    const attaches = extSocket.sent.filter((frame) => frame.kind === "attach");
    expect(attaches).toHaveLength(3);
    const wireIds = attaches.map((frame) => frame.sessionId as string);
    expect(new Set(wireIds).size).toBe(3);

    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({ kind: "attached", tabId: 201, sessionId: wireIds[0] })
    );
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({ kind: "attached", tabId: 202, sessionId: wireIds[1] })
    );
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({ kind: "attached", tabId: 203, sessionId: wireIds[2] })
    );

    await Promise.all([attachA, attachB, attachC]);
    expect(clientA.getTabId()).toBe(201);
    expect(clientB.getTabId()).toBe(202);
    expect(clientC.getTabId()).toBe(203);

    await Promise.all([clientA.close(), clientB.close(), clientC.close()]);
    hub.close();
  });

  it("does not deadlock when the probe client disconnects before a legacy extension replies attached", async () => {
    const hub = new ExtensionWsHub();
    registerExtensionHub(hub);
    const extSocket = makeFakeSocket();
    hub.attachExtension(extSocket);

    const chA = createSocketChannel();
    const chB = createSocketChannel();
    const gotB: unknown[] = [];
    chB.onMessage((frame) => gotB.push(frame));

    chA.send({ kind: "attach", sessionId: "probe-a", urlMatch: "a.example" });
    chB.send({ kind: "attach", sessionId: "waiter-b", urlMatch: "b.example" });

    expect(extSocket.sent.filter((f) => f.kind === "attach")).toHaveLength(1);

    // Probe client disconnects before the extension replies.
    chA.close();
    expect(extSocket.sent.filter((f) => f.kind === "detach")).toHaveLength(1);

    // Legacy extension replies `attached` without `sessionId`.
    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({ kind: "attached", tabId: 77 })
    );

    // Hub must release the dead owner rather than holding the tab forever.
    const detaches = extSocket.sent.filter((f) => f.kind === "detach");
    expect(detaches.at(-1)).toMatchObject({ kind: "detach", reason: "Client disconnected" });
    expect(detaches.at(-1)?.sessionId).toBeUndefined();

    // Once the extension acknowledges detach, queued client B attaches cleanly.
    hub.handleExtensionMessage(extSocket, JSON.stringify({ kind: "detach" }));
    const attaches = extSocket.sent.filter((f) => f.kind === "attach");
    expect(attaches).toHaveLength(2);
    expect(attaches[1].urlMatch).toBe("b.example");
    expect(attaches[1].sessionId).toBeUndefined();

    hub.handleExtensionMessage(
      extSocket,
      JSON.stringify({ kind: "attached", tabId: 78 })
    );
    expect(gotB).toContainEqual({ kind: "attached", tabId: 78 });

    chB.close();
    hub.close();
  });

  it("recovers from a legacy release timeout so subsequent clients can attach", () => {
    vi.useFakeTimers();
    try {
      const hub = new ExtensionWsHub();
      registerExtensionHub(hub);
      const extSocket = makeFakeSocket();
      hub.attachExtension(extSocket);

      const chA = createSocketChannel();
      const chB = createSocketChannel();
      const gotB: unknown[] = [];
      chB.onMessage((frame) => gotB.push(frame));

      chA.send({ kind: "attach", urlMatch: "a.example" });
      hub.handleExtensionMessage(
        extSocket,
        JSON.stringify({ kind: "attached", tabId: 10 })
      );
      chB.send({ kind: "attach", urlMatch: "b.example" });

      // Client A detaches, but the extension never acknowledges release.
      chA.send({ kind: "detach" });
      vi.advanceTimersByTime(5_000);

      expect(gotB).toContainEqual(
        expect.objectContaining({
          kind: "error",
          message: expect.stringContaining("did not acknowledge tab release")
        })
      );

      // A new client arriving after the timeout must not be deadlocked.
      const chC = createSocketChannel();
      const gotC: unknown[] = [];
      chC.onMessage((frame) => gotC.push(frame));
      chC.send({ kind: "attach", urlMatch: "c.example" });

      const attaches = extSocket.sent.filter((f) => f.kind === "attach");
      expect(attaches).toHaveLength(2);
      expect(attaches[1].urlMatch).toBe("c.example");

      hub.handleExtensionMessage(
        extSocket,
        JSON.stringify({ kind: "attached", tabId: 11 })
      );
      expect(gotC).toContainEqual({ kind: "attached", tabId: 11 });

      chA.close();
      chB.close();
      chC.close();
      hub.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
