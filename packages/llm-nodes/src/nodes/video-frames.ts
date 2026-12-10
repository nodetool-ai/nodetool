/**
 * Still frames from a video, for language models that read images but not
 * video. Decision uses them to review a generated clip.
 */

import type { ImageRef } from "@nodetool-ai/node-sdk";
import type { MediaRefValue, ProcessingContext } from "@nodetool-ai/runtime";
import { loadMediaRefBytes } from "@nodetool-ai/runtime";

/** Frames sampled from each video a model reviews. */
export const VIDEO_REVIEW_FRAMES = 4;

/**
 * The times, in seconds, of `count` frames spread evenly across a clip of
 * `durationSec`: the middle of each of `count` equal slices, so the first and
 * last frames are not black lead-in or fade-out.
 */
export function frameSampleTimes(durationSec: number, count: number): number[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || count <= 0) {
    return [0];
  }
  return Array.from({ length: count }, (_, i) => ((i + 0.5) * durationSec) / count);
}

/**
 * `count` PNG frames spread across `video`, as image refs. Throws when the
 * video has no bytes or no decodable picture, so a review never passes a clip
 * the model could not see.
 */
export async function sampleVideoFrames(
  video: MediaRefValue,
  context: ProcessingContext | undefined,
  count: number = VIDEO_REVIEW_FRAMES
): Promise<ImageRef[]> {
  const bytes = await loadMediaRefBytes(video, context);
  if (!bytes || bytes.length === 0) {
    throw new Error("The video has no data to review.");
  }
  const scratch = context?.host?.io.files("scratch");
  if (!scratch) {
    throw new Error("Scratch file storage is required to review video frames.");
  }
  const scratchName = `review-frames-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.mp4`;
  try {
    await scratch.write(scratchName, bytes);
    const filePath = await scratch.materialize(scratchName);
    const { pngFrames, probeMedia } = await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ "@nodetool-ai/runtime/media"
    );
    const probe = await probeMedia(filePath);
    if (!probe.video) {
      throw new Error("The video has no picture to review.");
    }
    const frames: ImageRef[] = [];
    for (const seekSec of frameSampleTimes(probe.durationSec ?? 0, count)) {
      for await (const png of pngFrames({ filePath, seekSec, limit: 1 })) {
        frames.push({ type: "image", data: Buffer.from(png).toString("base64") } as ImageRef);
      }
    }
    if (frames.length === 0) {
      throw new Error("No frame could be read from the video.");
    }
    return frames;
  } finally {
    await scratch.delete(scratchName).catch(() => undefined);
  }
}
