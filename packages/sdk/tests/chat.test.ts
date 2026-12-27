import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatSocket, type ConnectionState, type WebSocketCtor } from "../src/chat.js";
import { createNodetoolClient } from "../src/client.js";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  readonly CONNECTING = FakeWebSocket.CONNECTING;
  readonly OPEN = FakeWebSocket.OPEN;
  readonly CLOSING = FakeWebSocket.CLOSING;
  readonly CLOSED = FakeWebSocket.CLOSED;

  readonly url: string;
  binaryType: BinaryType = "blob";
  readyState: number = FakeWebSocket.CONNECTING;
  sent: Array<string | Uint8Array> = [];
  closeCalls = 0;

  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(): void {
    this.closeCalls += 1;
    this.readyState = FakeWebSocket.CLOSING;
  }

  simulateOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event("open"));
  }

  simulateClose(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new Event("close") as CloseEvent);
  }

  simulateError(): void {
    this.onerror?.(new Event("error"));
  }

  simulateTextMessage(payload: Record<string, unknown>): void {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(payload) })
    );
  }
}

const FAKE_WS_CTOR = FakeWebSocket as unknown as WebSocketCtor;

describe("ChatSocket", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("authenticates WebSocket connections with ?api_key= instead of ?token=", () => {
    const socket = new ChatSocket({
      url: "ws://localhost:7777/ws",
      authToken: "secret+token/123=",
      WebSocket: FAKE_WS_CTOR
    });

    socket.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const url = new URL(FakeWebSocket.instances[0]!.url);
    expect(url.searchParams.get("api_key")).toBe("secret+token/123=");
    expect(url.searchParams.has("token")).toBe(false);
    socket.disconnect();
  });

  it("appends &api_key= when the WebSocket URL already has query parameters", () => {
    const socket = new ChatSocket({
      url: "ws://localhost:7777/ws?mode=chat",
      authToken: "tok_abc",
      WebSocket: FAKE_WS_CTOR
    });

    socket.connect();
    const url = new URL(FakeWebSocket.instances[0]!.url);
    expect(url.searchParams.get("mode")).toBe("chat");
    expect(url.searchParams.get("api_key")).toBe("tok_abc");
    expect(url.searchParams.has("token")).toBe(false);
    socket.disconnect();
  });

  it("passes ?api_key= when opened via createNodetoolClient().chat()", () => {
    const client = createNodetoolClient({
      baseUrl: "https://api.nodetool.example",
      authToken: "ntd_session_token",
      fetch: vi.fn<typeof fetch>(),
      WebSocket: FAKE_WS_CTOR
    });

    const socket = client.chat();
    socket.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0]!.url).toBe(
      "wss://api.nodetool.example/ws?api_key=ntd_session_token"
    );
    socket.disconnect();
  });

  it("transitions from reconnecting to disconnected on disconnect() and cancels pending timer", () => {
    const states: ConnectionState[] = [];
    const socket = new ChatSocket({
      url: "ws://localhost:7777/ws",
      WebSocket: FAKE_WS_CTOR,
      reconnectDelayMs: 500,
      maxReconnect: 5
    });
    socket.on("state", (s) => states.push(s));

    socket.connect();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.simulateOpen();
    ws1.simulateClose();

    expect(socket.getState()).toBe("reconnecting");

    socket.disconnect();
    expect(socket.getState()).toBe("disconnected");
    expect(states).toEqual([
      "connecting",
      "connected",
      "reconnecting",
      "disconnected"
    ]);

    vi.advanceTimersByTime(10_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(socket.getState()).toBe("disconnected");
  });

  it("cancels a pending reconnect timer when connect() is called manually", () => {
    const socket = new ChatSocket({
      url: "ws://localhost:7777/ws",
      WebSocket: FAKE_WS_CTOR,
      reconnectDelayMs: 1000,
      maxReconnect: 5
    });

    socket.connect();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.simulateOpen();
    ws1.simulateClose();
    expect(socket.getState()).toBe("reconnecting");

    // Manual reconnect before the 1000ms timer fires.
    socket.connect();
    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.simulateOpen();
    expect(socket.getState()).toBe("connected");

    // Disconnect before the old 1000ms timer would have fired; if the old timer
    // leaked, advancing time would reopen a third socket.
    socket.disconnect();
    expect(socket.getState()).toBe("disconnected");

    vi.advanceTimersByTime(5000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(socket.getState()).toBe("disconnected");
  });

  it("ignores stale close/error/message events from a previous socket after disconnect() + connect()", () => {
    const states: ConnectionState[] = [];
    const rawEvents: string[] = [];
    const socket = new ChatSocket({
      url: "ws://localhost:7777/ws",
      WebSocket: FAKE_WS_CTOR,
      reconnectDelayMs: 500,
      maxReconnect: 5
    });
    socket.on("state", (s) => states.push(s));
    socket.on("raw", (ev) => rawEvents.push(ev.type));

    socket.connect();
    const ws1 = FakeWebSocket.instances[0]!;
    const ws1OnClose = ws1.onclose;
    const ws1OnError = ws1.onerror;
    const ws1OnMessage = ws1.onmessage;
    ws1.simulateOpen();

    // Immediately disconnect and reconnect before ws1 finishes closing asynchronously.
    socket.disconnect();
    expect(ws1.closeCalls).toBe(1);

    socket.connect();
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.simulateOpen();
    expect(socket.getState()).toBe("connected");

    // Simulate delayed callbacks from ws1 even if the underlying WS cached references.
    ws1OnError?.(new Event("error"));
    ws1OnMessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "thread_update", thread_id: "stale" })
      })
    );
    ws1OnClose?.(new Event("close") as CloseEvent);

    // ws2 must remain the active socket, untouched and able to send.
    expect(socket.getState()).toBe("connected");
    expect(rawEvents).toEqual([]);
    expect(() => socket.stop("thread-1")).not.toThrow();
    expect(ws2.sent).toHaveLength(1);

    vi.advanceTimersByTime(5000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(states).toEqual([
      "connecting",
      "connected",
      "disconnected",
      "connecting",
      "connected"
    ]);
    socket.disconnect();
  });

  it("keeps onerror guarded when disconnecting a CONNECTING socket", () => {
    const socket = new ChatSocket({
      url: "ws://localhost:7777/ws",
      WebSocket: FAKE_WS_CTOR
    });

    socket.connect();
    const ws1 = FakeWebSocket.instances[0]!;
    expect(ws1.readyState).toBe(FakeWebSocket.CONNECTING);

    socket.disconnect();
    expect(socket.getState()).toBe("disconnected");
    // Node `ws` emits an error when closed during CONNECTING; handler stays attached
    // so Node does not throw uncaught, and the guard prevents state corruption.
    expect(ws1.onerror).not.toBeNull();
    ws1.simulateError();
    expect(socket.getState()).toBe("disconnected");
  });

  it("transitions directly to error without reconnecting when maxReconnect is 0", () => {
    const states: ConnectionState[] = [];
    const socket = new ChatSocket({
      url: "ws://localhost:7777/ws",
      WebSocket: FAKE_WS_CTOR,
      maxReconnect: 0
    });
    socket.on("state", (s) => states.push(s));

    socket.connect();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.simulateOpen();
    ws1.simulateClose();

    expect(states).toEqual(["connecting", "connected", "error"]);
    vi.advanceTimersByTime(10_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("cancels scheduled reconnect when a state listener calls disconnect() on reconnecting", () => {
    const socket = new ChatSocket({
      url: "ws://localhost:7777/ws",
      WebSocket: FAKE_WS_CTOR,
      reconnectDelayMs: 200,
      maxReconnect: 3
    });
    socket.on("state", (state) => {
      if (state === "reconnecting") {
        socket.disconnect();
      }
    });

    socket.connect();
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.simulateOpen();
    ws1.simulateClose();

    expect(socket.getState()).toBe("disconnected");
    vi.advanceTimersByTime(5000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
