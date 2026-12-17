import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/media/index.js", () => {
  throw new Error("ffmpeg binary is not available");
});
vi.mock("../../src/media/probe.js", () => {
  throw new Error("ffmpeg binary is not available");
});

describe("probeVideoDurationSeconds without media-codecs", () => {
  it("names how to install ffmpeg", async () => {
    const { probeVideoDurationSeconds } = await import("../../src/providers/video-frames.js");
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
    await expect(probeVideoDurationSeconds(webm, new AbortController().signal))
      .rejects.toThrow(/Install ffmpeg on PATH.*NODETOOL_FFMPEG_PATH/);
  });
});
