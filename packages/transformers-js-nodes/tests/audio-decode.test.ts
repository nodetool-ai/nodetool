import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { generateMedia } from "@nodetool-ai/runtime/media/testing";
import { describe, expect, it } from "vitest";
import { loadAudioSamples } from "../src/transformers-base.js";

/**
 * Build a 16-bit PCM WAV file in-memory at the given sample rate / channel
 * count, with the given Float32 samples (interleaved if multi-channel).
 */
function buildWav(
  samples: Float32Array,
  sampleRate: number,
  numChannels: number
): Uint8Array {
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(Math.round(s * 0x7fff), 44 + i * 2);
  }
  return new Uint8Array(buffer);
}

function refFromBytes(bytes: Uint8Array) {
  return { data: Buffer.from(bytes).toString("base64") };
}

describe("loadAudioSamples (Node-friendly WAV decode)", () => {
  it("decodes a mono 16-bit WAV at the requested sample rate without resampling", async () => {
    // 0.1s of mono samples at 16kHz — already at the target rate.
    const len = 1600;
    const input = new Float32Array(len);
    for (let i = 0; i < len; i++) input[i] = Math.sin(i * 0.1);
    const wav = buildWav(input, 16000, 1);

    const out = await loadAudioSamples(refFromBytes(wav), 16000);
    expect(out).toBeInstanceOf(Float32Array);
    expect(out.length).toBe(len);
    // Round-trip through 16-bit quantization is approximate, not bit-exact.
    expect(out[100]).toBeCloseTo(input[100], 3);
  });

  it("resamples 44.1kHz mono down to 16kHz", async () => {
    const len = 4410; // 0.1s at 44.1k
    const input = new Float32Array(len);
    for (let i = 0; i < len; i++) input[i] = 0.5;
    const wav = buildWav(input, 44100, 1);

    const out = await loadAudioSamples(refFromBytes(wav), 16000);
    // Constant input → constant output regardless of resampling strategy.
    expect(out.length).toBeGreaterThan(1500);
    expect(out.length).toBeLessThan(1700); // ~1600
    expect(out[100]).toBeCloseTo(0.5, 2);
  });

  it("mixes stereo to mono by averaging channels", async () => {
    // Two interleaved frames: L=1.0, R=-1.0 → mono should average to 0.
    const interleaved = new Float32Array([1.0, -1.0, 0.5, -0.5, 0.25, -0.25]);
    const wav = buildWav(interleaved, 16000, 2);

    const out = await loadAudioSamples(refFromBytes(wav), 16000);
    expect(out.length).toBe(3);
    // Each pair averages to ~0 (modulo 16-bit quantization noise).
    expect(out[0]).toBeCloseTo(0, 3);
    expect(out[1]).toBeCloseTo(0, 3);
    expect(out[2]).toBeCloseTo(0, 3);
  });

  it("decodes a compressed file to mono samples at the requested rate", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-tjs-decode-"));
    try {
      const file = path.join(dir, "tone.m4a");
      await generateMedia({
        outPath: file,
        audio: { source: "sine=frequency=440:sample_rate=44100:duration=1" }
      });
      const samples = await loadAudioSamples(refFromBytes(new Uint8Array(await fs.readFile(file))), 16000);
      expect(Math.abs(samples.length - 16000)).toBeLessThan(400);
      let sum = 0;
      for (let i = 2000; i < 14000; i++) sum += samples[i]! ** 2;
      // lavfi's sine is 1/8 full scale: RMS 0.088.
      expect(Math.sqrt(sum / 12000)).toBeGreaterThan(0.07);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("throws on empty input", async () => {
    await expect(loadAudioSamples(refFromBytes(new Uint8Array()), 16000))
      .rejects.toThrow(/empty/);
  });

  it("throws a descriptive Error instead of RangeError on zero WAV sample rate or channel count", async () => {
    const zeroRate = buildWav(new Float32Array([0.1, 0.2]), 16000, 1);
    new DataView(zeroRate.buffer, zeroRate.byteOffset, zeroRate.byteLength).setUint32(
      24,
      0,
      true
    );
    await expect(loadAudioSamples(refFromBytes(zeroRate), 16000)).rejects.toThrow(
      /WAV sample rate/i
    );

    const zeroChannels = buildWav(new Float32Array([0.1, 0.2]), 16000, 1);
    new DataView(
      zeroChannels.buffer,
      zeroChannels.byteOffset,
      zeroChannels.byteLength
    ).setUint16(22, 0, true);
    await expect(loadAudioSamples(refFromBytes(zeroChannels), 16000)).rejects.toThrow(
      /WAV channel count/i
    );

    const validWav = buildWav(new Float32Array([0.1, 0.2]), 16000, 1);
    await expect(loadAudioSamples(refFromBytes(validWav), 0)).rejects.toThrow(
      /target sample rate/i
    );
    await expect(loadAudioSamples(refFromBytes(validWav), -8000)).rejects.toThrow(
      /target sample rate/i
    );
  });
});
