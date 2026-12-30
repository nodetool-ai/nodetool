import type { MediaPort } from "@nodetool-ai/editor-kit/ports";
import type { VstBridge } from "../daw/devices/vstBridge.js";
/**
 * midiRender — a midi clip's window as an AudioBuffer.
 *
 * A midi clip has no asset to fetch: its notes are rendered to PCM by the
 * shared voice renderer and then travel the ordinary {@link AudioGraph} path,
 * so clip gain, fades, the track's DSP chain, mute/solo and the offline export
 * all treat it exactly as they treat a decoded audio file.
 *
 * The render is cached by {@link midiRenderKey}, which reads every input the
 * samples depend on — the notes, the window over them, the tempo, the
 * instrument and the sample rate. Edit any of those and the key changes, so a
 * stale render can never be handed back.
 */

import {
  midiClipFrames,
  midiClipVoiceEvents,
  midiRenderKey,
  renderMidiClip
} from "@nodetool-ai/timeline";
import type {
  MidiInstrument,
  MidiNote,
  MidiRenderControls,
  TimelineClip
} from "@nodetool-ai/timeline";
import type {
  MidiRenderRequest,
  MidiRenderResponse
} from "./midiRender.worker.js";
import { getSamplerAudio, clearSamplerAudioCache } from "./samplerAudio.js";
import { createMidiRenderWorker } from "./midiRenderWorkerClient.js";
import { renderVstBuffer } from "./vstRender.js";

/** The slice of a clip a render reads. */
export type MidiRenderClip = Pick<
  TimelineClip,
  "notes" | "controllers" | "inPointMs" | "durationMs" | "loopLengthMs" | "transpose" | "velocityOffset" | "quantize"
> &
  Pick<Partial<TimelineClip>, "startMs">;

/**
 * LRU cap on rendered midi buffers. A rendered phrase is mono and typically a
 * few seconds (~1 MB at 48 kHz), so a larger working set than the decoded-asset
 * cache is cheap.
 */
const RENDER_CACHE_MAX = 32;

let contexts = new WeakMap<BaseAudioContext, {
  cache: Map<string, AudioBuffer>;
  inFlight: Map<string, Promise<AudioBuffer>>;
}>();

let nextRequestId = 1;

/** Render off the main thread when the host has workers; inline otherwise
 *  (Jest's jsdom, and any environment that blocks module workers). */
function renderSamples(request: Omit<MidiRenderRequest, "id">): Promise<Float32Array> {
  if (typeof Worker === "undefined") {
    return Promise.resolve(
      renderMidiClip({
        clip: {
          notes: request.notes,
          controllers: request.controllers,
          inPointMs: request.inPointMs,
          durationMs: request.durationMs,
          loopLengthMs: request.loopLengthMs,
          startMs: request.startMs,
          transpose: request.transpose,
          velocityOffset: request.velocityOffset,
          quantize: request.quantize
        },
        bpm: request.bpm,
        gridOffsetMs: request.gridOffsetMs,
        controls: request.controls,
        instrument: request.instrument,
        sampleRate: request.sampleRate,
        samples: request.samples
      })
    );
  }

  return new Promise<Float32Array>((resolve, reject) => {
    const worker = createMidiRenderWorker();
    const done = () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      worker.terminate();
    };
    const onMessage = (event: MessageEvent<MidiRenderResponse>) => {
      done();
      resolve(new Float32Array(event.data.pcm));
    };
    const onError = (event: ErrorEvent) => {
      done();
      reject(
        event.error instanceof Error
          ? event.error
          : new Error(event.message || "MIDI render worker failed")
      );
    };
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    const message: MidiRenderRequest = { id: nextRequestId++, ...request };
    worker.postMessage(message);
  });
}

/**
 * The clip's window as an {@link AudioBuffer} on `ctx`: mono from the built-in
 * voices, stereo from a VST instrument.
 *
 * `renderMidiClip` already sizes the buffer to the window (it accounts for
 * `inPointMs` / `durationMs`), so the caller schedules it from offset 0.
 */
export async function getMidiClipBuffer(
  ctx: BaseAudioContext,
  clip: MidiRenderClip,
  bpm: number,
  instrument: MidiInstrument,
  /** `tempo.offsetMs`, the origin of the grid a region quantize snaps to. */
  gridOffsetMs = 0,
  controls?: Partial<MidiRenderControls>,
  media?: Pick<MediaPort, "readBytes">,
  vst?: VstBridge | null
): Promise<AudioBuffer> {
  const { cache, inFlight } = contexts.get(ctx) ?? {
    cache: new Map<string, AudioBuffer>(), inFlight: new Map<string, Promise<AudioBuffer>>()
  };
  contexts.set(ctx, { cache, inFlight });
  const sampleRate = ctx.sampleRate;
  const key = midiRenderKey({
    clip,
    bpm,
    gridOffsetMs,
    controls,
    instrument,
    sampleRate
  });

  const cached = cache.get(key);
  if (cached) {
    // LRU touch, only when eviction is imminent.
    if (cache.size >= RENDER_CACHE_MAX) {
      cache.delete(key);
      cache.set(key, cached);
    }
    return cached;
  }
  const running = inFlight.get(key);
  if (running) return running;

  const notes: MidiNote[] = clip.notes ?? [];
  const rendered: Promise<AudioBuffer> =
    instrument.type === "vst"
      ? renderVstBuffer(
          ctx,
          instrument,
          midiClipVoiceEvents(clip, bpm, sampleRate, gridOffsetMs),
          midiClipFrames(clip, sampleRate), vst
        )
      : renderMonoBuffer(ctx, clip, notes, bpm, instrument, gridOffsetMs, controls, media);
  const promise = rendered
    .then((buffer) => {
      cache.set(key, buffer);
      inFlight.delete(key);
      while (cache.size > RENDER_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined || oldest === key) break;
        cache.delete(oldest);
      }
      return buffer;
    })
    .catch((error) => {
      inFlight.delete(key);
      throw error;
    });

  inFlight.set(key, promise);
  return promise;
}

/** A built-in voice rendered by the shared renderer, off the main thread. */
function renderMonoBuffer(
  ctx: BaseAudioContext,
  clip: MidiRenderClip,
  notes: MidiNote[],
  bpm: number,
  instrument: MidiInstrument,
  gridOffsetMs: number,
  controls?: Partial<MidiRenderControls>,
  media?: Pick<MediaPort, "readBytes">
): Promise<AudioBuffer> {
  const sampleRate = ctx.sampleRate;
  return getSamplerAudio(ctx, instrument, media).then(samples => renderSamples({
    notes,
    controllers: clip.controllers,
    controls,
    inPointMs: clip.inPointMs ?? 0,
    durationMs: clip.durationMs,
    loopLengthMs: clip.loopLengthMs,
    startMs: clip.startMs,
    transpose: clip.transpose,
    velocityOffset: clip.velocityOffset,
    quantize: clip.quantize,
    bpm,
    gridOffsetMs,
    instrument,
    sampleRate,
    samples
  }))
    .then((samples) => {
      const buffer = ctx.createBuffer(
        1,
        Math.max(1, samples.length),
        sampleRate
      );
      // `set` rather than `copyToChannel`: the renderer's Float32Array is
      // typed over ArrayBufferLike, which copyToChannel's signature refuses.
      buffer.getChannelData(0).set(samples);
      return buffer;
    });
}

/**
 * What a live-device schedule reads from a midi clip: the notes, the region
 * parameters that act on them, and where the clip sits on the tempo grid. An
 * inactive quantize (strength 0) reads as none, as in `midiRenderKey`.
 */
export function liveMidiScheduleKey(
  clip: MidiRenderClip,
  bpm: number,
  gridOffsetMs: number
): string {
  const quantize = clip.quantize && clip.quantize.strength > 0 ? clip.quantize : null;
  return JSON.stringify({
    notes: clip.notes ?? [],
    controllers: clip.controllers ?? [],
    loopLengthMs: clip.loopLengthMs ?? null,
    transpose: clip.transpose ?? 0,
    velocityOffset: clip.velocityOffset ?? 0,
    quantize,
    bpm,
    // The grid only reaches the notes through quantize.
    gridOffsetMs: quantize ? gridOffsetMs : 0,
    startMs: quantize ? (clip.startMs ?? 0) : 0
  });
}

/** Drop every cached render. Exported for tests and teardown. */
export function clearMidiRenderCache(): void {
  clearSamplerAudioCache();
  contexts = new WeakMap();
}
