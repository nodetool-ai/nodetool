/**
 * Whole-file conversions via the `ffmpeg` CLI: trim with re-encode, and audio
 * to 16-bit PCM WAV.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  hasStreamKind,
  resolveAudioEncoder,
  resolveVideoEncoder,
  runFfmpeg,
  throwIfAborted,
  videoEncoderCliArgs
} from "./ffmpeg.js";
import type { MediaSource } from "./probe.js";

async function withSourcePath<T>(
  source: MediaSource,
  prefix: string,
  fn: (dir: string, inputPath: string) => Promise<T>
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  try {
    if (typeof source === "string") {
      return await fn(dir, source);
    }
    const inputPath = path.join(dir, "input.bin");
    await writeFile(inputPath, source);
    return await fn(dir, inputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Re-encode `[startSec, endSec)` of `source` as an MP4 that starts at zero,
 * H.264 and AAC with the index at the front:
 * `ffmpeg -i in -ss S -t D -c:v libx264 -c:a aac -movflags +faststart`.
 */
export async function trimVideo(
  source: MediaSource,
  startSec: number,
  endSec: number,
  options: { signal?: AbortSignal } = {}
): Promise<Uint8Array> {
  const { signal } = options;
  throwIfAborted(signal);
  if (
    !Number.isFinite(startSec) ||
    !Number.isFinite(endSec) ||
    startSec < 0 ||
    endSec <= startSec
  ) {
    throw new Error("Video trim range must be a positive finite window");
  }

  const videoEncoder = await resolveVideoEncoder(
    "libx264",
    { preset: "veryfast", crf: "20" },
    signal
  );
  const audioEncoder = await resolveAudioEncoder("aac", signal);
  const durationSec = endSec - startSec;

  return withSourcePath(source, "nodetool-trim-", async (dir, inputPath) => {
    const outPath = path.join(dir, "out.mp4");
    await runFfmpeg(
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-ss",
        startSec.toFixed(6),
        "-t",
        durationSec.toFixed(6),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        ...videoEncoderCliArgs(videoEncoder, "yuv420p"),
        "-c:a",
        audioEncoder,
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        outPath
      ],
      { signal }
    );
    return new Uint8Array(await readFile(outPath));
  });
}

/**
 * Write `source`'s first audio track to `outPath` as 16-bit PCM WAV, at its own
 * rate and channel count unless `sampleRate` or `channels` say otherwise.
 * Throws when the source has no audio track.
 */
export async function convertAudioToWav(
  source: MediaSource,
  outPath: string,
  options: {
    sampleRate?: number;
    channels?: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
  } = {}
): Promise<void> {
  const { signal } = options;
  throwIfAborted(signal);

  await withSourcePath(source, "nodetool-wav-", async (_dir, inputPath) => {
    if (!(await hasStreamKind(inputPath, "audio", signal))) {
      throw new Error("The media has no audio track");
    }
    const args: string[] = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      inputPath,
      "-vn",
      "-map",
      "0:a:0"
    ];
    if (options.sampleRate !== undefined) {
      args.push("-ar", String(options.sampleRate));
    }
    if (options.channels !== undefined) {
      args.push("-ac", String(options.channels));
    }
    if (
      options.maxOutputBytes !== undefined &&
      Number.isFinite(options.maxOutputBytes) &&
      options.maxOutputBytes > 0
    ) {
      args.push("-fs", String(Math.floor(options.maxOutputBytes) + 1));
    }
    args.push("-acodec", "pcm_s16le", "-f", "wav", outPath);
    await runFfmpeg(args, { signal });
  });
}
