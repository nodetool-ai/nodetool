/**
 * Verify that the available `ffmpeg` CLI build provides the core filters and
 * encoders required by the media module, and accurately reports missing ones.
 */

import { describe, expect, it } from "vitest";

import { hasEncoder, hasFilter, hasNativeMedia } from "../../src/media/index.js";

const CORE_FILTERS = [
  "scale", "fps", "setpts", "asetpts", "trim", "atrim", "format", "aformat",
  "atempo", "afade", "adelay", "amix", "apad", "pan", "aresample", "volume",
  "overlay", "xfade", "acrossfade", "colorbalance", "nlmeans", "deshake",
  "cropdetect", "unsharp", "boxblur", "eq", "colorkey",
  "reverse", "areverse", "rotate", "select", "showwavespic", "concat", "anullsrc",
  "color", "loudnorm", "highpass", "lowpass", "equalizer",
  "acompressor", "alimiter", "aecho"
];

const CORE_ENCODERS = [
  "prores_ks", "png", "mjpeg", "ffv1", "aac", "flac", "pcm_s16le", "pcm_f32le"
];

describe.runIf(hasNativeMedia())("ffmpeg build capabilities", () => {
  it.each(CORE_FILTERS)("has the %s filter", async (name) => {
    expect(await hasFilter(name)).toBe(true);
  });

  it.each(CORE_ENCODERS)("has the %s encoder", async (name) => {
    expect(await hasEncoder(name)).toBe(true);
  });

  it("has at least one H.264 encoder", async () => {
    const candidates = await Promise.all([
      hasEncoder("libx264"),
      hasEncoder("h264_videotoolbox"),
      hasEncoder("libopenh264")
    ]);
    expect(candidates.some(Boolean)).toBe(true);
  });

  it("answers false for an encoder or filter the build lacks", async () => {
    expect(await hasEncoder("no_such_encoder")).toBe(false);
    expect(await hasFilter("no_such_filter")).toBe(false);
  });
});
