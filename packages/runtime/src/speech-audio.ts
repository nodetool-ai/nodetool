/**
 * The audio a transcription call uploads, encoded compactly and fast for the
 * provider.
 *
 * Providers cap uploads (25 MB at OpenAI and OpenRouter) and vary in container
 * support (for example OpenAI `input_audio` and Z.AI accept only WAV or MP3).
 *
 * When a codec backend is available (the shipped LGPL `ffmpeg` helper or the
 * optional native media module), audio and video inputs are always encoded to
 * 16 kHz mono 32 kbps MP3 (~240 KB/min, ~14.4 MB/hr) unless the input is
 * already compact 16 kHz mono MP3 under the upload limit. This makes uploads
 * dramatically smaller and faster while staying universally accepted.
 *
 * When no codec backend is present, Mediabunny falls back in pure JavaScript:
 * uncompressed audio becomes 16 kHz mono 16-bit WAV, and a video past the size
 * limit gives up its audio track without a decode.
 *
 * For long recordings whose encoded MP3 still exceeds the upload limit,
 * {@link transcribeSpeech} splits the source into time windows under the cap,
 * transcribes each window, and offsets every chunk timestamp back to source
 * time.
 */

import {
  ALL_FORMATS,
  BufferSource,
  BufferTarget,
  Conversion,
  FlacOutputFormat,
  Input,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  PCM_AUDIO_CODECS,
  WavOutputFormat,
  type AudioCodec,
  type ConversionAudioOptions,
  type OutputFormat
} from "mediabunny";

import { encodeAudioToMp3WithFfmpeg, hasFfmpeg } from "./ffmpeg-codecs.js";
import { abortError, throwIfAborted } from "./media/abort.js";
import { loadMediaModule } from "./media-loader.js";
import type { ASRResult, AudioChunk } from "./providers/types.js";

/** The sample rate speech models read. */
export const SPEECH_SAMPLE_RATE = 16_000;

/**
 * The largest upload {@link compactSpeechAudio} targets by default: under the
 * 25 MB cap of OpenAI and OpenRouter after OpenRouter's base64 adds a third.
 */
export const SPEECH_UPLOAD_LIMIT_BYTES = 18 * 1024 * 1024;

/** Target CBR bitrate for compact speech MP3 uploads (~240 KB/min). */
export const SPEECH_MP3_BITRATE_KBPS = 32;

/** Bytes per second at {@link SPEECH_MP3_BITRATE_KBPS}. */
const SPEECH_MP3_BYTES_PER_SEC = (SPEECH_MP3_BITRATE_KBPS * 1000) / 8;

/** Fallback Opus bitrate when only the native media module can encode. */
const SPEECH_OPUS_BITRATE = 24_000;

/** Minimum trailing chunk duration worth sending on its own. */
const MIN_WINDOW_DURATION_SEC = 0.05;

export interface SpeechAudio {
  bytes: Uint8Array;
  /**
   * - `unchanged`: `bytes` are the input.
   * - `pcm`: uncompressed audio rewritten as 16 kHz mono 16-bit WAV.
   * - `audio_track`: the audio track of a video, copied without a decode.
   * - `encoded`: the audio encoded as compact 16 kHz mono speech (MP3 via
   *   `libmp3lame`, or Opus in Ogg as a native-only fallback).
   */
  change: "unchanged" | "pcm" | "audio_track" | "encoded";
  /**
   * The source time of the first sample of `bytes`, in seconds. Add it to a
   * time in `bytes` to get the time in the source. A copied AAC track starts
   * with encoder priming, which its container no longer hides, so this is
   * negative by the length of the priming.
   */
  offsetSec: number;
}

export interface CompactSpeechOptions {
  /** Maximum upload size per request. Default {@link SPEECH_UPLOAD_LIMIT_BYTES}. */
  maxBytes?: number;
  signal?: AbortSignal;
}

interface Streams {
  codec: AudioCodec | null;
  sampleRate: number;
  channels: number;
  hasVideo: boolean;
  /** The first timestamp of the audio track, in seconds. */
  firstSec: number;
  /** Duration of the audio track in seconds, or 0 when unknown. */
  durationSec: number;
}

const PCM_CODECS: ReadonlySet<string> = new Set(PCM_AUDIO_CODECS);

/** The audio-only container a compressed track copies into. */
function audioContainerFor(codec: AudioCodec): OutputFormat | null {
  switch (codec) {
    case "aac":
      return new Mp4OutputFormat({ fastStart: "in-memory" });
    case "mp3":
      return new Mp3OutputFormat();
    case "opus":
    case "vorbis":
      return new OggOutputFormat();
    case "flac":
      return new FlacOutputFormat();
    default:
      return null;
  }
}

function openInput(source: Uint8Array): Input {
  return new Input({ source: new BufferSource(source), formats: ALL_FORMATS });
}

async function convert(
  source: Uint8Array,
  format: OutputFormat,
  audio: ConversionAudioOptions,
  trimStartSec: number | undefined,
  signal: AbortSignal | undefined
): Promise<Uint8Array> {
  const input = openInput(source);
  try {
    const target = new BufferTarget();
    const conversion = await Conversion.init({
      input,
      output: new Output({ format, target }),
      video: { discard: true },
      audio,
      trim: trimStartSec === undefined ? undefined : { start: trimStartSec },
      showWarnings: false
    });
    if (!conversion.isValid) {
      const reasons = conversion.discardedTracks.map((track) => track.reason).join(", ");
      throw new Error(`The audio cannot be converted${reasons ? `: ${reasons}` : ""}`);
    }
    const cancel = (): void => {
      void conversion.cancel();
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      await conversion.execute();
    } catch (error) {
      if (signal?.aborted) throw abortError(signal);
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
    if (!target.buffer) throw new Error("The conversion produced no file");
    return new Uint8Array(target.buffer);
  } finally {
    input.dispose();
  }
}

/** The streams of `source`, or null when Mediabunny does not read it. */
async function inspect(source: Uint8Array): Promise<Streams | null> {
  const input = openInput(source);
  try {
    let audio: Awaited<ReturnType<Input["getPrimaryAudioTrack"]>>;
    try {
      await input.getFormat();
      audio = await input.getPrimaryAudioTrack();
    } catch {
      return null;
    }
    if (!audio) throw new Error("The media has no audio track to transcribe");
    let durationSec = 0;
    try {
      const d = await audio.computeDuration();
      if (Number.isFinite(d) && d > 0) durationSec = d;
    } catch {
      // Duration is optional; chunking only runs when duration is known.
    }
    try {
      return {
        codec: audio.codec,
        sampleRate: audio.sampleRate,
        channels: audio.numberOfChannels,
        hasVideo: (await input.getPrimaryVideoTrack()) !== null,
        firstSec: await audio.getFirstTimestamp(),
        durationSec
      };
    } catch {
      return null;
    }
  } finally {
    input.dispose();
  }
}

/**
 * Encode `source` to compact 16 kHz mono speech audio, preferring fast MP3
 * via the LGPL `ffmpeg` helper, then falling back to the optional native media
 * module (MP3 or Opus). Returns `null` when neither backend is available.
 */
async function encodeCompactSpeech(
  source: Uint8Array,
  streams: Streams,
  signal: AbortSignal | undefined
): Promise<SpeechAudio | null> {
  const offsetSec = Math.max(streams.firstSec, 0);

  if (hasFfmpeg()) {
    try {
      const bytes = await encodeAudioToMp3WithFfmpeg(source, {
        sampleRate: SPEECH_SAMPLE_RATE,
        channels: 1,
        bitrateKbps: SPEECH_MP3_BITRATE_KBPS,
        signal
      });
      return { bytes, change: "encoded", offsetSec };
    } catch {
      if (signal?.aborted) throw abortError(signal);
      // Fall through to native media module or pure-JS fallback.
    }
  }

  try {
    const { ensureMediabunnyServer } = await loadMediaModule();
    ensureMediabunnyServer();
    // Mediabunny's MP3 muxer omits the LAME Xing encoder_delay tag (~69 ms
    // shift at 16 kHz), whereas Ogg/Opus preserves sample-accurate pre-skip.
    const bytes = await convert(
      source,
      new OggOutputFormat(),
      {
        codec: "opus",
        sampleRate: SPEECH_SAMPLE_RATE,
        numberOfChannels: 1,
        bitrate: SPEECH_OPUS_BITRATE,
        forceTranscode: true
      },
      undefined,
      signal
    );
    return { bytes, change: "encoded", offsetSec };
  } catch {
    if (signal?.aborted) throw abortError(signal);
    return null;
  }
}

/**
 * `source` made compact for transcription uploads.
 *
 * When a codec backend is available (`ffmpeg` helper or native media module),
 * audio and video inputs are always encoded to 16 kHz mono 32 kbps MP3 unless
 * the input is already compact 16 kHz mono MP3 within `maxBytes`.
 *
 * Without a codec backend, falls back to pure-JS Mediabunny: uncompressed
 * audio becomes 16 kHz mono 16-bit WAV, and a video past `maxBytes` gives up
 * its audio track without a decode.
 *
 * Throws when `source` is media without an audio track.
 */
export async function compactSpeechAudio(
  source: Uint8Array,
  options: CompactSpeechOptions = {}
): Promise<SpeechAudio> {
  const { signal } = options;
  const maxBytes = options.maxBytes ?? SPEECH_UPLOAD_LIMIT_BYTES;
  throwIfAborted(signal);
  const unchanged: SpeechAudio = { bytes: source, change: "unchanged", offsetSec: 0 };
  const streams = await inspect(source);
  if (!streams) return unchanged;

  const { codec } = streams;
  const alreadyCompactMp3 =
    !streams.hasVideo &&
    codec === "mp3" &&
    streams.channels === 1 &&
    streams.sampleRate <= SPEECH_SAMPLE_RATE &&
    source.length <= maxBytes;
  if (alreadyCompactMp3) return unchanged;

  // Always encode to fast, compact 16 kHz mono MP3 when codecs are available.
  const encoded = await encodeCompactSpeech(source, streams, signal);
  if (encoded) return encoded;

  // Pure-JS Mediabunny fallback when neither ffmpeg nor node-av is available.
  let result = unchanged;
  if (codec !== null && PCM_CODECS.has(codec)) {
    const compact =
      !streams.hasVideo &&
      codec === "pcm-s16" &&
      streams.channels === 1 &&
      streams.sampleRate <= SPEECH_SAMPLE_RATE;
    if (!compact) {
      const bytes = await convert(
        source,
        new WavOutputFormat(),
        {
          codec: "pcm-s16",
          sampleRate: Math.min(streams.sampleRate, SPEECH_SAMPLE_RATE),
          numberOfChannels: 1
        },
        undefined,
        signal
      );
      result = { bytes, change: "pcm", offsetSec: Math.max(streams.firstSec, 0) };
    }
  } else if (source.length <= maxBytes) {
    return unchanged;
  } else if (streams.hasVideo && codec !== null) {
    const container = audioContainerFor(codec);
    if (container) {
      // Trimmed at the first timestamp, the copy keeps every packet, priming included.
      const bytes = await convert(source, container, {}, streams.firstSec, signal);
      result = { bytes, change: "audio_track", offsetSec: streams.firstSec };
    }
  }
  return result;
}

/** A transcript of {@link transcribeSpeech}, timed as the source is. */
export interface SpeechTranscript {
  text: string;
  /** The recognizer's chunks, each `[start, end]` in seconds of the source, never negative. */
  chunks: AudioChunk[];
  /** What {@link compactSpeechAudio} did to the upload. */
  change: SpeechAudio["change"];
}

/**
 * Split `source` into MP3 windows that each fit under `maxBytes`, transcribe
 * each window in sequence, and merge the texts and source-relative chunk times.
 */
async function transcribeWindowed(
  source: Uint8Array,
  streams: Streams,
  maxBytes: number,
  bytesPerSec: number,
  recognize: (audio: Uint8Array) => Promise<ASRResult>,
  signal: AbortSignal | undefined
): Promise<SpeechTranscript> {
  const effectiveRate = Math.max(bytesPerSec, SPEECH_MP3_BYTES_PER_SEC);
  // Reserve 20% headroom for MP3 frame padding and ID3/Xing headers.
  const windowSec = Math.max(0.5, (maxBytes * 0.8) / effectiveRate);
  const baseOffset = Math.max(streams.firstSec, 0);

  const texts: string[] = [];
  const chunks: AudioChunk[] = [];
  for (let start = 0; start < streams.durationSec; start += windowSec) {
    throwIfAborted(signal);
    const duration = Math.min(windowSec, streams.durationSec - start);
    if (duration < MIN_WINDOW_DURATION_SEC) break;

    const windowBytes = await encodeAudioToMp3WithFfmpeg(source, {
      sampleRate: SPEECH_SAMPLE_RATE,
      channels: 1,
      bitrateKbps: SPEECH_MP3_BITRATE_KBPS,
      startSec: start,
      durationSec: duration,
      signal
    });
    const part = await recognize(windowBytes);
    const trimmed = (part.text ?? "").trim();
    if (trimmed) texts.push(trimmed);
    const offset = baseOffset + start;
    for (const chunk of part.chunks ?? []) {
      chunks.push({
        ...chunk,
        timestamp: [
          Math.max(0, chunk.timestamp[0] + offset),
          Math.max(0, chunk.timestamp[1] + offset)
        ]
      });
    }
  }

  return { text: texts.join(" "), chunks, change: "encoded" };
}

/**
 * Transcribe `source` using compact speech uploads and source-relative chunk
 * timestamps. Long recordings whose encoded MP3 exceeds `maxBytes` are split
 * into windows under the cap when `ffmpeg` is available and merged in order.
 * The tier 1 transcription command and the `transcribe_audio` capability both
 * call this, so every upload meets provider caps the same way.
 */
export async function transcribeSpeech(
  source: Uint8Array,
  recognize: (audio: Uint8Array) => Promise<ASRResult>,
  options: CompactSpeechOptions = {}
): Promise<SpeechTranscript> {
  const maxBytes = options.maxBytes ?? SPEECH_UPLOAD_LIMIT_BYTES;
  const { signal } = options;
  throwIfAborted(signal);

  // Fast path for very long media: avoid encoding the full file twice when we
  // already know a single 32 kbps MP3 will exceed maxBytes.
  const streams = await inspect(source);
  if (
    streams &&
    hasFfmpeg() &&
    streams.durationSec > 0 &&
    streams.durationSec * SPEECH_MP3_BYTES_PER_SEC > maxBytes * 0.95
  ) {
    return transcribeWindowed(
      source,
      streams,
      maxBytes,
      SPEECH_MP3_BYTES_PER_SEC,
      recognize,
      signal
    );
  }

  const speech = await compactSpeechAudio(source, options);
  if (
    speech.bytes.length > maxBytes &&
    streams &&
    hasFfmpeg() &&
    streams.durationSec > 0
  ) {
    const empiricalRate = speech.bytes.length / streams.durationSec;
    return transcribeWindowed(
      source,
      streams,
      maxBytes,
      empiricalRate,
      recognize,
      signal
    );
  }

  const result = await recognize(speech.bytes);
  const sourceSec = (sec: number): number => Math.max(0, sec + speech.offsetSec);
  return {
    text: result.text ?? "",
    chunks: (result.chunks ?? []).map((chunk) => ({
      ...chunk,
      timestamp: [sourceSec(chunk.timestamp[0]), sourceSec(chunk.timestamp[1])]
    })),
    change: speech.change
  };
}
