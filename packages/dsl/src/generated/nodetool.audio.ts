// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef, FolderRef, ModelRef } from "../types.js";

// Normalize — nodetool.audio.Normalize
export type NormalizeInputs = {
  /** The audio file to normalize. */
  audio: Connectable<AudioRef>;
};

export interface NormalizeOutputs {
  output: AudioRef;
}

/**
 * Normalizes the volume of an audio file.
 * audio, fix, dynamics, volume
 */
export function normalize(inputs: NormalizeInputs, options?: NodeOptions): NodeWithOutputs<NormalizeOutputs, "output"> {
  return createNode("nodetool.audio.Normalize", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Overlay Audio — nodetool.audio.OverlayAudio
export type OverlayAudioInputs = {
  /** The first audio file. */
  a: Connectable<AudioRef>;
  /** The second audio file. */
  b: Connectable<AudioRef>;
};

export interface OverlayAudioOutputs {
  output: AudioRef;
}

/**
 * Overlays two audio files together.
 * audio, edit, transform
 */
export function overlayAudio(inputs: OverlayAudioInputs, options?: NodeOptions): NodeWithOutputs<OverlayAudioOutputs, "output"> {
  return createNode("nodetool.audio.OverlayAudio", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Remove Silence — nodetool.audio.RemoveSilence
export type RemoveSilenceInputs = {
  /** The audio file to process. */
  audio: Connectable<AudioRef>;
  /** Minimum length of silence to be processed (in milliseconds). */
  min_length?: Connectable<number>;
  /** Silence threshold in dB (relative to full scale). Higher values detect more silence. */
  threshold?: Connectable<number>;
  /** Factor to reduce silent parts (0.0 to 1.0). 0.0 keeps silence as is, 1.0 removes it completely. */
  reduction_factor?: Connectable<number>;
  /** Duration of crossfade in milliseconds to apply between segments for smooth transitions. */
  crossfade?: Connectable<number>;
  /** Minimum silence duration in milliseconds to maintain between non-silent segments */
  min_silence_between_parts?: Connectable<number>;
};

export interface RemoveSilenceOutputs {
  output: AudioRef;
}

/**
 * Removes or shortens silence in an audio file with smooth transitions.
 * audio, edit, clean
 */
export function removeSilence(inputs: RemoveSilenceInputs, options?: NodeOptions): NodeWithOutputs<RemoveSilenceOutputs, "output"> {
  return createNode("nodetool.audio.RemoveSilence", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Slice Audio — nodetool.audio.SliceAudio
export type SliceAudioInputs = {
  /** The audio file. */
  audio: Connectable<AudioRef>;
  /** The start time in seconds. */
  start?: Connectable<number>;
  /** The end time in seconds. 0 or less slices to the end. */
  end?: Connectable<number>;
};

export interface SliceAudioOutputs {
  output: AudioRef;
}

/**
 * Extracts a section of an audio file.
 * audio, edit, trim
 */
export function sliceAudio(inputs: SliceAudioInputs, options?: NodeOptions): NodeWithOutputs<SliceAudioOutputs, "output"> {
  return createNode("nodetool.audio.SliceAudio", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Mono To Stereo — nodetool.audio.MonoToStereo
export type MonoToStereoInputs = {
  /** The mono audio file to convert. */
  audio: Connectable<AudioRef>;
};

export interface MonoToStereoOutputs {
  output: AudioRef;
}

/**
 * Converts a mono audio signal to stereo.
 * audio, convert, channels
 */
export function monoToStereo(inputs: MonoToStereoInputs, options?: NodeOptions): NodeWithOutputs<MonoToStereoOutputs, "output"> {
  return createNode("nodetool.audio.MonoToStereo", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Stereo To Mono — nodetool.audio.StereoToMono
export type StereoToMonoInputs = {
  /** The stereo audio file to convert. */
  audio: Connectable<AudioRef>;
  /** Method to use for conversion: 'average', 'left', or 'right'. */
  method?: Connectable<string>;
};

export interface StereoToMonoOutputs {
  output: AudioRef;
}

/**
 * Converts a stereo audio signal to mono.
 * audio, convert, channels
 */
export function stereoToMono(inputs: StereoToMonoInputs, options?: NodeOptions): NodeWithOutputs<StereoToMonoOutputs, "output"> {
  return createNode("nodetool.audio.StereoToMono", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Reverse — nodetool.audio.Reverse
export type ReverseInputs = {
  /** The audio file to reverse. */
  audio: Connectable<AudioRef>;
};

export interface ReverseOutputs {
  output: AudioRef;
}

/**
 * Reverses an audio file.
 * audio, edit, transform
 */
export function reverse(inputs: ReverseInputs, options?: NodeOptions): NodeWithOutputs<ReverseOutputs, "output"> {
  return createNode("nodetool.audio.Reverse", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Fade In — nodetool.audio.FadeIn
export type FadeInInputs = {
  /** The audio file to apply fade-in to. */
  audio: Connectable<AudioRef>;
  /** Duration of the fade-in effect in seconds. */
  duration?: Connectable<number>;
};

export interface FadeInOutputs {
  output: AudioRef;
}

/**
 * Applies a fade-in effect to the beginning of an audio file.
 * audio, edit, transition
 */
export function fadeIn(inputs: FadeInInputs, options?: NodeOptions): NodeWithOutputs<FadeInOutputs, "output"> {
  return createNode("nodetool.audio.FadeIn", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Fade Out — nodetool.audio.FadeOut
export type FadeOutInputs = {
  /** The audio file to apply fade-out to. */
  audio: Connectable<AudioRef>;
  /** Duration of the fade-out effect in seconds. */
  duration?: Connectable<number>;
};

export interface FadeOutOutputs {
  output: AudioRef;
}

/**
 * Applies a fade-out effect to the end of an audio file.
 * audio, edit, transition
 */
export function fadeOut(inputs: FadeOutInputs, options?: NodeOptions): NodeWithOutputs<FadeOutOutputs, "output"> {
  return createNode("nodetool.audio.FadeOut", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Repeat — nodetool.audio.Repeat
export type RepeatInputs = {
  /** The audio file to loop. */
  audio: Connectable<AudioRef>;
  /** Number of times to loop the audio. Minimum 1 (plays once), maximum 100. */
  loops?: Connectable<number>;
};

export interface RepeatOutputs {
  output: AudioRef;
}

/**
 * Loops an audio file a specified number of times.
 * audio, edit, repeat
 */
export function repeat(inputs: RepeatInputs, options?: NodeOptions): NodeWithOutputs<RepeatOutputs, "output"> {
  return createNode("nodetool.audio.Repeat", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Audio Mixer — nodetool.audio.AudioMixer
export type AudioMixerInputs = {
  [name: string]: unknown;
};

export interface AudioMixerOutputs {
  output: AudioRef;
}

/**
 * Mix multiple audio tracks together. Add tracks dynamically with the “add audio input” button; wire a Gain node upstream of any track that needs a different level.
 * audio, mix, combine, blend, layer, add, overlay
 */
export function audioMixer(inputs?: AudioMixerInputs, options?: NodeOptions): NodeWithOutputs<AudioMixerOutputs, "output"> {
  return createNode("nodetool.audio.AudioMixer", inputs ?? {}, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Trim — nodetool.audio.Trim
export type TrimInputs = {
  /** The audio file to trim. */
  audio: Connectable<AudioRef>;
  /** The start time of the trimmed audio in seconds. */
  start?: Connectable<number>;
  /** The end time of the trimmed audio in seconds. */
  end?: Connectable<number>;
};

export interface TrimOutputs {
  output: AudioRef;
}

/**
 * Trim an audio file to a specified duration.
 * audio, trim, cut
 */
export function trim(inputs: TrimInputs, options?: NodeOptions): NodeWithOutputs<TrimOutputs, "output"> {
  return createNode("nodetool.audio.Trim", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Create Silence — nodetool.audio.CreateSilence
export type CreateSilenceInputs = {
  /** The duration of the silence in seconds. */
  duration?: Connectable<number>;
  /** Sample rate of the generated silence in Hz. */
  sample_rate?: Connectable<number>;
};

export interface CreateSilenceOutputs {
  output: AudioRef;
}

/**
 * Creates a silent audio file with a specified duration.
 * audio, silence, empty
 */
export function createSilence(inputs: CreateSilenceInputs, options?: NodeOptions): NodeWithOutputs<CreateSilenceOutputs, "output"> {
  return createNode("nodetool.audio.CreateSilence", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Concatenate Audio — nodetool.audio.Concat
export type ConcatInputs = {
  [name: string]: unknown;
};

export interface ConcatOutputs {
  output: AudioRef;
}

/**
 * Concatenates audio files together. Add inputs dynamically with the “add audio input” button, or wire a list of audio into a single input.
 * audio, edit, join, +
 */
export function concat(inputs?: ConcatInputs, options?: NodeOptions): NodeWithOutputs<ConcatOutputs, "output"> {
  return createNode("nodetool.audio.Concat", inputs ?? {}, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Concatenate Audio List — nodetool.audio.ConcatList
export type ConcatListInputs = {
  /** List of audio files to concatenate in sequence. */
  audio_files?: Connectable<AudioRef[]>;
};

export interface ConcatListOutputs {
  output: AudioRef;
}

/**
 * Concatenates multiple audio files together in sequence.
 * audio, edit, join, multiple, +
 */
export function concatList(inputs: ConcatListInputs, options?: NodeOptions): NodeWithOutputs<ConcatListOutputs, "output"> {
  return createNode("nodetool.audio.ConcatList", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Chunk To Audio — nodetool.audio.ChunkToAudio
export type ChunkToAudioInputs = {
  /** Stream of audio chunks */
  chunk?: Connectable<unknown>;
};

export interface ChunkToAudioOutputs {
  audio: AudioRef;
}

/**
 * Converts audio chunks from an input stream into AudioRef objects.
 * audio, stream, chunk, convert
 */
export function chunkToAudio(inputs: ChunkToAudioInputs, options?: NodeOptions): NodeWithOutputs<ChunkToAudioOutputs, "audio"> {
  return createNode("nodetool.audio.ChunkToAudio", inputs, { id: options?.id, outputNames: ["audio"], outputTypes: {"audio":"audio"}, defaultOutput: "audio" });
}

// Get Audio Info — nodetool.audio.GetAudioInfo
export type GetAudioInfoInputs = {
  /** The audio to inspect. */
  audio: Connectable<AudioRef>;
};

export interface GetAudioInfoOutputs {
  duration: number;
  sample_rate: number;
  channels: number;
  format: string;
  size_bytes: number;
}

/**
 * Extract metadata from an audio file: duration, sample rate, channels, format.
 * audio, info, metadata, duration, sample_rate, channels, format
 */
export function getAudioInfo(inputs: GetAudioInfoInputs, options?: NodeOptions): NodeWithOutputs<GetAudioInfoOutputs> {
  return createNode("nodetool.audio.GetAudioInfo", inputs, { id: options?.id, outputNames: ["duration", "sample_rate", "channels", "format", "size_bytes"], outputTypes: {"duration":"float","sample_rate":"int","channels":"int","format":"str","size_bytes":"int"} });
}

// Load Audio Assets — nodetool.audio.LoadAudioAssets
export type LoadAudioAssetsInputs = {
  /** The asset folder to load the audio files from. */
  folder?: Connectable<FolderRef>;
};

export interface LoadAudioAssetsOutputs {
  audio: AudioRef;
  name: string;
  audios: any[];
}

/**
 * Load audio files from an asset folder.
 * load, audio, file, import
 */
export function loadAudioAssets(inputs: LoadAudioAssetsInputs, options?: NodeOptions): NodeWithOutputs<LoadAudioAssetsOutputs> {
  return createNode("nodetool.audio.LoadAudioAssets", inputs, { id: options?.id, outputNames: ["audio", "name", "audios"], outputTypes: {"audio":"audio","name":"str","audios":"list"}, streaming: true, inputMode: "buffered", outputCorrelation: {"audio":{"kind":"iteration","source":"__execution__","group":"items"},"name":{"kind":"iteration","source":"__execution__","group":"items"},"audios":{"kind":"single","source":"__execution__"}} });
}

// Load Audio File — nodetool.audio.LoadAudioFile
export type LoadAudioFileInputs = {
  /** Path to the audio file to read */
  path?: Connectable<string>;
};

export interface LoadAudioFileOutputs {
  output: AudioRef;
}

/**
 * Read an audio file from disk.
 * audio, input, load, file
 */
export function loadAudioFile(inputs: LoadAudioFileInputs, options?: NodeOptions): NodeWithOutputs<LoadAudioFileOutputs, "output"> {
  return createNode("nodetool.audio.LoadAudioFile", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Load Audio Folder — nodetool.audio.LoadAudioFolder
export type LoadAudioFolderInputs = {
  /** Folder to scan for audio files */
  folder?: Connectable<string>;
  /** Include audio in subfolders */
  include_subdirectories?: Connectable<boolean>;
  /** Audio file extensions to include */
  extensions?: Connectable<string[]>;
};

export interface LoadAudioFolderOutputs {
  audio: AudioRef;
  path: string;
  audios: any[];
}

/**
 * Load all audio files from a folder, optionally including subfolders.
 * audio, load, folder, files
 */
export function loadAudioFolder(inputs: LoadAudioFolderInputs, options?: NodeOptions): NodeWithOutputs<LoadAudioFolderOutputs> {
  return createNode("nodetool.audio.LoadAudioFolder", inputs, { id: options?.id, outputNames: ["audio", "path", "audios"], outputTypes: {"audio":"audio","path":"str","audios":"list"}, streaming: true, inputMode: "buffered", outputCorrelation: {"audio":{"kind":"iteration","source":"__execution__","group":"items"},"path":{"kind":"iteration","source":"__execution__","group":"items"},"audios":{"kind":"single","source":"__execution__"}} });
}

// Save Audio — nodetool.audio.SaveAudio
export type SaveAudioInputs = {
  /** The audio to save */
  audio: Connectable<AudioRef>;
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: Connectable<boolean>;
  /** Folder where the file will be saved */
  folder?: Connectable<string>;
  /**
   * Name of the file to save.
   * You can use time and date variables to create unique names:
   * %Y - Year
   * %m - Month
   * %d - Day
   * %H - Hour
   * %M - Minute
   * %S - Second
   */
  filename?: Connectable<string>;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: Connectable<boolean>;
};

export interface SaveAudioOutputs {
  output: AudioRef;
  path: string;
}

/**
 * Save audio into the project folder, or to a folder on disk.
 * audio, output, save, file, asset
 *
 * The filename can include time and date variables:
 * %Y - Year, %m - Month, %d - Day
 * %H - Hour, %M - Minute, %S - Second
 *
 * Supported formats: mp3, wav, ogg, flac, aac, m4a
 */
export function saveAudio(inputs: SaveAudioInputs, options?: NodeOptions): NodeWithOutputs<SaveAudioOutputs> {
  return createNode("nodetool.audio.SaveAudio", inputs, { id: options?.id, outputNames: ["output", "path"], outputTypes: {"output":"audio","path":"str"} });
}

// Text To Speech — nodetool.audio.TextToSpeech
export type TextToSpeechInputs = {
  /** The text-to-speech model to use */
  model?: Connectable<ModelRef<"tts_model">>;
  /** Text to convert to speech */
  text?: Connectable<string>;
  /** Speech speed multiplier (0.25 to 4.0) */
  speed?: Connectable<number>;
  /** A voice recording used by models that support voice cloning. */
  reference_audio?: Connectable<AudioRef>;
  /** Transcript of the reference recording when required. */
  reference_text?: Connectable<string>;
  /** Optional language code or name. */
  language?: Connectable<string>;
  /** Optional voice style and delivery instructions. */
  instructions?: Connectable<string>;
};

export interface TextToSpeechOutputs {
  audio: AudioRef;
  chunk: any;
}

/**
 * Generate speech audio from text using any supported TTS provider. Automatically routes to the appropriate backend (OpenAI, HuggingFace, MLX).
 * audio, generation, AI, text-to-speech, tts, voice
 */
export function textToSpeech(inputs: TextToSpeechInputs, options?: NodeOptions): NodeWithOutputs<TextToSpeechOutputs> {
  return createNode("nodetool.audio.TextToSpeech", inputs, { id: options?.id, outputNames: ["audio", "chunk"], outputTypes: {"audio":"audio","chunk":"chunk"}, inputMode: "buffered", outputCorrelation: {"audio":{"kind":"single","source":"__execution__"},"chunk":{"kind":"single","source":"__execution__"}} });
}

// Text To Music — nodetool.audio.TextToMusic
export type TextToMusicInputs = {
  /** The text-to-music model to use */
  model?: Connectable<ModelRef<"music_model">>;
  /** Describe the style, mood, genre, and instrumentation */
  prompt?: Connectable<string>;
  /** Optional song lyrics for vocal models (e.g. Suno, MiniMax). Leave empty for instrumental. */
  lyrics?: Connectable<string>;
  /** Requested duration in seconds (providers clamp to their limits). */
  duration?: Connectable<number>;
};

export interface TextToMusicOutputs {
  audio: AudioRef;
}

/**
 * Generate music from a text prompt using any supported music provider (FAL, Replicate, KIE/Suno, MiniMax). Optionally supply lyrics for vocal models.
 * audio, generation, AI, text-to-music, music, song
 */
export function textToMusic(inputs: TextToMusicInputs, options?: NodeOptions): NodeWithOutputs<TextToMusicOutputs, "audio"> {
  return createNode("nodetool.audio.TextToMusic", inputs, { id: options?.id, outputNames: ["audio"], outputTypes: {"audio":"audio"}, defaultOutput: "audio", inputMode: "buffered", outputCorrelation: {"audio":{"kind":"single","source":"__execution__"}} });
}

// Audio To Audio — nodetool.audio.AudioToAudio
export type AudioToAudioInputs = {
  /** The audio-to-audio model to use */
  model?: Connectable<ModelRef<"audio_to_audio_model">>;
  /** The recording to transform */
  audio: Connectable<AudioRef>;
  /** Optional direction for models that take one. Separators and denoisers ignore it. */
  prompt?: Connectable<string>;
  /** Target voice, for voice-conversion models that name one. Leave empty otherwise. */
  voice?: Connectable<string>;
  /** How far from the source to move, where the model takes it. */
  strength?: Connectable<number>;
};

export interface AudioToAudioOutputs {
  audio: AudioRef;
}

/**
 * Rewrite an existing recording with an audio-to-audio model: change the voice, isolate or denoise it, separate a stem, raise its sample rate.
 * audio, audio-to-audio, voice-changer, isolation, denoise, stem-separation, AI
 */
export function audioToAudio(inputs: AudioToAudioInputs, options?: NodeOptions): NodeWithOutputs<AudioToAudioOutputs, "audio"> {
  return createNode("nodetool.audio.AudioToAudio", inputs, { id: options?.id, outputNames: ["audio"], outputTypes: {"audio":"audio"}, defaultOutput: "audio", inputMode: "buffered", outputCorrelation: {"audio":{"kind":"single","source":"__execution__"}} });
}
