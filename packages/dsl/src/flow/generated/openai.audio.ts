// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { AudioRef, ModelRef } from "../../types.js";

// Text To Speech — openai.audio.TextToSpeech
export type TextToSpeechInputs = {
  /** The model to use. */
  model?: ModelRef<"tts_model">;
  /** Voice */
  voice?: "alloy" | "ash" | "ballad" | "coral" | "echo" | "fable" | "onyx" | "nova" | "sage" | "shimmer" | "verse";
  /** Input */
  input?: string;
  /** Speed */
  speed?: number;
  /** Steer the voice's tone, emotion, and delivery (gpt-4o-mini-tts only). */
  instructions?: string;
};

export interface TextToSpeechOutputs {
  output: AudioRef;
}

/**
 * Converts text to speech using OpenAI TTS models.
 * audio, tts, text-to-speech, voice, synthesis
 */
export function textToSpeech(inputs: TextToSpeechInputs): Promise<TextToSpeechOutputs> {
  return callNode<TextToSpeechOutputs>("openai.audio.TextToSpeech", inputs);
}

// Translate — openai.audio.Translate
export type TranslateInputs = {
  /** The audio file to translate. */
  audio: AudioRef;
  /** The temperature to use for the translation. */
  temperature?: number;
};

export interface TranslateOutputs {
  output: string;
}

/**
 * Translates speech in audio to English text.
 * audio, translation, speech-to-text, localization
 */
export function translate(inputs: TranslateInputs): Promise<TranslateOutputs> {
  return callNode<TranslateOutputs>("openai.audio.Translate", inputs);
}

// Transcribe — openai.audio.Transcribe
export type TranscribeInputs = {
  /** The model to use for transcription. */
  model?: ModelRef<"asr_model">;
  /** The audio file to transcribe (max 25 MB). */
  audio: AudioRef;
  /** The language of the input audio */
  language?: "auto_detect" | "af" | "ar" | "hy" | "az" | "be" | "bn" | "bs" | "bg" | "ca" | "hr" | "cs" | "da" | "nl" | "en" | "et" | "tl" | "fi" | "fr" | "gl" | "de" | "el" | "gu" | "he" | "hi" | "hu" | "is" | "id" | "it" | "ja" | "kn" | "kk" | "ko" | "lv" | "lt" | "mk" | "ms" | "zh" | "mi" | "mr" | "ne" | "no" | "fa" | "pl" | "pt" | "pa" | "ro" | "ru" | "sr" | "sk" | "sl" | "es" | "sw" | "sv" | "ta" | "te" | "th" | "tr" | "uk" | "ur" | "vi" | "cy";
  /** Whether to return timestamps for the generated text. */
  timestamps?: boolean;
  /** Optional text to guide the model's style or continue a previous audio segment. */
  prompt?: string;
  /** The sampling temperature between 0 and 1. Higher values like 0.8 will make the output more random, while lower values like 0.2 will make it more focused and deterministic. */
  temperature?: number;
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
export function transcribe(inputs: TranscribeInputs): Promise<TranscribeOutputs> {
  return callNode<TranscribeOutputs>("openai.audio.Transcribe", inputs);
}
