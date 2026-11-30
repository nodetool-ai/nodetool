// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef, ModelRef } from "../types.js";

// Text To Speech — openai.audio.TextToSpeech
export type TextToSpeechInputs = {
  /** The model to use. */
  model?: Connectable<ModelRef<"tts_model">>;
  /** Voice */
  voice?: Connectable<"alloy" | "ash" | "ballad" | "coral" | "echo" | "fable" | "onyx" | "nova" | "sage" | "shimmer" | "verse">;
  /** Input */
  input?: Connectable<string>;
  /** Speed */
  speed?: Connectable<number>;
  /** Steer the voice's tone, emotion, and delivery (gpt-4o-mini-tts only). */
  instructions?: Connectable<string>;
};

export interface TextToSpeechOutputs {
  output: AudioRef;
}

/**
 * Converts text to speech using OpenAI TTS models.
 * audio, tts, text-to-speech, voice, synthesis
 */
export function textToSpeech(inputs: TextToSpeechInputs, options?: NodeOptions): NodeWithOutputs<TextToSpeechOutputs, "output"> {
  return createNode("openai.audio.TextToSpeech", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"audio"}, defaultOutput: "output" });
}

// Translate — openai.audio.Translate
export type TranslateInputs = {
  /** The audio file to translate. */
  audio: Connectable<AudioRef>;
  /** The temperature to use for the translation. */
  temperature?: Connectable<number>;
};

export interface TranslateOutputs {
  output: string;
}

/**
 * Translates speech in audio to English text.
 * audio, translation, speech-to-text, localization
 */
export function translate(inputs: TranslateInputs, options?: NodeOptions): NodeWithOutputs<TranslateOutputs, "output"> {
  return createNode("openai.audio.Translate", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}

// Transcribe — openai.audio.Transcribe
export type TranscribeInputs = {
  /** The model to use for transcription. */
  model?: Connectable<ModelRef<"asr_model">>;
  /** The audio file to transcribe (max 25 MB). */
  audio: Connectable<AudioRef>;
  /** The language of the input audio */
  language?: Connectable<"auto_detect" | "af" | "ar" | "hy" | "az" | "be" | "bn" | "bs" | "bg" | "ca" | "hr" | "cs" | "da" | "nl" | "en" | "et" | "tl" | "fi" | "fr" | "gl" | "de" | "el" | "gu" | "he" | "hi" | "hu" | "is" | "id" | "it" | "ja" | "kn" | "kk" | "ko" | "lv" | "lt" | "mk" | "ms" | "zh" | "mi" | "mr" | "ne" | "no" | "fa" | "pl" | "pt" | "pa" | "ro" | "ru" | "sr" | "sk" | "sl" | "es" | "sw" | "sv" | "ta" | "te" | "th" | "tr" | "uk" | "ur" | "vi" | "cy">;
  /** Whether to return timestamps for the generated text. */
  timestamps?: Connectable<boolean>;
  /** Optional text to guide the model's style or continue a previous audio segment. */
  prompt?: Connectable<string>;
  /** The sampling temperature between 0 and 1. Higher values like 0.8 will make the output more random, while lower values like 0.2 will make it more focused and deterministic. */
  temperature?: Connectable<number>;
};

export interface TranscribeOutputs {
  text: string;
  words: any[];
  segments: any[];
}

/**
 * Converts speech to text using OpenAI's speech-to-text API.
 * audio, transcription, speech-to-text, stt, whisper
 */
export function transcribe(inputs: TranscribeInputs, options?: NodeOptions): NodeWithOutputs<TranscribeOutputs> {
  return createNode("openai.audio.Transcribe", inputs, { id: options?.id, outputNames: ["text", "words", "segments"], outputTypes: {"text":"str","words":"list[audio_chunk]","segments":"list[audio_chunk]"} });
}
