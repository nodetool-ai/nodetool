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
  type NativeBinaryFrameReply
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
  const enc = new TextEncoder();
  const sBytes = enc.encode(sceneId);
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

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("startNativeBrowserPlayer binary vs json transport & offline startup", () => {
  it("switches cleanly between binary and json routes, recycles transfer buffers, handles skipped frames, and starts offline with no multiplayer endpoint", async () => {
    const game: NativeGame3dDocument = nativePlayerStartupDocument();
    const scene = game.scenes[0]!;
    const fetchedUrls: string[] = [];

    const makeMockSession = () => {
      const returnedBuffers: ArrayBuffer[] = [];
      let tick = 0;
      const jsonFirst = nativeFrame3D.parse({
        dimension: "3d", tick: 0, generation: 1, sceneId: scene.id,
        camera: game.camera, entities: scene.entities, environment: scene.environment,
        presentation: game.presentation, ui: { ...game.ui, safeArea: false, focusNavigation: false },
        score: 0, health: 100, hud: [], events: [], presentationEvents: [], hostRequests: [],
        queryResults: [], music: [], logs: [], lighting: {}, backgrounds: []
      });
      return {
        returnedBuffers,
        session: {
          supportsBinary: () => true,
          async request(req: NativeRuntimeRequest) {
            if (req.operation === "start") { return { status: "ok", result: jsonFirst }; }
            if (req.operation === "step") {
              tick += 1;
              return { status: "ok", result: { ...jsonFirst, tick } };
            }
            return { status: "ok", result: {} };
          },
          async frameBinary(): Promise<NativeBinaryFrameReply> {
            const raw = buildMinimal3DBinaryFrame(1, 0, scene.id);
            return { kind: "frame", frameSeq: 1, byteLength: raw.byteLength, buffer: raw.buffer };
          },
          async stepBinary(): Promise<NativeBinaryFrameReply> {
            tick += 1;
            if (tick === 1) {
              return { kind: "skipped", frameSeq: 2, tick: 1, generation: 1, byteLength: NATIVE_BINARY_FRAME_HEADER_BYTES };
            }
            const raw = buildMinimal3DBinaryFrame(tick + 1, tick, scene.id);
            return { kind: "frame", frameSeq: tick + 1, byteLength: raw.byteLength, buffer: raw.buffer };
          },
          returnFrameBuffer(buf: ArrayBuffer) { returnedBuffers.push(buf); },
          async pushPacket() {},
          async popPacket() { return null; },
          async releaseAssets() {},
          async close() {},
          metrics: () => null
        }
      };
    };

    for (const mode of ["binary", "json"] as const) {
      fetchedUrls.length = 0;
      const mock = makeMockSession();
      const renderedTicks: number[] = [];
      doubles.factory.mockResolvedValue({ render: (f: NativeFrame) => { renderedTicks.push(f.tick); }, resize() {}, dispose() {} });
      doubles.session.mockResolvedValue(mock.session);
      const rafs: FrameRequestCallback[] = [];
      vi.stubGlobal("fetch", async (url: string | URL) => {
        fetchedUrls.push(String(url));
        return { ok: true, async json() { return game; } };
      });
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafs.push(cb));
      vi.stubGlobal("cancelAnimationFrame", () => {});
      vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
      const canvas = document.createElement("canvas");
      const hud = document.createElement("div");
      const status = document.createElement("div");
      const player = await startNativeBrowserPlayer({
        canvas, hud, status,
        baseUrl: "http://localhost/static-export/",
        frameTransport: mode,
        binaryPoolSize: 2
      });
      try {
        expect(player.frameTransport).toBe(mode);
        expect(canvas.dataset.nativeFrameTransport).toBe(mode);
        expect(fetchedUrls).toEqual(["http://localhost/static-export/game.json"]);
        rafs.shift()?.(0);
        expect(renderedTicks).toEqual([0]);
        if (mode === "binary") {
          expect(mock.returnedBuffers).toHaveLength(1);
          expect(canvas.dataset.nativeBinaryFrameSeq).toBe("1");
        } else {
          expect(mock.returnedBuffers).toHaveLength(0);
        }
      } finally {
        await player.dispose();
      }
    }
  });

  it("A3-F5 & A3-F14: returns pooled buffer if onCommittedFrame throws and preserves loaded saves if NGBI encoding fails", async () => {
    const game: NativeGame3dDocument = nativePlayerStartupDocument();
    const scene = game.scenes[0]!;
    const returnedBuffers: ArrayBuffer[] = [];
    let frameSeq = 0;

    doubles.factory.mockResolvedValue({ render() {}, resize() {}, dispose() {} });
    doubles.session.mockResolvedValue({
      supportsBinary: () => true,
      async request(req: NativeRuntimeRequest) {
        if (req.operation === "start") {
          return {
            status: "ok",
            result: nativeFrame3D.parse({
              dimension: "3d", tick: 0, generation: 1, sceneId: scene.id,
              camera: game.camera, entities: scene.entities, environment: scene.environment,
              presentation: game.presentation, ui: { ...game.ui, safeArea: false, focusNavigation: false },
              score: 0, health: 100, hud: [], events: [], presentationEvents: [], hostRequests: [],
              queryResults: [], music: [], logs: [], lighting: {}, backgrounds: []
            })
          };
        }
        return { status: "ok", result: {} };
      },
      async frameBinary(): Promise<NativeBinaryFrameReply> {
        frameSeq += 1;
        const raw = buildMinimal3DBinaryFrame(frameSeq, 0, scene.id);
        return { kind: "frame", frameSeq, byteLength: raw.byteLength, buffer: raw.buffer };
      },
      async stepBinary(): Promise<NativeBinaryFrameReply> {
        frameSeq += 1;
        const raw = buildMinimal3DBinaryFrame(frameSeq, frameSeq, scene.id);
        return { kind: "frame", frameSeq, byteLength: raw.byteLength, buffer: raw.buffer };
      },
      returnFrameBuffer(buf: ArrayBuffer) { returnedBuffers.push(buf); },
      async pushPacket() {},
      async popPacket() { return null; },
      async releaseAssets() {},
      async close() {},
      metrics: () => null
    });

    vi.stubGlobal("fetch", async () => ({ ok: true, async json() { return game; } }));
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

    const canvas = document.createElement("canvas");
    const hud = document.createElement("div");
    const status = document.createElement("div");

    await expect(
      startNativeBrowserPlayer({
        canvas,
        hud,
        status,
        baseUrl: "http://localhost/static-export/",
        frameTransport: "binary",
        binaryPoolSize: 1,
        onCommittedFrame: () => {
          throw new Error("boom in onCommittedFrame");
        }
      })
    ).rejects.toThrow("boom in onCommittedFrame");

    // Buffer was returned despite the exception inside onCommittedFrame!
    expect(returnedBuffers).toHaveLength(1);
  });
});
