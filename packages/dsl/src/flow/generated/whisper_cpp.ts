// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { ModelRef } from "../../types.js";

// Live Transcription — whisper_cpp.LiveTranscription
export type LiveTranscriptionInputs = {
  /** Chunk */
  chunk: unknown | unknown[];
  /** Model */
  model?: ModelRef<"asr_model"> | ModelRef<"asr_model">[];
  /** Language */
  language?: string | string[];
  /** Prompt */
  prompt?: string | string[];
  /** VAD Threshold */
  vad_threshold?: number | number[];
  /** Minimum Silence (ms) */
  min_silence_ms?: number | number[];
  /** Maximum Segment (s) */
  max_segment_s?: number | number[];
};

export interface LiveTranscriptionOutputs {
  chunk: any;
  text: string;
}

/**
 * Transcribe streaming PCM16 audio locally with whisper.cpp.
 * speech, audio, transcription, streaming
 */
export function liveTranscription(inputs: LiveTranscriptionInputs): Promise<LiveTranscriptionOutputs> {
  return callNode<LiveTranscriptionOutputs>("whisper_cpp.LiveTranscription", inputs);
}

liveTranscription.stream = function (inputs: LiveTranscriptionInputs): AsyncIterable<{ slot: keyof LiveTranscriptionOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof LiveTranscriptionOutputs & string; value: unknown }>("whisper_cpp.LiveTranscription", inputs);
};
