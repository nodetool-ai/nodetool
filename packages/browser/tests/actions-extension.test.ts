import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  browserRestart,
  browserStatus,
  closeBrowserSession
} from "../src/actions.js";
import type {
  AttachFrame,
  CdpCommandFrame,
  ExtensionHostToExtFrame
} from "../src/extension/protocol.js";
import {
  ExtensionWsHub,
  registerExtensionHub,
  type ExtensionWsSocket
} from "../src/extension/ws-hub.js";

const SOCKET_ENV = "NODETOOL_BROWSER_BRIDGE_SOCKET";
const TRANSPORT_ENV = "NODETOOL_BROWSER_TRANSPORT";
let savedSocketEnv: string | undefined;
let savedTransportEnv: string | undefined;

interface SimExtensionState {
  hub: ExtensionWsHub;
  socket: ExtensionWsSocket;
  attaches: AttachFrame[];
  cdpCommands: CdpCommandFrame[];
  pageTitle: string;
}

function attachFakeExtension(pageTitle = "Google Flow"): SimExtensionState {
  const hub = new ExtensionWsHub();
  registerExtensionHub(hub);

  const state: SimExtensionState = {
    hub,
    socket: null as unknown as ExtensionWsSocket,
    attaches: [],
    cdpCommands: [],
    pageTitle
  };

  const socket: ExtensionWsSocket = {
    readyState: 1,
    send(raw: string): void {
      const frame = JSON.parse(raw) as ExtensionHostToExtFrame;
      if (frame.kind === "attach") {
        state.attaches.push(frame);
        const attached = frame.sessionId
          ? { kind: "attached", tabId: 835304177, sessionId: frame.sessionId }
          : { kind: "attached", tabId: 835304177 };
        queueMicrotask(() => {
          hub.handleExtensionMessage(socket, JSON.stringify(attached));
        });
        return;
      }

      if (frame.kind === "detach") {
        const detachAck = frame.sessionId
          ? { kind: "detach", sessionId: frame.sessionId, reason: frame.reason }
          : { kind: "detach", reason: frame.reason };
        queueMicrotask(() => {
          hub.handleExtensionMessage(socket, JSON.stringify(detachAck));
        });
        return;
      }

      if (frame.kind === "cdp") {
        state.cdpCommands.push(frame);
        const expression =
          typeof frame.params?.expression === "string"
            ? frame.params.expression
            : null;
        const value =
          expression === "document.title" ? state.pageTitle : 1;
        const result = frame.sessionId
          ? {
              kind: "cdp_result",
              id: frame.id,
              sessionId: frame.sessionId,
              result: { result: { value } }
            }
          : {
              kind: "cdp_result",
              id: frame.id,
              result: { result: { value } }
            };
        queueMicrotask(() => {
          hub.handleExtensionMessage(socket, JSON.stringify(result));
          if (frame.method === "Page.navigate") {
            const loadEvent = frame.sessionId
              ? {
                  kind: "cdp_event",
                  sessionId: frame.sessionId,
                  method: "Page.loadEventFired",
                  params: { timestamp: 1 }
                }
              : {
                  kind: "cdp_event",
                  method: "Page.loadEventFired",
                  params: { timestamp: 1 }
                };
            hub.handleExtensionMessage(socket, JSON.stringify(loadEvent));
          }
        });
      }
    },
    close(): void {
      socket.readyState = 3;
    }
  };
  state.socket = socket;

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
  savedSocketEnv = process.env[SOCKET_ENV];
  savedTransportEnv = process.env[TRANSPORT_ENV];
  process.env[SOCKET_ENV] = path.join(
    tmpdir(),
    `nt-actions-ext-missing-${process.pid}.sock`
  );
  delete process.env[TRANSPORT_ENV];
});

afterEach(async () => {
  await closeBrowserSession();
  registerExtensionHub(null);
  if (savedSocketEnv === undefined) {
    delete process.env[SOCKET_ENV];
  } else {
    process.env[SOCKET_ENV] = savedSocketEnv;
  }
  if (savedTransportEnv === undefined) {
    delete process.env[TRANSPORT_ENV];
  } else {
    process.env[TRANSPORT_ENV] = savedTransportEnv;
  }
});

describe("browserRestart url_match and browserStatus stale-session recovery", () => {
  it("forwards url_match and url as createUrl without navigating an existing matched tab", async () => {
    const ext = attachFakeExtension("Google Flow — Project");

    const restarted = await browserRestart({
      transport: "extension",
      url_match: "flow.google.com",
      url: "https://flow.google.com/"
    });

    expect(restarted.transport).toBe("extension");
    expect(ext.attaches).toHaveLength(1);
    expect(typeof ext.attaches[0].sessionId).toBe("string");
    expect(ext.attaches[0].urlMatch).toBe("flow.google.com");
    expect(ext.attaches[0].createUrl).toBe("https://flow.google.com/");
    expect(
      ext.cdpCommands.some((cmd) => cmd.method === "Page.navigate")
    ).toBe(false);

    const status = await browserStatus();
    expect(status).toEqual({
      transport: "extension",
      session_open: true,
      extension_connected: true,
      url: "about:blank",
      title: "Google Flow — Project",
      hint: null
    });

    ext.hub.close();
  });

  it("navigates via Page.navigate when url is passed without url_match", async () => {
    const ext = attachFakeExtension("Example Domain");

    const restarted = await browserRestart({
      transport: "extension",
      url: "https://example.com/"
    });

    expect(restarted).toEqual({
      url: "https://example.com/",
      transport: "extension"
    });
    expect(ext.attaches).toHaveLength(1);
    expect(ext.attaches[0].sessionId).toBeUndefined();
    expect(ext.attaches[0].urlMatch).toBeUndefined();
    expect(ext.attaches[0].createUrl).toBeUndefined();
    expect(
      ext.cdpCommands.some(
        (cmd) =>
          cmd.method === "Page.navigate" &&
          cmd.params?.url === "https://example.com/"
      )
    ).toBe(true);

    ext.hub.close();
  });

  it("clears stale session state cleanly in browserStatus when the attached tab closes", async () => {
    const ext = attachFakeExtension("Flow Tab");

    await browserRestart({
      transport: "extension",
      url_match: "flow.google.com"
    });
    expect((await browserStatus()).session_open).toBe(true);

    // Simulate Chrome closing the attached tab (`target_closed`).
    ext.hub.handleExtensionMessage(
      ext.socket,
      JSON.stringify({
        kind: "detach",
        sessionId: ext.attaches[0].sessionId,
        reason: "Debugger detached: target_closed"
      })
    );

    const afterClose = await browserStatus();
    expect(afterClose).toEqual({
      transport: "extension",
      session_open: false,
      extension_connected: true,
      url: null,
      title: null,
      hint: null
    });

    // Subsequent status reads must not issue CDP commands against the dead session.
    const cdpCountAfterRecovery = ext.cdpCommands.length;
    const secondStatus = await browserStatus();
    expect(secondStatus.session_open).toBe(false);
    expect(ext.cdpCommands.length).toBe(cdpCountAfterRecovery);

    ext.hub.close();
  });
});
