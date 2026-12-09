/**
 * decodeAudioToWav on Node: WAV parses directly and compressed formats
 * (WebM/Opus, FLAC, …) decode in process through libav without Web Audio.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { generateMedia } from "@nodetool-ai/runtime/media/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadOfflineAudioContext } from "../src/lib/audio-context.js";
import { decodeAudioToWav, encodeWav } from "../src/lib/audio-wav.js";

let dir = "";

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-audio-libav-"));
});

afterAll(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

describe("decodeAudioToWav on Node", () => {
  it("does not load OfflineAudioContext on Node", async () => {
    expect(await loadOfflineAudioContext()).toBeNull();
  });

  it("decodes WAV directly without libav", async () => {
    const samples = new Float32Array([0.25, -0.5, 0.75, -0.25]);
    const wavBytes = encodeWav(samples, 22050, 2);
    const decoded = await decodeAudioToWav(wavBytes);
    expect(decoded.sampleRate).toBe(22050);
    expect(decoded.numChannels).toBe(2);
    expect(decoded.samples.length).toBe(samples.length);
    for (let i = 0; i < samples.length; i++) {
      expect(decoded.samples[i]).toBeCloseTo(samples[i], 3);
    }
  });

  it("decodes stereo WebM/Opus via libav at the source rate without a downmix", async () => {
    const file = path.join(dir, "tone.webm");
    await generateMedia({
      outPath: file,
      audio: {
        source: "aevalsrc=0.125*sin(2*PI*440*t)|0.125*sin(2*PI*660*t):s=48000:d=1",
        codec: "libopus"
      }
    });
    const wav = await decodeAudioToWav(new Uint8Array(await fs.readFile(file)));
    expect(wav.sampleRate).toBe(48000);
    expect(wav.numChannels).toBe(2);
    const frames = wav.samples.length / 2;
    expect(Math.abs(frames - 48000)).toBeLessThan(2000);
    let sum = 0;
    for (let i = 20000; i < 60000; i++) sum += wav.samples[i]! ** 2;
    // lavfi's sine is 1/8 full scale: RMS 0.088.
    expect(Math.sqrt(sum / 40000)).toBeGreaterThan(0.07);
  });

  it("decodes FLAC via libav at the source rate and channel count", async () => {
    const file = path.join(dir, "tone.flac");
    await generateMedia({
      outPath: file,
      audio: {
        source: "aevalsrc=0.2*sin(2*PI*440*t):s=22050:d=0.5",
        codec: "flac"
      }
    });
    const wav = await decodeAudioToWav(new Uint8Array(await fs.readFile(file)));
    expect(wav.sampleRate).toBe(22050);
    expect(wav.numChannels).toBe(1);
    expect(Math.abs(wav.samples.length - 11025)).toBeLessThan(256);
    let sum = 0;
    for (let i = 1000; i < 9000; i++) sum += wav.samples[i]! ** 2;
    // 0.2 amplitude sine: RMS ~0.141.
    expect(Math.sqrt(sum / 8000)).toBeGreaterThan(0.12);
  });

  it("refuses bytes that are no audio without mentioning node-web-audio-api", async () => {
    let message = "";
    try {
      await decodeAudioToWav(new Uint8Array(4096).fill(3));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/^Could not decode audio/);
    expect(message).not.toContain("node-web-audio-api");
  });
});
