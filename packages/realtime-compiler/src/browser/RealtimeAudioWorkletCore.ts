// Core AudioWorklet processor logic wrapping the single wasm32 control+audio module
// (design 10.1, 10.5, 14.5). Zero heap allocations during quantum rendering.

import { AudioQuantumFifo } from "./AudioQuantumFifo.js";
import {
  REALTIME_AUDIO_PROCESSOR_NAME,
  type BrowserAudioStats,
  type MainToWorkletMessage,
  type MeterReading,
  type PlanLoadReport,
  type SerializedBufferSlot,
  type WorkletToMainMessage,
} from "./BrowserAudioWorkletProtocol.js";
import { SharedParamReader } from "./SharedParamTable.js";

export interface RealtimeAudioWasmModule {
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  HEAPF32: Float32Array;
  UTF8ToString(ptr: number): string;
  stringToUTF8(str: string, outPtr: number, maxBytesToWrite: number): void;
  lengthBytesUTF8(str: string): number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
  _nt_rt_audio_create(): number;
  _nt_rt_audio_destroy(engine: number): void;
  _nt_rt_audio_clear_slots(engine: number): void;
  _nt_rt_audio_stage_slot(
    engine: number,
    idPtr: number,
    idLen: number,
    sampleRate: number,
    channels: number,
    pcmPtr: number,
    sampleCount: number,
  ): number;
  _nt_rt_audio_load_plan(engine: number, jsonPtr: number, jsonLen: number): number;
  _nt_rt_audio_last_error(engine: number): number;
  _nt_rt_audio_reset(engine: number): void;
  _nt_rt_audio_set_tempo(engine: number, beatsPerSecond: number): void;
  _nt_rt_audio_has_plan(engine: number): number;
  _nt_rt_audio_sample_rate(engine: number): number;
  _nt_rt_audio_quantum(engine: number): number;
  _nt_rt_audio_channels(engine: number): number;
  _nt_rt_audio_sink_count(engine: number): number;
  _nt_rt_audio_playback_sink_index?(engine: number): number;
  _nt_rt_audio_sink_is_device?(engine: number, sinkIndex: number): number;
  _nt_rt_audio_node_count(engine: number): number;
  _nt_rt_audio_param_count(engine: number): number;
  _nt_rt_audio_param_slot_ids(engine: number): number;
  _nt_rt_audio_set_param_by_slot(engine: number, slotId: number, value: number): number;
  _nt_rt_audio_push_event(
    engine: number,
    node: number,
    type: number,
    streamFrame: number,
    value: number,
  ): number;
  _nt_rt_audio_process_quantum(engine: number, validSnapshot: number): number;
  _nt_rt_audio_sink_ptr(engine: number, sinkIndex: number): number;
  _nt_rt_audio_meter_peak(engine: number, nodeIndex: number, channel: number): number;
  _nt_rt_audio_meter_rms(engine: number, nodeIndex: number, channel: number): number;
  _nt_rt_audio_stream_frame(engine: number): number;
  _nt_rt_audio_non_finite_count(engine: number): number;
  _nt_rt_audio_late_event_count(engine: number): number;
  _nt_rt_audio_dropped_event_count(engine: number): number;
  _nt_rt_audio_linked_states(engine: number): number;
}

export type RealtimeAudioWasmFactory = (moduleArg?: {
  instantiateWasm?: (
    imports: WebAssembly.Imports,
    receiveInstance: (instance: WebAssembly.Instance) => void,
  ) => WebAssembly.Exports;
}) => Promise<RealtimeAudioWasmModule>;

export interface WorkletPortLike {
  postMessage(message: WorkletToMainMessage): void;
}

export interface RealtimeAudioProcessorOptions {
  readonly wasmModule?: WebAssembly.Module;
  readonly wasmBinary?: ArrayBuffer | Uint8Array;
  readonly sharedParamBuffer?: SharedArrayBuffer;
  readonly outputSinkIndex?: number;
  readonly fifoCapacity?: number;
}

export class RealtimeAudioWorkletCore {
  private wasm: RealtimeAudioWasmModule | null = null;
  private engine = 0;
  private fifo: AudioQuantumFifo | null = null;
  private readonly sharedReader: SharedParamReader | null;
  private readonly pendingMessages: MainToWorkletMessage[] = [];
  private readonly explicitOutputSinkIndex: number | undefined;
  private activePlaybackSinkIndex = -1;
  private readonly fifoCapacity: number;
  private readonly onSharedParamBound: (slotId: number, value: number) => void;
  private readonly produceQuantumBound: () => Float32Array | null;
  private activeChannels = 2;
  private activeQuantum = 128;
  private sharedReadContended = 0;
  private paramEpoch = 0;
  private ready = false;
  private failed = false;

  constructor(
    private readonly port: WorkletPortLike,
    private readonly wasmFactory: RealtimeAudioWasmFactory,
    options: RealtimeAudioProcessorOptions,
  ) {
    this.explicitOutputSinkIndex = options.outputSinkIndex;
    this.fifoCapacity = options.fifoCapacity ?? 4096;
    this.sharedReader =
      options.sharedParamBuffer !== undefined
        ? new SharedParamReader(options.sharedParamBuffer)
        : null;

    this.onSharedParamBound = (slotId: number, value: number) => {
      if (this.wasm !== null && this.engine !== 0) {
        this.wasm._nt_rt_audio_set_param_by_slot(this.engine, slotId, value);
      }
    };
    this.produceQuantumBound = () => this.renderOneQuantum();

    void this.initialize(options);
  }

  private async initialize(options: RealtimeAudioProcessorOptions): Promise<void> {
    let rejectInstantiate: ((reason: unknown) => void) | undefined;
    try {
      const { wasmModule, wasmBinary } = options;
      const instantiateFailed =
        wasmModule === undefined && wasmBinary !== undefined
          ? new Promise<never>((_resolve, reject) => {
              rejectInstantiate = reject;
            })
          : undefined;
      const moduleArg =
        wasmModule !== undefined || wasmBinary !== undefined
          ? {
              instantiateWasm: (
                imports: WebAssembly.Imports,
                receiveInstance: (instance: WebAssembly.Instance) => void,
              ) => {
                if (wasmModule !== undefined) {
                  const instance = new WebAssembly.Instance(wasmModule, imports);
                  receiveInstance(instance);
                } else if (wasmBinary !== undefined) {
                  try {
                    const buffer =
                      wasmBinary instanceof ArrayBuffer
                        ? wasmBinary
                        : wasmBinary.slice().buffer;
                    WebAssembly.instantiate(buffer, imports).then(
                      (result) => {
                        try {
                          receiveInstance(result.instance);
                        } catch (error) {
                          rejectInstantiate?.(error);
                        }
                      },
                      (error) => {
                        rejectInstantiate?.(error);
                      },
                    );
                  } catch (error) {
                    rejectInstantiate?.(error);
                  }
                }
                return {};
              },
            }
          : undefined;

      this.wasm =
        instantiateFailed !== undefined
          ? await Promise.race([
              Promise.resolve().then(() => this.wasmFactory(moduleArg)),
              instantiateFailed,
            ])
          : await this.wasmFactory(moduleArg);
      this.engine = this.wasm._nt_rt_audio_create();
      if (this.engine === 0) {
        throw new Error("Failed to allocate realtime audio engine in WebAssembly memory");
      }
      this.ready = true;
      for (const queued of this.pendingMessages) {
        this.handleMessage(queued);
      }
      this.pendingMessages.length = 0;
      this.port.postMessage({ type: "ready" });
    } catch (error) {
      this.failed = true;
      this.pendingMessages.length = 0;
      const message = error instanceof Error ? error.message : String(error);
      this.port.postMessage({ type: "error", message });
    } finally {
      rejectInstantiate = undefined;
    }
  }

  handleMessage(message: MainToWorkletMessage): void {
    if (!this.ready || this.wasm === null || this.engine === 0) {
      if (!this.failed) {
        this.pendingMessages.push(message);
      }
      return;
    }
    switch (message.type) {
      case "load-plan":
        this.loadPlan(message.requestId, message.planJson, message.slots, message.tempo);
        break;
      case "param":
        this.wasm._nt_rt_audio_set_param_by_slot(this.engine, message.slot, message.value);
        break;
      case "params":
        for (const [slot, value] of message.entries) {
          this.wasm._nt_rt_audio_set_param_by_slot(this.engine, slot, value);
        }
        break;
      case "event":
        this.wasm._nt_rt_audio_push_event(
          this.engine,
          message.node,
          message.eventType,
          message.streamFrame,
          message.value,
        );
        break;
      case "reset":
        this.wasm._nt_rt_audio_reset(this.engine);
        this.fifo?.reset();
        this.paramEpoch = (this.paramEpoch + 1) | 0;
        this.sharedReader?.resetCursor(this.paramEpoch);
        this.sharedReadContended = 0;
        this.port.postMessage({
          type: "reset-done",
          requestId: message.requestId,
          paramEpoch: this.paramEpoch,
        });
        break;
      case "set-tempo":
        this.wasm._nt_rt_audio_set_tempo(this.engine, message.beatsPerSecond);
        break;
      case "get-stats":
        this.port.postMessage({
          type: "stats",
          requestId: message.requestId,
          stats: this.collectStats(),
        });
        break;
    }
  }

  processBlock(outputs: readonly Float32Array[]): boolean {
    if (outputs.length === 0) {
      return true;
    }
    if (!this.ready || this.wasm === null || this.engine === 0 || this.fifo === null) {
      for (const channel of outputs) {
        channel.fill(0);
      }
      return true;
    }
    if (this.wasm._nt_rt_audio_has_plan(this.engine) === 0) {
      for (const channel of outputs) {
        channel.fill(0);
      }
      return true;
    }
    return this.fifo.renderBlock(outputs, this.produceQuantumBound);
  }

  private renderOneQuantum(): Float32Array | null {
    const wasm = this.wasm;
    if (wasm === null || this.engine === 0) {
      return null;
    }
    if (this.sharedReader !== null) {
      const readStats = this.sharedReader.readUpdated(this.onSharedParamBound);
      this.sharedReadContended += readStats.contended;
    }
    const ok = wasm._nt_rt_audio_process_quantum(this.engine, 1);
    if (ok === 0) {
      return null;
    }
    if (this.activePlaybackSinkIndex < 0) {
      return null;
    }
    const sinkPtr = wasm._nt_rt_audio_sink_ptr(this.engine, this.activePlaybackSinkIndex);
    if (sinkPtr === 0) {
      return null;
    }
    const start = sinkPtr >>> 2;
    return wasm.HEAPF32.subarray(start, start + this.activeChannels * this.activeQuantum);
  }

  private loadPlan(
    requestId: number,
    planJson: string,
    slots: readonly SerializedBufferSlot[],
    tempo?: number,
  ): void {
    const wasm = this.wasm;
    if (wasm === null || this.engine === 0) {
      this.port.postMessage({
        type: "plan-loaded",
        requestId,
        ok: false,
        error: "WASM audio engine not initialized",
      });
      return;
    }
    if (tempo !== undefined) {
      wasm._nt_rt_audio_set_tempo(this.engine, tempo);
    }
    wasm._nt_rt_audio_clear_slots(this.engine);
    for (const slot of slots) {
      const staged = this.stageSlot(wasm, slot);
      if (!staged) {
        const errPtr = wasm._nt_rt_audio_last_error(this.engine);
        this.port.postMessage({
          type: "plan-loaded",
          requestId,
          ok: false,
          error: wasm.UTF8ToString(errPtr),
        });
        return;
      }
    }

    const byteLen = wasm.lengthBytesUTF8(planJson);
    const jsonPtr = wasm._malloc(byteLen + 1);
    if (jsonPtr === 0) {
      this.port.postMessage({
        type: "plan-loaded",
        requestId,
        ok: false,
        error: "Failed to allocate plan JSON buffer in WebAssembly memory",
      });
      return;
    }
    let ok = 0;
    try {
      wasm.stringToUTF8(planJson, jsonPtr, byteLen + 1);
      ok = wasm._nt_rt_audio_load_plan(this.engine, jsonPtr, byteLen);
    } finally {
      wasm._free(jsonPtr);
    }

    if (ok === 0) {
      const errPtr = wasm._nt_rt_audio_last_error(this.engine);
      this.port.postMessage({
        type: "plan-loaded",
        requestId,
        ok: false,
        error: wasm.UTF8ToString(errPtr),
      });
      return;
    }

    const sampleRate = wasm._nt_rt_audio_sample_rate(this.engine);
    const quantum = wasm._nt_rt_audio_quantum(this.engine);
    const channels = wasm._nt_rt_audio_channels(this.engine);
    const sinkCount = wasm._nt_rt_audio_sink_count(this.engine);
    const nodeCount = wasm._nt_rt_audio_node_count(this.engine);
    const paramCount = wasm._nt_rt_audio_param_count(this.engine);
    const linkedStates = wasm._nt_rt_audio_linked_states(this.engine);
    // A8/S8: default playback selects the first kind === "device" sink and emits
    // silence (-1) when only tap/record sinks exist so internal taps never play.
    this.activePlaybackSinkIndex = this.resolvePlaybackSinkIndex(wasm, planJson);
    const paramSlots: number[] = [];
    const slotIdsPtr = wasm._nt_rt_audio_param_slot_ids(this.engine);
    if (slotIdsPtr !== 0 && paramCount > 0) {
      const base = slotIdsPtr >>> 2;
      for (let i = 0; i < paramCount; ++i) {
        paramSlots.push(wasm.HEAPU32[base + i]);
      }
    }

    if (this.fifo === null || this.activeChannels !== channels || this.activeQuantum !== quantum) {
      this.activeChannels = channels;
      this.activeQuantum = quantum;
      this.fifo = new AudioQuantumFifo(channels, quantum, this.fifoCapacity);
    }
    this.paramEpoch = (this.paramEpoch + 1) | 0;
    this.sharedReader?.resetCursor(this.paramEpoch);

    const report: PlanLoadReport = {
      sampleRate,
      quantum,
      channels,
      sinkCount,
      nodeCount,
      paramSlots,
      linkedStates,
    };
    this.port.postMessage({
      type: "plan-loaded",
      requestId,
      ok: true,
      report,
      paramEpoch: this.paramEpoch,
    });
  }

  private resolvePlaybackSinkIndex(wasm: RealtimeAudioWasmModule, planJson: string): number {
    if (this.explicitOutputSinkIndex !== undefined) {
      return this.explicitOutputSinkIndex;
    }
    if (typeof wasm._nt_rt_audio_playback_sink_index === "function") {
      return wasm._nt_rt_audio_playback_sink_index(this.engine);
    }
    try {
      const parsed: unknown = JSON.parse(planJson);
      if (typeof parsed !== "object" || parsed === null || !("audio" in parsed)) {
        return -1;
      }
      const audio: unknown = parsed.audio;
      if (typeof audio !== "object" || audio === null || !("sinks" in audio) || !Array.isArray(audio.sinks)) {
        return -1;
      }
      return audio.sinks.findIndex(
        (sink: unknown) => typeof sink === "object" && sink !== null && "kind" in sink && sink.kind === "device",
      );
    } catch {
      return -1;
    }
  }

  private stageSlot(wasm: RealtimeAudioWasmModule, slot: SerializedBufferSlot): boolean {
    const idBytes = wasm.lengthBytesUTF8(slot.id);
    const idPtr = wasm._malloc(idBytes + 1);
    const pcmBytes = slot.samples.length * Float32Array.BYTES_PER_ELEMENT;
    const pcmPtr = wasm._malloc(pcmBytes);
    if (idPtr === 0 || pcmPtr === 0) {
      if (idPtr !== 0) {
        wasm._free(idPtr);
      }
      if (pcmPtr !== 0) {
        wasm._free(pcmPtr);
      }
      return false;
    }
    try {
      wasm.stringToUTF8(slot.id, idPtr, idBytes + 1);
      wasm.HEAPF32.set(slot.samples, pcmPtr >>> 2);
      return (
        wasm._nt_rt_audio_stage_slot(
          this.engine,
          idPtr,
          idBytes,
          slot.sampleRate,
          slot.channels,
          pcmPtr,
          slot.samples.length,
        ) === 1
      );
    } finally {
      wasm._free(idPtr);
      wasm._free(pcmPtr);
    }
  }

  private collectStats(): BrowserAudioStats {
    const wasm = this.wasm;
    if (wasm === null || this.engine === 0) {
      return {
        streamFrame: 0,
        nonFiniteSamples: 0,
        lateEvents: 0,
        droppedEvents: 0,
        sharedReadContended: this.sharedReadContended,
        meters: [],
      };
    }
    const nodeCount = wasm._nt_rt_audio_node_count(this.engine);
    const meters: MeterReading[] = [];
    for (let i = 0; i < nodeCount; ++i) {
      meters.push({
        peak: [
          wasm._nt_rt_audio_meter_peak(this.engine, i, 0),
          wasm._nt_rt_audio_meter_peak(this.engine, i, 1),
        ],
        rms: [
          wasm._nt_rt_audio_meter_rms(this.engine, i, 0),
          wasm._nt_rt_audio_meter_rms(this.engine, i, 1),
        ],
      });
    }
    return {
      streamFrame: wasm._nt_rt_audio_stream_frame(this.engine),
      nonFiniteSamples: wasm._nt_rt_audio_non_finite_count(this.engine),
      lateEvents: wasm._nt_rt_audio_late_event_count(this.engine),
      droppedEvents: wasm._nt_rt_audio_dropped_event_count(this.engine),
      sharedReadContended: this.sharedReadContended,
      meters,
    };
  }

  dispose(): void {
    if (this.wasm !== null && this.engine !== 0) {
      this.wasm._nt_rt_audio_destroy(this.engine);
      this.engine = 0;
    }
  }
}

interface AudioWorkletProcessorBase {
  readonly port: {
    postMessage(message: unknown): void;
    onmessage: ((event: { data: unknown }) => void) | null;
  };
}

interface AudioWorkletProcessorConstructor {
  new (options?: { processorOptions?: RealtimeAudioProcessorOptions }): AudioWorkletProcessorBase;
}

interface AudioWorkletGlobalLike {
  AudioWorkletProcessor?: AudioWorkletProcessorConstructor;
  registerProcessor?: (name: string, processorCtor: unknown) => void;
}

/**
 * Registers the `nodetool-realtime-audio` AudioWorkletProcessor inside an
 * AudioWorkletGlobalScope using the compiled Emscripten factory.
 */
export function registerRealtimeAudioWorklet(wasmFactory: RealtimeAudioWasmFactory): void {
  // SAFETY: AudioWorkletGlobalScope defines AudioWorkletProcessor and registerProcessor; both are checked below.
  const scope = globalThis as AudioWorkletGlobalLike;
  const Base = scope.AudioWorkletProcessor;
  const register = scope.registerProcessor;
  if (Base === undefined || register === undefined) {
    throw new Error("registerRealtimeAudioWorklet must run inside an AudioWorkletGlobalScope");
  }

  class NodeToolRealtimeAudioProcessor extends Base {
    private readonly core: RealtimeAudioWorkletCore;

    constructor(options?: { processorOptions?: RealtimeAudioProcessorOptions }) {
      super(options);
      this.core = new RealtimeAudioWorkletCore(
        this.port,
        wasmFactory,
        options?.processorOptions ?? {},
      );
      this.port.onmessage = (event) => {
        // SAFETY: Main thread port only posts MainToWorkletMessage payloads from BrowserAudioSession.
        this.core.handleMessage(event.data as MainToWorkletMessage);
      };
    }

    process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      const output = outputs[0];
      if (output === undefined) {
        return true;
      }
      return this.core.processBlock(output);
    }
  }

  register(REALTIME_AUDIO_PROCESSOR_NAME, NodeToolRealtimeAudioProcessor);
}
