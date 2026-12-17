import { nativeRuntimeResponse, type NativeRuntimeResponse } from "@nodetool-ai/protocol/native-game";
import { z } from "zod";

// Exact allocation-free fallback compiled in native/game/src/browser/Bridge.cpp.
const emergencyResponse = z.strictObject({ protocolVersion: z.literal(1), requestId: z.literal(""), status: z.literal("error"),
  error: z.strictObject({ code: z.literal("resource_limit"), message: z.literal("Interface memory budget exhausted"), path: z.literal("") }) });

/** Only the static allocation-free fallback can borrow the already validated in-flight identity. */
export function nativeWasmResponse(value: unknown, requestId: string): NativeRuntimeResponse {
  const emergency = emergencyResponse.safeParse(value);
  const response = nativeRuntimeResponse.parse(emergency.success ? { ...emergency.data, requestId } : value);
  if (response.requestId !== requestId) { throw new Error("Native dispatcher request ID mismatch"); }
  return response;
}

export const NATIVE_BROWSER_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
export const NATIVE_BINARY_FRAME_MAGIC = 0x4642474e; // 'NGBF' little-endian
export const NATIVE_BINARY_FRAME_VERSION = 1;
export const NATIVE_BINARY_SECTION_COUNT = 15;
export const NATIVE_BINARY_FRAME_HEADER_BYTES = 64 + NATIVE_BINARY_SECTION_COUNT * 16; // 304
export const NATIVE_BINARY_INPUT_MAGIC = 0x4942474e; // 'NGBI' little-endian
export const NATIVE_BINARY_INPUT_VERSION = 1;
export const NATIVE_BINARY_INPUT_HEADER_BYTES = 72;
export const NATIVE_BINARY_MAX_INPUT_BYTES = 65536;
export const NATIVE_BINARY_MAX_PACKET_BYTES = 65536;

export const NATIVE_BINARY_SECTION = {
  StringIndex: 0,
  StringData: 1,
  SceneCamera: 2,
  AuthoredOrder: 3,
  WorldTransforms: 4,
  Entities: 5,
  EntityAux: 6,
  Particles: 7,
  Hud: 8,
  Events: 9,
  PresentationEvents: 10,
  Music: 11,
  HostRequests: 12,
  QueryResults: 13,
  Logs: 14
} as const;

export interface BinarySectionDescriptor {
  readonly offset: number;
  readonly length: number;
  readonly stride: number;
  readonly count: number;
}

export interface BinaryFrameHeaderSummary {
  readonly dimension: 2 | 3;
  readonly flags: number;
  readonly frameSeq: number;
  readonly tick: number;
  readonly generation: number;
  readonly score: number;
  readonly health: number;
  readonly sceneIdStrIdx: number;
  readonly totalBytes: number;
  readonly sections: readonly BinarySectionDescriptor[];
}

function readSafeUint64(view: DataView, offset: number, label: string): number {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Binary frame ${label} exceeds safe integer range`);
  }
  return Number(value);
}

/** Validates the fixed NGBF v1 header and every section slice against the byte length. */
export function inspectBinaryFrameHeader(bytes: Uint8Array): BinaryFrameHeaderSummary {
  if (bytes.byteLength < NATIVE_BINARY_FRAME_HEADER_BYTES || bytes.byteLength > NATIVE_BROWSER_MAX_MESSAGE_BYTES) {
    throw new Error("Binary frame size out of bounds");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  if (magic !== NATIVE_BINARY_FRAME_MAGIC || version !== NATIVE_BINARY_FRAME_VERSION) {
    throw new Error("Unsupported binary frame magic or version");
  }
  const dimension = view.getUint32(8, true);
  if (dimension !== 2 && dimension !== 3) {
    throw new Error("Invalid binary frame dimension");
  }
  const flags = view.getUint32(12, true);
  const frameSeq = readSafeUint64(view, 16, "frameSeq");
  const tick = readSafeUint64(view, 24, "tick");
  const generation = readSafeUint64(view, 32, "generation");
  const score = view.getFloat64(40, true);
  const health = view.getFloat64(48, true);
  if (!Number.isFinite(score) || !Number.isFinite(health)) {
    throw new Error("Non-finite binary frame header scalar");
  }
  const sceneIdStrIdx = view.getUint32(56, true);
  const totalBytes = view.getUint32(60, true);
  if (totalBytes !== bytes.byteLength) {
    throw new Error("Binary frame totalBytes does not match buffer length");
  }
  const sections: BinarySectionDescriptor[] = [];
  for (let index = 0; index < NATIVE_BINARY_SECTION_COUNT; index += 1) {
    const base = 64 + index * 16;
    const offset = view.getUint32(base, true);
    const length = view.getUint32(base + 4, true);
    const stride = view.getUint32(base + 8, true);
    const count = view.getUint32(base + 12, true);
    if ((length > 0 && offset < NATIVE_BINARY_FRAME_HEADER_BYTES) || offset + length > totalBytes) {
      throw new Error(`Binary frame section ${index} exceeds buffer bounds`);
    }
    if (stride > 1 && stride * count !== length) {
      throw new Error(`Binary frame section ${index} stride/count mismatch`);
    }
    sections.push({ offset, length, stride, count });
  }
  return { dimension, flags, frameSeq, tick, generation, score, health, sceneIdStrIdx, totalBytes, sections };
}

/** Always reads the current HEAPU8 after a WASM call and validates bounds against it. */
export function readCheckedWasmSlice(
  module: Pick<NativeWasmModule, "HEAPU8">,
  pointer: number,
  length: number,
  maxBytes: number = NATIVE_BROWSER_MAX_MESSAGE_BYTES
): Uint8Array {
  const heap = module.HEAPU8;
  if (heap.buffer.byteLength === 0) {
    throw new Error("WASM HEAPU8 view is detached");
  }
  if (!Number.isSafeInteger(pointer) || !Number.isSafeInteger(length) ||
      pointer < 0 || length < 1 || length > maxBytes || pointer + length > heap.byteLength) {
    throw new Error("Invalid native WASM byte range");
  }
  return heap.subarray(pointer, pointer + length);
}

export interface BinaryFrameBufferLease {
  readonly buffer: ArrayBuffer;
  readonly leaseId: number;
}

/** Bounded pool of transferable ArrayBuffers owned by the worker and recycled by the main thread. */
export class BinaryFrameBufferPool {
  private readonly available: ArrayBuffer[] = [];
  private readonly availableSet = new WeakSet<ArrayBuffer>();
  private readonly activeLeases = new Set<number>();
  private readonly bufferToLease = new WeakMap<ArrayBuffer, number>();
  private nextLeaseId = 1;
  private allocatedCount = 0;

  constructor(
    readonly maxBuffers: number = 3,
    private readonly initialByteLength: number = 65536,
    private readonly maxByteLength: number = NATIVE_BROWSER_MAX_MESSAGE_BYTES
  ) {
    if (!Number.isInteger(maxBuffers) || maxBuffers < 1 || maxBuffers > 16) {
      throw new Error("Binary frame buffer pool size must be an integer between 1 and 16");
    }
    if (!Number.isInteger(initialByteLength) || initialByteLength < 256 || initialByteLength > maxByteLength) {
      throw new Error("Invalid binary frame buffer initial capacity");
    }
  }

  get inFlight(): number { return this.activeLeases.size; }
  get availableCount(): number { return this.available.length; }
  get allocated(): number { return this.allocatedCount; }

  private nextCapacity(requiredBytes: number): number {
    if (!Number.isSafeInteger(requiredBytes) || requiredBytes < 1 || requiredBytes > this.maxByteLength) {
      throw new Error("Requested binary frame buffer exceeds budget");
    }
    let capacity = this.initialByteLength;
    while (capacity < requiredBytes && capacity < this.maxByteLength) {
      capacity = Math.min(this.maxByteLength, capacity * 2);
    }
    return Math.max(capacity, requiredBytes);
  }

  acquireLease(requiredBytes: number): BinaryFrameBufferLease | null {
    const minCapacity = this.nextCapacity(requiredBytes);
    let buffer: ArrayBuffer | null = null;
    while (this.available.length > 0) {
      const candidate = this.available.pop();
      if (!candidate) { continue; }
      this.availableSet.delete(candidate);
      if (candidate.byteLength === 0) { continue; }
      if (candidate.byteLength >= requiredBytes) {
        buffer = candidate;
      } else {
        this.allocatedCount += 1;
        buffer = new ArrayBuffer(minCapacity);
      }
      break;
    }
    if (buffer === null) {
      if (this.activeLeases.size >= this.maxBuffers) { return null; }
      this.allocatedCount += 1;
      buffer = new ArrayBuffer(minCapacity);
    }
    const leaseId = this.nextLeaseId++;
    this.activeLeases.add(leaseId);
    this.bufferToLease.set(buffer, leaseId);
    return { buffer, leaseId };
  }

  acquire(requiredBytes: number): ArrayBuffer | null {
    return this.acquireLease(requiredBytes)?.buffer ?? null;
  }

  release(buffer: ArrayBuffer, leaseId?: number): boolean {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0 || buffer.byteLength > this.maxByteLength) {
      return false;
    }
    if (this.availableSet.has(buffer)) {
      return false;
    }
    let resolvedLeaseId: number | undefined;
    if (leaseId !== undefined) {
      if (!Number.isSafeInteger(leaseId) || !this.activeLeases.has(leaseId)) {
        return false;
      }
      resolvedLeaseId = leaseId;
    } else {
      const tracked = this.bufferToLease.get(buffer);
      if (tracked === undefined || !this.activeLeases.has(tracked)) {
        return false;
      }
      resolvedLeaseId = tracked;
    }
    this.activeLeases.delete(resolvedLeaseId);
    this.bufferToLease.delete(buffer);
    if (this.available.length >= this.maxBuffers) { return false; }
    this.available.push(buffer);
    this.availableSet.add(buffer);
    return true;
  }
}

/** The browser adapter owns this module and never exports borrowed WASM views. */
export interface NativeWasmModule {
  readonly HEAPU8: Uint8Array;
  _malloc(bytes: number): number;
  _free(pointer: number): void;
  _ng_create(): number;
  _ng_dispatch(context: number, pointer: number, bytes: number): number;
  _ng_response_pointer(context: number): number;
  _ng_response_length(context: number): number;
  _ng_destroy(context: number): void;
  _ng_step_binary?(context: number, inputPointer: number, inputBytes: number): number;
  _ng_frame_binary?(context: number, sessionIdPointer: number, sessionIdBytes: number): number;
  _ng_binary_frame_pointer?(context: number): number;
  _ng_binary_frame_length?(context: number): number;
  _ng_binary_frame_seq?(context: number): number;
  _ng_binary_error_pointer?(context: number): number;
  _ng_binary_error_length?(context: number): number;
  _ng_push_packet?(context: number, packetPointer: number, packetBytes: number): number;
  _ng_pop_packet?(context: number): number;
  _ng_packet_pointer?(context: number): number;
  _ng_packet_length?(context: number): number;
  _ng_mp_connect?(context: number, configPointer: number, configBytes: number): number;
  _ng_mp_disconnect?(context: number, reasonCode: number): number;
  _ng_mp_poll?(context: number, nowMs: number, renderDt: number): number;
  _ng_mp_submit_input?(context: number, inputPointer: number, inputBytes: number, nowMs: number, fixedDt: number): number;
  _ng_mp_suspend?(context: number, nowMs: number, disconnectTransport: number): number;
  _ng_mp_resume?(context: number, nowMs: number, transportReconnected: number): number;
  _ng_mp_diagnostics?(context: number, nowMs: number): number;
  readonly FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, bytes: Uint8Array): void;
    unlink(path: string): void;
  };
}

export const nativeMultiplayerConnectionState = z.enum(["disconnected", "joining", "joined", "suspended", "rejected"]);
export type NativeMultiplayerConnectionState = z.infer<typeof nativeMultiplayerConnectionState>;

export const nativeMultiplayerDiagnostics = z.strictObject({
  active: z.boolean(),
  connected: z.boolean(),
  connectionState: nativeMultiplayerConnectionState,
  playerId: z.number().int().nonnegative(),
  spawnSlot: z.number().int().nonnegative(),
  matchEpoch: z.number().int().nonnegative(),
  serverTick: z.number().int().nonnegative(),
  snapshotId: z.number().int().nonnegative(),
  sceneId: z.string(),
  controlledEntityId: z.string(),
  rttMs: z.number().finite().nonnegative(),
  jitterMs: z.number().finite().nonnegative(),
  correctionMeters: z.number().finite().nonnegative(),
  maxCorrectionMeters: z.number().finite().nonnegative(),
  p95CorrectionMeters: z.number().finite().nonnegative(),
  downstreamBytesPerSec: z.number().int().nonnegative(),
  upstreamBytesPerSec: z.number().int().nonnegative(),
  bytesReceived: z.number().int().nonnegative(),
  bytesSent: z.number().int().nonnegative(),
  packetsReceived: z.number().int().nonnegative(),
  packetsSent: z.number().int().nonnegative(),
  baselinesReceived: z.number().int().nonnegative(),
  deltasReceived: z.number().int().nonnegative(),
  baselineRequestsSent: z.number().int().nonnegative(),
  lastInputSeqSent: z.number().int().nonnegative(),
  lastAckedInputSeq: z.number().int().nonnegative(),
  inboundQueueDepth: z.number().int().nonnegative(),
  outboundQueueDepth: z.number().int().nonnegative(),
  rejectReason: z.string().nullable(),
  lastError: z.string()
});
export type NativeMultiplayerDiagnostics = z.infer<typeof nativeMultiplayerDiagnostics>;

export interface NativeMultiplayerConnectConfig {
  readonly sessionId?: string;
  readonly buildIdentity?: string;
  readonly documentDigest?: string;
  readonly assetManifestDigest?: string;
  readonly nowMs: number;
  readonly pingIntervalMs?: number;
  readonly baselineRetryIntervalMs?: number;
}

export type NativeBinaryWasmPollResult = NativeBinaryWasmStepResult | { readonly status: "no_frame" };

export type NativeBinaryWasmStepResult =
  | {
      readonly status: "ok";
      readonly visualSkipped: false;
      readonly frameSeq: number;
      readonly byteLength: number;
      readonly buffer: ArrayBuffer;
      readonly header: BinaryFrameHeaderSummary;
    }
  | {
      readonly status: "ok";
      readonly visualSkipped: true;
      readonly frameSeq: number;
      readonly byteLength: number;
      readonly sideEffectBuffer: ArrayBuffer | null;
      readonly header: BinaryFrameHeaderSummary;
    }
  | {
      readonly status: "error";
      readonly message: string;
    };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export class NativePacketQueueError extends Error {
  constructor(message: string, readonly isBackpressure: boolean) {
    super(message);
    this.name = "NativePacketQueueError";
  }
}

export class NativeWasmDispatcher {
  private context: number;
  constructor(private readonly module: NativeWasmModule) {
    this.context = module._ng_create();
    if (!this.context) { throw new Error("Native WASM dispatcher creation failed"); }
  }

  supportsBinary(): boolean {
    return typeof this.module._ng_step_binary === "function" &&
      typeof this.module._ng_frame_binary === "function" &&
      typeof this.module._ng_binary_frame_pointer === "function" &&
      typeof this.module._ng_binary_frame_length === "function" &&
      typeof this.module._ng_binary_frame_seq === "function";
  }

  supportsMultiplayer(): boolean {
    return this.supportsBinary() &&
      typeof this.module._ng_push_packet === "function" &&
      typeof this.module._ng_pop_packet === "function" &&
      typeof this.module._ng_packet_pointer === "function" &&
      typeof this.module._ng_packet_length === "function" &&
      typeof this.module._ng_mp_connect === "function" &&
      typeof this.module._ng_mp_disconnect === "function" &&
      typeof this.module._ng_mp_poll === "function" &&
      typeof this.module._ng_mp_submit_input === "function" &&
      typeof this.module._ng_mp_suspend === "function" &&
      typeof this.module._ng_mp_resume === "function" &&
      typeof this.module._ng_mp_diagnostics === "function";
  }

  private readBinaryError(): string {
    const ptrFn = this.module._ng_binary_error_pointer;
    const lenFn = this.module._ng_binary_error_length;
    if (!ptrFn || !lenFn) { return "Native binary operation failed"; }
    const length = lenFn(this.context);
    if (!Number.isSafeInteger(length) || length <= 0) { return "Native binary operation failed"; }
    const pointer = ptrFn(this.context);
    const slice = readCheckedWasmSlice(this.module, pointer, length, 65536);
    return decoder.decode(slice.slice());
  }

  private exportCurrentBinaryFrame(
    acquireBuffer: (byteLength: number) => ArrayBuffer | null,
    shouldDeliverSideEffects?: (header: BinaryFrameHeaderSummary) => boolean
  ): NativeBinaryWasmStepResult {
    const pointer = this.module._ng_binary_frame_pointer!(this.context);
    const length = this.module._ng_binary_frame_length!(this.context);
    const seq = this.module._ng_binary_frame_seq!(this.context);
    // Always re-fetch HEAPU8 after WASM calls so memory growth never leaves a detached view.
    const slice = readCheckedWasmSlice(this.module, pointer, length, NATIVE_BROWSER_MAX_MESSAGE_BYTES);
    const header = inspectBinaryFrameHeader(slice);
    if ((header.frameSeq >>> 0) !== (seq >>> 0)) {
      throw new Error("Binary frame sequence mismatch between ABI and header");
    }
    const pooled = acquireBuffer(length);
    if (pooled !== null) {
      if (pooled.byteLength < length) {
        throw new Error("Acquired transfer buffer is smaller than binary frame");
      }
      new Uint8Array(pooled, 0, length).set(slice);
      return { status: "ok", visualSkipped: false, frameSeq: header.frameSeq, byteLength: length, buffer: pooled, header };
    }
    const sideEffectBuffer = shouldDeliverSideEffects?.(header) ? slice.slice().buffer : null;
    return { status: "ok", visualSkipped: true, frameSeq: header.frameSeq, byteLength: length, sideEffectBuffer, header };
  }

  dispatch(request: unknown): unknown {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    const bytes = encoder.encode(JSON.stringify(request));
    if (bytes.byteLength > NATIVE_BROWSER_MAX_MESSAGE_BYTES) { throw new Error("Native request exceeds byte budget"); }
    const pointer = this.module._malloc(bytes.byteLength || 1);
    if (!pointer) { throw new Error("Native request allocation failed"); }
    try {
      const writeHeap = this.module.HEAPU8;
      if (pointer < 0 || pointer + bytes.byteLength > writeHeap.byteLength) {
        throw new Error("Invalid native request byte range");
      }
      writeHeap.set(bytes, pointer);
      const status = this.module._ng_dispatch(this.context, pointer, bytes.byteLength);
      if (status !== 0 && status !== 1) { throw new Error("Native WASM dispatcher rejected its context"); }
      const resultPointer = this.module._ng_response_pointer(this.context);
      const length = this.module._ng_response_length(this.context);
      // Memory can grow during dispatch. Read the current heap and copy before free or another call.
      const result = readCheckedWasmSlice(this.module, resultPointer, length, NATIVE_BROWSER_MAX_MESSAGE_BYTES).slice();
      return JSON.parse(decoder.decode(result));
    } finally { this.module._free(pointer); }
  }

  stepBinary(
    inputBytes: Uint8Array,
    acquireBuffer: (byteLength: number) => ArrayBuffer | null,
    shouldDeliverSideEffects?: (header: BinaryFrameHeaderSummary) => boolean
  ): NativeBinaryWasmStepResult {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsBinary()) { throw new Error("Native WASM module does not support binary frame transfer"); }
    if (inputBytes.byteLength < NATIVE_BINARY_INPUT_HEADER_BYTES || inputBytes.byteLength > NATIVE_BINARY_MAX_INPUT_BYTES) {
      throw new Error("Native binary input exceeds byte budget");
    }
    const pointer = this.module._malloc(inputBytes.byteLength);
    if (!pointer) { throw new Error("Native binary input allocation failed"); }
    try {
      // Re-fetch HEAPU8 after _malloc in case allocation grew WASM linear memory.
      const writeHeap = this.module.HEAPU8;
      if (writeHeap.buffer.byteLength === 0 || pointer < 0 || pointer + inputBytes.byteLength > writeHeap.byteLength) {
        throw new Error("Invalid native binary input byte range");
      }
      writeHeap.set(inputBytes, pointer);
      const status = this.module._ng_step_binary!(this.context, pointer, inputBytes.byteLength);
      if (status === 1) { return { status: "error", message: this.readBinaryError() }; }
      if (status !== 0) { throw new Error("Native WASM binary step rejected its context"); }
      return this.exportCurrentBinaryFrame(acquireBuffer, shouldDeliverSideEffects);
    } finally { this.module._free(pointer); }
  }

  frameBinary(
    sessionId: string,
    acquireBuffer: (byteLength: number) => ArrayBuffer | null,
    shouldDeliverSideEffects?: (header: BinaryFrameHeaderSummary) => boolean
  ): NativeBinaryWasmStepResult {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsBinary()) { throw new Error("Native WASM module does not support binary frame transfer"); }
    const bytes = encoder.encode(sessionId);
    if (bytes.byteLength < 1 || bytes.byteLength > 128) {
      throw new Error("Invalid binary frame session ID");
    }
    const pointer = this.module._malloc(bytes.byteLength);
    if (!pointer) { throw new Error("Native binary session ID allocation failed"); }
    try {
      const writeHeap = this.module.HEAPU8;
      if (writeHeap.buffer.byteLength === 0 || pointer < 0 || pointer + bytes.byteLength > writeHeap.byteLength) {
        throw new Error("Invalid native session ID byte range");
      }
      writeHeap.set(bytes, pointer);
      const status = this.module._ng_frame_binary!(this.context, pointer, bytes.byteLength);
      if (status === 1) { return { status: "error", message: this.readBinaryError() }; }
      if (status !== 0) { throw new Error("Native WASM binary frame export rejected its context"); }
      return this.exportCurrentBinaryFrame(acquireBuffer, shouldDeliverSideEffects);
    } finally { this.module._free(pointer); }
  }

  pushPacket(packetBytes: Uint8Array): void {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.module._ng_push_packet) { throw new Error("Native WASM module does not support packet transfer"); }
    if (packetBytes.byteLength < 1 || packetBytes.byteLength > NATIVE_BINARY_MAX_PACKET_BYTES) {
      throw new Error("Native packet exceeds byte budget");
    }
    const pointer = this.module._malloc(packetBytes.byteLength);
    if (!pointer) { throw new Error("Native packet allocation failed"); }
    try {
      const writeHeap = this.module.HEAPU8;
      if (writeHeap.buffer.byteLength === 0 || pointer < 0 || pointer + packetBytes.byteLength > writeHeap.byteLength) {
        throw new Error("Invalid native packet byte range");
      }
      writeHeap.set(packetBytes, pointer);
      const status = this.module._ng_push_packet(this.context, pointer, packetBytes.byteLength);
      if (status === 1) {
        const message = this.readBinaryError();
        const isBackpressure = /queue|budget|full|limit/i.test(message);
        throw new NativePacketQueueError(message, isBackpressure);
      }
      if (status !== 0) { throw new Error("Native WASM packet enqueue rejected its context"); }
    } finally { this.module._free(pointer); }
  }

  popPacket(): ArrayBuffer | null {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.module._ng_pop_packet || !this.module._ng_packet_pointer || !this.module._ng_packet_length) {
      throw new Error("Native WASM module does not support packet transfer");
    }
    const status = this.module._ng_pop_packet(this.context);
    if (status === 0) { return null; }
    if (status !== 1) { throw new Error("Native WASM packet dequeue rejected its context"); }
    const pointer = this.module._ng_packet_pointer(this.context);
    const length = this.module._ng_packet_length(this.context);
    return readCheckedWasmSlice(this.module, pointer, length, NATIVE_BINARY_MAX_PACKET_BYTES).slice().buffer;
  }

  mpConnect(config: NativeMultiplayerConnectConfig): void {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsMultiplayer()) { throw new Error("Native WASM module does not support multiplayer"); }
    const bytes = encoder.encode(JSON.stringify(config));
    if (bytes.byteLength < 2 || bytes.byteLength > 65536) {
      throw new Error("Native multiplayer connect config exceeds byte budget");
    }
    const pointer = this.module._malloc(bytes.byteLength);
    if (!pointer) { throw new Error("Native multiplayer config allocation failed"); }
    try {
      const writeHeap = this.module.HEAPU8;
      if (writeHeap.buffer.byteLength === 0 || pointer < 0 || pointer + bytes.byteLength > writeHeap.byteLength) {
        throw new Error("Invalid native multiplayer config byte range");
      }
      writeHeap.set(bytes, pointer);
      const status = this.module._ng_mp_connect!(this.context, pointer, bytes.byteLength);
      if (status === 1) { throw new Error(this.readBinaryError()); }
      if (status !== 0) { throw new Error("Native WASM multiplayer connect rejected its context"); }
    } finally { this.module._free(pointer); }
  }

  mpDisconnect(reasonCode: number = 8): void {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsMultiplayer()) { throw new Error("Native WASM module does not support multiplayer"); }
    const status = this.module._ng_mp_disconnect!(this.context, reasonCode);
    if (status === 1) { throw new Error(this.readBinaryError()); }
    if (status !== 0) { throw new Error("Native WASM multiplayer disconnect rejected its context"); }
  }

  mpPoll(
    nowMs: number,
    renderDt: number,
    acquireBuffer: (byteLength: number) => ArrayBuffer | null,
    shouldDeliverSideEffects?: (header: BinaryFrameHeaderSummary) => boolean
  ): NativeBinaryWasmPollResult {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsMultiplayer()) { throw new Error("Native WASM module does not support multiplayer"); }
    const status = this.module._ng_mp_poll!(this.context, nowMs, renderDt);
    if (status === 1) { return { status: "error", message: this.readBinaryError() }; }
    if (status !== 0) { throw new Error("Native WASM multiplayer poll rejected its context"); }
    const length = this.module._ng_binary_frame_length!(this.context);
    if (length === 0) { return { status: "no_frame" }; }
    return this.exportCurrentBinaryFrame(acquireBuffer, shouldDeliverSideEffects);
  }

  mpSubmitInput(
    inputBytes: Uint8Array,
    nowMs: number,
    fixedDt: number,
    acquireBuffer: (byteLength: number) => ArrayBuffer | null,
    shouldDeliverSideEffects?: (header: BinaryFrameHeaderSummary) => boolean
  ): NativeBinaryWasmPollResult {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsMultiplayer()) { throw new Error("Native WASM module does not support multiplayer"); }
    if (inputBytes.byteLength < NATIVE_BINARY_INPUT_HEADER_BYTES || inputBytes.byteLength > NATIVE_BINARY_MAX_INPUT_BYTES) {
      throw new Error("Native binary input exceeds byte budget");
    }
    const pointer = this.module._malloc(inputBytes.byteLength);
    if (!pointer) { throw new Error("Native binary input allocation failed"); }
    try {
      const writeHeap = this.module.HEAPU8;
      if (writeHeap.buffer.byteLength === 0 || pointer < 0 || pointer + inputBytes.byteLength > writeHeap.byteLength) {
        throw new Error("Invalid native binary input byte range");
      }
      writeHeap.set(inputBytes, pointer);
      const status = this.module._ng_mp_submit_input!(this.context, pointer, inputBytes.byteLength, nowMs, fixedDt);
      if (status === 1) { return { status: "error", message: this.readBinaryError() }; }
      if (status !== 0) { throw new Error("Native WASM multiplayer input rejected its context"); }
      const length = this.module._ng_binary_frame_length!(this.context);
      if (length === 0) { return { status: "no_frame" }; }
      return this.exportCurrentBinaryFrame(acquireBuffer, shouldDeliverSideEffects);
    } finally { this.module._free(pointer); }
  }

  mpSuspend(nowMs: number, disconnectTransport: boolean = false): void {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsMultiplayer()) { throw new Error("Native WASM module does not support multiplayer"); }
    const status = this.module._ng_mp_suspend!(this.context, nowMs, disconnectTransport ? 1 : 0);
    if (status === 1) { throw new Error(this.readBinaryError()); }
    if (status !== 0) { throw new Error("Native WASM multiplayer suspend rejected its context"); }
  }

  mpResume(nowMs: number, transportReconnected: boolean = false): void {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsMultiplayer()) { throw new Error("Native WASM module does not support multiplayer"); }
    const status = this.module._ng_mp_resume!(this.context, nowMs, transportReconnected ? 1 : 0);
    if (status === 1) { throw new Error(this.readBinaryError()); }
    if (status !== 0) { throw new Error("Native WASM multiplayer resume rejected its context"); }
  }

  mpDiagnostics(nowMs: number): NativeMultiplayerDiagnostics {
    if (!this.context) { throw new Error("Native WASM dispatcher is closed"); }
    if (!this.supportsMultiplayer()) { throw new Error("Native WASM module does not support multiplayer"); }
    const status = this.module._ng_mp_diagnostics!(this.context, nowMs);
    if (status === 1) { throw new Error(this.readBinaryError()); }
    if (status !== 0) { throw new Error("Native WASM multiplayer diagnostics rejected its context"); }
    const pointer = this.module._ng_response_pointer(this.context);
    const length = this.module._ng_response_length(this.context);
    const raw = readCheckedWasmSlice(this.module, pointer, length, 65536).slice();
    return nativeMultiplayerDiagnostics.parse(JSON.parse(decoder.decode(raw)));
  }

  close(): void {
    if (this.context) { this.module._ng_destroy(this.context); this.context = 0; }
  }
}
