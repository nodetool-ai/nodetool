/**
 * compactSpeechAudio: the audio a transcription call uploads. Uncompressed
 * audio always becomes 16 kHz mono 16-bit WAV, and past the size limit a video
 * gives up its audio track, both in pure JavaScript, so the provider sidecar
 * runs them too. Audio still too large is encoded as Opus where the native media
 * module is present. Word times map back to the source through `offsetSec`.
 *
 * The cases without the native media module run first: once the module has
 * registered its encoders with Mediabunny, they stay for the whole file.
 */

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ present: true }));

// The provider sidecar bundles the media module with its native addons
// replaced by stubs that throw: the same as a module whose registration throws.
vi.mock("../src/media-loader.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/media-loader.js")>();
  return {
    loadMediaModule: async () => {
      if (native.present) return actual.loadMediaModule();
      return {
        ensureMediabunnyServer: () => {
          throw new Error("node-av is a stub in this bundle");
        }
      };
    }
  };
});

import { compactSpeechAudio, transcribeSpeech } from "../src/speech-audio.js";
import { hasFfmpeg, resetFfmpegCache } from "../src/ffmpeg-codecs.js";
import { probeMedia } from "../src/media/probe.js";
import { encodeWav, generateMedia, readPcm, sineSamples } from "../src/media/testing.js";
import { sniffAudioMimeOrNull } from "../src/providers/audio-mime.js";

const savedFfmpegPath = process.env.NODETOOL_FFMPEG_PATH;
function disableFfmpeg(): void {
  process.env.NODETOOL_FFMPEG_PATH = "none";
  resetFfmpegCache();
}
function restoreFfmpeg(): void {
  if (savedFfmpegPath === undefined) delete process.env.NODETOOL_FFMPEG_PATH;
  else process.env.NODETOOL_FFMPEG_PATH = savedFfmpegPath;
  resetFfmpegCache();
}

let dir: string;
const file = (name: string): string => path.join(dir, name);
const read = async (name: string): Promise<Uint8Array> => new Uint8Array(await fs.readFile(file(name)));

/** A lavfi source: silence for one second, then a 440 Hz tone. */
const TONE_AT_ONE_SECOND = "aevalsrc='if(gte(t,1),0.5*sin(2*PI*440*t),0)':s=48000:d=3";

/** Interleaved samples: one second of silence, one of a 440 Hz tone, one of silence. */
function toneAtOneSecond(sampleRate: number, channels: number): Float32Array {
  const silence = sineSamples({ sampleRate, channels, durationSec: 1, frequency: 440, amplitude: 0 });
  const tone = sineSamples({ sampleRate, channels, durationSec: 1, frequency: 440, amplitude: 0.5 });
  const out = new Float32Array(silence.length * 2 + tone.length);
  out.set(silence, 0);
  out.set(tone, silence.length);
  out.set(silence, silence.length + tone.length);
  return out;
}

/** The time of the first sample louder than 0.2 in the decoded file, in seconds. */
async function onsetSec(bytes: Uint8Array, name: string): Promise<number> {
  await fs.writeFile(file(name), bytes);
  const pcm = await readPcm(file(name), { sampleRate: 48_000, channels: 1 });
  const index = pcm.samples.findIndex((value) => Math.abs(value) > 0.2);
  return index < 0 ? Number.NaN : index / pcm.sampleRate;
}

/** 16 kHz mono 16-bit samples of a WAV: the format, the length and the onset. */
function readWav(bytes: Uint8Array): { sampleRate: number; channels: number; bits: number; durationSec: number; onsetSec: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      channels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bits = view.getUint16(offset + 22, true);
    }
    if (id === "data") {
      const count = Math.floor(Math.min(size, bytes.length - offset - 8) / 2);
      let onset = -1;
      for (let i = 0; i < count && onset < 0; i++) {
        if (Math.abs(view.getInt16(offset + 8 + i * 2, true) / 32768) > 0.2) onset = i;
      }
      return { sampleRate, channels, bits, durationSec: count / channels / sampleRate, onsetSec: onset / sampleRate };
    }
    offset += 8 + size + (size & 1);
  }
  throw new Error("no data chunk");
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-speech-audio-"));
  await generateMedia({
    outPath: file("av.mp4"),
    video: { source: "testsrc2=size=96x64:rate=24:duration=3" },
    audio: { source: TONE_AT_ONE_SECOND }
  });
  await generateMedia({ outPath: file("audio.m4a"), audio: { source: TONE_AT_ONE_SECOND } });
  await generateMedia({ outPath: file("video.mp4"), video: { source: "testsrc2=size=96x64:rate=24:duration=1" } });
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("compactSpeechAudio without any codec backend", () => {
  beforeAll(() => {
    native.present = false;
    disableFfmpeg();
  });
  afterAll(() => {
    native.present = true;
    restoreFfmpeg();
  });

  it("rewrites uncompressed audio within the limit as 16 kHz mono 16-bit WAV and keeps its timing", async () => {
    // As the live failure: 44.1 kHz stereo WAV under the limit, which OpenRouter still refused as too large.
    const source = encodeWav(toneAtOneSecond(44_100, 2), 44_100, 2);
    const result = await compactSpeechAudio(source);

    expect(result).toMatchObject({ change: "pcm", offsetSec: 0 });
    expect(result.bytes.length).toBeLessThan(source.length / 5);
    const wav = readWav(result.bytes);
    expect(wav).toMatchObject({ sampleRate: 16_000, channels: 1, bits: 16 });
    expect(wav.durationSec).toBeCloseTo(3, 2);
    expect(Math.abs(wav.onsetSec - 1)).toBeLessThan(0.002);
  });

  it("leaves 16 kHz mono 16-bit WAV within the limit as it is", async () => {
    const source = encodeWav(toneAtOneSecond(16_000, 1), 16_000, 1);
    expect(await compactSpeechAudio(source)).toEqual({ bytes: source, change: "unchanged", offsetSec: 0 });
  });

  it("leaves compressed audio and a video within the limit as they are", async () => {
    for (const name of ["audio.m4a", "av.mp4"]) {
      const source = await read(name);
      expect(await compactSpeechAudio(source)).toEqual({ bytes: source, change: "unchanged", offsetSec: 0 });
    }
  });

  it("rewrites uncompressed audio past the limit as 16 kHz mono 16-bit WAV and keeps its timing", async () => {
    const source = encodeWav(toneAtOneSecond(48_000, 2), 48_000, 2);
    const result = await compactSpeechAudio(source, { maxBytes: 1024 });

    expect(result).toMatchObject({ change: "pcm", offsetSec: 0 });
    // A third of the rate and half the channels: six times smaller.
    expect(result.bytes.length).toBeLessThan(source.length / 5);
    const wav = readWav(result.bytes);
    expect(wav).toMatchObject({ sampleRate: 16_000, channels: 1, bits: 16 });
    expect(wav.durationSec).toBeCloseTo(3, 2);
    expect(Math.abs(wav.onsetSec - 1)).toBeLessThan(0.002);
  });

  it("copies the audio track out of a video past the limit and names the source time of its first sample", async () => {
    const source = await read("av.mp4");
    const before = await probeMedia(source);
    const result = await compactSpeechAudio(source, { maxBytes: source.length - 1 });

    expect(result.change).toBe("audio_track");
    expect(result.bytes.length).toBeLessThan(source.length);
    const after = await probeMedia(result.bytes);
    expect(after.video).toBeNull();
    expect(after.audio).toEqual(before.audio);
    // The AAC priming plays before source time zero.
    expect(result.offsetSec).toBeLessThanOrEqual(0);
    // A time in the copy plus offsetSec is the same time in the source.
    const sourceOnset = await onsetSec(source, "source-onset.mp4");
    const copyOnset = await onsetSec(result.bytes, "copy-onset.m4a");
    expect(Math.abs(copyOnset + result.offsetSec - sourceOnset)).toBeLessThan(0.002);
  });

  it("sends compressed audio past the limit as it is when it cannot encode it", async () => {
    const source = await read("audio.m4a");
    expect(await compactSpeechAudio(source, { maxBytes: 1024 })).toEqual({ bytes: source, change: "unchanged", offsetSec: 0 });
  });

  it("sends 16 kHz mono WAV past the limit as it is when it cannot encode it", async () => {
    const source = encodeWav(toneAtOneSecond(16_000, 1), 16_000, 1);
    expect(await compactSpeechAudio(source, { maxBytes: 1024 })).toEqual({ bytes: source, change: "unchanged", offsetSec: 0 });
  });

  it("sends bytes that are not media it reads as they are, for the provider to judge", async () => {
    const source = new TextEncoder().encode("not media at all");
    expect(await compactSpeechAudio(source, { maxBytes: 1 })).toEqual({ bytes: source, change: "unchanged", offsetSec: 0 });
  });

  it("refuses media that has no audio track", async () => {
    await expect(compactSpeechAudio(await read("video.mp4"), { maxBytes: 1 })).rejects.toThrow(/no audio track/);
  });
});

describe("transcribeSpeech without any codec backend", () => {
  beforeAll(() => {
    native.present = false;
    disableFfmpeg();
  });
  afterAll(() => {
    native.present = true;
    restoreFfmpeg();
  });

  it("sends 48 kHz stereo WAV as 16 kHz mono 16-bit WAV", async () => {
    // The live failure: OpenRouter refused 17 MB of 48 kHz stereo WAV as a large audio input.
    const source = encodeWav(toneAtOneSecond(48_000, 2), 48_000, 2);
    const uploads: Uint8Array[] = [];
    const transcript = await transcribeSpeech(source, async (audio) => {
      uploads.push(audio);
      return { text: "a tone" };
    });

    expect(uploads).toHaveLength(1);
    expect(readWav(uploads[0]!)).toMatchObject({ sampleRate: 16_000, channels: 1, bits: 16 });
    expect(transcript).toEqual({ text: "a tone", chunks: [], change: "pcm" });
  });

  it("sends the audio track of a video past the limit and answers its chunk times in the source's time", async () => {
    const source = await read("av.mp4");
    const maxBytes = source.length - 1;
    const compact = await compactSpeechAudio(source, { maxBytes });
    expect(compact.offsetSec).toBeLessThan(0);
    const uploads: Uint8Array[] = [];
    const transcript = await transcribeSpeech(
      source,
      async (audio) => {
        uploads.push(audio);
        return {
          text: "a tone",
          chunks: [
            { text: "a", timestamp: [0, 1] },
            { text: "tone", timestamp: [1, 2] }
          ]
        };
      },
      { maxBytes }
    );

    expect(uploads).toEqual([compact.bytes]);
    expect(transcript).toEqual({
      text: "a tone",
      // The priming plays before source time zero, so the first start is zero.
      chunks: [
        { text: "a", timestamp: [0, 1 + compact.offsetSec] },
        { text: "tone", timestamp: [1 + compact.offsetSec, 2 + compact.offsetSec] }
      ],
      change: "audio_track"
    });
  });

  it("does not call the recognizer for media without an audio track", async () => {
    let called = false;
    await expect(
      transcribeSpeech(await read("video.mp4"), async () => {
        called = true;
        return { text: "" };
      })
    ).rejects.toThrow(/no audio track/);
    expect(called).toBe(false);
  });
});

describe.runIf(hasFfmpeg())("compactSpeechAudio and transcribeSpeech with the ffmpeg helper", () => {
  beforeAll(() => {
    native.present = false;
    restoreFfmpeg();
  });
  afterAll(() => {
    native.present = true;
  });

  it("always encodes WAV, M4A, and video to fast compact 16 kHz mono MP3 and keeps timing", async () => {
    const wav = encodeWav(toneAtOneSecond(44_100, 2), 44_100, 2);
    const wavResult = await compactSpeechAudio(wav);
    expect(wavResult).toMatchObject({ change: "encoded", offsetSec: 0 });
    expect(sniffAudioMimeOrNull(wavResult.bytes)).toBe("audio/mpeg");
    expect(wavResult.bytes.length).toBeLessThan(wav.length / 20);
    const wavProbed = await probeMedia(wavResult.bytes);
    expect(wavProbed.audio).toMatchObject({ codec: "mp3", sampleRate: 16_000, channels: 1 });
    const wavOnset = await onsetSec(wavResult.bytes, "ffmpeg-wav-onset.mp3");
    expect(Math.abs(wavOnset + wavResult.offsetSec - 1)).toBeLessThan(0.01);

    const m4a = await read("audio.m4a");
    const m4aResult = await compactSpeechAudio(m4a);
    expect(m4aResult).toMatchObject({ change: "encoded", offsetSec: 0 });
    expect(sniffAudioMimeOrNull(m4aResult.bytes)).toBe("audio/mpeg");
    expect(m4aResult.bytes.length).toBeLessThan(m4a.length);

    const video = await read("av.mp4");
    const videoResult = await compactSpeechAudio(video);
    expect(videoResult).toMatchObject({ change: "encoded", offsetSec: 0 });
    expect(sniffAudioMimeOrNull(videoResult.bytes)).toBe("audio/mpeg");
    expect(videoResult.bytes.length).toBeLessThan(video.length);
    expect((await probeMedia(videoResult.bytes)).video).toBeNull();
  });

  it("leaves already-compact 16 kHz mono MP3 under the limit unchanged", async () => {
    const wav = encodeWav(toneAtOneSecond(16_000, 1), 16_000, 1);
    const encoded = await compactSpeechAudio(wav);
    expect(encoded.change).toBe("encoded");

    const secondPass = await compactSpeechAudio(encoded.bytes);
    expect(secondPass).toEqual({ bytes: encoded.bytes, change: "unchanged", offsetSec: 0 });
  });

  it("splits long audio over maxBytes into MP3 windows and offsets chunk timestamps", async () => {
    // 3 s of 32 kbps MP3 is ~12 KB; capping at 6 KB forces multiple windows.
    const wav = encodeWav(toneAtOneSecond(48_000, 2), 48_000, 2);
    const uploads: Uint8Array[] = [];
    const transcript = await transcribeSpeech(
      wav,
      async (audio) => {
        const index = uploads.length;
        uploads.push(audio);
        return {
          text: `part-${index}`,
          chunks: [{ text: `part-${index}`, timestamp: [0.1, 0.9] }]
        };
      },
      { maxBytes: 6000 }
    );

    expect(uploads.length).toBeGreaterThanOrEqual(2);
    for (const chunk of uploads) {
      expect(sniffAudioMimeOrNull(chunk)).toBe("audio/mpeg");
      expect(chunk.length).toBeLessThanOrEqual(6000);
    }
    expect(transcript.change).toBe("encoded");
    expect(transcript.text).toBe(uploads.map((_, i) => `part-${i}`).join(" "));
    expect(transcript.chunks).toHaveLength(uploads.length);
    // Each window's chunk timestamps strictly advance across windows.
    for (let i = 1; i < transcript.chunks.length; i++) {
      expect(transcript.chunks[i]!.timestamp[0]).toBeGreaterThan(transcript.chunks[i - 1]!.timestamp[0]);
    }
  });
});

describe("compactSpeechAudio with the native media module", () => {
  beforeAll(() => {
    native.present = true;
    disableFfmpeg();
  });
  afterAll(() => {
    restoreFfmpeg();
  });

  it("encodes compressed audio as 16 kHz mono Opus and keeps its timing", async () => {
    const source = await read("audio.m4a");
    const result = await compactSpeechAudio(source, { maxBytes: source.length - 1 });

    expect(result).toMatchObject({ change: "encoded", offsetSec: 0 });
    expect(result.bytes.length).toBeLessThan(source.length);
    const after = await probeMedia(result.bytes);
    expect(after.format).toMatch(/ogg/i);
    expect(after.audio).toMatchObject({ codec: "opus", channels: 1 });
    expect(after.durationSec).toBeCloseTo(3, 1);
    const sourceOnset = await onsetSec(source, "source-onset.m4a");
    const encodedOnset = await onsetSec(result.bytes, "encoded-onset.ogg");
    expect(Math.abs(encodedOnset + result.offsetSec - sourceOnset)).toBeLessThan(0.005);
  });

  it("encodes a video to audio-only speech, from the source", async () => {
    const source = await read("av.mp4");
    const result = await compactSpeechAudio(source, { maxBytes: 1024 });

    expect(result).toMatchObject({ change: "encoded", offsetSec: 0 });
    expect((await probeMedia(result.bytes)).video).toBeNull();
  });
});
