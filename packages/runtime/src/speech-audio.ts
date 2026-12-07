/**
 * The audio a transcription call uploads, made small enough for the provider.
 *
 * Providers cap the upload. OpenAI takes 25 MB. OpenRouter refuses a base64
 * body past the same cap for every provider but OpenAI and Groq, with "The
 * selected model does not support large audio inputs". A minute of 48 kHz
 * stereo WAV, or of a video, can pass that.
 *
 * Uncompressed audio is always rewritten as 16 kHz mono 16-bit WAV, the rate
 * speech models read: OpenRouter refused 17 MB of 44.1 kHz stereo WAV, under
 * the cap. Past the limit, a video gives up its audio track without a decode.
 * Both run in pure JavaScript on Mediabunny, so the provider sidecar, which
 * ships no native addon, runs them too. Audio still past the limit is encoded
 * again as 16 kHz mono Opus. That needs the native media module, which a full
 * server has. Where it is missing, the audio goes as it is.
 *
 * Each result names the source time of its first sample, so the caller can
 * map the transcript's word times back to the source.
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

import { abortError, throwIfAborted } from "./media/abort.js";
import { loadMediaModule } from "./media-loader.js";
import type { ASRResult, AudioChunk } from "./providers/types.js";

/** The sample rate speech models read. */
export const SPEECH_SAMPLE_RATE = 16_000;

/**
 * The largest upload {@link compactSpeechAudio} leaves alone by default: under
 * the 25 MB cap of OpenAI and OpenRouter after OpenRouter's base64 adds a third.
 */
export const SPEECH_UPLOAD_LIMIT_BYTES = 18 * 1024 * 1024;

/** The Opus bitrate of re-encoded speech. */
const SPEECH_OPUS_BITRATE = 24_000;

export interface SpeechAudio {
  bytes: Uint8Array;
  /**
   * - `unchanged`: `bytes` are the input.
   * - `pcm`: uncompressed audio rewritten as 16 kHz mono 16-bit WAV.
   * - `audio_track`: the audio track of a video, copied without a decode.
   * - `encoded`: the audio encoded again as 16 kHz mono Opus in Ogg.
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
  /** Leave compressed input of at most this size as it is. Default {@link SPEECH_UPLOAD_LIMIT_BYTES}. */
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
    try {
      await input.getFormat();
    } catch {
      return null;
    }
    const audio = await input.getPrimaryAudioTrack();
    if (!audio) throw new Error("The media has no audio track to transcribe");
    return {
      codec: audio.codec,
      sampleRate: audio.sampleRate,
      channels: audio.numberOfChannels,
      hasVideo: (await input.getPrimaryVideoTrack()) !== null,
      firstSec: await audio.getFirstTimestamp()
    };
  } finally {
    input.dispose();
  }
}

/**
 * `source` as 16 kHz mono Opus, or null when the native media module is
 * missing (the provider sidecar) or cannot encode it. The conversion drops
 * what plays before time zero, so the output starts at the later of zero and
 * the audio's first timestamp.
 */
async function encodeOpus(
  source: Uint8Array,
  streams: Streams,
  signal: AbortSignal | undefined
): Promise<SpeechAudio | null> {
  try {
    const { ensureMediabunnyServer } = await loadMediaModule();
    ensureMediabunnyServer();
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
    return { bytes, change: "encoded", offsetSec: Math.max(streams.firstSec, 0) };
  } catch {
    if (signal?.aborted) throw abortError(signal);
    // No native encoder here: the caller sends what it has.
    return null;
  }
}

/**
 * `source` made small enough to upload for a transcription. Uncompressed audio
 * that is not 16 kHz mono 16-bit becomes that at any size. Other input of at
 * most `maxBytes`, and bytes that Mediabunny does not read, go as they are.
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
  let result = unchanged;

  const { codec } = streams;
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
  if (result.bytes.length <= maxBytes) return result;
  return (await encodeOpus(source, streams, signal)) ?? result;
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
 * Transcribe `source` with one recognizer call. The audio goes as
 * {@link compactSpeechAudio} makes it, and the chunk times come back in the
 * source's time. The tier 1 transcription command and the `transcribe_audio`
 * capability both call this, so a provider's upload cap is met the same way
 * on each.
 */
export async function transcribeSpeech(
  source: Uint8Array,
  recognize: (audio: Uint8Array) => Promise<ASRResult>,
  options: CompactSpeechOptions = {}
): Promise<SpeechTranscript> {
  const speech = await compactSpeechAudio(source, options);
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
