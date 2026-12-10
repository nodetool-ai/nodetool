import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  decodeAudioToFloatPcmWithFfmpeg,
  encodeAudioToMp3WithFfmpeg,
  hasFfmpeg,
  resetFfmpegCache,
  resolveFfmpegPath,
  trimVideoWithFfmpeg
} from "../src/ffmpeg-codecs.js";
import { probeDurationSec, probeMedia } from "../src/media/probe.js";
import { encodeWav, generateMedia, readPcm, sineSamples } from "../src/media/testing.js";
import { sniffAudioMimeOrNull } from "../src/providers/audio-mime.js";

let dir: string;
const file = (name: string): string => path.join(dir, name);
const read = async (name: string): Promise<Uint8Array> => new Uint8Array(await fs.readFile(file(name)));

const TONE_AT_ONE_SECOND = "aevalsrc='if(gte(t,1),0.5*sin(2*PI*440*t),0)':s=48000:d=3";

const savedEnv = process.env.NODETOOL_FFMPEG_PATH;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-ffmpeg-codecs-"));
  await generateMedia({
    outPath: file("av.mp4"),
    video: { source: "testsrc2=size=64x48:rate=24:duration=2" },
    audio: { source: TONE_AT_ONE_SECOND }
  });
  await generateMedia({
    outPath: file("video.mp4"),
    video: { source: "testsrc2=size=64x48:rate=24:duration=2" }
  });
});

afterEach(() => {
  if (savedEnv === undefined) delete process.env.NODETOOL_FFMPEG_PATH;
  else process.env.NODETOOL_FFMPEG_PATH = savedEnv;
  resetFfmpegCache();
});

afterAll(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

describe("ffmpeg-codecs path resolution", () => {
  it("disables ffmpeg when NODETOOL_FFMPEG_PATH is none or 0", () => {
    process.env.NODETOOL_FFMPEG_PATH = "none";
    expect(resolveFfmpegPath()).toBeNull();
    expect(hasFfmpeg()).toBe(false);

    process.env.NODETOOL_FFMPEG_PATH = "0";
    expect(resolveFfmpegPath()).toBeNull();
    expect(hasFfmpeg()).toBe(false);
  });

  it("returns null when NODETOOL_FFMPEG_PATH points to a missing file", () => {
    process.env.NODETOOL_FFMPEG_PATH = path.join(dir, "does-not-exist");
    expect(resolveFfmpegPath()).toBeNull();
    expect(hasFfmpeg()).toBe(false);
  });
});

describe.runIf(hasFfmpeg())("ffmpeg-codecs operations", () => {
  it("encodes 48 kHz stereo WAV to compact 16 kHz mono 32 kbps MP3 and preserves timing", async () => {
    const silence = sineSamples({ sampleRate: 48_000, channels: 2, durationSec: 1, frequency: 440, amplitude: 0 });
    const tone = sineSamples({ sampleRate: 48_000, channels: 2, durationSec: 1, frequency: 440, amplitude: 0.5 });
    const samples = new Float32Array(silence.length * 2 + tone.length);
    samples.set(silence, 0);
    samples.set(tone, silence.length);
    samples.set(silence, silence.length + tone.length);
    const wav = encodeWav(samples, 48_000, 2);

    const mp3 = await encodeAudioToMp3WithFfmpeg(wav);

    expect(sniffAudioMimeOrNull(mp3)).toBe("audio/mpeg");
    expect(mp3.length).toBeLessThan(wav.length / 20);
    const probed = await probeMedia(mp3);
    expect(probed.audio).toMatchObject({ codec: "mp3", sampleRate: 16_000, channels: 1 });
    // MPEG-2 Layer III at 16 kHz uses 36 ms frames plus LAME encoder priming/padding.
    expect(Math.abs(probed.durationSec - 3)).toBeLessThan(0.2);

    const outPath = file("encoded.mp3");
    await fs.writeFile(outPath, mp3);
    const pcm = await readPcm(outPath, { sampleRate: 48_000, channels: 1 });
    const onset = pcm.samples.findIndex((value) => Math.abs(value) > 0.2) / pcm.sampleRate;
    expect(Math.abs(onset - 1)).toBeLessThan(0.01);
  });

  it("encodes a time window of audio to MP3", async () => {
    const source = await read("av.mp4");
    const slice = await encodeAudioToMp3WithFfmpeg(source, { startSec: 1, durationSec: 1 });

    expect(sniffAudioMimeOrNull(slice)).toBe("audio/mpeg");
    const probed = await probeMedia(slice);
    expect(probed.video).toBeNull();
    expect(probed.audio).toMatchObject({ codec: "mp3", sampleRate: 16_000, channels: 1 });
    expect(Math.abs(probed.durationSec - 1)).toBeLessThan(0.2);
  });

  it("decodes MP3 and 44.1 kHz WAV into 48 kHz stereo float PCM", async () => {
    const tone = sineSamples({ sampleRate: 44_100, channels: 2, durationSec: 2, frequency: 220, amplitude: 0.5 });
    const wav = encodeWav(tone, 44_100, 2);
    const mp3 = await encodeAudioToMp3WithFfmpeg(wav, { sampleRate: 44_100, channels: 2, bitrateKbps: 128 });

    const fromWav = await decodeAudioToFloatPcmWithFfmpeg(wav, { sampleRate: 48_000, channels: 2 });
    expect(fromWav.length / 2 / 48_000).toBeCloseTo(2, 2);

    const fromMp3 = await decodeAudioToFloatPcmWithFfmpeg(mp3, { sampleRate: 48_000, channels: 2 });
    expect(fromMp3.length / 2 / 48_000).toBeCloseTo(2, 1);
    const peak = fromMp3.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    expect(peak).toBeGreaterThan(0.2);
  });

  it("trims a video to a partial window starting at time zero", async () => {
    const source = await read("video.mp4");
    const trimmed = await trimVideoWithFfmpeg(source, 500, 1500);

    const duration = await probeDurationSec(trimmed);
    expect(duration).not.toBeNull();
    expect(duration!).toBeGreaterThan(0.8);
    expect(duration!).toBeLessThan(1.25);
  });

  it("respects an already-aborted signal", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const source = await read("video.mp4");
    await expect(trimVideoWithFfmpeg(source, 0, 1000, { signal: controller.signal })).rejects.toThrow(/cancelled/);
  });
});
