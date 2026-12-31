/**
 * Audition one note through the track's voice, for previewing an instrument
 * inside the piano roll, step editor, and step sequencer.
 */

import { auditionPitch, renderAuditionNote, VST_TAIL_MS } from "@nodetool-ai/timeline";
import type { MidiInstrument } from "@nodetool-ai/timeline";
import type { MediaPort } from "@nodetool-ai/editor-kit/ports";
import { getSamplerAudio } from "../preview/samplerAudio.js";
import { renderVstBuffer } from "../preview/vstRender.js";
import type { VstBridge } from "../daw/devices/vstBridge.js";

/** How long the auditioned note is held before its release. */
export const AUDITION_NOTE_MS = 600;
/** Middle C — what an audition plays when the caller names no pitch and the voice is pitched. */
export const AUDITION_DEFAULT_PITCH = 60;
const AUDITION_DEFAULT_VELOCITY = 100;

export interface AuditionHostOptions {
  media?: Pick<MediaPort, "readBytes">;
  vst?: VstBridge | null;
}

async function auditionBuffer(
  ctx: BaseAudioContext,
  instrument: MidiInstrument,
  pitch: number,
  velocity: number,
  host?: AuditionHostOptions
): Promise<AudioBuffer> {
  const sampleRate = ctx.sampleRate;
  if (instrument.type === "vst") {
    const gateOffFrame = Math.round((AUDITION_NOTE_MS / 1000) * sampleRate);
    return renderVstBuffer(
      ctx,
      instrument,
      [{ pitch, velocity, startFrame: 0, gateOffFrame }],
      Math.round(((AUDITION_NOTE_MS + VST_TAIL_MS) / 1000) * sampleRate),
      host?.vst
    );
  }
  const recordings = await getSamplerAudio(ctx, instrument, host?.media);
  const samples = renderAuditionNote({
    samples: recordings,
    pitch,
    velocity,
    durationMs: AUDITION_NOTE_MS,
    instrument,
    sampleRate
  });
  const buffer = ctx.createBuffer(1, Math.max(1, samples.length), sampleRate);
  buffer.getChannelData(0).set(samples);
  return buffer;
}

let activeAuditionHost: AuditionHostOptions | undefined;

async function playAuditionNoteImpl(
  instrument: MidiInstrument,
  pitch?: number,
  velocity: number = AUDITION_DEFAULT_VELOCITY,
  contextFactory: () => BaseAudioContext = () => new AudioContext(),
  host?: AuditionHostOptions
): Promise<void> {
  const effectiveHost = host ?? activeAuditionHost;
  const ctx = contextFactory();
  const isLive = typeof AudioContext !== "undefined" && ctx instanceof AudioContext;
  if (isLive) {
    await (ctx as AudioContext).resume();
  }
  try {
    const buffer = await auditionBuffer(ctx, instrument, pitch ?? auditionPitch(instrument), velocity, effectiveHost);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.onended = () => {
      if (isLive) void (ctx as AudioContext).close();
    };
    source.start();
  } catch (error) {
    if (isLive) await ctx.close();
    throw error;
  }
}

/**
 * Mutable indirection object so unit tests can `jest.spyOn(midiAudition, "playAuditionNote")`
 * via `@nodetool-ai/timeline-editor/midi` without mocking internal paths.
 */
export const midiAudition = {
  playAuditionNote: playAuditionNoteImpl
};

export function playAuditionNote(
  instrument: MidiInstrument,
  pitch?: number,
  velocity?: number,
  contextFactory?: () => BaseAudioContext,
  host?: AuditionHostOptions
): Promise<void> {
  const prevHost = activeAuditionHost;
  activeAuditionHost = host;
  try {
    if (contextFactory !== undefined) {
      return midiAudition.playAuditionNote(instrument, pitch, velocity, contextFactory);
    }
    if (velocity !== undefined) {
      return midiAudition.playAuditionNote(instrument, pitch, velocity);
    }
    if (pitch !== undefined) {
      return midiAudition.playAuditionNote(instrument, pitch);
    }
    return midiAudition.playAuditionNote(instrument);
  } finally {
    activeAuditionHost = prevHost;
  }
}
