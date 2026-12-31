import type { StoreApi, UseBoundStore } from "zustand";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import type { ConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import type {
  CreativeContext,
  DocumentCheckpointOutcome,
  DocumentHistorySummary,
  ScriptDocumentDelta,
  ScriptLinePatch,
  ScriptOperation
} from "@nodetool-ai/protocol";
import type { ScriptSetup } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { OptimisticApplyResult } from "@nodetool-ai/document-client";
import {
  pushHistory,
  type HistoryMap
} from "@nodetool-ai/editor-kit/documentHistory";
import type {
  ScriptLiveDocument,
  ScriptLiveOpOptions,
  ScriptLiveSession
} from "./scriptLiveSession.js";
import type {
  ScriptDraft,
  ScriptLine,
  ScriptSaveStatus,
  ScriptSection,
  ScriptSpeaker,
  ScriptTake
} from "./scriptTypes.js";

export interface ScriptStoreState {
  scripts: Record<string, ScriptDraft>;
  /** Server `updated_at` token per script — the CAS base for the next save. */
  serverRevisions: Record<string, string>;
  /** Autosave status per script, driven by useScriptServerSync. */
  saveStatus: Record<string, ScriptSaveStatus>;
  /** Line ids currently generating a take — transient, not persisted. */
  voicingLineIds: Record<string, true>;
  /** Per-script undo/redo checkpoints of the {@link ScriptDraft} document (offline fallback). */
  history: HistoryMap<ScriptDraft>;
  /** Attached live WASM + OptimisticDocumentSession controllers per script id. */
  liveSessions: Record<string, ScriptLiveSession>;
  liveHistories: Record<string, DocumentHistorySummary>;
  liveRevisions: Record<string, number>;

  attachLiveSession: (scriptId: string, session: ScriptLiveSession) => void;
  detachLiveSession: (scriptId: string) => void;
  applyLiveDelta: (scriptId: string, delta: ScriptDocumentDelta) => void;
  applyLiveSnapshot: (
    scriptId: string,
    doc: ScriptLiveDocument,
    revision: number
  ) => void;
  setLiveHistory: (scriptId: string, history: DocumentHistorySummary) => void;
  setLiveRevision: (scriptId: string, revision: number) => void;
  applyLiveOp: (
    scriptId: string,
    op: ScriptOperation,
    options?: ScriptLiveOpOptions
  ) => OptimisticApplyResult | null;
  applyLiveBatch: (
    scriptId: string,
    ops: readonly ScriptOperation[],
    options?: ScriptLiveOpOptions
  ) => OptimisticApplyResult | null;
  checkpoint: (
    scriptId: string,
    options?: {
      readonly name?: string;
      readonly saveType?: "autosave" | "manual" | "checkpoint";
    }
  ) => Promise<DocumentCheckpointOutcome | null>;

  /** Restore the previous document checkpoint for a script. */
  undo: (scriptId: string) => void;
  /** Reapply the next document checkpoint for a script. */
  redo: (scriptId: string) => void;

  setServerRevision: (scriptId: string, revision: string | null) => void;
  setSaveStatus: (scriptId: string, status: ScriptSaveStatus) => void;
  ensureScript: (id: string) => void;
  /** Replace one section's lines wholesale. Records an undo checkpoint. */
  setSectionLines: (
    scriptId: string,
    sectionId: string,
    lines: ScriptDraft["sections"][number]["lines"]
  ) => void;
  loadScript: (
    id: string,
    script: Omit<ScriptDraft, "id" | "updatedAt">,
    options?: { checkpoint?: boolean }
  ) => void;
  /**
   * Apply a document merged with an external change. Stamps `updatedAt` so
   * autosave picks the result up, and records no undo checkpoint: an external
   * change never enters the undo stack (ADR 0001). Accepting one conflicted
   * value later goes through the normal actions and is undoable.
   */
  applyMerged: (id: string, script: ScriptDraft) => void;
  removeScript: (id: string) => void;
  getScript: (id: string) => ScriptDraft | undefined;

  setTitle: (scriptId: string, title: string) => void;
  /** Replace the optional production context without changing script ownership. */
  setCreativeContext: (
    scriptId: string,
    creativeContext: CreativeContext | undefined
  ) => void;
  /**
   * Merge fields into the guided setup, seeding one at stage `idea` when the
   * script has none. Every step writes through here, so the flow's state is
   * the document and a reload resumes where it left off (PRD § 9.5, D3).
   */
  setSetup: (scriptId: string, patch: Partial<ScriptSetup>) => void;
  /**
   * Replace the cast and the lines with a freshly written script (PRD § 9.2).
   *
   * A line that comes back with an id the script already carries keeps its
   * takes, its per-line voice and its pauses, and a speaker that comes back
   * with a known id keeps its voice binding — which is the whole point of the
   * writer asking for ids back on a rewrite: re-voicing a line the rewrite did
   * not touch would spend money to produce the same audio.
   */
  applyWrittenScript: (
    scriptId: string,
    written: {
      cast: ReadonlyArray<{ id: string; name: string }>;
      sections: ReadonlyArray<{
        id: string;
        title: string;
        lines: ReadonlyArray<{
          id: string;
          speakerId: string | null;
          text: string;
          direction?: string;
          targetDurationMs?: number;
        }>;
      }>;
    }
  ) => void;
  setTimelineLink: (scriptId: string, timelineId: string | null) => void;
  /** Record (or clear, with null) the storyboard derived from this script. */
  setStoryboardLink: (scriptId: string, storyboardId: string | null) => void;
  /** Forget the back-pointer of every script that names this board. */
  clearStoryboardLink: (storyboardId: string) => void;

  // Cast
  addSpeaker: (scriptId: string, speaker: ScriptSpeaker) => void;
  updateSpeaker: (
    scriptId: string,
    speakerId: string,
    patch: Partial<Omit<ScriptSpeaker, "id">>
  ) => void;
  removeSpeaker: (scriptId: string, speakerId: string) => void;

  // Sections
  addSection: (scriptId: string, section?: Partial<ScriptSection>) => string;
  setSectionTitle: (
    scriptId: string,
    sectionId: string,
    title: string
  ) => void;
  removeSection: (scriptId: string, sectionId: string) => void;

  // Lines
  addLine: (scriptId: string, sectionId?: string) => string;
  insertLine: (scriptId: string, sectionId: string, index: number) => string;
  /**
   * Copy `lineId` (text, speaker, direction, pause, voice override) into a
   * fresh, unvoiced line placed directly after it in the same section. Takes
   * are intentionally dropped — a duplicate starts as a draft. Returns the new
   * line id, or null when the line is not found.
   */
  duplicateLine: (scriptId: string, lineId: string) => string | null;
  /**
   * Split `lineId` at the caret as one undo step: it keeps `before` and its
   * takes, and a new line after it takes `after` with the same speaker and
   * direction. The pause moves to the new line, which now ends the passage.
   * Returns the new line id, or null when the line is not found.
   */
  splitLine: (
    scriptId: string,
    lineId: string,
    before: string,
    after: string
  ) => string | null;
  patchLine: (
    scriptId: string,
    lineId: string,
    patch: Partial<Omit<ScriptLine, "id" | "takes">>
  ) => void;
  /** Merge arbitrary non-lines fields onto one section (external accepts). */
  patchSection: (
    scriptId: string,
    sectionId: string,
    patch: Partial<Omit<ScriptSection, "id" | "lines">>
  ) => void;
  removeLine: (scriptId: string, lineId: string) => void;
  reorderLines: (
    scriptId: string,
    sectionId: string,
    orderedLineIds: string[]
  ) => void;
  /**
   * Move `lineId` (from any section) so it lands directly before
   * `beforeLineId` in `targetSectionId`; a null `beforeLineId` appends to the
   * end. Positioning by neighbour id rather than a numeric index keeps the drop
   * stable regardless of the shift caused by removing the line first.
   */
  moveLine: (
    scriptId: string,
    lineId: string,
    targetSectionId: string,
    beforeLineId: string | null
  ) => void;

  // Takes
  appendTake: (scriptId: string, lineId: string, take: ScriptTake) => void;
  setCurrentTake: (
    scriptId: string,
    lineId: string,
    takeId: string | null
  ) => void;
  toggleTakeFavorite: (
    scriptId: string,
    lineId: string,
    takeId: string
  ) => void;
  removeTake: (scriptId: string, lineId: string, takeId: string) => void;

  // Transient voicing status
  setVoicing: (lineId: string, voicing: boolean) => void;
}

export type ScriptStore = UseBoundStore<StoreApi<ScriptStoreState>>;

export type ScriptSaveResult =
  | { ok: true; updatedAt: string | null }
  | { ok: false; error: string };

export interface ScriptInstance {
  readonly store: ScriptStore;
  readonly conflicts: ConflictStore;
  readonly editingInstance: string;
  flush(): Promise<ScriptSaveResult>;
  connect(flush: () => Promise<ScriptSaveResult>): () => void;
}

export type ScriptStoreSet = StoreApi<ScriptStoreState>["setState"];
export type ScriptStoreGet = StoreApi<ScriptStoreState>["getState"];

export interface ScriptLiveDispatch {
  getActiveSession: (scriptId: string) => ScriptLiveSession | null;
  dispatchLiveOp: (
    scriptId: string,
    op: ScriptOperation,
    options?: ScriptLiveOpOptions
  ) => { handled: boolean; result: OptimisticApplyResult | null };
}

// ── Shared Store Helpers ─────────────────────────────────────────────────────

export const uid = (): string => createEditingInstance();

export const emptyScript = (id: string): ScriptDraft => ({
  id,
  title: "",
  cast: [],
  sections: [],
  timelineId: null,
  storyboardId: null,
  setup: null,
  updatedAt: Date.now()
});

/**
 * How a mutation records undo history: `false` skips the checkpoint (for
 * non-authoring links like the timeline handoff); an object records one,
 * optionally folding rapid same-field edits under `coalesceKey`.
 */
export type ScriptTrack = false | { coalesceKey?: string };

/**
 * Apply `mutate` to the script with `scriptId`. Returns the SAME state when the
 * script is absent or `mutate` returns `null`, so no-op edits don't churn
 * subscribers. Stamps `updatedAt` and records an undo checkpoint (unless
 * `track` is false) on every real mutation.
 */
export const withScript = (
  state: ScriptStoreState,
  scriptId: string,
  mutate: (script: ScriptDraft) => ScriptDraft | null,
  track: ScriptTrack = {}
): Partial<ScriptStoreState> | ScriptStoreState => {
  const script = state.scripts[scriptId];
  if (!script) return state;
  const next = mutate(script);
  if (!next || next === script) return state;
  const now = Date.now();
  const patch: Partial<ScriptStoreState> = {
    scripts: { ...state.scripts, [scriptId]: { ...next, updatedAt: now } }
  };
  const liveSession = state.liveSessions[scriptId];
  if (track !== false && (!liveSession || liveSession.isDisposed())) {
    patch.history = pushHistory(
      state.history,
      scriptId,
      script,
      track.coalesceKey ?? null,
      now
    );
  }
  return patch;
};

/** Normalize optional `ScriptLine` patch fields (`undefined` -> `null` for core removal). */
export function toLiveLinePatch(
  patch: Partial<Omit<ScriptLine, "id" | "takes">>
): ScriptLinePatch {
  const out: ScriptLinePatch = {};
  if ("speakerId" in patch) {
    out.speakerId = patch.speakerId ?? null;
  }
  if ("text" in patch && patch.text !== undefined) {
    out.text = patch.text;
  }
  if ("direction" in patch) {
    out.direction = patch.direction ?? null;
  }
  if ("pauseAfterMs" in patch) {
    out.pauseAfterMs = patch.pauseAfterMs ?? null;
  }
  if ("targetDurationMs" in patch) {
    out.targetDurationMs = patch.targetDurationMs ?? null;
  }
  if ("voiceOverride" in patch) {
    out.voiceOverride = patch.voiceOverride ?? null;
  }
  if ("currentTakeId" in patch) {
    out.currentTakeId = patch.currentTakeId ?? null;
  }
  return out;
}

/** Map every line in the script, returning the same script on a no-op. */
export const mapLine = (
  script: ScriptDraft,
  lineId: string,
  fn: (line: ScriptLine) => ScriptLine
): ScriptDraft => {
  let changed = false;
  const sections = script.sections.map((section) => {
    let sectionChanged = false;
    const lines = section.lines.map((line) => {
      if (line.id !== lineId) return line;
      const next = fn(line);
      if (next !== line) sectionChanged = true;
      return next;
    });
    if (!sectionChanged) return section;
    changed = true;
    return { ...section, lines };
  });
  return changed ? { ...script, sections } : script;
};

/**
 * A restored checkpoint with the current values of the fields that never
 * record one. The timeline and storyboard links and the guided setup change
 * without an undo step, so undo must not move them either: restoring the
 * checkpoint's old link unlinked an assembled sequence, and its old setup
 * stage put the setup flow back in place of the editor.
 */
export const keepUntracked = (
  restored: ScriptDraft,
  current: ScriptDraft
): ScriptDraft => ({
  ...restored,
  timelineId: current.timelineId,
  storyboardId: current.storyboardId,
  setup: current.setup
});
