// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { AudioRef, FolderRef, ModelRef } from "../../types.js";

// Normalize — nodetool.audio.Normalize
export type NormalizeInputs = {
  /** The audio file to normalize. */
  audio: AudioRef;
};

export interface NormalizeOutputs {
  output: AudioRef;
}

/**
 * Normalizes the volume of an audio file.
 * audio, fix, dynamics, volume
 */
export function normalize(inputs: NormalizeInputs): Promise<NormalizeOutputs> {
  return callNode<NormalizeOutputs>("nodetool.audio.Normalize", inputs);
}

// Overlay Audio — nodetool.audio.OverlayAudio
export type OverlayAudioInputs = {
  /** The first audio file. */
  a: AudioRef;
  /** The second audio file. */
  b: AudioRef;
};

export interface OverlayAudioOutputs {
  output: AudioRef;
}

/**
 * Overlays two audio files together.
 * audio, edit, transform
 */
export function overlayAudio(inputs: OverlayAudioInputs): Promise<OverlayAudioOutputs> {
  return callNode<OverlayAudioOutputs>("nodetool.audio.OverlayAudio", inputs);
}

// Remove Silence — nodetool.audio.RemoveSilence
export type RemoveSilenceInputs = {
  /** The audio file to process. */
  audio: AudioRef;
  /** Minimum length of silence to be processed (in milliseconds). */
  min_length?: number;
  /** Silence threshold in dB (relative to full scale). Higher values detect more silence. */
  threshold?: number;
  /** Factor to reduce silent parts (0.0 to 1.0). 0.0 keeps silence as is, 1.0 removes it completely. */
  reduction_factor?: number;
  /** Duration of crossfade in milliseconds to apply between segments for smooth transitions. */
  crossfade?: number;
  /** Minimum silence duration in milliseconds to maintain between non-silent segments */
  min_silence_between_parts?: number;
};

export interface RemoveSilenceOutputs {
  output: AudioRef;
}

/**
 * Removes or shortens silence in an audio file with smooth transitions.
 * audio, edit, clean
 */
export function removeSilence(inputs: RemoveSilenceInputs): Promise<RemoveSilenceOutputs> {
  return callNode<RemoveSilenceOutputs>("nodetool.audio.RemoveSilence", inputs);
}

// Slice Audio — nodetool.audio.SliceAudio
export type SliceAudioInputs = {
  /** The audio file. */
  audio: AudioRef;
  /** The start time in seconds. */
  start?: number;
  /** The end time in seconds. 0 or less slices to the end. */
  end?: number;
};

export interface SliceAudioOutputs {
  output: AudioRef;
}

/**
 * Extracts a section of an audio file.
 * audio, edit, trim
 */
export function sliceAudio(inputs: SliceAudioInputs): Promise<SliceAudioOutputs> {
  return callNode<SliceAudioOutputs>("nodetool.audio.SliceAudio", inputs);
}

// Mono To Stereo — nodetool.audio.MonoToStereo
export type MonoToStereoInputs = {
  /** The mono audio file to convert. */
  audio: AudioRef;
};

export interface MonoToStereoOutputs {
  output: AudioRef;
}

/**
 * Converts a mono audio signal to stereo.
 * audio, convert, channels
 */
export function monoToStereo(inputs: MonoToStereoInputs): Promise<MonoToStereoOutputs> {
  return callNode<MonoToStereoOutputs>("nodetool.audio.MonoToStereo", inputs);
}

// Stereo To Mono — nodetool.audio.StereoToMono
export type StereoToMonoInputs = {
  /** The stereo audio file to convert. */
  audio: AudioRef;
  /** Method to use for conversion: 'average', 'left', or 'right'. */
  method?: string;
};

export interface StereoToMonoOutputs {
  output: AudioRef;
}

/**
 * Converts a stereo audio signal to mono.
 * audio, convert, channels
 */
export function stereoToMono(inputs: StereoToMonoInputs): Promise<StereoToMonoOutputs> {
  return callNode<StereoToMonoOutputs>("nodetool.audio.StereoToMono", inputs);
}

// Reverse — nodetool.audio.Reverse
export type ReverseInputs = {
  /** The audio file to reverse. */
  audio: AudioRef;
};

export interface ReverseOutputs {
  output: AudioRef;
}

/**
 * Reverses an audio file.
 * audio, edit, transform
 */
export function reverse(inputs: ReverseInputs): Promise<ReverseOutputs> {
  return callNode<ReverseOutputs>("nodetool.audio.Reverse", inputs);
}

// Fade In — nodetool.audio.FadeIn
export type FadeInInputs = {
  /** The audio file to apply fade-in to. */
  audio: AudioRef;
  /** Duration of the fade-in effect in seconds. */
  duration?: number;
};

export interface FadeInOutputs {
  output: AudioRef;
}

/**
 * Applies a fade-in effect to the beginning of an audio file.
 * audio, edit, transition
 */
export function fadeIn(inputs: FadeInInputs): Promise<FadeInOutputs> {
  return callNode<FadeInOutputs>("nodetool.audio.FadeIn", inputs);
}

// Fade Out — nodetool.audio.FadeOut
export type FadeOutInputs = {
  /** The audio file to apply fade-out to. */
  audio: AudioRef;
  /** Duration of the fade-out effect in seconds. */
  duration?: number;
};

export interface FadeOutOutputs {
  output: AudioRef;
}

/**
 * Applies a fade-out effect to the end of an audio file.
 * audio, edit, transition
 */
export function fadeOut(inputs: FadeOutInputs): Promise<FadeOutOutputs> {
  return callNode<FadeOutOutputs>("nodetool.audio.FadeOut", inputs);
}

// Repeat — nodetool.audio.Repeat
export type RepeatInputs = {
  /** The audio file to loop. */
  audio: AudioRef;
  /** Number of times to loop the audio. Minimum 1 (plays once), maximum 100. */
  loops?: number;
};

export interface RepeatOutputs {
  output: AudioRef;
}

/**
 * Loops an audio file a specified number of times.
 * audio, edit, repeat
 */
export function repeat(inputs: RepeatInputs): Promise<RepeatOutputs> {
  return callNode<RepeatOutputs>("nodetool.audio.Repeat", inputs);
}

// Audio Mixer — nodetool.audio.AudioMixer
export type AudioMixerInputs = {
};

export interface AudioMixerOutputs {
  output: AudioRef;
}

/**
 * Mix multiple audio tracks together. Add tracks dynamically with the “add audio input” button; wire a Gain node upstream of any track that needs a different level.
 * audio, mix, combine, blend, layer, add, overlay
 */
export function audioMixer(inputs?: AudioMixerInputs): Promise<AudioMixerOutputs> {
  return callNode<AudioMixerOutputs>("nodetool.audio.AudioMixer", inputs ?? {});
}

// Trim — nodetool.audio.Trim
export type TrimInputs = {
  /** The audio file to trim. */
  audio: AudioRef;
  /** The start time of the trimmed audio in seconds. */
  start?: number;
  /** The end time of the trimmed audio in seconds. */
  end?: number;
};

export interface TrimOutputs {
  output: AudioRef;
}

/**
 * Trim an audio file to a specified duration.
 * audio, trim, cut
 */
export function trim(inputs: TrimInputs): Promise<TrimOutputs> {
  return callNode<TrimOutputs>("nodetool.audio.Trim", inputs);
}

// Create Silence — nodetool.audio.CreateSilence
export type CreateSilenceInputs = {
  /** The duration of the silence in seconds. */
  duration?: number;
  /** Sample rate of the generated silence in Hz. */
  sample_rate?: number;
};

export interface CreateSilenceOutputs {
  output: AudioRef;
}

/**
 * Creates a silent audio file with a specified duration.
 * audio, silence, empty
 */
export function createSilence(inputs: CreateSilenceInputs): Promise<CreateSilenceOutputs> {
  return callNode<CreateSilenceOutputs>("nodetool.audio.CreateSilence", inputs);
}

// Concatenate Audio — nodetool.audio.Concat
export type ConcatInputs = {
};

export interface ConcatOutputs {
  output: AudioRef;
}

/**
 * Concatenates audio files together. Add inputs dynamically with the “add audio input” button, or wire a list of audio into a single input.
 * audio, edit, join, +
 */
export function concat(inputs?: ConcatInputs): Promise<ConcatOutputs> {
  return callNode<ConcatOutputs>("nodetool.audio.Concat", inputs ?? {});
}

// Concatenate Audio List — nodetool.audio.ConcatList
export type ConcatListInputs = {
  /** List of audio files to concatenate in sequence. */
  audio_files?: AudioRef[];
};

export interface ConcatListOutputs {
  output: AudioRef;
}

/**
 * Concatenates multiple audio files together in sequence.
 * audio, edit, join, multiple, +
 */
export function concatList(inputs: ConcatListInputs): Promise<ConcatListOutputs> {
  return callNode<ConcatListOutputs>("nodetool.audio.ConcatList", inputs);
}

// Chunk To Audio — nodetool.audio.ChunkToAudio
export type ChunkToAudioInputs = {
  /** Stream of audio chunks */
  chunk?: unknown;
};

export interface ChunkToAudioOutputs {
  audio: AudioRef;
}

/**
 * Converts audio chunks from an input stream into AudioRef objects.
 * audio, stream, chunk, convert
 */
export function chunkToAudio(inputs: ChunkToAudioInputs): Promise<ChunkToAudioOutputs> {
  return callNode<ChunkToAudioOutputs>("nodetool.audio.ChunkToAudio", inputs);
}

// Get Audio Info — nodetool.audio.GetAudioInfo
export type GetAudioInfoInputs = {
  /** The audio to inspect. */
  audio: AudioRef;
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
export function getAudioInfo(inputs: GetAudioInfoInputs): Promise<GetAudioInfoOutputs> {
  return callNode<GetAudioInfoOutputs>("nodetool.audio.GetAudioInfo", inputs);
}

// Load Audio Assets — nodetool.audio.LoadAudioAssets
export type LoadAudioAssetsInputs = {
  /** The asset folder to load the audio files from. */
  folder?: FolderRef;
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
export function loadAudioAssets(inputs: LoadAudioAssetsInputs): Promise<LoadAudioAssetsOutputs> {
  return callNode<LoadAudioAssetsOutputs>("nodetool.audio.LoadAudioAssets", inputs);
}

loadAudioAssets.stream = function (inputs: LoadAudioAssetsInputs): AsyncIterable<Partial<LoadAudioAssetsOutputs>> {
  return streamNode<Partial<LoadAudioAssetsOutputs>>("nodetool.audio.LoadAudioAssets", inputs);
};

// Load Audio File — nodetool.audio.LoadAudioFile
export type LoadAudioFileInputs = {
  /** Path to the audio file to read */
  path?: string;
};

export interface LoadAudioFileOutputs {
  output: AudioRef;
}

/**
 * Read an audio file from disk.
 * audio, input, load, file
 */
export function loadAudioFile(inputs: LoadAudioFileInputs): Promise<LoadAudioFileOutputs> {
  return callNode<LoadAudioFileOutputs>("nodetool.audio.LoadAudioFile", inputs);
}

// Load Audio Folder — nodetool.audio.LoadAudioFolder
export type LoadAudioFolderInputs = {
  /** Folder to scan for audio files */
  folder?: string;
  /** Include audio in subfolders */
  include_subdirectories?: boolean;
  /** Audio file extensions to include */
  extensions?: string[];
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
export function loadAudioFolder(inputs: LoadAudioFolderInputs): Promise<LoadAudioFolderOutputs> {
  return callNode<LoadAudioFolderOutputs>("nodetool.audio.LoadAudioFolder", inputs);
}

loadAudioFolder.stream = function (inputs: LoadAudioFolderInputs): AsyncIterable<Partial<LoadAudioFolderOutputs>> {
  return streamNode<Partial<LoadAudioFolderOutputs>>("nodetool.audio.LoadAudioFolder", inputs);
};

// Save Audio — nodetool.audio.SaveAudio
export type SaveAudioInputs = {
  /** The audio to save */
  audio: AudioRef;
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: boolean;
  /** Folder where the file will be saved */
  folder?: string;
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
  filename?: string;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: boolean;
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
export function saveAudio(inputs: SaveAudioInputs): Promise<SaveAudioOutputs> {
  return callNode<SaveAudioOutputs>("nodetool.audio.SaveAudio", inputs);
}

// Text To Speech — nodetool.audio.TextToSpeech
export type TextToSpeechInputs = {
  /** The text-to-speech model to use */
  model?: ModelRef<"tts_model">;
  /** Text to convert to speech */
  text?: string;
  /** Speech speed multiplier (0.25 to 4.0) */
  speed?: number;
  /** A voice recording used by models that support voice cloning. */
  reference_audio?: AudioRef;
  /** Transcript of the reference recording when required. */
  reference_text?: string;
  /** Optional language code or name. */
  language?: string;
  /** Optional voice style and delivery instructions. */
  instructions?: string;
};

export interface TextToSpeechOutputs {
  audio: AudioRef;
  chunk: any;
}

/**
 * Generate speech audio from text using any supported TTS provider. Automatically routes to the appropriate backend (OpenAI, HuggingFace, MLX).
 * audio, generation, AI, text-to-speech, tts, voice
 */
export function textToSpeech(inputs: TextToSpeechInputs): Promise<TextToSpeechOutputs> {
  return callNode<TextToSpeechOutputs>("nodetool.audio.TextToSpeech", inputs);
}

// Text To Music — nodetool.audio.TextToMusic
export type TextToMusicInputs = {
  /** The text-to-music model to use */
  model?: ModelRef<"music_model">;
  /** Describe the style, mood, genre, and instrumentation */
  prompt?: string;
  /** Optional song lyrics for vocal models (e.g. Suno, MiniMax). Leave empty for instrumental. */
  lyrics?: string;
  /** Requested duration in seconds (providers clamp to their limits). */
  duration?: number;
};

export interface TextToMusicOutputs {
  audio: AudioRef;
}

/**
 * Generate music from a text prompt using any supported music provider (FAL, Replicate, KIE/Suno, MiniMax). Optionally supply lyrics for vocal models.
 * audio, generation, AI, text-to-music, music, song
 */
export function textToMusic(inputs: TextToMusicInputs): Promise<TextToMusicOutputs> {
  return callNode<TextToMusicOutputs>("nodetool.audio.TextToMusic", inputs);
}

// Audio To Audio — nodetool.audio.AudioToAudio
export type AudioToAudioInputs = {
  /** The audio-to-audio model to use */
  model?: ModelRef<"audio_to_audio_model">;
  /** The recording to transform */
  audio: AudioRef;
  /** Optional direction for models that take one. Separators and denoisers ignore it. */
  prompt?: string;
  /** Target voice, for voice-conversion models that name one. Leave empty otherwise. */
  voice?: string;
  /** How far from the source to move, where the model takes it. */
  strength?: number;
};

export interface AudioToAudioOutputs {
  audio: AudioRef;
}

/**
 * Rewrite an existing recording with an audio-to-audio model: change the voice, isolate or denoise it, separate a stem, raise its sample rate.
 * audio, audio-to-audio, voice-changer, isolation, denoise, stem-separation, AI
 */
export function audioToAudio(inputs: AudioToAudioInputs): Promise<AudioToAudioOutputs> {
  return callNode<AudioToAudioOutputs>("nodetool.audio.AudioToAudio", inputs);
}
