import type { CreativeContext } from "@nodetool-ai/protocol";
import type { ScriptSetup } from "@nodetool-ai/protocol/api-schemas/scripts.js";

// ── Domain Types ─────────────────────────────────────────────────────────────

export interface VoiceBinding {
  provider: string;
  model: string;
  voice: string;
  settings?: Record<string, unknown>;
}

export interface ScriptCaptionWord {
  word: string;
  startMs: number;
  endMs: number;
}

export interface ScriptTake {
  id: string;
  assetId: string;
  durationMs: number;
  words: ScriptCaptionWord[];
  textSnapshot: string;
  voiceSnapshot: VoiceBinding | null;
  /** The trimmed delivery note sent as TTS instructions ("" for none). */
  directionSnapshot?: string;
  /** The pace speed sent (null for the provider default); absent when the
   * provider ignores pace. */
  speedSnapshot?: number | null;
  createdAt: string;
  favorite?: boolean;
  costCredits?: number;
}

export interface ScriptLine {
  id: string;
  speakerId?: string | null;
  text: string;
  direction?: string;
  pauseAfterMs?: number;
  /** How long the line is meant to take, in ms (a subtitle cue's own timing). */
  targetDurationMs?: number;
  voiceOverride?: VoiceBinding | null;
  takes: ScriptTake[];
  currentTakeId?: string | null;
}

export interface ScriptSection {
  id: string;
  title?: string;
  lines: ScriptLine[];
}

export interface ScriptSpeaker {
  id: string;
  name: string;
  color?: string;
  voice?: VoiceBinding | null;
  entityId?: string | null;
}

export interface ScriptDraft {
  id: string;
  title: string;
  cast: ScriptSpeaker[];
  sections: ScriptSection[];
  /** Persisted timeline sequence this script was assembled into, if any. */
  timelineId: string | null;
  /**
   * Persisted storyboard this script is linked to (`scripts.storyboard_id`).
   * The board owns the link (`Screenplay.script_id`); this is the back-pointer
   * the script editor navigates by, so it survives a reload.
   */
  storyboardId: string | null;
  /** Optional shared product, audience, and reference context. */
  creativeContext?: CreativeContext;
  /** The template script this one was filled from, kept for its lineage. */
  templateId?: string | null;
  /**
   * Where the script sits in the guided setup, and the answers each step wrote
   * (PRD § 9.5). Null on a script written before the flow existed, which is
   * what makes such a script open as the editor rather than as step 1 (D3).
   */
  setup?: ScriptSetup | null;
  /** Epoch ms of the last mutation; drives the sidebar's recency sort. */
  updatedAt: number;
}

/**
 * Autosave lifecycle for one script, surfaced in the editor toolbar so the
 * silent server sync becomes visible:
 * - `saved`    — the store matches the server copy (also the idle state).
 * - `unsaved`  — edits landed and are waiting out the autosave debounce.
 * - `saving`   — a save is in flight.
 * - `error`    — the last save failed and will be retried.
 * - `reloaded` — a concurrent edit won a CAS conflict; the server copy replaced
 *   the local one.
 */
export type ScriptSaveStatus =
  | "saved"
  | "unsaved"
  | "saving"
  | "error"
  | "reloaded";

/**
 * Line status derived from its current take vs. the current text/voice.
 * `draft` — no takes; `voiced` — current take matches; `stale` — text, voice,
 * delivery note or pace changed since the take was made.
 *
 * `speed` is the pace speed a voicing would send now (null for the provider
 * default). Leave it out where the script's pace is unknown; a take compares
 * pace and direction only when it recorded them.
 */
export type LineStatus = "draft" | "voiced" | "stale";

export const lineStatus = (
  line: ScriptLine,
  effectiveVoiceValue: VoiceBinding | null,
  speed?: number | null
): LineStatus => {
  const take = line.takes.find((t) => t.id === line.currentTakeId);
  if (!take) return "draft";
  const textMatches = take.textSnapshot === line.text;
  const voiceMatches =
    JSON.stringify(take.voiceSnapshot ?? null) ===
    JSON.stringify(effectiveVoiceValue);
  const directionMatches =
    take.directionSnapshot === undefined ||
    take.directionSnapshot === (line.direction?.trim() ?? "");
  const speedMatches =
    take.speedSnapshot === undefined ||
    speed === undefined ||
    take.speedSnapshot === speed;
  return textMatches && voiceMatches && directionMatches && speedMatches
    ? "voiced"
    : "stale";
};

/** The voice a line will be sung with: its override, else its speaker's. */
export const effectiveVoice = (
  line: ScriptLine,
  cast: ScriptSpeaker[]
): VoiceBinding | null => {
  if (line.voiceOverride !== undefined && line.voiceOverride !== null)
    return line.voiceOverride;
  const speaker = cast.find((s) => s.id === line.speakerId);
  return speaker?.voice ?? null;
};
