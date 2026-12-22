/**
 * Put range edits back into a rendered clip (`clipEditSegments` in
 * `@nodetool-ai/protocol`), and fit a model's answer to the range it replaces.
 *
 * The composed clip has the base clip's length, frame size and frame rate, and
 * the base clip's sound over the whole length. Only the picture changes, and
 * only inside the edited ranges. It is always built from the base and the kept
 * results, so repairs do not stack up generation loss.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ClipEditSegment } from "@nodetool-ai/protocol";

import { loadMediaModule } from "./media-loader.js";
import { withTaskSpan } from "./tracing-helpers.js";

/** The video a kept edit plays: its bytes and the length of the range. */
export interface ClipEditResult {
  bytes: Uint8Array;
  /** How long the edited range is. The bytes are retimed to it. */
  rangeSeconds: number;
}

/** Segment totals further from the base length than this mean stale edits. */
const LENGTH_TOLERANCE_SECONDS = 0.25;

interface Picture {
  frames: number;
  fps: number;
  width: number;
  height: number;
  audioCodec: string | null;
}

async function pictureOf(
  bytes: Uint8Array,
  signal: AbortSignal | undefined
): Promise<Picture> {
  const media = await loadMediaModule();
  const [probe, times] = await Promise.all([
    media.probeMedia(bytes, { signal }),
    media.packetTimes(bytes, { signal })
  ]);
  const video = probe.video;
  const fps = video?.nominalFps ?? video?.averageFps ?? 0;
  if (!video || !times || times.length === 0 || !(fps > 0)) {
    throw new Error("The clip has no readable video stream.");
  }
  return {
    frames: times.length,
    fps,
    width: video.displayWidth - (video.displayWidth % 2),
    height: video.displayHeight - (video.displayHeight % 2),
    audioCodec: probe.audio?.codec ?? null
  };
}

/** One stretch of output: `frames` frames of an input, read from `firstFrame`. */
interface Piece {
  file: string;
  /** Output seconds per input second. 1 leaves the input's timing alone. */
  retime: number;
  firstFrame: number;
  frames: number;
}

async function renderPieces(options: {
  pieces: readonly Piece[];
  fps: number;
  width: number;
  height: number;
  /** A file whose sound the output carries. */
  audio?: { file: string; codec: string };
  outPath: string;
  signal?: AbortSignal;
}): Promise<void> {
  const ffmpeg = await import("./media/ffmpeg.js");
  const { fps, width, height, signal } = options;
  const video = await ffmpeg.resolveVideoEncoder(
    "libx264",
    { crf: "18", preset: "veryfast" },
    signal
  );
  const inputs: string[] = [];
  const chains: string[] = [];
  options.pieces.forEach((piece, index) => {
    inputs.push("-i", piece.file);
    const chain = [
      `setpts=(PTS-STARTPTS)*${piece.retime}`,
      `fps=${fps}`,
      `scale=${width}:${height}:force_original_aspect_ratio=increase`,
      `crop=${width}:${height}`,
      "setsar=1",
      // Holds the last frame when rounding leaves the input a frame short.
      "tpad=stop_mode=clone:stop_duration=2",
      `trim=start_frame=${piece.firstFrame}:end_frame=${piece.firstFrame + piece.frames}`,
      "setpts=PTS-STARTPTS",
      "format=yuv420p"
    ].join(",");
    chains.push(`[${index}:v:0]${chain}[v${index}]`);
  });
  const labels = options.pieces.map((_, index) => `[v${index}]`).join("");
  chains.push(`${labels}concat=n=${options.pieces.length}:v=1:a=0[outv]`);

  const totalFrames = options.pieces.reduce((sum, p) => sum + p.frames, 0);
  const audioArgs: string[] = [];
  if (options.audio) {
    inputs.push("-i", options.audio.file);
    // Copied when MP4 can hold it, so the sound is the base clip's own.
    const copy = ["aac", "mp3"].includes(options.audio.codec);
    audioArgs.push(
      "-map",
      `${options.pieces.length}:a:0`,
      "-c:a",
      copy ? "copy" : await ffmpeg.resolveAudioEncoder("aac", signal)
    );
  }

  await ffmpeg.runFfmpeg(
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...inputs,
      "-filter_complex",
      chains.join(";"),
      "-map",
      "[outv]",
      ...audioArgs,
      ...ffmpeg.videoEncoderCliArgs(video, "yuv420p"),
      "-r",
      String(fps),
      "-t",
      String(totalFrames / fps),
      "-movflags",
      "+faststart",
      "-f",
      "mp4",
      options.outPath
    ],
    { signal }
  );
}

async function inTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "nodetool-clip-edit-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The composed clip as one MP4. `segments` come from `clipEditSegments`;
 * `results` holds the video of every edit they name, by asset id.
 */
export async function composeClipEdits(input: {
  base: Uint8Array;
  segments: readonly ClipEditSegment[];
  results: ReadonlyMap<string, ClipEditResult>;
  signal?: AbortSignal;
}): Promise<Uint8Array> {
  const { base, segments, results, signal } = input;
  if (segments.length === 0) {
    throw new Error("Nothing to compose.");
  }
  signal?.throwIfAborted();
  return withTaskSpan(
    "cpu",
    "media.compose_clip_edits",
    {
      "nodetool.video.input_bytes": base.length,
      "nodetool.video.segments": segments.length
    },
    () =>
      inTempDir(async (dir) => {
        const picture = await pictureOf(base, signal);
        const { fps, frames } = picture;
        const covered = segments.reduce((sum, s) => sum + s.duration_seconds, 0);
        if (Math.abs(covered - frames / fps) > LENGTH_TOLERANCE_SECONDS) {
          throw new Error("The edits do not match the length of this clip.");
        }

        const baseFile = path.join(dir, "base");
        await writeFile(baseFile, base);
        const files = new Map<string, { file: string; retime: number }>();
        for (const [assetId, result] of results) {
          if (!segments.some((s) => s.edit_id && s.asset_id === assetId)) {
            continue;
          }
          const file = path.join(dir, `result-${files.size}`);
          await writeFile(file, result.bytes);
          const own = await pictureOf(result.bytes, signal);
          files.set(assetId, {
            file,
            retime: result.rangeSeconds / (own.frames / own.fps)
          });
        }

        // Rounding the running total, not each piece, keeps the length exact.
        let seconds = 0;
        let frame = 0;
        const pieces: Piece[] = [];
        segments.forEach((segment, index) => {
          seconds += segment.duration_seconds;
          const end =
            index === segments.length - 1
              ? frames
              : Math.min(Math.round(seconds * fps), frames);
          const count = end - frame;
          frame = end;
          if (count <= 0) {
            return;
          }
          const result = segment.edit_id ? files.get(segment.asset_id) : null;
          if (segment.edit_id && !result) {
            throw new Error("A kept edit has no result video.");
          }
          pieces.push({
            file: result ? result.file : baseFile,
            retime: result ? result.retime : 1,
            firstFrame: Math.round(segment.in_seconds * fps),
            frames: count
          });
        });

        const outPath = path.join(dir, "composed.mp4");
        await renderPieces({
          pieces,
          fps,
          width: picture.width,
          height: picture.height,
          ...(picture.audioCodec && {
            audio: { file: baseFile, codec: picture.audioCodec }
          }),
          outPath,
          signal
        });
        return new Uint8Array(await readFile(outPath));
      })
  );
}

/**
 * The part of a model's answer that replaces a range, exactly as long as the
 * range and without sound.
 *
 * The model was sent a slice of `sliceSeconds`, at least as long as the range;
 * the range starts `offsetSeconds` into it. An answer of another length is
 * retimed to the slice first, so both ends still meet the clip around them.
 */
export async function fitClipEditResult(input: {
  result: Uint8Array;
  sliceSeconds: number;
  offsetSeconds: number;
  durationSeconds: number;
  signal?: AbortSignal;
}): Promise<Uint8Array> {
  const { result, sliceSeconds, offsetSeconds, durationSeconds, signal } = input;
  if (
    !(sliceSeconds > 0) ||
    !(durationSeconds > 0) ||
    !(offsetSeconds >= 0) ||
    offsetSeconds + durationSeconds > sliceSeconds + 0.001
  ) {
    throw new Error("The range does not lie inside the slice.");
  }
  signal?.throwIfAborted();
  return withTaskSpan(
    "cpu",
    "media.fit_clip_edit",
    { "nodetool.video.input_bytes": result.length },
    () =>
      inTempDir(async (dir) => {
        const picture = await pictureOf(result, signal);
        const { fps } = picture;
        const file = path.join(dir, "result");
        await writeFile(file, result);
        const outPath = path.join(dir, "fitted.mp4");
        await renderPieces({
          pieces: [
            {
              file,
              retime: sliceSeconds / (picture.frames / fps),
              firstFrame: Math.round(offsetSeconds * fps),
              frames: Math.max(1, Math.round(durationSeconds * fps))
            }
          ],
          fps,
          width: picture.width,
          height: picture.height,
          outPath,
          signal
        });
        return new Uint8Array(await readFile(outPath));
      })
  );
}
