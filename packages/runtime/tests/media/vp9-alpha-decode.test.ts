/**
 * Regression suite for AF16: transparent WebM VP9 (`yuva420p`) streams must
 * retain their alpha channel through production FFmpeg frame readers
 * (`openRgbaFrameReader` and `pngFrames({ alpha: true })`).
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { probeVideoInput } from "../../src/media/ffmpeg.js";
import {
  hasDecoder,
  hasEncoder,
  openRgbaFrameReader,
  openVideoFrameEncoder,
  pngFrames
} from "../../src/media/index.js";

const WIDTH = 64;
const HEIGHT = 32;
const FRAMES = 4;

/**
 * Four horizontal bands of width 16 with distinct straight-alpha values:
 * [0, 15] alpha=0, [16, 31] alpha=64, [32, 47] alpha=128, [48, 63] alpha=255.
 * Foreground color is pure blue (0, 0, 255) wherever alpha > 0.
 */
function fourBandAlphaFrame(): Uint8Array {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4);
  const bandAlphas = [0, 64, 128, 255];
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const band = Math.min(3, Math.floor(x / 16));
      const alpha = bandAlphas[band]!;
      const idx = (y * WIDTH + x) * 4;
      rgba[idx] = 0;
      rgba[idx + 1] = 0;
      rgba[idx + 2] = alpha > 0 ? 255 : 0;
      rgba[idx + 3] = alpha;
    }
  }
  return rgba;
}

function sampleAlpha(rgba: Uint8Array, x: number, y: number): number {
  return rgba[(y * WIDTH + x) * 4 + 3]!;
}

const canEncodeVp9 = await hasEncoder("libvpx-vp9");

describe.runIf(canEncodeVp9)("VP9 alpha decode in production frame readers (AF16)", () => {
  let dir = "";
  let alphaWebm = "";
  let opaqueWebm = "";

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-vp9-alpha-"));
    alphaWebm = path.join(dir, "alpha.webm");
    opaqueWebm = path.join(dir, "opaque.webm");

    const alphaEnc = await openVideoFrameEncoder({
      outPath: alphaWebm,
      fps: 4,
      input: "rgba",
      width: WIDTH,
      height: HEIGHT,
      spec: {
        codec: "libvpx-vp9",
        pixelFormat: "yuva420p",
        options: { crf: "10", b: "0", "auto-alt-ref": "0" }
      }
    });
    const frame = fourBandAlphaFrame();
    for (let i = 0; i < FRAMES; i++) {
      await alphaEnc.write(frame);
    }
    await alphaEnc.finish();

    const opaqueEnc = await openVideoFrameEncoder({
      outPath: opaqueWebm,
      fps: 4,
      input: "rgba",
      width: WIDTH,
      height: HEIGHT,
      spec: {
        codec: "libvpx-vp9",
        pixelFormat: "yuv420p",
        options: { crf: "20", b: "0" }
      }
    });
    for (let i = 0; i < FRAMES; i++) {
      await opaqueEnc.write(frame);
    }
    await opaqueEnc.finish();
  });

  afterAll(async () => {
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("preserves all four alpha bands across frames in openRgbaFrameReader", async () => {
    const reader = await openRgbaFrameReader({
      filePath: alphaWebm,
      filter: "format=rgba"
    });
    expect(reader).not.toBeNull();
    const decoded: Uint8Array[] = [];
    try {
      let next = await reader!.next();
      while (next) {
        decoded.push(next.rgba);
        next = await reader!.next();
      }
    } finally {
      await reader!.close();
    }

    expect(decoded.length).toBeGreaterThanOrEqual(3);
    for (const pixels of decoded) {
      expect(sampleAlpha(pixels, 8, 16)).toBeLessThanOrEqual(4);
      expect(sampleAlpha(pixels, 24, 16)).toBeGreaterThanOrEqual(52);
      expect(sampleAlpha(pixels, 24, 16)).toBeLessThanOrEqual(76);
      expect(sampleAlpha(pixels, 40, 16)).toBeGreaterThanOrEqual(116);
      expect(sampleAlpha(pixels, 40, 16)).toBeLessThanOrEqual(140);
      expect(sampleAlpha(pixels, 56, 16)).toBeGreaterThanOrEqual(250);
    }
  });

  it("preserves alpha when openRgbaFrameReader seeks with seekSec > 0", async () => {
    const reader = await openRgbaFrameReader({
      filePath: alphaWebm,
      filter: "format=rgba",
      seekSec: 0.5
    });
    expect(reader).not.toBeNull();
    let frame: Awaited<ReturnType<NonNullable<typeof reader>["next"]>> = null;
    try {
      frame = await reader!.next();
    } finally {
      await reader!.close();
    }
    expect(frame).not.toBeNull();
    expect(sampleAlpha(frame!.rgba, 8, 16)).toBeLessThanOrEqual(4);
    expect(sampleAlpha(frame!.rgba, 40, 16)).toBeGreaterThanOrEqual(116);
    expect(sampleAlpha(frame!.rgba, 40, 16)).toBeLessThanOrEqual(140);
    expect(sampleAlpha(frame!.rgba, 56, 16)).toBeGreaterThanOrEqual(250);
  });

  it("preserves alpha in pngFrames({ alpha: true })", async () => {
    const frames: Uint8Array[] = [];
    for await (const png of pngFrames({ filePath: alphaWebm, alpha: true, limit: 1 })) {
      frames.push(png);
    }
    expect(frames).toHaveLength(1);
    const pngPath = path.join(dir, "decoded-frame.png");
    await fs.writeFile(pngPath, frames[0]!);
    const reader = await openRgbaFrameReader({
      filePath: pngPath,
      filter: "format=rgba"
    });
    expect(reader).not.toBeNull();
    const frame = await reader!.next();
    await reader!.close();
    expect(frame).not.toBeNull();
    expect(sampleAlpha(frame!.rgba, 8, 16)).toBeLessThanOrEqual(4);
    expect(sampleAlpha(frame!.rgba, 40, 16)).toBeGreaterThanOrEqual(116);
    expect(sampleAlpha(frame!.rgba, 40, 16)).toBeLessThanOrEqual(140);
    expect(sampleAlpha(frame!.rgba, 56, 16)).toBeGreaterThanOrEqual(250);
  });

  it("continues decoding opaque VP9 cleanly", async () => {
    const probe = await probeVideoInput(opaqueWebm);
    expect(probe).toEqual({ hasVideo: true, inputDecoder: null });
    const reader = await openRgbaFrameReader({
      filePath: opaqueWebm,
      filter: "format=rgba"
    });
    expect(reader).not.toBeNull();
    const frame = await reader!.next();
    await reader!.close();
    expect(frame).not.toBeNull();
    expect(sampleAlpha(frame!.rgba, 8, 16)).toBe(255);
    expect(sampleAlpha(frame!.rgba, 56, 16)).toBe(255);
  });

  it("selects libvpx-vp9 for transparent VP9 and fails explicitly if that decoder is absent", async () => {
    expect(await hasDecoder("libvpx-vp9")).toBe(true);
    expect(await probeVideoInput(alphaWebm)).toEqual({
      hasVideo: true,
      inputDecoder: "libvpx-vp9"
    });
    await expect(
      probeVideoInput(alphaWebm, undefined, new Set(["vp9"]))
    ).rejects.toThrow(/Decoding transparent vp9 video requires FFmpeg's libvpx-vp9 decoder/);
  });
});
