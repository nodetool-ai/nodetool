/**
 * Test media helpers: generate inputs from libavfilter sources (`testsrc2`,
 * `color`, `sine`, `anullsrc`) or from RGBA frames, and measure outputs
 * (duration, size, frame times, pixels, PCM loudness, stream format tags).
 */

import { ALL_FORMATS, EncodedPacketSink, FilePathSource, Input } from "mediabunny";

import { decodeAudioToPcm, type PcmAudio } from "./audio.js";
import {
  colorSetparamsFilter,
  muxerFormatFor,
  muxerOptionCliArgs,
  probeWithFfmpegStderr,
  resolveAudioEncoder,
  resolveVideoEncoder,
  runFfmpeg,
  videoEncoderCliArgs
} from "./ffmpeg.js";
import { packetTimes, probeMedia, type MediaProbe } from "./probe.js";
import { openRgbaFrameReader, openVideoFrameEncoder, type VideoEncoderSpec } from "./rgba.js";

/** One generated stream: a lavfi source graph and how to encode it. */
export interface GeneratedStream {
  /**
   * A lavfi source with its own length, e.g.
   * `testsrc2=size=64x48:rate=24:duration=2` or `sine=frequency=440:duration=2`.
   */
  source: string;
  /** Encoder name. Defaults to `libx264` for video and `aac` for audio. */
  codec?: string;
  /** Video pixel format. Defaults to `yuv420p`. */
  pixelFormat?: string;
  /** Filters between the source and the encoder. */
  filter?: string;
  /** Encoder AVOptions, e.g. `{ g: "12", bf: "2", colorspace: "bt709" }`. */
  options?: Record<string, string>;
}

/**
 * Write a file holding the given streams:
 * `ffmpeg -f lavfi -i <video> -f lavfi -i <audio> <encoder args> out`.
 */
export async function generateMedia(opts: {
  outPath: string;
  video?: GeneratedStream;
  audio?: GeneratedStream;
  /** Muxer AVOptions, e.g. `{ movflags: "+faststart" }`. */
  muxerOptions?: Record<string, string>;
}): Promise<void> {
  if (!opts.video && !opts.audio) throw new Error("Give a video or an audio stream");
  const format = muxerFormatFor(opts.outPath);

  const args: string[] = ["-hide_banner", "-loglevel", "error", "-y"];
  if (opts.video) {
    args.push("-f", "lavfi", "-i", opts.video.source);
  }
  if (opts.audio) {
    args.push("-f", "lavfi", "-i", opts.audio.source);
  }

  if (opts.video) {
    const resolved = await resolveVideoEncoder(
      opts.video.codec ?? "libx264",
      opts.video.options
    );
    const vfChain = [opts.video.filter, colorSetparamsFilter(resolved.options)]
      .filter(Boolean)
      .join(",");
    args.push("-map", "0:v:0", "-fps_mode", "passthrough");
    if (vfChain) {
      args.push("-vf", vfChain);
    }
    args.push(...videoEncoderCliArgs(resolved, opts.video.pixelFormat ?? "yuv420p"));
  }

  if (opts.audio) {
    const audioCodec = await resolveAudioEncoder(opts.audio.codec ?? "aac");
    const audioIdx = opts.video ? 1 : 0;
    args.push("-map", `${audioIdx}:a:0`);
    if (opts.audio.filter) {
      args.push("-af", opts.audio.filter);
    }
    args.push("-c:a", audioCodec);
    if (opts.audio.options) {
      for (const [key, value] of Object.entries(opts.audio.options)) {
        args.push(key === "b" ? "-b:a" : `-${key}`, value);
      }
    }
  }

  args.push(...muxerOptionCliArgs(opts.muxerOptions), "-f", format, opts.outPath);
  await runFfmpeg(args);
}

/**
 * Encode frames produced by `frameAt` (packed RGBA8) at `fps`. Defaults to
 * lossless FFV1 so a test reads back exactly what it wrote.
 */
export async function writeRgbaVideo(opts: {
  outPath: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  frameAt: (index: number) => Uint8Array;
  spec?: VideoEncoderSpec;
}): Promise<void> {
  const encoder = await openVideoFrameEncoder({
    outPath: opts.outPath,
    fps: opts.fps,
    input: "rgba",
    width: opts.width,
    height: opts.height,
    spec: opts.spec ?? { codec: "ffv1", pixelFormat: "bgra", options: { level: "3" } }
  });
  try {
    for (let index = 0; index < opts.frames; index++) {
      await encoder.write(opts.frameAt(index));
    }
    await encoder.finish();
  } catch (error) {
    await encoder.abort();
    throw error;
  }
}

/** A solid RGBA frame. */
export function solidRgba(
  width: number,
  height: number,
  [r, g, b, a]: readonly [number, number, number, number]
): Uint8Array {
  const frame = new Uint8Array(width * height * 4);
  for (let i = 0; i < frame.length; i += 4) {
    frame[i] = r;
    frame[i + 1] = g;
    frame[i + 2] = b;
    frame[i + 3] = a;
  }
  return frame;
}

/** Write 16-bit PCM WAV bytes for interleaved float `samples`. */
export function encodeWav(samples: Float32Array, sampleRate: number, channels: number): Uint8Array {
  const data = samples.length * 2;
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + data, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return bytes;
}

/** Interleaved samples of a sine, or silence at `amplitude: 0`. */
export function sineSamples(opts: {
  sampleRate: number;
  channels: number;
  durationSec: number;
  frequency: number;
  amplitude?: number;
}): Float32Array {
  const frames = Math.round(opts.sampleRate * opts.durationSec);
  const amplitude = opts.amplitude ?? 0.5;
  const samples = new Float32Array(frames * opts.channels);
  for (let i = 0; i < frames; i++) {
    const value = amplitude * Math.sin((2 * Math.PI * opts.frequency * i) / opts.sampleRate);
    for (let c = 0; c < opts.channels; c++) samples[i * opts.channels + c] = value;
  }
  return samples;
}

/** What a test asks of an output file. */
export interface MediaReport extends MediaProbe {
  /** Video packet times in seconds, sorted. Empty without video. */
  frameTimes: number[];
}

/** Probe `filePath` and list its video frame times. */
export async function inspectMedia(filePath: string): Promise<MediaReport> {
  const probe = await probeMedia(filePath, { frameRatePackets: Number.POSITIVE_INFINITY });
  const times = probe.video ? ((await packetTimes(filePath)) ?? []) : [];
  return { ...probe, frameTimes: [...times].sort((a, b) => a - b) };
}

/**
 * Every video packet's presentation time (seconds, rounded to the
 * microsecond as ffprobe prints `pts_time`) and keyframe flag, in
 * presentation order.
 */
export async function videoPacketInfo(
  filePath: string
): Promise<Array<{ pts: number; key: boolean }>> {
  const input = new Input({ source: new FilePathSource(filePath), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return [];
    const packets: Array<{ pts: number; key: boolean }> = [];
    for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, {
      metadataOnly: true
    })) {
      packets.push({ pts: Math.round(packet.timestamp * 1e6) / 1e6, key: packet.type === "key" });
    }
    return packets.sort((a, b) => a.pts - b.pts);
  } finally {
    input.dispose();
  }
}

/** Every video frame of `filePath` as RGBA at `width`x`height`, in order. */
export async function readRgbaFrames(
  filePath: string,
  size: { width: number; height: number }
): Promise<Uint8Array[]> {
  const reader = await openRgbaFrameReader({
    filePath,
    filter: `scale=${size.width}:${size.height}:flags=accurate_rnd+full_chroma_int,format=rgba`
  });
  if (!reader) return [];
  const frames: Uint8Array[] = [];
  try {
    for (let frame = await reader.next(); frame; frame = await reader.next()) {
      frames.push(frame.rgba);
    }
  } finally {
    await reader.close();
  }
  return frames;
}

/** Mean of each RGBA channel over a frame. */
export function meanRgba(rgba: Uint8Array): [number, number, number, number] {
  const sums = [0, 0, 0, 0];
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 4; c++) sums[c] += rgba[i + c] ?? 0;
  }
  const pixels = Math.max(1, rgba.length / 4);
  return [sums[0] / pixels, sums[1] / pixels, sums[2] / pixels, sums[3] / pixels];
}

/** `filePath`'s audio as interleaved float PCM. */
export function readPcm(
  filePath: string,
  options: { sampleRate: number; channels?: number }
): Promise<PcmAudio> {
  return decodeAudioToPcm(filePath, options);
}

/** RMS of `audio` between two times, over every channel. */
export function rmsBetween(audio: PcmAudio, startSec: number, endSec: number): number {
  const first = Math.max(0, Math.floor(startSec * audio.sampleRate)) * audio.channels;
  const last = Math.min(
    audio.samples.length,
    Math.floor(endSec * audio.sampleRate) * audio.channels
  );
  if (last <= first) return 0;
  let sum = 0;
  for (let i = first; i < last; i++) sum += (audio.samples[i] ?? 0) ** 2;
  return Math.sqrt(sum / (last - first));
}

/** What ffprobe's `-show_streams` printed for a video stream, by its names. */
export interface VideoStreamFormat {
  /** `h264`, `vp9`, `prores`. */
  codec: string;
  /** `yuv420p`, `yuva420p`, `yuv422p10le`. */
  pixelFormat: string;
  colorSpace: string;
  colorPrimaries: string;
  colorTransfer: string;
  colorRange: string;
  /** Stream tags, e.g. Matroska's `alpha_mode`. */
  tags: Record<string, string>;
}

const FIELD_ORDER_TOKENS = new Set([
  "progressive",
  "top first",
  "bottom first",
  "top coded first",
  "bottom coded first",
  "tt",
  "bb",
  "tb",
  "bt"
]);

/** The first video stream's codec, pixel format and tags, or null without one. */
export async function videoStreamFormat(filePath: string): Promise<VideoStreamFormat | null> {
  const stderr = await probeWithFfmpegStderr(filePath);
  const lines = stderr.split(/\r?\n/);
  const streamIdx = lines.findIndex((line) => /Stream #\d+:\d+[^:]*:\s*Video:/.test(line));
  if (streamIdx < 0) return null;

  const line = lines[streamIdx]!;
  const afterVideo = line.split(/Video:\s*/)[1] ?? "";
  const codecMatch = /^([a-zA-Z0-9_]+)/.exec(afterVideo);
  const codec = codecMatch?.[1] ?? "";

  // Split top-level comma-separated fields (ignoring commas inside parentheses).
  const fields: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < afterVideo.length; i++) {
    const ch = afterVideo[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      fields.push(afterVideo.slice(start, i).trim());
      start = i + 1;
    }
  }
  fields.push(afterVideo.slice(start).trim());

  const pixField = fields[1] ?? "";
  const pixMatch = /^([a-zA-Z0-9_]+)(?:\(([^)]*)\))?/.exec(pixField);
  const pixelFormat = pixMatch?.[1] ?? "";
  let colorRange = "unknown";
  let colorSpace = "unknown";
  let colorPrimaries = "unknown";
  let colorTransfer = "unknown";

  if (pixMatch?.[2]) {
    for (const rawToken of pixMatch[2].split(",")) {
      const token = rawToken.trim();
      if (!token) continue;
      if (token === "tv" || token === "pc") {
        colorRange = token;
      } else if (token.includes("/")) {
        const parts = token.split("/");
        if (parts[0]) colorSpace = parts[0];
        if (parts[1]) colorPrimaries = parts[1];
        if (parts[2]) colorTransfer = parts[2];
      } else if (!FIELD_ORDER_TOKENS.has(token) && !token.includes(" ")) {
        colorSpace = token;
        colorPrimaries = token;
        colorTransfer = token;
      }
    }
  }

  const tags: Record<string, string> = {};
  let inMetadata = false;
  for (let i = streamIdx + 1; i < lines.length; i++) {
    const cur = lines[i]!;
    if (/^\s*Stream #/.test(cur) || /^\S/.test(cur)) break;
    if (/^\s+Metadata:\s*$/.test(cur)) {
      inMetadata = true;
      continue;
    }
    if (inMetadata) {
      const tagMatch = /^\s+([^:]+?)\s*:\s*(.*)$/.exec(cur);
      if (tagMatch?.[1]) {
        tags[tagMatch[1].trim()] = tagMatch[2]?.trim() ?? "";
      } else {
        inMetadata = false;
      }
    }
  }

  if (
    colorRange === "unknown" ||
    colorSpace === "unknown" ||
    colorPrimaries === "unknown" ||
    colorTransfer === "unknown"
  ) {
    // FFmpeg 6/7 decoders like proresdec2 populate color_range only on decoded
    // frames rather than AVCodecContext, so stream-level `-i` prints no range.
    const { stderr: frameStderr } = await runFfmpeg(
      [
        "-hide_banner",
        "-i",
        filePath,
        "-map",
        "0:v:0",
        "-vf",
        "showinfo",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-"
      ],
      { ignoreExitCode: true }
    );
    const frameMatch =
      /\bcolor_range:(\S+)\s+color_space:(\S+)\s+color_primaries:(\S+)\s+color_trc:(\S+)/.exec(
        frameStderr
      );
    if (frameMatch) {
      if (colorRange === "unknown" && frameMatch[1] && frameMatch[1] !== "unknown") {
        colorRange = frameMatch[1];
      }
      if (colorSpace === "unknown" && frameMatch[2] && frameMatch[2] !== "unknown") {
        colorSpace = frameMatch[2];
      }
      if (colorPrimaries === "unknown" && frameMatch[3] && frameMatch[3] !== "unknown") {
        colorPrimaries = frameMatch[3];
      }
      if (colorTransfer === "unknown" && frameMatch[4] && frameMatch[4] !== "unknown") {
        colorTransfer = frameMatch[4];
      }
    }
  }

  return {
    codec,
    pixelFormat,
    colorSpace,
    colorPrimaries,
    colorTransfer,
    colorRange,
    tags
  };
}

/**
 * Every video frame of `filePath` as RGBA at `width`x`height`, decoded by the
 * named FFmpeg decoder rather than the default one (e.g. `libvpx-vp9` for VP9
 * alpha in WebM).
 */
export async function readRgbaFramesWith(
  filePath: string,
  decoderName: string,
  size: { width: number; height: number }
): Promise<Uint8Array[]> {
  const { stdout } = await runFfmpeg(
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-c:v",
      decoderName,
      "-i",
      filePath,
      "-vf",
      `scale=${size.width}:${size.height}:flags=accurate_rnd+full_chroma_int,format=rgba`,
      "-fps_mode",
      "passthrough",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "pipe:1"
    ],
    { collectStdout: true }
  );
  const frameBytes = size.width * size.height * 4;
  const frames: Uint8Array[] = [];
  for (let offset = 0; offset + frameBytes <= stdout.length; offset += frameBytes) {
    const copy = new Uint8Array(frameBytes);
    copy.set(stdout.subarray(offset, offset + frameBytes));
    frames.push(copy);
  }
  return frames;
}
