import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runFfmpeg } from "../../src/media/ffmpeg.js";
import { PamStreamParser } from "../../src/media/filter-graph.js";
import { PngStreamParser } from "../../src/media/frames.js";
import {
  concatCopy,
  concatSegments,
  convertAudioToWav,
  encodeAudioToFile,
  muxAudioWithVideoCopy,
  openFilterGraph,
  openRgbaFrameReader,
  openVideoFrameEncoder,
  pngFrames,
  transformMedia,
  verifyDecodes,
  type MediaFrame
} from "../../src/media/index.js";
import { generateMedia, inspectMedia, solidRgba } from "../../src/media/testing.js";

let dir: string;
const file = (name: string): string => path.join(dir, name);

function makeAudioFrame(sampleRate: number, channels: number, nbSamples: number): MediaFrame {
  const buf = Buffer.alloc(nbSamples * channels * 4);
  return {
    width: 0,
    height: 0,
    sampleRate,
    nbChannels: channels,
    channels,
    nbSamples,
    format: "flt",
    toBuffer: () => buf,
    getMetadata: () => ({ getAll: () => ({}) }),
    free: () => {}
  };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-media-fixes-"));
  await generateMedia({
    outPath: file("clip.mp4"),
    video: { source: "testsrc2=size=64x48:rate=24:duration=1" },
    audio: { source: "sine=frequency=440:sample_rate=48000:duration=1" }
  });
  await runFfmpeg([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=green:s=32x24:d=0.1",
    "-frames:v",
    "1",
    file("still.gif")
  ]);
  await runFfmpeg([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=32x24:rate=10:duration=0.3",
    "-c:v",
    "mpeg4",
    file("short.avi")
  ]);
});

afterAll(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

describe("F1: cleanup after abort does not reject", () => {
  it("openRgbaFrameReader.close() resolves cleanly after signal abort", async () => {
    const controller = new AbortController();
    const reader = await openRgbaFrameReader({
      filePath: file("clip.mp4"),
      filter: "format=rgba",
      signal: controller.signal
    });
    expect(reader).not.toBeNull();
    await reader!.next();
    controller.abort(new Error("user cancelled"));
    await expect(reader!.close()).resolves.toBeUndefined();
  });

  it("openVideoFrameEncoder.abort() resolves cleanly after signal abort", async () => {
    const controller = new AbortController();
    const encoder = await openVideoFrameEncoder({
      outPath: file("aborted-cleanup.mp4"),
      fps: 24,
      input: "rgba",
      width: 16,
      height: 16,
      spec: { codec: "libx264", pixelFormat: "yuv420p" },
      signal: controller.signal
    });
    await encoder.write(solidRgba(16, 16, [10, 20, 30, 255]));
    controller.abort(new Error("user cancelled"));
    await expect(encoder.abort()).resolves.toBeUndefined();
  });

  it("openFilterGraph.close() resolves cleanly after signal abort", async () => {
    const controller = new AbortController();
    const run = await openFilterGraph({
      filePath: file("clip.mp4"),
      kind: "audio",
      filter: "anull",
      signal: controller.signal
    });
    expect(run).not.toBeNull();
    const iter = run!.frames();
    await iter.next();
    controller.abort(new Error("user cancelled"));
    await expect(run!.close()).resolves.toBeUndefined();
  });

  it("pngFrames preserves the original abort error instead of throwing in finally", async () => {
    const controller = new AbortController();
    const abortReason = new Error("custom-abort-reason");
    const run = async (): Promise<void> => {
      for await (const _frame of pngFrames({
        filePath: file("clip.mp4"),
        signal: controller.signal
      })) {
        controller.abort(abortReason);
      }
    };
    await expect(run()).rejects.toBe(abortReason);
  });
});

describe("F2: encodePcmWavToFile resampling cleanup awaits reader before closing handle", () => {
  it("preserves original error without handle-close race on abort/error", async () => {
    const customError = new Error("upstream audio failure");
    async function* failingAudio(): AsyncGenerator<MediaFrame> {
      // Different sample rate (44100 -> 48000) forces the resampleProc branch.
      for (let i = 0; i < 10; i++) {
        yield makeAudioFrame(44100, 2, 1024);
      }
      throw customError;
    }
    await expect(
      encodeAudioToFile({
        audio: failingAudio(),
        outPath: file("resample-fail.wav"),
        codec: "pcm_s16le",
        sampleRate: 48000,
        channels: 2
      })
    ).rejects.toBe(customError);
  });
});

describe("F3: concatCopy rejects directive injection characters", () => {
  it("rejects input paths containing LF, CR, or NUL before running ffmpeg", async () => {
    await expect(
      concatCopy({
        inputPaths: ["/tmp/a.mp4\nfile '/etc/passwd'"],
        outPath: file("injected.mp4")
      })
    ).rejects.toThrow(/CR|LF|NUL|newline|control/i);

    await expect(
      concatCopy({
        inputPaths: ["/tmp/a.mp4\rfile '/etc/passwd'"],
        outPath: file("injected2.mp4")
      })
    ).rejects.toThrow(/CR|LF|NUL|newline|control/i);

    await expect(
      concatCopy({
        inputPaths: ["/tmp/a.mp4\0extra"],
        outPath: file("injected3.mp4")
      })
    ).rejects.toThrow(/CR|LF|NUL|newline|control/i);
  });
});

describe("F5: verifyDecodes rejects streams that decode to zero samples", () => {
  it("throws on a valid 44-byte empty WAV with data size 0", async () => {
    const header = Buffer.alloc(44);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36, 4);
    header.write("WAVE", 8, "ascii");
    header.write("fmt ", 12, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(48000, 24);
    header.writeUInt32LE(96000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(0, 40);

    await expect(verifyDecodes(header, { kind: "audio", format: "wav" })).rejects.toThrow(
      /decoded to nothing/i
    );
  });
});

describe("F6: muxAudioWithVideoCopy stops feeding stdin when ffmpeg finishes under -shortest", () => {
  it("breaks out of a long custom audio iterable once ffmpeg closes stdin", async () => {
    let yielded = 0;
    const maxFrames = 5000;
    async function* longAudio(): AsyncGenerator<MediaFrame> {
      for (let i = 0; i < maxFrames; i++) {
        yielded += 1;
        yield makeAudioFrame(48000, 2, 1024);
      }
    }

    await muxAudioWithVideoCopy({
      videoPath: file("short.avi"),
      audio: longAudio(),
      outPath: file("shortest-mux.mkv"),
      codec: "aac",
      sampleRate: 48000
    });

    expect(yielded).toBeLessThan(maxFrames);
    const report = await inspectMedia(file("shortest-mux.mkv"));
    expect(report.video).not.toBeNull();
    expect(report.audio).not.toBeNull();
  });
});

describe("F12: concatSegments handles GIF image segments", () => {
  it("concatenates a single-frame GIF image segment without failing", async () => {
    await concatSegments({
      outPath: file("gif-concat.mp4"),
      width: 32,
      height: 24,
      fps: 24,
      segments: [{ kind: "image", filePath: file("still.gif"), durationSec: 0.5 }],
      videoFilter: "scale=32:24",
      video: { codec: "libx264", pixelFormat: "yuv420p" },
      audioCodec: "aac"
    });
    const report = await inspectMedia(file("gif-concat.mp4"));
    expect(report.video).toMatchObject({ width: 32, height: 24 });
    expect(report.frameTimes).toHaveLength(12);
  });
});

describe("F4: PamStreamParser and PngStreamParser linear streaming", () => {
  it("PamStreamParser handles split headers, 1-byte chunks, multi-frame chunks, and large payloads", () => {
    const makePam = (w: number, h: number, fill: number): Buffer => {
      const hdr = Buffer.from(
        `P7\nWIDTH ${w}\nHEIGHT ${h}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`,
        "ascii"
      );
      const body = Buffer.alloc(w * h * 4, fill);
      return Buffer.concat([hdr, body]);
    };

    const p1 = makePam(2, 2, 0xaa);
    const p2 = makePam(3, 1, 0x55);
    const combined = Buffer.concat([p1, p2]);

    // 1-byte chunk streaming
    const byteParser = new PamStreamParser();
    const byteFrames = [];
    for (let i = 0; i < combined.length; i++) {
      byteFrames.push(...byteParser.push(combined.subarray(i, i + 1)));
    }
    expect(byteFrames).toHaveLength(2);
    expect(byteFrames[0]).toMatchObject({ width: 2, height: 2 });
    expect(byteFrames[0]!.rgba.every((b) => b === 0xaa)).toBe(true);
    expect(byteFrames[1]).toMatchObject({ width: 3, height: 1 });
    expect(byteFrames[1]!.rgba.every((b) => b === 0x55)).toBe(true);

    // Multi-frame single chunk
    const multiParser = new PamStreamParser();
    const multiFrames = multiParser.push(combined);
    expect(multiFrames).toHaveLength(2);

    // Large 1080p-sized frame in 64 KB chunks
    const largePam = makePam(1920, 1080, 0x3c);
    const largeParser = new PamStreamParser();
    const largeFrames = [];
    for (let o = 0; o < largePam.length; o += 65536) {
      largeFrames.push(...largeParser.push(largePam.subarray(o, Math.min(o + 65536, largePam.length))));
    }
    expect(largeFrames).toHaveLength(1);
    expect(largeFrames[0]!.rgba.length).toBe(1920 * 1080 * 4);
    expect(largeFrames[0]!.rgba[0]).toBe(0x3c);
    expect(largeFrames[0]!.rgba[largeFrames[0]!.rgba.length - 1]).toBe(0x3c);
  });

  it("PngStreamParser handles 1-byte chunks, multi-PNG chunks, and large IDAT chunks", () => {
    const makeFakePng = (idatBytes: number, fill: number): Buffer => {
      const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const idatHdr = Buffer.alloc(8);
      idatHdr.writeUInt32BE(idatBytes, 0);
      idatHdr.write("IDAT", 4, "ascii");
      const idatBody = Buffer.alloc(idatBytes, fill);
      const crc = Buffer.alloc(4, 0x11);
      const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
      return Buffer.concat([sig, idatHdr, idatBody, crc, iend]);
    };

    const png1 = makeFakePng(17, 0x22);
    const png2 = makeFakePng(31, 0x77);
    const combined = Buffer.concat([png1, png2]);

    // 1-byte chunks
    const byteParser = new PngStreamParser();
    const byteOut: Uint8Array[] = [];
    for (let i = 0; i < combined.length; i++) {
      byteOut.push(...byteParser.push(combined.subarray(i, i + 1)));
    }
    expect(byteOut).toHaveLength(2);
    expect(Buffer.from(byteOut[0]!).equals(png1)).toBe(true);
    expect(Buffer.from(byteOut[1]!).equals(png2)).toBe(true);

    // Multi-PNG single chunk
    const multiOut = new PngStreamParser().push(combined);
    expect(multiOut).toHaveLength(2);
    expect(Buffer.from(multiOut[0]!).equals(png1)).toBe(true);
    expect(Buffer.from(multiOut[1]!).equals(png2)).toBe(true);

    // Large 4 MB PNG in 64 KB chunks
    const largePng = makeFakePng(4 * 1024 * 1024, 0x99);
    const largeParser = new PngStreamParser();
    const largeOut: Uint8Array[] = [];
    for (let o = 0; o < largePng.length; o += 65536) {
      largeOut.push(...largeParser.push(largePng.subarray(o, Math.min(o + 65536, largePng.length))));
    }
    expect(largeOut).toHaveLength(1);
    expect(largeOut[0]!.byteLength).toBe(largePng.byteLength);

    // Rejects invalid signature
    expect(() => new PngStreamParser().push(Buffer.from("not-a-png-file"))).toThrow(/non-PNG/i);
  });
});

describe("F10: maxOutputBytes bounds ffmpeg output via -fs", () => {
  it("convertAudioToWav caps output size when maxOutputBytes is set", async () => {
    // 1s of 48kHz mono 16-bit PCM WAV is ~96044 bytes; cap at 8000 bytes.
    await convertAudioToWav(file("clip.mp4"), file("capped.wav"), {
      sampleRate: 48000,
      channels: 1,
      maxOutputBytes: 8000
    });
    const stat = await fs.stat(file("capped.wav"));
    expect(stat.size).toBeGreaterThan(44);
    expect(stat.size).toBeLessThan(20000);
  });

  it("transformMedia caps output size when maxOutputBytes is set", async () => {
    await transformMedia({
      inputs: [{ filePath: file("clip.mp4") }],
      outPath: file("capped-transform.wav"),
      video: null,
      audio: { filter: "anull" },
      audioCodec: "pcm_s16le",
      maxOutputBytes: 8000
    });
    const stat = await fs.stat(file("capped-transform.wav"));
    expect(stat.size).toBeGreaterThan(44);
    expect(stat.size).toBeLessThan(20000);
  });
});
