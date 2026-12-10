import { afterEach, describe, expect, it, vi } from "vitest";
import { OverlayAudioNode, encodeWav, parseWavBytes, toBytes } from "@nodetool-ai/audio-nodes";

function tone(sampleRate: number, channels: number[], durationSeconds = 1) {
  const frames = Math.round(sampleRate * durationSeconds);
  const samples = new Float32Array(frames * channels.length);
  for (let i = 0; i < samples.length; i++) samples[i] = channels[i % channels.length];
  return { type: "audio", data: encodeWav(samples, sampleRate, channels.length) };
}

describe("Overlay Audio", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("aligns mono narration and stereo music at different sample rates without Web Audio", async () => {
    vi.stubGlobal("OfflineAudioContext", undefined);
    const node = new OverlayAudioNode({ a: tone(8000, [0.2]), b: tone(16000, [0.1, 0.05]) });
    const { output } = await node.process();
    const wav = parseWavBytes(toBytes(output.data));
    expect(wav).not.toBeNull();
    expect(wav?.sampleRate).toBe(16000);
    expect(wav?.numChannels).toBe(2);
    expect(wav?.samples.length).toBe(32000);
    expect(wav?.samples[16000]).toBeCloseTo(0.3, 3);
    expect(wav?.samples[16001]).toBeCloseTo(0.25, 3);
  });

  it("resamples mismatched sample rates (22050 Hz + 44100 Hz) and preserves longer duration", async () => {
    vi.stubGlobal("OfflineAudioContext", undefined);
    const node = new OverlayAudioNode({
      a: tone(22050, [0.25], 0.5),
      b: tone(44100, [0.15], 1.0)
    });
    const { output } = await node.process();
    const wav = parseWavBytes(toBytes(output.data));
    expect(wav).not.toBeNull();
    expect(wav!.sampleRate).toBe(44100);
    expect(wav!.numChannels).toBe(1);
    const frames = wav!.samples.length / wav!.numChannels;
    expect(frames / wav!.sampleRate).toBeCloseTo(1.0, 3);
    // Overlap region (0.25 s) mixes both tracks; tail region (0.75 s) holds only the longer track.
    expect(wav!.samples[Math.floor(0.25 * 44100)]).toBeCloseTo(0.4, 3);
    expect(wav!.samples[Math.floor(0.75 * 44100)]).toBeCloseTo(0.15, 3);
  });

  it("resamples when the second track has the lower sample rate (44100 Hz + 22050 Hz)", async () => {
    vi.stubGlobal("OfflineAudioContext", undefined);
    const node = new OverlayAudioNode({
      a: tone(44100, [0.15], 0.5),
      b: tone(22050, [0.25], 1.0)
    });
    const { output } = await node.process();
    const wav = parseWavBytes(toBytes(output.data));
    expect(wav).not.toBeNull();
    expect(wav!.sampleRate).toBe(44100);
    expect(wav!.numChannels).toBe(1);
    const frames = wav!.samples.length / wav!.numChannels;
    expect(frames / wav!.sampleRate).toBeCloseTo(1.0, 3);
    expect(wav!.samples[Math.floor(0.25 * 44100)]).toBeCloseTo(0.4, 3);
    expect(wav!.samples[Math.floor(0.75 * 44100)]).toBeCloseTo(0.25, 3);
  });

  it("upmixes mono to stereo when channel counts differ at matching sample rate", async () => {
    vi.stubGlobal("OfflineAudioContext", undefined);
    const node = new OverlayAudioNode({
      a: tone(44100, [0.3], 0.25),
      b: tone(44100, [0.1, -0.2], 0.5)
    });
    const { output } = await node.process();
    const wav = parseWavBytes(toBytes(output.data));
    expect(wav).not.toBeNull();
    expect(wav!.sampleRate).toBe(44100);
    expect(wav!.numChannels).toBe(2);
    const frames = wav!.samples.length / wav!.numChannels;
    expect(frames / wav!.sampleRate).toBeCloseTo(0.5, 3);
    // Overlap frame (0.1 s): L = 0.3 + 0.1 = 0.4, R = 0.3 - 0.2 = 0.1
    const overlapFrame = Math.floor(0.1 * 44100);
    expect(wav!.samples[overlapFrame * 2]).toBeCloseTo(0.4, 3);
    expect(wav!.samples[overlapFrame * 2 + 1]).toBeCloseTo(0.1, 3);
    // Tail frame (0.4 s): only stereo track b remains
    const tailFrame = Math.floor(0.4 * 44100);
    expect(wav!.samples[tailFrame * 2]).toBeCloseTo(0.1, 3);
    expect(wav!.samples[tailFrame * 2 + 1]).toBeCloseTo(-0.2, 3);
  });

  it("rejects undecodable audio instead of mixing container bytes", async () => {
    const node = new OverlayAudioNode({
      a: tone(8000, [0.2]),
      b: { type: "audio", data: new Uint8Array([1, 2, 3, 4]) }
    });
    await expect(node.process()).rejects.toThrow("Could not decode audio");
  });
});
