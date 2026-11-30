// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef, ModelRef } from "../types.js";

// Text To Speech — gemini.audio.TextToSpeech
export type TextToSpeechInputs = {
  /** The text to convert to speech. */
  text?: Connectable<string>;
  /** The text-to-speech model to use */
  model?: Connectable<ModelRef<"tts_model">>;
  /** The voice to use for speech generation */
  voice_name?: Connectable<"achernar" | "achird" | "algenib" | "algieba" | "alnilam" | "aoede" | "autonoe" | "callirrhoe" | "charon" | "despina" | "enceladus" | "erinome" | "fenrir" | "gacrux" | "iapetus" | "kore" | "laomedeia" | "leda" | "orus" | "puck" | "pulcherrima" | "rasalgethi" | "sadachbia" | "sadaltager" | "schedar" | "sulafat" | "umbriel" | "vindemiatrix" | "zephyr" | "zubenelgenubi">;
  /** Optional style prompt to control speech characteristics (e.g., 'Say cheerfully', 'Speak with excitement') */
  style_prompt?: Connectable<string>;
};

export interface TextToSpeechOutputs {
  output: AudioRef;
}

/**
 * Generate speech audio from text using Google's Gemini text-to-speech models.
 * google, text-to-speech, tts, audio, speech, voice, ai
 *
 * This node converts text input into natural-sounding speech audio using Google's
 * advanced text-to-speech models with support for multiple voices and speech styles.
 *
 * Supported voices:
 * - achernar, achird, algenib, algieba, alnilam
 * - aoede, autonoe, callirrhoe, charon, despina
 * - enceladus, erinome, fenrir, gacrux, iapetus
 * - kore, laomedeia, leda, orus, puck
 * - pulcherrima, rasalgethi, sadachbia, sadaltager, schedar
 * - sulafat, umbriel, vindemiatrix, zephyr, zubenelgenubi
 *
 * Use cases:
 * - Create voiceovers for videos and presentations
 * - Generate audio content for podcasts and audiobooks
 * - Add voice narration to applications
 * - Create accessibility features with speech output
 * - Generate multilingual audio content
 */
export function textToSpeech(inputs: TextToSpeechInputs, options?: NodeOptions): NodeWithOutputs<TextToSpeechOutputs, "output"> {
  return createNode("gemini.audio.TextToSpeech", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Transcribe — gemini.audio.Transcribe
export type TranscribeInputs = {
  /** The audio file to transcribe. */
  audio: Connectable<AudioRef>;
  /** The Gemini model to use for transcription */
  model?: Connectable<ModelRef<"asr_model">>;
  /** Instructions for the transcription. You can customize this to request specific formatting or focus. */
  prompt?: Connectable<string>;
};

export interface TranscribeOutputs {
  output: string;
}

/**
 * Transcribe audio to text using Google's Gemini models.
 * google, transcription, speech-to-text, audio, whisper, ai
 *
 * This node converts audio input into text using Google's multimodal Gemini models.
 * Supports various audio formats and provides accurate speech-to-text transcription.
 *
 * Use cases:
 * - Convert recorded audio to text
 * - Transcribe podcasts and interviews
 * - Generate subtitles from audio tracks
 * - Create meeting notes from audio recordings
 * - Analyze speech content in audio files
 */
export function transcribe(inputs: TranscribeInputs, options?: NodeOptions): NodeWithOutputs<TranscribeOutputs, "output"> {
  return createNode("gemini.audio.Transcribe", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}
