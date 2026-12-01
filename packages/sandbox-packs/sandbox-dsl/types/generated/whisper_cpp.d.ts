// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ModelRef } from "../types.js";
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
export declare function liveTranscription(inputs: LiveTranscriptionInputs, options?: NodeOptions): NodeWithOutputs<LiveTranscriptionOutputs>;
