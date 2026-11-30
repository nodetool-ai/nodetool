// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { Entity, ModelRef } from "../../types.js";

// Load Script — nodetool.script.LoadScript
export type LoadScriptInputs = {
  /** The script to read. */
  script?: unknown;
};

export interface LoadScriptOutputs {
  text: string;
  lines: string[];
  name: string;
  line_count: number;
}

/**
 * Read a persisted script's text and metadata.
 * script, text, voiceover, narration, load
 *
 * Use cases:
 * - Feed a script's text into an LLM or text node
 * - Inspect line count and cast before voicing
 * - Branch a workflow on a script's contents
 */
export function loadScript(inputs: LoadScriptInputs): Promise<LoadScriptOutputs> {
  return callNode<LoadScriptOutputs>("nodetool.script.LoadScript", inputs);
}

// Voice Script — nodetool.script.VoiceScript
export type VoiceScriptInputs = {
  /** The script whose lines to voice. */
  script?: unknown;
  /** Speech speed multiplier passed to the TTS provider. */
  speed?: number;
};

export interface VoiceScriptOutputs {
  output: any;
  voiced_count: number;
}

/**
 * Synthesize speech for every draft or stale line of a script, using each line's cast voice, and save the takes back onto the script. Lines already up to date, or with no text or no voice, are skipped.
 * script, voiceover, tts, narration, batch
 *
 * Use cases:
 * - Voice an LLM-written script in one step
 * - Re-voice lines whose text or voice changed
 * - Produce narration assets for timeline assembly
 */
export function voiceScript(inputs: VoiceScriptInputs): Promise<VoiceScriptOutputs> {
  return callNode<VoiceScriptOutputs>("nodetool.script.VoiceScript", inputs);
}

// Script To Timeline — nodetool.script.ScriptToTimeline
export type ScriptToTimelineInputs = {
  /** The voiced script to assemble. */
  script?: unknown;
};

export interface ScriptToTimelineOutputs {
  output: any;
}

/**
 * Assemble a script's current takes into a voiceover timeline — one audio clip per voiced line, laid end to end with the authored pauses, each linked back to its script line. Updates the linked timeline in place when the script already has one. Voice the script first.
 * script, timeline, voiceover, assemble, sequence
 *
 * Use cases:
 * - Turn a voiced script into an editable sequence
 * - Build a narration track for a video edit
 * - Round-trip re-voiced lines into an existing timeline
 */
export function scriptToTimeline(inputs: ScriptToTimelineInputs): Promise<ScriptToTimelineOutputs> {
  return callNode<ScriptToTimelineOutputs>("nodetool.script.ScriptToTimeline", inputs);
}

// Script To Subtitles — nodetool.script.ScriptToSubtitles
export type ScriptToSubtitlesInputs = {
  /** The voiced script to export subtitles from. */
  script?: unknown;
  /** Subtitle format: SubRip (.srt) or WebVTT (.vtt). */
  format?: "srt" | "vtt";
  /** One cue per line (whole line text) or per word (using take word timings). */
  granularity?: "line" | "word";
};

export interface ScriptToSubtitlesOutputs {
  subtitles: string;
  cue_count: number;
}

/**
 * Export a voiced script as SRT or WebVTT subtitles, straight from each current take's word timings — one cue per line (or per word), laid out end to end with the authored pauses. Voice the script first; unvoiced lines are skipped.
 * script, subtitles, srt, vtt, captions, export
 *
 * Use cases:
 * - Produce a subtitle sidecar for a voiced narration
 * - Generate word-timed captions from take timings
 * - Feed subtitles into a burn-in or upload step
 */
export function scriptToSubtitles(inputs: ScriptToSubtitlesInputs): Promise<ScriptToSubtitlesOutputs> {
  return callNode<ScriptToSubtitlesOutputs>("nodetool.script.ScriptToSubtitles", inputs);
}

// Write Script — nodetool.script.WriteScript
export type WriteScriptInputs = {
  /** Model that writes the script. */
  model?: ModelRef<"language_model">;
  /** What the script is about. */
  brief?: string;
  /** Which format's cast and sections the writer works to. */
  format?: "voiceover" | "dialogue" | "interview" | "ad-read" | "tutorial";
  /** Entities that speak. Each becomes a speaker linked to the entity, voiced with its voice id. */
  cast?: Entity[];
  /** Language to write in. Empty writes in the brief's language. */
  language?: string;
  /** Reading pace the length target is computed at. */
  pace?: "slow" | "normal" | "fast";
  /** How long the finished read should take. */
  length_seconds?: number;
  /** TTS provider for the cast's voices. Needed with Voice Model for a speaker's voice id to be voiceable. */
  voice_provider?: string;
  /** TTS model for the cast's voices. */
  voice_model?: string;
  /** Name for the new script. Defaults to the brief's first words. */
  name?: string;
};

export interface WriteScriptOutputs {
  script: any;
  line_count: number;
}

/**
 * Write a new script from a brief, using the same writer rules the script editor and the agent use, and save it as a new script. Cast entities become speakers, each carrying its entity link and its voice.
 * script, write, brief, narration, cast
 *
 * Use cases:
 * - Turn a per-row brief into a script inside a batch
 * - Write one script per language from the same brief
 * - Author narration for a board without opening the editor
 */
export function writeScript(inputs: WriteScriptInputs): Promise<WriteScriptOutputs> {
  return callNode<WriteScriptOutputs>("nodetool.script.WriteScript", inputs);
}

// Fill Script — nodetool.script.FillScript
export type FillScriptInputs = {
  /** The template script to fill. */
  script?: unknown;
  /** Value per placeholder key, e.g. {name: "Aero 9"}. */
  values?: Record<string, unknown>;
  /** Name for the new script. Defaults to the template's name. */
  name?: string;
};

export interface FillScriptOutputs {
  script: any;
  filled: string[];
  unresolved: string[];
}

/**
 * Fill a template script's {{key}} placeholders from a value bag and save the result as a new script. The template is never written. A key with no value stays in the text and is reported, and every take is kept, so a later Voice Script pays only for the lines whose text moved.
 * script, template, fill, placeholder, batch
 *
 * Use cases:
 * - Produce one script per row of a product feed
 * - Localize a template by swapping its values
 * - Re-run a batch and re-voice only what changed
 */
export function fillScript(inputs: FillScriptInputs): Promise<FillScriptOutputs> {
  return callNode<FillScriptOutputs>("nodetool.script.FillScript", inputs);
}
