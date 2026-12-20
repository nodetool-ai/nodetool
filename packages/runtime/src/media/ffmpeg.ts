/**
 * Shared FFmpeg CLI process helpers for the media module: path resolution,
 * bounded stderr capture, AbortSignal cleanup, encoder/filter capability cache,
 * H.264 encoder fallback for LGPL builds, and stream probing fallback.
 */

import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

import { missingRuntimePackageError } from "@nodetool-ai/protocol/guest";

import { hasFfmpeg, resolveFfmpegPath } from "../ffmpeg-codecs.js";
import { abortError, throwIfAborted } from "./abort.js";
import { probeMedia } from "./probe.js";

export { abortError, throwIfAborted } from "./abort.js";

const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;

const cachedEncoders = new Map<string, Set<string>>();
const cachedDecoders = new Map<string, Set<string>>();
const cachedFilters = new Map<string, Set<string>>();

/** Clear cached encoder, decoder, and filter lists (for tests). */
export function resetMediaFfmpegCache(): void {
  cachedEncoders.clear();
  cachedDecoders.clear();
  cachedFilters.clear();
}

/** Resolve the `ffmpeg` executable or throw a missing-runtime error. */
export function requireFfmpegPath(): string {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    throw missingRuntimePackageError("ffmpeg", "media-codecs");
  }
  return ffmpeg;
}

/** Container short names for the extensions the server writes. */
const FORMAT_BY_EXTENSION: Record<string, string> = {
  ".mp4": "mp4",
  ".m4v": "mp4",
  ".m4a": "ipod",
  ".aac": "adts",
  ".mov": "mov",
  ".webm": "webm",
  ".mkv": "matroska",
  ".wav": "wav",
  ".mp3": "mp3",
  ".ogg": "ogg",
  ".opus": "opus",
  ".flac": "flac",
  ".h264": "h264"
};

/** The ffmpeg muxer name for `filePath`, from its extension. */
export function muxerFormatFor(filePath: string): string {
  const format = FORMAT_BY_EXTENSION[path.extname(filePath).toLowerCase()];
  if (!format) {
    throw new Error(`No muxer is configured for ${path.basename(filePath)}`);
  }
  return format;
}

/** Rolling tail buffer so bounded stderr retains the final error lines. */
class BoundedStderr {
  private chunks: Buffer[] = [];
  private totalBytes = 0;

  constructor(private readonly maxBytes: number) {}

  push(chunk: Buffer): void {
    if (this.maxBytes <= 0 || chunk.length === 0) return;
    if (chunk.length >= this.maxBytes) {
      this.chunks = [Buffer.from(chunk.subarray(chunk.length - this.maxBytes))];
      this.totalBytes = this.maxBytes;
      return;
    }
    this.chunks.push(Buffer.from(chunk));
    this.totalBytes += chunk.length;
    while (this.totalBytes > this.maxBytes && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.totalBytes -= dropped.length;
    }
    if (this.totalBytes > this.maxBytes && this.chunks.length === 1) {
      const only = this.chunks[0]!;
      this.chunks[0] = only.subarray(only.length - this.maxBytes);
      this.totalBytes = this.maxBytes;
    }
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString("utf8").trim();
  }
}

export interface RunFfmpegOptions {
  signal?: AbortSignal;
  stdin?: Uint8Array;
  collectStdout?: boolean;
  maxStderrBytes?: number;
  ignoreExitCode?: boolean;
}

export interface RunFfmpegResult {
  stdout: Buffer;
  stderr: string;
  code: number | null;
}

/** Run `ffmpeg` to completion with AbortSignal cleanup and bounded stderr. */
export function runFfmpeg(
  args: readonly string[],
  options: RunFfmpegOptions = {}
): Promise<RunFfmpegResult> {
  const { signal } = options;
  throwIfAborted(signal);
  const ffmpeg = requireFfmpegPath();
  const collectStdout = options.collectStdout ?? false;
  const stderrBuf = new BoundedStderr(options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES);

  return new Promise<RunFfmpegResult>((resolve, reject) => {
    const child = spawn(ffmpeg, args, {
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", collectStdout ? "pipe" : "ignore", "pipe"],
      windowsHide: true
    });
    const stdoutChunks: Buffer[] = [];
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

    if (collectStdout && child.stdout) {
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });
    }
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf.push(chunk);
    });
    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE when ffmpeg exits before reading all input.
      });
      child.stdin.end(options.stdin);
    }

    child.on("error", (error) => {
      finish(() => reject(error));
    });
    child.on("close", (code, termSignal) => {
      const stderr = stderrBuf.toString();
      if (code === 0 || options.ignoreExitCode) {
        const stdout = collectStdout ? Buffer.concat(stdoutChunks) : Buffer.alloc(0);
        finish(() => resolve({ stdout, stderr, code }));
        return;
      }
      const detail =
        stderr || (termSignal ? `terminated by ${termSignal}` : `exited with code ${String(code)}`);
      finish(() => reject(new Error(`ffmpeg failed: ${detail}`)));
    });
  });
}

export interface SpawnedFfmpeg {
  readonly child: ChildProcess;
  /** Wait for exit. Resolves on exit code 0 or intentional `killForClose()`. */
  readonly done: Promise<void>;
  /** Resolves once the child process has exited (never rejects). */
  readonly exited: Promise<void>;
  /** Current bounded stderr text. */
  stderr(): string;
  /** Kill the process cleanly because the consumer closed/stopped early. */
  killForClose(): void;
  /** Kill the process due to an abort. */
  killForAbort(): void;
}

/** Spawn a streaming `ffmpeg` process with clean close/abort lifecycle. */
export function spawnFfmpeg(
  args: readonly string[],
  options: {
    stdin?: "ignore" | "pipe";
    stdout?: "ignore" | "pipe";
    signal?: AbortSignal;
    maxStderrBytes?: number;
  } = {}
): SpawnedFfmpeg {
  const { signal } = options;
  throwIfAborted(signal);
  const ffmpeg = requireFfmpegPath();
  const stderrBuf = new BoundedStderr(options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES);

  const child = spawn(ffmpeg, args, {
    stdio: [options.stdin ?? "ignore", options.stdout ?? "ignore", "pipe"],
    windowsHide: true
  });

  let closedIntentionally = false;
  let aborted = false;
  let settled = false;

  const killChild = (): void => {
    try {
      child.kill("SIGKILL");
    } catch {
      // Child may already have exited.
    }
  };

  let resolveDone!: () => void;
  let rejectDone!: (error: unknown) => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  // Prevent unhandled rejection when callers inspect failure later or close early.
  done.catch(() => {});

  let resolveExited!: () => void;
  const exited = new Promise<void>((resolve) => {
    resolveExited = resolve;
  });

  const finish = (fn: () => void): void => {
    if (settled) return;
    settled = true;
    signal?.removeEventListener("abort", onAbort);
    fn();
  };

  const onAbort = (): void => {
    aborted = true;
    killChild();
    finish(() => rejectDone(signal ? abortError(signal) : new Error("Aborted")));
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf.push(chunk);
  });
  child.stdin?.on("error", () => {
    // Ignore EPIPE when ffmpeg exits early; exit error surfaces via `done`.
  });
  child.on("error", (error) => {
    resolveExited();
    if (closedIntentionally) {
      finish(resolveDone);
      return;
    }
    finish(() => rejectDone(error));
  });
  child.on("close", (code, termSignal) => {
    resolveExited();
    if (aborted) {
      finish(() => rejectDone(signal ? abortError(signal) : new Error("Aborted")));
      return;
    }
    if (closedIntentionally || code === 0) {
      finish(resolveDone);
      return;
    }
    const detail =
      stderrBuf.toString() ||
      (termSignal ? `terminated by ${termSignal}` : `exited with code ${String(code)}`);
    finish(() => rejectDone(new Error(`ffmpeg failed: ${detail}`)));
  });

  return {
    child,
    done,
    exited,
    stderr: () => stderrBuf.toString(),
    killForClose(): void {
      if (settled) return;
      closedIntentionally = true;
      killChild();
    },
    killForAbort(): void {
      if (settled) return;
      aborted = true;
      killChild();
      finish(() => rejectDone(signal ? abortError(signal) : new Error("Aborted")));
    }
  };
}

/** Cached set of encoder names reported by `ffmpeg -encoders`. */
export async function listEncoders(signal?: AbortSignal): Promise<Set<string>> {
  throwIfAborted(signal);
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) return new Set();
  const cached = cachedEncoders.get(ffmpeg);
  if (cached) return cached;
  const { stdout } = await runFfmpeg(["-hide_banner", "-encoders"], {
    signal,
    collectStdout: true
  });
  const encoders = new Set<string>();
  for (const line of stdout.toString("utf8").split(/\r?\n/)) {
    const match = /^\s*[VAS][.F][.S][.X][.B][.D]\s+([a-zA-Z0-9_-]+)\s/.exec(line);
    if (match?.[1]) encoders.add(match[1]);
  }
  cachedEncoders.set(ffmpeg, encoders);
  return encoders;
}

/** Cached set of decoder names reported by `ffmpeg -decoders`. */
export async function listDecoders(signal?: AbortSignal): Promise<Set<string>> {
  throwIfAborted(signal);
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    return new Set();
  }
  const cached = cachedDecoders.get(ffmpeg);
  if (cached) {
    return cached;
  }
  const { stdout } = await runFfmpeg(["-hide_banner", "-decoders"], {
    signal,
    collectStdout: true
  });
  const decoders = new Set<string>();
  for (const line of stdout.toString("utf8").split(/\r?\n/)) {
    const match = /^\s*[VAS][.F][.S][.X][.B][.D]\s+([a-zA-Z0-9_-]+)\s/.exec(line);
    if (match?.[1]) {
      decoders.add(match[1]);
    }
  }
  cachedDecoders.set(ffmpeg, decoders);
  return decoders;
}

/** Cached set of filter names reported by `ffmpeg -filters`. */
export async function listFilters(signal?: AbortSignal): Promise<Set<string>> {
  throwIfAborted(signal);
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) return new Set();
  const cached = cachedFilters.get(ffmpeg);
  if (cached) return cached;
  const { stdout } = await runFfmpeg(["-hide_banner", "-filters"], {
    signal,
    collectStdout: true
  });
  const filters = new Set<string>();
  for (const line of stdout.toString("utf8").split(/\r?\n/)) {
    const match = /^\s*[T.][S.][C.]?\s+([a-zA-Z0-9_]+)\s+[AVN|]+->[AVN|]+/.exec(line);
    if (match?.[1]) filters.add(match[1]);
  }
  cachedFilters.set(ffmpeg, filters);
  return filters;
}

const X264_ONLY_OPTIONS = new Set(["preset", "crf", "qp", "tune", "x264-params"]);

export interface ResolvedVideoEncoder {
  codec: string;
  options: Record<string, string>;
}

/**
 * Resolve a requested video encoder name and options against the installed
 * `ffmpeg` build. When `"libx264"` is requested on an LGPL build that lacks it,
 * falls back automatically to `h264_videotoolbox` or `libopenh264` and strips
 * x264-only flags.
 */
export async function resolveVideoEncoder(
  codec: string,
  options: Record<string, string> | undefined,
  signal?: AbortSignal
): Promise<ResolvedVideoEncoder> {
  if (!hasFfmpeg()) {
    throw missingRuntimePackageError("ffmpeg", "media-codecs");
  }
  const encoders = await listEncoders(signal);
  const rawOptions = options ? { ...options } : {};

  if (codec === "libx264") {
    if (encoders.has("libx264")) {
      return { codec: "libx264", options: rawOptions };
    }
    const fallback = encoders.has("h264_videotoolbox")
      ? "h264_videotoolbox"
      : encoders.has("libopenh264")
        ? "libopenh264"
        : null;
    if (!fallback) {
      throw new Error(
        "This ffmpeg build has no H.264 encoder (libx264, h264_videotoolbox, or libopenh264)"
      );
    }
    const filtered: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawOptions)) {
      if (X264_ONLY_OPTIONS.has(key)) continue;
      if (fallback === "libopenh264" && key === "bf") continue;
      filtered[key] = value;
    }
    if (!("b" in filtered) && !("b:v" in filtered)) {
      filtered["b"] = "4M";
    }
    return { codec: fallback, options: filtered };
  }

  if (!encoders.has(codec)) {
    throw new Error(`This ffmpeg build has no ${codec} encoder`);
  }
  return { codec, options: rawOptions };
}

/** Resolve an audio encoder name, falling back from `aac` to `aac_at` when needed. */
export async function resolveAudioEncoder(
  codec: string,
  signal?: AbortSignal
): Promise<string> {
  if (!hasFfmpeg()) {
    throw missingRuntimePackageError("ffmpeg", "media-codecs");
  }
  const encoders = await listEncoders(signal);
  if (encoders.has(codec)) return codec;
  if (codec === "aac" && encoders.has("aac_at")) return "aac_at";
  throw new Error(`This ffmpeg build has no ${codec} encoder`);
}

/**
 * Build a `setparams` filter when color tags are specified in encoder options,
 * ensuring frame-level color metadata matches stream VUI tags across FFmpeg
 * versions (FFmpeg 8/9 preserves unknown frame primaries/trc unless set).
 */
export function colorSetparamsFilter(options: Record<string, string> | undefined): string | null {
  if (!options) return null;
  const parts: string[] = [];
  if (options["colorspace"]) parts.push(`colorspace=${options["colorspace"]}`);
  if (options["color_primaries"]) parts.push(`color_primaries=${options["color_primaries"]}`);
  if (options["color_trc"]) parts.push(`color_trc=${options["color_trc"]}`);
  if (options["color_range"]) parts.push(`range=${options["color_range"]}`);
  return parts.length > 0 ? `setparams=${parts.join(":")}` : null;
}

/** Convert a resolved video encoder and pixel format into FFmpeg CLI arguments. */
export function videoEncoderCliArgs(
  resolved: ResolvedVideoEncoder,
  pixelFormat?: string
): string[] {
  const args: string[] = ["-c:v", resolved.codec];
  if (pixelFormat) {
    args.push("-pix_fmt", pixelFormat);
  }
  for (const [key, value] of Object.entries(resolved.options)) {
    if (key === "b") args.push("-b:v", value);
    else if (key === "profile") args.push("-profile:v", value);
    else if (key === "q") args.push("-q:v", value);
    else args.push(`-${key}`, value);
  }
  return args;
}

/** Convert muxer options (e.g. `{ movflags: "+faststart" }`) into CLI args. */
export function muxerOptionCliArgs(muxerOptions?: Record<string, string>): string[] {
  if (!muxerOptions) return [];
  const args: string[] = [];
  for (const [key, value] of Object.entries(muxerOptions)) {
    args.push(`-${key}`, value);
  }
  return args;
}

/** Inspect a file's stream listing via `ffmpeg -hide_banner -i <filePath>`. */
export async function probeWithFfmpegStderr(
  filePath: string,
  signal?: AbortSignal
): Promise<string> {
  const { stderr } = await runFfmpeg(["-hide_banner", "-i", filePath], {
    signal,
    ignoreExitCode: true
  });
  return stderr;
}

/**
 * Whether `filePath` contains at least one stream of `kind`. Uses pure-JS
 * Mediabunny first (<1 ms, zero spawn), falling back to `ffmpeg -i` for image
 * files and containers Mediabunny does not parse.
 */
export async function hasStreamKind(
  filePath: string,
  kind: "audio" | "video",
  signal?: AbortSignal
): Promise<boolean> {
  throwIfAborted(signal);
  try {
    const probe = await probeMedia(filePath, { signal, frameRatePackets: 1 });
    return kind === "audio" ? probe.audio !== null : probe.video !== null;
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  const stderr = await probeWithFfmpegStderr(filePath, signal);
  return kind === "audio"
    ? /Stream #\d+:\d+[^:]*:\s*Audio:/i.test(stderr)
    : /Stream #\d+:\d+[^:]*:\s*Video:/i.test(stderr);
}

const ALPHA_VIDEO_DECODER_BY_CODEC: Record<string, string> = {
  vp9: "libvpx-vp9",
  vp8: "libvpx"
};

export interface VideoInputProbe {
  hasVideo: boolean;
  /** Explicit `-c:v` input decoder required to preserve stream alpha (e.g. WebM VP9/VP8). */
  inputDecoder: string | null;
}

/**
 * Inspect whether `filePath` contains a video stream and whether FFmpeg needs
 * an explicit input decoder to preserve alpha. FFmpeg's default `vp9` and
 * `vp8` decoders discard Matroska/WebM `BlockAdditions` alpha planes, so
 * transparent VP9/VP8 streams must be decoded with `libvpx-vp9` / `libvpx`.
 */
export async function probeVideoInput(
  filePath: string,
  signal?: AbortSignal,
  availableDecoders?: ReadonlySet<string>
): Promise<VideoInputProbe> {
  throwIfAborted(signal);
  let hasVideo = false;
  let alphaCodec: string | null = null;
  try {
    const probe = await probeMedia(filePath, { signal, frameRatePackets: 1 });
    hasVideo = probe.video !== null;
    if (probe.video?.alpha && probe.video.codec) {
      alphaCodec = probe.video.codec.toLowerCase();
    }
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    const stderr = await probeWithFfmpegStderr(filePath, signal);
    hasVideo = /Stream #\d+:\d+[^:]*:\s*Video:/i.test(stderr);
    if (hasVideo && /\balpha_mode\s*:\s*1\b/i.test(stderr)) {
      const codecMatch = /Stream #\d+:\d+[^:]*:\s*Video:\s*(vp9|vp8)\b/i.exec(stderr);
      if (codecMatch?.[1]) {
        alphaCodec = codecMatch[1].toLowerCase();
      }
    }
  }
  if (!hasVideo) {
    return { hasVideo: false, inputDecoder: null };
  }
  const requiredDecoder = alphaCodec ? ALPHA_VIDEO_DECODER_BY_CODEC[alphaCodec] : undefined;
  if (!requiredDecoder) {
    return { hasVideo: true, inputDecoder: null };
  }
  const decoders = availableDecoders ?? (await listDecoders(signal));
  if (!decoders.has(requiredDecoder)) {
    throw new Error(
      `Decoding transparent ${alphaCodec} video requires FFmpeg's ${requiredDecoder} decoder, which is not available in this ffmpeg build`
    );
  }
  return { hasVideo: true, inputDecoder: requiredDecoder };
}
