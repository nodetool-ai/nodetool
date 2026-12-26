// Shared message protocol and transport selection between BrowserAudioSession
// and the AudioWorklet processor (design 10.5, 14.5).

export const REALTIME_AUDIO_PROCESSOR_NAME = "nodetool-realtime-audio";

export type ParamTransportMode = "shared-memory" | "message";

export const BROWSER_DSP_EVENT_TYPE = {
  reset: 1,
  start: 2,
  stop: 3,
  seek: 4,
} as const;

export type BrowserDspEventTypeName = keyof typeof BROWSER_DSP_EVENT_TYPE;

export interface BrowserAudioEvent {
  readonly node: number;
  readonly type: BrowserDspEventTypeName | number;
  readonly streamFrame: number;
  readonly value?: number;
}

export interface PreparedAudioBufferSlot {
  readonly id: string;
  readonly sampleRate: 44100 | 48000;
  readonly channels: 1 | 2;
  /** Planar float32 PCM in channel-major order, length = frames * channels. */
  readonly samples: Float32Array;
}

export interface SerializedBufferSlot {
  readonly id: string;
  readonly sampleRate: number;
  readonly channels: number;
  readonly samples: Float32Array;
}

export interface MeterReading {
  readonly peak: readonly [number, number];
  readonly rms: readonly [number, number];
}

export interface PlanLoadReport {
  readonly sampleRate: number;
  readonly quantum: number;
  readonly channels: number;
  readonly sinkCount: number;
  readonly nodeCount: number;
  readonly paramSlots: readonly number[];
  readonly linkedStates: number;
}

export interface BrowserAudioStats {
  readonly streamFrame: number;
  readonly nonFiniteSamples: number;
  readonly lateEvents: number;
  readonly droppedEvents: number;
  readonly sharedReadContended: number;
  readonly meters: readonly MeterReading[];
}

export type MainToWorkletMessage =
  | {
      readonly type: "load-plan";
      readonly requestId: number;
      readonly planJson: string;
      readonly slots: readonly SerializedBufferSlot[];
      readonly tempo?: number;
    }
  | { readonly type: "param"; readonly slot: number; readonly value: number }
  | { readonly type: "params"; readonly entries: readonly (readonly [number, number])[] }
  | {
      readonly type: "event";
      readonly node: number;
      readonly eventType: number;
      readonly streamFrame: number;
      readonly value: number;
    }
  | { readonly type: "reset"; readonly requestId: number }
  | { readonly type: "set-tempo"; readonly beatsPerSecond: number }
  | { readonly type: "get-stats"; readonly requestId: number };

export type WorkletToMainMessage =
  | { readonly type: "ready" }
  | {
      readonly type: "plan-loaded";
      readonly requestId: number;
      readonly ok: boolean;
      readonly error?: string;
      readonly report?: PlanLoadReport;
      readonly paramEpoch?: number;
    }
  | { readonly type: "reset-done"; readonly requestId: number; readonly paramEpoch?: number }
  | { readonly type: "stats"; readonly requestId: number; readonly stats: BrowserAudioStats }
  | { readonly type: "error"; readonly message: string };

export interface ParamTransportSelectionOptions {
  readonly preferSharedMemory?: boolean;
  readonly crossOriginIsolated?: boolean;
  readonly hasSharedArrayBuffer?: boolean;
}

export function selectParamTransport(options?: ParamTransportSelectionOptions): ParamTransportMode {
  if (options?.preferSharedMemory === false) {
    return "message";
  }
  const isolated =
    options?.crossOriginIsolated ?? (globalThis.crossOriginIsolated === true);
  const hasSab =
    options?.hasSharedArrayBuffer ?? (globalThis.SharedArrayBuffer !== undefined);
  return isolated && hasSab ? "shared-memory" : "message";
}

export function resolveEventTypeCode(type: BrowserDspEventTypeName | number): number {
  if (typeof type === "number") {
    return type;
  }
  return BROWSER_DSP_EVENT_TYPE[type];
}
