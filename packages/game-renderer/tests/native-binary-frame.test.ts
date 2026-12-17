// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  nativeFrame,
  type NativeFrame
} from "@nodetool-ai/protocol/native-game";
import {
  BinaryFrameBufferPool,
  NATIVE_BINARY_FRAME_HEADER_BYTES,
  NATIVE_BINARY_FRAME_MAGIC,
  NATIVE_BINARY_FRAME_VERSION,
  NATIVE_BINARY_INPUT_HEADER_BYTES,
  NATIVE_BINARY_SECTION,
  NATIVE_BINARY_SECTION_COUNT,
  NativeWasmDispatcher,
  createNativeBrowserSession,
  type NativeBrowserWorkerTransport,
  type NativeWasmModule
} from "@nodetool-ai/game-runtime/native-browser";
import {
  decodeBinaryFrame,
  encodeBinaryTickInput,
  readCheckedWasmSlice
} from "../src/native-cpp/binary-frame.js";
import { createNativePresentationPlayer } from "../src/native-cpp/player.js";

const textEncoder = new TextEncoder();

/** Builds a valid NGBF v1 binary frame in JS for deterministic codec, heap-growth, and pool tests. */
function buildSyntheticBinaryFrame(options: {
  readonly dimension: "2d" | "3d";
  readonly frameSeq: number;
  readonly tick: number;
  readonly generation: number;
  readonly sceneId: string;
  readonly score?: number;
  readonly health?: number;
  readonly entityX?: number;
  readonly emitEventName?: string;
  readonly audioAssetId?: string;
  readonly logMessage?: string;
}): Uint8Array {
  const strings: string[] = [];
  const strMap = new Map<string, number>();
  const intern = (value: string): number => {
    const existing = strMap.get(value);
    if (existing !== undefined) { return existing; }
    const idx = strings.length;
    strings.push(value);
    strMap.set(value, idx);
    return idx;
  };

  const sceneIdIdx = intern(options.sceneId);
  const heroIdIdx = intern("hero");
  const heroNameIdx = intern("Hero");
  const hudIdIdx = intern("hudScore");
  const hudTextIdx = intern("Score {score}");

  const is3d = options.dimension === "3d";
  let flags = 1 << 0; // hasCamera

  // Scene/camera section
  let sceneBytes: Uint8Array;
  if (is3d) {
    sceneBytes = new Uint8Array(8 * 7 + 2);
    const sv = new DataView(sceneBytes.buffer);
    sv.setFloat64(0, 0, true); sv.setFloat64(8, 5, true); sv.setFloat64(16, 10, true);
    sv.setFloat64(24, 0, true); sv.setFloat64(32, 0, true); sv.setFloat64(40, 0, true);
    sv.setFloat64(48, 60, true);
    sv.setUint8(56, 0); sv.setUint8(57, 0);
  } else {
    sceneBytes = new Uint8Array(8 * 5 + 4);
    const sv = new DataView(sceneBytes.buffer);
    sv.setFloat64(0, 1, true); sv.setFloat64(8, 16, true); sv.setFloat64(16, 9, true);
    sv.setFloat64(24, options.entityX ?? 0, true); sv.setFloat64(32, 0, true);
    sv.setUint32(40, 0, true); // 0 backgrounds
  }

  // Authored order (1 entity)
  const orderBytes = new Uint8Array(16);
  const ov = new DataView(orderBytes.buffer);
  ov.setUint32(0, heroIdIdx, true);
  ov.setUint32(4, 0, true);
  ov.setBigInt64(8, 0n, true);

  // World transforms (1 entity)
  const x = options.entityX ?? 0;
  const wtStride = is3d ? 88 : 48;
  const wtBytes = new Uint8Array(wtStride);
  const wtv = new DataView(wtBytes.buffer);
  wtv.setUint32(0, heroIdIdx, true);
  wtv.setUint32(4, 0, true);
  if (is3d) {
    wtv.setFloat64(8, x, true); wtv.setFloat64(16, 1, true); wtv.setFloat64(24, 0, true);
    wtv.setFloat64(32, 0, true); wtv.setFloat64(40, 0, true); wtv.setFloat64(48, 0, true); wtv.setFloat64(56, 1, true);
    wtv.setFloat64(64, 1, true); wtv.setFloat64(72, 1, true); wtv.setFloat64(80, 1, true);
  } else {
    wtv.setFloat64(8, x, true); wtv.setFloat64(16, 0, true); wtv.setFloat64(24, 0, true);
    wtv.setFloat64(32, 1, true); wtv.setFloat64(40, 1, true);
  }

  // Entity core record (1 entity, empty aux)
  const entStride = is3d ? 184 : 120;
  const entBytes = new Uint8Array(entStride);
  const ev = new DataView(entBytes.buffer);
  ev.setUint32(0, heroIdIdx, true);
  ev.setUint32(4, heroNameIdx, true);
  ev.setUint32(8, 0xffffffff, true);
  ev.setUint32(12, 0xffffffff, true);
  ev.setUint32(16, 0, true);
  ev.setUint32(20, 0, true);
  if (is3d) {
    ev.setFloat64(24, x, true); ev.setFloat64(32, 1, true); ev.setFloat64(40, 0, true);
    ev.setFloat64(48, 0, true); ev.setFloat64(56, 0, true); ev.setFloat64(64, 0, true); ev.setFloat64(72, 1, true);
    ev.setFloat64(80, 1, true); ev.setFloat64(88, 1, true); ev.setFloat64(96, 1, true);
    ev.setFloat64(152, 1, true); // voRot.w
  } else {
    ev.setFloat64(24, x, true); ev.setFloat64(32, 0, true); ev.setFloat64(40, 0, true);
    ev.setFloat64(48, 1, true); ev.setFloat64(56, 1, true);
    ev.setUint32(104, 0xffffffff, true);
  }

  // HUD (1 text widget)
  const hudBytes = new Uint8Array(56);
  const hv = new DataView(hudBytes.buffer);
  hv.setUint32(0, 0, true);
  hv.setUint32(4, hudIdIdx, true);
  hv.setUint32(8, hudTextIdx, true);
  hv.setUint32(12, 0xffffffff, true);
  hv.setFloat64(16, 0.02, true); hv.setFloat64(24, 0.02, true); hv.setFloat64(32, 0.25, true); hv.setFloat64(40, 0.06, true);

  // Optional emit event
  const eventBytes = options.emitEventName ? new Uint8Array(40) : new Uint8Array(0);
  if (options.emitEventName) {
    const nameIdx = intern(options.emitEventName);
    const dv = new DataView(eventBytes.buffer);
    dv.setUint32(0, 1, true);
    dv.setUint32(4, 0, true);
    dv.setUint32(8, nameIdx, true);
    dv.setUint32(12, 0xffffffff, true);
    dv.setUint32(16, 0xffffffff, true);
  }

  // Optional audio presentation event
  const presBytes = options.audioAssetId ? new Uint8Array(80) : new Uint8Array(0);
  if (options.audioAssetId) {
    const idIdx = intern(`sfx-${options.tick}`);
    const assetIdx = intern(options.audioAssetId);
    const busIdx = intern("sfx");
    const pv = new DataView(presBytes.buffer);
    pv.setUint32(0, 1, true);
    pv.setUint32(4, 0, true);
    pv.setBigInt64(8, BigInt(options.generation), true);
    pv.setBigInt64(16, BigInt(options.tick), true);
    pv.setUint32(24, idIdx, true);
    pv.setUint32(28, 0xffffffff, true);
    pv.setUint32(32, assetIdx, true);
    pv.setUint32(36, busIdx, true);
    pv.setBigInt64(40, 0n, true);
    pv.setFloat64(48, 0.8, true);
  }

  // Optional log entry
  const logBytes = options.logMessage ? new Uint8Array(24) : new Uint8Array(0);
  if (options.logMessage) {
    const behIdx = intern("beh1");
    const msgIdx = intern(options.logMessage);
    const lv = new DataView(logBytes.buffer);
    lv.setUint32(0, heroIdIdx, true);
    lv.setUint32(4, behIdx, true);
    lv.setUint32(8, msgIdx, true);
    lv.setUint32(12, 0, true);
    lv.setBigInt64(16, BigInt(options.tick), true);
  }

  // Encode string table
  const encodedStrings = strings.map((s) => textEncoder.encode(s));
  const strDataLen = encodedStrings.reduce((acc, b) => acc + b.byteLength, 0);
  const strIndexBytes = new Uint8Array(strings.length * 8);
  const strDataBytes = new Uint8Array(strDataLen);
  const siv = new DataView(strIndexBytes.buffer);
  let strCursor = 0;
  for (let i = 0; i < encodedStrings.length; i += 1) {
    const chunk = encodedStrings[i]!;
    siv.setUint32(i * 8, strCursor, true);
    siv.setUint32(i * 8 + 4, chunk.byteLength, true);
    strDataBytes.set(chunk, strCursor);
    strCursor += chunk.byteLength;
  }

  const sections: Array<{ bytes: Uint8Array; stride: number; count: number }> = [
    { bytes: strIndexBytes, stride: 8, count: strings.length },
    { bytes: strDataBytes, stride: 1, count: strDataBytes.byteLength },
    { bytes: sceneBytes, stride: 0, count: sceneBytes.byteLength },
    { bytes: orderBytes, stride: 16, count: 1 },
    { bytes: wtBytes, stride: wtStride, count: 1 },
    { bytes: entBytes, stride: entStride, count: 1 },
    { bytes: new Uint8Array(0), stride: 0, count: 0 },
    { bytes: new Uint8Array(0), stride: 168, count: 0 },
    { bytes: hudBytes, stride: 56, count: 1 },
    { bytes: eventBytes, stride: 40, count: options.emitEventName ? 1 : 0 },
    { bytes: presBytes, stride: 80, count: options.audioAssetId ? 1 : 0 },
    { bytes: new Uint8Array(0), stride: 80, count: 0 },
    { bytes: new Uint8Array(0), stride: 0, count: 0 },
    { bytes: new Uint8Array(0), stride: 72, count: 0 },
    { bytes: logBytes, stride: 24, count: options.logMessage ? 1 : 0 }
  ];

  let offset = NATIVE_BINARY_FRAME_HEADER_BYTES;
  const descriptors: Array<{ offset: number; length: number; stride: number; count: number }> = [];
  for (const sec of sections) {
    if (sec.bytes.byteLength > 0) {
      offset += (8 - (offset % 8)) % 8;
    }
    descriptors.push({ offset, length: sec.bytes.byteLength, stride: sec.stride, count: sec.count });
    offset += sec.bytes.byteLength;
  }

  const out = new Uint8Array(offset);
  const view = new DataView(out.buffer);
  view.setUint32(0, NATIVE_BINARY_FRAME_MAGIC, true);
  view.setUint32(4, NATIVE_BINARY_FRAME_VERSION, true);
  view.setUint32(8, is3d ? 3 : 2, true);
  view.setUint32(12, flags, true);
  view.setBigUint64(16, BigInt(options.frameSeq), true);
  view.setBigUint64(24, BigInt(options.tick), true);
  view.setBigUint64(32, BigInt(options.generation), true);
  view.setFloat64(40, options.score ?? 0, true);
  view.setFloat64(48, options.health ?? 100, true);
  view.setUint32(56, sceneIdIdx, true);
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

describe("binary frame codec & validation", () => {
  it("decodes valid 3D and 2D NGBF v1 frames into schema-valid NativeFrame objects", () => {
    for (const dimension of ["3d", "2d"] as const) {
      const raw = buildSyntheticBinaryFrame({
        dimension,
        frameSeq: 7,
        tick: 12,
        generation: 2,
        sceneId: "arena",
        score: 42.5,
        health: 88,
        entityX: 3.25,
        emitEventName: "checkpoint",
        audioAssetId: "ding",
        logMessage: "ok"
      });
      const decoded = decodeBinaryFrame(raw.buffer, raw.byteLength);
      expect(decoded.frameSeq).toBe(7);
      const parsed = nativeFrame.parse(decoded.frame);
      expect(parsed.dimension).toBe(dimension);
      expect(parsed.tick).toBe(12);
      expect(parsed.generation).toBe(2);
      expect(parsed.score).toBe(42.5);
      expect(parsed.health).toBe(88);
      expect(parsed.events).toEqual([{ kind: "emit", name: "checkpoint" }]);
      expect(parsed.presentationEvents).toHaveLength(1);
      expect(parsed.logs).toEqual([{ entityId: "hero", behaviorId: "beh1", tick: 12, message: "ok" }]);
    }
  });

  it("rejects bad magic, unsupported version, truncated buffers, out-of-range slices, bad strides, and non-finite scalars", () => {
    const valid = buildSyntheticBinaryFrame({ dimension: "3d", frameSeq: 1, tick: 1, generation: 1, sceneId: "main" });

    expect(() => decodeBinaryFrame(valid.subarray(0, NATIVE_BINARY_FRAME_HEADER_BYTES - 1))).toThrow();

    const mutate = (fn: (view: DataView) => void): Uint8Array => {
      const copy = valid.slice();
      fn(new DataView(copy.buffer));
      return copy;
    };

    expect(() => decodeBinaryFrame(mutate((v) => v.setUint32(0, 0x12345678, true)))).toThrow(/magic/i);
    expect(() => decodeBinaryFrame(mutate((v) => v.setUint32(4, 2, true)))).toThrow(/version/i);
    expect(() => decodeBinaryFrame(mutate((v) => v.setUint32(8, 9, true)))).toThrow(/dimension/i);
    expect(() => decodeBinaryFrame(mutate((v) => v.setFloat64(40, Number.NaN, true)))).toThrow(/Non-finite/i);
    expect(() => decodeBinaryFrame(mutate((v) => v.setFloat64(48, Number.POSITIVE_INFINITY, true)))).toThrow(/Non-finite/i);
    expect(() => decodeBinaryFrame(mutate((v) => v.setUint32(60, valid.byteLength + 8, true)))).toThrow(/totalBytes/i);
    // Corrupt Entities section stride
    expect(() => decodeBinaryFrame(mutate((v) => v.setUint32(64 + NATIVE_BINARY_SECTION.Entities * 16 + 8, 999, true)))).toThrow(/stride/i);
    // Corrupt Entities section offset beyond buffer
    expect(() => decodeBinaryFrame(mutate((v) => v.setUint32(64 + NATIVE_BINARY_SECTION.Entities * 16, valid.byteLength, true)))).toThrow(/bounds/i);
    // Corrupt sceneId string index out of range
    expect(() => decodeBinaryFrame(mutate((v) => v.setUint32(56, 9999, true)))).toThrow(/string index/i);
  });

  it("encodes 3D and 2D binary tick inputs and rejects non-finite coordinates", () => {
    const encoded3d = encodeBinaryTickInput("browser", {
      move: [0.5, 0, -0.25],
      jump: true,
      look: { x: 0.1, y: -0.05 },
      actions: { fire: true, sprint: false }
    }, "3d");
    const view3d = new DataView(encoded3d.buffer);
    expect(view3d.getUint32(0, true)).toBe(0x4942474e);
    expect(view3d.getUint32(8, true)).toBe(encoded3d.byteLength);
    expect(view3d.getFloat64(16, true)).toBe(0.5);
    expect(view3d.getFloat64(32, true)).toBe(-0.25);

    expect(() => encodeBinaryTickInput("browser", { move: [Number.NaN, 0, 0] }, "3d")).toThrow(/finite/i);
    expect(() => encodeBinaryTickInput("browser", { move: { x: Number.POSITIVE_INFINITY, y: 0 } }, "2d")).toThrow(/finite/i);
  });
});

describe("WASM heap growth safety & bounded transferable buffer pool", () => {
  it("re-fetches HEAPU8 after _malloc and _ng_step_binary even when old ArrayBuffers detach on memory growth", () => {
    let rawBuffer = new ArrayBuffer(4096);
    let heap = new Uint8Array(rawBuffer);
    let seq = 0;
    let framePtr = 0;
    let frameLen = 0;

    const growHeap = (nextSize: number): void => {
      // Simulate WebAssembly.Memory.grow(): detach the previous ArrayBuffer completely!
      const next = new ArrayBuffer(nextSize);
      new Uint8Array(next).set(heap);
      structuredClone(rawBuffer, { transfer: [rawBuffer] }); // detaches rawBuffer (byteLength -> 0)
      rawBuffer = next;
      heap = new Uint8Array(rawBuffer);
    };

    const staleHeapBeforeCall = heap;
    const module: NativeWasmModule = {
      get HEAPU8() { return heap; },
      _malloc(bytes: number) {
        // Grow memory during _malloc to verify writeHeap is re-fetched AFTER _malloc.
        growHeap(rawBuffer.byteLength + Math.max(4096, bytes));
        return 64;
      },
      _free() { /* zeroing scratch would invalidate borrowed views if not copied first */ },
      _ng_create: () => 1,
      _ng_dispatch: () => 0,
      _ng_response_pointer: () => 0,
      _ng_response_length: () => 0,
      _ng_destroy: vi.fn(),
      _ng_step_binary(_ctx: number, inputPtr: number, inputBytes: number) {
        const inputView = new DataView(heap.buffer, inputPtr, inputBytes);
        expect(inputView.getUint32(0, true)).toBe(0x4942474e);
        // Grow memory AGAIN during _ng_step_binary to verify post-call HEAPU8 re-fetch!
        growHeap(rawBuffer.byteLength + 8192);
        seq += 1;
        const frame = buildSyntheticBinaryFrame({
          dimension: "3d",
          frameSeq: seq,
          tick: seq,
          generation: 1,
          sceneId: "growth-scene",
          entityX: seq * 0.5
        });
        framePtr = 1024;
        frameLen = frame.byteLength;
        heap.set(frame, framePtr);
        return 0;
      },
      _ng_frame_binary: () => 0,
      _ng_binary_frame_pointer: () => framePtr,
      _ng_binary_frame_length: () => frameLen,
      _ng_binary_frame_seq: () => seq,
      _ng_binary_error_pointer: () => 0,
      _ng_binary_error_length: () => 0,
      FS: { mkdirTree() {}, writeFile() {}, unlink() {} }
    };

    const dispatcher = new NativeWasmDispatcher(module);
    const pool = new BinaryFrameBufferPool(2, 1024);
    const input = encodeBinaryTickInput("browser", { move: [1, 0, 0] }, "3d");
    const result = dispatcher.stepBinary(new Uint8Array(input.buffer, 0, input.byteLength), (n) => pool.acquire(n));

    // Confirm the original view really WAS detached!
    expect(staleHeapBeforeCall.buffer.byteLength).toBe(0);
    expect(() => readCheckedWasmSlice({ HEAPU8: staleHeapBeforeCall }, 0, 8)).toThrow(/detached/i);

    expect(result.status).toBe("ok");
    if (result.status !== "ok" || result.visualSkipped) { throw new Error("Expected transferred binary frame"); }
    const decoded = decodeBinaryFrame(result.buffer, result.byteLength);
    expect(decoded.frameSeq).toBe(1);
    expect(decoded.frame.sceneId).toBe("growth-scene");
    expect(pool.inFlight).toBe(1);
    pool.release(result.buffer);
    expect(pool.inFlight).toBe(0);
    expect(pool.availableCount).toBe(1);
    dispatcher.close();
  });

  it("skips visual frames cleanly when transfer buffer pool is exhausted, preserves gameplay events, and recovers on buffer return", () => {
    let heap = new Uint8Array(16384);
    let seq = 0;
    let framePtr = 0;
    let frameLen = 0;

    const module: NativeWasmModule = {
      get HEAPU8() { return heap; },
      _malloc: () => 64,
      _free: () => {},
      _ng_create: () => 1,
      _ng_dispatch: () => 0,
      _ng_response_pointer: () => 0,
      _ng_response_length: () => 0,
      _ng_destroy: vi.fn(),
      _ng_step_binary() {
        seq += 1;
        const frame = buildSyntheticBinaryFrame({
          dimension: "2d",
          frameSeq: seq,
          tick: seq,
          generation: 1,
          sceneId: "pool-scene",
          entityX: seq,
          // Tick 3 emits a gameplay event while pool is exhausted!
          emitEventName: seq === 3 ? "goal_reached" : undefined
        });
        framePtr = 2048;
        frameLen = frame.byteLength;
        heap.set(frame, framePtr);
        return 0;
      },
      _ng_frame_binary: () => 0,
      _ng_binary_frame_pointer: () => framePtr,
      _ng_binary_frame_length: () => frameLen,
      _ng_binary_frame_seq: () => seq,
      FS: { mkdirTree() {}, writeFile() {}, unlink() {} }
    };

    const dispatcher = new NativeWasmDispatcher(module);
    const pool = new BinaryFrameBufferPool(2, 2048);
    const heldBuffers: ArrayBuffer[] = [];

    const stepOne = () => {
      const input = encodeBinaryTickInput("browser", { move: { x: 1, y: 0 } }, "2d");
      return dispatcher.stepBinary(
        new Uint8Array(input.buffer, 0, input.byteLength),
        (n) => pool.acquire(n),
        (header) => (header.sections[NATIVE_BINARY_SECTION.Events]?.count ?? 0) > 0
      );
    };

    // Tick 1 & Tick 2 consume both pooled buffers (renderer holds both).
    const r1 = stepOne();
    const r2 = stepOne();
    expect(r1.status === "ok" && !r1.visualSkipped).toBe(true);
    expect(r2.status === "ok" && !r2.visualSkipped).toBe(true);
    if (r1.status === "ok" && !r1.visualSkipped) { heldBuffers.push(r1.buffer); }
    if (r2.status === "ok" && !r2.visualSkipped) { heldBuffers.push(r2.buffer); }
    expect(pool.inFlight).toBe(2);

    // Tick 3: pool exhausted, HAS gameplay event -> visual skipped, side-effect buffer delivered!
    const r3 = stepOne();
    expect(r3.status).toBe("ok");
    if (r3.status !== "ok" || !r3.visualSkipped) { throw new Error("Expected skipped visual frame on tick 3"); }
    expect(r3.frameSeq).toBe(3);
    expect(r3.sideEffectBuffer).not.toBeNull();
    const decoded3 = decodeBinaryFrame(r3.sideEffectBuffer!, r3.byteLength);
    expect(decoded3.frame.events).toEqual([{ kind: "emit", name: "goal_reached" }]);

    // Tick 4: pool still exhausted, NO gameplay events -> pure visual skip, zero buffer allocation!
    const r4 = stepOne();
    expect(r4.status).toBe("ok");
    if (r4.status !== "ok" || !r4.visualSkipped) { throw new Error("Expected pure skipped visual frame on tick 4"); }
    expect(r4.frameSeq).toBe(4);
    expect(r4.sideEffectBuffer).toBeNull();

    // Renderer finishes rendering and returns one buffer -> Tick 5 resumes visual frame delivery!
    expect(pool.release(heldBuffers.shift()!)).toBe(true);
    const r5 = stepOne();
    expect(r5.status).toBe("ok");
    if (r5.status !== "ok" || r5.visualSkipped) { throw new Error("Expected visual frame recovery on tick 5"); }
    expect(r5.frameSeq).toBe(5);
    expect(decodeBinaryFrame(r5.buffer, r5.byteLength).frame.tick).toBe(5);
    // Confirm pool never exceeded its bounded allocation cap (2 buffers).
    expect(pool.allocated).toBe(2);
    dispatcher.close();
  });

  it("releases transferred buffers via presentation player on draw, supersede, and dispose", () => {
    const listeners = new Set<(frame: NativeFrame) => void>();
    const consumed: number[] = [];
    const drawn: number[] = [];
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafQueue.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});

    const player = createNativePresentationPlayer({
      host: {
        subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
        pause() {},
        resume() {},
        async close() {}
      },
      renderer: {
        render(frame) { drawn.push(frame.tick); },
        resize() {},
        dispose() {}
      },
      onFrameConsumed(frame) { consumed.push(frame.tick); },
      onError(err) { throw err; }
    });

    const makeFrame = (tick: number): NativeFrame =>
      decodeBinaryFrame(buildSyntheticBinaryFrame({ dimension: "3d", frameSeq: tick, tick, generation: 1, sceneId: "s" })).frame;

    // Emit frame 1 then immediately frame 2 before RAF fires -> frame 1 buffer released on supersede!
    for (const l of listeners) { l(makeFrame(1)); }
    expect(consumed).toEqual([]);
    for (const l of listeners) { l(makeFrame(2)); }
    expect(consumed).toEqual([1]);

    // RAF fires -> draws frame 2 and releases frame 2 buffer!
    rafQueue.shift()?.(16);
    expect(drawn).toEqual([2]);
    expect(consumed).toEqual([1, 2]);

    // Emit frame 3 then dispose before RAF -> frame 3 buffer released on dispose!
    for (const l of listeners) { l(makeFrame(3)); }
    void player.dispose();
    expect(consumed).toEqual([1, 2, 3]);
    vi.unstubAllGlobals();
  });

  it("transfers packet hooks cleanly over the browser session without requiring any multiplayer endpoint", async () => {
    const pushed: Uint8Array[] = [];
    const outbound: ArrayBuffer[] = [new Uint8Array([9, 8, 7, 6]).buffer];
    let onMessage: ((event: MessageEvent<unknown>) => void) | undefined;
    const transport: NativeBrowserWorkerTransport = {
      postMessage(msg: unknown) {
        const value = msg as Record<string, unknown>;
        if (value.type === "initialize") {
          queueMicrotask(() => onMessage?.(new MessageEvent("message", { data: { type: "ready", supportsBinary: true } })));
        } else if (value.type === "pushPacket") {
          pushed.push(new Uint8Array(value.buffer as ArrayBuffer, 0, value.byteLength as number).slice());
          queueMicrotask(() => onMessage?.(new MessageEvent("message", { data: { type: "packetAck", requestId: value.requestId } })));
        } else if (value.type === "popPacket") {
          const next = outbound.shift() ?? null;
          queueMicrotask(() => onMessage?.(new MessageEvent("message", { data: { type: "packet", requestId: value.requestId, buffer: next } })));
        }
      },
      terminate() {},
      addEventListener(type, listener) { if (type === "message") { onMessage = listener as (e: MessageEvent<unknown>) => void; } },
      removeEventListener() {}
    };

    const session = await createNativeBrowserSession({
      workerUrl: "https://static-offline.local/native-game-worker.js",
      moduleUrl: "https://static-offline.local/native-game.mjs",
      wasmUrl: "https://static-offline.local/native-game.wasm",
      binaryPoolSize: 2,
      createWorker: () => transport
    });
    expect(session.supportsBinary()).toBe(true);
    const pkt = new Uint8Array([1, 2, 3, 4]);
    await session.pushPacket(pkt.buffer, pkt.byteLength);
    expect(Array.from(pushed[0]!)).toEqual([1, 2, 3, 4]);
    const popped = await session.popPacket();
    expect(popped).not.toBeNull();
    expect(Array.from(new Uint8Array(popped!))).toEqual([9, 8, 7, 6]);
    expect(await session.popPacket()).toBeNull();
    await session.close();
  });

  it("A3-F14: enforces C++ NGBI per-entry save, action, and extra limits before allocating", () => {
    // Loaded save data > 16384 bytes rejected even though total input < 65536 bytes.
    const bigSaveData = "x".repeat(16385);
    expect(() =>
      encodeBinaryTickInput("browser", {
        loaded: [{ scope: "progress", slot: "s1", data: bigSaveData }]
      }, "3d")
    ).toThrow(/loaded entry length exceeds bounds/i);

    // Loaded scope/slot > 64 bytes rejected.
    expect(() =>
      encodeBinaryTickInput("browser", {
        loaded: [{ scope: "p".repeat(65), slot: "s1", data: {} }]
      }, "3d")
    ).toThrow(/loaded entry length exceeds bounds/i);

    // > 256 actions rejected.
    const manyActions: Record<string, boolean> = {};
    for (let i = 0; i < 257; i += 1) { manyActions[`act_${i}`] = true; }
    expect(() => encodeBinaryTickInput("browser", { actions: manyActions }, "3d")).toThrow(/256/);

    // Action key > 128 bytes rejected.
    expect(() =>
      encodeBinaryTickInput("browser", { actions: { ["k".repeat(129)]: true } }, "3d")
    ).toThrow(/action key length/i);

    // > 64 loaded saves rejected.
    const manyLoaded = Array.from({ length: 65 }, (_, i) => ({ scope: "progress", slot: `s${i}`, data: {} }));
    expect(() => encodeBinaryTickInput("browser", { loaded: manyLoaded }, "3d")).toThrow(/64/);

    // Valid loaded save within 16384 bytes succeeds.
    const okSave = encodeBinaryTickInput("browser", {
      loaded: [{ scope: "progress", slot: "s1", data: { hp: 100 } }]
    }, "3d");
    expect(okSave.byteLength).toBeGreaterThan(NATIVE_BINARY_INPUT_HEADER_BYTES);
  });

  it("A3-F12: decodes 3D character.motor, playerSpawn, and replication metadata from NGBF v1", () => {
    const enc = new TextEncoder();
    const strings = ["mp-scene", "player_1", "Hero", "blue", "score"];
    const strDataParts = strings.map((s) => enc.encode(s));
    const strDataLen = strDataParts.reduce((a, b) => a + b.byteLength, 0);
    const strData = new Uint8Array(strDataLen);
    const strIdx = new Uint8Array(strings.length * 8);
    const idxView = new DataView(strIdx.buffer);
    let strOff = 0;
    for (let i = 0; i < strings.length; i += 1) {
      const part = strDataParts[i]!;
      idxView.setUint32(i * 8, strOff, true);
      idxView.setUint32(i * 8 + 4, part.byteLength, true);
      strData.set(part, strOff);
      strOff += part.byteLength;
    }

    // Build aux buffer: character (33 bytes) + motor (1 + 4*8 = 33 bytes) + playerSpawn (1 + 8 + 4 = 13 bytes) + replication (1 + 1 + 8 + 4 + (4+1+1+1+1+8) = 30 bytes)
    const aux = new Uint8Array(33 + 33 + 13 + 30);
    const av = new DataView(aux.buffer);
    let p = 0;
    // character
    av.setUint8(p, 0); p += 1;
    av.setFloat64(p, 6.5, true); p += 8;
    av.setFloat64(p, 8.0, true); p += 8;
    av.setFloat64(p, 42.0, true); p += 8;
    av.setFloat64(p, 0.4, true); p += 8;
    // character.motor: all 5 fields set, inheritPlatformVelocity = true
    av.setUint8(p, 0b111111); p += 1;
    av.setFloat64(p, 24.0, true); p += 8;
    av.setFloat64(p, 18.0, true); p += 8;
    av.setFloat64(p, 0.35, true); p += 8;
    av.setFloat64(p, 40.0, true); p += 8;
    // playerSpawn: slot=2, team="blue" (strIdx 3)
    av.setUint8(p, 0); p += 1;
    av.setBigInt64(p, 2n, true); p += 8;
    av.setUint32(p, 3, true); p += 4;
    // replication: replicated=true, ownerMode=player(1), priority=5.5, properties=[{key="score"(4), valueType=number(1), audience=owner(1), maxBytes=128}]
    av.setUint8(p, 0b11111); p += 1;
    av.setUint8(p, 1); p += 1;
    av.setFloat64(p, 5.5, true); p += 8;
    av.setUint32(p, 1, true); p += 4;
    av.setUint32(p, 4, true); p += 4;
    av.setUint8(p, 1); p += 1;
    av.setUint8(p, 1); p += 1;
    av.setUint8(p, 1); p += 1;
    av.setUint8(p, 0); p += 1;
    av.setBigInt64(p, 128n, true); p += 8;
    expect(p).toBe(aux.byteLength);

    // 3D entity fixed record (184 bytes)
    const ent = new Uint8Array(184);
    const ev = new DataView(ent.buffer);
    ev.setUint32(0, 1, true); // id = "player_1"
    ev.setUint32(4, 2, true); // name = "Hero"
    ev.setUint32(8, 0xffffffff, true); // parentId = none
    ev.setUint32(12, 0xffffffff, true); // prefabId = none
    // flags: HAS_CHARACTER (1<<9) | HAS_PLAYER_SPAWN (1<<20) | HAS_REPLICATION (1<<21) | HAS_CHARACTER_MOTOR (1<<22)
    ev.setUint32(16, (1 << 9) | (1 << 20) | (1 << 21) | (1 << 22), true);
    ev.setUint32(20, 0, true);
    // rot = [0,0,0,1], scale = [1,1,1]
    ev.setFloat64(24 + 24 + 24, 1, true);
    ev.setFloat64(24 + 56, 1, true);
    ev.setFloat64(24 + 64, 1, true);
    ev.setFloat64(24 + 72, 1, true);
    ev.setFloat64(104 + 24 + 24, 1, true);
    ev.setUint32(176, 0, true); // auxOff
    ev.setUint32(180, aux.byteLength, true); // auxLen

    const sections: Array<{ bytes: Uint8Array; stride: number; count: number }> = [
      { bytes: strIdx, stride: 8, count: strings.length },
      { bytes: strData, stride: 1, count: strData.byteLength },
      { bytes: new Uint8Array(0), stride: 0, count: 0 },
      { bytes: new Uint8Array(0), stride: 16, count: 0 },
      { bytes: new Uint8Array(0), stride: 88, count: 0 },
      { bytes: ent, stride: 184, count: 1 },
      { bytes: aux, stride: 0, count: 1 },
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
    view.setBigUint64(16, 1n, true);
    view.setBigUint64(24, 7n, true);
    view.setBigUint64(32, 2n, true);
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

    const decoded = decodeBinaryFrame(out);
    expect(decoded.frame.dimension).toBe("3d");
    if (decoded.frame.dimension !== "3d") { throw new Error("expected 3d"); }
    const entity = decoded.frame.entities[0]!;
    expect(entity.character?.motor).toEqual({
      acceleration: 24,
      braking: 18,
      airControl: 0.35,
      maxSlopeDegrees: 40,
      inheritPlatformVelocity: true
    });
    expect(entity.playerSpawn).toEqual({ slot: 2, team: "blue" });
    expect(entity.replication).toEqual({
      replicated: true,
      ownerMode: "player",
      priority: 5.5,
      properties: [{ key: "score", valueType: "number", audience: "owner", maxBytes: 128 }]
    });
  });
});

