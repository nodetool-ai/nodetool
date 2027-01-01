/**
 * Audio-only exports: encode a mixed-down `AudioBuffer` as a WAV or MP3 file,
 * and render a whole timeline to one such file.
 *
 * The mixdown is {@link renderTimelineAudio}, the same offline mix the video
 * export muxes in, so the file holds what the preview plays: clip gain, fades,
 * track mute and solo, inserts and the master channel.
 */

import type {
  TimelineClip,
  TimelineMasterChannel,
  TimelineMusic,
  TimelineTempo,
  TimelineTrack
} from "@nodetool-ai/timeline";
import {
  renderTimelineAudio,
  type RenderAudioServices
} from "./renderAudio.js";
import type { RenderProgress } from "./TimelineRenderer.js";
import {
  AUDIO_SAMPLE_RATES,
  type AudioFileFormat,
  type WavBitDepth
} from "./audioExportSettings.js";

export {
  AUDIO_SAMPLE_RATES,
  renderTimelineAudio,
  type AudioFileFormat,
  type RenderAudioServices,
  type WavBitDepth
};

export const AUDIO_FILE_MIME: Record<AudioFileFormat, string> = {
  wav: "audio/wav",
  mp3: "audio/mpeg"
};

const WAV_CODEC = { 16: "pcm-s16", 24: "pcm-s24", 32: "pcm-f32" } as const;

/** Bitrate of a timeline MP3 export, in bits per second. */
export const TIMELINE_MP3_BITRATE = 320_000;

/**
 * Encode a rendered buffer as a PCM WAV of `bitDepth` or an MP3 at
 * `mp3Bitrate`. The channel count and sample rate are the buffer's own.
 */
export async function encodeAudioBuffer(
  buffer: AudioBuffer,
  format: AudioFileFormat,
  mp3Bitrate: number,
  bitDepth: WavBitDepth = 16
): Promise<Uint8Array> {
  const {
    Output,
    BufferTarget,
    WavOutputFormat,
    Mp3OutputFormat,
    AudioBufferSource,
    canEncodeAudio
  } = await import("mediabunny");

  if (format === "mp3" && !(await canEncodeAudio("mp3"))) {
    // No browser ships an MP3 encoder in WebCodecs; the LAME build is loaded
    // only when someone exports MP3.
    let mp3Encoder: typeof import("@mediabunny/mp3-encoder");
    try {
      mp3Encoder = await import("@mediabunny/mp3-encoder");
    } catch (error) {
      throw new Error(
        'MP3 export requires the optional peer dependency "@mediabunny/mp3-encoder".',
        { cause: error }
      );
    }
    mp3Encoder.registerMp3Encoder();
  }

  const output = new Output({
    format: format === "wav" ? new WavOutputFormat() : new Mp3OutputFormat(),
    target: new BufferTarget()
  });
  const source = new AudioBufferSource(
    format === "wav"
      ? { codec: WAV_CODEC[bitDepth] }
      : { codec: "mp3", bitrate: mp3Bitrate }
  );
  output.addAudioTrack(source);
  await output.start();
  await source.add(buffer);
  source.close();
  await output.finalize();

  const bytes = output.target.buffer;
  if (!bytes) {
    throw new Error("The audio encoder produced no output");
  }
  return new Uint8Array(bytes);
}

interface RenderTimelineAudioFileOptions extends RenderAudioServices {
  format: AudioFileFormat;
  /** WAV sample format. Default 16-bit. Ignored for MP3. */
  bitDepth?: WavBitDepth;
  /** Sample rate in Hz, one of {@link AUDIO_SAMPLE_RATES} for the format. Default 48 kHz. */
  sampleRate?: number;
  clips: TimelineClip[];
  tracks: TimelineTrack[];
  /** Total timeline length to render, in milliseconds. */
  durationMs: number;
  resolveUrl: (assetId: string) => Promise<string | undefined>;
  tempo?: TimelineTempo;
  master?: TimelineMasterChannel;
  /** The document's music marker; a music project crossfades touching clips (CE7). */
  music?: TimelineMusic;
  signal?: AbortSignal;
  onProgress?: (progress: RenderProgress) => void;
}

/**
 * Mix the whole timeline down to stereo at the chosen sample rate and encode
 * it as a 16, 24 or 32-bit float WAV, or a 320 kbps MP3.
 */
export async function renderTimelineAudioFile(
  opts: RenderTimelineAudioFileOptions
): Promise<{ bytes: Uint8Array; mimeType: string; extension: string }> {
  const { format, onProgress, signal } = opts;
  if (opts.durationMs <= 0) {
    throw new Error("durationMs must be positive");
  }
  const sampleRate = opts.sampleRate ?? 48_000;
  if (!AUDIO_SAMPLE_RATES[format].includes(sampleRate)) {
    throw new Error(
      `${format.toUpperCase()} export does not offer ${sampleRate} Hz.`
    );
  }

  onProgress?.({ phase: "audio", frame: 0, totalFrames: 0, ratio: 0 });
  const buffer = await renderTimelineAudio({
    clips: opts.clips,
    tracks: opts.tracks,
    durationMs: opts.durationMs,
    sampleRate,
    resolveUrl: opts.resolveUrl,
    media: opts.media,
    vst: opts.vst,
    liveDevices: opts.liveDevices,
    tempo: opts.tempo,
    master: opts.master,
    music: opts.music,
    signal
  });
  if (signal?.aborted) {
    throw new DOMException("Render aborted", "AbortError");
  }
  // Null when no clip is audible: every track muted, or no audio at all.
  if (!buffer) {
    throw new Error(
      `Nothing on the timeline makes sound, so there is no ${format.toUpperCase()} to export.`
    );
  }

  onProgress?.({ phase: "finalizing", frame: 0, totalFrames: 0, ratio: 0.5 });
  const bytes = await encodeAudioBuffer(
    buffer,
    format,
    TIMELINE_MP3_BITRATE,
    opts.bitDepth ?? 16
  );
  onProgress?.({ phase: "finalizing", frame: 0, totalFrames: 0, ratio: 1 });
  return { bytes, mimeType: AUDIO_FILE_MIME[format], extension: format };
}
