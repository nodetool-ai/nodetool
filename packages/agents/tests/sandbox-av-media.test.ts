/**
 * The `video` bridge's muxing path — real ffmpeg conversions via
 * `@nodetool-ai/runtime/media`, no network.
 *
 * `video.addAudio` selects AAC when available and falls back to Opus when the
 * host cannot encode AAC, failing clearly when neither is available.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeRgbaVideo } from "@nodetool-ai/runtime/media/testing";

const encoderProbe = vi.hoisted(() => vi.fn());
vi.mock("@nodetool-ai/runtime/media", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@nodetool-ai/runtime/media")>();
  return { ...actual, hasEncoder: encoderProbe };
});

const actualRuntimeMedia =
  await vi.importActual<typeof import("@nodetool-ai/runtime/media")>(
    "@nodetool-ai/runtime/media"
  );

import { createVideoBridge } from "../src/sandbox-av-media.js";

beforeEach(() => {
  encoderProbe.mockImplementation(actualRuntimeMedia.hasEncoder);
});

const WIDTH = 16;
const HEIGHT = 16;
const FPS = 25;
const FRAMES = 7;

/** A silent H.264 MP4, encoded rather than checked in as a base64 blob. */
async function silentMp4(): Promise<Uint8Array> {
  const dir = await mkdtemp(path.join(tmpdir(), "sandbox-av-media-"));
  const outPath = path.join(dir, "silent.mp4");
  try {
    await writeRgbaVideo({
      outPath,
      width: WIDTH,
      height: HEIGHT,
      fps: FPS,
      frames: FRAMES,
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "ultrafast", crf: "18" }
      },
      frameAt: (frame) => {
        const data = new Uint8Array(WIDTH * HEIGHT * 4);
        for (let pixel = 0; pixel < WIDTH * HEIGHT; pixel += 1) {
          data[pixel * 4] = (frame * 36) % 256;
          data[pixel * 4 + 1] = (pixel * 7) % 256;
          data[pixel * 4 + 2] = 128;
          data[pixel * 4 + 3] = 255;
        }
        return data;
      }
    });
    return new Uint8Array(await readFile(outPath));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A 0.25s 440Hz mono tone. */
function toneWav(): Uint8Array {
  const sampleRate = 8_000;
  const sampleCount = 2_000;
  const bytes = new Uint8Array(44 + sampleCount * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      bytes[offset + index] = value.charCodeAt(index);
    }
  };
  text(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, sampleCount * 2, true);
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.25;
    view.setInt16(44 + index * 2, Math.round(sample * 0x7fff), true);
  }
  return bytes;
}

describe("video.addAudio", () => {
  it("muxes a soundtrack into the video and reports the audio track", async () => {
    const video = createVideoBridge();
    const combined = await video.addAudio(await silentMp4(), toneWav());

    const info = await video.info(combined);
    expect(info).toMatchObject({
      width: WIDTH,
      height: HEIGHT,
      has_audio: true
    });
  });

  it("encodes the audio with a codec this platform actually has", async () => {
    const hasAac = await actualRuntimeMedia.hasEncoder("aac");
    const hasOpus = await actualRuntimeMedia.hasEncoder("libopus");
    expect(hasAac || hasOpus).toBe(true);

    const video = createVideoBridge();
    const combined = await video.addAudio(await silentMp4(), toneWav());
    expect((await video.info(combined)).has_audio).toBe(true);
  });

  it("asks the platform which codec to use rather than assuming AAC", async () => {
    const video = createVideoBridge();
    await video.addAudio(await silentMp4(), toneWav());

    expect(encoderProbe).toHaveBeenCalledWith("aac", undefined);
  });

  it("falls back to Opus when the platform cannot encode AAC", async () => {
    encoderProbe.mockImplementation(async (name: string) => name === "libopus");

    const video = createVideoBridge();
    const combined = await video.addAudio(await silentMp4(), toneWav());

    expect((await video.info(combined)).has_audio).toBe(true);
  });

  it("fails with a clear message when no MP4 audio codec is encodable", async () => {
    encoderProbe.mockResolvedValue(false);

    const video = createVideoBridge();
    await expect(
      video.addAudio(await silentMp4(), toneWav())
    ).rejects.toThrow(/neither AAC nor Opus/);
  });

  it("keeps the result trimmable and frame-extractable", async () => {
    const video = createVideoBridge();
    const combined = await video.addAudio(await silentMp4(), toneWav());
    const trimmed = await video.trim(combined, { start: 0, end: 0.2 });

    expect((await video.info(trimmed)).has_audio).toBe(true);
    const frame = await video.extractFrame(trimmed, 0);
    expect(frame.byteLength).toBeGreaterThan(0);
  });
});
