import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { hasFfmpeg, resetFfmpegCache } from "@nodetool-ai/runtime/ffmpeg-codecs";
import { probeDurationSec } from "@nodetool-ai/runtime/media";
import { generateMedia } from "@nodetool-ai/runtime/media/testing";

import { PARTIAL_WINDOW_MESSAGE, wholeSourceWindow } from "../src/video-window.js";

let folder = "";
/** Two seconds of H.264. */
let video = new Uint8Array();
const savedFfmpegPath = process.env.NODETOOL_FFMPEG_PATH;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "video-window-"));
  const path = join(folder, "two-seconds.mp4");
  await generateMedia({ outPath: path, video: { source: "testsrc2=size=64x48:rate=24:duration=2" } });
  video = new Uint8Array(await readFile(path));
});

afterEach(() => {
  if (savedFfmpegPath === undefined) delete process.env.NODETOOL_FFMPEG_PATH;
  else process.env.NODETOOL_FFMPEG_PATH = savedFfmpegPath;
  resetFfmpegCache();
});

afterAll(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
});

describe("the source window of a video edit in the sidecar", () => {
  it("sends a window that covers the whole source as it is", async () => {
    expect(await wholeSourceWindow(video, 0, 2000)).toBe(video);
    // Edges within 50 ms of the source edges still count as the whole source.
    expect(await wholeSourceWindow(video, 40, 1960)).toBe(video);
    expect(await wholeSourceWindow(video, 0, 2500)).toBe(video);
  });

  it("refuses a window that leaves out part of the source when no ffmpeg helper is available", async () => {
    process.env.NODETOOL_FFMPEG_PATH = "none";
    resetFfmpegCache();
    await expect(wholeSourceWindow(video, 500, 2000)).rejects.toThrow(PARTIAL_WINDOW_MESSAGE);
    await expect(wholeSourceWindow(video, 500, 2000)).rejects.toMatchObject({ code: "NOT_IMPLEMENTED" });
    await expect(wholeSourceWindow(video, 0, 1500)).rejects.toThrow(PARTIAL_WINDOW_MESSAGE);
  });

  it("refuses bytes whose duration it cannot read", async () => {
    await expect(wholeSourceWindow(new Uint8Array([1, 2, 3]), 0, 2000)).rejects.toThrow(PARTIAL_WINDOW_MESSAGE);
  });

  it.runIf(hasFfmpeg())("trims a partial window through the ffmpeg helper when available", async () => {
    const trimmed = await wholeSourceWindow(video, 500, 1500);
    expect(trimmed).not.toBe(video);
    const duration = await probeDurationSec(trimmed);
    expect(duration).not.toBeNull();
    expect(duration!).toBeGreaterThan(0.8);
    expect(duration!).toBeLessThan(1.25);
  });
});
