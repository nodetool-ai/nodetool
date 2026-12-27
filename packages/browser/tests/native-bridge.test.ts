/**
 * The native messaging bridge, end to end without Chrome: a real NativeHost on a
 * real unix socket, a fake extension on its stdio, and the production socket
 * channel and CDP client as the clients.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import net from "node:net";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NativeHost } from "../src/extension/native-host.js";
import { NativeMessageDecoder, encodeNativeMessage } from "../src/extension/native-framing.js";
import {
  createSocketChannel,
  detectExtensionVersionMismatch,
  getBridgeStatus,
  isBridgeAvailable,
  notifyBridgeUpdate
} from "../src/extension/socket-channel.js";
import { ExtensionCdpClient } from "../src/extension/client.js";

let dir: string;
let host: NativeHost;
let toHost: PassThrough;
let fromHost: PassThrough;
/** Frames the host wrote to Chrome. */
let received: Array<Record<string, unknown>>;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const extensionSend = (frame: unknown): void => void toHost.write(encodeNativeMessage(frame));

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "nt-bridge-"));
  const socketPath = path.join(dir, "host.sock");
  process.env.NODETOOL_BROWSER_BRIDGE_SOCKET = socketPath;
  toHost = new PassThrough();
  fromHost = new PassThrough();
  received = [];
  const decoder = new NativeMessageDecoder();
  fromHost.on("data", (chunk: Buffer) => {
    for (const message of decoder.push(chunk)) received.push(message as Record<string, unknown>);
  });
  host = new NativeHost({ input: toHost, output: fromHost, socketPath });
  await host.start();
});

afterEach(async () => {
  delete process.env.NODETOOL_BROWSER_BRIDGE_SOCKET;
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("native bridge", () => {
  it("restricts the socket to the current user", () => {
    expect(statSync(path.join(dir, "host.sock")).mode & 0o777).toBe(0o600);
  });

  it("reports availability while the host runs and not after", async () => {
    expect(await isBridgeAvailable()).toBe(true);
    await host.close();
    expect(await isBridgeAvailable()).toBe(false);
  });

  it("leases one tab to independent clients and routes commands and events only to its owner", async () => {
    const a = createSocketChannel();
    const b = createSocketChannel();
    const gotA: unknown[] = [];
    const gotB: unknown[] = [];
    a.onMessage((frame) => gotA.push(frame));
    b.onMessage((frame) => gotB.push(frame));
    a.send({ kind: "attach", urlMatch: "chatgpt.com" });
    await wait(100);
    extensionSend({ kind: "attached", tabId: 5 });
    await wait(100);
    b.send({ kind: "attach", urlMatch: "gemini.google.com" });
    b.send({ kind: "cdp", id: 1, method: "Page.navigate" });
    a.send({ kind: "cdp", id: 1, method: "Runtime.evaluate" });
    await wait(100);
    expect(received.filter((frame) => frame.kind === "attach")).toHaveLength(1);
    expect(received.filter((frame) => frame.kind === "cdp")).toHaveLength(1);
    expect(gotB).toContainEqual({ kind: "cdp_result", id: 1, error: { message: "Client does not own the browser tab" } });
    extensionSend({ kind: "cdp_event", method: "Page.loadEventFired", params: {} });
    await wait(100);
    expect(gotA).toContainEqual({ kind: "cdp_event", method: "Page.loadEventFired", params: {} });
    expect(gotB).not.toContainEqual({ kind: "cdp_event", method: "Page.loadEventFired", params: {} });
    a.send({ kind: "detach" });
    await wait(100);
    expect(received.filter((frame) => frame.kind === "attach")).toHaveLength(1);
    extensionSend({ kind: "detach" });
    await wait(100);
    expect(received.filter((frame) => frame.kind === "attach").at(-1)?.urlMatch).toBe("gemini.google.com");
    extensionSend({ kind: "attached", tabId: 6 });
    await wait(100);
    expect(gotB).toContainEqual({ kind: "attached", tabId: 6 });
    // Releasing Gemini permits ChatGPT to reacquire its original tab immediately.
    a.send({ kind: "attach", urlMatch: "chatgpt.com" });
    b.close();
    await wait(100);
    extensionSend({ kind: "detach" });
    await wait(100);
    expect(received.filter((frame) => frame.kind === "attach").at(-1)?.urlMatch).toBe("chatgpt.com");
    extensionSend({ kind: "attached", tabId: 5 });
    await wait(100);
    expect(gotA.filter((frame) => (frame as { kind?: string }).kind === "attached")).toHaveLength(2);
    a.close();
  });

  it("answers heartbeats itself", async () => {
    const channel = createSocketChannel();
    const got: unknown[] = [];
    channel.onMessage((f) => got.push(f));
    channel.send({ kind: "ping", ts: 42 });
    await wait(100);
    expect(got).toEqual([{ kind: "pong", ts: 42 }]);
    expect(received).toEqual([]);
    channel.close();
  });

  it("drives the production CDP client through the host", async () => {
    const cdp = new ExtensionCdpClient(createSocketChannel());
    const attach = cdp.attach(5_000);
    await wait(100);
    extensionSend({ kind: "attached", tabId: 9 });
    await attach;

    const evaluated = cdp.client.Runtime.evaluate({ expression: "1+1" });
    await wait(100);
    const command = received.find((f) => f.method === "Runtime.evaluate")!;
    extensionSend({ kind: "cdp_result", id: command.id, result: { result: { value: 2 } } });
    expect(await evaluated).toEqual({ result: { value: 2 } });
    await cdp.close();
  });

  it("keeps the connection alive only while a request is in flight", async () => {
    const inner = createSocketChannel();
    const states: boolean[] = [];
    const cdp = new ExtensionCdpClient({
      send: (frame) => inner.send(frame),
      onMessage: (cb) => inner.onMessage(cb),
      close: () => inner.close(),
      setBusy: (busy) => {
        states.push(busy);
        inner.setBusy?.(busy);
      }
    });
    const attach = cdp.attach(5_000);
    await wait(100);
    extensionSend({ kind: "attached", tabId: 1 });
    await attach;
    expect(states.at(-1)).toBe(false);

    const evaluated = cdp.client.Runtime.evaluate({ expression: "1" });
    await wait(100);
    expect(states.at(-1)).toBe(true);
    const command = received.find((f) => f.method === "Runtime.evaluate")!;
    extensionSend({ kind: "cdp_result", id: command.id, result: {} });
    await evaluated;
    expect(states.at(-1)).toBe(false);
    await cdp.close();
  });

  it("fails fast with an install hint when no host runs", async () => {
    await host.close();
    const cdp = new ExtensionCdpClient(createSocketChannel());
    await expect(cdp.attach(5_000)).rejects.toThrow("Settings → Integrations → Browser extension");
    await cdp.close();
  });

  it("multiplexes concurrent multi-session clients on separate tabs with isolated events and detach", async () => {
    const cdpA = new ExtensionCdpClient(createSocketChannel(), { sessionId: "slot-a" });
    const cdpB = new ExtensionCdpClient(createSocketChannel(), { sessionId: "slot-b" });

    const attachA = cdpA.attach(5_000, { urlMatch: "flow.google.com" });
    const attachB = cdpB.attach(5_000, { urlMatch: "flow.google.com", createUrl: "https://flow.google.com/" });
    await wait(80);

    // First attach probes multi-session support before flushing queued attaches.
    const firstAttach = received.find((f) => f.kind === "attach")!;
    expect(typeof firstAttach.sessionId).toBe("string");
    extensionSend({ kind: "attached", tabId: 101, sessionId: firstAttach.sessionId });
    await attachA;
    expect(cdpA.isMultiSessionSupported()).toBe(true);
    expect(cdpA.getTabId()).toBe(101);

    // Once multi-session is confirmed, the second attach flushes immediately without waiting for A to detach.
    await wait(80);
    const secondAttach = received.filter((f) => f.kind === "attach")[1]!;
    expect(secondAttach.createUrl).toBe("https://flow.google.com/");
    expect(secondAttach.sessionId).not.toBe(firstAttach.sessionId);
    extensionSend({ kind: "attached", tabId: 102, sessionId: secondAttach.sessionId });
    await attachB;
    expect(cdpB.isMultiSessionSupported()).toBe(true);
    expect(cdpB.getTabId()).toBe(102);

    // Both clients run CDP commands concurrently and receive only their own events.
    const eventsA: unknown[] = [];
    const eventsB: unknown[] = [];
    cdpA.client.Page.loadEventFired((p) => eventsA.push(p));
    cdpB.client.Page.loadEventFired((p) => eventsB.push(p));

    const evalA = cdpA.client.Runtime.evaluate({ expression: "'A'" });
    const evalB = cdpB.client.Runtime.evaluate({ expression: "'B'" });
    await wait(80);

    const cmds = received.filter((f) => f.kind === "cdp");
    expect(cmds).toHaveLength(2);
    const cmdA = cmds.find((c) => c.sessionId === firstAttach.sessionId)!;
    const cmdB = cmds.find((c) => c.sessionId === secondAttach.sessionId)!;
    extensionSend({ kind: "cdp_result", id: cmdB.id, sessionId: secondAttach.sessionId, result: { value: "B" } });
    extensionSend({ kind: "cdp_result", id: cmdA.id, sessionId: firstAttach.sessionId, result: { value: "A" } });
    expect(await evalA).toEqual({ value: "A" });
    expect(await evalB).toEqual({ value: "B" });

    extensionSend({ kind: "cdp_event", sessionId: secondAttach.sessionId, method: "Page.loadEventFired", params: { tab: 102 } });
    await wait(50);
    expect(eventsA).toEqual([]);
    expect(eventsB).toEqual([{ tab: 102 }]);

    // Detaching B does not disrupt A.
    cdpB.detach("done", { closeTab: true });
    await wait(50);
    const detachB = received.find((f) => f.kind === "detach" && f.sessionId === secondAttach.sessionId);
    expect(detachB).toMatchObject({ kind: "detach", closeTab: true });
    extensionSend({ kind: "detach", sessionId: secondAttach.sessionId, reason: "done" });

    const evalA2 = cdpA.client.Runtime.evaluate({ expression: "'still-alive'" });
    await wait(50);
    const cmdA2 = received.filter((f) => f.kind === "cdp").at(-1)!;
    extensionSend({ kind: "cdp_result", id: cmdA2.id, sessionId: firstAttach.sessionId, result: { value: "still-alive" } });
    expect(await evalA2).toEqual({ value: "still-alive" });

    await cdpA.close();
    await cdpB.close();
  });

  it("degrades to single-owner FIFO leasing when an older extension omits sessionId on attached", async () => {
    const cdpA = new ExtensionCdpClient(createSocketChannel(), { sessionId: "slot-a" });
    const cdpB = new ExtensionCdpClient(createSocketChannel(), { sessionId: "slot-b" });

    const attachA = cdpA.attach(5_000, { urlMatch: "flow.google.com" });
    const attachB = cdpB.attach(5_000, { urlMatch: "flow.google.com" });
    await wait(80);

    // Legacy extension omits `sessionId`.
    extensionSend({ kind: "attached", tabId: 55 });
    await attachA;
    expect(cdpA.isMultiSessionSupported()).toBe(false);

    await wait(80);
    // Client B stays queued until A detaches.
    expect(received.filter((f) => f.kind === "attach")).toHaveLength(1);

    cdpA.detach("done");
    await wait(50);
    extensionSend({ kind: "detach" });
    await wait(80);
    expect(received.filter((f) => f.kind === "attach")).toHaveLength(2);
    extensionSend({ kind: "attached", tabId: 55 });
    await attachB;
    expect(cdpB.isMultiSessionSupported()).toBe(false);

    await cdpA.close();
    await cdpB.close();
  });

  it("ignores late tagged frames from expired sessions and does not starve waiting legacy clients", async () => {
    // 1. F2: A late tagged attached frame from an expired wire session must not corrupt an active probe.
    const a = createSocketChannel();
    const b = createSocketChannel();
    const gotA: unknown[] = [];
    const gotB: unknown[] = [];
    a.onMessage((frame) => gotA.push(frame));
    b.onMessage((frame) => gotB.push(frame));

    a.send({ kind: "attach", sessionId: "a" });
    b.send({ kind: "attach", sessionId: "b" });
    await wait(60);
    const firstWire = received.find((f) => f.kind === "attach")!.sessionId as string;

    // A detaches and Chrome acknowledges detach; probe moves to B.
    a.send({ kind: "detach" });
    await wait(50);
    extensionSend({ kind: "detach", sessionId: firstWire });
    await wait(60);
    const secondWire = received.filter((f) => f.kind === "attach")[1]!.sessionId as string;
    expect(secondWire).not.toBe(firstWire);

    // Late tagged `attached` for expired `firstWire` must be ignored (not misclassified as legacy for B).
    extensionSend({ kind: "attached", tabId: 11, sessionId: firstWire });
    await wait(50);
    expect(gotB).toEqual([]);

    // Now B's real tagged `attached` succeeds in multi-session mode.
    extensionSend({ kind: "attached", tabId: 22, sessionId: secondWire });
    await wait(50);
    expect(gotB).toContainEqual({ kind: "attached", tabId: 22, sessionId: "b" });

    // 2. F6: While a legacy client is waiting, new multi-session attaches must wait behind it.
    const legacy = createSocketChannel();
    const c = createSocketChannel();
    const gotLegacy: unknown[] = [];
    const gotC: unknown[] = [];
    legacy.onMessage((frame) => gotLegacy.push(frame));
    c.onMessage((frame) => gotC.push(frame));

    legacy.send({ kind: "attach", urlMatch: "example.com" });
    c.send({ kind: "attach", sessionId: "c", urlMatch: "flow.google.com" });
    await wait(60);
    expect(received.filter((f) => f.kind === "attach")).toHaveLength(2);

    // Once B detaches, legacy gets ownership first, and C attaches after legacy detaches.
    b.send({ kind: "detach" });
    await wait(50);
    extensionSend({ kind: "detach", sessionId: secondWire });
    await wait(60);
    const legacyAttach = received.filter((f) => f.kind === "attach")[2]!;
    expect(legacyAttach.sessionId).toBeUndefined();
    expect(legacyAttach.urlMatch).toBe("example.com");
    extensionSend({ kind: "attached", tabId: 33 });
    await wait(50);
    expect(gotLegacy).toContainEqual({ kind: "attached", tabId: 33 });

    legacy.send({ kind: "detach" });
    await wait(50);
    extensionSend({ kind: "detach" });
    await wait(60);
    const cAttach = received.filter((f) => f.kind === "attach")[3]!;
    expect(typeof cAttach.sessionId).toBe("string");
    extensionSend({ kind: "attached", tabId: 44, sessionId: cAttach.sessionId });
    await wait(50);
    expect(gotC).toContainEqual({ kind: "attached", tabId: 44, sessionId: "c" });

    a.close();
    b.close();
    c.close();
    legacy.close();
  });

  it("tracks extension hello handshake version via getBridgeStatus and forwards update_available notifications", async () => {
    // Legacy extension that never sent `hello` reports connected=true, version=null, hostSupportsVersion=true.
    expect(await getBridgeStatus()).toEqual({
      connected: true,
      version: null,
      hostSupportsVersion: true,
      transport: "native"
    });
    expect(host.getConnectedVersion()).toBeNull();

    // Extension announces its manifest version on connect.
    extensionSend({ kind: "hello", version: "2.2.0" });
    await wait(50);
    expect(host.getConnectedVersion()).toBe("2.2.0");
    expect(await getBridgeStatus()).toEqual({
      connected: true,
      version: "2.2.0",
      hostSupportsVersion: true,
      transport: "native"
    });

    // Host forwards update notifications to Chrome without requiring tab ownership.
    expect(await notifyBridgeUpdate("2.3.0")).toBe(true);
    expect(await notifyBridgeUpdate(null)).toBe(true);
    await wait(50);
    expect(received).toContainEqual({ kind: "update_available", bundledVersion: "2.3.0" });
    expect(received).toContainEqual({ kind: "update_available", bundledVersion: null });

    await host.close();
    expect(await getBridgeStatus()).toEqual({
      connected: false,
      version: null,
      hostSupportsVersion: false,
      transport: null
    });
    expect(await notifyBridgeUpdate("2.3.0")).toBe(false);
  });

  it("identifies a legacy NativeHost that ignores bridge_status as hostSupportsVersion=false", async () => {
    await host.close();
    const legacySocketPath = path.join(dir, "legacy-host.sock");
    process.env.NODETOOL_BROWSER_BRIDGE_SOCKET = legacySocketPath;

    const legacyServer = net.createServer((socket) => {
      let buf = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buf += chunk;
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          const msg = JSON.parse(line) as { kind?: string; ts?: number };
          if (msg.kind === "ping") {
            socket.write(`${JSON.stringify({ kind: "pong", ts: msg.ts })}\n`);
          }
        }
      });
    });
    await new Promise<void>((resolve) => legacyServer.listen(legacySocketPath, () => resolve()));
    try {
      const status = await getBridgeStatus();
      expect(status).toEqual({
        connected: true,
        version: null,
        hostSupportsVersion: false,
        transport: "native"
      });
      expect(detectExtensionVersionMismatch(status, "2.2.0")).toBe("host_outdated");
    } finally {
      await new Promise<void>((resolve) => legacyServer.close(() => resolve()));
    }
  });

  it("classifies all extension version mismatch states", () => {
    expect(
      detectExtensionVersionMismatch(
        { connected: false, version: null, hostSupportsVersion: false, transport: null },
        "2.2.0"
      )
    ).toBeNull();
    expect(
      detectExtensionVersionMismatch(
        { connected: true, version: null, hostSupportsVersion: false, transport: "native" },
        "2.2.0"
      )
    ).toBe("host_outdated");
    expect(
      detectExtensionVersionMismatch(
        { connected: true, version: null, hostSupportsVersion: true, transport: "native" },
        "2.2.0"
      )
    ).toBe("legacy");
    expect(
      detectExtensionVersionMismatch(
        { connected: true, version: "2.1.0", hostSupportsVersion: true, transport: "websocket" },
        "2.2.0"
      )
    ).toBe("outdated");
    expect(
      detectExtensionVersionMismatch(
        { connected: true, version: "2.3.0", hostSupportsVersion: true, transport: "websocket" },
        "2.2.0"
      )
    ).toBe("ahead");
    expect(
      detectExtensionVersionMismatch(
        { connected: true, version: "2.2.0", hostSupportsVersion: true, transport: "websocket" },
        "2.2.0"
      )
    ).toBeNull();
  });

  it("does not deadlock when a probe client disconnects before a legacy extension replies attached", async () => {
    const a = createSocketChannel();
    const b = createSocketChannel();
    const gotB: unknown[] = [];
    b.onMessage((frame) => gotB.push(frame));

    a.send({ kind: "attach", sessionId: "probe-a", urlMatch: "a.example" });
    b.send({ kind: "attach", sessionId: "waiter-b", urlMatch: "b.example" });
    await wait(80);
    expect(received.filter((f) => f.kind === "attach")).toHaveLength(1);

    // Probe client closes before the extension replies.
    a.close();
    await wait(80);

    // Legacy extension omits sessionId on attached.
    extensionSend({ kind: "attached", tabId: 77 });
    await wait(80);

    // Host must issue a legacy detach for the dead owner.
    const lastDetach = received.filter((f) => f.kind === "detach").at(-1);
    expect(lastDetach).toMatchObject({ kind: "detach", reason: "Client disconnected" });
    expect(lastDetach?.sessionId).toBeUndefined();

    // Once extension acknowledges detach, waiter B attaches.
    extensionSend({ kind: "detach" });
    await wait(80);
    const attaches = received.filter((f) => f.kind === "attach");
    expect(attaches).toHaveLength(2);
    expect(attaches[1].urlMatch).toBe("b.example");
    expect(attaches[1].sessionId).toBeUndefined();

    extensionSend({ kind: "attached", tabId: 78 });
    await wait(80);
    expect(gotB).toContainEqual({ kind: "attached", tabId: 78 });
    b.close();
  });

  it("recovers from a legacy release timeout so subsequent clients can attach", async () => {
    const waitFor = async (predicate: () => boolean): Promise<void> => {
      for (let i = 0; i < 200; i++) {
        if (predicate()) return;
        await new Promise((resolve) => setImmediate(resolve));
      }
      throw new Error("Condition did not become true");
    };

    const a = createSocketChannel();
    const b = createSocketChannel();
    const gotA: unknown[] = [];
    const gotB: unknown[] = [];
    a.onMessage((frame) => gotA.push(frame));
    b.onMessage((frame) => gotB.push(frame));

    a.send({ kind: "attach", urlMatch: "a.example" });
    await wait(80);
    extensionSend({ kind: "attached", tabId: 10 });
    await wait(80);
    expect(gotA).toContainEqual({ kind: "attached", tabId: 10 });

    b.send({ kind: "attach", urlMatch: "b.example" });
    await wait(80);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      a.send({ kind: "detach" });
      await waitFor(() => received.some((f) => f.kind === "detach"));

      // Extension never acknowledges detach -> release timeout fires.
      vi.advanceTimersByTime(5_000);
      await waitFor(() =>
        gotB.some((f) => (f as { kind?: string }).kind === "error")
      );
      expect(gotB).toContainEqual(
        expect.objectContaining({
          kind: "error",
          message: expect.stringContaining("did not acknowledge tab release")
        })
      );

      // Subsequent client C must be able to attach cleanly without deadlock.
      const c = createSocketChannel();
      const gotC: unknown[] = [];
      c.onMessage((frame) => gotC.push(frame));
      c.send({ kind: "attach", urlMatch: "c.example" });
      await waitFor(
        () => received.filter((f) => f.kind === "attach").length === 2
      );
      expect(received.filter((f) => f.kind === "attach")[1].urlMatch).toBe(
        "c.example"
      );

      extensionSend({ kind: "attached", tabId: 11 });
      await waitFor(() =>
        gotC.some((f) => (f as { kind?: string }).kind === "attached")
      );
      expect(gotC).toContainEqual({ kind: "attached", tabId: 11 });
      c.close();
    } finally {
      vi.useRealTimers();
      a.close();
      b.close();
    }
  });

  it("rejects oversized (>1 MiB) client frames without crashing the host or disrupting other clients", async () => {
    const a = createSocketChannel();
    const b = createSocketChannel();
    const gotA: Array<Record<string, unknown>> = [];
    const gotB: Array<Record<string, unknown>> = [];
    a.onMessage((frame) => gotA.push(frame as Record<string, unknown>));
    b.onMessage((frame) => gotB.push(frame as Record<string, unknown>));

    a.send({ kind: "attach", sessionId: "slot-a" });
    b.send({ kind: "attach", sessionId: "slot-b" });
    await wait(80);
    const firstAttach = received.find((f) => f.kind === "attach");
    expect(firstAttach).toBeDefined();
    extensionSend({ kind: "attached", tabId: 101, sessionId: firstAttach!.sessionId });
    await wait(80);
    const attaches = received.filter((f) => f.kind === "attach");
    expect(attaches).toHaveLength(2);
    extensionSend({ kind: "attached", tabId: 102, sessionId: attaches[1]!.sessionId });
    await wait(80);

    // Client A sends a >1 MiB CDP frame that exceeds Chrome's 1 MiB native messaging limit.
    const hugePayload = "x".repeat(1024 * 1024 + 128);
    a.send({
      kind: "cdp",
      id: 77,
      method: "Runtime.evaluate",
      params: { expression: hugePayload }
    });
    await wait(80);

    // Offending client gets an error cdp_result; nothing oversized was sent to Chrome.
    expect(gotA).toContainEqual({
      kind: "cdp_result",
      id: 77,
      error: { message: expect.stringContaining("exceeds Chrome's 1 MiB limit") }
    });
    expect(received.filter((f) => f.kind === "cdp")).toHaveLength(0);

    // Host stays alive and other clients (and client A on subsequent normal frames) keep working.
    b.send({ kind: "cdp", id: 1, method: "Runtime.evaluate", params: { expression: "1+1" } });
    a.send({ kind: "ping", ts: 999 });
    await wait(80);
    expect(received.filter((f) => f.kind === "cdp")).toHaveLength(1);
    expect(gotA).toContainEqual({ kind: "pong", ts: 999 });

    a.close();
    b.close();
  });
});
