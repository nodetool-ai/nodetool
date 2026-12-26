// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { AudioRef } from "../types.js";

// Realtime Agent — openai.agents.RealtimeAgent
export type RealtimeAgentInputs = {
  /** Model */
  model?: Connectable<"gpt-4o-realtime-preview" | "gpt-4o-mini-realtime-preview">;
  /** System instructions for the realtime session */
  system?: Connectable<string>;
  /** The audio chunk to use as input. */
  chunk?: Connectable<unknown>;
  /** The voice for the audio output */
  voice?: Connectable<"none" | "ash" | "alloy" | "ballad" | "coral" | "echo" | "fable" | "onyx" | "nova" | "shimmer" | "sage" | "verse">;
  /** The speed of the model’s spoken response */
  speed?: Connectable<number>;
  /** The temperature for the response */
  temperature?: Connectable<number>;
};

export interface RealtimeAgentOutputs {
  chunk: any;
  audio: AudioRef;
  text: string;
  [name: string]: any;
}

/**
 * Realtime conversational agent over OpenAI's WebSocket Realtime API, streaming audio/text in and text/audio responses out at low latency.
 * realtime, streaming, openai, audio-input, text-output, websocket
 */
export function realtimeAgent(inputs: RealtimeAgentInputs, options?: NodeOptions): NodeWithOutputs<RealtimeAgentOutputs> {
  return createNode("openai.agents.RealtimeAgent", inputs, { id: options?.id, outputNames: ["chunk", "audio", "text"], outputTypes: {"chunk":"chunk","audio":"audio","text":"str"}, supportsDynamicOutputs: true, streamingInput: true });
}

// Realtime Transcription — openai.agents.RealtimeTranscription
export type RealtimeTranscriptionInputs = {
  /** The realtime model to use. */
  model?: Connectable<"gpt-4o-realtime-preview" | "gpt-4o-mini-realtime-preview">;
  /** Audio chunk input stream (base64-encoded PCM16 audio). */
  chunk?: Connectable<unknown>;
  /** System instructions (optional) */
  system?: Connectable<string>;
  /** Decoding temperature */
  temperature?: Connectable<number>;
};

export interface RealtimeTranscriptionOutputs {
  text: string;
  chunk: any;
}

/**
 * Realtime speech-to-text over OpenAI's WebSocket Realtime API, streaming audio chunks in and transcription results out as they arrive.
 * audio, transcription, stt, streaming, realtime, websocket, openai
 */
export function realtimeTranscription(inputs: RealtimeTranscriptionInputs, options?: NodeOptions): NodeWithOutputs<RealtimeTranscriptionOutputs> {
  return createNode("openai.agents.RealtimeTranscription", inputs, { id: options?.id, outputNames: ["text", "chunk"], outputTypes: {"text":"str","chunk":"chunk"}, streamingInput: true });
}

// Live Agent — openai.agents.LiveAgent
export type LiveAgentInputs = {
  /** Model */
  model?: Connectable<"gpt-live-1">;
  /** Conversation instructions for the voice model: style, and when to delegate to the backend */
  instructions?: Connectable<string>;
  /** Streaming input. Audio chunks are base64 mono PCM16 at 24 kHz. Text chunks are queued for the backend as user messages. */
  chunk?: Connectable<unknown>;
  /** The voice for spoken output. Fixed for the session. */
  voice?: Connectable<"marin" | "cedar" | "alloy" | "ash" | "ballad" | "coral" | "echo" | "sage" | "shimmer" | "verse" | "quartz" | "ripple" | "vesper" | "willow" | "stone" | "gleam" | "meridian" | "bossa" | "tempo" | "beacon" | "delta" | "cinder">;
  /** Responses model that handles delegated reasoning and tools */
  backend_model?: Connectable<string>;
  /** Prompt for the backend model: task rules and how to return results */
  backend_instructions?: Connectable<string>;
  /** Let the backend model search the web */
  web_search?: Connectable<boolean>;
};

export interface LiveAgentOutputs {
  chunk: any;
  audio: AudioRef;
  text: string;
  input_transcript: string;
}

/**
 * Full-duplex voice agent over OpenAI's GPT-Live WebSocket API. Streams microphone audio in and spoken audio plus transcripts out, delegating lookups and reasoning to a Responses backend model.
 * live, gpt-live, realtime, voice, streaming, openai, audio-input, audio-output, websocket
 */
export function liveAgent(inputs: LiveAgentInputs, options?: NodeOptions): NodeWithOutputs<LiveAgentOutputs> {
  return createNode("openai.agents.LiveAgent", inputs, { id: options?.id, outputNames: ["chunk", "audio", "text", "input_transcript"], outputTypes: {"chunk":"chunk","audio":"audio","text":"str","input_transcript":"str"}, streamingInput: true });
}
