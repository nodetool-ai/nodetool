/**
 * Encode filtered audio onto an existing video without re-encoding the
 * picture, encode audio-only outputs (including dithered/sanitized PCM WAV),
 * and stream-copy video + audio into a merged container via `ffmpeg`.
 */

import { open as openFile, type FileHandle } from "node:fs/promises";
import path from "node:path";

import { ALL_FORMATS, FilePathSource, Input } from "mediabunny";

import {
  abortError,
  hasStreamKind,
  muxerFormatFor,
  probeWithFfmpegStderr,
  resolveAudioEncoder,
  runFfmpeg,
  spawnFfmpeg,
  throwIfAborted,
  type SpawnedFfmpeg
} from "./ffmpeg.js";
import {
  getFilterRunDescriptor,
  rewriteComplexGraphLabels,
  type FilterRunDescriptor,
  type MediaFrame
} from "./filter-graph.js";
import { probeMedia } from "./probe.js";
import { transformMedia } from "./transform.js";

type PcmWavCodec = "pcm_s16le" | "pcm_s24le" | "pcm_f32le";

function isPcmWavCodec(codec: string): codec is PcmWavCodec {
  return codec === "pcm_s16le" || codec === "pcm_s24le" || codec === "pcm_f32le";
}

function channelLayout(channels: number): string {
  if (channels === 1) return "mono";
  if (channels === 2) return "stereo";
  return `${channels}c`;
}

/** Deterministic xoshiro128** uniform PRNG in [0, 1) for 16-bit TPDF dither. */
function createUniformPrng(): () => number {
  let s0 = 0x243f6a88;
  let s1 = 0x85a308d3;
  let s2 = 0x13198a2e;
  let s3 = 0x03707344;
  return (): number => {
    const r = Math.imul(s1, 5);
    const result = Math.imul((r << 7) | (r >>> 25), 9) >>> 0;
    const t = s1 << 9;
    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = (s3 << 11) | (s3 >>> 21);
    return result / 0x100000000;
  };
}

/** Sanitize non-finite float32 samples in a copy (preserving finite headroom). */
function sanitizeFloat32Buffer(buf: Buffer): Buffer {
  const usable = buf.byteLength - (buf.byteLength % 4);
  if (usable === 0) return Buffer.alloc(0);
  const view = new DataView(buf.buffer, buf.byteOffset, usable);
  let hasNonFinite = false;
  for (let i = 0; i < usable; i += 4) {
    if (!Number.isFinite(view.getFloat32(i, true))) {
      hasNonFinite = true;
      break;
    }
  }
  if (!hasNonFinite) return buf.subarray(0, usable);
  const copy = Buffer.from(buf.subarray(0, usable));
  const outView = new DataView(copy.buffer, copy.byteOffset, usable);
  for (let i = 0; i < usable; i += 4) {
    if (!Number.isFinite(outView.getFloat32(i, true))) {
      outView.setFloat32(i, 0, true);
    }
  }
  return copy;
}

/** Quantize interleaved float32 PCM into `pcm_s16le`, `pcm_s24le`, or `pcm_f32le`. */
function quantizeFloat32ToPcm(
  buf: Buffer,
  codec: PcmWavCodec,
  nextUniform: (() => number) | null
): Buffer {
  const count = Math.floor(buf.byteLength / 4);
  if (count === 0) return Buffer.alloc(0);
  const inView = new DataView(buf.buffer, buf.byteOffset, count * 4);

  if (codec === "pcm_s16le") {
    const out = Buffer.allocUnsafe(count * 2);
    const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const prng = nextUniform!;
    for (let i = 0; i < count; i++) {
      const raw = inView.getFloat32(i * 4, true);
      const sample = Number.isFinite(raw) ? raw : 0;
      const dither = prng() - prng();
      const scaled = Math.max(-32768, Math.min(32767, sample * 32768 + dither));
      outView.setInt16(i * 2, Math.round(scaled), true);
    }
    return out;
  }

  if (codec === "pcm_s24le") {
    const out = Buffer.allocUnsafe(count * 3);
    for (let i = 0; i < count; i++) {
      const raw = inView.getFloat32(i * 4, true);
      const sample = Number.isFinite(raw) ? raw : 0;
      const scaled = Math.round(Math.max(-8388608, Math.min(8388607, sample * 8388608)));
      const offset = i * 3;
      out[offset] = scaled & 0xff;
      out[offset + 1] = (scaled >> 8) & 0xff;
      out[offset + 2] = (scaled >> 16) & 0xff;
    }
    return out;
  }

  const out = Buffer.allocUnsafe(count * 4);
  const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let i = 0; i < count; i++) {
    const raw = inView.getFloat32(i * 4, true);
    outView.setFloat32(i * 4, Number.isFinite(raw) ? raw : 0, true);
  }
  return out;
}

function buildWavHeader(
  codec: PcmWavCodec,
  sampleRate: number,
  channels: number,
  dataBytes: number
): Buffer {
  const bitsPerSample = codec === "pcm_s16le" ? 16 : codec === "pcm_s24le" ? 24 : 32;
  const audioFormat = codec === "pcm_f32le" ? 3 : 1;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(Math.min(0xffffffff, 36 + dataBytes), 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(audioFormat, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(Math.min(0xffffffff, dataBytes), 40);
  return header;
}

/** Build input + filter_complex args for an audio `FilterRunDescriptor` with optional tail filters. */
function buildAudioGraphArgs(
  descriptor: FilterRunDescriptor,
  inputIndexOffset: number,
  tailFilters: readonly string[]
): { inputArgs: string[]; filterComplex: string; outputPad: string } {
  const tail = tailFilters.filter(Boolean).join(",");
  if (descriptor.type === "simple") {
    const inputArgs: string[] = [];
    if (descriptor.seekSec > 0) {
      inputArgs.push("-ss", String(descriptor.seekSec));
    }
    inputArgs.push("-i", descriptor.filePath);
    const chain = [descriptor.filter, tail].filter(Boolean).join(",") || "anull";
    return {
      inputArgs,
      filterComplex: `[${inputIndexOffset}:a:0]${chain}[__mux_aout]`,
      outputPad: "[__mux_aout]"
    };
  }
  const inputArgs = descriptor.inputs.flatMap((input) => ["-i", input.filePath]);
  const rewritten = rewriteComplexGraphLabels(
    descriptor.graph,
    descriptor.inputs,
    inputIndexOffset
  );
  if (tail) {
    return {
      inputArgs,
      filterComplex: `${rewritten};[${descriptor.output}]${tail}[__mux_aout]`,
      outputPad: "[__mux_aout]"
    };
  }
  return {
    inputArgs,
    filterComplex: rewritten,
    outputPad: `[${descriptor.output}]`
  };
}

/** Exact video track duration in seconds via pure-JS Mediabunny, or null. */
async function probeVideoTrackDurationSec(
  filePath: string,
  signal?: AbortSignal
): Promise<number | null> {
  throwIfAborted(signal);
  const input = new Input({ source: new FilePathSource(filePath), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    const dur = await track.computeDuration();
    return Number.isFinite(dur) && dur > 0 ? dur : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  } finally {
    input.dispose();
  }
}

function isClosedPipeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EPIPE" || code === "ERR_STREAM_DESTROYED" || code === "EOF";
}

async function writeStdinChunk(
  proc: SpawnedFfmpeg,
  chunk: Buffer,
  signal: AbortSignal | undefined
): Promise<boolean> {
  throwIfAborted(signal);
  const stdin = proc.child.stdin;
  if (!stdin || stdin.destroyed || stdin.writableEnded) return false;

  let wroteImmediate = false;
  let syncError: Error | null = null;
  try {
    wroteImmediate = stdin.write(chunk, (error) => {
      if (error) syncError = error;
    });
  } catch (error) {
    if (isClosedPipeError(error)) return false;
    throw error;
  }

  if (wroteImmediate) {
    if (syncError) {
      if (isClosedPipeError(syncError)) return false;
      throw syncError;
    }
    return !stdin.destroyed && !stdin.writableEnded;
  }

  return new Promise<boolean>((resolve, reject) => {
    const cleanup = (): void => {
      stdin.off("drain", onDrain);
      stdin.off("error", onError);
      stdin.off("close", onClose);
      signal?.removeEventListener("abort", onAbort);
    };
    const onDrain = (): void => {
      cleanup();
      resolve(true);
    };
    const onError = (error: Error): void => {
      cleanup();
      if (isClosedPipeError(error)) {
        resolve(false);
        return;
      }
      reject(error);
    };
    const onClose = (): void => {
      cleanup();
      resolve(false);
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

function frameStartSec(frame: MediaFrame, fallbackSampleCursor: number): number {
  if (frame.pts !== undefined && frame.timeBase && frame.timeBase.den > 0) {
    return (Number(frame.pts) * frame.timeBase.num) / frame.timeBase.den;
  }
  return frame.sampleRate > 0 ? fallbackSampleCursor / frame.sampleRate : 0;
}

/**
 * Copy `videoPath`'s video stream into `outPath` and encode `audio` beside it
 * as `codec` at `sampleRate`, stereo. The audio is cut at the end of the
 * picture so a padded mix never outlasts the video.
 */
export async function muxAudioWithVideoCopy(opts: {
  videoPath: string;
  audio: AsyncIterable<MediaFrame>;
  outPath: string;
  codec: string;
  sampleRate: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { signal } = opts;
  throwIfAborted(signal);
  if (!(await hasStreamKind(opts.videoPath, "video", signal))) {
    throw new Error(`${opts.videoPath} has no video stream`);
  }

  const audioCodec = await resolveAudioEncoder(opts.codec, signal);
  const format = muxerFormatFor(opts.outPath);
  const endSec = await probeVideoTrackDurationSec(opts.videoPath, signal);
  const descriptor = getFilterRunDescriptor(opts.audio);

  if (descriptor) {
    const { inputArgs, filterComplex, outputPad } = buildAudioGraphArgs(descriptor, 1, [
      `aresample=${opts.sampleRate}`,
      "aformat=channel_layouts=stereo"
    ]);
    const args: string[] = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      opts.videoPath,
      ...inputArgs,
      "-filter_complex",
      filterComplex,
      "-map",
      "0:v:0",
      "-map",
      outputPad,
      "-c:v",
      "copy",
      "-c:a",
      audioCodec,
      "-ar",
      String(opts.sampleRate),
      "-ac",
      "2"
    ];
    if (endSec !== null) {
      args.push("-t", String(endSec));
    } else {
      args.push("-shortest");
    }
    args.push("-f", format, opts.outPath);
    await runFfmpeg(args, { signal });
    return;
  }

  // Fallback for custom AsyncIterable<MediaFrame> callers.
  let proc: SpawnedFfmpeg | null = null;
  let sampleCursor = 0;
  try {
    for await (const frame of opts.audio) {
      try {
        if (signal?.aborted) throw abortError(signal);
        const startSec = frameStartSec(frame, sampleCursor);
        if (endSec !== null && startSec >= endSec) break;
        const rate = frame.sampleRate > 0 ? frame.sampleRate : opts.sampleRate;
        const ch = frame.channels || frame.nbChannels || 2;
        if (!proc) {
          const args: string[] = [
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            opts.videoPath,
            "-f",
            "f32le",
            "-ar",
            String(rate),
            "-ac",
            String(ch),
            "-i",
            "pipe:0",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-c:a",
            audioCodec,
            "-ar",
            String(opts.sampleRate),
            "-ac",
            "2"
          ];
          if (endSec === null) args.push("-shortest");
          args.push("-f", format, opts.outPath);
          proc = spawnFfmpeg(args, { stdin: "pipe", stdout: "ignore", signal });
        }
        let pcm = sanitizeFloat32Buffer(frame.toBuffer());
        const samples = frame.nbSamples || Math.floor(pcm.byteLength / (ch * 4));
        if (endSec !== null) {
          const keep = Math.min(samples, Math.ceil((endSec - startSec) * rate));
          if (keep <= 0) break;
          if (keep < samples) {
            pcm = pcm.subarray(0, keep * ch * 4);
            await writeStdinChunk(proc, pcm, signal);
            sampleCursor += keep;
            break;
          }
        }
        if (!(await writeStdinChunk(proc, pcm, signal))) break;
        sampleCursor += samples;
      } finally {
        frame.free();
      }
    }
    if (!proc) {
      // No audio frames arrived: copy video alone.
      await runFfmpeg(
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          opts.videoPath,
          "-map",
          "0:v:0",
          "-c:v",
          "copy",
          "-f",
          format,
          opts.outPath
        ],
        { signal }
      );
      return;
    }
    if (!proc.child.stdin?.destroyed) proc.child.stdin?.end();
    await proc.done;
  } catch (error) {
    if (proc) {
      proc.killForClose();
      await proc.exited;
    }
    throw error;
  }
}

/**
 * Write PCM WAV with ExportEngine semantics:
 * - Resamples/remixes into 32-bit float first (preserving finite headroom).
 * - Sanitizes NaN and ±Infinity to 0.
 * - Applies deterministic TPDF dither only for 16-bit (`pcm_s16le`).
 * - Leaves 24-bit (`pcm_s24le`) and 32-bit float (`pcm_f32le`) undithered.
 */
async function encodePcmWavToFile(opts: {
  audio: AsyncIterable<MediaFrame>;
  descriptor: FilterRunDescriptor | null;
  outPath: string;
  codec: PcmWavCodec;
  sampleRate: number;
  channels: number;
  durationSec?: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { signal, codec, sampleRate, channels, durationSec } = opts;
  const nextUniform = codec === "pcm_s16le" ? createUniformPrng() : null;
  const layout = channelLayout(channels);
  let handle: FileHandle | null = null;
  let totalDataBytes = 0;

  const writeFloatChunk = async (
    fh: FileHandle,
    floatChunk: Buffer,
    remainder: { buf: Buffer }
  ): Promise<void> => {
    const combined =
      remainder.buf.length > 0 ? Buffer.concat([remainder.buf, floatChunk]) : floatChunk;
    const frameBytes = channels * 4;
    const usable = combined.length - (combined.length % frameBytes);
    remainder.buf = usable < combined.length ? Buffer.from(combined.subarray(usable)) : Buffer.alloc(0);
    if (usable === 0) return;
    const quantized = quantizeFloat32ToPcm(combined.subarray(0, usable), codec, nextUniform);
    await fh.write(quantized);
    totalDataBytes += quantized.byteLength;
  };

  try {
    handle = await openFile(opts.outPath, "w");
    await handle.write(buildWavHeader(codec, sampleRate, channels, 0));
    const remainder = { buf: Buffer.alloc(0) };

    if (opts.descriptor) {
      const tail = [
        `aresample=${sampleRate}`,
        `aformat=sample_fmts=flt:sample_rates=${sampleRate}:channel_layouts=${layout}`
      ];
      const { inputArgs, filterComplex, outputPad } = buildAudioGraphArgs(opts.descriptor, 0, tail);
      const args = [
        "-hide_banner",
        "-loglevel",
        "error",
        ...inputArgs,
        "-filter_complex",
        filterComplex,
        "-map",
        outputPad,
        ...(durationSec !== undefined ? ["-t", String(durationSec)] : []),
        "-f",
        "f32le",
        "-acodec",
        "pcm_f32le",
        "pipe:1"
      ];
      const proc = spawnFfmpeg(args, { stdin: "ignore", stdout: "pipe", signal });
      let finished = false;
      try {
        if (proc.child.stdout) {
          for await (const chunk of proc.child.stdout as AsyncIterable<Buffer>) {
            if (signal?.aborted) throw abortError(signal);
            await writeFloatChunk(handle, chunk, remainder);
          }
        }
        finished = true;
        await proc.done;
      } finally {
        if (!finished) {
          proc.killForClose();
          await proc.exited;
        }
      }
    } else {
      // Custom AsyncIterable<MediaFrame>: resample through ffmpeg only if rate/channels differ.
      let resampleProc: SpawnedFfmpeg | null = null;
      let resampleReadDone: Promise<void> | null = null;
      let sampleCursor = 0;
      try {
        for await (const frame of opts.audio) {
          try {
            if (signal?.aborted) throw abortError(signal);
            const rate = frame.sampleRate > 0 ? frame.sampleRate : sampleRate;
            const ch = frame.channels || frame.nbChannels || channels;
            const startSec = frameStartSec(frame, sampleCursor);
            if (durationSec !== undefined && startSec >= durationSec) break;
            let pcm = sanitizeFloat32Buffer(frame.toBuffer());
            const samples = frame.nbSamples || Math.floor(pcm.byteLength / (ch * 4));
            let hitEnd = false;
            if (durationSec !== undefined) {
              const keep = Math.min(samples, Math.ceil((durationSec - startSec) * rate));
              if (keep <= 0) break;
              if (keep < samples) {
                pcm = pcm.subarray(0, keep * ch * 4);
                sampleCursor += keep;
                hitEnd = true;
              } else {
                sampleCursor += samples;
              }
            } else {
              sampleCursor += samples;
            }

            if (rate === sampleRate && ch === channels && !resampleProc) {
              await writeFloatChunk(handle, pcm, remainder);
            } else {
              if (!resampleProc) {
                const args = [
                  "-hide_banner",
                  "-loglevel",
                  "error",
                  "-f",
                  "f32le",
                  "-ar",
                  String(rate),
                  "-ac",
                  String(ch),
                  "-i",
                  "pipe:0",
                  "-af",
                  `aresample=${sampleRate},aformat=sample_fmts=flt:sample_rates=${sampleRate}:channel_layouts=${layout}`,
                  "-f",
                  "f32le",
                  "-acodec",
                  "pcm_f32le",
                  "pipe:1"
                ];
                resampleProc = spawnFfmpeg(args, { stdin: "pipe", stdout: "pipe", signal });
                const activeHandle = handle;
                const stdout = resampleProc.child.stdout;
                resampleReadDone = (async () => {
                  if (stdout) {
                    for await (const outChunk of stdout as AsyncIterable<Buffer>) {
                      await writeFloatChunk(activeHandle, outChunk, remainder);
                    }
                  }
                })();
                resampleReadDone.catch(() => {});
              }
              if (!(await writeStdinChunk(resampleProc, pcm, signal))) break;
            }
            if (hitEnd) break;
          } finally {
            frame.free();
          }
        }
        if (resampleProc) {
          if (!resampleProc.child.stdin?.destroyed) resampleProc.child.stdin?.end();
          await Promise.all([resampleReadDone, resampleProc.done]);
        }
      } catch (error) {
        if (resampleProc) {
          resampleProc.killForClose();
          await resampleProc.exited;
        }
        await resampleReadDone?.catch(() => undefined);
        throw error;
      }
    }

    const finalHeader = buildWavHeader(codec, sampleRate, channels, totalDataBytes);
    await handle.write(finalHeader, 0, finalHeader.length, 0);
  } finally {
    await handle?.close();
  }
}

/**
 * Encode `audio` into an audio-only container at `outPath` using `codec` at
 * `sampleRate` Hz. Cuts the stream at `durationSec` when given.
 */
export async function encodeAudioToFile(opts: {
  audio: AsyncIterable<MediaFrame>;
  outPath: string;
  codec: string;
  sampleRate: number;
  channels?: number;
  durationSec?: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { signal } = opts;
  const channels = opts.channels ?? 2;
  const endSec = opts.durationSec;
  throwIfAborted(signal);

  const descriptor = getFilterRunDescriptor(opts.audio);

  if (isPcmWavCodec(opts.codec) && path.extname(opts.outPath).toLowerCase() === ".wav") {
    await encodePcmWavToFile({
      audio: opts.audio,
      descriptor,
      outPath: opts.outPath,
      codec: opts.codec,
      sampleRate: opts.sampleRate,
      channels,
      durationSec: endSec,
      signal
    });
    return;
  }

  const audioCodec = await resolveAudioEncoder(opts.codec, signal);
  const format = muxerFormatFor(opts.outPath);

  if (descriptor) {
    const layout = channelLayout(channels);
    const { inputArgs, filterComplex, outputPad } = buildAudioGraphArgs(descriptor, 0, [
      `aresample=${opts.sampleRate}`,
      `aformat=channel_layouts=${layout}`
    ]);
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...inputArgs,
      "-filter_complex",
      filterComplex,
      "-map",
      outputPad,
      "-c:a",
      audioCodec,
      "-ar",
      String(opts.sampleRate),
      "-ac",
      String(channels),
      ...(endSec !== undefined ? ["-t", String(endSec)] : []),
      "-f",
      format,
      opts.outPath
    ];
    await runFfmpeg(args, { signal });
    return;
  }

  // Fallback for custom AsyncIterable<MediaFrame> callers.
  let proc: SpawnedFfmpeg | null = null;
  let sampleCursor = 0;
  try {
    for await (const frame of opts.audio) {
      try {
        if (signal?.aborted) throw abortError(signal);
        const startSec = frameStartSec(frame, sampleCursor);
        if (endSec !== undefined && startSec >= endSec) break;
        const rate = frame.sampleRate > 0 ? frame.sampleRate : opts.sampleRate;
        const ch = frame.channels || frame.nbChannels || channels;
        if (!proc) {
          const args = [
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "f32le",
            "-ar",
            String(rate),
            "-ac",
            String(ch),
            "-i",
            "pipe:0",
            "-c:a",
            audioCodec,
            "-ar",
            String(opts.sampleRate),
            "-ac",
            String(channels),
            "-f",
            format,
            opts.outPath
          ];
          proc = spawnFfmpeg(args, { stdin: "pipe", stdout: "ignore", signal });
        }
        let pcm = sanitizeFloat32Buffer(frame.toBuffer());
        const samples = frame.nbSamples || Math.floor(pcm.byteLength / (ch * 4));
        if (endSec !== undefined) {
          const keep = Math.min(samples, Math.ceil((endSec - startSec) * rate));
          if (keep <= 0) break;
          if (keep < samples) {
            pcm = pcm.subarray(0, keep * ch * 4);
            await writeStdinChunk(proc, pcm, signal);
            sampleCursor += keep;
            break;
          }
        }
        if (!(await writeStdinChunk(proc, pcm, signal))) break;
        sampleCursor += samples;
      } finally {
        frame.free();
      }
    }
    if (proc) {
      if (!proc.child.stdin?.destroyed) proc.child.stdin?.end();
      await proc.done;
    }
  } catch (error) {
    if (proc) {
      proc.killForClose();
      await proc.exited;
    }
    throw error;
  }
}

const MEDIABUNNY_TO_LIBAV_CODEC: Record<string, string> = {
  avc: "h264",
  hevc: "hevc",
  vp9: "vp9",
  vp8: "vp8",
  av1: "av1",
  aac: "aac",
  opus: "opus",
  mp3: "mp3",
  vorbis: "vorbis",
  flac: "flac",
  ulaw: "pcm_mulaw",
  alaw: "pcm_alaw",
  "pcm-u8": "pcm_u8",
  "pcm-s16": "pcm_s16le",
  "pcm-s24": "pcm_s24le",
  "pcm-s32": "pcm_s32le",
  "pcm-f32": "pcm_f32le",
  "pcm-f64": "pcm_f64le"
};

/** The video and audio codec of a file, in libav's names; `null` for none. */
export async function streamCodecs(
  filePath: string,
  signal?: AbortSignal
): Promise<{ video: string | null; audio: string | null }> {
  throwIfAborted(signal);
  try {
    const probe = await probeMedia(filePath, { signal, frameRatePackets: 1 });
    const videoMapped = probe.video
      ? (probe.video.codec ? MEDIABUNNY_TO_LIBAV_CODEC[probe.video.codec] ?? null : null)
      : null;
    const audioMapped = probe.audio
      ? (probe.audio.codec ? MEDIABUNNY_TO_LIBAV_CODEC[probe.audio.codec] ?? null : null)
      : null;
    const videoOk = !probe.video || videoMapped !== null;
    const audioOk = !probe.audio || audioMapped !== null;
    if (videoOk && audioOk) {
      return { video: videoMapped, audio: audioMapped };
    }
  } catch (error) {
    if (signal?.aborted) throw error;
  }

  const stderr = await probeWithFfmpegStderr(filePath, signal);
  const videoMatch = /Stream #\d+:\d+[^:]*:\s*Video:\s*([a-zA-Z0-9_]+)/.exec(stderr);
  const audioMatch = /Stream #\d+:\d+[^:]*:\s*Audio:\s*([a-zA-Z0-9_]+)/.exec(stderr);
  return {
    video: videoMatch?.[1] ?? null,
    audio: audioMatch?.[1] ?? null
  };
}

/** A container `muxStreamCopy` writes. */
export type CopyContainer = "mp4" | "mov" | "webm" | "mkv";

/** The codecs each container takes without re-encoding; `null` takes any. */
const COPY_CODECS: Record<CopyContainer, { video: Set<string>; audio: Set<string> } | null> = {
  mp4: {
    video: new Set(["h264", "hevc", "av1", "vp9", "mpeg4"]),
    audio: new Set(["aac", "mp3", "opus", "flac", "alac", "ac3", "eac3"])
  },
  mov: {
    video: new Set(["h264", "hevc", "av1", "vp9", "mpeg4", "prores"]),
    audio: new Set(["aac", "mp3", "opus", "flac", "alac", "ac3", "eac3", "pcm_s16le"])
  },
  webm: {
    video: new Set(["vp8", "vp9", "av1"]),
    audio: new Set(["opus", "vorbis"])
  },
  mkv: null
};

function isCopyContainer(name: string): name is CopyContainer {
  return Object.hasOwn(COPY_CODECS, name);
}

/** Whether `container` holds `video` and `audio` (either may be absent) as they are. */
function holds(container: CopyContainer, video: string | null, audio: string | null): boolean {
  const codecs = COPY_CODECS[container];
  if (!codecs) return true;
  return (!video || codecs.video.has(video)) && (!audio || codecs.audio.has(audio));
}

/**
 * The container a stream copy of `video` and `audio` goes into: WebM when both
 * are WebM codecs, else MP4 when MP4 holds both, else Matroska, which holds
 * anything.
 */
export function copyContainerFor(video: string | null, audio: string | null): CopyContainer {
  if (holds("webm", video, audio)) return "webm";
  if (holds("mp4", video, audio)) return "mp4";
  return "mkv";
}

/**
 * Copy the video stream of `videoPath` and the audio stream of `audioPath`
 * into one file, packets unchanged.
 */
export async function muxStreamCopy(opts: {
  videoPath: string;
  audioPath: string;
  outStem: string;
  container: string;
  signal?: AbortSignal;
}): Promise<{ outPath: string; container: CopyContainer; video: string; audio: string | null }> {
  const { signal } = opts;
  const sameFile = opts.videoPath === opts.audioPath;
  const video = (await streamCodecs(opts.videoPath, signal)).video;
  if (!video) throw new Error(`${opts.videoPath} has no video stream`);
  const audio = (await streamCodecs(opts.audioPath, signal)).audio;
  if (!audio && !sameFile) throw new Error(`${opts.audioPath} has no audio stream`);
  const requested = opts.container.trim().toLowerCase().replace(/^\./, "");
  const container =
    requested === "" || requested === "auto" ? copyContainerFor(video, audio) : requested;
  if (!isCopyContainer(container)) {
    throw new Error(
      `Cannot write container "${opts.container}": use auto, mp4, mov, webm or mkv`
    );
  }
  const pair = audio ? `${video} video with ${audio} audio` : `${video} video`;
  if (!holds(container, video, audio)) {
    throw new Error(
      `Cannot stream-copy ${pair} into ${container} without re-encoding. ` +
        `Use container auto or mkv.`
    );
  }
  const outPath = `${opts.outStem}.${container}`;
  try {
    await transformMedia({
      inputs: [{ filePath: opts.videoPath }, { filePath: opts.audioPath }],
      outPath,
      video: { copy: 0 },
      audio: { copy: 1, optional: sameFile },
      signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(
      `Could not stream-copy ${pair} into ${container}: ` +
        `${error instanceof Error ? error.message : String(error)}`
    );
  }
  return { outPath, container, video, audio };
}
