/**
 * Pure-Node FFmpeg CLI codec adapter.
 *
 * The provider sidecar ships no native `.node` addons (sidecar.md rule R4), and
 * the desktop app already ships LGPL 2.1+ FFmpeg shared libraries alongside a
 * small `ffmpeg` helper binary (`Contents/Helpers/ffmpeg`, passed in
 * `NODETOOL_FFMPEG_PATH`). This module shells out to that helper for audio
 * decode, fast MP3 speech encoding, and frame-accurate video window trimming
 * without pulling native codec addons into the sidecar bundle.
 */

import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { abortError, throwIfAborted } from "./media/abort.js";

const FFMPEG_BIN = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
const MAX_STDERR_BYTES = 32 * 1024;

let cachedPathEnv: string | undefined;
let cachedPathResult: string | null = null;
const cachedEncoders = new Map<string, Set<string>>();

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = statSync(candidate);
    if (!stat.isFile()) return false;
    accessSync(candidate, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the `ffmpeg` executable to use, or `null` when unavailable.
 *
 * Setting `NODETOOL_FFMPEG_PATH=none` or `0` explicitly disables FFmpeg
 * discovery so tests can exercise no-codec fallback paths deterministically.
 */
export function resolveFfmpegPath(): string | null {
  const configured = process.env.NODETOOL_FFMPEG_PATH?.trim();
  if (configured !== undefined && configured.length > 0) {
    const lower = configured.toLowerCase();
    if (lower === "none" || lower === "0") return null;
    return isExecutableFile(configured) ? configured : null;
  }

  const pathEnv = process.env.PATH ?? "";
  if (cachedPathEnv === pathEnv) return cachedPathResult;

  let found: string | null = null;
  for (const entry of pathEnv.split(delimiter)) {
    if (!entry) continue;
    const candidate = join(entry, FFMPEG_BIN);
    if (isExecutableFile(candidate)) {
      found = candidate;
      break;
    }
  }
  cachedPathEnv = pathEnv;
  cachedPathResult = found;
  return found;
}

/** True when an executable `ffmpeg` helper is available. */
export function hasFfmpeg(): boolean {
  return resolveFfmpegPath() !== null;
}

/** Clear cached PATH and encoder probes (for tests). */
export function resetFfmpegCache(): void {
  cachedPathEnv = undefined;
  cachedPathResult = null;
  cachedEncoders.clear();
}

function requireFfmpegPath(): string {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    throw Object.assign(
      new Error("FFmpeg helper binary is not available (set NODETOOL_FFMPEG_PATH or install ffmpeg on PATH)."),
      { code: "NOT_IMPLEMENTED" }
    );
  }
  return ffmpeg;
}

interface ExecResult {
  stdout: string;
  stderr: string;
}

function runFfmpeg(
  ffmpegPath: string,
  args: readonly string[],
  signal?: AbortSignal
): Promise<ExecResult> {
  throwIfAborted(signal);
  return new Promise<ExecResult>((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    let settled = false;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      fn();
    };

    const onAbort = (): void => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Child may already have exited.
      }
      finish(() => reject(signal ? abortError(signal) : new Error("Aborted")));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return;
      const keep = chunk.subarray(0, MAX_STDERR_BYTES - stderrBytes);
      stderrChunks.push(keep);
      stderrBytes += keep.length;
    });
    child.on("error", (error) => {
      finish(() => reject(error));
    });
    child.on("close", (code, termSignal) => {
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
      if (code === 0) {
        finish(() => resolve({ stdout, stderr }));
        return;
      }
      const detail = stderr || (termSignal ? `terminated by ${termSignal}` : `exited with code ${String(code)}`);
      finish(() => reject(new Error(`ffmpeg failed: ${detail}`)));
    });
  });
}

async function listEncoders(ffmpegPath: string, signal?: AbortSignal): Promise<Set<string>> {
  const cached = cachedEncoders.get(ffmpegPath);
  if (cached) return cached;
  const { stdout } = await runFfmpeg(ffmpegPath, ["-hide_banner", "-encoders"], signal);
  const encoders = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*[VAS][.F][.S][.X][.B][.D]\s+([a-zA-Z0-9_-]+)\s/.exec(line);
    if (match?.[1]) encoders.add(match[1]);
  }
  cachedEncoders.set(ffmpegPath, encoders);
  return encoders;
}

async function withTempInput<T>(
  prefix: string,
  bytes: Uint8Array,
  fn: (dir: string, inputPath: string) => Promise<T>
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    const inputPath = join(dir, "input.bin");
    await writeFile(inputPath, bytes);
    return await fn(dir, inputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface FfmpegDecodeAudioOptions {
  sampleRate: number;
  channels: number;
  signal?: AbortSignal;
}

/**
 * Decode any FFmpeg-supported audio or video container into interleaved
 * 32-bit little-endian float PCM at the requested sample rate and channel count.
 */
export async function decodeAudioToFloatPcmWithFfmpeg(
  bytes: Uint8Array,
  options: FfmpegDecodeAudioOptions
): Promise<Float32Array> {
  const { sampleRate, channels, signal } = options;
  if (bytes.length === 0) {
    throw new Error("Audio input is empty");
  }
  throwIfAborted(signal);
  const ffmpeg = requireFfmpegPath();
  return withTempInput("nodetool-ffmpeg-dec-", bytes, async (dir, inputPath) => {
    const outPath = join(dir, "out.f32");
    await runFfmpeg(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-vn",
        "-map",
        "0:a:0",
        "-f",
        "f32le",
        "-acodec",
        "pcm_f32le",
        "-ar",
        String(sampleRate),
        "-ac",
        String(channels),
        outPath
      ],
      signal
    );
    const raw = await readFile(outPath);
    const usableBytes = raw.byteLength - (raw.byteLength % 4);
    if (usableBytes === 0) {
      throw new Error("Music audio has no decodable audio samples");
    }
    const aligned = new ArrayBuffer(usableBytes);
    new Uint8Array(aligned).set(raw.subarray(0, usableBytes));
    return new Float32Array(aligned);
  });
}

export interface FfmpegEncodeMp3Options {
  /** Target sample rate in Hz. Default 16000 (speech). */
  sampleRate?: number;
  /** Target channel count. Default 1 (mono). */
  channels?: number;
  /** Target CBR bitrate in kbps. Default 32. */
  bitrateKbps?: number;
  /** Optional window start time in seconds (sample-accurate seek). */
  startSec?: number;
  /** Optional window duration in seconds. */
  durationSec?: number;
  signal?: AbortSignal;
}

/**
 * Encode audio (or the primary audio track of a video) into a compact MP3 file
 * using `libmp3lame`.
 */
export async function encodeAudioToMp3WithFfmpeg(
  bytes: Uint8Array,
  options: FfmpegEncodeMp3Options = {}
): Promise<Uint8Array> {
  const sampleRate = options.sampleRate ?? 16_000;
  const channels = options.channels ?? 1;
  const bitrateKbps = options.bitrateKbps ?? 32;
  const { startSec, durationSec, signal } = options;
  if (bytes.length === 0) {
    throw new Error("Audio input is empty");
  }
  throwIfAborted(signal);
  const ffmpeg = requireFfmpegPath();
  return withTempInput("nodetool-ffmpeg-mp3-", bytes, async (dir, inputPath) => {
    const outPath = join(dir, "out.mp3");
    const args: string[] = ["-hide_banner", "-loglevel", "error", "-y", "-i", inputPath];
    if (startSec !== undefined && startSec > 0) {
      args.push("-ss", startSec.toFixed(6));
    }
    if (durationSec !== undefined) {
      args.push("-t", durationSec.toFixed(6));
    }
    args.push(
      "-vn",
      "-map",
      "0:a:0",
      "-ac",
      String(channels),
      "-ar",
      String(sampleRate),
      "-c:a",
      "libmp3lame",
      "-b:a",
      `${bitrateKbps}k`,
      "-f",
      "mp3",
      outPath
    );
    await runFfmpeg(ffmpeg, args, signal);
    return new Uint8Array(await readFile(outPath));
  });
}

export interface FfmpegTrimVideoOptions {
  signal?: AbortSignal;
}

function h264EncoderArgs(encoders: Set<string>): string[] {
  if (encoders.has("libx264")) {
    return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"];
  }
  if (encoders.has("libopenh264")) {
    return ["-c:v", "libopenh264", "-b:v", "4M", "-pix_fmt", "yuv420p"];
  }
  if (encoders.has("h264_videotoolbox")) {
    return ["-c:v", "h264_videotoolbox", "-b:v", "4M", "-pix_fmt", "yuv420p"];
  }
  throw Object.assign(
    new Error("FFmpeg helper has no supported H.264 encoder (libx264, libopenh264, or h264_videotoolbox)."),
    { code: "NOT_IMPLEMENTED" }
  );
}

/**
 * Trim a video container to `[startMs, endMs]` (in milliseconds) and re-encode
 * to a fast-start H.264/AAC MP4 whose timeline begins at time zero.
 */
export async function trimVideoWithFfmpeg(
  bytes: Uint8Array,
  startMs: number,
  endMs: number,
  options: FfmpegTrimVideoOptions = {}
): Promise<Uint8Array> {
  const { signal } = options;
  if (
    bytes.length === 0 ||
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    startMs < 0 ||
    endMs <= startMs
  ) {
    throw new Error("Video edit source window must be a positive finite range.");
  }
  throwIfAborted(signal);
  const ffmpeg = requireFfmpegPath();
  const encoders = await listEncoders(ffmpeg, signal);
  const videoArgs = h264EncoderArgs(encoders);
  const audioArgs = encoders.has("aac")
    ? ["-c:a", "aac", "-b:a", "128k"]
    : encoders.has("aac_at")
      ? ["-c:a", "aac_at", "-b:a", "128k"]
      : ["-c:a", "copy"];

  const startSec = (startMs / 1000).toFixed(6);
  const durationSec = ((endMs - startMs) / 1000).toFixed(6);

  return withTempInput("nodetool-ffmpeg-trim-", bytes, async (dir, inputPath) => {
    const outPath = join(dir, "out.mp4");
    await runFfmpeg(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-ss",
        startSec,
        "-t",
        durationSec,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        ...videoArgs,
        ...audioArgs,
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        outPath
      ],
      signal
    );
    return new Uint8Array(await readFile(outPath));
  });
}
