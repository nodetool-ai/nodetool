/**
 * Normalize clips to one frame size, rate, and audio format and join them end
 * to end via `ffmpeg`, plus stream-copy concatenation via the concat demuxer.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  colorSetparamsFilter,
  hasStreamKind,
  muxerFormatFor,
  resolveAudioEncoder,
  resolveVideoEncoder,
  runFfmpeg,
  throwIfAborted,
  videoEncoderCliArgs
} from "./ffmpeg.js";
import { probeDurationSec } from "./probe.js";
import type { VideoEncoderSpec } from "./rgba.js";

/** One piece of the output, `durationSec` long. */
export type ConcatSegment =
  | {
      kind: "video";
      filePath: string;
      /** Source seconds to start at (`-ss` before `-i`). */
      inSec?: number;
      /** Source seconds to stop reading at (`-to` before `-i`). */
      outSec?: number;
      durationSec: number;
      /** Use the clip's own sound; otherwise, or when it has none, silence. */
      withAudio: boolean;
    }
  | { kind: "image"; filePath: string; durationSec: number }
  /** Black picture and silence. */
  | { kind: "blank"; durationSec: number };

const AUDIO_RATE = 48000;

export async function concatSegments(opts: {
  outPath: string;
  width: number;
  height: number;
  fps: number;
  segments: ConcatSegment[];
  /**
   * A `-vf` chain that fits any picture to `width`x`height`, e.g. scale and
   * pad. A video segment is then resampled to `fps`, and every segment
   * converted to the spec's pixel format.
   */
  videoFilter: string;
  video: VideoEncoderSpec;
  audioCodec: string;
  audioSampleRate?: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { signal, fps } = opts;
  const audioRate = opts.audioSampleRate ?? AUDIO_RATE;
  throwIfAborted(signal);

  const resolvedVideo = await resolveVideoEncoder(opts.video.codec, opts.video.options, signal);
  const resolvedAudioCodec = await resolveAudioEncoder(opts.audioCodec, signal);
  const format = muxerFormatFor(opts.outPath);
  const pixelFilter = `format=${opts.video.pixelFormat}`;
  const setparams = colorSetparamsFilter(resolvedVideo.options);

  const inputArgs: string[] = [];
  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  let nextInput = 0;

  for (let i = 0; i < opts.segments.length; i++) {
    throwIfAborted(signal);
    const segment = opts.segments[i]!;
    const frameCount = Math.ceil(segment.durationSec * fps - 1e-9);
    if (frameCount <= 0) continue;
    const exactDur = frameCount / fps;

    if (segment.kind === "video") {
      if (!(await hasStreamKind(segment.filePath, "video", signal))) {
        throw new Error(`${segment.filePath} has no video stream`);
      }
      const inSec = segment.inSec && segment.inSec > 0 ? segment.inSec : 0;
      const requestedDur =
        segment.outSec !== undefined && segment.outSec > inSec
          ? Math.min(exactDur, segment.outSec - inSec)
          : exactDur;
      const probedDur = await probeDurationSec(segment.filePath, { signal });
      const availableDur =
        probedDur !== null ? Math.max(0, probedDur - inSec) : requestedDur;
      const actualDur = Math.min(requestedDur, availableDur);
      if (actualDur <= 0) continue;

      const inp = nextInput++;
      if (inSec > 0) {
        inputArgs.push("-ss", String(inSec));
      }
      inputArgs.push("-i", segment.filePath);

      const vSteps = [
        `trim=start=0:end=${actualDur}`,
        "setpts=PTS-STARTPTS",
        opts.videoFilter,
        "setsar=1",
        `fps=${fps}`,
        opts.video.filter,
        setparams,
        pixelFilter
      ].filter(Boolean);
      filterParts.push(`[${inp}:v:0]${vSteps.join(",")}[v${i}]`);

      const hasAudio = segment.withAudio && (await hasStreamKind(segment.filePath, "audio", signal));
      if (hasAudio) {
        filterParts.push(
          `[${inp}:a:0]atrim=start=0:end=${actualDur},asetpts=PTS-STARTPTS,` +
            `aresample=${audioRate},aformat=sample_fmts=flt:sample_rates=${audioRate}:channel_layouts=stereo,` +
            `apad=whole_dur=${actualDur},atrim=end=${actualDur}[a${i}]`
        );
      } else {
        filterParts.push(
          `anullsrc=r=${audioRate}:cl=stereo,atrim=duration=${actualDur},asetpts=PTS-STARTPTS[a${i}]`
        );
      }
      concatInputs.push(`[v${i}][a${i}]`);
    } else if (segment.kind === "image") {
      if (!(await hasStreamKind(segment.filePath, "video", signal))) {
        throw new Error(`${segment.filePath} has no picture`);
      }
      const inp = nextInput++;
      inputArgs.push("-i", segment.filePath);

      const vSteps = [
        "loop=loop=-1:size=1:start=0",
        `setpts=N/(${fps}*TB)`,
        opts.videoFilter,
        "setsar=1",
        `fps=${fps}`,
        `trim=end_frame=${frameCount}`,
        "setpts=PTS-STARTPTS",
        opts.video.filter,
        setparams,
        pixelFilter
      ].filter(Boolean);
      filterParts.push(`[${inp}:v:0]${vSteps.join(",")}[v${i}]`);
      filterParts.push(
        `anullsrc=r=${audioRate}:cl=stereo,atrim=duration=${exactDur},asetpts=PTS-STARTPTS[a${i}]`
      );
      concatInputs.push(`[v${i}][a${i}]`);
    } else {
      const vSteps = [
        `color=c=black:s=${opts.width}x${opts.height}:r=${fps}:d=${exactDur}`,
        "setsar=1",
        opts.video.filter,
        setparams,
        pixelFilter
      ].filter(Boolean);
      filterParts.push(`${vSteps.join(",")}[v${i}]`);
      filterParts.push(
        `anullsrc=r=${audioRate}:cl=stereo,atrim=duration=${exactDur},asetpts=PTS-STARTPTS[a${i}]`
      );
      concatInputs.push(`[v${i}][a${i}]`);
    }
  }

  if (concatInputs.length === 0) {
    throw new Error("No segment produced a frame");
  }

  filterParts.push(`${concatInputs.join("")}concat=n=${concatInputs.length}:v=1:a=1[outv][outa]`);

  await runFfmpeg(
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...inputArgs,
      "-sws_flags",
      "accurate_rnd+full_chroma_int",
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      "[outv]",
      "-map",
      "[outa]",
      ...videoEncoderCliArgs(resolvedVideo, opts.video.pixelFormat),
      "-r",
      String(fps),
      "-c:a",
      resolvedAudioCodec,
      "-ar",
      String(audioRate),
      "-ac",
      "2",
      "-f",
      format,
      opts.outPath
    ],
    { signal }
  );
}

/**
 * Join files whose streams share codec, size and rate without re-encoding
 * using FFmpeg's concat demuxer with `-c copy`.
 */
export async function concatCopy(opts: {
  inputPaths: string[];
  outPath: string;
  signal?: AbortSignal;
}): Promise<void> {
  const { signal } = opts;
  throwIfAborted(signal);
  if (opts.inputPaths.length === 0) throw new Error("Nothing to join");
  const resolvedPaths = opts.inputPaths.map((inputPath) => {
    if (/[\r\n\0]/.test(inputPath)) {
      throw new Error("Concat input path cannot contain CR, LF, or NUL characters");
    }
    const resolved = path.resolve(inputPath);
    if (/[\r\n\0]/.test(resolved)) {
      throw new Error("Concat input path cannot contain CR, LF, or NUL characters");
    }
    return resolved;
  });

  const format = muxerFormatFor(opts.outPath);
  const dir = await mkdtemp(path.join(tmpdir(), "nodetool-concat-"));
  try {
    const listPath = path.join(dir, "list.txt");
    const lines = resolvedPaths.map((resolved) => `file '${resolved.replace(/'/g, "'\\''")}'`);
    await writeFile(listPath, `${lines.join("\n")}\n`, "utf8");
    await runFfmpeg(
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c",
        "copy",
        "-f",
        format,
        opts.outPath
      ],
      { signal }
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
