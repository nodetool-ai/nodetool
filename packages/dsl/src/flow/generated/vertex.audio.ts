// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { AudioRef, ModelRef } from "../../types.js";

// Text To Speech — vertex.audio.TextToSpeech
export type TextToSpeechInputs = {
  /** The text to convert to speech. */
  text?: string;
  /** The text-to-speech model. */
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
 * Generate speech from text with Gemini text-to-speech models on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, text-to-speech, tts, audio, voice
 */
export function textToSpeech(inputs: TextToSpeechInputs): Promise<TextToSpeechOutputs> {
  return callNode<TextToSpeechOutputs>("vertex.audio.TextToSpeech", inputs);
}

// Transcribe — vertex.audio.Transcribe
export type TranscribeInputs = {
  /** The audio file to transcribe. */
  audio: AudioRef;
  /** The Gemini model that transcribes. */
  model?: ModelRef<"asr_model">;
  /** Instructions for the transcription. You can customize this to request specific formatting or focus. */
  prompt?: string;
};

export interface TranscribeOutputs {
  output: string;
}

/**
 * Transcribe audio to text with Gemini on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, transcription, speech-to-text, audio
 */
export function transcribe(inputs: TranscribeInputs): Promise<TranscribeOutputs> {
  return callNode<TranscribeOutputs>("vertex.audio.Transcribe", inputs);
}
