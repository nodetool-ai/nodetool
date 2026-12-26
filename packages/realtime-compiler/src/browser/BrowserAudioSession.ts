// TypeScript browser audio session loading WP16 RealtimePlan IR into the
// AudioWorklet wasm32 executor (design 10.5, 14.5).

import { compileRealtimeGraph } from "../compileRealtimeGraph.js";
import type { CompileInput, CompileResult, RealtimePlan } from "../Types.js";
import {
  REALTIME_AUDIO_PROCESSOR_NAME,
  resolveEventTypeCode,
  selectParamTransport,
  type BrowserAudioEvent,
  type BrowserAudioStats,
  type ParamTransportMode,
  type ParamTransportSelectionOptions,
  type PlanLoadReport,
  type PreparedAudioBufferSlot,
  type WorkletToMainMessage,
} from "./BrowserAudioWorkletProtocol.js";
import { createSharedParamBuffer, SharedParamWriter } from "./SharedParamTable.js";

export interface BrowserMessagePortLike {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

export interface BrowserAudioWorkletNodeLike {
  readonly port: BrowserMessagePortLike;
  onprocessorerror?: ((event: ErrorEvent) => void) | null;
  connect?(destination: AudioNode): AudioNode;
  disconnect?(): void;
}

export interface BrowserAudioContextLike {
  readonly sampleRate: number;
  readonly audioWorklet?: {
    addModule(moduleUrl: string): Promise<void>;
  };
}

export interface BrowserAudioWorkletNodeOptions {
  readonly numberOfInputs: number;
  readonly numberOfOutputs: number;
  readonly outputChannelCount: number[];
  readonly processorOptions: {
    readonly wasmModule?: WebAssembly.Module;
    readonly wasmBinary?: ArrayBuffer | Uint8Array;
    readonly sharedParamBuffer?: SharedArrayBuffer;
    readonly outputSinkIndex?: number;
    readonly fifoCapacity: number;
  };
}

export type AudioWorkletNodeFactory = (
  context: BrowserAudioContextLike,
  processorName: string,
  options: BrowserAudioWorkletNodeOptions,
) => BrowserAudioWorkletNodeLike;

export interface BrowserAudioSessionOptions extends ParamTransportSelectionOptions {
  readonly workletModuleUrl?: string;
  readonly skipAddModule?: boolean;
  readonly wasmModule?: WebAssembly.Module;
  readonly wasmBinary?: ArrayBuffer | Uint8Array;
  readonly outputChannels?: 1 | 2;
  readonly outputSinkIndex?: number;
  readonly sharedParamCapacity?: number;
  readonly fifoCapacity?: number;
  readonly readyTimeoutMs?: number;
  readonly nodeFactory?: AudioWorkletNodeFactory;
}

export type CompileAndLoadResult =
  | { readonly status: "ok"; readonly plan: RealtimePlan; readonly report: PlanLoadReport }
  | { readonly status: "compile-error"; readonly result: Extract<CompileResult, { status: "error" }> }
  | { readonly status: "load-error"; readonly plan: RealtimePlan; readonly error: string };

interface PendingRequest {
  readonly resolve: (value: WorkletToMainMessage) => void;
  readonly reject: (reason: Error) => void;
}

function defaultNodeFactory(
  context: BrowserAudioContextLike,
  processorName: string,
  options: BrowserAudioWorkletNodeOptions,
): BrowserAudioWorkletNodeLike {
  if (globalThis.AudioWorkletNode === undefined || globalThis.BaseAudioContext === undefined) {
    throw new Error("AudioWorkletNode is unavailable in this environment");
  }
  if (!(context instanceof globalThis.BaseAudioContext)) {
    throw new Error("Default AudioWorkletNode factory requires a BaseAudioContext instance");
  }
  return new globalThis.AudioWorkletNode(context, processorName, options);
}

export class BrowserAudioSession {
  readonly paramTransport: ParamTransportMode;
  readonly node: BrowserAudioWorkletNodeLike;
  private readonly sharedWriter: SharedParamWriter | null;
  private readonly pending = new Map<number, PendingRequest>();
  private nextRequestId = 1;
  private activePlan: RealtimePlan | null = null;
  private activeReport: PlanLoadReport | null = null;
  private disposed = false;

  private constructor(
    node: BrowserAudioWorkletNodeLike,
    paramTransport: ParamTransportMode,
    sharedWriter: SharedParamWriter | null,
  ) {
    this.node = node;
    this.paramTransport = paramTransport;
    this.sharedWriter = sharedWriter;
  }

  static async create(
    context: BrowserAudioContextLike,
    options: BrowserAudioSessionOptions = {},
  ): Promise<BrowserAudioSession> {
    if (!options.skipAddModule) {
      if (options.workletModuleUrl === undefined) {
        throw new Error("workletModuleUrl is required unless skipAddModule is true");
      }
      if (context.audioWorklet === undefined) {
        throw new Error("AudioContext.audioWorklet is unavailable");
      }
      await context.audioWorklet.addModule(options.workletModuleUrl);
    }

    const transport = selectParamTransport(options);
    const sharedBuffer =
      transport === "shared-memory"
        ? createSharedParamBuffer(options.sharedParamCapacity ?? 256)
        : undefined;
    const sharedWriter = sharedBuffer !== undefined ? new SharedParamWriter(sharedBuffer) : null;

    const factory = options.nodeFactory ?? defaultNodeFactory;
    const node = factory(context, REALTIME_AUDIO_PROCESSOR_NAME, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [options.outputChannels ?? 2],
      processorOptions: {
        wasmModule: options.wasmModule,
        wasmBinary: options.wasmBinary,
        sharedParamBuffer: sharedBuffer,
        outputSinkIndex: options.outputSinkIndex,
        fifoCapacity: options.fifoCapacity ?? 4096,
      },
    });

    const session = new BrowserAudioSession(node, transport, sharedWriter);
    await session.attachAndAwaitReady(options.readyTimeoutMs ?? 15000);
    return session;
  }

  get plan(): RealtimePlan | null {
    return this.activePlan;
  }

  get report(): PlanLoadReport | null {
    return this.activeReport;
  }

  private attachAndAwaitReady(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`AudioWorklet processor did not become ready within ${timeoutMs} ms`));
        }
      }, timeoutMs);

      this.node.onprocessorerror = () => {
        const error = new Error("AudioWorklet processor threw an unhandled error");
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
        this.rejectAllPending(error);
      };

      this.node.port.onmessage = (event) => {
        // SAFETY: Worklet port only emits WorkletToMainMessage objects from RealtimeAudioWorkletCore.
        const message = event.data as WorkletToMainMessage;
        if (message.type === "ready") {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
          return;
        }
        if (message.type === "error") {
          const error = new Error(message.message);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(error);
          }
          this.rejectAllPending(error);
          return;
        }
        const entry = this.pending.get(message.requestId);
        if (entry !== undefined) {
          this.pending.delete(message.requestId);
          entry.resolve(message);
        }
      };
    });
  }

  async loadPlan(
    plan: RealtimePlan,
    slots: readonly PreparedAudioBufferSlot[] = [],
    options?: { readonly tempo?: number },
  ): Promise<PlanLoadReport> {
    this.ensureOpen();
    const requestId = this.nextRequestId++;
    const responsePromise = this.awaitRequest(requestId);
    this.node.port.postMessage({
      type: "load-plan",
      requestId,
      planJson: JSON.stringify(plan),
      slots: slots.map((slot) => ({
        id: slot.id,
        sampleRate: slot.sampleRate,
        channels: slot.channels,
        samples: slot.samples,
      })),
      tempo: options?.tempo,
    });

    const response = await responsePromise;
    if (response.type !== "plan-loaded") {
      throw new Error(`Unexpected response type for load-plan: ${response.type}`);
    }
    if (!response.ok || response.report === undefined) {
      throw new Error(response.error ?? "Plan load rejected by AudioWorklet");
    }

    this.activePlan = plan;
    this.activeReport = response.report;
    this.configureSharedWriter(plan, response.report, response.paramEpoch);

    return response.report;
  }

  async compileAndLoad(
    input: CompileInput,
    slots: readonly PreparedAudioBufferSlot[] = [],
    options?: { readonly tempo?: number },
  ): Promise<CompileAndLoadResult> {
    const compiled = compileRealtimeGraph(input);
    if (compiled.status === "error") {
      return { status: "compile-error", result: compiled };
    }
    try {
      const report = await this.loadPlan(compiled.plan, slots, options);
      return { status: "ok", plan: compiled.plan, report };
    } catch (error) {
      return {
        status: "load-error",
        plan: compiled.plan,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  setParam(slot: number, value: number): boolean {
    this.ensureOpen();
    if (!Number.isFinite(value)) {
      return false;
    }
    if (this.sharedWriter !== null) {
      return this.sharedWriter.setSlotValue(slot, value);
    }
    this.node.port.postMessage({ type: "param", slot, value });
    return true;
  }

  setParams(entries: readonly (readonly [number, number])[]): boolean {
    this.ensureOpen();
    if (this.sharedWriter !== null) {
      let ok = true;
      for (const [slot, value] of entries) {
        ok = this.sharedWriter.setSlotValue(slot, value) && ok;
      }
      return ok;
    }
    const filtered = entries.filter(([, value]) => Number.isFinite(value));
    if (filtered.length > 0) {
      this.node.port.postMessage({ type: "params", entries: filtered });
    }
    return filtered.length === entries.length;
  }

  sendEvent(event: BrowserAudioEvent): void {
    this.ensureOpen();
    this.node.port.postMessage({
      type: "event",
      node: event.node,
      eventType: resolveEventTypeCode(event.type),
      streamFrame: event.streamFrame,
      value: event.value ?? 0,
    });
  }

  setTempo(beatsPerSecond: number): void {
    this.ensureOpen();
    if (!Number.isFinite(beatsPerSecond) || beatsPerSecond <= 0) {
      return;
    }
    this.node.port.postMessage({ type: "set-tempo", beatsPerSecond });
  }

  async reset(): Promise<void> {
    this.ensureOpen();
    const requestId = this.nextRequestId++;
    const responsePromise = this.awaitRequest(requestId);
    this.node.port.postMessage({ type: "reset", requestId });
    const response = await responsePromise;
    if (response.type !== "reset-done") {
      throw new Error(`Unexpected response type for reset: ${response.type}`);
    }
    this.configureSharedWriter(this.activePlan, this.activeReport, response.paramEpoch);
  }

  async getStats(): Promise<BrowserAudioStats> {
    this.ensureOpen();
    const requestId = this.nextRequestId++;
    const responsePromise = this.awaitRequest(requestId);
    this.node.port.postMessage({ type: "get-stats", requestId });
    const response = await responsePromise;
    if (response.type !== "stats") {
      throw new Error(`Unexpected response type for get-stats: ${response.type}`);
    }
    return response.stats;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.node.disconnect?.();
    this.node.port.onmessage = null;
    this.rejectAllPending(new Error("BrowserAudioSession disposed"));
  }

  private configureSharedWriter(
    plan: RealtimePlan | null,
    report: PlanLoadReport | null,
    paramEpoch?: number,
  ): void {
    if (this.sharedWriter === null) {
      return;
    }
    if (plan === null || report === null) {
      this.sharedWriter.configureSlots([], [], paramEpoch);
      return;
    }
    const defaults = new Map<number, number>();
    for (const param of plan.params) {
      // Audio slots hold scalars. A vector value belongs to a render param.
      if (typeof param.value === "number") {
        defaults.set(param.slot, param.value);
      }
    }
    const initialValues = report.paramSlots.map((slot) => defaults.get(slot) ?? 0);
    this.sharedWriter.configureSlots(report.paramSlots, initialValues, paramEpoch);
  }

  private ensureOpen(): void {
    if (this.disposed) {
      throw new Error("BrowserAudioSession is disposed");
    }
  }

  private awaitRequest(requestId: number): Promise<WorkletToMainMessage> {
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
    });
  }

  private rejectAllPending(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
  }
}
