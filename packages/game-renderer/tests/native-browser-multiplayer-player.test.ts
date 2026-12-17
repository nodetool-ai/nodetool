// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  nativeFrame3D,
  type NativeFrame,
  type NativeGame3dDocument,
  type NativeRuntimeRequest
} from "@nodetool-ai/protocol/native-game";
import {
  NATIVE_BINARY_FRAME_HEADER_BYTES,
  NATIVE_BINARY_FRAME_MAGIC,
  NATIVE_BINARY_FRAME_VERSION,
  NATIVE_BINARY_SECTION_COUNT,
  type NativeBinaryFrameReply,
  type NativeMultiplayerDiagnostics,
  type NativeMultiplayerFrameReply
} from "@nodetool-ai/game-runtime/native-browser";
import { nativePlayerStartupDocument } from "./fixtures/nativePlayerStartup.js";

const doubles = vi.hoisted(() => ({ factory: vi.fn(), session: vi.fn() }));
vi.mock("../src/native-cpp/renderer3d.js", () => ({ createNativeRenderer3D: doubles.factory }));
vi.mock("@nodetool-ai/game-runtime/native-browser", async (original) => ({
  ...await original<typeof import("@nodetool-ai/game-runtime/native-browser")>(),
  createNativeBrowserSession: doubles.session,
  createNativeIndexedDbSaveStorage: async () => ({ close() {}, async read() { return null; }, async write() {} }),
  attachNativeBrowserInput: () => ({ releaseAll() {}, pollGamepads() {}, dispose() {} })
}));
vi.mock("../src/native-cpp/audio.js", () => ({ createNativeAudio: async () => ({
  consume() {}, async unlock() {}, async suspend() {}, async resume() {}, async dispose() {}
}) }));

import { startNativeBrowserPlayer } from "../src/native-cpp/player.js";

function buildMinimal3DBinaryFrame(frameSeq: number, tick: number, sceneId: string): Uint8Array {
  const sBytes = new TextEncoder().encode(sceneId);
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

function makeDiagnostics(overrides: Partial<NativeMultiplayerDiagnostics> = {}): NativeMultiplayerDiagnostics {
  return {
    active: true,
    connected: true,
    connectionState: "joined",
    playerId: 2,
    spawnSlot: 1,
    matchEpoch: 1,
    serverTick: 120,
    snapshotId: 40,
    sceneId: "scene",
    controlledEntityId: "player_2",
    rttMs: 24.5,
    jitterMs: 3.0,
    correctionMeters: 0.018,
    maxCorrectionMeters: 0.05,
    p95CorrectionMeters: 0.03,
    downstreamBytesPerSec: 27_400,
    upstreamBytesPerSec: 3_100,
    bytesReceived: 110_000,
    bytesSent: 15_000,
    packetsReceived: 80,
    packetsSent: 90,
    baselinesReceived: 1,
    deltasReceived: 79,
    baselineRequestsSent: 0,
    lastInputSeqSent: 90,
    lastAckedInputSeq: 88,
    inboundQueueDepth: 0,
    outboundQueueDepth: 0,
    rejectReason: null,
    lastError: "",
    ...overrides
  };
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("startNativeBrowserPlayer online multiplayer wiring & offline static parity", () => {
  it("connects to multiplayerEndpoint, exposes live diagnostics, handles suspend/resume, and recycles binary frame buffers", async () => {
    const game: NativeGame3dDocument = nativePlayerStartupDocument();
    const scene = game.scenes[0]!;
    const operations: string[] = [];
    const returnedBuffers: ArrayBuffer[] = [];
    const observedDiagnostics: NativeMultiplayerDiagnostics[] = [];
    const renderedTicks: number[] = [];
    let connectCalledWith: unknown = null;
    let suspendCalls = 0;
    let resumeCalls = 0;
    let disconnectCalls = 0;
    let seq = 0;

    doubles.factory.mockResolvedValue({
      render: (frame: NativeFrame) => { renderedTicks.push(frame.tick); },
      resize() {},
      dispose() {}
    });

    doubles.session.mockResolvedValue({
      supportsBinary: () => true,
      supportsMultiplayer: () => true,
      async request(req: NativeRuntimeRequest) {
        operations.push(req.operation);
        return { status: "ok", result: {} };
      },
      async frameBinary(): Promise<NativeBinaryFrameReply> {
        throw new Error("Offline frameBinary should not be called in multiplayer mode");
      },
      async stepBinary(): Promise<NativeBinaryFrameReply> {
        throw new Error("Offline stepBinary should not be called in multiplayer mode");
      },
      returnFrameBuffer(buf: ArrayBuffer) { returnedBuffers.push(buf); },
      async pushPacket() {},
      async popPacket() { return null; },
      async connectMultiplayer(opts: unknown) {
        connectCalledWith = opts;
        return makeDiagnostics({ connected: false, connectionState: "joining", baselinesReceived: 0 });
      },
      async pollMultiplayer(): Promise<NativeMultiplayerFrameReply> {
        seq += 1;
        const raw = buildMinimal3DBinaryFrame(seq, 120 + seq, scene.id);
        return {
          kind: "frame",
          frameSeq: seq,
          byteLength: raw.byteLength,
          buffer: raw.buffer,
          diagnostics: makeDiagnostics({ serverTick: 120 + seq, sceneId: scene.id })
        };
      },
      async submitMultiplayerInput(): Promise<NativeMultiplayerFrameReply> {
        seq += 1;
        const raw = buildMinimal3DBinaryFrame(seq, 120 + seq, scene.id);
        return {
          kind: "frame",
          frameSeq: seq,
          byteLength: raw.byteLength,
          buffer: raw.buffer,
          diagnostics: makeDiagnostics({ serverTick: 120 + seq, sceneId: scene.id })
        };
      },
      async suspendMultiplayer() {
        suspendCalls += 1;
        return makeDiagnostics({ connected: false, connectionState: "suspended" });
      },
      async resumeMultiplayer() {
        resumeCalls += 1;
        return makeDiagnostics({ connected: true, connectionState: "joined" });
      },
      async multiplayerDiagnostics() { return makeDiagnostics(); },
      async disconnectMultiplayer() {
        disconnectCalls += 1;
        return makeDiagnostics({ connected: false, connectionState: "disconnected" });
      },
      async releaseAssets() {},
      async close() {},
      metrics: () => null
    });

    const rafs: FrameRequestCallback[] = [];
    vi.stubGlobal("fetch", async () => ({ ok: true, async json() { return game; } }));
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafs.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

    const canvas = document.createElement("canvas");
    const hud = document.createElement("div");
    const status = document.createElement("div");

    const player = await startNativeBrowserPlayer({
      canvas,
      hud,
      status,
      baseUrl: "http://localhost/online-export/",
      multiplayerEndpoint: "ws://127.0.0.1:9001/match",
      onMultiplayerDiagnostics: (d) => observedDiagnostics.push(d)
    });

    try {
      expect(player.multiplayerEndpoint).toBe("ws://127.0.0.1:9001/match");
      expect(operations).toEqual(["open"]); // Local "start" is NOT called in multiplayer mode.
      expect(connectCalledWith).toMatchObject({ endpoint: "ws://127.0.0.1:9001/match", sessionId: "browser" });

      // Live diagnostics exposed via API, callback, and canvas dataset.
      const diag = player.multiplayerDiagnostics();
      expect(diag).not.toBeNull();
      expect(diag!.connected).toBe(true);
      expect(diag!.playerId).toBe(2);
      expect(diag!.rttMs).toBe(24.5);
      expect(diag!.serverTick).toBe(121);
      expect(diag!.correctionMeters).toBe(0.018);
      expect(diag!.downstreamBytesPerSec).toBe(27_400);
      expect(observedDiagnostics.length).toBeGreaterThanOrEqual(2);
      expect(canvas.dataset.nativeMultiplayerMode).toBe("online");
      expect(canvas.dataset.nativeMpConnected).toBe("true");
      expect(canvas.dataset.nativeMpPlayerId).toBe("2");
      expect(canvas.dataset.nativeMpRttMs).toBe("24.5");
      expect(canvas.dataset.nativeMpServerTick).toBe("121");
      expect(canvas.dataset.nativeMpCorrectionMeters).toBe("0.018");
      expect(canvas.dataset.nativeMpDownstreamBytesPerSec).toBe("27400");

      // Pump draw frame and verify NGBF buffer recycling.
      rafs.shift()?.(0);
      expect(renderedTicks).toEqual([121]);
      expect(returnedBuffers).toHaveLength(1);

      // Window blur/focus maps to multiplayer suspend/resume cleanly.
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      expect(suspendCalls).toBe(1);
      expect(resumeCalls).toBe(1);
    } finally {
      await player.dispose();
    }
    expect(disconnectCalls).toBe(1);
  });

  it("starts offline static play cleanly with zero multiplayer endpoint and zero WebSocket usage", async () => {
    const game: NativeGame3dDocument = nativePlayerStartupDocument();
    const scene = game.scenes[0]!;
    let mpConnectCalled = false;
    const jsonFirst = nativeFrame3D.parse({
      dimension: "3d", tick: 0, generation: 1, sceneId: scene.id,
      camera: game.camera, entities: scene.entities, environment: scene.environment,
      presentation: game.presentation, ui: { ...game.ui, safeArea: false, focusNavigation: false },
      score: 0, health: 100, hud: [], events: [], presentationEvents: [], hostRequests: [],
      queryResults: [], music: [], logs: [], lighting: {}, backgrounds: []
    });

    doubles.factory.mockResolvedValue({ render() {}, resize() {}, dispose() {} });
    doubles.session.mockResolvedValue({
      supportsBinary: () => true,
      supportsMultiplayer: () => false,
      async request(req: NativeRuntimeRequest) {
        if (req.operation === "start") { return { status: "ok", result: jsonFirst }; }
        return { status: "ok", result: {} };
      },
      async frameBinary(): Promise<NativeBinaryFrameReply> {
        const raw = buildMinimal3DBinaryFrame(1, 0, scene.id);
        return { kind: "frame", frameSeq: 1, byteLength: raw.byteLength, buffer: raw.buffer };
      },
      async stepBinary(): Promise<NativeBinaryFrameReply> {
        const raw = buildMinimal3DBinaryFrame(2, 1, scene.id);
        return { kind: "frame", frameSeq: 2, byteLength: raw.byteLength, buffer: raw.buffer };
      },
      returnFrameBuffer() {},
      async pushPacket() {},
      async popPacket() { return null; },
      async connectMultiplayer() { mpConnectCalled = true; return makeDiagnostics(); },
      async releaseAssets() {},
      async close() {},
      metrics: () => null
    });

    const wsSpy = vi.fn(() => { throw new Error("Offline startup must not construct WebSocket"); });
    vi.stubGlobal("WebSocket", wsSpy);
    vi.stubGlobal("fetch", async () => ({ ok: true, async json() { return game; } }));
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

    const canvas = document.createElement("canvas");
    const hud = document.createElement("div");
    const status = document.createElement("div");

    const player = await startNativeBrowserPlayer({
      canvas,
      hud,
      status,
      baseUrl: "http://localhost/static-offline/"
    });
    try {
      expect(player.multiplayerEndpoint).toBeNull();
      expect(player.multiplayerDiagnostics()).toBeNull();
      expect(canvas.dataset.nativeMultiplayerMode).toBe("offline");
      expect(mpConnectCalled).toBe(false);
      expect(wsSpy).not.toHaveBeenCalled();
    } finally {
      await player.dispose();
    }
  });

  it("rejects invalid non-WebSocket multiplayerEndpoint before connecting", async () => {
    const game: NativeGame3dDocument = nativePlayerStartupDocument();
    doubles.factory.mockResolvedValue({ render() {}, resize() {}, dispose() {} });
    doubles.session.mockResolvedValue({
      supportsBinary: () => true,
      supportsMultiplayer: () => true,
      async request() { return { status: "ok", result: {} }; },
      async releaseAssets() {},
      async close() {},
      metrics: () => null
    });
    vi.stubGlobal("fetch", async () => ({ ok: true, async json() { return game; } }));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

    await expect(startNativeBrowserPlayer({
      canvas: document.createElement("canvas"),
      hud: document.createElement("div"),
      status: document.createElement("div"),
      baseUrl: "http://localhost/online-export/",
      multiplayerEndpoint: "http://127.0.0.1:9001/not-ws"
    })).rejects.toThrow("ws:// or wss://");
  });

  it("A3-F5 & A3-F17: disconnects ResizeObserver on failed multiplayer startup and returns pooled buffer on diagnostics callback error", async () => {
    const game: NativeGame3dDocument = nativePlayerStartupDocument();
    const scene = game.scenes[0]!;
    let observerDisconnected = 0;
    const returnedBuffers: ArrayBuffer[] = [];

    doubles.factory.mockResolvedValue({ render() {}, resize() {}, dispose() {} });
    doubles.session.mockResolvedValue({
      supportsBinary: () => true,
      supportsMultiplayer: () => true,
      async request() { return { status: "ok", result: {} }; },
      async connectMultiplayer() {
        throw new Error("multiplayer handshake failed");
      },
      async pollMultiplayer(): Promise<NativeMultiplayerFrameReply> {
        const raw = buildMinimal3DBinaryFrame(1, 1, scene.id);
        return { kind: "frame", frameSeq: 1, byteLength: raw.byteLength, buffer: raw.buffer, diagnostics: makeDiagnostics() };
      },
      async submitMultiplayerInput(): Promise<NativeMultiplayerFrameReply> {
        return { kind: "no_frame", diagnostics: makeDiagnostics() };
      },
      returnFrameBuffer(buf: ArrayBuffer) { returnedBuffers.push(buf); },
      async disconnectMultiplayer() { return makeDiagnostics({ connected: false, connectionState: "disconnected" }); },
      async releaseAssets() {},
      async close() {},
      metrics: () => null
    });

    vi.stubGlobal("fetch", async () => ({ ok: true, async json() { return game; } }));
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() { observerDisconnected += 1; }
    });

    await expect(
      startNativeBrowserPlayer({
        canvas: document.createElement("canvas"),
        hud: document.createElement("div"),
        status: document.createElement("div"),
        baseUrl: "http://localhost/online-export/",
        multiplayerEndpoint: "ws://127.0.0.1:9001/match"
      })
    ).rejects.toThrow("multiplayer handshake failed");
    expect(observerDisconnected).toBe(1);

    // Also verify A3-F5 when onMultiplayerDiagnostics throws on initialPoll frame reply!
    doubles.session.mockResolvedValue({
      supportsBinary: () => true,
      supportsMultiplayer: () => true,
      async request() { return { status: "ok", result: {} }; },
      async connectMultiplayer() { return makeDiagnostics(); },
      async pollMultiplayer(): Promise<NativeMultiplayerFrameReply> {
        const raw = buildMinimal3DBinaryFrame(1, 1, scene.id);
        return { kind: "frame", frameSeq: 1, byteLength: raw.byteLength, buffer: raw.buffer, diagnostics: makeDiagnostics() };
      },
      async submitMultiplayerInput(): Promise<NativeMultiplayerFrameReply> {
        return { kind: "no_frame", diagnostics: makeDiagnostics() };
      },
      returnFrameBuffer(buf: ArrayBuffer) { returnedBuffers.push(buf); },
      async disconnectMultiplayer() { return makeDiagnostics({ connected: false, connectionState: "disconnected" }); },
      async releaseAssets() {},
      async close() {},
      metrics: () => null
    });

    let diagCall = 0;
    await expect(
      startNativeBrowserPlayer({
        canvas: document.createElement("canvas"),
        hud: document.createElement("div"),
        status: document.createElement("div"),
        baseUrl: "http://localhost/online-export/",
        multiplayerEndpoint: "ws://127.0.0.1:9001/match",
        onMultiplayerDiagnostics: () => {
          diagCall += 1;
          if (diagCall === 2) { throw new Error("diagnostics observer crash"); }
        }
      })
    ).rejects.toThrow("diagnostics observer crash");
    expect(returnedBuffers).toHaveLength(1);
    expect(observerDisconnected).toBe(2);
  });
});
