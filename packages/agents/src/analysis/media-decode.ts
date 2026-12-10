/**
 * Reading media into numbers: PCM out of an audio track, RGBA frames out of a
 * video track, and the container's own metadata.
 *
 * Pure-JS Mediabunny reads container metadata without needing codecs. Audio
 * PCM and video RGBA decoding route through `@nodetool-ai/runtime/media`
 * (ffmpeg) on Node and Mediabunny's WebCodecs sinks in browsers.
 *
 * Every entry point takes a duration cap or frame budget, because the caller
 * is a model that will happily hand a two-hour master to a tool it thinks is
 * cheap. Truncation is reported, never silent.
 */

import { importNodeBuiltin, IS_NODE } from "@nodetool-ai/config";
import { AudioSampleSink, VideoSampleSink, type Input } from "mediabunny";
import { inputFrom } from "./mediabunny-runtime.js";

/** Decoded audio: interleaved float PCM plus how to read it. */
export interface DecodedAudio {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly channels: number;
  /** Seconds actually decoded, which is `trackDuration` unless truncated. */
  readonly duration: number;
  /** The track's full duration, whether or not all of it was decoded. */
  readonly trackDuration: number;
  readonly codec: string;
  readonly truncated: boolean;
}

/** What the container says about itself, before anything is decoded. */
export interface ContainerInfo {
  readonly format: string;
  readonly duration: number;
  readonly sizeBytes: number;
  readonly video: {
    readonly codec: string;
    readonly width: number;
    readonly height: number;
    readonly rotation: number;
    readonly frameRate: number | null;
    readonly languageCode: string | null;
  } | null;
  readonly audio: {
    readonly codec: string;
    readonly channels: number;
    readonly sampleRate: number;
    readonly languageCode: string | null;
  } | null;
}

/** One decoded video frame, in RGBA. */
export interface DecodedFrame {
  readonly time: number;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** Frames a single analysis pass will decode, whatever the caller asks for. */
export const MAX_SAMPLED_FRAMES = 1200;

/** Seconds of audio a single analysis pass will decode. */
export const MAX_AUDIO_SECONDS = 3600;

function asciiAt(bytes: Uint8Array, start: number, length: number): string {
  let result = "";
  for (let index = start; index < start + length; index += 1) {
    result += String.fromCharCode(bytes[index] ?? 0);
  }
  return result;
}

function extensionForBytes(bytes: Uint8Array): string {
  if (bytes.length >= 12) {
    if (asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WAVE") {
      return ".wav";
    }
    if (asciiAt(bytes, 4, 4) === "ftyp") {
      return ".mp4";
    }
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return ".mkv";
  }
  if (bytes.length >= 4 && asciiAt(bytes, 0, 4) === "OggS") {
    return ".ogg";
  }
  if (bytes.length >= 4 && asciiAt(bytes, 0, 4) === "fLaC") {
    return ".flac";
  }
  if (
    (bytes.length >= 3 && asciiAt(bytes, 0, 3) === "ID3") ||
    (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
  ) {
    return ".mp3";
  }
  return ".bin";
}

/** Stage bytes in a temporary file for Node media helpers and always remove it. */
async function withTempMediaFile<T>(
  bytes: Uint8Array,
  body: (filePath: string) => Promise<T>
): Promise<T> {
  const [fs, os, path] = await Promise.all([
    importNodeBuiltin<typeof import("node:fs/promises")>("node:fs/promises"),
    importNodeBuiltin<typeof import("node:os")>("node:os"),
    importNodeBuiltin<typeof import("node:path")>("node:path")
  ]);
  if (!fs || !os || !path) {
    throw new Error("Node filesystem builtins are unavailable");
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nodetool-decode-"));
  const filePath = path.join(dir, `input${extensionForBytes(bytes)}`);
  try {
    await fs.writeFile(filePath, bytes);
    return await body(filePath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Run `body` against an opened pure-JS Mediabunny input and always dispose it. */
async function withInput<T>(
  bytes: Uint8Array,
  body: (input: Input) => Promise<T>
): Promise<T> {
  const input = inputFrom(bytes);
  try {
    return await body(input);
  } finally {
    input.dispose();
  }
}

/** Read the container's tracks and durations without decoding any media. */
export async function probeContainer(
  bytes: Uint8Array
): Promise<ContainerInfo> {
  return withInput(bytes, async (input) => {
    const [format, duration, videoTrack, audioTrack] = await Promise.all([
      input.getFormat(),
      input.computeDuration(),
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack()
    ]);
    const video = videoTrack
      ? await (async () => {
          const [width, height, rotation, codec, stats] = await Promise.all([
            videoTrack.getDisplayWidth(),
            videoTrack.getDisplayHeight(),
            videoTrack.getRotation(),
            videoTrack.getCodec(),
            // The frame rate is not in every container's headers; Mediabunny
            // derives it from the packet timestamps, which costs an index
            // build but is the only honest answer for WebM and fragmented MP4.
            videoTrack.computePacketStats(200).catch(() => null)
          ]);
          return {
            codec: codec ?? "",
            width,
            height,
            rotation,
            frameRate: stats?.averagePacketRate ?? null,
            languageCode: videoTrack.languageCode ?? null
          };
        })()
      : null;
    const audio = audioTrack
      ? await (async () => {
          const [channels, sampleRate, codec] = await Promise.all([
            audioTrack.getNumberOfChannels(),
            audioTrack.getSampleRate(),
            audioTrack.getCodec()
          ]);
          return {
            codec: codec ?? "",
            channels,
            sampleRate,
            languageCode: audioTrack.languageCode ?? null
          };
        })()
      : null;
    return {
      format: format.name,
      duration,
      sizeBytes: bytes.length,
      video,
      audio
    };
  });
}

/**
 * Decode a file's primary audio track to interleaved float PCM.
 *
 * Both a bare audio file and the audio track of a video work — a caller
 * analysing a clip's soundtrack does not have to demux it first. Decoding
 * stops at `maxSeconds` and says so in `truncated`, so a long file answers
 * about its opening rather than exhausting memory.
 */
export async function decodeAudio(
  bytes: Uint8Array,
  maxSeconds = MAX_AUDIO_SECONDS,
  signal?: AbortSignal
): Promise<DecodedAudio | null> {
  signal?.throwIfAborted();
  if (IS_NODE) {
    const meta = await withInput(bytes, async (input) => {
      const track = await input.getPrimaryAudioTrack();
      if (!track) return null;
      const [sampleRate, channels, codec, trackDuration] = await Promise.all([
        track.getSampleRate(),
        track.getNumberOfChannels(),
        track.getCodec(),
        track.computeDuration()
      ]);
      return { sampleRate, channels, codec: codec ?? "", trackDuration };
    });
    if (!meta) return null;
    signal?.throwIfAborted();
    const limit = Math.max(0, Math.min(maxSeconds, MAX_AUDIO_SECONDS));
    const maxFrames = Math.ceil(limit * meta.sampleRate);
    return withTempMediaFile(bytes, async (filePath) => {
      const { decodeAudioChunks } = await import(
        /* webpackIgnore: true */ /* turbopackIgnore: true */ "@nodetool-ai/runtime/media"
      );
      const chunks: Float32Array[] = [];
      let frames = 0;
      let truncated = false;
      for await (const chunk of decodeAudioChunks(filePath, {
        sampleRate: meta.sampleRate,
        channels: meta.channels,
        maxSeconds: limit > 0 ? limit + 0.25 : 0.01,
        signal
      })) {
        signal?.throwIfAborted();
        const chunkChannels = chunk.channels || meta.channels;
        const chunkFrames = Math.floor(chunk.samples.length / chunkChannels);
        const wanted = Math.min(chunkFrames, maxFrames - frames);
        if (wanted <= 0) {
          truncated = true;
          break;
        }
        chunks.push(
          wanted === chunkFrames
            ? chunk.samples
            : chunk.samples.subarray(0, wanted * chunkChannels)
        );
        frames += wanted;
        if (frames >= maxFrames) {
          truncated = true;
          break;
        }
      }
      const samples = new Float32Array(
        chunks.reduce((sum, chunk) => sum + chunk.length, 0)
      );
      let offset = 0;
      for (const chunk of chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
      }
      return {
        samples,
        sampleRate: meta.sampleRate,
        channels: meta.channels,
        duration: meta.sampleRate > 0 ? frames / meta.sampleRate : 0,
        trackDuration: meta.trackDuration,
        codec: meta.codec,
        truncated
      };
    });
  }

  return withInput(bytes, async (input) => {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    const [sampleRate, channels, codec, trackDuration] = await Promise.all([
      track.getSampleRate(),
      track.getNumberOfChannels(),
      track.getCodec(),
      track.computeDuration()
    ]);
    const limit = Math.min(maxSeconds, MAX_AUDIO_SECONDS);
    const chunks: Float32Array[] = [];
    let frames = 0;
    let truncated = false;
    const maxFrames = Math.ceil(limit * sampleRate);
    for await (const sample of new AudioSampleSink(track).samples()) {
      signal?.throwIfAborted();
      try {
        const wanted = Math.min(sample.numberOfFrames, maxFrames - frames);
        if (wanted <= 0) {
          truncated = true;
          break;
        }
        const buffer = new Float32Array(
          sample.numberOfFrames * sample.numberOfChannels
        );
        sample.copyTo(buffer, { planeIndex: 0, format: "f32" });
        chunks.push(
          wanted === sample.numberOfFrames
            ? buffer
            : buffer.subarray(0, wanted * sample.numberOfChannels)
        );
        frames += wanted;
      } finally {
        sample.close();
      }
      if (frames >= maxFrames) {
        truncated = true;
        break;
      }
    }
    const samples = new Float32Array(
      chunks.reduce((sum, chunk) => sum + chunk.length, 0)
    );
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    return {
      samples,
      sampleRate,
      channels,
      duration: sampleRate > 0 ? frames / sampleRate : 0,
      trackDuration,
      codec: codec ?? "",
      truncated
    };
  });
}

/**
 * The primary audio track as mono samples (channels averaged), or null without
 * audio. `range` (seconds) decodes only that span, and `startSec` reports where
 * `samples[0]` sits in the source. Channels are averaged chunk by chunk, so
 * the interleaved buffer never exists whole. `truncated` is true when the
 * span ran past `maxSeconds`.
 */
export async function decodeMonoAudio(
  bytes: Uint8Array,
  maxSeconds = MAX_AUDIO_SECONDS,
  range?: { startSec: number; endSec: number },
  signal?: AbortSignal
): Promise<{
  samples: Float32Array;
  sampleRate: number;
  startSec: number;
  truncated: boolean;
} | null> {
  signal?.throwIfAborted();
  if (IS_NODE) {
    const meta = await withInput(bytes, async (input) => {
      const track = await input.getPrimaryAudioTrack();
      if (!track) return null;
      const [sampleRate, channels] = await Promise.all([
        track.getSampleRate(),
        track.getNumberOfChannels()
      ]);
      return { sampleRate, channels };
    });
    if (!meta) return null;
    signal?.throwIfAborted();
    const limit = Math.max(0, Math.min(maxSeconds, MAX_AUDIO_SECONDS));
    const maxFrames = Math.ceil(limit * meta.sampleRate);
    const rangeStart = range ? Math.max(0, range.startSec) : 0;
    const rangeEnd = range ? Math.max(rangeStart, range.endSec) : undefined;
    const filter = range
      ? `atrim=start=${rangeStart}:end=${rangeEnd},asetpts=PTS-STARTPTS`
      : undefined;
    return withTempMediaFile(bytes, async (filePath) => {
      const { decodeAudioChunks } = await import(
        /* webpackIgnore: true */ /* turbopackIgnore: true */ "@nodetool-ai/runtime/media"
      );
      const chunks: Float32Array[] = [];
      let frames = 0;
      let truncated = false;
      for await (const chunk of decodeAudioChunks(filePath, {
        sampleRate: meta.sampleRate,
        channels: meta.channels,
        filter,
        maxSeconds: limit > 0 ? limit + 0.25 : 0.01,
        signal
      })) {
        signal?.throwIfAborted();
        const chunkChannels = chunk.channels || meta.channels;
        const chunkFrames = Math.floor(chunk.samples.length / chunkChannels);
        const wanted = Math.min(chunkFrames, maxFrames - frames);
        if (wanted <= 0) {
          truncated = true;
          break;
        }
        const mono = new Float32Array(wanted);
        for (let i = 0; i < wanted; i += 1) {
          let sum = 0;
          for (let c = 0; c < chunkChannels; c += 1) {
            sum += chunk.samples[i * chunkChannels + c] ?? 0;
          }
          mono[i] = sum / chunkChannels;
        }
        chunks.push(mono);
        frames += wanted;
        if (frames >= maxFrames) {
          truncated = true;
          break;
        }
      }
      if (frames === 0) return null;
      const samples = new Float32Array(frames);
      let offset = 0;
      for (const chunk of chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
      }
      return {
        samples,
        sampleRate: meta.sampleRate,
        startSec: rangeStart,
        truncated
      };
    });
  }

  return withInput(bytes, async (input) => {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    const sampleRate = await track.getSampleRate();
    const limit = Math.min(maxSeconds, MAX_AUDIO_SECONDS);
    const maxFrames = Math.ceil(limit * sampleRate);
    const chunks: Float32Array[] = [];
    let frames = 0;
    let truncated = false;
    let startSec = range ? Math.max(0, range.startSec) : 0;
    let first = true;
    const sink = new AudioSampleSink(track);
    const stream = range
      ? sink.samples(Math.max(0, range.startSec), range.endSec)
      : sink.samples();
    for await (const sample of stream) {
      signal?.throwIfAborted();
      try {
        if (first) {
          startSec = Math.max(0, sample.timestamp);
          first = false;
        }
        const wanted = Math.min(sample.numberOfFrames, maxFrames - frames);
        if (wanted <= 0) {
          truncated = true;
          break;
        }
        const channels = sample.numberOfChannels;
        const buffer = new Float32Array(sample.numberOfFrames * channels);
        sample.copyTo(buffer, { planeIndex: 0, format: "f32" });
        const mono = new Float32Array(wanted);
        for (let i = 0; i < wanted; i++) {
          let sum = 0;
          for (let c = 0; c < channels; c++) sum += buffer[i * channels + c];
          mono[i] = sum / channels;
        }
        chunks.push(mono);
        frames += wanted;
      } finally {
        sample.close();
      }
      if (frames >= maxFrames) {
        truncated = true;
        break;
      }
    }
    if (frames === 0) return null;
    const samples = new Float32Array(frames);
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    return { samples, sampleRate, startSec, truncated };
  });
}

/** The bounded decode schedule, distinct from response series decimation. */
export interface VideoSamplingPlan {
  readonly requestedFps: number;
  readonly effectiveFps: number;
  readonly requestedFrames: number;
  readonly maxFrames: number;
  readonly budgetLimited: boolean;
  readonly timestamps: readonly number[];
}

/** Spread a bounded frame budget across the entire duration. */
export function videoSamplingPlan(
  duration: number,
  sampleFps: number,
  maxFrames = MAX_SAMPLED_FRAMES
): VideoSamplingPlan {
  const requestedFrames =
    duration > 0 && sampleFps > 0
      ? Math.max(1, Math.floor(duration * sampleFps))
      : 1;
  const budget = Math.max(1, Math.floor(maxFrames));
  const count = Math.min(requestedFrames, budget);
  const step = duration > 0 ? duration / count : 0;
  return {
    requestedFps: sampleFps,
    effectiveFps: duration > 0 ? count / duration : 0,
    requestedFrames,
    maxFrames: budget,
    budgetLimited: requestedFrames > count,
    timestamps: Array.from({ length: count }, (_unused, index) => index * step)
  };
}

/** Largest uncovered interval, including missing frames and clip boundaries. */
export function maximumVideoSamplingGap(
  duration: number,
  decodedTimes: readonly number[]
): number | null {
  if (decodedTimes.length === 0) {
    return null;
  }
  const times = [...decodedTimes].sort((a, b) => a - b);
  let previous = 0;
  let gap = 0;
  for (const time of times) {
    const bounded = Math.max(0, Math.min(duration, time));
    gap = Math.max(gap, bounded - previous);
    previous = bounded;
  }
  return Math.max(gap, duration - previous);
}

/** Detect an evenly-spaced increasing timestamp grid suitable for a single fps pass. */
function uniformGrid(
  timestamps: readonly number[]
): { start: number; step: number } | null {
  if (timestamps.length <= 12) return null;
  const start = timestamps[0];
  const second = timestamps[1];
  if (
    start === undefined ||
    second === undefined ||
    !Number.isFinite(start) ||
    !Number.isFinite(second) ||
    start < 0
  ) {
    return null;
  }
  const step = second - start;
  if (!(step > 0)) return null;
  const tolerance = Math.max(1e-4, step * 1e-3);
  for (let index = 2; index < timestamps.length; index += 1) {
    const value = timestamps[index];
    if (value === undefined || !Number.isFinite(value)) return null;
    if (Math.abs(value - (start + index * step)) > tolerance) return null;
  }
  return { start, step };
}

/**
 * Decode the video track at the given timestamps, handing each frame to
 * `onFrame` and closing it immediately after.
 *
 * The frame is *not* retained: at 1080p a single RGBA frame is 8 MB, so
 * holding a few hundred of them to return as an array is the difference
 * between analysing a clip and running the host out of memory. The caller
 * reduces each frame to numbers as it arrives.
 *
 * Returns the number of frames that actually decoded — fewer than the
 * timestamps asked for when the track ends early or a timestamp lands before
 * the first frame.
 */
export async function forEachVideoFrame(
  bytes: Uint8Array,
  timestamps: readonly number[],
  onFrame: (frame: DecodedFrame) => void | Promise<void>,
  signal?: AbortSignal
): Promise<number> {
  signal?.throwIfAborted();
  if (timestamps.length === 0) return 0;

  if (IS_NODE) {
    const hasVideo = await withInput(bytes, async (input) => {
      return (await input.getPrimaryVideoTrack()) !== null;
    });
    if (!hasVideo) return 0;
    signal?.throwIfAborted();
    return withTempMediaFile(bytes, async (filePath) => {
      const { openRgbaFrameReader } = await import(
        /* webpackIgnore: true */ /* turbopackIgnore: true */ "@nodetool-ai/runtime/media"
      );
      let decoded = 0;
      const grid = uniformGrid(timestamps);
      if (grid && 1 / grid.step >= 1e-6) {
        const fps = (1 / grid.step).toFixed(6);
        const reader = await openRgbaFrameReader({
          filePath,
          filter: `fps=fps=${fps}:start_time=0,format=rgba`,
          seekSec: grid.start > 0 ? grid.start : undefined,
          readAhead: 2,
          signal
        });
        if (!reader) return 0;
        try {
          for (let index = 0; index < timestamps.length; index += 1) {
            signal?.throwIfAborted();
            const frame = await reader.next();
            if (!frame) break;
            if (frame.width < 1 || frame.height < 1) continue;
            await onFrame({
              time: timestamps[index]!,
              width: frame.width,
              height: frame.height,
              rgba: frame.rgba
            });
            decoded += 1;
          }
        } finally {
          await reader.close();
        }
        return decoded;
      }

      for (const rawTime of timestamps) {
        signal?.throwIfAborted();
        const time = Math.max(0, rawTime);
        const reader = await openRgbaFrameReader({
          filePath,
          filter: "format=rgba",
          seekSec: time,
          readAhead: 1,
          signal
        });
        if (!reader) break;
        try {
          const frame = await reader.next();
          if (!frame || frame.width < 1 || frame.height < 1) continue;
          const frameTime =
            Number.isFinite(frame.ptsSec) && frame.ptsSec >= 0
              ? time + frame.ptsSec
              : time;
          await onFrame({
            time: frameTime,
            width: frame.width,
            height: frame.height,
            rgba: frame.rgba
          });
          decoded += 1;
        } finally {
          await reader.close();
        }
      }
      return decoded;
    });
  }

  return withInput(bytes, async (input) => {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return 0;
    let decoded = 0;
    const sink = new VideoSampleSink(track);
    for await (const sample of sink.samplesAtTimestamps(timestamps)) {
      signal?.throwIfAborted();
      if (!sample) continue;
      try {
        const width = sample.displayWidth;
        const height = sample.displayHeight;
        if (width < 1 || height < 1) continue;
        const rgba = new Uint8Array(width * height * 4);
        await sample.copyTo(rgba, { format: "RGBA" });
        await onFrame({ time: sample.timestamp, width, height, rgba });
        decoded += 1;
      } finally {
        sample.close();
      }
    }
    return decoded;
  });
}
