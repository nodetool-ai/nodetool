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
import {
  ALL_FORMATS,
  BufferSource,
  EncodedPacketSink,
  Input,
  IsobmffInputFormat
} from "mediabunny";

import type { MediaProbe, VideoStreamInfo } from "./media/probe.js";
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

/** Rounding tolerance when checking an individual source window against its media. */
const WINDOW_TOLERANCE_SECONDS = 0.01;

/** Tolerance for slice/range edge comparisons in `fitClipEditResult`. */
const SLICE_TOLERANCE_SECONDS = 0.001;

/** Fallback constant output rate when a single-frame clip carries no frame rate. */
const DEFAULT_OUTPUT_FPS = 24;

/** Practical upper bound (seconds) on clip-edit media processing. */
export const MAX_CLIP_EDIT_DURATION_SECONDS = 300;

/** Maximum frame count allowed for one clip-edit encode job or probed track. */
export const MAX_CLIP_EDIT_FRAMES = 18_000;

/** Maximum output frame rate used when normalizing clip-edit video streams. */
export const MAX_CLIP_EDIT_FPS = 120;

/** Maximum slowdown (expansion) factor when retiming a model output. */
export const MAX_CLIP_EDIT_RETIME_FACTOR = 10;

/** Maximum segments accepted in one clip-edit composition. */
const MAX_CLIP_EDIT_SEGMENTS = 200;

export type ClipEditInputErrorCode = "invalid_input" | "not_found";

/** Expected client/media validation error during clip-edit processing. */
export class ClipEditInputError extends Error {
  readonly code: ClipEditInputErrorCode;

  constructor(
    message: string,
    code: ClipEditInputErrorCode = "invalid_input"
  ) {
    super(message);
    this.name = "ClipEditInputError";
    this.code = code;
  }
}

interface Picture {
  durationSeconds: number;
  firstVideoTimestampSeconds: number;
  audioDurationSeconds: number | null;
  outputFps: number;
  width: number;
  height: number;
  audioCodec: string | null;
}

interface VideoPacketTiming {
  sortedTimes: number[];
  /** Greatest finite `timestamp + duration` across packets carrying positive duration. */
  maxPacketEnd: number | null;
  /** Maximum positive duration on packets at the final presentation timestamp. */
  lastPacketDuration: number;
  /** Video-track metadata end timestamp when the container stores per-track duration. */
  trackMetadataEnd: number | null;
  /** Primary audio track presentation end timestamp in seconds, when present. */
  audioEndSeconds: number | null;
}

async function readVideoPacketTiming(
  bytes: Uint8Array,
  signal: AbortSignal | undefined
): Promise<VideoPacketTiming | null> {
  signal?.throwIfAborted();
  const input = new Input({
    source: new BufferSource(bytes),
    formats: ALL_FORMATS
  });
  try {
    const [format, track, audioTrack] = await Promise.all([
      input.getFormat(),
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack()
    ]);
    signal?.throwIfAborted();
    if (!track) {
      return null;
    }
    let trackMetadataEnd: number | null = null;
    if (format instanceof IsobmffInputFormat) {
      const metaDuration = await track.getDurationFromMetadata();
      signal?.throwIfAborted();
      if (metaDuration !== null && Number.isFinite(metaDuration)) {
        trackMetadataEnd = metaDuration;
      }
    }
    let audioEndSeconds: number | null = null;
    if (audioTrack) {
      const computedAudioEnd = await audioTrack.computeDuration();
      signal?.throwIfAborted();
      if (Number.isFinite(computedAudioEnd) && computedAudioEnd > 0) {
        audioEndSeconds = computedAudioEnd;
      } else if (format instanceof IsobmffInputFormat) {
        const metaAudioEnd = await audioTrack.getDurationFromMetadata();
        signal?.throwIfAborted();
        if (
          metaAudioEnd !== null &&
          Number.isFinite(metaAudioEnd) &&
          metaAudioEnd > 0
        ) {
          audioEndSeconds = metaAudioEnd;
        }
      }
    }
    const times: number[] = [];
    let seenPackets = 0;
    let maxPts = Number.NEGATIVE_INFINITY;
    let maxPacketEnd: number | null = null;
    let lastPacketDuration = 0;
    const sink = new EncodedPacketSink(track);
    for await (const packet of sink.packets(undefined, undefined, {
      metadataOnly: true
    })) {
      signal?.throwIfAborted();
      if (seenPackets >= MAX_CLIP_EDIT_FRAMES) {
        return null;
      }
      seenPackets += 1;
      const pts = packet.timestamp;
      if (!Number.isFinite(pts)) {
        continue;
      }
      times.push(pts);
      const duration =
        Number.isFinite(packet.duration) && packet.duration > 0
          ? packet.duration
          : 0;
      if (pts > maxPts) {
        maxPts = pts;
        lastPacketDuration = duration;
      } else if (pts === maxPts && duration > lastPacketDuration) {
        lastPacketDuration = duration;
      }
      if (duration > 0) {
        const end = pts + duration;
        if (maxPacketEnd === null || end > maxPacketEnd) {
          maxPacketEnd = end;
        }
      }
    }
    times.sort((a, b) => a - b);
    return {
      sortedTimes: times,
      maxPacketEnd,
      lastPacketDuration,
      trackMetadataEnd,
      audioEndSeconds
    };
  } finally {
    input.dispose();
  }
}

function measureDurationSeconds(
  probe: MediaProbe,
  timing: VideoPacketTiming
): number {
  const { sortedTimes, maxPacketEnd, lastPacketDuration, trackMetadataEnd } =
    timing;
  const video = probe.video;
  if (!video || sortedTimes.length === 0) {
    return 0;
  }
  const minPts = sortedTimes[0] ?? 0;
  const maxPts = sortedTimes[sortedTimes.length - 1] ?? minPts;
  const ptsSpan = Math.max(0, maxPts - minPts);

  // Measure directly from video packet presentation end (`pts + duration`) when
  // packet durations are present. This preserves legitimately held final frames
  // on both CFR and VFR tracks while ignoring excess audio-track length.
  if (
    lastPacketDuration > 0 &&
    maxPacketEnd !== null &&
    maxPacketEnd > maxPts
  ) {
    return maxPacketEnd - minPts;
  }

  // When packet durations are absent, prefer video-track-specific metadata
  // (such as ISOBMFF mdhd duration) over container-level duration.
  if (trackMetadataEnd !== null && trackMetadataEnd > maxPts) {
    return trackMetadataEnd - minPts;
  }

  let estimatedDuration = ptsSpan;
  if (
    video.constantFrameRate &&
    video.nominalFps !== null &&
    Number.isFinite(video.nominalFps) &&
    video.nominalFps > 0 &&
    sortedTimes.length >= 2 &&
    ptsSpan > 0
  ) {
    estimatedDuration = ptsSpan + 1 / video.nominalFps;
  } else if (sortedTimes.length >= 2 && ptsSpan > 0) {
    let positiveGaps = 0;
    for (let i = 1; i < sortedTimes.length; i += 1) {
      const gap = (sortedTimes[i] ?? 0) - (sortedTimes[i - 1] ?? 0);
      if (gap > 0) {
        positiveGaps += 1;
      }
    }
    if (positiveGaps > 0) {
      estimatedDuration = ptsSpan + ptsSpan / positiveGaps;
    }
  }

  const probeRelative =
    probe.durationSec !== null &&
    Number.isFinite(probe.durationSec) &&
    probe.durationSec > minPts
      ? probe.durationSec - minPts
      : null;

  if (probeRelative !== null) {
    if (estimatedDuration === 0) {
      return probeRelative;
    }
    if (probe.audio === null) {
      return probeRelative >= ptsSpan ? probeRelative : estimatedDuration;
    }
    return estimatedDuration;
  }

  return estimatedDuration;
}

function chooseOutputFps(
  video: VideoStreamInfo,
  frameCount: number,
  durationSeconds: number
): number {
  const nominal =
    video.nominalFps !== null &&
    Number.isFinite(video.nominalFps) &&
    video.nominalFps > 0
      ? video.nominalFps
      : null;
  if (video.constantFrameRate && nominal !== null && frameCount >= 2) {
    return Math.min(nominal, MAX_CLIP_EDIT_FPS);
  }
  if (frameCount < 2) {
    return nominal !== null
      ? Math.min(nominal, MAX_CLIP_EDIT_FPS)
      : DEFAULT_OUTPUT_FPS;
  }
  const measured = durationSeconds > 0 ? frameCount / durationSeconds : 0;
  const average =
    Number.isFinite(measured) && measured > 0
      ? measured
      : Number.isFinite(video.averageFps) && video.averageFps > 0
        ? video.averageFps
        : (nominal ?? DEFAULT_OUTPUT_FPS);
  return Math.max(1, Math.min(MAX_CLIP_EDIT_FPS, Math.round(average)));
}

async function pictureOf(
  bytes: Uint8Array,
  signal: AbortSignal | undefined
): Promise<Picture> {
  const media = await loadMediaModule();
  let probe: MediaProbe;
  let timing: VideoPacketTiming | null;
  try {
    [probe, timing] = await Promise.all([
      media.probeMedia(bytes, {
        signal,
        frameRatePackets: MAX_CLIP_EDIT_FRAMES + 1
      }),
      readVideoPacketTiming(bytes, signal)
    ]);
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    throw new ClipEditInputError("The clip has no readable video stream.");
  }
  const video = probe.video;
  if (!video) {
    throw new ClipEditInputError("The clip has no readable video stream.");
  }
  if (timing === null || timing.sortedTimes.length > MAX_CLIP_EDIT_FRAMES) {
    throw new ClipEditInputError(
      "The clip exceeds the maximum allowed frame budget."
    );
  }
  if (timing.sortedTimes.length === 0) {
    throw new ClipEditInputError("The clip has no readable video stream.");
  }
  const durationSeconds = measureDurationSeconds(probe, timing);
  const minPts = timing.sortedTimes[0] ?? 0;
  const firstVideoTimestampSeconds = minPts > 0 ? minPts : 0;
  const outputFps = chooseOutputFps(
    video,
    timing.sortedTimes.length,
    durationSeconds
  );
  const width = video.displayWidth - (video.displayWidth % 2);
  const height = video.displayHeight - (video.displayHeight % 2);
  if (!(durationSeconds > 0) || !(outputFps > 0) || width < 2 || height < 2) {
    throw new ClipEditInputError("The clip has no readable video stream.");
  }
  if (durationSeconds > MAX_CLIP_EDIT_DURATION_SECONDS) {
    throw new ClipEditInputError(
      "The clip exceeds the maximum allowed duration."
    );
  }
  return {
    durationSeconds,
    firstVideoTimestampSeconds,
    audioDurationSeconds: timing.audioEndSeconds,
    outputFps,
    width,
    height,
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
    throw new ClipEditInputError("Nothing to compose.");
  }
  if (segments.length > MAX_CLIP_EDIT_SEGMENTS) {
    throw new ClipEditInputError(
      "The composition exceeds the maximum allowed segment count."
    );
  }
  let covered = 0;
  for (const segment of segments) {
    if (
      !Number.isFinite(segment.in_seconds) ||
      !Number.isFinite(segment.duration_seconds) ||
      segment.in_seconds < 0 ||
      !(segment.duration_seconds > 0)
    ) {
      throw new ClipEditInputError("A segment has an invalid source window.");
    }
    if (
      segment.in_seconds > MAX_CLIP_EDIT_DURATION_SECONDS ||
      segment.duration_seconds > MAX_CLIP_EDIT_DURATION_SECONDS ||
      segment.in_seconds + segment.duration_seconds >
        MAX_CLIP_EDIT_DURATION_SECONDS
    ) {
      throw new ClipEditInputError(
        "A segment exceeds the maximum allowed duration."
      );
    }
    covered += segment.duration_seconds;
  }
  if (!Number.isFinite(covered) || covered > MAX_CLIP_EDIT_DURATION_SECONDS) {
    throw new ClipEditInputError(
      "The composed clip exceeds the maximum allowed duration."
    );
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
        const {
          outputFps: fps,
          durationSeconds: baseDuration,
          firstVideoTimestampSeconds,
          audioDurationSeconds
        } = picture;
        if (Math.abs(covered - baseDuration) > LENGTH_TOLERANCE_SECONDS) {
          throw new ClipEditInputError(
            "The edits do not match the length of this clip."
          );
        }
        const totalFrames = Math.max(1, Math.round(baseDuration * fps));
        if (totalFrames > MAX_CLIP_EDIT_FRAMES) {
          throw new ClipEditInputError(
            "The composed clip exceeds the maximum allowed frame budget."
          );
        }

        const baseWindowLimit = baseDuration + WINDOW_TOLERANCE_SECONDS;
        const confirmedAudioEnd =
          audioDurationSeconds !== null &&
          audioDurationSeconds > baseDuration &&
          audioDurationSeconds - baseDuration <= LENGTH_TOLERANCE_SECONDS
            ? audioDurationSeconds
            : null;
        const confirmedVideoOffsetEnd =
          firstVideoTimestampSeconds > 0 &&
          firstVideoTimestampSeconds <= LENGTH_TOLERANCE_SECONDS
            ? baseDuration + firstVideoTimestampSeconds
            : null;
        const confirmedTrailingEnd =
          confirmedAudioEnd !== null && confirmedVideoOffsetEnd !== null
            ? Math.max(confirmedAudioEnd, confirmedVideoOffsetEnd)
            : (confirmedAudioEnd ?? confirmedVideoOffsetEnd);
        const hasTrailingOverhang = confirmedTrailingEnd !== null;
        const trailingBaseWindowLimit = hasTrailingOverhang
          ? Math.min(
              confirmedTrailingEnd,
              baseDuration + LENGTH_TOLERANCE_SECONDS
            ) + WINDOW_TOLERANCE_SECONDS
          : baseWindowLimit;

        const normalizedSegments: ClipEditSegment[] = [];
        let outputCursor = 0;
        for (let index = 0; index < segments.length; index += 1) {
          const segment = segments[index];
          if (!segment.edit_id) {
            const isTrailingBase = index === segments.length - 1;
            const allowTrailingOverhang =
              isTrailingBase && hasTrailingOverhang;
            const endLimit = allowTrailingOverhang
              ? trailingBaseWindowLimit
              : baseWindowLimit;
            const segmentEnd = segment.in_seconds + segment.duration_seconds;
            const startsInTrailingOverhang =
              allowTrailingOverhang &&
              outputCursor >= baseDuration &&
              segment.in_seconds < trailingBaseWindowLimit;
            if (
              (segment.in_seconds >= baseDuration &&
                !startsInTrailingOverhang) ||
              segmentEnd > endLimit
            ) {
              throw new ClipEditInputError(
                "A base segment source window extends past the probed media duration."
              );
            }
            if (allowTrailingOverhang && segmentEnd > baseDuration) {
              const clampedIn = Math.min(segment.in_seconds, baseDuration);
              normalizedSegments.push({
                ...segment,
                in_seconds: clampedIn,
                duration_seconds: Math.max(0, baseDuration - clampedIn)
              });
            } else {
              normalizedSegments.push(segment);
            }
          } else {
            const result = results.get(segment.asset_id);
            if (!result) {
              throw new ClipEditInputError(
                "A kept edit has no result video.",
                "not_found"
              );
            }
            if (
              !Number.isFinite(result.rangeSeconds) ||
              !(result.rangeSeconds > 0) ||
              result.rangeSeconds > MAX_CLIP_EDIT_DURATION_SECONDS
            ) {
              throw new ClipEditInputError(
                "An edit result exceeds the maximum allowed duration."
              );
            }
            if (
              segment.in_seconds >= result.rangeSeconds ||
              segment.in_seconds + segment.duration_seconds >
                result.rangeSeconds + WINDOW_TOLERANCE_SECONDS
            ) {
              throw new ClipEditInputError(
                "An edit segment source window extends past its result range."
              );
            }
            normalizedSegments.push(segment);
          }
          outputCursor += segment.duration_seconds;
        }

        const baseFile = path.join(dir, "base");
        const files = new Map<
          string,
          { file: string; retime: number; durationSeconds: number }
        >();
        for (const [assetId, result] of results) {
          if (!segments.some((s) => s.edit_id && s.asset_id === assetId)) {
            continue;
          }
          if (
            !Number.isFinite(result.rangeSeconds) ||
            !(result.rangeSeconds > 0) ||
            result.rangeSeconds > MAX_CLIP_EDIT_DURATION_SECONDS
          ) {
            throw new ClipEditInputError(
              "An edit result exceeds the maximum allowed duration."
            );
          }
          const own = await pictureOf(result.bytes, signal);
          const retime = result.rangeSeconds / own.durationSeconds;
          if (
            !Number.isFinite(retime) ||
            !(retime > 0) ||
            retime > MAX_CLIP_EDIT_RETIME_FACTOR
          ) {
            throw new ClipEditInputError(
              "An edit result retiming factor exceeds the allowed limit."
            );
          }
          if (
            Math.max(1, Math.round(result.rangeSeconds * fps)) >
            MAX_CLIP_EDIT_FRAMES
          ) {
            throw new ClipEditInputError(
              "An edit result exceeds the maximum allowed frame budget."
            );
          }
          const file = path.join(dir, `result-${files.size}`);
          await writeFile(file, result.bytes);
          files.set(assetId, {
            file,
            retime,
            durationSeconds: own.durationSeconds
          });
        }

        for (const segment of normalizedSegments) {
          if (!segment.edit_id) {
            continue;
          }
          const entry = files.get(segment.asset_id);
          if (!entry) {
            throw new ClipEditInputError(
              "A kept edit has no result video.",
              "not_found"
            );
          }
          const sourceIn = segment.in_seconds / entry.retime;
          const sourceEnd =
            (segment.in_seconds + segment.duration_seconds) / entry.retime;
          if (
            sourceIn >= entry.durationSeconds ||
            sourceEnd > entry.durationSeconds + WINDOW_TOLERANCE_SECONDS
          ) {
            throw new ClipEditInputError(
              "An edit segment source window extends past the probed media duration."
            );
          }
        }

        // Rounding the running total, not each piece, keeps the length exact.
        let seconds = 0;
        let frame = 0;
        const pieces: Piece[] = [];
        normalizedSegments.forEach((segment, index) => {
          seconds += segment.duration_seconds;
          const end =
            index === normalizedSegments.length - 1
              ? totalFrames
              : Math.min(Math.round(seconds * fps), totalFrames);
          const count = end - frame;
          frame = end;
          if (count <= 0) {
            return;
          }
          const result = segment.edit_id ? files.get(segment.asset_id) : null;
          if (segment.edit_id && !result) {
            throw new ClipEditInputError(
              "A kept edit has no result video.",
              "not_found"
            );
          }
          const firstFrame = Math.round(segment.in_seconds * fps);
          if (firstFrame < 0 || firstFrame + count > MAX_CLIP_EDIT_FRAMES) {
            throw new ClipEditInputError(
              "A segment exceeds the maximum allowed frame budget."
            );
          }
          pieces.push({
            file: result ? result.file : baseFile,
            retime: result ? result.retime : 1,
            firstFrame,
            frames: count
          });
        });

        await writeFile(baseFile, base);
        const outPath = path.join(dir, "composed.mp4");
        await renderPieces({
          pieces,
          fps,
          width: picture.width,
          height: picture.height,
          audio: picture.audioCodec
            ? { file: baseFile, codec: picture.audioCodec }
            : undefined,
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
  const { result, sliceSeconds, offsetSeconds, durationSeconds, signal } =
    input;
  if (
    !Number.isFinite(sliceSeconds) ||
    !Number.isFinite(offsetSeconds) ||
    !Number.isFinite(durationSeconds) ||
    !(sliceSeconds > 0) ||
    !(durationSeconds > 0) ||
    !(offsetSeconds >= 0) ||
    offsetSeconds + durationSeconds > sliceSeconds + SLICE_TOLERANCE_SECONDS
  ) {
    throw new ClipEditInputError("The range does not lie inside the slice.");
  }
  if (
    sliceSeconds > MAX_CLIP_EDIT_DURATION_SECONDS ||
    offsetSeconds > MAX_CLIP_EDIT_DURATION_SECONDS ||
    durationSeconds > MAX_CLIP_EDIT_DURATION_SECONDS
  ) {
    throw new ClipEditInputError(
      "The clip edit exceeds the maximum allowed duration."
    );
  }
  signal?.throwIfAborted();
  return withTaskSpan(
    "cpu",
    "media.fit_clip_edit",
    { "nodetool.video.input_bytes": result.length },
    () =>
      inTempDir(async (dir) => {
        const picture = await pictureOf(result, signal);
        const { outputFps: fps, durationSeconds: sourceDuration } = picture;
        const retime = sliceSeconds / sourceDuration;
        if (
          !Number.isFinite(retime) ||
          !(retime > 0) ||
          retime > MAX_CLIP_EDIT_RETIME_FACTOR
        ) {
          throw new ClipEditInputError(
            "The clip retiming factor exceeds the allowed limit."
          );
        }
        const firstFrame = Math.round(offsetSeconds * fps);
        const frames = Math.max(1, Math.round(durationSeconds * fps));
        const sliceFrames = Math.max(1, Math.round(sliceSeconds * fps));
        if (
          frames > MAX_CLIP_EDIT_FRAMES ||
          firstFrame + frames > MAX_CLIP_EDIT_FRAMES ||
          sliceFrames > MAX_CLIP_EDIT_FRAMES
        ) {
          throw new ClipEditInputError(
            "The clip edit exceeds the maximum allowed frame budget."
          );
        }
        const file = path.join(dir, "result");
        await writeFile(file, result);
        const outPath = path.join(dir, "fitted.mp4");
        await renderPieces({
          pieces: [
            {
              file,
              retime,
              firstFrame,
              frames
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
