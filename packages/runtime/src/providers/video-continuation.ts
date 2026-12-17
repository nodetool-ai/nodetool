/**
 * Join a source clip and a continuation that a model returned without it.
 * `extendVideo` promises the source window plus the extension, and some
 * continuation endpoints (Muse Video 2 on Meta and fal) return only the new
 * footage.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ConcatSegment } from "../media/concat.js";
import { probeMedia } from "../media/probe.js";

/** Endpoints whose continuation output holds only the new footage. */
export const CONTINUATION_ONLY_ENDPOINTS: ReadonlySet<string> = new Set([
  "meta/muse-video-2/continue-video"
]);

/**
 * `source` followed by `continuation`, at the continuation's frame size and
 * rate. The source is scaled and padded to fit, and both keep their sound.
 */
export async function appendContinuation(
  source: Uint8Array,
  continuation: Uint8Array,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const [sourceProbe, clipProbe] = await Promise.all([
    probeMedia(source, { signal }),
    probeMedia(continuation, { signal })
  ]);
  const clip = clipProbe.video;
  if (!clip) throw new Error("The continuation has no video stream.");
  const sourceSec = sourceProbe.durationSec ?? 0;
  const clipSec = clipProbe.durationSec ?? 0;
  if (!(sourceSec > 0) || !(clipSec > 0)) {
    throw new Error("Cannot join a source or continuation with no duration.");
  }
  const width = clip.displayWidth;
  const height = clip.displayHeight;
  const fps = clip.nominalFps ?? (Math.round(clip.averageFps) || 24);
  const dir = await mkdtemp(path.join(tmpdir(), "nodetool-continuation-"));
  try {
    const first = path.join(dir, "source");
    const second = path.join(dir, "continuation");
    await writeFile(first, source);
    await writeFile(second, continuation);
    const segments: ConcatSegment[] = [
      { kind: "video", filePath: first, durationSec: sourceSec, withAudio: true },
      { kind: "video", filePath: second, durationSec: clipSec, withAudio: true }
    ];
    const outPath = path.join(dir, "joined.mp4");
      // Loaded on use: the ffmpeg modules read `process` at load, and browser
    // bundles of the runtime import this provider.
    const { concatSegments } = await import("../media/concat.js");
    await concatSegments({
      outPath,
      width,
      height,
      fps,
      segments,
      videoFilter:
        `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
      video: { codec: "libx264", pixelFormat: "yuv420p" },
      audioCodec: "aac",
      signal
    });
    return new Uint8Array(await readFile(outPath));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
