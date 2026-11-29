// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";

// Live Transcription — whisper_cpp.LiveTranscription
export type LiveTranscriptionInputs = {
  /** Chunk */
  chunk: Connectable<unknown>;
  /** Model */
  model?: Connectable<ModelRef<"asr_model">>;
  /** Language */
  language?: Connectable<string>;
  /** Prompt */
  prompt?: Connectable<string>;
  /** VAD Threshold */
  vad_threshold?: Connectable<number>;
  /** Minimum Silence (ms) */
  min_silence_ms?: Connectable<number>;
  /** Maximum Segment (s) */
  max_segment_s?: Connectable<number>;
};

export interface LiveTranscriptionOutputs {
  chunk: any;
  text: string;
}

/**
 * Transcribe streaming PCM16 audio locally with whisper.cpp.
 * speech, audio, transcription, streaming
 */
export function liveTranscription(inputs: LiveTranscriptionInputs, options?: NodeOptions): NodeWithOutputs<LiveTranscriptionOutputs> {
  return createNode("whisper_cpp.LiveTranscription", inputs, { id: options?.id, outputNames: ["chunk", "text"], outputTypes: {"chunk":"chunk","text":"str"}, streaming: true, streamingInput: true, outputCorrelation: {"chunk":{"kind":"iteration","source":"__execution__","group":"stream"},"text":{"kind":"single","source":"__execution__"}} });
}
