/**
 * Muse Video 2 request helpers for the Meta provider: the size table, ratio
 * choice, and the input-video conditioning Meta requires.
 *
 * Meta accepts input video only at one of its output sizes, at 24 fps, with no
 * rotation metadata, at least 4 seconds long, and at most 30 seconds in total.
 * See https://dev.meta.ai/docs/muse-video (read 2026-12-17).
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ConcatSegment } from "../media/concat.js";
import { probeMedia } from "../media/probe.js";

export const MUSE_VIDEO_MODEL = "muse-video-2.0";

/** Output size of each `ratio` at 720p, the only resolution Meta serves. */
export const MUSE_VIDEO_SIZES: Readonly<Record<string, readonly [number, number]>> = {
  "16:9": [1280, 720],
  "9:16": [720, 1280],
  "4:3": [960, 720],
  "3:4": [720, 960],
  "1:1": [720, 720],
  "21:9": [1680, 720]
};
export const MUSE_VIDEO_RATIOS = Object.keys(MUSE_VIDEO_SIZES);
export const MUSE_VIDEO_FPS = 24;
export const MUSE_VIDEO_MIN_SECONDS = 4;
export const MUSE_VIDEO_MAX_SECONDS = 30;
export const MUSE_VIDEO_DURATIONS = Array.from(
  { length: MUSE_VIDEO_MAX_SECONDS - MUSE_VIDEO_MIN_SECONDS + 1 },
  (_, i) => MUSE_VIDEO_MIN_SECONDS + i
);
export const MUSE_MAX_REFERENCE_IMAGES = 20;
export const MUSE_MAX_REFERENCE_VIDEOS = 5;
export const MUSE_MAX_REFERENCE_AUDIOS = 5;

/** Whole seconds within Meta's 4–30 range, or undefined when unset. */
export function museDuration(seconds: number | null | undefined): number | undefined {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(
    MUSE_VIDEO_MAX_SECONDS,
    Math.max(MUSE_VIDEO_MIN_SECONDS, Math.round(seconds))
  );
}

/** The requested ratio, which must be one Meta serves. */
export function museRatio(ratio: string | null | undefined): string | undefined {
  const value = ratio?.trim();
  if (!value) return undefined;
  if (!MUSE_VIDEO_SIZES[value]) {
    throw new Error(
      `Muse Video 2 supports aspect ratios ${MUSE_VIDEO_RATIOS.join(", ")}, got ${value}.`
    );
  }
  return value;
}

/** Meta serves 720p only. Any other resolution is refused before spending. */
export function requireMuseResolution(resolution: string | null | undefined): void {
  const value = resolution?.trim().toLowerCase();
  if (value && value !== "720p") {
    throw new Error(`Muse Video 2 renders 720p only, got ${resolution}.`);
  }
}

/** The ratio whose output size is closest in shape to `width`x`height`. */
export function closestMuseRatio(width: number, height: number): string {
  const target = Math.log(width / height);
  let best = "16:9";
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [ratio, [w, h]] of Object.entries(MUSE_VIDEO_SIZES)) {
    const distance = Math.abs(Math.log(w / h) - target);
    if (distance < bestDistance) {
      best = ratio;
      bestDistance = distance;
    }
  }
  return best;
}

export interface MuseVideoInput {
  /** MP4 bytes at a Meta output size and 24 fps. */
  bytes: Uint8Array;
  ratio: string;
  durationSec: number;
}

/**
 * Fit a source clip to the Meta output size closest to its shape (or `ratio`),
 * at 24 fps, keeping its sound. `window` picks the first or last 30 seconds of
 * a longer clip. A clip that already matches passes through unchanged.
 */
export async function conditionMuseVideo(
  video: Uint8Array,
  options: {
    ratio?: string;
    window: "first" | "last";
    signal?: AbortSignal;
  }
): Promise<MuseVideoInput> {
  if (video.length === 0) throw new Error("Muse Video 2 needs a non-empty source video.");
  const probe = await probeMedia(video, { signal: options.signal });
  const stream = probe.video;
  if (!stream) throw new Error("The source video has no video stream.");
  const durationSec = probe.durationSec ?? 0;
  if (durationSec > 0 && durationSec < MUSE_VIDEO_MIN_SECONDS - 0.05) {
    throw new Error(
      `Muse Video 2 needs source clips of at least ${MUSE_VIDEO_MIN_SECONDS} seconds, got ${durationSec.toFixed(1)}.`
    );
  }
  const ratio =
    options.ratio ?? closestMuseRatio(stream.displayWidth, stream.displayHeight);
  const [width, height] = MUSE_VIDEO_SIZES[ratio]!;
  const fits =
    /mp4|quicktime|mov/i.test(probe.format) &&
    stream.rotation === 0 &&
    stream.width === width &&
    stream.height === height &&
    stream.constantFrameRate &&
    stream.nominalFps !== null &&
    Math.abs(stream.nominalFps - MUSE_VIDEO_FPS) < 0.01 &&
    durationSec > 0 &&
    durationSec <= MUSE_VIDEO_MAX_SECONDS;
  if (fits) return { bytes: video, ratio, durationSec };

  const keptSec =
    durationSec > 0 ? Math.min(durationSec, MUSE_VIDEO_MAX_SECONDS) : MUSE_VIDEO_MAX_SECONDS;
  const inSec =
    options.window === "last" && durationSec > MUSE_VIDEO_MAX_SECONDS
      ? durationSec - MUSE_VIDEO_MAX_SECONDS
      : 0;
  const bytes = await withScratch(async (dir) => {
    const source = path.join(dir, "source");
    await writeFile(source, video);
    return encode(dir, width, height, [
      { kind: "video", filePath: source, inSec, durationSec: keptSec, withAudio: true }
    ], options.signal);
  });
  return { bytes, ratio, durationSec: keptSec };
}

async function encode(
  dir: string,
  width: number,
  height: number,
  segments: ConcatSegment[],
  signal?: AbortSignal
): Promise<Uint8Array> {
  const outPath = path.join(dir, "out.mp4");
  // Loaded on use: the ffmpeg modules read `process` at load, and browser
  // bundles of the runtime import this provider.
  const { concatSegments } = await import("../media/concat.js");
  await concatSegments({
    outPath,
    width,
    height,
    fps: MUSE_VIDEO_FPS,
    segments,
    videoFilter:
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
    video: { codec: "libx264", pixelFormat: "yuv420p" },
    audioCodec: "aac",
    signal
  });
  return new Uint8Array(await readFile(outPath));
}

async function withScratch<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "nodetool-muse-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
