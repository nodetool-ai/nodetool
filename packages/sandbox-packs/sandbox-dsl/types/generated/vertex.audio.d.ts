// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef, ModelRef } from "../types.js";
export type TextToSpeechInputs = {
    /** The text to convert to speech. */
    text?: Connectable<string>;
    /** The text-to-speech model. */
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
 * Generate speech from text with Gemini text-to-speech models on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, text-to-speech, tts, audio, voice
 */
export declare function textToSpeech(inputs: TextToSpeechInputs, options?: NodeOptions): NodeWithOutputs<TextToSpeechOutputs, "output">;
export type TranscribeInputs = {
    /** The audio file to transcribe. */
    audio: Connectable<AudioRef>;
    /** The Gemini model that transcribes. */
    model?: Connectable<ModelRef<"asr_model">>;
    /** Instructions for the transcription. You can customize this to request specific formatting or focus. */
    prompt?: Connectable<string>;
};
export interface TranscribeOutputs {
    output: string;
}
/**
 * Transcribe audio to text with Gemini on Vertex AI, billed to your Google Cloud project.
 * vertex, google cloud, gcp, gemini, transcription, speech-to-text, audio
 */
export declare function transcribe(inputs: TranscribeInputs, options?: NodeOptions): NodeWithOutputs<TranscribeOutputs, "output">;
