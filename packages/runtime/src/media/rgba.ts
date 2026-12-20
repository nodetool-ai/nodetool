/**
 * Raw RGBA frames in and out of FFmpeg via stdio pipes: a bounded decode reader
 * for the compositor's inputs and a streaming encoder for its output.
 */

import {
  abortError,
  colorSetparamsFilter,
  muxerFormatFor,
  muxerOptionCliArgs,
  probeVideoInput,
  resolveVideoEncoder,
  runFfmpeg,
  spawnFfmpeg,
  throwIfAborted,
  videoEncoderCliArgs,
  type SpawnedFfmpeg
} from "./ffmpeg.js";
import { PamStreamParser } from "./filter-graph.js";

/** One decoded frame as packed RGBA8. */
export interface RgbaFrame {
  rgba: Uint8Array;
  width: number;
  height: number;
  /** Presentation time after the seek, in seconds. */
  ptsSec: number;
}

/** Frames read ahead of the consumer, so decode overlaps compositing. */
export interface RgbaFrameReader {
  /** The next frame, or `null` once the source is exhausted. */
  next(): Promise<RgbaFrame | null>;
  /** Stop decoding and terminate the child process. */
  close(): Promise<void>;
}

/**
 * Decode `filePath`'s first video stream through `filter` and hand out the
 * frames as RGBA. `filter` is a `-vf` chain that ends in `format=rgba`.
 *
 * `seekSec` reproduces `-ss` before `-i`: seek to the keyframe at or before it,
 * drop frames before it, and report timestamps relative to it. At most
 * `readAhead` frames wait decoded; at 1080p each is 8 MB.
 */
export async function openRgbaFrameReader(opts: {
  filePath: string;
  filter: string;
  seekSec?: number;
  readAhead?: number;
  signal?: AbortSignal;
}): Promise<RgbaFrameReader | null> {
  const { signal } = opts;
  throwIfAborted(signal);
  const video = await probeVideoInput(opts.filePath, signal);
  if (!video.hasVideo) {
    return null;
  }

  const seekSec = opts.seekSec && opts.seekSec > 0 ? opts.seekSec : 0;
  const readAhead = Math.max(1, opts.readAhead ?? 4);
  const vfChain = [opts.filter, "showinfo"].filter(Boolean).join(",");

  const args: string[] = ["-hide_banner", "-loglevel", "info"];
  if (seekSec > 0) {
    args.push("-ss", String(seekSec));
  }
  if (video.inputDecoder) {
    args.push("-c:v", video.inputDecoder);
  }
  args.push(
    "-i",
    opts.filePath,
    "-map",
    "0:v:0",
    "-sws_flags",
    "accurate_rnd+full_chroma_int",
    "-vf",
    vfChain,
    "-fps_mode",
    "passthrough",
    "-pix_fmt",
    "rgba",
    "-f",
    "image2pipe",
    "-vcodec",
    "pam",
    "pipe:1"
  );

  const proc = spawnFfmpeg(args, { stdin: "ignore", stdout: "pipe", signal });
  const parser = new PamStreamParser();
  const pendingFrames: Array<{ rgba: Uint8Array; width: number; height: number }> = [];
  const pendingPts: number[] = [];
  const readyQueue: RgbaFrame[] = [];

  let stdoutEnded = false;
  let stderrEnded = false;
  let procSettled = false;
  let failure: unknown = null;
  let closed = false;
  let wakeConsumer: (() => void) | null = null;
  let stderrRemainder = "";

  const wake = (): void => {
    wakeConsumer?.();
    wakeConsumer = null;
  };

  const pairAvailable = (): void => {
    while (pendingFrames.length > 0 && pendingPts.length > 0) {
      const frame = pendingFrames.shift()!;
      const ptsSec = pendingPts.shift()!;
      readyQueue.push({
        rgba: frame.rgba,
        width: frame.width,
        height: frame.height,
        ptsSec
      });
    }
    if (stdoutEnded && stderrEnded && pendingFrames.length > 0) {
      while (pendingFrames.length > 0) {
        const frame = pendingFrames.shift()!;
        readyQueue.push({
          rgba: frame.rgba,
          width: frame.width,
          height: frame.height,
          ptsSec: pendingPts.shift() ?? 0
        });
      }
    }
    if (readyQueue.length > 0 || (stdoutEnded && stderrEnded && procSettled) || failure) {
      wake();
    }
  };

  const updateBackpressure = (): void => {
    const stdout = proc.child.stdout;
    if (!stdout || closed || stdoutEnded) return;
    if (readyQueue.length + pendingFrames.length >= readAhead) {
      stdout.pause();
    } else {
      stdout.resume();
    }
  };

  const parseShowinfoLine = (line: string): void => {
    const match = /\bn:\s*\d+\b.*\bpts_time:\s*([^\s]+)/.exec(line);
    if (!match?.[1]) return;
    const parsed = Number.parseFloat(match[1]);
    pendingPts.push(Number.isFinite(parsed) ? parsed : 0);
  };

  proc.child.stderr?.on("data", (chunk: Buffer) => {
    if (closed) return;
    stderrRemainder += chunk.toString("utf8");
    const lines = stderrRemainder.split(/\r?\n/);
    stderrRemainder = lines.pop() ?? "";
    for (const line of lines) parseShowinfoLine(line);
    pairAvailable();
  });
  proc.child.stderr?.on("end", () => {
    if (stderrRemainder) {
      parseShowinfoLine(stderrRemainder);
      stderrRemainder = "";
    }
    stderrEnded = true;
    pairAvailable();
  });

  proc.child.stdout?.on("data", (chunk: Buffer) => {
    if (closed) return;
    try {
      for (const frame of parser.push(chunk)) {
        pendingFrames.push({
          rgba: new Uint8Array(frame.rgba.buffer, frame.rgba.byteOffset, frame.rgba.byteLength),
          width: frame.width,
          height: frame.height
        });
      }
      pairAvailable();
      updateBackpressure();
    } catch (error) {
      failure = error;
      proc.killForClose();
      wake();
    }
  });
  proc.child.stdout?.on("end", () => {
    stdoutEnded = true;
    pairAvailable();
  });

  void proc.done.then(
    () => {
      procSettled = true;
      pairAvailable();
    },
    (error: unknown) => {
      procSettled = true;
      if (!closed) failure = error;
      pairAvailable();
    }
  );

  return {
    async next(): Promise<RgbaFrame | null> {
      for (;;) {
        if (closed) return null;
        if (signal?.aborted) throw abortError(signal);
        const frame = readyQueue.shift();
        if (frame) {
          updateBackpressure();
          return frame;
        }
        if (failure) throw failure;
        if (stdoutEnded && stderrEnded && procSettled) return null;
        await new Promise<void>((resolve) => {
          wakeConsumer = resolve;
        });
      }
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      readyQueue.length = 0;
      pendingFrames.length = 0;
      pendingPts.length = 0;
      proc.killForClose();
      proc.child.stdout?.resume();
      wake();
      await proc.exited;
    }
  };
}

/** Codec settings for {@link openVideoFrameEncoder}, the CLI's output arguments as data. */
export interface VideoEncoderSpec {
  /** Encoder name, e.g. `libx264`, `prores_ks`, `libvpx-vp9`, `ffv1`. */
  codec: string;
  /** Pixel format the encoder receives, e.g. `yuv420p`. */
  pixelFormat: string;
  /** A `-vf` chain run before the pixel format conversion. */
  filter?: string;
  /**
   * Encoder AVOptions: private ones (`preset`, `profile`) and generic ones
   * (`b`, `level`, `colorspace`, `color_primaries`, `color_trc`).
   */
  options?: Record<string, string>;
}

/** A running encode that turns written frames into a finished file. */
export interface VideoFrameEncoder {
  /** One frame: packed RGBA8 at the encoder's size, or one PNG, JPEG or WebP file. */
  write(frame: Uint8Array): Promise<void>;
  /** Flush the encoder and finalize the file. */
  finish(): Promise<void>;
  /** Stop and free everything. The file is left incomplete. */
  abort(): Promise<void>;
}

function isPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isWebpBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

async function convertImageToPng(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  const args: string[] = ["-hide_banner", "-loglevel", "error"];
  if (isWebpBytes(bytes)) {
    args.push("-f", "webp_pipe");
  }
  args.push("-i", "pipe:0", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1");
  const { stdout } = await runFfmpeg(args, { stdin: bytes, collectStdout: true, signal });
  if (!isPngBytes(stdout)) {
    throw new Error("The image decoder returned no picture");
  }
  return new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength);
}

async function writeChunkWithBackpressure(
  proc: SpawnedFfmpeg,
  chunk: Uint8Array,
  signal: AbortSignal | undefined
): Promise<void> {
  throwIfAborted(signal);
  const stdin = proc.child.stdin;
  if (!stdin || stdin.destroyed || stdin.writableEnded) {
    await proc.done;
    throw new Error("The ffmpeg encoder stdin closed unexpectedly");
  }
  if (stdin.write(chunk)) return;

  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      stdin.off("drain", onDrain);
      stdin.off("error", onError);
      stdin.off("close", onClose);
      signal?.removeEventListener("abort", onAbort);
    };
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onClose = (): void => {
      cleanup();
      resolve();
    };
    const onAbort = (): void => {
      cleanup();
      proc.killForAbort();
      reject(signal ? abortError(signal) : new Error("Aborted"));
    };
    stdin.on("drain", onDrain);
    stdin.on("error", onError);
    stdin.on("close", onClose);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Encode frames written at `fps` into `outPath`, using `ffmpeg` stdio pipes
 * (`-f rawvideo -pix_fmt rgba` for RGBA, or `-f image2pipe -vcodec png` for
 * PNG/JPEG/WebP image inputs).
 */
export async function openVideoFrameEncoder(opts: {
  outPath: string;
  fps: number;
  input: "rgba" | "png";
  /** Frame size. Required for RGBA input; a PNG carries its own. */
  width?: number;
  height?: number;
  spec: VideoEncoderSpec;
  /** Muxer AVOptions, e.g. `{ movflags: "+faststart" }`. */
  muxerOptions?: Record<string, string>;
  signal?: AbortSignal;
}): Promise<VideoFrameEncoder> {
  const { spec, signal } = opts;
  throwIfAborted(signal);
  if (opts.input === "rgba" && !(opts.width && opts.height)) {
    throw new Error("RGBA input needs the frame size");
  }

  const resolved = await resolveVideoEncoder(spec.codec, spec.options, signal);
  const format = muxerFormatFor(opts.outPath);
  const vfChain = [
    spec.filter,
    spec.pixelFormat ? `format=${spec.pixelFormat}` : null,
    colorSetparamsFilter(resolved.options)
  ]
    .filter(Boolean)
    .join(",");

  const baseArgs: string[] = ["-hide_banner", "-loglevel", "error", "-y"];
  if (opts.input === "rgba") {
    baseArgs.push(
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      `${opts.width}x${opts.height}`,
      "-r",
      String(opts.fps),
      "-i",
      "pipe:0"
    );
  } else {
    baseArgs.push("-f", "image2pipe", "-vcodec", "png", "-r", String(opts.fps), "-i", "pipe:0");
  }
  baseArgs.push("-sws_flags", "accurate_rnd+full_chroma_int");
  if (vfChain) {
    baseArgs.push("-vf", vfChain);
  }
  baseArgs.push(
    ...videoEncoderCliArgs(resolved, spec.pixelFormat),
    ...muxerOptionCliArgs(opts.muxerOptions),
    "-f",
    format,
    opts.outPath
  );

  let proc: SpawnedFfmpeg | null = null;
  let frameCount = 0;
  let failure: unknown = null;
  let done = false;

  const ensureSpawned = (): SpawnedFfmpeg => {
    if (!proc) {
      proc = spawnFfmpeg(baseArgs, { stdin: "pipe", stdout: "ignore", signal });
    }
    return proc;
  };

  const releaseAbort = async (): Promise<void> => {
    if (done) return;
    done = true;
    const active = proc;
    proc = null;
    if (active) {
      active.killForClose();
      try {
        active.child.stdin?.destroy();
      } catch {
        // Ignore stream destroy errors during abort.
      }
      await active.exited;
    }
  };

  const guard = async (work: () => Promise<void>): Promise<void> => {
    if (failure) throw failure;
    if (done) throw new Error("The encoder is closed");
    if (signal?.aborted) {
      failure = abortError(signal);
      await releaseAbort();
      throw failure;
    }
    try {
      await work();
    } catch (error) {
      failure = error;
      await releaseAbort();
      throw error;
    }
  };

  return {
    write(bytes: Uint8Array): Promise<void> {
      return guard(async () => {
        let payload = bytes;
        if (opts.input === "rgba") {
          const width = opts.width ?? 0;
          const height = opts.height ?? 0;
          if (bytes.byteLength !== width * height * 4) {
            throw new Error(
              `Expected a ${width}x${height} RGBA frame (${width * height * 4} bytes), got ${bytes.byteLength}`
            );
          }
        } else if (!isPngBytes(bytes)) {
          payload = await convertImageToPng(bytes, signal);
        }
        const active = ensureSpawned();
        await writeChunkWithBackpressure(active, payload, signal);
        frameCount += 1;
      });
    },
    finish(): Promise<void> {
      return guard(async () => {
        if (frameCount === 0 || !proc) {
          throw new Error("No frames were written");
        }
        const active = proc;
        done = true;
        proc = null;
        active.child.stdin?.end();
        await active.done;
      });
    },
    abort: releaseAbort
  };
}
