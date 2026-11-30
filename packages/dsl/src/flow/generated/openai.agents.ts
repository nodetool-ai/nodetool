// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { AudioRef } from "../../types.js";

// Realtime Agent — openai.agents.RealtimeAgent
export type RealtimeAgentInputs = {
  /** Model */
  model?: "gpt-4o-realtime-preview" | "gpt-4o-mini-realtime-preview" | ("gpt-4o-realtime-preview" | "gpt-4o-mini-realtime-preview")[];
  /** System instructions for the realtime session */
  system?: string | string[];
  /** The audio chunk to use as input. */
  chunk?: unknown | unknown[];
  /** The voice for the audio output */
  voice?: "none" | "ash" | "alloy" | "ballad" | "coral" | "echo" | "fable" | "onyx" | "nova" | "shimmer" | "sage" | "verse" | ("none" | "ash" | "alloy" | "ballad" | "coral" | "echo" | "fable" | "onyx" | "nova" | "shimmer" | "sage" | "verse")[];
  /** The speed of the model’s spoken response */
  speed?: number | number[];
  /** The temperature for the response */
  temperature?: number | number[];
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
export function realtimeAgent(inputs: RealtimeAgentInputs): Promise<RealtimeAgentOutputs> {
  return callNode<RealtimeAgentOutputs>("openai.agents.RealtimeAgent", inputs);
}

realtimeAgent.stream = function (inputs: RealtimeAgentInputs): AsyncIterable<{ slot: keyof RealtimeAgentOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof RealtimeAgentOutputs & string; value: unknown }>("openai.agents.RealtimeAgent", inputs);
};

// Realtime Transcription — openai.agents.RealtimeTranscription
export type RealtimeTranscriptionInputs = {
  /** The realtime model to use. */
  model?: "gpt-4o-realtime-preview" | "gpt-4o-mini-realtime-preview" | ("gpt-4o-realtime-preview" | "gpt-4o-mini-realtime-preview")[];
  /** Audio chunk input stream (base64-encoded PCM16 audio). */
  chunk?: unknown | unknown[];
  /** System instructions (optional) */
  system?: string | string[];
  /** Decoding temperature */
  temperature?: number | number[];
};

export interface RealtimeTranscriptionOutputs {
  text: string;
  chunk: any;
}

/**
 * Realtime speech-to-text over OpenAI's WebSocket Realtime API, streaming audio chunks in and transcription results out as they arrive.
 * audio, transcription, stt, streaming, realtime, websocket, openai
 */
export function realtimeTranscription(inputs: RealtimeTranscriptionInputs): Promise<RealtimeTranscriptionOutputs> {
  return callNode<RealtimeTranscriptionOutputs>("openai.agents.RealtimeTranscription", inputs);
}

realtimeTranscription.stream = function (inputs: RealtimeTranscriptionInputs): AsyncIterable<{ slot: keyof RealtimeTranscriptionOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof RealtimeTranscriptionOutputs & string; value: unknown }>("openai.agents.RealtimeTranscription", inputs);
};

// Live Agent — openai.agents.LiveAgent
export type LiveAgentInputs = {
  /** Model */
  model?: "gpt-live-1" | "gpt-live-1"[];
  /** Conversation instructions for the voice model: style, and when to delegate to the backend */
  instructions?: string | string[];
  /** Streaming input. Audio chunks are base64 mono PCM16 at 24 kHz. Text chunks are queued for the backend as user messages. */
  chunk?: unknown | unknown[];
  /** The voice for spoken output. Fixed for the session. */
  voice?: "marin" | "cedar" | "alloy" | "ash" | "ballad" | "coral" | "echo" | "sage" | "shimmer" | "verse" | "quartz" | "ripple" | "vesper" | "willow" | "stone" | "gleam" | "meridian" | "bossa" | "tempo" | "beacon" | "delta" | "cinder" | ("marin" | "cedar" | "alloy" | "ash" | "ballad" | "coral" | "echo" | "sage" | "shimmer" | "verse" | "quartz" | "ripple" | "vesper" | "willow" | "stone" | "gleam" | "meridian" | "bossa" | "tempo" | "beacon" | "delta" | "cinder")[];
  /** Responses model that handles delegated reasoning and tools */
  backend_model?: string | string[];
  /** Prompt for the backend model: task rules and how to return results */
  backend_instructions?: string | string[];
  /** Let the backend model search the web */
  web_search?: boolean | boolean[];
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
export function liveAgent(inputs: LiveAgentInputs): Promise<LiveAgentOutputs> {
  return callNode<LiveAgentOutputs>("openai.agents.LiveAgent", inputs);
}

liveAgent.stream = function (inputs: LiveAgentInputs): AsyncIterable<{ slot: keyof LiveAgentOutputs & string; value: unknown }> {
  return streamNode<{ slot: keyof LiveAgentOutputs & string; value: unknown }>("openai.agents.LiveAgent", inputs);
};
