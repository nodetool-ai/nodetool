import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  handleExternalRequest,
  handlePopupRequest,
  isPopupRequest,
} from "../../background/handlers.js";
import { CdpRelay } from "../cdp-relay.js";
import {
  STORAGE_KEY_PAIRING_TOKEN,
  STORAGE_KEY_WS_URL,
  deriveHttpBaseUrl,
  isAllowedPairingOrigin,
  normalizeLocalWsUrl,
} from "../settings.js";

class StubWebSocket {
  static instances: StubWebSocket[] = [];
  readonly url: string;
  readyState = 0;

  constructor(url: string) {
    this.url = url;
    StubWebSocket.instances.push(this);
  }

  addEventListener(): void {}
  send(): void {}
  close(): void {
    this.readyState = 3;
  }
}

let storageData = new Map<string, unknown>();

beforeEach(() => {
  storageData = new Map();
  StubWebSocket.instances = [];
  vi.stubGlobal("WebSocket", StubWebSocket);
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: "own-ext",
      getManifest: () => ({ version: "3.0.0" }),
    },
    storage: {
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
    },
    alarms: { create: vi.fn() },
    tabs: {
      query: vi.fn(async () => []),
      onRemoved: { addListener: vi.fn() },
    },
    debugger: {
      onEvent: { addListener: vi.fn() },
      onDetach: { addListener: vi.fn() },
      attach: vi.fn(),
      detach: vi.fn(),
      sendCommand: vi.fn(),
    },
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("localhost pairing validators", () => {
  it("accepts only http localhost / 127.0.0.1 origins", () => {
    expect(isAllowedPairingOrigin("http://localhost")).toBe(true);
    expect(isAllowedPairingOrigin("http://localhost:3000")).toBe(true);
    expect(isAllowedPairingOrigin("http://127.0.0.1:7777")).toBe(true);

    expect(isAllowedPairingOrigin("https://localhost:7777")).toBe(false);
    expect(isAllowedPairingOrigin("http://evil.example")).toBe(false);
    expect(isAllowedPairingOrigin("http://localhost.evil.example")).toBe(false);
    expect(isAllowedPairingOrigin("http://127.0.0.1.evil.example")).toBe(false);
    expect(isAllowedPairingOrigin("http://127.0.0.1@evil.example")).toBe(false);
    expect(isAllowedPairingOrigin("chrome-extension://abcdef")).toBe(false);
    expect(isAllowedPairingOrigin(undefined)).toBe(false);
  });

  it("accepts only ws localhost / 127.0.0.1 /ws/extension URLs", () => {
    expect(normalizeLocalWsUrl("ws://127.0.0.1:7777/ws/extension")).toBe(
      "ws://127.0.0.1:7777/ws/extension",
    );
    expect(normalizeLocalWsUrl("  ws://localhost:8080/ws/extension  ")).toBe(
      "ws://localhost:8080/ws/extension",
    );

    expect(normalizeLocalWsUrl("wss://127.0.0.1:7777/ws/extension")).toBeNull();
    expect(normalizeLocalWsUrl("ws://evil.example/ws/extension")).toBeNull();
    expect(normalizeLocalWsUrl("ws://127.0.0.1:7777/ws/other")).toBeNull();
    expect(
      normalizeLocalWsUrl("ws://127.0.0.1:7777/ws/extension?token=leak"),
    ).toBeNull();
    expect(
      normalizeLocalWsUrl("http://127.0.0.1:7777/ws/extension"),
    ).toBeNull();
  });

  it("derives the local HTTP base URL from a paired WebSocket URL", () => {
    expect(deriveHttpBaseUrl("ws://127.0.0.1:7788/ws/extension")).toBe(
      "http://127.0.0.1:7788",
    );
    expect(deriveHttpBaseUrl("ws://localhost:3000/ws/extension")).toBe(
      "http://localhost:3000",
    );
    expect(deriveHttpBaseUrl("ws://evil.example/ws/extension")).toBe(
      "http://127.0.0.1:7777",
    );
  });
});

describe("external pairing and ping message handler", () => {
  it("rejects messages from non-localhost origins", async () => {
    const relay = new CdpRelay();
    const res = await handleExternalRequest(
      relay,
      {
        type: "pair",
        wsUrl: "ws://127.0.0.1:7777/ws/extension",
        token: "secret",
      },
      { origin: "https://evil.example" },
    );
    expect(res).toEqual({
      ok: false,
      error: expect.stringMatching(/localhost or 127\.0\.0\.1/),
    });
    expect(StubWebSocket.instances).toHaveLength(0);
    expect(storageData.size).toBe(0);
  });

  it("rejects non-loopback wsUrl or empty token during pair", async () => {
    const relay = new CdpRelay();

    const badUrl = await handleExternalRequest(
      relay,
      { type: "pair", wsUrl: "ws://10.0.0.5:7777/ws/extension", token: "abc" },
      { origin: "http://127.0.0.1:7777" },
    );
    expect(badUrl.ok).toBe(false);

    const emptyToken = await handleExternalRequest(
      relay,
      { type: "pair", wsUrl: "ws://127.0.0.1:7777/ws/extension", token: "   " },
      { origin: "http://127.0.0.1:7777" },
    );
    expect(emptyToken.ok).toBe(false);
    expect(StubWebSocket.instances).toHaveLength(0);
  });

  it("answers ping and completes 1-click pair from localhost, persisting storage and opening the WebSocket", async () => {
    const relay = new CdpRelay();
    await relay.start();

    const beforePing = await handleExternalRequest(
      relay,
      { type: "ping" },
      { origin: "http://localhost:3000" },
    );
    expect(beforePing).toEqual({
      ok: true,
      version: "3.0.0",
      connected: false,
      paired: false,
    });

    const pairRes = await handleExternalRequest(
      relay,
      {
        type: "pair",
        wsUrl: "ws://127.0.0.1:7777/ws/extension",
        token: "secret-hex-token",
      },
      { url: "http://127.0.0.1:7777/api/extension/pair" },
    );
    expect(pairRes).toEqual({
      ok: true,
      version: "3.0.0",
    });

    expect(storageData.get(STORAGE_KEY_WS_URL)).toBe(
      "ws://127.0.0.1:7777/ws/extension",
    );
    expect(storageData.get(STORAGE_KEY_PAIRING_TOKEN)).toBe("secret-hex-token");
    expect(StubWebSocket.instances).toHaveLength(1);
    expect(StubWebSocket.instances[0]?.url).toBe(
      "ws://127.0.0.1:7777/ws/extension?token=secret-hex-token",
    );
  });

  it("routes popup pair and status requests", async () => {
    const relay = new CdpRelay();
    expect(isPopupRequest({ type: "get-status" })).toBe(true);
    expect(
      isPopupRequest({
        type: "pair",
        wsUrl: "ws://127.0.0.1:7777/ws/extension",
        token: "abc",
      }),
    ).toBe(true);
    expect(isPopupRequest({ type: "pair", wsUrl: 123 })).toBe(false);
    expect(isPopupRequest({ type: "unknown" })).toBe(false);

    const paired = await handlePopupRequest(relay, {
      type: "pair",
      wsUrl: "ws://localhost:7777/ws/extension",
      token: "manual-tok",
    });
    expect(paired.ok).toBe(true);
    expect(paired.status?.paired).toBe(true);
    expect(StubWebSocket.instances).toHaveLength(1);
  });
});
