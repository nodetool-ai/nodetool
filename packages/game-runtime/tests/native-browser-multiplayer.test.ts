import { createHash } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { hasSkippedFrameSideEffects, installNativeBrowserWorker } from "../src/native-browser/worker.js";
import {
  BinaryFrameBufferPool,
  BrowserMultiplayerTransport,
  WS_READY_STATE,
  validateMultiplayerEndpoint,
  createNativeBrowserSession,
  NativeBrowserSessionError,
  NativeWasmDispatcher,
  NATIVE_BINARY_FRAME_HEADER_BYTES,
  NATIVE_BINARY_FRAME_MAGIC,
  NATIVE_BINARY_FRAME_VERSION,
  NATIVE_BINARY_INPUT_HEADER_BYTES,
  NATIVE_BINARY_INPUT_MAGIC,
  NATIVE_BINARY_INPUT_VERSION,
  NATIVE_BINARY_SECTION,
  NATIVE_BINARY_SECTION_COUNT,
  inspectBinaryFrameHeader,
  type BrowserWebSocketLike,
  type NativeBrowserWorkerTransport,
  type NativeMultiplayerDiagnostics,
  type NativeWasmModule
} from "../src/native-browser/index.js";

// Canonical NGMP v1 Ping fixture (36 bytes, PROTOCOL.md Fixture 1)
const NGMP_PING_FIXTURE = new Uint8Array([
  0x4e, 0x47, 0x4d, 0x50, 0x01, 0x00, 0x0a, 0x00, 0x01, 0x00, 0x00, 0x00,
  0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00,
  0x2a, 0x00, 0x00, 0x00, 0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01
]);

class FakeWebSocket implements BrowserWebSocketLike {
  binaryType = "blob";
  readyState: number = WS_READY_STATE.CONNECTING;
  bufferedAmount = 0;
  readonly sent: Uint8Array[] = [];
  closedCode: number | undefined;
  closedReason: string | undefined;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(readonly url: string) {}

  send(data: ArrayBuffer | Uint8Array): void {
    if (this.readyState !== WS_READY_STATE.OPEN) {
      throw new Error("Socket is not open");
    }
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data.slice(0)) : data.slice();
    this.sent.push(bytes);
  }

  close(code = 1000, reason = ""): void {
    this.closedCode = code;
    this.closedReason = reason;
    if (this.readyState === WS_READY_STATE.CLOSED) { return; }
    this.readyState = WS_READY_STATE.CLOSED;
    this.emit("close", { code, reason });
  }

  addEventListener(type: string, listener: (event: never) => void): void {
    let set = this.listeners.get(type);
    if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(listener as (event: unknown) => void);
  }

  removeEventListener(type: string, listener: (event: never) => void): void {
    this.listeners.get(type)?.delete(listener as (event: unknown) => void);
  }

  emitOpen(): void {
    this.readyState = WS_READY_STATE.OPEN;
    this.emit("open", new Event("open"));
  }

  emitBinary(bytes: Uint8Array): void {
    const copy = bytes.slice();
    this.emit("message", { data: copy.buffer });
  }

  emitText(text: string): void {
    this.emit("message", { data: text });
  }

  emitUnexpectedClose(code = 1006, reason = "network_drop"): void {
    this.readyState = WS_READY_STATE.CLOSED;
    this.emit("close", { code, reason });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

function sampleDiagnostics(overrides: Partial<NativeMultiplayerDiagnostics> = {}): NativeMultiplayerDiagnostics {
  return {
    active: true,
    connected: true,
    connectionState: "joined",
    playerId: 1,
    spawnSlot: 0,
    matchEpoch: 1,
    serverTick: 42,
    snapshotId: 14,
    sceneId: "playground",
    controlledEntityId: "player_1",
    rttMs: 18.5,
    jitterMs: 2.1,
    correctionMeters: 0.012,
    maxCorrectionMeters: 0.04,
    p95CorrectionMeters: 0.025,
    downstreamBytesPerSec: 24_800,
    upstreamBytesPerSec: 3_600,
    bytesReceived: 98_400,
    bytesSent: 14_200,
    packetsReceived: 60,
    packetsSent: 72,
    baselinesReceived: 1,
    deltasReceived: 59,
    baselineRequestsSent: 0,
    lastInputSeqSent: 72,
    lastAckedInputSeq: 70,
    inboundQueueDepth: 0,
    outboundQueueDepth: 0,
    rejectReason: null,
    lastError: "",
    ...overrides
  };
}

function buildMinimalBinaryFrame(frameSeq: number, tick: number): Uint8Array {
  const sBytes = new TextEncoder().encode("playground");
  const strIdx = new Uint8Array(8);
  new DataView(strIdx.buffer).setUint32(0, 0, true);
  new DataView(strIdx.buffer).setUint32(4, sBytes.byteLength, true);
  const sections: Array<{ bytes: Uint8Array; stride: number; count: number }> = [
    { bytes: strIdx, stride: 8, count: 1 },
    { bytes: sBytes, stride: 1, count: sBytes.byteLength },
    { bytes: new Uint8Array(0), stride: 0, count: 0 },
    { bytes: new Uint8Array(0), stride: 16, count: 0 },
    { bytes: new Uint8Array(0), stride: 88, count: 0 },
    { bytes: new Uint8Array(0), stride: 184, count: 0 },
    { bytes: new Uint8Array(0), stride: 0, count: 0 },
    { bytes: new Uint8Array(0), stride: 168, count: 0 },
    { bytes: new Uint8Array(0), stride: 56, count: 0 },
    { bytes: new Uint8Array(0), stride: 40, count: 0 },
    { bytes: new Uint8Array(0), stride: 80, count: 0 },
    { bytes: new Uint8Array(0), stride: 80, count: 0 },
    { bytes: new Uint8Array(0), stride: 0, count: 0 },
    { bytes: new Uint8Array(0), stride: 72, count: 0 },
    { bytes: new Uint8Array(0), stride: 24, count: 0 }
  ];
  let offset = NATIVE_BINARY_FRAME_HEADER_BYTES;
  const descriptors = sections.map((sec) => {
    if (sec.bytes.byteLength > 0) { offset += (8 - (offset % 8)) % 8; }
    const d = { offset, length: sec.bytes.byteLength, stride: sec.stride, count: sec.count };
    offset += sec.bytes.byteLength;
    return d;
  });
  const out = new Uint8Array(offset);
  const view = new DataView(out.buffer);
  view.setUint32(0, NATIVE_BINARY_FRAME_MAGIC, true);
  view.setUint32(4, NATIVE_BINARY_FRAME_VERSION, true);
  view.setUint32(8, 3, true);
  view.setUint32(12, 0, true);
  view.setBigUint64(16, BigInt(frameSeq), true);
  view.setBigUint64(24, BigInt(tick), true);
  view.setBigUint64(32, 1n, true);
  view.setFloat64(40, 0, true);
  view.setFloat64(48, 100, true);
  view.setUint32(56, 0, true);
  view.setUint32(60, offset, true);
  for (let i = 0; i < NATIVE_BINARY_SECTION_COUNT; i += 1) {
    const d = descriptors[i]!;
    const base = 64 + i * 16;
    view.setUint32(base, d.offset, true);
    view.setUint32(base + 4, d.length, true);
    view.setUint32(base + 8, d.stride, true);
    view.setUint32(base + 12, d.count, true);
    if (d.length > 0) { out.set(sections[i]!.bytes, d.offset); }
  }
  return out;
}

function buildMinimalBinaryInput(sessionId: string): Uint8Array {
  const sidBytes = new TextEncoder().encode(sessionId);
  const totalBytes = NATIVE_BINARY_INPUT_HEADER_BYTES + sidBytes.byteLength;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, NATIVE_BINARY_INPUT_MAGIC, true);
  view.setUint32(4, NATIVE_BINARY_INPUT_VERSION, true);
  view.setUint32(8, totalBytes, true);
  view.setUint32(12, 0, true);
  view.setUint32(56, sidBytes.byteLength, true);
  out.set(sidBytes, NATIVE_BINARY_INPUT_HEADER_BYTES);
  return out;
}

describe("BrowserMultiplayerTransport", () => {
  it("validates ws:// and wss:// endpoints and rejects unsafe schemes or credentials", () => {
    expect(validateMultiplayerEndpoint("ws://127.0.0.1:9001/match").toString()).toBe("ws://127.0.0.1:9001/match");
    expect(validateMultiplayerEndpoint("wss://game.nodetool.ai/room/1").toString()).toBe("wss://game.nodetool.ai/room/1");
    expect(() => validateMultiplayerEndpoint("http://127.0.0.1:9001/match")).toThrow("ws:// or wss://");
    expect(() => validateMultiplayerEndpoint("https://example.com")).toThrow("ws:// or wss://");
    expect(() => validateMultiplayerEndpoint("ws://user:pass@127.0.0.1:9001")).toThrow("credentials");
    expect(() => validateMultiplayerEndpoint("")).toThrow();
  });

  it("exchanges binary NGMP packets with bounded queues, backpressure, and suspend/reconnect", async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeWebSocket[] = [];
      const openFlags: boolean[] = [];
      const closes: boolean[] = [];
      let clockMs = 1000;

      const transport = new BrowserMultiplayerTransport({
        endpoint: "ws://127.0.0.1:9001/match",
        maxInboundPackets: 2,
        maxInboundBytes: 128,
        maxBufferedAmount: 64,
        reconnectBaseMs: 100,
        reconnectMaxMs: 400,
        reconnectGraceMs: 5000,
        now: () => clockMs,
        createWebSocket: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        onOpen: (isReconnect) => openFlags.push(isReconnect),
        onClose: (info) => closes.push(info.unexpected)
      });

      transport.connect();
      expect(sockets).toHaveLength(1);
      expect(sockets[0]!.binaryType).toBe("arraybuffer");
      expect(transport.currentState).toBe("connecting");

      sockets[0]!.emitOpen();
      expect(transport.isOpen).toBe(true);
      expect(openFlags).toEqual([false]);

      // Inbound binary packets obey bounded queue cap; text frames are dropped.
      sockets[0]!.emitText("unexpected-json-text");
      sockets[0]!.emitBinary(NGMP_PING_FIXTURE);
      sockets[0]!.emitBinary(NGMP_PING_FIXTURE);
      sockets[0]!.emitBinary(NGMP_PING_FIXTURE); // Dropped because maxInboundPackets=2
      expect(transport.stats().inboundQueuedPackets).toBe(2);
      expect(transport.stats().droppedInboundPackets).toBe(2);

      const drained: Uint8Array[] = [];
      expect(transport.drainInbound((pkt) => drained.push(pkt))).toBe(2);
      expect(drained[0]).toEqual(NGMP_PING_FIXTURE);
      expect(transport.stats().inboundQueuedPackets).toBe(0);

      // Outbound flush respects bufferedAmount ceiling.
      const outbound = [NGMP_PING_FIXTURE.slice().buffer, NGMP_PING_FIXTURE.slice().buffer];
      expect(transport.flushOutbound(() => outbound.shift() ?? null)).toBe(2);
      expect(sockets[0]!.sent).toHaveLength(2);
      expect(sockets[0]!.sent[0]).toEqual(NGMP_PING_FIXTURE);

      sockets[0]!.bufferedAmount = 128;
      const blocked = [NGMP_PING_FIXTURE.slice().buffer];
      expect(transport.flushOutbound(() => blocked.shift() ?? null)).toBe(0);
      expect(transport.stats().droppedOutboundPackets).toBe(1);
      sockets[0]!.bufferedAmount = 0;

      // Unexpected drop schedules bounded reconnect within grace period.
      sockets[0]!.emitUnexpectedClose(1006, "wifi_drop");
      expect(closes).toEqual([true]);
      expect(transport.currentState).toBe("reconnecting");

      clockMs += 100;
      await vi.advanceTimersByTimeAsync(100);
      expect(sockets).toHaveLength(2);
      sockets[1]!.emitOpen();
      expect(openFlags).toEqual([false, true]);
      expect(transport.isOpen).toBe(true);

      // Suspend without disconnect reuses open socket on resume.
      transport.suspend(false);
      expect(transport.currentState).toBe("suspended");
      expect(transport.resume()).toBe(true);
      expect(transport.currentState).toBe("open");

      // Suspend with disconnect closes socket and opens fresh socket on resume.
      transport.suspend(true);
      expect(transport.resume()).toBe(false);
      expect(sockets).toHaveLength(3);
      sockets[2]!.emitOpen();
      expect(openFlags).toEqual([false, true, true]);

      transport.close();
      expect(transport.currentState).toBe("closed");
      expect(transport.isOpen).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("interoperates over a real TCP loopback RFC 6455 WebSocket with binary NGMP frames", async () => {
    if (typeof globalThis.WebSocket !== "function") { return; }
    const socketsToClose = new Set<Socket>();
    const server = createServer((socket) => {
      socketsToClose.add(socket);
      socket.on("close", () => socketsToClose.delete(socket));
      let handshakeDone = false;
      let buf = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (!handshakeDone) {
          const end = buf.indexOf("\r\n\r\n");
          if (end < 0) { return; }
          const headerText = buf.subarray(0, end).toString("utf8");
          const match = /Sec-WebSocket-Key:\s*([^\r\n]+)/i.exec(headerText);
          if (!match) { socket.destroy(); return; }
          const accept = createHash("sha1")
            .update(`${match[1]!.trim()}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest("base64");
          socket.write(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
          );
          handshakeDone = true;
          buf = buf.subarray(end + 4);
        }
        // Decode single masked client binary frame and echo unmasked binary frame back.
        while (buf.length >= 2) {
          const opcode = buf[0]! & 0x0f;
          const masked = (buf[1]! & 0x80) !== 0;
          let len = buf[1]! & 0x7f;
          let pos = 2;
          if (len === 126) {
            if (buf.length < 4) { return; }
            len = buf.readUInt16BE(2);
            pos = 4;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.length < pos + maskLen + len) { return; }
          const mask = masked ? buf.subarray(pos, pos + 4) : null;
          const payload = Buffer.from(buf.subarray(pos + maskLen, pos + maskLen + len));
          if (mask) {
            for (let i = 0; i < payload.length; i += 1) {
              payload[i] = payload[i]! ^ mask[i % 4]!;
            }
          }
          buf = buf.subarray(pos + maskLen + len);
          if (opcode === 0x8) {
            socket.end(Buffer.from([0x88, 0x00]));
            return;
          }
          if (opcode === 0x2) {
            const replyHeader = payload.length < 126
              ? Buffer.from([0x82, payload.length])
              : Buffer.from([0x82, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
            socket.write(Buffer.concat([replyHeader, payload]));
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    let transport: BrowserMultiplayerTransport | undefined;
    try {
      const echoed = new Promise<Uint8Array>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Loopback WS echo timed out")), 5000);
        transport = new BrowserMultiplayerTransport({
          endpoint: `ws://127.0.0.1:${port}/match`,
          autoReconnect: false,
          onOpen: () => {
            const out = [NGMP_PING_FIXTURE.slice().buffer];
            transport!.flushOutbound(() => out.shift() ?? null);
          },
          onPacket: (bytes) => {
            clearTimeout(timer);
            resolve(bytes.slice());
          },
          onError: (err) => {
            clearTimeout(timer);
            reject(err);
          }
        });
        transport.connect();
      });

      const received = await echoed;
      expect(received).toEqual(NGMP_PING_FIXTURE);
    } finally {
      transport?.close();
      for (const s of socketsToClose) { s.destroy(); }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("NativeWasmDispatcher and NativeBrowserSession multiplayer wiring", () => {
  it("dispatches multiplayer C ABI calls cleanly through NativeWasmDispatcher", () => {
    const heap = new Uint8Array(65536);
    let bump = 1024;
    let respPtr = 0;
    let respLen = 0;
    let framePtr = 0;
    let frameLen = 0;
    let frameSeq = 0;
    let pktPtr = 0;
    let pktLen = 0;
    const pushed: Uint8Array[] = [];
    const outbound: Uint8Array[] = [];
    const diagJson = new TextEncoder().encode(JSON.stringify(sampleDiagnostics()));

    const allocCopy = (bytes: Uint8Array): number => {
      const ptr = bump;
      bump += bytes.byteLength + 16;
      heap.set(bytes, ptr);
      return ptr;
    };

    const mod: NativeWasmModule = {
      get HEAPU8() { return heap; },
      _malloc: (bytes) => { const p = bump; bump += bytes + 16; return p; },
      _free: () => {},
      _ng_create: () => 1,
      _ng_dispatch: () => 0,
      _ng_response_pointer: () => respPtr,
      _ng_response_length: () => respLen,
      _ng_destroy: () => {},
      _ng_step_binary: () => 0,
      _ng_frame_binary: () => 0,
      _ng_binary_frame_pointer: () => framePtr,
      _ng_binary_frame_length: () => frameLen,
      _ng_binary_frame_seq: () => frameSeq,
      _ng_binary_error_pointer: () => 0,
      _ng_binary_error_length: () => 0,
      _ng_push_packet: (_ctx, ptr, len) => { pushed.push(heap.slice(ptr, ptr + len)); return 0; },
      _ng_pop_packet: () => {
        const next = outbound.shift();
        if (!next) { pktPtr = 0; pktLen = 0; return 0; }
        pktPtr = allocCopy(next);
        pktLen = next.byteLength;
        return 1;
      },
      _ng_packet_pointer: () => pktPtr,
      _ng_packet_length: () => pktLen,
      _ng_mp_connect: () => { outbound.push(NGMP_PING_FIXTURE); return 0; },
      _ng_mp_disconnect: () => 0,
      _ng_mp_poll: () => {
        frameSeq += 1;
        const bin = buildMinimalBinaryFrame(frameSeq, 42);
        framePtr = allocCopy(bin);
        frameLen = bin.byteLength;
        return 0;
      },
      _ng_mp_submit_input: () => {
        frameSeq += 1;
        const bin = buildMinimalBinaryFrame(frameSeq, 43);
        framePtr = allocCopy(bin);
        frameLen = bin.byteLength;
        return 0;
      },
      _ng_mp_suspend: () => 0,
      _ng_mp_resume: () => 0,
      _ng_mp_diagnostics: () => {
        respPtr = allocCopy(diagJson);
        respLen = diagJson.byteLength;
        return 0;
      },
      FS: { mkdirTree() {}, writeFile() {}, unlink() {} }
    };

    const dispatcher = new NativeWasmDispatcher(mod);
    expect(dispatcher.supportsMultiplayer()).toBe(true);
    dispatcher.mpConnect({ sessionId: "browser", nowMs: 1000 });
    const popped = dispatcher.popPacket();
    expect(popped).not.toBeNull();
    expect(new Uint8Array(popped!)).toEqual(NGMP_PING_FIXTURE);

    dispatcher.pushPacket(NGMP_PING_FIXTURE);
    expect(pushed).toEqual([NGMP_PING_FIXTURE]);

    const pollRes = dispatcher.mpPoll(1017, 1 / 60, (len) => new ArrayBuffer(len));
    expect(pollRes.status).toBe("ok");
    if (pollRes.status === "ok" && !pollRes.visualSkipped) {
      expect(pollRes.header.tick).toBe(42);
    }

    const inputRes = dispatcher.mpSubmitInput(buildMinimalBinaryInput("browser"), 1034, 1 / 60, (len) => new ArrayBuffer(len));
    expect(inputRes.status).toBe("ok");

    dispatcher.mpSuspend(1050, false);
    dispatcher.mpResume(1060, false);
    const diag = dispatcher.mpDiagnostics(1060);
    expect(diag.connected).toBe(true);
    expect(diag.playerId).toBe(1);
    expect(diag.serverTick).toBe(42);
    expect(diag.downstreamBytesPerSec).toBe(24_800);
    dispatcher.mpDisconnect(1);
    dispatcher.close();
  });

  it("bridges multiplayer worker session messages cleanly and preserves offline static session", async () => {
    class MockMpWorker implements NativeBrowserWorkerTransport {
      readonly messages: unknown[] = [];
      private listener: ((event: MessageEvent<unknown>) => void) | undefined;
      postMessage(value: unknown): void {
        this.messages.push(value);
        const msg = value as Record<string, unknown>;
        if (msg.type === "initialize") {
          queueMicrotask(() => this.reply({ type: "ready", supportsBinary: true, supportsMultiplayer: true }));
        } else if (msg.type === "mpConnect") {
          queueMicrotask(() => this.reply({ type: "mpConnected", requestId: msg.requestId, diagnostics: sampleDiagnostics({ connectionState: "joining", connected: false, baselinesReceived: 0 }) }));
        } else if (msg.type === "mpPoll") {
          const frame = buildMinimalBinaryFrame(1, 42);
          queueMicrotask(() => this.reply({
            type: "binaryFrame", requestId: msg.requestId, frameSeq: 1,
            byteLength: frame.byteLength, buffer: frame.buffer, visualSkipped: false,
            diagnostics: sampleDiagnostics()
          }));
        } else if (msg.type === "mpSubmitInput") {
          const frame = buildMinimalBinaryFrame(2, 43);
          queueMicrotask(() => this.reply({
            type: "binaryFrame", requestId: msg.requestId, frameSeq: 2,
            byteLength: frame.byteLength, buffer: frame.buffer, visualSkipped: false,
            diagnostics: sampleDiagnostics({ serverTick: 43 })
          }));
        } else if (msg.type === "mpSuspend" || msg.type === "mpResume" || msg.type === "mpDisconnect") {
          const state = msg.type === "mpSuspend" ? "suspended" : msg.type === "mpDisconnect" ? "disconnected" : "joined";
          queueMicrotask(() => this.reply({
            type: "mpAck", requestId: msg.requestId,
            diagnostics: sampleDiagnostics({ connectionState: state, connected: state === "joined" })
          }));
        } else if (msg.type === "mpDiagnostics") {
          queueMicrotask(() => this.reply({ type: "mpDiagnostics", requestId: msg.requestId, diagnostics: sampleDiagnostics() }));
        }
      }
      terminate(): void {}
      addEventListener(type: string, listener: (event: MessageEvent<unknown>) => void): void {
        if (type === "message") { this.listener = listener; }
      }
      removeEventListener(): void { this.listener = undefined; }
      private reply(data: unknown): void { this.listener?.(new MessageEvent("message", { data })); }
    }

    const worker = new MockMpWorker();
    const session = await createNativeBrowserSession({
      workerUrl: "https://example.test/worker.js",
      moduleUrl: "https://example.test/native.mjs",
      wasmUrl: "https://example.test/native.wasm",
      createWorker: () => worker
    });
    expect(session.supportsBinary()).toBe(true);
    expect(session.supportsMultiplayer()).toBe(true);

    const connectDiag = await session.connectMultiplayer({ endpoint: "ws://127.0.0.1:9001/match", sessionId: "browser", nowMs: 1000 });
    expect(connectDiag.connectionState).toBe("joining");

    const pollReply = await session.pollMultiplayer(1017, 1 / 60);
    expect(pollReply.kind).toBe("frame");
    expect(pollReply.diagnostics.connected).toBe(true);
    expect(pollReply.diagnostics.playerId).toBe(1);

    const input = buildMinimalBinaryInput("browser");
    const inputReply = await session.submitMultiplayerInput(input.buffer, input.byteLength, 1034, 1 / 60);
    expect(inputReply.kind).toBe("frame");
    expect(inputReply.diagnostics.serverTick).toBe(43);

    expect((await session.suspendMultiplayer(1050, false)).connectionState).toBe("suspended");
    expect((await session.resumeMultiplayer(1060)).connectionState).toBe("joined");
    expect((await session.multiplayerDiagnostics(1060)).rttMs).toBe(18.5);
    expect((await session.disconnectMultiplayer()).connectionState).toBe("disconnected");
    await session.close();
  });

  it("exercises installNativeBrowserWorker multiplayer connect, packet pumping, input, suspend/resume, and disconnect end-to-end", async () => {
    const diagBytes = new TextEncoder().encode(JSON.stringify(sampleDiagnostics()));
    const frameBytes = buildMinimalBinaryFrame(1, 42);
    const origin = "https://example.test";
    const sockets: FakeWebSocket[] = [];

    const createMockModule = async (): Promise<NativeWasmModule> => {
      const heap = new Uint8Array(65536);
      let bump = 1024, respPtr = 0, respLen = 0, framePtr = 0, frameLen = 0, frameSeq = 0, pktPtr = 0, pktLen = 0;
      const outbound: Uint8Array[] = [];
      const inbound: Uint8Array[] = [];
      const alloc = (b: Uint8Array): number => { const p = bump; bump += b.byteLength + 16; heap.set(b, p); return p; };
      return {
        get HEAPU8() { return heap; },
        _malloc: (n) => { const p = bump; bump += n + 16; return p; },
        _free: () => {},
        _ng_create: () => 1,
        _ng_dispatch: () => 0,
        _ng_response_pointer: () => respPtr,
        _ng_response_length: () => respLen,
        _ng_destroy: () => {},
        _ng_step_binary: () => 0,
        _ng_frame_binary: () => 0,
        _ng_binary_frame_pointer: () => framePtr,
        _ng_binary_frame_length: () => frameLen,
        _ng_binary_frame_seq: () => frameSeq,
        _ng_binary_error_pointer: () => 0,
        _ng_binary_error_length: () => 0,
        _ng_push_packet: (_c, p, l) => { inbound.push(heap.slice(p, p + l)); return 0; },
        _ng_pop_packet: () => {
          const next = outbound.shift();
          if (!next) { pktPtr = 0; pktLen = 0; return 0; }
          pktPtr = alloc(next); pktLen = next.byteLength; return 1;
        },
        _ng_packet_pointer: () => pktPtr,
        _ng_packet_length: () => pktLen,
        _ng_mp_connect: () => { outbound.push(NGMP_PING_FIXTURE); return 0; },
        _ng_mp_disconnect: () => 0,
        _ng_mp_poll: () => {
          if (inbound.length === 0) { frameLen = 0; return 0; }
          frameSeq += 1;
          const copy = frameBytes.slice();
          new DataView(copy.buffer).setBigUint64(16, BigInt(frameSeq), true);
          framePtr = alloc(copy); frameLen = copy.byteLength; return 0;
        },
        _ng_mp_submit_input: () => {
          outbound.push(NGMP_PING_FIXTURE);
          frameSeq += 1;
          const copy = frameBytes.slice();
          new DataView(copy.buffer).setBigUint64(16, BigInt(frameSeq), true);
          framePtr = alloc(copy); frameLen = copy.byteLength; return 0;
        },
        _ng_mp_suspend: () => 0,
        _ng_mp_resume: () => { outbound.push(NGMP_PING_FIXTURE); return 0; },
        _ng_mp_diagnostics: () => { respPtr = alloc(diagBytes); respLen = diagBytes.byteLength; return 0; },
        FS: { mkdirTree() {}, writeFile() {}, unlink() {} }
      };
    };

    const prevLocation = globalThis.location;
    Object.defineProperty(globalThis, "location", { value: new URL(`${origin}/index.html`), configurable: true });
    try {
      let toWorker: ((event: MessageEvent<unknown>) => void) | undefined;
      let toMain: ((event: MessageEvent<unknown>) => void) | undefined;
      installNativeBrowserWorker(
        {
          postMessage(data: unknown) { queueMicrotask(() => toMain?.(new MessageEvent("message", { data }))); },
          addEventListener(_type, listener) { toWorker = listener; }
        },
        {
          importModule: async () => ({ default: createMockModule }),
          createWebSocket: (url) => {
            const ws = new FakeWebSocket(url);
            sockets.push(ws);
            queueMicrotask(() => ws.emitOpen());
            return ws;
          }
        }
      );

      const bridgeTransport: NativeBrowserWorkerTransport = {
        postMessage(data: unknown) { queueMicrotask(() => toWorker?.(new MessageEvent("message", { data }))); },
        terminate() {},
        addEventListener(type, listener) { if (type === "message") { toMain = listener; } },
        removeEventListener(type) { if (type === "message") { toMain = undefined; } }
      };

      const session = await createNativeBrowserSession({
        workerUrl: `${origin}/worker.js`,
        moduleUrl: `${origin}/mock-native.mjs`,
        wasmUrl: `${origin}/mock-native.wasm`,
        createWorker: () => bridgeTransport
      });

      expect(session.supportsMultiplayer()).toBe(true);
      await session.connectMultiplayer({ endpoint: "ws://127.0.0.1:9999/match", sessionId: "browser", nowMs: 1000 });
      expect(sockets).toHaveLength(1);
      // Initial outbound packet flushed automatically on WebSocket open.
      expect(sockets[0]!.sent).toHaveLength(1);
      expect(sockets[0]!.sent[0]).toEqual(NGMP_PING_FIXTURE);

      // Poll before any inbound server packet -> no_frame.
      const prePoll = await session.pollMultiplayer(1017, 1 / 60);
      expect(prePoll.kind).toBe("no_frame");

      // Server sends binary packet -> worker pushes to WASM -> poll emits NGBF frame!
      sockets[0]!.emitBinary(NGMP_PING_FIXTURE);
      const livePoll = await session.pollMultiplayer(1034, 1 / 60);
      expect(livePoll.kind).toBe("frame");
      if (livePoll.kind === "frame") {
        session.returnFrameBuffer(livePoll.buffer);
      }

      // Submit binary input -> immediately flushes outbound packet over WebSocket + emits frame.
      const binIn = buildMinimalBinaryInput("browser");
      const inReply = await session.submitMultiplayerInput(binIn.buffer, binIn.byteLength, 1050, 1 / 60);
      expect(inReply.kind).toBe("frame");
      expect(sockets[0]!.sent).toHaveLength(2);

      // Suspend + resume reuses open socket and sends baseline request packet.
      await session.suspendMultiplayer(1060, false);
      await session.resumeMultiplayer(1070);
      expect(sockets[0]!.sent).toHaveLength(3);

      await session.disconnectMultiplayer();
      expect(sockets[0]!.readyState).toBe(WS_READY_STATE.CLOSED);
      await session.close();
    } finally {
      Object.defineProperty(globalThis, "location", { value: prevLocation, configurable: true });
    }
  });

  it("recovers cleanly without fatal crash when an inbound burst exceeds WASM's 64-packet queue cap", async () => {
    const diagBytes = new TextEncoder().encode(JSON.stringify(sampleDiagnostics()));
    const frameBytes = buildMinimalBinaryFrame(1, 42);
    const origin = "https://example.test";
    const sockets: FakeWebSocket[] = [];
    const processedPacketTags: number[] = [];

    const createBoundedQueueMockModule = async (): Promise<NativeWasmModule> => {
      const heap = new Uint8Array(65536);
      let bump = 1024, respPtr = 0, respLen = 0, framePtr = 0, frameLen = 0, frameSeq = 0, pktPtr = 0, pktLen = 0;
      let errPtr = 0, errLen = 0;
      const outbound: Uint8Array[] = [];
      const wasmInbound: Uint8Array[] = [];
      const alloc = (b: Uint8Array): number => {
        if (bump + b.byteLength + 16 > heap.byteLength) { bump = 1024; }
        const p = bump; bump += b.byteLength + 16; heap.set(b, p); return p;
      };
      const queueFullErr = new TextEncoder().encode("Inbound packet queue budget exceeded");
      return {
        get HEAPU8() { return heap; },
        _malloc: (n) => {
          if (bump + n + 16 > heap.byteLength) { bump = 1024; }
          const p = bump; bump += n + 16; return p;
        },
        _free: () => {},
        _ng_create: () => 1,
        _ng_dispatch: () => 0,
        _ng_response_pointer: () => respPtr,
        _ng_response_length: () => respLen,
        _ng_destroy: () => {},
        _ng_step_binary: () => 0,
        _ng_frame_binary: () => 0,
        _ng_binary_frame_pointer: () => framePtr,
        _ng_binary_frame_length: () => frameLen,
        _ng_binary_frame_seq: () => frameSeq,
        _ng_binary_error_pointer: () => errPtr,
        _ng_binary_error_length: () => errLen,
        _ng_push_packet: (_c, p, l) => {
          if (wasmInbound.length >= 64) {
            errPtr = alloc(queueFullErr);
            errLen = queueFullErr.byteLength;
            return 1;
          }
          wasmInbound.push(heap.slice(p, p + l));
          return 0;
        },
        _ng_pop_packet: () => {
          const next = outbound.shift();
          if (!next) { pktPtr = 0; pktLen = 0; return 0; }
          pktPtr = alloc(next); pktLen = next.byteLength; return 1;
        },
        _ng_packet_pointer: () => pktPtr,
        _ng_packet_length: () => pktLen,
        _ng_mp_connect: () => { outbound.push(NGMP_PING_FIXTURE); return 0; },
        _ng_mp_disconnect: () => 0,
        _ng_mp_poll: () => {
          // Drain all queued WASM packets into processedPacketTags (simulating BrowserPacketTransport::poll).
          while (wasmInbound.length > 0) {
            const pkt = wasmInbound.shift()!;
            processedPacketTags.push(pkt[pkt.byteLength - 1]!);
          }
          frameSeq += 1;
          const copy = frameBytes.slice();
          new DataView(copy.buffer).setBigUint64(16, BigInt(frameSeq), true);
          framePtr = alloc(copy); frameLen = copy.byteLength; return 0;
        },
        _ng_mp_submit_input: () => {
          outbound.push(NGMP_PING_FIXTURE);
          frameSeq += 1;
          const copy = frameBytes.slice();
          new DataView(copy.buffer).setBigUint64(16, BigInt(frameSeq), true);
          framePtr = alloc(copy); frameLen = copy.byteLength; return 0;
        },
        _ng_mp_suspend: () => 0,
        _ng_mp_resume: () => 0,
        _ng_mp_diagnostics: () => { respPtr = alloc(diagBytes); respLen = diagBytes.byteLength; return 0; },
        FS: { mkdirTree() {}, writeFile() {}, unlink() {} }
      };
    };

    const prevLocation = globalThis.location;
    Object.defineProperty(globalThis, "location", { value: new URL(`${origin}/index.html`), configurable: true });
    try {
      let toWorker: ((event: MessageEvent<unknown>) => void) | undefined;
      let toMain: ((event: MessageEvent<unknown>) => void) | undefined;
      installNativeBrowserWorker(
        {
          postMessage(data: unknown) { queueMicrotask(() => toMain?.(new MessageEvent("message", { data }))); },
          addEventListener(_type, listener) { toWorker = listener; }
        },
        {
          importModule: async () => ({ default: createBoundedQueueMockModule }),
          createWebSocket: (url) => {
            const ws = new FakeWebSocket(url);
            sockets.push(ws);
            queueMicrotask(() => ws.emitOpen());
            return ws;
          }
        }
      );

      const bridgeTransport: NativeBrowserWorkerTransport = {
        postMessage(data: unknown) { queueMicrotask(() => toWorker?.(new MessageEvent("message", { data }))); },
        terminate() {},
        addEventListener(type, listener) { if (type === "message") { toMain = listener; } },
        removeEventListener(type) { if (type === "message") { toMain = undefined; } }
      };

      const session = await createNativeBrowserSession({
        workerUrl: `${origin}/worker.js`,
        moduleUrl: `${origin}/mock-native.mjs`,
        wasmUrl: `${origin}/mock-native.wasm`,
        createWorker: () => bridgeTransport
      });

      await session.connectMultiplayer({ endpoint: "ws://127.0.0.1:9999/match", sessionId: "browser", nowMs: 1000 });
      expect(sockets).toHaveLength(1);

      // Deliver a burst of 70 tagged packets (>64 WASM cap): 64 enter WASM, 6 buffer in transport.
      for (let i = 0; i < 70; i += 1) {
        const pkt = NGMP_PING_FIXTURE.slice();
        pkt[pkt.byteLength - 1] = i;
        sockets[0]!.emitBinary(pkt);
      }

      // Calling submitMultiplayerInput while WASM's inbound queue is full must NOT crash the worker.
      const binIn = buildMinimalBinaryInput("browser");
      const inReply = await session.submitMultiplayerInput(binIn.buffer, binIn.byteLength, 1017, 1 / 60);
      expect(inReply.kind).toBe("frame");
      if (inReply.kind === "frame") { session.returnFrameBuffer(inReply.buffer); }

      // Next mpPoll drains the initial 64 packets, then drains and polls the 6 overflow packets in FIFO order!
      const pollReply = await session.pollMultiplayer(1034, 1 / 60);
      expect(pollReply.kind).toBe("frame");
      if (pollReply.kind === "frame") { session.returnFrameBuffer(pollReply.buffer); }

      expect(processedPacketTags).toHaveLength(70);
      expect(processedPacketTags).toEqual(Array.from({ length: 70 }, (_, idx) => idx));

      await session.disconnectMultiplayer();
      await session.close();
    } finally {
      Object.defineProperty(globalThis, "location", { value: prevLocation, configurable: true });
    }
  });

  it("A3-F2 & A3-F3: enforces strict FIFO when inboundQueue is non-empty and clears queued packets on reconnect", async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeWebSocket[] = [];
      const delivered: number[] = [];
      let wasmBytesUsed = 0;
      const wasmByteLimit = 256;
      const transport = new BrowserMultiplayerTransport({
        endpoint: "ws://127.0.0.1:9001/match",
        reconnectBaseMs: 100,
        reconnectGraceMs: 2000,
        createWebSocket: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        onPacket: (bytes) => {
          if (wasmBytesUsed + bytes.byteLength > wasmByteLimit) {
            throw new Error("queue_full");
          }
          wasmBytesUsed += bytes.byteLength;
          delivered.push(bytes[0]!);
        }
      });

      transport.connect();
      sockets[0]!.emitOpen();

      // Fill 200 of 256 bytes with packets 1 and 2 (100 bytes each).
      const p1 = new Uint8Array(100).fill(1);
      const p2 = new Uint8Array(100).fill(2);
      const p3Big = new Uint8Array(80).fill(3); // Fails direct push (200+80 > 256) -> enters inboundQueue
      const p4Small = new Uint8Array(20).fill(4); // Would fit in remaining 56 bytes, MUST NOT overtake p3!
      sockets[0]!.emitBinary(p1);
      sockets[0]!.emitBinary(p2);
      sockets[0]!.emitBinary(p3Big);
      sockets[0]!.emitBinary(p4Small);

      expect(delivered).toEqual([1, 2]);
      expect(transport.stats().inboundQueuedPackets).toBe(2);

      // Draining yields strict FIFO: 3 then 4.
      wasmBytesUsed = 0;
      transport.drainInbound((pkt) => delivered.push(pkt[0]!));
      expect(delivered).toEqual([1, 2, 3, 4]);

      // A3-F3: overflow packets from connection A are cleared on unexpected close / reconnect.
      wasmBytesUsed = 256;
      sockets[0]!.emitBinary(new Uint8Array(32).fill(99));
      expect(transport.stats().inboundQueuedPackets).toBe(1);
      sockets[0]!.emitUnexpectedClose(1006, "drop");
      expect(transport.stats().inboundQueuedPackets).toBe(0);

      await vi.advanceTimersByTimeAsync(100);
      expect(sockets).toHaveLength(2);
      sockets[1]!.emitOpen();
      const postReconnect: number[] = [];
      transport.drainInbound((pkt) => postReconnect.push(pkt[0]!));
      expect(postReconnect).toEqual([]);
      transport.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("A3-F6, A3-F9, A3-F10: keeps suspension authoritative, enforces reconnect grace deadline, and uses valid browser close codes", async () => {
    vi.useFakeTimers();
    try {
      let clockMs = 0;
      const sockets: FakeWebSocket[] = [];
      const opens: boolean[] = [];
      const errors: string[] = [];

      const transport = new BrowserMultiplayerTransport({
        endpoint: "ws://127.0.0.1:9001/match",
        reconnectBaseMs: 250,
        reconnectMaxMs: 4000,
        reconnectGraceMs: 1000,
        now: () => clockMs,
        createWebSocket: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        onOpen: (isReconnect) => opens.push(isReconnect),
        onError: (err) => errors.push(err.message)
      });

      // A3-F6 Case 1: Connecting reconnect socket opens while suspended -> suspension stays authoritative.
      transport.connect();
      sockets[0]!.emitOpen();
      sockets[0]!.emitUnexpectedClose(1006, "drop");
      clockMs += 250;
      await vi.advanceTimersByTimeAsync(250);
      expect(sockets).toHaveLength(2); // CONNECTING
      transport.suspend(false);
      expect(transport.currentState).toBe("suspended");
      sockets[1]!.emitOpen();
      expect(transport.currentState).toBe("suspended");
      expect(opens).toEqual([false]); // onOpen did NOT fire while suspended

      // Resume delivers the pending reconnect open notification cleanly.
      expect(transport.resume()).toBe(false);
      expect(transport.currentState).toBe("open");
      expect(opens).toEqual([false, true]);

      // A3-F6 Case 2: Resume while CONNECTING reuses the existing connecting socket (no orphan!).
      sockets[1]!.emitUnexpectedClose(1006, "drop2");
      clockMs += 250;
      await vi.advanceTimersByTimeAsync(250);
      expect(sockets).toHaveLength(3); // CONNECTING
      transport.suspend(false);
      expect(transport.resume()).toBe(false);
      expect(sockets).toHaveLength(3); // Reused socket #3 instead of spawning an orphaned #4!

      // A3-F10: Reconnect grace deadline (1000ms) prevents attempts beyond deadline.
      sockets[2]!.emitOpen();
      const beforeDropCount = sockets.length;
      sockets[2]!.emitUnexpectedClose(1006, "drop3"); // t=clockMs (elapsed 0) -> schedules +250ms
      clockMs += 250;
      await vi.advanceTimersByTimeAsync(250); // t+250 -> opens attempt 1
      expect(sockets.length).toBe(beforeDropCount + 1);
      sockets[sockets.length - 1]!.emitUnexpectedClose(1006, "fail1"); // schedules +500ms -> t+750
      clockMs += 500;
      await vi.advanceTimersByTimeAsync(500); // t+750 -> opens attempt 2
      expect(sockets.length).toBe(beforeDropCount + 2);
      sockets[sockets.length - 1]!.emitUnexpectedClose(1006, "fail2"); // raw 1000ms capped to remaining 250ms -> t+1000
      clockMs += 250;
      await vi.advanceTimersByTimeAsync(250); // t+1000 -> deadline reached, NO 3rd socket!
      expect(sockets.length).toBe(beforeDropCount + 2);
      expect(errors.some((e) => /grace period expired/i.test(e))).toBe(true);

      // A3-F9: Passing an invalid close code (1011/1006) normalizes to a valid browser code (1000) and still closes!
      const strictSockets: Array<FakeWebSocket & { throwOnInvalidCode?: boolean }> = [];
      const transport2 = new BrowserMultiplayerTransport({
        endpoint: "ws://127.0.0.1:9001/match",
        autoReconnect: false,
        createWebSocket: (url) => {
          const ws = new FakeWebSocket(url);
          const origClose = ws.close.bind(ws);
          ws.close = (code?: number, reason?: string) => {
            if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
              throw new Error("InvalidAccessError: invalid close code");
            }
            origClose(code, reason);
          };
          strictSockets.push(ws);
          return ws;
        }
      });
      transport2.connect();
      strictSockets[0]!.emitOpen();
      transport2.close(1011, "invalid_code_test");
      expect(strictSockets[0]!.readyState).toBe(WS_READY_STATE.CLOSED);
      expect(strictSockets[0]!.closedCode).toBe(1000);
      transport.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("A3-F1, A3-F4, A3-F7, A3-F8, A3-F11, A3-F15, A3-F16: protects worker events, packet backpressure, reconnects, queue accounting, and buffer pool leases", async () => {
    // A3-F16: BinaryFrameBufferPool rejects duplicate returns and unknown buffers without corrupting inFlight.
    const pool = new BinaryFrameBufferPool(2, 1024);
    const leaseA = pool.acquireLease(512)!;
    const leaseB = pool.acquireLease(512)!;
    expect(pool.inFlight).toBe(2);
    expect(pool.release(new ArrayBuffer(512))).toBe(false); // unknown buffer rejected
    expect(pool.inFlight).toBe(2);
    expect(pool.release(leaseA.buffer)).toBe(true);
    expect(pool.inFlight).toBe(1);
    expect(pool.release(leaseA.buffer)).toBe(false); // duplicate rejected
    expect(pool.release(leaseA.buffer, leaseA.leaseId)).toBe(false); // duplicate leaseId rejected
    expect(pool.inFlight).toBe(1);
    expect(pool.availableCount).toBe(1);
    const leaseC = pool.acquireLease(512)!;
    expect(leaseC.buffer).toBe(leaseA.buffer);
    expect(pool.acquireLease(512)).toBeNull(); // still at maxBuffers=2 because leaseB is in-flight!
    expect(pool.release(leaseB.buffer, leaseB.leaseId)).toBe(true);
    expect(pool.release(leaseC.buffer, leaseC.leaseId)).toBe(true);
    expect(pool.inFlight).toBe(0);

    // A3-F11: hasSkippedFrameSideEffects detects Particles and Music sections.
    const baseFrame = buildMinimalBinaryFrame(1, 1);
    const particleFrame = baseFrame.slice();
    const pView = new DataView(particleFrame.buffer);
    // Patch Particles section count = 1, offset/length = 0/0? Build valid header summary directly.
    const baseHeader = inspectBinaryFrameHeader(baseFrame);
    expect(hasSkippedFrameSideEffects(baseHeader, 1)).toBe(false);
    const withParticles = {
      ...baseHeader,
      sections: baseHeader.sections.map((sec, idx) =>
        idx === NATIVE_BINARY_SECTION.Particles ? { ...sec, count: 1 } : sec
      )
    };
    const withMusic = {
      ...baseHeader,
      sections: baseHeader.sections.map((sec, idx) =>
        idx === NATIVE_BINARY_SECTION.Music ? { ...sec, count: 1 } : sec
      )
    };
    expect(hasSkippedFrameSideEffects(withParticles, 1)).toBe(true);
    expect(hasSkippedFrameSideEffects(withMusic, 1)).toBe(true);
    void pView;

    // Build an in-memory worker harness to test A3-F1, A3-F4, A3-F7, A3-F8, A3-F15.
    const origin = "http://localhost:4173";
    const sockets: FakeWebSocket[] = [];
    let connected = false;
    let mpActive = false;
    let failNextResume = false;
    let failNextSocketOpen = false;
    let emitEventOnPoll = false;
    let pollCalls = 0;

    const createHarnessModule = async (): Promise<NativeWasmModule> => {
      const heap = new Uint8Array(1024 * 1024);
      let bump = 4096;
      let respPtr = 0;
      let respLen = 0;
      let framePtr = 0;
      let frameLen = 0;
      let frameSeq = 0;
      let errPtr = 0;
      let errLen = 0;
      const wasmInbound: Uint8Array[] = [];
      const queueFullErr = new TextEncoder().encode("Inbound packet queue budget exceeded");
      const resumeErr = new TextEncoder().encode("Failed to enqueue NGMP reconnect JoinRequest packet");

      const alloc = (bytes: Uint8Array): number => {
        if (bump + bytes.byteLength + 16 > heap.byteLength) { bump = 4096; }
        const p = bump;
        heap.set(bytes, p);
        bump += bytes.byteLength + 16;
        return p;
      };

      const buildEventFrame = (seq: number, withEvent: boolean): Uint8Array => {
        const sBytes = new TextEncoder().encode("playground");
        const strIdx = new Uint8Array(8);
        new DataView(strIdx.buffer).setUint32(0, 0, true);
        new DataView(strIdx.buffer).setUint32(4, sBytes.byteLength, true);
        const evBytes = withEvent ? new Uint8Array(40) : new Uint8Array(0);
        if (withEvent) {
          const evView = new DataView(evBytes.buffer);
          evView.setUint32(0, 1, true); // emit
          evView.setUint32(4, 0, true);
          evView.setUint32(8, 0, true); // name = "playground"
        }
        const sections: Array<{ bytes: Uint8Array; stride: number; count: number }> = [
          { bytes: strIdx, stride: 8, count: 1 },
          { bytes: sBytes, stride: 1, count: sBytes.byteLength },
          { bytes: new Uint8Array(0), stride: 0, count: 0 },
          { bytes: new Uint8Array(0), stride: 16, count: 0 },
          { bytes: new Uint8Array(0), stride: 88, count: 0 },
          { bytes: new Uint8Array(0), stride: 184, count: 0 },
          { bytes: new Uint8Array(0), stride: 0, count: 0 },
          { bytes: new Uint8Array(0), stride: 168, count: 0 },
          { bytes: new Uint8Array(0), stride: 56, count: 0 },
          { bytes: evBytes, stride: 40, count: withEvent ? 1 : 0 },
          { bytes: new Uint8Array(0), stride: 80, count: 0 },
          { bytes: new Uint8Array(0), stride: 80, count: 0 },
          { bytes: new Uint8Array(0), stride: 0, count: 0 },
          { bytes: new Uint8Array(0), stride: 72, count: 0 },
          { bytes: new Uint8Array(0), stride: 24, count: 0 }
        ];
        let offset = NATIVE_BINARY_FRAME_HEADER_BYTES;
        const descriptors = sections.map((sec) => {
          if (sec.bytes.byteLength > 0) { offset += (8 - (offset % 8)) % 8; }
          const d = { offset, length: sec.bytes.byteLength, stride: sec.stride, count: sec.count };
          offset += sec.bytes.byteLength;
          return d;
        });
        const out = new Uint8Array(offset);
        const view = new DataView(out.buffer);
        view.setUint32(0, NATIVE_BINARY_FRAME_MAGIC, true);
        view.setUint32(4, NATIVE_BINARY_FRAME_VERSION, true);
        view.setUint32(8, 3, true);
        view.setUint32(12, 0, true);
        view.setBigUint64(16, BigInt(seq), true);
        view.setBigUint64(24, BigInt(seq), true);
        view.setBigUint64(32, 1n, true);
        view.setFloat64(40, 0, true);
        view.setFloat64(48, 100, true);
        view.setUint32(56, 0, true);
        view.setUint32(60, offset, true);
        for (let i = 0; i < NATIVE_BINARY_SECTION_COUNT; i += 1) {
          const d = descriptors[i]!;
          const base = 64 + i * 16;
          view.setUint32(base, d.offset, true);
          view.setUint32(base + 4, d.length, true);
          view.setUint32(base + 8, d.stride, true);
          view.setUint32(base + 12, d.count, true);
          if (d.length > 0) { out.set(sections[i]!.bytes, d.offset); }
        }
        return out;
      };

      return {
        get HEAPU8() { return heap; },
        _malloc: (bytes) => { const p = bump; bump += bytes + 16; return p; },
        _free: () => {},
        _ng_create: () => 1,
        _ng_dispatch: () => 0,
        _ng_response_pointer: () => respPtr,
        _ng_response_length: () => respLen,
        _ng_destroy: () => {},
        _ng_step_binary: () => 0,
        _ng_frame_binary: () => 0,
        _ng_binary_frame_pointer: () => framePtr,
        _ng_binary_frame_length: () => frameLen,
        _ng_binary_frame_seq: () => frameSeq,
        _ng_binary_error_pointer: () => errPtr,
        _ng_binary_error_length: () => errLen,
        _ng_push_packet: (_c, p, l) => {
          if (wasmInbound.length >= 64) {
            errPtr = alloc(queueFullErr);
            errLen = queueFullErr.byteLength;
            return 1;
          }
          wasmInbound.push(heap.slice(p, p + l));
          return 0;
        },
        _ng_pop_packet: () => 0,
        _ng_packet_pointer: () => 0,
        _ng_packet_length: () => 0,
        _ng_mp_connect: () => { connected = true; mpActive = true; return 0; },
        _ng_mp_disconnect: (_c, reason) => {
          connected = false;
          if (reason === 1) { mpActive = false; }
          return 0;
        },
        _ng_mp_poll: () => {
          pollCalls += 1;
          wasmInbound.length = 0;
          frameSeq += 1;
          const withEv = emitEventOnPoll;
          emitEventOnPoll = false;
          const bytes = buildEventFrame(frameSeq, withEv);
          framePtr = alloc(bytes);
          frameLen = bytes.byteLength;
          return 0;
        },
        _ng_mp_submit_input: () => 0,
        _ng_mp_suspend: () => { connected = false; return 0; },
        _ng_mp_resume: () => {
          if (failNextResume) {
            failNextResume = false;
            errPtr = alloc(resumeErr);
            errLen = resumeErr.byteLength;
            return 1;
          }
          connected = true;
          return 0;
        },
        _ng_mp_diagnostics: () => {
          const d = new TextEncoder().encode(JSON.stringify(sampleDiagnostics({
            active: mpActive,
            connected,
            connectionState: connected ? "joined" : "disconnected"
          })));
          respPtr = alloc(d);
          respLen = d.byteLength;
          return 0;
        },
        FS: { mkdirTree() {}, writeFile() {}, unlink() {} }
      };
    };

    const prevLocation = globalThis.location;
    Object.defineProperty(globalThis, "location", { value: new URL(`${origin}/index.html`), configurable: true });
    try {
      let toWorker: ((event: MessageEvent<unknown>) => void) | undefined;
      let toMain: ((event: MessageEvent<unknown>) => void) | undefined;
      installNativeBrowserWorker(
        {
          postMessage(data: unknown) { queueMicrotask(() => toMain?.(new MessageEvent("message", { data }))); },
          addEventListener(_type, listener) { toWorker = listener; }
        },
        {
          importModule: async () => ({ default: createHarnessModule }),
          createWebSocket: (url) => {
            const ws = new FakeWebSocket(url);
            sockets.push(ws);
            if (failNextSocketOpen) {
              failNextSocketOpen = false;
              queueMicrotask(() => ws.emitUnexpectedClose(1006, "connect_refused"));
            } else {
              queueMicrotask(() => ws.emitOpen());
            }
            return ws;
          }
        }
      );

      const bridgeTransport: NativeBrowserWorkerTransport = {
        postMessage(data: unknown) { queueMicrotask(() => toWorker?.(new MessageEvent("message", { data }))); },
        terminate() {},
        addEventListener(type, listener) { if (type === "message") { toMain = listener; } },
        removeEventListener(type) { if (type === "message") { toMain = undefined; } }
      };

      const session = await createNativeBrowserSession({
        workerUrl: `${origin}/worker.js`,
        moduleUrl: `${origin}/mock-native.mjs`,
        wasmUrl: `${origin}/mock-native.wasm`,
        maxQueuedBytes: 1024,
        createWorker: () => bridgeTransport
      });

      // A3-F15: Backing ArrayBuffer.byteLength (8192 > maxQueuedBytes 1024) is rejected even when byteLength=1!
      const hugeBacking = new ArrayBuffer(8192);
      await expect(session.pushPacket(hugeBacking, 1)).rejects.toMatchObject({ code: "backpressure" });

      // A3-F4: 65th pushPacket rejects with backpressure WITHOUT killing the worker session.
      for (let i = 0; i < 64; i += 1) {
        await session.pushPacket(NGMP_PING_FIXTURE.slice().buffer);
      }
      await expect(session.pushPacket(NGMP_PING_FIXTURE.slice().buffer)).rejects.toBeInstanceOf(NativeBrowserSessionError);
      await expect(session.pushPacket(NGMP_PING_FIXTURE.slice().buffer)).rejects.toMatchObject({ code: "backpressure" });

      // Worker is STILL alive and can connect multiplayer!
      const diagA = await session.connectMultiplayer({ endpoint: "ws://127.0.0.1:9999/a", nowMs: 1000, autoReconnect: false });
      expect(diagA.connected).toBe(true);

      // A3-F1: Overflow poll preserves the first frame when it carries events (does NOT overwrite with a 2nd poll).
      for (let i = 0; i < 65; i += 1) {
        sockets[sockets.length - 1]!.emitBinary(NGMP_PING_FIXTURE.slice());
      }
      emitEventOnPoll = true;
      pollCalls = 0;
      const evReply = await session.pollMultiplayer(1017, 1 / 60);
      expect(pollCalls).toBe(1); // Did NOT discard frame 1 by issuing a second mpPoll
      expect(evReply.kind).toBe("frame");
      if (evReply.kind === "frame") {
        const hdr = inspectBinaryFrameHeader(new Uint8Array(evReply.buffer, 0, evReply.byteLength));
        expect(hdr.sections[NATIVE_BINARY_SECTION.Events]!.count).toBe(1);
        session.returnFrameBuffer(evReply.buffer);
      }

      // A3-F8: Failed native resume rejects resumeMultiplayer and closes the failed replacement socket!
      await session.suspendMultiplayer(1034, true);
      failNextResume = true;
      await expect(session.resumeMultiplayer(1050)).rejects.toThrow(/reconnect JoinRequest/i);
      expect(sockets[sockets.length - 1]!.readyState).toBe(WS_READY_STATE.CLOSED);

      // A3-F7: Failed replacement connectMultiplayer leaves WASM disconnected (not still connected to A).
      failNextSocketOpen = true;
      await expect(
        session.connectMultiplayer({ endpoint: "ws://127.0.0.1:9999/b", nowMs: 1100, autoReconnect: false })
      ).rejects.toThrow();
      const postFailDiag = await session.multiplayerDiagnostics(1100);
      expect(postFailDiag.active).toBe(false);
      expect(postFailDiag.connected).toBe(false);

      await session.close();
    } finally {
      Object.defineProperty(globalThis, "location", { value: prevLocation, configurable: true });
    }
  });
});
