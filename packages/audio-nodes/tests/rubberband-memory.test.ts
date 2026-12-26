import { describe, expect, it } from "vitest";
import {
  PitchShiftNode,
  TimeStretchNode,
  encodeWav,
  parseWavBytes,
  toBytes
} from "@nodetool-ai/audio-nodes";

function makeStereoSine(sampleRate = 8000, seconds = 0.25) {
  const frames = Math.round(sampleRate * seconds);
  const samples = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i += 1) {
    samples[i * 2] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    samples[i * 2 + 1] = 0.5 * Math.sin((2 * Math.PI * 660 * i) / sampleRate);
  }
  return {
    type: "audio" as const,
    uri: "",
    data: encodeWav(samples, sampleRate, 2)
  };
}

describe("Rubber Band WASM memory management", () => {
  it("PitchShift and TimeStretch release WASM allocations across repeated runs", async () => {
    const audio = makeStereoSine(8000, 0.25);

    // Warm up WASM instance and initial heap pages.
    const warmupPitch = await new PitchShiftNode({ audio, semitones: 2 }).process();
    const warmupStretch = await new TimeStretchNode({ audio, rate: 1.5 }).process();
    expect(parseWavBytes(toBytes((warmupPitch.output as { data?: string }).data))?.numChannels).toBe(2);
    expect(parseWavBytes(toBytes((warmupStretch.output as { data?: string }).data))?.numChannels).toBe(2);

    const beforeBytes = process.memoryUsage().arrayBuffers;
    for (let i = 0; i < 15; i += 1) {
      await new PitchShiftNode({ audio, semitones: 2 }).process();
      await new TimeStretchNode({ audio, rate: 1.25 }).process();
    }
    const afterBytes = process.memoryUsage().arrayBuffers;

    // Without rubberband_delete/free, 30 stereo runs leak >60 MB of WASM linear
    // memory; with cleanup, heap stays bounded within a small tolerance for
    // transient JS typed arrays awaiting GC.
    expect(afterBytes - beforeBytes).toBeLessThan(16 * 1024 * 1024);
  }, 30000);

  it("handles empty 0-frame WAV cleanly without allocating a stretcher", async () => {
    const emptyWav = {
      type: "audio" as const,
      uri: "",
      data: encodeWav(new Float32Array(0), 16000, 1)
    };
    const pitchOut = await new PitchShiftNode({ audio: emptyWav, semitones: 3 }).process();
    const pitchWav = parseWavBytes(toBytes((pitchOut.output as { data?: string }).data));
    expect(pitchWav?.samples.length).toBe(0);

    const stretchOut = await new TimeStretchNode({ audio: emptyWav, rate: 0.75 }).process();
    const stretchWav = parseWavBytes(toBytes((stretchOut.output as { data?: string }).data));
    expect(stretchWav?.samples.length).toBe(0);
  });
});
