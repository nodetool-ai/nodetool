// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { AudioRef, ModelRef } from "../../types.js";

// Text To Speech — gemini.audio.TextToSpeech
export type TextToSpeechInputs = {
  /** The text to convert to speech. */
  text?: string;
  /** The text-to-speech model to use */
  model?: ModelRef<"tts_model">;
  /** The voice to use for speech generation */
  voice_name?: "achernar" | "achird" | "algenib" | "algieba" | "alnilam" | "aoede" | "autonoe" | "callirrhoe" | "charon" | "despina" | "enceladus" | "erinome" | "fenrir" | "gacrux" | "iapetus" | "kore" | "laomedeia" | "leda" | "orus" | "puck" | "pulcherrima" | "rasalgethi" | "sadachbia" | "sadaltager" | "schedar" | "sulafat" | "umbriel" | "vindemiatrix" | "zephyr" | "zubenelgenubi";
  /** Optional style prompt to control speech characteristics (e.g., 'Say cheerfully', 'Speak with excitement') */
  style_prompt?: string;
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
export function textToSpeech(inputs: TextToSpeechInputs): Promise<TextToSpeechOutputs> {
  return callNode<TextToSpeechOutputs>("gemini.audio.TextToSpeech", inputs);
}

// Transcribe — gemini.audio.Transcribe
export type TranscribeInputs = {
  /** The audio file to transcribe. */
  audio: AudioRef;
  /** The Gemini model to use for transcription */
  model?: ModelRef<"asr_model">;
  /** Instructions for the transcription. You can customize this to request specific formatting or focus. */
  prompt?: string;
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
export function transcribe(inputs: TranscribeInputs): Promise<TranscribeOutputs> {
  return callNode<TranscribeOutputs>("gemini.audio.Transcribe", inputs);
}
